import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  domainMatches,
  isAutoDetectionAllowed,
  isSiteExcluded,
  migrateSettings,
  normalizeDomainEntry,
  parseDomainList,
  SETTINGS_SCHEMA_VERSION,
  settingsFromImport,
} from './settings';

describe('migrateSettings', () => {
  it('returns defaults for missing or malformed storage', () => {
    expect(migrateSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(migrateSettings('garbage')).toEqual(DEFAULT_SETTINGS);
    expect(migrateSettings([1, 2])).toEqual(DEFAULT_SETTINGS);
  });

  it('upgrades an unversioned partial object and keeps valid values', () => {
    const migrated = migrateSettings({ downloads: { maxConcurrent: 5 } });
    expect(migrated.schemaVersion).toBe(SETTINGS_SCHEMA_VERSION);
    expect(migrated.downloads.maxConcurrent).toBe(5);
    expect(migrated.downloads.filenameTemplate).toBe(DEFAULT_SETTINGS.downloads.filenameTemplate);
  });

  it('repairs invalid fields individually instead of discarding everything', () => {
    const migrated = migrateSettings({
      schemaVersion: 1,
      detection: { autoDetect: 'yes', minImageWidth: -20 },
      downloads: { maxConcurrent: 99, saveAs: true },
      appearance: { theme: 'neon' },
    });
    expect(migrated.detection.autoDetect).toBe(DEFAULT_SETTINGS.detection.autoDetect);
    expect(migrated.detection.minImageWidth).toBe(0);
    expect(migrated.downloads.maxConcurrent).toBe(6);
    expect(migrated.downloads.saveAs).toBe(true);
    expect(migrated.appearance.theme).toBe('system');
  });

  it('keeps understood fields of settings written by a newer version', () => {
    const migrated = migrateSettings({
      schemaVersion: SETTINGS_SCHEMA_VERSION + 3,
      downloads: { subdirectory: 'Clips' },
      futureSection: { x: 1 },
    });
    expect(migrated.schemaVersion).toBe(SETTINGS_SCHEMA_VERSION);
    expect(migrated.downloads.subdirectory).toBe('Clips');
    expect(migrated).not.toHaveProperty('futureSection');
  });

  it('normalises and deduplicates domain lists', () => {
    const migrated = migrateSettings({
      detection: {
        blocklist: ['https://www.Example.com/path', 'example.com', 'not a domain!', ''],
      },
    });
    expect(migrated.detection.blocklist).toEqual(['example.com']);
  });

  it('cleans the download subdirectory so it cannot escape the downloads folder', () => {
    expect(
      migrateSettings({ downloads: { subdirectory: '../../Windows' } }).downloads.subdirectory,
    ).toBe('Windows');
  });
});

describe('settingsFromImport', () => {
  it('parses exported JSON', () => {
    const exported = JSON.stringify({ ...DEFAULT_SETTINGS, appearance: { theme: 'dark' } });
    expect(settingsFromImport(exported)).toMatchObject({ ok: true });
  });

  it('rejects invalid JSON with a readable error', () => {
    expect(settingsFromImport('{nope')).toEqual({
      ok: false,
      error: 'The file is not valid JSON.',
    });
  });

  it('rejects JSON that is not a settings object', () => {
    expect(settingsFromImport('[1,2,3]')).toEqual({
      ok: false,
      error: 'The file does not contain MediaGrab settings.',
    });
  });
});

describe('domain rules', () => {
  it.each([
    ['https://www.Example.com/x', 'example.com'],
    ['media.example.co.uk', 'media.example.co.uk'],
    ['*.example.com', 'example.com'],
    ['localhost', 'localhost'],
    ['localhost:8080/page', 'localhost'],
    // As the browser writes them in addresses.
    ['bücher.example', 'xn--bcher-kva.example'],
    ['https://www.BÜCHER.example/a?b#c', 'xn--bcher-kva.example'],
    ['例え.テスト', 'xn--r8jz45g.xn--zckzah'],
    ['my_media.example.com', 'my_media.example.com'],
    ['example.com.', 'example.com'],
    ['user@example.com', 'example.com'],
    ['bad domain', null],
    ['exa(mple).com', null],
    ['a..b', null],
    ['https://', null],
    ['', null],
  ])('normalizeDomainEntry(%s) -> %s', (input, expected) => {
    expect(normalizeDomainEntry(input)).toBe(expected);
  });

  it('applies to sites with international names', () => {
    const settings = migrateSettings({ detection: { blocklist: ['bücher.example'] } });
    expect(isSiteExcluded('https://www.bücher.example/a', settings)).toBe(true);
    expect(isSiteExcluded('https://buecher.example/a', settings)).toBe(false);
  });

  it('says which entries of a list are not sites', () => {
    expect(parseDomainList('example.com, https://www.Example.com/a\nnot_a_site!\n\n(b)')).toEqual({
      domains: ['example.com'],
      invalid: ['not_a_site!', '(b)'],
    });
    expect(parseDomainList(' \n')).toEqual({ domains: [], invalid: [] });
  });

  it('matches a domain and its subdomains only', () => {
    expect(domainMatches('video.example.com', 'example.com')).toBe(true);
    expect(domainMatches('example.com', 'example.com')).toBe(true);
    expect(domainMatches('badexample.com', 'example.com')).toBe(false);
  });

  it('blocks auto-detection on excluded domains', () => {
    const settings = migrateSettings({ detection: { blocklist: ['example.com'] } });
    expect(isAutoDetectionAllowed('https://www.example.com/a', settings)).toBe(false);
    expect(isAutoDetectionAllowed('https://other.test/a', settings)).toBe(true);
  });

  it('only allows listed domains in allowlist mode', () => {
    const settings = migrateSettings({
      detection: { scope: 'allowlist-only', allowlist: ['videos.test'] },
    });
    expect(isAutoDetectionAllowed('https://cdn.videos.test/a', settings)).toBe(true);
    expect(isAutoDetectionAllowed('https://other.test/a', settings)).toBe(false);
  });

  it('disables auto-detection everywhere when switched off', () => {
    const settings = migrateSettings({ detection: { autoDetect: false } });
    expect(isAutoDetectionAllowed('https://other.test/a', settings)).toBe(false);
  });
});
