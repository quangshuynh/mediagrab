import type { MediaCategory, StreamProtocol } from './types';

/**
 * File extension and MIME type knowledge used by the classification pipeline.
 * Tables are intentionally explicit so classification stays deterministic.
 */

export type FormatCategory = MediaCategory | 'segment';

export interface ExtensionInfo {
  category: FormatCategory;
  mime: string;
  protocol: StreamProtocol | null;
  /** The extension alone is ambiguous; a matching MIME type is required. */
  needsMimeConfirmation: boolean;
  /** False for formats MediaGrab can recognise but not download. */
  supported: boolean;
}

export interface MimeInfo {
  category: FormatCategory;
  extension: string | null;
  protocol: StreamProtocol | null;
}

type Row = [
  extension: string,
  mime: string,
  category: FormatCategory,
  extra?: Partial<ExtensionInfo>,
];

const EXTENSION_ROWS: Row[] = [
  // Video
  ['mp4', 'video/mp4', 'video'],
  ['m4v', 'video/x-m4v', 'video'],
  ['webm', 'video/webm', 'video'],
  ['mov', 'video/quicktime', 'video'],
  ['qt', 'video/quicktime', 'video'],
  ['mkv', 'video/x-matroska', 'video'],
  ['avi', 'video/x-msvideo', 'video'],
  ['mpeg', 'video/mpeg', 'video'],
  ['mpg', 'video/mpeg', 'video'],
  ['ogv', 'video/ogg', 'video'],
  ['3gp', 'video/3gpp', 'video'],
  ['3g2', 'video/3gpp2', 'video'],
  ['wmv', 'video/x-ms-wmv', 'video'],
  ['flv', 'video/x-flv', 'video'],
  ['m2ts', 'video/mp2t', 'video'],
  ['mts', 'video/mp2t', 'video'],
  // Audio
  ['mp3', 'audio/mpeg', 'audio'],
  ['wav', 'audio/wav', 'audio'],
  ['aac', 'audio/aac', 'audio'],
  ['m4a', 'audio/mp4', 'audio'],
  ['m4b', 'audio/mp4', 'audio'],
  ['ogg', 'audio/ogg', 'audio'],
  ['oga', 'audio/ogg', 'audio'],
  ['flac', 'audio/flac', 'audio'],
  ['opus', 'audio/opus', 'audio'],
  ['weba', 'audio/webm', 'audio'],
  ['wma', 'audio/x-ms-wma', 'audio'],
  ['aif', 'audio/aiff', 'audio'],
  ['aiff', 'audio/aiff', 'audio'],
  ['mka', 'audio/x-matroska', 'audio'],
  ['amr', 'audio/amr', 'audio'],
  ['mid', 'audio/midi', 'audio'],
  ['midi', 'audio/midi', 'audio'],
  // Images
  ['jpg', 'image/jpeg', 'image'],
  ['jpeg', 'image/jpeg', 'image'],
  ['jpe', 'image/jpeg', 'image'],
  ['jfif', 'image/jpeg', 'image'],
  ['png', 'image/png', 'image'],
  ['apng', 'image/apng', 'image'],
  ['webp', 'image/webp', 'image'],
  ['avif', 'image/avif', 'image'],
  ['gif', 'image/gif', 'image'],
  ['svg', 'image/svg+xml', 'image'],
  ['bmp', 'image/bmp', 'image'],
  ['ico', 'image/x-icon', 'image'],
  ['tif', 'image/tiff', 'image'],
  ['tiff', 'image/tiff', 'image'],
  ['heic', 'image/heic', 'image'],
  ['heif', 'image/heif', 'image'],
  ['jxl', 'image/jxl', 'image'],
  // Subtitles
  ['vtt', 'text/vtt', 'subtitle'],
  ['srt', 'application/x-subrip', 'subtitle'],
  ['ttml', 'application/ttml+xml', 'subtitle'],
  ['dfxp', 'application/ttml+xml', 'subtitle'],
  ['ass', 'text/x-ssa', 'subtitle'],
  ['ssa', 'text/x-ssa', 'subtitle'],
  // Streaming manifests
  ['m3u8', 'application/vnd.apple.mpegurl', 'stream', { protocol: 'hls' }],
  ['mpd', 'application/dash+xml', 'stream', { protocol: 'dash' }],
  ['f4m', 'application/f4m', 'stream', { supported: false }],
  ['ism', 'application/vnd.ms-sstr+xml', 'stream', { supported: false }],
  // Streaming fragments
  ['ts', 'video/mp2t', 'segment', { needsMimeConfirmation: true }],
  ['m4s', 'video/iso.segment', 'segment'],
  ['cmfv', 'video/mp4', 'segment'],
  ['cmfa', 'audio/mp4', 'segment'],
];

