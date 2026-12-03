import type { ScanResponse } from '../core/api';
import type { Settings } from '../core/settings/settings';
import { ext, lastErrorMessage } from '../platform/browser';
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
  const script = {
    id: DETECTOR_SCRIPT_ID,
    js: [DETECTOR_FILE],
    matches: origins,
    ...(excludeMatches.length > 0 ? { excludeMatches } : {}),
    allFrames: true,
    // From the start of page load, so requests made before the page finishes are seen too.
    runAt: 'document_start' as const,
    persistAcrossSessions: true,
  };
  if (registered.length > 0) {
    // Re-register instead of updating so removed exclusions are cleared too.
    await ext.scripting.unregisterContentScripts({ ids: [DETECTOR_SCRIPT_ID] });
  }
  await ext.scripting.registerContentScripts([script]);
}

function markManualScan(): void {
  (globalThis as { __mediagrabManualScan?: number }).__mediagrabManualScan = Date.now();
}

/** Injects the detector into a tab now (all permitted frames, falling back to the top frame). */
export async function injectDetector(tabId: number): Promise<ScanResponse> {
  const inject = async (allFrames: boolean) => {
    await ext.scripting.executeScript({ target: { tabId, allFrames }, func: markManualScan });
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
