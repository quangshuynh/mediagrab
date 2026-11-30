import { describe, expect, it } from 'vitest';
import { cleanText, hashString } from './text';

describe('cleanText', () => {
  it('collapses whitespace and trims', () => {
    expect(cleanText('  Big\n\t  Buck   Bunny  ')).toBe('Big Buck Bunny');
  });

  it('removes control characters and bidirectional overrides used for spoofing', () => {
    expect(cleanText('clip\u202Egnp.exe\u0007')).toBe('clipgnp.exe');
  });

  it('removes zero-width characters', () => {
    expect(cleanText('he\u200Bllo\uFEFF')).toBe('hello');
  });

  it('truncates to the maximum length with an ellipsis', () => {
    expect(cleanText('abcdefghij', 6)).toBe('abcde…');
  });

  it('returns null for empty or missing values', () => {
    expect(cleanText('   ')).toBeNull();
    expect(cleanText(null)).toBeNull();
    expect(cleanText(undefined)).toBeNull();
  });
});

describe('hashString', () => {
  it('is deterministic', () => {
    expect(hashString('https://example.com/a.mp4')).toBe(hashString('https://example.com/a.mp4'));
  });

  it('differs for different input', () => {
    expect(hashString('a')).not.toBe(hashString('b'));
  });

  it('produces a compact base-36 identifier', () => {
    expect(hashString('https://example.com/a.mp4')).toMatch(/^[0-9a-z]{1,11}$/);
  });
});
