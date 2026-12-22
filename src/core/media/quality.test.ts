import { describe, expect, it } from 'vitest';
import { selectAudioRendition, selectVideoRendition } from './quality';
import type { StreamRendition } from './types';

function rendition(overrides: Partial<StreamRendition>): StreamRendition {
  return {
    id: overrides.id ?? 'r',
    type: 'video',
    label: '',
    uri: 'https://cdn.test/v.m3u8',
    width: null,
    height: null,
    bitrate: null,
    codecs: null,
    mime: null,
    language: null,
    hasMuxedAudio: true,
    audioGroupId: null,
    estimatedSize: null,
    isDefault: false,
    ...overrides,
  };
}

const ladder = [
  rendition({ id: '360', height: 360, bitrate: 800_000 }),
  rendition({ id: '1080', height: 1080, bitrate: 5_000_000 }),
  rendition({ id: '720', height: 720, bitrate: 2_800_000 }),
  rendition({ id: '720-hi', height: 720, bitrate: 3_500_000 }),
];

describe('selectVideoRendition', () => {
  it('picks the tallest, then highest-bitrate rendition for "highest"', () => {
    expect(selectVideoRendition(ladder, 'highest')?.id).toBe('1080');
  });

  it('picks the smallest rendition for "lowest"', () => {
    expect(selectVideoRendition(ladder, 'lowest')?.id).toBe('360');
  });

  it('picks the best rendition at or below the target height', () => {
    expect(selectVideoRendition(ladder, '720p')?.id).toBe('720-hi');
    expect(selectVideoRendition(ladder, '480p')?.id).toBe('360');
  });

  it('falls back to the closest rendition above the target when none is smaller', () => {
    expect(selectVideoRendition(ladder.slice(1), '480p')?.id).toBe('720-hi');
  });

  it('uses bitrate when heights are unknown', () => {
    const unknownHeights = [
      rendition({ id: 'low', bitrate: 100 }),
      rendition({ id: 'high', bitrate: 900 }),
    ];
    expect(selectVideoRendition(unknownHeights, 'highest')?.id).toBe('high');
    expect(selectVideoRendition(unknownHeights, '1080p')?.id).toBe('high');
  });

  it('returns null for an empty list', () => {
    expect(selectVideoRendition([], 'highest')).toBeNull();
  });
});

describe('selectAudioRendition', () => {
  const tracks = [
    rendition({
      id: 'en-aac',
      type: 'audio',
      language: 'en',
      codecs: 'mp4a.40.2',
      bitrate: 128_000,
      isDefault: true,
    }),
    rendition({ id: 'en-opus', type: 'audio', language: 'en', codecs: 'opus', bitrate: 160_000 }),
    rendition({
      id: 'fr-aac',
      type: 'audio',
      language: 'fr',
      codecs: 'mp4a.40.2',
      bitrate: 192_000,
    }),
  ];

  it('prefers the requested language, then the default track', () => {
    expect(selectAudioRendition(tracks, 'original', 'en-US')?.id).toBe('en-aac');
  });

  it('prefers the requested format within the language', () => {
    expect(selectAudioRendition(tracks, 'opus', 'en')?.id).toBe('en-opus');
  });

  it('uses the default track when the language is unavailable', () => {
    expect(selectAudioRendition(tracks, 'original', 'de')?.id).toBe('en-aac');
  });

  it('takes the track that belongs to the chosen video quality', () => {
    const track = (id: string, audioGroupId: string, language: string, isDefault = true) =>
      rendition({ id, type: 'audio', audioGroupId, language, isDefault });
    const grouped = [
      track('en-low', 'low', 'en'),
      track('en-high', 'high', 'en'),
      track('fr-high', 'high', 'fr', false),
    ];
    expect(selectAudioRendition(grouped, 'original', 'en', 'high')?.id).toBe('en-high');
    expect(selectAudioRendition(grouped, 'original', 'fr', 'high')?.id).toBe('fr-high');
    // Without a group, or with one that has no tracks, every track can be chosen.
    expect(selectAudioRendition(grouped, 'original', 'en')?.id).toBe('en-low');
    expect(selectAudioRendition(grouped, 'original', 'en', 'other')?.id).toBe('en-low');
  });

  it('returns null for an empty list', () => {
    expect(selectAudioRendition([], 'original', 'en')).toBeNull();
  });
});
