import { describe, expect, it } from 'vitest';
import { canonicalKey } from './canonical';

describe('canonicalKey', () => {
  it('ignores fragments, default ports and host case', () => {
    expect(canonicalKey('HTTPS://CDN.Example.com:443/a.mp4#t=10')).toBe(
      'https://cdn.example.com/a.mp4',
    );
  });

  it('sorts query parameters so equivalent URLs collapse', () => {
    expect(canonicalKey('https://x.test/v.mp4?b=2&a=1')).toBe(
      canonicalKey('https://x.test/v.mp4?a=1&b=2'),
    );
  });

  it('drops tracking and cache-busting parameters', () => {
    expect(canonicalKey('https://x.test/v.mp4?utm_source=feed&_=1712&cb=9&id=4')).toBe(
      'https://x.test/v.mp4?id=4',
    );
  });

  it('drops byte-range parameters so range requests of one file collapse', () => {
    expect(canonicalKey('https://x.test/v.mp4?range=0-1000')).toBe(
      canonicalKey('https://x.test/v.mp4?range=1001-2000'),
    );
  });

  it('keeps meaningful parameters', () => {
    expect(canonicalKey('https://x.test/img?w=640')).not.toBe(
      canonicalKey('https://x.test/img?w=1280'),
    );
  });

  it('keeps path case, which is significant on most servers', () => {
    expect(canonicalKey('https://x.test/A.png')).not.toBe(canonicalKey('https://x.test/a.png'));
  });

  it('hashes data URLs into a short stable key', () => {
    const key = canonicalKey('data:image/png;base64,iVBORw0KGgo=');
    expect(key).toMatch(/^data:image\/png#[0-9a-z]+$/);
    expect(canonicalKey('data:image/png;base64,iVBORw0KGgo=')).toBe(key);
  });

  it('keeps blob URLs as they are, since each one is unique', () => {
    expect(canonicalKey('blob:https://x.test/1234')).toBe('blob:https://x.test/1234');
  });
});
