import { afterEach, describe, expect, it } from 'bun:test';
import {
  encodeBasicAuth,
  ensureDirectories,
  joinWebDavUrl,
  mkcol,
  normalizeSyncPath,
  normalizeWebDavUrl,
  testWebDavConnection,
  WebDavHttpError,
} from '../webdav';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('webdavCore', () => {
  it('encodes Unicode Basic Auth safely', () => {
    const header = encodeBasicAuth('người_dùng', 'mật_khẩu_🔒');
    expect(header.startsWith('Basic ')).toBe(true);
    const b64 = header.slice(6);
    const binary = atob(b64);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const decoded = new TextDecoder().decode(bytes);
    expect(decoded).toBe('người_dùng:mật_khẩu_🔒');
  });

  it('normalizes WebDAV URLs, syncPaths, and joins segments with subpath', () => {
    expect(normalizeWebDavUrl('https://cloud.example.com/remote.php/dav/files/alice///')).toBe(
      'https://cloud.example.com/remote.php/dav/files/alice'
    );
    expect(() => normalizeWebDavUrl('ftp://example.com')).toThrow();
    expect(() => normalizeSyncPath('/../secret')).toThrow();
    expect(normalizeSyncPath('apps//browsersync/')).toBe('/apps/browsersync');
    expect(normalizeSyncPath('')).toBe('/browsersync');

    expect(
      joinWebDavUrl(
        'https://cloud.example.com/remote.php/dav/files/alice/',
        '/browsersync',
        'devices',
        'dev 1'
      )
    ).toBe('https://cloud.example.com/remote.php/dav/files/alice/browsersync/devices/dev%201');
  });

  it('handles mkcol 201, 405 and error statuses', async () => {
    globalThis.fetch = (async () => new Response(null, { status: 405 })) as unknown as typeof fetch;
    await expect(mkcol('https://dav.example.com/browsersync', 'Basic abc')).resolves.toBeUndefined();

    globalThis.fetch = (async () => new Response(null, { status: 401 })) as unknown as typeof fetch;
    await expect(mkcol('https://dav.example.com/browsersync', 'Basic abc')).rejects.toBeInstanceOf(
      WebDavHttpError
    );
  });

  it('ensureDirectories creates hierarchy sequentially from parent to child', async () => {
    const calls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(`${init?.method} ${String(input)}`);
      return new Response(null, { status: 201 });
    }) as unknown as typeof fetch;

    await ensureDirectories(
      {
        url: 'https://dav.example.com/dav/',
        username: 'alice',
        password: 'pw',
        syncPath: '/apps/browsersync',
      },
      'dev-1'
    );

    expect(calls).toEqual([
      'MKCOL https://dav.example.com/dav/apps',
      'MKCOL https://dav.example.com/dav/apps/browsersync',
      'MKCOL https://dav.example.com/dav/apps/browsersync/devices',
      'MKCOL https://dav.example.com/dav/apps/browsersync/devices/dev-1',
      'MKCOL https://dav.example.com/dav/apps/browsersync/devices/dev-1/deltas',
    ]);
  });

  it('testWebDavConnection returns structured results for success, 401, and network failure', async () => {
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PROPFIND') {
        return new Response('<d:multistatus xmlns:d="DAV:"/>', { status: 207 });
      }
      return new Response(null, { status: 201 });
    }) as unknown as typeof fetch;

    const okRes = await testWebDavConnection({
      url: 'https://dav.example.com/dav',
      username: 'alice',
      password: 'secret',
      syncPath: '/browsersync',
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.hostname).toBe('dav.example.com');

    globalThis.fetch = (async () => new Response(null, { status: 401 })) as unknown as typeof fetch;
    const authErr = await testWebDavConnection({
      url: 'https://dav.example.com/dav',
      username: 'alice',
      password: 'wrong',
      syncPath: '/browsersync',
    });
    expect(authErr.ok).toBe(false);
    expect(authErr.status).toBe(401);

    globalThis.fetch = (async () => {
      throw new Error('Network unreachable');
    }) as unknown as typeof fetch;
    const netErr = await testWebDavConnection({
      url: 'https://dav.example.com/dav',
      username: 'alice',
      password: 'secret',
      syncPath: '/browsersync',
    });
    expect(netErr.ok).toBe(false);
    expect(netErr.message).toContain('Network unreachable');
  });
});
