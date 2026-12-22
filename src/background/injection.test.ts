import { fakeBrowser } from 'wxt/testing/fake-browser';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, migrateSettings, type Settings } from '../core/settings/settings';
import { ext } from '../platform/browser';
import { DetectorRegistration, injectDetector, syncDetectorRegistration } from './injection';

/**
 * Automatic detection follows the site access the user grants and revokes:
 * the detector is registered only for granted sites and removed as soon as
 * access is gone.
 */

type Registered = Array<{ id: string } & Record<string, unknown>>;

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

  it('leaves an up-to-date registration in place when the service worker restarts', async () => {
    // Registering again would first remove the detector: pages and frames that
    // start loading in between (often the ones that woke the worker) would not be scanned.
    const { register, unregister } = mockBrowser(
      ['*://school.test/*', '*://*.school.test/*'],
      [
        {
          // As the browser reports it.
          id: 'mediagrab-detector',
          js: ['detector.js'],
          matches: ['*://*.school.test/*', '*://school.test/*'],
          allFrames: true,
          runAt: 'document_start',
          persistAcrossSessions: true,
          matchOriginAsFallback: false,
          world: 'ISOLATED',
        },
      ],
    );
    await syncDetectorRegistration(DEFAULT_SETTINGS);
    expect(unregister).not.toHaveBeenCalled();
    expect(register).not.toHaveBeenCalled();

    // A new exclusion changes the registration.
    const excluded = mockBrowser(
      ['*://school.test/*'],
      [
        {
          id: 'mediagrab-detector',
          js: ['detector.js'],
          matches: ['*://school.test/*'],
          allFrames: true,
          runAt: 'document_start',
          persistAcrossSessions: true,
        },
      ],
    );
    await syncDetectorRegistration(migrateSettings({ detection: { blocklist: ['bank.test'] } }));
    expect(excluded.unregister).toHaveBeenCalledOnce();
    expect(excluded.register).toHaveBeenCalledOnce();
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

describe('DetectorRegistration', () => {
  beforeEach(() => fakeBrowser.reset());

  /** Script registration as the browser does it: asynchronous, refusing duplicates and unknown ids. */
  function registrationInBrowser(origins: string[]) {
    let scripts: Registered = [];
    const pause = () => new Promise((done) => setTimeout(done, 1));
    vi.spyOn(ext.permissions, 'getAll').mockImplementation(async () => {
      await pause();
      return { origins, permissions: [] };
    });
    vi.spyOn(ext.scripting, 'getRegisteredContentScripts').mockImplementation(async () => {
      await pause();
      return scripts;
    });
    vi.spyOn(ext.scripting, 'registerContentScripts').mockImplementation(
      async (added: Registered) => {
        await pause();
        if (added.some((script) => scripts.some((known) => known.id === script.id))) {
          throw new Error("Duplicate script ID 'mediagrab-detector'");
        }
        scripts = [...scripts, ...added];
      },
    );
    vi.spyOn(ext.scripting, 'unregisterContentScripts').mockImplementation((async ({
      ids,
    }: {
      ids: string[];
    }) => {
      await pause();
      if (!ids.every((id) => scripts.some((script) => script.id === id))) {
        throw new Error("Nonexistent script ID 'mediagrab-detector'");
      }
      scripts = scripts.filter((script) => !ids.includes(script.id));
    }) as never);
    return { registered: () => scripts };
  }

  it('ends with the latest rules when they change in quick succession', async () => {
    const { registered } = registrationInBrowser(['http://*/*', 'https://*/*']);
    let settings: Settings = DEFAULT_SETTINGS;
    const registration = new DetectorRegistration(() => settings);
    const excluding = (...blocklist: string[]) => {
      settings = migrateSettings({ detection: { blocklist } });
      return registration.sync();
    };
    await registration.sync();
    await Promise.all([
      excluding('a.test'),
      excluding('a.test', 'b.test'),
      excluding('bank.test'),
      registration.sync(),
    ]);
    expect(registered()).toEqual([
      expect.objectContaining({ excludeMatches: ['*://bank.test/*', '*://*.bank.test/*'] }),
    ]);
  });

  it('tries again after a failed attempt', async () => {
    const { registered } = registrationInBrowser(['https://*/*']);
    const registration = new DetectorRegistration(() => DEFAULT_SETTINGS);
    vi.spyOn(ext.permissions, 'getAll').mockImplementationOnce(() =>
      Promise.reject(new Error('Try later')),
    );
    await expect(registration.sync()).rejects.toThrow('Try later');
    await registration.sync();
    expect(registered()).toHaveLength(1);
  });
});

describe('injectDetector', () => {
  beforeEach(() => fakeBrowser.reset());

  it('tells which documents the tab holds before their detectors start', async () => {
    const steps: string[] = [];
    vi.spyOn(ext.scripting, 'executeScript').mockImplementation(
      (injection: { files?: string[] }) => {
        steps.push(injection.files ? 'detector' : 'mark');
        return Promise.resolve([
          { frameId: 4, documentId: 'doc-frame', result: undefined },
          { frameId: 0, documentId: 'doc-top', result: undefined },
        ]);
      },
    );
    const response = await injectDetector(7, (documents) => {
      steps.push(`documents ${documents.top} of ${documents.all.length}`);
    });
    expect(response).toEqual({ ok: true });
    expect(steps).toEqual(['mark', 'documents doc-top of 2', 'detector']);
  });
});
