import {
  normalizeBookmarkFolder,
  normalizeBookmarkTags,
  normalizeBookmarkUrl,
  upsertLocalBookmarksBatch,
} from './bookmarkStorage';
import { BookmarkItem } from './types';

export interface ImportedBookmarkEntry {
  url: string;
  title: string;
  folder: string;
  tags: string[];
  note: string;
  createdAt?: number;
  updatedAt?: number;
}

interface FolderTreeNode {
  children: Map<string, FolderTreeNode>;
  bookmarks: BookmarkItem[];
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function decodeHtmlEntities(text: string): string {
  return text.replace(
    /&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos|#39);/g,
    (_, entity: string) => {
      switch (entity) {
        case 'amp':
          return '&';
        case 'lt':
          return '<';
        case 'gt':
          return '>';
        case 'quot':
          return '"';
        case 'apos':
        case '#39':
          return "'";
        default: {
          const code = entity.startsWith('#x')
            ? Number.parseInt(entity.slice(2), 16)
            : Number.parseInt(entity.slice(1), 10);
          return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : `&${entity};`;
        }
      }
    }
  );
}

/**
 * Exports active bookmarks to a structured JSON string.
 */
export function exportBookmarksToJson(bookmarks: BookmarkItem[]): string {
  const active = bookmarks.filter((b) => !b.deletedAt);
  return JSON.stringify(
    {
      format: 'browsersync-bookmarks',
      version: 1,
      exportedAt: new Date().toISOString(),
      items: active.map((b) => ({
        url: b.url,
        title: b.title,
        folder: b.folder,
        tags: b.tags,
        note: b.note,
        createdAt: b.createdAt,
        updatedAt: b.updatedAt,
      })),
    },
    null,
    2
  );
}

/**
 * Exports active bookmarks to standard Netscape Bookmark HTML format
 * compatible with Chrome, Firefox, and Edge.
 */
export function exportBookmarksToNetscapeHtml(bookmarks: BookmarkItem[]): string {
  const active = bookmarks.filter((b) => !b.deletedAt);
  const root: FolderTreeNode = { children: new Map(), bookmarks: [] };

  for (const bm of active) {
    const folderPath = normalizeBookmarkFolder(bm.folder);
    if (!folderPath) {
      root.bookmarks.push(bm);
      continue;
    }
    const segments = folderPath.split('/').filter(Boolean);
    let current = root;
    for (const seg of segments) {
      let next = current.children.get(seg);
      if (!next) {
        next = { children: new Map(), bookmarks: [] };
        current.children.set(seg, next);
      }
      current = next;
    }
    current.bookmarks.push(bm);
  }

  const lines: string[] = [
    '<!DOCTYPE NETSCAPE-Bookmark-file-1>',
    '<!-- This is an automatically generated file.',
    '     It will be read and overwritten.',
    '     DO NOT EDIT! -->',
    '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
    '<TITLE>Bookmarks</TITLE>',
    '<H1>Bookmarks</H1>',
    '<DL><p>',
  ];

  const renderBookmark = (bm: BookmarkItem, indent: string) => {
    const addDate = Math.floor((bm.createdAt || Date.now()) / 1000);
    const tagsAttr = bm.tags.length > 0 ? ` TAGS="${escapeHtml(bm.tags.join(','))}"` : '';
    const href = escapeHtml(bm.url);
    const title = escapeHtml(bm.title || bm.url);
    lines.push(`${indent}<DT><A HREF="${href}" ADD_DATE="${addDate}"${tagsAttr}>${title}</A>`);
    if (bm.note.trim()) {
      lines.push(`${indent}<DD>${escapeHtml(bm.note.trim())}`);
    }
  };

  const renderFolder = (node: FolderTreeNode, indent: string) => {
    for (const bm of node.bookmarks) {
      renderBookmark(bm, indent);
    }
    const sortedFolders = Array.from(node.children.entries()).sort(([a], [b]) =>
      a.localeCompare(b)
    );
    for (const [name, child] of sortedFolders) {
      lines.push(`${indent}<DT><H3>${escapeHtml(name)}</H3>`);
      lines.push(`${indent}<DL><p>`);
      renderFolder(child, indent + '    ');
      lines.push(`${indent}</DL><p>`);
    }
  };

  renderFolder(root, '    ');
  lines.push('</DL><p>');
  return lines.join('\n') + '\n';
}

function deduplicateImportedEntries(entries: ImportedBookmarkEntry[]): ImportedBookmarkEntry[] {
  const byNormalized = new Map<string, ImportedBookmarkEntry>();
  for (const entry of entries) {
    const normalized = normalizeBookmarkUrl(entry.url);
    if (!normalized) continue;
    if (!byNormalized.has(normalized)) {
      byNormalized.set(normalized, entry);
    }
  }
  return Array.from(byNormalized.values());
}

/**
 * Parses bookmarks from BrowserSync JSON export (object with `items` or raw array).
 */
export function parseBookmarksFromJson(rawText: string): ImportedBookmarkEntry[] {
  const parsed = JSON.parse(rawText) as unknown;
  const rawList = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { items?: unknown }).items)
      ? (parsed as { items: unknown[] }).items
      : null;

  if (!rawList) {
    throw new Error('Invalid bookmark JSON format');
  }

  const entries: ImportedBookmarkEntry[] = [];
  for (const raw of rawList) {
    if (!raw || typeof raw !== 'object') continue;
    const obj = raw as Record<string, unknown>;
    const rawUrl = typeof obj.url === 'string' ? obj.url.trim() : '';
    const normalized = normalizeBookmarkUrl(rawUrl);
    if (!normalized) continue;

    const title = typeof obj.title === 'string' ? obj.title.trim() : '';
    const folder = normalizeBookmarkFolder(typeof obj.folder === 'string' ? obj.folder : '');
    const tags = normalizeBookmarkTags(
      Array.isArray(obj.tags) ? obj.tags.filter((t): t is string => typeof t === 'string') : []
    );
    const note = typeof obj.note === 'string' ? obj.note : '';
    const createdAt =
      typeof obj.createdAt === 'number' && Number.isFinite(obj.createdAt) && obj.createdAt > 0
        ? obj.createdAt
        : undefined;
    const updatedAt =
      typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) && obj.updatedAt > 0
        ? obj.updatedAt
        : undefined;

    entries.push({
      url: rawUrl,
      title: title || normalized,
      folder,
      tags,
      note,
      createdAt,
      updatedAt,
    });
  }

  return deduplicateImportedEntries(entries);
}

