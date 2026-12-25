import { stripHash } from '../security/url';
import { groupAssets, membersOf } from './assets';
import { canonicalKey, playlistKey } from './canonical';
import { playerGuidance } from './guidance';
import { originOf, playerStatus, type StatusContext } from './status';
import type { MediaRecord } from './types';

/** What the user opened the browser's menu on: a media element, or a link to a file. */
export interface Clicked {
  kind: 'video' | 'audio' | 'image' | 'link';
  /** What the element plays or shows, or where the link leads; null when an element has no address. */
  url: string | null;
  /** The frame it is in; null on the page itself. */
  frameUrl: string | null;
}

/**
 * Finds what was clicked among the media of its page. As in the lists, a
 * player stands for the stream that it shows, and a video for the format that
 * suits most people. Null when the page's media does not include it, or when
 * several players may be meant.
 */
export function findClicked(records: readonly MediaRecord[], clicked: Clicked): MediaRecord | null {
  const { kind, url } = clicked;
  if (kind === 'image' || kind === 'link') return url == null ? null : atAddress(records, url);
  if (url != null && !url.startsWith('blob:')) return standFor(records, atAddress(records, url));
  const player =
    url == null ? onlyPlayer(records, clicked) : records.find((one) => one.url === url);
  return standFor(records, player ?? null) ?? playerInFrame(records, clicked);
}

function atAddress(records: readonly MediaRecord[], url: string): MediaRecord | null {
  const file = canonicalKey(url);
  const playlist = playlistKey(url);
  return (
    records.find((record) => record.key === (record.stream ? playlist : file)) ??
    // A picture is there in several sizes. The largest stands for them.
    records.find(({ variants }) => variants.some((one) => canonicalKey(one.url) === file)) ??
    null
  );
}

/** The record that a list shows for this one. */
function standFor(records: readonly MediaRecord[], record: MediaRecord | null): MediaRecord | null {
  if (!record) return null;
  const entry = groupAssets(records).assets.find((asset) => membersOf(asset).includes(record));
  return entry?.primary ?? record;
}

/** The player without an address, when its frame has just one of that kind. */
function onlyPlayer(
  records: readonly MediaRecord[],
  { kind, frameUrl }: Clicked,
): MediaRecord | undefined {
  const frame = frameUrl && stripHash(frameUrl);
  const players = records.filter(
    (record) =>
      record.player?.kind === 'element' &&
      record.category === kind &&
      (record.frameUrl && stripHash(record.frameUrl)) === frame,
  );
  return players.length === 1 ? players[0] : undefined;
}

/** The embedded player around it, where MediaGrab may not look inside. */
function playerInFrame(records: readonly MediaRecord[], { frameUrl }: Clicked): MediaRecord | null {
  const origin = originOf(frameUrl);
  if (!origin) return null;
  const isAround = ({ player, url }: MediaRecord) =>
    player?.kind === 'embed' && originOf(url) === origin;
  return records.find(isAround) ?? null;
}

/** Why something that was clicked cannot be saved, and what the user can do. */
export function whyNotSaved(record: MediaRecord, context: StatusContext): string {
  const status = playerStatus(record, context);
  if (!status) return record.unsupported?.message ?? 'This item cannot be downloaded.';
  const mayShowStream = context.records.some(
    ({ shownBy }) => shownBy != null && !shownBy.by && shownBy.players.includes(record.id),
  );
  return mayShowStream
    ? 'MediaGrab cannot tell which stream this player shows. Choose the stream in the list.'
    : playerGuidance(record, status).text;
}
