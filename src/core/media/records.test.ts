import { describe, expect, it } from 'vitest';
import { emptyCandidate, type MediaCandidate } from './candidate';
import { classifyCandidate, type ClassifiedMedia } from './classify';
import { absorbRecord, askedAt, createRecord, mergeRecord, recordId } from './records';
import type { MediaRecord } from './types';

const page = {
  tabId: 7,
  pageKey: 'doc-1',
  pageUrl: 'https://site.test/watch',
  pageTitle: 'Watch',
};

function classify(url: string, overrides: Partial<MediaCandidate> = {}): ClassifiedMedia {
  const result = classifyCandidate({ ...emptyCandidate(url, 'dom'), ...overrides });
  if (result.kind !== 'media') throw new Error('expected media');
  return result;
}

describe('recordId', () => {
  it('is stable for the same tab and key and differs between tabs', () => {
    expect(recordId(1, 'https://a.test/x.mp4')).toBe(recordId(1, 'https://a.test/x.mp4'));
    expect(recordId(1, 'https://a.test/x.mp4')).not.toBe(recordId(2, 'https://a.test/x.mp4'));
  });
});

describe('createRecord', () => {
  it('copies page context and classification into a new record', () => {
    const record = createRecord(classify('https://cdn.test/a.mp4', { domSource: 'video' }), {
      ...page,
      now: 1000,
    });
    expect(record).toMatchObject({
      tabId: 7,
      pageKey: 'doc-1',
      pageUrl: 'https://site.test/watch',
      category: 'video',
      methods: ['dom'],
      domSources: ['video'],
      detectedAt: 1000,
      lastSeenAt: 1000,
      hidden: false,
      sizeIsEstimate: false,
    });
  });
});

