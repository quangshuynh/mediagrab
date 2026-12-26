import type { DownloadStartResponse, GrabNote, ScanResponse, TabStateResponse } from '../core/api';
import { statusContext } from '../core/diagnostics';
import type { DownloadJob } from '../core/download/types';
import { emptyCandidate } from '../core/media/candidate';
import { classifyCandidate, unsupported } from '../core/media/classify';
import { findClicked, whyNotSaved, type Clicked } from '../core/media/clicked';
import type { DomSource, MediaRecord } from '../core/media/types';
import type { DownloadItemRequest } from '../core/messages';
import { pageAddress } from '../core/security/url';
import type { Settings } from '../core/settings/settings';
import { ext, lastErrorMessage, type Browser } from '../platform/browser';
import { problemSign, SIGNS, type BadgeUpdater } from './badge';
import { scanRefusal } from './injection';
import type { TabStore } from './tab-store';

/**
 * Quick Grab: saves what the user opened the browser's menu on.
 *
 * It takes the same way as a download from the popup: the page is scanned if
 * it has not been, so the file gets its name and quality from what the page
 * says, and the download goes through the same queue. The page itself is
 * never changed. The toolbar button says what became of it.
 */

/** How long a page may take to report what was clicked. */
const FOUND_WITHIN_MS = 2500;
/** No sign outlives this, whatever happens to the work it stands for. */
const WORKING_AT_MOST_MS = 60_000;
const DONE_FOR_MS = 2500;
const PROBLEM_FOR_MS = 10_000;

const ELEMENTS: Record<Clicked['kind'], DomSource> = {
  video: 'video',
  audio: 'audio',
  image: 'img',
  link: 'link',
};

type Note = Pick<GrabNote, 'tone' | 'message'>;
const problem = (message: string): Note => ({ tone: 'problem', message });

type Tab = Browser.tabs.Tab & { id: number };
/** A tab as it is now; null when it has been closed. */
async function tabWith(id: number): Promise<Tab | null> {
  const tab = await ext.tabs.get(id).catch(() => null);
  return tab && { ...tab, id };
}
const isSamePage = (then: Tab, now: Tab | null) =>
  now != null && pageAddress(now.url ?? '') === pageAddress(then.url ?? '');

export interface QuickGrabDependencies {
  store: TabStore;
  settings: () => Settings;
  badge: Pick<BadgeUpdater, 'show' | 'clear'>;
  now: () => number;
  scan: (tabId: number) => Promise<ScanResponse>;
  /** What the popup shows of a tab. */
  state: (tabId: number) => Promise<TabStateResponse>;
  /** Reads the manifest of a stream; the store holds the outcome afterwards. */
  read: (tabId: number, mediaId: string) => Promise<unknown>;
  start: (item: DownloadItemRequest) => Promise<DownloadStartResponse>;
  openPopup: (tabId: number) => Promise<boolean>;
}

export class QuickGrab {
  constructor(private readonly deps: QuickGrabDependencies) {}

  async save(tabId: number, clicked: Clicked): Promise<void> {
    const { badge, store, now, openPopup } = this.deps;
    const tab = await tabWith(tabId);
    if (!tab) return;
    badge.show(tabId, SIGNS.working, WORKING_AT_MOST_MS);
    let note: Note | null;
    try {
      note = await this.grab(tab, clicked);
    } catch (error) {
      note = problem(lastErrorMessage(error));
    }
    if (!note) {
      badge.show(tabId, SIGNS.done, DONE_FOR_MS);
      return;
    }
    const isOpen = isSamePage(tab, await tabWith(tabId));
    if (isOpen && this.knows(tab)) {
      store.setNote(tabId, { ...note, at: now() });
      badge.clear(tabId);
    } else if (note.tone === 'problem') {
      // Another page is open by now, or nothing is kept of this one: the popup says why by itself.
      badge.show(tabId, problemSign(note.message), PROBLEM_FOR_MS);
    } else badge.clear(tabId);
    if (isOpen) await openPopup(tabId);
  }

  /** A download has failed. If it came from the menu, nothing has told the user yet. */
  failed({ fromMenu, media, error }: DownloadJob): void {
    if (!fromMenu || media?.tabId == null || !media.mediaId) return;
    const { store, now } = this.deps;
    if (!store.get(media.tabId)?.records[media.mediaId]) return; // Another page is open by now.
    const name = media.title ? `“${media.title}”` : 'The file';
    const message = `${name} was not saved. ${error ?? 'The download failed.'}`;
    store.setNote(media.tabId, { ...problem(message), at: now() });
  }

