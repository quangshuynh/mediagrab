import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'wxt';

/**
 * MediaGrab build configuration.
 *
 * Permission strategy (see docs/architecture.md#permissions):
 * - Required permissions are limited to what the core workflow needs and none
 *   of them grant blanket access to websites.
 * - Website access is requested at runtime through `optional_host_permissions`,
 *   either per site or for all sites, and can be revoked at any time.
 * - `activeTab` lets MediaGrab scan the current page when the user opens the
 *   popup, without any persistent website access.
 */
export default defineConfig({
  srcDir: 'src',
  modules: ['@wxt-dev/module-react'],
  imports: false,
  manifestVersion: 3,
  vite: () => ({
    plugins: [tailwindcss()],
    build: {
      // Extension code is loaded from disk; source maps help debugging without
      // shipping anything remote.
      sourcemap: false,
      chunkSizeWarningLimit: 900,
    },
  }),
  manifest: ({ mode }) => ({
    name: 'MediaGrab',
    short_name: 'MediaGrab',
    description:
      'Detect video, audio, images, subtitles and unencrypted streams on web pages and download what you are allowed to save. Local-first, no tracking.',
    minimum_chrome_version: '116',
    permissions: ['storage', 'downloads', 'activeTab', 'scripting', 'webRequest', 'offscreen'],
    optional_permissions: ['notifications'],
    optional_host_permissions: ['http://*/*', 'https://*/*'],
    // End-to-end test builds (`wxt build --mode e2e`) start with access to the local
    // fixture servers only, because automated browsers cannot answer permission prompts.
    ...(mode === 'e2e' ? { host_permissions: ['http://127.0.0.1/*', 'http://localhost/*'] } : {}),
    action: {
      default_title: 'MediaGrab',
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
