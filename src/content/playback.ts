import { playlistKey, playlistNames } from '../core/media/canonical';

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

/** Addresses of playlists. */
export const PLAYLIST_PATTERN = /\.(m3u8|mpd)(?:$|[?#;])/i;

/** One thing that a media element plays, until it goes on to the next. */
export interface Content {
  element: string;
  /** 1 for the first thing this element plays, and a higher number for each that follows. */
  play: number;
  /** When it began to load; null when that was before the detector looked. */
  startedAt: number | null;
  /** When the element left the page or went on to something else. */
  endedAt: number | null;
  /** When it was seen to have all of its video. */
  loadedAt: number | null;
  /** A script feeds the element, or did so until the browser took over. */
  mediaSource: boolean;
  /** Its own address, or all that the page names for the same video. */
  addresses: string[];
  /** What the page named besides when this began. */
  offered: string[];
  /** What of this it had named already for what the element played before. */
  leftover: string[];
  /** Identifiers of the video near the element, and the keys of its own addresses. */
  identifiers: Set<string>;
}

/** What a media element shows at the moment. */
export interface Playing {
  addresses: string[];
  /** Other files and streams that the page names for the element. */
  offered: Array<{ url: string; playlist: boolean }>;
  mediaSource: boolean;
  identifiers: string[];
  /** The page wants this played. Otherwise the browser may only have turned to what is left there. */
  chosen: boolean;
  /** When this began, if the detector knows. */
  at: number | null;
}

export interface Playlist {
  /** The address it was last asked for by. */
  url: string;
  /** When it was asked for. */
  times: number[];
  /** When it was first asked for by what it was loaded for last: players may come back to it. */
  askedAt: number;
  /** When the last answer was there. */
  answeredAt: number;
  /** Its name says that it is one quality of a stream. */
  rendition: boolean;
  /** What it was loaded for. */
  content: Content | null;
  /** What it may have been loaded for, while that is not known. */
  possible: Content[];
  /** What had all of its video when this was asked for, so that something else needed it. */
  finished: Content[];
  /** No script asked for it: the browser did, to play a stream by itself. */
  byBrowser: boolean;
  /** When the browser last had it for nothing, while a script went on from one video to the next. */
  forNothingAt: number | null;
}

type Owner = Pick<Playlist, 'content' | 'possible'>;
type Times = Pick<PlaylistRequest, 'at' | 'answeredAt'>;

interface PlaylistRequest {
  url: string;
  key: string;
  identifier: string | null;
  /** Its name says that it is one quality of a stream. */
  rendition: boolean;
  at: number;
  /** When the answer was there. */
  answeredAt: number;
  /** The browser asked for it, to play a stream by itself. */
  byBrowser: boolean;
  /** Where it is kept: its qualities mostly lie there too. Null when that is all of a server. */
  folder: string | null;
}

/** A player asks for its playlist shortly before or after it begins to load, or begins with the answer. */
const NEAR_MS = 2000;
/** Many do both at once. */
const AT_ONCE_MS = 100;
/** That one player took the place of another is noticed when the script which did it has finished. */
const NOTICED_MS = 50;
/** The folder of an address. */
const FOLDER = /^https?:\/\/[^/?#]+\/(?:[^/?#]+\/)+/i;
/** So many are looked through for who asked for a playlist. */
const MAX_CONTENTS = 100;
const MAX_REQUESTS = 300;

export class PlaybackLog {
  private contents: Content[] = [];
  private requests: PlaylistRequest[] = [];
  /** What each element plays, for as long as it is on the page. */
  private readonly current = new Map<string, Content>();
  /** The highest count of an element that was forgotten. If it comes back, it goes on from there. */
  private forgottenPlays = 0;
  /** What each player began with, as far as this was looked for already. */
  private readonly openings = new Map<Content, PlaylistRequest | null>();
  /** Whether the names of playlists tell which of them are qualities. */
  private areNamesTelling: boolean | null = null;

  /** Notes what an element plays. Sharing an address with what it played before, it is the same. */
  noteElement(element: string, now: Playing): Content {
    const known = this.current.get(element);
    const isEmpty = known?.addresses.length === 0;
    const takenOver = known != null && takesOver(known, now);
    const same =
      known != null &&
      (now.addresses.length === 0 ||
        isEmpty ||
        takenOver ||
        now.addresses.some((address) => known.addresses.includes(address)));
    if (known && same) {
      if (now.addresses.length > 0) {
        if (isEmpty) Object.assign(known, beginning(now, null));
        else known.addresses = [...now.addresses, ...namedFor(known, now)];
      }
      if (takenOver) known.startedAt = now.at ?? known.startedAt;
      if (now.chosen)
        known.leftover = known.leftover.filter((url) => !known.addresses.includes(url));
      known.mediaSource ||= now.mediaSource;
      known.endedAt = null;
      for (const identifier of identifiersOf(now, known.addresses)) {
        known.identifiers.add(identifier);
      }
      this.keep(known);
      return known;
    }
    if (known) known.endedAt ??= now.at ?? known.startedAt ?? 0;
    const begun = beginning(now, known ?? null);
    const content: Content = {
      element,
      play: (known?.play ?? this.forgottenPlays) + 1,
      ...begun,
      endedAt: null,
      loadedAt: null,
      mediaSource: now.mediaSource,
      identifiers: identifiersOf(now, begun.addresses),
    };
    this.current.set(element, content);
    this.keep(content);
    return content;
  }

  /** The element is no longer on the page. It may come back. */
  noteGone(element: string, at: number): void {
    const content = this.current.get(element);
    if (!content) return;
    content.endedAt ??= at;
    if (!this.contents.includes(content)) this.forget(content);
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

  noteRequest(url: string, at: number, byBrowser = false, answeredAt = at): void {
    if (this.requests.some((request) => request.at === at && request.url === url)) return;
    const { key, identifier, rendition } = playlistNames(url);
    const folder = FOLDER.exec(url)?.[0] ?? null;
    this.requests.push({ url, at, answeredAt, key, identifier, rendition, byBrowser, folder });
    this.requests.sort((a, b) => a.at - b.at);
    if (this.requests.length > MAX_REQUESTS) this.requests.shift();
  }

  /** The playlists asked for, in order, with what they were loaded for. */
  playlists(): Playlist[] {
    this.openings.clear();
    this.checkNames();
    const known = new Map<string, Playlist>();
    for (const request of this.requests) {
      const before = known.get(request.key) ?? null;
      const finished = request.byBrowser ? [] : this.finishedAt(request);
      const others = [...known.values()].filter((other) => other !== before);
      const owner = this.ownerOf(request, finished, before, others);
      // The browser may load a stream for a moment between two videos of a script. That is not
      // another playback of the stream.
      const { content } = owner;
      const isFallback = content != null && (content.mediaSource || isLeftOver(content));
      if (before && request.byBrowser && isFallback) {
        before.forNothingAt = request.answeredAt;
        continue;
      }
      known.delete(request.key);
      known.set(request.key, {
        url: request.url,
        times: [...(before?.times ?? []), request.at],
        askedAt: before && before.content === content ? before.askedAt : request.at,
        answeredAt: request.answeredAt,
        rendition: request.rendition,
        finished: [...new Set([...(before?.finished ?? []), ...finished])],
        byBrowser: request.byBrowser && before?.byBrowser !== false,
        forNothingAt: before?.forNothingAt ?? null,
        ...owner,
      });
    }
    return [...known.values()];
  }

  get size(): number {
    return this.contents.length + this.requests.length + this.current.size;
  }

  /** Nobody asks for a quality before there is a player: if the first has such a name, names say nothing. */
  private checkNames(): void {
    const [first] = this.requests;
    if (!first) return;
    this.areNamesTelling ??=
      !first.rendition ||
      this.contents.some(
        ({ mediaSource, startedAt }) => mediaSource && (startedAt ?? 0) < first.at - AT_ONCE_MS,
      );
    if (this.areNamesTelling) return;
    for (const request of this.requests) request.rendition = false;
  }

  /** The players that streamed through Media Source then. */
  private playersAt(request: Times): Content[] {
    return this.contents.filter(
      (content) => content.mediaSource && (began(content, request) || mayLast(content, request.at)),
    );
  }

  /** What the browser may have played by itself then: streams that the page names. */
  private playedByBrowser(request: Times): Content[] {
    const { at } = request;
    const streams = this.contents.filter(
      (content) =>
        content.addresses.some((address) => PLAYLIST_PATTERN.test(address)) &&
        (began(content, request) || mayLast(content, at)),
    );
    // It asks for nothing before it begins.
    const begun = streams.filter(({ startedAt }) => (startedAt ?? 0) <= at + NOTICED_MS);
    return begun.length > 0 ? begun : streams;
  }

  /**
   * Those of these players that may have asked for something. While one is there, the next begins
   * with one playlist and learns the others from it: what is asked for before is not for the next.
   */
  private askingFor(request: PlaylistRequest, players: Content[]): Content[] {
    const isThere = ({ startedAt }: Content) => (startedAt ?? 0) <= request.at;
    const there = players.filter(isThere);
    const goesOn = ({ element }: Content) => there.some((one) => one.element === element);
    const next = players.filter((content) => {
      if (isThere(content)) return false;
      const opening = this.openingOf(content);
      if (opening?.key === request.key) return true;
      if (there.length === 0) return false;
      // Its element may come to the page only after it has asked for more.
      if (opening && isLearnedFrom(request, opening)) return true;
      // With several new players it is not certain which of them began with what.
      return !request.rendition && !goesOn(content) && isJustBefore(request, content);
    });
    if (there.length + next.length === 0) return players;
    // An element that began anew with this did not ask for it before.
    const begun = next.filter((content) => isJustBefore(request, content));
    return [...there, ...next].filter((content) =>
      begun.every(({ element, play }) => element !== content.element || play <= content.play),
    );
  }

  /**
   * What a player began with. Many wait for the playlist before they take hold of their element,
   * others ask for it at that moment. What is named like a quality is one of the player before,
   * unless nothing else was asked for then.
   */
  private openingOf(content: Content): PlaylistRequest | null {
    const known = this.openings.get(content);
    if (known !== undefined) return known;
    const start = content.startedAt ?? 0;
    const near = this.requests.filter(
      ({ at, answeredAt, byBrowser }) =>
        !byBrowser &&
        at <= start + AT_ONCE_MS &&
        (at > start - NEAR_MS || hasWaited(answeredAt, start)),
    );
    const streams = near.filter(({ rendition }) => !rendition);
    const own = streams.filter(
      (request) => !hasWaited(request.answeredAt, start) || !this.isAwaited(request),
    );
    const nearest =
      closestTo(start, own) ??
      closestTo(start, streams) ??
      streams.findLast(({ at }) => at <= start);
    const opening = nearest ? originOf(nearest, streams) : closestTo(start, near);
    this.openings.set(content, opening);
    return opening;
  }

  /** Whether a player that was there before the answer began with this. */
  private isAwaited(request: PlaylistRequest): boolean {
    return this.contents.some(
      (content) =>
        content.mediaSource &&
        content.startedAt != null &&
        content.startedAt < request.answeredAt &&
        this.openingOf(content) === request,
    );
  }

  /** Those of them that had all of their video, unless that leaves none that could have asked. */
  private finishedAt(request: Times): Content[] {
    const players = this.playersAt(request);
    const finished = players.filter(({ loadedAt }) => loadedAt != null && loadedAt < request.at);
    return finished.length < players.length ? finished : [];
  }

  private ownerOf(
    request: PlaylistRequest,
    finished: Content[],
    before: Playlist | null,
    others: Playlist[],
  ): Owner {
    const { at, identifier, byBrowser } = request;
    const named = this.contents.filter(
      ({ identifiers }) =>
        identifiers.has(request.key) || (identifier != null && identifiers.has(identifier)),
    );
    if (named.length > 0) {
      const then = named.filter((content) => began(content, request) || mayLast(content, at));
      if (!byBrowser && then.every((content) => isOver(content, at))) {
        // Asked for once more when its element began anew, and nothing else since: it goes on there,
        // unless the page names another stream for that.
        const anew = this.playersAt(request).filter(
          (content) =>
            began(content, request) &&
            !content.addresses.some((address) => PLAYLIST_PATTERN.test(address)) &&
            named.some(({ element }) => element === content.element),
        );
        const [next] = this.askingFor(request, anew);
        const first = next && !others.some((other) => other.content === next);
        if (first) return { content: next, possible: [] };
      }
      if (then.length === 0) {
        return { content: before?.content ?? named.at(-1) ?? null, possible: [] };
      }
      const owner = among(then, at);
      if (owner.content) return owner;
      // All of these show the video. Pages also put a new player in the place of the one before.
      const { content } = among(
        then.filter(({ endedAt }) => endedAt == null),
        at,
      );
      if (content) return { content, possible: [] };
      if (before?.content) return { content: before.content, possible: [] };
      return (before && this.askedAgain(then, request)) ?? owner;
    }
    if (byBrowser) {
      if (before) return { content: before.content, possible: before.possible };
      return among(this.playedByBrowser(request), at);
    }
    const unfinished = this.playersAt(request).filter((content) => !finished.includes(content));
    const players = this.askingFor(request, unfinished);
    const loading = players.filter((content) => began(content, request));
    // A page may also load a video in advance while another one plays.
    const owner = loading.length > 0 ? among(loading, at) : { content: null, possible: players };
    if (!before) return owner;
    const again = before.content ? null : this.askedAgain(loading, request);
    // Asked for again: for the same as before, unless a new player shows the same video.
    const next = again?.content ?? owner.content;
    const former = before.content ? [before.content] : before.possible;
    const over = former.every(
      (content) =>
        content === next ||
        (content.endedAt != null &&
          Math.min(content.endedAt, next?.startedAt ?? Infinity) <= at + NOTICED_MS),
    );
    const opening = next && this.openingOf(next);
    const isItsOwn =
      !others.some((other) => other.content === next) ||
      (opening != null && isLearnedFrom(request, opening));
    return next && (again || over) && isItsOwn
      ? { content: next, possible: [] }
      : { content: before.content, possible: before.possible };
  }

  /**
   * The player that began to load just when a playlist was asked for once more.
   * Whoever asked before, this one did now: some pages load a playlist before
   * they make the player for it, and that loads it again.
   */
  private askedAgain(contents: Content[], request: PlaylistRequest): Owner | null {
    const asking = contents.filter(({ startedAt }) => {
      if (startedAt == null) return false;
      const distance = Math.abs(request.at - startedAt);
      // It asked for something else if that lies closer.
      return (
        distance <= AT_ONCE_MS &&
        this.requests.every(({ at }) => Math.abs(at - startedAt) >= distance)
      );
    });
    const owner = among(asking, request.at);
    return owner.content ? owner : null;
  }

  /**
   * Keeps a content among those that may have asked for a playlist. When there
   * are too many, those that play a file make room first, then what has ended.
   */
  private keep(content: Content): void {
    if (this.contents.includes(content)) return;
    this.contents.push(content);
    if (this.contents.length <= MAX_CONTENTS) return;
    const least =
      this.contents.find(({ mediaSource, addresses }) => !mediaSource && addresses.length > 0) ??
      this.contents.find(({ endedAt }) => endedAt != null) ??
      this.contents[0];
    this.contents = this.contents.filter((one) => one !== least);
    if (least?.endedAt != null) this.forget(least);
  }

  private forget(content: Content): void {
    if (this.current.get(content.element) !== content) return;
    this.current.delete(content.element);
    this.forgottenPlays = Math.max(this.forgottenPlays, content.play);
  }
}

/**
 * What an element plays from now on. A script that streams plays what the page
 * names for the element, unless that was there for the video before. Where
 * only files are named, it may as well play something else.
 */
function beginning(
  now: Playing,
  known: Content | null,
): Pick<Content, 'startedAt' | 'addresses' | 'offered' | 'leftover'> {
  const before = known ? [...known.addresses, ...known.offered] : [];
  // When a script lets go of the element, the browser turns to what is left in the page.
  const left =
    known?.mediaSource && !now.chosen
      ? now.addresses.filter((address) => known.leftover.includes(address))
      : [];
  const urls = now.offered.map(({ url }) => url);
  const fresh = now.offered.filter(({ url }) => !before.includes(url));
  const isStream = now.mediaSource && fresh.some(({ playlist }) => playlist);
  return {
    startedAt: now.at,
    addresses: [...now.addresses, ...(isStream ? fresh.map(({ url }) => url) : [])],
    offered: urls,
    leftover: [...left, ...urls.filter((url) => before.includes(url))],
  };
}

/** Whether nobody chose to play this: a script has only let go of the element for a moment. */
export function isLeftOver({ addresses, leftover }: Content): boolean {
  return addresses.some((address) => leftover.includes(address));
}

/** What the page still names of the files that an element plays. */
function namedFor({ addresses }: Content, now: Playing): string[] {
  return now.offered.flatMap(({ url }) => (addresses.includes(url) ? [url] : []));
}

/** Whether a script plays from now on what the browser was to play: a stream that the page names. */
function takesOver(known: Content, now: Playing): boolean {
  if (known.mediaSource || isLeftOver(known) || !now.mediaSource) return false;
  return now.offered.some(({ url, playlist }) => playlist && known.addresses.includes(url));
}

function identifiersOf({ identifiers }: Playing, addresses: string[]): Set<string> {
  const files = addresses.filter((address) => /^https?:/i.test(address));
  return new Set([...identifiers, ...files.map(playlistKey)]);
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

/** Whether a player that began at `start` may have waited for this answer. */
function hasWaited(answeredAt: number, start: number): boolean {
  return answeredAt <= start && start - answeredAt <= AT_ONCE_MS;
}

/** What a player that began at `start` waited for, or what was asked for at that moment. */
function closestTo(start: number, requests: PlaylistRequest[]): PlaylistRequest | null {
  let waitedFor: PlaylistRequest | null = null;
  let atOnce: PlaylistRequest | null = null;
  for (const request of requests) {
    const { at, answeredAt } = request;
    const isLast = answeredAt >= (waitedFor?.answeredAt ?? 0);
    if (isLast && hasWaited(answeredAt, start)) waitedFor = request;
    const distance = Math.abs(at - start);
    if (distance <= AT_ONCE_MS && distance < Math.abs((atOnce?.at ?? Infinity) - start)) {
      atOnce = request;
    }
  }
  return waitedFor ?? atOnce;
}

/** Whether a playlist seems to be named by a stream: it lies there, and was asked for afterwards. */
function isLearnedFrom({ url, at }: PlaylistRequest, stream: PlaylistRequest): boolean {
  return (
    stream.folder != null &&
    url.startsWith(stream.folder) &&
    at > stream.at &&
    at >= stream.answeredAt
  );
}

/** The stream that this is a quality of, if it was asked for as soon as the stream was there. */
function originOf(request: PlaylistRequest, streams: PlaylistRequest[]): PlaylistRequest {
  const stream = streams.find(
    (one) => isLearnedFrom(request, one) && request.at - one.answeredAt <= AT_ONCE_MS,
  );
  return stream ? originOf(stream, streams) : request;
}

/** Whether a player may have begun with this playlist, and has learned the others from it. */
export function mayHaveBegunWith({ startedAt }: Content, playlist: Playlist): boolean {
  if (startedAt == null) return false;
  const { askedAt, answeredAt } = playlist;
  return Math.abs(askedAt - startedAt) <= AT_ONCE_MS || hasWaited(answeredAt, startedAt);
}

/** Whether it began to load about then, or when the answer was there, and had not ended yet. */
function began({ startedAt, endedAt }: Content, { at, answeredAt }: Times): boolean {
  if (startedAt == null || (endedAt ?? Infinity) <= at) return false;
  return Math.abs(startedAt - at) <= NEAR_MS || hasWaited(answeredAt, startedAt);
}

/** Whether a player began when the answer to this had come, or just when it was asked for. */
function isJustBefore({ at, answeredAt }: PlaylistRequest, { startedAt }: Content): boolean {
  const start = startedAt ?? 0;
  return start - at <= AT_ONCE_MS || hasWaited(answeredAt, start);
}

/** Whether it had ended by then, or was just being replaced. */
function isOver({ endedAt }: Content, at: number): boolean {
  return endedAt != null && endedAt <= at + NOTICED_MS;
}

/** Whether it was there then, as far as the detector can tell. */
function mayLast(content: Content, at: number): boolean {
  return (content.startedAt ?? 0) <= at && (content.endedAt ?? Infinity) > at;
}
