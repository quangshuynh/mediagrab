import type { StreamAnalysis, StreamRendition } from '../media/types';
import { classifyScheme } from '../security/url';
import { formatBitrate } from '../util/format';
import { hashString } from '../util/text';
import type { FailedRequest } from './failure';
import type { ByteRange, SegmentPlan } from './plan';

/**
 * HLS (RFC 8216) playlist parsing for unencrypted VOD streams.
 *
 * MediaGrab never fetches or uses encryption keys: playlists with any
 * EXT-X-KEY method other than NONE are reported as encrypted and refused.
 */

export type StreamErrorCode =
  'invalid' | 'encrypted' | 'live' | 'empty' | 'unsupported' | 'network';

export class StreamError extends Error {
  readonly code: StreamErrorCode;
  /** The request that failed, when one did. */
  readonly request: FailedRequest | null;

  constructor(
    message: string,
    code: StreamErrorCode = 'invalid',
    request: FailedRequest | null = null,
  ) {
    super(message);
    this.name = 'StreamError';
    this.code = code;
    this.request = request;
  }
}

const MAX_PLAYLIST_LENGTH = 16 * 1024 * 1024;
const MAX_SEGMENTS = 100_000;

export interface HlsKey {
  method: string;
  uri: string | null;
  keyFormat: string | null;
}

export interface HlsVariant {
  uri: string;
  bandwidth: number | null;
  averageBandwidth: number | null;
  width: number | null;
  height: number | null;
  codecs: string | null;
  frameRate: number | null;
  audioGroup: string | null;
  subtitlesGroup: string | null;
}

export interface HlsRendition {
  type: string;
  groupId: string | null;
  name: string | null;
  language: string | null;
  uri: string | null;
  /** The CHANNELS attribute, for example 2, 6 or 16/JOC. */
  channels: string | null;
  isDefault: boolean;
}

export interface HlsSegment {
  uri: string;
  duration: number;
  byteRange: ByteRange | null;
  key: HlsKey | null;
  map: { uri: string; byteRange: ByteRange | null } | null;
  discontinuity: boolean;
}

export interface HlsMasterPlaylist {
  kind: 'master';
  url: string;
  variants: HlsVariant[];
  media: HlsRendition[];
  sessionKeys: HlsKey[];
  /** Playlists that hold only still pictures, for fast seeking. */
  iframes: string[];
}

export interface HlsMediaPlaylist {
  kind: 'media';
  url: string;
  targetDuration: number | null;
  mediaSequence: number;
  playlistType: string | null;
  endList: boolean;
  segments: HlsSegment[];
  totalDuration: number;
}

export type HlsPlaylist = HlsMasterPlaylist | HlsMediaPlaylist;

function parseAttributes(text: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  for (const match of text.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)) {
    const [, name, raw] = match;
    if (name && raw != null) {
      attributes[name] = raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw;
    }
  }
  return attributes;
}

function resolveUri(uri: string, base: string): string {
  let resolved: string;
  try {
    resolved = new URL(uri, base).href;
  } catch {
    throw new StreamError('The playlist contains an invalid URI.');
  }
  if (classifyScheme(resolved) !== 'http') {
    throw new StreamError('The playlist references a URL that is not http(s).');
  }
  return resolved;
}

