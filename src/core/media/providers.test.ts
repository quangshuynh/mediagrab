import { describe, expect, it } from 'vitest';
import {
  isProviderId,
  officialDownloads,
  officialPlatform,
  providerFromEmbedUrl,
  providerFromMediaUrl,
  providerFromPageUrl,
  providerThumbnail,
} from './providers';

describe('providerFromEmbedUrl', () => {
  it.each([
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42', 'dQw4w9WgXcQ'],
    ['https://m.youtube.com/watch?v=dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://www.youtube.com/embed/dQw4w9WgXcQ?rel=0', 'dQw4w9WgXcQ'],
    ['https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://www.youtube.com/shorts/aB3_-x9Zk0Q', 'aB3_-x9Zk0Q'],
    ['https://www.youtube.com/live/dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://youtu.be/dQw4w9WgXcQ?si=share', 'dQw4w9WgXcQ'],
  ])('recognises the YouTube video in %s', (url, videoId) => {
    expect(providerFromEmbedUrl(url)).toEqual({
      id: 'youtube',
      name: 'YouTube',
      policy: 'official',
      videoId,
      watchUrl: `https://www.youtube.com/watch?v=${videoId}`,
    });
  });

  it.each([
    'https://www.youtube.com/embed/videoseries?list=PL123',
    'https://www.youtube.com/@creator',
    'https://www.youtube.com/watch?v=not-a-valid-id-at-all',
    'https://www.youtube.com/',
  ])('recognises YouTube without inventing a video id for %s', (url) => {
    expect(providerFromEmbedUrl(url)).toMatchObject({
      id: 'youtube',
      videoId: null,
      watchUrl: null,
    });
  });

  it('keeps the privacy hash of unlisted Vimeo videos', () => {
    expect(providerFromEmbedUrl('https://player.vimeo.com/video/76979871?h=8272103f6e')).toEqual({
      id: 'vimeo',
      name: 'Vimeo',
      policy: 'owner',
      videoId: '76979871',
      watchUrl: 'https://vimeo.com/76979871/8272103f6e',
    });
    expect(providerFromPageUrl('https://vimeo.com/76979871')).toMatchObject({
      videoId: '76979871',
      watchUrl: 'https://vimeo.com/76979871',
    });
    expect(providerFromPageUrl('https://vimeo.com/76979871/8272103f6e')).toMatchObject({
      watchUrl: 'https://vimeo.com/76979871/8272103f6e',
    });
    // Player addresses keep no hash in their path: that segment is the video id.
    expect(providerFromEmbedUrl('https://player.vimeo.com/video/76979871')).toMatchObject({
      videoId: '76979871',
      watchUrl: 'https://vimeo.com/76979871',
    });
  });

  it('turns Loom embeds into their share page', () => {
    const id = '0123456789abcdef0123456789abcdef';
    expect(providerFromEmbedUrl(`https://www.loom.com/embed/${id}?hideEmbedTopBar=true`)).toEqual({
      id: 'loom',
      name: 'Loom',
      policy: 'owner',
      videoId: id,
      watchUrl: `https://www.loom.com/share/${id}`,
    });
    expect(providerFromEmbedUrl('https://www.loom.com/looms/videos')).toMatchObject({
      id: 'loom',
      videoId: null,
    });
  });

  it('reads Wistia media ids from iframe and media addresses', () => {
    expect(
      providerFromEmbedUrl('https://fast.wistia.net/embed/iframe/abc123xyz9?videoFoam=true'),
    ).toMatchObject({ id: 'wistia', videoId: 'abc123xyz9' });
    expect(providerFromEmbedUrl('https://acme.wistia.com/medias/abc123xyz9')).toMatchObject({
      id: 'wistia',
      videoId: 'abc123xyz9',
    });
  });

  it('reads Mux playback ids from player and stream addresses', () => {
    expect(
      providerFromEmbedUrl('https://player.mux.com/a4nOgmxGWg6gULfcBbAa00gXyfcwPnAFldF8RdsNyk8M'),
    ).toMatchObject({
      id: 'mux',
      policy: 'stream',
      videoId: 'a4nOgmxGWg6gULfcBbAa00gXyfcwPnAFldF8RdsNyk8M',
    });
  });

  it.each([
    ['https://www.dailymotion.com/embed/video/x8abc12', 'dailymotion'],
    ['https://players.brightcove.net/123/default_default/index.html?videoId=1', 'brightcove'],
    ['https://cdn.jwplayer.com/players/abcd1234-xyz.html', 'jwplayer'],
    ['https://play.vidyard.com/AbC123.html', 'vidyard'],
    ['https://iframe.mediadelivery.net/embed/1234/abcd', 'bunny'],
    ['https://iframe.videodelivery.net/5d5bc37ffcf54c9b82e996823bffbb81', 'cloudflare'],
    ['https://drive.google.com/file/d/1AbC/preview', 'google-drive'],
    ['https://streamable.com/e/abc12', 'streamable'],
    ['https://www.facebook.com/plugins/video.php?href=x', 'facebook'],
    ['https://www.tiktok.com/embed/v2/7101234567890123456', 'tiktok'],
    ['https://player.twitch.tv/?channel=example&parent=site.test', 'twitch'],
    ['https://www.skool.com/some-group/classroom/abc?md=def', 'skool'],
  ])('recognises %s as %s', (url, id) => {
    expect(providerFromEmbedUrl(url)?.id).toBe(id);
  });

  it.each([
    'https://example.com/embed/video/1',
    'https://drive.google.com/drive/my-drive',
    'https://www.facebook.com/somepage',
    'about:blank',
    'javascript:alert(1)',
    'not a url',
  ])('does not claim %s', (url) => {
    expect(providerFromEmbedUrl(url)).toBeNull();
  });

  it('does not match look-alike hosts', () => {
    expect(providerFromEmbedUrl('https://notyoutube.com/watch?v=dQw4w9WgXcQ')).toBeNull();
    expect(providerFromEmbedUrl('https://youtube.com.evil.test/watch?v=dQw4w9WgXcQ')).toBeNull();
  });

  it.each([
    [
      'https://www.dailymotion.com/embed/video/x8abc12?autoplay=1',
      'https://www.dailymotion.com/video/x8abc12',
    ],
    [
      'https://geo.dailymotion.com/player/xa1b2.html?video=x8abc12',
      'https://www.dailymotion.com/video/x8abc12',
    ],
    ['https://dai.ly/x8abc12', 'https://www.dailymotion.com/video/x8abc12'],
    [
      'https://player.twitch.tv/?video=v106400740&parent=site.test',
      'https://www.twitch.tv/videos/106400740',
    ],
    [
      'https://player.twitch.tv/?channel=some_channel&parent=site.test',
      'https://www.twitch.tv/some_channel',
    ],
    [
      'https://clips.twitch.tv/embed?clip=SomeClip-a_1&parent=site.test',
      'https://clips.twitch.tv/SomeClip-a_1',
    ],
    [
      'https://www.facebook.com/plugins/video.php?href=https%3A%2F%2Fwww.facebook.com%2Fpage%2Fvideos%2F1234567890%2F&width=500',
      'https://www.facebook.com/page/videos/1234567890/',
    ],
  ])('leads from the player %s to the page of its video', (url, page) => {
    expect(providerFromEmbedUrl(url)?.watchUrl).toBe(page);
  });

  it.each([
    'https://geo.dailymotion.com/player.html?video=../../evil',
    'https://player.twitch.tv/?channel=a%2F..%2Fb&parent=site.test',
    'https://www.facebook.com/plugins/video.php?href=https%3A%2F%2Fevil.test%2Fvideo',
    'https://www.facebook.com/plugins/video.php?href=javascript%3Aalert(1)',
    'https://www.tiktok.com/embed/v2/7101234567890123456',
  ])('gives no page where the address of the player names none that is safe: %s', (url) => {
    expect(providerFromEmbedUrl(url)).toMatchObject({ policy: 'official', watchUrl: null });
  });
});

