import {
  PulledHistoryItem,
  SyncHistoryItem,
  SyncSettings,
  WebDavDeltaPayload,
  WebDavDeviceCursors,
  WebDavDeviceInfo,
  WebDavSettings,
  WebDavSyncResult,
  WebDavTestResult,
} from './types';
import { parsePropfindXml, WebDavEntry } from './webdavXml';

export const WEBDAV_TIMEOUT_MS = 15000;
export const WEBDAV_INFO_UPDATE_INTERVAL_MS = 30 * 60 * 1000;
export const WEBDAV_COMPACTION_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
export const WEBDAV_COMPACTION_MIN_DELTAS = 50;
export const WEBDAV_COMPACTION_RETENTION_MS = 24 * 60 * 60 * 1000;
export const WEBDAV_SNAPSHOT_MAX_ITEMS = 20000;

export interface WebDavCompactionResult {
  compacted: boolean;
  compactedFileCount: number;
  deletedFileCount: number;
  totalSnapshotItems: number;
  compactedAt: number;
}

const ensuredDirKeys = new Set<string>();
const lastInfoPutAt = new Map<string, number>();

export function resetWebDavSessionCacheForTest(): void {
  ensuredDirKeys.clear();
  lastInfoPutAt.clear();
}

const PROPFIND_BODY = `<?xml version="1.0" encoding="utf-8" ?>
<d:propfind xmlns:d="DAV:">
  <d:prop>
    <d:resourcetype/>
    <d:getlastmodified/>
    <d:getcontentlength/>
  </d:prop>
</d:propfind>`;

export class WebDavHttpError extends Error {
  public readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'WebDavHttpError';
    this.status = status;
  }
}

export class WebDavJsonParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WebDavJsonParseError';
  }
}

/**
 * Encodes Basic Auth credentials safely for Unicode strings (UTF-8).
 */
export function encodeBasicAuth(username: string, password: string): string {
  const bytes = new TextEncoder().encode(`${username}:${password}`);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return `Basic ${btoa(binary)}`;
}

/**
 * Validates and normalizes the base WebDAV URL, preserving any subpath
 * (e.g. Nextcloud `/remote.php/dav/files/alice`) without trailing slashes.
 */
