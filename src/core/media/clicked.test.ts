import { describe, expect, it } from 'vitest';
import { associate } from './association';
import { emptyCandidate, type MediaCandidate } from './candidate';
import { classifyCandidate } from './classify';
import { findClicked, whyNotSaved, type Clicked } from './clicked';
import { createRecord } from './records';
import type { MediaRecord } from './types';

const PAGE = 'https://a.test/lesson';
let clock = 0;
function record(url: string, overrides: Partial<MediaCandidate> = {}): MediaRecord {
  const candidate = { ...emptyCandidate(url, 'dom'), ...overrides };
  const found = classifyCandidate(candidate, { documentUrl: candidate.frameUrl ?? PAGE });
  if (found.kind !== 'media') throw new Error('expected media');
  return createRecord(found, {
    tabId: 1,
    pageKey: 'page',
    pageUrl: PAGE,
    pageTitle: 'A lesson',
    now: ++clock,
  });
}
/** The records after the page's own rules have tied them together. */
function tied(...records: MediaRecord[]): MediaRecord[] {
  const changes = associate(records);
  return records.map((one) => changes.get(one.id) ?? one);
}

const MEDIA_SOURCE = { started: true, encrypted: false, mediaSource: true, audio: false };
const player = (element: string, overrides: Partial<MediaCandidate> = {}) =>
  record(`blob:https://a.test/${element}`, {
    domSource: 'video',
    elementKey: element,
    play: 1,
    player: MEDIA_SOURCE,
    ...overrides,
  });
const stream = (name: string, element?: string) =>
  record(`https://stream.video.test/${name}.m3u8?token=first`, {
    method: 'resource-timing',
    ...(element ? { elementKey: element, play: 1 } : {}),
  });

const LESSON = 'b7Kq02mZxW9sLessonOne';
const NEXT = 'd4Lp91cYtV5rLessonTwo';
const click = (kind: Clicked['kind'], url: string | null, frameUrl: string | null = null) => ({
  kind,
  url,
  frameUrl,
});
const canReadAll = (records: MediaRecord[]) => ({ records, canReadOrigin: () => true });

describe('findClicked', () => {
  it('finds a file by its address, whatever the page has added to that', () => {
    const video = record('https://cdn.test/clip.mp4', { domSource: 'video', elementKey: 'm1' });
    const other = record('https://cdn.test/other.mp4', { domSource: 'video', elementKey: 'm2' });
    const records = [other, video];
    expect(findClicked(records, click('video', 'https://cdn.test/clip.mp4#t=10'))).toBe(video);
    expect(findClicked(records, click('link', 'https://cdn.test/other.mp4?utm_source=x'))).toBe(
      other,
    );
    expect(findClicked(records, click('link', 'https://cdn.test/third.mp4'))).toBeNull();
  });

  it('takes the largest version of a picture', () => {
    const picture = record('https://cdn.test/small.jpg', {
      domSource: 'img',
      variants: [
        { url: 'https://cdn.test/small.jpg', width: 400, density: null, mime: null },
        { url: 'https://cdn.test/large.jpg', width: 1600, density: null, mime: null },
      ],
    });
    const found = findClicked([picture], click('image', 'https://cdn.test/small.jpg'));
    expect(found?.url).toBe('https://cdn.test/large.jpg');
  });

  it('takes the picture itself when it is the cover of a video', () => {
    const video = record('https://cdn.test/clip.mp4', {
      domSource: 'video',
      elementKey: 'm1',
      thumbnailUrl: 'https://cdn.test/cover.jpg',
    });
    const cover = record('https://cdn.test/cover.jpg', { domSource: 'img' });
    expect(findClicked([video, cover], click('image', 'https://cdn.test/cover.jpg'))).toBe(cover);
  });

  it('takes the format of a video that plays nearly everywhere', () => {
    const element = { domSource: 'video', elementKey: 'm1', play: 1 } as const;
    const webm = record('https://cdn.test/clip.webm', element);
    const mp4 = record('https://cdn.test/clip.mp4', { ...element, domSource: 'source' });
    expect(findClicked([webm, mp4], click('video', webm.url))).toBe(mp4);
    // A link names the very file that is wanted.
    expect(findClicked([webm, mp4], click('link', webm.url))).toBe(webm);
  });

  it('takes the stream that a player shows', () => {
    const records = tied(player('m1'), player('m2'), stream(LESSON, 'm1'), stream(NEXT, 'm2'));
    const found = findClicked(records, click('video', 'blob:https://a.test/m2'));
    expect(found).toBe(records[3]);
  });

  it('knows a stream again whose address was signed anew', () => {
    const lesson = stream(LESSON, 'm1');
    const signedAnew = `https://stream.video.test/${LESSON}.m3u8?token=second`;
    expect(findClicked([lesson], click('video', signedAnew))).toBe(lesson);
  });

  it('finds a player without an address when it is the only one in its frame', () => {
    const frameUrl = 'https://a.test/frame';
    const inPage = player('m1');
    const inFrame = player('m1', { frameUrl });
    const sound = player('m2', { frameUrl, player: { ...MEDIA_SOURCE, audio: true } });
    const records = [inPage, inFrame, sound];
    expect(findClicked(records, click('video', null))).toBe(inPage);
    expect(findClicked(records, click('video', null, `${frameUrl}#later`))).toBe(inFrame);
    expect(findClicked(records, click('audio', null, frameUrl))).toBe(sound);
    const second = player('m3');
    expect(findClicked([...records, second], click('video', null))).toBeNull();
  });

  it('points to the embedded player when MediaGrab may not look inside it', () => {
    const embed = record('https://www.loom.com/embed/0123456789abcdef0123456789abcdef', {
      domSource: 'iframe',
      player: { started: null, encrypted: false, mediaSource: false, audio: false },
    });
    const inside = 'https://www.loom.com/embed/0123456789abcdef0123456789abcdef?autoplay=1';
    const records = [embed];
    expect(findClicked(records, click('video', 'blob:https://www.loom.com/1', inside))).toBe(embed);
    // A file has an address of its own.
    expect(findClicked(records, click('video', 'https://cdn.test/a.mp4', inside))).toBeNull();
    expect(findClicked(records, click('image', 'https://cdn.test/a.jpg', inside))).toBeNull();
  });
});

describe('whyNotSaved', () => {
  it('gives the reason of the file or the player', () => {
    const file = record('https://cdn.test/stream.f4m', { domSource: 'link' });
    expect(whyNotSaved(file, canReadAll([file]))).toMatch(/not supported/);
    const waiting = player('m1', {
      player: { ...MEDIA_SOURCE, started: false, mediaSource: false },
    });
    expect(whyNotSaved(waiting, canReadAll([waiting]))).toMatch(/Start playback/);
  });

  it('asks the user to choose when several streams may be meant', () => {
    const records = tied(player('m1'), player('m2'), stream(LESSON), stream(NEXT));
    const clicked = findClicked(records, click('video', 'blob:https://a.test/m1'));
    expect(clicked).toBe(records[0]);
    expect(whyNotSaved(records[0]!, canReadAll(records))).toMatch(/Choose the stream in the list/);
  });
});
