import { describe, expect, it } from 'vitest';
import { outputMime, remuxable, type SegmentPlan } from './plan';

const plan = (container: SegmentPlan['container'], extension: string): SegmentPlan => ({
  container,
  extension,
  init: null,
  segments: [],
  timeOffset: 0,
  duration: null,
  estimatedSize: null,
});

describe('outputMime', () => {
  it.each([
    [plan('ts', 'ts'), 'muxed', 'video/mp2t'],
    [plan('fmp4', 'mp4'), 'video', 'video/mp4'],
    [plan('fmp4', 'm4a'), 'audio', 'audio/mp4'],
    [plan('webm', 'webm'), 'video', 'video/webm'],
    [plan('webm', 'webm'), 'audio', 'audio/webm'],
    [plan('aac', 'aac'), 'audio', 'audio/aac'],
    [plan('mp3', 'mp3'), 'audio', 'audio/mpeg'],
    [plan('vtt', 'vtt'), 'subtitle', 'text/vtt'],
    [plan('raw', 'ttml'), 'subtitle', 'application/ttml+xml'],
  ] as const)('%o as %s is %s', (input, role, expected) => {
    expect(outputMime(input, role)).toBe(expected);
  });
});

describe('remuxable', () => {
  it.each([
    [['ts'], true],
    [['ts', 'ts'], true],
    [['fmp4', 'fmp4'], true],
    [['fmp4'], false],
    [['ts', 'fmp4'], false],
    [['webm', 'webm'], false],
    [['aac'], false],
    [['ts', 'aac'], false],
    [['ts', 'ts', 'ts'], false],
    [[], false],
  ] as const)('%o: %s', (containers, expected) => {
    expect(remuxable(containers)).toBe(expected);
  });
});
