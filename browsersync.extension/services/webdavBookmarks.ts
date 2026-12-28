import {
  BOOKMARK_TOMBSTONE_TTL_MS,
  isIncomingBookmarkNewer,
  sanitizeBookmarkItem,
} from './bookmarkStorage';
import {
  BookmarkItem,
  SyncSettings,
  WebDavBookmarkPayload,
  WebDavBookmarkSyncResult,
  WebDavDeviceCursors,
  WebDavSettings,
} from './types';
import {
  deleteResource,
  encodeBasicAuth,
  ensurePathSegments,
  getJson,
  joinWebDavUrl,
  mapWithConcurrency,
  normalizeSyncPath,
  normalizeWebDavUrl,
  propfind,
  putJson,
  WebDavCompactionResult,
  WebDavHttpError,
  WebDavJsonParseError,
} from './webdav';
import { WebDavEntry } from './webdavXml';

export const WEBDAV_BOOKMARK_COMPACTION_MIN_OPS = 50;
export const WEBDAV_BOOKMARK_COMPACTION_RETENTION_MS = 24 * 60 * 60 * 1000;
export const WEBDAV_BOOKMARK_TOMBSTONE_TTL_MS = BOOKMARK_TOMBSTONE_TTL_MS;

const OPS_FILENAME_REGEX = /^ops_(\d+)\.json$/;
const PULL_CONCURRENCY = 4;

const ensuredBookmarkDirKeys = new Set<string>();

export function resetWebDavBookmarksSessionCacheForTest(): void {
  ensuredBookmarkDirKeys.clear();
}

export async function ensureBookmarkDirectories(
  webdav: WebDavSettings,
  deviceId: string
): Promise<void> {
  const baseUrl = normalizeWebDavUrl(webdav.url);
  const syncPath = normalizeSyncPath(webdav.syncPath);
  const authHeader = encodeBasicAuth(webdav.username.trim(), webdav.password);

  await ensurePathSegments(baseUrl, authHeader, `${syncPath}/devices/${deviceId}/bookmarks`);
}

async function putBookmarkJsonWithAutoDir(
  url: string,
  authHeader: string,
  payload: unknown,
  webdav: WebDavSettings,
  deviceId: string,
  cacheKey: string
): Promise<void> {
  if (!ensuredBookmarkDirKeys.has(cacheKey)) {
    await ensureBookmarkDirectories(webdav, deviceId);
    ensuredBookmarkDirKeys.add(cacheKey);
  }

  try {
    await putJson(url, authHeader, payload);
  } catch (err) {
    if (err instanceof WebDavHttpError && (err.status === 404 || err.status === 409)) {
      ensuredBookmarkDirKeys.delete(cacheKey);
      await ensureBookmarkDirectories(webdav, deviceId);
      ensuredBookmarkDirKeys.add(cacheKey);
      await putJson(url, authHeader, payload);
      return;
    }
    throw err;
  }
}

function collectValidBookmarks(
  targetById: Map<string, BookmarkItem>,
  payload: WebDavBookmarkPayload | null,
  fallbackDeviceId: string,
  fallbackTs: number
): void {
  if (!payload || !Array.isArray(payload.items)) return;
  const payloadDeviceId = payload.deviceId || fallbackDeviceId;
  const payloadTs =
    typeof payload.timestamp === 'number' && Number.isFinite(payload.timestamp)
      ? payload.timestamp
      : fallbackTs;

  for (const raw of payload.items) {
    const item = sanitizeBookmarkItem(raw, payloadDeviceId, payloadTs);
    if (!item) continue;

    const existing = targetById.get(item.id);
    if (!existing || isIncomingBookmarkNewer(item, existing)) {
      targetById.set(item.id, item);
    }
  }
}

/**
 * Pushes pending local bookmark ops to `{syncPath}/devices/{deviceId}/bookmarks/ops_{ts}.json`.
 */
