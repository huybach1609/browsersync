import { defineConfig } from 'wxt';

// See https://wxt.dev/api/config.html
export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifest: {
    name: 'BrowserSync',
    description: 'Tự động đồng bộ lịch sử duyệt web và bookmark 2 chiều an toàn',
    permissions: [
      'history',
      'storage',
      'alarms',
      'activeTab',
      'contextMenus',
      'sidePanel',
      'favicon',
    ],
    host_permissions: ['<all_urls>'],
    commands: {
      'quick-save-bookmark': {
        suggested_key: {
          default: 'Alt+Shift+B',
        },
        description: 'Save current page as bookmark',
      },
    },
    content_security_policy: {
      extension_pages: "script-src 'self'; object-src 'self'",
    },
  },
});
