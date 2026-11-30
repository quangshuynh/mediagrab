/**
 * Advertising and ad-measurement hosts. Media served from these hosts is
 * flagged as a likely advertisement and hidden by default. The list is short
 * and deterministic on purpose: MediaGrab is not an ad blocker, it only keeps
 * ads from crowding out the media the user came for.
 */
const AD_HOSTS = [
  '2mdn.net',
  '3lift.com',
  'adcolony.com',
  'adform.net',
  'adnxs.com',
  'adsafeprotected.com',
  'adservice.google.com',
  'adsrvr.org',
  'advertising.com',
  'amazon-adsystem.com',
  'casalemedia.com',
  'criteo.com',
  'criteo.net',
  'doubleclick.net',
  'doubleverify.com',
  'flashtalking.com',
  'googleadservices.com',
  'googlesyndication.com',
  'googletagservices.com',
  'imasdk.googleapis.com',
  'innovid.com',
  'media.net',
  'mgid.com',
  'moatads.com',
  'openx.net',
  'outbrain.com',
  'pubmatic.com',
  'revcontent.com',
  'rubiconproject.com',
  'serving-sys.com',
  'sharethrough.com',
  'smartadserver.com',
  'springserve.com',
  'spotxchange.com',
  'taboola.com',
  'teads.tv',
  'triplelift.com',
  'yieldmo.com',
  'zedo.com',
];

export function isAdHost(url: string | null | undefined): boolean {
  if (!url) return false;
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return AD_HOSTS.some((adHost) => host === adHost || host.endsWith(`.${adHost}`));
}
