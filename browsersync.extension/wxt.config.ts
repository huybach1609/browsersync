import { defineConfig } from 'wxt';

// See https://wxt.dev/api/config.html
export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifest: {
    name: 'BrowserSync',
    description: 'Tự động đồng bộ lịch sử duyệt web 2 chiều an toàn',
    permissions: ['history', 'storage', 'alarms'],
    host_permissions: ['<all_urls>'],
    content_security_policy: {
      extension_pages: "script-src 'self'; object-src 'self'",
    },
  },
});
