import {
  chromium,
  test as base,
  type Browser,
  type BrowserContext,
  type Page,
  type Worker,
} from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import type { TabStateResponse } from '../../src/core/api';
import type { DownloadJob } from '../../src/core/download/types';
import type { MediaRecord } from '../../src/core/media/types';

/**
 * End-to-end harness. Launches the real Chromium build that Playwright
 * installs, with the unpacked extension loaded, and connects over the
 * DevTools protocol. This allows things a normal Playwright launch cannot do:
 * clicking the extension's toolbar button (Extensions.triggerAction, which
 * grants activeTab exactly like a user click) and letting downloads behave
 * as they do for users (saved by the browser into its download folder).
 */

export const SITE = 'http://127.0.0.1:4173';
export const CDN = 'http://localhost:4174';
export const FIXTURES = resolve('tests/fixtures/site');

export type Build = 'standard' | 'e2e';

/** An unpacked extension folder (an extracted release package), optionally with a profile to reuse. */
export interface ExtensionFolder {
  path: string;
  profileDir?: string;
  /** Opens the pages of the last run again, as users can set their browser to do. */
  restoreTabs?: boolean;
}

function wait(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

export async function until<T>(
  read: () => Promise<T>,
  done: (value: T) => boolean,
  { timeout = 15_000, interval = 150, what = 'condition' } = {},
): Promise<T> {
  const deadline = Date.now() + timeout;
  let last: T = await read();
  while (!done(last)) {
    if (Date.now() > deadline) {
      throw new Error(
        `Timed out waiting for ${what}. Last value: ${JSON.stringify(last)?.slice(0, 800)}`,
      );
    }
    await wait(interval);
    last = await read();
  }
  return last;
}

export function sha256(data: Buffer | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

export function fixtureFile(path: string): Buffer {
  return readFileSync(join(FIXTURES, path));
}

export function listFiles(directory: string): string[] {
  if (!existsSync(directory)) return [];
  // The kinds come with the names: a file that the browser deletes meanwhile is no error.
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? listFiles(path) : [path];
  });
}

export interface ChromiumProcess {
  browser: Browser;
  context: BrowserContext;
  child: ChildProcess;
  profileDir: string;
  /** The profile was passed in by the caller, who removes it (to start the browser again with it). */
  keepProfile: boolean;
  downloadsDir: string;
  /** DevTools HTTP port, for targets Playwright does not expose (popup views, workers). */
  port: string;
}

/** The profile's browser preferences; none yet in a new profile. */
function readPreferences(file: string): Record<string, unknown> {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
}

/**
 * Google Chrome and Microsoft Edge ignore --load-extension. They install an
 * extension for testing over a DevTools pipe, and forget it when they close.
 */
const TAKES_EXTENSIONS_OVER_PIPE = /google|msedge|microsoft[ -]edge/i;
export const FORGETS_EXTENSIONS = TAKES_EXTENSIONS_OVER_PIPE.test(process.env.BROWSER_PATH ?? '');

/** Installs an unpacked extension over the DevTools pipe (file descriptors 3 and 4). */
async function loadOverPipe(child: ChildProcess, extensionPath: string): Promise<void> {
  const [, , , input, output] = child.stdio as unknown as [null, null, null, Writable, Readable];
  const answer = new Promise<string>((done, fail) => {
    let text = '';
    output.on('data', (chunk: Buffer) => {
      text += chunk.toString();
      if (text.includes('\0')) done(text.slice(0, text.indexOf('\0')));
    });
    child.once('exit', () => fail(new Error('The browser closed while loading the extension.')));
  });
  const request = { id: 1, method: 'Extensions.loadUnpacked', params: { path: extensionPath } };
  input.write(`${JSON.stringify(request)}\0`);
  const { error } = JSON.parse(await answer) as { error?: { message: string } };
  if (error) throw new Error(`The browser did not load the extension: ${error.message}`);
}

/**
 * Starts the Chromium build installed by Playwright with a fresh profile (or
 * the given one, to start it again with the same data) and, optionally, an
 * unpacked extension, then connects over the DevTools protocol.
 */
