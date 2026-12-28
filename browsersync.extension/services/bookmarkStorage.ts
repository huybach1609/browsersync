import { BookmarkItem, WebDavDeviceCursors } from './types';

export const BOOKMARKS_STORAGE_KEY = 'browsersync_bookmarks';
export const BOOKMARK_PENDING_OPS_KEY = 'browsersync_bookmark_pending_ops';
export const BOOKMARK_LAST_SYNC_KEY = 'browsersync_bookmark_last_sync';
export const WEBDAV_BOOKMARK_CURSORS_KEY = 'browsersync_webdav_bookmark_cursors';
export const WEBDAV_BOOKMARK_COMPACTION_KEY = 'browsersync_webdav_bookmark_last_compaction';

export const BOOKMARK_MAX_TAGS = 20;
export const BOOKMARK_TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export interface UpsertBookmarkInput {
  id?: string;
  url: string;
  title?: string;
  folder?: string;
  tags?: string[];
  note?: string;
  faviconUrl?: string;
}

export interface BookmarkQueryFilter {
  search?: string;
  folder?: string;
  tag?: string;
  includeDeleted?: boolean;
}

function generateUUID(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/**
 * Normalizes a bookmark URL for deduplication and validation.
 * Only accepts http: and https: URLs; returns null for internal or invalid URLs.
 */
export function normalizeBookmarkUrl(rawUrl: string): string | null {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  const cleanPath = parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, '') || '/' : '/';
  const cleanHash = parsed.hash.length > 1 ? parsed.hash : '';

  return `${parsed.protocol}//${parsed.host}${cleanPath}${parsed.search}${cleanHash}`;
}

/**
 * Normalizes folder paths using forward slashes without leading/trailing slashes.
 */
export function normalizeBookmarkFolder(rawFolder?: string): string {
  if (!rawFolder) return '';
  return rawFolder
    .replace(/\\/g, '/')
    .split('/')
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0)
    .join('/');
}

/**
 * Normalizes bookmark tags: trim, lowercase, deduplicate preserving order, max 20.
 */
export function normalizeBookmarkTags(rawTags?: string[]): string[] {
  if (!Array.isArray(rawTags)) return [];
  const seen = new Set<string>();
  const result: string[] = [];

  for (const raw of rawTags) {
    if (typeof raw !== 'string') continue;
    const tag = raw.trim().toLowerCase();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    result.push(tag);
    if (result.length >= BOOKMARK_MAX_TAGS) break;
  }

  return result;
}

/**
 * Deterministic Last-Write-Wins comparison using (updatedAt, ordinal deviceId).
 */
export function isIncomingBookmarkNewer(
  incoming: Pick<BookmarkItem, 'updatedAt' | 'deviceId'>,
  existing: Pick<BookmarkItem, 'updatedAt' | 'deviceId'>
): boolean {
  if (incoming.updatedAt !== existing.updatedAt) {
    return incoming.updatedAt > existing.updatedAt;
  }
  return (incoming.deviceId || '') > (existing.deviceId || '');
}

/**
 * Validates and normalizes a raw bookmark object. Returns null if id or URL is invalid.
 */
