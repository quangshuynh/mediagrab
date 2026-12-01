#!/usr/bin/env node
/**
 * Fails when source files contain invisible or bidirectional control
 * characters ("Trojan Source", CVE-2021-42574). Tests that need such
 * characters must spell them as escape sequences (for example "\u202E").
 *
 * Usage: node scripts/check-source-chars.mjs [--fix]
 *   --fix  rewrites offending characters inside string/regex literals as \uXXXX escapes.
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';

const ROOTS = ['src', 'tests', 'scripts', 'docs', '.github'];
const ROOT_FILES = [
  'README.md',
  'PRIVACY.md',
  'SECURITY.md',
  'CONTRIBUTING.md',
  'CHANGELOG.md',
  'package.json',
  'wxt.config.ts',
  'playwright.config.ts',
  'vitest.config.ts',
  'eslint.config.js',
];
const EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.mjs',
  '.cjs',
  '.html',
  '.css',
  '.md',
  '.yml',
  '.yaml',
  '.json',
]);
const SKIP_DIRS = new Set(['node_modules', '.output', '.wxt', 'media']);
// Bidi controls, zero-width characters, BOM and C0 controls other than tab/newline/CR.
// Built from a string so the source itself contains no control characters.
const FORBIDDEN = new RegExp(
  // eslint-disable-next-line no-control-regex -- intentionally matches control characters
  '[\\u061C\\u200B-\\u200F\\u202A-\\u202E\\u2060-\\u2069\\uFEFF\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F]',
  'g',
);
const fix = process.argv.includes('--fix');
const problems = [];

function walk(directory) {
  let entries;
  try {
    entries = readdirSync(directory);
  } catch {
    return;
  }
  for (const entry of entries) {
    const path = join(directory, entry);
    const stats = statSync(path);
    if (stats.isDirectory()) {
      if (!SKIP_DIRS.has(entry)) walk(path);
    } else if (EXTENSIONS.has(extname(entry))) {
      check(path);
    }
  }
}

function check(path) {
  const text = readFileSync(path, 'utf8');
  if (!FORBIDDEN.test(text)) return;
  FORBIDDEN.lastIndex = 0;
  if (fix) {
    const fixed = text.replace(
      FORBIDDEN,
      (char) => `\\u${char.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`,
    );
    writeFileSync(path, fixed);
    console.info(`fixed ${path}`);
    return;
  }
  text.split('\n').forEach((line, index) => {
    FORBIDDEN.lastIndex = 0;
    if (FORBIDDEN.test(line)) problems.push(`${path}:${index + 1}`);
  });
}

for (const root of ROOTS) walk(root);
for (const file of ROOT_FILES) {
  try {
    if (statSync(file).isFile()) check(file);
  } catch {
    // Not every checkout has every file.
  }
}

if (problems.length > 0) {
  console.error('Invisible or bidirectional control characters found (use \\uXXXX escapes):');
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}
console.info('Source character check passed.');
