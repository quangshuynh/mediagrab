import { ownerDomain } from '../security/url';
import { playlistNames, type PlaylistNames } from './canonical';
import { askedAt, contentOf, elementOf } from './records';
import { isPreviewClip } from './status';
import {
  LOADED_SOURCES,
  PLAYED_SOURCES,
  type MediaRecord,
  type PlayerLink,
  type StreamAnalysis,
  type StreamPart,
} from './types';

/**
 * What belongs together on a page.
 *
 * A player that streams through Media Source hides the address of its stream,
 * and the qualities of a stream look like streams of their own. This module
 * ties them by evidence only: what the page itself ties together, equal
 * lengths, identifiers in addresses, or the lack of any other possibility.
 * Similar names are no evidence. Where several answers are possible all of them
 * are kept, so that the interface can show them instead of a guess.
 */

/** Playlists that say themselves that they are one quality or track of a stream. */
const RENDITION_NAME = /\/(?:rendition|chunk-?list|variant|level)s?(?:[-_][\w-]+)?\.m3u8$/i;
/** Lengths are equal within this many seconds, or this part of the whole. */
const LENGTH_TOLERANCE_S = 1.5;
const LENGTH_TOLERANCE = 0.005;
/** Pages name a video up to this long after they began with it. A later name is that of the next. */
const LATE_NAME_MS = 5000;

/** Addresses of a stream's media playlists. DASH renditions have none: they are parts of the manifest. */
export function playlistsOf(record: MediaRecord): string[] {
  const analysis = record.stream?.analysis;
  if (!analysis) return [];
  const renditions = [...analysis.video, ...analysis.audio, ...analysis.subtitles];
  return [...renditions.map((rendition) => rendition.uri), ...(analysis.previews ?? [])].filter(
    (uri) => /^https?:\/\//i.test(uri),
  );
}

function lengthOf(record: MediaRecord): number | null {
  const analysis = record.stream?.analysis;
  if (analysis) return analysis.live ? null : analysis.duration;
  return record.live ? null : record.duration;
}

/** Whether two records are equally long; null while one of the lengths is not known. */
function equallyLong(a: MediaRecord, b: MediaRecord): boolean | null {
  const [one, other] = [lengthOf(a), lengthOf(b)];
  if (one == null || other == null) return null;
  return Math.abs(one - other) <= Math.max(LENGTH_TOLERANCE_S, one * LENGTH_TOLERANCE);
}

function sameDocument(a: MediaRecord, b: MediaRecord): boolean {
  return a.documentId == null || b.documentId == null || a.documentId === b.documentId;
}

/** Whether a player had all of its video when the page asked for this playlist. */
function isRuledOut(playlist: MediaRecord, content: string | null | undefined): boolean {
  return content != null && playlist.notFor?.includes(content) === true;
}