export function sanitizeBookmarkItem(
  raw: Partial<BookmarkItem> | null | undefined,
  fallbackDeviceId = '',
  fallbackNow = Date.now()
): BookmarkItem | null {
  if (!raw || typeof raw !== 'object') return null;

  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id) return null;

  const rawUrl = typeof raw.url === 'string' ? raw.url.trim() : '';
  const normalizedUrl = normalizeBookmarkUrl(rawUrl);
  if (!normalizedUrl) return null;

  const createdAt =
    typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) && raw.createdAt > 0
      ? raw.createdAt
      : fallbackNow;
  const updatedAt =
    typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) && raw.updatedAt > 0
      ? raw.updatedAt
      : createdAt;
  const deletedAt =
    typeof raw.deletedAt === 'number' && Number.isFinite(raw.deletedAt) && raw.deletedAt > 0
      ? raw.deletedAt
      : null;

  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  const folder = normalizeBookmarkFolder(typeof raw.folder === 'string' ? raw.folder : '');
  const tags = normalizeBookmarkTags(raw.tags);
  const note = typeof raw.note === 'string' ? raw.note : '';
  const faviconUrl =
    typeof raw.faviconUrl === 'string' && raw.faviconUrl.trim()
      ? raw.faviconUrl.trim()
      : undefined;
  const deviceId =
    typeof raw.deviceId === 'string' && raw.deviceId.trim()
      ? raw.deviceId.trim()
      : fallbackDeviceId;

  const item: BookmarkItem = {
    id,
    url: rawUrl,
    normalizedUrl,
    title: title || normalizedUrl,
    folder,
    tags,
    note,
    deviceId,
    createdAt,
    updatedAt,
    deletedAt,
  };

  if (faviconUrl !== undefined) {
    item.faviconUrl = faviconUrl;
  }

  return item;
}

function sortBookmarksDesc(a: BookmarkItem, b: BookmarkItem): number {
  if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
  if (a.createdAt !== b.createdAt) return b.createdAt - a.createdAt;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

export async function getBookmarkMap(): Promise<Record<string, BookmarkItem>> {
  const data = await chrome.storage.local.get(BOOKMARKS_STORAGE_KEY);
  const raw = data[BOOKMARKS_STORAGE_KEY];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }

  const map: Record<string, BookmarkItem> = {};
  for (const [id, entry] of Object.entries(raw as Record<string, Partial<BookmarkItem>>)) {
    const sanitized = sanitizeBookmarkItem({ ...entry, id });
    if (sanitized) {
      map[sanitized.id] = sanitized;
    }
  }
  return map;
}

export async function getAllBookmarks(options?: {
  includeDeleted?: boolean;
}): Promise<BookmarkItem[]> {
  const map = await getBookmarkMap();
  const includeDeleted = Boolean(options?.includeDeleted);
  return Object.values(map)
    .filter((item) => includeDeleted || !item.deletedAt)
    .sort(sortBookmarksDesc);
}

export async function findActiveBookmarkByUrl(rawUrl: string): Promise<BookmarkItem | null> {
  const normalized = normalizeBookmarkUrl(rawUrl);
  if (!normalized) return null;

  const map = await getBookmarkMap();
  const matches = Object.values(map)
    .filter((item) => !item.deletedAt && item.normalizedUrl === normalized)
    .sort(sortBookmarksDesc);

  return matches[0] ?? null;
}

export async function getPendingBookmarkOps(): Promise<Record<string, number>> {
  const data = await chrome.storage.local.get(BOOKMARK_PENDING_OPS_KEY);
  const raw = data[BOOKMARK_PENDING_OPS_KEY];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }

  const ops: Record<string, number> = {};
  for (const [id, ts] of Object.entries(raw as Record<string, unknown>)) {
    if (id && typeof ts === 'number' && Number.isFinite(ts) && ts > 0) {
      ops[id] = ts;
    }
  }
  return ops;
}

/**
 * Captures pending bookmark items along with the exact ackedOps snapshot
 * so concurrent edits made during an async sync are never accidentally acked.
 */
export async function getPendingBookmarkItems(): Promise<{
  items: BookmarkItem[];
  ackedOps: Record<string, number>;
}> {
  const [map, pendingOps] = await Promise.all([getBookmarkMap(), getPendingBookmarkOps()]);
  const items: BookmarkItem[] = [];
  const ackedOps: Record<string, number> = {};

  for (const [id, ts] of Object.entries(pendingOps)) {
    const item = map[id];
    if (item) {
      items.push(item);
      ackedOps[id] = ts;
    }
  }

  return { items, ackedOps };
}

/**
 * Acknowledges synced pending operations safely by only removing entries whose
 * pending timestamp is <= the timestamp captured before the sync started.
 */
