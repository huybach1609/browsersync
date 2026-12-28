import {
  BackendHttpError,
  syncBookmarksWithServer,
  syncHistoryWithServer,
} from '@/services/api';
import {
  ackPendingBookmarkOps,
  clearWebDavBookmarkCursors,
  getBookmarkLastSyncTimestamp,
  getPendingBookmarkItems,
  getWebDavBookmarkCursors,
  getWebDavBookmarkLastCompaction,
  mergeRemoteBookmarks,
  restoreLocalBookmark,
  setBookmarkLastSyncTimestamp,
  setWebDavBookmarkCursors,
  setWebDavBookmarkLastCompaction,
  softDeleteLocalBookmark,
  UpsertBookmarkInput,
  upsertLocalBookmark,
} from '@/services/bookmarkStorage';
import { echoPreventer } from '@/services/echoPreventer';
import {
  clearWebDavCursors,
  DEFAULT_WEBDAV_SETTINGS,
  getLastSyncTimestamp,
  getPendingQueue,
  getSettings,
  getWebDavCursors,
  getWebDavLastCompaction,
  isWebDavConfigured,
  removePendingItems,
  setLastSyncTimestamp,
  setWebDavCursors,
  setWebDavLastCompaction,
} from '@/services/storage';
import {
  BookmarkItem,
  PulledHistoryItem,
  SyncSettings,
  WebDavSettings,
  WebDavTestResult,
} from '@/services/types';
import {
  compactOwnWebDavDeltas,
  syncHistoryWithWebDav,
  testWebDavConnection,
  WEBDAV_COMPACTION_INTERVAL_MS,
} from '@/services/webdav';
import {
  compactOwnWebDavBookmarks,
  syncBookmarksWithWebDav,
} from '@/services/webdavBookmarks';

const MAX_BOOKMARK_SYNC_PAGES = 20;

let isSyncInProgress = false;

export interface SyncExecutionResult {
  success: boolean;
  message?: string;
  count?: number;
}

export interface BookmarkActionResult {
  success: boolean;
  bookmark?: BookmarkItem | null;
  message?: string;
}

/**
 * Resets the module-level sync lock. Intended for unit tests only.
 */
export function resetSyncLockForTest(): void {
  isSyncInProgress = false;
}

