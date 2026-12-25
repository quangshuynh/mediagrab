import { siteDomain } from '../security/url';
import { officialDownloads, PROVIDERS } from './providers';
import { STATUS_LABELS, type PlayerStatus } from './status';
import type { MediaRecord } from './types';

/**
 * What MediaGrab says about a player (an embedded frame, or a media element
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
        text: `${name ?? 'This site'} does not allow downloading videos from its player. ${
          record.player?.kind === 'element' && record.frameUrl == null
            ? 'Look for the options that it offers on this page.'
            : 'Open the video there to see the options it offers.'
        }`,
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
