#!/usr/bin/env node
/**
 * Local fixture web server for development and end-to-end tests.
 *
 * Serves tests/fixtures/site with Range support, plus test routes:
 *   /generated/<name>?bytes=N[&rate=B][&wait=MS][&cut=C]
 *                                        deterministic bytes (see generatedByte), optionally limited to B
 *                                        bytes/s, answered after MS (30 seconds at most), or with every
 *                                        response cut off after C bytes
 *   /flaky/<path>[?key=K][&resumable=0][&mode=error]
 *                                        first request is cut off mid-transfer (optionally without range
 *                                        support) or, with mode=error, answered with 503; later ones succeed
 *   /joined/<name>?parts=<path>,<path>[&cut=C]
 *                                        fixture files joined into one, with every response optionally cut
 *                                        off after C bytes
 *   /forbidden/<path>                    always 403
 *   /redirect/<path>                     302 to /<path>
 *   /served/<any>?file=<path>[&type=T][&disposition=N][&wait=MS]
 *                                        a fixture file behind an arbitrary address, with Content-Type T
 *                                        and an attachment Content-Disposition named N, sent after MS
 *   /signed/<asset>.m3u8?token=T         a video service with signed addresses (see createSignedDelivery)
 *   /site-only/<run>/<path>              playlists that any site may read, with pieces that only websites
 *                                        may read, not extensions without access. Tests find their own
 *                                        requests in the log by the name of the run
 *   /__log, /__reset                     request log for assertions, state reset
 *
 * Usage: node tests/server/serve.mjs [--port 4173] [--cdn-port 4174]
 */
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'site');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.opus': 'audio/ogg; codecs=opus',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.vtt': 'text/vtt; charset=utf-8',
  '.srt': 'application/x-subrip',
  '.ttml': 'application/ttml+xml',
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.mpd': 'application/dash+xml',
  '.ts': 'video/mp2t',
  '.m4s': 'video/iso.segment',
  '.bin': 'application/octet-stream',
};

/** Byte at `index` of every generated file. Tests recompute it to verify downloads. */
export function generatedByte(index) {
  return (Math.imul(index, 2654435761) >>> 24) & 0xff;
}

function parseRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
  if (!match) return null;
  let start = match[1] === '' ? null : Number(match[1]);
  let end = match[2] === '' ? null : Number(match[2]);
  if (start == null && end == null) return null;
  if (start == null) {
    start = Math.max(0, size - (end ?? 0));
    end = size - 1;
  } else if (end == null || end >= size) {
    end = size - 1;
  }
  return start <= end && start < size ? { start, end } : 'invalid';
}

function safePath(urlPath) {
  const decoded = decodeURIComponent(urlPath);
  const absolute = normalize(join(ROOT, decoded));
  return absolute.startsWith(ROOT + sep) || absolute === ROOT ? absolute : null;
}

/** The longest pause that a request can ask for. */
const MAX_WAIT_MS = 30_000;

function wait(ms) {
  // Compared rather than passed to Math.min, which CodeQL does not recognise as a limit.
  return new Promise((done) => setTimeout(done, ms < MAX_WAIT_MS ? ms : MAX_WAIT_MS));
}

