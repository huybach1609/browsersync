import {
  AuthResponse,
  BookmarkSyncRequest,
  BookmarkSyncResponse,
  SyncHistoryRequest,
  SyncHistoryResponse,
} from './types';

export class BackendHttpError extends Error {
  public readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'BackendHttpError';
    this.status = status;
  }
}

function cleanUrl(url: string): string {
  const trimmed = (url || '').trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new Error('Địa chỉ Server URL không hợp lệ (phải bắt đầu bằng http:// hoặc https://)');
  }
  return trimmed.replace(/\/+$/, '');
}

export async function checkHealth(serverUrl: string): Promise<boolean> {
  try {
    const validUrl = cleanUrl(serverUrl);
    const res = await fetch(`${validUrl}/api/health`, {
      method: 'GET',
      headers: { 'Accept': 'application/json' },
    });
    if (!res.ok) return false;
    const data = await res.json();
    return data.status === 'ok';
  } catch {
    return false;
  }
}

export async function loginUser(
  serverUrl: string,
  username: string,
  password: string
): Promise<AuthResponse> {
  const validUrl = cleanUrl(serverUrl);
  const res = await fetch(`${validUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });

  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData.error || `Đăng nhập thất bại (Mã lỗi: ${res.status})`);
  }

  return await res.json();
}

export async function registerUser(
  serverUrl: string,
  username: string,
  password: string
): Promise<AuthResponse> {
  const validUrl = cleanUrl(serverUrl);
  const res = await fetch(`${validUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });

  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData.error || `Đăng ký thất bại (Mã lỗi: ${res.status})`);
  }

  return await res.json();
}

export async function syncHistoryWithServer(
  serverUrl: string,
  token: string,
  request: SyncHistoryRequest
): Promise<SyncHistoryResponse> {
  const validUrl = cleanUrl(serverUrl);
  const res = await fetch(`${validUrl}/api/history/sync`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token}`,
    },
    body: JSON.stringify(request),
  });

  if (res.status === 401) {
    throw new Error('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
  }

  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData.error || `Đồng bộ thất bại (Mã lỗi: ${res.status})`);
  }

  return await res.json();
}

export async function syncBookmarksWithServer(
  serverUrl: string,
  token: string,
  request: BookmarkSyncRequest
): Promise<BookmarkSyncResponse> {
  const validUrl = cleanUrl(serverUrl);
  const res = await fetch(`${validUrl}/api/bookmarks/sync`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token}`,
    },
    body: JSON.stringify(request),
  });

  if (res.status === 401) {
    throw new BackendHttpError(401, 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
  }

  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new BackendHttpError(
      res.status,
      errData.error || `Đồng bộ bookmark thất bại (Mã lỗi: ${res.status})`
    );
  }

  return await res.json();
}
