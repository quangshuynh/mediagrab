import { describe, expect, it } from 'vitest';
import type { LibraryEntry, TabStateResponse } from '../api';
import { currentFirst, mediaInScope } from './scope';
import type { MediaRecord } from './types';

const record = (id: string, pageUrl: string, overrides: Partial<LibraryEntry> = {}) =>
  ({
    id,
    tabId: Number(id.split('-')[0]),
    pageUrl,
    category: 'video',
    siteName: null,
    earlier: false,
    incognito: false,
    ...overrides,
  }) as LibraryEntry;
const LESSON = 'https://www.school.test/lesson/2';
const current = record('1-a', LESSON);
const state = (overrides: Partial<TabStateResponse> = {}) =>
  ({
    tabId: 1,
    pageUrl: LESSON,
    incognito: false,
    records: [current],
    ...overrides,
  }) as TabStateResponse;
const ids = (records: MediaRecord[]) => records.map(({ id }) => id);

describe('mediaInScope', () => {
  const library = [
    current,
    // The library is told less often: this has left the page since.
    record('1-gone', LESSON),
    record('1-b', 'https://school.test/lesson/1', { earlier: true }),
    record('2-c', 'https://school.test/about'),
    record('3-d', 'https://films.test/'),
    record('4-e', LESSON, { incognito: true }),
  ];

  it('covers the page in front, its site, or all pages', () => {
    expect(ids(mediaInScope('page', state(), library))).toEqual(['1-a']);
    expect(ids(mediaInScope('site', state(), library))).toEqual(['1-a', '1-b', '2-c']);
    expect(ids(mediaInScope('all', state(), library))).toEqual(['1-a', '1-b', '2-c', '3-d']);
  });

  it('keeps private windows and the others apart', () => {
    const here = state({ tabId: 5, incognito: true, records: [] });
    expect(ids(mediaInScope('all', here, library))).toEqual(['4-e']);
  });

  it('lists something once that was on an earlier page and is on this one again', () => {
    const again = record('1-a', 'https://school.test/lesson/1', { earlier: true });
    expect(ids(mediaInScope('all', state(), [again]))).toEqual(['1-a']);
  });

  it('knows no site for a page whose address it cannot see', () => {
    const hidden = state({ pageUrl: null, records: [] });
    expect(ids(mediaInScope('site', hidden, [record('2-x', 'about:blank')]))).toEqual([]);
  });
});

describe('currentFirst', () => {
  it('puts what is on the page before the rest, and keeps the order otherwise', () => {
    const entry = (id: string) => ({ primary: record(id, LESSON) });
    const sorted = currentFirst(
      ['2-c', '1-a', '3-d', '1-b'].map(entry),
      ({ tabId }) => tabId === 1,
    );
    expect(sorted.map(({ primary }) => primary.id)).toEqual(['1-a', '1-b', '2-c', '3-d']);
  });
});
