import { beforeEach, describe, expect, it } from 'bun:test';
import {
  clearWebDavCursors,
  getPendingQueue,
  getSettings,
  getWebDavCursors,
  getWebDavLastCompaction,
  isWebDavConfigured,
  removePendingItems,
  saveSettings,
  setWebDavCursors,
  setWebDavLastCompaction,
} from '../storage';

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

describe('storage WebDAV extensions', () => {
  it('provides backward-compatible defaults for legacy backend profiles', async () => {
    mock.store['browsersync_settings'] = {
      serverUrl: 'https://sync.example.com',
      token: 'jwt-123',
      username: 'alice',
      deviceId: 'dev-1',
      deviceName: 'Work Laptop',
      syncIntervalMinutes: 5,
    };

    const settings = await getSettings();
    expect(settings.syncMode).toBe('backend');
    expect(settings.token).toBe('jwt-123');
    expect(settings.username).toBe('alice');
    expect(settings.serverUrl).toBe('https://sync.example.com');
    expect(settings.webdav).toEqual({
      url: '',
      username: '',
      password: '',
      syncPath: '/browsersync',
    });
  });

  it('merges partial webdav updates without losing existing fields', async () => {
    await saveSettings({
      syncMode: 'webdav',
      webdav: {
        url: 'https://dav.example.com/remote.php/dav/files/alice',
        username: 'alice',
        password: 'app-password',
        syncPath: '/custom-sync',
      },
    });

    const updated = await saveSettings({
      webdav: {
        url: 'https://next.example.com/dav',
      },
    });

    expect(updated.syncMode).toBe('webdav');
    expect(updated.webdav).toEqual({
      url: 'https://next.example.com/dav',
      username: 'alice',
      password: 'app-password',
      syncPath: '/custom-sync',
    });
  });

  it('validates isWebDavConfigured correctly', () => {
    expect(
      isWebDavConfigured({
        webdav: {
          url: 'https://dav.example.com/dav/',
          username: 'alice',
          password: 'secret',
          syncPath: '/browsersync',
        },
      })
    ).toBe(true);

    expect(
      isWebDavConfigured({
        webdav: {
          url: 'ftp://dav.example.com/dav/',
          username: 'alice',
          password: 'secret',
          syncPath: '/browsersync',
        },
      })
    ).toBe(false);

    expect(
      isWebDavConfigured({
        webdav: {
          url: 'https://dav.example.com/dav/',
          username: '   ',
          password: 'secret',
          syncPath: '/browsersync',
        },
      })
    ).toBe(false);

    expect(
      isWebDavConfigured({
        webdav: {
          url: 'https://dav.example.com/dav/',
          username: 'alice',
          password: '',
          syncPath: '/browsersync',
        },
      })
    ).toBe(false);
  });

  it('manages per-device cursors and filters invalid values', async () => {
    expect(await getWebDavCursors()).toEqual({});

    mock.store['browsersync_webdav_cursors'] = {
      'dev-a': 1700000000000,
      'dev-bad-neg': -5,
      'dev-bad-str': '123',
      'dev-bad-nan': Number.NaN,
    };
    expect(await getWebDavCursors()).toEqual({ 'dev-a': 1700000000000 });

    await setWebDavCursors({ 'dev-a': 1700000001000, 'dev-b': 1700000002000 });
    expect(await getWebDavCursors()).toEqual({
      'dev-a': 1700000001000,
      'dev-b': 1700000002000,
    });

    await clearWebDavCursors();
    expect(await getWebDavCursors()).toEqual({});
  });

  it('manages compaction timestamp', async () => {
    expect(await getWebDavLastCompaction()).toBe(0);
    await setWebDavLastCompaction(1700000005000);
    expect(await getWebDavLastCompaction()).toBe(1700000005000);
  });

  it('rejects syncPath containing path traversal segments in isWebDavConfigured', () => {
    expect(
      isWebDavConfigured({
        webdav: {
          url: 'https://dav.example.com/dav/',
          username: 'alice',
          password: 'secret',
          syncPath: '/../outside',
        },
      })
    ).toBe(false);
  });

  it('removePendingItems removes only matched items and preserves concurrently added items', async () => {
    mock.store['browsersync_pending_queue'] = [
      { url: 'https://a.example.com', visitTime: 100 },
      { url: 'https://b.example.com', visitTime: 200 },
      { url: 'https://c.example.com', visitTime: 300 },
    ];

    await removePendingItems([
      { url: 'https://a.example.com', visitTime: 100 },
      { url: 'https://b.example.com', visitTime: 200 },
    ]);

    expect(await getPendingQueue()).toEqual([
      { url: 'https://c.example.com', visitTime: 300 },
    ]);
  });
});