function toNumber(value: string | undefined): number | null {
  if (value == null || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function parseByteRange(value: string): { length: number; offset: number | null } | null {
  const match = /^(\d+)(?:@(\d+))?$/.exec(value.trim());
  if (!match?.[1]) return null;
  return { length: Number(match[1]), offset: match[2] != null ? Number(match[2]) : null };
}

function afterColon(line: string): string {
  return line.slice(line.indexOf(':') + 1);
}

export function parseHlsPlaylist(text: string, baseUrl: string): HlsPlaylist {
  if (text.length > MAX_PLAYLIST_LENGTH) throw new StreamError('The playlist is too large.');
  const lines = text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines[0] !== '#EXTM3U') throw new StreamError('This is not an HLS playlist.');
  return lines.some((line) => line.startsWith('#EXT-X-STREAM-INF'))
    ? parseMaster(lines, baseUrl)
    : parseMedia(lines, baseUrl);
}

function parseMaster(lines: string[], baseUrl: string): HlsMasterPlaylist {
  const variants: HlsVariant[] = [];
  const media: HlsRendition[] = [];
  const sessionKeys: HlsKey[] = [];
  const iframes: string[] = [];
  let pending: Record<string, string> | null = null;

  for (const line of lines) {
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      pending = parseAttributes(afterColon(line));
    } else if (line.startsWith('#EXT-X-MEDIA:')) {
      const attributes = parseAttributes(afterColon(line));
      media.push({
        type: attributes.TYPE ?? '',
        groupId: attributes['GROUP-ID'] ?? null,
        name: attributes.NAME ?? null,
        language: attributes.LANGUAGE ?? null,
        uri: attributes.URI ? resolveUri(attributes.URI, baseUrl) : null,
        channels: attributes.CHANNELS ?? null,
        isDefault: attributes.DEFAULT === 'YES',
      });
    } else if (line.startsWith('#EXT-X-I-FRAME-STREAM-INF:')) {
      const { URI: uri } = parseAttributes(afterColon(line));
      try {
        if (uri) iframes.push(resolveUri(uri, baseUrl));
      } catch {
        // The stream plays without its previews.
      }
    } else if (line.startsWith('#EXT-X-SESSION-KEY:')) {
      const attributes = parseAttributes(afterColon(line));
      sessionKeys.push({
        method: attributes.METHOD ?? 'NONE',
        uri: attributes.URI ?? null,
        keyFormat: attributes.KEYFORMAT ?? null,
      });
    } else if (!line.startsWith('#') && pending) {
      const [width, height] = (pending.RESOLUTION ?? '').split('x').map((part) => toNumber(part));
      variants.push({
        uri: resolveUri(line, baseUrl),
        bandwidth: toNumber(pending.BANDWIDTH),
        averageBandwidth: toNumber(pending['AVERAGE-BANDWIDTH']),
        width: width ?? null,
        height: height ?? null,
        codecs: pending.CODECS ?? null,
        frameRate: toNumber(pending['FRAME-RATE']),
        audioGroup: pending.AUDIO ?? null,
        subtitlesGroup: pending.SUBTITLES ?? null,
      });
      pending = null;
    }
  }
  return { kind: 'master', url: baseUrl, variants, media, sessionKeys, iframes };
}

function parseMedia(lines: string[], baseUrl: string): HlsMediaPlaylist {
  const segments: HlsSegment[] = [];
  let key: HlsKey | null = null;
  let map: HlsSegment['map'] = null;
  let duration: number | null = null;
  let byteRange: { length: number; offset: number | null } | null = null;
  let discontinuity = false;
  let previousEnd: { uri: string; end: number } | null = null;
  let targetDuration: number | null = null;
  let mediaSequence = 0;
  let playlistType: string | null = null;
  let endList = false;

  for (const line of lines) {
    if (line.startsWith('#EXTINF:')) {
      duration = toNumber(afterColon(line).split(',')[0]) ?? 0;
    } else if (line.startsWith('#EXT-X-BYTERANGE:')) {
      byteRange = parseByteRange(afterColon(line));
    } else if (line.startsWith('#EXT-X-KEY:')) {
      const attributes = parseAttributes(afterColon(line));
      const method = attributes.METHOD ?? 'NONE';
      key =
        method === 'NONE'
          ? null
          : { method, uri: attributes.URI ?? null, keyFormat: attributes.KEYFORMAT ?? null };
    } else if (line.startsWith('#EXT-X-MAP:')) {
      const attributes = parseAttributes(afterColon(line));
      if (!attributes.URI) throw new StreamError('EXT-X-MAP without a URI.');
      const range = attributes.BYTERANGE ? parseByteRange(attributes.BYTERANGE) : null;
      map = {
        uri: resolveUri(attributes.URI, baseUrl),
        byteRange: range ? { length: range.length, offset: range.offset ?? 0 } : null,
      };
    } else if (line === '#EXT-X-DISCONTINUITY') {
      discontinuity = true;
    } else if (line === '#EXT-X-ENDLIST') {
      endList = true;
    } else if (line.startsWith('#EXT-X-PLAYLIST-TYPE:')) {
      playlistType = afterColon(line).trim().toUpperCase();
    } else if (line.startsWith('#EXT-X-TARGETDURATION:')) {
      targetDuration = toNumber(afterColon(line));
    } else if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      mediaSequence = toNumber(afterColon(line)) ?? 0;
    } else if (!line.startsWith('#')) {
      const uri = resolveUri(line, baseUrl);
      let range: ByteRange | null = null;
      if (byteRange) {
        const implicitOffset: number = previousEnd?.uri === uri ? previousEnd.end : 0;
        const offset: number = byteRange.offset ?? implicitOffset;
        range = { offset, length: byteRange.length };
        previousEnd = { uri, end: offset + byteRange.length };
      }
      segments.push({ uri, duration: duration ?? 0, byteRange: range, key, map, discontinuity });
      if (segments.length > MAX_SEGMENTS)
        throw new StreamError('The playlist has too many segments.');
      duration = null;
      byteRange = null;
      discontinuity = false;
    }
  }

  const totalDuration =
    Math.round(segments.reduce((sum, segment) => sum + segment.duration, 0) * 1000) / 1000;
  return {
    kind: 'media',
    url: baseUrl,
    targetDuration,
    mediaSequence,
    playlistType,
    endList,
    segments,
    totalDuration,
  };
}