function getHtmlAttr(attrs: string, attrName: string): string {
  const regex = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const match = regex.exec(attrs);
  if (!match) return '';
  return decodeHtmlEntities(match[1] ?? match[2] ?? match[3] ?? '');
}

/**
 * Pure string/token parser for Netscape Bookmark HTML.
 * Never executes scripts or uses DOM/innerHTML, and rejects non-http/https URLs.
 */
export function parseBookmarksFromNetscapeHtml(rawHtml: string): ImportedBookmarkEntry[] {
  const entries: ImportedBookmarkEntry[] = [];
  const folderStack: string[] = [];
  let pendingFolderName: string | null = null;
  let lastEntry: ImportedBookmarkEntry | null = null;

  const tokenRegex =
    /<(h3)\b[^>]*>([\s\S]*?)<\/h3>|<(dl)\b[^>]*>|<(\/dl)\b[^>]*>|<(a)\b([^>]*)>([\s\S]*?)<\/a>|<(dd)\b[^>]*>([\s\S]*?)(?=<(?:dt|dd|\/dl|h3|p)\b|$)/gi;

  let match: RegExpExecArray | null;
  while ((match = tokenRegex.exec(rawHtml)) !== null) {
    if (match[1]) {
      // <H3>Folder Name</H3>
      const rawFolder = decodeHtmlEntities(match[2].replace(/<[^>]*>/g, '')).trim();
      pendingFolderName = rawFolder || null;
      lastEntry = null;
      continue;
    }

    if (match[3]) {
      // <DL>
      if (pendingFolderName !== null) {
        folderStack.push(pendingFolderName);
        pendingFolderName = null;
      } else {
        // Root <DL> or unnamed <DL>
        folderStack.push('');
      }
      lastEntry = null;
      continue;
    }

    if (match[4]) {
      // </DL>
      if (folderStack.length > 0) {
        folderStack.pop();
      }
      pendingFolderName = null;
      lastEntry = null;
      continue;
    }

    if (match[5]) {
      // <A HREF="...">Title</A>
      const attrs = match[6] || '';
      const rawHref = getHtmlAttr(attrs, 'href').trim();
      const normalized = normalizeBookmarkUrl(rawHref);
      if (!normalized) {
        lastEntry = null;
        continue;
      }

      const rawTitle = decodeHtmlEntities(match[7].replace(/<[^>]*>/g, '')).trim();
      const rawTags = getHtmlAttr(attrs, 'tags');
      const addDateStr = getHtmlAttr(attrs, 'add_date');
      const addDateSec = Number(addDateStr);
      const createdAt =
        Number.isFinite(addDateSec) && addDateSec > 0 ? Math.round(addDateSec * 1000) : undefined;

      const folder = normalizeBookmarkFolder(folderStack.filter(Boolean).join('/'));
      const tags = normalizeBookmarkTags(rawTags ? rawTags.split(',') : []);

      const entry: ImportedBookmarkEntry = {
        url: rawHref,
        title: rawTitle || normalized,
        folder,
        tags,
        note: '',
        createdAt,
        updatedAt: createdAt,
      };
      entries.push(entry);
      lastEntry = entry;
      continue;
    }

    if (match[8] && lastEntry) {
      // <DD>Note
      const rawNote = decodeHtmlEntities(match[9].replace(/<[^>]*>/g, '')).trim();
      if (rawNote) {
        lastEntry.note = rawNote;
      }
      lastEntry = null;
    }
  }

  return deduplicateImportedEntries(entries);
}

export function parseImportedBookmarks(
  content: string,
  filename?: string
): ImportedBookmarkEntry[] {
  const trimmed = (content || '').trim();
  const lowerName = (filename || '').toLowerCase();

  if (lowerName.endsWith('.json') || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return parseBookmarksFromJson(trimmed);
  }
  return parseBookmarksFromNetscapeHtml(trimmed);
}

export async function importBookmarksToLocal(
  entries: ImportedBookmarkEntry[],
  deviceId: string,
  now?: number
): Promise<{ importedCount: number; skippedCount: number }> {
  return upsertLocalBookmarksBatch(
    entries.map((entry) => ({
      url: entry.url,
      title: entry.title,
      folder: entry.folder,
      tags: entry.tags,
      note: entry.note,
    })),
    deviceId,
    now
  );
}
