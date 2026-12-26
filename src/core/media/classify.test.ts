import { describe, expect, it } from 'vitest';
import { emptyCandidate, type MediaCandidate } from './candidate';
import { classifyCandidate, type ClassifiedMedia } from './classify';

function candidate(url: string, overrides: Partial<MediaCandidate> = {}): MediaCandidate {
  return { ...emptyCandidate(url, 'dom'), ...overrides };
}

function media(result: ReturnType<typeof classifyCandidate>): ClassifiedMedia {
  if (result.kind !== 'media') throw new Error(`expected media, got ${result.kind}`);
  return result;
}

describe('classifyCandidate: direct files', () => {
  it('classifies an MP4 from a video element', () => {
    const result = media(
      classifyCandidate(
        candidate('https://cdn.example.com/clips/Intro.mp4', { domSource: 'video' }),
      ),
    );
    expect(result).toMatchObject({
      category: 'video',
      mime: 'video/mp4',
      container: 'mp4',
      capability: 'direct',
      unsupported: null,
      filename: 'Intro.mp4',
    });
  });

  it.each([
    ['https://x.test/a.webm', 'video', 'webm'],
    ['https://x.test/a.mov', 'video', 'mov'],
    ['https://x.test/a.mkv', 'video', 'mkv'],
    ['https://x.test/a.avi', 'video', 'avi'],
    ['https://x.test/a.mpeg', 'video', 'mpeg'],
    ['https://x.test/a.mp3', 'audio', 'mp3'],
    ['https://x.test/a.wav', 'audio', 'wav'],
    ['https://x.test/a.flac', 'audio', 'flac'],
    ['https://x.test/a.opus', 'audio', 'opus'],
    ['https://x.test/a.m4a', 'audio', 'm4a'],
    ['https://x.test/a.ogg', 'audio', 'ogg'],
    ['https://x.test/a.aac', 'audio', 'aac'],
    ['https://x.test/a.jpeg', 'image', 'jpeg'],
    ['https://x.test/a.png', 'image', 'png'],
    ['https://x.test/a.webp', 'image', 'webp'],
    ['https://x.test/a.avif', 'image', 'avif'],
    ['https://x.test/a.gif', 'image', 'gif'],
    ['https://x.test/a.svg', 'image', 'svg'],
    ['https://x.test/a.bmp', 'image', 'bmp'],
    ['https://x.test/a.ico', 'image', 'ico'],
    ['https://x.test/a.vtt', 'subtitle', 'vtt'],
    ['https://x.test/a.srt', 'subtitle', 'srt'],
    ['https://x.test/a.ttml', 'subtitle', 'ttml'],
  ])('%s is %s (%s)', (url, category, container) => {
    expect(media(classifyCandidate(candidate(url, { domSource: 'link' })))).toMatchObject({
      category,
      container,
      capability: 'direct',
    });
  });

  it('prefers a response Content-Type over the URL extension', () => {
    const result = media(
      classifyCandidate(
        candidate('https://x.test/stream.php?id=4', {
          method: 'network',
          mimeHint: 'audio/mpeg',
          mimeFromHeader: true,
          requestType: 'media',
        }),
      ),
    );
    expect(result).toMatchObject({
      category: 'audio',
      container: 'mp3',
      // A script or opaque extension in the URL is replaced, not kept as "stream.php.mp3".
      filename: 'stream.mp3',
    });
  });

  it('replaces a misleading .bin extension with the one of the media type', () => {
    const result = media(
      classifyCandidate(
        candidate('https://embed.test/deliveries/4f2a9c.bin', {
          method: 'network',
          mimeHint: 'video/mp4',
          mimeFromHeader: true,
          requestType: 'media',
        }),
      ),
    );
    expect(result).toMatchObject({ category: 'video', container: 'mp4', filename: '4f2a9c.mp4' });
  });

  it('keeps dots that are part of a name when adding the extension', () => {
    const result = media(
      classifyCandidate(
        candidate('https://x.test/lesson-1.2', {
          method: 'network',
          mimeHint: 'video/webm',
          mimeFromHeader: true,
          requestType: 'media',
        }),
      ),
    );
    expect(result.filename).toBe('lesson-1.2.webm');
  });

  it('classifies a generic download by its Content-Disposition file name', () => {
    const result = media(
      classifyCandidate(
        candidate('https://files.test/download?id=42', {
          method: 'network',
          mimeHint: 'application/octet-stream',
          mimeFromHeader: true,
          contentDisposition: "attachment; filename*=UTF-8''Lesson%2042.mp4",
          requestType: 'xmlhttprequest',
        }),
      ),
    );
    expect(result).toMatchObject({
      category: 'video',
      container: 'mp4',
      capability: 'direct',
      filename: 'Lesson 42.mp4',
    });
  });

  it('falls back to the extension when the server sends a generic type', () => {
    const result = media(
      classifyCandidate(
        candidate('https://x.test/movie.mkv', {
          method: 'network',
          mimeHint: 'application/octet-stream',
          mimeFromHeader: true,
          requestType: 'media',
        }),
      ),
    );
    expect(result.category).toBe('video');
    expect(result.mime).toBe('video/x-matroska');
  });

  it.each([
    // Firebase Storage puts the whole path of a file in one encoded segment.
    ['https://storage.test/v0/b/course/o/videos%2FLesson%201.mp4?alt=media', 'Lesson 1.mp4'],
    ['https://x.test/get/videos%5Clesson.mp4', 'lesson.mp4'],
    ['https://x.test/get/videos%2F?type=mp4', 'videos.mp4'],
  ])('leaves folders out of the file name of %s', (url, filename) => {
    const result = media(classifyCandidate(candidate(url, { mimeHint: 'video/mp4' })));
    expect(result.filename).toBe(filename);
  });

  it.each([
    // Unified Streaming names the folder, not the playlist.
    ['https://x.test/video/tears-of-steel.ism/.m3u8', 'tears-of-steel.ism.m3u8'],
    ['https://x.test/video/tears%20of%20steel/.mpd?t=1', 'tears of steel.mpd'],
    ['https://x.test/.mp4', 'video.mp4'],
  ])('names %s, whose own name is only an extension', (url, filename) => {
    expect(media(classifyCandidate(candidate(url))).filename).toBe(filename);
  });

  it('uses the Content-Disposition filename', () => {
    const result = media(
      classifyCandidate(
        candidate('https://x.test/download?id=9', {
          method: 'network',
          mimeHint: 'video/mp4',
          mimeFromHeader: true,
          contentDisposition: 'attachment; filename="Holiday 2026.mp4"',
          requestType: 'media',
        }),
      ),
    );
    expect(result.filename).toBe('Holiday 2026.mp4');
  });

  it('treats an MP4 inside an audio element as audio', () => {
    expect(
      media(classifyCandidate(candidate('https://x.test/podcast.mp4', { domSource: 'audio' })))
        .category,
    ).toBe('audio');
  });

  it('gives a sound no picture size, whatever the page says of its player', () => {
    // archive.org describes its audio player as a video of 300 by 50 pixels.
    const player = { domSource: 'meta', width: 300, height: 50, duration: 12 } as const;
    const found = (url: string) => {
      const { category, width, height } = media(classifyCandidate(candidate(url, player)));
      return [category, width, height];
    };
    expect(found('https://x.test/chapter-1.mp3')).toEqual(['audio', null, null]);
    expect(found('https://x.test/film.mp4')).toEqual(['video', 300, 50]);
  });

  it('treats track sources as subtitles even without an extension', () => {
    const result = media(
      classifyCandidate(
        candidate('https://x.test/captions?lang=en', {
          domSource: 'track',
          track: { kind: 'subtitles', language: 'en', label: 'English' },
        }),
      ),
    );
    expect(result.category).toBe('subtitle');
    expect(result.subtitle).toEqual({ kind: 'subtitles', language: 'en', label: 'English' });
  });

  it('infers images from img elements when the URL has no extension', () => {
    expect(
      media(classifyCandidate(candidate('https://x.test/render?photo=1', { domSource: 'img' })))
        .category,
    ).toBe('image');
  });

  it('does not take a picture for a thumbnail of itself', () => {
    // Wikimedia links a picture to its own file, each address with its own tracking parameters.
    const file = 'https://x.test/a9/Example.jpg';
    const target = (thumbnailOf: string) =>
      media(
        classifyCandidate(
          candidate(`${file}?utm_content=thumbnail`, { domSource: 'img', thumbnailOf }),
        ),
      ).thumbnailOf;
    expect(target(`${file}?utm_content=original`)).toBeNull();
    expect(target('https://x.test/full/Example.jpg')).toBe('https://x.test/full/Example.jpg');
  });

  it('records exact sizes but never invents them', () => {
    expect(media(classifyCandidate(candidate('https://x.test/a.mp4'))).size).toBeNull();
    expect(
      media(classifyCandidate(candidate('https://x.test/a.mp4', { size: 1048576 }))).size,
    ).toBe(1048576);
    // This is the size of the playlist, not of the video that it lists.
    expect(
      media(classifyCandidate(candidate('https://x.test/a.m3u8', { size: 1638 }))).size,
    ).toBeNull();
  });

  it('marks infinite durations as live and does not store them as a duration', () => {
    const result = media(
      classifyCandidate(
        candidate('https://x.test/live.mp4', { domSource: 'video', duration: Infinity }),
      ),
    );
    expect(result.live).toBe(true);
    expect(result.duration).toBeNull();
  });

  it('chooses the widest srcset variant as the downloadable image', () => {
    const result = media(
      classifyCandidate(
        candidate('https://x.test/photo-480.jpg', {
          domSource: 'img',
          variants: [
            { url: 'https://x.test/photo-480.jpg', width: 480, density: null, mime: null },
            { url: 'https://x.test/photo-1920.jpg', width: 1920, density: null, mime: null },
            { url: 'https://x.test/photo-960.jpg', width: 960, density: null, mime: null },
          ],
        }),
      ),
    );
    expect(result.url).toBe('https://x.test/photo-1920.jpg');
    expect(result.variants.map((variant) => variant.label)).toEqual(['1920w', '960w', '480w']);
  });
});

