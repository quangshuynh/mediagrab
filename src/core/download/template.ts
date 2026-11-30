import { sanitizePath } from './filename';

/**
 * Filename templates such as `{project}/{domain}/{title}_{resolution}.{extension}`.
 * Values can never create directories: slashes inside values are replaced.
 * Missing values render as empty strings and the separators around them are
 * cleaned up, so unknown metadata never appears as invented text.
 */

export const TEMPLATE_TOKENS = [
  'title',
  'name',
  'ext',
  'extension',
  'domain',
  'mediaDomain',
  'category',
  'resolution',
  'quality',
  'width',
  'height',
  'duration',
  'date',
  'time',
  'project',
  'pageTitle',
] as const;
export type TemplateToken = (typeof TEMPLATE_TOKENS)[number];

export interface TemplateContext {
  title: string | null;
  /** Original filename without extension. */
  name: string;
  extension: string | null;
  domain: string | null;
  mediaDomain: string | null;
  category: string;
  width: number | null;
  height: number | null;
  quality: string | null;
  /** Seconds. */
  duration: number | null;
  date: Date;
  project: string | null;
  pageTitle: string | null;
}

const TOKEN_PATTERN = /\{([^{}]*)\}/g;

function isToken(value: string): value is TemplateToken {
  return (TEMPLATE_TOKENS as readonly string[]).includes(value);
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function durationToken(seconds: number): string {
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  return `${hours > 0 ? `${hours}h` : ''}${hours > 0 || minutes > 0 ? `${minutes}m` : ''}${secs}s`;
}

function tokenValue(token: TemplateToken, context: TemplateContext): string | null {
  switch (token) {
    case 'title':
      return context.title ?? context.name;
    case 'name':
      return context.name;
    case 'ext':
    case 'extension':
      return context.extension;
    case 'domain':
      return context.domain;
    case 'mediaDomain':
      return context.mediaDomain;
    case 'category':
      return context.category;
    case 'resolution':
      if (context.width != null && context.height != null)
        return `${context.width}x${context.height}`;
      return context.height != null ? `${context.height}p` : null;
    case 'quality':
      return context.quality ?? (context.height != null ? `${context.height}p` : null);
    case 'width':
      return context.width != null ? String(context.width) : null;
    case 'height':
      return context.height != null ? String(context.height) : null;
    case 'duration':
      return context.duration != null ? durationToken(context.duration) : null;
    case 'date':
      return `${context.date.getFullYear()}-${pad(context.date.getMonth() + 1)}-${pad(context.date.getDate())}`;
    case 'time':
      return `${pad(context.date.getHours())}-${pad(context.date.getMinutes())}-${pad(context.date.getSeconds())}`;
    case 'project':
      return context.project;
    case 'pageTitle':
      return context.pageTitle;
  }
}

function cleanSegment(segment: string): string {
  return segment
    .replace(/([_\-\s])[_\-\s]+/g, '$1')
    .replace(/[_\-\s]+\.(?=[^.]*$)/, '.')
    .replace(/^[_\-\s.]+/, '')
    .replace(/[_\-\s.]+$/, '');
}

export function renderTemplate(template: string, context: TemplateContext): string {
  const rendered = template.replace(TOKEN_PATTERN, (_match: string, token: string) => {
    if (!isToken(token)) return '';
    const value = tokenValue(token, context);
    return value == null ? '' : value.replace(/[\\/]/g, '_');
  });
  const segments = rendered
    .split(/[\\/]+/)
    .map(cleanSegment)
    .filter((segment) => segment.length > 0);
  if (segments.length === 0) segments.push(cleanSegment(context.name) || 'untitled');
  const extension = context.extension?.toLowerCase();
  const last = segments[segments.length - 1] ?? '';
  if (extension && !last.toLowerCase().endsWith(`.${extension}`)) {
    segments[segments.length - 1] = `${last}.${extension}`;
  }
  return sanitizePath(segments.join('/'));
}

export function validateTemplate(template: string): { valid: boolean; unknownTokens: string[] } {
  if (template.trim().length === 0) return { valid: false, unknownTokens: [] };
  const unknownTokens = [...template.matchAll(TOKEN_PATTERN)]
    .map((match) => match[1] ?? '')
    .filter((token) => !isToken(token));
  return { valid: unknownTokens.length === 0, unknownTokens: [...new Set(unknownTokens)] };
}
