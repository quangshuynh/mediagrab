import type { Page } from '@playwright/test';
import { expect, test, type ExtensionSession } from './harness';

/** A page on an ordinary domain name (the fixture site under another name). */
const DOMAIN_PAGE = 'http://videos.test:4173/video.html';
const POPUP_SIZE = { width: 420, height: 580 };

interface AccessRequest {
  origins: string[];
  /** The browser's answer: "pending" while its prompt waits for the user. */
  outcome: string;
}

/**
 * Opens one of MediaGrab's pages and records the website access it asks the
 * browser for. The browser refuses a request it cannot grant straight away;
 * one it accepts waits at its prompt for the user, whom a test cannot stand in
 * for, so it stays pending.
 */
async function openRecordingRequests(
  mg: ExtensionSession,
  path: string,
  viewport = { width: 1280, height: 900 },
): Promise<Page> {
  const page = await mg.context.newPage();
  await page.setViewportSize(viewport);
  await page.addInitScript(() => {
    interface PermissionsApi {
      request(query: { origins?: string[] }): Promise<boolean>;
    }
    type Namespace = { permissions?: PermissionsApi } | undefined;
    const log: Array<{ origins: string[]; outcome: string }> = [];
    Object.assign(window, { accessRequests: log });
    const scope = globalThis as { chrome?: Namespace; browser?: Namespace };
    const patched = new Set<PermissionsApi>();
    for (const permissions of [scope.chrome?.permissions, scope.browser?.permissions]) {
      if (!permissions || patched.has(permissions)) continue;
      patched.add(permissions);
      const request = permissions.request.bind(permissions);
      permissions.request = (query) => {
        const entry = { origins: query.origins ?? [], outcome: 'pending' };
        log.push(entry);
        const answer = request(query);
        answer.then(
          (granted) => {
            entry.outcome = granted ? 'granted' : 'declined';
          },
          (error: unknown) => {
            entry.outcome = `refused: ${error instanceof Error ? error.message : String(error)}`;
          },
        );
        return answer;
      };
    }
  });
  await page.goto(mg.extensionUrl(path));
  return page;
}

function accessRequests(page: Page): Promise<AccessRequest[]> {
  return page.evaluate(
    () => (window as unknown as { accessRequests: AccessRequest[] }).accessRequests,
  );
}

/** Expects one request for `origins` that the browser accepted and is asking the user about. */
async function expectPendingRequest(page: Page, origins: string[]): Promise<void> {
  await expect.poll(() => accessRequests(page)).toHaveLength(1);
  // A refusal comes back at once; an accepted request waits for the user.
  await page.waitForTimeout(1000);
  expect(await accessRequests(page)).toEqual([{ origins, outcome: 'pending' }]);
}

test.describe('site access (shipped build)', () => {
  test.use({ build: 'standard' });

  test('installs without access to any website', async ({ mg }) => {
    const settings = await mg.extensionPage('manager.html#settings');
    await expect(
      settings.getByRole('switch', { name: 'Allow access to all websites' }),
    ).not.toBeChecked();
    await expect(settings.getByText(/No individual sites/)).toBeVisible();
  });

  test('asks the browser for access to all websites when that is turned on', async ({ mg }) => {
    const settings = await openRecordingRequests(mg, 'manager.html#settings');
    const allSites = settings.getByRole('switch', { name: 'Allow access to all websites' });
    await allSites.click();
    await expectPendingRequest(settings, ['http://*/*', 'https://*/*']);
    // Nothing changes until the user allows it.
    await expect(allSites).not.toBeChecked();
  });

  test('asks for access to a site in a form the browser accepts', async ({ mg }) => {
    const page = await mg.openPage(DOMAIN_PAGE);
    await mg.triggerAction(page);
    const tabId = await mg.tabId(page);
    const popup = await openRecordingRequests(mg, `popup.html?tab=${tabId}`, POPUP_SIZE);
    await popup.getByRole('button', { name: 'Detect automatically here' }).click();
    // Each pattern must lie within one of the manifest's optional host permissions
    // (http://*/* and https://*/*), or the browser refuses the whole request.
    await expectPendingRequest(popup, [
      'http://videos.test/*',
      'https://videos.test/*',
      'http://*.videos.test/*',
      'https://*.videos.test/*',
    ]);
  });
});

test.describe('site access and the detection list', () => {
  // The e2e build is allowed on the fixture site.
  test('does not offer automatic detection on an allowed site left off the list', async ({
    mg,
  }) => {
    await mg.updateSettings({ detection: { scope: 'allowlist-only', allowlist: ['videos.test'] } });
    const page = await mg.openPage('/video.html');
    const popup = await mg.popupFor(page);
    await expect(popup.getByText('Not on your list of sites to detect on')).toBeVisible();
    await expect(popup.getByRole('button', { name: 'Detect automatically here' })).toHaveCount(0);
  });
});
