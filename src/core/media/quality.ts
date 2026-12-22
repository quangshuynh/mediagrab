import type { StreamRendition } from './types';

export const VIDEO_QUALITY_PREFERENCES = [
  'highest',
  '2160p',
  '1440p',
  '1080p',
  '720p',
  '480p',
  '360p',
  'lowest',
] as const;
export type VideoQualityPreference = (typeof VIDEO_QUALITY_PREFERENCES)[number];

export const AUDIO_FORMAT_PREFERENCES = ['original', 'm4a', 'opus', 'mp3'] as const;
export type AudioFormatPreference = (typeof AUDIO_FORMAT_PREFERENCES)[number];

function ascending(a: StreamRendition, b: StreamRendition): number {
  return (a.height ?? 0) - (b.height ?? 0) || (a.bitrate ?? 0) - (b.bitrate ?? 0);
}

/**
 * Chooses a video rendition for a preference. For a target height, the best
 * rendition at or below it wins; when none is small enough, the closest larger
 * one is used. Without height information, bitrate decides.
 */
export function selectVideoRendition(
  renditions: StreamRendition[],
  preference: VideoQualityPreference,
): StreamRendition | null {
  if (renditions.length === 0) return null;
  const sorted = [...renditions].sort(ascending);
  const highest = sorted[sorted.length - 1] ?? null;
  if (preference === 'highest') return highest;
  if (preference === 'lowest') return sorted[0] ?? null;

  const target = Number.parseInt(preference, 10);
  if (!sorted.some((rendition) => rendition.height != null)) return highest;

  const atOrBelow = sorted.filter((r) => r.height != null && r.height <= target);
  if (atOrBelow.length > 0) return atOrBelow[atOrBelow.length - 1] ?? null;

  const above = sorted.filter((r) => r.height != null && r.height > target);
  const closestHeight = above[0]?.height;
  if (closestHeight == null) return highest;
  const closest = above.filter((r) => r.height === closestHeight);
  return closest[closest.length - 1] ?? highest;
}

function matchesFormat(rendition: StreamRendition, preference: AudioFormatPreference): boolean {
  const codecs = rendition.codecs?.toLowerCase() ?? '';
  const mime = rendition.mime?.toLowerCase() ?? '';
  switch (preference) {
    case 'original':
      return true;
    case 'm4a':
      return (codecs.startsWith('mp4a') && codecs !== 'mp4a.40.34') || mime === 'audio/mp4';
    case 'opus':
      return codecs.includes('opus') || mime === 'audio/opus';
    case 'mp3':
      return codecs === 'mp4a.40.34' || codecs === 'mp3' || mime === 'audio/mpeg';
  }
}

function baseLanguage(language: string | null | undefined): string | null {
  return language ? (language.toLowerCase().split('-')[0] ?? null) : null;
}

/**
 * Chooses an audio rendition for a video quality: one of the group the quality
 * names, if any (`groupId`), in the requested language (falling back to the
 * manifest default), then the preferred format, then the default flag and the
 * highest bitrate.
 */
export function selectAudioRendition(
  all: StreamRendition[],
  preference: AudioFormatPreference,
  language: string | null,
  groupId: string | null = null,
): StreamRendition | null {
  const group = groupId ? all.filter((rendition) => rendition.audioGroupId === groupId) : [];
  const renditions = group.length > 0 ? group : all;
  if (renditions.length === 0) return null;
  const wanted = baseLanguage(language);
  let pool = wanted ? renditions.filter((r) => baseLanguage(r.language) === wanted) : [];
  if (pool.length === 0) {
    const defaults = renditions.filter((r) => r.isDefault);
    pool = defaults.length > 0 ? defaults : renditions;
  }
  const formatPool = pool.filter((r) => matchesFormat(r, preference));
  const candidates = formatPool.length > 0 ? formatPool : pool;
  return (
    [...candidates].sort(
      (a, b) => Number(b.isDefault) - Number(a.isDefault) || (b.bitrate ?? 0) - (a.bitrate ?? 0),
    )[0] ?? null
  );
}
