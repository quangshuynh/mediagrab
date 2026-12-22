import { describe, expect, it } from 'vitest';
import { finalizeFilename, sanitizePath, sanitizeSegment, uniquePaths } from './filename';

describe('sanitizeSegment', () => {
  it('replaces characters that are reserved on Windows, macOS or Linux', () => {
    expect(sanitizeSegment('My: Video?*.mp4')).toBe('My_ Video__.mp4');
    expect(sanitizeSegment('a<b>c"d|e.png')).toBe('a_b_c_d_e.png');
  });

  it('removes control and bidirectional override characters', () => {
    expect(sanitizeSegment('clip\u202Egnp.exe\u0001.mp4')).toBe('clipgnp.exe.mp4');
  });

  it('protects reserved Windows device names', () => {
    expect(sanitizeSegment('CON')).toBe('_CON');
    expect(sanitizeSegment('con.txt')).toBe('_con.txt');
    expect(sanitizeSegment('LPT1.mp4')).toBe('_LPT1.mp4');
    expect(sanitizeSegment('CONSOLE.mp4')).toBe('CONSOLE.mp4');
  });

  it('strips leading dots and trailing dots or spaces', () => {
    expect(sanitizeSegment('.hidden.mp4')).toBe('hidden.mp4');
    expect(sanitizeSegment('video. . ')).toBe('video');
  });

  it('falls back to "untitled" when nothing usable remains', () => {
    expect(sanitizeSegment('')).toBe('untitled');
    expect(sanitizeSegment('...')).toBe('untitled');
    expect(sanitizeSegment('\u0000\u0001')).toBe('untitled');
  });

  it('truncates long names but keeps the extension', () => {
    const result = sanitizeSegment(`${'a'.repeat(300)}.mp4`);
    expect(result.length).toBeLessThanOrEqual(120);
    expect(result.endsWith('.mp4')).toBe(true);
  });

  it('never cuts an emoji in half', () => {
    const name = sanitizeSegment(`${'a'.repeat(115)}${'\u{1F600}'.repeat(20)}.mp4`);
    expect(name.isWellFormed()).toBe(true);
    expect(name).toMatch(/\.mp4$/);
    expect(name.length).toBeLessThanOrEqual(120);
  });

  it('keeps Unicode letters and normalises them to NFC', () => {
    expect(sanitizeSegment('re\u0301sume\u0301.mp4')).toBe('r\u00e9sum\u00e9.mp4');
  });
});

describe('sanitizePath', () => {
  it('drops parent-directory references and absolute prefixes', () => {
    expect(sanitizePath('MediaGrab/../etc/passwd')).toBe('MediaGrab/etc/passwd');
    expect(sanitizePath('/abs/path.mp4')).toBe('abs/path.mp4');
  });

  it('treats backslashes as separators', () => {
    expect(sanitizePath('C:\\Users\\clip.mp4')).toBe('C_/Users/clip.mp4');
  });

  it('removes empty and dot-only segments', () => {
    expect(sanitizePath('a//./b/clip.mp4')).toBe('a/b/clip.mp4');
  });

  it('keeps the overall path within the length limit', () => {
    const path = sanitizePath(`${'d'.repeat(100)}/${'e'.repeat(100)}/${'f'.repeat(100)}/clip.mp4`);
    expect(path.length).toBeLessThanOrEqual(240);
    expect(path.endsWith('/clip.mp4')).toBe(true);
  });
});

describe('finalizeFilename', () => {
  it('keeps a matching media extension', () => {
    expect(finalizeFilename('clip.mp4', 'mp4')).toBe('clip.mp4');
  });

  it('appends the media extension when the name has a non-media extension', () => {
    expect(finalizeFilename('stream.php', 'mp4')).toBe('stream.php.mp4');
    expect(finalizeFilename('setup.exe', 'mp4')).toBe('setup.exe.mp4');
  });

  it('neutralises a dangerous extension when the real format is unknown', () => {
    expect(finalizeFilename('photo.exe', null)).toBe('photo_exe');
  });

  it('keeps a name without an extension when the format is unknown', () => {
    expect(finalizeFilename('render', null)).toBe('render');
  });

  it('accepts another extension of the same format', () => {
    expect(finalizeFilename('song.m4a', 'mp4')).toBe('song.m4a');
    expect(finalizeFilename('photo.JPEG', 'jpg')).toBe('photo.JPEG');
    expect(finalizeFilename('clip.m2ts', 'ts')).toBe('clip.m2ts');
  });

  it('appends the real extension to that of another media format', () => {
    // Many sites serve photo.jpg.webp, which a template without {extension} calls photo.jpg.
    expect(finalizeFilename('photo.jpg', 'webp')).toBe('photo.jpg.webp');
    expect(finalizeFilename('clip.mp4', 'png')).toBe('clip.mp4.png');
  });
});

describe('uniquePaths', () => {
  it('numbers duplicate paths within a batch before the extension', () => {
    expect(uniquePaths(['a/clip.mp4', 'a/clip.mp4', 'a/CLIP.mp4', 'b/clip.mp4'])).toEqual([
      'a/clip.mp4',
      'a/clip (2).mp4',
      'a/CLIP (3).mp4',
      'b/clip.mp4',
    ]);
  });

  it('handles names without an extension', () => {
    expect(uniquePaths(['notes', 'notes'])).toEqual(['notes', 'notes (2)']);
  });
});
