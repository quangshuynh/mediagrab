import { describe, expect, it } from 'vitest';
import { associate, findParts, linkPlayers } from './association';
import { emptyCandidate, type MediaCandidate } from './candidate';
import { classifyCandidate } from './classify';
import { createRecord } from './records';
import type { MediaRecord, StreamAnalysis, StreamRendition } from './types';

let clock = 0;
function found(url: string, candidate: Partial<MediaCandidate> = {}): MediaRecord {
  const classified = classifyCandidate({ ...emptyCandidate(url, 'network'), ...candidate });
  if (classified.kind !== 'media') throw new Error('expected media');
  clock += 1;
  return createRecord(classified, {
    tabId: 1,
    pageKey: 'p',
    pageUrl: 'https://course.test/lesson/1',
    pageTitle: 'Lesson 1',
    now: clock,
  });
}

/** A player that streams through Media Source, titled by the page unless `title` is null. */
function player(key: string, title: string | null, more: Partial<MediaRecord> = {}): MediaRecord {
  const record = found(`blob:https://course.test/${key}`, {
    method: 'dom',
    domSource: 'video',
    elementKey: key,
    title,
    player: { started: true, encrypted: false, mediaSource: true, audio: false },
  });
  return { ...record, playback: `${key}-1`, ...more };
}

const rendition = (uri: string): StreamRendition => ({
  id: uri,
  type: 'video',
  label: '360p',
  uri,
  width: 640,
  height: 360,
  bitrate: 1,
  codecs: null,
  mime: 'video/mp4',
  language: null,
  hasMuxedAudio: true,
  audioGroupId: null,
  estimatedSize: null,
  isDefault: true,
});

function analysed(stream: MediaRecord, duration: number, uris: string[] = []): MediaRecord {
  const analysis: StreamAnalysis = {
    protocol: 'hls',
    live: false,
    encrypted: false,
    encryption: null,
    duration,
    video: (uris.length > 0 ? uris : [stream.url]).map(rendition),
    audio: [],
    subtitles: [],
  };
  return { ...stream, stream: { ...stream.stream!, state: 'ready', analysis } };
}

const LESSON = 'https://stream.video.test/b7Kq02mZxW9sLessonOne.m3u8';
const CLIP = 'https://stream.video.test/c3Rt81nYvU6pSilentClip.m3u8';
/** A playlist whose address the service makes anew for each answer. */
const quality = (ticket: string, name = 'rendition') =>
  `https://manifest-east.video.test/v1/${ticket.padEnd(24, 'x7')}/${name}.m3u8?cdn=a&signature=${ticket}`;

/** The address of a record, for expectations that are easy to read. */
const urlOf = (records: MediaRecord[], id: string) =>
  records.find((record) => record.id === id)?.url ?? id;

const linked = (records: MediaRecord[]) =>
  Object.fromEntries(
    [...linkPlayers(records)].map(([id, link]): [string, unknown] => [
      urlOf(records, id),
      link.by ? `${link.by}: ${link.players.join(' ')}` : link.players,
    ]),
  );

