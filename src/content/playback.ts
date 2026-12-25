import { playlistIdentifier, playlistKey } from '../core/media/canonical';

/**
 * What the media elements of a page play, and which of them asked for a
 * playlist.
 *
 * A player that streams through Media Source shows only a `blob:` address. The
 * playlist it loads appears among the requests of the page, without a word
 * about who asked. This log ties the two by what the page shows itself: an
 * identifier of the video near the player, or a request made while one player
 * alone was loading. Of the page's text it keeps nothing but identifiers.
 */

/** One thing that a media element plays, until it goes on to the next. */
export interface Content {
  element: string;
  /** 1 for the first thing this element plays, 2 for the next. */
  play: number;
  /** When it began to load; null when that was before the detector looked. */
  startedAt: number | null;
  /** When the element left the page or went on to something else. */
  endedAt: number | null;
  mediaSource: boolean;
  addresses: string[];
  /** Identifiers of the video near the element, and the keys of its own addresses. */
  identifiers: Set<string>;
}

/** What a media element shows at the moment. */
export interface Playing {
  addresses: string[];
  mediaSource: boolean;
  identifiers: string[];
  /** When this began, if the detector knows. */
  at: number | null;
}

export interface Playlist {
  /** The address it was last asked for by. */
  url: string;
  /** When it was asked for. */
  times: number[];
  /** What it was loaded for. */
  content: Content | null;
  /** What it may have been loaded for, while that is not known. */
  possible: Content[];
}

interface PlaylistRequest {
  url: string;
  key: string;
  identifier: string | null;
  at: number;
}

/** A player asks for its playlist shortly before or after it begins to load. */
const NEAR_MS = 2000;
const MAX_CONTENTS = 100;
const MAX_REQUESTS = 300;

export class PlaybackLog {
  private contents: Content[] = [];
  private requests: PlaylistRequest[] = [];
  private readonly current = new Map<string, Content>();

  /** Notes what an element plays. Sharing an address with what it played before, it is the same. */
  noteElement(element: string, now: Playing): Content {
    const known = this.current.get(element);
    const same =
      known != null &&
      (now.addresses.length === 0 ||
        known.addresses.length === 0 ||
        now.addresses.some((address) => known.addresses.includes(address)));
    if (known && same) {
      if (known.addresses.length === 0 && now.addresses.length > 0) known.startedAt = now.at;
      if (now.addresses.length > 0) known.addresses = now.addresses;
      known.mediaSource = now.mediaSource || (now.addresses.length === 0 && known.mediaSource);
      known.endedAt = null;
      for (const identifier of identifiersOf(now)) known.identifiers.add(identifier);
      return known;
    }
    if (known) known.endedAt ??= now.at ?? known.startedAt ?? 0;
    const content: Content = {
      element,
      play: (known?.play ?? 0) + 1,
      startedAt: now.at,
      endedAt: null,
      mediaSource: now.mediaSource,
      addresses: now.addresses,
      identifiers: identifiersOf(now),
    };
    this.current.set(element, content);
    this.contents.push(content);
    if (this.contents.length > MAX_CONTENTS) this.dropOldestContent();
    return content;
  }

  /** The element is no longer on the page. It may come back. */
  noteGone(element: string, at: number): void {
    const content = this.current.get(element);
    if (content) content.endedAt ??= at;
  }

  /** What an element plays now, if it was noted. */
  contentOf(element: string): Content | null {
    return this.current.get(element) ?? null;
  }

  noteRequest(url: string, at: number): void {
    if (this.requests.some((request) => request.at === at && request.url === url)) return;
    this.requests.push({ url, at, key: playlistKey(url), identifier: playlistIdentifier(url) });
    this.requests.sort((a, b) => a.at - b.at);
    if (this.requests.length > MAX_REQUESTS) this.requests.shift();
  }

  /** The playlists asked for, in order, with what they were loaded for. */
  playlists(): Playlist[] {
    const known = new Map<string, Playlist>();
    for (const request of this.requests) {
      const before = known.get(request.key);
      known.delete(request.key);
      known.set(request.key, {
        url: request.url,
        times: [...(before?.times ?? []), request.at],
        ...this.ownerOf(request, before ?? null, [...known.values()]),
      });
    }
    return [...known.values()];
  }

  get size(): number {
    return this.contents.length + this.requests.length + this.current.size;
  }

  private ownerOf(
    request: PlaylistRequest,
    before: Playlist | null,
    others: Playlist[],
  ): Pick<Playlist, 'content' | 'possible'> {
    const { at, identifier } = request;
    const named = this.contents.filter(
      ({ identifiers }) =>
        identifiers.has(request.key) || (identifier != null && identifiers.has(identifier)),
    );
    if (named.length > 0) {
      const then = named.filter((content) => began(content, at) || mayLast(content, at));
      if (then.length === 0) return { content: named.at(-1) ?? null, possible: [] };
      if (then.length > 1 && before?.content) return { content: before.content, possible: [] };
      return among(then);
    }
    const players = this.contents.filter((content) => content.mediaSource);
    const loading = players.filter((content) => began(content, at));
    // A page may also load a video in advance while another one plays.
    const owner =
      loading.length > 0
        ? among(loading)
        : { content: null, possible: players.filter((content) => mayLast(content, at)) };
    if (!before) return owner;
    // Asked for again: for the same as before, unless a new player shows the same video.
    const over = before.content
      ? before.content.endedAt != null
      : before.possible.every((content) => content.endedAt != null);
    const first = owner.content && !others.some((other) => other.content === owner.content);
    return over && first ? owner : { content: before.content, possible: before.possible };
  }

  private dropOldestContent(): void {
    const oldest = this.contents.find((content) => content.endedAt != null) ?? this.contents[0];
    this.contents = this.contents.filter((content) => content !== oldest);
    if (oldest && this.current.get(oldest.element) === oldest) this.current.delete(oldest.element);
  }
}

function identifiersOf(now: Playing): Set<string> {
  const addresses = now.addresses.filter((address) => /^https?:/i.test(address));
  return new Set([...now.identifiers, ...addresses.map(playlistKey)]);
}

/** The content, if there is only one it can be. */
function among(contents: Content[]): Pick<Playlist, 'content' | 'possible'> {
  const [only] = contents;
  return contents.length === 1 && only
    ? { content: only, possible: [] }
    : { content: null, possible: contents };
}

/** Whether it began to load about then, and had not ended yet. */
function began(content: Content, at: number): boolean {
  return (
    content.startedAt != null &&
    Math.abs(content.startedAt - at) <= NEAR_MS &&
    (content.endedAt ?? Infinity) > at
  );
}

/** Whether it was there then, as far as the detector can tell. */
function mayLast(content: Content, at: number): boolean {
  return (content.startedAt ?? 0) <= at && (content.endedAt ?? Infinity) > at;
}