export async function ackPendingBookmarkOps(
  ackedOps: Record<string, number>
): Promise<void> {
  const entries = Object.entries(ackedOps);
  if (entries.length === 0) return;

  const current = await getPendingBookmarkOps();
  let changed = false;

  for (const [id, ackedTs] of entries) {
    if (current[id] !== undefined && current[id] <= ackedTs) {
      delete current[id];
      changed = true;
    }
  }

  if (changed) {
    await chrome.storage.local.set({ [BOOKMARK_PENDING_OPS_KEY]: current });
  }
}

export async function upsertLocalBookmark(
  input: UpsertBookmarkInput,
  deviceId: string,
  now?: number
): Promise<BookmarkItem> {
  const rawUrl = (input.url || '').trim();
  const normalizedUrl = normalizeBookmarkUrl(rawUrl);
  if (!normalizedUrl) {
    throw new Error('URL bookmark không hợp lệ (chỉ hỗ trợ http:// hoặc https://)');
  }

  const [map, pendingOps] = await Promise.all([getBookmarkMap(), getPendingBookmarkOps()]);
  const requestedId = input.id?.trim();

  let existing: BookmarkItem | undefined = requestedId ? map[requestedId] : undefined;
  if (!existing) {
    existing = Object.values(map).find(
      (item) => !item.deletedAt && item.normalizedUrl === normalizedUrl
    );
  }

  const baseNow = now ?? Date.now();
  const ts = existing ? Math.max(baseNow, existing.updatedAt + 1) : baseNow;

  const item: BookmarkItem = {
    id: existing?.id ?? (requestedId || generateUUID()),
    url: rawUrl,
    normalizedUrl,
    title:
      input.title !== undefined
        ? input.title.trim() || existing?.title || normalizedUrl
        : existing?.title || normalizedUrl,
    folder:
      input.folder !== undefined
        ? normalizeBookmarkFolder(input.folder)
        : existing?.folder ?? '',
    tags:
      input.tags !== undefined
        ? normalizeBookmarkTags(input.tags)
        : existing?.tags ?? [],
    note: input.note !== undefined ? input.note : existing?.note ?? '',
    deviceId,
    createdAt: existing?.createdAt ?? ts,
    updatedAt: ts,
    deletedAt: null,
  };

  if (input.faviconUrl !== undefined) {
    const cleanFavicon = input.faviconUrl.trim();
    if (cleanFavicon) item.faviconUrl = cleanFavicon;
  } else if (existing?.faviconUrl) {
    item.faviconUrl = existing.faviconUrl;
  }

  map[item.id] = item;
  pendingOps[item.id] = ts;

  await chrome.storage.local.set({
    [BOOKMARKS_STORAGE_KEY]: map,
    [BOOKMARK_PENDING_OPS_KEY]: pendingOps,
  });

  return item;
}

/**
 * Batch-upserts multiple bookmarks with a single storage read and a single storage write.
 */
