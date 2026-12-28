export interface SyncHistoryItem {
  url: string;
  title?: string;
  visitTime: number; // Unix epoch ms
  visitCount?: number;
}

export interface PulledHistoryItem {
  url: string;
  title?: string;
  visitTime: number;
  deviceId: string;
  createdAt: number;
}

export interface SyncHistoryRequest {
  deviceId: string;
  deviceName: string;
  lastSyncTimestamp: number;
  items: SyncHistoryItem[];
}

export interface SyncHistoryResponse {
  serverTimestamp: number;
  savedCount: number;
  pulledItems: PulledHistoryItem[];
}

export type SyncMode = 'backend' | 'webdav';

export interface WebDavSettings {
  url: string;
  username: string;
  password: string;
  syncPath: string;
}

export interface WebDavDeviceInfo {
  deviceId: string;
  deviceName: string;
  lastActive: number;
  appVersion: string;
}

export interface WebDavDeltaPayload {
  deviceId: string;
  deviceName?: string;
  timestamp: number;
  items: SyncHistoryItem[];
}

export type WebDavDeviceCursors = Record<string, number>;

export interface WebDavTestResult {
  ok: boolean;
  status?: number;
  hostname?: string;
  message: string;
}

export interface WebDavSyncResult {
  serverTimestamp: number;
  savedCount: number;
  pulledItems: PulledHistoryItem[];
  nextCursors: WebDavDeviceCursors;
}

export interface SyncSettings {
  syncMode: SyncMode;
  serverUrl: string;
  token: string | null;
  username: string | null;
  webdav: WebDavSettings;
  deviceId: string;
  deviceName: string;
  syncIntervalMinutes: number;
}

export type SyncSettingsUpdate = Omit<Partial<SyncSettings>, 'webdav'> & {
  webdav?: Partial<WebDavSettings>;
};

export interface SyncStatus {
  isSyncing: boolean;
  lastSyncTimestamp: number;
  lastSyncStatus: 'idle' | 'success' | 'error';
  lastError?: string;
  pendingCount: number;
}

export interface AuthResponse {
  token: string;
  username: string;
  userId: number;
}

export interface BookmarkItem {
  id: string;
  url: string;
  normalizedUrl: string;
  title: string;
  folder: string;
  tags: string[];
  note: string;
  faviconUrl?: string;
  deviceId: string;
  createdAt: number;
  updatedAt: number;
  deletedAt?: number | null;
}

export interface BookmarkSyncRequest {
  deviceId: string;
  deviceName: string;
  lastBookmarkSyncTimestamp: number;
  lastCursorId?: number;
  includeOwnDevice?: boolean;
  items: BookmarkItem[];
}

export interface BookmarkSyncResponse {
  serverTimestamp: number;
  nextCursorId?: number | null;
  savedCount: number;
  pulledItems: BookmarkItem[];
  hasMore?: boolean;
}

export interface WebDavBookmarkPayload {
  deviceId: string;
  deviceName?: string;
  timestamp: number;
  items: BookmarkItem[];
}

export interface WebDavBookmarkSyncResult {
  serverTimestamp: number;
  savedCount: number;
  pulledItems: BookmarkItem[];
  nextCursors: WebDavDeviceCursors;
}