  /** Whether the media in the store is that of the page which the tab shows. */
  private knows({ id, url }: Tab): boolean {
    const page = this.deps.store.get(id);
    return page != null && !page.left && (!url || pageAddress(page.pageUrl) === pageAddress(url));
  }

  /** Starts the download. Returns what the user has to know, if anything. */
  private async grab(tab: Tab, clicked: Clicked): Promise<Note | null> {
    const { id: tabId } = tab;
    const settings = this.deps.settings();
    const frame = clicked.frameUrl ? { ...tab, url: clicked.frameUrl } : tab;
    const refusal = scanRefusal(tab, settings) ?? scanRefusal(frame, settings);
    if (refusal) return problem(refusal.message);

    let record = (await this.find(tab, clicked)) ?? this.addByAddress(tabId, clicked);
    if (typeof record === 'string') return problem(record);
    if (record.capability === 'stream') {
      // The browser shows by itself how a file comes along. For a stream, the popup does.
      await this.deps.openPopup(tabId);
      record = await this.read(tab, clicked, record);
      if (record.stream?.state === 'failed' && record.stream.error) {
        return problem(record.stream.error);
      }
    }
    if (record.capability === 'none') {
      return problem(whyNotSaved(record, statusContext(await this.deps.state(tabId))));
    }
    const { alreadyQueued, errors } = await this.deps.start({
      tabId,
      mediaId: record.id,
      variantUrl: null,
      stream: null,
    });
    if (errors[0]) return problem(errors[0].message);
    if (alreadyQueued.length > 0) {
      return { tone: 'info', message: 'This is already in the download queue.' };
    }
    return null;
  }

  private lookUp(tab: Tab, clicked: Clicked): MediaRecord | null {
    return this.knows(tab) ? findClicked(this.deps.store.records(tab.id), clicked) : null;
  }

  /**
   * Reads the stream that was clicked. How long it is can show that the player
   * plays another one.
   */
  private async read(tab: Tab, clicked: Clicked, found: MediaRecord): Promise<MediaRecord> {
    const asked = new Set<string>();
    let record = found;
    while (record.stream && record.stream.state !== 'ready' && !asked.has(record.id)) {
      const { id } = record;
      asked.add(id);
      await this.deps.read(tab.id, id);
      record = this.lookUp(tab, clicked) ?? this.deps.store.find(tab.id, id) ?? record;
    }
    return record;
  }

  /** What was clicked, as the page's media lists it, or why the page cannot be read. */
  private async find(tab: Tab, clicked: Clicked): Promise<MediaRecord | string | null> {
    const lookUp = () => this.lookUp(tab, clicked);
    // A file may be known by its request before the page has said what it is called.
    const isFound = () => {
      const found = lookUp();
      return (
        found != null &&
        found.capability !== 'none' &&
        (found.domSources.length > 0 || found.shownBy != null)
      );
    };
    const obstacle = isFound() ? null : await this.scan(tab.id, isFound);
    return lookUp() ?? obstacle;
  }

  /** Scans a page until something turns up. Returns why that was not possible. */
  private scan(tabId: number, isFound: () => boolean): Promise<string | null> {
    return new Promise((resolve) => {
      const finish = (obstacle: string | null) => {
        clearTimeout(timer);
        unsubscribe();
        resolve(obstacle);
      };
      const timer = setTimeout(() => finish(null), FOUND_WITHIN_MS);
      const unsubscribe = this.deps.store.subscribe((changed) => {
        if (changed === tabId && isFound()) finish(null);
      });
      this.deps.scan(tabId).then(
        (response) => {
          if (!response.ok) finish(response.message);
        },
        (error: unknown) => finish(lastErrorMessage(error)),
      );
    });
  }

  /** Lists a file that the page's detector does not report, for example from a frame it may not read. */
  private addByAddress(tabId: number, { kind, url, frameUrl }: Clicked): MediaRecord | string {
    const { store } = this.deps;
    if (!url || url.startsWith('blob:')) {
      return kind === 'image'
        ? 'The page made this picture itself, so there is no file to download.'
        : 'MediaGrab could not find out what this player plays. Start playback, then open MediaGrab on this page.';
    }
    const found = classifyCandidate(
      { ...emptyCandidate(url, 'dom'), domSource: ELEMENTS[kind], frameUrl },
      { documentUrl: frameUrl ?? store.get(tabId)?.pageUrl ?? null },
    );
    if (found.kind !== 'media') {
      return found.kind === 'ignore' && found.reason === 'official-platform'
        ? unsupported('official-download').message
        : 'This address does not lead to a file or stream that MediaGrab can save.';
    }
    store.ingest(tabId, [found], 0);
    const record = store.records(tabId).find(({ key }) => key === found.key);
    return record ?? 'The page did not answer. Try again when it has finished loading.';
  }
}
