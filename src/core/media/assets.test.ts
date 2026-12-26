import { describe, expect, it } from 'vitest';
import { groupAssets, membersOf, worthKeeping, type Asset } from './assets';
import { associate } from './association';
import { emptyCandidate, type MediaCandidate } from './candidate';
import { classifyCandidate } from './classify';
import { createRecord, mergeRecord } from './records';
import { applyStreamAnalysis } from '../streaming/apply';
import type { MediaRecord, StreamAnalysis } from './types';

let clock = 0;
function media(url: string, overrides: Partial<MediaCandidate> = {}) {
  const found = classifyCandidate({ ...emptyCandidate(url, 'dom'), ...overrides });
  if (found.kind !== 'media') throw new Error('expected media');
  return found;
}
const META = { tabId: 1, pageKey: 'page-1', pageUrl: 'https://a.test/', pageTitle: 'A', now: 1 };
/** A record as the store keeps it, found on `page`. */
const record = (url: string, overrides: Partial<MediaCandidate> = {}, page = 'page-1') =>
  createRecord(media(url, overrides), { ...META, pageKey: page, now: ++clock });
const classified = (url: string, element: string) =>
  media(url, { domSource: 'video', elementKey: element, play: 1 });

/** A file or stream that an element plays by its address. */
const played = (url: string, element: string, overrides: Partial<MediaCandidate> = {}) =>
  record(url, { domSource: 'video', elementKey: element, play: 1, ...overrides });
const track = (url: string, element: string) =>
  record(url, { domSource: 'track', elementKey: element, play: 1 });
const player = (element: string, title: string | null) =>
  record(`blob:https://a.test/${element}`, {
    domSource: 'video',
    elementKey: element,
    play: 1,
    title,
    player: { started: true, encrypted: false, mediaSource: true, audio: false },
  });
const stream = (name: string, element?: string) =>
  record(`https://stream.video.test/${name}.m3u8`, {
    method: 'resource-timing',
    ...(element ? { elementKey: element, play: 1 } : {}),
  });
/** One of its qualities, whose address the service makes anew for each answer. */
const quality = (ticket: string) =>
  record(
    `https://manifest-east.video.test/v1/${ticket.padEnd(24, 'x7')}/rendition.m3u8?signature=${ticket}`,
    { method: 'network' },
  );

/** The records after the page's own rules have tied them together. */
const tied = (...records: MediaRecord[]) => {
  const changes = associate(records);
  return records.map((one) => changes.get(one.id) ?? one);
};
const nameOf = (one: MediaRecord) => one.title ?? one.filename;
const outline = ({ primary, player, alternatives, subtitles, cover, parts }: Asset) => ({
  primary: nameOf(primary),
  ...(player ? { player: nameOf(player) } : {}),
  ...(alternatives.length > 0 ? { alternatives: alternatives.map(nameOf) } : {}),
  ...(subtitles.length > 0 ? { subtitles: subtitles.map(nameOf) } : {}),
  ...(cover ? { cover: nameOf(cover) } : {}),
  ...(parts.length > 0 ? { parts: parts.length } : {}),
});
const outlines = (records: MediaRecord[]) => groupAssets(records).assets.map(outline);

const ANALYSIS: StreamAnalysis = {
  protocol: 'hls',
  live: false,
  encrypted: false,
  encryption: null,
  duration: 600,
  video: [
    {
      id: 'v1',
      type: 'video',
      label: '720p',
      uri: 'https://manifest-east.video.test/one/rendition.m3u8?signature=1',
      width: 1280,
      height: 720,
      bitrate: 1_000_000,
      codecs: null,
      mime: 'video/mp4',
      language: null,
      hasMuxedAudio: true,
      audioGroupId: null,
      estimatedSize: 75_000_000,
      isDefault: true,
    },
  ],
  audio: [],
  subtitles: [],
};

const LESSON = 'b7Kq02mZxW9sLessonOne';
const NEXT = 'd4Lp91cYtV5rLessonTwo';

