import { echoPreventer } from '@/services/echoPreventer';
import { addToPendingQueue } from '@/services/storage';
import {
  executeSync,
  handleTestWebDavConnection,
  isValidWebUrl,
  resetAndSync,
} from '@/services/syncEngine';

const ALARM_NAME = 'browsersync_auto_alarm';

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
      executeSync();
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
      executeSync()
        .then(sendResponse)
        .catch((err) =>
          sendResponse({ success: false, message: err?.message || 'Lỗi không xác định' })
        );
      return true;
    }

    if (message.type === 'RESET_SYNC') {
      resetAndSync()
        .then(sendResponse)
        .catch((err) =>
          sendResponse({ success: false, message: err?.message || 'Lỗi không xác định' })
        );
      return true;
    }

    if (message.type === 'TEST_WEBDAV_CONNECTION') {
      handleTestWebDavConnection(message?.webdav)
        .then(sendResponse)
        .catch((err) =>
          sendResponse({
            ok: false,
            message: err?.message || 'Kiểm tra kết nối WebDAV thất bại',
          })
        );
      return true;
    }
  });
});
