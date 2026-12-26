/**
 * Video provider recognition.
 *
 * MediaGrab recognises well-known video platforms from the public addresses a
 * page uses to embed or show them (an iframe's `src`, the page URL, the host a
 * manifest is loaded from). Recognition never contacts the provider and never
 * reads a player's private API: it only names the provider, the video id that
 * is already part of the address, and the provider's own download policy, so
 * the interface can explain what is possible.
 */

export const PROVIDER_IDS = [
  'youtube',
  'vimeo',
  'loom',
  'wistia',
  'skool',
  'mux',
  'dailymotion',
  'jwplayer',
  'brightcove',
  'vidyard',
  'bunny',
  'cloudflare',
  'google-drive',
  'streamable',
  'facebook',
  'tiktok',
  'twitch',
] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

/**
 * How a provider handles downloads:
 * - `official`: the provider does not allow downloading files from its player;
 *   only its own tools (for example YouTube Studio for your own uploads) can.
 * - `owner`: the video's owner decides; when allowed, the provider's page
 *   offers its own download button.
 * - `stream`: the player streams plain HLS/DASH or files that MediaGrab can
 *   save when they are unencrypted and visible to it.
 */
export type ProviderPolicy = 'official' | 'owner' | 'stream';

export interface ProviderInfo {
  id: ProviderId;
  name: string;
  policy: ProviderPolicy;
  /** The video id as it appears in the address, when it does. */
  videoId: string | null;
  /** The provider's public page for the video (never a media file URL). */
  watchUrl: string | null;
}

interface ProviderMeta {
  name: string;
  policy: ProviderPolicy;
}

export const PROVIDERS: Record<ProviderId, ProviderMeta> = {
  youtube: { name: 'YouTube', policy: 'official' },
  vimeo: { name: 'Vimeo', policy: 'owner' },
  loom: { name: 'Loom', policy: 'owner' },
  wistia: { name: 'Wistia', policy: 'owner' },
  skool: { name: 'Skool', policy: 'stream' },
  mux: { name: 'Mux', policy: 'stream' },
  dailymotion: { name: 'Dailymotion', policy: 'official' },
  jwplayer: { name: 'JW Player', policy: 'stream' },
  brightcove: { name: 'Brightcove', policy: 'stream' },
  vidyard: { name: 'Vidyard', policy: 'owner' },
  bunny: { name: 'Bunny Stream', policy: 'stream' },
  cloudflare: { name: 'Cloudflare Stream', policy: 'stream' },
  'google-drive': { name: 'Google Drive', policy: 'owner' },
  streamable: { name: 'Streamable', policy: 'owner' },
  facebook: { name: 'Facebook', policy: 'official' },
  tiktok: { name: 'TikTok', policy: 'official' },
  twitch: { name: 'Twitch', policy: 'official' },
};

export function providerName(id: ProviderId): string {
  return PROVIDERS[id].name;
}

export function isProviderId(value: unknown): value is ProviderId {
  return typeof value === 'string' && (PROVIDER_IDS as readonly string[]).includes(value);
}

function info(id: ProviderId, videoId: string | null, watchUrl: string | null): ProviderInfo {
  return { id, ...PROVIDERS[id], videoId, watchUrl };
}

function parse(url: string): URL | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed : null;
  } catch {
    return null;
  }
}