describe('classifyCandidate: rejection and non-media', () => {
  it.each([
    'javascript:alert(1)',
    'chrome://settings',
    'file:///C:/a.mp4',
    'data:text/html,<b>x</b>',
  ])('ignores %s', (url) => {
    expect(classifyCandidate(candidate(url, { domSource: 'video' })).kind).toBe('ignore');
  });

  it('ignores responses whose specific MIME type is not media', () => {
    expect(
      classifyCandidate(
        candidate('https://x.test/a.mp4', {
          method: 'network',
          mimeHint: 'text/html; charset=utf-8',
          mimeFromHeader: true,
        }),
      ).kind,
    ).toBe('ignore');
  });

  it('does not treat .ts links (TypeScript) as video', () => {
    expect(
      classifyCandidate(candidate('https://x.test/src/index.ts', { domSource: 'link' })).kind,
    ).toBe('ignore');
  });

  it('ignores links without any media evidence', () => {
    expect(classifyCandidate(candidate('https://x.test/about', { domSource: 'link' })).kind).toBe(
      'ignore',
    );
  });
});

describe('classifyCandidate: unsupported media stays visible but not downloadable', () => {
  it('marks Media Source (blob:) playback as unsupported', () => {
    const result = media(
      classifyCandidate(
        candidate('blob:https://x.test/0f7c1f42-7a4f-4a10-9b2f-0d6d5b0e1c55', {
          domSource: 'video',
        }),
      ),
    );
    expect(result.capability).toBe('none');
    expect(result.unsupported?.code).toBe('blob-url');
    expect(result.title).toBe('Streaming video');
  });

  it('marks Smooth Streaming and HDS manifests as unsupported stream formats', () => {
    const result = media(classifyCandidate(candidate('https://x.test/live/manifest.f4m')));
    expect(result.category).toBe('stream');
    expect(result.capability).toBe('none');
    expect(result.unsupported?.code).toBe('unsupported-stream-format');
  });

  it('accepts small media data URLs and rejects oversized ones', () => {
    const small = media(
      classifyCandidate(candidate('data:image/png;base64,iVBORw0KGgo=', { domSource: 'img' })),
    );
    expect(small).toMatchObject({ category: 'image', capability: 'direct', filename: 'image.png' });

    const huge = media(
      classifyCandidate(
        candidate(`data:image/png;base64,${'A'.repeat(64)}`, { domSource: 'img' }),
        { maxDataUrlLength: 32 },
      ),
    );
    expect(huge.capability).toBe('none');
    expect(huge.unsupported?.code).toBe('data-url-too-large');
    // Nothing can be done with the data, so it is not kept.
    expect(huge.url).toBe('data:image/png,');
    expect(huge.key).not.toBe(small.key);
  });
});