/** The text of a file, or null where there is none. */
function readText(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

/** Plain data written like the opaque parts of signed addresses. Nothing here is secret. */
function encodeClaims(claims) {
  return Buffer.from(JSON.stringify(claims)).toString('base64url');
}

function decodeClaims(text) {
  try {
    const claims = JSON.parse(Buffer.from(text, 'base64url').toString('utf8'));
    return claims && typeof claims === 'object' ? claims : null;
  } catch {
    return null;
  }
}

/**
 * Delivers streams the way video services with signed addresses do:
 *
 *   /signed/<asset>.m3u8?token=<header>.<claims>.<signature>
 *       The master playlist. Each answer names its renditions by new addresses, which all end in
 *       rendition.m3u8 (on another host, when the request went to stream.<domain>).
 *   /signed/<asset>/variant.m3u8?token=…
 *       The same, for a service that names its streams the way others name one quality.
 *   /signed/<ticket>/rendition.m3u8?cdn=&expires=&skid=&signature=
 *   /signed/<ticket>/<segment>?skid=&signature=
 *
 * A token's claims are written by the page: `exp` (seconds since 1970), `parts`, for a service
 * whose rendition addresses work only that many seconds, `page`, for a service that answers only
 * requests of its own site's pages, which it knows by their Referer header, `wait`, for one that
 * takes that many milliseconds for each playlist, and `run`, by which a test finds its own
 * requests in the log. What the service refuses gets status 403, whatever the reason, as with
 * real services.
 */
function createSignedDelivery() {
  let answers = 0;

  function refused(request, claims) {
    if (!claims || typeof claims.exp !== 'number' || claims.exp * 1000 <= Date.now()) return true;
    return claims.page === true && !request.headers.referer;
  }

  function renditionAddress(request, claims, playlist) {
    const host = request.headers.host ?? '';
    const region = answers % 2 === 0 ? 'east' : 'west';
    const deliveredBy = host.replace(/^stream\./, `manifest-${region}.`);
    const exp = claims.parts
      ? Math.min(claims.exp, Math.floor(Date.now() / 1000) + claims.parts)
      : claims.exp;
    const ticket = encodeClaims({
      playlist,
      exp,
      page: claims.page === true,
      wait: claims.wait,
      run: claims.run,
      answer: answers,
    });
    const query = new URLSearchParams({
      cdn: region,
      expires: String(exp),
      skid: 'default',
      signature: hash(`${ticket}:${playlist}`),
    });
    return `http://${deliveredBy}/signed/${ticket}/rendition.m3u8?${query.toString()}`;
  }

  /** Replaces every address in a playlist. */
  function rewrite(text, address) {
    return text
      .split(/\r?\n/)
      .map((line) =>
        line === '' || line.startsWith('#')
          ? line.replace(/URI="([^"]+)"/, (_, uri) => `URI="${address(uri)}"`)
          : address(line),
      )
      .join('\n');
  }

  function send(response, text) {
    response.writeHead(200, {
      'Content-Type': MIME['.m3u8'],
      'Content-Length': String(Buffer.byteLength(text)),
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
    });
    response.end(text);
  }

  return function deliver(request, response, url, sendFile) {
    const [, , first = '', file] = url.pathname.split('/');
    const master = file == null || file === 'variant.m3u8';
    const claims = master
      ? decodeClaims((url.searchParams.get('token') ?? '').split('.')[1] ?? '')
      : decodeClaims(first);
    if (refused(request, claims)) {
      response.writeHead(403, {
        'Content-Type': 'text/plain',
        'Access-Control-Allow-Origin': '*',
      });
      response.end('Forbidden');
      return;
    }
    const folder = first.startsWith('fixturePreview') ? 'preview' : 'course';
    const playlist = master ? `/media/hls/${folder}/master.m3u8` : String(claims.playlist);
    const path = master || file === 'rendition.m3u8' ? playlist : `${dirname(playlist)}/${file}`;
    const absolute = safePath(path);
    const piece = !path.endsWith('.m3u8');
    if (piece && absolute && existsSync(absolute) && statSync(absolute).isFile()) {
      sendFile(request, response, absolute);
      return;
    }
    const text = piece || !absolute ? null : readText(absolute);
    if (text == null) {
      response.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
      return;
    }
    answers += 1;
    const answer = master
      ? rewrite(text, (uri) => renditionAddress(request, claims, `${dirname(playlist)}/${uri}`))
      : rewrite(text, (uri) => `${uri}?skid=default&signature=${hash(`${first}/${uri}`)}`);
    void wait(Number(claims.wait) || 0).then(() => send(response, answer));
  };
}

function hash(text) {
  return createHash('sha256').update(text).digest('hex').slice(0, 32);
}