const EXTENSIONS = new Map<string, ExtensionInfo>(
  EXTENSION_ROWS.map(([extension, mime, category, extra]) => [
    extension,
    {
      category,
      mime,
      protocol: extra?.protocol ?? null,
      needsMimeConfirmation: extra?.needsMimeConfirmation ?? false,
      supported: extra?.supported ?? true,
    },
  ]),
);

const MIME_ROWS: Array<
  [mime: string, extension: string, category: FormatCategory, protocol?: StreamProtocol]
> = [
  ['video/mp4', 'mp4', 'video'],
  ['video/x-m4v', 'm4v', 'video'],
  ['video/webm', 'webm', 'video'],
  ['video/quicktime', 'mov', 'video'],
  ['video/x-matroska', 'mkv', 'video'],
  ['video/x-msvideo', 'avi', 'video'],
  ['video/mpeg', 'mpg', 'video'],
  ['video/ogg', 'ogv', 'video'],
  ['video/3gpp', '3gp', 'video'],
  ['video/3gpp2', '3g2', 'video'],
  ['video/x-ms-wmv', 'wmv', 'video'],
  ['video/x-flv', 'flv', 'video'],
  ['video/mp2t', 'ts', 'segment'],
  ['video/iso.segment', 'm4s', 'segment'],
  ['audio/mpeg', 'mp3', 'audio'],
  ['audio/wav', 'wav', 'audio'],
  ['audio/aac', 'aac', 'audio'],
  ['audio/aacp', 'aac', 'audio'],
  ['audio/mp4', 'm4a', 'audio'],
  ['audio/ogg', 'ogg', 'audio'],
  ['audio/flac', 'flac', 'audio'],
  ['audio/opus', 'opus', 'audio'],
  ['audio/webm', 'weba', 'audio'],
  ['audio/x-ms-wma', 'wma', 'audio'],
  ['audio/aiff', 'aiff', 'audio'],
  ['audio/x-matroska', 'mka', 'audio'],
  ['audio/amr', 'amr', 'audio'],
  ['audio/midi', 'mid', 'audio'],
  ['image/jpeg', 'jpg', 'image'],
  ['image/png', 'png', 'image'],
  ['image/apng', 'apng', 'image'],
  ['image/webp', 'webp', 'image'],
  ['image/avif', 'avif', 'image'],
  ['image/gif', 'gif', 'image'],
  ['image/svg+xml', 'svg', 'image'],
  ['image/bmp', 'bmp', 'image'],
  ['image/x-icon', 'ico', 'image'],
  ['image/tiff', 'tiff', 'image'],
  ['image/heic', 'heic', 'image'],
  ['image/heif', 'heif', 'image'],
  ['image/jxl', 'jxl', 'image'],
  ['text/vtt', 'vtt', 'subtitle'],
  ['application/x-subrip', 'srt', 'subtitle'],
  ['application/ttml+xml', 'ttml', 'subtitle'],
  ['text/x-ssa', 'ass', 'subtitle'],
  ['application/vnd.apple.mpegurl', 'm3u8', 'stream', 'hls'],
  ['application/dash+xml', 'mpd', 'stream', 'dash'],
  ['application/f4m', 'f4m', 'stream'],
  ['application/vnd.ms-sstr+xml', 'ism', 'stream'],
];