describe('linkPlayers', () => {
  it('does not tie a stream to a player that had all of its video by then', () => {
    const next = { ...found(LESSON), notFor: ['m2-1'] };
    expect(linked([player('m2', 'Clip'), next])).toEqual({});
    expect(linked([player('m1', 'Lesson'), player('m2', 'Clip'), next])).toEqual({
      [LESSON]: expect.stringContaining('only') as string,
    });
  });

  it('ties the only stream to the only player', () => {
    const lesson = player('m1', 'Lesson 1');
    expect(linked([lesson, found(LESSON)])).toEqual({ [LESSON]: `only: ${lesson.id}` });
  });

  it('names every player it could be instead of choosing one', () => {
    const [lesson, clip] = [player('m1', 'Lesson 1'), player('m2', null)];
    const possible = [lesson.id, clip.id];
    expect(linked([lesson, clip, found(LESSON), found(CLIP)])).toEqual({
      [LESSON]: possible,
      [CLIP]: possible,
    });
  });

  it('trusts what the page ties together', () => {
    const [lesson, clip] = [player('m1', 'Lesson 1'), player('m2', null)];
    const stream = { ...found(LESSON), playback: 'm1-1' };
    // The other stream is left with one player.
    expect(linked([lesson, clip, stream, found(CLIP)])).toEqual({
      [LESSON]: `page: ${lesson.id}`,
      [CLIP]: `only: ${clip.id}`,
    });
  });

  it('knows streams and players by their length once both are known', () => {
    const lesson = player('m1', 'Lesson 1', { duration: 724.3 });
    const clip = player('m2', null, { duration: 5.17 });
    const streams = [analysed(found(CLIP), 5), analysed(found(LESSON), 724)];
    expect(linked([lesson, clip, ...streams])).toEqual({
      [LESSON]: `length: ${lesson.id}`,
      [CLIP]: `length: ${clip.id}`,
    });
  });

  it('does not tie a stream to a player of another length, even if there is no other', () => {
    const clip = player('m1', null, { duration: 5.17 });
    expect(linked([clip, analysed(found(LESSON), 724)])).toEqual({});
    const wrongly = { ...analysed(found(LESSON), 724), playback: 'm1-1' };
    expect(linked([clip, wrongly])).toEqual({});
  });

  it('leaves two videos of one length undecided', () => {
    const players = [
      player('m1', 'Lesson 1', { duration: 12 }),
      player('m2', 'Lesson 2', { duration: 12 }),
    ];
    const streams = [analysed(found(LESSON), 12), analysed(found(CLIP), 12)];
    const possible = players.map((record) => record.id);
    expect(linked([...players, ...streams])).toEqual({ [LESSON]: possible, [CLIP]: possible });
  });

  it('does not choose between two streams that one player seems to have loaded', () => {
    // The page may have loaded the next lesson in advance.
    const lesson = player('m1', 'Lesson 1', { duration: 724 });
    const streams = [found(LESSON), found(CLIP)].map((stream) => ({ ...stream, playback: 'm1-1' }));
    expect(linked([lesson, ...streams])).toEqual({ [LESSON]: [lesson.id], [CLIP]: [lesson.id] });
    const read = [analysed(streams[0]!, 724), analysed(streams[1]!, 5)];
    expect(linked([lesson, ...read])).toEqual({ [LESSON]: `page: ${lesson.id}` });
  });

  it('knows a stream again that its player loads anew', () => {
    const lesson = player('m1', 'Lesson 1', { duration: 724 });
    const [, stream] = [lesson, analysed({ ...found(LESSON), playback: 'm1-1' }, 724)];
    const named = associate([lesson, stream]).get(stream.id)!;
    const again = { ...lesson, playback: 'm1-2' };
    expect(linked([again, named])).toEqual({ [LESSON]: `length: ${lesson.id}` });
    // The next lesson is no longer than this one, but it is called otherwise.
    const next = { ...again, title: 'Lesson 2' };
    expect(linkPlayers([next, named]).get(named.id)?.content).toBe('m1-1');
  });

  it('knows it again in the player that the page puts in the place of the one before', () => {
    const [before, now] = ['m1', 'm2'].map((key) => player(key, 'Lesson 1', { duration: 724 }));
    const stream = analysed({ ...found(LESSON), playback: 'm1-1' }, 724);
    const named = associate([before!, stream]).get(stream.id)!;
    expect(linked([now!, named])).toEqual({ [LESSON]: `length: ${now!.id}` });
    // These may show something else: another lesson, a clip, or one of two the same video.
    for (const players of [
      [player('m2', 'Lesson 2', { duration: 724 })],
      [player('m2', 'Lesson 1', { duration: 60 })],
      [now!, player('m3', 'Lesson 1', { duration: 724 })],
    ]) {
      expect(linkPlayers([...players, named]).get(named.id)?.content).toBe('m1-1');
    }
  });

  it('keeps players and streams of different documents apart', () => {
    const lesson = player('m1', 'Lesson 1', { documentId: 'top' });
    const advert = { ...found(CLIP), documentId: 'frame' };
    expect(linked([lesson, advert])).toEqual({});
  });
});

