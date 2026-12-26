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

/** The address without its fragment. */
export function stripHash(url: string): string {
  const index = url.indexOf('#');
  return index === -1 ? url : url.slice(0, index);
}

/**
 * The address by which a page is known. A fragment names a place on the page,
 * unless it looks like a path: some sites that change without reloading keep
 * their routes there ("#/lessons/2").
 */
export function pageAddress(url: string): string {
  return /^[^#]*#!?\/[^#]+/.exec(url)?.[0] ?? stripHash(url);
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

/** Anywhere in a parameter's name: "playbackToken", "X-Amz-Signature", "client_secret". */
const SENSITIVE_WORD =
  /token|secret|signature|password|passwd|credential|session|oauth|jwt|hmac|api-?_?key|access-?_?key|hdnts|hdntl|hdnea|__gda__/;

/** As the whole name or a part of it: "sig", "auth_key", but not "design" or "author". */
const SENSITIVE_PART = /(?:^|[-_.])(?:auth|authorization|sig|sid|pwd|otp)(?:$|[-_.])/;

/** Only as the whole name: "code", but not "country_code". */
const SENSITIVE_NAME = /^(?:key|code|pass|sign|policy|ticket|key-pair-id)$/;

/** Short names that hold a signature on some servers and something harmless on others. */
const AMBIGUOUS_NAMES = new Set(['st', 's', 'h', 'k', 'tk', 'hash', 'md5', 'verify']);
const SHORT_OPAQUE_VALUE = /^[A-Za-z0-9+/=_\-%]{16,}$/;
const OPAQUE_VALUE = /^[A-Za-z0-9+/=_\-.~%]{64,}$/;

/** Signed tokens as some video services put them in the path. */
const JSON_WEB_TOKEN = /^eyJ[\w-]+\.[\w-]+\.[\w-]*$/;

function decodeComponent(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, ' '));
  } catch {
    return value;
  }
}

/** Whether a parameter of an address looks like a password, a token or a signature. */
export function isSensitiveParam(rawName: string, rawValue: string): boolean {
  const name = decodeComponent(rawName).trim().toLowerCase();
  return (
    SENSITIVE_WORD.test(name) ||
    SENSITIVE_PART.test(name) ||
    SENSITIVE_NAME.test(name) ||
    (AMBIGUOUS_NAMES.has(name) && SHORT_OPAQUE_VALUE.test(rawValue)) ||
    OPAQUE_VALUE.test(rawValue)
  );
}

/** Redacts one "name=value" of a query or a signed path; anything else stays as it is. */
function redactPair(pair: string): string {
  const index = pair.indexOf('=');
  if (index === -1) return pair;
  const name = pair.slice(0, index);
  const value = pair.slice(index + 1);
  if (/^https?(?::|%3a)/i.test(value)) {
    return `${name}=${encodeURIComponent(redactUrl(decodeComponent(value)))}`;
  }
  return isSensitiveParam(name, value) ? `${name}=REDACTED` : pair;
}

/** Folders such as "exp=1700000000~acl=%2F*~hmac=0a1b" or "token=ab&expires=17" sign an address. */
function redactFolder(folder: string): string {
  if (JSON_WEB_TOKEN.test(folder)) return 'REDACTED';
  return folder.replace(/[^~&;,]+/g, redactPair);
}

/**
 * Returns a version of `url` that is safe to persist or display in history:
 * credentials, fragments and secret-looking values are removed, in the query,
 * in signed parts of the path and in addresses inside the query. A secret in
 * the path that looks like any other folder cannot be told apart and is kept.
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
  parsed.pathname = parsed.pathname.split('/').map(redactFolder).join('/');
  parsed.search = parsed.search.slice(1).split('&').map(redactPair).join('&');
  return parsed.href;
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

/**
 * The part of a host name that one owner usually has: its last two labels, or
 * three under endings such as "co.uk". It says that two servers may belong
 * together, and is never a reason to give or ask for access.
 */
export function ownerDomain(url: string): string | null {
  const host = siteDomain(url);
  if (!host || /^[\d.]+$|:/.test(host)) return host;
  const labels = host.split('.');
  const [second = '', top = ''] = labels.slice(-2);
  const shared = top.length === 2 && second.length <= 3 && labels.length > 2;
  return labels.slice(shared ? -3 : -2).join('.');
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