export function isValidWebUrl(urlString: string): boolean {
  try {
    const parsed = new URL(urlString);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isSyncConfigured(settings: SyncSettings): boolean {
  return settings.syncMode === 'webdav'
    ? isWebDavConfigured(settings)
    : Boolean(settings.token);
}

async function syncBookmarksBackend(
  settings: SyncSettings
): Promise<{ savedCount: number; pulledCount: number; unsupported?: boolean }> {
  if (!settings.token) {
    return { savedCount: 0, pulledCount: 0 };
  }

  const { items: pendingItems, ackedOps } = await getPendingBookmarkItems();
  let totalSaved = 0;
  let totalPulled = 0;
  let cursorTs = await getBookmarkLastSyncTimestamp();
  let cursorId = 0;
  const isInitialPull = cursorTs === 0;

  try {
    for (let page = 0; page < MAX_BOOKMARK_SYNC_PAGES; page++) {
      const pageItems = page === 0 ? pendingItems : [];

      const response = await syncBookmarksWithServer(settings.serverUrl, settings.token, {
        deviceId: settings.deviceId,
        deviceName: settings.deviceName,
        lastBookmarkSyncTimestamp: cursorTs,
        ...(cursorId > 0 ? { lastCursorId: cursorId } : {}),
        ...(isInitialPull ? { includeOwnDevice: true } : {}),
        items: pageItems,
      });

      if (page === 0) {
        await ackPendingBookmarkOps(ackedOps);
      }

      totalSaved += response.savedCount;
      totalPulled += response.pulledItems.length;

      if (response.pulledItems.length > 0) {
        await mergeRemoteBookmarks(response.pulledItems, settings.deviceId);
      }

      if (!response.hasMore) {
        await setBookmarkLastSyncTimestamp(response.serverTimestamp);
        break;
      }

      const nextCursorId = response.nextCursorId ?? 0;
      const advanced =
        response.serverTimestamp > cursorTs ||
        (response.serverTimestamp === cursorTs && nextCursorId > cursorId);
      if (!advanced) {
        break;
      }
      cursorTs = response.serverTimestamp;
      cursorId = nextCursorId;
    }

    return { savedCount: totalSaved, pulledCount: totalPulled };
  } catch (err) {
    if (err instanceof BackendHttpError && err.status === 404) {
      console.warn('[Sync] Backend does not support /api/bookmarks/sync (404), skipping bookmarks');
      return { savedCount: 0, pulledCount: 0, unsupported: true };
    }
    throw err;
  }
}

async function syncBookmarksWebDav(
  settings: SyncSettings
): Promise<{ savedCount: number; pulledCount: number }> {
  const { items: pendingItems, ackedOps } = await getPendingBookmarkItems();
  const cursors = await getWebDavBookmarkCursors();

  const result = await syncBookmarksWithWebDav(settings, pendingItems, cursors, {
    onPushSuccess: () => ackPendingBookmarkOps(ackedOps),
  });

  if (result.pulledItems.length > 0) {
    await mergeRemoteBookmarks(result.pulledItems, settings.deviceId);
  }

  await setWebDavBookmarkCursors(result.nextCursors);

  const now = Date.now();
  const lastCompaction = await getWebDavBookmarkLastCompaction();
  if (now - lastCompaction > WEBDAV_COMPACTION_INTERVAL_MS) {
    try {
      await compactOwnWebDavBookmarks(settings, { now });
      await setWebDavBookmarkLastCompaction(now);
    } catch (compactErr) {
      console.warn('[WebDAV Bookmarks] Periodic compaction failed (non-fatal):', compactErr);
    }
  }

  return {
    savedCount: result.savedCount,
    pulledCount: result.pulledItems.length,
  };
}

async function injectPulledHistory(pulledItems: PulledHistoryItem[]): Promise<void> {
  if (!pulledItems || pulledItems.length === 0) return;
  for (const item of pulledItems) {
    if (!item.url || !isValidWebUrl(item.url)) continue;

    echoPreventer.markAsEcho(item.url);
    await chrome.history.addUrl({ url: item.url }).catch((err) => {
      console.warn('[Sync] Failed to addUrl to history:', item.url, err);
    });
  }
}

/**
 * Executes a two-way history + bookmark sync using either Backend or WebDAV mode,
 * updates local sync state, and injects pulled history URLs via echoPreventer.
 */
export async function executeSync(): Promise<SyncExecutionResult> {
  if (isSyncInProgress) {
    return { success: false, message: 'Đang có tiến trình đồng bộ khác chạy.' };
  }

  isSyncInProgress = true;
  await chrome.storage.local.set({
    browsersync_status: { isSyncing: true, lastSyncStatus: 'syncing' },
  });

  try {
    const settings = await getSettings();
    const pendingQueue = await getPendingQueue();
    const cleanQueue = pendingQueue.filter((item) => isValidWebUrl(item.url));

    let serverTimestamp: number;
    let savedCount: number;
    let pulledItems: PulledHistoryItem[];

    if (settings.syncMode === 'webdav') {
      if (!isWebDavConfigured(settings)) {
        await chrome.storage.local.set({
          browsersync_status: { isSyncing: false, lastSyncStatus: 'idle' },
        });
        return { success: false, message: 'Chưa cấu hình kết nối WebDAV.' };
      }

      const cursors = await getWebDavCursors();
      const result = await syncHistoryWithWebDav(settings, cleanQueue, cursors, {
        onPushSuccess: () => removePendingItems(pendingQueue),
      });

      await injectPulledHistory(result.pulledItems);
      await setWebDavCursors(result.nextCursors);
      await setLastSyncTimestamp(result.serverTimestamp);

      serverTimestamp = result.serverTimestamp;
      savedCount = result.savedCount;
      pulledItems = result.pulledItems;

      await syncBookmarksWebDav(settings);
    } else {
      if (!settings.token) {
        await chrome.storage.local.set({
          browsersync_status: { isSyncing: false, lastSyncStatus: 'idle' },
        });
        return { success: false, message: 'Chưa đăng nhập tài khoản.' };
      }

      const lastSyncTime = await getLastSyncTimestamp();
      const response = await syncHistoryWithServer(settings.serverUrl, settings.token, {
        deviceId: settings.deviceId,
        deviceName: settings.deviceName,
        lastSyncTimestamp: lastSyncTime,
        items: cleanQueue,
      });

      await removePendingItems(pendingQueue);
      await injectPulledHistory(response.pulledItems);
      await setLastSyncTimestamp(response.serverTimestamp);

      serverTimestamp = response.serverTimestamp;
      savedCount = response.savedCount;
      pulledItems = response.pulledItems;

      await syncBookmarksBackend(settings);
    }

    await chrome.storage.local.set({
      browsersync_status: {
        isSyncing: false,
        lastSyncStatus: 'success',
        lastSyncTimestamp: serverTimestamp,
        pulledCount: pulledItems.length,
        savedCount,
      },
    });

    if (settings.syncMode === 'webdav') {
      const now = Date.now();
      const lastCompaction = await getWebDavLastCompaction();
      if (now - lastCompaction > WEBDAV_COMPACTION_INTERVAL_MS) {
        try {
          await compactOwnWebDavDeltas(settings, { now });
          await setWebDavLastCompaction(now);
        } catch (compactErr) {
          console.warn('[WebDAV] Periodic compaction failed (non-fatal):', compactErr);
        }
      }
    }

    return {
      success: true,
      count: pulledItems.length,
    };
  } catch (error: any) {
    console.error('[Sync] Sync failed:', error);
    const errMsg = error?.message || 'Lỗi không xác định';
    await chrome.storage.local.set({
      browsersync_status: {
        isSyncing: false,
        lastSyncStatus: 'error',
        lastError: errMsg,
      },
    });
    return { success: false, message: errMsg };
  } finally {
    isSyncInProgress = false;
  }
}

/**
 * Resets both backend sync timestamps and WebDAV per-device cursors (history + bookmarks),
 * then immediately triggers a full sync.
 */
export async function resetAndSync(): Promise<SyncExecutionResult> {
  await Promise.all([
    setLastSyncTimestamp(0),
    clearWebDavCursors(),
    setBookmarkLastSyncTimestamp(0),
    clearWebDavBookmarkCursors(),
  ]);
  return executeSync();
}

/**
 * Saves or updates a bookmark locally and triggers non-blocking sync if configured.
 */
export async function quickSaveBookmark(
  input: UpsertBookmarkInput,
  options?: { triggerSync?: boolean }
): Promise<BookmarkActionResult> {
  try {
    const settings = await getSettings();
    const bookmark = await upsertLocalBookmark(input, settings.deviceId);
    if (options?.triggerSync !== false && isSyncConfigured(settings)) {
      void executeSync().catch((err) => {
        console.warn('[Sync] Background bookmark sync failed:', err);
      });
    }
    return { success: true, bookmark };
  } catch (err: any) {
    return {
      success: false,
      message: err?.message || 'Không thể lưu bookmark.',
    };
  }
}

/**
 * Soft-deletes a bookmark locally and triggers non-blocking sync if configured.
 */
export async function deleteBookmarkAction(
  id: string,
  options?: { triggerSync?: boolean }
): Promise<BookmarkActionResult> {
  try {
    const settings = await getSettings();
    const bookmark = await softDeleteLocalBookmark(id, settings.deviceId);
    if (!bookmark) {
      return { success: false, message: 'Không tìm thấy bookmark.' };
    }
    if (options?.triggerSync !== false && isSyncConfigured(settings)) {
      void executeSync().catch((err) => {
        console.warn('[Sync] Background bookmark sync failed:', err);
      });
    }
    return { success: true, bookmark };
  } catch (err: any) {
    return {
      success: false,
      message: err?.message || 'Không thể xóa bookmark.',
    };
  }
}

/**
 * Restores a soft-deleted bookmark locally and triggers non-blocking sync if configured.
 */
export async function restoreBookmarkAction(
  id: string,
  options?: { triggerSync?: boolean }
): Promise<BookmarkActionResult> {
  try {
    const settings = await getSettings();
    const bookmark = await restoreLocalBookmark(id, settings.deviceId);
    if (!bookmark) {
      return { success: false, message: 'Không tìm thấy bookmark.' };
    }
    if (options?.triggerSync !== false && isSyncConfigured(settings)) {
      void executeSync().catch((err) => {
        console.warn('[Sync] Background bookmark sync failed:', err);
      });
    }
    return { success: true, bookmark };
  } catch (err: any) {
    return {
      success: false,
      message: err?.message || 'Không thể khôi phục bookmark.',
    };
  }
}

/**
 * Tests WebDAV connectivity using either form-supplied settings or stored settings.
 */
export async function handleTestWebDavConnection(
  override?: Partial<WebDavSettings>
): Promise<WebDavTestResult> {
  let config: WebDavSettings;
  if (override && typeof override === 'object') {
    config = {
      ...DEFAULT_WEBDAV_SETTINGS,
      ...override,
      syncPath: override.syncPath?.trim() || DEFAULT_WEBDAV_SETTINGS.syncPath,
    };
  } else {
    const settings = await getSettings();
    config = settings.webdav;
  }

  return testWebDavConnection(config);
}
