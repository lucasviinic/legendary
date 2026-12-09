import { defineConfig } from 'wxt';

export default defineConfig({
  srcDir: '.',
  outDir: '.output',
  imports: false,
  manifest: {
    name: 'Melro',
    description: 'Lê as legendas da Netflix e do YouTube para o app Melro, no seu Mac.',
    permissions: ['storage', 'alarms', 'scripting'],
    host_permissions: ['*://*.netflix.com/*', '*://*.youtube.com/*'],
  },
});
