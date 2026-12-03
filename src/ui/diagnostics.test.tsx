import { describe, expect, it } from 'vitest';
import { filteredText } from './diagnostics';

const counts = { players: 0, direct: 0, manifests: 0, unsupported: 0, filtered: 0, segments: 0 };

describe('filteredText', () => {
  it('names only the kinds of items that were left out', () => {
    expect(filteredText(counts)).toBe('None');
    expect(filteredText({ ...counts, filtered: 11, segments: 11 })).toBe('11 stream fragments');
    expect(filteredText({ ...counts, filtered: 1 })).toBe('1 ad, thumbnail or hidden item');
    expect(filteredText({ ...counts, filtered: 4, segments: 1 })).toBe(
      '3 ads, thumbnails or hidden items, 1 stream fragment',
    );
  });
});
