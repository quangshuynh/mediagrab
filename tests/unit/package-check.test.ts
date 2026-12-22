import { crc32, deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  checkChecksums,
  checkPackage,
  EXPECTED_MANIFEST,
  readZip,
  sha256,
} from '../../scripts/lib/package-check.mjs';

/** Writes a minimal ZIP archive, stored or deflated, like `wxt zip` does. */
function zip(entries: Record<string, string>, deflate = true): Buffer {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [name, body] of Object.entries(entries)) {
    const content = Buffer.from(body);
    const data = deflate ? deflateRawSync(content) : content;
    const path = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(deflate ? 8 : 0, 8);
    local.writeUInt32LE(crc32(content), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(path.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(deflate ? 8 : 0, 10);
    central.writeUInt32LE(crc32(content), 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(content.length, 24);
    central.writeUInt16LE(path.length, 28);
    central.writeUInt32LE(offset, 42);
    parts.push(local, path, data);
    directory.push(central, path);
    offset += local.length + path.length + data.length;
  }
  const listing = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(directory.length / 2, 8);
  end.writeUInt16LE(directory.length / 2, 10);
  end.writeUInt32LE(listing.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, listing, end]);
}

const VERSION = '1.0.0';

const MANIFEST = {
  manifest_version: 3,
  name: 'MediaGrab',
  version: VERSION,
  icons: { 16: 'icon/16.png', 128: 'icon/128.png' },
  ...EXPECTED_MANIFEST,
  action: { default_title: 'MediaGrab', default_popup: 'popup.html' },
  background: { service_worker: `background-${VERSION}.js` },
  options_ui: { open_in_tab: true, page: 'options.html' },
};

/** The files of a package shaped like the shipped one, with changes applied. */
function packageFiles(
  changes: { manifest?: Record<string, unknown>; files?: Record<string, string | null> } = {},
): Map<string, Buffer> {
  const files: Record<string, string> = {
    'manifest.json': JSON.stringify({ ...MANIFEST, ...changes.manifest }),
    'icon/16.png': 'png',
    'icon/128.png': 'png',
    [`background-${VERSION}.js`]: 'import{a as s}from"./chunks/shared.js";s();',
    'detector.js': '(()=>{})();',
    'chunks/shared.js': 'export const a=()=>{};',
    'chunks/popup.js': 'import{a}from"./shared.js";import"./shared.js";a();',
    'popup.html':
      '<script type="module" crossorigin src="/chunks/popup.js"></script><link rel="stylesheet" href="/assets/styles.css">',
    'options.html': '<script type="module" src="/chunks/popup.js"></script>',
    'offscreen.html': '<script type="module" src="/chunks/shared.js"></script>',
    'assets/styles.css': '@font-face{src:url(/assets/font.woff2) format("woff2")}',
    'assets/font.woff2': 'font',
  };
  for (const [path, body] of Object.entries(changes.files ?? {})) {
    if (body == null) delete files[path];
    else files[path] = body;
  }
  return new Map(Object.entries(files).map(([path, body]) => [path, Buffer.from(body)]));
}

describe('readZip', () => {
  it('reads stored and deflated entries', () => {
    for (const deflate of [true, false]) {
      const files = readZip(
        zip({ 'manifest.json': '{"name":"MediaGrab"}', 'a/b.js': 'x' }, deflate),
      );
      expect([...files.keys()]).toEqual(['manifest.json', 'a/b.js']);
      expect(files.get('manifest.json')?.toString()).toBe('{"name":"MediaGrab"}');
    }
  });

  it('rejects a damaged entry and data that is not a ZIP archive', () => {
    const archive = zip({ 'background.js': 'console.info("MediaGrab")' }, false);
    const at = 30 + 'background.js'.length;
    archive.writeUInt8(archive.readUInt8(at) ^ 0xff, at);
    expect(() => readZip(archive)).toThrow(/damaged/);
    expect(() => readZip(Buffer.from('not a zip archive at all, just some text'))).toThrow(
      /not a ZIP/,
    );
  });
});

describe('checkPackage', () => {
  it('accepts the shipped configuration', () => {
    expect(checkPackage(packageFiles(), { version: VERSION })).toEqual([]);
    const entries = [...packageFiles()].map(([path, body]) => [path, body.toString()]);
    const archive = zip(Object.fromEntries(entries) as Record<string, string>);
    expect(checkPackage(readZip(archive), { version: VERSION })).toEqual([]);
  });

  it('rejects website access at install and permissions nobody reviewed', () => {
    const problems = checkPackage(
      packageFiles({
        manifest: {
          host_permissions: ['http://localhost/*'],
          permissions: [...EXPECTED_MANIFEST.permissions, 'tabs'],
          content_scripts: [{ matches: ['<all_urls>'], js: ['detector.js'] }],
          web_accessible_resources: [{ resources: ['*'], matches: ['<all_urls>'] }],
          key: 'MIIB',
        },
      }),
      { version: VERSION },
    );
    expect(problems).toEqual([
      expect.stringMatching(/^permissions is .*"tabs"/),
      'asks for website access at install: http://localhost/*',
      'declares content scripts, which run on their sites from install',
      expect.stringMatching(/^declares "key"/),
      expect.stringMatching(/^declares "web_accessible_resources"/),
    ]);
  });

  it('rejects a manifest away from the root or with another version', () => {
    const nested = new Map([...packageFiles()].map(([path, body]) => [`mediagrab/${path}`, body]));
    expect(checkPackage(nested, { version: VERSION })).toEqual([
      'manifest.json is not at the package root (mediagrab/manifest.json)',
    ]);
    expect(checkPackage(packageFiles(), { version: '1.0.1' })).toEqual([
      'manifest version 1.0.0 does not match package.json 1.0.1',
    ]);
  });

  it('rejects a background script that has the same name in every version', () => {
    const problems = checkPackage(
      packageFiles({
        manifest: { background: { service_worker: 'background.js' } },
        files: { 'background.js': 'console.info("MediaGrab")' },
      }),
      { version: VERSION },
    );
    expect(problems).toEqual([
      'the background script is background.js, expected background-1.0.0.js: with the same name in every version, browsers go on running the old one after an update',
    ]);
  });

  it('finds files the manifest, the service worker, pages and scripts need', () => {
    const problems = checkPackage(
      packageFiles({
        files: {
          'icon/16.png': null,
          'detector.js': null,
          'chunks/shared.js': null,
          'assets/font.woff2': null,
        },
      }),
      { version: VERSION },
    );
    expect(problems.sort()).toEqual(
      [
        'detector.js is required by the manifest or service worker but missing',
        'icon/16.png is required by the manifest or service worker but missing',
        'assets/styles.css: /assets/font.woff2 is missing',
        'background-1.0.0.js: ./chunks/shared.js is missing',
        'chunks/popup.js: ./shared.js is missing',
        'offscreen.html: /chunks/shared.js is missing',
      ].sort(),
    );
  });

  it('rejects development files, remote code, test data and credentials', () => {
    // Built at run time so this file does not itself look like it holds a token.
    const token = ['ghp', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'].join('_');
    const problems = checkPackage(
      packageFiles({
        files: {
          'tests/fixture.html': '<p>fixture</p>',
          'background.js.map': '{}',
          'chunks/source.ts': 'export {};',
          '.env': 'TOKEN=1',
          'media/sample.mp4': 'mp4',
          'popup.html': '<script src="https://cdn.example.com/lib.js"></script>',
          'chunks/shared.js': `export const a=()=>fetch("http://127.0.0.1:4173/media/x.mp4","${token}");`,
        },
      }),
      { version: VERSION },
    );
    expect(problems.sort()).toEqual(
      [
        'tests/fixture.html: development or test file',
        'background.js.map: development or test file',
        'chunks/source.ts: development or test file',
        '.env: development or test file',
        'media/sample.mp4: unexpected file type',
        'popup.html: loads https://cdn.example.com/lib.js from another site',
        'chunks/shared.js: contains test data (127\\.0\\.0\\.1:417\\d)',
        'chunks/shared.js: contains what looks like a credential',
      ].sort(),
    );
  });
});

describe('checkChecksums', () => {
  const packages = new Map([
    ['mediagrab-1.0.0-chrome.zip', Buffer.from('chrome')],
    ['mediagrab-1.0.0-edge.zip', Buffer.from('edge')],
  ]);
  const line = (name: string, data: string) => `${sha256(Buffer.from(data))}  ${name}`;

  it('accepts one current hash per package', () => {
    const sums = `${line('mediagrab-1.0.0-chrome.zip', 'chrome')}\n${line('mediagrab-1.0.0-edge.zip', 'edge')}\n`;
    expect(checkChecksums(sums, packages)).toEqual([]);
  });

  it('reports stale, missing, extra and malformed lines', () => {
    const sums = [
      line('mediagrab-1.0.0-chrome.zip', 'an older build'),
      line('mediagrab-0.9.0-chrome.zip', 'old'),
      'not a checksum line',
    ].join('\n');
    expect(checkChecksums(sums, packages)).toEqual([
      'SHA256SUMS.txt: unexpected line "not a checksum line"',
      'SHA256SUMS.txt: mediagrab-1.0.0-chrome.zip does not match its hash',
      'SHA256SUMS.txt: mediagrab-1.0.0-edge.zip is not listed',
      'SHA256SUMS.txt: lists mediagrab-0.9.0-chrome.zip, which is not a package',
    ]);
  });
});
