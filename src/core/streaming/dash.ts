import type { StreamAnalysis, StreamRendition } from '../media/types';
import { classifyScheme } from '../security/url';
import { formatBitrate } from '../util/format';
import { hashString } from '../util/text';
import { labelVideoRenditions, sortVideoRenditions, StreamError } from './hls';
import type { SegmentPlan, SegmentRef } from './plan';

/**
 * MPEG-DASH manifest (MPD) parsing for unencrypted, static, single-period
 * presentations. Parsing uses the browser's DOMParser, so it runs in extension
 * pages and the offscreen document (service workers have no DOMParser).
 *
 * Any ContentProtection element marks the content as protected; MediaGrab
 * refuses to download it and never interacts with DRM systems.
 */

const MAX_SEGMENTS = 100_000;

type SegmentInfo =
  | { kind: 'base' }
  | { kind: 'list'; init: SegmentRef | null; segments: SegmentRef[] }
  | {
      kind: 'template';
      timescale: number;
      duration: number | null;
      startNumber: number;
      presentationTimeOffset: number;
      initialization: string | null;
      media: string | null;
      timeline: Array<{ t: number | null; d: number; r: number }> | null;
    };

interface DashRepresentation {
  id: string;
  bandwidth: number | null;
  width: number | null;
  height: number | null;
  codecs: string | null;
  mimeType: string | null;
  baseUrl: string;
  protection: string[];
  segmentInfo: SegmentInfo;
  /** Media time, in seconds, at which the presentation starts. */
  timeOffset: number;
}

interface DashAdaptationSet {
  contentType: 'video' | 'audio' | 'text' | null;
  mimeType: string | null;
  codecs: string | null;
  language: string | null;
  isMain: boolean;
  protection: string[];
  representations: DashRepresentation[];
}

interface DashPeriod {
  duration: number | null;
  adaptationSets: DashAdaptationSet[];
}

export interface DashManifest {
  url: string;
  type: 'static' | 'dynamic';
  duration: number | null;
  periods: DashPeriod[];
}

const DRM_SYSTEMS: Record<string, string> = {
  'edef8ba9-79d6-4ace-a3c8-27dcd51d21ed': 'Widevine',
  '9a04f079-9840-4286-ab92-e65be0885f95': 'PlayReady',
  '94ce86fb-07ff-4f43-adb8-93d2fa968ca2': 'FairPlay',
  '1077efec-c0b2-4d02-ace3-3c1e52e2fb4b': 'ClearKey',
  'e2719d58-a985-b3c9-781a-b030af78d30e': 'ClearKey',
  '5e629af5-38da-4063-8977-97ffbd9902d4': 'Marlin',
};

export function parseIsoDuration(value: string): number | null {
  const trimmed = value.trim();
  const match =
    /^P(?:(\d+(?:\.\d+)?)Y)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(
      trimmed,
    );
  if (!match || trimmed === 'P' || trimmed.endsWith('T')) return null;
  const [years, months, days, hours, minutes, seconds] = match
    .slice(1)
    .map((part) => (part ? Number(part) : 0));
  const total =
    (years ?? 0) * 365 * 86400 +
    (months ?? 0) * 30 * 86400 +
    (days ?? 0) * 86400 +
    (hours ?? 0) * 3600 +
    (minutes ?? 0) * 60 +
    (seconds ?? 0);
  return Math.round(total * 1000) / 1000;
}

function children(element: Element, name: string): Element[] {
  return Array.from(element.children).filter((child) => child.localName === name);
}

function child(element: Element, name: string): Element | null {
  return children(element, name)[0] ?? null;
}

