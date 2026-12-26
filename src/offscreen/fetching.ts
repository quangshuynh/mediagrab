import { isExpired } from '../core/media/expiry';
import { StreamError } from '../core/streaming/hls';
import type { SegmentRef } from '../core/streaming/plan';

const MAX_TEXT_BYTES = 16 * 1024 * 1024;
const SEGMENT_ATTEMPTS = 3;
/** A server may be as slow as it is, but not silent for longer than this. */
export const IDLE_TIMEOUT_MS = 30_000;

function httpError(status: number, what: string, url: string): StreamError {
  const retryable = status >= 500 || status === 408 || status === 429;
  let hint = '';
  if (!retryable && isExpired(url, Date.now())) {
    hint = ' The address has expired. Reload the page, then retry the download.';
  } else if (status === 401 || status === 403) {
    hint = ' The server refused access; the stream may require signing in or may be restricted.';
  }
  return new StreamError(
    `HTTP ${status} while loading ${what}.${hint}`,
    retryable ? 'network' : 'invalid',
    { url, status },
  );
}

/** `isReadable`: MediaGrab has read such things from this server before. */
function networkError(error: unknown, what: string, url: string, isReadable: boolean): StreamError {
  if (error instanceof StreamError) return error;
  if (error instanceof DOMException && error.name === 'AbortError') {
    return new StreamError('Cancelled.', 'invalid');
  }
  return new StreamError(
    `Could not load ${what}. The server may block requests from extensions, or MediaGrab may need access to this site.`,
    'network',
    { url, status: null, readable: isReadable },
  );
}

/**
 * Requests include the browser's cookies for the stream's site, as the page's
 * own player may. Many video CDNs let any site read their files, but only
 * without cookies (Access-Control-Allow-Origin: *), which the browser enforces
 * when MediaGrab has no access to the CDN's site. Such a request fails before
 * reaching the server; it is repeated without cookies, and once that worked,
 * later requests to that origin go without them straight away. This sends less,
 * never more, than the first attempt. Where cookies worked before, a failure is
 * taken for what it is: a broken connection.
 */
const credentialsByOrigin = new Map<string, RequestCredentials>();

/**
 * Servers that have sent pieces of streams. The browser reports a server that
 * MediaGrab may not read just like one that is out of reach: these can only be
 * out of reach. Playlists do not count: a server may let everyone read those,
 * but not the pieces.
 */
const readable = new Set<string>();

function originKey(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}

export async function request(url: string, init: RequestInit = {}): Promise<Response> {
  const origin = originKey(url);
  const known = credentialsByOrigin.get(origin);
  const credentials = known ?? 'include';
  try {
    const response = await fetch(url, { ...init, credentials });
    credentialsByOrigin.set(origin, credentials);
    return response;
  } catch (error) {
    // fetch rejects with a TypeError for network and CORS failures; timeouts and
    // cancellations are DOMExceptions and are not repeated.
    if (credentials === 'omit' || !(error instanceof TypeError) || init.signal?.aborted) {
      throw error;
    }
    const response = await fetch(url, { ...init, credentials: 'omit' });
    if (known === 'include' && !response.ok) throw error;
    if (response.ok) credentialsByOrigin.set(origin, known ?? 'omit');
    return response;
  }
}

/** One request. It fails when the server falls silent, however long the whole transfer takes. */
class Connection {
  private readonly controller = new AbortController();
  private readonly signal: AbortSignal;

  constructor(
    private readonly what: string,
    private readonly url: string,
    signal?: AbortSignal,
  ) {
    this.signal = signal
      ? AbortSignal.any([signal, this.controller.signal])
      : this.controller.signal;
  }

  async open(range: string | null = null): Promise<Response> {
    const headers = range ? { headers: { Range: range } } : {};
    const response = await this.answer(request(this.url, { signal: this.signal, ...headers }));
    if (!response.ok) throw httpError(response.status, this.what, this.url);
    return response;
  }

  async *read(response: Response): AsyncGenerator<Uint8Array<ArrayBuffer>, void> {
    const reader = response.body?.getReader();
    if (!reader) return;
    try {
      for (;;) {
        const { done, value } = await this.answer(reader.read()).catch((error: unknown) => {
          if (error instanceof StreamError) throw error;
          throw new StreamError(`The connection broke while loading ${this.what}.`, 'network', {
            url: this.url,
            status: null,
            readable: true,
          });
        });
        if (done) return;
        yield value;
      }
    } finally {
      void reader.cancel().catch(() => undefined);
    }
  }

  close(): void {
    this.controller.abort();
  }