describe('officialPlatform', () => {
  it.each([
    ['https://www.youtube.com/feed/history', 'youtube'],
    ['https://www.youtube-nocookie.com', 'youtube'],
    ['https://geo.dailymotion.com', 'dailymotion'],
    ['https://www.facebook.com/somepage', 'facebook'],
    ['https://www.tiktok.com', 'tiktok'],
    ['https://www.tiktok.com/@user/video/7101234567890123456', 'tiktok'],
    ['https://player.twitch.tv', 'twitch'],
    ['https://www.twitch.tv/videos/106400740', 'twitch'],
  ])('knows every page of a platform, by its address or its site alone: %s', (url, id) => {
    expect(officialPlatform(url)?.id).toBe(id);
    expect(providerFromPageUrl(url)?.id).toBe(id);
  });

  it.each(['https://vimeo.com/76979871', 'https://notfacebook.com/', 'https://site.test/', 'null'])(
    'leaves other sites alone: %s',
    (url) => {
      expect(officialPlatform(url)).toBeNull();
    },
  );
});

describe('providerFromMediaUrl', () => {
  it.each([
    ['https://stream.video.skool.com/abcdef.m3u8?token=redacted', 'skool'],
    ['https://stream.mux.com/abcdef.m3u8', 'mux'],
    ['https://manifest-gcp-us-east1-vop1.fastly.mux.com/x/rendition.m3u8', 'mux'],
    ['https://rr3---sn-abc.googlevideo.com/videoplayback?expire=1', 'youtube'],
    ['https://vod-adaptive-ak.vimeocdn.com/exp=1/playlist.m3u8', 'vimeo'],
    ['https://embed-cloudfront.wistia.com/deliveries/abc.bin', 'wistia'],
    ['https://vz-abc-123.b-cdn.net/guid/playlist.m3u8', 'bunny'],
    ['https://customer-abc.cloudflarestream.com/uid/manifest/video.m3u8', 'cloudflare'],
  ])('attributes %s to %s', (url, id) => {
    expect(providerFromMediaUrl(url)).toBe(id);
  });

  it('leaves unknown hosts unattributed', () => {
    expect(providerFromMediaUrl('https://cdn.example.test/video.mp4')).toBeNull();
    expect(providerFromMediaUrl('blob:https://site.test/1234')).toBeNull();
  });
});

describe('provider helpers', () => {
  it('builds the documented YouTube thumbnail address only when the id is known', () => {
    const video = providerFromEmbedUrl('https://youtu.be/dQw4w9WgXcQ');
    expect(video && providerThumbnail(video)).toBe(
      'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
    );
    const channel = providerFromEmbedUrl('https://www.youtube.com/@creator');
    expect(channel && providerThumbnail(channel)).toBeNull();
  });

  it('points YouTube to its own download tools', () => {
    expect(officialDownloads('youtube').map((link) => new URL(link.url).hostname)).toEqual([
      'studio.youtube.com',
      'support.google.com',
    ]);
    expect(officialDownloads('vimeo')).toEqual([]);
  });

  it('validates provider ids', () => {
    expect(isProviderId('youtube')).toBe(true);
    expect(isProviderId('myspace')).toBe(false);
    expect(isProviderId(7)).toBe(false);
  });
});
