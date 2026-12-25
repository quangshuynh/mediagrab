import { lookupExtension } from '../media/formats';
import { cleanText } from '../util/text';

/**
 * Filename safety for downloads. Names come from web pages and are untrusted:
 * they must not escape the download directory, must be valid on Windows,
 * macOS and Linux, and must never end in a non-media (possibly executable)
 * extension.
 */

const RESERVED_CHARACTERS = /[<>:"/\\|?*]/g;
const RESERVED_WINDOWS_NAMES = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
const MAX_SEGMENT_LENGTH = 120;
const MAX_PATH_LENGTH = 240;

export function sanitizeSegment(name: string, maxLength = MAX_SEGMENT_LENGTH): string {
  let value = (cleanText(name, 1000) ?? '').normalize('NFC');
  value = value.replace(RESERVED_CHARACTERS, '_');
  value = value.replace(/^[.\s]+/, '').replace(/[.\s]+$/, '');
  if (!value) return 'untitled';
  if (RESERVED_WINDOWS_NAMES.test(value)) value = `_${value}`;
  if (value.length > maxLength) {
    const dot = value.lastIndexOf('.');
    const extension = dot > 0 && value.length - dot <= 11 ? value.slice(dot) : '';
    const stem = value
      .slice(0, maxLength - extension.length)
      .replace(/[\uD800-\uDBFF]$/, '') // Half of a character, such as an emoji.
      .replace(/[.\s]+$/, '');
    value = `${stem}${extension}`;
  }
  return value || 'untitled';
}

/** Sanitises a relative path: no absolute prefixes, no "..", bounded length. */
export function sanitizePath(path: string): string {
  const segments = path
    .split(/[\\/]+/)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0 && segment !== '.' && segment !== '..')
    .map((segment) => sanitizeSegment(segment));
  if (segments.length === 0) return 'untitled';
  // Drop the directories closest to the file first; top-level folders carry the organisation.
  while (segments.join('/').length > MAX_PATH_LENGTH && segments.length > 1) {
    segments.splice(segments.length - 2, 1);
  }
  return segments.join('/');
}

function isMediaExtension(extension: string | null): boolean {
  if (!extension) return false;
  const info = lookupExtension(extension);
  return (
    info != null &&
    !info.needsMimeConfirmation &&
    (info.category === 'video' ||
      info.category === 'audio' ||
      info.category === 'image' ||
      info.category === 'subtitle')
  );
}

/** Containers whose extensions differ although the MIME types do not say that they are related. */
const RELATED_EXTENSIONS = [
  ['mp4', 'm4v', 'm4a', 'm4b', 'mov', 'qt', '3gp', '3g2'],
  ['webm', 'weba', 'mkv', 'mka'],
  ['ogg', 'oga', 'ogv', 'opus'],
];

function sameFormat(a: string, b: string): boolean {
  return (
    a === b ||
    (lookupExtension(a)?.mime != null && lookupExtension(a)?.mime === lookupExtension(b)?.mime) ||
    RELATED_EXTENSIONS.some((related) => related.includes(a) && related.includes(b))
  );
}

/** A title without the media extension it ends in, as when a link's text is the file's name. */
export function withoutMediaExtension(title: string): string {
  const dot = title.lastIndexOf('.');
  const own = dot > 0 ? title.slice(dot + 1).toLowerCase() : null;
  const isManifest = own != null && lookupExtension(own)?.category === 'stream';
  return isManifest || isMediaExtension(own) ? title.slice(0, dot) : title;
}

/**
 * Guarantees that a filename ends in a media extension. When the real format
 * is known, a misleading or missing extension gets the real one appended
 * ("setup.exe" becomes "setup.exe.mp4"). When it is unknown, a non-media
 * extension is neutralised ("photo.exe" becomes "photo_exe").
 */
export function finalizeFilename(name: string, extension: string | null): string {
  const dot = name.lastIndexOf('.');
  const own = dot > 0 ? name.slice(dot + 1).toLowerCase() : null;
  if (extension) {
    const real = extension.toLowerCase();
    return own && sameFormat(own, real) ? name : `${name}.${real}`;
  }
  if (!own || isMediaExtension(own)) return name;
  return `${name.slice(0, dot)}_${name.slice(dot + 1)}`;
}

function withCounter(path: string, counter: number): string {
  const slash = path.lastIndexOf('/');
  const directory = path.slice(0, slash + 1);
  const file = path.slice(slash + 1);
  const dot = file.lastIndexOf('.');
  return dot > 0
    ? `${directory}${file.slice(0, dot)} (${counter})${file.slice(dot)}`
    : `${directory}${file} (${counter})`;
}

/**
 * Makes paths unique within a batch (case-insensitively, like Windows and
 * macOS). `used` holds those of the batch's earlier parts, and gets these too.
 */
export function uniquePaths(paths: string[], used = new Set<string>()): string[] {
  return paths.map((path) => {
    let candidate = path;
    let counter = 1;
    while (used.has(candidate.toLowerCase())) {
      counter += 1;
      candidate = withCounter(path, counter);
    }
    used.add(candidate.toLowerCase());
    return candidate;
  });
}