describe('associate', () => {
  /** What `associate` changed, applied. */
  const after = (records: MediaRecord[]) => {
    const changes = associate(records);
    return records.map((record) => changes.get(record.id) ?? record);
  };
  const titles = (records: MediaRecord[]) =>
    records.filter((record) => record.stream).map((record) => record.title);

  it('names a stream after its player, and follows a new title', () => {
    const lesson = player('m1', 'Lesson 1');
    const [, stream] = after([lesson, found(LESSON)]);
    expect(stream?.title).toBe('Lesson 1');
    expect(titles(after([{ ...lesson, title: 'Lesson 1: Welcome' }, stream!]))).toEqual([
      'Lesson 1: Welcome',
    ]);
  });

  it('takes a name back when another player turns up that it may belong to', () => {
    const lesson = player('m1', 'Lesson 1');
    const records = after([lesson, found(CLIP)]);
    expect(titles(records)).toEqual(['Lesson 1']);
    expect(titles(after([...records, player('m2', null)]))).toEqual([null]);
  });

  it('leaves a stream its name when the player goes on to the next video', () => {
    const lesson = player('m1', 'Lesson 1');
    const records = after([lesson, found(LESSON)]);
    const next = { ...records[0]!, playback: 'm1-2', title: 'Lesson 2' };
    const later = after([next, records[1]!, found(CLIP)]);
    expect(titles(later)).toEqual(['Lesson 1', 'Lesson 2']);
    // Nor does it follow what the player shows from now on.
    expect(titles(after([{ ...next, title: 'Lesson 2: Recap' }, ...later.slice(1)]))).toEqual([
      'Lesson 1',
      'Lesson 2: Recap',
    ]);
  });

  it('says of the stream of a preview that it is one', () => {
    const clip = player('m1', null, { preview: true, duration: 5 });
    const lesson = player('m2', 'Lesson 1', { duration: 724 });
    const records = after([clip, lesson, analysed(found(CLIP), 5), analysed(found(LESSON), 724)]);
    expect(records.filter((record) => record.stream).map((record) => record.preview)).toEqual([
      true,
      false,
    ]);
  });

  it('takes a stream for an advertisement only while its player is one', () => {
    const ads = (records: MediaRecord[]) =>
      records.filter((record) => record.stream).map((record) => record.likelyAd);
    // An advertisement plays before the lesson, in the same frame around the player.
    const covered = player('m1', 'Lesson 1', { likelyAd: true });
    const during = after([covered, { ...found(LESSON), playback: 'm1-1' }]);
    expect(ads(during)).toEqual([true]);
    const free = { ...covered, likelyAd: false };
    expect(ads(after([free, during[1]!]))).toEqual([false]);
    // The advertisement itself stays one when the player has gone on, or left.
    const next = { ...free, playback: 'm1-2' };
    expect(ads(after([next, during[1]!]))).toEqual([true]);
    expect(ads(after([during[1]!]))).toEqual([true]);
    // So does a stream that comes from an advertising service.
    const served = { ...found('https://ad.doubleclick.net/a.m3u8'), playback: 'm1-1' };
    expect(ads(after([free, after([covered, served])[1]!]))).toEqual([true]);
  });

  it('believes the element that plays a stream by its address', () => {
    const clip = { ...found(CLIP), domSources: ['video' as const], preview: true };
    expect(after([clip])[0]?.preview).toBe(true);
    // One that was only requested has nothing but its player to go by.
    expect(after([{ ...found(CLIP), preview: true }])[0]?.preview).toBe(false);
  });

  it('changes nothing when nothing is new', () => {
    const records = after([player('m1', 'Lesson 1'), found(LESSON), found(quality('one'))]);
    expect(associate(records).size).toBe(0);
  });
});

