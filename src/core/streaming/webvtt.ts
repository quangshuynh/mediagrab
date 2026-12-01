/**
 * Joins the WebVTT files of a segmented HLS subtitle track into one file:
 * one WEBVTT header, the cue blocks of every segment in order. Segment
 * headers and HLS timestamp-mapping lines are dropped.
 */
export function mergeWebVttSegments(segments: string[]): string {
  const blocks: string[] = [];
  for (const segment of segments) {
    const text = segment.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    const parts = text.split(/\n{2,}/);
    for (const [index, part] of parts.entries()) {
      const block = part.trim();
      if (!block) continue;
      // The first block of each segment is its header (WEBVTT plus optional metadata).
      if (index === 0 && block.startsWith('WEBVTT')) continue;
      if (block.startsWith('X-TIMESTAMP-MAP')) continue;
      blocks.push(block);
    }
  }
  return blocks.length === 0 ? 'WEBVTT\n' : `WEBVTT\n\n${blocks.join('\n\n')}\n`;
}