const MIMES = new Map<string, MimeInfo>(
  MIME_ROWS.map(([mime, extension, category, protocol]) => [
    mime,
    { category, extension, protocol: protocol ?? null },
  ]),
);

const MIME_ALIASES: Record<string, string> = {
  'audio/x-wav': 'audio/wav',
  'audio/wave': 'audio/wav',
  'audio/vnd.wave': 'audio/wav',
  'audio/mp3': 'audio/mpeg',
  'audio/mpeg3': 'audio/mpeg',
  'audio/x-mpeg': 'audio/mpeg',
  'audio/x-mp3': 'audio/mpeg',
  'audio/x-m4a': 'audio/mp4',
  'audio/m4a': 'audio/mp4',
  'audio/x-aac': 'audio/aac',
  'audio/x-flac': 'audio/flac',
  'audio/x-aiff': 'audio/aiff',
  'audio/x-ogg': 'audio/ogg',
  'application/ogg': 'audio/ogg',
  'image/jpg': 'image/jpeg',
  'image/pjpeg': 'image/jpeg',
  'image/x-png': 'image/png',
  'image/vnd.microsoft.icon': 'image/x-icon',
  'image/x-ms-bmp': 'image/bmp',
  'video/avi': 'video/x-msvideo',
  'video/msvideo': 'video/x-msvideo',
  'video/x-mpeg': 'video/mpeg',
  'video/mkv': 'video/x-matroska',
  'application/x-mpegurl': 'application/vnd.apple.mpegurl',
  'audio/mpegurl': 'application/vnd.apple.mpegurl',
  'audio/x-mpegurl': 'application/vnd.apple.mpegurl',
  'video/x-mpegurl': 'application/vnd.apple.mpegurl',
  'video/vnd.mpeg.dash.mpd': 'application/dash+xml',
  'text/srt': 'application/x-subrip',
  'application/srt': 'application/x-subrip',
  'text/ttml': 'application/ttml+xml',
  'text/x-ass': 'text/x-ssa',
};

const GENERIC_MIMES = new Set([
  'application/octet-stream',
  'binary/octet-stream',
  'application/binary',
  'application/x-binary',
  'application/force-download',
  'application/download',
  'application/x-download',
  'application/unknown',
  'text/plain',
]);

const MIME_PATTERN = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/;
const EXTENSION_PATTERN = /^[a-z0-9]{1,5}$/;

/** Lowercase extension of the last path segment, or null when there is none. */
export function extensionFromUrl(url: string): string | null {
  let pathname: string;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    pathname = parsed.pathname;
  } catch {
    return null;
  }
  const withoutParams = pathname.split(';')[0] ?? '';
  const lastSegment = withoutParams.slice(withoutParams.lastIndexOf('/') + 1);
  if (!lastSegment) return null;
  let decoded = lastSegment;
  try {
    decoded = decodeURIComponent(lastSegment);
  } catch {
    // Keep the raw segment when it contains malformed escapes.
  }
  const dot = decoded.lastIndexOf('.');
  if (dot <= 0 && !decoded.startsWith('.')) return null;
  const extension = decoded.slice(dot + 1).toLowerCase();
  return EXTENSION_PATTERN.test(extension) ? extension : null;
}

/** Normalises a Content-Type or `type` attribute value. */
export function normalizeMime(raw: string | null | undefined): {
  mime: string | null;
  codecs: string | null;
} {
  if (raw == null) return { mime: null, codecs: null };
  const [typePart = '', ...params] = raw.split(';');
  const type = typePart.trim().toLowerCase();
  if (!MIME_PATTERN.test(type)) return { mime: null, codecs: null };
  let codecs: string | null = null;
  for (const param of params) {
    const index = param.indexOf('=');
    if (index === -1) continue;
    if (param.slice(0, index).trim().toLowerCase() === 'codecs') {
      const value = param
        .slice(index + 1)
        .trim()
        .replace(/^"(.*)"$/, '$1')
        .trim();
      codecs = value.length > 0 ? value : null;
    }
  }
  return { mime: MIME_ALIASES[type] ?? type, codecs };
}