export async function startChromium(
  extensionPath: string | null,
  options: { profileDir?: string; restoreTabs?: boolean } = {},
): Promise<ChromiumProcess> {
  const profileDir = options.profileDir ?? mkdtempSync(join(tmpdir(), 'mediagrab-e2e-'));
  // Outside the profile: Chrome treats its own profile directory as a sensitive
  // download location and would ask where to save instead.
  const downloadsDir = mkdtempSync(join(tmpdir(), 'mediagrab-downloads-'));
  mkdirSync(join(profileDir, 'Default'), { recursive: true });
  const preferencesFile = join(profileDir, 'Default', 'Preferences');
  const preferences = readPreferences(preferencesFile);
  writeFileSync(
    preferencesFile,
    JSON.stringify({
      ...preferences,
      download: {
        default_directory: downloadsDir,
        prompt_for_download: false,
        directory_upgrade: true,
      },
      savefile: { default_directory: downloadsDir },
    }),
  );
  // BROWSER_PATH runs the suite in another browser (e.g. Brave or Google Chrome).
  const executable = process.env.BROWSER_PATH ?? chromium.executablePath();
  const overPipe = extensionPath != null && TAKES_EXTENSIONS_OVER_PIPE.test(executable);
  const args = [
    '--remote-debugging-port=0',
    `--user-data-dir=${profileDir}`,
    ...(extensionPath ? ['--enable-unsafe-extension-debugging'] : []),
    ...(overPipe
      ? ['--remote-debugging-pipe']
      : extensionPath
        ? [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
        : []),
    // Unbranded Chromium otherwise enables its *testing* field-trial config, a set of
    // experiments real Chrome users do not run together. One of them stalls the first
    // chrome.downloads.download() call of a session indefinitely.
    '--disable-field-trial-config',
    // Quiet, deterministic browser: no background traffic, updates or component apps.
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-component-extensions-with-background-pages',
    '--disable-default-apps',
    '--disable-features=OptimizationHints,NetworkTimeServiceQuerying,PreconnectToSearch,TcpPortRandomizationWin,Translate',
    '--disable-breakpad',
    '--metrics-recording-only',
    '--no-service-autorun',
    '--disable-search-engine-choice-screen',
    '--password-store=basic',
    '--use-mock-keychain',
    // Names under .test (reserved for testing) reach the fixture servers, for pages on
    // ordinary domain names, which MediaGrab treats differently from IP addresses.
    '--host-resolver-rules=MAP *.test 127.0.0.1',
    // Background tabs keep normal timer behaviour so detection timing is predictable.
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--no-first-run',
    '--no-default-browser-check',
    ...(options.restoreTabs ? ['--restore-last-session'] : []),
    '--window-size=1280,900',
    // A mouse on every platform, as on the desktops MediaGrab runs on. Headless Chromium on
    // Linux reports no pointer at all, so styles for (hover: hover) never applied there.
    '--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4',
    ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
    ...(process.env.HEADED ? [] : ['--headless=new']),
    'about:blank',
  ];
  // CHROME_LOG=<file> captures Chromium's internal logs for debugging test failures.
  const chromeLog = process.env.CHROME_LOG;
  if (chromeLog) {
    args.unshift('--enable-logging=stderr', '--v=1', '--vmodule=*download*=2,*extension*=1');
  }
  // A profile used before still names the port of its last run.
  const portFile = join(profileDir, 'DevToolsActivePort');
  rmSync(portFile, { force: true });
  const child = spawn(executable, args, {
    stdio: [
      'ignore',
      'ignore',
      chromeLog ? 'pipe' : 'ignore',
      ...(overPipe ? (['pipe', 'pipe'] as const) : []),
    ],
  });
  if (chromeLog) child.stderr?.on('data', (chunk: Buffer) => appendFileSync(chromeLog, chunk));
  try {
    if (overPipe) await loadOverPipe(child, extensionPath);
    return await connectChromium(child, portFile, profileDir, downloadsDir, options);
  } catch (error) {
    child.kill();
    throw error;
  }
}

async function connectChromium(
  child: ChildProcess,
  portFile: string,
  profileDir: string,
  downloadsDir: string,
  options: { profileDir?: string },
): Promise<ChromiumProcess> {
  await until(
    () => Promise.resolve(existsSync(portFile) && readFileSync(portFile, 'utf8').includes('\n')),
    Boolean,
    { what: 'Chromium to start', timeout: 30_000 },
  );
  const port = readFileSync(portFile, 'utf8').split('\n')[0] ?? '';
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const context = browser.contexts()[0];
  if (!context) throw new Error('No default browser context');
  // Downloads should behave exactly as for users: saved by the browser into its folder.
  const session = await browser.newBrowserCDPSession();
  await session.send('Browser.setDownloadBehavior', { behavior: 'default' });
  await session.detach();
  const keepProfile = options.profileDir != null;
  return { browser, context, child, profileDir, keepProfile, downloadsDir, port };
}

/** Removes a folder, retrying while Windows still holds files of a process that just exited. */
export async function removeFolder(directory: string): Promise<void> {
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      rmSync(directory, { recursive: true, force: true });
      return;
    } catch {
      await wait(300);
    }
  }
}

