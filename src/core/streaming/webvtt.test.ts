import { describe, expect, it } from 'vitest';
import { mergeWebVttSegments } from './webvtt';

describe('mergeWebVttSegments', () => {
  it('keeps one header and all cues in order', () => {
    const merged = mergeWebVttSegments([
      'WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:900000,LOCAL:00:00:00.000\n\n00:00:01.000 --> 00:00:02.000\nHello\n',
      'WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:900000,LOCAL:00:00:00.000\n\n00:00:05.000 --> 00:00:06.000\nWorld\n',
    ]);
    expect(merged).toBe(
      'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n\n00:00:05.000 --> 00:00:06.000\nWorld\n',
    );
  });

  it('drops empty segments and normalises line endings', () => {
    expect(
      mergeWebVttSegments([
        'WEBVTT\r\n\r\n',
        'WEBVTT\r\n\r\n00:00:01.000 --> 00:00:02.000\r\nHi\r\n',
      ]),
    ).toBe('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHi\n');
  });

  it('returns a valid empty file when there are no cues', () => {
    expect(mergeWebVttSegments([])).toBe('WEBVTT\n');
  });
});
