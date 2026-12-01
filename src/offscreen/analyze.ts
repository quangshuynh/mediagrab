import type { StreamAnalysis, StreamProtocol } from '../core/media/types';
import { analyzeDash, parseDashManifest } from '../core/streaming/dash';
import { analyzeHls, parseHlsPlaylist } from '../core/streaming/hls';
import { fetchManifest } from './fetching';

/**
 * Loads and analyses a manifest. For HLS master playlists, the first variant's
 * media playlist is also read, because encryption keys, live status and the
 * duration are only declared there.
 */
export async function analyzeManifest(
  url: string,
  protocol: StreamProtocol,
): Promise<StreamAnalysis> {
  const manifest = await fetchManifest(url);
  if (protocol === 'dash') {
    return analyzeDash(parseDashManifest(manifest.text, manifest.url));
  }
  const playlist = parseHlsPlaylist(manifest.text, manifest.url);
  const analysis = analyzeHls(playlist);
  const first = analysis.video[0] ?? analysis.audio[0];
  if (playlist.kind !== 'master' || !first) return analysis;

  const media = await fetchManifest(first.uri);
  const mediaAnalysis = analyzeHls(parseHlsPlaylist(media.text, media.url));
  const duration = mediaAnalysis.duration;
  const estimate = (bitrate: number | null) =>
    bitrate != null && duration != null ? Math.round((bitrate * duration) / 8) : null;
  return {
    ...analysis,
    encrypted: analysis.encrypted || mediaAnalysis.encrypted,
    encryption: analysis.encryption ?? mediaAnalysis.encryption,
    live: mediaAnalysis.live,
    duration,
    video: analysis.video.map((rendition) => ({
      ...rendition,
      estimatedSize: estimate(rendition.bitrate),
    })),
  };
}
