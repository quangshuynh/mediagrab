import { describe, expect, it } from 'vitest';
import { analyzeHls, parseHlsPlaylist, planHlsMedia, StreamError } from './hls';

const MASTER = `#EXTM3U
#EXT-X-VERSION:6
#EXT-X-INDEPENDENT-SEGMENTS
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",LANGUAGE="en",DEFAULT=YES,AUTOSELECT=YES,URI="audio/en.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Français",LANGUAGE="fr",DEFAULT=NO,URI="audio/fr.m3u8"
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English",LANGUAGE="en",URI="subs/en.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=800000,AVERAGE-BANDWIDTH=700000,RESOLUTION=640x360,CODECS="avc1.4d401e,mp4a.40.2",AUDIO="aud",SUBTITLES="subs"
360p/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2",AUDIO="aud",SUBTITLES="subs"
https://cdn.example.com/1080p/index.m3u8
#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=90000,URI="iframes.m3u8"
`;

const UNUSABLE_PREVIEWS = `${MASTER}#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=9,URI="data:application/x-mpegurl;base64,I0VYVE0zVQ=="
#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=9,URI="https://["
`;

const MEDIA_TS = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:4
#EXT-X-MEDIA-SEQUENCE:0
#EXT-X-PLAYLIST-TYPE:VOD
#EXTINF:4.0,
seg0.ts
#EXTINF:4.0,
seg1.ts
#EXTINF:2.5,
seg2.ts
#EXT-X-ENDLIST
`;

const MEDIA_FMP4_BYTERANGE = `#EXTM3U
#EXT-X-VERSION:7
#EXT-X-TARGETDURATION:6
#EXT-X-MAP:URI="main.mp4",BYTERANGE="720@0"
#EXTINF:6.0,
#EXT-X-BYTERANGE:100000@720
main.mp4
#EXTINF:6.0,
#EXT-X-BYTERANGE:120000
main.mp4
#EXT-X-ENDLIST
`;

const ENCRYPTED = `#EXTM3U
#EXT-X-TARGETDURATION:4
#EXT-X-KEY:METHOD=AES-128,URI="https://keys.example.com/k1"
#EXTINF:4.0,
seg0.ts
#EXT-X-ENDLIST
`;

const LIVE = `#EXTM3U
#EXT-X-TARGETDURATION:2
#EXT-X-MEDIA-SEQUENCE:1200
#EXTINF:2.0,
live1200.ts
#EXTINF:2.0,
live1201.ts
`;

describe('parseHlsPlaylist', () => {
  it('reads a stream whose seek previews have addresses that cannot be used', () => {
    const analysis = analyzeHls(
      parseHlsPlaylist(UNUSABLE_PREVIEWS, 'https://media.example.com/v/master.m3u8'),
    );
    expect(analysis.video).toHaveLength(2);
    expect(analysis.previews).toEqual(['https://media.example.com/v/iframes.m3u8']);
  });

  it('parses variants, renditions and quoted attribute lists of a master playlist', () => {
    const playlist = parseHlsPlaylist(MASTER, 'https://example.com/vod/master.m3u8');
    expect(playlist.kind).toBe('master');
    if (playlist.kind !== 'master') return;
    expect(playlist.variants).toHaveLength(2);
    expect(playlist.variants[0]).toMatchObject({
      uri: 'https://example.com/vod/360p/index.m3u8',
      bandwidth: 800000,
      averageBandwidth: 700000,
      width: 640,
      height: 360,
      codecs: 'avc1.4d401e,mp4a.40.2',
      audioGroup: 'aud',
    });
    expect(playlist.variants[1]?.uri).toBe('https://cdn.example.com/1080p/index.m3u8');
    expect(playlist.media.filter((media) => media.type === 'AUDIO')).toHaveLength(2);
    expect(playlist.media[0]).toMatchObject({
      name: 'English',
      language: 'en',
      isDefault: true,
      uri: 'https://example.com/vod/audio/en.m3u8',
    });
  });

  it('parses segments of a VOD media playlist', () => {
    const playlist = parseHlsPlaylist(MEDIA_TS, 'https://example.com/vod/360p/index.m3u8');
    expect(playlist.kind).toBe('media');
    if (playlist.kind !== 'media') return;
    expect(playlist.endList).toBe(true);
    expect(playlist.segments.map((segment) => segment.uri)).toEqual([
      'https://example.com/vod/360p/seg0.ts',
      'https://example.com/vod/360p/seg1.ts',
      'https://example.com/vod/360p/seg2.ts',
    ]);
    expect(playlist.totalDuration).toBe(10.5);
  });

  it('tracks byte ranges, implicit offsets and the initialisation map', () => {
    const playlist = parseHlsPlaylist(MEDIA_FMP4_BYTERANGE, 'https://example.com/v/index.m3u8');
    if (playlist.kind !== 'media') throw new Error('expected media playlist');
    expect(playlist.segments[0]).toMatchObject({
      byteRange: { offset: 720, length: 100000 },
      map: { uri: 'https://example.com/v/main.mp4', byteRange: { offset: 0, length: 720 } },
    });
    expect(playlist.segments[1]?.byteRange).toEqual({ offset: 100720, length: 120000 });
  });

  it('records encryption keys', () => {
    const playlist = parseHlsPlaylist(ENCRYPTED, 'https://example.com/e/index.m3u8');
    if (playlist.kind !== 'media') throw new Error('expected media playlist');
    expect(playlist.segments[0]?.key).toMatchObject({ method: 'AES-128' });
  });

  it('rejects text that is not a playlist', () => {
    expect(() => parseHlsPlaylist('<html></html>', 'https://example.com/x.m3u8')).toThrow(
      StreamError,
    );
  });

  it('rejects segment URIs with non-web schemes', () => {
    const playlist = `#EXTM3U\n#EXTINF:4,\nfile:///etc/passwd\n#EXT-X-ENDLIST\n`;
    expect(() => parseHlsPlaylist(playlist, 'https://example.com/x.m3u8')).toThrow(StreamError);
  });
});