/**
 * Stops the browser and removes its folders (the profile only when this
 * harness created it). `graceful` asks the browser to quit and waits for it,
 * so profile data is written out as when a user quits; otherwise the process
 * is ended.
 */
export async function stopChromium(
  running: ChromiumProcess,
  { graceful = false } = {},
): Promise<void> {
  if (graceful && running.child.exitCode == null) {
    const exited = new Promise<void>((done) => running.child.once('exit', () => done()));
    const session = await running.browser.newBrowserCDPSession().catch(() => null);
    await session?.send('Browser.close').catch(() => undefined);
    await Promise.race([exited, wait(15_000)]);
  }
  await running.browser.close().catch(() => undefined);
  running.child.kill();
  const directories = running.keepProfile
    ? [running.downloadsDir]
    : [running.profileDir, running.downloadsDir];
  for (const directory of directories) await removeFolder(directory);
}

/** Targets listed by the DevTools HTTP endpoint, including popup views and workers. */
export async function devToolsTargets(
  port: string,
): Promise<Array<{ type: string; url: string; webSocketDebuggerUrl?: string }>> {
  const response = await fetch(`http://127.0.0.1:${port}/json/list`);
  return (await response.json()) as Array<{
    type: string;
    url: string;
    webSocketDebuggerUrl?: string;
  }>;
}

/** What the browser's extensions page can do (see `ExtensionSession.setInBrowser`). */
interface ExtensionsPage {
  developerPrivate: {
    updateProfileConfiguration(update: { inDeveloperMode: boolean }): Promise<void>;
    updateExtensionConfiguration(update: { extensionId: string }): Promise<void>;
    reload(extensionId: string, options: { failQuietly: boolean }): Promise<void>;
  };
}

export class ExtensionSession {
  private messenger: Page | null = null;
  readonly browser: Browser;
  readonly context: BrowserContext;
  readonly downloadsDir: string;

  private constructor(
    private readonly chromium: ChromiumProcess,
    readonly worker: Worker,
    readonly extensionId: string,
  ) {
    this.browser = chromium.browser;
    this.context = chromium.context;
    this.downloadsDir = chromium.downloadsDir;
  }

  static async launch(build: Build | ExtensionFolder): Promise<ExtensionSession> {
    const folder = typeof build === 'object' ? build : null;
    const extensionPath = resolve(
      folder?.path ?? (build === 'e2e' ? '.output/chrome-mv3-e2e' : '.output/chrome-mv3'),
    );
    if (!existsSync(join(extensionPath, 'manifest.json'))) {
      throw new Error(
        folder
          ? `${extensionPath} has no manifest.json.`
          : `Build ${extensionPath} is missing. Run "npm run build:test-extensions".`,
      );
    }
    return ExtensionSession.attach(await startChromium(extensionPath, folder ?? {}));
  }

