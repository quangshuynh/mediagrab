// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediaRecord } from '../core/media/types';
import { DEFAULT_SETTINGS } from '../core/settings/settings';
import { analyzeHls, parseHlsPlaylist } from '../core/streaming/hls';
import { StreamControls } from './media';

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
        <StreamControls record={record} settings={DEFAULT_SETTINGS} onDownload={onDownload} />,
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
