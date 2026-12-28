import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { SyncSettings, WebDavDeltaPayload } from '../types';
import {
  pullWebDavDeltas,
  pushWebDavDelta,
  resetWebDavSessionCacheForTest,
  syncHistoryWithWebDav,
  WEBDAV_INFO_UPDATE_INTERVAL_MS,
} from '../webdav';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  resetWebDavSessionCacheForTest();
});

function makeSettings(deviceId: string, deviceName = 'Device'): SyncSettings {
  return {
    syncMode: 'webdav',
    serverUrl: 'http://localhost:5000',
    token: null,
    username: null,
    webdav: {
      url: 'https://dav.example.com/dav',
      username: 'alice',
      password: 'secret',
      syncPath: '/browsersync',
    },
    deviceId,
    deviceName,
    syncIntervalMinutes: 2,
  };
}

class InMemoryWebDavServer {
  public collections = new Set<string>(['/dav']);
  public files = new Map<string, string>();
  public failGetPaths = new Map<string, number>();

  public install() {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const path = url.pathname.replace(/\/+$/, '') || '/';
      const method = (init?.method || 'GET').toUpperCase();

      if (method === 'MKCOL') {
        if (this.collections.has(path)) {
          return new Response(null, { status: 405 });
        }
        const parent = path.slice(0, path.lastIndexOf('/')) || '/';
        if (!this.collections.has(parent)) {
          return new Response(null, { status: 409 });
        }
        this.collections.add(path);
        return new Response(null, { status: 201 });
      }

      if (method === 'PUT') {
        const parent = path.slice(0, path.lastIndexOf('/')) || '/';
        if (!this.collections.has(parent)) {
          return new Response(null, { status: 409 });
        }
        this.files.set(path, String(init?.body ?? ''));
        return new Response(null, { status: 201 });
      }

      if (method === 'GET') {
        const forcedStatus = this.failGetPaths.get(path);
        if (forcedStatus) {
          return new Response(null, { status: forcedStatus });
        }
        const body = this.files.get(path);
        if (body === undefined) {
          return new Response(null, { status: 404 });
        }
        return new Response(body, {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (method === 'PROPFIND') {
        if (!this.collections.has(path) && !this.files.has(path)) {
          return new Response(null, { status: 404 });
        }
        const responses: string[] = [];
        const prefix = path === '/' ? '/' : `${path}/`;

        // Self entry
        responses.push(`<d:response><d:href>${path}/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`);

        for (const col of this.collections) {
          if (col.startsWith(prefix)) {
            const rest = col.slice(prefix.length);
            if (rest && !rest.includes('/')) {
              responses.push(
                `<d:response><d:href>${col}/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`
              );
            }
          }
        }

        for (const filePath of this.files.keys()) {
          if (filePath.startsWith(prefix)) {
            const rest = filePath.slice(prefix.length);
            if (rest && !rest.includes('/')) {
              responses.push(
                `<d:response><d:href>${filePath}</d:href><d:propstat><d:prop><d:resourcetype/></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`
              );
            }
          }
        }

        return new Response(
          `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${responses.join('')}</d:multistatus>`,
          { status: 207 }
        );
      }

      return new Response(null, { status: 405 });
    }) as unknown as typeof fetch;
  }
}

describe('webdavSync Push/Pull Engine', () => {
  it('does not create empty delta files when queue is empty, but still updates info.json and pulls remote items', async () => {
    const server = new InMemoryWebDavServer();
    server.install();

    // Seed device-a delta
    server.collections.add('/dav/browsersync');
    server.collections.add('/dav/browsersync/devices');
    server.collections.add('/dav/browsersync/devices/device-a');
    server.collections.add('/dav/browsersync/devices/device-a/deltas');
    const remoteDelta: WebDavDeltaPayload = {
      deviceId: 'device-a',
      timestamp: 1000,
      items: [{ url: 'https://example.com/a', title: 'A', visitTime: 900 }],
    };
    server.files.set(
      '/dav/browsersync/devices/device-a/deltas/delta_1000.json',
      JSON.stringify(remoteDelta)
    );

    const deviceB = makeSettings('device-b', 'Laptop B');
    const res = await syncHistoryWithWebDav(deviceB, [], {}, { now: 2000 });

    expect(res.savedCount).toBe(0);
    expect(server.files.has('/dav/browsersync/devices/device-b/deltas/delta_2000.json')).toBe(false);
    expect(server.files.has('/dav/browsersync/devices/device-b/info.json')).toBe(true);
    expect(res.pulledItems).toHaveLength(1);
    expect(res.pulledItems[0].url).toBe('https://example.com/a');
    expect(res.nextCursors['device-a']).toBe(1000);
  });

  it('filters invalid URLs on push and ignores own device folder on pull', async () => {
    const server = new InMemoryWebDavServer();
    server.install();

    const deviceA = makeSettings('device-a', 'PC A');
    const pushRes = await pushWebDavDelta(
      deviceA,
      [
        { url: 'chrome://settings', title: 'Settings', visitTime: 100 },
        { url: 'https://valid.example.com', title: 'Valid', visitTime: 200 },
      ],
      5000
    );

    expect(pushRes.savedCount).toBe(1);
    const savedRaw = server.files.get('/dav/browsersync/devices/device-a/deltas/delta_5000.json');
    expect(savedRaw).toBeDefined();
    const saved = JSON.parse(savedRaw!) as WebDavDeltaPayload;
    expect(saved.items).toHaveLength(1);
    expect(saved.items[0].url).toBe('https://valid.example.com');

    const pullRes = await pullWebDavDeltas(deviceA, {});
    expect(pullRes.pulledItems).toHaveLength(0);
  });

  it('handles clock skew between devices using per-device cursors', async () => {
    const server = new InMemoryWebDavServer();
    server.install();

    const deviceA = makeSettings('device-a', 'PC A');
    const deviceB = makeSettings('device-b', 'Laptop B');

    // Device B synced at t = 10_000, but Device A's clock is 10 minutes behind (t = 4_000)
    await pushWebDavDelta(
      deviceA,
      [{ url: 'https://skew.example.com', title: 'Skew', visitTime: 3900 }],
      4000
    );

    const pullRes = await pullWebDavDeltas(deviceB, { 'device-a': 3000 });
    expect(pullRes.pulledItems).toHaveLength(1);
    expect(pullRes.pulledItems[0].url).toBe('https://skew.example.com');
    expect(pullRes.nextCursors['device-a']).toBe(4000);
  });

  it('calls onPushSuccess even if pull fails midway, and does not skip cursor past failed delta', async () => {
    const server = new InMemoryWebDavServer();
    server.install();

    const deviceA = makeSettings('device-a');
    const deviceB = makeSettings('device-b');

    await pushWebDavDelta(deviceA, [{ url: 'https://1.example.com', visitTime: 1 }], 100);
    await pushWebDavDelta(deviceA, [{ url: 'https://2.example.com', visitTime: 2 }], 200);
    await pushWebDavDelta(deviceA, [{ url: 'https://3.example.com', visitTime: 3 }], 300);

    server.failGetPaths.set('/dav/browsersync/devices/device-a/deltas/delta_200.json', 500);

    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
    let pushCleared = false;
    const res = await syncHistoryWithWebDav(
      deviceB,
      [{ url: 'https://b.example.com', visitTime: 50 }],
      {},
      {
        now: 400,
        onPushSuccess: () => {
          pushCleared = true;
        },
      }
    );
    warnSpy.mockRestore();

    expect(pushCleared).toBe(true);
    expect(res.savedCount).toBe(1);
    expect(res.pulledItems.map((i) => i.url)).toEqual(['https://1.example.com']);
    expect(res.nextCursors['device-a']).toBe(100);
  });

  it('skips corrupt JSON delta without crashing and continues pulling subsequent deltas', async () => {
    const server = new InMemoryWebDavServer();
    server.install();

    const deviceA = makeSettings('device-a');
    const deviceB = makeSettings('device-b');

    await pushWebDavDelta(deviceA, [{ url: 'https://ok1.example.com', visitTime: 1 }], 100);
    server.files.set('/dav/browsersync/devices/device-a/deltas/delta_200.json', '{corrupt json');
    await pushWebDavDelta(deviceA, [{ url: 'https://ok3.example.com', visitTime: 3 }], 300);

    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
    const res = await pullWebDavDeltas(deviceB, {});
    warnSpy.mockRestore();

    expect(res.pulledItems.map((i) => i.url)).toEqual([
      'https://ok1.example.com',
      'https://ok3.example.com',
    ]);
    expect(res.nextCursors['device-a']).toBe(300);
  });

  it('reads snapshot_latest.json on initial/reset pull and deduplicates items', async () => {
    const server = new InMemoryWebDavServer();
    server.install();

    const deviceA = makeSettings('device-a');
    const deviceB = makeSettings('device-b');

    await pushWebDavDelta(deviceA, [{ url: 'https://dup.example.com', visitTime: 100 }], 500);
    const snapshot: WebDavDeltaPayload = {
      deviceId: 'device-a',
      timestamp: 400,
      items: [
        { url: 'https://snap.example.com', visitTime: 50 },
        { url: 'https://dup.example.com', visitTime: 100 },
      ],
    };
    server.files.set(
      '/dav/browsersync/devices/device-a/snapshot_latest.json',
      JSON.stringify(snapshot)
    );

    const res = await pullWebDavDeltas(deviceB, {});
    expect(res.pulledItems.map((i) => i.url)).toEqual([
      'https://snap.example.com',
      'https://dup.example.com',
    ]);
    expect(res.nextCursors['device-a']).toBe(500);
  });

  it('advances cursor after reading snapshot_latest.json even when deltas folder is empty or 404', async () => {
    const server = new InMemoryWebDavServer();
    server.install();

    server.collections.add('/dav/browsersync');
    server.collections.add('/dav/browsersync/devices');
    server.collections.add('/dav/browsersync/devices/device-a');
    server.files.set(
      '/dav/browsersync/devices/device-a/snapshot_latest.json',
      JSON.stringify({
        deviceId: 'device-a',
        timestamp: 400,
        items: [{ url: 'https://snap-only.example.com', visitTime: 50 }],
      } satisfies WebDavDeltaPayload)
    );

    const deviceB = makeSettings('device-b');
    const first = await pullWebDavDeltas(deviceB, {});
    expect(first.pulledItems.map((i) => i.url)).toEqual(['https://snap-only.example.com']);
    expect(first.nextCursors['device-a']).toBe(400);

    // Second pull with persisted cursor must not re-download snapshot_latest.json
    const second = await pullWebDavDeltas(deviceB, first.nextCursors);
    expect(second.pulledItems).toEqual([]);
    expect(second.nextCursors['device-a']).toBe(400);
  });

  it('caches ensured directories, throttles idle info.json PUTs, and recreates dirs on 409', async () => {
    const server = new InMemoryWebDavServer();
    let mkcolCount = 0;
    let infoPutCount = 0;
    server.install();
    const baseFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      if (method === 'MKCOL') mkcolCount++;
      if (method === 'PUT' && url.endsWith('/info.json')) infoPutCount++;
      return baseFetch(input, init);
    }) as typeof fetch;

    const deviceA = makeSettings('device-a');

    // First idle push: ensures dirs once + writes info.json
    await pushWebDavDelta(deviceA, [], 1000);
    expect(mkcolCount).toBe(4);
    expect(infoPutCount).toBe(1);

    // Second idle push within 30 minutes: skips MKCOL and info.json
    await pushWebDavDelta(deviceA, [], 1000 + 60_000);
    expect(mkcolCount).toBe(4);
    expect(infoPutCount).toBe(1);

    // After interval expires, if remote directory was deleted (409), auto-recreates and retries (409 attempt + 201 retry = 3 total PUT attempts)
    server.collections.delete('/dav/browsersync/devices/device-a/deltas');
    server.collections.delete('/dav/browsersync/devices/device-a');
    await pushWebDavDelta(deviceA, [], 1000 + WEBDAV_INFO_UPDATE_INTERVAL_MS + 1);
    expect(infoPutCount).toBe(3);
    expect(server.collections.has('/dav/browsersync/devices/device-a/deltas')).toBe(true);
    expect(server.files.has('/dav/browsersync/devices/device-a/info.json')).toBe(true);
  });
});