export async function pushWebDavBookmarkOps(
  settings: SyncSettings,
  items: BookmarkItem[],
  now?: number
): Promise<{ savedCount: number; pushedAt: number }> {
  const pushedAt = now ?? Date.now();
  const validItems: BookmarkItem[] = [];
  for (const raw of items) {
    const sanitized = sanitizeBookmarkItem(raw, settings.deviceId, pushedAt);
    if (sanitized) validItems.push(sanitized);
  }

  if (validItems.length === 0) {
    return { savedCount: 0, pushedAt };
  }

  const baseUrl = normalizeWebDavUrl(settings.webdav.url);
  const syncPath = normalizeSyncPath(settings.webdav.syncPath);
  const authHeader = encodeBasicAuth(settings.webdav.username.trim(), settings.webdav.password);
  const cacheKey = `${baseUrl}|${syncPath}|${settings.deviceId}`;

  const opsUrl = joinWebDavUrl(
    baseUrl,
    syncPath,
    'devices',
    settings.deviceId,
    'bookmarks',
    `ops_${pushedAt}.json`
  );
  const payload: WebDavBookmarkPayload = {
    deviceId: settings.deviceId,
    deviceName: settings.deviceName,
    timestamp: pushedAt,
    items: validItems,
  };

  await putBookmarkJsonWithAutoDir(
    opsUrl,
    authHeader,
    payload,
    settings.webdav,
    settings.deviceId,
    cacheKey
  );

  return {
    savedCount: validItems.length,
    pushedAt,
  };
}

type BookmarkOpsFetchOutcome =
  | { ts: number; kind: 'ok'; payload: WebDavBookmarkPayload | null }
  | { ts: number; kind: 'corrupt'; error: unknown }
  | { ts: number; kind: 'failed'; error: unknown };

/**
 * Pulls remote bookmark ops and snapshots from all other devices.
 * Safely skips remote devices that do not yet have a `bookmarks/` folder (404).
 */
