import { fakeBrowser } from 'wxt/testing/fake-browser';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, migrateSettings } from '../core/settings/settings';
import { ext } from '../platform/browser';
import { syncDetectorRegistration } from './injection';

/**
 * Automatic detection follows the site access the user grants and revokes:
 * the detector is registered only for granted sites and removed as soon as
 * access is gone.
 */

type Registered = Array<{ id: string }>;

/** A mock that resolves to `value` (the browser API types also declare callback overloads). */
const resolves = (value: unknown) => (() => Promise.resolve(value)) as never;

function mockBrowser(origins: string[], registered: Registered) {
  vi.spyOn(ext.permissions, 'getAll').mockImplementation(resolves({ origins, permissions: [] }));
  vi.spyOn(ext.scripting, 'getRegisteredContentScripts').mockImplementation(resolves(registered));
  const register = vi
    .spyOn(ext.scripting, 'registerContentScripts')
    .mockImplementation(resolves(undefined));
  const unregister = vi
    .spyOn(ext.scripting, 'unregisterContentScripts')
    .mockImplementation(resolves(undefined));
  return { register, unregister };
}

describe('syncDetectorRegistration', () => {
  beforeEach(() => fakeBrowser.reset());

  it('registers the detector for granted sites from the start of page load', async () => {
    const { register, unregister } = mockBrowser(['*://school.test/*', '*://*.school.test/*'], []);
    await syncDetectorRegistration(DEFAULT_SETTINGS);
    expect(unregister).not.toHaveBeenCalled();
    expect(register).toHaveBeenCalledWith([
      expect.objectContaining({
        matches: ['*://school.test/*', '*://*.school.test/*'],
        allFrames: true,
        runAt: 'document_start',
        persistAcrossSessions: true,
      }),
    ]);
  });

  it('removes the detector when the last site access is revoked', async () => {
    const { register, unregister } = mockBrowser([], [{ id: 'mediagrab-detector' }]);
    await syncDetectorRegistration(DEFAULT_SETTINGS);
    expect(unregister).toHaveBeenCalledOnce();
    expect(register).not.toHaveBeenCalled();
  });

  it('narrows the detector to the sites still granted after one is revoked', async () => {
    const { register, unregister } = mockBrowser(
      ['*://videos.test/*'],
      [{ id: 'mediagrab-detector' }],
    );
    await syncDetectorRegistration(DEFAULT_SETTINGS);
    expect(unregister).toHaveBeenCalledOnce();
    expect(register).toHaveBeenCalledWith([
      expect.objectContaining({ matches: ['*://videos.test/*'] }),
    ]);
  });

  it('ignores non-web permissions and stays off when detection is turned off', async () => {
    const { register, unregister } = mockBrowser(
      ['chrome-extension://abc/*', 'file:///*'],
      [{ id: 'mediagrab-detector' }],
    );
    await syncDetectorRegistration(DEFAULT_SETTINGS);
    expect(unregister).toHaveBeenCalledOnce();
    expect(register).not.toHaveBeenCalled();

    const off = mockBrowser(['*://school.test/*'], []);
    await syncDetectorRegistration(migrateSettings({ detection: { autoDetect: false } }));
    expect(off.register).not.toHaveBeenCalled();
  });

  it('excludes blocked sites and their subdomains', async () => {
    const { register } = mockBrowser(['http://*/*', 'https://*/*'], []);
    await syncDetectorRegistration(migrateSettings({ detection: { blocklist: ['bank.test'] } }));
    expect(register).toHaveBeenCalledWith([
      expect.objectContaining({ excludeMatches: ['*://bank.test/*', '*://*.bank.test/*'] }),
    ]);
  });
});