describe('groupAssets', () => {
  it('lists a stream once, with its player and qualities beneath it', () => {
    const records = tied(
      player('m1', 'Lesson 1'),
      stream(LESSON, 'm1'),
      quality('one'),
      quality('two'),
    );
    expect(outlines(records)).toEqual([{ primary: 'Lesson 1', player: 'Lesson 1', parts: 2 }]);
  });

  it('leaves the player of an earlier video on its own', () => {
    const [, first] = tied(player('m1', 'Lesson 1'), stream(LESSON, 'm1'));
    const next = { ...player('m1', 'Lesson 2'), playback: 'another' };
    expect(outlines(tied(next, first!))).toEqual([
      { primary: 'Lesson 2' },
      { primary: 'Lesson 1' },
    ]);
  });

  it('keeps qualities apart when nothing says whose they are', () => {
    const records = tied(stream(LESSON), stream(NEXT), quality('one'));
    const { assets, unassigned } = groupAssets(records);
    expect(assets).toHaveLength(2);
    expect(unassigned).toHaveLength(1);
    // The same when their stream is not in the list, as after it was removed.
    const [, part] = tied(stream(LESSON), quality('two'));
    expect(groupAssets([part!])).toMatchObject({ assets: [], unassigned: [{ id: part!.id }] });
  });

  it('puts the formats and subtitles of one element under the file that comes first', () => {
    const records = [
      played('https://a.test/film.mp4', 'm1'),
      played('https://a.test/film.webm', 'm1'),
      track('https://a.test/film.en.vtt', 'm1'),
      track('https://a.test/film.de.vtt', 'm1'),
    ];
    expect(outlines(records)).toEqual([
      {
        primary: 'film.mp4',
        alternatives: ['film.webm'],
        subtitles: ['film.en.vtt', 'film.de.vtt'],
      },
    ]);
  });

  it('gives the same entry whichever player of a file reported last', () => {
    // One player shows the MP4 file. Another offers it next to a WebM file with subtitles.
    const alone = classified('https://a.test/film.mp4', 'm1');
    const offered = classified('https://a.test/film.mp4', 'm2');
    const rest = [played('https://a.test/film.webm', 'm2'), track('https://a.test/film.vtt', 'm2')];
    for (const [first, then] of [
      [alone, offered],
      [offered, alone],
    ] as const) {
      const film = mergeRecord(createRecord(first, META), then, 2);
      for (const records of [
        [film, ...rest],
        [...rest, film],
      ]) {
        expect(outlines(records)).toEqual([
          { primary: 'film.mp4', alternatives: ['film.webm'], subtitles: ['film.vtt'] },
        ]);
      }
    }
  });

  describe('a file that several videos name', () => {
    const STAND_IN = 'https://a.test/not-supported.mp4';
    const shared = (...elements: string[]) =>
      elements
        .slice(1)
        .reduce(
          (record, element) => mergeRecord(record, classified(STAND_IN, element), 2),
          played(STAND_IN, elements[0]!),
        );
    const video = (name: string, element: string) => played(`https://a.test/${name}`, element);

    it('stands for itself, as it tells nothing about any of them', () => {
      const records = [
        shared('m1', 'm2', 'm3'),
        video('one.webm', 'm1'),
        track('https://a.test/one.vtt', 'm1'),
        video('two.webm', 'm2'),
        video('two.ogv', 'm2'),
        video('three.webm', 'm3'),
      ];
      expect(outlines(records)).toEqual([
        { primary: 'not-supported.mp4' },
        { primary: 'one.webm', subtitles: ['one.vtt'] },
        { primary: 'two.webm', alternatives: ['two.ogv'] },
        { primary: 'three.webm' },
      ]);
    });

    it('is one of them when the others offer no other file, or the same ones', () => {
      expect(outlines([shared('m1', 'm2', 'm3'), video('one.webm', 'm2')])).toEqual([
        { primary: 'not-supported.mp4', alternatives: ['one.webm'] },
      ]);
      const both = mergeRecord(
        video('one.webm', 'm2'),
        classified('https://a.test/one.webm', 'm1'),
        2,
      );
      for (const records of [
        [shared('m1', 'm2'), both],
        [both, shared('m1', 'm2')],
      ]) {
        expect(outlines(records)).toEqual([
          { primary: 'not-supported.mp4', alternatives: ['one.webm'] },
        ]);
      }
    });
  });

  describe('a stream that a script plays, named by the page with a file for other browsers', () => {
    const named = () => [
      player('m1', 'Lesson 1'),
      played('https://a.test/lesson-1.mp4', 'm1', { domSource: 'source' }),
      played(`https://stream.video.test/${LESSON}.m3u8`, 'm1', { domSource: 'source' }),
    ];
    const read = (one: MediaRecord, changes: Partial<StreamAnalysis>) =>
      applyStreamAnalysis(one, { ...ANALYSIS, ...changes });

    it('stands for the file, as it is what the player shows', () => {
      expect(outlines(tied(...named()))).toEqual([
        { primary: 'Lesson 1', player: 'Lesson 1', alternatives: ['lesson-1.mp4'] },
      ]);
    });

    it('still does when the player tries one format after the other', () => {
      const [, file, first] = named() as [MediaRecord, MediaRecord, MediaRecord];
      const second = played('https://a.test/lesson-1.mpd', 'm1', { domSource: 'source' });
      const tries = (one: MediaRecord, play: number) =>
        mergeRecord(
          one,
          media(one.url, { method: 'resource-timing', elementKey: 'm1', play }),
          ++clock,
        );
      const shows = { ...player('m1', 'Lesson 1'), playback: tries(first, 3).playback! };
      expect(outlines(tied(shows, file, tries(first, 2), tries(second, 3)))).toEqual([
        {
          primary: 'Lesson 1',
          player: 'Lesson 1',
          alternatives: ['lesson-1.mp4', `${LESSON}.m3u8`],
        },
      ]);
    });

    it('gives way to the file when the server refuses it', () => {
      const [shows, file, lesson] = tied(...named()) as [MediaRecord, MediaRecord, MediaRecord];
      const failure = {
        reason: 'refused',
        status: 403,
        origin: null,
        access: true,
        at: 1,
      } as const;
      const refused: MediaRecord = {
        ...lesson,
        stream: { ...lesson.stream!, state: 'failed', error: 'Refused', failure },
      };
      expect(outlines([shows, file, refused])).toEqual([
        { primary: 'lesson-1.mp4', player: 'Lesson 1', alternatives: ['Lesson 1'] },
      ]);
    });

    it('is another video when the player is longer, and so may the file be', () => {
      const [shows, file, lesson] = named() as [MediaRecord, MediaRecord, MediaRecord];
      const records = tied({ ...shows, duration: 845 }, file, read(lesson, { duration: 600 }));
      expect(outlines(records)).toEqual([
        { primary: 'Lesson 1' },
        { primary: 'lesson-1.mp4', alternatives: [`${LESSON}.m3u8`] },
      ]);
    });
  });

  it('puts the format first that plays almost everywhere, then the larger picture', () => {
    const files = [
      played('https://a.test/film.webm', 'm1', { height: 1080 }),
      played('https://a.test/small.mp4', 'm1', { height: 360 }),
      played('https://a.test/large.mp4', 'm1', { height: 720 }),
    ];
    expect(outlines(files)).toEqual([
      { primary: 'large.mp4', alternatives: ['film.webm', 'small.mp4'] },
    ]);
  });

  it('does not join files because they are named alike, or shown one after the other', () => {
    const alike = [
      played('https://a.test/film.mp4', 'm1'),
      played('https://a.test/film.webm', 'm2'),
      record('https://b.test/film.mp4', { domSource: 'link' }),
    ];
    expect(outlines(alike)).toHaveLength(3);
    const playlist = [
      played('https://a.test/one.mp3', 'm1'),
      played('https://a.test/two.mp3', 'm1', { play: 2 }),
    ];
    expect(outlines(playlist)).toHaveLength(2);
  });

  it('does not join what two pages show in elements of the same number', () => {
    const records = [
      played('https://a.test/one.mp4', 'm1'),
      record(
        'https://a.test/two.webm',
        { domSource: 'video', elementKey: 'm1', play: 1 },
        'page-2',
      ),
    ];
    expect(outlines(records)).toHaveLength(2);
  });

  it('does not take a player of the open page for that of an earlier one', () => {
    const [, before] = tied(player('m1', 'Lesson 1'), stream(LESSON, 'm1'));
    // The next page numbers its elements from the start again.
    const next = { ...player('m1', 'Lesson 2'), pageKey: 'page-2' };
    expect(before && outlines([before, next])).toEqual([
      { primary: 'Lesson 1' },
      { primary: 'Lesson 2' },
    ]);
    // A page that only changes its address keeps its elements, and what they play.
    const still = { ...player('m1', 'Lesson 1'), pageKey: 'page-1#1' };
    expect(before && outlines([before, still])).toEqual([
      { primary: 'Lesson 1', player: 'Lesson 1' },
    ]);
  });

  it('finds the subtitles of a stream through its player', () => {
    const records = tied(
      player('m1', 'Lesson 1'),
      stream(LESSON, 'm1'),
      track('https://a.test/lesson-1.vtt', 'm1'),
    );
    expect(outlines(records)).toEqual([
      { primary: 'Lesson 1', player: 'Lesson 1', subtitles: ['lesson-1.vtt'] },
    ]);
  });

  it('puts a cover picture under its video, unless several share it', () => {
    const cover = 'https://a.test/cover.jpg';
    const image = record(cover, { domSource: 'img' });
    const film = played('https://a.test/film.mp4', 'm1', { thumbnailUrl: cover });
    expect(outlines([image, film])).toEqual([{ primary: 'film.mp4', cover: 'cover.jpg' }]);
    const second = played('https://a.test/other.mp4', 'm2', { thumbnailUrl: cover });
    expect(outlines([image, film, second])).toHaveLength(3);
  });

  it('puts the qualities of a stream under the file that stands for both', () => {
    const records = tied(
      played(`https://stream.video.test/${LESSON}.m3u8`, 'm1', { title: 'Lesson 1' }),
      played('https://a.test/lesson-1.mp4', 'm1', { title: 'Lesson 1' }),
      quality('one'),
    );
    const { assets, unassigned } = groupAssets(records);
    expect(assets.map(outline)).toEqual([
      { primary: 'Lesson 1', alternatives: ['Lesson 1'], parts: 1 },
    ]);
    expect(unassigned).toEqual([]);
  });

  it('keeps every record, each in one place', () => {
    const records = tied(
      player('m1', 'Lesson 1'),
      stream(LESSON, 'm1'),
      quality('one'),
      played('https://a.test/film.mp4', 'm2'),
      played('https://a.test/film.webm', 'm2'),
      track('https://a.test/film.vtt', 'm2'),
      record('https://a.test/photo.jpg', { domSource: 'img' }),
    );
    const { assets, unassigned } = groupAssets(records);
    const ids = [...assets.flatMap(membersOf), ...unassigned].map((one) => one.id);
    expect(ids).toHaveLength(records.length);
    expect(new Set(ids)).toEqual(new Set(records.map((one) => one.id)));
  });

  it('still finds the subtitles of a stream when its player is gone', () => {
    const records = tied(
      player('m1', 'Lesson 1'),
      stream(LESSON, 'm1'),
      track('https://a.test/lesson-1.vtt', 'm1'),
    );
    expect(outlines(records.slice(1))).toEqual([
      { primary: 'Lesson 1', subtitles: ['lesson-1.vtt'] },
    ]);
  });

  describe('a player that has not started', () => {
    const COVER = 'https://a.test/covers/landing.jpg';
    const video = (name: string, element: string) =>
      played(`https://a.test/${name}.webm`, element, { title: name, thumbnailUrl: COVER });
    const waiting = (element: string) =>
      record('https://a.test/', {
        domSource: 'video',
        elementKey: element,
        play: 1,
        title: `Player ${element}`,
        thumbnailUrl: COVER,
        player: { started: false, encrypted: false, mediaSource: false, audio: false },
      });
    const picture = () => record(COVER, { domSource: 'img', title: 'Cover' });

    it('is put under the video that it stands for, whose cover it shows', () => {
      // Wikipedia replaces each video by an empty player until the user starts it.
      expect(outlines([video('landing', 'm1'), waiting('m2'), picture()])).toEqual([
        { primary: 'landing', player: 'Player m2', cover: 'Cover' },
      ]);
    });

    it('stays when several videos or players show the same picture', () => {
      expect(outlines([video('one', 'm1'), video('two', 'm2'), waiting('m3')])).toHaveLength(3);
      expect(outlines([video('one', 'm1'), waiting('m2'), waiting('m3')])).toHaveLength(3);
      expect(outlines([waiting('m1'), picture()])).toEqual([
        { primary: 'Player m1', cover: 'Cover' },
      ]);
      // Players, of which one may play: they can be of two videos.
      const playing = player('m1', 'Streaming');
      expect(outlines([{ ...playing, thumbnailUrl: COVER }, waiting('m2')])).toHaveLength(2);
      expect(outlines([waiting('m1'), waiting('m2')])).toHaveLength(2);
    });
  });

  it('takes no more work for each record when there are thousands', () => {
    /** How often each of `count` records is looked at. A time limit would depend on the computer. */
    const looksPerRecord = (count: number) => {
      let looks = 0;
      const records = Array.from({ length: count }, (_, index) => {
        const file = `https://a.test/${index % 2 ? 'webm' : 'mp4'}/${index}.mp4`;
        return new Proxy(played(file, `m${index >> 1}`), {
          get: (target, key) => {
            looks += 1;
            return Reflect.get(target, key) as unknown;
          },
        });
      });
      expect(groupAssets(records).assets).toHaveLength(count / 2);
      return looks / count;
    };
    expect(looksPerRecord(6000)).toBeLessThan(looksPerRecord(60) * 1.2);
  });
});

