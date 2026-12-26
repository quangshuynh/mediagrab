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

/** `seeAll`: how MediaGrab would see what the page loaded before it came (see `howToSeeAll`). */
export function playerGuidance(
  record: MediaRecord,
  status: PlayerStatus,
  seeAll: string | null = null,
): PlayerGuidance {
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
    case 'source-unavailable': {
      const next = `Start playback, then scan again.${seeAll ? ` If that finds nothing, ${seeAll}.` : ''}`;
      let text = `MediaGrab has not seen the file this player loads. ${next}`;
      if (record.player?.kind === 'embed') {
        text = `MediaGrab can read this player but has not seen a file or unencrypted stream it can save. ${next}${owner}`;
      } else if (record.player?.mediaSource) {
        // It plays, so the page has loaded its stream already.
        text = `The page plays this in pieces through Media Source Extensions, and MediaGrab has not seen a stream behind it.${
          seeAll ? ` The page may have loaded it before you opened MediaGrab: ${seeAll}.` : ''
        }`;
      }
      return { ...base, text, rescan: true };
    }
  }
}
