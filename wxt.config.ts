import { readFileSync } from 'node:fs';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'wxt';

const TEST_BUILD = process.env.MEDIAGRAB_E2E === '1';
const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };

/**
 * MediaGrab build configuration.
 *
 * Permission strategy (see docs/architecture.md#permissions):
 * - Required permissions are limited to what the core workflow needs and none
 *   of them grant blanket access to websites.
 * - Website access is requested at runtime through `optional_host_permissions`,
 *   either per site or for all sites, and can be revoked at any time.
 * - `activeTab` lets MediaGrab scan the current page when the user opens the
 *   popup or picks its item in the browser's menu, without any persistent
 *   website access.
 */
export default defineConfig({
  srcDir: 'src',
  modules: ['@wxt-dev/module-react'],
  imports: false,
  manifestVersion: 3,
  // The end-to-end test build (MEDIAGRAB_E2E=1, see scripts/build-test-extension.mjs)
  // is a normal production build in its own folder; only its manifest differs.
  ...(TEST_BUILD ? { outDirTemplate: '{{browser}}-mv{{manifestVersion}}-e2e' } : {}),
  vite: () => ({
    plugins: [tailwindcss()],
    build: {
      // Packages ship without source maps; the bundled code is minified but
      // not obfuscated, so reviewers can read what runs.
      sourcemap: false,
      chunkSizeWarningLimit: 900,
    },
  }),
  hooks: {
    // Browsers keep an unpacked extension's background script in a cache. After its files were
    // replaced and only the browser was started again, Chromium goes on running the old script,
    // even with a new version number, unless the manifest names another one.
    'entrypoints:resolved': (wxt, entrypoints) => {
      if (wxt.config.command !== 'build') return;
      for (const entrypoint of entrypoints) {
        if (entrypoint.type === 'background') entrypoint.name = `background-${version}`;
      }
    },
  },
  manifest: () => ({
    name: 'MediaGrab',
    short_name: 'MediaGrab',
    description:
      'Detect video, audio, images, subtitles and unencrypted streams on web pages and download what you are allowed to save. Local-first, no tracking.',
    minimum_chrome_version: '116',
    permissions: [
      'storage',
      'downloads',
      'activeTab',
      'scripting',
      'webRequest',
      'offscreen',
      'contextMenus',
    ],
    optional_permissions: ['notifications'],
    optional_host_permissions: ['http://*/*', 'https://*/*'],
    // The end-to-end test build starts with access to the local fixture servers only,
    // because automated browsers cannot answer permission prompts.
    ...(TEST_BUILD ? { host_permissions: ['http://127.0.0.1/*', 'http://localhost/*'] } : {}),
    action: {
      default_title: 'MediaGrab',
    },
    // Suggestions: the user can change or remove them on the browser's page for shortcuts.
    commands: {
      // Opens the popup, which scans the page.
      _execute_action: { suggested_key: { default: 'Alt+Shift+G' } },
      // Not Alt+Shift+D: Chromium 161 took it for "duplicate this tab".
      'open-downloads': {
        suggested_key: { default: 'Alt+Shift+M' },
        description: 'Open the download manager',
      },
    },
    incognito: 'spanning',
  }),
  zip: {
    artifactTemplate: 'mediagrab-{{version}}-{{browser}}.zip',
    sourcesTemplate: 'mediagrab-{{version}}-sources.zip',
    includeSources: [
      'src',
      'public',
      'scripts',
      'docs',
      'package.json',
      'package-lock.json',
      'tsconfig.json',
      'wxt.config.ts',
      'README.md',
      'LICENSE',
    ],
  },
});
