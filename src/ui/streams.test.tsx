// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediaRecord, StreamFailure, StreamInfo } from '../core/media/types';
import { DEFAULT_SETTINGS } from '../core/settings/settings';
import { analyzeHls, parseHlsPlaylist } from '../core/streaming/hls';
import { ext } from '../platform/browser';
import { StreamAccessNotice, StreamControls, useStreamChecks } from './streams';

const MASTER = `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="low",NAME="Original",DEFAULT=YES,URI="sound-low.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="high",NAME="Original",DEFAULT=YES,URI="sound-high.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=640x360,CODECS="avc1.64001e,mp4a.40.2",AUDIO="low"
360.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2",AUDIO="high"
720.m3u8
`;
const url = 'https://cdn.test/master.m3u8';
const analysis = analyzeHls(parseHlsPlaylist(MASTER, url));
const record = {
  id: 'r1',
  tabId: 1,
  url,
  stream: { protocol: 'hls', state: 'ready', error: null, analysis, observedSegments: 0 },
} as MediaRecord;

describe('StreamControls', () => {
  let root: Root;
  const onDownload = vi.fn();

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    document.body.innerHTML = '<div id="root"></div>';
    root = createRoot(document.getElementById('root') as HTMLElement);
    act(() =>
      root.render(
        <StreamControls
          record={record}
          checking={false}
          settings={DEFAULT_SETTINGS}
          onDownload={onDownload}
        />,
      ),
    );
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });

  const list = (label: string) => {
    const found = document.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`);
    if (!found) throw new Error(`no list "${label}"`);
    return found;
  };
  const shown = (label: string) => [...list(label).options].find((option) => option.selected)?.text;
  const choose = (label: string, text: string) =>
    act(() => {
      const select = list(label);
      select.value =
        [...select.options].find((option) => option.text.startsWith(text))?.value ?? '';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });

  it('takes the sound that belongs to the chosen quality, unless another is chosen', () => {
    expect([shown('Video quality'), shown('Audio track')]).toEqual(['720p', 'Original · high']);
    choose('Video quality', '360p');
    expect([shown('Video quality'), shown('Audio track')]).toEqual(['360p', 'Original · low']);
    choose('Audio track', 'Original · high');
    choose('Video quality', '720p');
    choose('Video quality', '360p');
    expect(shown('Audio track')).toBe('Original · high');

    act(() => document.querySelector('button')?.click());
    const uriOf = (id: string) =>
      [...analysis.video, ...analysis.audio].find((rendition) => rendition.id === id)?.uri;
    const [selection] = onDownload.mock.lastCall as [{ videoId: string; audioId: string }];
    expect(uriOf(selection.videoId)).toBe('https://cdn.test/360.m3u8');
    expect(uriOf(selection.audioId)).toBe('https://cdn.test/sound-high.m3u8');
  });
});

/** A stream in some state, from some server. */
function streamRecord(id: string, info: Partial<StreamInfo>, address = url): MediaRecord {
  const { tabId } = record;
  return {
    tabId,
    id,
    url: address,
    capability: 'stream',
    pageUrl: 'https://www.course.test/lesson/1',
    stream: {
      protocol: 'hls',
      state: 'pending',
      error: null,
      analysis: null,
      observedSegments: 0,
      ...info,
    },
  } as MediaRecord;
}
function failed(id: string, failure: Partial<StreamFailure>): MediaRecord {
  const origin = failure.origin ?? 'https://cdn.test';
  return streamRecord(
    id,
    {
      state: 'failed',
      error: `${id} did not work.`,
      failure: { reason: 'refused', status: 403, origin, access: true, at: 1, ...failure },
    },
    `${origin}/${id}.m3u8`,
  );
}

describe('streams that are not ready', () => {
  let root: Root;
  const sent = vi.fn();

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    document.body.innerHTML = '<div id="root"></div>';
    root = createRoot(document.getElementById('root') as HTMLElement);
    sent.mockClear();
    vi.spyOn(ext.runtime, 'sendMessage').mockImplementation((message: unknown) => {
      sent(message);
      return Promise.resolve({});
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const buttons = () =>
    [...document.querySelectorAll('button')].map((button) => button.textContent);
  const press = (label: string) =>
    act(() =>
      [...document.querySelectorAll('button')].find((b) => b.textContent === label)?.click(),
    );

  function List({ records }: { records: MediaRecord[] }) {
    const checking = useStreamChecks(records);
    return (
      <>
        <StreamAccessNotice records={records} />
        {records.map((entry) => (
          <StreamControls
            key={entry.id}
            record={entry}
            checking={checking.has(entry.id)}
            settings={DEFAULT_SETTINGS}
            onDownload={() => undefined}
          />
        ))}
      </>
    );
  }
  const show = (records: MediaRecord[]) => act(() => root.render(<List records={records} />));

  it('says what is wrong and offers to check again, but no access it has already', () => {
    show([failed('a', { reason: 'refused' })]);
    expect(document.body.textContent).toContain('a did not work.');
    expect(buttons()).toEqual(['Check again']);
    press('Check again');
    expect(sent).toHaveBeenCalledExactlyOnceWith({
      type: 'stream/analyze',
      tabId: 1,
      mediaId: 'a',
    });
  });

  it('asks once for access to all servers of a page', () => {
    const requested = vi
      .spyOn(ext.permissions, 'request')
      .mockImplementation(() => Promise.resolve(true));
    show([
      failed('a', { reason: 'permission', access: false, origin: 'https://stream.course.test' }),
      failed('b', { reason: 'permission', access: false, origin: 'https://east.course.test' }),
      failed('c', { reason: 'refused', access: false, origin: 'https://cdn.other.test' }),
      failed('d', { reason: 'not-found', access: false, origin: 'https://gone.test' }),
    ]);
    expect(buttons().filter((label) => /access/i.test(label ?? ''))).toEqual(['Allow access']);
    expect(document.body.textContent).toContain('course.test and cdn.other.test');
    press('Allow access');
    expect(requested).toHaveBeenCalledTimes(1);
    expect(requested.mock.calls[0]?.[0].origins).toContain('https://*.course.test/*');
    expect(requested.mock.calls[0]?.[0].origins).not.toContain('https://gone.test/*');
  });

  it('checks the first streams of a list by itself, each once, and leaves the rest to the user', () => {
    const pending = Array.from({ length: 12 }, (_, index) =>
      streamRecord(`s${index}`, {}, `https://cdn.test/${index}.m3u8`),
    );
    show(pending);
    show(pending.map((entry) => ({ ...entry })));
    const asked = sent.mock.calls.map(([message]) => message as { mediaId: string });
    expect(asked.map(({ mediaId }) => mediaId)).toEqual(pending.slice(0, 8).map(({ id }) => id));
    expect(asked[0]).toMatchObject({ type: 'stream/analyze', automatic: true });
    expect(buttons()).toEqual(['Check stream', 'Check stream', 'Check stream', 'Check stream']);
    // Access was granted: what waited for it is new to the list again.
    show([failed('s0', { reason: 'permission', access: false }), ...pending.slice(1)]);
    show(pending);
    expect(sent).toHaveBeenCalledTimes(9);
  });

  it('leaves streams alone whose server has refused others', () => {
    show([streamRecord('a', { deferred: true })]);
    expect(sent).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('cdn.test refused other streams of this page');
    expect(buttons()).toEqual(['Check anyway']);
  });
});
