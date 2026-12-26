import type { Settings } from '../settings/settings';
import { isUnavailable } from '../streaming/failure';
import { assetOf, durationOf, membersOf, type Asset, type AssetList } from './assets';
import { isInterfaceSound, isPreviewClip, isScriptTrack } from './status';
import { LOADED_SOURCES, MEDIA_CATEGORIES, type MediaCategory, type MediaRecord } from './types';

export type CategoryFilter = 'all' | MediaCategory;
export type SortKey =
  'relevance' | 'detected' | 'name' | 'size' | 'resolution' | 'duration' | 'type';
export type SortDirection = 'asc' | 'desc';

export interface FilterOptions {
  category: CategoryFilter;
  query: string;
  showHidden: boolean;
  showAds: boolean;
  showThumbnails: boolean;
  enabledCategories: Record<MediaCategory, boolean>;
  minImageWidth: number;
  minImageHeight: number;
  /** Bytes. Applied only when the size is known exactly. */
  minFileSize: number;
}

export const DEFAULT_FILTER: FilterOptions = {
  category: 'all',
  query: '',
  showHidden: false,
  showAds: false,
  showThumbnails: false,
  enabledCategories: { video: true, audio: true, image: true, subtitle: true, stream: true },
  minImageWidth: 0,
  minImageHeight: 0,
  minFileSize: 0,
};

/** Whether a record is listed at all, its category aside. */
function isListed(record: MediaRecord, options: FilterOptions): boolean {
  if (record.hidden && !options.showHidden) return false;
  if (record.likelyAd && !options.showAds) return false;
  if ((record.thumbnailOf || isScriptTrack(record)) && !options.showThumbnails) return false;
  if (record.category === 'image') {
    if (record.width != null && record.width < options.minImageWidth) return false;
    if (record.height != null && record.height < options.minImageHeight) return false;
  }
  return record.size == null || record.sizeIsEstimate || record.size >= options.minFileSize;
}

