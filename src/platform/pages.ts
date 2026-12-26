import { ext } from './browser';

/** MediaGrab's own pages: its manager in a tab, and its popup. */

export type ManagerView = 'library' | 'downloads' | 'history' | 'inventory' | 'settings';

/** Shows a view of the manager: in the tab that has it open, or in a new one. */
export async function openManager(view: ManagerView): Promise<void> {
  const manager = ext.runtime.getURL('/manager.html');
  const url = `${manager}#${view}`;
  const pages = await ext.runtime.getContexts({ contextTypes: ['TAB'] }).catch(() => []);
  const open = pages.find(({ documentUrl }) => documentUrl?.split('#')[0] === manager);
  if (open) {
    try {
      await ext.tabs.update(open.tabId, { active: true, url });
      await ext.windows.update(open.windowId, { focused: true });
      return;
    } catch {
      // It was closed in the meantime.
    }
  }
  await ext.tabs.create({ url });
}

/**
 * Opens the popup over a tab, as a click on the toolbar button does. False
 * when the user has gone to another tab or window, or when the browser does
 * not let extensions do this (Chrome does from version 127 on).
 */
export async function openPopup(tabId: number): Promise<boolean> {
  try {
    const { active, windowId } = await ext.tabs.get(tabId);
    if (!active) return false;
    await ext.action.openPopup({ windowId });
    return true;
  } catch {
    return false;
  }
}
