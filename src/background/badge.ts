import { groupAssets, membersOf } from '../core/media/assets';
import { filterAssets, filterOptionsFromSettings } from '../core/media/filter';
import { isDownloadable } from '../core/media/status';
import type { Settings } from '../core/settings/settings';
import { ext } from '../platform/browser';
import type { TabStore } from './tab-store';

const BADGE_COLOR = '#2459d6';

/** Shows the number of downloadable entries on the toolbar icon, per tab. */
export class BadgeUpdater {
  private readonly timers = new Map<number, ReturnType<typeof setTimeout>>();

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

  private async update(tabId: number): Promise<void> {
    const { assets } = filterAssets(
      groupAssets(this.store.records(tabId)),
      filterOptionsFromSettings(this.settings()),
    );
    const count = assets.filter((asset) => membersOf(asset).some(isDownloadable)).length;
    try {
      await ext.action.setBadgeText({
        tabId,
        text: count === 0 ? '' : count > 99 ? '99+' : String(count),
      });
      if (count > 0) await ext.action.setBadgeBackgroundColor({ tabId, color: BADGE_COLOR });
    } catch {
      // The tab was closed in the meantime.
    }
  }
}
