import type { ScanResponse } from '../core/api';
import { isRestrictedPageUrl } from '../core/security/url';
import { isSiteExcluded, type Settings } from '../core/settings/settings';
import { oneAtATime } from '../core/util/serial';
import { ext, lastErrorMessage, type Browser } from '../platform/browser';
import { grantedOrigins } from '../platform/permissions';

/**
 * Content script registration.
 *
 * MediaGrab declares no static content scripts. The detector is registered
 * dynamically only for origins the user granted, and injected on demand into
 * the active tab when the popup opens (activeTab).
 */

const DETECTOR_SCRIPT_ID = 'mediagrab-detector';
const DETECTOR_FILE = 'detector.js';
const IP_OR_LOCAL = /^(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:.]+\]|localhost)$/i;

function exclusionPatterns(blocklist: string[]): string[] {
  return blocklist.flatMap((domain) =>
    IP_OR_LOCAL.test(domain) ? [`*://${domain}/*`] : [`*://${domain}/*`, `*://*.${domain}/*`],
  );
}

type DetectorScript = Browser.scripting.RegisteredContentScript;

const path = (file: string) => file.replace(/^\//, '');

function sameSet(a: readonly string[] = [], b: readonly string[] = []): boolean {
  return a.length === b.length && a.every((value) => b.includes(value));
}

/** The browser already runs the detector exactly as wanted. */
function isCurrent(registered: DetectorScript, wanted: DetectorScript): boolean {
  return (
    sameSet(registered.js?.map(path), wanted.js?.map(path)) &&
    sameSet(registered.matches, wanted.matches) &&
    sameSet(registered.excludeMatches, wanted.excludeMatches) &&
    registered.allFrames === wanted.allFrames &&
    registered.runAt === wanted.runAt &&
    registered.persistAcrossSessions === wanted.persistAcrossSessions
  );
}

/**
 * Registers the detector for the granted sites, or removes it. Runs whenever
 * the service worker starts, so an up-to-date registration is left in place:
 * replacing it would leave a moment in which loading pages and frames are not
 * scanned, and the worker is usually woken by exactly such a page.
 */
export async function syncDetectorRegistration(settings: Settings): Promise<void> {
  const origins = (await grantedOrigins()).filter((origin) => /^(\*|https?):\/\//.test(origin));
  const registered = await ext.scripting.getRegisteredContentScripts({ ids: [DETECTOR_SCRIPT_ID] });
  if (!settings.detection.autoDetect || origins.length === 0) {
    if (registered.length > 0) {
      await ext.scripting.unregisterContentScripts({ ids: [DETECTOR_SCRIPT_ID] });
    }
    return;
  }
  const excludeMatches = exclusionPatterns(settings.detection.blocklist);
  const script: DetectorScript = {
    id: DETECTOR_SCRIPT_ID,
    js: [DETECTOR_FILE],
    matches: origins,
    ...(excludeMatches.length > 0 ? { excludeMatches } : {}),
    allFrames: true,
    // From the start of page load, so requests made before the page finishes are seen too.
    runAt: 'document_start',
    persistAcrossSessions: true,
  };
  const current = registered[0];
  if (registered.length === 1 && current && isCurrent(current, script)) return;
  if (registered.length > 0) {
    // Re-register instead of updating so removed exclusions are cleared too.
    await ext.scripting.unregisterContentScripts({ ids: [DETECTOR_SCRIPT_ID] });
  }
  await ext.scripting.registerContentScripts([script]);
}

/**
 * Keeps the registration in step with the settings and the sites the user
 * allowed. Changes are applied one at a time, each with the settings of that
 * moment: two at once would trip over each other, as an existing registration
 * is removed before the new one is made.
 */
export class DetectorRegistration {
  readonly sync: () => Promise<void>;

  constructor(settings: () => Settings) {
    this.sync = oneAtATime(() => syncDetectorRegistration(settings()));
  }
}

/** Why MediaGrab must not look at what a tab shows, even when the user asks for it. */
export function scanRefusal(
  { url, incognito }: Pick<Browser.tabs.Tab, 'url' | 'incognito'>,
  settings: Settings,
): Extract<ScanResponse, { ok: false }> | null {
  if (url && isRestrictedPageUrl(url)) {
    return {
      ok: false,
      reason: 'restricted',
      message: 'Browser pages, extension stores and local files cannot be scanned.',
    };
  }
  if (url && isSiteExcluded(url, settings)) {
    return { ok: false, reason: 'excluded', message: 'This site is excluded in your settings.' };
  }
  if (incognito && !settings.privacy.allowIncognito) {
    return {
      ok: false,
      reason: 'incognito',
      message: 'MediaGrab is turned off in private windows. You can change this in Settings.',
    };
  }
  return null;
}

/** The documents a tab holds, as far as MediaGrab may read them. */
export interface TabDocuments {
  /** The page itself; null when only frames in it can be read. */
  top: string | null;
  all: string[];
}

function markManualScan(): void {
  (globalThis as { __mediagrabManualScan?: number }).__mediagrabManualScan = Date.now();
}

/**
 * Injects the detector into a tab now (all permitted frames, falling back to
 * the top frame). `onDocuments` learns which documents those are before their
 * detectors start.
 */
export async function injectDetector(
  tabId: number,
  onDocuments: (documents: TabDocuments) => void,
): Promise<ScanResponse> {
  const inject = async (allFrames: boolean) => {
    const marked = await ext.scripting.executeScript({
      target: { tabId, allFrames },
      func: markManualScan,
    });
    onDocuments({
      top: marked.find((frame) => frame.frameId === 0)?.documentId ?? null,
      all: marked.map((frame) => frame.documentId),
    });
    await ext.scripting.executeScript({
      target: { tabId, allFrames },
      files: [`/${DETECTOR_FILE}`],
    });
  };
  try {
    await inject(true);
    return { ok: true };
  } catch {
    try {
      await inject(false);
      return { ok: true };
    } catch (error) {
      const message = lastErrorMessage(error);
      if (/cannot access|permission|host|cannot be scripted/i.test(message)) {
        return {
          ok: false,
          reason: 'no-access',
          message:
            'MediaGrab does not have access to this page. Open the popup on the page or allow access to the site.',
        };
      }
      return { ok: false, reason: 'error', message };
    }
  }
}
