# Kế Hoạch Triển Khai: Tính Năng Save Bookmark & Đồng Bộ Đa Chế Độ (App-Managed Bookmarks)

> **Mục tiêu:** Cho phép người dùng lưu nhanh trang web yêu thích (Quick-Save kèm Folder, Tags, Note) từ Popup, Context Menu hoặc phím tắt `Alt+Shift+B`; quản lý, tìm kiếm, lọc và Export/Import ngay trong **Chrome Side Panel**; đồng bộ 2 chiều an toàn trên cả hai chế độ **WebDAV** và **Self-Hosted .NET 8 Backend**.

---

## 1. Tổng Quan & Nguyên Tắc Thiết Kế

- **Mô hình App-Managed Quick-Save:** Tách biệt hoàn toàn khỏi thanh Bookmark mặc định của Chrome (`chrome.bookmarks`), không gây xáo trộn Bookmark Bar của người dùng, hỗ trợ thêm `folder`, `tags`, `note`.
- **Tương thích ngược 100%:**
  - Không làm thay đổi hành vi hoặc cấu trúc đồng bộ **History** hiện tại (cả Backend lẫn WebDAV).
  - Extension cũ chỉ sync History và Backend cũ (chưa có `/api/bookmarks/sync`) vẫn hoạt động bình thường.
  - Database SQLite hiện có (`browsersync.db`) tự động nâng cấp thêm bảng `BookmarkRecords` mà không mất dữ liệu `Users`, `Devices`, `HistoryRecords`.