export function normalizeWebDavUrl(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new Error('WebDAV URL không hợp lệ (phải bắt đầu bằng http:// hoặc https://)');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('WebDAV URL không đúng định dạng');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('WebDAV URL chỉ hỗ trợ giao thức http:// hoặc https://');
  }

  const cleanPathname = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${cleanPathname}`;
}

/**
 * Normalizes the configured syncPath, preventing path traversal (`..`).
 */
export function normalizeSyncPath(rawPath?: string): string {
  const trimmed = (rawPath || '').trim();
  if (!trimmed) {
    return '/browsersync';
  }

  const segments = trimmed.split('/').filter((s) => s.length > 0 && s !== '.');
  for (const seg of segments) {
    if (seg === '..') {
      throw new Error('Thư mục đồng bộ WebDAV không được chứa ".."');
    }
  }

  if (segments.length === 0) {
    return '/browsersync';
  }

  return '/' + segments.join('/');
}

/**
 * Joins a normalized base WebDAV URL with one or more path segments,
 * encoding each segment safely while preserving any subpath in baseUrl.
 */
export function joinWebDavUrl(baseUrl: string, ...paths: string[]): string {
  const cleanBase = normalizeWebDavUrl(baseUrl);
  const encodedSegments: string[] = [];

  for (const part of paths) {
    const segments = (part || '').split('/').filter((s) => s.length > 0 && s !== '.');
    for (const seg of segments) {
      if (seg === '..') {
        throw new Error('Đường dẫn WebDAV không hợp lệ');
      }
      encodedSegments.push(encodeURIComponent(seg));
    }
  }

  return encodedSegments.length > 0 ? `${cleanBase}/${encodedSegments.join('/')}` : cleanBase;
}

export function formatWebDavHttpError(status: number, context: string): string {
  if (status === 401) {
    return `${context}: Sai tên đăng nhập hoặc mật khẩu/App Password (401)`;
  }
  if (status === 403) {
    return `${context}: Không có quyền truy cập hoặc ghi dữ liệu (403)`;
  }
  if (status === 404) {
    return `${context}: Không tìm thấy đường dẫn trên máy chủ WebDAV (404)`;
  }
  if (status === 409) {
    return `${context}: Thiếu thư mục cha trên máy chủ WebDAV (409)`;
  }
  if (status >= 500) {
    return `${context}: Máy chủ WebDAV gặp lỗi nội bộ (${status})`;
  }
  return `${context}: Lỗi WebDAV (Mã ${status})`;
}

async function webdavFetch(url: string, init: RequestInit): Promise<Response> {
  const signal =
    init.signal ??
    (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(WEBDAV_TIMEOUT_MS)
      : undefined);

  try {
    return await fetch(url, { ...init, signal });
  } catch (err: any) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      throw new Error('Kết nối tới máy chủ WebDAV quá thời gian chờ (timeout)');
    }
    throw new Error(err?.message || 'Không thể kết nối tới máy chủ WebDAV');
  }
}

export async function propfind(
  url: string,
  authHeader: string,
  depth: 0 | 1
): Promise<WebDavEntry[]> {
  const res = await webdavFetch(url, {
    method: 'PROPFIND',
    headers: {
      Authorization: authHeader,
      Depth: String(depth),
      'Content-Type': 'application/xml; charset=utf-8',
    },
    body: PROPFIND_BODY,
  });

  if (res.status !== 207 && res.status !== 200) {
    throw new WebDavHttpError(res.status, formatWebDavHttpError(res.status, 'PROPFIND'));
  }

  const xml = await res.text();
  return parsePropfindXml(xml, url);
}

export async function mkcol(url: string, authHeader: string): Promise<void> {
  const res = await webdavFetch(url, {
    method: 'MKCOL',
    headers: {
      Authorization: authHeader,
    },
  });

  // 200, 201, 204: created; 405: collection already exists (RFC 4918); 301/302: redirect/exists
  if (
    res.status === 200 ||
    res.status === 201 ||
    res.status === 204 ||
    res.status === 301 ||
    res.status === 302 ||
    res.status === 405
  ) {
    return;
  }

  throw new WebDavHttpError(res.status, formatWebDavHttpError(res.status, 'MKCOL'));
}

export async function ensurePathSegments(
  baseUrl: string,
  authHeader: string,
  fullPath: string
): Promise<void> {
  const segments = fullPath.split('/').filter(Boolean);
  let currentUrl = baseUrl;
  for (const seg of segments) {
    currentUrl = joinWebDavUrl(currentUrl, seg);
    await mkcol(currentUrl, authHeader);
  }
}

/**
 * Ensures the per-device directory tree exists on the WebDAV server:
 * {syncPath}/devices/{deviceId}/deltas
 */
export async function ensureDirectories(
  webdav: WebDavSettings,
  deviceId: string
): Promise<void> {
  const baseUrl = normalizeWebDavUrl(webdav.url);
  const syncPath = normalizeSyncPath(webdav.syncPath);
  const authHeader = encodeBasicAuth(webdav.username, webdav.password);

  await ensurePathSegments(baseUrl, authHeader, `${syncPath}/devices/${deviceId}/deltas`);
}

/**
 * Tests WebDAV credentials and write permissions without throwing.
 */
export async function testWebDavConnection(webdav: WebDavSettings): Promise<WebDavTestResult> {
  let hostname = '';
  try {
    const baseUrl = normalizeWebDavUrl(webdav.url);
    hostname = new URL(baseUrl).hostname;

    if (!webdav.username?.trim() || !webdav.password) {
      return {
        ok: false,
        hostname,
        message: 'Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu WebDAV',
      };
    }

    const syncPath = normalizeSyncPath(webdav.syncPath);
    const authHeader = encodeBasicAuth(webdav.username.trim(), webdav.password);

    await propfind(baseUrl, authHeader, 0);
    await ensurePathSegments(baseUrl, authHeader, syncPath);

    return {
      ok: true,
      status: 207,
      hostname,
      message: 'Kết nối WebDAV thành công',
    };
  } catch (err: any) {
    return {
      ok: false,
      status: err instanceof WebDavHttpError ? err.status : undefined,
      hostname: hostname || undefined,
      message: err?.message || 'Kiểm tra kết nối WebDAV thất bại',
    };
  }
}

const DELTA_FILENAME_REGEX = /^delta_(\d+)\.json$/;
const PULL_CONCURRENCY = 4;

function isValidWebUrl(urlString: string): boolean {
  try {
    const parsed = new URL(urlString);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function getAppVersion(): string {
  if (typeof chrome !== 'undefined' && chrome.runtime?.getManifest) {
    return chrome.runtime.getManifest()?.version || '0.0.1';
  }
  return '0.0.1';
}

export async function putJson(url: string, authHeader: string, payload: unknown): Promise<void> {
  const res = await webdavFetch(url, {
    method: 'PUT',
    headers: {
      Authorization: authHeader,
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    throw new WebDavHttpError(res.status, formatWebDavHttpError(res.status, 'PUT'));
  }
}

export async function deleteResource(url: string, authHeader: string): Promise<void> {
  const res = await webdavFetch(url, {
    method: 'DELETE',
    headers: {
      Authorization: authHeader,
    },
  });

  if (res.ok || res.status === 404) {
    return;
  }

  throw new WebDavHttpError(res.status, formatWebDavHttpError(res.status, 'DELETE'));
}

export async function getJson<T>(url: string, authHeader: string): Promise<T | null> {
  const res = await webdavFetch(url, {
    method: 'GET',
    headers: {
      Authorization: authHeader,
      Accept: 'application/json',
    },
  });

  if (res.status === 404) {
    return null;
  }

  if (!res.ok) {
    throw new WebDavHttpError(res.status, formatWebDavHttpError(res.status, 'GET'));
  }

  const text = await res.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new WebDavJsonParseError(`Dữ liệu JSON không hợp lệ tại ${url}`);
  }
}

export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (nextIndex < items.length) {
      const current = nextIndex++;
      results[current] = await worker(items[current]);
    }
  }

  const workerCount = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

function appendValidItems(
  target: PulledHistoryItem[],
  payload: WebDavDeltaPayload | null,
  fallbackDeviceId: string,
  fallbackTimestamp: number
): void {
  if (!payload || !Array.isArray(payload.items)) return;
  const deviceId = payload.deviceId || fallbackDeviceId;
  const createdAt =
    typeof payload.timestamp === 'number' && Number.isFinite(payload.timestamp)
      ? payload.timestamp
      : fallbackTimestamp;

  for (const item of payload.items) {
    if (!item?.url || !isValidWebUrl(item.url)) continue;
    const visitTime =
      typeof item.visitTime === 'number' && Number.isFinite(item.visitTime)
        ? item.visitTime
        : createdAt;
    target.push({
      url: item.url,
      title: item.title || '',
      visitTime,
      deviceId,
      createdAt,
    });
  }
}

async function putJsonWithAutoDir(
  url: string,
  authHeader: string,
  payload: unknown,
  webdav: WebDavSettings,
  deviceId: string,
  cacheKey: string
): Promise<void> {
  if (!ensuredDirKeys.has(cacheKey)) {
    await ensureDirectories(webdav, deviceId);
    ensuredDirKeys.add(cacheKey);
  }

  try {
    await putJson(url, authHeader, payload);
  } catch (err) {
    if (err instanceof WebDavHttpError && (err.status === 404 || err.status === 409)) {
      ensuredDirKeys.delete(cacheKey);
      await ensureDirectories(webdav, deviceId);
      ensuredDirKeys.add(cacheKey);
      await putJson(url, authHeader, payload);
      return;
    }
    throw err;
  }
}

/**
 * Pushes local pending history items as a delta file under this device's folder
 * and updates the device's info.json metadata.
 */
export async function pushWebDavDelta(
  settings: SyncSettings,
  items: SyncHistoryItem[],
  now?: number
): Promise<{ savedCount: number; pushedAt: number }> {
  const validItems = items.filter((item) => Boolean(item?.url) && isValidWebUrl(item.url));
  const baseUrl = normalizeWebDavUrl(settings.webdav.url);
  const syncPath = normalizeSyncPath(settings.webdav.syncPath);
  const authHeader = encodeBasicAuth(settings.webdav.username.trim(), settings.webdav.password);
  const cacheKey = `${baseUrl}|${syncPath}|${settings.deviceId}`;

  const pushedAt = now ?? Date.now();
  const infoUrl = joinWebDavUrl(baseUrl, syncPath, 'devices', settings.deviceId, 'info.json');
  const infoPayload: WebDavDeviceInfo = {
    deviceId: settings.deviceId,
    deviceName: settings.deviceName,
    lastActive: pushedAt,
    appVersion: getAppVersion(),
  };

  if (validItems.length > 0) {
    const deltaUrl = joinWebDavUrl(
      baseUrl,
      syncPath,
      'devices',
      settings.deviceId,
      'deltas',
      `delta_${pushedAt}.json`
    );
    const payload: WebDavDeltaPayload = {
      deviceId: settings.deviceId,
      deviceName: settings.deviceName,
      timestamp: pushedAt,
      items: validItems,
    };
    await putJsonWithAutoDir(deltaUrl, authHeader, payload, settings.webdav, settings.deviceId, cacheKey);
    await putJsonWithAutoDir(infoUrl, authHeader, infoPayload, settings.webdav, settings.deviceId, cacheKey);
    lastInfoPutAt.set(cacheKey, pushedAt);
  } else {
    const prevInfoAt = lastInfoPutAt.get(cacheKey);
    if (prevInfoAt === undefined || pushedAt - prevInfoAt >= WEBDAV_INFO_UPDATE_INTERVAL_MS) {
      await putJsonWithAutoDir(infoUrl, authHeader, infoPayload, settings.webdav, settings.deviceId, cacheKey);
      lastInfoPutAt.set(cacheKey, pushedAt);
    }
  }

  return {
    savedCount: validItems.length,
    pushedAt,
  };
}

type DeltaFetchOutcome =
  | { ts: number; kind: 'ok'; payload: WebDavDeltaPayload | null }
  | { ts: number; kind: 'corrupt'; error: unknown }
  | { ts: number; kind: 'failed'; error: unknown };

/**
 * Pulls new delta files (and snapshot_latest.json on initial/reset sync)
 * from all other devices using per-device timestamp cursors.
 */
export async function pullWebDavDeltas(
  settings: SyncSettings,
  cursors: WebDavDeviceCursors
): Promise<{
  pulledItems: PulledHistoryItem[];
  nextCursors: WebDavDeviceCursors;
  syncedAt: number;
}> {
  const baseUrl = normalizeWebDavUrl(settings.webdav.url);
  const syncPath = normalizeSyncPath(settings.webdav.syncPath);
  const authHeader = encodeBasicAuth(settings.webdav.username.trim(), settings.webdav.password);
  const nextCursors: WebDavDeviceCursors = { ...cursors };
  const rawPulled: PulledHistoryItem[] = [];

  const devicesUrl = joinWebDavUrl(baseUrl, syncPath, 'devices');
  let deviceEntries: WebDavEntry[];
  try {
    deviceEntries = await propfind(devicesUrl, authHeader, 1);
  } catch (err) {
    if (err instanceof WebDavHttpError && err.status === 404) {
      return { pulledItems: [], nextCursors, syncedAt: Date.now() };
    }
    throw err;
  }

  const remoteDevices = deviceEntries.filter(
    (entry) => entry.isCollection && entry.name.length > 0 && entry.name !== settings.deviceId
  );

  for (const deviceEntry of remoteDevices) {
    const remoteId = deviceEntry.name;
    const lastTs = cursors[remoteId] ?? 0;
    let maxProcessedTs = lastTs;

    if (lastTs === 0) {
      const snapshotUrl = joinWebDavUrl(
        baseUrl,
        syncPath,
        'devices',
        remoteId,
        'snapshot_latest.json'
      );
      try {
        const snapshot = await getJson<WebDavDeltaPayload>(snapshotUrl, authHeader);
        if (snapshot !== null) {
          appendValidItems(rawPulled, snapshot, remoteId, snapshot.timestamp || 0);
          const snapshotTs =
            typeof snapshot.timestamp === 'number' &&
            Number.isFinite(snapshot.timestamp) &&
            snapshot.timestamp > 0
              ? snapshot.timestamp
              : 1;
          maxProcessedTs = Math.max(maxProcessedTs, snapshotTs);
          if (maxProcessedTs > lastTs) {
            nextCursors[remoteId] = maxProcessedTs;
          }
        }
      } catch (err) {
        console.warn(`[WebDAV] Failed to read snapshot for ${remoteId}:`, err);
      }
    }

    const deltasUrl = joinWebDavUrl(baseUrl, syncPath, 'devices', remoteId, 'deltas');
    let deltaEntries: WebDavEntry[];
    try {
      deltaEntries = await propfind(deltasUrl, authHeader, 1);
    } catch (err) {
      if (err instanceof WebDavHttpError && err.status === 404) {
        continue;
      }
      throw err;
    }

    const pendingFiles = deltaEntries
      .filter((entry) => !entry.isCollection)
      .map((entry) => {
        const match = DELTA_FILENAME_REGEX.exec(entry.name);
        if (!match) return null;
        const ts = Number(match[1]);
        if (!Number.isFinite(ts) || ts <= maxProcessedTs) return null;
        return { name: entry.name, ts };
      })
      .filter((item): item is { name: string; ts: number } => item !== null)
      .sort((a, b) => a.ts - b.ts);

    if (pendingFiles.length === 0) {
      continue;
    }

    const outcomes = await mapWithConcurrency<
      { name: string; ts: number },
      DeltaFetchOutcome
    >(pendingFiles, PULL_CONCURRENCY, async (file) => {
      const fileUrl = joinWebDavUrl(
        baseUrl,
        syncPath,
        'devices',
        remoteId,
        'deltas',
        file.name
      );
      try {
        const payload = await getJson<WebDavDeltaPayload>(fileUrl, authHeader);
        return { ts: file.ts, kind: 'ok', payload };
      } catch (err) {
        if (err instanceof WebDavJsonParseError) {
          return { ts: file.ts, kind: 'corrupt', error: err };
        }
        return { ts: file.ts, kind: 'failed', error: err };
      }
    });

    for (const outcome of outcomes) {
      if (outcome.kind === 'failed') {
        console.warn(`[WebDAV] Stopping cursor advance for ${remoteId} at ${maxProcessedTs}:`, outcome.error);
        break;
      }
      if (outcome.kind === 'corrupt') {
        console.warn(`[WebDAV] Skipping corrupt delta ${outcome.ts} for ${remoteId}:`, outcome.error);
        maxProcessedTs = outcome.ts;
        continue;
      }
      appendValidItems(rawPulled, outcome.payload, remoteId, outcome.ts);
      maxProcessedTs = outcome.ts;
    }

    if (maxProcessedTs > lastTs) {
      nextCursors[remoteId] = maxProcessedTs;
    }
  }

  const seen = new Set<string>();
  const pulledItems: PulledHistoryItem[] = [];
  for (const item of rawPulled) {
    const key = `${item.url}\0${item.visitTime}`;
    if (seen.has(key)) continue;
    seen.add(key);
    pulledItems.push(item);
  }

  return {
    pulledItems,
    nextCursors,
    syncedAt: Date.now(),
  };
}

/**
 * Performs a full two-way WebDAV sync: pushes local pending items first,
 * invokes `onPushSuccess` immediately so the queue is cleared even if pull fails,
 * and then pulls deltas from remote devices.
 */
export async function syncHistoryWithWebDav(
  settings: SyncSettings,
  pendingItems: SyncHistoryItem[],
  cursors: WebDavDeviceCursors,
  options?: {
    onPushSuccess?: () => Promise<void> | void;
    now?: number;
  }
): Promise<WebDavSyncResult> {
  const pushResult = await pushWebDavDelta(settings, pendingItems, options?.now);
  await options?.onPushSuccess?.();

  const pullResult = await pullWebDavDeltas(settings, cursors);
  return {
    serverTimestamp: pullResult.syncedAt,
    savedCount: pushResult.savedCount,
    pulledItems: pullResult.pulledItems,
    nextCursors: pullResult.nextCursors,
  };
}

/**
 * Compacts own device's delta files older than `retentionMs` (default 24h)
 * into `snapshot_latest.json` when total deltas exceed `minDeltaCount` (default 50).
 * Uses strict Write-before-Delete ordering so no delta is ever deleted if snapshot PUT fails.
 */
export async function compactOwnWebDavDeltas(
  settings: SyncSettings,
  options?: {
    now?: number;
    minDeltaCount?: number;
    retentionMs?: number;
    maxSnapshotItems?: number;
  }
): Promise<WebDavCompactionResult> {
  const now = options?.now ?? Date.now();
  const minDeltaCount = options?.minDeltaCount ?? WEBDAV_COMPACTION_MIN_DELTAS;
  const retentionMs = options?.retentionMs ?? WEBDAV_COMPACTION_RETENTION_MS;
  const maxSnapshotItems = options?.maxSnapshotItems ?? WEBDAV_SNAPSHOT_MAX_ITEMS;

  const baseUrl = normalizeWebDavUrl(settings.webdav.url);
  const syncPath = normalizeSyncPath(settings.webdav.syncPath);
  const authHeader = encodeBasicAuth(settings.webdav.username.trim(), settings.webdav.password);

  const deltasUrl = joinWebDavUrl(baseUrl, syncPath, 'devices', settings.deviceId, 'deltas');
  let deltaEntries: WebDavEntry[];
  try {
    deltaEntries = await propfind(deltasUrl, authHeader, 1);
  } catch (err) {
    if (err instanceof WebDavHttpError && err.status === 404) {
      return {
        compacted: false,
        compactedFileCount: 0,
        deletedFileCount: 0,
        totalSnapshotItems: 0,
        compactedAt: now,
      };
    }
    throw err;
  }

  const allDeltas = deltaEntries
    .filter((entry) => !entry.isCollection)
    .map((entry) => {
      const match = DELTA_FILENAME_REGEX.exec(entry.name);
      if (!match) return null;
      const ts = Number(match[1]);
      if (!Number.isFinite(ts)) return null;
      return { name: entry.name, ts };
    })
    .filter((item): item is { name: string; ts: number } => item !== null);

  if (allDeltas.length <= minDeltaCount) {
    return {
      compacted: false,
      compactedFileCount: 0,
      deletedFileCount: 0,
      totalSnapshotItems: 0,
      compactedAt: now,
    };
  }

  const cutoffTs = now - retentionMs;
  const eligibleFiles = allDeltas
    .filter((f) => f.ts < cutoffTs)
    .sort((a, b) => a.ts - b.ts);

  if (eligibleFiles.length === 0) {
    return {
      compacted: false,
      compactedFileCount: 0,
      deletedFileCount: 0,
      totalSnapshotItems: 0,
      compactedAt: now,
    };
  }

  const snapshotUrl = joinWebDavUrl(
    baseUrl,
    syncPath,
    'devices',
    settings.deviceId,
    'snapshot_latest.json'
  );

  let existingSnapshot: WebDavDeltaPayload | null = null;
  try {
    existingSnapshot = await getJson<WebDavDeltaPayload>(snapshotUrl, authHeader);
  } catch (err) {
    if (err instanceof WebDavJsonParseError) {
      console.warn('[WebDAV] Corrupt snapshot_latest.json ignored during compaction:', err);
      existingSnapshot = null;
    } else {
      throw err;
    }
  }

  const outcomes = await mapWithConcurrency<{ name: string; ts: number }, DeltaFetchOutcome>(
    eligibleFiles,
    PULL_CONCURRENCY,
    async (file) => {
      const fileUrl = joinWebDavUrl(
        baseUrl,
        syncPath,
        'devices',
        settings.deviceId,
        'deltas',
        file.name
      );
      try {
        const payload = await getJson<WebDavDeltaPayload>(fileUrl, authHeader);
        return { ts: file.ts, kind: 'ok', payload };
      } catch (err) {
        if (err instanceof WebDavJsonParseError) {
          return { ts: file.ts, kind: 'corrupt', error: err };
        }
        return { ts: file.ts, kind: 'failed', error: err };
      }
    }
  );

  const contiguousFiles: Array<{ name: string; ts: number; payload: WebDavDeltaPayload | null }> = [];
  for (let i = 0; i < outcomes.length; i++) {
    const outcome = outcomes[i];
    if (outcome.kind === 'failed') {
      console.warn(
        `[WebDAV] Stopping compaction prefix at delta_${outcome.ts}.json:`,
        outcome.error
      );
      break;
    }
    if (outcome.kind === 'corrupt') {
      console.warn(
        `[WebDAV] Skipping corrupt delta_${outcome.ts}.json during compaction:`,
        outcome.error
      );
      contiguousFiles.push({ name: eligibleFiles[i].name, ts: outcome.ts, payload: null });
      continue;
    }
    contiguousFiles.push({ name: eligibleFiles[i].name, ts: outcome.ts, payload: outcome.payload });
  }

  if (contiguousFiles.length === 0) {
    return {
      compacted: false,
      compactedFileCount: 0,
      deletedFileCount: 0,
      totalSnapshotItems: 0,
      compactedAt: now,
    };
  }

  const deduped = new Map<string, SyncHistoryItem>();
  const collectItems = (items: SyncHistoryItem[] | undefined, fallbackTs: number) => {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (!item?.url || !isValidWebUrl(item.url)) continue;
      const visitTime =
        typeof item.visitTime === 'number' && Number.isFinite(item.visitTime)
          ? item.visitTime
          : fallbackTs;
      const key = `${item.url}\0${visitTime}`;
      if (!deduped.has(key)) {
        deduped.set(key, {
          url: item.url,
          title: item.title || '',
          visitTime,
          ...(item.visitCount !== undefined ? { visitCount: item.visitCount } : {}),
        });
      }
    }
  };

  const existingSnapshotTs =
    existingSnapshot &&
    typeof existingSnapshot.timestamp === 'number' &&
    Number.isFinite(existingSnapshot.timestamp)
      ? existingSnapshot.timestamp
      : 0;
  collectItems(existingSnapshot?.items, existingSnapshotTs);

  let maxCompactedTs = existingSnapshotTs;
  for (const file of contiguousFiles) {
    if (file.ts > maxCompactedTs) {
      maxCompactedTs = file.ts;
    }
    collectItems(file.payload?.items, file.ts);
  }

  const mergedItems = Array.from(deduped.values())
    .sort((a, b) => a.visitTime - b.visitTime)
    .slice(-maxSnapshotItems);

  const snapshotPayload: WebDavDeltaPayload = {
    deviceId: settings.deviceId,
    deviceName: settings.deviceName,
    timestamp: maxCompactedTs,
    items: mergedItems,
  };

  // Strict Write-before-Delete: PUT snapshot_latest.json must succeed before any DELETE
  await putJson(snapshotUrl, authHeader, snapshotPayload);

  let deletedFileCount = 0;
  await mapWithConcurrency(contiguousFiles, PULL_CONCURRENCY, async (file) => {
    const fileUrl = joinWebDavUrl(
      baseUrl,
      syncPath,
      'devices',
      settings.deviceId,
      'deltas',
      file.name
    );
    try {
      await deleteResource(fileUrl, authHeader);
      deletedFileCount++;
    } catch (err) {
      console.warn(`[WebDAV] Failed to delete compacted delta ${file.name}:`, err);
    }
  });

  return {
    compacted: true,
    compactedFileCount: contiguousFiles.length,
    deletedFileCount,
    totalSnapshotItems: mergedItems.length,
    compactedAt: now,
  };
}