/** True when a MIME type says nothing reliable about the content. */
export function isGenericMime(mime: string | null): boolean {
  return mime == null || mime === '' || GENERIC_MIMES.has(mime);
}

export function lookupExtension(extension: string): ExtensionInfo | null {
  return EXTENSIONS.get(extension.toLowerCase()) ?? null;
}

/** Extensions that say by themselves that an address leads to a file or stream MediaGrab can save. */
export function savableExtensions(): string[] {
  return [...EXTENSIONS].flatMap(([extension, { category, supported }]) =>
    supported && category !== 'segment' ? [extension] : [],
  );
}

export function lookupMime(mime: string): MimeInfo | null {
  const known = MIMES.get(mime);
  if (known) return known;
  const topLevel = mime.split('/')[0];
  if (topLevel === 'video' || topLevel === 'audio' || topLevel === 'image') {
    return { category: topLevel, extension: null, protocol: null };
  }
  return null;
}

export function extensionForMime(mime: string): string | null {
  return MIMES.get(mime)?.extension ?? null;
}

/** Lowercase extension of a file name ("Lesson 4.MP4" -> "mp4"), or null. */
export function extensionOfFilename(name: string): string | null {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return null;
  const extension = name.slice(dot + 1).toLowerCase();
  return EXTENSION_PATTERN.test(extension) ? extension : null;
}

/**
 * Extensions that say nothing about the content: opaque binary names and
 * server-side scripts. A media file delivered as "4f2a9c.bin" or "stream.php"
 * is saved with the extension of its real type instead.
 */
const OPAQUE_EXTENSIONS = new Set([
  'bin',
  'dat',
  'data',
  'raw',
  'tmp',
  'file',
  'download',
  'php',
  'asp',
  'aspx',
  'jsp',
  'cgi',
  'pl',
  'do',
  'action',
  'ashx',
]);

export function isOpaqueExtension(extension: string | null): boolean {
  return extension != null && OPAQUE_EXTENSIONS.has(extension.toLowerCase());
}

function decodeExtValue(charset: string, encoded: string): string | null {
  try {
    if (charset.toLowerCase() === 'utf-8') return decodeURIComponent(encoded);
    // ISO-8859-1: each %XX is one code point.
    return encoded.replace(/%([0-9a-f]{2})/gi, (_match: string, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
  } catch {
    return null;
  }
}

function basename(value: string): string {
  const parts = value.split(/[\\/]/);
  return (parts[parts.length - 1] ?? '').trim();
}

/**
 * Extracts the suggested filename from a Content-Disposition header
 * (RFC 6266 / RFC 5987). `filename*` takes precedence over `filename`.
 * Only the base name is returned; sanitisation happens later.
 */
export function filenameFromContentDisposition(header: string | null | undefined): string | null {
  if (!header) return null;
  const extended = /filename\*\s*=\s*([^']*)'[^']*'([^;]+)/i.exec(header);
  if (extended?.[2]) {
    const decoded = decodeExtValue(extended[1] ?? 'utf-8', extended[2].trim());
    const name = decoded ? basename(decoded) : '';
    if (name) return name;
  }
  const quoted = /filename\s*=\s*"((?:\\.|[^"\\])*)"/i.exec(header);
  if (quoted?.[1] != null) {
    const name = basename(quoted[1].replace(/\\(.)/g, '$1'));
    return name || null;
  }
  const token = /filename\s*=\s*([^;\s]+)/i.exec(header);
  if (token?.[1]) {
    const name = basename(token[1]);
    return name || null;
  }
  return null;
}
