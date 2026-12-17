import { defineConfig } from 'wxt';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifest: {
    name: 'Video Grabber',
    description: 'Detecta y descarga videos y audios de la página actual.',
    permissions: ['webRequest', 'downloads', 'storage', 'tabs', 'activeTab', 'offscreen'],
    host_permissions: ['<all_urls>'],
  },
});
