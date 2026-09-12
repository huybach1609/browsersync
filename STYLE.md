# BrowserSync — Design System & Style Guide (STYLE.md)

Tài liệu quy chuẩn phong cách thiết kế (Design System & Guidelines) cho giao diện Frontend của **BrowserSync Extension**, theo phong cách **Minimalist Monochrome**, tối ưu hóa hiệu năng và mang lại trải nghiệm tinh tế chuẩn công cụ kỹ thuật (tương tự triết lý của Vercel, Linear, Raycast).

---

## 1. Triết Lý Thiết Kế (Design Philosophy)

* **Functional Minimalism**: Mọi phần tử đều phục vụ một mục đích cụ thể. Không sử dụng hiệu ứng trang trí thừa thãi (gradient loè loẹt, bóng mờ hào quang, viền màu sặc sỡ).
* **Sophisticated Monochrome**: Tông màu chủ đạo đen - trắng nhưng không đơn điệu. Sử dụng dải sắc thái than chì / xám sâu (`Zinc/Obsidian`) kết hợp với tương phản nghịch đảo (Inverted Contrast: Nút trắng chữ đen trên nền tối) để tạo chiều sâu thị giác.
* **Zero-Latency Native Typography**: Sử dụng bộ font hệ thống (System Font Stack) mặc định của trình duyệt để đạt thời gian nạp 0ms, sắc nét trên mọi màn hình (HiDPI / Retina).
* **Disciplined Iconography**: Toàn bộ icon sử dụng hệ thống **Lucide Icons** với độ dày nét đồng nhất (stroke width: 1.5px – 1.75px), loại bỏ hoàn toàn việc dùng emoji thô sơ.

---

## 2. Bảng Màu Chuẩn (Color Palette)

Hệ màu tối tinh tế (Dark Theme First), tối ưu cho môi trường Popup trình duyệt:

```css
:root {
  /* Surface & Backgrounds */
  --bg-app: #09090b;           /* Nền chính (Obsidian / Zinc 950) */
  --bg-surface: #121215;       /* Nền thẻ Card / Section (Zinc 900 ngả than) */
  --bg-surface-hover: #18181b; /* Nền Card khi hover */
  --bg-input: #0e0e11;         /* Nền Input / Field */
  --bg-muted: #1c1c20;         /* Nền Tab bar / Phím phụ */

  /* Borders & Hairlines */
  --border-subtle: rgba(255, 255, 255, 0.08); /* Viền 1px mỏng nhẹ */
  --border-strong: rgba(255, 255, 255, 0.16); /* Viền khi hover / active */
  --border-focus: #ffffff;                    /* Vòng focus tương phản cao */

  /* Typography Colors */
  --text-primary: #fafafa;     /* Tiêu đề, dữ liệu chính (Zinc 50) */
  --text-secondary: #a1a1aa;   /* Nhãn phụ, label (Zinc 400) */
  --text-tertiary: #71717a;    /* Placeholder, chú thích mờ (Zinc 500) */

  /* Interactive Elements (Inverted Monochrome) */
  --btn-primary-bg: #f4f4f5;   /* Nút chính: Trắng sáng */
  --btn-primary-fg: #09090b;   /* Chữ nút chính: Đen tuyền */
  --btn-primary-hover: #e4e4e7;
  
  --btn-secondary-bg: rgba(255, 255, 255, 0.05);
  --btn-secondary-fg: #fafafa;
  --btn-secondary-border: rgba(255, 255, 255, 0.1);
  --btn-secondary-hover: rgba(255, 255, 255, 0.09);

  /* Semantic Status Indicators (Micro-Dots & Badges) */
  --status-online: #10b981;    /* Xanh ngọc lục bảo (Emerald 500) */
  --status-syncing: #a1a1aa;   /* Xám sáng hoặc chuyển động xoay */
  --status-error: #f43f5e;     /* Đỏ hồng dịu (Rose 500, không chói) */
  --status-error-bg: rgba(244, 63, 94, 0.08);
}
```

---

## 3. Quy Chuẩn Typography (System Font Stack)

Tuyệt đối không nhúng Google Fonts hoặc file web font bên ngoài để giữ cho dung lượng extension siêu nhẹ và mở popup tức thời.

```css
body {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif, system-ui;
  font-feature-settings: "cv02", "cv03", "cv04", "cv11";
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
}
```

### Bậc phân cấp kích thước (Scale & Weights)

| Thành phần | Font Size | Line Height | Font Weight | Tracking (Letter Spacing) |
| :--- | :--- | :--- | :--- | :--- |
| **Title / Header** | 14px | 20px | 600 (Semibold) | `-0.015em` |
| **Section Label** | 11px | 16px | 500 (Medium) | `+0.02em` (Uppercase nhẹ) |
| **Body / Inputs** | 13px | 18px | 400 (Regular) | `normal` |
| **Data / Values** | 13px | 18px | 500 (Medium) | `font-variant-numeric: tabular-nums` |
| **Micro Caption** | 11px | 14px | 400 (Regular) | `normal` |