describe('findParts', () => {
  const parts = (records: MediaRecord[]) =>
    Object.fromEntries(
      [...findParts(records)].map(([id, part]): [string, unknown] => [
        urlOf(records, id),
        part.stream && records.find((record) => record.id === part.stream)?.url,
      ]),
    );

  it('goes by when the page asked for them, not by when MediaGrab learned of it', () => {
    // The browser told of the qualities at once, and the page of its stream only later.
    const qualities = ['a', 'b'].map((ticket, index) =>
      found(quality(ticket), { requestedAt: 5010 + index }),
    );
    const stream = found(LESSON, { requestedAt: 5000 });
    expect(stream.detectedAt).toBeGreaterThan(qualities[1]!.detectedAt);
    expect(Object.values(parts([...qualities, stream]))).toEqual([LESSON, LESSON]);
    // Qualities that were asked for before belong to something else.
    const next = found(CLIP, { requestedAt: 9000 });
    expect(Object.values(parts([...qualities, next]))).toEqual([]);
  });

  it('puts playlists that call themselves renditions under the stream before them', () => {
    const [one, two] = [quality('one'), quality('two')];
    expect(parts([found(LESSON), found(one), found(two)])).toEqual({
      [one]: LESSON,
      [two]: LESSON,
    });
  });

  it('knows the qualities of a stream by their kind of address, whatever they are called', () => {
    const own = [quality('a1', 'video'), quality('a2', 'video')];
    const seen = quality('b1', 'video');
    expect(parts([analysed(found(LESSON), 724, own), found(seen)])).toEqual({ [seen]: LESSON });
    // Before the stream was read there is no reason to think so.
    expect(parts([found(LESSON), found(seen)])).toEqual({});
  });

  it('goes by what a stream names once that was read, even if it is called a quality itself', () => {
    const stream = found('https://stream.video.test/b7Kq02mZxW9sLessonOne/variant.m3u8');
    const seen = quality('b1');
    expect(parts([stream, found(seen)])).toEqual({});
    const read = analysed(stream, 724, [quality('a1'), quality('a2')]);
    expect(parts([read, found(seen)])).toEqual({ [seen]: stream.url });
  });

  it('does not decide between two streams', () => {
    const one = quality('one');
    expect(parts([found(LESSON), found(CLIP), found(one)])).toEqual({ [one]: null });
  });

  it('decides between two streams by the player or the identifier they share', () => {
    const lesson = { ...found(LESSON), playback: 'm1-1' };
    const tied = { ...found(quality('one')), playback: 'm1-1' };
    expect(parts([lesson, found(CLIP), tied])).toEqual({ [tied.url]: LESSON });
    const named = 'https://edge.video.test/c3Rt81nYvU6pSilentClip/rendition.m3u8';
    expect(parts([lesson, found(CLIP), found(named)])).toEqual({ [named]: CLIP });
  });

  it('rules out the player that had all of its video when the quality was asked for', () => {
    const lesson = { ...found(LESSON), playback: 'm1-1' };
    const clip = { ...found(CLIP), playback: 'm2-1' };
    const later = { ...found(quality('one')), notFor: ['m2-1'] };
    expect(parts([lesson, clip, later])).toEqual({ [later.url]: LESSON });
    // The clip's element has gone on to something else since: that one may have asked.
    const next = { ...clip, playback: 'm2-2' };
    expect(parts([lesson, next, later])).toEqual({ [later.url]: null });
    // Its stream may be known by its length alone.
    const known: MediaRecord = {
      ...clip,
      playback: null,
      shownBy: { players: ['p'], by: 'length', content: 'm2-1', named: false, ad: false },
    };
    expect(parts([lesson, known, later])).toEqual({ [later.url]: LESSON });
  });

  it('gives the qualities to the player that loads the same stream again and again', () => {
    const lesson = { ...found(LESSON), playback: 'm1-3' };
    const earlier = { ...found(quality('one')), playback: 'm1-1' };
    expect(parts([lesson, found(CLIP), earlier])).toEqual({ [earlier.url]: LESSON });
  });

  it('gives no qualities to a stream that was read and has none', () => {
    const one = quality('one');
    const clip = analysed(found(CLIP), 5);
    expect(parts([found(LESSON), clip, found(one)])).toEqual({ [one]: LESSON });
    // The service has signed its address anew since it was read.
    const renewed = { ...clip, url: `${CLIP}?token=new` };
    expect(parts([found(LESSON), renewed, found(one)])).toEqual({ [one]: LESSON });
  });

  it('puts what a player loads together under the first of it', () => {
    const first = { ...found('https://cdn.test/one/a.m3u8'), playback: 'm1-1' };
    const second = { ...found('https://cdn.test/one/b.m3u8'), playback: 'm1-1' };
    expect(parts([first, second])).toEqual({ [second.url]: first.url });
    // Whatever MediaGrab learned of first.
    const third = { ...found('https://cdn.test/one/c.m3u8'), playback: 'm1-1' };
    expect(parts([third, second, first])).toEqual({
      [second.url]: first.url,
      [third.url]: first.url,
    });
    // Another video that was loaded in advance is not in the same folder.
    const next = { ...found('https://cdn.test/two/a.m3u8'), playback: 'm1-1' };
    expect(parts([first, next])).toEqual({});
    // A stream with qualities of its own is another video, such as the next lesson.
    const other = analysed(second, 60, ['https://cdn.test/b/1.m3u8', 'https://cdn.test/b/2.m3u8']);
    expect(parts([first, other])).toEqual({});
  });

  it('keeps a stream apart from the one that its player loads before it', () => {
    // What is shown before a lesson often comes from elsewhere, and may be all that can be read.
    const lesson = { ...found('https://cdn.course.test/lessons/1/master.m3u8'), playback: 'm1-1' };
    for (const url of [
      'https://promo.other.test/spot/7/master.m3u8',
      'https://promo.course.test/spot/7/master.m3u8',
    ]) {
      const spot = { ...found(url, { requestedAt: 0 }), playback: 'm1-1' };
      expect(parts([spot, lesson])).toEqual({});
      expect(parts([analysed(spot, 15), lesson])).toEqual({});
    }
    // An identifier that both addresses have ties them together, wherever they come from.
    const named = (host: string) => `https://${host}/7Kq02mZxW9sLessonOne/main.m3u8`;
    const main = { ...found(named('api.course.test')), playback: 'm1-1' };
    const low = `${named('d111.delivery.test').replace('main', '360p')}`;
    expect(parts([main, { ...found(low), playback: 'm1-1' }])).toEqual({ [low]: main.url });
  });

  it('keeps videos apart whose addresses differ in a number only', () => {
    const lessons = [1, 2, 3].map((number) => ({
      ...found(`https://cdn.test/hls/lesson-${number}.m3u8`),
      playback: 'm1-1',
    }));
    expect(parts(lessons)).toEqual({});
    const [first, second, third] = lessons as [MediaRecord, MediaRecord, MediaRecord];
    const read = [analysed(first, 600), analysed(second, 845), analysed(third, 300)];
    expect(parts(read)).toEqual({});
    // Equally long, they are qualities of one video: its player knew them from the page.
    expect(parts([analysed(first, 600), analysed(second, 600), third])).toEqual({
      [second.url]: first.url,
    });
  });

  it('goes by the length once it is known', () => {
    const first = { ...found('https://cdn.test/one/main.m3u8'), playback: 'm1-1' };
    const other = { ...found('https://cdn.test/one/trailer.m3u8'), playback: 'm1-1' };
    expect(parts([first, other])).toEqual({ [other.url]: first.url });
    // The first names no qualities. Whether the other is one shows when it has been read.
    expect(parts([analysed(first, 600), other])).toEqual({});
    expect(parts([analysed(first, 600), analysed(other, 30)])).toEqual({});
    expect(parts([analysed(first, 600), analysed(other, 600.4)])).toEqual({
      [other.url]: first.url,
    });
    // It also decides between two streams whose qualities have the same kind of address.
    const lesson = analysed(found(LESSON), 600, [quality('a'), quality('b')]);
    const clip = analysed(found(CLIP), 5, [quality('c'), quality('d')]);
    const loose = analysed(found(quality('e')), 5);
    expect(parts([lesson, clip, loose])).toEqual({ [loose.url]: CLIP });
  });

  it('leaves the playlist of one player out of the stream of another', () => {
    const teaser = { ...found('https://cdn.test/teaser/master.m3u8'), playback: 'm1-1' };
    const lesson = { ...found('https://cdn.test/lesson/chunklist_5.m3u8'), playback: 'm2-1' };
    const [first, second] = [player('m1', 'Teaser'), player('m2', 'Lesson 1')];
    expect(parts([first, second, teaser, lesson])).toEqual({});
    // A new player in the place of the one before loads the same stream.
    expect(parts([second, teaser, lesson])).toEqual({ [lesson.url]: teaser.url });
  });

  it('puts nothing under a stream of another kind, which cannot name it', () => {
    const dash = { ...found('https://dash.test/film/film.mpd'), playback: 'm1-1' };
    const hls = { ...found(LESSON), playback: 'm1-1' };
    expect(parts([dash, hls])).toEqual({});
    expect(parts([analysed(dash, 634), hls, found(quality('one'))])).toEqual({
      [quality('one')]: LESSON,
    });
  });

  it('never joins videos because their addresses look alike', () => {
    const gallery = ['one', 'two', 'three'].map((name) =>
      found(`https://cdn.test/v/${name.padEnd(20, '0a')}/playlist.m3u8`),
    );
    expect(parts(gallery)).toEqual({});
    // Not even once one of them has been read, whose qualities have the others' kind of name.
    const [first, ...rest] = gallery;
    const read = analysed(first!, 60, [
      `https://cdn.test/v/${'one'.padEnd(20, '0a')}/360p/video.m3u8`,
      `https://cdn.test/v/${'one'.padEnd(20, '0a')}/720p/video.m3u8`,
    ]);
    const theirs = found(`https://cdn.test/v/${'two'.padEnd(20, '0a')}/720p/video.m3u8`);
    expect(parts([read, ...rest, theirs])).toEqual({ [theirs.url]: rest[0]!.url });
  });

  it('leaves renditions of other sites and other frames alone', () => {
    const elsewhere = found('https://cdn.other.test/v1/abcdefghijk123456789/rendition.m3u8');
    const framed = { ...found(quality('one')), documentId: 'frame' };
    const lesson = { ...found(LESSON), documentId: 'top' };
    expect(parts([lesson, elsewhere, framed])).toEqual({});
  });
});
