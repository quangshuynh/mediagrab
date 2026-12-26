import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { playerGuidance } from '../core/media/guidance';
import type { MediaRecord, PlayerDetails } from '../core/media/types';
import { copyableUrl, formatLabel } from './media';
import { allowAndRescan, PlayerNotice } from './players';

function player(
  details: Partial<PlayerDetails>,
  overrides: Partial<MediaRecord> = {},
): MediaRecord {
  return {
    id: 'r1',
    key: 'k1',
    tabId: 1,
    pageKey: 'p',
    pageUrl: 'https://school.test/classroom/lesson',
    pageTitle: 'Lesson',
    frameUrl: null,
    url: 'https://player.example.test/embed/1',
    category: 'video',
    mime: null,
    container: null,
    codecs: null,
    width: null,
    height: null,
    duration: null,
    size: null,
    sizeIsEstimate: false,
    bitrate: null,
    methods: ['dom'],
    domSources: ['iframe'],
    detectedAt: 1,
    lastSeenAt: 1,
    capability: 'none',
    unsupported: { code: 'embedded-player', message: 'Embedded player.' },
    thumbnailUrl: null,
    title: 'Lesson video',
    filename: 'video',
    variants: [],
    likelyAd: false,
    thumbnailOf: null,
    subtitle: null,
    stream: null,
    live: null,
    hidden: false,
    confidence: 0,
    provider: null,
    player: {
      kind: 'embed',
      watchUrl: null,
      videoId: null,
      started: null,
      encrypted: false,
      mediaSource: false,
      titleFromPage: false,
      ...details,
    },
    ...overrides,
  };
}

const youtube = player(
  { videoId: 'MGtest00001', watchUrl: 'https://www.youtube.com/watch?v=MGtest00001' },
  { url: 'https://www.youtube-nocookie.com/embed/MGtest00001', provider: 'youtube' },
);
const loom = player(
  { watchUrl: 'https://www.loom.com/share/0123456789abcdef0123456789abcdef' },
  { url: 'https://www.loom.com/embed/0123456789abcdef0123456789abcdef', provider: 'loom' },
);

describe('playerGuidance', () => {
  it('points YouTube players to the video page, YouTube Studio and YouTube Help', () => {
    const guidance = playerGuidance(youtube, 'official-download');
    expect(guidance.label).toBe('Official download required');
    expect(guidance.text).toMatch(/YouTube Studio/);
    expect(guidance.links.map((link) => link.url)).toEqual([
      'https://www.youtube.com/watch?v=MGtest00001',
      'https://studio.youtube.com/',
      'https://support.google.com/youtube/answer/56100',
    ]);
    expect(guidance.accessUrl).toBeNull();
  });

  it('asks for access to the site of a player it cannot read', () => {
    const guidance = playerGuidance(loom, 'permission-required');
    expect(guidance.label).toBe('Additional site permission required');
    expect(guidance.accessUrl).toBe(loom.url);
    expect(guidance.text).toContain('loom.com');
    // The owner decides on Loom: its own page offers downloads when allowed.
    expect(guidance.text).toMatch(/If the owner allows downloads, Loom offers them/);
    expect(guidance.links).toEqual([
      { label: 'Open on Loom', url: 'https://www.loom.com/share/0123456789abcdef0123456789abcdef' },
    ]);
  });

  it('explains element players that stream, have not started or are protected', () => {
    const element = (details: Partial<PlayerDetails>) =>
      player(
        { kind: 'element', started: true, ...details },
        { unsupported: { code: 'blob-url', message: 'Plays through Media Source Extensions.' } },
      );
    const unseen = element({ mediaSource: true });
    expect(playerGuidance(unseen, 'source-unavailable').text).toMatch(
      /Media Source Extensions, and MediaGrab has not seen a stream/,
    );
    // It says what helps when the page had loaded the stream before MediaGrab was opened.
    expect(playerGuidance(unseen, 'source-unavailable', 'reload the page').text).toMatch(
      /loaded it before you opened MediaGrab: reload the page\.$/,
    );
    for (const other of [element({}), youtube]) {
      expect(playerGuidance(other, 'source-unavailable', 'reload the page').text).toMatch(
        /Start playback, then scan again\. If that finds nothing, reload the page\./,
      );
    }
    expect(playerGuidance(element({ started: false }), 'not-started')).toMatchObject({
      label: 'Playback has not started',
      rescan: true,
    });
    expect(playerGuidance(element({ encrypted: true }), 'protected').text).toMatch(
      /encrypted or DRM-protected/,
    );
    expect(playerGuidance(element({ mediaSource: true }), 'stream').text).toMatch(
      /listed separately/,
    );
  });
});

describe('PlayerNotice', () => {
  it('offers the actions that fit the status', () => {
    const html = renderToStaticMarkup(
      <PlayerNotice record={loom} status="permission-required" onRescan={() => undefined} />,
    );
    expect(html).toContain('Allow loom.com');
    expect(html).toContain('Open on Loom');
    expect(html).toContain('data-player-status="permission-required"');
  });
});

describe('player records in media helpers', () => {
  it('labels players by provider or by how they play', () => {
    expect(formatLabel(youtube)).toBe('YouTube');
    expect(formatLabel(player({}))).toBe('Embedded player');
    expect(formatLabel(player({ kind: 'element', mediaSource: true }))).toBe('Media Source');
  });

  it('copies the public video page, never a player-internal address', () => {
    expect(copyableUrl(youtube)).toBe('https://www.youtube.com/watch?v=MGtest00001');
    expect(copyableUrl(player({}))).toBe('https://player.example.test/embed/1');
    expect(
      copyableUrl(player({ kind: 'element' }, { url: 'blob:https://school.test/1' })),
    ).toBeNull();
  });
});

describe('allowAndRescan', () => {
  const urls = ['https://player.example.test/embed/1'];

  it('scans again once access is granted', async () => {
    const rescan = vi.fn();
    expect(await allowAndRescan(urls, rescan, () => Promise.resolve(true))).toBe(true);
    expect(rescan).toHaveBeenCalledOnce();
  });

  it('leaves the page as it was when access is declined or the request fails', async () => {
    const rescan = vi.fn();
    expect(await allowAndRescan(urls, rescan, () => Promise.resolve(false))).toBe(false);
    const outsideClick = () =>
      Promise.reject(new Error('This function must be called during a user gesture'));
    expect(await allowAndRescan(urls, rescan, outsideClick)).toBe(false);
    expect(rescan).not.toHaveBeenCalled();
  });
});
