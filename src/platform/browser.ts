import { browser, type Browser } from 'wxt/browser';

/**
 * Browser abstraction entry point. Feature code imports `ext` and the helpers
 * below instead of touching browser-specific globals, so differences between
 * Chromium browsers (and Firefox later) stay in this directory.
 */

export const ext = browser;
export type { Browser };

/** `chrome-extension://<id>/` (or the equivalent origin in other browsers). */
export function extensionOrigin(): string {
  return new URL(ext.runtime.getURL('/popup.html')).origin + '/';
}

export function extensionUrl(path: string): string {
  return new URL(path, extensionOrigin()).href;
}

export type BrowserFamily =
  'chrome' | 'edge' | 'brave' | 'opera' | 'vivaldi' | 'chromium' | 'firefox';

interface NavigatorWithBrands {
  userAgentData?: { brands?: Array<{ brand: string }> };
  brave?: { isBrave?: () => Promise<boolean> };
}

export async function detectBrowserFamily(): Promise<BrowserFamily> {
  const nav = navigator as Navigator & NavigatorWithBrands;
  if (typeof nav.brave?.isBrave === 'function') {
    try {
      if (await nav.brave.isBrave()) return 'brave';
    } catch {
      // Fall through to brand detection.
    }
  }
  const brands = (nav.userAgentData?.brands ?? []).map((entry) => entry.brand.toLowerCase());
  if (brands.some((brand) => brand.includes('edge'))) return 'edge';
  if (brands.some((brand) => brand.includes('opera'))) return 'opera';
  if (brands.some((brand) => brand.includes('vivaldi'))) return 'vivaldi';
  if (brands.some((brand) => brand === 'google chrome')) return 'chrome';
  if (/firefox\//i.test(navigator.userAgent)) return 'firefox';
  return 'chromium';
}

export function supportsOffscreenDocuments(): boolean {
  return (
    typeof (ext as unknown as { offscreen?: { createDocument?: unknown } }).offscreen
      ?.createDocument === 'function'
  );
}

export function lastErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === 'string' ? error : 'Unknown error';
}
