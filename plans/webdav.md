# Kế Hoạch Triển Khai: Chế Độ Đồng Bộ Qua WebDAV (WebDAV Sync Mode)

> **Mục tiêu:** Cho phép người dùng đồng bộ lịch sử duyệt web 2 chiều an toàn trực tiếp qua máy chủ lưu trữ WebDAV cá nhân (Nextcloud, Koofr, InfiniCLOUD, Yandex Disk, ownCloud...) theo mô hình Serverless/BYOS tương tự Ludusavi, không cần cài đặt hay thuê máy chủ .NET backend.

---

## 1. Tổng Quan Kiến Trúc (Architecture Overview)

### 1.1 Nguyên lý hoạt động
- **Cơ chế Dual-Mode (Chế độ kép):** Người dùng có thể linh hoạt chọn giữa:
  1. `backend`: Kết nối tới ASP.NET Core Backend (chế độ hiện tại).
  2. `webdav`: Đồng bộ trực tiếp qua tài khoản WebDAV (chế độ mới).
- **Mô hình Serverless:** Extension dùng HTTP API chuẩn của WebDAV (`MKCOL`, `PROPFIND`, `PUT`, `GET`) thông qua `fetch()` có sẵn trong service worker của trình duyệt, không phụ thuộc vào server trung gian.
- **Phòng chống xung đột ghi đè (Per-Device Storage Pattern):**
  Mỗi thiết bị chỉ ghi dữ liệu vào thư mục riêng của mình. Khi kéo dữ liệu (Pull), thiết bị đọc các file delta từ thư mục của các thiết bị khác.

### 1.2 Cấu trúc lưu trữ trên WebDAV

```text
{webdavSyncPath}/ (mặc định: /browsersync)
└── devices/
    ├── {deviceId_A}/               <-- Thư mục của Máy A (PC)
    │   ├── info.json               <-- Metadata: deviceName, lastActive, lastSyncTimestamp
    │   └── deltas/
    │       ├── delta_1726320000.json
    │       └── delta_1726321200.json
    └── {deviceId_B}/               <-- Thư mục của Máy B (Laptop)
        ├── info.json
        └── deltas/
            └── delta_1726325000.json
```

#### Định dạng file `info.json`:
```json
{
  "deviceId": "c3e92c2b-...",
  "deviceName": "MacBook Pro",
  "lastActive": 1726325500000,
  "appVersion": "1.0.0"
}
```

#### Định dạng file `delta_{timestamp}.json`:
```json
{
  "deviceId": "c3e92c2b-...",
  "timestamp": 1726325000000,
  "items": [
    {
      "url": "https://github.com/mtkennerly/ludusavi",
      "title": "GitHub - mtkennerly/ludusavi",
      "visitTime": 1726324900000
    }
  ]
}
```

---

## 2. Chi Tiết Kỹ Thuật (Technical Design)

### 2.1 Mở rộng Types & Storage (`services/types.ts` & `services/storage.ts`)

#### Bổ sung trong `services/types.ts`:
```typescript
export type SyncMode = 'backend' | 'webdav';

export interface WebDavSettings {
  url: string;           // VD: https://dav.jianguoyun.com/dav/
  username: string;      // Tên đăng nhập
  password: string;      // App Password / Token
  syncPath: string;      // Mặc định: '/browsersync'
}

export interface SyncSettings {
  syncMode: SyncMode;    // Mới: 'backend' | 'webdav'
  // Backend settings
  serverUrl: string;
  token: string | null;
  username: string | null;
  // WebDAV settings
  webdav: WebDavSettings;
  // Common settings
  deviceId: string;
  deviceName: string;
  syncIntervalMinutes: number;
}
```

### 2.2 Xây dựng WebDAV Client Service (`services/webdav.ts`)
Tạo một WebDAV client thuần túy, siêu nhẹ sử dụng `fetch()` chuẩn:

1. **Authentication:** Tạo Header `Authorization: Basic ${btoa(username + ':' + password))}`.
2. **Khởi tạo thư mục (`MKCOL`):**
   - Đảm bảo các thư mục tồn tại:
     - `${syncPath}/`
     - `${syncPath}/devices/`
     - `${syncPath}/devices/${deviceId}/`
     - `${syncPath}/devices/${deviceId}/deltas/`