  /** The same browser once it has loaded the extension again, which starts a new worker. */
  afterReload(): Promise<ExtensionSession> {
    return ExtensionSession.attach(this.chromium, this.worker);
  }

  private static async attach(
    started: ChromiumProcess,
    previousWorker?: Worker,
  ): Promise<ExtensionSession> {
    const { context } = started;
    const worker = await until(
      async () => {
        for (const candidate of context.serviceWorkers()) {
          if (candidate === previousWorker) continue;
          const name = await candidate
            .evaluate(() => chrome.runtime.getManifest().name)
            .catch(() => null);
          if (name === 'MediaGrab') return candidate;
        }
        return null;
      },
      (value) => value != null,
      { what: 'the MediaGrab service worker', timeout: 20_000 },
    );
    if (!worker) throw new Error('MediaGrab service worker not found');
    const extension = new ExtensionSession(started, worker, new URL(worker.url()).host);
    // Open the page used for messaging now: opening a tab later would close the toolbar
    // popup (as it does for users), racing with what the popup is doing.
    extension.messenger = await extension.extensionPage('manager.html#settings');
    // Requests are answered once the background has started, which includes
    // registering the detector: pages opened earlier would not be scanned.
    const answered = await Promise.race([
      extension.send({ type: 'downloads/list' }).then(() => true),
      wait(20_000).then(() => false),
    ]);
    if (!answered) throw new Error('MediaGrab does not answer its own pages.');
    return extension;
  }

  /** Stops the browser; `graceful` quits it as a user would (see stopChromium). */
  close(options: { graceful?: boolean } = {}): Promise<void> {
    return stopChromium(this.chromium, options);
  }

  extensionUrl(path: string): string {
    return `chrome-extension://${this.extensionId}/${path}`;
  }

  async openPage(path: string): Promise<Page> {
    const page = await this.context.newPage();
    await page.goto(path.startsWith('http') ? path : `${SITE}${path}`);
    return page;
  }

  async extensionPage(path: string, viewport = { width: 1280, height: 900 }): Promise<Page> {
    const page = await this.context.newPage();
    await page.setViewportSize(viewport);
    await page.goto(this.extensionUrl(path));
    return page;
  }

  /** The browser tab id of a page (its URL must be visible to the extension). */
  async tabId(page: Page): Promise<number> {
    const url = page.url();
    const id = await until(
      () =>
        this.worker.evaluate(async (target) => {
          const tabs = await chrome.tabs.query({});
          return tabs.find((tab) => tab.url === target)?.id ?? null;
        }, url),
      (value) => value != null,
      { what: `tab id for ${url}`, timeout: 5000 },
    );
    return id as number;
  }

  /** Clicks the extension's toolbar button for a page's tab (grants activeTab, opens the popup). */
  async triggerAction(page: Page): Promise<void> {
    await page.bringToFront();
    const session = await this.browser.newBrowserCDPSession();
    try {
      const { targetInfos } = await session.send('Target.getTargets', {
        filter: [{ type: 'tab' }],
      });
      const target = targetInfos.find((info) => info.url === page.url());
      if (!target) throw new Error(`No tab target for ${page.url()}`);
      await session.send('Extensions.triggerAction', {
        id: this.extensionId,
        targetId: target.targetId,
      });
    } finally {
      await session.detach().catch(() => undefined);
    }
  }

  /** Sends a request to the service worker from one of MediaGrab's pages. */
  async send<T>(message: object): Promise<T> {
    if (!this.messenger || this.messenger.isClosed()) {
      this.messenger = await this.extensionPage('manager.html#settings');
    }
    return this.messenger.evaluate(
      (value) => chrome.runtime.sendMessage<object, T>(value),
      message,
    );
  }

  tabState(tabId: number): Promise<TabStateResponse> {
    return this.send<TabStateResponse>({ type: 'tab/state', tabId });
  }

