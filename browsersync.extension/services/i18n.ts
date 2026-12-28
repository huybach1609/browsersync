export type Language = 'vi' | 'en';

export const translations = {
  vi: {
    appName: 'BrowserSync',
    tagline: 'Tự động mỗi 2 phút',
    statusTab: 'Trạng thái',
    settingsTab: 'Cài đặt',
    loginTab: 'Đăng nhập',
    registerTab: 'Tạo tài khoản',
    serverUrlLabel: 'Máy chủ (Server URL)',
    serverUrlPlaceholder: 'http://localhost:5000',
    usernameLabel: 'Tài khoản',
    usernamePlaceholder: 'Tên đăng nhập',
    passwordLabel: 'Mật khẩu',
    passwordPlaceholder: '••••••••',
    loginButton: 'Đăng nhập',
    registerButton: 'Tạo tài khoản mới',
    account: 'Tài khoản',
    device: 'Thiết bị',
    server: 'Máy chủ',
    lastSync: 'Đồng bộ cuối',
    pending: 'Chờ gửi',
    items: 'mục',
    neverSynced: 'Chưa đồng bộ',
    checking: 'Kiểm tra...',
    active: 'Hoạt động',
    disconnected: 'Mất kết nối',
    syncNow: 'Đồng bộ ngay',
    syncing: 'Đang đồng bộ...',
    pullAll: 'Kéo lại',
    pullAllTitle: 'Kéo lại toàn bộ lịch sử từ đầu',
    pullAllConfirm: 'Bạn có muốn đồng bộ lại toàn bộ lịch sử từ đầu không?',
    deviceNameLabel: 'Tên thiết bị này',
    deviceNamePlaceholder: 'Browser Client',
    deviceIdLabel: 'Mã thiết bị (Device ID)',
    languageLabel: 'Ngôn ngữ (Language)',
    saveSettingsButton: 'Lưu cài đặt',
    logoutButton: 'Thoát',
    syncSuccess: 'Đồng bộ hoàn tất! (Nhận {count} URL mới)',
    syncAllSuccess: 'Đồng bộ lại thành công! (Nhận {count} URL)',
    syncFailed: 'Đồng bộ thất bại',
    settingsSaved: 'Đã lưu cài đặt thành công!',
    welcomeBack: 'Chào mừng trở lại, {username}!',
    registerSuccess: 'Đăng ký thành công! Đã đăng nhập với {username}.',
    syncMode: 'Chế độ đồng bộ',
    modeBackend: 'Self-Hosted',
    modeWebdav: 'WebDAV Cloud',
    webdavUrl: 'Đường dẫn WebDAV (URL)',
    webdavUrlPlaceholder: 'https://dav.jianguoyun.com/dav/',
    webdavUser: 'Tài khoản WebDAV',
    webdavUserPlaceholder: 'email@example.com',
    webdavPass: 'Mật khẩu / App Password',
    webdavPassPlaceholder: '••••••••',
    webdavPassHint: 'Khuyến nghị dùng App Password (Nextcloud, Jianguoyun, Koofr...)',
    webdavPath: 'Thư mục đồng bộ',
    webdavPathPlaceholder: '/browsersync',
    testConnection: 'Kiểm tra kết nối',
    testing: 'Đang kiểm tra...',
    connectionSuccess: 'Kết nối WebDAV thành công!',
    connectionFailed: 'Kết nối thất bại',
    connectWebdavButton: 'Lưu & Kết nối',
    disconnectButton: 'Ngắt kết nối',
    syncMethod: 'Phương thức',
    webdavHost: 'Máy chủ WebDAV',
    webdavNotConfigured: 'Vui lòng nhập đầy đủ URL (http/https), tài khoản và mật khẩu WebDAV.',
    webdavInvalidPath: 'Thư mục đồng bộ không được chứa "..".',
    webdavConnectedSuccess: 'Đã lưu và kết nối WebDAV!',
  },
  en: {
    appName: 'BrowserSync',
    tagline: 'Auto-sync every 2 min',
    statusTab: 'Status',
    settingsTab: 'Settings',
    loginTab: 'Sign In',
    registerTab: 'Register',
    serverUrlLabel: 'Server URL',
    serverUrlPlaceholder: 'http://localhost:5000',
    usernameLabel: 'Username',
    usernamePlaceholder: 'username',
    passwordLabel: 'Password',
    passwordPlaceholder: '••••••••',
    loginButton: 'Sign In',
    registerButton: 'Create Account',
    account: 'Account',
    device: 'Device',
    server: 'Server',
    lastSync: 'Last Sync',
    pending: 'Pending',
    items: 'items',
    neverSynced: 'Never',
    checking: 'Checking...',
    active: 'Online',
    disconnected: 'Offline',
    syncNow: 'Sync Now',
    syncing: 'Syncing...',
    pullAll: 'Re-sync',
    pullAllTitle: 'Re-sync all history from beginning',
    pullAllConfirm: 'Do you want to re-sync all history from the beginning?',
    deviceNameLabel: 'Device Name',
    deviceNamePlaceholder: 'Browser Client',
    deviceIdLabel: 'Device ID',
    languageLabel: 'Language',
    saveSettingsButton: 'Save Settings',
    logoutButton: 'Sign out',
    syncSuccess: 'Sync complete! ({count} new URLs)',
    syncAllSuccess: 'Re-sync complete! ({count} URLs)',
    syncFailed: 'Sync failed',
    settingsSaved: 'Settings saved successfully!',
    welcomeBack: 'Welcome back, {username}!',
    registerSuccess: 'Account created! Signed in as {username}.',
    syncMode: 'Sync Mode',
    modeBackend: 'Self-Hosted',
    modeWebdav: 'WebDAV Cloud',
    webdavUrl: 'WebDAV URL',
    webdavUrlPlaceholder: 'https://dav.jianguoyun.com/dav/',
    webdavUser: 'WebDAV Username',
    webdavUserPlaceholder: 'email@example.com',
    webdavPass: 'Password / App Password',
    webdavPassPlaceholder: '••••••••',
    webdavPassHint: 'App Password recommended (Nextcloud, Jianguoyun, Koofr...)',
    webdavPath: 'Sync Folder',
    webdavPathPlaceholder: '/browsersync',
    testConnection: 'Test Connection',
    testing: 'Testing...',
    connectionSuccess: 'WebDAV connection successful!',
    connectionFailed: 'Connection failed',
    connectWebdavButton: 'Save & Connect',
    disconnectButton: 'Disconnect',
    syncMethod: 'Sync Method',
    webdavHost: 'WebDAV Host',
    webdavNotConfigured: 'Please enter a valid WebDAV URL (http/https), username, and password.',
    webdavInvalidPath: 'Sync folder cannot contain "..".',
    webdavConnectedSuccess: 'WebDAV saved and connected!',
  },
} as const;

export type TranslationKey = keyof typeof translations.vi;

export function getTranslation(lang: Language, key: TranslationKey, params?: Record<string, string | number>): string {
  const dict = translations[lang] || translations.vi;
  let text: string = dict[key] || translations.vi[key] || key;

  if (params) {
    for (const [k, v] of Object.entries(params)) {
      text = text.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v));
    }
  }

  return text;
}

const LANG_KEY = 'browsersync_lang';

export async function getStoredLanguage(): Promise<Language> {
  const data = await chrome.storage.local.get(LANG_KEY);
  if (data[LANG_KEY] === 'vi' || data[LANG_KEY] === 'en') {
    return data[LANG_KEY];
  }

  // Detect browser language
  const browserLang = (typeof navigator !== 'undefined' ? navigator.language : 'vi').toLowerCase();
  return browserLang.startsWith('vi') ? 'vi' : 'en';
}

export async function setStoredLanguage(lang: Language): Promise<void> {
  await chrome.storage.local.set({ [LANG_KEY]: lang });
}