describe('analyzeHls', () => {
  it('describes master playlist renditions for quality selection', () => {
    const analysis = analyzeHls(parseHlsPlaylist(MASTER, 'https://example.com/vod/master.m3u8'));
    expect(analysis.protocol).toBe('hls');
    expect(analysis.video.map((rendition) => rendition.height)).toEqual([1080, 360]);
    expect(analysis.video[0]).toMatchObject({
      label: '1080p',
      bitrate: 5000000,
      hasMuxedAudio: false,
    });
    expect(analysis.audio.map((rendition) => rendition.language)).toEqual(['en', 'fr']);
    expect(analysis.subtitles).toHaveLength(1);
    // Still pictures for fast seeking: known, but nothing to choose.
    expect(analysis.previews).toEqual(['https://example.com/vod/iframes.m3u8']);
    expect(analysis.encrypted).toBe(false);
  });

  it('treats a variant without separate audio renditions as muxed', () => {
    const master = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2"
720p.m3u8
`;
    const analysis = analyzeHls(parseHlsPlaylist(master, 'https://example.com/m.m3u8'));
    expect(analysis.video[0]?.hasMuxedAudio).toBe(true);
  });

  it('lists a video playlist once when it is offered with several kinds of sound', () => {
    const master = `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="surround",NAME="English",LANGUAGE="en",DEFAULT=YES,CHANNELS="6",URI="a3.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="stereo",NAME="English",LANGUAGE="en",DEFAULT=YES,CHANNELS="2",URI="a1.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=8300000,RESOLUTION=1920x1080,CODECS="avc1.64002a,ec-3",AUDIO="surround"
v7.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,CODECS="avc1.64002a,mp4a.40.2",AUDIO="stereo"
v7.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=640x360,CODECS="avc1.64001e,mp4a.40.2",AUDIO="stereo"
v3.m3u8
`;
    const analysis = analyzeHls(parseHlsPlaylist(master, 'https://example.com/m.m3u8'));
    // The entry with the lowest rate counts: the rest of the others is sound.
    expect(
      analysis.video.map(({ label, bitrate, audioGroupId }) => [label, bitrate, audioGroupId]),
    ).toEqual([
      ['1080p', 8000000, 'stereo'],
      ['360p', 900000, 'stereo'],
    ]);
    expect(analysis.audio.map((rendition) => rendition.label)).toEqual([
      'English · en · E-AC-3 5.1',
      'English · en · AAC stereo',
    ]);
  });

  it('names the group of sound tracks that nothing else tells apart', () => {
    const master = `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio-high",NAME="Original",DEFAULT=YES,CHANNELS="2",URI="high.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio-low",NAME="Original",DEFAULT=YES,CHANNELS="2",URI="low.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio-low",NAME="Commentary",CHANNELS="2",URI="talk.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2",AUDIO="audio-high"
720.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=640x360,CODECS="avc1.64001e,mp4a.40.2",AUDIO="audio-low"
360.m3u8
`;
    const analysis = analyzeHls(parseHlsPlaylist(master, 'https://example.com/m.m3u8'));
    expect(analysis.audio.map((rendition) => rendition.label)).toEqual([
      'Original · audio-high',
      'Original · audio-low',
      'Commentary',
    ]);
  });

  it('knows the tracks again when their addresses are signed anew', () => {
    const answer = (ticket: string) =>
      analyzeHls(
        parseHlsPlaylist(
          `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="English",LANGUAGE="en",DEFAULT=YES,URI="/${ticket}1/rendition.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Deutsch",LANGUAGE="de",URI="/${ticket}2/rendition.m3u8"
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="English",LANGUAGE="en",URI="/${ticket}3/rendition.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2",AUDIO="a"
/${ticket}4/rendition.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=640x360,CODECS="avc1.64001e,mp4a.40.2",AUDIO="a"
/${ticket}5/rendition.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=640x360,CODECS="avc1.64001e,mp4a.40.2",AUDIO="a"
/${ticket}6/rendition.m3u8
`,
          `https://video.test/${ticket}.m3u8`,
        ),
      );
    const tracks = (ticket: string) => {
      const { video, audio, subtitles } = answer(ticket);
      return [...video, ...audio, ...subtitles];
    };
    const ids = tracks('first').map((track) => track.id);
    // The last quality is there twice, as on two servers.
    expect(new Set(ids).size).toBe(6);
    expect(tracks('second').map((track) => track.id)).toEqual(ids);
    expect(tracks('second').map((track) => track.uri)).not.toEqual(
      tracks('first').map((track) => track.uri),
    );
  });

  it('describes a single media playlist as one rendition with its duration', () => {
    const analysis = analyzeHls(parseHlsPlaylist(MEDIA_TS, 'https://example.com/v/index.m3u8'));
    expect(analysis.video).toHaveLength(1);
    expect(analysis.duration).toBe(10.5);
    expect(analysis.live).toBe(false);
  });

  it('flags encrypted and live playlists', () => {
    expect(analyzeHls(parseHlsPlaylist(ENCRYPTED, 'https://example.com/e.m3u8'))).toMatchObject({
      encrypted: true,
      encryption: 'AES-128',
    });
    expect(analyzeHls(parseHlsPlaylist(LIVE, 'https://example.com/l.m3u8')).live).toBe(true);
  });
});