/** Ties each stream to the player that shows it, or names the players that may. */
export function linkPlayers(records: readonly MediaRecord[]): Map<string, PlayerLink> {
  const players = records.filter((record) => record.player?.mediaSource);
  const links = new Map<string, PlayerLink>();
  const taken = new Set<string>();
  const link = (stream: MediaRecord, player: MediaRecord, by: PlayerLink['by']) => {
    const { named = false, ad = false } = stream.shownBy ?? {};
    links.set(stream.id, { players: [player.id], by, content: contentOf(player), named, ad });
    taken.add(player.id);
  };

  const streams = records.filter((record) => record.stream && !record.partOf);
  /** The players that the page ties streams to, unless their lengths differ. */
  const tied = new Map<MediaRecord, MediaRecord>();
  const tiedStreams = new Map<MediaRecord, number>();
  const byPlayback = new Map(players.map((player) => [player.playback, player]));
  for (const stream of streams) {
    const player = stream.playback == null ? undefined : byPlayback.get(stream.playback);
    if (!player || equallyLong(stream, player) === false) continue;
    tied.set(stream, player);
    tiedStreams.set(player, (tiedStreams.get(player) ?? 0) + 1);
  }
  const former: MediaRecord[] = [];
  let open: MediaRecord[] = [];
  for (const stream of streams) {
    const player = tied.get(stream);
    if (player) {
      // One that was loaded in advance may look the same: with several, the length has to
      // agree, or the page has to name the stream for the player.
      const alone = tiedStreams.get(player) === 1;
      const named = stream.domSources.some((source) => PLAYED_SOURCES.has(source));
      if (alone || named || equallyLong(stream, player)) link(stream, player, 'page');
      else open.push(stream);
      continue;
    }
    const before = stream.shownBy?.by ? stream.shownBy : null;
    const last = before && players.find((candidate) => candidate.id === before.players[0]);
    if (before && (!last || contentOf(last) !== before.content)) {
      // The player has left the page or gone on to the next video. What is known stays.
      links.set(stream.id, before);
      former.push(stream);
    } else {
      open.push(stream);
    }
  }

  const possible = (stream: MediaRecord) =>
    players.filter(
      (player) =>
        !taken.has(player.id) &&
        sameDocument(stream, player) &&
        !isRuledOut(stream, contentOf(player)) &&
        equallyLong(stream, player) !== false,
    );
  /** Links the open streams for which `choose` finds a player. */
  const settle = (
    by: PlayerLink['by'],
    choose: (stream: MediaRecord, candidates: MediaRecord[]) => MediaRecord | undefined,
  ) => {
    const chosen = open.flatMap((stream) => {
      const player = choose(stream, possible(stream));
      return player ? [{ stream, player }] : [];
    });
    for (const { stream, player } of chosen) {
      // Two streams for one player: it is not known which one it shows.
      if (chosen.some((other) => other.stream !== stream && other.player === player)) continue;
      link(stream, player, by);
    }
    open = open.filter((stream) => !links.has(stream.id));
  };
  const single = (candidates: MediaRecord[]) =>
    candidates.length === 1 ? candidates[0] : undefined;

  settle('length', (stream, candidates) =>
    single(candidates.filter((player) => equallyLong(stream, player))),
  );
  // A stream that came later does not shake what was known about the one before it.
  settle('only', (stream, candidates) =>
    stream.shownBy?.by === 'only' ? single(candidates) : undefined,
  );
  settle('only', (_stream, candidates) => single(candidates));

  for (const stream of open) {
    const candidates = possible(stream).map((player) => player.id);
    if (candidates.length > 0) {
      const link = { players: candidates, by: null, content: null, named: false, ad: false };
      links.set(stream.id, link);
    }
  }
  const claimed = new Set(open.flatMap((stream) => links.get(stream.id)?.players ?? []));
  // Players also load the same stream anew, for example after an error, and pages put a
  // new player in the place of the one before.
  open = former;
  settle('length', (stream, candidates) => {
    const again = candidates.filter(
      (player) =>
        !claimed.has(player.id) &&
        equallyLong(stream, player) &&
        (!stream.shownBy?.named || stream.title === player.title),
    );
    return again.find(({ id }) => id === stream.shownBy?.players[0]) ?? single(again);
  });
  return links;
}

/** A stream with what its address says, and the addresses of its qualities. */
interface Stream {
  record: MediaRecord;
  owner: string | null;
  host: string;
  pathname: string;
  /** The folder that its playlist is in. */
  folder: string;
  path: string | null;
  /** The kind of its address. Without an identifier no other has the same. */
  kind: string;
  /** Its address without the numbers that may tell it from others. */
  pattern: string;
  identifier: string | null;
  rendition: boolean;
  /** It was read, and names playlists of its own. */
  master: boolean;
  /** It was read, and has no qualities to choose from. */
  single: boolean;
  /** What plays it, as far as the page or its length tells. */
  content: string | null | undefined;
  /** The kinds of address that its qualities have. */
  qualities: ReadonlySet<string | null>;
  /** Its qualities have addresses of their own, which do not tell whose they are. */
  anonymous: boolean;
}

/**
 * Every report of a page asks again what belongs together, among hundreds of
 * streams with several qualities each. Their addresses need to be taken apart
 * only once: records and analyses are replaced, and never change.
 */
