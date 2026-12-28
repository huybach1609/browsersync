import { beforeEach, describe, expect, it } from 'bun:test';
import {
  ackPendingBookmarkOps,
  BOOKMARK_PENDING_OPS_KEY,
  BOOKMARKS_STORAGE_KEY,
  clearWebDavBookmarkCursors,
  findActiveBookmarkByUrl,
  getAllBookmarks,
  getBookmarkLastSyncTimestamp,
  getBookmarkMap,
  getPendingBookmarkItems,
  getPendingBookmarkOps,
  getWebDavBookmarkCursors,
  getWebDavBookmarkLastCompaction,
  isIncomingBookmarkNewer,
  mergeRemoteBookmarks,
  normalizeBookmarkFolder,
  normalizeBookmarkTags,
  normalizeBookmarkUrl,
  queryBookmarks,
  restoreLocalBookmark,
  setBookmarkLastSyncTimestamp,
  setWebDavBookmarkCursors,
  setWebDavBookmarkLastCompaction,
  softDeleteLocalBookmark,
  upsertLocalBookmark,
} from '../bookmarkStorage';
import { BookmarkItem } from '../types';

function createChromeStorageMock() {
  const store: Record<string, unknown> = {};
  return {
    store,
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
  };
}

let mock: ReturnType<typeof createChromeStorageMock>;

beforeEach(() => {
  mock = createChromeStorageMock();
  (globalThis as any).chrome = { storage: mock.storage };
});

describe('bookmark normalization', () => {
  it('normalizes http/https URLs consistently and rejects internal/invalid schemes', () => {
    expect(normalizeBookmarkUrl('HTTPS://Example.COM:443/docs/')).toBe('https://example.com/docs');
    expect(normalizeBookmarkUrl('http://example.com:80/')).toBe('http://example.com/');
    expect(normalizeBookmarkUrl('https://example.com/a/b/?x=1#')).toBe(
      'https://example.com/a/b?x=1'
    );
    expect(normalizeBookmarkUrl('https://example.com/a/#section-2')).toBe(
      'https://example.com/a#section-2'
    );
    expect(normalizeBookmarkUrl('chrome://settings')).toBeNull();
    expect(normalizeBookmarkUrl('about:blank')).toBeNull();
    expect(normalizeBookmarkUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeBookmarkUrl('file:///etc/passwd')).toBeNull();
    expect(normalizeBookmarkUrl('not a url')).toBeNull();
  });

  it('normalizes folders by trimming, converting backslashes, and collapsing slashes', () => {
    expect(normalizeBookmarkFolder('  \\Dev//AI\\Tools/  ')).toBe('Dev/AI/Tools');
    expect(normalizeBookmarkFolder('///')).toBe('');
    expect(normalizeBookmarkFolder('')).toBe('');
  });

  it('normalizes tags by lowercasing, trimming, deduplicating, and capping at 20', () => {
    const raw = [
      '  React ',
      'react',
      'TypeScript',
      '',
      ...Array.from({ length: 25 }, (_, i) => `tag-${i}`),
    ];
    const normalized = normalizeBookmarkTags(raw);
    expect(normalized.length).toBe(20);
    expect(normalized[0]).toBe('react');
    expect(normalized[1]).toBe('typescript');
    expect(normalized[19]).toBe('tag-17');
  });
});

