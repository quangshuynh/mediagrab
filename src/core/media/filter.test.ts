import { describe, expect, it } from 'vitest';
import {
  countByCategory,
  DEFAULT_FILTER,
  filterRecords,
  sortRecords,
  type FilterOptions,
} from './filter';
import type { MediaRecord } from './types';

let sequence = 0;
function record(overrides: Partial<MediaRecord>): MediaRecord {
  sequence += 1;
  return {
    id: `r${sequence}`,
    key: `k${sequence}`,
    tabId: 1,
    pageKey: 'p',
    pageUrl: 'https://site.test/',
    pageTitle: 'Site',
    frameUrl: null,
    url: `https://cdn.test/file-${sequence}.mp4`,
    category: 'video',
    mime: 'video/mp4',
    container: 'mp4',
    codecs: null,
    width: null,
    height: null,
    duration: null,
    size: null,
    sizeIsEstimate: false,
    bitrate: null,
    methods: ['dom'],
    domSources: [],
    detectedAt: sequence,
    lastSeenAt: sequence,
    capability: 'direct',
    unsupported: null,
    thumbnailUrl: null,
    title: null,
    filename: `file-${sequence}.mp4`,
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
    ...overrides,
  };
}

const filter = (overrides: Partial<FilterOptions> = {}): FilterOptions => ({
  ...DEFAULT_FILTER,
  ...overrides,
});

describe('filterRecords', () => {
  it('filters by category', () => {
    const video = record({ category: 'video' });
    const audio = record({ category: 'audio' });
    expect(filterRecords([video, audio], filter({ category: 'audio' }))).toEqual([audio]);
  });

  it('matches every search term against filename, title and URL', () => {
    const match = record({ filename: 'holiday-beach.mp4', title: 'Summer trip' });
    const other = record({ filename: 'holiday-city.mp4' });
    expect(filterRecords([match, other], filter({ query: 'HOLIDAY summer' }))).toEqual([match]);
  });

  it('hides likely ads, hidden items and thumbnails unless asked', () => {
    const ad = record({ likelyAd: true });
    const hidden = record({ hidden: true });
    const thumb = record({ category: 'image', thumbnailOf: 'https://cdn.test/big.jpg' });
    const normal = record({});
    expect(filterRecords([ad, hidden, thumb, normal], filter())).toEqual([normal]);
    expect(
      filterRecords([ad, hidden, thumb, normal], filter({ showAds: true, showHidden: true })),
    ).toEqual([ad, hidden, normal]);
  });

  it('applies minimum image dimensions only when dimensions are known', () => {
    const tiny = record({ category: 'image', width: 16, height: 16 });
    const unknown = record({ category: 'image' });
    const large = record({ category: 'image', width: 800, height: 600 });
    expect(
      filterRecords([tiny, unknown, large], filter({ minImageWidth: 100, minImageHeight: 100 })),
    ).toEqual([unknown, large]);
  });

  it('applies the minimum file size only when the size is known', () => {
    const small = record({ size: 500 });
    const unknown = record({});
    expect(filterRecords([small, unknown], filter({ minFileSize: 1000 }))).toEqual([unknown]);
  });

  it('excludes disabled categories', () => {
    const image = record({ category: 'image' });
    const video = record({ category: 'video' });
    expect(
      filterRecords(
        [image, video],
        filter({
          enabledCategories: {
            video: true,
            audio: true,
            image: false,
            subtitle: true,
            stream: true,
          },
        }),
      ),
    ).toEqual([video]);
  });
});

describe('countByCategory', () => {
  it('counts visible records per category plus a total', () => {
    const records = [
      record({ category: 'video' }),
      record({ category: 'video' }),
      record({ category: 'image' }),
      record({ category: 'audio', likelyAd: true }),
    ];
    expect(countByCategory(records, filter())).toEqual({
      all: 3,
      video: 2,
      audio: 0,
      image: 1,
      subtitle: 0,
      stream: 0,
    });
  });
});

describe('sortRecords', () => {
  it('sorts by size descending with unknown sizes last', () => {
    const a = record({ size: 10 });
    const b = record({ size: null });
    const c = record({ size: 30 });
    expect(sortRecords([a, b, c], 'size', 'desc').map((r) => r.size)).toEqual([30, 10, null]);
  });

  it('keeps unknown values last when sorting ascending too', () => {
    const a = record({ duration: 10 });
    const b = record({ duration: null });
    const c = record({ duration: 5 });
    expect(sortRecords([a, b, c], 'duration', 'asc').map((r) => r.duration)).toEqual([5, 10, null]);
  });

  it('sorts by pixel count for resolution', () => {
    const hd = record({ width: 1280, height: 720 });
    const fullHd = record({ width: 1920, height: 1080 });
    expect(sortRecords([hd, fullHd], 'resolution', 'desc')).toEqual([fullHd, hd]);
  });

  it('sorts by detection time', () => {
    const early = record({ detectedAt: 1 });
    const late = record({ detectedAt: 9 });
    expect(sortRecords([early, late], 'detected', 'desc')).toEqual([late, early]);
  });

  it('puts downloadable media before unsupported media in relevance order', () => {
    const unsupportedVideo = record({ capability: 'none', size: 9_000_000 });
    const audio = record({ category: 'audio', size: 10 });
    const stream = record({ category: 'stream', capability: 'stream' });
    expect(sortRecords([unsupportedVideo, audio, stream], 'relevance', 'desc')).toEqual([
      stream,
      audio,
      unsupportedVideo,
    ]);
  });

  it("puts a page's player, which says how to get its video, before images and subtitles", () => {
    const icon = record({ category: 'image', size: 900 });
    const subtitle = record({ category: 'subtitle' });
    const player = record({ capability: 'none', provider: 'youtube' });
    const unsupportedImage = record({ category: 'image', capability: 'none' });
    expect(sortRecords([unsupportedImage, icon, subtitle, player], 'relevance', 'desc')).toEqual([
      player,
      icon,
      subtitle,
      unsupportedImage,
    ]);
  });

  it("puts the short sounds of a page's interface after its player", () => {
    const click = record({ category: 'audio', size: 6000, scripted: true });
    const song = record({ category: 'audio', size: 4_000_000, scripted: true });
    const shown = record({ category: 'audio', size: 6000 });
    const player = record({ capability: 'none', provider: 'youtube' });
    const icon = record({ category: 'image', size: 900 });
    expect(sortRecords([icon, click, player, shown, song], 'relevance', 'desc')).toEqual([
      song,
      shown,
      player,
      click,
      icon,
    ]);
  });

  it('does not mutate the input array', () => {
    const input = [record({ size: 1 }), record({ size: 2 })];
    const copy = [...input];
    sortRecords(input, 'size', 'desc');
    expect(input).toEqual(copy);
  });
});
