import { describe, expect, it } from 'vitest';
import { expectedBytes, type TrackProgress } from './progress';

const track = (values: Partial<TrackProgress> = {}): TrackProgress => ({
  estimate: null,
  size: null,
  segments: 100,
  segmentsDone: 0,
  bytesDone: 0,
  ...values,
});

describe('expectedBytes', () => {
  it('starts with the estimate from the bit rate', () => {
    expect(expectedBytes([track({ estimate: 5000 }), track({ estimate: 300 })])).toBe(5300);
  });

  it('goes by the segments fetched so far as soon as they say enough', () => {
    // The bit rate in a manifest is a peak: real streams are often much smaller.
    expect(expectedBytes([track({ estimate: 5000, segmentsDone: 2, bytesDone: 50 })])).toBe(5000);
    expect(expectedBytes([track({ estimate: 5000, segmentsDone: 10, bytesDone: 250 })])).toBe(2500);
  });

  it('is exact for tracks whose size the server states and for finished ones', () => {
    expect(
      expectedBytes([
        track({ estimate: 5000, size: 4321, segments: 1 }),
        track({ estimate: 300, segments: 2, segmentsDone: 2, bytesDone: 222 }),
      ]),
    ).toBe(4543);
  });

  it('is unknown when nothing says how large a track is', () => {
    expect(expectedBytes([track({ estimate: 5000 }), track()])).toBeNull();
  });
});