export async function pullWebDavBookmarkOps(
  settings: SyncSettings,
  cursors: WebDavDeviceCursors
): Promise<{
  pulledItems: BookmarkItem[];
  nextCursors: WebDavDeviceCursors;
  syncedAt: number;
}> {
  const baseUrl = normalizeWebDavUrl(settings.webdav.url);
  const syncPath = normalizeSyncPath(settings.webdav.syncPath);
  const authHeader = encodeBasicAuth(settings.webdav.username.trim(), settings.webdav.password);
  const nextCursors: WebDavDeviceCursors = { ...cursors };
  const pulledById = new Map<string, BookmarkItem>();

  const devicesUrl = joinWebDavUrl(baseUrl, syncPath, 'devices');
  let deviceEntries: WebDavEntry[];
  try {
    deviceEntries = await propfind(devicesUrl, authHeader, 1);
  } catch (err) {
    if (err instanceof WebDavHttpError && err.status === 404) {
      return { pulledItems: [], nextCursors, syncedAt: Date.now() };
    }
    throw err;
  }

  const remoteDevices = deviceEntries.filter(
    (entry) => entry.isCollection && entry.name.length > 0 && entry.name !== settings.deviceId
  );

  for (const deviceEntry of remoteDevices) {
    const remoteId = deviceEntry.name;
    const lastTs = cursors[remoteId] ?? 0;
    let maxProcessedTs = lastTs;

    if (lastTs === 0) {
      const snapshotUrl = joinWebDavUrl(
        baseUrl,
        syncPath,
        'devices',
        remoteId,
        'bookmarks',
        'snapshot_latest.json'
      );
      try {
        const snapshot = await getJson<WebDavBookmarkPayload>(snapshotUrl, authHeader);
        if (snapshot !== null) {
          collectValidBookmarks(pulledById, snapshot, remoteId, snapshot.timestamp || 0);
          const snapshotTs =
            typeof snapshot.timestamp === 'number' &&
            Number.isFinite(snapshot.timestamp) &&
            snapshot.timestamp > 0
              ? snapshot.timestamp
              : 1;
          maxProcessedTs = Math.max(maxProcessedTs, snapshotTs);
          if (maxProcessedTs > lastTs) {
            nextCursors[remoteId] = maxProcessedTs;
          }
        }
      } catch (err) {
        console.warn(`[WebDAV Bookmarks] Failed to read snapshot for ${remoteId}:`, err);
      }
    }

    const bookmarksDirUrl = joinWebDavUrl(baseUrl, syncPath, 'devices', remoteId, 'bookmarks');
    let opsEntries: WebDavEntry[];
    try {
      opsEntries = await propfind(bookmarksDirUrl, authHeader, 1);
    } catch (err) {
      if (err instanceof WebDavHttpError && err.status === 404) {
        // Older device only syncing history without bookmarks/ folder
        continue;
      }
      throw err;
    }

    const pendingFiles = opsEntries
      .filter((entry) => !entry.isCollection)
      .map((entry) => {
        const match = OPS_FILENAME_REGEX.exec(entry.name);
        if (!match) return null;
        const ts = Number(match[1]);
        if (!Number.isFinite(ts) || ts <= maxProcessedTs) return null;
        return { name: entry.name, ts };
      })
      .filter((item): item is { name: string; ts: number } => item !== null)
      .sort((a, b) => a.ts - b.ts);

    if (pendingFiles.length === 0) {
      continue;
    }

    const outcomes = await mapWithConcurrency<
      { name: string; ts: number },
      BookmarkOpsFetchOutcome
    >(pendingFiles, PULL_CONCURRENCY, async (file) => {
      const fileUrl = joinWebDavUrl(
        baseUrl,
        syncPath,
        'devices',
        remoteId,
        'bookmarks',
        file.name
      );
      try {
        const payload = await getJson<WebDavBookmarkPayload>(fileUrl, authHeader);
        return { ts: file.ts, kind: 'ok', payload };
      } catch (err) {
        if (err instanceof WebDavJsonParseError) {
          return { ts: file.ts, kind: 'corrupt', error: err };
        }
        return { ts: file.ts, kind: 'failed', error: err };
      }
    });

    for (const outcome of outcomes) {
      if (outcome.kind === 'failed') {
        console.warn(
          `[WebDAV Bookmarks] Stopping cursor advance for ${remoteId} at ${maxProcessedTs}:`,
          outcome.error
        );
        break;
      }
      if (outcome.kind === 'corrupt') {
        console.warn(
          `[WebDAV Bookmarks] Skipping corrupt ops_${outcome.ts}.json for ${remoteId}:`,
          outcome.error
        );
        maxProcessedTs = outcome.ts;
        continue;
      }
      collectValidBookmarks(pulledById, outcome.payload, remoteId, outcome.ts);
      maxProcessedTs = outcome.ts;
    }

    if (maxProcessedTs > lastTs) {
      nextCursors[remoteId] = maxProcessedTs;
    }
  }

  return {
    pulledItems: Array.from(pulledById.values()),
    nextCursors,
    syncedAt: Date.now(),
  };
}

/**
 * Performs two-way WebDAV bookmark sync: pushes local pending ops first,
 * invokes `onPushSuccess` immediately after push, then pulls remote ops.
 */
export async function syncBookmarksWithWebDav(
  settings: SyncSettings,
  pendingItems: BookmarkItem[],
  cursors: WebDavDeviceCursors,
  options?: {
    onPushSuccess?: () => Promise<void> | void;
    now?: number;
  }
): Promise<WebDavBookmarkSyncResult> {
  const pushResult = await pushWebDavBookmarkOps(settings, pendingItems, options?.now);
  await options?.onPushSuccess?.();

  const pullResult = await pullWebDavBookmarkOps(settings, cursors);
  return {
    serverTimestamp: pullResult.syncedAt,
    savedCount: pushResult.savedCount,
    pulledItems: pullResult.pulledItems,
    nextCursors: pullResult.nextCursors,
  };
}

