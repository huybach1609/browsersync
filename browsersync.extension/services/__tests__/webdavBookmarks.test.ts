import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { BookmarkItem, SyncSettings } from '../types';
import { resetWebDavSessionCacheForTest } from '../webdav';
import {
  compactOwnWebDavBookmarks,
  pullWebDavBookmarkOps,
  pushWebDavBookmarkOps,
  resetWebDavBookmarksSessionCacheForTest,
  syncBookmarksWithWebDav,
} from '../webdavBookmarks';

interface StoredObject {
  content: string;
}

class InMemoryWebDavServer {
  public dirs = new Set<string>(['/', '/dav']);
  public files = new Map<string, StoredObject>();
  public requests: Array<{ method: string; path: string }> = [];
  public failOnPutPath: RegExp | null = null;
  public failOnGetPath: RegExp | null = null;
  public forcePut404Once = false;

  private normalizePath(urlStr: string): string {
    const u = new URL(urlStr);
    const p = decodeURIComponent(u.pathname).replace(/\/+$/, '');
    return p || '/';
  }

  private parentDir(p: string): string {
    const idx = p.lastIndexOf('/');
    return idx <= 0 ? '/' : p.slice(0, idx);
  }

  async handle(urlStr: string, init?: RequestInit): Promise<Response> {
    const method = (init?.method || 'GET').toUpperCase();
    const path = this.normalizePath(urlStr);
    this.requests.push({ method, path });

    if (method === 'MKCOL') {
      const parent = this.parentDir(path);
      if (!this.dirs.has(parent)) {
        return new Response('Conflict', { status: 409 });
      }
      if (this.dirs.has(path)) {
        return new Response('Already exists', { status: 405 });
      }
      this.dirs.add(path);
      return new Response(null, { status: 201 });
    }

    if (method === 'PUT') {
      if (this.failOnPutPath && this.failOnPutPath.test(path)) {
        return new Response('PUT Error', { status: 500 });
      }
      if (this.forcePut404Once) {
        this.forcePut404Once = false;
        this.dirs.delete(this.parentDir(path));
        return new Response('Not Found', { status: 404 });
      }
      const parent = this.parentDir(path);
      if (!this.dirs.has(parent)) {
        return new Response('Conflict', { status: 409 });
      }
      this.files.set(path, { content: String(init?.body ?? '') });
      return new Response(null, { status: 201 });
    }

    if (method === 'GET') {
      if (this.failOnGetPath && this.failOnGetPath.test(path)) {
        return new Response('GET Error', { status: 500 });
      }
      const file = this.files.get(path);
      if (!file) {
        return new Response('Not Found', { status: 404 });
      }
      return new Response(file.content, {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (method === 'DELETE') {
      if (!this.files.has(path) && !this.dirs.has(path)) {
        return new Response('Not Found', { status: 404 });
      }
      this.files.delete(path);
      this.dirs.delete(path);
      return new Response(null, { status: 204 });
    }

    if (method === 'PROPFIND') {
      if (!this.dirs.has(path)) {
        return new Response('Not Found', { status: 404 });
      }
      const depth = (init?.headers as Record<string, string> | undefined)?.Depth ?? '1';
      const prefix = path === '/' ? '/' : `${path}/`;
      const childrenXml: string[] = [
        `<d:response><d:href>${encodeURI(path === '/' ? '/' : path + '/')}</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>`,
      ];

      if (depth === '1') {
        for (const d of this.dirs) {
          if (d !== path && d.startsWith(prefix)) {
            const rest = d.slice(prefix.length);
            if (!rest.includes('/')) {
              childrenXml.push(
                `<d:response><d:href>${encodeURI(d + '/')}</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>`
              );
            }
          }
        }
        for (const f of this.files.keys()) {
          if (f.startsWith(prefix)) {
            const rest = f.slice(prefix.length);
            if (!rest.includes('/')) {
              childrenXml.push(
                `<d:response><d:href>${encodeURI(f)}</d:href><d:propstat><d:prop><d:resourcetype/></d:prop></d:propstat></d:response>`
              );
            }
          }
        }
      }

      const xml = `<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:">${childrenXml.join('')}</d:multistatus>`;
      return new Response(xml, { status: 207, headers: { 'Content-Type': 'application/xml' } });
    }

    return new Response('Method Not Allowed', { status: 405 });
  }
}

function makeSettings(deviceId = 'dev-a'): SyncSettings {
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
    deviceName: `Device ${deviceId}`,
    syncIntervalMinutes: 2,
  };
}

function makeBookmark(id: string, overrides: Partial<BookmarkItem> = {}): BookmarkItem {
  return {
    id,
    url: `https://example.com/${id}`,
    normalizedUrl: `https://example.com/${id}`,
    title: `Bookmark ${id}`,
    folder: 'Dev',
    tags: ['tag1'],
    note: '',
    deviceId: 'dev-a',
    createdAt: 1000,
    updatedAt: 2000,
    deletedAt: null,
    ...overrides,
  };
}

const originalFetch = globalThis.fetch;
let server: InMemoryWebDavServer;

beforeEach(() => {
  server = new InMemoryWebDavServer();
  resetWebDavSessionCacheForTest();
  resetWebDavBookmarksSessionCacheForTest();
  (globalThis as any).fetch = (url: string, init?: RequestInit) => server.handle(url, init);
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('pushWebDavBookmarkOps & syncBookmarksWithWebDav', () => {
  it('pushes ops_{ts}.json, skips empty list, and auto-recreates directories on 404', async () => {
    const settings = makeSettings('dev-a');

    const emptyRes = await pushWebDavBookmarkOps(settings, [], 1000);
    expect(emptyRes.savedCount).toBe(0);
    expect(server.requests.length).toBe(0);

    const res1 = await pushWebDavBookmarkOps(settings, [makeBookmark('bm-1')], 1500);
    expect(res1.savedCount).toBe(1);
    const opsPath = '/dav/browsersync/devices/dev-a/bookmarks/ops_1500.json';
    expect(server.files.has(opsPath)).toBe(true);

    // Simulate missing directory -> 404 -> auto-recreate & retry
    server.forcePut404Once = true;
    const res2 = await pushWebDavBookmarkOps(settings, [makeBookmark('bm-2')], 2500);
    expect(res2.savedCount).toBe(1);
    expect(server.files.has('/dav/browsersync/devices/dev-a/bookmarks/ops_2500.json')).toBe(true);
  });

  it('invokes onPushSuccess immediately after push even if pull fails', async () => {
    const settings = makeSettings('dev-a');
    server.dirs.add('/dav/browsersync');
    server.dirs.add('/dav/browsersync/devices');
    server.dirs.add('/dav/browsersync/devices/dev-b');
    server.dirs.add('/dav/browsersync/devices/dev-b/bookmarks');
    server.files.set(
      '/dav/browsersync/devices/dev-b/bookmarks/ops_3000.json',
      {
        content: JSON.stringify({
          deviceId: 'dev-b',
          timestamp: 3000,
          items: [makeBookmark('bm-b', { deviceId: 'dev-b' })],
        }),
      }
    );
    server.failOnGetPath = /ops_3000\.json/;

    let ackCalled = false;
    const result = await syncBookmarksWithWebDav(settings, [makeBookmark('bm-a')], {}, {
      now: 4000,
      onPushSuccess: () => {
        ackCalled = true;
      },
    });

    // Note: pullWebDavBookmarkOps handles failed GET by stopping cursor advance (non-throwing),
    // and onPushSuccess must be called before pull.
    expect(ackCalled).toBe(true);
    expect(result.savedCount).toBe(1);
    expect(result.nextCursors['dev-b']).toBeUndefined();
  });
});

describe('pullWebDavBookmarkOps', () => {
  it('skips history-only devices returning 404 on bookmarks/, reads snapshot on cursor 0, and stops cursor on HTTP error', async () => {
    server.dirs.add('/dav/browsersync');
    server.dirs.add('/dav/browsersync/devices');
    // dev-history-only has no bookmarks/ directory
    server.dirs.add('/dav/browsersync/devices/dev-history-only');

    // dev-b has snapshot_latest.json + ops_2000 + corrupt ops_2500 + ops_3000
    server.dirs.add('/dav/browsersync/devices/dev-b');
    server.dirs.add('/dav/browsersync/devices/dev-b/bookmarks');
    server.files.set('/dav/browsersync/devices/dev-b/bookmarks/snapshot_latest.json', {
      content: JSON.stringify({
        deviceId: 'dev-b',
        timestamp: 1000,
        items: [makeBookmark('bm-snap', { deviceId: 'dev-b', updatedAt: 1000 })],
      }),
    });

    const resInitial = await pullWebDavBookmarkOps(makeSettings('dev-a'), {});
    expect(resInitial.pulledItems.map((i) => i.id)).toEqual(['bm-snap']);
    expect(resInitial.nextCursors['dev-b']).toBe(1000);
    expect(resInitial.nextCursors['dev-history-only']).toBeUndefined();

    // Add incremental ops: 2000 (ok), 2500 (corrupt JSON -> skipped), 3000 (500 error -> stop cursor)
    server.files.set('/dav/browsersync/devices/dev-b/bookmarks/ops_2000.json', {
      content: JSON.stringify({
        deviceId: 'dev-b',
        timestamp: 2000,
        items: [makeBookmark('bm-2', { deviceId: 'dev-b', updatedAt: 2000 })],
      }),
    });
    server.files.set('/dav/browsersync/devices/dev-b/bookmarks/ops_2500.json', {
      content: '{corrupt-json',
    });
    server.files.set('/dav/browsersync/devices/dev-b/bookmarks/ops_3000.json', {
      content: JSON.stringify({
        deviceId: 'dev-b',
        timestamp: 3000,
        items: [makeBookmark('bm-3', { deviceId: 'dev-b', updatedAt: 3000 })],
      }),
    });
    server.failOnGetPath = /ops_3000\.json/;

    const resIncr = await pullWebDavBookmarkOps(makeSettings('dev-a'), resInitial.nextCursors);
    expect(resIncr.pulledItems.map((i) => i.id)).toEqual(['bm-2']);
    expect(resIncr.nextCursors['dev-b']).toBe(2500);
  });
});

describe('compactOwnWebDavBookmarks', () => {
  it('skips when ops < 50 or none older than 24h', async () => {
    const settings = makeSettings('dev-a');
    const now = 100_000_000;
    for (let i = 0; i < 5; i++) {
      await pushWebDavBookmarkOps(settings, [makeBookmark(`bm-${i}`)], now - 1000 + i);
    }

    const resTooFew = await compactOwnWebDavBookmarks(settings, { now });
    expect(resTooFew.compacted).toBe(false);

    // 50 ops total, all within 24h retention window
    for (let i = 5; i < 50; i++) {
      await pushWebDavBookmarkOps(settings, [makeBookmark(`bm-${i}`)], now - 1000 + i);
    }
    const resTooRecent = await compactOwnWebDavBookmarks(settings, {
      now,
      minOpsCount: 50,
      retentionMs: 24 * 60 * 60 * 1000,
    });
    expect(resTooRecent.compacted).toBe(false);
  });

  it('merges with LWW, preserves <30d tombstones, prunes >30d tombstones, and enforces Write-before-Delete', async () => {
    const settings = makeSettings('dev-a');
    const now = 40 * 24 * 60 * 60 * 1000; // 40 days
    const dayMs = 24 * 60 * 60 * 1000;

    // Seed 50 ops older than 24h
    for (let i = 0; i < 48; i++) {
      await pushWebDavBookmarkOps(
        settings,
        [makeBookmark(`bm-${i}`, { updatedAt: now - 5 * dayMs + i })],
        now - 5 * dayMs + i
      );
    }
    // Old tombstone (> 30 days) -> must be pruned
    await pushWebDavBookmarkOps(
      settings,
      [
        makeBookmark('bm-old-tomb', {
          updatedAt: now - 35 * dayMs,
          deletedAt: now - 35 * dayMs,
        }),
      ],
      now - 5 * dayMs + 48
    );
    // Recent tombstone (< 30 days) -> must be preserved
    await pushWebDavBookmarkOps(
      settings,
      [
        makeBookmark('bm-recent-tomb', {
          updatedAt: now - 10 * dayMs,
          deletedAt: now - 10 * dayMs,
        }),
      ],
      now - 5 * dayMs + 49
    );

    // 1. Fail PUT snapshot_latest.json -> ZERO DELETE requests allowed
    server.failOnPutPath = /snapshot_latest\.json$/;
    await expect(compactOwnWebDavBookmarks(settings, { now })).rejects.toThrow();
    const deleteCallsBefore = server.requests.filter((r) => r.method === 'DELETE');
    expect(deleteCallsBefore.length).toBe(0);

    // 2. Allow PUT -> compacts all 50, deletes 50 ops, prunes old tombstone, keeps recent tombstone
    server.failOnPutPath = null;
    const res = await compactOwnWebDavBookmarks(settings, { now });
    expect(res.compacted).toBe(true);
    expect(res.compactedFileCount).toBe(50);
    expect(res.deletedFileCount).toBe(50);
    expect(res.totalSnapshotItems).toBe(49); // 48 active + 1 recent tombstone

    const snapRaw = server.files.get('/dav/browsersync/devices/dev-a/bookmarks/snapshot_latest.json');
    expect(snapRaw).toBeDefined();
    const snap = JSON.parse(snapRaw!.content);
    const snapIds = snap.items.map((i: BookmarkItem) => i.id);
    expect(snapIds).not.toContain('bm-old-tomb');
    expect(snapIds).toContain('bm-recent-tomb');
  });

  it('stops compaction at contiguous prefix if an ops GET fails', async () => {
    const settings = makeSettings('dev-a');
    const now = 10 * 24 * 60 * 60 * 1000;
    for (let i = 0; i < 5; i++) {
      await pushWebDavBookmarkOps(settings, [makeBookmark(`bm-${i}`)], 1000 + i * 100);
    }

    // Fail on ops_1200.json -> only ops_1000 and ops_1100 should be compacted & deleted
    server.failOnGetPath = /ops_1200\.json/;
    const res = await compactOwnWebDavBookmarks(settings, {
      now,
      minOpsCount: 5,
      retentionMs: 1000,
    });

    expect(res.compacted).toBe(true);
    expect(res.compactedFileCount).toBe(2);
    expect(res.deletedFileCount).toBe(2);
    expect(server.files.has('/dav/browsersync/devices/dev-a/bookmarks/ops_1000.json')).toBe(false);
    expect(server.files.has('/dav/browsersync/devices/dev-a/bookmarks/ops_1100.json')).toBe(false);
    expect(server.files.has('/dav/browsersync/devices/dev-a/bookmarks/ops_1200.json')).toBe(true);
    expect(server.files.has('/dav/browsersync/devices/dev-a/bookmarks/ops_1300.json')).toBe(true);
  });
});
