// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assetOf, type Asset } from '../core/media/assets';
import type { MediaRecord, PlayerLink } from '../core/media/types';
import { DEFAULT_SETTINGS } from '../core/settings/settings';
import {
  AssetExtras,
  extrasOf,
  playerNote,
  shownRecord,
  UnassignedPlaylists,
  useRowLimit,
} from './assets';

let sequence = 0;
function record(overrides: Partial<MediaRecord> = {}): MediaRecord {
  sequence += 1;
  return {
    id: `r${sequence}`,
    tabId: 1,
    pageKey: 'page-1',
    url: `https://cdn.test/file-${sequence}.mp4`,
    category: 'video',
    capability: 'direct',
    container: 'mp4',
    filename: `file-${sequence}.mp4`,
    title: null,
    width: null,
    height: null,
    duration: null,
    size: null,
    thumbnailUrl: null,
    subtitle: null,
    variants: [],
    stream: null,
    player: null,
    ...overrides,
  } as MediaRecord;
}
const subtitles = (label: string | null, language: string | null = null) =>
  record({
    category: 'subtitle',
    container: 'vtt',
    subtitle: { kind: 'subtitles', label, language },
    filename: 'captions.vtt',
  });
const stream = (shownBy: Partial<PlayerLink> | null = null) =>
  record({
    category: 'stream',
    capability: 'stream',
    title: 'Lesson 1',
    stream: { protocol: 'hls', state: 'pending', error: null, analysis: null, observedSegments: 0 },
    shownBy: shownBy && {
      players: ['p1'],
      by: 'page',
      content: 'm1-1',
      named: true,
      ad: false,
      ...shownBy,
    },
  });
const asset = (primary: MediaRecord, more: Partial<Asset> = {}): Asset => ({
  ...assetOf(primary),
  ...more,
});

describe('shownRecord', () => {
  it('fills in what only the player or the cover picture has', () => {
    const player = record({ duration: 600, title: 'Player' });
    const cover = record({ category: 'image', url: 'https://cdn.test/cover.jpg' });
    expect(shownRecord(asset(stream(), { player, cover }))).toMatchObject({
      title: 'Lesson 1',
      duration: 600,
      thumbnailUrl: 'https://cdn.test/cover.jpg',
    });
    const known = record({ duration: 612, thumbnailUrl: 'https://cdn.test/own.jpg' });
    expect(shownRecord(asset(known, { player, cover }))).toMatchObject({
      duration: 612,
      thumbnailUrl: 'https://cdn.test/own.jpg',
    });
  });
});

describe('playerNote', () => {
  const players = new Map([
    ['p1', record({ id: 'p1', title: 'Welcome' })],
    ['p2', record({ id: 'p2', title: 'Trailer' })],
  ]);
  const find = (id: string) => players.get(id);
  const player = record({ id: 'p1' });

  it.each<[string, Asset, string | null]>([
    ['the page tells', asset(stream({ by: 'page' }), { player }), "Shown in the page's player."],
    [
      'only its length tells',
      asset(stream({ by: 'length' }), { player }),
      "Same length as the video in the page's player.",
    ],
    [
      'there is no other',
      asset(stream({ by: 'only' }), { player }),
      "Probably the video in the page's player: no other was found.",
    ],
    [
      'the player went on to another video',
      asset(stream({ by: 'page' })),
      "Shown earlier in the page's player.",
    ],
    [
      'one player may show it',
      asset(stream({ by: null })),
      'Possibly the video in this player: Welcome.',
    ],
    [
      'several players may show it',
      asset(stream({ by: null, players: ['p1', 'p2'] })),
      'Belongs to one of these players, but the page does not say to which: Welcome and Trailer.',
    ],
    ['its player is gone', asset(stream({ players: ['gone'] })), null],
    ['nothing is known', asset(stream()), null],
    ['it is a file', asset(record({ shownBy: null })), null],
  ])('says how sure it is when %s', (_, entry, expected) => {
    expect(playerNote(entry, find)).toBe(expected);
  });
});

describe('playerNote on an earlier page', () => {
  it('does not name players of the page that is open now', () => {
    const now = record({ id: 'p1', title: 'Welcome', pageKey: 'page-2' });
    expect(playerNote(asset(stream({ by: null })), () => now)).toBeNull();
    expect(playerNote(asset(stream({ by: 'page' })), () => now)).toBeNull();
  });
});