- **Thiết kế UI/UX:** Tuân thủ tuyệt đối [STYLE.md](file:///home/weback1609/Documents/source/SyncHistory/STYLE.md) — *Minimalist Monochrome* (`#09090b` / `#121215`), `lucide-react` (`strokeWidth={1.75}`), System Font Stack, không emoji, không external font.

---

## 2. Mô Hình Dữ Liệu & Thuật Toán Merge (Data Model & LWW)

### 2.1 Cấu trúc `BookmarkItem` (`browsersync.extension/services/types.ts`)
```typescript
export interface BookmarkItem {
  id: string;                 // UUID v4 cố định giữa các thiết bị
  url: string;                // URL gốc (chỉ chấp nhận http: / https:)
  normalizedUrl: string;      // URL chuẩn hóa để chống trùng
  title: string;              // Tiêu đề trang (cho phép chỉnh sửa)
  folder: string;             // "" (Chưa phân loại) hoặc "Dev/AI"
  tags: string[];             // Lowercase, trim, unique, tối đa 20 tags
  note: string;               // Ghi chú cá nhân
  faviconUrl?: string;        // Fallback nếu cần (ưu tiên Chrome /_favicon/)
  deviceId: string;           // Thiết bị tạo/cập nhật cuối cùng
  createdAt: number;          // Unix epoch ms
  updatedAt: number;          // Unix epoch ms (khóa LWW)
  deletedAt?: number | null;  // Tombstone: có giá trị => đã xóa mềm
}

export interface BookmarkSyncRequest {
  deviceId: string;
  deviceName: string;
  lastBookmarkSyncTimestamp: number;
  items: BookmarkItem[];
}

export interface BookmarkSyncResponse {
  serverTimestamp: number;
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
```

### 2.2 Quy tắc chuẩn hóa (Normalization)
1. **`normalizeBookmarkUrl(rawUrl: string): string | null`**:
   - Parse bằng `new URL(rawUrl)`. Chỉ chấp nhận `http:` hoặc `https:`; từ chối `chrome://`, `about:`, `javascript:`, `file:`, v.v.
   - Lowercase `protocol` và `hostname`.
   - Bỏ port mặc định (`:80` cho `http:`, `:443` cho `https:`).
   - Bỏ trailing `/` trên `pathname` nếu `pathname.length > 1` (ví dụ `https://example.com/docs/` → `https://example.com/docs`, giữ nguyên `https://example.com/`).
   - Giữ nguyên query params; bỏ `#` rỗng ở cuối nhưng giữ nguyên `#fragment` có nội dung.
2. **`normalizeBookmarkFolder(rawFolder: string): string`**:
   - Trim khoảng trắng, đổi `\` thành `/`, gộp nhiều `/` liên tiếp thành 1, bỏ `/` ở đầu và cuối.
3. **`normalizeBookmarkTags(rawTags: string[]): string[]`**:
   - Trim, lowercase, bỏ chuỗi rỗng, khử trùng theo thứ tự xuất hiện, giới hạn tối đa **20 tags**.

### 2.3 Thuật toán Merge LWW tất định (Deterministic Last-Write-Wins)
1. **Khớp theo `id`:**
   - Nếu `id` chưa có cục bộ → nhận bản mới.
   - Nếu đã có → so sánh bộ `(updatedAt, deviceId)`:
     - Bản nào có `updatedAt` lớn hơn thắng.
     - Nếu `updatedAt === local.updatedAt`, so sánh `deviceId` theo thứ tự từ điển (`remote.deviceId > local.deviceId`) để mọi thiết bị luôn hội tụ cùng một kết quả.
2. **Khử trùng URL khi 2 thiết bị cùng lưu 1 trang lúc offline:**
   - Duyệt toàn bộ bản ghi active (`!deletedAt`) có cùng `normalizedUrl`:
     - Chọn **keeper** là bản ghi có `(updatedAt, deviceId)` lớn nhất.
     - Hợp nhất `tags`: `union(keeper.tags, loser.tags)` (tối đa 20).
     - Nếu `keeper.note` rỗng và `loser.note` có nội dung → lấy `loser.note`; tương tự với `folder` nếu `keeper.folder` rỗng.
     - Đánh dấu tombstone (`deletedAt = now`, `updatedAt = now`) cho các `id` thua và đưa cả keeper (nếu bị chỉnh sửa metadata) lẫn các tombstone vào hàng đợi pending để các máy khác đồng bộ hội tụ.
3. **Tombstone & Thu gom rác (GC):**
   - Xóa bookmark luôn gán `deletedAt = now`, `updatedAt = now` (soft delete).
   - Tombstone tồn tại tối thiểu **30 ngày** để các thiết bị offline lâu ngày kịp kéo về trước khi bị dọn vĩnh viễn khi compaction.

---

## 3. Lưu Trữ Cục Bộ Extension (`services/bookmarkStorage.ts`)

### 3.1 Các khóa `chrome.storage.local`
- `browsersync_bookmarks`: `Record<string, BookmarkItem>` (tra cứu `O(1)` theo `id`).
- `browsersync_bookmark_pending_ops`: `Record<string, number>` (`bookmarkId -> pendingUpdatedAt`) — cơ chế ack chống race condition: `ackPendingBookmarkOps(ackedMap)` chỉ xóa key nếu `currentPending[id] <= ackedMap[id]`, bảo vệ thao tác người dùng sửa trong lúc sync đang chạy.
- `browsersync_bookmark_last_sync`: `number` (con trỏ incremental pull cho Backend).
- `browsersync_webdav_bookmark_cursors`: `WebDavDeviceCursors` (`Record<deviceId, number>` cho WebDAV).
- `browsersync_webdav_bookmark_last_compaction`: `number`.

### 3.2 Các hàm chính
- `getBookmarkMap()`, `getAllBookmarks(options?)`, `findActiveBookmarkByUrl(url)`
- `upsertLocalBookmark(input, deviceId)` (nếu `normalizedUrl` đang active đã tồn tại → cập nhật trực tiếp bản ghi đó thay vì tạo `id` mới, đồng thời ghi nhận vào `pendingBookmarkOps`)
- `softDeleteLocalBookmark(id, deviceId)`, `restoreLocalBookmark(id, deviceId)` (dùng cho Undo toast 5s)
- `getPendingBookmarkItems()`, `ackPendingBookmarkOps(ackedOps)`
- `mergeRemoteBookmarks(remoteItems, localDeviceId)` (trả về `{ mergedCount, convergedOps }`)
- `queryBookmarks(bookmarks, { search, folder, tag })`

---

## 4. Kiến Trúc Đồng Bộ Dual-Mode

### 4.1 Luồng `executeSync()` tổng thể (`services/syncEngine.ts`)

```mermaid
flowchart TD
    Start([executeSync]) --> Lock{isSyncInProgress?}
    Lock -- Có --> Abort([Trả về đang bận])
    Lock -- Không --> Mode{settings.syncMode?}

    Mode -- webdav --> WCheck{isWebDavConfigured?}
    WCheck -- Không --> Idle([Trả về chưa cấu hình])
    WCheck -- Có --> WHist[Sync History WebDAV] --> WBook[Sync Bookmarks WebDAV] --> WComp[Compaction định kỳ 7 ngày] --> Done

    Mode -- backend --> BCheck{Có token?}
    BCheck -- Không --> Idle
    BCheck -- Có --> BHist[POST /api/history/sync] --> BBook[POST /api/bookmarks/sync]
    BBook -- 200 OK --> Merge[mergeRemoteBookmarks & ack ops] --> Done
    BBook -- 404 Old Server --> Skip[Bỏ qua non-fatal, giữ History sync] --> Done
```

### 4.2 Chế độ WebDAV (`services/webdavBookmarks.ts`)
Tái sử dụng toàn bộ primitive từ [webdav.ts](file:///home/weback1609/Documents/source/SyncHistory/browsersync.extension/services/webdav.ts) (`propfind`, `mkcol`, `deleteResource`, `ensureDirectories`, `joinWebDavUrl`, cache thư mục theo session + tự tạo lại khi `404`/`409`):

```text
{syncPath}/devices/{deviceId}/
├── info.json
├── deltas/                      # History (giữ nguyên)
├── snapshot_latest.json         # History snapshot (giữ nguyên)
└── bookmarks/                   # MỚI — tách biệt hoàn toàn
    ├── ops_{timestamp}.json     # WebDavBookmarkPayload
    └── snapshot_latest.json     # Snapshot gom định kỳ
```

- **`pushWebDavBookmarkOps`**: Nếu có `pendingItems`, ghi `PUT .../bookmarks/ops_${now}.json` rồi gọi `onPushSuccess` để `ackPendingBookmarkOps`.
- **`pullWebDavBookmarkOps`**:
  - Liệt kê các thiết bị khác trong `{syncPath}/devices/`. Nếu thiết bị remote chưa có thư mục `bookmarks/` (`404`) → bỏ qua an toàn (tương thích thiết bị cũ chỉ sync History).
  - Nếu `cursor === 0` và tồn tại `bookmarks/snapshot_latest.json` → tải snapshot và cập nhật `nextCursors[remoteId]` ngay cả khi chưa có file `ops_*.json` mới.
  - Tải các file `ops_{ts}.json` có `ts > cursor` với concurrency = 4; **dừng cập nhật cursor** tại file lỗi nếu gặp lỗi HTTP/network; bỏ qua file JSON hỏng.
- **`compactOwnWebDavBookmarks`**:
  - Chạy khi đủ chu kỳ **7 ngày**, có **>= 50** file `ops_*.json` cũ hơn **24 giờ**.
  - Áp dụng nghiêm ngặt **Write-before-Delete**: chỉ xóa các file `ops_*.json` sau khi `PUT bookmarks/snapshot_latest.json` thành công.
  - Nếu một file `ops` lỗi `GET`, chỉ gom đến **tiền tố liên tiếp (contiguous prefix)** để `snapshot.timestamp` không nhảy qua dữ liệu chưa đọc.
  - Dọn tombstone có `deletedAt < now - 30 ngày`.

### 4.3 Chế độ Self-Hosted .NET 8 Backend (`browsersync.backend/`)
1. **Entity `BookmarkRecord` (`Models/Entities.cs`):**
   - `Id` (PK `long`), `UserId` (`int`, FK → `User`), `SyncId` (`string` UUID), `DeviceId`, `Url`, `NormalizedUrl`, `Title`, `Folder`, `TagsJson` (`string`), `Note`, `FaviconUrl` (`string?`), `CreatedAtEpochMs`, `UpdatedAtEpochMs`, `DeletedAtEpochMs` (`long?`), `ServerUpdatedAtEpochMs` (`long`).
   - Indexes trong `Data/AppDbContext.cs`:
     - `UNIQUE (UserId, SyncId)`
     - `INDEX (UserId, ServerUpdatedAtEpochMs)`
     - `INDEX (UserId, NormalizedUrl)`
2. **Nâng cấp SQLite an toàn (`Program.cs`):**
   - Giữ `db.Database.EnsureCreated()` cho DB mới tinh.
   - Với `browsersync.db` đã tồn tại từ trước (`EnsureCreated()` bỏ qua không tạo bảng mới), chạy câu lệnh SQL idempotent `CREATE TABLE IF NOT EXISTS "BookmarkRecords" (...)` và `CREATE [UNIQUE] INDEX IF NOT EXISTS ...` ngay lúc khởi động.
3. **Endpoints (`Program.cs`, `.RequireAuthorization()`):**
   - `POST /api/bookmarks/sync`:
     - Validate URL (`http`/`https`), upsert từng item theo quy tắc LWW `(UpdatedAtEpochMs, DeviceId)`.
     - Nếu bản trên server thắng xung đột, đưa bản thắng đó vào `PulledItems` để client đồng bộ lại.
     - Pull các bản ghi có `ServerUpdatedAtEpochMs > LastBookmarkSyncTimestamp` (giới hạn batch 500, trả `HasMore = true` nếu còn).
   - `GET /api/bookmarks`:
     - Hỗ trợ `page`, `pageSize`, `search`, `folder`, `tag`, `includeDeleted=false`.
4. **Client API (`services/api.ts`):**
   - Thêm `syncBookmarksWithServer(serverUrl, token, request)`. Nếu server cũ trả `404`, `syncEngine.ts` xử lý như cảnh báo non-fatal và không làm fail History sync.

---

## 5. Quyền MV3, Lối Vào Quick-Save & Background (`wxt.config.ts`, `entrypoints/background.ts`)

1. **`browsersync.extension/wxt.config.ts`:**
   - Bổ sung `permissions`: `'activeTab'`, `'contextMenus'`, `'sidePanel'`, `'favicon'`.
   - Bổ sung `commands`:
     ```typescript
     commands: {
       'quick-save-bookmark': {
         suggested_key: { default: 'Alt+Shift+B' },
         description: 'Save current page as bookmark',
       },
     }
     ```
2. **Context Menus & Keyboard Shortcut (`entrypoints/background.ts`):**
   - Đăng ký 2 menu idempotent khi `onInstalled`: `"save-page-bookmark"` (`contexts: ['page']`) và `"save-link-bookmark"` (`contexts: ['link']`).
   - Khi nhấn phím tắt `quick-save-bookmark` hoặc Context Menu → gọi `quickSaveBookmark(url, title)` → chớp badge xanh `✓` trên icon extension trong **2 giây** → kích hoạt `executeSync()` không chặn nếu đã cấu hình sync.
3. **Runtime Messages (kiểm tra `sender.id !== chrome.runtime.id`):**
   - `SAVE_BOOKMARK`, `DELETE_BOOKMARK`, `RESTORE_BOOKMARK`, `SYNC_BOOKMARKS`.

---

## 6. Giao Diện Người Dùng (`STYLE.md`) & Đa Ngôn Ngữ (`services/i18n.ts`)

### 6.1 Popup (`entrypoints/popup/App.tsx`, `App.css` — rộng cố định `350px`)
- **Header:** Thêm nút icon `PanelRightOpen` gọi `chrome.sidePanel.open({ windowId })` trực tiếp trong click handler (giữ đúng user gesture của Chrome).
- **Quick-Save Current Page Card** (đặt phía trên Status Card, hoạt động ngay cả khi chưa cấu hình sync/offline; ẩn hoặc disable trên URL nội bộ `chrome://`, `about:`):
  - Hiển thị favicon (`/_favicon/?pageUrl=...&size=32`), tiêu đề rút gọn + domain.
  - Trạng thái chưa lưu: nút **Save Bookmark** (1-click) + nút mở form chỉnh **Folder / Tags / Note**.
  - Trạng thái đã lưu: badge **Saved** (`BookmarkCheck`) + nút sửa nhanh / xóa.
- **Status Card:** Bổ sung dòng hiển thị tổng số **Bookmarks** và số thay đổi đang chờ sync.

### 6.2 Chrome Side Panel (`entrypoints/sidepanel/`)
- **Files:** `index.html`, `main.tsx`, `App.tsx`, `App.css` (dùng chung token CSS Monochrome từ `STYLE.md`).
- **Tính năng:**
  - Header: nút `+ Save Current Page`, nút `Sync Now` (kèm hiệu ứng xoay khi đang sync), menu **Export / Import**.
  - Thanh tìm kiếm tức thì (phím `/` để focus, `Esc` để xóa) tìm theo `title`, `url`, `tags`, `note`.
  - Bộ lọc **Folder** (dropdown) và **Tag chips** (click để lọc/bỏ lọc).
  - Danh sách Bookmark card: favicon, title, domain, tags, ghi chú thu gọn, nút mở tab mới, copy URL, **sửa inline** (title, folder, tags, note), **xóa mềm kèm Undo toast 5 giây**.
  - Lắng nghe `chrome.storage.onChanged` để tự động đồng bộ realtime với Popup và Background.
- **Export / Import (`services/bookmarkPortability.ts`):**
  - **JSON:** Xuất/nhập đầy đủ metadata (`url`, `title`, `folder`, `tags`, `note`, `createdAt`, `updatedAt`).
  - **Netscape Bookmark HTML:** Xuất/nhập chuẩn trình duyệt Chrome/Firefox/Edge; parser thuần chuỗi/DOM an toàn (chặn XSS, không thực thi script, chỉ nhận `http`/`https`).

---

## 7. Kế Hoạch Kiểm Thử & Lộ Trình 7 Hạng Mục

| Phase | Hạng mục | Kiểm thử chính |
| :--- | :--- | :--- |
| **Phase 1** | `types.ts`, `bookmarkStorage.ts` | Unit tests: URL/folder/tag normalization, LWW merge, offline URL dedup, tombstone, race-safe pending ack |
| **Phase 2A** | .NET Backend (`Entities`, `AppDbContext`, `Program.cs`) + `api.ts` | `dotnet build`, test nâng cấp SQLite từ DB cũ, test `/api/bookmarks/sync` & `/api/bookmarks` |
| **Phase 2B** | WebDAV Bookmarks (`webdavBookmarks.ts`) | Unit tests: push/pull per-device, 404 device cũ, cursor error safety, Write-before-Delete compaction & 30d tombstone GC |
| **Phase 3** | `wxt.config.ts`, `syncEngine.ts`, `background.ts` | Unit tests: dual-mode sync History+Bookmarks, 404 fallback backend cũ, context menu / shortcut / message guards |
| **Phase 4** | Popup Quick-Save Card + Side Panel trigger + `i18n.ts` | `tsc --noEmit`, `wxt build`, kiểm tra parity 100% key VI/EN |
| **Phase 5** | Side Panel UI (`entrypoints/sidepanel/`) + `bookmarkPortability.ts` | Unit tests Export/Import JSON & Netscape HTML (kèm XSS/invalid URL), `wxt build` |
| **Phase 6** | E2E 2 thiết bị (`bookmarkE2e.test.ts`) + Chrome Smoke Test | `bun test` real-HTTP 2 thiết bị (Backend + WebDAV), kiểm tra thủ công trên Chrome `.output/chrome-mv3` |
