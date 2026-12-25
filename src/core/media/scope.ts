import type { LibraryEntry, TabStateResponse } from '../api';
import { siteDomain } from '../security/url';
import type { MediaRecord } from './types';

/** The pages a list covers: the one in front, all of its site, or every page MediaGrab knows. */
export type MediaScope = 'page' | 'site' | 'all';

/** Media on a list. What comes from the library knows whether its tab still shows the page. */
export type ListedMedia = MediaRecord & Partial<Pick<LibraryEntry, 'earlier'>>;

/** The media of a list in the popup. Private windows and the others never see each other's. */
export function mediaInScope(
  scope: MediaScope,
  tab: TabStateResponse,
  library: readonly LibraryEntry[],
): ListedMedia[] {
  if (scope === 'page') return tab.records;
  const site = tab.pageUrl ? siteDomain(tab.pageUrl) : null;
  const here = new Set(tab.records.map((record) => record.id));
  const pages = new Map<string, boolean>();
  const isCovered = (pageUrl: string) => {
    let covered = pages.get(pageUrl);
    if (covered == null) {
      covered = scope === 'all' || (site != null && siteDomain(pageUrl) === site);
      pages.set(pageUrl, covered);
    }
    return covered;
  };
  const others = library.filter(
    (entry) =>
      // News of the page in front arrives sooner than the library.
      (entry.earlier || entry.tabId !== tab.tabId) &&
      !here.has(entry.id) &&
      entry.incognito === tab.incognito &&
      isCovered(entry.pageUrl),
  );
  return [...tab.records, ...others];
}

/** Puts what the user is looking at before everything else, which keeps its order. */
export function currentFirst<A extends { primary: MediaRecord }>(
  assets: readonly A[],
  isCurrent: (record: A['primary']) => boolean,
): A[] {
  return [
    ...assets.filter(({ primary }) => isCurrent(primary)),
    ...assets.filter(({ primary }) => !isCurrent(primary)),
  ];
}