function numberAttribute(element: Element | null, name: string): number | null {
  const value = element?.getAttribute(name);
  if (value == null || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function resolve(reference: string, base: string): string {
  let resolved: string;
  try {
    resolved = new URL(reference, base).href;
  } catch {
    throw new StreamError('The manifest contains an invalid URL.');
  }
  if (classifyScheme(resolved) !== 'http') {
    throw new StreamError('The manifest references a URL that is not http(s).');
  }
  return resolved;
}

function baseUrlOf(element: Element, parentBase: string): string {
  const baseElement = child(element, 'BaseURL');
  const text = baseElement?.textContent?.trim();
  return text ? resolve(text, parentBase) : parentBase;
}

function protectionOf(element: Element): string[] {
  return children(element, 'ContentProtection').map((protection) => {
    const scheme = (protection.getAttribute('schemeIdUri') ?? '').toLowerCase();
    const uuid = scheme.startsWith('urn:uuid:') ? scheme.slice('urn:uuid:'.length) : '';
    return DRM_SYSTEMS[uuid] ?? (scheme.includes('mp4protection') ? 'CENC' : scheme || 'unknown');
  });
}

/** Merges SegmentTemplate attributes from outer to inner levels (inner wins). */
function templateInfo(elements: Array<Element | null>): SegmentInfo | null {
  const templates = elements
    .map((element) => (element ? child(element, 'SegmentTemplate') : null))
    .filter((template): template is Element => template != null);
  if (templates.length === 0) return null;
  const attribute = (name: string): string | null => {
    for (let index = templates.length - 1; index >= 0; index--) {
      const value = templates[index]?.getAttribute(name);
      if (value != null) return value;
    }
    return null;
  };
  const numeric = (name: string): number | null => {
    const value = attribute(name);
    return value != null && Number.isFinite(Number(value)) ? Number(value) : null;
  };
  let timelineElement: Element | null = null;
  for (let index = templates.length - 1; index >= 0 && !timelineElement; index--) {
    const template = templates[index];
    timelineElement = template ? child(template, 'SegmentTimeline') : null;
  }
  return {
    kind: 'template',
    timescale: numeric('timescale') ?? 1,
    duration: numeric('duration'),
    startNumber: numeric('startNumber') ?? 1,
    presentationTimeOffset: numeric('presentationTimeOffset') ?? 0,
    initialization: attribute('initialization'),
    media: attribute('media'),
    timeline: timelineElement
      ? children(timelineElement, 'S').map((entry) => ({
          t: numberAttribute(entry, 't'),
          d: numberAttribute(entry, 'd') ?? 0,
          r: numberAttribute(entry, 'r') ?? 0,
        }))
      : null,
  };
}

/** Media time, in seconds, at which the presentation starts, from outer to inner levels (inner wins). */
function timeOffsetOf(elements: Element[]): number {
  let offset = 0;
  let timescale = 1;
  for (const element of elements) {
    for (const name of ['SegmentBase', 'SegmentList', 'SegmentTemplate']) {
      const info = child(element, name);
      offset = numberAttribute(info, 'presentationTimeOffset') ?? offset;
      timescale = numberAttribute(info, 'timescale') ?? timescale;
    }
  }
  return timescale > 0 ? offset / timescale : 0;
}

function listInfo(element: Element, base: string): SegmentInfo | null {
  const list = child(element, 'SegmentList');
  if (!list) return null;
  const initialization = child(list, 'Initialization');
  const range = (value: string | null) => {
    const match = value ? /^(\d+)-(\d+)$/.exec(value) : null;
    return match
      ? { offset: Number(match[1]), length: Number(match[2]) - Number(match[1]) + 1 }
      : null;
  };
  const initUrl = initialization?.getAttribute('sourceURL') ?? '';
  const initRange = range(initialization?.getAttribute('range') ?? null);
  return {
    kind: 'list',
    // Without a URL of its own, a range refers to the media file (the base URL).
    init: initUrl || initRange ? { url: resolve(initUrl, base), byteRange: initRange } : null,
    segments: children(list, 'SegmentURL').map((segment) => ({
      url: resolve(segment.getAttribute('media') ?? '', base),
      byteRange: range(segment.getAttribute('mediaRange')),
    })),
  };
}

function languageOf(value: string | null): string | null {
  const language = value?.trim();
  return language && language.toLowerCase() !== 'und' ? language : null;
}

function inferContentType(
  declared: string | null,
  mimeType: string | null,
  codecs: string | null,
): DashAdaptationSet['contentType'] {
  if (declared === 'video' || declared === 'audio' || declared === 'text') return declared;
  if (mimeType?.startsWith('video/')) return 'video';
  if (mimeType?.startsWith('audio/')) return 'audio';
  if (mimeType?.startsWith('text/') || mimeType === 'application/ttml+xml') return 'text';
  if (codecs && /^(stpp|wvtt)/.test(codecs)) return 'text';
  return null;
}

export function parseDashManifest(xml: string, url: string): DashManifest {
  const document = new DOMParser().parseFromString(xml, 'application/xml');
  const root = document.documentElement;
  if (
    !root ||
    root.localName !== 'MPD' ||
    document.getElementsByTagName('parsererror').length > 0
  ) {
    throw new StreamError('This is not a DASH manifest.');
  }
  const manifestBase = baseUrlOf(root, url);
  const manifestDuration = parseIsoDuration(root.getAttribute('mediaPresentationDuration') ?? '');

  const periods = children(root, 'Period').map((periodElement): DashPeriod => {
    const periodBase = baseUrlOf(periodElement, manifestBase);
    const adaptationSets = children(periodElement, 'AdaptationSet').map(
      (setElement): DashAdaptationSet => {
        const setBase = baseUrlOf(setElement, periodBase);
        const mimeType = setElement.getAttribute('mimeType');
        const codecs = setElement.getAttribute('codecs');
        const roles = children(setElement, 'Role').map((role) => role.getAttribute('value'));
        return {
          contentType: inferContentType(setElement.getAttribute('contentType'), mimeType, codecs),
          mimeType,
          codecs,
          // 'und' is the ISO 639 code for an undetermined language.
          language: languageOf(setElement.getAttribute('lang')),
          isMain: roles.includes('main'),
          protection: protectionOf(setElement),
          representations: children(setElement, 'Representation').map(
            (representation): DashRepresentation => {
              const representationBase = baseUrlOf(representation, setBase);
              const segmentInfo =
                listInfo(representation, representationBase) ??
                templateInfo([periodElement, setElement, representation]) ??
                listInfo(setElement, setBase) ??
                ({ kind: 'base' } as const);
              return {
                id: representation.getAttribute('id') ?? '',
                bandwidth: numberAttribute(representation, 'bandwidth'),
                width:
                  numberAttribute(representation, 'width') ?? numberAttribute(setElement, 'width'),
                height:
                  numberAttribute(representation, 'height') ??
                  numberAttribute(setElement, 'height'),
                codecs: representation.getAttribute('codecs') ?? codecs,
                mimeType: representation.getAttribute('mimeType') ?? mimeType,
                baseUrl: representationBase,
                protection: protectionOf(representation),
                segmentInfo,
                timeOffset: timeOffsetOf([periodElement, setElement, representation]),
              };
            },
          ),
        };
      },
    );
    return {
      duration: parseIsoDuration(periodElement.getAttribute('duration') ?? ''),
      adaptationSets,
    };
  });

  return {
    url,
    type: root.getAttribute('type') === 'dynamic' ? 'dynamic' : 'static',
    duration: manifestDuration,
    periods,
  };
}

const AUDIO_CODEC = /(^|,)\s*(mp4a|ac-3|ec-3|opus|flac|vorbis)/i;

export function analyzeDash(manifest: DashManifest): StreamAnalysis {
  if (manifest.periods.length > 1) {
    throw new StreamError('Multi-period DASH manifests are not supported.', 'unsupported');
  }
  const period = manifest.periods[0];
  const duration = manifest.duration ?? period?.duration ?? null;
  const protection = (period?.adaptationSets ?? []).flatMap((set) => [
    ...set.protection,
    ...set.representations.flatMap((representation) => representation.protection),
  ]);
  const named = protection.find((scheme) => scheme !== 'CENC') ?? protection[0] ?? null;

  const video: StreamRendition[] = [];
  const audio: StreamRendition[] = [];
  const subtitles: StreamRendition[] = [];
  period?.adaptationSets.forEach((set, setIndex) => {
    for (const representation of set.representations) {
      const locator = `0/${setIndex}/${representation.id}`;
      const rendition: StreamRendition = {
        id: hashString(`${manifest.url}#${locator}`),
        type: 'video',
        label: '',
        uri: locator,
        width: representation.width,
        height: representation.height,
        bitrate: representation.bandwidth,
        codecs: representation.codecs,
        mime: representation.mimeType,
        language: set.language,
        hasMuxedAudio: representation.codecs != null && AUDIO_CODEC.test(representation.codecs),
        audioGroupId: null,
        estimatedSize:
          representation.bandwidth != null && duration != null
            ? Math.round((representation.bandwidth * duration) / 8)
            : null,
        isDefault: set.isMain,
      };
      if (set.contentType === 'video') {
        video.push(rendition);
      } else if (set.contentType === 'audio') {
        audio.push({
          ...rendition,
          type: 'audio',
          hasMuxedAudio: false,
          label:
            [
              set.language,
              representation.bandwidth != null ? formatBitrate(representation.bandwidth) : null,
            ]
              .filter(Boolean)
              .join(' · ') || 'Audio',
        });
      } else if (set.contentType === 'text' && representation.segmentInfo.kind === 'base') {
        subtitles.push({
          ...rendition,
          type: 'subtitle',
          hasMuxedAudio: false,
          estimatedSize: null,
          label: set.language ?? 'Subtitles',
        });
      }
    }
  });

  return {
    protocol: 'dash',
    live: manifest.type === 'dynamic',
    encrypted: protection.length > 0,
    encryption: named,
    duration,
    video: labelVideoRenditions(sortVideoRenditions(video)),
    audio: audio.sort((a, b) => (b.bitrate ?? 0) - (a.bitrate ?? 0)),
    subtitles,
  };
}

function fillTemplate(
  template: string,
  values: { RepresentationID: string; Bandwidth: number | null; Number?: number; Time?: number },
): string {
  return template.replace(
    /\$(RepresentationID|Number|Bandwidth|Time|)(?:%0(\d+)d)?\$/g,
    (match, name: string, width: string | undefined) => {
      if (name === '') return '$';
      const value = values[name as keyof typeof values];
      if (value == null) return match;
      const text = String(value);
      return width ? text.padStart(Number(width), '0') : text;
    },
  );
}

function containerFor(mimeType: string | null, contentType: DashAdaptationSet['contentType']) {
  const mime = mimeType?.toLowerCase() ?? '';
  if (mime.endsWith('/webm')) return { container: 'webm' as const, extension: 'webm' };
  if (mime === 'text/vtt') return { container: 'vtt' as const, extension: 'vtt' };
  if (mime === 'application/ttml+xml') return { container: 'raw' as const, extension: 'ttml' };
  return { container: 'fmp4' as const, extension: contentType === 'audio' ? 'm4a' : 'mp4' };
}

/** Builds the segment list for one representation (`locator` comes from `analyzeDash`). */
export function planDashRepresentation(manifest: DashManifest, locator: string): SegmentPlan {
  const [periodPart, setPart, ...rest] = locator.split('/');
  const representationId = rest.join('/');
  const period = manifest.periods[Number(periodPart)];
  const set = period?.adaptationSets[Number(setPart)];
  const representation = set?.representations.find((item) => item.id === representationId);
  if (!period || !set || !representation) {
    throw new StreamError('The selected track no longer exists in the manifest.');
  }
  if (manifest.type === 'dynamic') {
    throw new StreamError(
      'This is a live stream. Live recording is not supported in this version.',
      'live',
    );
  }
  if (set.protection.length > 0 || representation.protection.length > 0) {
    throw new StreamError(
      'This stream is DRM-protected. MediaGrab does not download protected media.',
      'encrypted',
    );
  }
  const duration = period.duration ?? manifest.duration;
  const { container, extension } = containerFor(representation.mimeType, set.contentType);
  const info = representation.segmentInfo;
  const { baseUrl: base, timeOffset } = representation;
  const estimatedSize =
    representation.bandwidth != null && duration != null
      ? Math.round((representation.bandwidth * duration) / 8)
      : null;

  if (info.kind === 'base') {
    return {
      container,
      extension,
      init: null,
      segments: [{ url: base, byteRange: null }],
      timeOffset,
      duration,
      estimatedSize,
    };
  }
  if (info.kind === 'list') {
    if (info.segments.length === 0) throw new StreamError('The track has no segments.', 'empty');
    return {
      container,
      extension,
      init: info.init,
      segments: info.segments,
      timeOffset,
      duration,
      estimatedSize,
    };
  }
  if (!info.media)
    throw new StreamError('The segment template has no media pattern.', 'unsupported');

  const values = { RepresentationID: representation.id, Bandwidth: representation.bandwidth };
  const segments: SegmentRef[] = [];
  const push = (number: number, time: number) => {
    segments.push({
      url: resolve(fillTemplate(info.media ?? '', { ...values, Number: number, Time: time }), base),
      byteRange: null,
    });
    if (segments.length > MAX_SEGMENTS) throw new StreamError('The track has too many segments.');
  };

  if (info.timeline) {
    let time = 0;
    let number = info.startNumber;
    const periodEnd =
      duration != null ? duration * info.timescale + info.presentationTimeOffset : null;
    for (const entry of info.timeline) {
      if (entry.t != null) time = entry.t;
      let repeats = entry.r;
      if (repeats < 0) {
        if (periodEnd == null || entry.d <= 0) {
          throw new StreamError(
            'Open-ended segment timelines need a known duration.',
            'unsupported',
          );
        }
        repeats = Math.ceil((periodEnd - time) / entry.d) - 1;
      }
      for (let index = 0; index <= repeats; index++) {
        push(number, time);
        time += entry.d;
        number += 1;
      }
    }
  } else {
    if (info.duration == null || info.duration <= 0 || duration == null) {
      throw new StreamError(
        'The manifest does not state how many segments the track has.',
        'unsupported',
      );
    }
    const count = Math.ceil((duration * info.timescale) / info.duration - 1e-9);
    for (let index = 0; index < count; index++) {
      push(info.startNumber + index, info.presentationTimeOffset + index * info.duration);
    }
  }
  if (segments.length === 0) throw new StreamError('The track has no segments.', 'empty');
  return {
    container,
    extension,
    init: info.initialization
      ? { url: resolve(fillTemplate(info.initialization, values), base), byteRange: null }
      : null,
    segments,
    timeOffset,
    duration,
    estimatedSize,
  };
}