/**
 * Compacts own device's bookmark ops files older than `retentionMs` (default 24h)
 * into `bookmarks/snapshot_latest.json` when total ops >= `minOpsCount` (default 50).
 * Uses strict Write-before-Delete ordering and prunes tombstones older than 30 days.
 */
export async function compactOwnWebDavBookmarks(
  settings: SyncSettings,
  options?: {
    now?: number;
    minOpsCount?: number;
    retentionMs?: number;
    tombstoneTtlMs?: number;
  }
): Promise<WebDavCompactionResult> {
  const now = options?.now ?? Date.now();
  const minOpsCount = options?.minOpsCount ?? WEBDAV_BOOKMARK_COMPACTION_MIN_OPS;
  const retentionMs = options?.retentionMs ?? WEBDAV_BOOKMARK_COMPACTION_RETENTION_MS;
  const tombstoneTtlMs = options?.tombstoneTtlMs ?? WEBDAV_BOOKMARK_TOMBSTONE_TTL_MS;

  const baseUrl = normalizeWebDavUrl(settings.webdav.url);
  const syncPath = normalizeSyncPath(settings.webdav.syncPath);
  const authHeader = encodeBasicAuth(settings.webdav.username.trim(), settings.webdav.password);

  const bookmarksDirUrl = joinWebDavUrl(
    baseUrl,
    syncPath,
    'devices',
    settings.deviceId,
    'bookmarks'
  );
  let opsEntries: WebDavEntry[];
  try {
    opsEntries = await propfind(bookmarksDirUrl, authHeader, 1);
  } catch (err) {
    if (err instanceof WebDavHttpError && err.status === 404) {
      return {
        compacted: false,
        compactedFileCount: 0,
        deletedFileCount: 0,
        totalSnapshotItems: 0,
        compactedAt: now,
      };
    }
    throw err;
  }

  const allOps = opsEntries
    .filter((entry) => !entry.isCollection)
    .map((entry) => {
      const match = OPS_FILENAME_REGEX.exec(entry.name);
      if (!match) return null;
      const ts = Number(match[1]);
      if (!Number.isFinite(ts)) return null;
      return { name: entry.name, ts };
    })
    .filter((item): item is { name: string; ts: number } => item !== null);

  if (allOps.length < minOpsCount) {
    return {
      compacted: false,
      compactedFileCount: 0,
      deletedFileCount: 0,
      totalSnapshotItems: 0,
      compactedAt: now,
    };
  }

  const cutoffTs = now - retentionMs;
  const eligibleFiles = allOps
    .filter((f) => f.ts < cutoffTs)
    .sort((a, b) => a.ts - b.ts);

  if (eligibleFiles.length === 0) {
    return {
      compacted: false,
      compactedFileCount: 0,
      deletedFileCount: 0,
      totalSnapshotItems: 0,
      compactedAt: now,
    };
  }

  const snapshotUrl = joinWebDavUrl(
    baseUrl,
    syncPath,
    'devices',
    settings.deviceId,
    'bookmarks',
    'snapshot_latest.json'
  );

  let existingSnapshot: WebDavBookmarkPayload | null = null;
  try {
    existingSnapshot = await getJson<WebDavBookmarkPayload>(snapshotUrl, authHeader);
  } catch (err) {
    if (err instanceof WebDavJsonParseError) {
      console.warn('[WebDAV Bookmarks] Corrupt snapshot_latest.json ignored during compaction:', err);
      existingSnapshot = null;
    } else {
      throw err;
    }
  }

  const outcomes = await mapWithConcurrency<
    { name: string; ts: number },
    BookmarkOpsFetchOutcome
  >(eligibleFiles, PULL_CONCURRENCY, async (file) => {
    const fileUrl = joinWebDavUrl(
      baseUrl,
      syncPath,
      'devices',
      settings.deviceId,
      'bookmarks',
      file.name
    );
    try {
      const payload = await getJson<WebDavBookmarkPayload>(fileUrl, authHeader);
      return { ts: file.ts, kind: 'ok', payload };
    } catch (err) {
      if (err instanceof WebDavJsonParseError) {
        return { ts: file.ts, kind: 'corrupt', error: err };
      }
      return { ts: file.ts, kind: 'failed', error: err };
    }
  });

  const contiguousFiles: Array<{ name: string; ts: number; payload: WebDavBookmarkPayload | null }> = [];
  for (let i = 0; i < outcomes.length; i++) {
    const outcome = outcomes[i];
    if (outcome.kind === 'failed') {
      console.warn(
        `[WebDAV Bookmarks] Stopping compaction prefix at ops_${outcome.ts}.json:`,
        outcome.error
      );
      break;
    }
    if (outcome.kind === 'corrupt') {
      console.warn(
        `[WebDAV Bookmarks] Skipping corrupt ops_${outcome.ts}.json during compaction:`,
        outcome.error
      );
      contiguousFiles.push({ name: eligibleFiles[i].name, ts: outcome.ts, payload: null });
      continue;
    }
    contiguousFiles.push({ name: eligibleFiles[i].name, ts: outcome.ts, payload: outcome.payload });
  }

  if (contiguousFiles.length === 0) {
    return {
      compacted: false,
      compactedFileCount: 0,
      deletedFileCount: 0,
      totalSnapshotItems: 0,
      compactedAt: now,
    };
  }

  const mergedById = new Map<string, BookmarkItem>();
  const existingSnapshotTs =
    existingSnapshot &&
    typeof existingSnapshot.timestamp === 'number' &&
    Number.isFinite(existingSnapshot.timestamp)
      ? existingSnapshot.timestamp
      : 0;

  collectValidBookmarks(mergedById, existingSnapshot, settings.deviceId, existingSnapshotTs);

  let maxCompactedTs = existingSnapshotTs;
  for (const file of contiguousFiles) {
    if (file.ts > maxCompactedTs) {
      maxCompactedTs = file.ts;
    }
    collectValidBookmarks(mergedById, file.payload, settings.deviceId, file.ts);
  }

  // Tombstone GC: remove tombstones older than tombstoneTtlMs (30d)
  const tombstoneCutoff = now - tombstoneTtlMs;
  const compactedItems = Array.from(mergedById.values())
    .filter((item) => item.deletedAt == null || item.deletedAt >= tombstoneCutoff)
    .sort((a, b) => a.updatedAt - b.updatedAt);

  const snapshotPayload: WebDavBookmarkPayload = {
    deviceId: settings.deviceId,
    deviceName: settings.deviceName,
    timestamp: maxCompactedTs,
    items: compactedItems,
  };

  // Strict Write-before-Delete: PUT snapshot_latest.json must succeed before any DELETE
  await putJson(snapshotUrl, authHeader, snapshotPayload);

  let deletedFileCount = 0;
  await mapWithConcurrency(contiguousFiles, PULL_CONCURRENCY, async (file) => {
    const fileUrl = joinWebDavUrl(
      baseUrl,
      syncPath,
      'devices',
      settings.deviceId,
      'bookmarks',
      file.name
    );
    try {
      await deleteResource(fileUrl, authHeader);
      deletedFileCount++;
    } catch (err) {
      console.warn(`[WebDAV Bookmarks] Failed to delete compacted ops ${file.name}:`, err);
    }
  });

  return {
    compacted: true,
    compactedFileCount: contiguousFiles.length,
    deletedFileCount,
    totalSnapshotItems: compactedItems.length,
    compactedAt: now,
  };
}
