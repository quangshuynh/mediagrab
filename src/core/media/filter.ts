import type { Settings } from '../settings/settings';
import { isInterfaceSound } from './status';
import { MEDIA_CATEGORIES, type MediaCategory, type MediaRecord } from './types';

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

function isVisible(record: MediaRecord, options: FilterOptions, ignoreCategory: boolean): boolean {
  if (!options.enabledCategories[record.category]) return false;
  if (!ignoreCategory && options.category !== 'all' && record.category !== options.category) {
    return false;
  }
  if (record.hidden && !options.showHidden) return false;
  if (record.likelyAd && !options.showAds) return false;
  if (record.thumbnailOf && !options.showThumbnails) return false;
  if (record.category === 'image') {
    if (record.width != null && record.width < options.minImageWidth) return false;
    if (record.height != null && record.height < options.minImageHeight) return false;
  }
  if (record.size != null && !record.sizeIsEstimate && record.size < options.minFileSize) {
    return false;
  }
  return matchesQuery(record, options.query);
}

function matchesQuery(record: MediaRecord, query: string): boolean {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return true;
  const haystack = [
    record.filename,
    record.title ?? '',
    record.url.startsWith('data:') ? '' : record.url,
    record.mime ?? '',
    record.container ?? '',
    record.pageTitle,
  ]
    .join('\n')
    .toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

export function filterRecords(records: MediaRecord[], options: FilterOptions): MediaRecord[] {
  return records.filter((record) => isVisible(record, options, false));
}

export function countByCategory(
  records: MediaRecord[],
  options: FilterOptions,
): Record<CategoryFilter, number> {
  const counts: Record<CategoryFilter, number> = {
    all: 0,
    video: 0,
    audio: 0,
    image: 0,
    subtitle: 0,
    stream: 0,
  };
  for (const record of records) {
    if (!isVisible(record, options, true)) continue;
    counts[record.category] += 1;
    counts.all += 1;
  }
  return counts;
}

const CATEGORY_RANK: Record<MediaCategory, number> = Object.fromEntries(
  (['stream', 'video', 'audio', 'image', 'subtitle'] as const).map((category, index) => [
    category,
    index,
  ]),
) as Record<MediaCategory, number>;

type SortValue = number | string | null;

function sortValue(record: MediaRecord, key: Exclude<SortKey, 'relevance'>): SortValue {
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
      return record.duration;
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

function tieBreak(a: MediaRecord, b: MediaRecord): number {
  return a.detectedAt - b.detectedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * Streams, videos and sounds that can be saved, then those that cannot, which
 * say why and where else to look, then the sounds of the page's interface,
 * then pictures and subtitles.
 */
function relevanceGroup(record: MediaRecord): number {
  const unavailable = record.capability === 'none';
  if (record.category === 'image' || record.category === 'subtitle') return unavailable ? 4 : 3;
  if (isInterfaceSound(record)) return 2;
  return unavailable ? 1 : 0;
}

function compareRelevance(a: MediaRecord, b: MediaRecord): number {
  const group = relevanceGroup(a) - relevanceGroup(b);
  if (group !== 0) return group;
  const category = CATEGORY_RANK[a.category] - CATEGORY_RANK[b.category];
  if (category !== 0) return category;
  return compareValues(a.size, b.size, 'desc');
}

/** Returns a sorted copy. Unknown values always sort last. */
export function sortRecords(
  records: MediaRecord[],
  key: SortKey,
  direction: SortDirection,
): MediaRecord[] {
  return [...records].sort((a, b) => {
    const primary =
      key === 'relevance'
        ? compareRelevance(a, b)
        : compareValues(sortValue(a, key), sortValue(b, key), direction);
    return primary !== 0 ? primary : tieBreak(a, b);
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
