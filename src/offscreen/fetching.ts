import { StreamError } from '../core/streaming/hls';
import type { SegmentRef } from '../core/streaming/plan';

const MAX_MANIFEST_BYTES = 16 * 1024 * 1024;
const SEGMENT_ATTEMPTS = 3;
const REQUEST_TIMEOUT_MS = 30_000;

function withTimeout(signal: AbortSignal | undefined): AbortSignal {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function httpError(status: number, what: string): StreamError {
  const retryable = status >= 500 || status === 408 || status === 429;
  const hint =
    status === 401 || status === 403
      ? ' The server refused access; the stream may require signing in or may be restricted.'
      : '';
  return new StreamError(
    `HTTP ${status} while loading ${what}.${hint}`,
    retryable ? 'network' : 'invalid',
  );
}

function networkError(error: unknown, what: string): StreamError {
  if (error instanceof StreamError) return error;
  if (error instanceof DOMException && error.name === 'TimeoutError') {
    return new StreamError(`Timed out while loading ${what}.`, 'network');
  }
  if (error instanceof DOMException && error.name === 'AbortError') {
    return new StreamError('Cancelled.', 'invalid');
  }
  return new StreamError(
    `Could not load ${what}. The server may block requests from extensions, or MediaGrab may need access to this site.`,
    'network',
  );
}

/**
 * Requests include the browser's cookies for the stream's site, as the page's
 * own player may. Many video CDNs let any site read their files, but only
 * without cookies (Access-Control-Allow-Origin: *), which the browser enforces
 * when MediaGrab has no access to the CDN's site. Such a request fails before
 * reaching the server; it is repeated without cookies, and later requests to
 * that origin go without them straight away. This sends less, never more,
 * than the first attempt.
 */
const credentialsByOrigin = new Map<string, RequestCredentials>();

function originKey(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}

export async function request(url: string, init: RequestInit = {}): Promise<Response> {
  const origin = originKey(url);
  const credentials = credentialsByOrigin.get(origin) ?? 'include';
  try {
    return await fetch(url, { ...init, credentials });
  } catch (error) {
    // fetch rejects with a TypeError for network and CORS failures; timeouts and
    // cancellations are DOMExceptions and are not repeated.
    if (credentials === 'omit' || !(error instanceof TypeError) || init.signal?.aborted) {
      throw error;
    }
    const response = await fetch(url, { ...init, credentials: 'omit' });
    credentialsByOrigin.set(origin, 'omit');
    return response;
  }
}

/** Fetches a manifest as text. Returns the final URL (after redirects) for resolving relative URIs. */
export async function fetchManifest(
  url: string,
  signal?: AbortSignal,
): Promise<{ text: string; url: string }> {
  let response: Response;
  try {
    response = await request(url, { signal: withTimeout(signal) });
  } catch (error) {
    throw networkError(error, 'the manifest');
  }
  if (!response.ok) throw httpError(response.status, 'the manifest');
  const length = Number(response.headers.get('content-length') ?? 0);
  if (length > MAX_MANIFEST_BYTES) throw new StreamError('The manifest is too large.');
  const text = await response.text();
  if (text.length > MAX_MANIFEST_BYTES) throw new StreamError('The manifest is too large.');
  return { text, url: response.url || url };
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new StreamError('Cancelled.'));
      },
      { once: true },
    );
  });
}

/** Fetches one segment (or byte range), retrying transient failures with backoff. */
export async function fetchSegment(
  ref: SegmentRef,
  signal: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  for (let attempt = 1; ; attempt++) {
    try {
      const range = ref.byteRange;
      const response = await request(ref.url, {
        signal: withTimeout(signal),
        ...(range
          ? { headers: { Range: `bytes=${range.offset}-${range.offset + range.length - 1}` } }
          : {}),
      });
      if (!response.ok) throw httpError(response.status, 'a segment');
      let bytes = new Uint8Array(await response.arrayBuffer());
      if (range && response.status === 200) {
        // The server ignored the Range header and sent the whole resource.
        bytes = bytes.slice(range.offset, range.offset + range.length);
      }
      return bytes;
    } catch (error) {
      const failure = networkError(error, 'a segment');
      if (signal.aborted || failure.code !== 'network' || attempt >= SEGMENT_ATTEMPTS)
        throw failure;
      await wait(500 * 2 ** (attempt - 1), signal);
    }
  }
}

export async function fetchSegmentText(ref: SegmentRef, signal: AbortSignal): Promise<string> {
  return new TextDecoder().decode(await fetchSegment(ref, signal));
}
