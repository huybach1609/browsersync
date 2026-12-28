import { beforeEach, describe, expect, it } from 'bun:test';
import {
  exportBookmarksToJson,
  exportBookmarksToNetscapeHtml,
  importBookmarksToLocal,
  parseBookmarksFromJson,
  parseBookmarksFromNetscapeHtml,
  parseImportedBookmarks,
} from '../bookmarkPortability';
import { getAllBookmarks, getPendingBookmarkOps } from '../bookmarkStorage';
import { translations } from '../i18n';
import { BookmarkItem } from '../types';

function createChromeStorageMock() {
  const store: Record<string, unknown> = {};
  let setCalls = 0;
  return {
    store,
    getSetCalls: () => setCalls,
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
          setCalls++;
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

function makeBookmarks(): BookmarkItem[] {
  return [
    {
      id: 'bm-1',
      url: 'https://react.dev/learn',
      normalizedUrl: 'https://react.dev/learn',
      title: 'React & "Hooks" <Guide>',
      folder: 'Dev/Frontend',
      tags: ['react', 'docs'],
      note: 'Read <carefully> & practice',
      deviceId: 'dev-a',
      createdAt: 1700000000000,
      updatedAt: 1700000005000,
      deletedAt: null,
    },
    {
      id: 'bm-2',
      url: 'https://news.ycombinator.com',
      normalizedUrl: 'https://news.ycombinator.com/',
      title: 'Hacker News',
      folder: '',
      tags: ['news'],
      note: '',
      deviceId: 'dev-a',
      createdAt: 1700000001000,
      updatedAt: 1700000001000,
      deletedAt: null,
    },
    {
      id: 'bm-deleted',
      url: 'https://deleted.example.com',
      normalizedUrl: 'https://deleted.example.com/',
      title: 'Deleted',
      folder: 'Trash',
      tags: [],
      note: '',
      deviceId: 'dev-a',
      createdAt: 1700000000000,
      updatedAt: 1700000002000,
      deletedAt: 1700000002000,
    },
  ];
}

describe('bookmarkPortability JSON & Netscape HTML', () => {
  it('round-trips active bookmarks via JSON and rejects invalid URLs', () => {
    const json = exportBookmarksToJson(makeBookmarks());
    const parsed = parseBookmarksFromJson(json);

    expect(parsed).toHaveLength(2);
    expect(parsed[0].url).toBe('https://react.dev/learn');
    expect(parsed[0].folder).toBe('Dev/Frontend');
    expect(parsed[0].tags).toEqual(['react', 'docs']);
    expect(parsed[0].note).toBe('Read <carefully> & practice');

    const rawArrayParsed = parseImportedBookmarks(
      JSON.stringify([
        { url: 'https://valid.example.com', title: 'Valid', tags: ['Ok'] },
        { url: 'javascript:alert(1)', title: 'Bad XSS' },
        { url: 'chrome://settings', title: 'Internal' },
      ]),
      'export.json'
    );
    expect(rawArrayParsed).toHaveLength(1);
    expect(rawArrayParsed[0].url).toBe('https://valid.example.com');
  });

  it('round-trips nested folders, tags, notes, and escaped entities via Netscape HTML', () => {
    const html = exportBookmarksToNetscapeHtml(makeBookmarks());
    expect(html).toContain('<!DOCTYPE NETSCAPE-Bookmark-file-1>');
    expect(html).toContain('&lt;Guide&gt;');
    expect(html).not.toContain('deleted.example.com');

    const parsed = parseBookmarksFromNetscapeHtml(html);
    expect(parsed).toHaveLength(2);

    const rootItem = parsed.find((b) => b.url === 'https://news.ycombinator.com');
    expect(rootItem?.folder).toBe('');
    expect(rootItem?.tags).toEqual(['news']);

    const nestedItem = parsed.find((b) => b.url === 'https://react.dev/learn');
    expect(nestedItem?.title).toBe('React & "Hooks" <Guide>');
    expect(nestedItem?.folder).toBe('Dev/Frontend');
    expect(nestedItem?.tags).toEqual(['react', 'docs']);
    expect(nestedItem?.note).toBe('Read <carefully> & practice');
  });

  it('rejects XSS scripts and unsafe schemes in Netscape HTML import', () => {
    const maliciousHtml = `
      <!DOCTYPE NETSCAPE-Bookmark-file-1>
      <DL><p>
        <DT><H3>Work</H3>
        <DL><p>
          <DT><A HREF="javascript:alert(1)">XSS 1</A>
          <DT><A HREF="data:text/html,<script>alert(1)</script>">XSS 2</A>
          <DT><A HREF="chrome://settings">Internal</A>
          <DT><A HREF="https://safe.example.com/docs" TAGS="security,web">Safe <script>alert(1)</script> Docs</A>
          <DD>Clean note
        </DL><p>
      </DL><p>
    `;

    const parsed = parseImportedBookmarks(maliciousHtml, 'bookmarks.html');
    expect(parsed).toHaveLength(1);
    expect(parsed[0].url).toBe('https://safe.example.com/docs');
    expect(parsed[0].folder).toBe('Work');
    expect(parsed[0].tags).toEqual(['security', 'web']);
    expect(parsed[0].note).toBe('Clean note');
  });

  it('importBookmarksToLocal persists imported bookmarks and pending ops in a single storage write', async () => {
    const entries = parseBookmarksFromJson(exportBookmarksToJson(makeBookmarks()));
    const res = await importBookmarksToLocal(entries, 'dev-import', 5000);

    expect(res).toEqual({ importedCount: 2, skippedCount: 0 });
    expect(mock.getSetCalls()).toBe(1);
    const stored = await getAllBookmarks();
    expect(stored).toHaveLength(2);
    const pending = await getPendingBookmarkOps();
    expect(Object.keys(pending)).toHaveLength(2);
  });
});

describe('i18n VI/EN key parity', () => {
  it('has identical translation keys in vi and en dictionaries', () => {
    const viKeys = Object.keys(translations.vi).sort();
    const enKeys = Object.keys(translations.en).sort();
    expect(viKeys).toEqual(enKeys);
  });
});
