import { describe, expect, it } from 'vitest';
import {
  extensionForMime,
  extensionFromUrl,
  filenameFromContentDisposition,
  isGenericMime,
  lookupExtension,
  lookupMime,
  normalizeMime,
} from './formats';

describe('extensionFromUrl', () => {
  it.each([
    ['https://x.com/a/b/Clip.MP4?x=1#t', 'mp4'],
    ['https://x.com/a/b/', null],
    ['https://x.com/file', null],
    ['https://x.com/archive.tar.gz', 'gz'],
    ['https://x.com/%E2%9C%93.webm', 'webm'],
    ['https://x.com/a.mp4;jsessionid=1', 'mp4'],
    ['https://x.com/name.verylongextension', null],
    ['data:image/png;base64,AAAA', null],
    ['not a url', null],
  ])('%s -> %s', (url, expected) => {
    expect(extensionFromUrl(url)).toBe(expected);
  });
});

describe('normalizeMime', () => {
  it('lowercases, strips parameters and keeps codecs separately', () => {
    expect(normalizeMime('Video/MP4; codecs="avc1.42E01E, mp4a.40.2"')).toEqual({
      mime: 'video/mp4',
      codecs: 'avc1.42E01E, mp4a.40.2',
    });
  });

  it.each([
    ['audio/x-wav', 'audio/wav'],
    ['audio/wave', 'audio/wav'],
    ['image/jpg', 'image/jpeg'],
    ['image/pjpeg', 'image/jpeg'],
    ['audio/mp3', 'audio/mpeg'],
    ['audio/x-m4a', 'audio/mp4'],
    ['application/x-mpegURL', 'application/vnd.apple.mpegurl'],
    ['audio/mpegurl', 'application/vnd.apple.mpegurl'],
    ['application/vnd.apple.mpegURL', 'application/vnd.apple.mpegurl'],
    ['image/vnd.microsoft.icon', 'image/x-icon'],
    ['application/x-subrip', 'application/x-subrip'],
  ])('maps alias %s to %s', (raw, expected) => {
    expect(normalizeMime(raw).mime).toBe(expected);
  });

  it.each(['', '   ', 'not a mime', null, undefined])('returns null mime for %s', (raw) => {
    expect(normalizeMime(raw).mime).toBeNull();
  });
});

describe('isGenericMime', () => {
  it.each([
    ['application/octet-stream', true],
    ['binary/octet-stream', true],
    ['application/force-download', true],
    ['text/plain', true],
    [null, true],
    ['video/mp4', false],
    ['text/vtt', false],
  ])('%s -> %s', (mime, expected) => {
    expect(isGenericMime(mime)).toBe(expected);
  });
});

describe('lookupExtension', () => {
  it('knows container formats per category', () => {
    expect(lookupExtension('mkv')).toMatchObject({ category: 'video', mime: 'video/x-matroska' });
    expect(lookupExtension('flac')).toMatchObject({ category: 'audio', mime: 'audio/flac' });
    expect(lookupExtension('avif')).toMatchObject({ category: 'image', mime: 'image/avif' });
    expect(lookupExtension('srt')).toMatchObject({ category: 'subtitle' });
  });

  it('marks manifests as streams with their protocol', () => {
    expect(lookupExtension('m3u8')).toMatchObject({ category: 'stream', protocol: 'hls' });
    expect(lookupExtension('mpd')).toMatchObject({ category: 'stream', protocol: 'dash' });
  });

  it('marks fragment formats as segments', () => {
    expect(lookupExtension('m4s')?.category).toBe('segment');
  });

  it('requires MIME confirmation for .ts so TypeScript files are not mistaken for video', () => {
    expect(lookupExtension('ts')).toMatchObject({
      category: 'segment',
      needsMimeConfirmation: true,
    });
  });

  it('returns null for non-media extensions', () => {
    expect(lookupExtension('exe')).toBeNull();
    expect(lookupExtension('html')).toBeNull();
  });
});

describe('lookupMime', () => {
  it.each([
    ['audio/flac', 'audio', 'flac'],
    ['video/webm', 'video', 'webm'],
    ['image/svg+xml', 'image', 'svg'],
    ['text/vtt', 'subtitle', 'vtt'],
    ['application/dash+xml', 'stream', 'mpd'],
    ['application/vnd.apple.mpegurl', 'stream', 'm3u8'],
    ['video/mp2t', 'segment', 'ts'],
  ])('%s -> %s/%s', (mime, category, extension) => {
    expect(lookupMime(mime)).toMatchObject({ category, extension });
  });

  it('falls back on the top-level type for unlisted subtypes', () => {
    expect(lookupMime('video/x-unknown-codec')).toMatchObject({
      category: 'video',
      extension: null,
    });
  });

  it('returns null for documents and scripts', () => {
    expect(lookupMime('text/html')).toBeNull();
    expect(lookupMime('application/javascript')).toBeNull();
  });
});

describe('extensionForMime', () => {
  it('returns the canonical extension', () => {
    expect(extensionForMime('audio/mpeg')).toBe('mp3');
    expect(extensionForMime('image/jpeg')).toBe('jpg');
    expect(extensionForMime('application/octet-stream')).toBeNull();
  });
});

describe('filenameFromContentDisposition', () => {
  it.each([
    ['attachment; filename="clip one.mp4"', 'clip one.mp4'],
    ['attachment; filename=plain.mp3', 'plain.mp3'],
    ["attachment; filename*=UTF-8''%E2%9C%93%20check.webm", '✓ check.webm'],
    ['attachment; filename="fallback.mp4"; filename*=UTF-8\'\'r%C3%A9sum%C3%A9.mp4', 'résumé.mp4'],
    ['inline', null],
    ['', null],
    [null, null],
  ])('%s -> %s', (header, expected) => {
    expect(filenameFromContentDisposition(header)).toBe(expected);
  });
});