export function createFixtureServer({ name = 'site' } = {}) {
  const log = [];
  const flakyServed = new Set();
  const deliverSigned = createSignedDelivery();

  async function sendGenerated(request, response, url) {
    const size = Math.max(
      0,
      Math.min(Number(url.searchParams.get('bytes') ?? 1048576), 512 * 1024 * 1024),
    );
    const rate = Number(url.searchParams.get('rate') ?? 0);
    const cut = Number(url.searchParams.get('cut') ?? 0);
    const extension = extname(url.pathname);
    const range = parseRange(request.headers.range, size);
    if (range === 'invalid') {
      response.writeHead(416, { 'Content-Range': `bytes */${size}` });
      response.end();
      return;
    }
    const start = range ? range.start : 0;
    const end = range ? range.end : size - 1;
    const delay = Number(url.searchParams.get('wait') ?? 0);
    if (delay > 0) await wait(delay);
    response.writeHead(range ? 206 : 200, {
      'Content-Type': MIME[extension] ?? 'application/octet-stream',
      'Content-Length': String(end - start + 1),
      'Accept-Ranges': 'bytes',
      ETag: `"generated-${size}"`,
      'Last-Modified': 'Mon, 30 Nov 2026 00:00:00 GMT',
      'Access-Control-Allow-Origin': '*',
      ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
    });
    if (request.method === 'HEAD') {
      response.end();
      return;
    }
    const chunkSize = 64 * 1024;
    for (let offset = start; offset <= end; offset += chunkSize) {
      if (response.destroyed) return;
      const length = Math.min(chunkSize, end - offset + 1);
      const chunk = Buffer.allocUnsafe(length);
      for (let i = 0; i < length; i++) chunk[i] = generatedByte(offset + i);
      if (!response.write(chunk)) await new Promise((done) => response.once('drain', done));
      if (cut > 0 && offset + length - start >= cut) {
        await wait(50);
        response.destroy();
        return;
      }
      if (rate > 0) await wait((length / rate) * 1000);
    }
    response.end();
  }

  async function sendJoined(request, response, url) {
    const paths = (url.searchParams.get('parts') ?? '')
      .split(',')
      .map((path) => safePath(`/${path}`));
    if (paths.some((path) => !path || !existsSync(path))) {
      response.writeHead(404).end();
      return;
    }
    const file = Buffer.concat(paths.map((path) => readFileSync(path)));
    const cut = Number(url.searchParams.get('cut') ?? 0);
    const range = parseRange(request.headers.range, file.length);
    if (range === 'invalid') {
      response.writeHead(416, { 'Content-Range': `bytes */${file.length}` }).end();
      return;
    }
    const { start, end } = range ?? { start: 0, end: file.length - 1 };
    response.writeHead(range ? 206 : 200, {
      'Content-Type': MIME[extname(url.pathname)] ?? 'application/octet-stream',
      'Content-Length': String(end - start + 1),
      'Accept-Ranges': 'bytes',
      'Access-Control-Allow-Origin': '*',
      ...(range ? { 'Content-Range': `bytes ${start}-${end}/${file.length}` } : {}),
    });
    if (request.method === 'HEAD' || cut === 0 || end - start + 1 <= cut) {
      response.end(request.method === 'HEAD' ? undefined : file.subarray(start, end + 1));
      return;
    }
    response.write(file.subarray(start, start + cut));
    await wait(50);
    response.destroy();
  }

  function sendFile(
    request,
    response,
    absolute,
    {
      cutAfterFraction = null,
      resumable = true,
      contentType = null,
      disposition = null,
      allowedOrigin = '*',
    } = {},
  ) {
    const stats = statSync(absolute);
    const size = stats.size;
    const range = parseRange(request.headers.range, size);
    if (range === 'invalid') {
      response.writeHead(416, { 'Content-Range': `bytes */${size}` });
      response.end();
      return;
    }
    const start = range ? range.start : 0;
    const end = range ? range.end : size - 1;
    response.writeHead(range ? 206 : 200, {
      'Content-Type':
        contentType ?? MIME[extname(absolute).toLowerCase()] ?? 'application/octet-stream',
      ...(disposition ? { 'Content-Disposition': `attachment; filename="${disposition}"` } : {}),
      'Content-Length': String(end - start + 1),
      // Without range support and validators the browser cannot resume by itself.
      ...(resumable
        ? {
            'Accept-Ranges': 'bytes',
            ETag: `"${size}-${stats.mtimeMs.toFixed(0)}"`,
            'Last-Modified': stats.mtime.toUTCString(),
          }
        : { 'Accept-Ranges': 'none' }),
      ...(allowedOrigin ? { 'Access-Control-Allow-Origin': allowedOrigin } : {}),
      'Cache-Control': 'no-cache',
      ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
    });
    if (request.method === 'HEAD') {
      response.end();
      return;
    }
    if (cutAfterFraction != null) {
      // Send part of the body, then drop the connection to simulate a network failure.
      const cut = start + Math.floor((end - start + 1) * cutAfterFraction);
      const stream = createReadStream(absolute, { start, end: Math.max(start, cut - 1) });
      stream.on('end', () => setTimeout(() => response.destroy(), 50));
      stream.pipe(response, { end: false });
      return;
    }
    createReadStream(absolute, { start, end }).pipe(response);
  }

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://fixture.invalid');
    const entry = {
      server: name,
      method: request.method,
      host: request.headers.host ?? null,
      path: url.pathname + url.search,
      range: request.headers.range ?? null,
      hasCookie: Boolean(request.headers.cookie),
      referer: request.headers.referer ?? null,
      origin: request.headers.origin ?? null,
      status: null,
      at: Date.now(),
    };
    response.once('close', () => {
      entry.status = response.statusCode;
    });
    log.push(entry);
    if (log.length > 5000) log.splice(0, log.length - 5000);

    if (url.pathname === '/__log') {
      response.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
      });
      response.end(JSON.stringify(log));
      return;
    }
    if (url.pathname === '/__reset') {
      log.length = 0;
      flakyServed.clear();
      response.writeHead(204);
      response.end();
      return;
    }
    if (url.pathname.startsWith('/generated/')) {
      void sendGenerated(request, response, url);
      return;
    }
    if (url.pathname.startsWith('/joined/')) {
      void sendJoined(request, response, url);
      return;
    }
    if (url.pathname.startsWith('/forbidden/')) {
      response.writeHead(403, { 'Content-Type': 'text/plain' });
      response.end('Forbidden');
      return;
    }
    if (url.pathname.startsWith('/signed/')) {
      deliverSigned(request, response, url, sendFile);
      return;
    }
    if (url.pathname.startsWith('/redirect/')) {
      response.writeHead(302, { Location: url.pathname.slice('/redirect'.length) + url.search });
      response.end();
      return;
    }
    if (url.pathname.startsWith('/served/')) {
      // A fixture file behind an arbitrary URL with overridden headers, like media
      // delivered from extensionless paths, generic MIME types or as attachments.
      const absolute = safePath(`/${url.searchParams.get('file') ?? ''}`);
      if (!absolute || !existsSync(absolute) || !statSync(absolute).isFile()) {
        response.writeHead(404, { 'Content-Type': 'text/plain' });
        response.end('Not found');
        return;
      }
      void wait(Number(url.searchParams.get('wait') ?? 0)).then(() =>
        sendFile(request, response, absolute, {
          contentType: url.searchParams.get('type'),
          disposition: url.searchParams.get('disposition'),
        }),
      );
      return;
    }

    let pathname = url.pathname;
    let cutAfterFraction = null;
    let resumable = true;
    let allowedOrigin = '*';
    if (pathname.startsWith('/site-only/')) {
      pathname = pathname.replace(/^\/site-only\/[^/]*/, '');
      const { origin } = request.headers;
      if (!pathname.endsWith('.m3u8')) allowedOrigin = origin?.startsWith('http') ? origin : null;
    }
    if (pathname.startsWith('/flaky/')) {
      pathname = pathname.slice('/flaky'.length);
      const key = `${pathname}?${url.searchParams.get('key') ?? ''}`;
      if (!flakyServed.has(key) && !request.headers.range) {
        flakyServed.add(key);
        if (url.searchParams.get('mode') === 'error') {
          // A transient server error at the start, which browsers do not retry by themselves.
          response.writeHead(503, { 'Content-Type': 'text/plain', 'Retry-After': '1' });
          response.end('Service temporarily unavailable');
          return;
        }
        cutAfterFraction = 0.4;
        resumable = url.searchParams.get('resumable') !== '0';
      }
    }
    if (pathname.endsWith('/')) pathname += 'index.html';
    const absolute = safePath(pathname);
    if (!absolute || !existsSync(absolute) || !statSync(absolute).isFile()) {
      response.writeHead(404, { 'Content-Type': 'text/plain' });
      response.end('Not found');
      return;
    }
    sendFile(request, response, absolute, { cutAfterFraction, resumable, allowedOrigin });
  });
  return { server, log };
}

export function listen(server, port, host) {
  return new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(port, host, () => done(server));
  });
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  const argument = (flag, fallback) => {
    const index = process.argv.indexOf(flag);
    return index === -1 ? fallback : Number(process.argv[index + 1]);
  };
  const sitePort = argument('--port', 4173);
  const cdnPort = argument('--cdn-port', 4174);
  await listen(createFixtureServer({ name: 'site' }).server, sitePort, '127.0.0.1');
  await listen(createFixtureServer({ name: 'cdn' }).server, cdnPort, '127.0.0.1');
  console.info(`Fixture site: http://127.0.0.1:${sitePort}/`);
  console.info(`Fixture "CDN": http://localhost:${cdnPort}/`);
}
