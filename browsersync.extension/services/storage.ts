import { SyncHistoryItem, SyncSettings } from './types';

const SETTINGS_KEY = 'browsersync_settings';
const QUEUE_KEY = 'browsersync_pending_queue';
const LAST_SYNC_KEY = 'browsersync_last_sync_timestamp';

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
  const settings: SyncSettings = {
    serverUrl: existing.serverUrl ?? 'http://localhost:5000',
    token: existing.token ?? null,
    username: existing.username ?? null,
    deviceId: deviceId,
    deviceName: existing.deviceName ?? 'Browser Client',
    syncIntervalMinutes: existing.syncIntervalMinutes ?? 2,
  };

  if (!existing.deviceId) {
    await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
  }

  return settings;
}

export async function saveSettings(updates: Partial<SyncSettings>): Promise<SyncSettings> {
  const current = await getSettings();
  const updated: SyncSettings = { ...current, ...updates };
  await chrome.storage.local.set({ [SETTINGS_KEY]: updated });
  return updated;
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
