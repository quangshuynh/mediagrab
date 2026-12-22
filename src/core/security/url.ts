/**
 * URL safety helpers. Every URL that MediaGrab receives from a web page is
 * untrusted input: it is parsed, scheme-checked and, before it is stored or
 * shown in history, stripped of credentials.
 */

export type SchemeClass = 'http' | 'data-media' | 'blob' | 'rejected';

const MEDIA_DATA_MIME = /^data:(image|audio|video)\/[a-z0-9.+-]+[;,]/i;

/** Classifies a URL by how MediaGrab may treat it. */
export function classifyScheme(url: string): SchemeClass {
  const value = url.trim();
  if (value.length === 0) return 'rejected';
  const lower = value.slice(0, 16).toLowerCase();
  if (lower.startsWith('data:')) {
    return MEDIA_DATA_MIME.test(value.slice(0, 120)) ? 'data-media' : 'rejected';
  }
  if (lower.startsWith('blob:')) {
    return 'blob';
  }
  const parsed = tryParse(value);
  if (!parsed || !parsed.hostname) return 'rejected';
  return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? 'http' : 'rejected';
}

/** Resolves an attribute value against the document URL. */
export function toAbsoluteUrl(value: string, base: string): string | null {
  try {
    return new URL(value.trim(), base).href;
  } catch {
    return null;
  }
}

/** The address without its fragment, which does not name another page. */
export function stripHash(url: string): string {
  const index = url.indexOf('#');
  return index === -1 ? url : url.slice(0, index);
}

const RESTRICTED_HOST_PREFIXES: ReadonlyArray<readonly [string, string]> = [
  ['chromewebstore.google.com', '/'],
  ['chrome.google.com', '/webstore'],
  ['microsoftedge.microsoft.com', '/addons'],
  ['addons.mozilla.org', '/'],
];

/**
 * Pages that MediaGrab must never scan: browser-internal pages, extension
 * pages, local files and extension stores (where browsers forbid injection).
 */
export function isRestrictedPageUrl(url: string | undefined): boolean {
  if (!url) return true;
  const parsed = tryParse(url);
  if (!parsed) return true;
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return true;
  const host = parsed.hostname.toLowerCase();
  return RESTRICTED_HOST_PREFIXES.some(
    ([restrictedHost, pathPrefix]) =>
      host === restrictedHost && parsed.pathname.startsWith(pathPrefix),
  );
}

const SENSITIVE_PARAMS = new Set(
  [
    'token',
    'access_token',
    'accesstoken',
    'auth',
    'auth_token',
    'authorization',
    'id_token',
    'refresh_token',
    'signature',
    'sig',
    'sign',
    'key',
    'apikey',
    'api_key',
    'api-key',
    'password',
    'passwd',
    'pass',
    'pwd',
    'secret',
    'client_secret',
    'session',
    'sessionid',
    'session_id',
    'sid',
    'jwt',
    'code',
    'credential',
    'credentials',
    'policy',
    'key-pair-id',
    'hdnts',
    'hdnea',
    '__token__',
    'hmac',
    'otp',
    'ticket',
    'x-amz-signature',
    'x-amz-credential',
    'x-amz-security-token',
    'x-goog-signature',
    'x-goog-credential',
    'x-goog-security-token',
  ].map((name) => name.toLowerCase()),
);

const OPAQUE_VALUE = /^[A-Za-z0-9+/=_\-.~%]{64,}$/;

function decodeComponent(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, ' '));
  } catch {
    return value;
  }
}

function isSensitiveParam(rawName: string, rawValue: string): boolean {
  const name = decodeComponent(rawName).trim().toLowerCase();
  return SENSITIVE_PARAMS.has(name) || OPAQUE_VALUE.test(rawValue);
}

function splitQuery(search: string): Array<{ name: string; value: string }> {
  const query = search.startsWith('?') ? search.slice(1) : search;
  if (!query) return [];
  return query.split('&').map((part) => {
    const index = part.indexOf('=');
    return index === -1
      ? { name: part, value: '' }
      : { name: part.slice(0, index), value: part.slice(index + 1) };
  });
}

/**
 * Returns a version of `url` that is safe to persist or display in history:
 * credentials, fragments and secret-looking query values are removed.
 * Tokens embedded in the path cannot be detected reliably and are kept.
 */
export function redactUrl(url: string): string {
  const value = url.trim();
  if (value.toLowerCase().startsWith('data:')) {
    const mime = /^data:([^;,]*)/i.exec(value)?.[1];
    return mime ? `data:${mime.toLowerCase()};…` : 'data:…';
  }
  if (value.toLowerCase().startsWith('blob:')) return value;
  const parsed = tryParse(value);
  if (!parsed) return '';
  parsed.username = '';
  parsed.password = '';
  parsed.hash = '';
  const params = splitQuery(parsed.search);
  if (params.length > 0) {
    parsed.search = params
      .map(({ name, value: raw }) =>
        isSensitiveParam(name, raw) ? `${name}=REDACTED` : raw ? `${name}=${raw}` : name,
      )
      .join('&');
  }
  return parsed.href;
}

/** True when a URL carries credentials or signature-like query values. */
export function hasSensitiveParams(url: string): boolean {
  const parsed = tryParse(url.trim());
  if (!parsed) return false;
  if (parsed.username || parsed.password) return true;
  return splitQuery(parsed.search).some(({ name, value }) => isSensitiveParam(name, value));
}

/** Returns the URL if it is safe to open as a normal web page, otherwise null. */
export function safeExternalUrl(url: string): string | null {
  const parsed = tryParse(url.trim());
  if (!parsed) return null;
  return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null;
}

/** Host name without a leading "www.", used for grouping and filename templates. */
export function siteDomain(url: string): string | null {
  const parsed = tryParse(url.trim());
  if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) return null;
  return parsed.hostname.toLowerCase().replace(/^www\./, '');
}

/** Match pattern used to request optional host access for a single site. */
export function hostPermissionPattern(url: string): string | null {
  const parsed = tryParse(url.trim());
  if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) return null;
  return `${parsed.protocol}//${parsed.hostname.toLowerCase()}/*`;
}

function tryParse(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}