describe('extrasOf', () => {
  it('sums up what lies beneath an entry', () => {
    const film = record();
    expect(extrasOf(asset(film))).toEqual([]);
    expect(
      extrasOf(
        asset(film, {
          alternatives: [record({ container: 'webm' }), record({ container: 'ogv' })],
          subtitles: [subtitles('English'), subtitles(null, 'de'), subtitles(null)],
          cover: record({ category: 'image' }),
          parts: [stream()],
        }),
      ),
    ).toEqual([
      'Also as WEBM and OGV',
      'Subtitles: English, de and captions.vtt',
      'Cover picture',
      '1 more playlist',
    ]);
    expect(extrasOf(asset(film, { alternatives: [record(), record()] }))).toEqual([
      'Also in 2 other versions',
    ]);
    const chapters = record({
      category: 'subtitle',
      subtitle: { kind: 'chapters', label: null, language: null },
    });
    expect(extrasOf(asset(film, { subtitles: [subtitles('English'), chapters] }))).toEqual([
      'Subtitles: English',
      'Chapters',
    ]);
  });
});

describe('what lies beneath an entry', () => {
  let root: Root;
  const onDownload = vi.fn();
  const props = { settings: DEFAULT_SETTINGS, jobs: new Map(), onDownload };
  const render = (node: ReactNode) => act(() => root.render(node));
  const button = (name: string | RegExp) => {
    const found = [...document.querySelectorAll('button')].find((one) =>
      (one.getAttribute('aria-label') ?? one.textContent).match(name),
    );
    if (!found) throw new Error(`no button ${name}`);
    return found;
  };

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    document.body.innerHTML = '<div id="root"></div>';
    root = createRoot(document.getElementById('root') as HTMLElement);
    onDownload.mockClear();
  });
  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });

  it('opens on request, and each file can be saved', () => {
    const english = subtitles('English');
    render(
      <AssetExtras
        asset={asset(record(), { subtitles: [{ ...english, title: 'English' }] })}
        {...props}
      />,
    );
    const line = button('Subtitles: English');
    expect(line.getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelectorAll('li')).toHaveLength(0);
    act(() => line.click());
    expect(line.getAttribute('aria-expanded')).toBe('true');
    act(() => button('Download English').click());
    expect(onDownload).toHaveBeenCalledWith(expect.objectContaining({ id: english.id }));
  });

  it('names each version of a video by its format and size', () => {
    const version = (container: string, width: number | null, height: number | null) =>
      record({ title: 'Test pattern', container, width, height });
    const alternatives = [version('webm', 1280, 720), version('ogv', null, null)];
    render(<AssetExtras asset={asset(record(), { alternatives })} {...props} />);
    act(() => button('Also as').click());
    const names = [...document.querySelectorAll('li button')].map((one) =>
      one.getAttribute('aria-label'),
    );
    expect(names).toEqual(['Download Test pattern, WEBM 1280×720', 'Download Test pattern, OGV']);
  });

  it('shows nothing when there is nothing beneath it', () => {
    render(<AssetExtras asset={asset(record())} {...props} />);
    expect(document.getElementById('root')?.textContent).toBe('');
  });

  it('says that nobody knows to which stream some playlists belong', () => {
    render(<UnassignedPlaylists records={[stream(), stream()]} {...props} />);
    act(() => button('2 more playlists').click());
    expect(document.body.textContent).toContain('The page does not say of which one.');
    // They are read only when the user asks for it.
    expect(button('Check stream')).toBeTruthy();
  });

  it('draws long lists a part at a time', () => {
    function List() {
      const [limit, more] = useRowLimit(130);
      return (
        <>
          <output>{limit}</output>
          {more}
        </>
      );
    }
    render(<List />);
    const limit = () => Number(document.querySelector('output')?.textContent);
    expect(limit()).toBe(60);
    act(() => button('Show 60 more').click());
    expect(limit()).toBe(120);
    act(() => button('Show 10 more').click());
    expect(limit()).toBeGreaterThanOrEqual(130);
    expect(document.querySelector('button')).toBeNull();
  });
});
