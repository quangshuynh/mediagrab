import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { createJob, transition } from '../core/download/state';
import type { StreamJobInfo } from '../core/download/types';
import type { MediaRecord } from '../core/media/types';
import { describeStart, jobPercent, JobStatus, thumbnailOf } from './media';

const queued = createJob({
  id: 'job-1',
  kind: 'direct',
  url: 'https://cdn.example.com/clip.mp4',
  filename: 'MediaGrab/example.com/clip.mp4',
  saveAs: false,
  maxAttempts: 3,
  media: null,
  incognito: false,
  now: 0,
});

describe('JobStatus', () => {
  it('shows a download waiting in the queue as an empty, still bar', () => {
    const html = renderToStaticMarkup(<JobStatus job={queued} />);
    expect(html).toContain('Waiting in queue');
    expect(html).toContain('aria-valuenow="0"');
    expect(html).not.toContain('animate-pulse');
  });

  it('animates the bar while the browser is starting the download', () => {
    const starting = transition(queued, { type: 'start' }, 10);
    const html = renderToStaticMarkup(<JobStatus job={starting} />);
    expect(html).toContain('Starting');
    expect(html).not.toContain('aria-valuenow');
    expect(html).toContain('animate-pulse');
  });

  it('offers what helps: access where that is missing, else another try', () => {
    const buttons = (missingAccess?: string) => {
      const failed = { type: 'fail' as const, error: 'It broke.', retryable: false };
      const job = transition(queued, { ...failed, ...(missingAccess ? { missingAccess } : {}) }, 9);
      const html = renderToStaticMarkup(<JobStatus job={job} />);
      expect(html).toContain('It broke.');
      return [...html.matchAll(/<button.*?>(?:<svg.*?<\/svg>)?(.*?)<\/button>/g)].map(
        ([, label]) => label,
      );
    };
    expect(buttons()).toEqual(['Retry']);
    expect(buttons('https://pieces.test')).toEqual(['Allow access']);
  });
});

const MB = 1024 * 1024;

describe('thumbnailOf', () => {
  const picture = (overrides: Partial<MediaRecord> = {}) =>
    ({
      category: 'image',
      url: 'https://cdn.example.com/photo.jpg',
      thumbnailUrl: null,
      size: null,
      variants: [],
      ...overrides,
    }) as unknown as MediaRecord;
  const sizes = (...labels: string[]) =>
    labels.map((label) => ({
      label,
      width: label.endsWith('w') ? Number.parseInt(label, 10) : null,
      url: `https://cdn.example.com/photo-${label}.jpg`,
    })) as MediaRecord['variants'];

  it('shows a picture in the smallest of its sizes that will do', () => {
    expect(thumbnailOf(picture({ variants: sizes('3840w', '1920w', '320w', '64w') }))).toBe(
      'https://cdn.example.com/photo-320w.jpg',
    );
    expect(thumbnailOf(picture({ variants: sizes('3x', '1.5x', '1x') }))).toBe(
      'https://cdn.example.com/photo-1x.jpg',
    );
    // None is large enough, or only their formats are known.
    for (const variants of [sizes('64w', '32w'), sizes('AVIF', 'WEBP'), []]) {
      expect(thumbnailOf(picture({ variants }))).toBe('https://cdn.example.com/photo.jpg');
    }
  });

  it('does not load a very large file for it', () => {
    expect(thumbnailOf(picture({ size: 9 * MB }))).toBe('https://cdn.example.com/photo.jpg');
    expect(thumbnailOf(picture({ size: 95 * MB }))).toBeNull();
    expect(thumbnailOf(picture({ size: 95 * MB, variants: sizes('3840w', '320w') }))).toBe(
      'https://cdn.example.com/photo-320w.jpg',
    );
  });

  it('shows the cover of a video, and nothing for one without', () => {
    const cover = 'https://cdn.example.com/cover.jpg';
    expect(thumbnailOf(picture({ category: 'video', thumbnailUrl: cover }))).toBe(cover);
    expect(thumbnailOf(picture({ category: 'video' }))).toBeNull();
    expect(thumbnailOf(picture({ url: 'blob:https://example.com/1' }))).toBeNull();
  });
});

