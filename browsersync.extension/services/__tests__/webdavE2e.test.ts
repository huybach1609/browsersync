import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import { checkHealth, loginUser } from '../api';
import { echoPreventer } from '../echoPreventer';
import { addToPendingQueue, getPendingQueue, getWebDavCursors } from '../storage';
import { executeSync, resetAndSync, resetSyncLockForTest } from '../syncEngine';
import { SyncSettings } from '../types';
import {
  compactOwnWebDavDeltas,
  resetWebDavSessionCacheForTest,
  testWebDavConnection,
  WEBDAV_COMPACTION_RETENTION_MS,
} from '../webdav';

const originalChrome = (globalThis as any).chrome;

interface DeviceRuntime {
  store: Record<string, unknown>;
  history: string[];
  activate: () => void;
}

function createDeviceRuntime(settings: SyncSettings): DeviceRuntime {
  const store: Record<string, unknown> = {
    browsersync_settings: settings,
    browsersync_pending_queue: [],
    browsersync_last_sync_timestamp: 0,
    browsersync_webdav_cursors: {},
    browsersync_webdav_last_compaction: Date.now(),
  };
  const history: string[] = [];

  const chromeMock = {
    storage: {
      local: {
        async get(keys?: string | string[] | Record<string, unknown> | null) {
          if (typeof keys === 'string') {
            return keys in store ? { [keys]: structuredClone(store[keys]) } : {};
          }
          if (Array.isArray(keys)) {
            const out: Record<string, unknown> = {};
            for (const k of keys) {
              if (k in store) out[k] = structuredClone(store[k]);
            }
            return out;
          }
          return structuredClone(store);
        },
        async set(items: Record<string, unknown>) {
          for (const [k, v] of Object.entries(items)) {
            store[k] = structuredClone(v);
          }
        },
      },
    },
    history: {
      async addUrl(details: { url: string }) {
        history.push(details.url);
        // Simulate Chrome firing history.onVisited right after addUrl
        if (!echoPreventer.isEcho(details.url)) {
          await addToPendingQueue({
            url: details.url,
            title: 'Echoed',
            visitTime: Date.now(),
          });
        }
      },
    },
    runtime: {
      getManifest() {
        return { version: '0.0.1' };
      },
    },
  };

  return {
    store,
    history,
    activate() {
      (globalThis as any).chrome = chromeMock;
    },
  };
}

class RealHttpTestServer {
  public server!: ReturnType<typeof Bun.serve>;
  public baseUrl = '';
  public collections = new Set<string>(['/dav', '/remote.php/dav/files/alice']);
  public files = new Map<string, string>();
  public backendHistory: Array<{ url: string; title?: string; visitTime: number; deviceId: string }> = [];
  public failWebDav500 = false;

  public resetState() {
    this.collections = new Set<string>(['/dav', '/remote.php/dav/files/alice']);
    this.files.clear();
    this.backendHistory = [];
    this.failWebDav500 = false;
  }

