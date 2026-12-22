import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, migrateSettings } from '../settings/settings';
import type { MediaRecord } from '../media/types';
import {
  buildDownloadPath,
  historyEntryFromJob,
  inventoryItemFromJob,
  mediaInfoFromRecord,
  savedPath,
} from './history';
import { createJob, transition } from './state';

const record: MediaRecord = {
  id: '1-abc',
  key: 'https://cdn.example.com/films/bbb_sunflower.mp4',
  tabId: 1,
  pageKey: 'doc',
  pageUrl: 'https://www.example.com/watch?v=1&token=secret',
  pageTitle: 'Watch Big Buck Bunny',
  frameUrl: null,
  url: 'https://cdn.example.com/films/bbb_sunflower.mp4?Signature=abc123',
  category: 'video',
  mime: 'video/mp4',
  container: 'mp4',
  codecs: null,
  width: 1920,
  height: 1080,
  duration: 596,
  size: 1000,
  sizeIsEstimate: false,
  bitrate: null,
  methods: ['dom'],
  domSources: ['video'],
  detectedAt: 1,
  lastSeenAt: 1,
  capability: 'direct',
  unsupported: null,
  thumbnailUrl: null,
  title: 'Big Buck Bunny',
  filename: 'bbb_sunflower.mp4',
  variants: [],
  likelyAd: false,
  thumbnailOf: null,
  subtitle: null,
  stream: null,
  live: null,
  hidden: false,
  confidence: 1,
  provider: null,
  player: null,
};

const meta = {
  siteName: 'Example Films',
  author: 'Blender Foundation',
  publisher: null,
  license: 'CC BY 3.0',
  licenseUrl: 'https://creativecommons.org/licenses/by/3.0/',
};

describe('buildDownloadPath', () => {
  it('applies the subdirectory and filename template', () => {
    const settings = migrateSettings({
      downloads: {
        subdirectory: 'MediaGrab',
        filenameTemplate: '{project}/{domain}/{title}_{resolution}.{extension}',
      },
      creator: { project: 'Launch' },
    });
    expect(buildDownloadPath(record, settings, { now: new Date(2026, 0, 2) })).toBe(
      'MediaGrab/Launch/example.com/Big Buck Bunny_1920x1080.mp4',
    );
  });

  it('does not repeat the extension when the title is a file name', () => {
    // A link whose text is the file's name, or a page that is the file itself.
    const named = (title: string, extension?: string) =>
      buildDownloadPath({ ...record, title }, DEFAULT_SETTINGS, {
        now: new Date(0),
        ...(extension ? { extension } : {}),
      });
    expect(named('Lesson 1.mp4')).toBe('MediaGrab/example.com/Lesson 1.mp4');
    expect(named('Lesson 1.MP4')).toBe('MediaGrab/example.com/Lesson 1.mp4');
    expect(named('Lesson 1.m3u8', 'mp4')).toBe('MediaGrab/example.com/Lesson 1.mp4');
    // Only extensions of media files: the rest is part of the title.
    expect(named('Learn Node.js')).toBe('MediaGrab/example.com/Learn Node.js.mp4');
    expect(named('.mp4')).toBe('MediaGrab/example.com/mp4.mp4');
  });

  it('works without a subdirectory', () => {
    const settings = migrateSettings({
      downloads: { subdirectory: '', filenameTemplate: '{name}' },
    });
    expect(buildDownloadPath(record, settings, { now: new Date() })).toBe('bbb_sunflower.mp4');
  });

  it('uses the extension of a chosen output format', () => {
    const settings = migrateSettings({
      downloads: { subdirectory: '', filenameTemplate: '{title}' },
    });
    expect(
      buildDownloadPath(
        { ...record, category: 'stream', container: 'm3u8', filename: 'master.m3u8' },
        settings,
        {
          now: new Date(),
          extension: 'ts',
          quality: '720p',
        },
      ),
    ).toBe('Big Buck Bunny.ts');
  });
});

