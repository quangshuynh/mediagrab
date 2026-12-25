import { savableExtensions } from '../core/media/formats';
import type { Clicked } from '../core/media/clicked';
import { ext, type Browser } from '../platform/browser';
import { sessionGet, sessionSet } from '../platform/storage';

/**
 * MediaGrab's items in the browser's own menu: one for videos, sounds and
 * pictures, one for links whose address says that they lead to a media file.
 * Where both apply (a picture that is a link), the browser puts them in a
 * submenu.
 */

const MEDIA_ITEM = 'save-media';
const LINK_ITEM = 'save-link';
const MADE_KEY = 'menu:made';

/** The browser compares addresses letter by letter, and with what follows a question mark. */
const filePatterns = (): string[] =>
  savableExtensions().flatMap((extension) =>
    [extension, extension.toUpperCase()].flatMap((name) => [
      `*://*/*.${name}`,
      `*://*/*.${name}?*`,
    ]),
  );

function items(): Browser.contextMenus.CreateProperties[] {
  const documentUrlPatterns = ['http://*/*', 'https://*/*'];
  return [
    {
      id: MEDIA_ITEM,
      title: 'Save with MediaGrab',
      contexts: ['video', 'audio', 'image'],
      documentUrlPatterns,
    },
    {
      id: LINK_ITEM,
      title: 'Save link with MediaGrab',
      contexts: ['link'],
      documentUrlPatterns,
      targetUrlPatterns: filePatterns(),
    },
  ];
}

/** Callbacks, because older browsers do not answer these calls with a promise. */
function settled(call: (done: () => void) => unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    call(() => {
      const { lastError } = ext.runtime;
      if (lastError) reject(new Error(lastError.message));
      else resolve();
    });
  });
}

/** Makes the items anew, or takes them away when the user does not want them. */
export async function syncMenu(shown: boolean): Promise<void> {
  await settled((done) => ext.contextMenus.removeAll(done));
  if (!shown) return;
  for (const item of items()) await settled((done) => ext.contextMenus.create(item, done));
}

/**
 * Makes the items once in each session, and when the user changes the setting.
 * The browser keeps them for longer, but it does not tell of every new version:
 * users who load MediaGrab from a folder may replace its files and start the
 * browser again. What has been made is remembered, as the worker may have been
 * stopped when the setting changes.
 */
export async function updateMenu(shown: boolean): Promise<void> {
  if ((await sessionGet(MADE_KEY)) === shown) return;
  await syncMenu(shown);
  await sessionSet(MADE_KEY, shown);
}

/** What the menu was opened on; null when it was not one of MediaGrab's items. */
export function clickedOn(info: Browser.contextMenus.OnClickData): Clicked | null {
  const frameUrl = info.frameUrl ?? null;
  if (info.menuItemId === LINK_ITEM) return { kind: 'link', url: info.linkUrl ?? null, frameUrl };
  if (info.menuItemId !== MEDIA_ITEM) return null;
  const { mediaType: kind } = info;
  if (kind !== 'video' && kind !== 'audio' && kind !== 'image') return null;
  // An element that plays without an address has an empty one here.
  return { kind, url: info.srcUrl || null, frameUrl };
}