  public start() {
    const expectedAuth = `Basic ${btoa('alice:app-pass-123')}`;

    this.server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: async (req) => {
        const url = new URL(req.url);
        const path = url.pathname.replace(/\/+$/, '') || '/';
        const method = req.method.toUpperCase();

        // Backend API routes (Scenario 5 regression)
        if (path === '/api/health' && method === 'GET') {
          return Response.json({ status: 'ok' });
        }
        if (path === '/api/auth/login' && method === 'POST') {
          const body = (await req.json()) as { username?: string; password?: string };
          if (body.username === 'alice' && body.password === 'pw') {
            return Response.json({ token: 'jwt-real-http', username: 'alice', userId: 1 });
          }
          return Response.json({ error: 'Invalid credentials' }, { status: 401 });
        }
        if (path === '/api/history/sync' && method === 'POST') {
          if (req.headers.get('Authorization') !== 'Bearer jwt-real-http') {
            return Response.json({ error: 'Unauthorized' }, { status: 401 });
          }
          const body = (await req.json()) as {
            deviceId: string;
            lastSyncTimestamp: number;
            items: Array<{ url: string; title?: string; visitTime: number }>;
          };
          for (const item of body.items || []) {
            this.backendHistory.push({
              url: item.url,
              title: item.title,
              visitTime: item.visitTime,
              deviceId: body.deviceId,
            });
          }
          const pulledItems = this.backendHistory
            .filter((h) => h.deviceId !== body.deviceId && h.visitTime > body.lastSyncTimestamp)
            .map((h) => ({ ...h, createdAt: h.visitTime }));
          return Response.json({
            serverTimestamp: Date.now(),
            savedCount: (body.items || []).length,
            pulledItems,
          });
        }
        if (path.startsWith('/api/')) {
          return new Response('Not Found', { status: 404 });
        }

        // WebDAV Auth check
        if (req.headers.get('Authorization') !== expectedAuth) {
          return new Response('Unauthorized', { status: 401 });
        }
        if (path.includes('/forbidden')) {
          return new Response('Forbidden', { status: 403 });
        }
        if (this.failWebDav500) {
          return new Response('Server Error', { status: 500 });
        }

        if (method === 'MKCOL') {
          if (this.collections.has(path)) return new Response(null, { status: 405 });
          const parent = path.slice(0, path.lastIndexOf('/')) || '/';
          if (!this.collections.has(parent)) return new Response(null, { status: 409 });
          this.collections.add(path);
          return new Response(null, { status: 201 });
        }

        if (method === 'PUT') {
          const parent = path.slice(0, path.lastIndexOf('/')) || '/';
          if (!this.collections.has(parent)) return new Response(null, { status: 409 });
          this.files.set(path, await req.text());
          return new Response(null, { status: 201 });
        }

        if (method === 'GET') {
          const body = this.files.get(path);
          if (body === undefined) return new Response(null, { status: 404 });
          return new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } });
        }

        if (method === 'DELETE') {
          if (!this.files.has(path)) return new Response(null, { status: 404 });
          this.files.delete(path);
          return new Response(null, { status: 204 });
        }

        if (method === 'PROPFIND') {
          if (!this.collections.has(path) && !this.files.has(path)) {
            return new Response(null, { status: 404 });
          }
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
            `<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:">${responses.join('')}</d:multistatus>`,
            { status: 207 }
          );
        }

        return new Response(null, { status: 405 });
      },
    });

    this.baseUrl = `http://127.0.0.1:${this.server.port}`;
  }

  public stop() {
    this.server?.stop(true);
  }
}

const httpServer = new RealHttpTestServer();

beforeAll(() => {
  httpServer.start();
});

afterEach(() => {
  httpServer.resetState();
  resetWebDavSessionCacheForTest();
  resetSyncLockForTest();
  (globalThis as any).chrome = originalChrome;
});

afterAll(() => {
  httpServer.stop();
});