/** Whether each word of a search is found in one of the records. */
function matchesQuery(records: MediaRecord[], query: string): boolean {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return true;
  const haystack = records
    .flatMap((record) => [
      record.filename,
      record.title ?? '',
      record.url.startsWith('data:') ? '' : record.url,
      record.mime ?? '',
      record.container ?? '',
      record.pageTitle,
    ])
    .join('\n')
    .toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

/**
 * What an entry shows under a category: all of it when the category is that of
 * the media or of its player, otherwise what lies beneath it of that category.
 */
function under<R extends MediaRecord>(
  asset: Asset<R>,
  category: CategoryFilter,
  options: FilterOptions,
): Asset<R>[] {
  const { primary } = asset;
  if (!isListed(primary, options)) return [];
  const isEnabled = (record: R) => options.enabledCategories[record.category];
  const keep = (record: R) => isEnabled(record) && isListed(record, options);
  const isAskedFor = (record: R | null) =>
    record != null && (category === 'all' || record.category === category);
  const [, ...beneath] = membersOf(asset);
  const single = () =>
    beneath.filter((record) => !record.partOf && keep(record) && isAskedFor(record)).map(assetOf);
  if (!isEnabled(primary)) return single();
  const video = asset.player && isEnabled(asset.player) ? asset.player : null;
  if (!isAskedFor(primary) && !isAskedFor(video)) return single();
  return [
    {
      // The player stays in any case: it is nothing to list, but tells which video this is.
      ...asset,
      alternatives: asset.alternatives.filter(keep),
      subtitles: asset.subtitles.filter(keep),
      cover: asset.cover && keep(asset.cover) ? asset.cover : null,
      parts: asset.parts.filter(keep),
    },
  ];
}

/** The entries to list, and the playlists of unknown streams. */
export function filterAssets<R extends MediaRecord>(
  list: AssetList<R>,
  options: FilterOptions,
): AssetList<R> {
  const { category, query, enabledCategories } = options;
  const streams = enabledCategories.stream && (category === 'all' || category === 'stream');
  return {
    assets: list.assets
      .flatMap((asset) => under(asset, category, options))
      .filter((asset) => matchesQuery(membersOf(asset), query)),
    unassigned: streams
      ? list.unassigned.filter(
          (record) => isListed(record, options) && matchesQuery([record], query),
        )
      : [],
  };
}

/** How many entries the user has hidden, or single files beneath entries that are still listed. */
export function countHidden({ assets }: AssetList): number {
  return assets.reduce((count, { primary, alternatives, subtitles, cover }) => {
    const beneath = [...alternatives, ...subtitles, ...(cover ? [cover] : [])];
    return count + (primary.hidden ? 1 : beneath.filter((record) => record.hidden).length);
  }, 0);
}

/** How many entries each category would list. One may count in several, such as a video with subtitles. */
export function countAssets(
  list: AssetList,
  options: FilterOptions,
): Record<CategoryFilter, number> {
  const count = (category: CategoryFilter) =>
    filterAssets(list, { ...options, category }).assets.length;
  return {
    all: count('all'),
    video: count('video'),
    audio: count('audio'),
    image: count('image'),
    subtitle: count('subtitle'),
    stream: count('stream'),
  };
}

const CATEGORY_RANK: Record<MediaCategory, number> = Object.fromEntries(
  (['stream', 'video', 'audio', 'image', 'subtitle'] as const).map((category, index) => [
    category,
    index,
  ]),
) as Record<MediaCategory, number>;

type SortValue = number | string | null;

function sortValue(asset: Asset, key: Exclude<SortKey, 'relevance'>): SortValue {
  const record = asset.primary;
  switch (key) {
    case 'detected':
      return record.detectedAt;
    case 'name':
      return (record.title ?? record.filename).toLowerCase();
    case 'size':
      return record.size;
    case 'resolution':
      if (record.width != null && record.height != null) return record.width * record.height;
      return null;
    case 'duration':
      return durationOf(asset);
    case 'type':
      return `${record.category}/${record.container ?? ''}`;
  }
}

function compareValues(a: SortValue, b: SortValue, direction: SortDirection): number {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  const result = a < b ? -1 : a > b ? 1 : 0;
  return direction === 'asc' ? result : -result;
}

/**
 * Streams, videos and sounds that can be saved, then those that cannot, which
 * say why and where else to look, then previews and the sounds of the page's
 * interface, then pictures and subtitles. Among these, what the page plays now
 * comes first (see `isOnShow`).
 */
function relevanceGroup(record: MediaRecord): number {
  const unavailable = record.capability === 'none' || isUnavailable(record.stream);
  if (record.category === 'image' || record.category === 'subtitle') return unavailable ? 4 : 3;
  if (isInterfaceSound(record) || isPreviewClip(record)) return 2;
  return unavailable ? 1 : 0;
}

/** Whether the page plays it now, or may do so, rather than earlier or behind a link. */
function isOnShow({ primary, alternatives, player }: Asset): boolean {
  if (primary.domSources.some((source) => LOADED_SOURCES.has(source))) return true;
  const streams = [primary, ...alternatives].filter(({ stream }) => stream != null);
  return (
    streams.length > 0 && (player != null || streams.some(({ shownBy }) => shownBy?.by === null))
  );
}

function compareRelevance(one: Asset, other: Asset): number {
  const [a, b] = [one.primary, other.primary];
  const group = relevanceGroup(a) - relevanceGroup(b);
  if (group !== 0) return group;
  const onShow = Number(isOnShow(other)) - Number(isOnShow(one));
  if (onShow !== 0) return onShow;
  const category = CATEGORY_RANK[a.category] - CATEGORY_RANK[b.category];
  if (category !== 0) return category;
  return (
    compareValues(a.size, b.size, 'desc') ||
    compareValues(durationOf(one), durationOf(other), 'desc') ||
    compareValues(sortValue(one, 'resolution'), sortValue(other, 'resolution'), 'desc')
  );
}

/**
 * Returns a sorted copy. Unknown values always sort last. What is equal keeps
 * its order: the one in which it was found, which is that of the page.
 */
export function sortAssets<R extends MediaRecord>(
  assets: Asset<R>[],
  key: SortKey,
  direction: SortDirection,
): Asset<R>[] {
  return [...assets].sort((one, other) => {
    const [a, b] = [one.primary, other.primary];
    const primary =
      key === 'relevance'
        ? compareRelevance(one, other)
        : compareValues(sortValue(one, key), sortValue(other, key), direction);
    return primary || a.detectedAt - b.detectedAt;
  });
}

export function isMediaCategory(value: string): value is MediaCategory {
  return (MEDIA_CATEGORIES as readonly string[]).includes(value);
}

/** Visibility filter derived from the user's detection settings. */
export function filterOptionsFromSettings(
  settings: Settings,
  overrides: Partial<FilterOptions> = {},
): FilterOptions {
  return {
    ...DEFAULT_FILTER,
    enabledCategories: settings.detection.categories,
    minImageWidth: settings.detection.minImageWidth,
    minImageHeight: settings.detection.minImageHeight,
    minFileSize: settings.detection.minFileSizeKb * 1024,
    showAds: settings.detection.showLikelyAds,
    ...overrides,
  };
}