export async function upsertLocalBookmarksBatch(
  inputs: UpsertBookmarkInput[],
  deviceId: string,
  now?: number
): Promise<{ importedCount: number; skippedCount: number }> {
  if (inputs.length === 0) {
    return { importedCount: 0, skippedCount: 0 };
  }

  const [map, pendingOps] = await Promise.all([getBookmarkMap(), getPendingBookmarkOps()]);
  const activeByNormalizedUrl = new Map<string, BookmarkItem>();
  for (const existing of Object.values(map)) {
    if (!existing.deletedAt && !activeByNormalizedUrl.has(existing.normalizedUrl)) {
      activeByNormalizedUrl.set(existing.normalizedUrl, existing);
    }
  }

  const baseNow = now ?? Date.now();
  let importedCount = 0;
  let skippedCount = 0;

  for (let i = 0; i < inputs.length; i++) {
    const input = inputs[i];
    const rawUrl = (input.url || '').trim();
    const normalizedUrl = normalizeBookmarkUrl(rawUrl);
    if (!normalizedUrl) {
      skippedCount++;
      continue;
    }

    const requestedId = input.id?.trim();
    const existing =
      (requestedId ? map[requestedId] : undefined) ?? activeByNormalizedUrl.get(normalizedUrl);
    const candidateNow = baseNow + i;
    const ts = existing ? Math.max(candidateNow, existing.updatedAt + 1) : candidateNow;

    const item: BookmarkItem = {
      id: existing?.id ?? (requestedId || generateUUID()),
      url: rawUrl,
      normalizedUrl,
      title:
        input.title !== undefined
          ? input.title.trim() || existing?.title || normalizedUrl
          : existing?.title || normalizedUrl,
      folder:
        input.folder !== undefined
          ? normalizeBookmarkFolder(input.folder)
          : existing?.folder ?? '',
      tags:
        input.tags !== undefined
          ? normalizeBookmarkTags(input.tags)
          : existing?.tags ?? [],
      note: input.note !== undefined ? input.note : existing?.note ?? '',
      deviceId,
      createdAt: existing?.createdAt ?? ts,
      updatedAt: ts,
      deletedAt: null,
    };

    if (input.faviconUrl !== undefined) {
      const cleanFavicon = input.faviconUrl.trim();
      if (cleanFavicon) item.faviconUrl = cleanFavicon;
    } else if (existing?.faviconUrl) {
      item.faviconUrl = existing.faviconUrl;
    }

    map[item.id] = item;
    activeByNormalizedUrl.set(normalizedUrl, item);
    pendingOps[item.id] = ts;
    importedCount++;
  }

  if (importedCount > 0) {
    await chrome.storage.local.set({
      [BOOKMARKS_STORAGE_KEY]: map,
      [BOOKMARK_PENDING_OPS_KEY]: pendingOps,
    });
  }

  return { importedCount, skippedCount };
}

export async function softDeleteLocalBookmark(
  id: string,
  deviceId: string,
  now?: number
): Promise<BookmarkItem | null> {
  const [map, pendingOps] = await Promise.all([getBookmarkMap(), getPendingBookmarkOps()]);
  const existing = map[id];
  if (!existing) return null;

  const ts = Math.max(now ?? Date.now(), existing.updatedAt + 1);
  const updated: BookmarkItem = {
    ...existing,
    deviceId,
    updatedAt: ts,
    deletedAt: ts,
  };

  map[id] = updated;
  pendingOps[id] = ts;

  await chrome.storage.local.set({
    [BOOKMARKS_STORAGE_KEY]: map,
    [BOOKMARK_PENDING_OPS_KEY]: pendingOps,
  });

  return updated;
}

export async function restoreLocalBookmark(
  id: string,
  deviceId: string,
  now?: number
): Promise<BookmarkItem | null> {
  const [map, pendingOps] = await Promise.all([getBookmarkMap(), getPendingBookmarkOps()]);
  const existing = map[id];
  if (!existing) return null;

  const ts = Math.max(now ?? Date.now(), existing.updatedAt + 1);
  const updated: BookmarkItem = {
    ...existing,
    deviceId,
    updatedAt: ts,
    deletedAt: null,
  };

  map[id] = updated;
  pendingOps[id] = ts;

  await chrome.storage.local.set({
    [BOOKMARKS_STORAGE_KEY]: map,
    [BOOKMARK_PENDING_OPS_KEY]: pendingOps,
  });

  return updated;
}

/**
 * Merges remote bookmarks using deterministic LWW on (updatedAt, deviceId),
 * then converges any offline duplicate active URLs onto a single keeper record.
 */