const AUDIO_CODEC = /(^|,)\s*(mp4a|ac-3|ec-3|opus|flac|mp3|vorbis)/i;
const AUDIO_FORMATS: ReadonlyArray<[RegExp, string]> = [
  [/^(mp3|mp4a\.40\.34)/i, 'MP3'],
  [/^mp4a/i, 'AAC'],
  [/^ac-3/i, 'AC-3'],
  [/^ec-3/i, 'E-AC-3'],
  [/^opus/i, 'Opus'],
  [/^flac/i, 'FLAC'],
];
const CHANNEL_LAYOUTS: Record<string, string> = { 1: 'mono', 2: 'stereo', 6: '5.1', 8: '7.1' };

function baseRendition(
  overrides: Partial<StreamRendition> & Pick<StreamRendition, 'id' | 'type' | 'uri'>,
): StreamRendition {
  return {
    label: '',
    width: null,
    height: null,
    bitrate: null,
    codecs: null,
    mime: null,
    language: null,
    hasMuxedAudio: false,
    audioGroupId: null,
    estimatedSize: null,
    isDefault: false,
    ...overrides,
  };
}

/** Gives every video rendition a readable label, adding the bitrate when heights repeat. */
export function labelVideoRenditions(renditions: StreamRendition[]): StreamRendition[] {
  const heightCounts = new Map<number, number>();
  for (const rendition of renditions) {
    if (rendition.height != null) {
      heightCounts.set(rendition.height, (heightCounts.get(rendition.height) ?? 0) + 1);
    }
  }
  return renditions.map((rendition) => {
    let label: string;
    if (rendition.height != null) {
      label =
        (heightCounts.get(rendition.height) ?? 0) > 1 && rendition.bitrate != null
          ? `${rendition.height}p · ${formatBitrate(rendition.bitrate)}`
          : `${rendition.height}p`;
    } else if (rendition.bitrate != null) {
      label = formatBitrate(rendition.bitrate);
    } else {
      label = 'Default quality';
    }
    return { ...rendition, label };
  });
}

/**
 * One entry per playlist: a playlist is listed again for every kind of sound it
 * can be played with. The entry with the lowest bitrate describes it best, as
 * the rest of the others is sound.
 */
function uniqueVariants(variants: HlsVariant[]): HlsVariant[] {
  const rate = (variant: HlsVariant) =>
    variant.averageBandwidth ?? variant.bandwidth ?? Number.POSITIVE_INFINITY;
  const byUri = new Map<string, HlsVariant>();
  for (const variant of variants) {
    const known = byUri.get(variant.uri);
    if (!known || rate(variant) < rate(known)) byUri.set(variant.uri, variant);
  }
  return [...byUri.values()];
}