describe('worthKeeping', () => {
  it('keeps a stream with its subtitles and facts, but not the addresses of its qualities', () => {
    const [lessonPlayer, lesson, subtitles, part] = tied(
      player('m1', 'Lesson 1'),
      stream(LESSON, 'm1'),
      track('https://a.test/lesson-1.vtt', 'm1'),
      quality('one'),
    );
    const read = applyStreamAnalysis(lesson!, ANALYSIS);
    const kept = worthKeeping([lessonPlayer!, read, subtitles!, part!]);
    expect(kept.map(nameOf)).toEqual(['Lesson 1', 'lesson-1.vtt']);
    expect(kept[0]).toMatchObject({
      duration: 600,
      height: 720,
      variants: [],
      stream: { protocol: 'hls', state: 'pending', analysis: null },
    });
    expect(JSON.stringify(kept)).not.toContain('manifest-east');
  });

  it('leaves out what cannot be saved, and what is of use only on its page', () => {
    const film = played('https://a.test/film.mp4', 'm1');
    const click = {
      ...record('https://a.test/click.mp3', { domSource: 'audio' }),
      size: 4000,
      methods: ['network' as const],
    };
    const failure = { status: 403, origin: null, access: true, at: 1 };
    const [refused] = tied(stream(LESSON));
    const records = [
      film,
      click,
      { ...played('https://a.test/hidden.mp4', 'm2'), hidden: true },
      { ...played('https://a.test/advert.mp4', 'm3'), likelyAd: true },
      record('https://a.test/photo.jpg', { domSource: 'img' }),
      track('https://a.test/other.vtt', 'm4'),
      player('m5', 'No source'),
      record('data:audio/wav;base64,UklGRg==', { domSource: 'audio' }),
      {
        ...refused!,
        stream: {
          ...refused!.stream!,
          state: 'failed' as const,
          failure: { ...failure, reason: 'refused' as const },
        },
      },
    ];
    expect(worthKeeping(records)).toEqual([film]);
  });
});
