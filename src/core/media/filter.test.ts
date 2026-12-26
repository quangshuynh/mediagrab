import { describe, expect, it } from 'vitest';
import { assetOf, groupAssets, type Asset } from './assets';
import {
  countAssets,
  countHidden,
  DEFAULT_FILTER,
  filterAssets,
  sortAssets,
  type FilterOptions,
  type SortDirection,
  type SortKey,
} from './filter';
import type { MediaRecord, StreamInfo } from './types';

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

const primaries = (assets: Asset[]) => assets.map((asset) => asset.primary);
/** Records that nothing ties together: lists of entries read like lists of records. */
const filterRecords = (records: MediaRecord[], options: FilterOptions) =>
  primaries(filterAssets(groupAssets(records), options).assets);
const countByCategory = (records: MediaRecord[], options: FilterOptions) =>
  countAssets(groupAssets(records), options);
const sortRecords = (records: MediaRecord[], key: SortKey, direction: SortDirection) =>
  primaries(sortAssets(records.map(assetOf), key, direction));

const streamInfo = (overrides: Partial<StreamInfo> = {}): StreamInfo => ({
  protocol: 'hls',
  state: 'pending',
  error: null,
  analysis: null,
  observedSegments: 0,
  ...overrides,
});
/** A lesson as the store ties it together: its stream, player, subtitles and a quality. */
function lesson(overrides: Partial<MediaRecord> = {}) {
  const player = record({ title: 'Lesson 1', playback: 'm1-1', capability: 'none' });
  const stream = record({
    category: 'stream',
    capability: 'stream',
    title: 'Lesson 1',
    stream: streamInfo(),
    shownBy: { players: [player.id], by: 'page', content: 'm1-1', named: true, ad: false },
    ...overrides,
  });
  const subtitles = record({ category: 'subtitle', filename: 'deutsch.vtt', playback: 'm1-1' });
  const quality = record({
    category: 'stream',
    capability: 'stream',
    stream: streamInfo(),
    partOf: { stream: stream.id },
  });
  return { player, stream, subtitles, quality, all: [player, stream, subtitles, quality] };
}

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

  it('leaves out tracks that the page made for its scripts, not for viewers', () => {
    const track = (kind: string | null, label: string | null, language: string | null = null) =>
      record({ category: 'subtitle', subtitle: { kind, label, language } });
    const pictures = [
      track('metadata', 'thumbnails'),
      track('metadata', 'Storyboard', 'en'),
      track('thumbnails', null),
      track('metadata', null),
    ];
    const text = [
      track('subtitles', 'English', 'en'),
      track('Captions', null),
      track('chapters', 'Chapters', 'en'),
      track(null, null),
      // Some players show the lines of such a track themselves.
      track('metadata', 'English'),
      track('metadata', null, 'de'),
      record({ category: 'subtitle', filename: 'talk.vtt' }),
    ];
    expect(filterRecords([...pictures, ...text], filter())).toEqual(text);
    expect(countByCategory(pictures, filter()).subtitle).toBe(0);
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

describe('filterAssets', () => {
  const ids = (records: MediaRecord[], options: FilterOptions) =>
    filterRecords(records, options).map((one) => one.id);

  it('finds an entry by anything beneath it', () => {
    const { stream, all } = lesson();
    const other = record({ title: 'Lesson 2' });
    expect(ids([...all, other], filter({ query: 'lesson deutsch' }))).toEqual([stream.id]);
  });

  it('lists what is beneath an entry when its own category is asked for', () => {
    const { stream, subtitles, all } = lesson();
    expect(ids(all, filter({ category: 'subtitle' }))).toEqual([subtitles.id]);
    expect(ids(all, filter({ category: 'stream' }))).toEqual([stream.id]);
    // The video that the page shows is the stream.
    expect(ids(all, filter({ category: 'video' }))).toEqual([stream.id]);
    expect(countByCategory(all, filter())).toMatchObject({
      all: 1,
      video: 1,
      stream: 1,
      subtitle: 1,
      audio: 0,
    });
  });

  it('hides an entry with everything beneath it', () => {
    const { all } = lesson({ hidden: true });
    expect(ids(all, filter())).toEqual([]);
    expect(ids(all, filter({ category: 'subtitle' }))).toEqual([]);
    expect(ids(all, filter({ showHidden: true }))).toHaveLength(1);
  });

  it('keeps the player and subtitles of a stream when streams are turned off', () => {
    const { player, subtitles, all } = lesson();
    const enabledCategories = { ...DEFAULT_FILTER.enabledCategories, stream: false };
    expect(ids(all, filter({ enabledCategories }))).toEqual([player.id, subtitles.id]);
  });

  it('still knows which player shows a stream when videos are turned off', () => {
    const { player, stream, all } = lesson();
    const enabledCategories = { ...DEFAULT_FILTER.enabledCategories, video: false };
    const options = filter({ enabledCategories });
    expect(filterAssets(groupAssets(all), options).assets).toMatchObject([
      { primary: { id: stream.id }, player: { id: player.id } },
    ]);
    expect(ids(all, filter({ enabledCategories, category: 'video' }))).toEqual([]);
  });

  it('leaves out subtitles beneath an entry when subtitles are turned off', () => {
    const { all } = lesson();
    const enabledCategories = { ...DEFAULT_FILTER.enabledCategories, subtitle: false };
    const [asset] = filterAssets(groupAssets(all), filter({ enabledCategories })).assets;
    expect(asset).toMatchObject({ subtitles: [], parts: [{}] });
  });

  it('filters the playlists that belong to no known stream like streams', () => {
    const loose = record({
      category: 'stream',
      stream: streamInfo(),
      partOf: { stream: null },
      url: 'https://cdn.test/9c1/rendition.m3u8',
    });
    const unassigned = (options: Partial<FilterOptions>) =>
      filterAssets(groupAssets([loose]), filter(options)).unassigned.length;
    expect(unassigned({})).toBe(1);
    expect(unassigned({ category: 'video' })).toBe(0);
    expect(unassigned({ query: 'rendition' })).toBe(1);
    expect(unassigned({ query: 'lesson' })).toBe(0);
    // They are no entries of their own.
    expect(countByCategory([loose], filter()).all).toBe(0);
  });
});

describe('countHidden', () => {
  it('counts an entry once, and what is hidden beneath one that is shown', () => {
    const { subtitles, all } = lesson();
    expect(countHidden(groupAssets(all))).toBe(0);
    const hiding = (isHidden: (one: MediaRecord) => boolean) =>
      countHidden(groupAssets(all.map((one) => ({ ...one, hidden: isHidden(one) }))));
    expect(hiding(() => true)).toBe(1);
    expect(hiding((one) => one === subtitles)).toBe(1);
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

  it('sorts by the length that an entry shows, which only its player may know', () => {
    const { player, all } = lesson();
    const clip = record({ duration: 20 });
    const records = [
      clip,
      ...all.map((one) => (one === player ? { ...one, duration: 3600 } : one)),
    ];
    const sorted = sortAssets(groupAssets(records).assets, 'duration', 'desc');
    expect(primaries(sorted).map((one) => one.title ?? one.filename)).toEqual([
      'Lesson 1',
      clip.filename,
    ]);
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
    const click = record({ category: 'audio', size: 6000, methods: ['network'] });
    const song = record({ category: 'audio', size: 4_000_000, methods: ['network'] });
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

  it('puts larger pictures first when the sizes of the files are not known', () => {
    const picture = (width: number | null, height = width) =>
      record({ category: 'image', width, height });
    const [icon, unknown, photo, small] = [
      picture(24),
      picture(null),
      picture(1280, 720),
      picture(320, 180),
    ] as const;
    const known = record({ category: 'image', size: 900 });
    expect(sortRecords([icon, unknown, photo, small, known], 'relevance', 'desc')).toEqual([
      known,
      photo,
      small,
      icon,
      unknown,
    ]);
  });

  it('keeps the order of the page when nothing else decides', () => {
    const names = ['now.ogg', 'version-3.ogg', 'version-2.ogg', 'version-1.ogg', 'cover.ogg'];
    // Their ids, which are made from their addresses, say nothing.
    const files = names.map((filename, index) =>
      record({ id: `r${9 - index}`, category: 'audio', filename, detectedAt: 5 }),
    );
    for (const key of ['relevance', 'size', 'detected'] as const) {
      expect(sortRecords(files, key, 'desc').map((one) => one.filename)).toEqual(names);
    }
  });

  it('puts what the page plays now before what it played earlier or only links to', () => {
    const stream = (duration: number, shownBy: MediaRecord['shownBy'] = null) =>
      record({
        category: 'stream',
        capability: 'stream',
        duration,
        stream: streamInfo(),
        shownBy,
      });
    const link = { content: 'm2-1', named: false, ad: false };
    const player = record({ capability: 'none', playback: 'm2-1', unsupported: null });
    const now = stream(25, { ...link, players: [player.id], by: 'page' });
    const either = stream(20, {
      players: [player.id, 'other'],
      by: null,
      content: null,
      named: false,
      ad: false,
    });
    const before = stream(900, { ...link, players: [player.id], by: 'page', content: 'm2-0' });
    const unknown = stream(600);
    const file = record({ domSources: ['video'], size: 900 });
    const linked = record({ domSources: ['link'], size: 9_000_000 });
    // The page still names it for a player that has gone on.
    const named = record({ domSources: ['source'], size: 800, playback: 'm2-0' });
    const all = [linked, named, file, unknown, before, either, now, player];
    const sorted = sortAssets(groupAssets(all).assets, 'relevance', 'desc');
    expect(primaries(sorted)).toEqual([now, either, file, before, unknown, linked, named]);
  });

  it('puts streams that cannot be had after those that can, and previews after both', () => {
    const stream = (overrides: Partial<MediaRecord>, info: Partial<StreamInfo> = {}) =>
      record({
        category: 'stream',
        capability: 'stream',
        stream: streamInfo(info),
        ...overrides,
      });
    const failure = { status: 403, origin: null, access: true, at: 1 };
    const refused = stream({}, { state: 'failed', failure: { ...failure, reason: 'refused' } });
    // The user can do something about this one.
    const waiting = stream({}, { state: 'failed', failure: { ...failure, reason: 'permission' } });
    const preview = stream({ preview: true, duration: 5 });
    const [short, long] = [stream({ duration: 60 }), stream({ duration: 900 })];
    const sorted = sortRecords([refused, preview, short, waiting, long], 'relevance', 'desc');
    expect(sorted).toEqual([long, short, waiting, refused, preview]);
  });

  it('does not mutate the input array', () => {
    const input = [record({ size: 1 }), record({ size: 2 })];
    const copy = [...input];
    sortRecords(input, 'size', 'desc');
    expect(input).toEqual(copy);
  });
});
