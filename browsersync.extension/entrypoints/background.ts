import { echoPreventer } from '@/services/echoPreventer';
import {
  addToPendingQueue,
  clearPendingQueue,
  getLastSyncTimestamp,
  getPendingQueue,
  getSettings,
  setLastSyncTimestamp,
} from '@/services/storage';
import { syncHistoryWithServer } from '@/services/api';

const ALARM_NAME = 'browsersync_auto_alarm';
let isSyncInProgress = false;

function isValidWebUrl(urlString: string): boolean {
  try {
    const parsed = new URL(urlString);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

async function doSync(): Promise<{ success: boolean; message?: string; count?: number }> {
  if (isSyncInProgress) {
    return { success: false, message: 'Đang có tiến trình đồng bộ khác chạy.' };
  }

  isSyncInProgress = true;
  await chrome.storage.local.set({
    browsersync_status: { isSyncing: true, lastSyncStatus: 'syncing' },
  });

  try {
    const settings = await getSettings();
    if (!settings.token) {
      isSyncInProgress = false;
      await chrome.storage.local.set({
        browsersync_status: { isSyncing: false, lastSyncStatus: 'idle' },
      });
      return { success: false, message: 'Chưa đăng nhập tài khoản.' };
    }

    const pendingQueue = await getPendingQueue();
    const lastSyncTime = await getLastSyncTimestamp();

    // Filter valid web URLs only
    const cleanQueue = pendingQueue.filter((item) => isValidWebUrl(item.url));

    const response = await syncHistoryWithServer(settings.serverUrl, settings.token, {
      deviceId: settings.deviceId,
      deviceName: settings.deviceName,
      lastSyncTimestamp: lastSyncTime,
      items: cleanQueue,
    });

    // 1. Clear successfully uploaded items
    await clearPendingQueue();

    // 2. Update last sync timestamp
    await setLastSyncTimestamp(response.serverTimestamp);

    // 3. Inject pulled items into local browser history safely
    if (response.pulledItems && response.pulledItems.length > 0) {
      for (const item of response.pulledItems) {
        if (!item.url || !isValidWebUrl(item.url)) continue;

        // Mark as echo so onVisited will ignore it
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
        lastSyncTimestamp: response.serverTimestamp,
        pulledCount: response.pulledItems.length,
        savedCount: response.savedCount,
      },
    });

    return {
      success: true,
      count: response.pulledItems.length,
    };
  } catch (error: any) {
    console.error('[Sync] Sync failed:', error);
    await chrome.storage.local.set({
      browsersync_status: {
        isSyncing: false,
        lastSyncStatus: 'error',
        lastError: error.message || 'Lỗi không xác định',
      },
    });
    return { success: false, message: error.message };
  } finally {
    isSyncInProgress = false;
  }
}

export default defineBackground(() => {
  console.log('[Sync] Background service worker initialized.');

  // 1. Create 2-minute alarm for background sync
  chrome.alarms.get(ALARM_NAME, (alarm) => {
    if (!alarm) {
      chrome.alarms.create(ALARM_NAME, {
        periodInMinutes: 2,
        delayInMinutes: 0.5,
      });
    }
  });

  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === ALARM_NAME) {
      doSync();
    }
  });

  // 2. Listen to visited history items
  chrome.history.onVisited.addListener(async (historyItem) => {
    if (!historyItem.url) return;

    // Security check: Only track valid HTTP/HTTPS URLs
    if (!isValidWebUrl(historyItem.url)) {
      return;
    }

    // Skip if this URL was recently pulled and added via sync engine
    if (echoPreventer.isEcho(historyItem.url)) {
      return;
    }

    await addToPendingQueue({
      url: historyItem.url,
      title: historyItem.title || '',
      visitTime: historyItem.lastVisitTime ? Math.round(historyItem.lastVisitTime) : Date.now(),
    });
  });

  // 3. Listen to manual triggers with Sender Origin Verification
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    // Security check: Ensure message comes from this extension itself
    if (sender.id !== chrome.runtime.id) {
      console.warn('[Security] Unauthorized message sender rejected:', sender.id);
      return false;
    }

    if (message.type === 'TRIGGER_SYNC') {
      doSync().then((result) => sendResponse(result));
      return true; // Keep channel open for async response
    }

    if (message.type === 'RESET_SYNC') {
      setLastSyncTimestamp(0)
        .then(() => doSync())
        .then((result) => sendResponse(result));
      return true;
    }
  });
});
