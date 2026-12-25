import { playlistIdentifier, playlistKey } from '../core/media/canonical';

/**
 * What the media elements of a page play, and which of them asked for a
 * playlist.
 *
 * A player that streams through Media Source shows only a `blob:` address. The
 * playlist it loads appears among the requests of the page, without a word
 * about who asked. This log ties the two by what the page shows itself: an
 * identifier of the video near the player, or a request made while one player
 * alone was loading. A player that has all of its video asks for nothing more.
 * Of the page's text the log keeps nothing but identifiers.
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
  /** When it was seen to have all of its video. */
  loadedAt: number | null;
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
  /** What had all of its video when this was asked for, so that something else needed it. */
  finished: Content[];
}

type Owner = Pick<Playlist, 'content' | 'possible'>;

interface PlaylistRequest {
  url: string;
  key: string;
  identifier: string | null;
  at: number;
}

/** A player asks for its playlist shortly before or after it begins to load. */
const NEAR_MS = 2000;
/** That one player took the place of another is noticed when the script which did it has finished. */
const NOTICED_MS = 50;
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
      loadedAt: null,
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

  /** Notes whether an element has all of its video. It may give that up, for another quality. */
  noteLoaded(element: string, loaded: boolean, at: number): void {
    const content = this.current.get(element);
    if (content) content.loadedAt = loaded ? (content.loadedAt ?? at) : null;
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
      const finished = this.finishedAt(request.at);
      known.delete(request.key);
      known.set(request.key, {
        url: request.url,
        times: [...(before?.times ?? []), request.at],
        finished: [...new Set([...(before?.finished ?? []), ...finished])],
        ...this.ownerOf(request, finished, before ?? null, [...known.values()]),
      });
    }
    return [...known.values()];
  }

  get size(): number {
    return this.contents.length + this.requests.length + this.current.size;
  }

  /** The players that streamed through Media Source then. */
  private playersAt(at: number): Content[] {
    return this.contents.filter(
      (content) => content.mediaSource && (began(content, at) || mayLast(content, at)),
    );
  }

  /** Those of them that had all of their video, unless that leaves none that could have asked. */
  private finishedAt(at: number): Content[] {
    const players = this.playersAt(at);
    const finished = players.filter(({ loadedAt }) => loadedAt != null && loadedAt < at);
    return finished.length < players.length ? finished : [];
  }

  private ownerOf(
    request: PlaylistRequest,
    finished: Content[],
    before: Playlist | null,
    others: Playlist[],
  ): Owner {
    const { at, identifier } = request;
    const named = this.contents.filter(
      ({ identifiers }) =>
        identifiers.has(request.key) || (identifier != null && identifiers.has(identifier)),
    );
    if (named.length > 0) {
      const then = named.filter((content) => began(content, at) || mayLast(content, at));
      if (then.length === 0) return { content: named.at(-1) ?? null, possible: [] };
      const owner = among(then, at);
      if (owner.content) return owner;
      // All of these show the video. Pages also put a new player in the place of the one before.
      const { content } = among(
        then.filter(({ endedAt }) => endedAt == null),
        at,
      );
      if (content) return { content, possible: [] };
      return before?.content ? { content: before.content, possible: [] } : owner;
    }
    const players = this.playersAt(at).filter((content) => !finished.includes(content));
    const loading = players.filter((content) => began(content, at));
    // A page may also load a video in advance while another one plays.
    const owner = loading.length > 0 ? among(loading, at) : { content: null, possible: players };
    if (!before) return owner;
    // Asked for again: for the same as before, unless a new player shows the same video.
    const next = owner.content;
    const former = before.content ? [before.content] : before.possible;
    const over = former.every(
      ({ endedAt }) =>
        endedAt != null && Math.min(endedAt, next?.startedAt ?? endedAt) <= at + NOTICED_MS,
    );
    const first = next && !others.some((other) => other.content === next);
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

/**
 * The content, if only one element can have asked. Of what that loaded one
 * after the other it is the one that began next to the request.
 */
function among(contents: Content[], at: number): Owner {
  const distance = ({ startedAt }: Content) => Math.abs((startedAt ?? 0) - at);
  const [nearest] = [...contents].sort((a, b) => distance(a) - distance(b));
  return nearest && contents.every(({ element }) => element === nearest.element)
    ? { content: nearest, possible: [] }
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
