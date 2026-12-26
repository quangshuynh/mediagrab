import { Ban, ExternalLink, Globe, Info, Play, RefreshCw, ShieldAlert } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { playerGuidance } from '../core/media/guidance';
import type { PlayerStatus } from '../core/media/status';
import type { MediaRecord } from '../core/media/types';
import { safeExternalUrl, siteDomain } from '../core/security/url';
import { ext } from '../platform/browser';
import { requestOriginAccess } from '../platform/permissions';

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
  seeAll = null,
  onRescan,
}: {
  record: MediaRecord;
  status: PlayerStatus;
  seeAll?: string | null;
  onRescan: () => void;
}) {
  const guidance = playerGuidance(record, status, seeAll);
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