  async waitForRecords(
    tabId: number,
    done: (records: MediaRecord[]) => boolean,
    timeout = 15_000,
  ): Promise<MediaRecord[]> {
    const state = await until(
      () => this.tabState(tabId),
      (value) => done(value.records),
      {
        timeout,
        what: `records in tab ${tabId}`,
      },
    );
    return state.records;
  }

  async jobs(): Promise<DownloadJob[]> {
    return (await this.send<{ jobs: DownloadJob[] }>({ type: 'downloads/list' })).jobs;
  }

  waitForJobs(done: (jobs: DownloadJob[]) => boolean, timeout = 30_000): Promise<DownloadJob[]> {
    return until(() => this.jobs(), done, { timeout, what: 'download jobs', interval: 250 });
  }

  async download(
    records: MediaRecord[],
    extra: Record<string, unknown> = {},
  ): Promise<DownloadJob[]> {
    const response = await this.send<{ jobs: DownloadJob[]; errors: Array<{ message: string }> }>({
      type: 'download/start',
      saveAs: false,
      items: records.map((record) => ({
        tabId: record.tabId,
        mediaId: record.id,
        variantUrl: null,
        stream: null,
        ...extra,
      })),
    });
    if (response.errors.length > 0)
      throw new Error(response.errors.map((error) => error.message).join('; '));
    return response.jobs;
  }

  /** Changes what the user can set for the extension on the browser's own extensions page. */
  async setInBrowser(change: {
    hostAccess?: 'ON_CLICK' | 'ON_ALL_SITES';
    incognitoAccess?: boolean;
  }): Promise<void> {
    const page = await this.extensionsPage();
    await page.evaluate(
      async ([extensionId, configuration]) => {
        const { developerPrivate } = chrome as unknown as ExtensionsPage;
        await developerPrivate.updateExtensionConfiguration({ extensionId, ...configuration });
      },
      [this.extensionId, change] as const,
    );
    await page.close();
  }

  /** MediaGrab's items in the browser's menu. Extensions cannot list them, but change those that exist. */
  menuItems(): Promise<string[]> {
    return this.worker.evaluate(async () => {
      const found: string[] = [];
      for (const id of ['save-media', 'save-link']) {
        await chrome.contextMenus.update(id, {}).then(
          () => found.push(id),
          () => undefined,
        );
      }
      return found;
    });
  }

  /** Clicks the reload arrow on the extension's card, which starts a new worker. */
  async reload(): Promise<ExtensionSession> {
    const page = await this.extensionsPage();
    await page.evaluate(async (extensionId) => {
      const { developerPrivate } = chrome as unknown as ExtensionsPage;
      await developerPrivate.reload(extensionId, { failQuietly: true });
    }, this.extensionId);
    await page.close();
    return this.afterReload();
  }

  /** The browser's own extensions page, in developer mode as unpacked extensions need it. */
  private async extensionsPage(): Promise<Page> {
    const page = await this.context.newPage();
    await page.goto('chrome://extensions');
    await page.evaluate(async () => {
      const { developerPrivate } = chrome as unknown as ExtensionsPage;
      await developerPrivate.updateProfileConfiguration({ inDeveloperMode: true });
    });
    return page;
  }

  /** Opens the popup UI as a page for a tab (for interaction with Playwright locators). */
  async popupFor(page: Page): Promise<Page> {
    const tabId = await this.tabId(page);
    return this.extensionPage(`popup.html?tab=${tabId}`, { width: 420, height: 580 });
  }

  /** Deep-merges plain data into the stored settings, as the Settings page would. */
  async updateSettings(changes: Record<string, unknown>): Promise<void> {
    if (!this.messenger || this.messenger.isClosed()) {
      this.messenger = await this.extensionPage('manager.html#settings');
    }
    await this.messenger.evaluate(async (patch) => {
      type Tree = Record<string, unknown>;
      const merge = (target: Tree, source: Tree): Tree => {
        for (const [key, value] of Object.entries(source)) {
          // Settings are plain data: never write through to an object's prototype.
          if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
          target[key] =
            value && typeof value === 'object' && !Array.isArray(value)
              ? merge((target[key] as Tree | undefined) ?? {}, value as Tree)
              : value;
        }
        return target;
      };
      const stored = ((await chrome.storage.local.get('settings')).settings ?? {}) as Tree;
      await chrome.storage.local.set({ settings: merge(stored, patch) });
    }, changes);
    await wait(300);
  }