describe('mergeRecord', () => {
  const base = () =>
    createRecord(classify('https://cdn.test/a.mp4', { domSource: 'video', width: 640 }), {
      ...page,
      now: 1000,
    });

  it('unions detection methods and keeps the first detection time', () => {
    const merged = mergeRecord(
      base(),
      classify('https://cdn.test/a.mp4', {
        method: 'network',
        mimeHint: 'video/mp4',
        mimeFromHeader: true,
        requestType: 'media',
      }),
      5000,
    );
    expect(merged.methods).toEqual(['dom', 'network']);
    expect(merged.detectedAt).toBe(1000);
    expect(merged.lastSeenAt).toBe(5000);
  });

  it('remembers when the page first asked for it, whoever tells first', () => {
    const at = (requestedAt: number | null) =>
      classify('https://cdn.test/a.mp4', { method: 'network', requestedAt });
    const later = mergeRecord(base(), at(900), 5000);
    expect(later).toMatchObject({ detectedAt: 1000, requestedAt: 900 });
    expect(mergeRecord(later, at(400), 6000).requestedAt).toBe(400);
    expect(mergeRecord(later, at(950), 6000).requestedAt).toBe(900);
    expect(mergeRecord(later, at(null), 6000).requestedAt).toBe(900);
    expect([askedAt(base()), askedAt(later)]).toEqual([1000, 900]);
  });

  it('remembers when the page came back to it, as the page tells that last', () => {
    const asked = (play: number, requestedAgainAt: number | null) =>
      classify('https://cdn.test/a.m3u8', {
        method: 'resource-timing',
        elementKey: 'm1',
        play,
        requestedAt: 900,
        requestedAgainAt,
      });
    const times = (record: MediaRecord) => [record.requestedAt, record.requestedAgainAt];
    const first = createRecord(asked(1, null), { ...page, now: 1000 });
    expect(times(first)).toEqual([900, null]);
    const again = mergeRecord(first, asked(2, 4000), 5000);
    expect(times(again)).toEqual([900, 4000]);
    const answered = classify('https://cdn.test/a.m3u8', { method: 'network', requestedAt: 4300 });
    expect(times(mergeRecord(again, answered, 5000))).toEqual([900, 4000]);
    expect(times(mergeRecord(again, asked(1, null), 6000))).toEqual([900, null]);
  });

  it('remembers which players did not ask for a playlist', () => {
    const seen = (notFor: Array<{ element: string; play: number }>) =>
      classify('https://cdn.test/a.m3u8', { frameUrl: 'https://site.test/', notFor });
    const first = createRecord(seen([{ element: 'm2', play: 1 }]), { ...page, now: 1000 });
    expect(first.notFor).toEqual([expect.stringMatching(/m2.*-1$/)]);
    // The browser's own report of the request says nothing about players.
    expect(mergeRecord(first, seen([]), 6000).notFor).toEqual(first.notFor);
  });

  it('never replaces known values with unknown ones', () => {
    const withSize = mergeRecord(
      base(),
      classify('https://cdn.test/a.mp4', { method: 'network', size: 2048, requestType: 'media' }),
      2000,
    );
    const merged = mergeRecord(withSize, classify('https://cdn.test/a.mp4'), 3000);
    expect(merged.size).toBe(2048);
    expect(merged.width).toBe(640);
  });

  it('lets stronger evidence correct the category', () => {
    const merged = mergeRecord(
      base(),
      classify('https://cdn.test/a.mp4', {
        method: 'network',
        mimeHint: 'audio/mp4',
        mimeFromHeader: true,
        requestType: 'media',
      }),
      2000,
    );
    expect(merged.category).toBe('audio');
    expect(merged.mime).toBe('audio/mp4');
  });

  it('does not let weaker evidence override stronger evidence', () => {
    const fromHeader = createRecord(
      classify('https://cdn.test/song', {
        method: 'network',
        mimeHint: 'audio/mpeg',
        mimeFromHeader: true,
        requestType: 'media',
      }),
      { ...page, now: 1 },
    );
    const merged = mergeRecord(
      fromHeader,
      classify('https://cdn.test/song', { domSource: 'video' }),
      2,
    );
    expect(merged.category).toBe('audio');
  });

  it('takes newly observed dimensions and duration', () => {
    const merged = mergeRecord(
      base(),
      classify('https://cdn.test/a.mp4', {
        domSource: 'video',
        width: 1920,
        height: 1080,
        duration: 12.5,
      }),
      2000,
    );
    expect(merged).toMatchObject({ width: 1920, height: 1080, duration: 12.5 });
  });

  it('explains a player by its latest state', () => {
    const player = (state: Partial<NonNullable<MediaCandidate['player']>>) =>
      classify('https://site.test/watch', {
        domSource: 'video',
        elementKey: 'm1',
        player: { started: false, encrypted: false, mediaSource: false, audio: false, ...state },
      });
    const waiting = createRecord(player({}), { ...page, now: 1000 });
    expect(waiting.unsupported?.code).toBe('player-not-started');
    const playing = mergeRecord(waiting, player({ started: true, mediaSource: true }), 2000);
    expect(playing).toMatchObject({
      player: { started: true, mediaSource: true },
      unsupported: { code: 'blob-url' },
    });
    const next = player({ started: true, mediaSource: true, encrypted: true });
    expect(mergeRecord(playing, next, 3000).unsupported?.code).toBe('encrypted');
    expect(mergeRecord(playing, player({}), 3000).unsupported?.code).toBe('player-not-started');
  });

  it('keeps the user hiding an item across later detections', () => {
    const hidden = { ...base(), hidden: true };
    expect(mergeRecord(hidden, classify('https://cdn.test/a.mp4'), 2000).hidden).toBe(true);
  });

  describe('a player that goes on to another video', () => {
    const player = (play: number, more: Partial<MediaCandidate> = {}) =>
      classify(`blob:https://site.test/${play}`, {
        domSource: 'video',
        elementKey: 'm1',
        play,
        player: { started: true, encrypted: false, mediaSource: true, audio: false },
        ...more,
      });
    const record = (item: ClassifiedMedia) => createRecord(item, { ...page, now: 1000 });
    const picture = (name: string) => ({ thumbnailUrl: `https://site.test/${name}.jpg` });

    it('is shown again when the one before was hidden', () => {
      const hidden = { ...record(player(1)), hidden: true };
      expect(mergeRecord(hidden, player(1), 2000).hidden).toBe(true);
      expect(mergeRecord(hidden, player(2), 2000).hidden).toBe(false);
    });

    it('keeps nothing of the one before', () => {
      const facts = { duration: 600, width: 1280, height: 720, ...picture('1') };
      const first = record(player(1, { title: 'Lesson 1', ...facts }));
      // What does not know better does not change what is known of the same video.
      expect(mergeRecord(first, player(1), 2000)).toMatchObject({ title: 'Lesson 1', ...facts });
      const next = mergeRecord(first, player(2), 2000);
      expect(next).toEqual({
        ...record(player(2)),
        lastSeenAt: 2000,
        player: { ...record(player(2)).player, wentOnAt: 2000 },
      });
      const later = mergeRecord(next, player(2, { duration: 900 }), 3000);
      expect(later).toMatchObject({ duration: 900, player: { wentOnAt: 2000 } });
    });

    it('has the picture that the page gives it last', () => {
      const first = record(player(1, picture('1')));
      // Some pages change it only after the video.
      const next = mergeRecord(first, player(2, picture('1')), 2000);
      const changed = mergeRecord(next, player(2, picture('2')), 3000);
      expect(changed.thumbnailUrl).toBe('https://site.test/2.jpg');
      expect(mergeRecord(changed, player(2), 4000).thumbnailUrl).toBe('https://site.test/2.jpg');
    });
  });

  describe('what a playlist was loaded for', () => {
    const url = 'https://cdn.test/lesson/master.m3u8';
    const asked = (element: string | null, more: Partial<MediaCandidate> = {}) =>
      classify(url, {
        method: 'resource-timing',
        elementKey: element,
        play: element ? 1 : null,
        documentId: 'doc-1',
        ...more,
      });
    const record = (item: ClassifiedMedia) => createRecord(item, { ...page, now: 1000 });

    it('is taken back when the page no longer says so', () => {
      const tied = record(asked('m1'));
      expect(tied.playback).toBe('player:top#m1-1');
      // Another player has begun since, and may have asked for it as well.
      const open = mergeRecord(tied, asked(null, { notFor: [{ element: 'm3', play: 1 }] }), 2000);
      expect(open.playback).toBeNull();
      expect(open.notFor).toEqual(['player:top#m3-1']);
      const known = mergeRecord(open, asked('m2'), 3000);
      expect(known.playback).toBe('player:top#m2-1');
      expect(known.notFor).toEqual([]);
      // It was never loaded for the first one.
      expect(mergeRecord(tied, asked('m2'), 3000).playedAlso).toEqual([]);
    });

    it('adds to what the page has named it for', () => {
      // An element tries the formats that the page names for its video one after the other.
      const named = record(asked('m1', { method: 'dom', domSource: 'source' }));
      expect(mergeRecord(named, asked('m1', { play: 2 }), 2000)).toMatchObject({
        playback: 'player:top#m1-2',
        playedAlso: ['player:top#m1-1'],
      });
      // However often it is played again, this is not forgotten.
      const often = Array.from({ length: 20 }, (_, index) => index + 2).reduce(
        (one, play) => mergeRecord(one, asked('m1', { play }), 1000 + play),
        named,
      );
      expect(often.playedAlso).toHaveLength(8);
      expect(often.playedAlso).toEqual(
        expect.arrayContaining(['player:top#m1-1', 'player:top#m1-20']),
      );
      // Subtitles are those of what it plays now.
      const track = (play: number) =>
        classify('https://cdn.test/en.vtt', { domSource: 'track', elementKey: 'm1', play });
      const next = mergeRecord(record(track(1)), track(2), 2000);
      expect(next.playback).toBe('player:top#m1-2');
      expect(next.playedAlso ?? []).toEqual([]);
    });

    it('stays when others who do not know report the playlist', () => {
      const tied = record(asked('m1'));
      for (const other of [
        asked(null, { method: 'network' }),
        asked(null, { documentId: 'doc-frame', frameUrl: 'https://site.test/frame' }),
      ]) {
        expect(mergeRecord(tied, other, 2000).playback).toBe('player:top#m1-1');
      }
      // The element that plays it by its address knows best.
      const plays = record(asked('m1', { method: 'dom', domSource: 'video' }));
      expect(mergeRecord(plays, asked(null), 2000).playback).toBe('player:top#m1-1');
      // The server has sent the request on to another address.
      const sent = { ...record(asked(null)), url: `${url}?server=2` };
      expect(absorbRecord(tied, sent).playback).toBe('player:top#m1-1');
    });
  });

  it('marks a record as an ad if any observation says so', () => {
    const merged = mergeRecord(base(), classify('https://cdn.test/a.mp4', { adHint: true }), 2000);
    expect(merged.likelyAd).toBe(true);
  });

  it('goes by what surrounds the element now that plays it', () => {
    const shown = (adHint: boolean) =>
      classify('https://cdn.test/a.mp4', { domSource: 'video', elementKey: 'm1', adHint });
    const whileAdPlays = mergeRecord(base(), shown(true), 2000);
    expect(whileAdPlays.likelyAd).toBe(true);
    // The request for the file says nothing about it.
    const requested = classify('https://cdn.test/a.mp4', { method: 'network' });
    expect(mergeRecord(whileAdPlays, requested, 3000).likelyAd).toBe(true);
    expect(mergeRecord(whileAdPlays, shown(false), 3000).likelyAd).toBe(false);
    // An address that belongs to an advertising service does not change.
    const served = () =>
      classify('https://ad.doubleclick.net/a.mp4', { domSource: 'video', elementKey: 'm1' });
    const ad = createRecord(served(), { ...page, now: 1 });
    expect(mergeRecord(ad, served(), 2).likelyAd).toBe(true);
  });

  it('unions quality variants by URL', () => {
    const first = createRecord(
      classify('https://cdn.test/p-480.jpg', {
        domSource: 'img',
        variants: [{ url: 'https://cdn.test/p-480.jpg', width: 480, density: null, mime: null }],
      }),
      { ...page, now: 1 },
    );
    const merged = mergeRecord(
      first,
      classify('https://cdn.test/p-480.jpg', {
        domSource: 'img',
        variants: [
          { url: 'https://cdn.test/p-480.jpg', width: 480, density: null, mime: null },
          { url: 'https://cdn.test/p-960.jpg', width: 960, density: null, mime: null },
        ],
      }),
      2,
    );
    expect(merged.variants.map((variant) => variant.url)).toEqual([
      'https://cdn.test/p-960.jpg',
      'https://cdn.test/p-480.jpg',
    ]);
  });
});