const knownStreams = new WeakMap<MediaRecord, Stream>();
const knownNames = new WeakMap<StreamAnalysis, PlaylistNames[]>();

function namesIn(record: MediaRecord, analysis: StreamAnalysis): PlaylistNames[] {
  const known = knownNames.get(analysis);
  if (known) return known;
  const names = playlistsOf(record).map(playlistNames);
  knownNames.set(analysis, names);
  return names;
}

function describe(record: MediaRecord): Stream {
  const known = knownStreams.get(record);
  if (known) return known;
  const { url, stream, playback, shownBy } = record;
  const analysis = stream?.analysis;
  const { key: own, path, identifier, shape } = playlistNames(url);
  const playlists = analysis ? namesIn(record, analysis).filter(({ key }) => key !== own) : [];
  const address = url.replace(/[?#].*$/, '');
  const { host, pathname } = new URL(url);
  const described: Stream = {
    record,
    owner: ownerDomain(url),
    host,
    pathname,
    folder: pathname.slice(0, pathname.lastIndexOf('/') + 1),
    path,
    kind: shape ?? url,
    pattern: address.replace(/\d+/g, '#'),
    identifier,
    rendition: RENDITION_NAME.test(address),
    master: playlists.length > 0,
    single: analysis != null && playlists.length === 0,
    content: playback ?? (shownBy?.by ? shownBy.content : null),
    qualities: new Set(playlists.map((quality) => quality.shape)),
    anonymous:
      identifier != null && playlists.some((quality) => !quality.path?.includes(identifier)),
  };
  knownStreams.set(record, described);
  return described;
}

/** Finds the playlists that are probably qualities or tracks of another stream. */
export function findParts(records: readonly MediaRecord[]): Map<string, StreamPart> {
  const elements = new Set(
    records.flatMap(({ player, playback }) => (player && playback ? [elementOf(playback)] : [])),
  );
  const streams = records
    .filter((record) => record.stream)
    .sort((a, b) => askedAt(a) - askedAt(b))
    .map(describe);
  const masters = new Map<string, Stream>();
  for (const stream of streams) {
    if (stream.master && !masters.has(stream.kind)) masters.set(stream.kind, stream);
  }
  const shares = (part: Stream, stream: Stream) =>
    stream.identifier != null && part.path?.includes(stream.identifier) === true;

  /** Whether `part` may be a quality of `stream`. */
  const mayBelong = (part: Stream, stream: Stream): boolean => {
    // A player learns the addresses of the qualities from the stream.
    const before = askedAt(stream.record) <= askedAt(part.record);
    if (part === stream || stream.rendition || !before) return false;
    // Only HLS keeps qualities in playlists of their own.
    if (stream.record.stream?.protocol !== 'hls') return false;
    // Addresses of one kind are those of two videos, or of two qualities.
    if (part.kind === stream.kind || !sameDocument(part.record, stream.record)) return false;
    const areEquallyLong = equallyLong(part.record, stream.record);
    if (isRuledOut(part.record, stream.content) || areEquallyLong === false) return false;
    // It names no qualities. The other may be one when the player knows them from the page.
    if (stream.single) return areEquallyLong === true && areLoadedTogether(part, stream);
    // One stream that has been read shows what the qualities of its service look like.
    const read = stream.master ? stream : masters.get(stream.kind);
    if (read) return read.qualities.has(part.kind) && (read.anonymous || shares(part, stream));
    if (part.rendition && part.owner === stream.owner) return !isOfAnother(part, stream);
    return part.pattern !== stream.pattern && areLoadedTogether(part, stream);
  };
  /**
   * One player asked for both while it began to load, and their addresses go
   * together. The player alone says little: it also loads what is shown before
   * a video, or the next one in advance.
   */
  const areLoadedTogether = (part: Stream, stream: Stream): boolean => {
    const { playback } = part.record;
    if (playback == null || playback !== stream.record.playback) return false;
    const inFolder = part.host === stream.host && part.pathname.startsWith(stream.folder);
    return inFolder || shares(part, stream);
  };
  /** Another player asked for it than the one that shows the stream still. */
  const isOfAnother = ({ record }: Stream, { record: { playback } }: Stream): boolean =>
    record.playback != null &&
    playback != null &&
    elementOf(record.playback) !== elementOf(playback) &&
    elements.has(elementOf(playback));

  const parts = new Map<string, StreamPart>();
  for (const part of streams) {
    // A stream with qualities of its own, or that the page plays by its address, is no part.
    if (part.master || part.record.stream?.protocol !== 'hls') continue;
    if (part.record.domSources.length > 0) continue;
    let owners = streams.filter(
      (stream) => !parts.has(stream.record.id) && mayBelong(part, stream),
    );
    const { playback } = part.record;
    for (const evidence of [
      (stream: Stream) => shares(part, stream),
      (stream: Stream) => playback != null && playback === stream.record.playback,
      // Players also load the same stream anew.
      (stream: Stream) =>
        playback != null &&
        stream.record.playback != null &&
        elementOf(playback) === elementOf(stream.record.playback),
    ]) {
      const sure = owners.filter(evidence);
      if (sure.length > 0) owners = sure;
    }
    if (owners.length > 0) {
      parts.set(part.record.id, {
        stream: owners.length === 1 ? (owners[0]?.record.id ?? null) : null,
      });
    }
  }
  return parts;
}

function equal(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * Brings what is known about streams, their qualities and their players up to
 * date. Returns the records that change, by id.
 */
export function associate(records: readonly MediaRecord[]): Map<string, MediaRecord> {
  const changes = new Map<string, MediaRecord>();
  const parts = findParts(records);
  const sorted = records.map((record) => {
    const partOf = parts.get(record.id) ?? null;
    return record.stream && !equal(record.partOf, partOf) ? { ...record, partOf } : record;
  });
  const links = linkPlayers(sorted);
  const byId = new Map(records.map((record) => [record.id, record]));
  sorted.forEach((record, index) => {
    if (!record.stream) return;
    const next = withPlayer(record, links.get(record.id) ?? null, byId);
    if (next !== records[index]) changes.set(record.id, next);
  });
  return changes;
}

/** A stream with what its player says about it: its title, and whether it is an advertisement or preview. */
function withPlayer(
  stream: MediaRecord,
  link: PlayerLink | null,
  byId: ReadonlyMap<string, MediaRecord>,
): MediaRecord {
  const player = link?.by ? byId.get(link.players[0] ?? '') : undefined;
  // It has gone on: the stream keeps what it was called then.
  if (link?.by && (!player || contentOf(player) !== link.content)) return stream;
  const borrowed = stream.shownBy?.named === true;
  const own = borrowed ? null : stream.title;
  const { titleFromPage = false, renamedAt = 0, wentOnAt = 0 } = player?.player ?? {};
  // Pages may name the next video before their player goes on to it.
  const begunAt = Math.max(askedAt(stream), wentOnAt);
  const isOfNext = borrowed && renamedAt - begunAt > LATE_NAME_MS;
  const lent = isOfNext ? stream.title : titleFromPage ? (player?.title ?? null) : null;
  const isAd = stream.likelyAd && stream.shownBy?.ad !== true;
  const inAd = !isAd && link?.by !== 'only' && player?.likelyAd === true;
  // Browsers that play streams themselves report the element with the address of the stream.
  const itself = stream.domSources.some((source) => LOADED_SOURCES.has(source));
  const shownBy = link && { ...link, named: own == null && lent != null, ad: inAd };
  const next: MediaRecord = {
    ...stream,
    title: own ?? lent,
    preview: player ? isPreviewClip(player) : itself && stream.preview === true,
    likelyAd: isAd || inAd,
    shownBy,
  };
  const same =
    next.title === stream.title &&
    next.preview === (stream.preview ?? false) &&
    next.likelyAd === stream.likelyAd &&
    equal(shownBy, stream.shownBy);
  return same ? stream : next;
}
