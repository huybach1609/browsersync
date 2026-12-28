import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import {
  exportBookmarksToNetscapeHtml,
  importBookmarksToLocal,
  parseImportedBookmarks,
} from '../bookmarkPortability';
import {
  getAllBookmarks,
  getPendingBookmarkOps,
  getWebDavBookmarkCursors,
  isIncomingBookmarkNewer,
  upsertLocalBookmark,
} from '../bookmarkStorage';
import {
  deleteBookmarkAction,
  executeSync,
  quickSaveBookmark,
  resetAndSync,
  resetSyncLockForTest,
  restoreBookmarkAction,
} from '../syncEngine';
import { BookmarkItem, SyncSettings } from '../types';
import { resetWebDavSessionCacheForTest } from '../webdav';
import {
  compactOwnWebDavBookmarks,
  pushWebDavBookmarkOps,
  resetWebDavBookmarksSessionCacheForTest,
} from '../webdavBookmarks';

function createDeviceRuntime(initialSettings: SyncSettings) {
  const store: Record<string, unknown> = {
    browsersync_settings: initialSettings,
  };
  const addedHistoryUrls: string[] = [];

  const chromeMock = {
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
        addedHistoryUrls.push(details.url);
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
    addedHistoryUrls,
    activate() {
      (globalThis as any).chrome = chromeMock;
    },
  };
}

interface ServerBookmarkRow extends BookmarkItem {
  rowId: number;
  serverUpdatedAt: number;
}

class DualModeBookmarkTestServer {
  public server!: ReturnType<typeof Bun.serve>;
  public baseUrl = '';
  public collections = new Set<string>(['/dav']);
  public files = new Map<string, string>();
  public backendBookmarks = new Map<string, ServerBookmarkRow>();
  public backendHistory: Array<{ url: string; title?: string; visitTime: number; deviceId: string }> = [];
  public serverClock = 1000;
  public nextRowId = 1;
  public pageSize = 500;
  public disableBookmarksApi = false;

  public resetState() {
    this.collections = new Set<string>(['/dav']);
    this.files.clear();
    this.backendBookmarks.clear();
    this.backendHistory = [];
    this.serverClock = 1000;
    this.nextRowId = 1;
    this.pageSize = 500;
    this.disableBookmarksApi = false;
  }