export async function mergeRemoteBookmarks(
  remoteItems: BookmarkItem[],
  localDeviceId: string,
  now?: number
): Promise<{ mergedCount: number; convergedOps: BookmarkItem[] }> {
  const baseNow = now ?? Date.now();
  const [map, pendingOps] = await Promise.all([getBookmarkMap(), getPendingBookmarkOps()]);

  let mergedCount = 0;
  let mapDirty = false;

  // Pass 1: ID-level deterministic LWW
  for (const rawRemote of remoteItems) {
    const remote = sanitizeBookmarkItem(rawRemote, rawRemote?.deviceId || '', baseNow);
    if (!remote) continue;

    const local = map[remote.id];
    if (!local || isIncomingBookmarkNewer(remote, local)) {
      map[remote.id] = remote;
      mergedCount++;
      mapDirty = true;
    }
  }

  // Pass 2: Offline duplicate normalizedUrl convergence among active records
  const activeByUrl = new Map<string, BookmarkItem[]>();
  for (const item of Object.values(map)) {
    if (item.deletedAt) continue;
    const list = activeByUrl.get(item.normalizedUrl);
    if (list) {
      list.push(item);
    } else {
      activeByUrl.set(item.normalizedUrl, [item]);
    }
  }

  const convergedOps: BookmarkItem[] = [];
  for (const group of activeByUrl.values()) {
    if (group.length <= 1) continue;

    // Pick keeper with highest (updatedAt, ordinal deviceId)
    let keeper = group[0];
    for (let i = 1; i < group.length; i++) {
      if (isIncomingBookmarkNewer(group[i], keeper)) {
        keeper = group[i];
      }
    }
    const losers = group.filter((item) => item.id !== keeper.id);

    const mergedTags = normalizeBookmarkTags([
      ...keeper.tags,
      ...losers.flatMap((l) => l.tags),
    ]);
    const keeperNote = keeper.note.trim()
      ? keeper.note
      : losers.find((l) => l.note.trim().length > 0)?.note ?? keeper.note;
    const keeperFolder = keeper.folder
      ? keeper.folder
      : losers.find((l) => l.folder.length > 0)?.folder ?? keeper.folder;

    const maxGroupUpdatedAt = Math.max(keeper.updatedAt, ...losers.map((l) => l.updatedAt));
    const convergeTs = Math.max(baseNow, maxGroupUpdatedAt + 1);

    const keeperMetadataChanged =
      keeperTagsDiffer(keeper.tags, mergedTags) ||
      keeperNote !== keeper.note ||
      keeperFolder !== keeper.folder;

    if (keeperMetadataChanged) {
      const updatedKeeper: BookmarkItem = {
        ...keeper,
        tags: mergedTags,
        note: keeperNote,
        folder: keeperFolder,
        deviceId: localDeviceId,
        updatedAt: convergeTs,
      };
      map[updatedKeeper.id] = updatedKeeper;
      pendingOps[updatedKeeper.id] = convergeTs;
      convergedOps.push(updatedKeeper);
      mapDirty = true;
    }

    for (const loser of losers) {
      const tombstone: BookmarkItem = {
        ...loser,
        deviceId: localDeviceId,
        updatedAt: convergeTs,
        deletedAt: convergeTs,
      };
      map[tombstone.id] = tombstone;
      pendingOps[tombstone.id] = convergeTs;
      convergedOps.push(tombstone);
      mapDirty = true;
    }
  }

  if (mapDirty) {
    if (convergedOps.length > 0) {
      await chrome.storage.local.set({
        [BOOKMARKS_STORAGE_KEY]: map,
        [BOOKMARK_PENDING_OPS_KEY]: pendingOps,
      });
    } else {
      await chrome.storage.local.set({
        [BOOKMARKS_STORAGE_KEY]: map,
      });
    }
  }

  return { mergedCount, convergedOps };
}

function keeperTagsDiffer(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return true;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return true;
  }
  return false;
}

/**
 * Filters bookmarks in-memory by search query, folder (exact or prefix / __uncategorized__),
 * tag, and deleted status.
 */
