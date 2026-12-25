// Reads and checks MediaGrab release packages. Used by
// scripts/verify-package.mjs (run by `npm run package`) and by the package
// install tests in tests/package/.
import { createHash } from 'node:crypto';
import { crc32, inflateRawSync } from 'node:zlib';

/**
 * What the shipped manifest may ask for. Changing this changes what users are
 * asked to allow: update docs/architecture.md#permissions and PRIVACY.md with it.
 */
export const EXPECTED_MANIFEST = {
  permissions: [
    'activeTab',
    'contextMenus',
    'downloads',
    'offscreen',
    'scripting',
    'storage',
    'webRequest',
  ],
  optional_permissions: ['notifications'],
  optional_host_permissions: ['http://*/*', 'https://*/*'],
};

/** Files the service worker loads by name at runtime; the manifest does not list them. */
export const RUNTIME_FILES = ['detector.js', 'offscreen.html'];

/** Manifest keys a store package must not declare, and why. */
const FORBIDDEN_KEYS = {
  key: 'pins the extension ID, which the stores assign',
  update_url: 'store packages are updated by the store',
  externally_connectable: 'lets web pages and other extensions message MediaGrab',
  web_accessible_resources: 'exposes extension files to web pages',
};

const ALLOWED_EXTENSIONS = new Set(['.css', '.html', '.js', '.json', '.png', '.svg', '.woff2']);
const TEXT_EXTENSIONS = new Set(['.css', '.html', '.js', '.json', '.svg']);

/** Development and test files: sources, maps, fixtures, tooling folders, local configuration. */
const DEV_PATH =
  /(^|\/)(tests?|__tests__|fixtures?|e2e|node_modules|\.git|\.wxt|coverage)(\/|$)|\.(test|spec)\.[cm]?[jt]sx?$|\.map$|\.[cm]?tsx?$|(^|\/)\.env/;

/** Values from the test fixtures that must never ship. */
const TEST_DATA = [/127\.0\.0\.1:417\d/, /localhost:417\d/, /fixture-token/, /MGtest\d/];

/** Credentials that must never ship. */
const SECRETS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bgh[pousr]_[A-Za-z0-9]{36}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{40,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bnpm_[A-Za-z0-9]{36}\b/,
  /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{32,}/,
];

/** Unpacked size above which a package probably contains media or test data. */
export const MAX_UNPACKED_BYTES = 4 * 1024 * 1024;

const decoder = new TextDecoder();

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

/**
 * Reads a ZIP archive as written by `wxt zip`: stored or deflated entries, no
 * ZIP64, no encryption. Returns the files by path (directory entries are
 * skipped) and throws on anything else or on a damaged entry.
 */
export function readZip(archive) {
  const data = Buffer.from(archive.buffer, archive.byteOffset, archive.byteLength);
  let end = -1;
  for (let index = data.length - 22; index >= Math.max(0, data.length - 22 - 0xffff); index--) {
    if (data.readUInt32LE(index) === EOCD_SIGNATURE) {
      end = index;
      break;
    }
  }
  if (end < 0) throw new Error('not a ZIP archive');
  const count = data.readUInt16LE(end + 10);
  let offset = data.readUInt32LE(end + 16);
  if (count === 0xffff || offset === 0xffffffff)
    throw new Error('ZIP64 archives are not supported');

  const files = new Map();
  const names = new Set();
  for (let index = 0; index < count; index++) {
    if (offset + 46 > data.length || data.readUInt32LE(offset) !== CENTRAL_SIGNATURE) {
      throw new Error(`damaged central directory at entry ${index + 1}`);
    }
    const flags = data.readUInt16LE(offset + 8);
    const method = data.readUInt16LE(offset + 10);
    const crc = data.readUInt32LE(offset + 16);
    const compressedSize = data.readUInt32LE(offset + 20);
    const size = data.readUInt32LE(offset + 24);
    const nameLength = data.readUInt16LE(offset + 28);
    const skip = nameLength + data.readUInt16LE(offset + 30) + data.readUInt16LE(offset + 32);
    const local = data.readUInt32LE(offset + 42);
    const name = data.toString('utf8', offset + 46, offset + 46 + nameLength);
    offset += 46 + skip;

    if (names.has(name)) throw new Error(`${name}: listed twice`);
    names.add(name);
    if (flags & 0x1) throw new Error(`${name}: encrypted entries are not supported`);
    if (name.endsWith('/')) continue;
    if (local + 30 > data.length || data.readUInt32LE(local) !== LOCAL_SIGNATURE) {
      throw new Error(`${name}: damaged local header`);
    }
    const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28);
    const raw = data.subarray(start, start + compressedSize);
    let content;
    if (method === 0) content = Buffer.from(raw);
    else if (method === 8) content = inflateRawSync(raw);
    else throw new Error(`${name}: unsupported compression method ${method}`);
    if (content.length !== size || crc32(content) !== crc) {
      throw new Error(`${name}: damaged (size or checksum does not match)`);
    }
    files.set(name, content);
  }
  return files;
}