  public start() {
    const expectedBasicAuth = `Basic ${btoa('alice:app-pass-123')}`;

    this.server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: async (req) => {
        const url = new URL(req.url);
        const path = decodeURIComponent(url.pathname).replace(/\/+$/, '') || '/';
        const method = req.method.toUpperCase();

        // Backend API routes
        if (path === '/api/history/sync' && method === 'POST') {
          if (req.headers.get('Authorization') !== 'Bearer jwt-e2e') {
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
          return Response.json({
            serverTimestamp: ++this.serverClock,
            savedCount: (body.items || []).length,
            pulledItems: [],
          });
        }

        if (path === '/api/bookmarks/sync' && method === 'POST') {
          if (this.disableBookmarksApi) {
            return new Response('Not Found', { status: 404 });
          }
          if (req.headers.get('Authorization') !== 'Bearer jwt-e2e') {
            return Response.json({ error: 'Unauthorized' }, { status: 401 });
          }
          const body = (await req.json()) as {
            deviceId: string;
            lastBookmarkSyncTimestamp: number;
            lastCursorId?: number;
            includeOwnDevice?: boolean;
            items: BookmarkItem[];
          };

          const batchTs = ++this.serverClock;
          let savedCount = 0;
          const conflictWinners: ServerBookmarkRow[] = [];

          for (const item of body.items || []) {
            const existing = this.backendBookmarks.get(item.id);
            if (!existing) {
              this.backendBookmarks.set(item.id, {
                ...item,
                rowId: this.nextRowId++,
                serverUpdatedAt: batchTs,
              });
              savedCount++;
            } else if (isIncomingBookmarkNewer(item, existing)) {
              this.backendBookmarks.set(item.id, {
                ...item,
                rowId: existing.rowId,
                serverUpdatedAt: batchTs,
              });
              savedCount++;
            } else if (isIncomingBookmarkNewer(existing, item)) {
              conflictWinners.push(existing);
            }
          }

          const lastCursorId = body.lastCursorId ?? 0;
          const allPulled = Array.from(this.backendBookmarks.values())
            .filter(
              (b) =>
                (b.serverUpdatedAt > body.lastBookmarkSyncTimestamp ||
                  (b.serverUpdatedAt === body.lastBookmarkSyncTimestamp && b.rowId > lastCursorId)) &&
                (body.lastBookmarkSyncTimestamp === 0 ||
                  Boolean(body.includeOwnDevice) ||
                  b.deviceId !== body.deviceId)
            )
            .sort((a, b) =>
              a.serverUpdatedAt !== b.serverUpdatedAt
                ? a.serverUpdatedAt - b.serverUpdatedAt
                : a.rowId - b.rowId
            );

          const hasMore = allPulled.length > this.pageSize;
          const page = hasMore ? allPulled.slice(0, this.pageSize) : allPulled;
          const responseTs = hasMore ? page[page.length - 1].serverUpdatedAt : batchTs;
          const nextCursorId = hasMore ? page[page.length - 1].rowId : null;

          const seenIds = new Set(page.map((p) => p.id));
          const pulledItems: BookmarkItem[] = page.map(
            ({ serverUpdatedAt: _, rowId: __, ...rest }) => rest
          );
          for (const winner of conflictWinners) {
            if (!seenIds.has(winner.id)) {
              const { serverUpdatedAt: _, rowId: __, ...rest } = winner;
              pulledItems.push(rest);
            }
          }

          return Response.json({
            serverTimestamp: responseTs,
            nextCursorId,
            savedCount,
            pulledItems,
            hasMore,
          });
        }

        if (path.startsWith('/api/')) {
          return new Response('Not Found', { status: 404 });
        }

        // WebDAV routes
        if (req.headers.get('Authorization') !== expectedBasicAuth) {
          return new Response('Unauthorized', { status: 401 });
        }

        if (method === 'MKCOL') {
          if (this.collections.has(path)) return new Response(null, { status: 405 });
          const parent = path.slice(0, path.lastIndexOf('/')) || '/';
          if (!this.collections.has(parent)) return new Response('Conflict', { status: 409 });
          this.collections.add(path);
          return new Response(null, { status: 201 });
        }

        if (method === 'PUT') {
          const parent = path.slice(0, path.lastIndexOf('/')) || '/';
          if (!this.collections.has(parent)) return new Response('Conflict', { status: 409 });
          this.files.set(path, await req.text());
          return new Response(null, { status: 201 });
        }

        if (method === 'GET') {
          const content = this.files.get(path);
          if (content === undefined) return new Response('Not Found', { status: 404 });
          return new Response(content, { status: 200 });
        }

        if (method === 'DELETE') {
          if (!this.files.has(path) && !this.collections.has(path)) {
            return new Response('Not Found', { status: 404 });
          }
          this.files.delete(path);
          this.collections.delete(path);
          return new Response(null, { status: 204 });
        }

        if (method === 'PROPFIND') {
          if (!this.collections.has(path)) return new Response('Not Found', { status: 404 });
          const depth = req.headers.get('Depth') ?? '1';
          const prefix = path === '/' ? '/' : `${path}/`;
          const responses: string[] = [
            `<d:response><d:href>${encodeURI(path + '/')}</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`,
          ];

          if (depth === '1') {
            for (const col of this.collections) {
              if (col !== path && col.startsWith(prefix)) {
                const rest = col.slice(prefix.length);
                if (!rest.includes('/')) {
                  responses.push(
                    `<d:response><d:href>${encodeURI(col + '/')}</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`
                  );
                }
              }
            }
            for (const filePath of this.files.keys()) {
              if (filePath.startsWith(prefix)) {
                const rest = filePath.slice(prefix.length);
                if (!rest.includes('/')) {
                  responses.push(
                    `<d:response><d:href>${encodeURI(filePath)}</d:href><d:propstat><d:prop><d:resourcetype/></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`
                  );
                }
              }
            }
          }

          return new Response(
            `<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:">${responses.join('')}</d:multistatus>`,
            { status: 207, headers: { 'Content-Type': 'application/xml; charset=utf-8' } }
          );
        }

        return new Response('Method Not Allowed', { status: 405 });
      },
    });
    this.baseUrl = `http://127.0.0.1:${this.server.port}`;
  }

  public stop() {
    this.server.stop(true);
  }
}