describe('WebDAV E2E over real HTTP socket (browsersync#263)', () => {
  it('Scenario 1: tests valid, Nextcloud subpath, 401, 403, and unreachable URLs', async () => {
    const okRoot = await testWebDavConnection({
      url: `${httpServer.baseUrl}/dav/`,
      username: 'alice',
      password: 'app-pass-123',
      syncPath: '/browsersync',
    });
    expect(okRoot.ok).toBe(true);

    const okSubpath = await testWebDavConnection({
      url: `${httpServer.baseUrl}/remote.php/dav/files/alice`,
      username: 'alice',
      password: 'app-pass-123',
      syncPath: '/browsersync',
    });
    expect(okSubpath.ok).toBe(true);
    expect(httpServer.collections.has('/remote.php/dav/files/alice/browsersync')).toBe(true);

    const bad401 = await testWebDavConnection({
      url: `${httpServer.baseUrl}/dav`,
      username: 'alice',
      password: 'wrong-password',
      syncPath: '/browsersync',
    });
    expect(bad401.ok).toBe(false);
    expect(bad401.status).toBe(401);

    const bad403 = await testWebDavConnection({
      url: `${httpServer.baseUrl}/dav`,
      username: 'alice',
      password: 'app-pass-123',
      syncPath: '/forbidden',
    });
    expect(bad403.ok).toBe(false);
    expect(bad403.status).toBe(403);

    const badUnreachable = await testWebDavConnection({
      url: 'http://127.0.0.1:1/dav',
      username: 'alice',
      password: 'app-pass-123',
      syncPath: '/browsersync',
    });
    expect(badUnreachable.ok).toBe(false);
  });

  it('Scenario 2: 2-device sync, echo prevention, Re-sync, and post-compaction Device C pull', async () => {
    const deviceASettings: SyncSettings = {
      syncMode: 'webdav',
      serverUrl: httpServer.baseUrl,
      token: null,
      username: null,
      webdav: {
        url: `${httpServer.baseUrl}/remote.php/dav/files/alice/`,
        username: 'alice',
        password: 'app-pass-123',
        syncPath: '/browsersync',
      },
      deviceId: 'device-a',
      deviceName: 'Workstation A',
      syncIntervalMinutes: 2,
    };
    const deviceBSettings: SyncSettings = {
      ...deviceASettings,
      deviceId: 'device-b',
      deviceName: 'Laptop B',
    };

    const devA = createDeviceRuntime(deviceASettings);
    const devB = createDeviceRuntime(deviceBSettings);

    // Device A visits 4 URLs and syncs
    devA.activate();
    const urls = [
      'https://news.ycombinator.com/',
      'https://developer.chrome.com/docs/extensions/',
      'https://github.com/huybach1609/browsersync',
      'https://bun.sh/docs',
    ];
    for (let i = 0; i < urls.length; i++) {
      await addToPendingQueue({ url: urls[i], title: `Site ${i}`, visitTime: 1000 + i });
    }
    const pushA = await executeSync();
    expect(pushA).toEqual({ success: true, count: 0 });
    expect(await getPendingQueue()).toEqual([]);
    expect(
      httpServer.files.has('/remote.php/dav/files/alice/browsersync/devices/device-a/info.json')
    ).toBe(true);

    // Device B syncs, receives all 4 URLs, and EchoPreventer keeps pendingQueue empty
    devB.activate();
    const pullB = await executeSync();
    expect(pullB).toEqual({ success: true, count: 4 });
    expect(devB.history).toEqual(urls);
    expect(await getPendingQueue()).toEqual([]);

    // Re-sync on Device B resets cursors and pulls all 4 URLs again
    devB.history.length = 0;
    const resyncB = await resetAndSync();
    expect(resyncB).toEqual({ success: true, count: 4 });
    expect(devB.history).toEqual(urls);

    // Compaction on Device A -> fresh Device C still receives all URLs
    const oldTs = Date.now() - WEBDAV_COMPACTION_RETENTION_MS - 10_000;
    httpServer.files.set(
      `/remote.php/dav/files/alice/browsersync/devices/device-a/deltas/delta_${oldTs}.json`,
      JSON.stringify({
        deviceId: 'device-a',
        timestamp: oldTs,
        items: [{ url: 'https://archived.example.com', visitTime: oldTs }],
      })
    );
    await compactOwnWebDavDeltas(deviceASettings, { minDeltaCount: 1 });

    const devC = createDeviceRuntime({
      ...deviceASettings,
      deviceId: 'device-c',
      deviceName: 'Tablet C',
    });
    devC.activate();
    const pullC = await executeSync();
    expect(pullC.success).toBe(true);
    expect(devC.history).toContain('https://archived.example.com');
    for (const u of urls) {
      expect(devC.history).toContain(u);
    }
  });

  it('Scenario 3: handles clock skew between devices using per-device cursors', async () => {
    const baseSettings: SyncSettings = {
      syncMode: 'webdav',
      serverUrl: httpServer.baseUrl,
      token: null,
      username: null,
      webdav: {
        url: `${httpServer.baseUrl}/dav`,
        username: 'alice',
        password: 'app-pass-123',
        syncPath: '/browsersync',
      },
      deviceId: 'device-a',
      deviceName: 'A',
      syncIntervalMinutes: 2,
    };

    // Seed Device A delta at timestamp 5_000 even though Device B's lastSyncTimestamp is 99_000
    httpServer.collections.add('/dav/browsersync');
    httpServer.collections.add('/dav/browsersync/devices');
    httpServer.collections.add('/dav/browsersync/devices/device-a');
    httpServer.collections.add('/dav/browsersync/devices/device-a/deltas');
    httpServer.files.set(
      '/dav/browsersync/devices/device-a/deltas/delta_5000.json',
      JSON.stringify({
        deviceId: 'device-a',
        timestamp: 5000,
        items: [{ url: 'https://clock-skew.example.com', visitTime: 4900 }],
      })
    );

    const devB = createDeviceRuntime({ ...baseSettings, deviceId: 'device-b', deviceName: 'B' });
    devB.store['browsersync_last_sync_timestamp'] = 99_000;
    devB.store['browsersync_webdav_cursors'] = { 'device-a': 4000 };
    devB.activate();

    const res = await executeSync();
    expect(res).toEqual({ success: true, count: 1 });
    expect(devB.history).toEqual(['https://clock-skew.example.com']);
    expect(await getWebDavCursors()).toEqual({ 'device-a': 5000 });
  });

  it('Scenario 4: preserves pendingQueue on HTTP 500 and recovers on next sync; skips corrupt delta', async () => {
    const devA = createDeviceRuntime({
      syncMode: 'webdav',
      serverUrl: httpServer.baseUrl,
      token: null,
      username: null,
      webdav: {
        url: `${httpServer.baseUrl}/dav`,
        username: 'alice',
        password: 'app-pass-123',
        syncPath: '/browsersync',
      },
      deviceId: 'device-a',
      deviceName: 'A',
      syncIntervalMinutes: 2,
    });
    devA.activate();
    await addToPendingQueue({ url: 'https://retry.example.com', visitTime: 1000 });

    httpServer.failWebDav500 = true;
    const errSpy = spyOn(console, 'error').mockImplementation(() => {});
    const failed = await executeSync();
    errSpy.mockRestore();

    expect(failed.success).toBe(false);
    expect(await getPendingQueue()).toHaveLength(1);

    // Seed corrupt delta from device-b and recover server
    httpServer.failWebDav500 = false;
    httpServer.collections.add('/dav/browsersync');
    httpServer.collections.add('/dav/browsersync/devices');
    httpServer.collections.add('/dav/browsersync/devices/device-b');
    httpServer.collections.add('/dav/browsersync/devices/device-b/deltas');
    httpServer.files.set('/dav/browsersync/devices/device-b/deltas/delta_100.json', '{bad-json');
    httpServer.files.set(
      '/dav/browsersync/devices/device-b/deltas/delta_200.json',
      JSON.stringify({
        deviceId: 'device-b',
        timestamp: 200,
        items: [{ url: 'https://recovered.example.com', visitTime: 200 }],
      })
    );

    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
    const recovered = await executeSync();
    warnSpy.mockRestore();

    expect(recovered).toEqual({ success: true, count: 1 });
    expect(await getPendingQueue()).toEqual([]);
    expect(devA.history).toEqual(['https://recovered.example.com']);
  });

  it('Scenario 5: backend mode regression (health, login, and two-way sync)', async () => {
    expect(await checkHealth(httpServer.baseUrl)).toBe(true);
    const auth = await loginUser(httpServer.baseUrl, 'alice', 'pw');
    expect(auth.token).toBe('jwt-real-http');

    // Seed remote item in backend DB
    httpServer.backendHistory.push({
      url: 'https://backend-remote.example.com',
      title: 'Remote',
      visitTime: 500,
      deviceId: 'other-device',
    });

    const devBackend = createDeviceRuntime({
      syncMode: 'backend',
      serverUrl: httpServer.baseUrl,
      token: auth.token,
      username: auth.username,
      webdav: { url: '', username: '', password: '', syncPath: '/browsersync' },
      deviceId: 'backend-dev',
      deviceName: 'Backend Dev',
      syncIntervalMinutes: 2,
    });
    devBackend.activate();
    await addToPendingQueue({ url: 'https://backend-local.example.com', visitTime: 600 });

    const res = await executeSync();
    expect(res).toEqual({ success: true, count: 1 });
    expect(devBackend.history).toEqual(['https://backend-remote.example.com']);
    expect(await getPendingQueue()).toEqual([]);
    expect(httpServer.backendHistory.some((h) => h.url === 'https://backend-local.example.com')).toBe(
      true
    );
  });
});
