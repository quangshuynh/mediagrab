import { safeExternalUrl } from '../security/url';
import type { InventoryItem } from './types';

/**
 * Inventory exports for creator workflows (CSV, JSON, Markdown). Values are
 * page-provided and untrusted: CSV cells are protected against spreadsheet
 * formula injection and Markdown text is escaped.
 */

type Cell = string | number | null;

const COLUMNS: Array<[header: string, value: (item: InventoryItem) => Cell]> = [
  ['Title', (item) => item.title],
  ['Website', (item) => item.website],
  ['Source page URL', (item) => item.sourcePageUrl],
  ['Media URL', (item) => item.mediaUrl],
  ['Creator', (item) => item.creator],
  ['License', (item) => item.license],
  ['License URL', (item) => item.licenseUrl],
  ['Download date', (item) => new Date(item.downloadedAt).toISOString()],
  ['Local filename', (item) => item.localFilename],
  ['Project', (item) => item.project],
  ['Tags', (item) => item.tags.join('; ')],
  ['Notes', (item) => item.notes],
  ['Category', (item) => item.category],
  ['MIME type', (item) => item.mime],
  ['Resolution', (item) => resolution(item)],
  ['Duration (s)', (item) => (item.duration != null ? Math.round(item.duration) : null)],
  ['Size (bytes)', (item) => item.size],
];

const UNKNOWN_NOTICE =
  'MediaGrab records only what pages state explicitly. "Not stated" means the page declared no creator or licence; it does not mean the media is free to reuse. Check the source before using any media.';

function resolution(item: InventoryItem): string | null {
  return item.width != null && item.height != null ? `${item.width}x${item.height}` : null;
}

function csvCell(value: Cell): string {
  if (value == null) return '';
  let cell = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(cell)) cell = `'${cell}`;
  if (/[",\r\n]/.test(cell)) cell = `"${cell.replace(/"/g, '""')}"`;
  return cell;
}

export function inventoryToCsv(items: InventoryItem[]): string {
  const rows = [
    COLUMNS.map(([header]) => header).join(','),
    ...items.map((item) => COLUMNS.map(([, value]) => csvCell(value(item))).join(',')),
  ];
  // A byte-order mark lets spreadsheet applications detect UTF-8.
  return `\uFEFF${rows.join('\r\n')}\r\n`;
}

export function inventoryToJson(items: InventoryItem[], exportedAt = new Date()): string {
  return `${JSON.stringify(
    {
      generator: 'MediaGrab',
      exportedAt: exportedAt.toISOString(),
      notice: UNKNOWN_NOTICE,
      items: items.map((item) => ({
        title: item.title,
        website: item.website,
        siteName: item.siteName,
        sourcePageUrl: item.sourcePageUrl,
        mediaUrl: item.mediaUrl,
        creator: item.creator,
        license: item.license,
        licenseUrl: item.licenseUrl,
        downloadDate: new Date(item.downloadedAt).toISOString(),
        localFilename: item.localFilename,
        project: item.project,
        tags: item.tags,
        notes: item.notes,
        category: item.category,
        mime: item.mime,
        width: item.width,
        height: item.height,
        duration: item.duration,
        size: item.size,
      })),
    },
    null,
    2,
  )}\n`;
}

function escapeMarkdown(value: string): string {
  return value.replace(/([\\`*_{}[\]()<>|#])/g, '\\$1').replace(/\r?\n/g, ' ');
}

function linkOrFallback(url: string | null, fallback: string): string {
  const safe = url ? safeExternalUrl(url) : null;
  return safe ? `<${safe}>` : fallback;
}

function codeSpan(value: string): string {
  return value.includes('`') ? `\`\` ${value} \`\`` : `\`${value}\``;
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function inventoryToMarkdown(items: InventoryItem[], exportedAt: Date): string {
  const lines = [
    '# MediaGrab media inventory',
    '',
    `Exported ${isoDate(exportedAt)} · ${items.length} ${items.length === 1 ? 'item' : 'items'}`,
    '',
    `> ${UNKNOWN_NOTICE}`,
  ];
  for (const item of items) {
    const license = item.license
      ? `${escapeMarkdown(item.license)}${item.licenseUrl && safeExternalUrl(item.licenseUrl) ? ` (${linkOrFallback(item.licenseUrl, '')})` : ''}`
      : 'Not stated';
    lines.push(
      '',
      `## ${escapeMarkdown(item.title)}`,
      '',
      `- **Source website:** ${item.website ? escapeMarkdown(item.siteName ? `${item.siteName} (${item.website})` : item.website) : 'Not available'}`,
      `- **Source page:** ${linkOrFallback(item.sourcePageUrl, 'Not available')}`,
      `- **Media URL:** ${linkOrFallback(item.mediaUrl, 'Not available')}`,
      `- **Creator:** ${item.creator ? escapeMarkdown(item.creator) : 'Not stated'}`,
      `- **License:** ${license}`,
      `- **Download date:** ${isoDate(new Date(item.downloadedAt))}`,
      `- **Local filename:** ${codeSpan(item.localFilename)}`,
    );
    if (item.project) lines.push(`- **Project:** ${escapeMarkdown(item.project)}`);
    if (item.tags.length > 0) lines.push(`- **Tags:** ${escapeMarkdown(item.tags.join(', '))}`);
    if (item.notes) lines.push(`- **Notes:** ${escapeMarkdown(item.notes)}`);
  }
  return `${lines.join('\n')}\n`;
}
