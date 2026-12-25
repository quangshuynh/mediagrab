import { beforeEach, describe, expect, it } from 'vitest';
import { PlaybackLog } from './playback';

const LESSON_1 = 'b7Kq02mZxW9sLessonOne';
const LESSON_2 = 'd4Lp91cYtV5rLessonTwo';
const CLIP = 'c3Rt81nYvU6pSilentClip';
let answers = 0;
/** The address of a video's playlist. The service signs every one anew. */
const master = (id: string) => `https://stream.video.test/${id}.m3u8?token=t${++answers}`;
const rendition = (ticket: string) =>
  `https://manifest.video.test/v1/${ticket.padEnd(24, 'x7')}/rendition.m3u8`;

describe('PlaybackLog', () => {
  let log: PlaybackLog;
  /** An element streams through Media Source from `at` on (null: before the detector looked). */
  const plays = (element: string, blob: string, at: number | null, identifiers: string[] = []) =>
    log.noteElement(element, {
      addresses: [`blob:https://course.test/${blob}`],
      mediaSource: true,
      identifiers,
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
      log.noteElement('m1', { addresses, mediaSource: false, identifiers: [], at: 1 }).play;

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
      log.noteElement('m1', { addresses: [], mediaSource: false, identifiers: [], at: 100 });
      expect(plays('m1', 'one', 9000).startedAt).toBe(9000);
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

  it('names all players that may have asked when several did at once', () => {
    plays('m1', 'one', 100);
    plays('m2', 'two', 120);
    log.noteRequest(master(LESSON_1), 130);
    expect(owners()).toEqual({ b7Kq: ['m1-1', 'm2-1'] });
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
    log.noteRequest(master(LESSON_1), 405);
    expect(owners()).toEqual({ b7Kq: ['m1-1', 'm2-1'] });
    log.noteGone('m1', 480);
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
