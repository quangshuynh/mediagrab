import { describe, expect, it } from 'vitest';
import type { MediaRecord, StreamAnalysis, StreamRendition } from '../media/types';
import { applyStreamAnalysis, applyStreamFailure } from './apply';

const rendition = (overrides: Partial<StreamRendition>): StreamRendition => ({
  id: 'r',
  type: 'video',
  label: '720p',
  uri: 'https://cdn.test/720.m3u8',
  width: 1280,
  height: 720,
  bitrate: 2_000_000,
  codecs: 'avc1.64001f,mp4a.40.2',
  mime: null,
  language: null,
  hasMuxedAudio: true,
  audioGroupId: null,
  estimatedSize: 5_000_000,
  isDefault: false,
  ...overrides,
});

const analysis = (overrides: Partial<StreamAnalysis> = {}): StreamAnalysis => ({
  protocol: 'hls',
  live: false,
  encrypted: false,
  encryption: null,
  duration: 20,
  video: [
    rendition({ id: 'hi', label: '1080p', width: 1920, height: 1080, estimatedSize: 9_000_000 }),
    rendition({ id: 'lo' }),
  ],
  audio: [],
  subtitles: [],
  ...overrides,
});

const record = {
  id: '1-x',
  url: 'https://cdn.test/master.m3u8',
  category: 'stream',
  capability: 'stream',
  unsupported: null,
  width: null,
  height: null,
  duration: null,
  size: null,
  sizeIsEstimate: false,
  variants: [],
  stream: { protocol: 'hls', state: 'analyzing', error: null, analysis: null, observedSegments: 0 },
} as unknown as MediaRecord;

describe('applyStreamAnalysis', () => {
  it('marks a clear VOD stream ready and exposes its qualities', () => {
    const result = applyStreamAnalysis(record, analysis());
    expect(result).toMatchObject({
      capability: 'stream',
      unsupported: null,
      width: 1920,
      height: 1080,
      duration: 20,
      size: 9_000_000,
      sizeIsEstimate: true,
      stream: { state: 'ready', error: null },
    });
    expect(result.variants.map((variant) => variant.label)).toEqual(['1080p', '720p']);
  });

  it('refuses encrypted streams and names the encryption', () => {
    const result = applyStreamAnalysis(
      record,
      analysis({ encrypted: true, encryption: 'SAMPLE-AES' }),
    );
    expect(result.capability).toBe('none');
    expect(result.stream?.state).toBe('unsupported');
    expect(result.unsupported?.code).toBe('encrypted');
    expect(result.unsupported?.message).toContain('SAMPLE-AES');
  });

  it('refuses live streams', () => {
    expect(applyStreamAnalysis(record, analysis({ live: true })).unsupported?.code).toBe(
      'live-stream',
    );
  });

  it('refuses manifests without media', () => {
    expect(applyStreamAnalysis(record, analysis({ video: [], audio: [] })).unsupported?.code).toBe(
      'empty-stream',
    );
  });

  it('keeps the size unknown when no estimate is possible', () => {
    const result = applyStreamAnalysis(
      record,
      analysis({ video: [rendition({ estimatedSize: null })] }),
    );
    expect(result.size).toBeNull();
    expect(result.sizeIsEstimate).toBe(false);
  });
});

describe('applyStreamFailure', () => {
  it('records the failure without marking the stream unsupported', () => {
    const failure = {
      reason: 'refused',
      status: 403,
      origin: 'https://cdn.test',
      access: true,
      at: 1,
    } as const;
    const result = applyStreamFailure(record, failure, 'HTTP 403 while loading the manifest.');
    expect(result.stream).toMatchObject({ state: 'failed', failure });
    expect(result.stream?.error).toContain('cdn.test refused the request (HTTP 403)');
    expect(result.capability).toBe('stream');
  });
});