  /**
   * The real toolbar popup (an extension popup view). Playwright does not
   * expose popup views as pages, so this talks to it over its DevTools target.
   */
  realPopup(): Promise<DevToolsTarget> {
    const url = this.extensionUrl('popup.html');
    return this.connectTarget((entry) => entry.url.startsWith(url), 'the toolbar popup target');
  }

  /** The service worker's DevTools target (e.g. for profiling it). */
  serviceWorkerTarget(): Promise<DevToolsTarget> {
    const url = this.worker.url();
    return this.connectTarget(
      (entry) => entry.type === 'service_worker' && entry.url === url,
      'the service worker target',
    );
  }

  private async connectTarget(
    matches: (entry: { type: string; url: string }) => boolean,
    what: string,
  ): Promise<DevToolsTarget> {
    const target = await until(
      async () => (await devToolsTargets(this.chromium.port)).find(matches) ?? null,
      (value) => value?.webSocketDebuggerUrl != null,
      { what },
    );
    return DevToolsTarget.connect(target?.webSocketDebuggerUrl ?? '');
  }

  /** Stops the extension service worker, as the browser does when it is idle. */
  async stopServiceWorker(): Promise<void> {
    const page = await this.context.newPage();
    const session = await this.context.newCDPSession(page);
    // Open pages of MediaGrab start it again at once: what counts is that it was stopped.
    const seen: string[] = [];
    session.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
      for (const version of versions) {
        if (version.scriptURL.startsWith(this.extensionUrl(''))) seen.push(version.runningStatus);
      }
    });
    await session.send('ServiceWorker.enable');
    await session.send('ServiceWorker.stopAllWorkers');
    await until(
      () => Promise.resolve(seen),
      (states) => states.includes('stopped'),
      { what: 'the service worker to stop', timeout: 10_000, interval: 50 },
    );
    await session.detach();
    await page.close();
    this.messenger = null;
  }
}

/** Minimal DevTools client for one target (the real toolbar popup, the service worker). */
export class DevToolsTarget {
  private nextId = 1;
  private readonly pending = new Map<number, (result: unknown) => void>();

  private constructor(private readonly socket: WebSocket) {
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data)) as {
        id?: number;
        result?: unknown;
        error?: unknown;
      };
      // Only replies to this client's own requests, whose ids it handed out.
      if (typeof message.id !== 'number' || !this.pending.has(message.id)) return;
      const settle = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (typeof settle === 'function') {
        settle(message.error ? { error: message.error } : message.result);
      }
    });
  }

  static connect(url: string): Promise<DevToolsTarget> {
    return new Promise((resolveTarget, reject) => {
      const socket = new WebSocket(url);
      socket.addEventListener('open', () => resolveTarget(new DevToolsTarget(socket)));
      socket.addEventListener('error', () =>
        reject(new Error(`Could not connect to the DevTools target ${url}`)),
      );
    });
  }

  send<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = this.nextId++;
    return new Promise((done) => {
      this.pending.set(id, (result) => done(result as T));
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate<T>(expression: string): Promise<T> {
    const response = await this.send<{ result: { value: T } }>('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    return response.result.value;
  }

  text(): Promise<string> {
    return this.evaluate<string>('document.body?.innerText ?? ""');
  }

  async screenshot(path: string): Promise<void> {
    const { data } = await this.send<{ data: string }>('Page.captureScreenshot', { format: 'png' });
    writeFileSync(path, Buffer.from(data, 'base64'));
  }

  close(): void {
    this.socket.close();
  }
}

export const test = base.extend<{ build: Build; mg: ExtensionSession }>({
  build: ['e2e', { option: true }],
  mg: async ({ build }, use) => {
    const session = await ExtensionSession.launch(build);
    await use(session);
    await session.close();
  },
});

export { expect } from '@playwright/test';
