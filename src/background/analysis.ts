import { isExpired } from '../core/media/expiry';
import { originOf } from '../core/media/status';
import type { MediaRecord, StreamFailure } from '../core/media/types';
import type { AnalyzeResult } from '../core/offscreen-protocol';
import { applyStreamAnalysis, applyStreamFailure } from '../core/streaming/apply';
import { couldNotRead, failureOf, needsAccess } from '../core/streaming/failure';
import { lastErrorMessage } from '../platform/browser';
import type { StreamCoordinator } from './streams';
import type { TabStore } from './tab-store';

const MAX_PARALLEL = 4;
/** After this many refusals by one server, the rest of its streams on the page wait for the user. */
const MAX_REFUSALS = 2;

export interface AnalyzerDependencies {
  store: TabStore;
  streams: Pick<StreamCoordinator, 'analyze'>;
  /** Whether MediaGrab may read this address. */
  hasAccess: (url: string) => Promise<boolean>;
  online: () => boolean;
  now: () => number;
}

/**
 * Reads the manifests of listed streams, and says why one could not be read.
 * Requests are made once: what is known is not asked for again, and a server
 * that refuses is left alone unless the user asks for a stream themselves.
 */
export class StreamAnalyzer {
  private readonly running = new Map<string, Promise<MediaRecord | null>>();
  private readonly waiting: Array<() => void> = [];
  private slots = MAX_PARALLEL;

  constructor(private readonly deps: AnalyzerDependencies) {}

  /**
   * Resolves with the stream's record once its manifest is read, or null when
   * it is no longer listed. `automatic` requests are those nobody asked for in
   * particular: they are made only for streams that nothing is known about yet.
   */
  analyze(
    tabId: number,
    mediaId: string,
    { automatic = false }: { automatic?: boolean } = {},
  ): Promise<MediaRecord | null> {
    const running = this.running.get(mediaId);
    if (running) return running;
    const record = this.deps.store.find(tabId, mediaId);
    if (!record?.stream) return Promise.resolve(null);
    if (automatic) {
      if (record.stream.state !== 'pending' || record.stream.deferred) {
        return Promise.resolve(record);
      }
      const { now } = this.deps;
      if (isExpired(record.url, now())) {
        return Promise.resolve(
          this.fail(record, {
            reason: 'expired',
            status: null,
            origin: originOf(record.url),
            access: true,
            at: now(),
          }),
        );
      }
      if (this.isRefusing(record)) {
        return Promise.resolve(this.patch(record, { deferred: true }));
      }
    }
    const work = this.run(record, automatic).finally(() => this.running.delete(mediaId));
    this.running.set(mediaId, work);
    return work;
  }

  /** The user asked for a scan: what could not be read may be asked for again, within the limits. */
  recheck(tabId: number): void {
    for (const record of this.deps.store.records(tabId)) {
      if (couldNotRead(record.stream)) this.reset(record);
    }
  }

  /** Streams that waited for access to their server are to be checked again. */
  async accessChanged(): Promise<void> {
    const records = this.deps.store.allRecords();
    const serverOf = ({ tabId, url }: MediaRecord) => `${tabId} ${originOf(url)}`;
    const opened = new Set<string>();
    for (const record of records) {
      const origin = record.stream?.failure?.origin;
      if (!origin || !needsAccess(record.stream) || !(await this.deps.hasAccess(origin))) continue;
      this.reset(record);
      opened.add(serverOf(record));
    }
    // Others of the same servers were not asked for because these were refused.
    for (const record of records) {
      if (record.stream?.deferred && opened.has(serverOf(record))) this.reset(record);
    }
  }

  private async run(record: MediaRecord, automatic: boolean): Promise<MediaRecord | null> {
    const { store, streams } = this.deps;
    const { url, stream } = record;
    if (!stream) return null;
    this.patch(record, { state: 'analyzing', error: null, failure: null, deferred: false });
    await this.slot();
    if (automatic && this.isRefusing(record)) {
      // The server refused others while this one was waiting.
      this.release();
      return this.patch(record, { state: 'pending', deferred: true });
    }
    let result: AnalyzeResult;
    try {
      result = await streams.analyze(url, stream.protocol);
    } catch (error) {
      console.warn('MediaGrab: could not read a stream', error);
      result = { ok: false, error: lastErrorMessage(error), code: 'internal' };
    } finally {
      this.release();
    }
    if (result.ok) {
      const { analysis } = result;
      return store.updateRecord(record.tabId, record.id, (current) =>
        applyStreamAnalysis(current, analysis),
      );
    }
    const failure = failureOf(result, {
      access: await this.deps.hasAccess(result.request?.url ?? url),
      online: this.deps.online(),
      now: this.deps.now(),
    });
    const current = store.find(record.tabId, record.id);
    if (failure.reason === 'expired' && current && current.url !== url) {
      // The page got a new address while the old one was asked.
      return this.patch(current, { state: 'pending' });
    }
    return this.fail(record, failure, result.error);
  }

  /** This server has refused other streams of the page. */
  private isRefusing(record: MediaRecord): boolean {
    const server = originOf(record.url);
    const refusals = this.deps.store
      .records(record.tabId)
      .filter(
        (other) => other.stream?.failure?.reason === 'refused' && originOf(other.url) === server,
      );
    return refusals.length >= MAX_REFUSALS;
  }

  private fail(record: MediaRecord, failure: StreamFailure, error = ''): MediaRecord | null {
    const { store } = this.deps;
    const earlier = !store.records(record.tabId).some(({ id }) => id === record.id);
    return store.updateRecord(record.tabId, record.id, (current) =>
      applyStreamFailure(current, failure, error, earlier),
    );
  }

  private reset(record: MediaRecord): void {
    this.patch(record, { state: 'pending', error: null, failure: null, deferred: false });
  }

  private patch(
    record: MediaRecord,
    change: Partial<NonNullable<MediaRecord['stream']>>,
  ): MediaRecord | null {
    return this.deps.store.updateRecord(record.tabId, record.id, (current) =>
      current.stream ? { ...current, stream: { ...current.stream, ...change } } : current,
    );
  }

  private async slot(): Promise<void> {
    if (this.slots > 0) this.slots -= 1;
    else await new Promise<void>((free) => this.waiting.push(free));
  }

  private release(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.slots += 1;
  }
}
