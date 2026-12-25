import { canonicalKey } from './canonical';
import { isDownloadable, isInterfaceSound, isShowing } from './status';
import { PLAYED_SOURCES, type MediaRecord } from './types';

/**
 * What a list shows as one entry: a video, sound or picture with everything
 * else that was found of it. Only what the page itself ties together is joined
 * (see `association.ts`), never what is merely named or addressed alike. No
 * record is dropped: each one stands for itself or is kept under another.
 */
export interface Asset<R extends MediaRecord = MediaRecord> {
  /** The id of the record that stands for it. */
  id: string;
  primary: R;
  /** The player that shows its stream. */
  player: R | null;
  /** The same video or sound in other formats. The browser picks one of them. */
  alternatives: R[];
  subtitles: R[];
  /** The picture that the page shows before it plays. */
  cover: R | null;
  /** Playlists that are probably qualities or tracks of its stream. */
  parts: R[];
}

export interface AssetList<R extends MediaRecord = MediaRecord> {
  assets: Asset<R>[];
  /** Playlists that are probably qualities of a stream, when nothing says of which one. */
  unassigned: R[];
}

/** An entry for a record with nothing beneath it. */
export function assetOf<R extends MediaRecord>(primary: R): Asset<R> {
  return {
    id: primary.id,
    primary,
    player: null,
    alternatives: [],
    subtitles: [],
    cover: null,
    parts: [],
  };
}

/** Every record of an entry, the one that stands for it first. */
export function membersOf<R extends MediaRecord>(asset: Asset<R>): R[] {
  const { primary, player, alternatives, subtitles, cover, parts } = asset;
  return [
    primary,
    ...(player ? [player] : []),
    ...alternatives,
    ...subtitles,
    ...(cover ? [cover] : []),
    ...parts,
  ];
}

/** How long it is. Streams that have not been read do not tell, but their players may. */
export function durationOf({ primary, player }: Asset): number | null {
  return primary.duration ?? player?.duration ?? null;
}

/** Elements are numbered for each document, and records of several tabs and pages may be listed. */
const pageOf = (record: MediaRecord) => `${record.tabId} ${record.pageKey}`;

/** What media elements play of this record, each named with its page. */
const playbacksOf = (record: MediaRecord): string[] =>
  [record.playback, ...(record.playedAlso ?? [])].flatMap((playback) =>
    playback == null ? [] : [`${pageOf(record)} ${playback}`],
  );

/** Whether an element plays this file or stream by its address. */
const isPlayed = (record: MediaRecord): boolean =>
  record.capability !== 'none' && record.domSources.some((one) => PLAYED_SOURCES.has(one));

/** Formats that nearly every device and program plays. */
const UNIVERSAL_FORMATS = new Set(['mp4', 'm4v', 'm4a', 'mp3']);

/** Of several formats of the same video or sound, the one that serves most people comes first. */
function byPreference<R extends MediaRecord>(records: R[]): R[] {
  const rank = (record: R) =>
    record.capability !== 'direct' ? 2 : UNIVERSAL_FORMATS.has(record.container ?? '') ? 0 : 1;
  const [first] = [...records].sort(
    (a, b) => rank(a) - rank(b) || (b.height ?? 0) - (a.height ?? 0),
  );
  return first ? [first, ...records.filter((record) => record !== first)] : [];
}

/** Lists the records that stand for themselves, each with other formats of the same thing. */
function groupFormats<R extends MediaRecord>(records: readonly R[]): R[][] {
  const groups: R[][] = [];
  const byPlayback = new Map<string, R[]>();
  for (const record of records) {
    if (record.partOf || record.category === 'subtitle') continue;
    const playbacks = isPlayed(record) ? playbacksOf(record) : [];
    let group = playbacks.map((one) => byPlayback.get(one)).find((one) => one != null);
    if (group) group.push(record);
    else groups.push((group = [record]));
    for (const one of playbacks) if (!byPlayback.has(one)) byPlayback.set(one, group);
  }
  return groups;
}