const originalChrome = (globalThis as any).chrome;
const httpServer = new DualModeBookmarkTestServer();

function makeWebDavSettings(deviceId: string): SyncSettings {
  return {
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
    deviceId,
    deviceName: `Device ${deviceId}`,
    syncIntervalMinutes: 2,
  };
}

function makeBackendSettings(deviceId: string): SyncSettings {
  return {
    syncMode: 'backend',
    serverUrl: httpServer.baseUrl,
    token: 'jwt-e2e',
    username: 'alice',
    webdav: { url: '', username: '', password: '', syncPath: '/browsersync' },
    deviceId,
    deviceName: `Device ${deviceId}`,
    syncIntervalMinutes: 2,
  };
}

beforeAll(() => {
  httpServer.start();
});

afterAll(() => {
  httpServer.stop();
  (globalThis as any).chrome = originalChrome;
});

beforeEach(() => {
  httpServer.resetState();
  resetSyncLockForTest();
  resetWebDavSessionCacheForTest();
  resetWebDavBookmarksSessionCacheForTest();
});

afterEach(() => {
  resetSyncLockForTest();
  resetWebDavSessionCacheForTest();
  resetWebDavBookmarksSessionCacheForTest();
});

describe('Bookmark 2-Device E2E (WebDAV & Backend)', () => {
  it('Scenario 1: WebDAV 2-device sync, offline duplicate URL convergence, delete & restore', async () => {
    const devA = createDeviceRuntime(makeWebDavSettings('device-a'));
    const devB = createDeviceRuntime(makeWebDavSettings('device-b'));

    // Device A saves 2 bookmarks offline (including shared URL) and syncs
    devA.activate();
    await upsertLocalBookmark(
      {
        id: 'a-shared',
        url: 'https://shared.example.com/docs/',
        title: 'Shared Docs A',
        folder: 'Dev',
        tags: ['docs', 'alpha'],
        note: '',
      },
      'device-a',
      1000
    );
    await upsertLocalBookmark(
      {
        id: 'a-only',
        url: 'https://only-a.example.com',
        title: 'Only A',
        folder: 'Work',
        tags: ['a'],
      },
      'device-a',
      1100
    );
    expect((await executeSync()).success).toBe(true);

    // Device B saves a distinct bookmark AND the same URL offline with a different ID
    devB.activate();
    await upsertLocalBookmark(
      {
        id: 'b-shared',
        url: 'https://shared.example.com/docs',
        title: 'Shared Docs B',
        folder: '',
        tags: ['docs', 'beta'],
        note: 'Important note from B',
      },
      'device-b',
      1200
    );
    await upsertLocalBookmark(
      {
        id: 'b-only',
        url: 'https://only-b.example.com',
        title: 'Only B',
        folder: 'Read',
        tags: ['b'],
      },
      'device-b',
      1300
    );

    // Device B syncs -> pulls A's bookmarks, converges duplicate URL onto single keeper
    expect((await executeSync()).success).toBe(true);
    const activeB1 = await getAllBookmarks();
    expect(activeB1).toHaveLength(3);
    const sharedOnB = activeB1.find((b) => b.normalizedUrl === 'https://shared.example.com/docs');
    expect(sharedOnB?.id).toBe('b-shared');
    expect(sharedOnB?.folder).toBe('Dev');
    expect(sharedOnB?.note).toBe('Important note from B');
    expect(sharedOnB?.tags).toEqual(['docs', 'beta', 'alpha']);

    // Device B pushes converged ops -> Device A syncs -> both converge identically
    await Bun.sleep(5);
    expect((await executeSync()).success).toBe(true);
    devA.activate();
    expect((await executeSync()).success).toBe(true);

    const activeA1 = await getAllBookmarks();
    expect(activeA1.map((b) => b.normalizedUrl).sort()).toEqual(
      activeB1.map((b) => b.normalizedUrl).sort()
    );
    expect(activeA1.find((b) => b.id === 'b-shared')?.note).toBe('Important note from B');

    // Device A edits and soft-deletes 'a-only', then syncs
    await quickSaveBookmark(
      { id: 'b-shared', url: 'https://shared.example.com/docs', title: 'Updated Title A' },
      { triggerSync: false }
    );
    await deleteBookmarkAction('a-only', { triggerSync: false });
    await Bun.sleep(5);
    expect((await executeSync()).success).toBe(true);

    // Device B syncs -> sees updated title and deletion; restores 'a-only'
    devB.activate();
    expect((await executeSync()).success).toBe(true);
    const activeB2 = await getAllBookmarks();
    expect(activeB2.find((b) => b.id === 'b-shared')?.title).toBe('Updated Title A');
    expect(activeB2.find((b) => b.id === 'a-only')).toBeUndefined();

    await restoreBookmarkAction('a-only', { triggerSync: false });
    await Bun.sleep(5);
    expect((await executeSync()).success).toBe(true);

    // Device A syncs -> sees restored bookmark
    devA.activate();
    expect((await executeSync()).success).toBe(true);
    expect((await getAllBookmarks()).some((b) => b.id === 'a-only')).toBe(true);
  });

  it('Scenario 2: WebDAV compaction (50 ops + 30d tombstone GC) & fresh Device C bootstrap', async () => {
    const settingsA = makeWebDavSettings('device-a');
    const now = 45 * 24 * 60 * 60 * 1000;
    const dayMs = 24 * 60 * 60 * 1000;

    for (let i = 0; i < 48; i++) {
      await pushWebDavBookmarkOps(
        settingsA,
        [
          {
            id: `bm-${i}`,
            url: `https://site-${i}.example.com`,
            normalizedUrl: `https://site-${i}.example.com/`,
            title: `Site ${i}`,
            folder: 'Batch',
            tags: ['batch'],
            note: '',
            deviceId: 'device-a',
            createdAt: now - 5 * dayMs + i,
            updatedAt: now - 5 * dayMs + i,
            deletedAt: null,
          },
        ],
        now - 5 * dayMs + i
      );
    }

    await pushWebDavBookmarkOps(
      settingsA,
      [
        {
          id: 'tomb-expired',
          url: 'https://expired.example.com',
          normalizedUrl: 'https://expired.example.com/',
          title: 'Expired',
          folder: '',
          tags: [],
          note: '',
          deviceId: 'device-a',
          createdAt: now - 40 * dayMs,
          updatedAt: now - 35 * dayMs,
          deletedAt: now - 35 * dayMs,
        },
      ],
      now - 5 * dayMs + 48
    );

    await pushWebDavBookmarkOps(
      settingsA,
      [
        {
          id: 'tomb-recent',
          url: 'https://recent-del.example.com',
          normalizedUrl: 'https://recent-del.example.com/',
          title: 'Recent Del',
          folder: '',
          tags: [],
          note: '',
          deviceId: 'device-a',
          createdAt: now - 15 * dayMs,
          updatedAt: now - 10 * dayMs,
          deletedAt: now - 10 * dayMs,
        },
      ],
      now - 5 * dayMs + 49
    );

    const compactRes = await compactOwnWebDavBookmarks(settingsA, { now });
    expect(compactRes.compacted).toBe(true);
    expect(compactRes.deletedFileCount).toBe(50);
    expect(compactRes.totalSnapshotItems).toBe(49);

    const devC = createDeviceRuntime(makeWebDavSettings('device-c'));
    devC.activate();
    expect((await executeSync()).success).toBe(true);

    const activeC = await getAllBookmarks();
    const allC = await getAllBookmarks({ includeDeleted: true });
    expect(activeC).toHaveLength(48);
    expect(allC.some((b) => b.id === 'tomb-recent')).toBe(true);
    expect(allC.some((b) => b.id === 'tomb-expired')).toBe(false);
    expect((await getWebDavBookmarkCursors())['device-a']).toBeGreaterThan(0);
  });

  it('Scenario 3: Backend 2-device sync, hasMore pagination, LWW conflict winner & 404 fallback', async () => {
    httpServer.pageSize = 2;
    const devA = createDeviceRuntime(makeBackendSettings('backend-a'));
    const devB = createDeviceRuntime(makeBackendSettings('backend-b'));

    devA.activate();
    for (let i = 1; i <= 3; i++) {
      await upsertLocalBookmark(
        {
          id: `be-${i}`,
          url: `https://be-${i}.example.com`,
          title: `Backend ${i}`,
          folder: 'Backend',
        },
        'backend-a',
        5000 + i
      );
    }
    expect((await executeSync()).success).toBe(true);

    // Device B pulls all 3 bookmarks across 2 paginated requests (pageSize = 2)
    devB.activate();
    expect((await executeSync()).success).toBe(true);
    const pulledB = await getAllBookmarks();
    expect(pulledB).toHaveLength(3);

    // LWW conflict: Device B forces stale local edit with older updatedAt than server's 5001
    devB.store['browsersync_bookmarks'] = {
      ...(devB.store['browsersync_bookmarks'] as Record<string, BookmarkItem>),
      'be-1': {
        id: 'be-1',
        url: 'https://be-1.example.com',
        normalizedUrl: 'https://be-1.example.com/',
        title: 'Stale Title B',
        folder: 'Backend',
        tags: [],
        note: '',
        deviceId: 'backend-b',
        createdAt: 4000,
        updatedAt: 4500,
        deletedAt: null,
      },
    };
    devB.store['browsersync_bookmark_pending_ops'] = { 'be-1': 4500 };

    expect((await executeSync()).success).toBe(true);
    expect((await getAllBookmarks()).find((b) => b.id === 'be-1')?.title).toBe('Backend 1');

    // Legacy 404 fallback: older backend without /api/bookmarks/sync
    httpServer.disableBookmarksApi = true;
    devA.activate();
    await quickSaveBookmark({ url: 'https://pending-404.example.com', title: 'Pending' }, { triggerSync: false });
    const warnSpy = (() => {
      const orig = console.warn;
      console.warn = () => {};
      return () => {
        console.warn = orig;
      };
    })();
    const fallbackRes = await executeSync();
    warnSpy();
    expect(fallbackRes.success).toBe(true);
    expect(Object.keys(await getPendingBookmarkOps())).toHaveLength(1);

    // Multi-page resetAndSync for own device (> pageSize=2 bookmarks)
    httpServer.disableBookmarksApi = false;
    devA.store['browsersync_bookmarks'] = {};
    devA.store['browsersync_bookmark_pending_ops'] = {};
    const resetRes = await resetAndSync();
    expect(resetRes.success).toBe(true);
    expect(await getAllBookmarks()).toHaveLength(3);
  });

  it('Scenario 4: Cross-device Netscape HTML Export/Import round-trip via WebDAV', async () => {
    const devA = createDeviceRuntime(makeWebDavSettings('device-a'));
    const devB = createDeviceRuntime(makeWebDavSettings('device-b'));

    devA.activate();
    await upsertLocalBookmark(
      {
        id: 'port-1',
        url: 'https://astro.build',
        title: 'Astro',
        folder: 'Dev/Frameworks',
        tags: ['web', 'ssg'],
        note: 'Fast static sites',
      },
      'device-a',
      2000
    );
    const html = exportBookmarksToNetscapeHtml(await getAllBookmarks());

    // Device B imports HTML and syncs; Device A syncs -> zero duplicates
    devB.activate();
    const entries = parseImportedBookmarks(html, 'bookmarks.html');
    const imported = await importBookmarksToLocal(entries, 'device-b', 3000);
    expect(imported).toEqual({ importedCount: 1, skippedCount: 0 });
    expect((await executeSync()).success).toBe(true);

    devA.activate();
    expect((await executeSync()).success).toBe(true);

    const finalA = await getAllBookmarks();
    expect(finalA).toHaveLength(1);
    expect(finalA[0].normalizedUrl).toBe('https://astro.build/');
    expect(finalA[0].folder).toBe('Dev/Frameworks');
    expect(finalA[0].tags).toEqual(['web', 'ssg']);
    expect(finalA[0].note).toBe('Fast static sites');
  });
});
