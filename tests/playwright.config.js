const path = require('path');
const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: __dirname,
  globalSetup: require.resolve('./global-setup.js'),
  workers: 1, // the offline tests rebuild the shared fixture site
  reporter: 'line',
  use: { baseURL: 'http://localhost:4173', viewport: { width: 390, height: 844 }, serviceWorkers: 'allow' },
  webServer: {
    command: 'node tests/server.js tests/.site 4173',
    cwd: path.resolve(__dirname, '..'),
    port: 4173,
    reuseExistingServer: false,
  },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    { name: 'webkit', use: { browserName: 'webkit' } },
  ],
});
