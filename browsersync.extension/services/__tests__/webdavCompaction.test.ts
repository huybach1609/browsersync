import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { executeSync, resetSyncLockForTest } from '../syncEngine';
import { SyncSettings, WebDavDeltaPayload } from '../types';
import {
  compactOwnWebDavDeltas,
  pullWebDavDeltas,
  resetWebDavSessionCacheForTest,
  WEBDAV_COMPACTION_RETENTION_MS,
} from '../webdav';

const originalFetch = globalThis.fetch;
const originalChrome = (globalThis as any).chrome;

afterEach(() => {
  globalThis.fetch = originalFetch;
  (globalThis as any).chrome = originalChrome;
  resetWebDavSessionCacheForTest();
  resetSyncLockForTest();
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

class CompactionMockWebDavServer {
  public collections = new Set<string>([
    '/dav',
    '/dav/browsersync',
    '/dav/browsersync/devices',
  ]);
  public files = new Map<string, string>();
  public failPutPaths = new Map<string, number>();
  public failGetPaths = new Map<string, number>();
  public deleteCalls: string[] = [];
  public ownDeltasPropfindCount = 0;

  public ensureDevice(deviceId: string) {
    this.collections.add(`/dav/browsersync/devices/${deviceId}`);
    this.collections.add(`/dav/browsersync/devices/${deviceId}/deltas`);
  }

  public install() {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const path = url.pathname.replace(/\/+$/, '') || '/';
      const method = (init?.method || 'GET').toUpperCase();

      if (method === 'MKCOL') {
        if (this.collections.has(path)) return new Response(null, { status: 405 });
        this.collections.add(path);
        return new Response(null, { status: 201 });
      }

      if (method === 'PUT') {
        const forced = this.failPutPaths.get(path);
        if (forced) return new Response(null, { status: forced });
        this.files.set(path, String(init?.body ?? ''));
        return new Response(null, { status: 201 });
      }

      if (method === 'GET') {
        const forced = this.failGetPaths.get(path);
        if (forced) return new Response(null, { status: forced });
        const body = this.files.get(path);
        if (body === undefined) return new Response(null, { status: 404 });
        return new Response(body, { status: 200 });
      }

      if (method === 'DELETE') {
        this.deleteCalls.push(path);
        if (!this.files.has(path)) return new Response(null, { status: 404 });
        this.files.delete(path);
        return new Response(null, { status: 204 });
      }

      if (method === 'PROPFIND') {
        if (path.endsWith('/devices/device-a/deltas')) {
          this.ownDeltasPropfindCount++;
        }
        if (!this.collections.has(path)) return new Response(null, { status: 404 });
        const prefix = path === '/' ? '/' : `${path}/`;
        const responses: string[] = [
          `<d:response><d:href>${path}/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`,
        ];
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

describe('webdavCompaction', () => {
  it('skips compaction when delta count does not exceed minDeltaCount or all deltas are within 24h', async () => {
    const server = new CompactionMockWebDavServer();
    server.ensureDevice('device-a');
    server.install();

    const now = 1_800_000_000_000;
    for (let i = 1; i <= 5; i++) {
      server.files.set(
        `/dav/browsersync/devices/device-a/deltas/delta_${now - i * 1000}.json`,
        JSON.stringify({
          deviceId: 'device-a',
          timestamp: now - i * 1000,
          items: [{ url: `https://example.com/${i}`, visitTime: now - i * 1000 }],
        })
      );
    }

    const deviceA = makeSettings('device-a');
    const belowMin = await compactOwnWebDavDeltas(deviceA, { now, minDeltaCount: 5 });
    expect(belowMin.compacted).toBe(false);

    const allRecent = await compactOwnWebDavDeltas(deviceA, { now, minDeltaCount: 2 });
    expect(allRecent.compacted).toBe(false);
    expect(server.deleteCalls).toHaveLength(0);
  });

  it('never deletes any delta files when PUT snapshot_latest.json fails', async () => {
    const server = new CompactionMockWebDavServer();
    server.ensureDevice('device-a');
    server.install();

    const now = 1_800_000_000_000;
    const oldBase = now - WEBDAV_COMPACTION_RETENTION_MS - 100_000;
    for (let i = 1; i <= 4; i++) {
      const ts = oldBase + i * 1000;
      server.files.set(
        `/dav/browsersync/devices/device-a/deltas/delta_${ts}.json`,
        JSON.stringify({
          deviceId: 'device-a',
          timestamp: ts,
          items: [{ url: `https://example.com/${i}`, visitTime: ts }],
        })
      );
    }

    server.failPutPaths.set('/dav/browsersync/devices/device-a/snapshot_latest.json', 500);

    const deviceA = makeSettings('device-a');
    await expect(
      compactOwnWebDavDeltas(deviceA, { now, minDeltaCount: 2 })
    ).rejects.toThrow();

    expect(server.deleteCalls).toHaveLength(0);
    expect(server.files.size).toBe(4);
  });

  it('merges existing snapshot + old deltas, keeps <24h deltas untouched, and works with new device Pull', async () => {
    const server = new CompactionMockWebDavServer();
    server.ensureDevice('device-a');
    server.install();

    const now = 1_800_000_000_000;
    const oldBase = now - WEBDAV_COMPACTION_RETENTION_MS - 50_000;

    server.files.set(
      '/dav/browsersync/devices/device-a/snapshot_latest.json',
      JSON.stringify({
        deviceId: 'device-a',
        timestamp: oldBase - 10_000,
        items: [
          { url: 'https://snap.example.com/0', visitTime: oldBase - 10_000 },
          { url: 'https://dup.example.com', visitTime: oldBase + 1000 },
        ],
      } satisfies WebDavDeltaPayload)
    );

    const oldTs1 = oldBase + 1000;
    const oldTs2 = oldBase + 2000;
    const recentTs = now - 60_000;

    server.files.set(
      `/dav/browsersync/devices/device-a/deltas/delta_${oldTs1}.json`,
      JSON.stringify({
        deviceId: 'device-a',
        timestamp: oldTs1,
        items: [{ url: 'https://dup.example.com', visitTime: oldTs1 }],
      })
    );
    server.files.set(
      `/dav/browsersync/devices/device-a/deltas/delta_${oldTs2}.json`,
      JSON.stringify({
        deviceId: 'device-a',
        timestamp: oldTs2,
        items: [{ url: 'https://old.example.com/2', visitTime: oldTs2 }],
      })
    );
    server.files.set(
      `/dav/browsersync/devices/device-a/deltas/delta_${recentTs}.json`,
      JSON.stringify({
        deviceId: 'device-a',
        timestamp: recentTs,
        items: [{ url: 'https://recent.example.com/3', visitTime: recentTs }],
      })
    );

    const deviceA = makeSettings('device-a');
    const result = await compactOwnWebDavDeltas(deviceA, { now, minDeltaCount: 2 });

    expect(result.compacted).toBe(true);
    expect(result.compactedFileCount).toBe(2);
    expect(result.deletedFileCount).toBe(2);
    expect(result.totalSnapshotItems).toBe(3);

    expect(server.files.has(`/dav/browsersync/devices/device-a/deltas/delta_${oldTs1}.json`)).toBe(false);
    expect(server.files.has(`/dav/browsersync/devices/device-a/deltas/delta_${oldTs2}.json`)).toBe(false);
    expect(server.files.has(`/dav/browsersync/devices/device-a/deltas/delta_${recentTs}.json`)).toBe(true);

    // A brand-new device B with empty cursors pulls everything cleanly from snapshot + recent delta
    const deviceB = makeSettings('device-b');
    const pullRes = await pullWebDavDeltas(deviceB, {});
    expect(pullRes.pulledItems.map((i) => i.url)).toEqual([
      'https://snap.example.com/0',
      'https://dup.example.com',
      'https://old.example.com/2',
      'https://recent.example.com/3',
    ]);
    expect(pullRes.nextCursors['device-a']).toBe(recentTs);
  });

  it('stops at contiguous prefix when an eligible delta fails to GET', async () => {
    const server = new CompactionMockWebDavServer();
    server.ensureDevice('device-a');
    server.install();

    const now = 1_800_000_000_000;
    const oldBase = now - WEBDAV_COMPACTION_RETENTION_MS - 50_000;

    for (let i = 1; i <= 3; i++) {
      const ts = oldBase + i * 1000;
      server.files.set(
        `/dav/browsersync/devices/device-a/deltas/delta_${ts}.json`,
        JSON.stringify({
          deviceId: 'device-a',
          timestamp: ts,
          items: [{ url: `https://example.com/${i}`, visitTime: ts }],
        })
      );
    }

    server.failGetPaths.set(
      `/dav/browsersync/devices/device-a/deltas/delta_${oldBase + 2000}.json`,
      500
    );

    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
    const result = await compactOwnWebDavDeltas(makeSettings('device-a'), {
      now,
      minDeltaCount: 2,
    });
    warnSpy.mockRestore();

    expect(result.compacted).toBe(true);
    expect(result.compactedFileCount).toBe(1);
    expect(result.deletedFileCount).toBe(1);
    expect(server.files.has(`/dav/browsersync/devices/device-a/deltas/delta_${oldBase + 1000}.json`)).toBe(false);
    expect(server.files.has(`/dav/browsersync/devices/device-a/deltas/delta_${oldBase + 2000}.json`)).toBe(true);
    expect(server.files.has(`/dav/browsersync/devices/device-a/deltas/delta_${oldBase + 3000}.json`)).toBe(true);
  });

  it('does not trigger compaction PROPFIND during regular sync when lastCompaction is within 7 days', async () => {
    const server = new CompactionMockWebDavServer();
    server.ensureDevice('device-a');
    server.install();

    const store: Record<string, unknown> = {
      browsersync_settings: makeSettings('device-a'),
      browsersync_pending_queue: [],
      browsersync_webdav_last_compaction: Date.now() - 60_000,
    };

    (globalThis as any).chrome = {
      storage: {
        local: {
          async get(key?: string) {
            return typeof key === 'string' && key in store ? { [key]: store[key] } : {};
          },
          async set(items: Record<string, unknown>) {
            Object.assign(store, items);
          },
        },
      },
      history: {
        async addUrl() {},
      },
      runtime: {
        getManifest() {
          return { version: '0.0.1' };
        },
      },
    };

    const res = await executeSync();
    expect(res).toEqual({ success: true, count: 0 });
    expect(server.ownDeltasPropfindCount).toBe(0);
  });
});