describe('classifyCandidate: streams and segments', () => {
  it('recognises HLS manifests by MIME type', () => {
    const result = media(
      classifyCandidate(
        candidate('https://x.test/master', {
          method: 'network',
          mimeHint: 'application/vnd.apple.mpegurl',
          mimeFromHeader: true,
          requestType: 'xmlhttprequest',
        }),
      ),
    );
    expect(result).toMatchObject({ category: 'stream', capability: 'stream', container: 'm3u8' });
    expect(result.stream).toMatchObject({ protocol: 'hls', state: 'pending' });
  });

  it('recognises DASH manifests by extension', () => {
    const result = media(classifyCandidate(candidate('https://x.test/vod/manifest.mpd')));
    expect(result.stream?.protocol).toBe('dash');
  });

  it('classifies transport-stream responses as segments, not videos', () => {
    expect(
      classifyCandidate(
        candidate('https://x.test/hls/seg-00012.ts', {
          method: 'network',
          mimeHint: 'video/mp2t',
          mimeFromHeader: true,
          requestType: 'xmlhttprequest',
        }),
      ).kind,
    ).toBe('segment');
  });

  it('classifies fMP4 fragments as segments', () => {
    expect(
      classifyCandidate(
        candidate('https://x.test/dash/chunk-5.m4s', {
          method: 'network',
          requestType: 'xmlhttprequest',
        }),
      ).kind,
    ).toBe('segment');
  });

  it('recognises fragments by their extension when the server calls them video files', () => {
    for (const name of ['0.m4s', 'v-12.cmfv', 'a-12.cmfa']) {
      expect(
        classifyCandidate(
          candidate(`https://chunk.x.test/v1/chunk/abc/${name}?signature=s`, {
            method: 'network',
            mimeHint: 'video/mp4',
            mimeFromHeader: true,
            requestType: 'xmlhttprequest',
          }),
        ).kind,
      ).toBe('segment');
    }
  });

  it('classifies partial MP4 responses fetched by scripts as player segments', () => {
    expect(
      classifyCandidate(
        candidate('https://x.test/videoplayback?itag=1&range=0-50000', {
          method: 'network',
          mimeHint: 'video/mp4',
          mimeFromHeader: true,
          requestType: 'xmlhttprequest',
          partialResponse: true,
        }),
      ).kind,
    ).toBe('segment');
  });

  it.each([
    'https://cdn.x.test/v/stream_video/init_0.mp4',
    'https://cdn.x.test/v/init.mp4',
    'https://cdn.x.test/v/720p-init.mp4?token=t',
    'https://cdn.x.test/v/audio_init-2.m4a',
    'https://cdn.x.test/v/init-stream1.mp4',
    // As FFmpeg names the pieces of a DASH stream, also with the name of the film behind it.
    'https://cdn.x.test/v/init-stream0.webm',
    'https://cdn.x.test/v/chunk-stream0-00001.webm',
    'https://cdn.x.test/v/init-0.film.3x1080p.vp9.fmp4.mp4',
    'https://cdn.x.test/v/chunk-1-00012.film.3x1080p.vp9.fmp4.mp4',
  ])('treats the piece %s of a stream as one, whoever fetches it', (url) => {
    for (const method of ['network', 'resource-timing'] as const) {
      // Browsers play some streams themselves.
      for (const requestType of ['xmlhttprequest', 'media']) {
        expect(classifyCandidate(candidate(url, { method, requestType })).kind).toBe('segment');
      }
    }
  });

  it('keeps files named like segments when the page shows them', () => {
    const url = 'https://cdn.x.test/v/init.mp4';
    expect(classifyCandidate(candidate(url, { domSource: 'video' })).kind).toBe('media');
  });

  it('keeps films whose names only remind of a segment', () => {
    for (const name of ['chunk-1.mp4', 'chunk-2-2024.mp4', 'a-chunk-0-00001.mp4', 'init-1a.mp4']) {
      const found = classifyCandidate(
        candidate(`https://cdn.x.test/v/${name}`, { method: 'network', requestType: 'media' }),
      );
      expect(found.kind, name).toBe('media');
    }
  });

  it('keeps whole files fetched by scripts, unless the response was partial', () => {
    const url = 'https://cdn.x.test/v/initial-briefing.mp4';
    const fetched = { method: 'resource-timing' as const, requestType: 'xmlhttprequest' };
    expect(classifyCandidate(candidate(url, fetched)).kind).toBe('media');
    expect(classifyCandidate(candidate(url, { ...fetched, partialResponse: true })).kind).toBe(
      'segment',
    );
  });

  it('keeps partial responses requested by media elements as direct files', () => {
    expect(
      classifyCandidate(
        candidate('https://x.test/movie.mp4', {
          method: 'network',
          mimeHint: 'video/mp4',
          mimeFromHeader: true,
          requestType: 'media',
          partialResponse: true,
        }),
      ).kind,
    ).toBe('media');
  });

  it('leaves out pictures of which a script loads only a piece, to measure the connection', () => {
    const piece = (mimeHint: string, requestType: string, partialResponse = true) =>
      classifyCandidate(
        candidate('https://cdn.x.test/deliveries/6992/file.jpg?bust=1', {
          method: 'network',
          mimeHint,
          mimeFromHeader: true,
          requestType,
          partialResponse,
          size: 100_000_000,
        }),
      ).kind;
    expect(piece('image/png', 'xmlhttprequest')).toBe('ignore');
    // A picture of the page whose rest was already in the browser's cache.
    expect(piece('image/png', 'image')).toBe('media');
    expect(piece('image/png', 'xmlhttprequest', false)).toBe('media');
    // Maps are read in pieces from files that no browser shows.
    expect(piece('image/tiff', 'xmlhttprequest')).toBe('media');
  });
});

