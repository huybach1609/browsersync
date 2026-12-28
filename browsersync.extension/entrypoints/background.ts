import { echoPreventer } from '@/services/echoPreventer';
import { addToPendingQueue } from '@/services/storage';
import {
  deleteBookmarkAction,
  executeSync,
  handleTestWebDavConnection,
  isValidWebUrl,
  quickSaveBookmark,
  resetAndSync,
  restoreBookmarkAction,
} from '@/services/syncEngine';

const ALARM_NAME = 'browsersync_auto_alarm';
const CONTEXT_MENU_SAVE_PAGE = 'save-page-bookmark';
const CONTEXT_MENU_SAVE_LINK = 'save-link-bookmark';
const COMMAND_QUICK_SAVE = 'quick-save-bookmark';
const BADGE_FLASH_MS = 2000;

const badgeTimers = new Map<number | 'global', ReturnType<typeof setTimeout>>();

function registerContextMenus(): void {
  if (!chrome.contextMenus) return;
  chrome.contextMenus.removeAll(() => {
    void chrome.runtime.lastError;
    chrome.contextMenus.create(
      {
        id: CONTEXT_MENU_SAVE_PAGE,
        title: 'Save page to BrowserSync Bookmarks',
        contexts: ['page'],
      },
      () => {
        void chrome.runtime.lastError;
      }
    );
    chrome.contextMenus.create(
      {
        id: CONTEXT_MENU_SAVE_LINK,
        title: 'Save link to BrowserSync Bookmarks',
        contexts: ['link'],
      },
      () => {
        void chrome.runtime.lastError;
      }
    );
  });
}

function flashSavedBadge(tabId?: number): void {
  if (!chrome.action) return;

  const key: number | 'global' = tabId ?? 'global';
  const existingTimer = badgeTimers.get(key);
  if (existingTimer) {
    clearTimeout(existingTimer);
  }

  const target = tabId !== undefined ? { tabId } : {};
  Promise.resolve(
    chrome.action.setBadgeBackgroundColor({ color: '#22c55e', ...target })
  ).catch(() => {});
  Promise.resolve(chrome.action.setBadgeText({ text: '✓', ...target })).catch(() => {});

  const timer = setTimeout(() => {
    badgeTimers.delete(key);
    Promise.resolve(chrome.action.setBadgeText({ text: '', ...target })).catch(() => {});
  }, BADGE_FLASH_MS);

  badgeTimers.set(key, timer);
}

export default defineBackground(() => {
  console.log('[Sync] Background service worker initialized.');

  chrome.runtime.onInstalled.addListener(() => {
    registerContextMenus();
  });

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

  // 3. Context Menu quick-save handlers
  if (chrome.contextMenus?.onClicked) {
    chrome.contextMenus.onClicked.addListener(async (info, tab) => {
      if (info.menuItemId === CONTEXT_MENU_SAVE_PAGE) {
        const url = info.pageUrl || tab?.url;
        if (!url) return;
        const res = await quickSaveBookmark({ url, title: tab?.title || '' });
        if (res.success) {
          flashSavedBadge(tab?.id);
        }
        return;
      }

      if (info.menuItemId === CONTEXT_MENU_SAVE_LINK) {
        const url = info.linkUrl;
        if (!url) return;
        const res = await quickSaveBookmark({
          url,
          title: info.selectionText?.trim() || url,
        });
        if (res.success) {
          flashSavedBadge(tab?.id);
        }
      }
    });
  }

  // 4. Keyboard shortcut handler (Alt+Shift+B)
  if (chrome.commands?.onCommand) {
    chrome.commands.onCommand.addListener(async (command) => {
      if (command !== COMMAND_QUICK_SAVE) return;

      const [activeTab] = await chrome.tabs.query({
        active: true,
        currentWindow: true,
      });
      if (!activeTab?.url) return;

      const res = await quickSaveBookmark({
        url: activeTab.url,
        title: activeTab.title || '',
      });
      if (res.success) {
        flashSavedBadge(activeTab.id);
      }
    });
  }

  // 5. Listen to manual triggers & bookmark messages with Sender Origin Verification
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    // Security check: Ensure message comes from this extension itself
    if (sender.id !== chrome.runtime.id) {
      console.warn('[Security] Unauthorized message sender rejected:', sender.id);
      return false;
    }

    if (message.type === 'TRIGGER_SYNC' || message.type === 'SYNC_BOOKMARKS') {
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

    if (message.type === 'SAVE_BOOKMARK') {
      if (!message?.bookmark || typeof message.bookmark !== 'object') {
        sendResponse({ success: false, message: 'Dữ liệu bookmark không hợp lệ.' });
        return false;
      }
      quickSaveBookmark(message.bookmark, { triggerSync: message.triggerSync })
        .then((res) => {
          if (res.success && message.flashBadge) {
            flashSavedBadge(sender.tab?.id);
          }
          sendResponse(res);
        })
        .catch((err) =>
          sendResponse({ success: false, message: err?.message || 'Không thể lưu bookmark.' })
        );
      return true;
    }

    if (message.type === 'DELETE_BOOKMARK') {
      if (typeof message?.id !== 'string' || !message.id.trim()) {
        sendResponse({ success: false, message: 'Thiếu ID bookmark.' });
        return false;
      }
      deleteBookmarkAction(message.id, { triggerSync: message.triggerSync })
        .then(sendResponse)
        .catch((err) =>
          sendResponse({ success: false, message: err?.message || 'Không thể xóa bookmark.' })
        );
      return true;
    }

    if (message.type === 'RESTORE_BOOKMARK') {
      if (typeof message?.id !== 'string' || !message.id.trim()) {
        sendResponse({ success: false, message: 'Thiếu ID bookmark.' });
        return false;
      }
      restoreBookmarkAction(message.id, { triggerSync: message.triggerSync })
        .then(sendResponse)
        .catch((err) =>
          sendResponse({ success: false, message: err?.message || 'Không thể khôi phục bookmark.' })
        );
      return true;
    }
  });
});
