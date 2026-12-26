import type { PageMeta } from '../core/media/types';
import { safeExternalUrl, toAbsoluteUrl } from '../core/security/url';
import { cleanText } from '../core/util/text';

/**
 * Reads attribution metadata that a page states explicitly: Open Graph site
 * name, author/publisher meta tags, licence links and schema.org JSON-LD.
 * Nothing is inferred; missing values stay null.
 */

const MAX_JSON_LD_LENGTH = 200_000;
const MAX_JSON_LD_SCRIPTS = 8;

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUrlLike(value: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(value.trim());
}

function httpUrl(value: unknown, base: string): string | null {
  if (typeof value !== 'string') return null;
  const absolute = toAbsoluteUrl(value, base);
  return absolute ? safeExternalUrl(absolute) : null;
}

function nameOf(value: unknown): string | null {
  if (typeof value === 'string') return isUrlLike(value) ? null : cleanText(value, 200);
  if (Array.isArray(value)) {
    for (const entry of value) {
      const name = nameOf(entry);
      if (name) return name;
    }
    return null;
  }
  if (isObject(value) && typeof value.name === 'string') return cleanText(value.name, 200);
  return null;
}

function flatten(data: unknown, depth = 0): JsonObject[] {
  if (depth > 3) return [];
  if (Array.isArray(data)) return data.flatMap((entry) => flatten(entry, depth + 1));
  if (!isObject(data)) return [];
  const graph = Array.isArray(data['@graph']) ? flatten(data['@graph'], depth + 1) : [];
  return [data, ...graph];
}

/** Whether an address that a page states for itself is this one. It may leave parameters out. */
function isAddressOf(stated: string, address: string): boolean {
  const [own, url] = [new URL(stated), new URL(address)];
  return (
    own.host === url.host &&
    own.pathname === url.pathname &&
    [...own.searchParams].every(([name, value]) => url.searchParams.get(name) === value)
  );
}

/**
 * Whether the head of a page is by its own words about the address that was
 * loaded, while another one is shown by now. Pages that change without
 * reloading often leave it as it was.
 */
export function describesFirstPage(document: Document, loaded: string, shown: string): boolean {
  const stated = [
    document.querySelector('meta[property="og:url"]')?.getAttribute('content'),
    document.querySelector('link[rel="canonical"]')?.getAttribute('href'),
  ].flatMap((address) => (address && toAbsoluteUrl(address, loaded)) || []);
  return (
    stated.length > 0 &&
    stated.every((address) => isAddressOf(address, loaded) && !isAddressOf(address, shown))
  );
}

export function extractPageMeta(document: Document, base: string): PageMeta {
  const meta = (selector: string) =>
    cleanText(document.querySelector(selector)?.getAttribute('content'), 200);

  const articleAuthor = meta('meta[property="article:author"]');
  let author =
    meta('meta[name="author"]') ??
    (articleAuthor && !isUrlLike(articleAuthor) ? articleAuthor : null);
  let publisher = meta('meta[name="publisher"]');
  let license =
    meta('meta[name="license"]') ??
    meta('meta[name="dcterms.license"]') ??
    meta('meta[name="DC.rights"]');
  let licenseUrl =
    httpUrl(document.querySelector('link[rel~="license"]')?.getAttribute('href'), base) ??
    httpUrl(document.querySelector('a[rel~="license"]')?.getAttribute('href'), base);

  const scripts = Array.from(document.querySelectorAll('script[type="application/ld+json"]')).slice(
    0,
    MAX_JSON_LD_SCRIPTS,
  );
  for (const script of scripts) {
    const text = script.textContent ?? '';
    if (text.length > MAX_JSON_LD_LENGTH) continue;
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      continue;
    }
    for (const node of flatten(data)) {
      author ??= nameOf(node.author) ?? nameOf(node.creator);
      publisher ??= nameOf(node.publisher);
      const declared = node.license;
      if (typeof declared === 'string') {
        if (isUrlLike(declared)) licenseUrl ??= httpUrl(declared, base);
        else license ??= cleanText(declared, 300);
      } else if (isObject(declared)) {
        licenseUrl ??= httpUrl(declared.url ?? declared['@id'], base);
        license ??= nameOf(declared);
      }
    }
  }

  return {
    siteName: meta('meta[property="og:site_name"]'),
    author,
    publisher,
    license,
    licenseUrl,
  };
}
