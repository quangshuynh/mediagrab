#!/usr/bin/env node
/**
 * Renders docs/assets/logo.svg into the extension icons (public/icon/<size>.png)
 * and a large README logo, using the Chromium build that Playwright installs.
 *
 * Usage: node scripts/generate-icons.mjs
 */
import { chromium } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const svg = readFileSync(join(root, 'docs', 'assets', 'logo.svg'), 'utf8');
const targets = [
  ...[16, 32, 48, 128].map((size) => ({ size, path: join(root, 'public', 'icon', `${size}.png`) })),
  { size: 256, path: join(root, 'docs', 'assets', 'logo-256.png') },
];

const browser = await chromium.launch();
try {
  for (const { size, path } of targets) {
    mkdirSync(dirname(path), { recursive: true });
    const page = await browser.newPage({ viewport: { width: size, height: size } });
    await page.setContent(
      `<!doctype html><html><body style="margin:0;background:transparent">${svg.replace(
        '<svg ',
        `<svg style="display:block;width:${size}px;height:${size}px" `,
      )}</body></html>`,
    );
    await page.screenshot({
      path,
      omitBackground: true,
      clip: { x: 0, y: 0, width: size, height: size },
    });
    await page.close();
    console.info(`wrote ${path}`);
  }
} finally {
  await browser.close();
}
