import { describe, expect, it } from 'vitest';
import { expiryOf } from './expiry';

const token = (claims: object) =>
  `eyJhbGciOiJub25lIn0.${btoa(JSON.stringify(claims)).replace(/=+$/, '')}.c2ln`;

describe('expiryOf', () => {
  it('reads the end of an address from its parameters', () => {
    expect(expiryOf('https://a.test/v.mp4?expires=1700000000&signature=ab')).toBe(
      1_700_000_000_000,
    );
    expect(expiryOf('https://a.test/v.mp4?Expires=1700000000123')).toBe(1_700_000_000_123);
    expect(
      expiryOf(
        'https://a.test/v.mp4?X-Amz-Date=20260102T030405Z&X-Amz-Expires=60&X-Amz-Signature=a',
      ),
    ).toBe(Date.UTC(2026, 0, 2, 3, 5, 5));
  });

  it('reads it from a signed token and from a signed folder', () => {
    expect(expiryOf(`https://a.test/v.m3u8?token=${token({ exp: 1_700_000_000 })}`)).toBe(
      1_700_000_000_000,
    );
    expect(expiryOf('https://a.test/exp=1700000000~acl=%2F*~hmac=0a/v.m3u8')).toBe(
      1_700_000_000_000,
    );
    expect(expiryOf('https://a.test/v.m3u8?hdnts=st=1~exp=1700000000~acl=/*~hmac=0a')).toBe(
      1_700_000_000_000,
    );
  });

  it('takes the earliest end when an address names several', () => {
    const url = `https://a.test/v.m3u8?expires=1800000000&token=${token({ exp: 1_700_000_000 })}`;
    expect(expiryOf(url)).toBe(1_700_000_000_000);
  });

  it('says nothing about addresses that do not tell', () => {
    for (const url of [
      'https://a.test/v.mp4',
      'https://a.test/v.mp4?expires=300',
      'https://a.test/v.mp4?token=abc.def.ghi',
      'https://a.test/v.mp4?X-Amz-Date=yesterday&X-Amz-Expires=60',
      'blob:https://a.test/1',
      'not an address',
    ]) {
      expect(expiryOf(url), url).toBeNull();
    }
  });
});