---

## 4. Hệ Thống Iconography (Lucide React Icons)

Sử dụng thư viện `lucide-react` cho toàn bộ biểu tượng.

* **Độ dày nét (Stroke Width)**: Luôn đặt `strokeWidth={1.75}` để icon thanh thoát, không thô.
* **Kích thước chuẩn**:
  * Icon trong hàng dữ liệu/nhãn: `size={14}`
  * Icon trong nút bấm / Header: `size={15}` – `size={16}`
* **Danh sách icon ánh xạ theo chức năng**:
  * **Đồng bộ / Sync**: `RefreshCw` (kết hợp xoay 360° khi `isSyncing = true`)
  * **Trạng thái máy chủ**: `Circle` (điểm chấm tròn `fill="currentColor"`)
  * **Thiết bị**: `Laptop` hoặc `Monitor`
  * **Người dùng / Tài khoản**: `User`
  * **Bảo mật / Mật khẩu**: `Lock`
  * **Server / URL**: `Server`
  * **Lần sync cuối / Thời gian**: `Clock`
  * **Hàng đợi**: `Layers`
  * **Cài đặt**: `Sliders` hoặc `Settings`
  * **Đăng xuất**: `LogOut`
  * **Kiểm tra / Thành công**: `Check`
  * **Cảnh báo / Lỗi**: `AlertCircle`

---

## 5. Quy Chuẩn Thành Phần (Component Guidelines)

### 5.1 Kích thước khung Popup (Window Constraints)
* **Chiều rộng cố định**: `350px`.
* **Padding chuẩn**: `16px`.
* **Khoảng cách giữa các khối (Gap)**: `12px` – `14px`.
* **Bo góc (Border Radius)**:
  * Khối ngoài / Card: `8px` hoặc `10px`.
  * Nút bấm / Input: `6px`.
  * Segmented Tab: `6px`.
  * Badge trạng thái: `4px` hoặc `9999px` (Pill).

### 5.2 Segmented Control (Bộ chuyển Tab)
* Nền xám mờ tối `--bg-muted` với `padding: 2px`.
* Tab đang chọn: Nền màu nhạt tương phản nhẹ (`rgba(255, 255, 255, 0.08)` hoặc trắng mờ), chữ màu sáng `--text-primary`.
* Tab không chọn: Chữ màu xám mờ `--text-secondary`, không viền.

### 5.3 Data Card (Bảng thông số đồng bộ)
* Một container duy nhất, viền 1px `--border-subtle`, nền `--bg-surface`.
* Mỗi dòng dữ liệu gồm:
  * Bên trái: Icon nhỏ (14px) + Nhãn (12px, xám nhạt).
  * Bên phải: Giá trị tương ứng (12px, trắng sáng, số liệu dùng `tabular-nums`).
* Giữa các dòng có đường kẻ phân cách cực mỏng (`rgba(255, 255, 255, 0.04)`).

### 5.4 Form Controls (Input & Buttons)
* **Input**:
  * Nền tối chìm `--bg-input`, viền mỏng `--border-subtle`.
  * Khi `focus`: Viền sáng lên `rgba(255, 255, 255, 0.3)`, không có vòng viền xanh (blue ring) rườm rà.
* **Primary Button**:
  * Nền trắng `--btn-primary-bg`, chữ đen `--btn-primary-fg`, font weight 500.
  * Hiệu ứng hover: Nhẹ nhàng giảm độ sáng `--btn-primary-hover`.
  * Khi `disabled`: Giảm `opacity: 0.4`, con trỏ `not-allowed`.
* **Secondary Button**:
  * Nền kính tối, viền mỏng 1px.

---

## 6. Micro-Interactions & Chuyển Động (Motion)

* **Thời gian chuyển động (Duration)**: Cực ngắn từ `120ms` đến `160ms` với hàm gia tốc `cubic-bezier(0.16, 1, 0.3, 1)` (ease-out nhanh), tạo cảm giác phản hồi tức thì.
* **Hiệu ứng Syncing**:
  ```css
  @keyframes spin {
    from { transform: rotate(0deg); }
    to { transform: rotate(360deg); }
  }
  .animate-spin {
    animation: spin 0.8s linear infinite;
  }
  ```
* **Accessibility**: Luôn tôn trọng người dùng bật chế độ giảm chuyển động:
  ```css
  @media (prefers-reduced-motion: reduce) {
    * {
      animation: none !important;
      transition: none !important;
    }
  }
  ```