function extensionOf(path) {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot) : '';
}

function isRemote(reference) {
  return /^(https?:)?\/\//i.test(reference);
}

/** Resolves a reference found in `from` to a package path, or null when it is not a file. */
function resolveReference(from, reference) {
  if (/^(data|blob|mailto|javascript|chrome|chrome-extension):/i.test(reference)) return null;
  if (reference.startsWith('#')) return null;
  const path = reference.split(/[?#]/)[0] ?? '';
  if (!path) return null;
  const parts = path.startsWith('/') ? [] : from.split('/').slice(0, -1);
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return parts.join('/');
}

/** Files referenced from HTML (src, href), JavaScript (imports) and CSS (url()). */
function referencesIn(path, body) {
  const patterns = {
    '.html': [/\s(?:src|href)\s*=\s*["']([^"']+)["']/gi],
    '.js': [/\b(?:from|import)\s*\(?\s*["']([^"'\s]+\.(?:m?js|css))["']/g],
    '.css': [/url\(\s*["']?([^"')\s]+)["']?\s*\)/g, /@import\s+["']([^"']+)["']/g],
  }[extensionOf(path)];
  return new Set(
    (patterns ?? []).flatMap((pattern) =>
      [...body.matchAll(pattern)].map((match) => match[1] ?? ''),
    ),
  );
}

function sameList(actual, expected) {
  return JSON.stringify([...(actual ?? [])].sort()) === JSON.stringify([...expected].sort());
}

/**
 * Checks the files of one browser package against the shipped
 * configuration. Returns the problems found; an empty list means the package
 * can be released.
 */
export function checkPackage(files, { version }) {
  const problems = [];

  let unpacked = 0;
  for (const [path, content] of files) {
    unpacked += content.length;
    if (path.startsWith('/') || path.includes('\\') || path.split('/').includes('..')) {
      problems.push(`${path}: unsafe path`);
    } else if (DEV_PATH.test(path.toLowerCase())) {
      problems.push(`${path}: development or test file`);
    } else if (!ALLOWED_EXTENSIONS.has(extensionOf(path))) {
      problems.push(`${path}: unexpected file type`);
    }
  }
  if (unpacked > MAX_UNPACKED_BYTES) {
    problems.push(
      `unpacked size ${unpacked} bytes is over ${MAX_UNPACKED_BYTES}: look for media or test data`,
    );
  }

  const manifestFile = files.get('manifest.json');
  if (!manifestFile) {
    const nested = [...files.keys()].find((path) => path.endsWith('/manifest.json'));
    problems.push(
      nested ? `manifest.json is not at the package root (${nested})` : 'manifest.json is missing',
    );
    return problems;
  }
  let manifest;
  try {
    manifest = JSON.parse(decoder.decode(manifestFile));
  } catch {
    problems.push('manifest.json is not valid JSON');
    return problems;
  }

  if (manifest.manifest_version !== 3) {
    problems.push(`manifest_version is ${manifest.manifest_version}, expected 3`);
  }
  if (manifest.name !== 'MediaGrab') problems.push(`name is ${manifest.name}, expected MediaGrab`);
  if (manifest.version !== version) {
    problems.push(`manifest version ${manifest.version} does not match package.json ${version}`);
  }
  const worker = manifest.background?.service_worker;
  const expectedWorker = `background-${manifest.version}.js`;
  if (worker !== expectedWorker) {
    problems.push(
      `the background script is ${worker}, expected ${expectedWorker}: with the same name in every version, browsers go on running the old one after an update`,
    );
  }
  for (const [key, expected] of Object.entries(EXPECTED_MANIFEST)) {
    if (!sameList(manifest[key], expected)) {
      problems.push(
        `${key} is ${JSON.stringify(manifest[key] ?? [])}, expected ${JSON.stringify(expected)}`,
      );
    }
  }
  if (manifest.host_permissions?.length) {
    problems.push(`asks for website access at install: ${manifest.host_permissions.join(', ')}`);
  }
  if (manifest.content_scripts?.length) {
    problems.push('declares content scripts, which run on their sites from install');
  }
  for (const [key, reason] of Object.entries(FORBIDDEN_KEYS)) {
    if (manifest[key] != null) problems.push(`declares "${key}", which ${reason}`);
  }
  if (/unsafe-eval|https?:|\*/.test(JSON.stringify(manifest.content_security_policy ?? ''))) {
    problems.push('content security policy allows eval or code from other sites');
  }

  const required = new Set(RUNTIME_FILES);
  const add = (path) => {
    if (typeof path === 'string' && path) required.add(path.replace(/^\//, ''));
  };
  const actionIcon = manifest.action?.default_icon;
  for (const icon of [
    ...Object.values(manifest.icons ?? {}),
    ...(typeof actionIcon === 'string' ? [actionIcon] : Object.values(actionIcon ?? {})),
  ]) {
    add(icon);
  }
  add(manifest.action?.default_popup);
  add(manifest.background?.service_worker);
  add(manifest.options_ui?.page);
  add(manifest.options_page);
  add(manifest.side_panel?.default_path);
  add(manifest.devtools_page);
  for (const path of required) {
    if (!files.has(path))
      problems.push(`${path} is required by the manifest or service worker but missing`);
  }

  for (const [path, content] of files) {
    if (!TEXT_EXTENSIONS.has(extensionOf(path))) continue;
    const body = decoder.decode(content);
    for (const reference of referencesIn(path, body)) {
      if (isRemote(reference)) {
        problems.push(`${path}: loads ${reference} from another site`);
        continue;
      }
      const target = resolveReference(path, reference);
      if (target != null && !files.has(target)) problems.push(`${path}: ${reference} is missing`);
    }
    if (body.includes('sourceMappingURL=')) problems.push(`${path}: refers to a source map`);
    for (const pattern of TEST_DATA) {
      if (pattern.test(body)) problems.push(`${path}: contains test data (${pattern.source})`);
    }
    for (const pattern of SECRETS) {
      if (pattern.test(body)) problems.push(`${path}: contains what looks like a credential`);
    }
  }
  return problems;
}

export function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * Checks SHA256SUMS.txt against the packages: one line per package, in the
 * `sha256sum` format, each with the package's current hash and nothing else.
 */
export function checkChecksums(sums, packages) {
  const problems = [];
  const listed = new Map();
  for (const line of sums.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const match = /^([0-9a-f]{64}) [ *]([^/\\]+)$/.exec(line);
    if (!match) {
      problems.push(`SHA256SUMS.txt: unexpected line "${line}"`);
      continue;
    }
    const [, hash, name] = match;
    if (listed.has(name)) problems.push(`SHA256SUMS.txt: ${name} is listed twice`);
    listed.set(name, hash);
  }
  for (const [name, data] of packages) {
    const hash = listed.get(name);
    if (!hash) problems.push(`SHA256SUMS.txt: ${name} is not listed`);
    else if (hash !== sha256(data))
      problems.push(`SHA256SUMS.txt: ${name} does not match its hash`);
  }
  for (const name of listed.keys()) {
    if (!packages.has(name)) problems.push(`SHA256SUMS.txt: lists ${name}, which is not a package`);
  }
  return problems;
}
