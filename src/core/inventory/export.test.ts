import { describe, expect, it } from 'vitest';
import { inventoryToCsv, inventoryToJson, inventoryToMarkdown } from './export';
import type { InventoryItem } from './types';

const item: InventoryItem = {
  id: 'i1',
  downloadedAt: Date.UTC(2026, 10, 30, 12, 0, 0),
  title: 'Big Buck Bunny',
  mediaUrl: 'https://cdn.example.com/bbb.mp4',
  sourcePageUrl: 'https://example.com/films/bbb',
  website: 'example.com',
  siteName: 'Example Films',
  creator: 'Blender Foundation',
  license: 'CC BY 3.0',
  licenseUrl: 'https://creativecommons.org/licenses/by/3.0/',
  localFilename: 'MediaGrab/example.com/bbb.mp4',
  category: 'video',
  mime: 'video/mp4',
  width: 1920,
  height: 1080,
  duration: 596,
  size: 1048576,
  tags: ['b-roll', 'animation'],
  project: 'Launch',
  notes: 'Use the opening shot',
};

describe('inventoryToCsv', () => {
  it('writes a header row and one row per item with a UTF-8 BOM', () => {
    const csv = inventoryToCsv([item]);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    const lines = csv.slice(1).split('\r\n');
    expect(lines[0]).toBe(
      'Title,Website,Source page URL,Media URL,Creator,License,License URL,Download date,Local filename,Project,Tags,Notes,Category,MIME type,Resolution,Duration (s),Size (bytes)',
    );
    expect(lines[1]).toBe(
      'Big Buck Bunny,example.com,https://example.com/films/bbb,https://cdn.example.com/bbb.mp4,Blender Foundation,CC BY 3.0,https://creativecommons.org/licenses/by/3.0/,2026-11-30T12:00:00.000Z,MediaGrab/example.com/bbb.mp4,Launch,b-roll; animation,Use the opening shot,video,video/mp4,1920x1080,596,1048576',
    );
  });

  it('quotes fields containing commas, quotes or line breaks', () => {
    const csv = inventoryToCsv([{ ...item, title: 'Say "hi", world', notes: 'line1\nline2' }]);
    expect(csv).toContain('"Say ""hi"", world"');
    expect(csv).toContain('"line1\nline2"');
  });

  it('neutralises spreadsheet formulas', () => {
    const csv = inventoryToCsv([{ ...item, title: '=HYPERLINK("http://evil.test")', notes: '+1' }]);
    expect(csv).toContain(`"'=HYPERLINK(""http://evil.test"")"`);
    expect(csv).toContain(",'+1,");
  });

  it('writes unknown values as empty cells', () => {
    const csv = inventoryToCsv([
      { ...item, creator: null, license: null, width: null, height: null },
    ]);
    expect(csv.split('\r\n')[1]).toContain('https://cdn.example.com/bbb.mp4,,,');
  });
});

describe('inventoryToJson', () => {
  it('produces parseable JSON with ISO dates', () => {
    const parsed = JSON.parse(inventoryToJson([item])) as {
      items: Array<{ downloadDate: string; title: string }>;
    };
    expect(parsed.items[0]).toMatchObject({
      title: 'Big Buck Bunny',
      downloadDate: '2026-11-30T12:00:00.000Z',
    });
  });
});

describe('inventoryToMarkdown', () => {
  it('writes an attribution block per item', () => {
    const markdown = inventoryToMarkdown([item], new Date(Date.UTC(2026, 10, 30)));
    expect(markdown).toContain('## Big Buck Bunny');
    expect(markdown).toContain('- **Creator:** Blender Foundation');
    expect(markdown).toContain('- **Source page:** <https://example.com/films/bbb>');
    expect(markdown).toContain('- **Local filename:** `MediaGrab/example.com/bbb.mp4`');
  });

  it('says "Not stated" for missing licence information instead of guessing', () => {
    const markdown = inventoryToMarkdown(
      [{ ...item, license: null, licenseUrl: null }],
      new Date(),
    );
    expect(markdown).toContain('- **License:** Not stated');
  });

  it('escapes Markdown control characters in page-provided text', () => {
    const markdown = inventoryToMarkdown(
      [{ ...item, title: '[click](javascript:alert(1))' }],
      new Date(),
    );
    expect(markdown).toContain('## \\[click\\]\\(javascript:alert\\(1\\)\\)');
  });

  it('does not render unsafe URLs as links', () => {
    const markdown = inventoryToMarkdown(
      [{ ...item, sourcePageUrl: 'javascript:alert(1)' }],
      new Date(),
    );
    expect(markdown).toContain('- **Source page:** Not available');
  });
});
