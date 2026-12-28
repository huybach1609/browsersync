import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { echoPreventer } from '../echoPreventer';
import {
  executeSync,
  handleTestWebDavConnection,
  resetAndSync,
  resetSyncLockForTest,
} from '../syncEngine';
import { resetWebDavSessionCacheForTest } from '../webdav';

function createChromeMock() {
  const store: Record<string, unknown> = {};
  const addedUrls: string[] = [];

  return {
    store,
    addedUrls,
    chrome: {
      storage: {
        local: {
          async get(keys?: string | string[] | Record<string, unknown> | null) {
            if (typeof keys === 'string') {
              return keys in store ? { [keys]: store[keys] } : {};
            }
            if (Array.isArray(keys)) {
              const out: Record<string, unknown> = {};
              for (const k of keys) {
                if (k in store) out[k] = store[k];
              }
              return out;
            }
            return { ...store };
          },
          async set(items: Record<string, unknown>) {
            Object.assign(store, items);
          },
        },
      },
      history: {
        async addUrl(details: { url: string }) {
          addedUrls.push(details.url);
        },
      },
      runtime: {
        getManifest() {
          return { version: '0.0.1' };
        },
      },
    },
  };
}

const originalFetch = globalThis.fetch;
const originalChrome = (globalThis as any).chrome;

let chromeMock: ReturnType<typeof createChromeMock>;

beforeEach(() => {
  resetSyncLockForTest();
  chromeMock = createChromeMock();
  (globalThis as any).chrome = chromeMock.chrome;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  (globalThis as any).chrome = originalChrome;
  resetWebDavSessionCacheForTest();
});

