import { syncHistoryWithServer } from '@/services/api';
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
import { PulledHistoryItem, WebDavSettings, WebDavTestResult } from '@/services/types';
import {
  compactOwnWebDavDeltas,
  syncHistoryWithWebDav,
  testWebDavConnection,
  WEBDAV_COMPACTION_INTERVAL_MS,
} from '@/services/webdav';

let isSyncInProgress = false;

export interface SyncExecutionResult {
  success: boolean;
  message?: string;
  count?: number;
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

/**
 * Executes a two-way history sync using either Backend or WebDAV mode,
 * updates local sync state, and injects pulled URLs via echoPreventer.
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

      await setWebDavCursors(result.nextCursors);
      await setLastSyncTimestamp(result.serverTimestamp);

      serverTimestamp = result.serverTimestamp;
      savedCount = result.savedCount;
      pulledItems = result.pulledItems;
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
      await setLastSyncTimestamp(response.serverTimestamp);

      serverTimestamp = response.serverTimestamp;
      savedCount = response.savedCount;
      pulledItems = response.pulledItems;
    }

    if (pulledItems && pulledItems.length > 0) {
      for (const item of pulledItems) {
        if (!item.url || !isValidWebUrl(item.url)) continue;

        echoPreventer.markAsEcho(item.url);
        await chrome.history.addUrl({ url: item.url }).catch((err) => {
          console.warn('[Sync] Failed to addUrl to history:', item.url, err);
        });
      }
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
 * Resets both backend sync timestamp and WebDAV per-device cursors,
 * then immediately triggers a full sync.
 */
export async function resetAndSync(): Promise<SyncExecutionResult> {
  await Promise.all([setLastSyncTimestamp(0), clearWebDavCursors()]);
  return executeSync();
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