describe('classifyCandidate: advertisements', () => {
  it('flags media served from known ad networks', () => {
    expect(
      media(classifyCandidate(candidate('https://s0.2mdn.net/videoplayback/ad.mp4'))).likelyAd,
    ).toBe(true);
  });

  it('flags media inside ad-like containers', () => {
    expect(
      media(classifyCandidate(candidate('https://x.test/promo.mp4', { adHint: true }))).likelyAd,
    ).toBe(true);
  });

  it('does not flag ordinary media', () => {
    expect(media(classifyCandidate(candidate('https://x.test/clip.mp4'))).likelyAd).toBe(false);
  });
});

describe('classifyCandidate: players', () => {
  const notStarted = { started: false, encrypted: false, mediaSource: false, audio: false };
  const embedded = { started: null, encrypted: false, mediaSource: false, audio: false };

  it('lists an embedded YouTube player as needing the official download method', () => {
    const result = media(
      classifyCandidate(
        candidate('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0', {
          domSource: 'iframe',
          title: 'Course trailer',
          player: embedded,
        }),
      ),
    );
    expect(result).toMatchObject({
      key: 'player:embed:https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0',
      category: 'video',
      capability: 'none',
      unsupported: { code: 'official-download' },
      provider: 'youtube',
      title: 'Course trailer',
      thumbnailUrl: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
      player: {
        kind: 'embed',
        watchUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        videoId: 'dQw4w9WgXcQ',
        started: null,
      },
    });
  });

  it('explains embedded players of other providers', () => {
    const result = media(
      classifyCandidate(
        candidate('https://www.loom.com/embed/0123456789abcdef0123456789abcdef', {
          domSource: 'iframe',
          player: embedded,
        }),
      ),
    );
    expect(result).toMatchObject({
      unsupported: { code: 'embedded-player' },
      provider: 'loom',
      title: 'Loom video',
      player: { watchUrl: 'https://www.loom.com/share/0123456789abcdef0123456789abcdef' },
    });
  });

  it('keys element players by their element, not their Media Source address', () => {
    const first = media(
      classifyCandidate(
        candidate('blob:https://school.test/7d0d6c2e', {
          domSource: 'video',
          elementKey: 'm4',
          player: { ...notStarted, started: true, mediaSource: true },
        }),
      ),
    );
    const second = media(
      classifyCandidate(
        candidate('blob:https://school.test/a51f9b10', {
          domSource: 'video',
          elementKey: 'm4',
          player: { ...notStarted, started: true, mediaSource: true },
        }),
      ),
    );
    expect(first.key).toBe('player:top#m4');
    expect(second.key).toBe(first.key);
    expect(first).toMatchObject({
      unsupported: { code: 'blob-url' },
      title: 'Streaming video',
      player: { kind: 'element', started: true, mediaSource: true },
    });
  });

  it('distinguishes players that have not started from protected ones', () => {
    const idle = media(
      classifyCandidate(
        candidate('https://school.test/classroom/lesson-2', {
          domSource: 'video',
          elementKey: 'm1',
          frameUrl: 'https://player.school.test/v/9',
          player: notStarted,
        }),
      ),
    );
    expect(idle).toMatchObject({
      key: 'player:https://player.school.test/v/9#m1',
      unsupported: { code: 'player-not-started' },
      title: 'Video player',
    });
    const protectedPlayer = media(
      classifyCandidate(
        candidate('blob:https://tv.test/1', {
          domSource: 'video',
          elementKey: 'm2',
          player: { started: true, encrypted: true, mediaSource: true, audio: false },
        }),
      ),
    );
    expect(protectedPlayer.unsupported?.code).toBe('encrypted');
  });

  it("recognises the player on a provider's own page", () => {
    const result = media(
      classifyCandidate(
        candidate('blob:https://www.youtube.com/5c1e', {
          domSource: 'video',
          elementKey: 'm1',
          player: { started: true, encrypted: false, mediaSource: true, audio: false },
        }),
        { documentUrl: 'https://www.youtube.com/shorts/aB3_-x9Zk0Q' },
      ),
    );
    expect(result).toMatchObject({
      provider: 'youtube',
      unsupported: { code: 'official-download' },
      player: { videoId: 'aB3_-x9Zk0Q', watchUrl: 'https://www.youtube.com/watch?v=aB3_-x9Zk0Q' },
    });
  });

  it("names the player on a provider's video page after the page", () => {
    const player = (documentUrl: string, documentTitle: string, title: string | null = null) =>
      media(
        classifyCandidate(
          candidate('blob:https://video.test/5c1e', {
            domSource: 'video',
            elementKey: 'm1',
            title,
            player: { started: true, encrypted: false, mediaSource: true, audio: false },
          }),
          { documentUrl, documentTitle },
        ),
      );
    const watch = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
    expect(player(watch, '(3) Me at the zoo - YouTube')).toMatchObject({
      title: 'Me at the zoo',
      player: { titleFromPage: true },
    });
    expect(player('https://vimeo.com/76979871', 'A short film on Vimeo').title).toBe(
      'A short film',
    );
    // The element's own title wins; pages that are not one video keep the generic name.
    expect(player(watch, 'Me at the zoo - YouTube', 'Player title').title).toBe('Player title');
    expect(player('https://www.youtube.com/@channel', 'Channel - YouTube').title).toBe(
      'YouTube video',
    );
    expect(player(watch, 'YouTube').title).toBe('YouTube video');
  });

  it('goes on listing the video of a page while an advertisement runs in its player', () => {
    const playing = (documentUrl: string) =>
      media(
        classifyCandidate(
          candidate('blob:https://video.test/5c1e', {
            domSource: 'video',
            elementKey: 'm1',
            adHint: true,
            width: 1280,
            height: 720,
            duration: 15,
            player: { started: true, encrypted: false, mediaSource: true, audio: false },
          }),
          { documentUrl, documentTitle: 'Me at the zoo - YouTube' },
        ),
      );
    // The page names its video. The size and the length are those of the advertisement.
    expect(playing('https://www.youtube.com/watch?v=jNQXAC9IVRw')).toMatchObject({
      title: 'Me at the zoo',
      likelyAd: false,
      width: null,
      height: null,
      duration: null,
    });
    // On other pages such a player may well be the one of an advertisement.
    for (const page of ['https://www.youtube.com/', 'https://news.test/article']) {
      expect(playing(page)).toMatchObject({ likelyAd: true, duration: 15 });
    }
  });

  it('ignores player reports without an element or with unusable addresses', () => {
    expect(
      classifyCandidate(
        candidate('https://site.test/page', { domSource: 'video', player: notStarted }),
      ).kind,
    ).toBe('ignore');
    expect(
      classifyCandidate(candidate('javascript:void(0)', { domSource: 'iframe', player: embedded }))
        .kind,
    ).toBe('ignore');
  });
});