  /** Waits for the server's next sign of life. */
  private async answer<T>(next: Promise<T>): Promise<T> {
    let silent = false;
    const timer = setTimeout(() => {
      silent = true;
      this.controller.abort();
    }, IDLE_TIMEOUT_MS);
    try {
      return await next;
    } catch (error) {
      if (silent) {
        throw new StreamError(`Timed out while loading ${this.what}.`, 'network', {
          url: this.url,
          status: null,
          timedOut: true,
        });
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Reads text of a limited length, whatever length the server announces. */
async function readText(
  chunks: AsyncIterable<Uint8Array<ArrayBuffer>>,
  tooLarge: string,
): Promise<string> {
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  for await (const chunk of chunks) {
    bytes += chunk.byteLength;
    if (bytes > MAX_TEXT_BYTES) throw new StreamError(tooLarge);
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}

/** Fetches a manifest as text. Returns the final URL (after redirects) for resolving relative URIs. */
export async function fetchManifest(
  url: string,
  signal?: AbortSignal,
): Promise<{ text: string; url: string }> {
  const connection = new Connection('the manifest', url, signal);
  try {
    const response = await connection.open();
    const text = await readText(connection.read(response), 'The manifest is too large.');
    return { text, url: response.url || url };
  } catch (error) {
    // Where cookies are taken, access may have ended with the tab. What needs none stays readable.
    const isOpen = credentialsByOrigin.get(originKey(url)) === 'omit';
    throw networkError(error, 'the manifest', url, isOpen);
  } finally {
    connection.close();
  }
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(new StreamError('Cancelled.'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal.addEventListener('abort', stop, { once: true });
  });
}

/** Where the body of an answer to a request for the bytes from `from` on really starts. */
function bodyStart(response: Response, from: number): number {
  // Without support for ranges a server sends the whole file.
  if (response.status !== 206) return 0;
  // Other sites' servers may not let extensions read this header.
  const stated = /^bytes (\d+)-/.exec(response.headers.get('content-range') ?? '')?.[1];
  return stated == null ? from : Number(stated);
}

/**
 * Fetches a segment, or its byte range, piece by piece, so that it can be as
 * large as a whole film. When the connection breaks or falls silent, it goes
 * on where it stopped; it gives up only if several attempts in a row bring no
 * data, or if the server has never answered: it may be one that MediaGrab may
 * not read. `onSize` receives the size of a whole file if the server states it.
 */
export async function* segmentChunks(
  ref: SegmentRef,
  signal: AbortSignal,
  onSize?: (bytes: number) => void,
): AsyncGenerator<Uint8Array<ArrayBuffer>, void> {
  const first = ref.byteRange?.offset ?? 0;
  const wanted = ref.byteRange?.length ?? Infinity;
  const last = ref.byteRange ? String(first + wanted - 1) : '';
  let size: number | null = null;
  let version: string | null = null;
  let received = 0;
  let failures = 0;
  while (received < wanted) {
    const before = received;
    const from = first + received;
    const connection = new Connection('a segment', ref.url, signal);
    try {
      const response = await connection.open(
        from > 0 || ref.byteRange ? `bytes=${from}-${last}` : null,
      );
      readable.add(originKey(ref.url));
      const current = response.headers.get('last-modified') ?? response.headers.get('etag');
      if (received > 0 && version && current && current !== version) {
        throw new StreamError('The file changed on the server during the download.', 'network');
      }
      version ??= current;
      if (from === 0 && !ref.byteRange) {
        size = Number(response.headers.get('content-length')) || null;
        if (size != null) onSize?.(size);
      }
      let skip = from - bodyStart(response, from);
      if (skip < 0) throw new StreamError('The server sent the wrong part of a file.');
      for await (const chunk of connection.read(response)) {
        const start = Math.min(skip, chunk.byteLength);
        skip -= start;
        const part = chunk.subarray(start, start + Math.min(chunk.byteLength, wanted - received));
        if (part.byteLength === 0) continue;
        received += part.byteLength;
        yield part;
        if (received >= wanted) return;
      }
      return;
    } catch (error) {
      if (signal.aborted) throw new StreamError('Cancelled.');
      if (received === size) return; // It broke after the last byte.
      const isReadable = readable.has(originKey(ref.url));
      const failure = networkError(error, 'a segment', ref.url, isReadable);
      failures = received > before ? 1 : failures + 1;
      const { status = null } = failure.request ?? {};
      const mayAnswer = status != null || isReadable;
      if (failure.code !== 'network' || !mayAnswer || failures >= SEGMENT_ATTEMPTS) throw failure;
      await wait(500 * 2 ** (failures - 1), signal);
    } finally {
      connection.close();
    }
  }
}

/** Fetches a short segment of text, such as subtitles. */
export function fetchSegmentText(ref: SegmentRef, signal: AbortSignal): Promise<string> {
  return readText(segmentChunks(ref, signal), 'A subtitle segment is too large.');
}