export function groupAssets<R extends MediaRecord>(records: readonly R[]): AssetList<R> {
  const assets = new Map<string, Asset<R>>();
  const unassigned: R[] = [];
  const byId = new Map(records.map((record) => [record.id, record]));
  const nested = new Set<string>();
  for (const group of groupFormats(records)) {
    const [primary, ...alternatives] = byPreference(group);
    if (primary) assets.set(primary.id, { ...assetOf(primary), alternatives });
  }

  // The player of a stream, while it still shows that stream.
  for (const asset of assets.values()) {
    const link = asset.primary.stream ? asset.primary.shownBy : null;
    const player = link?.by ? byId.get(link.players[0] ?? '') : undefined;
    if (!player || nested.has(player.id) || !isShowing(player, asset.primary)) continue;
    asset.player = player;
    nested.add(player.id);
  }
  for (const id of nested) assets.delete(id);

  /** The entry for what an element plays. Files that it plays come before what else it is known by. */
  const byPlayback = new Map<string, Asset<R>>();
  const entries = [...assets.values()];
  const entryOf = new Map(
    entries.flatMap((asset) =>
      [asset.primary, ...asset.alternatives].map((record) => [record.id, asset] as const),
    ),
  );
  const files = entries.filter((asset) => isPlayed(asset.primary));
  for (const asset of [...files, ...entries]) {
    const { primary, alternatives } = asset;
    const link = primary.stream ? primary.shownBy : null;
    const shown = link?.by && link.content ? [`${pageOf(primary)} ${link.content}`] : [];
    for (const playback of [...shown, ...[primary, ...alternatives].flatMap(playbacksOf)]) {
      if (!byPlayback.has(playback)) byPlayback.set(playback, asset);
    }
  }

  for (const record of records) {
    if (record.category === 'subtitle') {
      const parent = playbacksOf(record)
        .map((playback) => byPlayback.get(playback))
        .find((asset) => asset != null);
      if (parent) parent.subtitles.push(record);
      else assets.set(record.id, assetOf(record));
    } else if (record.partOf) {
      const parent = entryOf.get(record.partOf.stream ?? '');
      if (parent) parent.parts.push(record);
      else unassigned.push(record);
    }
  }
  nestByCover(assets);

  const order = new Map(records.map((record, index) => [record.id, index]));
  const position = (asset: Asset<R>) => order.get(asset.id) ?? 0;
  return { assets: [...assets.values()].sort((a, b) => position(a) - position(b)), unassigned };
}

/** Whether this is a player that shows nothing but its cover so far. */
const isWaiting = ({ primary }: Asset) => primary.unsupported?.code === 'player-not-started';

/**
 * Puts a picture under the only video that shows it as its cover, together with
 * the only player that waits behind the same cover: some pages, Wikipedia's
 * among them, put an empty player in the place of each video until it is started.
 */
function nestByCover<R extends MediaRecord>(assets: Map<string, Asset<R>>): void {
  const pictures = new Map<string, Asset<R>>();
  const shown = new Map<string, Asset<R>[]>();
  for (const asset of assets.values()) {
    const { category, key, thumbnailUrl } = asset.primary;
    if (category === 'image') {
      pictures.set(`${pageOf(asset.primary)} ${key}`, asset);
      continue;
    }
    const cover = thumbnailUrl ?? asset.player?.thumbnailUrl;
    if (!cover) continue;
    const id = `${pageOf(asset.primary)} ${canonicalKey(cover)}`;
    const others = shown.get(id);
    if (others) others.push(asset);
    else shown.set(id, [asset]);
  }
  for (const [id, [first, second, ...more]] of shown) {
    if (!first || more.length > 0) continue;
    const [asset, player] = second && isWaiting(first) ? [second, first] : [first, second];
    if (player) {
      if (!isWaiting(player) || asset.player || asset.primary.player) continue;
      asset.player = player.primary;
      assets.delete(player.id);
    }
    const picture = pictures.get(id);
    if (!picture) continue;
    asset.cover = picture.primary;
    assets.delete(picture.id);
  }
}

/** A stream's qualities are read again when they are needed: their addresses may expire. */
function withoutAnalysis(record: MediaRecord): MediaRecord {
  const { stream } = record;
  if (!stream) return record;
  const { protocol } = stream;
  return {
    ...record,
    variants: [],
    stream: { protocol, state: 'pending', error: null, analysis: null, observedSegments: 0 },
  };
}

/** A video, sound or stream that can be saved, and that the user has not put aside. */
export function isWorthKeeping(record: MediaRecord): boolean {
  return (
    record.category !== 'image' &&
    record.category !== 'subtitle' &&
    isDownloadable(record) &&
    !record.hidden &&
    !record.likelyAd &&
    !record.partOf &&
    !isInterfaceSound(record)
  );
}

/**
 * What is kept of a page when its tab shows another one: the videos, sounds and
 * streams that can still be saved, with their other formats and subtitles.
 * Files that are part of the page (`data:` addresses) would take up memory.
 */
export function worthKeeping(records: readonly MediaRecord[]): MediaRecord[] {
  return groupAssets(records).assets.flatMap(({ primary, alternatives, subtitles }) =>
    isWorthKeeping(primary)
      ? [primary, ...alternatives, ...subtitles]
          .filter((record) => !record.url.startsWith('data:'))
          .map(withoutAnalysis)
      : [],
  );
}
