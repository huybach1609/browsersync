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

export interface SyncSettings {
  serverUrl: string;
  token: string | null;
  username: string | null;
  deviceId: string;
  deviceName: string;
  syncIntervalMinutes: number;
}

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