describe('progress of a stream', () => {
  const downloading = transition(
    transition(queued, { type: 'start' }, 10),
    { type: 'started' },
    20,
  );
  const streaming = (
    stream: Partial<StreamJobInfo>,
    [bytesReceived, totalBytes]: [number, number | null],
  ) => ({
    ...downloading,
    kind: 'stream' as const,
    bytesReceived,
    totalBytes,
    stream: {
      protocol: 'dash' as const,
      manifestUrl: 'https://cdn.example.com/manifest.mpd',
      videoUri: 'v',
      audioUri: 'a',
      subtitleUri: null,
      videoId: 'v',
      audioId: 'a',
      subtitleId: null,
      segmentsDone: 0,
      segmentsTotal: 2,
      phase: 'fetching' as const,
      outputs: [],
      ...stream,
    },
  });

  it('follows the bytes when a track is one large file', () => {
    const job = streaming({ segmentsDone: 0, segmentsTotal: 2 }, [30 * MB, 100 * MB]);
    expect(jobPercent(job)).toBe(30);
    expect(renderToStaticMarkup(<JobStatus job={job} />)).toContain('30 MB of 100 MB');
  });

  it('counts segments when there are many, whose total size is only estimated', () => {
    const job = streaming({ segmentsDone: 50, segmentsTotal: 200 }, [30_000_000, 100_000_000]);
    expect(jobPercent(job)).toBe(25);
    expect(renderToStaticMarkup(<JobStatus job={job} />)).toContain('Segment 50 of 200');
  });

  it('counts segments while no size is known', () => {
    expect(jobPercent(streaming({ segmentsDone: 1, segmentsTotal: 4 }, [1000, null]))).toBe(25);
  });

  it('shows how far the MP4 file is, not that all segments are there', () => {
    const job = streaming(
      { segmentsDone: 200, segmentsTotal: 200, phase: 'converting' },
      [40_000_000, 100_000_000],
    );
    expect(jobPercent(job)).toBe(40);
  });

  it('shows no number while the browser copies the finished file', () => {
    const job = streaming(
      { segmentsDone: 2, segmentsTotal: 2, phase: 'saving' },
      [100_000_000, 90_000_000],
    );
    expect(jobPercent(job)).toBeNull();
    expect(renderToStaticMarkup(<JobStatus job={job} />)).toContain('Saving file');
  });
});

describe('describeStart', () => {
  const failed = (...messages: string[]) =>
    messages.map((message, index) => ({ mediaId: `item-${index}`, message }));

  it('counts what was added', () => {
    expect(describeStart({ jobs: [queued], alreadyQueued: [], errors: [] })).toBe(
      'Added 1 download to the queue.',
    );
  });

  it('tells what was in the queue before', () => {
    expect(describeStart({ jobs: [queued], alreadyQueued: ['a'], errors: [] })).toBe(
      'Added 1 download to the queue. 1 is in the queue already.',
    );
    expect(describeStart({ jobs: [], alreadyQueued: ['a', 'b'], errors: [] })).toBe(
      '2 are in the queue already.',
    );
  });

  it('says why the rest could not be downloaded', () => {
    expect(
      describeStart({
        jobs: [queued, queued],
        alreadyQueued: [],
        errors: failed('No access.', 'No access.'),
      }),
    ).toBe('Added 2 downloads to the queue. 2 could not be downloaded. No access.');
    const nothing = { jobs: [], alreadyQueued: [], errors: failed('No access.', 'It is live.') };
    expect(describeStart(nothing, 1)).toBe(
      'Added 0 downloads to the queue. 3 could not be downloaded. The first problem: No access.',
    );
  });
});
