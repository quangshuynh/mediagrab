import { groupAssets, membersOf } from '../core/media/assets';
import { filterAssets, filterOptionsFromSettings } from '../core/media/filter';
import { isDownloadable } from '../core/media/status';
import type { Settings } from '../core/settings/settings';
import { ext } from '../platform/browser';
import type { TabStore } from './tab-store';

const COUNT_COLOR = '#2459d6';
const NAME = 'MediaGrab';

/** What the toolbar button shows for a moment in place of the number. */
export interface Sign {
  text: string;
  color: string;
  /** Said when the pointer rests on the button. */
  title: string;
}

export const SIGNS = {
  working: { text: '…', color: COUNT_COLOR, title: `${NAME}: preparing the download` },
  done: { text: '✓', color: '#147a50', title: `${NAME}: added to the downloads` },
} satisfies Record<string, Sign>;

export const problemSign = (message: string): Sign => ({
  text: '!',
  color: '#c0362c',
  title: `${NAME}: ${message}`,
});

/**
 * Shows the number of downloadable entries on the toolbar icon, per tab, and
 * now and then a sign instead of it: what becomes of something saved from the
 * browser's menu, or a note that waits to be read.
 */
export class BadgeUpdater {
  private readonly timers = new Map<number, ReturnType<typeof setTimeout>>();
  private readonly signs = new Map<number, Sign>();

  constructor(
    private readonly store: TabStore,
    private readonly settings: () => Settings,
  ) {}

  schedule(tabId: number): void {
    if (this.timers.has(tabId)) return;
    this.timers.set(
      tabId,
      setTimeout(() => {
        this.timers.delete(tabId);
        void this.update(tabId);
      }, 300),
    );
  }

  /** Shows a sign at once, until another takes its place or its time is over. */
  show(tabId: number, sign: Sign, forMs: number): void {
    this.signs.set(tabId, sign);
    void this.update(tabId);
    setTimeout(() => {
      if (this.signs.get(tabId) === sign) this.clear(tabId);
    }, forMs);
  }

  /** Back to the note that waits, or the number. */
  clear(tabId: number): void {
    this.signs.delete(tabId);
    void this.update(tabId);
  }

  private count(tabId: number): number {
    const { assets } = filterAssets(
      groupAssets(this.store.records(tabId)),
      filterOptionsFromSettings(this.settings()),
    );
    return assets.filter((asset) => membersOf(asset).some(isDownloadable)).length;
  }

  private async update(tabId: number): Promise<void> {
    const note = this.store.get(tabId)?.note;
    const sign =
      this.signs.get(tabId) ?? (note?.tone === 'problem' ? problemSign(note.message) : null);
    const count = sign ? 0 : this.count(tabId);
    const text = sign?.text ?? (count === 0 ? '' : count > 99 ? '99+' : String(count));
    try {
      await ext.action.setBadgeText({ tabId, text });
      await ext.action.setTitle({ tabId, title: sign?.title ?? NAME });
      if (text) {
        await ext.action.setBadgeBackgroundColor({ tabId, color: sign?.color ?? COUNT_COLOR });
      }
    } catch {
      // The tab was closed in the meantime.
    }
  }
}
