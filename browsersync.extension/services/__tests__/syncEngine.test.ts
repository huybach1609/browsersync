import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { echoPreventer } from '../echoPreventer';
import {
  deleteBookmarkAction,
  executeSync,
  handleTestWebDavConnection,
  quickSaveBookmark,
  resetAndSync,
  resetSyncLockForTest,
  restoreBookmarkAction,
} from '../syncEngine';
import { resetWebDavSessionCacheForTest } from '../webdav';
import { resetWebDavBookmarksSessionCacheForTest } from '../webdavBookmarks';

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
  resetWebDavBookmarksSessionCacheForTest();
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

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/bookmarks/sync')) {
        return new Response(
          JSON.stringify({ serverTimestamp: 2000, savedCount: 0, pulledItems: [], hasMore: false }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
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

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/bookmarks/sync')) {
        return new Response(
          JSON.stringify({ serverTimestamp: 3000, savedCount: 0, pulledItems: [], hasMore: false }),
          { status: 200 }
        );
      }
      // Simulate user visiting a new URL while history sync fetch is in-flight (storage.set writes a new array)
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

  it('syncs bookmarks in backend mode, acks pending ops, and merges pulled bookmarks', async () => {
    chromeMock.store['browsersync_settings'] = {
      syncMode: 'backend',
      serverUrl: 'http://localhost:5000',
      token: 'jwt-abc',
      deviceId: 'dev-a',
      deviceName: 'Dev A',
    };
    await quickSaveBookmark(
      { url: 'https://local.example.com/bm', title: 'Local BM', folder: 'Dev' },
      { triggerSync: false }
    );

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/history/sync')) {
        return new Response(
          JSON.stringify({ serverTimestamp: 2000, savedCount: 0, pulledItems: [] }),
          { status: 200 }
        );
      }
      if (url.endsWith('/api/bookmarks/sync')) {
        const body = JSON.parse(String(init?.body || '{}'));
        expect(body.items).toHaveLength(1);
        expect(body.items[0].url).toBe('https://local.example.com/bm');
        return new Response(
          JSON.stringify({
            serverTimestamp: 3500,
            savedCount: 1,
            hasMore: false,
            pulledItems: [
              {
                id: 'remote-bm-1',
                url: 'https://remote.example.com/bm',
                normalizedUrl: 'https://remote.example.com/bm',
                title: 'Remote BM',
                folder: 'Work',
                tags: ['sync'],
                note: 'From B',
                deviceId: 'dev-b',
                createdAt: 1000,
                updatedAt: 3000,
                deletedAt: null,
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response('', { status: 404 });
    }) as typeof fetch;

    const result = await executeSync();
    expect(result.success).toBe(true);
    expect(chromeMock.store['browsersync_bookmark_pending_ops']).toEqual({});
    expect(chromeMock.store['browsersync_bookmark_last_sync']).toBe(3500);
    const bookmarks = chromeMock.store['browsersync_bookmarks'] as Record<string, any>;
    expect(bookmarks['remote-bm-1']?.title).toBe('Remote BM');
  });

  it('treats 404 on /api/bookmarks/sync as non-fatal so history sync succeeds and pending ops remain', async () => {
    chromeMock.store['browsersync_settings'] = {
      syncMode: 'backend',
      serverUrl: 'http://localhost:5000',
      token: 'jwt-abc',
      deviceId: 'dev-a',
      deviceName: 'Dev A',
    };
    const saved = await quickSaveBookmark(
      { url: 'https://keep-pending.example.com', title: 'Keep Pending' },
      { triggerSync: false }
    );
    expect(saved.success).toBe(true);

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/history/sync')) {
        return new Response(
          JSON.stringify({ serverTimestamp: 2000, savedCount: 0, pulledItems: [] }),
          { status: 200 }
        );
      }
      if (url.endsWith('/api/bookmarks/sync')) {
        return new Response('Not Found', { status: 404 });
      }
      return new Response('', { status: 404 });
    }) as typeof fetch;

    const result = await executeSync();
    expect(result.success).toBe(true);
    const pendingOps = chromeMock.store['browsersync_bookmark_pending_ops'] as Record<string, number>;
    expect(Object.keys(pendingOps)).toHaveLength(1);
  });

  it('syncs bookmarks in webdav mode alongside history and persists bookmark cursors', async () => {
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
    await quickSaveBookmark(
      { url: 'https://local-dav.example.com', title: 'Local DAV' },
      { triggerSync: false }
    );

    const putUrls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method || 'GET').toUpperCase();

      if (method === 'MKCOL') return new Response('', { status: 201 });
      if (method === 'PUT') {
        putUrls.push(url);
        return new Response('', { status: 201 });
      }
      if (method === 'PROPFIND' && url.endsWith('/browsersync/devices')) {
        return new Response(
          `<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:">
            <d:response><d:href>/dav/browsersync/devices/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>
            <d:response><d:href>/dav/browsersync/devices/dev-b/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>
          </d:multistatus>`,
          { status: 207 }
        );
      }
      if (method === 'PROPFIND' && url.endsWith('/browsersync/devices/dev-b/deltas')) {
        return new Response('', { status: 404 });
      }
      if (method === 'PROPFIND' && url.endsWith('/browsersync/devices/dev-b/bookmarks')) {
        return new Response(
          `<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:">
            <d:response><d:href>/dav/browsersync/devices/dev-b/bookmarks/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>
            <d:response><d:href>/dav/browsersync/devices/dev-b/bookmarks/ops_7000.json</d:href><d:propstat><d:prop><d:resourcetype/></d:prop></d:propstat></d:response>
          </d:multistatus>`,
          { status: 207 }
        );
      }
      if (method === 'GET' && url.endsWith('/snapshot_latest.json')) {
        return new Response('', { status: 404 });
      }
      if (method === 'GET' && url.endsWith('/bookmarks/ops_7000.json')) {
        return new Response(
          JSON.stringify({
            deviceId: 'dev-b',
            timestamp: 7000,
            items: [
              {
                id: 'dav-bm-b',
                url: 'https://remote-dav.example.com',
                normalizedUrl: 'https://remote-dav.example.com/',
                title: 'Remote DAV',
                folder: 'Read',
                tags: ['dav'],
                note: '',
                deviceId: 'dev-b',
                createdAt: 6500,
                updatedAt: 7000,
                deletedAt: null,
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response('', { status: 404 });
    }) as typeof fetch;

    const result = await executeSync();
    expect(result.success).toBe(true);
    expect(putUrls.some((u) => u.includes('/devices/dev-a/bookmarks/ops_'))).toBe(true);
    expect(chromeMock.store['browsersync_bookmark_pending_ops']).toEqual({});
    expect(chromeMock.store['browsersync_webdav_bookmark_cursors']).toEqual({ 'dev-b': 7000 });
    expect((chromeMock.store['browsersync_bookmarks'] as Record<string, any>)['dav-bm-b']?.title).toBe(
      'Remote DAV'
    );
  });

  it('resetAndSync clears bookmark sync timestamp and webdav bookmark cursors', async () => {
    chromeMock.store['browsersync_last_sync_timestamp'] = 9999;
    chromeMock.store['browsersync_webdav_cursors'] = { 'dev-b': 5000 };
    chromeMock.store['browsersync_bookmark_last_sync'] = 8888;
    chromeMock.store['browsersync_webdav_bookmark_cursors'] = { 'dev-b': 6000 };
    chromeMock.store['browsersync_settings'] = {
      syncMode: 'backend',
      serverUrl: 'http://localhost:5000',
      token: null,
      deviceId: 'dev-a',
      deviceName: 'Dev A',
    };

    await resetAndSync();
    expect(chromeMock.store['browsersync_bookmark_last_sync']).toBe(0);
    expect(chromeMock.store['browsersync_webdav_bookmark_cursors']).toEqual({});
  });

  it('quickSaveBookmark, deleteBookmarkAction, and restoreBookmarkAction work offline and reject internal URLs', async () => {
    chromeMock.store['browsersync_settings'] = {
      syncMode: 'backend',
      serverUrl: 'http://localhost:5000',
      token: null,
      deviceId: 'dev-a',
      deviceName: 'Dev A',
    };

    const invalid = await quickSaveBookmark({ url: 'chrome://settings', title: 'Settings' });
    expect(invalid.success).toBe(false);

    const saved = await quickSaveBookmark({
      url: 'https://offline.example.com/page',
      title: 'Offline Page',
      folder: 'Docs',
      tags: ['offline'],
    });
    expect(saved.success).toBe(true);
    expect(saved.bookmark?.id).toBeDefined();

    const deleted = await deleteBookmarkAction(saved.bookmark!.id);
    expect(deleted.success).toBe(true);
    expect(deleted.bookmark?.deletedAt).toBeTruthy();

    const restored = await restoreBookmarkAction(saved.bookmark!.id);
    expect(restored.success).toBe(true);
    expect(restored.bookmark?.deletedAt).toBeNull();
  });

  it('still injects pulled history URLs even if bookmark sync fails with 500', async () => {
    chromeMock.store['browsersync_settings'] = {
      syncMode: 'backend',
      serverUrl: 'http://localhost:5000',
      token: 'jwt-abc',
      deviceId: 'dev-a',
      deviceName: 'Dev A',
    };

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/history/sync')) {
        return new Response(
          JSON.stringify({
            serverTimestamp: 2000,
            savedCount: 0,
            pulledItems: [
              {
                url: 'https://history-safe.example.com',
                title: 'Safe',
                visitTime: 1500,
                deviceId: 'dev-b',
                createdAt: 1500,
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/api/bookmarks/sync')) {
        return new Response(JSON.stringify({ error: 'Server error' }), { status: 500 });
      }
      return new Response('', { status: 404 });
    }) as typeof fetch;

    const errSpy = (() => {
      const orig = console.error;
      console.error = () => {};
      return () => {
        console.error = orig;
      };
    })();
    const result = await executeSync();
    errSpy();

    expect(result.success).toBe(false);
    expect(chromeMock.addedUrls).toEqual(['https://history-safe.example.com']);
    expect(chromeMock.store['browsersync_last_sync_timestamp']).toBe(2000);
  });
});