function hostIs(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

function youtube(url: URL): ProviderInfo | null {
  const host = url.hostname.toLowerCase();
  const segments = url.pathname.split('/').filter(Boolean);
  let id: string | null = null;
  if (host === 'youtu.be') {
    id = segments[0] ?? null;
  } else if (hostIs(host, 'youtube.com') || hostIs(host, 'youtube-nocookie.com')) {
    const [first, second] = segments;
    if (first === 'watch') id = url.searchParams.get('v');
    else if (first === 'embed' || first === 'shorts' || first === 'live' || first === 'v') {
      // "videoseries" embeds a playlist and happens to be 11 characters long.
      id = second === 'videoseries' ? null : (second ?? null);
    }
    // Channel, playlist and other YouTube pages are still YouTube, without a video id.
  } else {
    return null;
  }
  const videoId = id && YOUTUBE_ID.test(id) ? id : null;
  return info('youtube', videoId, videoId ? `https://www.youtube.com/watch?v=${videoId}` : null);
}

function vimeo(url: URL): ProviderInfo | null {
  const host = url.hostname.toLowerCase();
  if (!hostIs(host, 'vimeo.com')) return null;
  const segments = url.pathname.split('/').filter(Boolean);
  let id: string | null = null;
  // Page addresses (vimeo.com/<id>/<hash>) carry the privacy hash of unlisted
  // videos in the path; player addresses (player.vimeo.com/video/<id>) only in `h`.
  let pathHash: string | null = null;
  if (host === 'player.vimeo.com') {
    if (segments[0] === 'video') id = segments[1] ?? null;
  } else if (/^\d+$/.test(segments[0] ?? '')) {
    id = segments[0] ?? null;
    pathHash = segments[1] ?? null;
  }
  const videoId = id && /^\d{1,12}$/.test(id) ? id : null;
  // Unlisted videos need their privacy hash in the page address.
  const hash = url.searchParams.get('h') ?? (videoId ? pathHash : null);
  const safeHash = hash && /^[0-9a-f]{6,20}$/i.test(hash) ? hash : null;
  return info(
    'vimeo',
    videoId,
    videoId ? `https://vimeo.com/${videoId}${safeHash ? `/${safeHash}` : ''}` : null,
  );
}

function loom(url: URL): ProviderInfo | null {
  if (!hostIs(url.hostname.toLowerCase(), 'loom.com')) return null;
  const segments = url.pathname.split('/').filter(Boolean);
  const id =
    (segments[0] === 'embed' || segments[0] === 'share') &&
    /^[0-9a-f]{32}$/i.test(segments[1] ?? '')
      ? (segments[1] ?? null)
      : null;
  return info('loom', id, id ? `https://www.loom.com/share/${id}` : null);
}

const WISTIA_ID = /^[a-z0-9]{10}$/i;

function wistia(url: URL): ProviderInfo | null {
  const host = url.hostname.toLowerCase();
  if (!hostIs(host, 'wistia.net') && !hostIs(host, 'wistia.com') && !hostIs(host, 'wi.st')) {
    return null;
  }
  const segments = url.pathname.split('/').filter(Boolean);
  const index = segments.findIndex((segment) => segment === 'iframe' || segment === 'medias');
  const candidate = index >= 0 ? (segments[index + 1] ?? '').replace(/\.(jsonp?|m3u8)$/, '') : '';
  return info('wistia', WISTIA_ID.test(candidate) ? candidate : null, null);
}

function mux(url: URL): ProviderInfo | null {
  const host = url.hostname.toLowerCase();
  if (!hostIs(host, 'mux.com')) return null;
  const segments = url.pathname.split('/').filter(Boolean);
  const id = host === 'player.mux.com' || host === 'stream.mux.com' ? (segments[0] ?? '') : '';
  const playbackId = id.replace(/\.m3u8$/, '');
  return info('mux', /^[A-Za-z0-9]{10,80}$/.test(playbackId) ? playbackId : null, null);
}

function skool(url: URL): ProviderInfo | null {
  return hostIs(url.hostname.toLowerCase(), 'skool.com') ? info('skool', null, null) : null;
}

/** Part of an address, if it looks like what it should be. */
function matching(value: string | null | undefined, pattern: RegExp): string | null {
  return value && pattern.test(value) ? value : null;
}

function dailymotion(url: URL): ProviderInfo | null {
  const host = url.hostname.toLowerCase();
  if (!hostIs(host, 'dailymotion.com') && host !== 'dai.ly') return null;
  const segments = url.pathname.split('/').filter(Boolean);
  const inPath = host === 'dai.ly' ? 0 : segments.indexOf('video') + 1 || segments.length;
  const id = matching(url.searchParams.get('video') ?? segments[inPath], /^[a-z0-9]{5,24}$/i);
  return info('dailymotion', id, id && `https://www.dailymotion.com/video/${id}`);
}

function twitch(url: URL): ProviderInfo | null {
  const host = url.hostname.toLowerCase();
  if (host === 'clips.twitch.tv') {
    const slug = url.searchParams.get('clip') ?? url.pathname.split('/')[1];
    const clip = slug === 'embed' ? null : matching(slug, /^[\w-]{4,120}$/);
    // Not a video id: with one, the title of the player ("Clip - Twitch") would name the video.
    return info('twitch', null, clip && `https://clips.twitch.tv/${clip}`);
  }
  if (host !== 'player.twitch.tv') return null;
  const id = matching(url.searchParams.get('video')?.replace(/^v/, ''), /^\d{1,15}$/);
  const channel = matching(url.searchParams.get('channel'), /^\w{2,30}$/);
  const page = id ? `videos/${id}` : channel;
  return info('twitch', id, page && `https://www.twitch.tv/${page}`);
}

function facebook(url: URL): ProviderInfo | null {
  const embeds = hostIs(url.hostname.toLowerCase(), 'facebook.com');
  if (!embeds || !url.pathname.startsWith('/plugins/video')) return null;
  const page = parse(url.searchParams.get('href') ?? '');
  const own = page?.protocol === 'https:' && hostIs(page.hostname.toLowerCase(), 'facebook.com');
  return info('facebook', null, own ? page.href : null);
}

function tiktok(url: URL): ProviderInfo | null {
  if (!hostIs(url.hostname.toLowerCase(), 'tiktok.com')) return null;
  const [, player, id] = /^\/(embed|player)\/(?:v\d\/)?(\d{10,25})?/.exec(url.pathname) ?? [];
  // The page of a video has the name of its owner in its address, which the player's has not.
  return player ? info('tiktok', id ?? null, null) : null;
}

/** Other common players, recognised by host and embed path only. */
const EMBED_HOSTS: Array<[ProviderId, (host: string, path: string) => boolean]> = [
  ['jwplayer', (host) => hostIs(host, 'jwplayer.com') || hostIs(host, 'jwplatform.com')],
  ['brightcove', (host) => host === 'players.brightcove.net'],
  ['vidyard', (host) => hostIs(host, 'vidyard.com')],
  ['bunny', (host) => hostIs(host, 'mediadelivery.net')],
  [
    'cloudflare',
    (host) => host === 'iframe.videodelivery.net' || hostIs(host, 'cloudflarestream.com'),
  ],
  ['google-drive', (host, path) => host === 'drive.google.com' && path.startsWith('/file/')],
  ['streamable', (host) => hostIs(host, 'streamable.com')],
];

const RECOGNISERS = [
  youtube,
  vimeo,
  loom,
  wistia,
  mux,
  skool,
  dailymotion,
  twitch,
  facebook,
  tiktok,
];

/** Recognises the provider of an embedded player from its iframe address. */
export function providerFromEmbedUrl(url: string): ProviderInfo | null {
  const parsed = parse(url);
  if (!parsed) return null;
  for (const recognise of RECOGNISERS) {
    const found = recognise(parsed);
    if (found) return found;
  }
  const host = parsed.hostname.toLowerCase();
  const match = EMBED_HOSTS.find(([, matches]) => matches(host, parsed.pathname));
  return match ? info(match[0], null, null) : null;
}

/** Platforms whose pages hold more than their players, with what names a video in an address. */
const PLATFORM_SITES: Array<[ProviderId, string, RegExp]> = [
  ['facebook', 'facebook.com', /\/(?:videos|reel)\/(?:[^/?]+\/)?(\d+)|[?&]v=(\d+)/],
  ['tiktok', 'tiktok.com', /\/video\/(\d+)/],
  ['twitch', 'twitch.tv', /\/videos\/(\d+)|\/clip\/([\w-]+)/],
];

/**
 * The platform a page or frame belongs to when that offers downloads only
 * through its own tools. The address of the site alone is enough.
 */
export function officialPlatform(url: string): ProviderInfo | null {
  const known = providerFromEmbedUrl(url);
  if (known) return known.policy === 'official' ? known : null;
  const parsed = parse(url);
  const host = parsed?.hostname.toLowerCase() ?? '';
  const site = PLATFORM_SITES.find(([, domain]) => hostIs(host, domain));
  if (!parsed || !site) return null;
  const [, ...ids] = site[2].exec(parsed.pathname + parsed.search) ?? [];
  return info(site[0], ids.find((id) => id != null) ?? null, null);
}

/** Recognises a provider's own video page (a YouTube watch page, a Loom share page...). */
export function providerFromPageUrl(url: string): ProviderInfo | null {
  return providerFromEmbedUrl(url) ?? officialPlatform(url);
}

/**
 * Attributes a media or manifest address to the provider that serves it, for
 * example a manifest on `stream.video.skool.com` to Skool's native video.
 */
export function providerFromMediaUrl(url: string): ProviderId | null {
  const parsed = parse(url);
  if (!parsed) return null;
  const host = parsed.hostname.toLowerCase();
  if (hostIs(host, 'skool.com')) return 'skool';
  if (hostIs(host, 'mux.com')) return 'mux';
  if (hostIs(host, 'googlevideo.com') || hostIs(host, 'ytimg.com')) return 'youtube';
  if (hostIs(host, 'vimeocdn.com') || hostIs(host, 'vimeo.com')) return 'vimeo';
  if (hostIs(host, 'loom.com')) return 'loom';
  if (hostIs(host, 'wistia.com') || hostIs(host, 'wistia.net')) return 'wistia';
  if (hostIs(host, 'mediadelivery.net') || hostIs(host, 'b-cdn.net')) return 'bunny';
  if (hostIs(host, 'videodelivery.net') || hostIs(host, 'cloudflarestream.com'))
    return 'cloudflare';
  if (hostIs(host, 'jwpcdn.com') || hostIs(host, 'jwplayer.com')) return 'jwplayer';
  if (hostIs(host, 'brightcovecdn.com') || hostIs(host, 'boltdns.net')) return 'brightcove';
  return null;
}

/**
 * Domains from which video services send nothing but their videos, whatever
 * page plays them. One stream comes from several servers of such a domain.
 * Domains that hosting companies share among unrelated customers are left out.
 */
const DELIVERY_DOMAINS = [
  'mux.com',
  'vimeocdn.com',
  'loom.com',
  'wistia.com',
  'wistia.net',
  'mediadelivery.net',
  'videodelivery.net',
  'cloudflarestream.com',
  'jwpcdn.com',
  'jwplayer.com',
  'brightcovecdn.com',
  'boltdns.net',
  'skool.com',
];

/** The domain of a video service that this server belongs to; null for any other server. */
export function deliveryDomain(host: string): string | null {
  return DELIVERY_DOMAINS.find((domain) => hostIs(host.toLowerCase(), domain)) ?? null;
}

/** Public thumbnail of a video when the provider documents a fixed address for it. */
export function providerThumbnail(provider: ProviderInfo): string | null {
  if (provider.id === 'youtube' && provider.videoId) {
    return `https://i.ytimg.com/vi/${provider.videoId}/hqdefault.jpg`;
  }
  return null;
}

/** Where the official download method of a provider is documented or offered. */
export interface OfficialDownload {
  label: string;
  url: string;
}

export function officialDownloads(id: ProviderId): OfficialDownload[] {
  switch (id) {
    case 'youtube':
      return [
        { label: 'Open YouTube Studio', url: 'https://studio.youtube.com/' },
        {
          label: 'Download your own videos (YouTube Help)',
          url: 'https://support.google.com/youtube/answer/56100',
        },
      ];
    default:
      return [];
  }
}