describe('history and inventory mapping', () => {
  const job = (() => {
    let current = createJob({
      id: 'job-1',
      kind: 'direct',
      url: record.url,
      filename: 'MediaGrab/example.com/Big Buck Bunny.mp4',
      saveAs: false,
      maxAttempts: 3,
      media: mediaInfoFromRecord(record, meta, null),
      incognito: false,
      now: 1000,
    });
    current = transition(current, { type: 'start' }, 1100);
    current = transition(current, { type: 'started', browserDownloadId: 5 }, 1200);
    return transition(
      current,
      {
        type: 'complete',
        finalPath: 'C:\\Users\\me\\Downloads\\MediaGrab\\example.com\\Big Buck Bunny.mp4',
        totalBytes: 1000,
      },
      2000,
    );
  })();

  it('creates a history entry with redacted URLs', () => {
    const entry = historyEntryFromJob(job);
    expect(entry).toMatchObject({
      id: 'job-1',
      state: 'completed',
      title: 'Big Buck Bunny',
      url: 'https://cdn.example.com/films/bbb_sunflower.mp4?Signature=REDACTED',
      pageUrl: 'https://www.example.com/watch?v=1&token=REDACTED',
      siteDomain: 'example.com',
      size: 1000,
      finishedAt: 2000,
    });
  });

  it('creates an inventory item with explicit attribution only', () => {
    const item = inventoryItemFromJob(job, DEFAULT_SETTINGS);
    expect(item).toMatchObject({
      title: 'Big Buck Bunny',
      website: 'example.com',
      siteName: 'Example Films',
      creator: 'Blender Foundation',
      license: 'CC BY 3.0',
      localFilename: 'MediaGrab/example.com/Big Buck Bunny.mp4',
      mediaUrl: 'https://cdn.example.com/films/bbb_sunflower.mp4?Signature=REDACTED',
      downloadedAt: 2000,
      notes: '',
    });
  });

  it('never keeps the absolute local path, which names the user account', () => {
    const stored = JSON.stringify([
      historyEntryFromJob(job),
      inventoryItemFromJob(job, DEFAULT_SETTINGS),
    ]);
    expect(stored).not.toContain('Users');
    expect(historyEntryFromJob(job).savedPath).toBe('MediaGrab/example.com/Big Buck Bunny.mp4');
  });

  it('leaves creator and licence empty when the page did not state them', () => {
    const anonymous = { ...job, media: mediaInfoFromRecord(record, null, null) };
    expect(inventoryItemFromJob(anonymous, DEFAULT_SETTINGS)).toMatchObject({
      creator: null,
      license: null,
      licenseUrl: null,
    });
  });
});

describe('savedPath', () => {
  const requested = { filename: 'MediaGrab/example.com/clip.mp4', saveAs: false };

  it('shows the requested path until the browser reports where it saved the file', () => {
    expect(savedPath({ ...requested, finalPath: null })).toBe('MediaGrab/example.com/clip.mp4');
  });

  it('keeps the requested folders and the name the browser chose', () => {
    expect(
      savedPath({
        ...requested,
        finalPath: 'C:\\Users\\me\\Downloads\\MediaGrab\\example.com\\clip (1).mp4',
      }),
    ).toBe('MediaGrab/example.com/clip (1).mp4');
    expect(
      savedPath({ ...requested, finalPath: '/home/me/Downloads/MediaGrab/example.com/clip.mp4' }),
    ).toBe('MediaGrab/example.com/clip.mp4');
  });

  it('shows only the file name when the user picked the folder', () => {
    expect(
      savedPath({ ...requested, saveAs: true, finalPath: 'D:\\Projects\\Launch\\clip.mp4' }),
    ).toBe('clip.mp4');
  });

  it('shows only the file name when the file landed outside the requested folders', () => {
    expect(savedPath({ ...requested, finalPath: '/home/me/Downloads/Sorted/clip.mp4' })).toBe(
      'clip.mp4',
    );
  });
});
