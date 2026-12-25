import { Ban, ExternalLink, Globe, Info, Play, RefreshCw, ShieldAlert } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { officialDownloads, PROVIDERS } from '../core/media/providers';
import { STATUS_LABELS, type PlayerStatus } from '../core/media/status';
import type { MediaRecord } from '../core/media/types';
import { safeExternalUrl, siteDomain } from '../core/security/url';
import { ext } from '../platform/browser';
import { requestOriginAccess } from '../platform/permissions';

/**
 * What the popup says about a player (an embedded frame, or a media element
 * without a file MediaGrab can see) and what the user can do next. Players
 * are never downloaded: the guidance points to the stream MediaGrab found, to
 * a permission that would let it look inside the player, or to the
 * provider's own download options.
 */
export interface PlayerGuidance {
  status: PlayerStatus;
  label: string;
  text: string;
  /** The provider's page for the video and its official download options. */
  links: Array<{ label: string; url: string }>;
  /** Asking for access to this address's site would let MediaGrab look inside the player. */
  accessUrl: string | null;
  /** Scanning again (after starting playback) may find more. */
  rescan: boolean;
}

export function playerGuidance(record: MediaRecord, status: PlayerStatus): PlayerGuidance {
  const provider = record.provider ? PROVIDERS[record.provider] : null;
  const name = provider?.name ?? null;
  const watch = record.player?.watchUrl
    ? [{ label: `Open on ${name ?? 'the video site'}`, url: record.player.watchUrl }]
    : [];
  const owner =
    provider?.policy === 'owner' && name
      ? ` If the owner allows downloads, ${name} offers them on its own page.`
      : '';
  const base = {
    status,
    label: STATUS_LABELS[status],
    links: watch,
    accessUrl: null,
    rescan: false,
  };
  switch (status) {
    case 'permission-required': {
      const host = siteDomain(record.url) ?? 'its site';
      return {
        ...base,
        text: `This player is embedded from ${host}. MediaGrab can look inside it for a file or stream only if you allow access to ${host}.${owner}`,
        accessUrl: record.url,
      };
    }
    case 'official-download':
      if (record.provider === 'youtube') {
        return {
          ...base,
          text: 'YouTube does not allow downloading videos from its player. If you uploaded this video, download it in YouTube Studio.',
          links: [...watch, ...officialDownloads('youtube')],
        };
      }
      return {
        ...base,
        text: `${name ?? 'This site'} does not allow downloading videos from its player. Open the video there to see the options it offers.`,
      };
    case 'protected':
      return {
        ...base,
        text: 'This video is encrypted or DRM-protected. MediaGrab does not download protected media.',
        links: [],
      };
    case 'not-started':
      return {
        ...base,
        text: 'The player has not loaded a video yet. Start playback, then scan again.',
        rescan: true,
      };
    case 'stream':
      return {
        ...base,
        text: 'The stream found on this page is listed separately. Download it from there.',
      };
    case 'stream-unavailable':
      return {
        ...base,
        text: 'MediaGrab found a stream on this page, but could not read it. It is listed separately, with the reason.',
      };
    case 'source-unavailable':
      if (record.player?.kind === 'embed') {
        return {
          ...base,
          text: `MediaGrab can read this player but has not seen a file or unencrypted stream it can save. Start playback, then scan again.${owner}`,
          rescan: true,
        };
      }
      return {
        ...base,
        text: record.player?.mediaSource
          ? (record.unsupported?.message ??
            'The page plays this through Media Source Extensions, which cannot be saved directly.')
          : 'MediaGrab has not seen the file this player loads. Start playback, then scan again.',
        rescan: true,
      };
  }
}

const STATUS_ICONS: Record<PlayerStatus, LucideIcon> = {
  'permission-required': Globe,
  'official-download': Info,
  protected: ShieldAlert,
  'not-started': Play,
  stream: Info,
  'stream-unavailable': Ban,
  'source-unavailable': Ban,
};

export function openExternal(url: string): void {
  const safe = safeExternalUrl(url);
  if (safe) void ext.tabs.create({ url: safe });
}

const linkClass =
  'inline-flex items-center gap-1 text-muted underline-offset-2 hover:text-ink hover:underline';

/**
 * Asks for access to the sites of `urls` and scans the page again once it is
 * granted. A declined or failed request (for example outside a click) leaves
 * the page as it was.
 */
export async function allowAndRescan(
  urls: string[],
  onRescan: () => void,
  request: (urls: string[]) => Promise<boolean> = requestOriginAccess,
): Promise<boolean> {
  const granted = await request(urls).catch(() => false);
  if (granted) onRescan();
  return granted;
}

export function PlayerNotice({
  record,
  status,
  onRescan,
}: {
  record: MediaRecord;
  status: PlayerStatus;
  onRescan: () => void;
}) {
  const guidance = playerGuidance(record, status);
  const Icon = STATUS_ICONS[status];
  const host = guidance.accessUrl ? siteDomain(guidance.accessUrl) : null;
  return (
    <div className="mt-1 text-[12px] leading-snug" data-player-status={status}>
      <p className="flex items-start gap-1.5 text-muted">
        <Icon className="mt-px size-3.5 shrink-0" aria-hidden />
        <span>
          <span className="font-medium text-ink">{guidance.label}.</span> {guidance.text}
        </span>
      </p>
      {guidance.links.length > 0 || host || guidance.rescan ? (
        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 pl-5">
          {host ? (
            <button
              type="button"
              className={linkClass}
              onClick={() => void allowAndRescan([guidance.accessUrl ?? ''], onRescan)}
            >
              <Globe className="size-3.5" aria-hidden />
              Allow {host}
            </button>
          ) : null}
          {guidance.rescan ? (
            <button type="button" className={linkClass} onClick={onRescan}>
              <RefreshCw className="size-3.5" aria-hidden />
              Scan again
            </button>
          ) : null}
          {guidance.links.map((link) => (
            <button
              key={link.url}
              type="button"
              className={linkClass}
              onClick={() => openExternal(link.url)}
            >
              <ExternalLink className="size-3.5" aria-hidden />
              {link.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