describe('syncEngine', () => {
  it('sets idle status and returns failure when backend mode has no token', async () => {
    chromeMock.store['browsersync_settings'] = {
      syncMode: 'backend',
      serverUrl: 'http://localhost:5000',
      token: null,
      username: null,
      deviceId: 'dev-a',
      deviceName: 'Dev A',
    };

    const result = await executeSync();
    expect(result.success).toBe(false);
    expect(chromeMock.store['browsersync_status']).toEqual({
      isSyncing: false,
      lastSyncStatus: 'idle',
    });
  });

  it('syncs backend mode, injects pulled URLs with echoPreventer, and clears queue', async () => {
    chromeMock.store['browsersync_settings'] = {
      syncMode: 'backend',
      serverUrl: 'http://localhost:5000',
      token: 'jwt-abc',
      username: 'alice',
      deviceId: 'dev-a',
      deviceName: 'Dev A',
    };
    chromeMock.store['browsersync_pending_queue'] = [
      { url: 'https://example.com/local', title: 'Local', visitTime: 1000 },
      { url: 'chrome://settings', title: 'Internal', visitTime: 1001 },
    ];
    chromeMock.store['browsersync_last_sync_timestamp'] = 500;

    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}'));
      expect(body.items).toHaveLength(1);
      expect(body.items[0].url).toBe('https://example.com/local');
      return new Response(
        JSON.stringify({
          serverTimestamp: 2000,
          savedCount: 1,
          pulledItems: [
            {
              url: 'https://pulled.example.com/1',
              title: 'Pulled',
              visitTime: 1500,
              deviceId: 'dev-b',
              createdAt: 1500,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const result = await executeSync();
    expect(result).toEqual({ success: true, count: 1 });
    expect(chromeMock.addedUrls).toEqual(['https://pulled.example.com/1']);
    expect(echoPreventer.isEcho('https://pulled.example.com/1')).toBe(true);
    expect(chromeMock.store['browsersync_pending_queue']).toEqual([]);
    expect(chromeMock.store['browsersync_last_sync_timestamp']).toBe(2000);
    expect(chromeMock.store['browsersync_status']).toEqual({
      isSyncing: false,
      lastSyncStatus: 'success',
      lastSyncTimestamp: 2000,
      pulledCount: 1,
      savedCount: 1,
    });
  });

  it('sets idle status and returns failure when webdav mode is unconfigured', async () => {
    chromeMock.store['browsersync_settings'] = {
      syncMode: 'webdav',
      webdav: { url: '', username: '', password: '', syncPath: '/browsersync' },
      deviceId: 'dev-a',
      deviceName: 'Dev A',
    };

    const result = await executeSync();
    expect(result.success).toBe(false);
    expect(chromeMock.store['browsersync_status']).toEqual({
      isSyncing: false,
      lastSyncStatus: 'idle',
    });
  });

  it('syncs webdav mode, clears queue on push, persists cursors, and injects pulled URLs', async () => {
    chromeMock.store['browsersync_settings'] = {
      syncMode: 'webdav',
      webdav: {
        url: 'https://dav.example.com/dav',
        username: 'alice',
        password: 'secret',
        syncPath: '/browsersync',
      },
      deviceId: 'dev-a',
      deviceName: 'Dev A',
    };
    chromeMock.store['browsersync_pending_queue'] = [
      { url: 'https://local.example.com/page', title: 'Local', visitTime: 1000 },
    ];

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method || 'GET').toUpperCase();

      if (method === 'MKCOL' || method === 'PUT') {
        return new Response('', { status: 201 });
      }
      if (method === 'PROPFIND' && url.endsWith('/browsersync/devices')) {
        const xml = `<?xml version="1.0" encoding="utf-8"?>
          <d:multistatus xmlns:d="DAV:">
            <d:response>
              <d:href>/dav/browsersync/devices/</d:href>
              <d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>
            </d:response>
            <d:response>
              <d:href>/dav/browsersync/devices/dev-b/</d:href>
              <d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>
            </d:response>
          </d:multistatus>`;
        return new Response(xml, { status: 207 });
      }
      if (method === 'PROPFIND' && url.endsWith('/browsersync/devices/dev-b/deltas')) {
        const xml = `<?xml version="1.0" encoding="utf-8"?>
          <d:multistatus xmlns:d="DAV:">
            <d:response>
              <d:href>/dav/browsersync/devices/dev-b/deltas/</d:href>
              <d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>
            </d:response>
            <d:response>
              <d:href>/dav/browsersync/devices/dev-b/deltas/delta_5000.json</d:href>
              <d:propstat><d:prop><d:resourcetype/></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>
            </d:response>
          </d:multistatus>`;
        return new Response(xml, { status: 207 });
      }
      if (method === 'GET' && url.endsWith('/snapshot_latest.json')) {
        return new Response('', { status: 404 });
      }
      if (method === 'GET' && url.endsWith('/delta_5000.json')) {
        return new Response(
          JSON.stringify({
            deviceId: 'dev-b',
            timestamp: 5000,
            items: [{ url: 'https://remote.example.com/item', title: 'Remote', visitTime: 4999 }],
          }),
          { status: 200 }
        );
      }

      return new Response('', { status: 404 });
    }) as typeof fetch;

    const result = await executeSync();
    expect(result).toEqual({ success: true, count: 1 });
    expect(chromeMock.store['browsersync_pending_queue']).toEqual([]);
    expect(chromeMock.store['browsersync_webdav_cursors']).toEqual({ 'dev-b': 5000 });
    expect(typeof chromeMock.store['browsersync_last_sync_timestamp']).toBe('number');
    expect(chromeMock.addedUrls).toEqual(['https://remote.example.com/item']);
    expect(echoPreventer.isEcho('https://remote.example.com/item')).toBe(true);
  });

  it('resetAndSync clears both lastSyncTimestamp and webdav cursors before syncing', async () => {
    chromeMock.store['browsersync_last_sync_timestamp'] = 9999;
    chromeMock.store['browsersync_webdav_cursors'] = { 'dev-b': 5000 };
    chromeMock.store['browsersync_settings'] = {
      syncMode: 'backend',
      serverUrl: 'http://localhost:5000',
      token: null,
      deviceId: 'dev-a',
      deviceName: 'Dev A',
    };

    const result = await resetAndSync();
    expect(result.success).toBe(false);
    expect(chromeMock.store['browsersync_last_sync_timestamp']).toBe(0);
    expect(chromeMock.store['browsersync_webdav_cursors']).toEqual({});
  });

  it('handleTestWebDavConnection uses override without mutating storage and falls back to saved settings', async () => {
    chromeMock.store['browsersync_settings'] = {
      syncMode: 'webdav',
      webdav: {
        url: 'https://saved.example.com/dav',
        username: 'saved-user',
        password: 'saved-password',
        syncPath: '/browsersync',
      },
      deviceId: 'dev-a',
      deviceName: 'Dev A',
    };

    const requestedUrls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      requestedUrls.push(url);
      if ((init?.method || '').toUpperCase() === 'PROPFIND') {
        return new Response('<d:multistatus xmlns:d="DAV:"></d:multistatus>', { status: 207 });
      }
      return new Response('', { status: 201 });
    }) as typeof fetch;

    const overrideRes = await handleTestWebDavConnection({
      url: 'https://override.example.com/dav',
      username: 'other',
      password: 'pw',
      syncPath: '/custom',
    });
    expect(overrideRes.ok).toBe(true);
    expect(requestedUrls.some((u) => u.startsWith('https://override.example.com/dav'))).toBe(true);
    expect((chromeMock.store['browsersync_settings'] as any).webdav.url).toBe(
      'https://saved.example.com/dav'
    );

    requestedUrls.length = 0;
    const savedRes = await handleTestWebDavConnection();
    expect(savedRes.ok).toBe(true);
    expect(requestedUrls.some((u) => u.startsWith('https://saved.example.com/dav'))).toBe(true);
  });

  it('catches errors cleanly, records lastError, and releases sync lock', async () => {
    chromeMock.store['browsersync_settings'] = {
      syncMode: 'backend',
      serverUrl: 'http://localhost:5000',
      token: 'jwt-abc',
      deviceId: 'dev-a',
      deviceName: 'Dev A',
    };

    globalThis.fetch = (async () => {
      throw new Error('Network down');
    }) as typeof fetch;

    const first = await executeSync();
    expect(first.success).toBe(false);
    expect(first.message).toBe('Network down');
    expect(chromeMock.store['browsersync_status']).toEqual({
      isSyncing: false,
      lastSyncStatus: 'error',
      lastError: 'Network down',
    });

    // Ensure lock was released in finally so second sync can run
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ serverTimestamp: 3000, savedCount: 0, pulledItems: [] }),
        { status: 200 }
      )) as typeof fetch;

    const second = await executeSync();
    expect(second).toEqual({ success: true, count: 0 });
  });

  it('preserves pending items added while executeSync is in-flight', async () => {
    chromeMock.store['browsersync_settings'] = {
      syncMode: 'backend',
      serverUrl: 'http://localhost:5000',
      token: 'jwt-abc',
      deviceId: 'dev-a',
      deviceName: 'Dev A',
    };
    chromeMock.store['browsersync_pending_queue'] = [
      { url: 'https://initial.example.com', title: 'Initial', visitTime: 1000 },
    ];

    globalThis.fetch = (async () => {
      // Simulate user visiting a new URL while sync fetch is in-flight (storage.set writes a new array)
      const current = chromeMock.store['browsersync_pending_queue'] as any[];
      chromeMock.store['browsersync_pending_queue'] = [
        ...current,
        {
          url: 'https://inflight.example.com',
          title: 'InFlight',
          visitTime: 2000,
        },
      ];
      return new Response(
        JSON.stringify({ serverTimestamp: 3000, savedCount: 1, pulledItems: [] }),
        { status: 200 }
      );
    }) as typeof fetch;

    const result = await executeSync();
    expect(result).toEqual({ success: true, count: 0 });
    expect(chromeMock.store['browsersync_pending_queue']).toEqual([
      { url: 'https://inflight.example.com', title: 'InFlight', visitTime: 2000 },
    ]);
  });
});
