import { UI_PORT_NAME, type BackgroundPushMessage } from '../core/api';
import { isExtensionPageSender } from '../core/messages';
import type { Settings } from '../core/settings/settings';
import { z } from '../core/zod';
import type { Browser } from '../platform/browser';
import type { DownloadManager } from './downloads';
import { buildLibrary, buildTabState } from './requests';
import type { TabStore } from './tab-store';

const SubscribeSchema = z.object({
  type: z.literal('subscribe'),
  tabId: z.number().int().nonnegative().nullable(),
  downloads: z.boolean(),
  library: z.boolean(),
});

interface Subscription {
  tabId: number | null;
  downloads: boolean;
  library: boolean;
  release: (() => void) | null;
}

export interface PortHubDependencies {
  store: TabStore;
  downloads: DownloadManager;
  settings: () => Settings;
  /** Resolves when the worker has restored its state and can answer. */
  ready: Promise<unknown>;
  extensionId: string;
  extensionOrigin: string;
}

/** Live updates for MediaGrab's pages, throttled so busy pages stay cheap. */
export class PortHub {
  private readonly ports = new Map<Browser.runtime.Port, Subscription>();
  private readonly tabTimers = new Map<number, ReturnType<typeof setTimeout>>();
  private downloadsTimer: ReturnType<typeof setTimeout> | null = null;
  private libraryTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly deps: PortHubDependencies) {}

  /**
   * Accepts a page's connection. Must run in the same turn as the browser's
   * event: a page subscribes right after connecting, and a message that arrives
   * before its listener exists is lost. It is answered once the worker is ready.
   */
  connect(port: Browser.runtime.Port): void {
    if (
      port.name !== UI_PORT_NAME ||
      !isExtensionPageSender(port.sender ?? {}, this.deps.extensionId, this.deps.extensionOrigin)
    ) {
      port.disconnect();
      return;
    }
    const subscription: Subscription = {
      tabId: null,
      downloads: false,
      library: false,
      release: null,
    };
    this.ports.set(port, subscription);
    port.onMessage.addListener((message: unknown) => {
      const parsed = SubscribeSchema.safeParse(message);
      if (!parsed.success) return;
      subscription.tabId = parsed.data.tabId;
      subscription.downloads = parsed.data.downloads;
      subscription.library = parsed.data.library;
      this.deps.ready
        .then(() => this.pushInitial(port, subscription))
        .catch((error: unknown) => console.warn('MediaGrab: could not update a page', error));
    });
    port.onDisconnect.addListener(() => {
      subscription.release?.();
      this.ports.delete(port);
    });
  }

  tabChanged(tabId: number): void {
    if (!this.tabTimers.has(tabId)) {
      this.tabTimers.set(
        tabId,
        setTimeout(() => {
          this.tabTimers.delete(tabId);
          void this.pushTab(tabId);
        }, 120),
      );
    }
    this.libraryChanged();
  }

  allTabsChanged(): void {
    for (const subscription of this.ports.values()) {
      if (subscription.tabId != null) this.tabChanged(subscription.tabId);
    }
    this.libraryChanged();
  }

  downloadsChanged(): void {
    if (this.downloadsTimer) return;
    this.downloadsTimer = setTimeout(() => {
      this.downloadsTimer = null;
      const message: BackgroundPushMessage = {
        type: 'downloads',
        jobs: this.deps.downloads.list(),
      };
      for (const [port, subscription] of this.ports) {
        if (subscription.downloads) this.post(port, message);
      }
    }, 200);
  }

  private libraryChanged(): void {
    if (this.libraryTimer || ![...this.ports.values()].some((s) => s.library)) return;
    this.libraryTimer = setTimeout(() => {
      this.libraryTimer = null;
      const message: BackgroundPushMessage = {
        type: 'library',
        records: buildLibrary(this.deps.store),
      };
      for (const [port, subscription] of this.ports) {
        if (subscription.library) this.post(port, message);
      }
    }, 400);
  }

  private async pushTab(tabId: number): Promise<void> {
    const targets = [...this.ports].filter(([, subscription]) => subscription.tabId === tabId);
    if (targets.length === 0) return;
    const state = await buildTabState(tabId, this.deps.store, this.deps.settings());
    for (const [port] of targets) this.post(port, { type: 'tab-state', state });
  }

  private async pushInitial(port: Browser.runtime.Port, subscription: Subscription): Promise<void> {
    if (!this.ports.has(port)) return; // Closed in the meantime.
    if (subscription.downloads && !subscription.release) {
      subscription.release = this.deps.downloads.watch();
    }
    if (subscription.tabId != null) {
      const state = await buildTabState(subscription.tabId, this.deps.store, this.deps.settings());
      this.post(port, { type: 'tab-state', state });
    }
    if (subscription.downloads) {
      this.post(port, { type: 'downloads', jobs: this.deps.downloads.list() });
    }
    if (subscription.library) {
      this.post(port, { type: 'library', records: buildLibrary(this.deps.store) });
    }
  }

  private post(port: Browser.runtime.Port, message: BackgroundPushMessage): void {
    try {
      port.postMessage(message);
    } catch {
      this.ports.get(port)?.release?.();
      this.ports.delete(port);
    }
  }
}