export function queryBookmarks(
  bookmarks: BookmarkItem[],
  filter: BookmarkQueryFilter
): BookmarkItem[] {
  const includeDeleted = Boolean(filter.includeDeleted);
  const rawFolder = filter.folder?.trim() ?? '';
  const isUncategorized = rawFolder === '__uncategorized__';
  const normFolder = isUncategorized ? '' : normalizeBookmarkFolder(rawFolder);
  const normTag = filter.tag ? filter.tag.trim().toLowerCase() : '';
  const search = filter.search ? filter.search.trim().toLowerCase() : '';

  return bookmarks.filter((item) => {
    if (!includeDeleted && item.deletedAt) return false;

    if (isUncategorized) {
      if (item.folder !== '') return false;
    } else if (normFolder) {
      if (item.folder !== normFolder && !item.folder.startsWith(`${normFolder}/`)) {
        return false;
      }
    }

    if (normTag && !item.tags.includes(normTag)) {
      return false;
    }

    if (search) {
      const haystackMatched =
        item.title.toLowerCase().includes(search) ||
        item.url.toLowerCase().includes(search) ||
        item.note.toLowerCase().includes(search) ||
        item.folder.toLowerCase().includes(search) ||
        item.tags.some((t) => t.includes(search));
      if (!haystackMatched) return false;
    }

    return true;
  });
}

export function getChromeFaviconUrl(pageUrl: string, size = 32): string {
  const normalized = normalizeBookmarkUrl(pageUrl);
  if (!normalized) return '';
  if (typeof chrome === 'undefined' || !chrome.runtime?.getURL) {
    return '';
  }
  try {
    const faviconUrl = new URL(chrome.runtime.getURL('/_favicon/'));
    faviconUrl.searchParams.set('pageUrl', normalized);
    faviconUrl.searchParams.set('size', String(size));
    return faviconUrl.toString();
  } catch {
    return '';
  }
}

export function extractHostname(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname || rawUrl;
  } catch {
    return rawUrl || '';
  }
}

export async function getBookmarkLastSyncTimestamp(): Promise<number> {
  const data = await chrome.storage.local.get(BOOKMARK_LAST_SYNC_KEY);
  const val = data[BOOKMARK_LAST_SYNC_KEY];
  return typeof val === 'number' && Number.isFinite(val) && val >= 0 ? val : 0;
}

export async function setBookmarkLastSyncTimestamp(ts: number): Promise<void> {
  await chrome.storage.local.set({ [BOOKMARK_LAST_SYNC_KEY]: ts });
}

export async function getWebDavBookmarkCursors(): Promise<WebDavDeviceCursors> {
  const data = await chrome.storage.local.get(WEBDAV_BOOKMARK_CURSORS_KEY);
  const raw = data[WEBDAV_BOOKMARK_CURSORS_KEY];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }

  const cursors: WebDavDeviceCursors = {};
  for (const [deviceId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
      cursors[deviceId] = value;
    }
  }
  return cursors;
}

export async function setWebDavBookmarkCursors(cursors: WebDavDeviceCursors): Promise<void> {
  await chrome.storage.local.set({ [WEBDAV_BOOKMARK_CURSORS_KEY]: cursors });
}

export async function clearWebDavBookmarkCursors(): Promise<void> {
  await chrome.storage.local.set({ [WEBDAV_BOOKMARK_CURSORS_KEY]: {} });
}

export async function getWebDavBookmarkLastCompaction(): Promise<number> {
  const data = await chrome.storage.local.get(WEBDAV_BOOKMARK_COMPACTION_KEY);
  const val = data[WEBDAV_BOOKMARK_COMPACTION_KEY];
  return typeof val === 'number' && Number.isFinite(val) && val >= 0 ? val : 0;
}

export async function setWebDavBookmarkLastCompaction(ts: number): Promise<void> {
  await chrome.storage.local.set({ [WEBDAV_BOOKMARK_COMPACTION_KEY]: ts });
}