describe('bookmark local CRUD & race-safe pending ack', () => {
  it('creates and updates existing active bookmark by normalizedUrl without duplicating ID', async () => {
    const created = await upsertLocalBookmark(
      {
        url: 'https://Example.com/guide/',
        title: 'Guide',
        folder: 'Dev/Web',
        tags: ['Docs', 'Guide'],
        note: 'Initial note',
      },
      'dev-a',
      1000
    );

    expect(created.normalizedUrl).toBe('https://example.com/guide');
    expect(created.createdAt).toBe(1000);
    expect(created.updatedAt).toBe(1000);

    const updated = await upsertLocalBookmark(
      {
        url: 'https://example.com/guide',
        title: 'Updated Guide',
        tags: ['Docs', 'TS'],
      },
      'dev-a',
      2000
    );

    expect(updated.id).toBe(created.id);
    expect(updated.createdAt).toBe(1000);
    expect(updated.updatedAt).toBe(2000);
    expect(updated.title).toBe('Updated Guide');
    expect(updated.folder).toBe('Dev/Web');
    expect(updated.note).toBe('Initial note');
    expect(updated.tags).toEqual(['docs', 'ts']);

    const all = await getAllBookmarks();
    expect(all.length).toBe(1);
    expect((await findActiveBookmarkByUrl('https://example.com/guide/'))?.id).toBe(created.id);
  });

  it('soft-deletes and restores bookmarks with monotonic updatedAt', async () => {
    const item = await upsertLocalBookmark(
      { url: 'https://example.com', title: 'Ex' },
      'dev-a',
      5000
    );

    const deleted = await softDeleteLocalBookmark(item.id, 'dev-a', 5000);
    expect(deleted?.deletedAt).toBe(5001);
    expect(deleted?.updatedAt).toBe(5001);
    expect((await getAllBookmarks()).length).toBe(0);
    expect((await getAllBookmarks({ includeDeleted: true })).length).toBe(1);

    const restored = await restoreLocalBookmark(item.id, 'dev-a', 5001);
    expect(restored?.deletedAt).toBeNull();
    expect(restored?.updatedAt).toBe(5002);
    expect((await getAllBookmarks()).length).toBe(1);
  });

  it('acknowledges pending ops safely without dropping concurrent edits made mid-sync', async () => {
    const b1 = await upsertLocalBookmark({ url: 'https://one.example.com' }, 'dev-a', 1000);
    const b2 = await upsertLocalBookmark({ url: 'https://two.example.com' }, 'dev-a', 1000);

    const { items, ackedOps } = await getPendingBookmarkItems();
    expect(items.length).toBe(2);
    expect(ackedOps).toEqual({ [b1.id]: 1000, [b2.id]: 1000 });

    // Simulate concurrent edit to b1 while sync is in flight
    await upsertLocalBookmark({ id: b1.id, url: 'https://one.example.com', note: 'edited' }, 'dev-a', 1500);

    await ackPendingBookmarkOps(ackedOps);

    const remainingOps = await getPendingBookmarkOps();
    expect(remainingOps[b1.id]).toBe(1500);
    expect(remainingOps[b2.id]).toBeUndefined();
  });
});

describe('mergeRemoteBookmarks LWW & offline URL convergence', () => {
  it('breaks equal updatedAt ties deterministically by ordinal deviceId', async () => {
    expect(
      isIncomingBookmarkNewer(
        { updatedAt: 1000, deviceId: 'dev-b' },
        { updatedAt: 1000, deviceId: 'dev-a' }
      )
    ).toBe(true);
    expect(
      isIncomingBookmarkNewer(
        { updatedAt: 1000, deviceId: 'dev-a' },
        { updatedAt: 1000, deviceId: 'dev-b' }
      )
    ).toBe(false);

    await upsertLocalBookmark(
      { id: 'bm-1', url: 'https://tie.example.com', title: 'Local A' },
      'dev-a',
      1000
    );

    const remoteWin: BookmarkItem = {
      id: 'bm-1',
      url: 'https://tie.example.com',
      normalizedUrl: 'https://tie.example.com/',
      title: 'Remote B',
      folder: '',
      tags: [],
      note: '',
      deviceId: 'dev-b',
      createdAt: 900,
      updatedAt: 1000,
      deletedAt: null,
    };

    const res1 = await mergeRemoteBookmarks([remoteWin], 'dev-a', 2000);
    expect(res1.mergedCount).toBe(1);
    expect((await getBookmarkMap())['bm-1'].title).toBe('Remote B');

    // Older remote must NOT overwrite newer local
    const olderRemote: BookmarkItem = {
      ...remoteWin,
      title: 'Stale C',
      deviceId: 'dev-c',
      updatedAt: 999,
    };
    const res2 = await mergeRemoteBookmarks([olderRemote], 'dev-a', 2000);
    expect(res2.mergedCount).toBe(0);
    expect((await getBookmarkMap())['bm-1'].title).toBe('Remote B');

    // Remote tombstone deletes older local
    const remoteDelete: BookmarkItem = {
      ...remoteWin,
      updatedAt: 1100,
      deletedAt: 1100,
    };
    await mergeRemoteBookmarks([remoteDelete], 'dev-a', 2000);
    expect((await getBookmarkMap())['bm-1'].deletedAt).toBe(1100);
  });

  it('converges offline duplicate URLs onto deterministic keeper, merges metadata, and tombstones loser', async () => {
    await upsertLocalBookmark(
      {
        id: 'local-id',
        url: 'https://dup.example.com/path/',
        title: 'Local Title',
        folder: 'Work',
        tags: ['local-tag', 'shared'],
        note: '',
      },
      'dev-a',
      1000
    );

    const remoteDup: BookmarkItem = {
      id: 'remote-id',
      url: 'https://dup.example.com/path',
      normalizedUrl: 'https://dup.example.com/path',
      title: 'Remote Title',
      folder: '',
      tags: ['remote-tag', 'shared'],
      note: 'Important remote note',
      deviceId: 'dev-b',
      createdAt: 1100,
      updatedAt: 1200,
      deletedAt: null,
    };

    const { convergedOps } = await mergeRemoteBookmarks([remoteDup], 'dev-a', 2000);
    const map = await getBookmarkMap();

    // remote-id has higher updatedAt (1200 > 1000), so it is keeper
    expect(map['remote-id'].deletedAt).toBeNull();
    expect(map['remote-id'].tags).toEqual(['remote-tag', 'shared', 'local-tag']);
    expect(map['remote-id'].folder).toBe('Work');
    expect(map['remote-id'].note).toBe('Important remote note');
    expect(map['remote-id'].updatedAt).toBe(2000);

    // local-id is soft-deleted
    expect(map['local-id'].deletedAt).toBe(2000);
    expect(map['local-id'].updatedAt).toBe(2000);

    expect(convergedOps.map((o) => o.id).sort()).toEqual(['local-id', 'remote-id']);
    const pendingOps = await getPendingBookmarkOps();
    expect(pendingOps['remote-id']).toBe(2000);
    expect(pendingOps['local-id']).toBe(2000);
  });
});