describe('classifyCandidate: providers and official-only media', () => {
  it('attributes streams to the provider that serves them', () => {
    const result = media(
      classifyCandidate(
        candidate('https://stream.video.skool.com/Xyz123abc.m3u8?token=abc', {
          method: 'resource-timing',
        }),
      ),
    );
    expect(result).toMatchObject({ category: 'stream', capability: 'stream', provider: 'skool' });
  });

  it("never offers files from YouTube's media servers", () => {
    expect(
      classifyCandidate(
        candidate('https://rr4---sn-abc.googlevideo.com/videoplayback?mime=video%2Fmp4', {
          method: 'network',
          mimeHint: 'video/mp4',
          mimeFromHeader: true,
          requestType: 'media',
        }),
      ),
    ).toEqual({ kind: 'ignore', reason: 'official-platform' });
  });

  it.each([
    'https://player.twitch.tv/?video=106400740&parent=site.test',
    'https://www.twitch.tv/videos/106400740',
    'https://www.tiktok.com',
    'https://www.facebook.com/plugins/video.php?href=x',
  ])('offers nothing that the player of such a platform loads: %s', (documentUrl) => {
    for (const url of ['https://d2x.cloudfront.test/index-dvr.m3u8', 'https://d2x.test/a.mp4']) {
      for (const method of ['network', 'resource-timing'] as const) {
        expect(
          classifyCandidate(candidate(url, { method, requestType: 'media' }), { documentUrl }),
        ).toEqual({ kind: 'ignore', reason: 'official-platform' });
      }
    }
  });

  it('names the player that shows such a file, without its address', () => {
    const documentUrl = 'https://clips.twitch.tv/embed?clip=SomeClip&parent=site.test';
    const clip = candidate('https://d2x.cloudfront.test/clip.mp4?token=fixture-token-1', {
      domSource: 'video',
      elementKey: 'm1',
      play: 1,
      width: 1280,
      height: 720,
      duration: 30,
    });
    const result = media(classifyCandidate(clip, { documentUrl }));
    expect(result).toMatchObject({
      category: 'video',
      capability: 'none',
      unsupported: { code: 'official-download' },
      provider: 'twitch',
      width: 1280,
      duration: 30,
      player: { kind: 'element', started: true, watchUrl: 'https://clips.twitch.tv/SomeClip' },
    });
    expect(JSON.stringify(result)).not.toContain('cloudfront');
  });

  it('still lists the pictures and links on their pages', () => {
    const documentUrl = 'https://www.facebook.com/somepage';
    const picture = candidate('https://cdn.test/photo.jpg', { domSource: 'img' });
    const link = candidate('https://files.test/talk.mp4', { domSource: 'link' });
    for (const found of [picture, link]) {
      expect(media(classifyCandidate(found, { documentUrl })).capability).toBe('direct');
    }
  });
});
