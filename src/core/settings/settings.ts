import { sanitizePath } from '../download/filename';
import { validateTemplate } from '../download/template';
import {
  AUDIO_FORMAT_PREFERENCES,
  VIDEO_QUALITY_PREFERENCES,
  type AudioFormatPreference,
  type VideoQualityPreference,
} from '../media/quality';
import type { MediaCategory } from '../media/types';
import { siteDomain } from '../security/url';
import { cleanText } from '../util/text';
import { z } from '../zod';

/**
 * User settings, stored in `storage.local` under `settings`.
 *
 * Every stored value passes through `migrateSettings`, which upgrades older
 * schema versions and repairs invalid fields one by one (an invalid value
 * falls back to its default without discarding the rest).
 */

export const SETTINGS_SCHEMA_VERSION = 1;
export const SETTINGS_STORAGE_KEY = 'settings';

export type DetectionScope = 'all-permitted' | 'allowlist-only';
export type ThemePreference = 'system' | 'light' | 'dark';

export interface Settings {
  schemaVersion: typeof SETTINGS_SCHEMA_VERSION;
  detection: {
    autoDetect: boolean;
    networkDetection: boolean;
    scope: DetectionScope;
    allowlist: string[];
    blocklist: string[];
    categories: Record<MediaCategory, boolean>;
    minImageWidth: number;
    minImageHeight: number;
    minFileSizeKb: number;
    showLikelyAds: boolean;
  };
  downloads: {
    filenameTemplate: string;
    subdirectory: string;
    maxConcurrent: number;
    saveAs: boolean;
    maxRetries: number;
    preferredVideoQuality: VideoQualityPreference;
    preferredAudioFormat: AudioFormatPreference;
    notifyOnComplete: boolean;
  };
  quickGrab: {
    /** "Save with MediaGrab" in the browser's menu. */
    contextMenu: boolean;
  };
  privacy: {
    /** 0 keeps no download history. */
    historyRetentionDays: number;
    /** Detected media of an idle tab is forgotten after this many minutes. */
    mediaRetentionMinutes: number;
    /** Media of the pages that a tab showed before stays available until the tab closes. */
    keepEarlierMedia: boolean;
    allowIncognito: boolean;
    loadThumbnails: boolean;
  };
  appearance: {
    theme: ThemePreference;
  };
  creator: {
    addToInventory: boolean;
    project: string;
    defaultTags: string[];
  };
}

export const DEFAULT_SETTINGS: Settings = {
  schemaVersion: SETTINGS_SCHEMA_VERSION,
  detection: {
    autoDetect: true,
    networkDetection: true,
    scope: 'all-permitted',
    allowlist: [],
    blocklist: [],
    categories: { video: true, audio: true, image: true, subtitle: true, stream: true },
    minImageWidth: 100,
    minImageHeight: 100,
    minFileSizeKb: 0,
    showLikelyAds: false,
  },
  downloads: {
    filenameTemplate: '{domain}/{title}.{extension}',
    subdirectory: 'MediaGrab',
    maxConcurrent: 3,
    saveAs: false,
    maxRetries: 2,
    preferredVideoQuality: 'highest',
    preferredAudioFormat: 'original',
    notifyOnComplete: false,
  },
  quickGrab: {
    contextMenu: true,
  },
  privacy: {
    historyRetentionDays: 90,
    mediaRetentionMinutes: 120,
    keepEarlierMedia: true,
    allowIncognito: false,
    loadThumbnails: true,
  },
  appearance: {
    theme: 'system',
  },
  creator: {
    addToInventory: true,
    project: '',
    defaultTags: [],
  },
};

/** A host name as it stands in an address, which may contain underscores. */
const HOST_PATTERN = /^(?=.{1,253}$)[a-z0-9_-]{1,63}(?:\.[a-z0-9_-]{1,63})*$/;

/** Normalises user input like "https://www.Example.com/path" to "example.com". */
export function normalizeDomainEntry(value: string): string | null {
  const address = value
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .replace(/^\*\./, '');
  let host: string;
  try {
    // Writes international names as addresses do: "xn--bcher-kva.example" for "bücher.example".
    host = new URL(`http://${address}`).hostname;
  } catch {
    return null;
  }
  host = host.replace(/^www\./, '').replace(/\.$/, '');
  return HOST_PATTERN.test(host) ? host : null;
}

/** Reads a list of sites as typed by the user, and says which entries are not sites. */
export function parseDomainList(text: string): { domains: string[]; invalid: string[] } {
  const domains = new Set<string>();
  const invalid: string[] = [];
  for (const entry of text.split(/[\s,;]+/)) {
    if (!entry) continue;
    const domain = normalizeDomainEntry(entry);
    if (domain) domains.add(domain);
    else invalid.push(entry);
  }
  return { domains: [...domains], invalid };
}

export function domainMatches(host: string, entry: string): boolean {
  const normalized = host.toLowerCase().replace(/^www\./, '');
  return normalized === entry || normalized.endsWith(`.${entry}`);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const section = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (isPlainObject(value) ? value : {}), schema);

const bool = (fallback: boolean) => z.boolean().catch(fallback);
const clampedInt = (min: number, max: number, fallback: number) =>
  z
    .number()
    .refine(Number.isFinite)
    .transform((value) => Math.min(max, Math.max(min, Math.round(value))))
    .catch(fallback);
const domainList = z
  .array(z.unknown())
  .transform((entries) => [
    ...new Set(
      entries
        .map((entry) => (typeof entry === 'string' ? normalizeDomainEntry(entry) : null))
        .filter((entry): entry is string => entry != null),
    ),
  ])
  .catch([]);