describe('queryBookmarks & sync cursor helpers', () => {
  it('filters by search, hierarchical folder, __uncategorized__, tag, and deleted flag', async () => {
    await upsertLocalBookmark(
      {
        id: '1',
        url: 'https://react.dev',
        title: 'React Docs',
        folder: 'Dev/Frontend',
        tags: ['react', 'ui'],
        note: 'Hooks guide',
      },
      'dev-a',
      1000
    );
    await upsertLocalBookmark(
      {
        id: '2',
        url: 'https://dotnet.microsoft.com',
        title: '.NET',
        folder: 'Dev/Backend',
        tags: ['csharp'],
        note: 'Minimal APIs',
      },
      'dev-a',
      2000
    );
    await upsertLocalBookmark(
      {
        id: '3',
        url: 'https://news.ycombinator.com',
        title: 'Hacker News',
        folder: '',
        tags: ['news'],
      },
      'dev-a',
      3000
    );
    await softDeleteLocalBookmark('2', 'dev-a', 4000);

    const active = await getAllBookmarks();
    expect(queryBookmarks(active, { folder: 'Dev' }).map((b) => b.id)).toEqual(['1']);
    expect(queryBookmarks(active, { folder: '__uncategorized__' }).map((b) => b.id)).toEqual(['3']);
    expect(queryBookmarks(active, { tag: 'UI' }).map((b) => b.id)).toEqual(['1']);
    expect(queryBookmarks(active, { search: 'hooks' }).map((b) => b.id)).toEqual(['1']);
    expect(queryBookmarks(active, { search: 'news' }).map((b) => b.id)).toEqual(['3']);

    const withDeleted = await getAllBookmarks({ includeDeleted: true });
    expect(
      queryBookmarks(withDeleted, { folder: 'Dev/Backend', includeDeleted: true }).map((b) => b.id)
    ).toEqual(['2']);
  });

  it('persists sync timestamp, webdav cursors, and compaction timestamp', async () => {
    expect(await getBookmarkLastSyncTimestamp()).toBe(0);
    await setBookmarkLastSyncTimestamp(12345);
    expect(await getBookmarkLastSyncTimestamp()).toBe(12345);

    expect(await getWebDavBookmarkCursors()).toEqual({});
    await setWebDavBookmarkCursors({ 'dev-b': 999 });
    expect(await getWebDavBookmarkCursors()).toEqual({ 'dev-b': 999 });
    await clearWebDavBookmarkCursors();
    expect(await getWebDavBookmarkCursors()).toEqual({});

    expect(await getWebDavBookmarkLastCompaction()).toBe(0);
    await setWebDavBookmarkLastCompaction(777);
    expect(await getWebDavBookmarkLastCompaction()).toBe(777);
  });
});