/** The audio codec of each group, where the variants that use it name exactly one. */
function audioCodecs(variants: HlsVariant[]): Map<string, string> {
  const codecs = new Map<string, string>();
  for (const { audioGroup, codecs: list } of variants) {
    const named = (list ?? '').split(',').map((codec) => codec.trim());
    const [codec, ...others] = named.filter((name) => AUDIO_CODEC.test(name));
    if (audioGroup && codec && others.length === 0) codecs.set(audioGroup, codec);
  }
  return codecs;
}

/** Tells apart sound tracks of the same name by their format, or else by their group. */
function labelAudioRenditions(
  renditions: Array<{ rendition: StreamRendition; channels: string | null }>,
): StreamRendition[] {
  const described = renditions.map(({ rendition, channels }) => {
    const format = AUDIO_FORMATS.find(([pattern]) => pattern.test(rendition.codecs ?? ''))?.[1];
    const layout = channels ? CHANNEL_LAYOUTS[channels.split('/')[0] ?? ''] : undefined;
    return { rendition, details: [format, layout].filter(Boolean).join(' ') };
  });
  return described.map(({ rendition, details }) => {
    const namesakes = described.filter((other) => other.rendition.label === rendition.label);
    if (namesakes.length === 1) return rendition;
    const distinct = new Set(namesakes.map((other) => other.details)).size === namesakes.length;
    const addition = distinct && details ? details : rendition.audioGroupId;
    return addition ? { ...rendition, label: `${rendition.label} · ${addition}` } : rendition;
  });
}

export function sortVideoRenditions(renditions: StreamRendition[]): StreamRendition[] {
  return [...renditions].sort(
    (a, b) => (b.height ?? 0) - (a.height ?? 0) || (b.bitrate ?? 0) - (a.bitrate ?? 0),
  );
}

/**
 * Gives the tracks of a playlist ids from what it says of each. A service may
 * sign their addresses anew for every answer, and what the user chose has to
 * outlast that. Tracks that are described alike are told apart by their order.
 */
function trackIds(): (...description: Array<string | number | null>) => string {
  const seen = new Map<string, number>();
  return (...description) => {
    const text = JSON.stringify(description);
    const count = (seen.get(text) ?? 0) + 1;
    seen.set(text, count);
    return hashString(`${text}#${count}`);
  };
}

export function analyzeHls(playlist: HlsPlaylist): StreamAnalysis {
  const idOf = trackIds();
  if (playlist.kind === 'media') {
    const encryptedSegment = playlist.segments.find((segment) => segment.key != null);
    return {
      protocol: 'hls',
      live: !playlist.endList && playlist.playlistType !== 'VOD',
      encrypted: encryptedSegment != null,
      encryption: encryptedSegment?.key?.method ?? null,
      duration: playlist.totalDuration,
      video: [
        baseRendition({
          id: idOf('single'),
          type: 'video',
          uri: playlist.url,
          label: 'Single stream',
          hasMuxedAudio: true,
          isDefault: true,
        }),
      ],
      audio: [],
      subtitles: [],
    };
  }

  const audioByGroup = new Map<string, HlsRendition[]>();
  for (const rendition of playlist.media) {
    if (rendition.type === 'AUDIO' && rendition.groupId) {
      const group = audioByGroup.get(rendition.groupId) ?? [];
      group.push(rendition);
      audioByGroup.set(rendition.groupId, group);
    }
  }

  const video = uniqueVariants(playlist.variants).map((variant) => {
    const group = variant.audioGroup ? audioByGroup.get(variant.audioGroup) : undefined;
    const separateAudio = group != null && group.length > 0 && group.every((r) => r.uri != null);
    const hasMuxedAudio =
      !separateAudio &&
      (group != null || variant.codecs == null || AUDIO_CODEC.test(variant.codecs));
    return baseRendition({
      id: idOf(
        'video',
        variant.width,
        variant.height,
        variant.bandwidth,
        variant.frameRate,
        variant.codecs,
        variant.audioGroup,
      ),
      type: 'video',
      uri: variant.uri,
      width: variant.width,
      height: variant.height,
      bitrate: variant.averageBandwidth ?? variant.bandwidth,
      codecs: variant.codecs,
      hasMuxedAudio,
      audioGroupId: variant.audioGroup,
    });
  });

  const seen = new Set<string>();
  const toRendition = (rendition: HlsRendition, type: 'audio' | 'subtitle') => {
    return baseRendition({
      id: idOf(type, rendition.groupId, rendition.name, rendition.language, rendition.channels),
      type,
      uri: rendition.uri ?? '',
      label: [rendition.name, rendition.language].filter(Boolean).join(' · ') || type,
      language: rendition.language,
      isDefault: rendition.isDefault,
      audioGroupId: rendition.groupId,
    });
  };
  const unique = (rendition: HlsRendition) => {
    if (!rendition.uri || seen.has(rendition.uri)) return false;
    seen.add(rendition.uri);
    return true;
  };

  const codecs = audioCodecs(playlist.variants);
  const audio = playlist.media
    .filter((rendition) => rendition.type === 'AUDIO')
    .filter(unique)
    .map((rendition) => ({
      rendition: {
        ...toRendition(rendition, 'audio'),
        codecs: codecs.get(rendition.groupId ?? '') ?? null,
      },
      channels: rendition.channels,
    }));

  const sessionKey = playlist.sessionKeys.find((key) => key.method !== 'NONE');
  return {
    protocol: 'hls',
    live: false,
    encrypted: sessionKey != null,
    encryption: sessionKey?.method ?? null,
    duration: null,
    video: labelVideoRenditions(sortVideoRenditions(video)),
    audio: labelAudioRenditions(audio),
    subtitles: playlist.media
      .filter((rendition) => rendition.type === 'SUBTITLES')
      .filter(unique)
      .map((rendition) => toRendition(rendition, 'subtitle')),
    previews: playlist.iframes,
  };
}

