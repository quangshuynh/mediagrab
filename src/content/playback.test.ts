import { beforeEach, describe, expect, it } from 'vitest';
import { PlaybackLog, type Playing } from './playback';

const LESSON_1 = 'b7Kq02mZxW9sLessonOne';
const LESSON_2 = 'd4Lp91cYtV5rLessonTwo';
const CLIP = 'c3Rt81nYvU6pSilentClip';
let answers = 0;
/** The address of a video's playlist. The service signs every one anew. */
const master = (id: string) => `https://stream.video.test/${id}.m3u8?token=t${++answers}`;
const rendition = (ticket: string) =>
  `https://manifest.video.test/v1/${ticket.padEnd(24, 'x7')}/rendition.m3u8`;

/** An element without anything to play. */
const NOTHING = {
  addresses: [],
  offered: [],
  mediaSource: false,
  identifiers: [],
  chosen: false,
  at: null,
} satisfies Playing;

describe('PlaybackLog', () => {
  let log: PlaybackLog;
  /** An element streams through Media Source from `at` on (null: before the detector looked). */
  const plays = (element: string, blob: string, at: number | null, identifiers: string[] = []) =>
    log.noteElement(element, {
      addresses: [`blob:https://course.test/${blob}`],
      offered: [],
      mediaSource: true,
      identifiers,
      chosen: true,
      at,
    });
  const owners = () =>
    Object.fromEntries(
      log
        .playlists()
        .map(({ url, content, possible }): [string, unknown] => [
          /b7Kq|d4Lp|c3Rt/.exec(url)?.[0] ?? url.split('/').at(-2)?.slice(0, 3) ?? url,
          content
            ? `${content.element}-${content.play}`
            : possible.map((item) => `${item.element}-${item.play}`),
        ]),
    );

  beforeEach(() => {
    log = new PlaybackLog();
  });

  describe('contents', () => {
    const files = (...addresses: string[]) =>
      log.noteElement('m1', { ...NOTHING, addresses, at: 1 }).play;

    it('counts what an element plays, one after the other', () => {
      expect([files('a.webm', 'a.mp4'), files('a.mp4', 'a.webm'), files('b.mp4')]).toEqual([
        1, 1, 2,
      ]);
    });

    it('keeps the count while a source is missing for a moment', () => {
      expect([files(), files('a.mp4'), files(), files('a.mp4'), files('b.mp4')]).toEqual([
        1, 1, 1, 1, 2,
      ]);
    });

    it('goes on when an element that was moved is back on the page', () => {
      const content = plays('m1', 'one', 100);
      log.noteGone('m1', 200);
      expect(content.endedAt).toBe(200);
      expect(plays('m1', 'one', 300)).toMatchObject({ play: 1, startedAt: 100, endedAt: null });
    });

    it('begins a content when it loads, not when its element appears', () => {
      log.noteElement('m1', { ...NOTHING, at: 100 });
      expect(plays('m1', 'one', 9000).startedAt).toBe(9000);
    });
  });

  describe('on a page with hundreds of clips', () => {
    const clip = (element: string, address = `${element}.mp4`) =>
      log.noteElement(element, { ...NOTHING, addresses: [address], at: null });
    const clips = Array.from({ length: 250 }, (_, index) => `clip${index}`);

    it('still counts what each of them plays, and does not begin anew', () => {
      clips.forEach((element) => clip(element));
      expect(clip('clip0', 'another.mp4').play).toBe(2);
      expect(clip('clip1').play).toBe(1);
    });

    it('does not give a number twice to an element that was gone for long', () => {
      clip('m1', 'first.mp4');
      const { play } = clip('m1', 'second.mp4');
      log.noteGone('m1', 5);
      for (const element of clips) {
        clip(element);
        log.noteGone(element, 10);
      }
      expect(clip('m1', 'third.mp4').play).toBeGreaterThan(play);
      expect(log.size).toBeLessThan(300);
    });

    it('still knows the player whose stream was loaded', () => {
      plays('m1', 'lesson', 100, [LESSON_1]);
      log.noteRequest(master(LESSON_1), 110);
      clips.forEach((element) => clip(element));
      expect(owners()).toEqual({ b7Kq: 'm1-1' });
    });

    it('takes note of one that begins to stream', () => {
      clips.forEach((element) => clip(element));
      plays('clip0', 'lesson', 5000);
      log.noteRequest(master(LESSON_1), 5010);
      clips.slice(1).forEach((element) => clip(element));
      expect(owners()).toEqual({ b7Kq: 'clip0-2' });
    });
  });

  describe('files that the page names for an element', () => {
    const STREAM = 'https://cdn.test/lesson-1/master.m3u8';
    const FILE = 'https://cdn.test/lesson-1.mp4';
    const NEXT = 'https://cdn.test/lesson-2/master.m3u8';
    const offer = (...urls: string[]) =>
      urls.map((url) => ({ url, playlist: url.endsWith('.m3u8') }));
    const chooses = (addresses: string[], at: number | null = null) =>
      log.noteElement('m1', { ...NOTHING, addresses, at });
    /** A script feeds the element, whose page still names other files. */
    const streams = (blob: string, offered: string[], at: number | null = null) =>
      log.noteElement('m1', {
        ...NOTHING,
        addresses: [`blob:https://course.test/${blob}`],
        offered: offer(...offered),
        mediaSource: true,
        chosen: true,
        at,
      });

    it('belong to what a script plays there, if there is a stream among them', () => {
      expect(streams('one', [STREAM, FILE])).toMatchObject({
        addresses: ['blob:https://course.test/one', STREAM, FILE],
        leftover: [],
      });
      // Read again, nothing changes.
      expect(streams('one', [STREAM, FILE]).addresses).toHaveLength(3);
    });

    it('may be of another video when they are files only, or a file plays instead', () => {
      expect(streams('one', [FILE])).toMatchObject({
        addresses: ['blob:https://course.test/one'],
        leftover: [],
      });
      log = new PlaybackLog();
      const file = { ...NOTHING, addresses: ['https://cdn.test/lesson-2.mp4'] };
      const content = log.noteElement('m1', { ...file, offered: offer(STREAM, FILE) });
      expect(content).toMatchObject({ addresses: file.addresses, leftover: [] });
    });

    it('are left over from the video before once the element goes on', () => {
      chooses([FILE]);
      const next = { ...NOTHING, addresses: ['https://cdn.test/lesson-2.mp4'], at: 5000 };
      const content = log.noteElement('m1', { ...next, offered: offer(FILE) });
      expect(content).toMatchObject({ play: 2, addresses: next.addresses, leftover: [FILE] });
      const last = { ...NOTHING, addresses: ['https://cdn.test/lesson-3.mp4'], at: 9000 };
      const third = log.noteElement('m1', { ...last, offered: offer(FILE) });
      expect(third).toMatchObject({ play: 3, leftover: [FILE] });
    });

    it('go on when a script takes the stream over that the browser was to play', () => {
      expect(chooses([STREAM, FILE], 100).play).toBe(1);
      const content = streams('one', [STREAM, FILE], 900);
      expect(content).toMatchObject({ play: 1, startedAt: 900, mediaSource: true, leftover: [] });
      expect(content.addresses).toContain(FILE);
      const next = streams('two', [STREAM, FILE], 60_000);
      expect(next).toMatchObject({
        play: 2,
        addresses: ['blob:https://course.test/two'],
        leftover: [STREAM, FILE],
      });
    });

    it('belong to the next video when they were changed while the one before still played', () => {
      streams('one', [STREAM], 100);
      expect(streams('one', [NEXT]).play).toBe(1);
      expect(streams('two', [NEXT], 60_000)).toMatchObject({
        play: 2,
        addresses: ['blob:https://course.test/two', NEXT],
        leftover: [],
      });
    });

    it('tie the stream to the element, and the next one by the time when it began', () => {
      streams('one', [STREAM], null);
      log.noteRequest(STREAM, 50);
      streams('two', [STREAM], 60_000);
      log.noteRequest(NEXT, 60_010);
      const shown = log.playlists().map(({ url, content }) => [url, content?.play]);
      expect(shown).toEqual([
        [STREAM, 1],
        [NEXT, 2],
      ]);
    });

    it('are played by a script also when that takes the address off the element', () => {
      chooses([STREAM], 100);
      log.noteRequest(STREAM, 110);
      streams('one', [], 900);
      log.noteRequest(STREAM, 905);
      expect(log.playlists()).toMatchObject([{ url: STREAM, content: { play: 2 } }]);
    });

    describe('that the browser turns to by itself once a script lets go', () => {
      const QUALITY = 'https://cdn.test/lesson-1/720p.m3u8';
      const LAST = 'https://cdn.test/lesson-3/master.m3u8';
      const browserAsks = (url: string, at: number) => log.noteRequest(url, at, true);
      const shown = () => log.playlists().map(({ url, content }) => [url, content?.play]);

      it.each([5, 40, 150, 1500])('are not the next video, %i ms later', (pause) => {
        streams('one', [STREAM], 100);
        log.noteRequest(STREAM, 110);
        expect(chooses([STREAM], 60_000).play).toBe(1);
        browserAsks(STREAM, 60_002);
        browserAsks(QUALITY, 60_003);
        const next = streams('two', [STREAM], 60_000 + pause);
        expect(next).toMatchObject({ play: 2, leftover: [STREAM] });
        log.noteRequest(NEXT, 60_001 + pause);
        expect(shown()).toEqual([
          [STREAM, 1],
          [QUALITY, 1],
          [NEXT, 2],
        ]);
      });

      it('are not news when another video was shown in between', () => {
        streams('one', [STREAM], 100);
        log.noteRequest(STREAM, 110);
        streams('two', [STREAM], 60_000);
        log.noteRequest(NEXT, 60_010);
        const left = chooses([STREAM], 90_000);
        expect(left).toMatchObject({ addresses: [STREAM], leftover: [STREAM] });
        browserAsks(STREAM, 90_002);
        browserAsks(QUALITY, 90_003);
        const last = streams('three', [STREAM], 90_050);
        expect(last).toMatchObject({ play: left.play + 1, leftover: [STREAM] });
        log.noteRequest(LAST, 90_060);
        expect(shown()).toEqual([
          [STREAM, 1],
          [NEXT, 2],
          [QUALITY, left.play],
          [LAST, last.play],
        ]);
      });

      it('are apart from the next one, which the browser may play by itself as well', () => {
        streams('one', [STREAM], 100);
        log.noteRequest(STREAM, 110);
        chooses([STREAM], 60_000);
        browserAsks(QUALITY, 60_010);
        expect(chooses([NEXT], 60_100).play).toBe(2);
        browserAsks(NEXT, 60_102);
        browserAsks('https://cdn.test/lesson-2/720p.m3u8', 60_110);
        expect(log.playlists().map(({ content }) => content?.play)).toEqual([1, 1, 2, 2]);
      });

      it.each([
        [60_002, 60_035],
        [60_037, 60_035],
        [60_002, 60_045],
      ])('are played again when the script asks for them anew (%i, %i)', (browser, script) => {
        streams('one', [STREAM], 100);
        log.noteRequest(STREAM, 110);
        chooses([STREAM], 60_000);
        browserAsks(STREAM, browser);
        streams('two', [STREAM], 60_040);
        log.noteRequest(STREAM, script);
        expect(shown()).toEqual([[STREAM, 2]]);
      });

      it('are what the element plays when the page wants them, as after an advertisement', () => {
        chooses([FILE]);
        for (const [play, ad] of [1000, 90_000].entries()) {
          streams(`ad${ad}`, [FILE], ad);
          const film = { play: 2 * play + 3, startedAt: ad + 20_000 };
          expect(chooses([FILE], ad + 20_000)).toMatchObject({ ...film, leftover: [FILE] });
          const wanted = { ...NOTHING, addresses: [FILE], chosen: true, at: ad + 21_000 };
          expect(log.noteElement('m1', wanted)).toMatchObject({ ...film, leftover: [] });
          // It remains so when the video is paused.
          expect(chooses([FILE])).toMatchObject({ ...film, leftover: [] });
        }
      });

      it('go on in an element that the page gives their address', () => {
        plays('m1', 'one', 100);
        log.noteRequest(STREAM, 110);
        // The script gives up, and leaves it to the browser.
        expect(chooses([STREAM], 60_000).play).toBe(2);
        browserAsks(STREAM, 60_002);
        browserAsks(QUALITY, 60_004);
        expect(shown()).toEqual([
          [STREAM, 2],
          [QUALITY, 2],
        ]);
      });
    });

    it('are not asked for by a script when the browser plays them', () => {
      log.noteElement('m1', { ...NOTHING, addresses: [STREAM], at: 100 });
      plays('m2', 'two', 120);
      log.noteRequest(STREAM, 101, true);
      log.noteRequest('https://cdn.test/a1/720p.m3u8', 125, true);
      expect(log.playlists().map(({ content }) => content?.element)).toEqual(['m1', 'm1']);
    });

    it.each([
      ['has begun to load', 5840, 5874, 5883],
      ['is about to load', 5817, 5823, 5830],
    ])(
      'are played by what an element begins with once more, asked for when it %s',
      (_when, askedAt, answeredAt, nextAt) => {
        chooses([STREAM, FILE], 100);
        // The script takes the element, reads the stream, and begins anew with the answer. The
        // page no longer names any files.
        streams('first', [], 5820);
        log.noteRequest(STREAM, askedAt, false, answeredAt);
        expect(log.playlists()).toMatchObject([{ url: STREAM, content: { play: 2 } }]);
        streams('second', [], nextAt);
        expect(log.playlists()).toMatchObject([{ url: STREAM, content: { play: 3 } }]);
      },
    );

    it('do not go on in what the page names another stream for', () => {
      streams('one', [STREAM, FILE], 100);
      log.noteRequest(STREAM, 110);
      // A last request for the video before, just when the next one begins.
      streams('two', [NEXT], 60_000);
      log.noteRequest(STREAM, 60_005);
      log.noteRequest(NEXT, 60_010);
      const shown = log.playlists().map(({ url, content }) => [url, content?.play]);
      expect(shown).toEqual([
        [STREAM, 1],
        [NEXT, 2],
      ]);
    });

    it('are played once more by the next player, unless that asked for something else', () => {
      streams('one', [STREAM], 100);
      log.noteRequest(STREAM, 110);
      streams('two', [STREAM], 60_000);
      log.noteRequest(STREAM, 59_990);
      expect(log.playlists()).toMatchObject([{ url: STREAM, content: { play: 2 } }]);
      streams('three', [STREAM], 90_000);
      log.noteRequest(NEXT, 90_010);
      log.noteRequest(STREAM, 91_000);
      const shown = log.playlists().map(({ url, content }) => [url, content?.play]);
      expect(shown).toEqual([
        [NEXT, 3],
        [STREAM, 2],
      ]);
    });
  });

  it('knows whose playlist it is by the identifier near the player', () => {
    plays('m1', 'one', null, [LESSON_1]);
    plays('m2', 'two', null, [CLIP]);
    log.noteRequest(master(LESSON_1), 50);
    log.noteRequest(master(CLIP), 51);
    expect(owners()).toEqual({ b7Kq: 'm1-1', c3Rt: 'm2-1' });
  });

  it('knows it by the time when one player began to load', () => {
    plays('m1', 'one', 5);
    log.noteRequest(master(LESSON_1), 10);
    plays('m2', 'two', 8000);
    log.noteRequest(master(LESSON_2), 8010);
    log.noteRequest(rendition('one'), 8200);
    expect(owners()).toEqual({ b7Kq: 'm1-1', d4Lp: 'm2-1', one: 'm2-1' });
  });

  it('says only that it is possible when the player was there before, or has long begun', () => {
    plays('m1', 'one', null);
    log.noteRequest(master(LESSON_1), 1000);
    plays('m2', 'two', 8000);
    log.noteGone('m1', 9000);
    log.noteRequest(master(LESSON_2), 60_000);
    expect(owners()).toEqual({ b7Kq: ['m1-1'], d4Lp: ['m2-1'] });
  });

  it('also when the player asks first and shows the video afterwards', () => {
    log.noteRequest(master(LESSON_1), 5000);
    expect(owners()).toEqual({ b7Kq: [] });
    plays('m1', 'one', 5900);
    expect(owners()).toEqual({ b7Kq: 'm1-1' });
  });

  it('also when the player waits long for the answer', () => {
    log.noteRequest(master(LESSON_1), 1000, false, 5000);
    plays('m1', 'one', 5010);
    expect(owners()).toEqual({ b7Kq: 'm1-1' });
  });

  it('also when another one played until then', () => {
    plays('m1', 'one', 100);
    log.noteRequest(master(LESSON_1), 105);
    log.noteRequest(master(LESSON_2), 20_000, false, 24_000);
    log.noteGone('m1', 24_009);
    plays('m2', 'two', 24_010);
    expect(owners()).toEqual({ b7Kq: 'm1-1', d4Lp: 'm2-1' });
  });

  it('has nothing to do with a player that begins long after a slow answer', () => {
    log.noteRequest(master(LESSON_1), 1000, false, 5000);
    plays('m1', 'one', 5500);
    expect(owners()).toEqual({ b7Kq: [] });
  });

  it('names all players that may have asked when several did at once', () => {
    plays('m1', 'one', 100);
    plays('m2', 'two', 120);
    log.noteRequest(master(LESSON_1), 130);
    expect(owners()).toEqual({ b7Kq: ['m1-1', 'm2-1'] });
  });

  describe('what the first of several players asked for before the others began', () => {
    const [FIRST, SECOND] = ['one', 'two'].map((name) => `https://cdn.test/${name}/master.m3u8`);
    const ask = (url: string | undefined, at: number) =>
      log.noteRequest(url ?? '', at, false, at + 60);

    it.each([
      ['asks just before it takes hold of its element', 3],
      ['waits for the answer', 64],
    ])('is of that one when each of them %s', (_, later) => {
      ask(FIRST, 1000);
      plays('m1', 'one', 1000 + later);
      ask(SECOND, 1300);
      plays('m2', 'two', 1300 + later);
      // The first may have asked for the other one as well.
      expect(owners()).toEqual({ one: 'm1-1', two: ['m1-1', 'm2-1'] });
    });

    it('may be of any when they begin at once', () => {
      ask(FIRST, 1000);
      ask(SECOND, 1001);
      plays('m1', 'one', 1003);
      plays('m2', 'two', 1004);
      const both = ['m1-1', 'm2-1'];
      expect(owners()).toEqual({ one: both, two: both });
    });

    it('may be of any when it is not certain what they began with', () => {
      ask(FIRST, 1000);
      // The first player takes hold of its element only when it has a quality.
      ask('https://cdn.test/quality/video.m3u8', 1300);
      ask(SECOND, 1040);
      plays('m2', 'two', 1045);
      plays('m1', 'one', 1365);
      expect(owners()).toMatchObject({ one: ['m2-1', 'm1-1'] });
    });
  });

  describe('a playlist that is asked for again when another player begins', () => {
    const LESSON = 'https://cdn.test/lesson/master.m3u8';
    const CLIP_STREAM = 'https://cdn.test/clip/master.m3u8';
    const ownerOf = (address: string) => {
      const playlist = log.playlists().find(({ url }) => url === address);
      return playlist?.content?.element ?? playlist?.possible.map(({ element }) => element);
    };

    it('was loaded in advance for that player', () => {
      plays('clip', 'one', 0);
      log.noteRequest(CLIP_STREAM, 10);
      log.noteRequest(LESSON, 300);
      // One player is all there is so far.
      expect(ownerOf(LESSON)).toBe('clip');
      plays('lesson', 'two', 600);
      expect(ownerOf(LESSON)).toEqual(['clip', 'lesson']);
      log.noteRequest(LESSON, 610);
      expect(ownerOf(LESSON)).toBe('lesson');
      expect(ownerOf(CLIP_STREAM)).toBe('clip');
    });

    it('also when the other one began just before the page asked first', () => {
      plays('clip', 'one', 0);
      log.noteRequest(LESSON, 8);
      log.noteRequest(CLIP_STREAM, 10);
      plays('lesson', 'two', 600);
      log.noteRequest(LESSON, 595);
      expect(ownerOf(LESSON)).toBe('lesson');
    });

    it('also when the video is named near both', () => {
      plays('m1', 'first', 100, [LESSON_1]);
      log.noteRequest(master(LESSON_1), 400);
      plays('m2', 'second', 900, [LESSON_1]);
      log.noteRequest(master(LESSON_1), 905);
      expect(owners()).toEqual({ b7Kq: 'm2-1' });
    });

    it('has nothing to do with a player that is there for long', () => {
      plays('older', 'one', 0);
      log.noteRequest(LESSON, 9600);
      plays('lesson', 'two', 10_000);
      log.noteRequest(LESSON, 10_300);
      expect(ownerOf(LESSON)).toBe('lesson');
    });

    it('may be of either when that is some time after it began', () => {
      plays('clip', 'one', 0);
      log.noteRequest(LESSON, 300);
      plays('lesson', 'two', 600);
      log.noteRequest(LESSON, 1000);
      expect(ownerOf(LESSON)).toEqual(['clip', 'lesson']);
    });

    it('stays with the first when the new player asked for something else', () => {
      plays('live', 'one', 0);
      log.noteRequest(LESSON, 300);
      plays('clip', 'two', 1000);
      log.noteRequest(CLIP_STREAM, 1005);
      // A live playlist is loaded every few seconds.
      log.noteRequest(LESSON, 1010);
      expect(ownerOf(LESSON)).toBe('live');
    });

    it('is of the new player when that took the place of the other', () => {
      plays('m1', 'one', 100);
      log.noteRequest(LESSON, 105);
      log.noteGone('m1', 890);
      plays('m2', 'two', 900);
      expect(ownerOf(LESSON)).toEqual(['m1', 'm2']);
      log.noteRequest(LESSON, 1300);
      expect(ownerOf(LESSON)).toBe('m2');
    });

    it('stays with the first when that alone can have asked before', () => {
      plays('live', 'one', 0);
      log.noteRequest(LESSON, 300);
      plays('clip', 'two', 6000);
      log.noteRequest(LESSON, 6005);
      expect(ownerOf(LESSON)).toBe('live');
    });
  });

  describe('a quality that is asked for shortly before the next video begins', () => {
    /** Nothing in this address says that it is a quality. */
    const quality = (name: string) => `https://cdn.test/${name}/video.m3u8`;
    const NEXT = 'https://cdn.test/second/master.m3u8';
    const ownerOf = (address: string) => {
      const { content, possible = [] } = log.playlists().find(({ url }) => url === address) ?? {};
      return content?.play ?? possible.map(({ play }) => play);
    };
    /** Another player takes the place of the first, or the same one goes on. */
    const goesOn = (element: string, at: number) => {
      if (element !== 'm1') log.noteGone('m1', at);
      plays(element, 'two', at);
    };

    it.each([
      ['m1', 2],
      ['m2', 1],
    ])('is not of that one, which began with another playlist (%s)', (element, play) => {
      plays('m1', 'one', 0);
      log.noteRequest(quality('medium'), 58_500);
      log.noteRequest(quality('high'), 59_600);
      // This player waits for its playlist before it takes hold of the element.
      log.noteRequest(NEXT, 60_000, false, 60_300);
      goesOn(element, 60_310);
      log.noteRequest(quality('low'), 60_320);
      expect(ownerOf(quality('medium'))).toEqual([1]);
      expect(ownerOf(quality('high'))).toEqual([1]);
      expect(ownerOf(NEXT)).toBe(play);
      expect(ownerOf(quality('low'))).toBe(play);
    });

    it.each([
      ['m1', 2],
      ['m2', 1],
    ])('is not of that one, which asks for a playlist when it begins (%s)', (element, play) => {
      plays('m1', 'one', 0);
      log.noteRequest(quality('medium'), 58_500, false, 58_600);
      log.noteRequest(quality('high'), 59_600, false, 59_700);
      goesOn(element, 60_000);
      log.noteRequest(NEXT, 60_002, false, 60_300);
      log.noteRequest(quality('low'), 60_310);
      expect(ownerOf(quality('medium'))).toEqual([1]);
      expect(ownerOf(quality('high'))).toEqual([1]);
      expect(ownerOf(NEXT)).toBe(play);
      expect(ownerOf(quality('low'))).toBe(play);
    });

    it('is of the video that began a moment ago when the element soon goes on again', () => {
      log.noteRequest('https://cdn.test/first/master.m3u8', 90, false, 98);
      plays('m1', 'one', 100);
      log.noteRequest(quality('low'), 102, false, 110);
      log.noteRequest(quality('high'), 330, false, 340);
      log.noteRequest(NEXT, 385, false, 395);
      plays('m1', 'two', 400);
      log.noteRequest(quality('next'), 402);
      expect(owners()).toEqual({ fir: 'm1-1', low: 'm1-1', hig: 'm1-1', sec: 'm1-2', nex: 'm1-2' });
    });

    it('is told apart by its name when its answer comes just as the next video begins', () => {
      plays('m1', 'one', 0);
      log.noteRequest(rendition('high'), 59_900, false, 59_990);
      plays('m1', 'two', 60_000);
      log.noteRequest(master(LESSON_2), 60_002);
      expect(owners()).toEqual({ hig: ['m1-1'], d4Lp: 'm1-2' });
    });
  });

  it('goes on with a player that takes the place of one with the same stream', () => {
    const load = (at: number) => {
      log.noteRequest('https://cdn.test/one/master.m3u8', at, false, at + 150);
      log.noteRequest('https://cdn.test/one/rendition_720.m3u8', at + 152, false, at + 300);
    };
    plays('m1', 'one', 100);
    load(108);
    log.noteGone('m1', 400);
    plays('m2', 'two', 400);
    load(408);
    expect(log.playlists().map(({ content }) => content?.element)).toEqual(['m2', 'm2']);
  });

  describe('what a player asks for before its element is on the page', () => {
    const file = (path: string) => `https://cdn.test/${path}.m3u8`;
    const ownerOf = (path: string) => {
      const playlist = log.playlists().find(({ url }) => url === file(path));
      return playlist?.content?.element ?? playlist?.possible.map(({ element }) => element);
    };

    /** The names of qualities, and how long after the first request the element comes to the page. */
    const cases = ['720p', 'rendition_720', 'video/720p/index'].flatMap((name) =>
      [5, 64, 150, 1500].map((after) => [name, after] as const),
    );

    it.each(cases)('is the stream and its quality (%s, %i ms later)', (name, after) => {
      plays('m1', 'one', 100);
      log.noteRequest(file('one/master'), 102, false, 160);
      log.noteRequest(file(`one/${name}`), 162, false, 220);
      log.noteRequest(file('two/master'), 20_000, false, 20_060);
      log.noteRequest(file(`two/${name}`), 20_062, false, 20_120);
      log.noteGone('m1', 20_000 + after);
      plays('m2', 'two', 20_000 + after);
      expect(ownerOf('two/master')).toBe('m2');
      expect(ownerOf(`two/${name}`)).toBe('m2');
      expect(ownerOf('one/master')).toBe('m1');
      expect(ownerOf(`one/${name}`)).toBe('m1');
    });

    it('is not what the player before asked for just then', () => {
      plays('m1', 'one', 100);
      log.noteRequest(file('one/master'), 102, false, 160);
      log.noteRequest(file('one/1080p'), 19_900, false, 19_950);
      log.noteRequest(file('two/master'), 20_000, false, 20_060);
      log.noteGone('m1', 20_064);
      plays('m2', 'two', 20_064);
      expect(ownerOf('two/master')).toBe('m2');
      expect(ownerOf('one/1080p')).toEqual(['m1']);
    });
  });

  describe('a stream whose own playlist is named like a quality', () => {
    const stream = (name: string) => `https://cdn.test/${name}/variant.m3u8`;
    /** When the page asks for the second one, when the answer is there, and when a player has it. */
    const orders: Array<[string, number, number, number]> = [
      ['just before it takes hold of the element', 59_998, 60_060, 60_000],
      ['and waits for that', 59_900, 59_996, 60_000],
      ['once it has the element', 60_008, 60_070, 60_000],
    ];

    it.each(orders)('is of the player that asks for it %s', (_, at, answeredAt, startedAt) => {
      log.noteRequest(stream('one'), 98, false, 160);
      plays('m1', 'one', 100);
      log.noteRequest(stream('two'), at, false, answeredAt);
      plays('m1', 'two', startedAt);
      expect(owners()).toEqual({ one: 'm1-1', two: 'm1-2' });
    });

    it.each(orders)(
      'also when that before came from elsewhere (%s)',
      (_, at, answeredAt, start) => {
        log.noteRequest(master(LESSON_1), 98, false, 160);
        plays('m1', 'one', 100);
        log.noteRequest(stream('two'), at, false, answeredAt);
        plays('m2', 'two', start);
        expect(owners()).toEqual({ b7Kq: 'm1-1', two: 'm2-1' });
      },
    );

    it('has qualities with other names', () => {
      log.noteRequest(stream('one'), 98, false, 130);
      plays('m1', 'one', 100);
      log.noteRequest('https://cdn.test/one-high/video.m3u8', 132, false, 160);
      log.noteRequest(stream('two'), 59_998, false, 60_030);
      plays('m1', 'two', 60_000);
      log.noteRequest('https://cdn.test/two-high/video.m3u8', 60_032, false, 60_060);
      expect(log.playlists().map(({ content }) => content?.play)).toEqual([1, 1, 2, 2]);
    });
  });

  it('knows what a player waited for, however long that took', () => {
    log.noteRequest(master(LESSON_1), 90, false, 98);
    plays('m1', 'one', 100);
    log.noteRequest(master(LESSON_2), 600, false, 1700);
    plays('m1', 'two', 1705);
    expect(owners()).toEqual({ b7Kq: 'm1-1', d4Lp: 'm1-2' });
  });

  it('says that either may have asked when a new player next to another begins', () => {
    plays('older', 'one', 0);
    log.noteRequest(master(LESSON_1), 50, false, 95);
    log.noteRequest(master(LESSON_2), 60, false, 96);
    plays('m1', 'two', 100);
    plays('m2', 'three', 101);
    const all = ['older-1', 'm1-1', 'm2-1'];
    expect(owners()).toEqual({ b7Kq: all, d4Lp: all });
  });

  describe('a player that has all of its video', () => {
    const possible = (name: string) => (owners() as Record<string, unknown>)[name];
    const finished = () =>
      log.playlists().map(({ finished: players }) => players.map(({ element }) => element));

    it('did not ask for more, so another one did', () => {
      plays('m1', 'one', 100);
      plays('m2', 'two', 1000);
      log.noteRequest(rendition('one'), 1100);
      expect(possible('one')).toEqual(['m1-1', 'm2-1']);
      log.noteLoaded('m1', true, 600);
      expect(possible('one')).toBe('m2-1');
      expect(finished()).toEqual([['m1']]);
    });

    it('may have asked before it had it', () => {
      plays('m1', 'one', 100);
      plays('m2', 'two', 120);
      log.noteRequest(rendition('one'), 130);
      log.noteLoaded('m1', true, 600);
      expect(possible('one')).toEqual(['m1-1', 'm2-1']);
      expect(finished()).toEqual([[]]);
    });

    it('is told apart also when another one asks long after it began', () => {
      plays('m1', 'one', 100);
      plays('m2', 'two', 120);
      log.noteLoaded('m1', true, 600);
      log.noteRequest(rendition('one'), 30_000);
      // The page may have loaded something in advance: it is no more than possible.
      expect(possible('one')).toEqual(['m2-1']);
      expect(finished()).toEqual([['m1']]);
    });

    it('asks again when it goes on to something else, or gives up what it had', () => {
      plays('m1', 'one', 100);
      log.noteLoaded('m1', true, 600);
      plays('m1', 'two', 5000);
      log.noteRequest(rendition('one'), 5100);
      expect(possible('one')).toBe('m1-2');
      log.noteLoaded('m1', true, 6000);
      log.noteLoaded('m1', false, 9000);
      log.noteRequest(rendition('two'), 9100);
      expect(possible('two')).toEqual(['m1-2']);
    });

    it('is not ruled out when no other player is left', () => {
      plays('m1', 'one', 100);
      log.noteLoaded('m1', true, 600);
      log.noteRequest(rendition('one'), 900);
      expect(possible('one')).toBe('m1-1');
      expect(finished()).toEqual([[]]);
    });
  });

  it('knows the player also when that loads its video several times', () => {
    for (const [play, at] of [100, 300, 500].entries()) {
      log.noteRequest(master(LESSON_1), at - 10);
      plays('m1', `blob-${play}`, at, [LESSON_1]);
      log.noteRequest(rendition(`r${play}`), at + 10);
    }
    expect(owners()).toEqual({ b7Kq: 'm1-3', r0x: 'm1-1', r1x: 'm1-2', r2x: 'm1-3' });
  });

  it('leaves a repeated request with the player it was for', () => {
    plays('m1', 'one', 100);
    log.noteRequest(master(LESSON_1), 110);
    log.noteGone('m1', 9000);
    plays('m2', 'two', 9000);
    log.noteRequest(master(LESSON_2), 9010);
    // The page asks for the lesson before once more, just after the next has begun.
    log.noteRequest(master(LESSON_1), 10_500);
    expect(owners()).toEqual({ b7Kq: 'm1-1', d4Lp: 'm2-1' });
  });

  it('gives it to a new player that shows the same video again', () => {
    plays('m1', 'one', 100);
    log.noteRequest(master(LESSON_1), 110);
    log.noteGone('m1', 9000);
    plays('m2', 'two', 9000);
    log.noteRequest(master(LESSON_2), 9010);
    log.noteGone('m2', 20_000);
    plays('m3', 'three', 20_000);
    log.noteRequest(master(LESSON_1), 20_010);
    log.noteRequest(rendition('new'), 20_050);
    expect(owners()).toEqual({ b7Kq: 'm3-1', d4Lp: 'm2-1', new: 'm3-1' });
  });

  it('leaves it with the player that asked again just before another took its place', () => {
    plays('m1', 'one', 200);
    log.noteRequest(master(LESSON_1), 100);
    log.noteRequest(master(LESSON_1), 9780);
    log.noteRequest(master(LESSON_2), 9880);
    log.noteGone('m1', 9881);
    plays('m2', 'two', 9883);
    log.noteRequest(rendition('new'), 10_040);
    expect(owners()).toEqual({ b7Kq: 'm1-1', d4Lp: 'm2-1', new: 'm2-1' });
  });

  it('gives it to the player that is still there when several say that they show the video', () => {
    plays('m1', 'one', 100, [LESSON_1]);
    log.noteRequest(master(LESSON_1), 110);
    // The page puts a new player in the place of the first, whose end is noticed a little later.
    plays('m2', 'two', 400, [LESSON_1]);
    log.noteRequest(master(LESSON_1), 600);
    expect(owners()).toEqual({ b7Kq: ['m1-1', 'm2-1'] });
    log.noteGone('m1', 680);
    expect(owners()).toEqual({ b7Kq: 'm2-1' });
  });

  it('notes a request once, however often the browser lists it', () => {
    const url = master(LESSON_1);
    log.noteRequest(url, 10);
    log.noteRequest(url, 10);
    log.noteRequest(url, 900);
    expect(log.playlists()).toHaveLength(1);
    expect(log.playlists()[0]).toMatchObject({ url, times: [10, 900] });
  });

  it('stays small on pages that play for hours', () => {
    for (let index = 0; index < 2000; index += 1) {
      plays('m1', `blob-${index}`, index * 1000);
      log.noteRequest(rendition(`r${index}`), index * 1000 + 5);
    }
    expect(log.size).toBeLessThanOrEqual(500);
    expect(owners()).toMatchObject({ r19: 'm1-2000' });
  });
});
