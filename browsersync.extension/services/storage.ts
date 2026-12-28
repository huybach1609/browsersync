import {
  SyncHistoryItem,
  SyncSettings,
  SyncSettingsUpdate,
  WebDavDeviceCursors,
  WebDavSettings,
} from './types';

const SETTINGS_KEY = 'browsersync_settings';
const QUEUE_KEY = 'browsersync_pending_queue';
const LAST_SYNC_KEY = 'browsersync_last_sync_timestamp';
const WEBDAV_CURSORS_KEY = 'browsersync_webdav_cursors';
const WEBDAV_COMPACTION_KEY = 'browsersync_webdav_last_compaction';

export const DEFAULT_WEBDAV_SETTINGS: WebDavSettings = {
  url: '',
  username: '',
  password: '',
  syncPath: '/browsersync',
};

function generateUUID(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export async function getSettings(): Promise<SyncSettings> {
  const data = await chrome.storage.local.get(SETTINGS_KEY);
  const existing: Partial<SyncSettings> = data[SETTINGS_KEY] || {};

  const deviceId = existing.deviceId || generateUUID();
  const existingWebdav = existing.webdav;
  const syncPath = existingWebdav?.syncPath?.trim()
    ? existingWebdav.syncPath
    : DEFAULT_WEBDAV_SETTINGS.syncPath;

  const settings: SyncSettings = {
    syncMode: existing.syncMode === 'webdav' ? 'webdav' : 'backend',
    serverUrl: existing.serverUrl ?? 'http://localhost:5000',
    token: existing.token ?? null,
    username: existing.username ?? null,
    webdav: {
      url: existingWebdav?.url ?? DEFAULT_WEBDAV_SETTINGS.url,
      username: existingWebdav?.username ?? DEFAULT_WEBDAV_SETTINGS.username,
      password: existingWebdav?.password ?? DEFAULT_WEBDAV_SETTINGS.password,
      syncPath,
    },
    deviceId: deviceId,
    deviceName: existing.deviceName ?? 'Browser Client',
    syncIntervalMinutes: existing.syncIntervalMinutes ?? 2,
  };

  if (!existing.deviceId) {
    await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
  }

  return settings;
}

export async function saveSettings(updates: SyncSettingsUpdate): Promise<SyncSettings> {
  const current = await getSettings();
  const { webdav: webdavUpdates, ...restUpdates } = updates;
  const updated: SyncSettings = {
    ...current,
    ...restUpdates,
    webdav: {
      ...current.webdav,
      ...(webdavUpdates ?? {}),
    },
  };
  await chrome.storage.local.set({ [SETTINGS_KEY]: updated });
  return updated;
}

export function isValidWebDavSyncPath(rawPath?: string): boolean {
  const segments = (rawPath || '').trim().split('/').filter(Boolean);
  return !segments.some((seg) => seg === '..');
}

export function isWebDavConfigured(settings: Pick<SyncSettings, 'webdav'>): boolean {
  const { url, username, password, syncPath } = settings.webdav || DEFAULT_WEBDAV_SETTINGS;
  const trimmedUrl = (url || '').trim();
  if (!trimmedUrl) return false;
  try {
    const parsed = new URL(trimmedUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
  } catch {
    return false;
  }
  if (!isValidWebDavSyncPath(syncPath)) {
    return false;
  }
  return (username || '').trim().length > 0 && (password || '').length > 0;
}

export async function getPendingQueue(): Promise<SyncHistoryItem[]> {
  const data = await chrome.storage.local.get(QUEUE_KEY);
  return (data[QUEUE_KEY] as SyncHistoryItem[]) || [];
}

export async function addToPendingQueue(item: SyncHistoryItem): Promise<number> {
  const queue = await getPendingQueue();
  // Filter duplicates within queue (same url within last 5 minutes)
  const isDuplicate = queue.some(
    (q) => q.url === item.url && Math.abs(q.visitTime - item.visitTime) < 300000
  );

  if (!isDuplicate) {
    queue.push(item);
    // Keep max 2000 items in queue to protect local storage
    if (queue.length > 2000) {
      queue.shift();
    }
    await chrome.storage.local.set({ [QUEUE_KEY]: queue });
  }

  return queue.length;
}

export async function removePendingItems(itemsToRemove: SyncHistoryItem[]): Promise<void> {
  if (itemsToRemove.length === 0) return;

  const removeKeys = new Set(itemsToRemove.map((item) => `${item.url}\0${item.visitTime}`));
  const current = await getPendingQueue();
  const remaining = current.filter((item) => !removeKeys.has(`${item.url}\0${item.visitTime}`));
  await chrome.storage.local.set({ [QUEUE_KEY]: remaining });
}

export async function clearPendingQueue(): Promise<void> {
  await chrome.storage.local.set({ [QUEUE_KEY]: [] });
}

export async function getLastSyncTimestamp(): Promise<number> {
  const data = await chrome.storage.local.get(LAST_SYNC_KEY);
  return (data[LAST_SYNC_KEY] as number) || 0;
}

export async function setLastSyncTimestamp(ts: number): Promise<void> {
  await chrome.storage.local.set({ [LAST_SYNC_KEY]: ts });
}

export async function getWebDavCursors(): Promise<WebDavDeviceCursors> {
  const data = await chrome.storage.local.get(WEBDAV_CURSORS_KEY);
  const raw = data[WEBDAV_CURSORS_KEY];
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

export async function setWebDavCursors(cursors: WebDavDeviceCursors): Promise<void> {
  await chrome.storage.local.set({ [WEBDAV_CURSORS_KEY]: cursors });
}

export async function clearWebDavCursors(): Promise<void> {
  await chrome.storage.local.set({ [WEBDAV_CURSORS_KEY]: {} });
}

export async function getWebDavLastCompaction(): Promise<number> {
  const data = await chrome.storage.local.get(WEBDAV_COMPACTION_KEY);
  const val = data[WEBDAV_COMPACTION_KEY];
  return typeof val === 'number' && Number.isFinite(val) && val >= 0 ? val : 0;
}

export async function setWebDavLastCompaction(ts: number): Promise<void> {
  await chrome.storage.local.set({ [WEBDAV_COMPACTION_KEY]: ts });
}