const defaults = DEFAULT_SETTINGS;

const SettingsSchema = z.object({
  detection: section(
    z.object({
      autoDetect: bool(defaults.detection.autoDetect),
      networkDetection: bool(defaults.detection.networkDetection),
      scope: z.enum(['all-permitted', 'allowlist-only']).catch(defaults.detection.scope),
      allowlist: domainList,
      blocklist: domainList,
      categories: section(
        z.object({
          video: bool(true),
          audio: bool(true),
          image: bool(true),
          subtitle: bool(true),
          stream: bool(true),
        }),
      ),
      minImageWidth: clampedInt(0, 10000, defaults.detection.minImageWidth),
      minImageHeight: clampedInt(0, 10000, defaults.detection.minImageHeight),
      minFileSizeKb: clampedInt(0, 10_000_000, defaults.detection.minFileSizeKb),
      showLikelyAds: bool(defaults.detection.showLikelyAds),
    }),
  ),
  downloads: section(
    z.object({
      filenameTemplate: z
        .string()
        .max(300)
        .refine((value) => validateTemplate(value).valid)
        .catch(defaults.downloads.filenameTemplate),
      subdirectory: z
        .string()
        .max(200)
        .transform((value) => (value.trim() ? sanitizePath(value) : ''))
        .catch(defaults.downloads.subdirectory),
      maxConcurrent: clampedInt(1, 6, defaults.downloads.maxConcurrent),
      saveAs: bool(defaults.downloads.saveAs),
      maxRetries: clampedInt(0, 5, defaults.downloads.maxRetries),
      preferredVideoQuality: z
        .enum(VIDEO_QUALITY_PREFERENCES)
        .catch(defaults.downloads.preferredVideoQuality),
      preferredAudioFormat: z
        .enum(AUDIO_FORMAT_PREFERENCES)
        .catch(defaults.downloads.preferredAudioFormat),
      notifyOnComplete: bool(defaults.downloads.notifyOnComplete),
    }),
  ),
  quickGrab: section(z.object({ contextMenu: bool(defaults.quickGrab.contextMenu) })),
  privacy: section(
    z.object({
      historyRetentionDays: clampedInt(0, 3650, defaults.privacy.historyRetentionDays),
      mediaRetentionMinutes: clampedInt(5, 1440, defaults.privacy.mediaRetentionMinutes),
      keepEarlierMedia: bool(defaults.privacy.keepEarlierMedia),
      allowIncognito: bool(defaults.privacy.allowIncognito),
      loadThumbnails: bool(defaults.privacy.loadThumbnails),
    }),
  ),
  appearance: section(
    z.object({
      theme: z.enum(['system', 'light', 'dark']).catch(defaults.appearance.theme),
    }),
  ),
  creator: section(
    z.object({
      addToInventory: bool(defaults.creator.addToInventory),
      project: z
        .string()
        .transform((value) => cleanText(value, 80) ?? '')
        .catch(defaults.creator.project),
      defaultTags: z
        .array(z.unknown())
        .transform((tags) =>
          [
            ...new Set(
              tags
                .map((tag) => (typeof tag === 'string' ? cleanText(tag, 40) : null))
                .filter((tag): tag is string => tag != null),
            ),
          ].slice(0, 20),
        )
        .catch([]),
    }),
  ),
});

/**
 * Migrations from older schema versions. Version 1 is the first released
 * schema, so unversioned data is treated as a partial version-1 object; future
 * versions add `[n]: (data) => data` steps here.
 */
const MIGRATIONS: Record<number, (data: Record<string, unknown>) => Record<string, unknown>> = {
  0: (data) => data,
};

export function migrateSettings(raw: unknown): Settings {
  let data: Record<string, unknown> = isPlainObject(raw) ? { ...raw } : {};
  const version = typeof data.schemaVersion === 'number' ? data.schemaVersion : 0;
  for (let step = version; step < SETTINGS_SCHEMA_VERSION; step++) {
    const migrate = MIGRATIONS[step];
    if (migrate) data = migrate(data);
  }
  // Data written by a newer version is read best-effort: known fields are kept,
  // unknown ones are dropped by the schema.
  const parsed = SettingsSchema.parse(data);
  return { schemaVersion: SETTINGS_SCHEMA_VERSION, ...parsed };
}

export type ImportResult = { ok: true; settings: Settings } | { ok: false; error: string };

export function settingsFromImport(text: string): ImportResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: 'The file is not valid JSON.' };
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, error: 'The file does not contain MediaGrab settings.' };
  }
  return { ok: true, settings: migrateSettings(parsed) };
}

export function settingsToExport(settings: Settings): string {
  return `${JSON.stringify({ application: 'MediaGrab', ...settings }, null, 2)}\n`;
}

/** Automatic (background) detection on a page, according to the user's rules. */
export function isAutoDetectionAllowed(url: string, settings: Settings): boolean {
  if (!settings.detection.autoDetect) return false;
  const host = siteDomain(url);
  if (!host) return false;
  if (settings.detection.blocklist.some((entry) => domainMatches(host, entry))) return false;
  if (settings.detection.scope === 'allowlist-only') {
    return settings.detection.allowlist.some((entry) => domainMatches(host, entry));
  }
  return true;
}

/** Excluded sites are never scanned, not even on demand. */
export function isSiteExcluded(url: string, settings: Settings): boolean {
  const host = siteDomain(url);
  return host != null && settings.detection.blocklist.some((entry) => domainMatches(host, entry));
}
