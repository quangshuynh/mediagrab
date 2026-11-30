import { emptyCandidate, type MediaCandidate } from './media/candidate';
import {
  extensionFromUrl,
  isGenericMime,
  lookupExtension,
  lookupMime,
  normalizeMime,
} from './media/formats';

/**
 * Turns a read-only webRequest observation into a media candidate.
 *
 * Only four response headers are ever read (Content-Type, Content-Length,
 * Content-Range, Content-Disposition). Request headers, cookies and
 * authorization headers are never requested or copied.
 */

const WANTED_HEADERS = new Set([
  'content-type',
  'content-length',
  'content-range',
  'content-disposition',
]);

export interface ResponseLike {
  url: string;
  type: string;
  statusCode: number;
  responseHeaders?: Array<{ name: string; value?: string }>;
}

export function totalFromContentRange(header: string | null): number | null {
  if (!header) return null;
  const match = /^bytes\s+\d+-\d+\/(\d+)$/i.exec(header.trim());
  return match?.[1] ? Number(match[1]) : null;
}

function parseLength(value: string | undefined): number | null {
  if (value == null || !/^\d+$/.test(value.trim())) return null;
  const length = Number(value);
  return Number.isSafeInteger(length) ? length : null;
}

export function candidateFromResponse(response: ResponseLike): MediaCandidate | null {
  if (response.statusCode < 200 || response.statusCode >= 300) return null;

  const headers = new Map<string, string>();
  for (const header of response.responseHeaders ?? []) {
    const name = header.name.toLowerCase();
    if (WANTED_HEADERS.has(name) && header.value != null) headers.set(name, header.value);
  }

  const contentType = headers.get('content-type') ?? null;
  const { mime } = normalizeMime(contentType);
  const mimeIsMedia = mime != null && !isGenericMime(mime) && lookupMime(mime) != null;
  const extension = extensionFromUrl(response.url);
  const extensionIsMedia = extension != null && lookupExtension(extension) != null;
  if (!mimeIsMedia && !extensionIsMedia) return null;

  const partial = response.statusCode === 206 || headers.has('content-range');
  const size = partial
    ? totalFromContentRange(headers.get('content-range') ?? null)
    : parseLength(headers.get('content-length'));

  return {
    ...emptyCandidate(response.url, 'network'),
    mimeHint: contentType,
    mimeFromHeader: contentType != null,
    size,
    contentDisposition: headers.get('content-disposition') ?? null,
    requestType: response.type,
    partialResponse: partial,
  };
}
