import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { FrameSummary } from '../core/diagnostics';
import { FrameState, filteredText } from './diagnostics';

const counts = {
  players: 0,
  direct: 0,
  manifests: 0,
  parts: 0,
  unsupported: 0,
  filtered: 0,
  segments: 0,
};

describe('filteredText', () => {
  it('names only the kinds of items that were left out', () => {
    expect(filteredText(counts)).toBe('None');
    expect(filteredText({ ...counts, filtered: 11, segments: 11 })).toBe('11 stream fragments');
    expect(filteredText({ ...counts, filtered: 1 })).toBe('1 ad, thumbnail or hidden item');
    expect(filteredText({ ...counts, filtered: 4, segments: 1 })).toBe(
      '3 ads, thumbnails or hidden items, 1 stream fragment',
    );
    expect(filteredText({ ...counts, filtered: 25, manifests: 27, parts: 25 })).toBe(
      '25 playlists of other streams',
    );
  });
});

describe('FrameState', () => {
  const render = (overrides: Partial<FrameSummary>) =>
    renderToStaticMarkup(
      <FrameState
        frame={{
          origin: 'https://frame.test',
          detector: false,
          access: false,
          readable: false,
          player: null,
          ...overrides,
        }}
        onRescan={() => undefined}
      />,
    );

  it('offers access only where it could change what MediaGrab finds', () => {
    expect(render({ readable: true })).toContain('Readable');
    expect(render({ player: 'permission-required' })).toContain('Allow');
    // Access to a YouTube frame changes nothing: YouTube allows only its own tools.
    const youtube = render({ player: 'official-download' });
    expect(youtube).toContain('Official download required');
    expect(youtube).not.toContain('Allow');
    // A frame without a recognised player may still hold an unrecognised one.
    const other = render({});
    expect(other).toContain('No player found');
    expect(other).toContain('Allow');
  });
});