describe('planHlsMedia', () => {
  it('plans a transport-stream download', () => {
    const playlist = parseHlsPlaylist(MEDIA_TS, 'https://example.com/v/index.m3u8');
    if (playlist.kind !== 'media') throw new Error('expected media playlist');
    const plan = planHlsMedia(playlist, 'video', 800000);
    expect(plan).toMatchObject({ container: 'ts', extension: 'ts', init: null, duration: 10.5 });
    expect(plan.segments).toHaveLength(3);
    expect(plan.estimatedSize).toBe(1050000);
  });

  it('plans a fragmented MP4 download with its init segment', () => {
    const playlist = parseHlsPlaylist(MEDIA_FMP4_BYTERANGE, 'https://example.com/v/index.m3u8');
    if (playlist.kind !== 'media') throw new Error('expected media playlist');
    const plan = planHlsMedia(playlist, 'video', null);
    expect(plan).toMatchObject({
      container: 'fmp4',
      extension: 'mp4',
      init: { url: 'https://example.com/v/main.mp4', byteRange: { offset: 0, length: 720 } },
    });
    expect(plan.estimatedSize).toBeNull();
  });

  it('uses .m4a for audio-only fragmented MP4', () => {
    const playlist = parseHlsPlaylist(MEDIA_FMP4_BYTERANGE, 'https://example.com/a/index.m3u8');
    if (playlist.kind !== 'media') throw new Error('expected media playlist');
    expect(planHlsMedia(playlist, 'audio', null).extension).toBe('m4a');
  });

  it('refuses encrypted playlists', () => {
    const playlist = parseHlsPlaylist(ENCRYPTED, 'https://example.com/e.m3u8');
    if (playlist.kind !== 'media') throw new Error('expected media playlist');
    expect(() => planHlsMedia(playlist, 'video', null)).toThrow(/encrypted/i);
  });

  it('refuses live playlists', () => {
    const playlist = parseHlsPlaylist(LIVE, 'https://example.com/l.m3u8');
    if (playlist.kind !== 'media') throw new Error('expected media playlist');
    expect(() => planHlsMedia(playlist, 'video', null)).toThrow(/live/i);
  });
});