function containerFor(url: string, hasMap: boolean): SegmentPlan['container'] {
  if (hasMap) return 'fmp4';
  const path = (() => {
    try {
      return new URL(url).pathname.toLowerCase();
    } catch {
      return '';
    }
  })();
  if (/\.(m4s|mp4|m4v|m4a|cmfv|cmfa)$/.test(path)) return 'fmp4';
  if (/\.aac$/.test(path)) return 'aac';
  if (/\.mp3$/.test(path)) return 'mp3';
  if (/\.(vtt|webvtt)$/.test(path)) return 'vtt';
  return 'ts';
}

/** Builds a download plan for one HLS media playlist. Refuses encrypted and live streams. */
export function planHlsMedia(
  playlist: HlsPlaylist,
  role: 'video' | 'audio' | 'subtitle',
  bitrate: number | null,
): SegmentPlan {
  if (playlist.kind !== 'media') throw new StreamError('Expected a media playlist.');
  const encrypted = playlist.segments.find((segment) => segment.key != null);
  if (encrypted?.key) {
    throw new StreamError(
      `This stream is encrypted (${encrypted.key.method}). MediaGrab does not download encrypted or DRM-protected media.`,
      'encrypted',
    );
  }
  if (!playlist.endList && playlist.playlistType !== 'VOD') {
    throw new StreamError(
      'This is a live stream. Live recording is not supported in this version.',
      'live',
    );
  }
  const first = playlist.segments[0];
  if (!first) throw new StreamError('The playlist does not list any segments.', 'empty');
  const maps = new Set(
    playlist.segments.map((segment) =>
      segment.map ? `${segment.map.uri}#${segment.map.byteRange?.offset ?? ''}` : '',
    ),
  );
  if (maps.size > 1) {
    throw new StreamError(
      'The stream switches initialisation segments mid-way, which cannot be joined into one file.',
      'unsupported',
    );
  }
  const container = containerFor(first.uri, first.map != null);
  const extension =
    container === 'fmp4'
      ? role === 'audio'
        ? 'm4a'
        : 'mp4'
      : container === 'raw'
        ? 'bin'
        : container;
  return {
    container,
    extension,
    init: first.map ? { url: first.map.uri, byteRange: first.map.byteRange } : null,
    segments: playlist.segments.map((segment) => ({
      url: segment.uri,
      byteRange: segment.byteRange,
      ...(segment.discontinuity ? { discontinuity: true } : {}),
    })),
    timeOffset: 0,
    duration: playlist.totalDuration,
    estimatedSize: bitrate != null ? Math.round((bitrate * playlist.totalDuration) / 8) : null,
  };
}
