import { describe, expect, it } from 'bun:test';
import { decodeXmlEntities, normalizeHrefPath, parsePropfindXml } from '../webdavXml';

describe('webdavXml', () => {
  it('decodes XML entities including numeric references', () => {
    expect(decodeXmlEntities('A &amp; B &lt;tag&gt; &quot;hi&quot; &#39;ok&#39; &#x20;')).toBe(
      'A & B <tag> "hi" \'ok\'  '
    );
  });

  it('normalizes relative and full URL hrefs safely', () => {
    expect(normalizeHrefPath('/remote.php/dav/files/alice/browsersync/')).toBe(
      '/remote.php/dav/files/alice/browsersync'
    );
    expect(
      normalizeHrefPath('https://cloud.example.com/remote.php/dav/files/alice/delta%201.json')
    ).toBe('/remote.php/dav/files/alice/delta 1.json');
    expect(normalizeHrefPath('/')).toBe('/');
  });

  it('parses Nextcloud d: prefixed PROPFIND XML and filters self-entry', () => {
    const xml = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:">
  <d:response>
    <d:href>/remote.php/dav/files/alice/browsersync/devices/</d:href>
    <d:propstat>
      <d:prop>
        <d:resourcetype><d:collection/></d:resourcetype>
        <d:getlastmodified>Thu, 24 Dec 2026 07:00:00 GMT</d:getlastmodified>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
  <d:response>
    <d:href>/remote.php/dav/files/alice/browsersync/devices/dev-a/</d:href>
    <d:propstat>
      <d:prop>
        <d:resourcetype><d:collection/></d:resourcetype>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
  <d:response>
    <d:href>/remote.php/dav/files/alice/browsersync/devices/info%20test.json</d:href>
    <d:propstat>
      <d:prop>
        <d:resourcetype/>
        <d:getcontentlength>128</d:getcontentlength>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
</d:multistatus>`;

    const entries = parsePropfindXml(
      xml,
      'https://cloud.example.com/remote.php/dav/files/alice/browsersync/devices'
    );

    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      name: 'dev-a',
      isCollection: true,
      path: '/remote.php/dav/files/alice/browsersync/devices/dev-a',
    });
    expect(entries[1]).toMatchObject({
      name: 'info test.json',
      isCollection: false,
      contentLength: 128,
    });
  });

  it('parses Apache/SabreDAV D: prefix and default namespace with multiple propstats', () => {
    const xml = `<?xml version="1.0" encoding="utf-8"?>
<multistatus xmlns="DAV:">
  <response>
    <href>https://dav.example.com/browsersync/devices/dev-b/deltas</href>
    <propstat>
      <prop><resourcetype><collection></collection></resourcetype></prop>
      <status>HTTP/1.1 200 OK</status>
    </propstat>
  </response>
  <response>
    <href>https://dav.example.com/browsersync/devices/dev-b/deltas/delta_1700000000.json</href>
    <propstat>
      <prop><getcontentlength>512</getcontentlength></prop>
      <status>HTTP/1.1 200 OK</status>
    </propstat>
    <propstat>
      <prop><resourcetype><collection/></resourcetype></prop>
      <status>HTTP/1.1 404 Not Found</status>
    </propstat>
  </response>
</multistatus>`;

    const entries = parsePropfindXml(
      xml,
      'https://dav.example.com/browsersync/devices/dev-b/deltas/'
    );

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      name: 'delta_1700000000.json',
      isCollection: false,
      contentLength: 512,
    });
  });

  it('handles self-closing tags with whitespace and attributes containing slashes', () => {
    const xml = `<?xml version="1.0" encoding="utf-8"?>
<d:multistatus xmlns:d="DAV:" xmlns:x="http://example.com/ns">
  <d:response>
    <d:href xmlns:x="http://example.com/ns">/dav/file1.json</d:href>
    <d:propstat>
      <d:prop>
        <d:getcontentlength />
        <d:getlastmodified>Wed, 01 Jan 2025 00:00:00 GMT</d:getlastmodified>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
  <d:response>
    <d:href>/dav/file2.json</d:href>
    <d:propstat>
      <d:prop>
        <d:getcontentlength>99</d:getcontentlength>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </propstat>
  </d:response>
</multistatus>`;

    const entries = parsePropfindXml(xml);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      name: 'file1.json',
      contentLength: undefined,
      lastModified: 'Wed, 01 Jan 2025 00:00:00 GMT',
    });
    expect(entries[1]).toMatchObject({
      name: 'file2.json',
      contentLength: 99,
    });
  });
});
