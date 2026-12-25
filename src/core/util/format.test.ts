import { describe, expect, it } from 'vitest';
import {
  formatBitrate,
  formatBytes,
  formatDuration,
  formatEta,
  formatList,
  formatResolution,
} from './format';

describe('formatBytes', () => {
  it.each([
    [0, '0 B'],
    [999, '999 B'],
    [1536, '1.5 KB'],
    [10 * 1024 * 1024, '10 MB'],
    [1.25 * 1024 ** 3, '1.25 GB'],
    [null, 'Unknown'],
  ])('%s -> %s', (bytes, expected) => {
    expect(formatBytes(bytes)).toBe(expected);
  });

  it('marks estimates', () => {
    expect(formatBytes(2048, true)).toBe('≈ 2 KB');
  });
});

describe('formatDuration', () => {
  it.each([
    [5, '0:05'],
    [65.4, '1:05'],
    [3725, '1:02:05'],
    [null, 'Unknown'],
  ])('%s -> %s', (seconds, expected) => {
    expect(formatDuration(seconds)).toBe(expected);
  });
});

describe('formatBitrate', () => {
  it.each([
    [128_000, '128 kbps'],
    [4_500_000, '4.5 Mbps'],
    [null, 'Unknown'],
  ])('%s -> %s', (bps, expected) => {
    expect(formatBitrate(bps)).toBe(expected);
  });
});

describe('formatResolution', () => {
  it('formats known dimensions', () => {
    expect(formatResolution(1920, 1080)).toBe('1920×1080');
  });

  it('reports a height-only resolution as a quality label', () => {
    expect(formatResolution(null, 720)).toBe('720p');
  });

  it('is Unknown without dimensions', () => {
    expect(formatResolution(null, null)).toBe('Unknown');
  });
});

describe('formatEta', () => {
  it.each([
    [42, '42s left'],
    [125, '2m 5s left'],
    [3700, '1h 1m left'],
    [null, ''],
  ])('%s -> %s', (seconds, expected) => {
    expect(formatEta(seconds)).toBe(expected);
  });
});

describe('formatList', () => {
  it.each([
    [[], ''],
    [['A'], 'A'],
    [['A', 'B'], 'A and B'],
    [['A', 'B', 'C'], 'A, B and C'],
    [['A', 'B', 'C', 'D', 'E'], 'A, B, C and 2 more'],
  ])('%j -> %s', (names, expected) => {
    expect(formatList(names)).toBe(expected);
  });
});