3. **Kiểm tra kết nối (`testConnection`):**
   - Gửi request `PROPFIND` hoặc `MKCOL` để xác thực tài khoản và quyền ghi.
4. **Đẩy dữ liệu (`pushDelta`):**
   - Đọc danh sách URL trong `pendingQueue`.
   - Nếu có items: Tạo payload JSON delta $\rightarrow$ gửi `PUT` lên `${syncPath}/devices/${deviceId}/deltas/delta_${now}.json`.
   - Cập nhật `${syncPath}/devices/${deviceId}/info.json`.
5. **Kéo dữ liệu (`pullDeltas`):**
   - Gửi `PROPFIND` với `Depth: 1` lên `${syncPath}/devices/` để lấy danh sách thư mục các máy khác.
   - Duyệt từng máy khác $\rightarrow$ `PROPFIND` vào thư mục `deltas/` của máy đó.
   - Lọc các file `delta_{timestamp}.json` có `timestamp > lastSyncTimestamp`.
   - Tải file bằng `GET`, parse JSON và gom tất cả `items`.
   - Trả về danh sách URL mới để nạp vào Chrome History qua [echoPreventer.ts](file:///home/weback1609/Documents/source/SyncHistory/browsersync.extension/services/echoPreventer.ts).

### 2.3 Tích hợp vào Background Worker (`entrypoints/background.ts`)
Cập nhật hàm `doSync()` để phân nhánh theo `settings.syncMode`:

```mermaid
flowchart TD
    Start([Kích hoạt doSync]) --> CheckMode{settings.syncMode?}
    
    CheckMode -- 'backend' --> CheckToken{Có token?}
    CheckToken -- Không --> Stop1[Báo lỗi chưa login]
    CheckToken -- Có --> SyncBackend[syncHistoryWithServer]
    
    CheckMode -- 'webdav' --> CheckWebDav{Có WebDAV URL & User?}
    CheckWebDav -- Không --> Stop2[Báo lỗi chưa cấu hình WebDAV]
    CheckWebDav -- Có --> SyncWebDav[syncHistoryWithWebDav]
    
    SyncBackend --> PushDone[Xóa pendingQueue & Nhận pulledItems]
    SyncWebDav --> PushDone
    
    PushDone --> Inject[Duyệt pulledItems & echoPreventer.markAsEcho & chrome.history.addUrl]
    Inject --> Finish([Cập nhật trạng thái thành công])
```

### 2.4 Thiết Kế UI/UX Popup (`entrypoints/popup/App.tsx`)
Tuân thủ nghiêm ngặt [STYLE.md](file:///home/weback1609/Documents/source/SyncHistory/STYLE.md) (Minimalist Monochrome, Lucide Icons):

1. **Bộ chọn chế độ (Segmented Mode Switcher):**
   - Chuyển đổi mượt mà giữa `Self-Hosted Server` và `WebDAV Cloud`.
2. **Form thiết lập WebDAV:**
   - Trường nhập: WebDAV URL, Tên người dùng, Mật khẩu / App Token, Thư mục lưu trữ (mặc định: `/browsersync`).
   - Nút **Kiểm tra kết nối (Test Connection)** hiển thị phản hồi tức thì với icon status dot.
3. **Card trạng thái khi đã kết nối WebDAV:**
   - Phương thức: `WebDAV Cloud`
   - Nhà cung cấp / URL: Hiển thị hostname WebDAV (VD: `dav.jianguoyun.com` hoặc `nextcloud.local`)
   - Nút `Đồng bộ ngay` (Sync Now) và `Đồng bộ lại từ đầu` (Re-sync all).

---

## 3. Lộ Trình Triển Khai Từng Bước (Implementation Roadmap)

### Giai đoạn 1: Model & Storage Layer
- [ ] Cập nhật [services/types.ts](file:///home/weback1609/Documents/source/SyncHistory/browsersync.extension/services/types.ts): Thêm `SyncMode`, `WebDavSettings`, `WebDavDeltaPayload`.
- [ ] Cập nhật [services/storage.ts](file:///home/weback1609/Documents/source/SyncHistory/browsersync.extension/services/storage.ts): Bổ sung giá trị mặc định cho `webdav` và `syncMode` trong `getSettings()`.

### Giai đoạn 2: WebDAV Client Engine
- [ ] Tạo mới `services/webdav.ts`:
  - [ ] Triển khai hàm encode Basic Auth an toàn (hỗ trợ Unicode).
  - [ ] Triển khai `testWebDavConnection(settings)`.
  - [ ] Triển khai `ensureDirectories(settings)`.
  - [ ] Triển khai `pushWebDavDelta(settings, items)`.
  - [ ] Triển khai XML parser cho `PROPFIND` response để lấy danh sách file delta.
  - [ ] Triển khai `pullWebDavDeltas(settings, lastSyncTimestamp)`.

### Giai đoạn 3: Tích hợp Background Sync & Alarms
- [ ] Cập nhật [entrypoints/background.ts](file:///home/weback1609/Documents/source/SyncHistory/browsersync.extension/entrypoints/background.ts):
  - [ ] Cập nhật hàm `doSync()` để gọi `syncWithWebDav` khi `syncMode === 'webdav'`.
  - [ ] Đảm bảo cơ chế [echoPreventer.ts](file:///home/weback1609/Documents/source/SyncHistory/browsersync.extension/services/echoPreventer.ts) hoạt động trơn tru với các items kéo về từ WebDAV.
  - [ ] Hỗ trợ message `TEST_WEBDAV_CONNECTION` từ Popup.

### Giai đoạn 4: Cập nhật Giao Diện Popup & Đa Ngôn Ngữ
- [ ] Cập nhật [services/i18n.ts](file:///home/weback1609/Documents/source/SyncHistory/browsersync.extension/services/i18n.ts):
  - [ ] Thêm các key tiếng Việt & tiếng Anh: `syncMode`, `modeBackend`, `modeWebdav`, `webdavUrl`, `webdavUser`, `webdavPass`, `webdavPath`, `testConnection`, `testing`, `connectionSuccess`, `connectionFailed`.
- [ ] Cập nhật [entrypoints/popup/App.tsx](file:///home/weback1609/Documents/source/SyncHistory/browsersync.extension/entrypoints/popup/App.tsx) & [App.css](file:///home/weback1609/Documents/source/SyncHistory/browsersync.extension/entrypoints/popup/App.css):
  - [ ] Thêm tab/switcher chọn `Chế độ đồng bộ` (Backend vs WebDAV).
  - [ ] Hiển thị form cấu hình WebDAV và nút test kết nối.
  - [ ] Tích hợp trạng thái online/offline dựa trên kết quả WebDAV test.

### Giai đoạn 5: Kiểm Thử & Tối Ưu Hóa (Verification)
- [ ] Test kết nối với các dịch vụ WebDAV phổ biến (Nextcloud, Koofr, InfiniCLOUD hoặc local WebDAV docker).
- [ ] Test kịch bản 2 thiết bị độc lập:
  - Thiết bị 1 duyệt web $\rightarrow$ đẩy delta lên WebDAV.
  - Thiết bị 2 bấm `Sync Now` $\rightarrow$ kéo delta về $\rightarrow$ kiểm tra Chrome History của Thiết bị 2 có xuất hiện URL.
  - Kiểm tra không xảy ra lặp vô tận (Echo Prevention).
- [ ] Test kịch bản mất mạng / server WebDAV trả về lỗi 401 hoặc 500 $\rightarrow$ hiển thị cảnh báo đẹp mắt, không làm crash extension.

---

## 4. Dự Phòng Xử Lý Dữ Liệu Dài Hạn (Retention & Compaction)
- **Vấn đề:** Sau vài tháng sử dụng, thư mục `deltas/` sẽ chứa hàng nghìn file JSON nhỏ, khiến request `PROPFIND` bị chậm.
- **Giải pháp:**
  - Định kỳ (mỗi tuần một lần), client sẽ gom các file `delta_*.json` của chính thiết bị đó thành một file snapshot tổng hợp (ví dụ `snapshot_latest.json`) và xóa (`DELETE`) các file delta cũ đã được gom.
