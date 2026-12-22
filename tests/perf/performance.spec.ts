import { test, type BrowserContext, type CDPSession, type Page } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, release, totalmem, type as osType } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { TabStateResponse } from '../../src/core/api';
import {
  ExtensionSession,
  listFiles,
  SITE,
  startChromium,
  stopChromium,
  until,
  type DevToolsTarget,
} from '../e2e/harness';

/**
 * Reproducible performance measurements: `npm run perf`.
 *
 * Every run starts Chromium with a fresh profile and loads
 * tests/fixtures/site/perf.html (600 images, 40 videos, 2,000 links, then 300
 * more images one second after load) in three set-ups, interleaved:
 *
 *  - baseline:  Chromium without MediaGrab
 *  - installed: the shipped build with its default permissions (no site access);
 *               afterwards the toolbar button is clicked to scan the page once
 *  - automatic: the test build, which may access the fixture site, so MediaGrab
 *               detects automatically as it does on a site the user allowed
 *
 * CPU time is read from V8 CPU profiles of the page and of the service worker
 * and attributed to MediaGrab by script origin. Results are written to
 * test-results/performance/. Nothing here is estimated.
 */

// Page load times in a fresh profile vary a lot from run to run (with or without
// any extension), so several runs are needed to compare set-ups at all.
const RUNS = Number(process.env.PERF_RUNS ?? 10);
/** They also fall into two groups, fast and slow, so one load per run says little. */
const PLAIN_LOADS = 5;
/** Observation window after the late images were inserted (covers MediaGrab's debouncing). */
const SETTLE_MS = 4000;
const OUT = join('test-results', 'performance');

type Scenario = 'baseline' | 'installed' | 'automatic';
type Metrics = Record<string, number>;

interface ProfileNode {
  id: number;
  callFrame: { functionName: string; url: string };
  children?: number[];
}
interface CpuProfile {
  nodes: ProfileNode[];
  samples?: number[];
  timeDeltas?: number[];
}

/** Milliseconds of profile samples for which `counts` holds (given the sample's stack). */
function profileMs(profile: CpuProfile, counts: (stack: ProfileNode[]) => boolean): number {
  const byId = new Map(profile.nodes.map((node) => [node.id, node]));
  const parent = new Map<number, number>();
  for (const node of profile.nodes)
    for (const child of node.children ?? []) parent.set(child, node.id);
  const memo = new Map<number, boolean>();
  const samples = profile.samples ?? [];
  const deltas = profile.timeDeltas ?? [];
  let micros = 0;
  samples.forEach((id, index) => {
    let hit = memo.get(id);
    if (hit === undefined) {
      const stack: ProfileNode[] = [];
      for (let at: number | undefined = id; at !== undefined; at = parent.get(at)) {
        const node = byId.get(at);
        if (node) stack.push(node);
      }
      hit = counts(stack);
      memo.set(id, hit);
    }
    // A sample lasts until the next one is taken.
    if (hit) micros += deltas[index + 1] ?? 0;
  });
  return micros / 1000;
}

const fromOrigin = (origin: string) => (stack: ProfileNode[]) =>
  stack.some((node) => node.callFrame.url.startsWith(origin));
const notIdle = (stack: ProfileNode[]) => stack[0]?.callFrame.functionName !== '(idle)';

/** What the profiling helpers need from a page session or a raw DevTools target. */
interface Target {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
}

function pageTarget(session: CDPSession): Target {
  return { send: (method, params) => session.send(method as never, params as never) };
}

async function startProfiling(target: Target): Promise<void> {
  await target.send('Profiler.enable');
  await target.send('Profiler.setSamplingInterval', { interval: 100 });
  await target.send('Profiler.start');
}

async function stopProfiling(target: Target): Promise<CpuProfile> {
  const { profile } = (await target.send('Profiler.stop')) as { profile?: CpuProfile };
  if (!profile) throw new Error('No CPU profile was recorded');
  return profile;
}

async function heapMb(target: Target): Promise<number> {
  await target.send('HeapProfiler.collectGarbage');
  const { usedSize } = (await target.send('Runtime.getHeapUsage')) as { usedSize?: number };
  if (typeof usedSize !== 'number') throw new Error('Could not read the JS heap size');
  return usedSize / 1048576;
}

/**
 * Load timing with no DevTools tooling attached: an attached profiler changes
 * how long page loads take, so timing and profiling use separate loads.
 */
async function plainLoads(context: BrowserContext): Promise<Metrics> {
  for (const open of context.pages()) {
    if (open.url().startsWith('chrome-extension://')) await open.close();
  }
  const loads: Array<{ loadMs: number; domContentLoadedMs: number }> = [];
  for (let load = 0; load < PLAIN_LOADS; load++) {
    const page = await context.newPage();
    await page.goto(`${SITE}/empty.html`);
    await page.goto(`${SITE}/perf.html`);
    loads.push(
      await page.evaluate(() => {
        const [navigation] = performance.getEntriesByType(
          'navigation',
        ) as PerformanceNavigationTiming[];
        return {
          loadMs: navigation?.loadEventEnd ?? 0,
          domContentLoadedMs: navigation?.domContentLoadedEventEnd ?? 0,
        };
      }),
    );
    await page.close();
    // Let MediaGrab finish with that page before the next load starts.
    await new Promise((done) => setTimeout(done, load < PLAIN_LOADS - 1 ? 500 : 2000));
  }
  return {
    loadMs: summarise(loads.map((load) => load.loadMs)).median,
    domContentLoadedMs: summarise(loads.map((load) => load.domContentLoadedMs)).median,
  };
}

/** Loads perf.html under the CPU profiler and measures it from the page's point of view. */
async function loadHeavyPage(
  context: BrowserContext,
  extensionOrigin: string | null,
  worker: DevToolsTarget | null,
): Promise<{ page: Page; cdp: Target; metrics: Metrics; timeOrigin: number }> {
  // Only the measured page and, if installed, MediaGrab's service worker run.
  for (const open of context.pages()) {
    if (open.url().startsWith('chrome-extension://')) await open.close();
  }
  const page = await context.newPage();
  await page.addInitScript(() => {
    const tasks: Array<[number, number]> = [];
    Object.assign(window, { __longTasks: tasks });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) tasks.push([entry.startTime, entry.duration]);
    }).observe({ type: 'longtask', buffered: true });
  });
  // A page of the same site first, so the profiler runs in the renderer process
  // that then renders perf.html.
  await page.goto(`${SITE}/empty.html`);
  const cdp = pageTarget(await context.newCDPSession(page));
  await startProfiling(cdp);
  if (worker) await startProfiling(worker);
  await page.goto(`${SITE}/perf.html`);
  await page.evaluate(() => (window as unknown as { perfInserted: Promise<boolean> }).perfInserted);
  await page.waitForTimeout(SETTLE_MS);
  const profile = await stopProfiling(cdp);
  const workerProfile = worker ? await stopProfiling(worker) : null;

  const timing = await page.evaluate(() => ({
    timeOrigin: performance.timeOrigin,
    longTasks: (window as unknown as { __longTasks: Array<[number, number]> }).__longTasks,
  }));
  const pageScriptMs = profileMs(profile, fromOrigin(`${SITE}/perf.html`));
  // The page's own script builds ~3,000 elements; if the profile has none of it,
  // the profiler missed the load and the numbers would be meaningless.
  if (pageScriptMs <= 0) throw new Error('The CPU profile does not cover the page load');
  const metrics: Metrics = {
    longTasks: timing.longTasks.length,
    blockingMs: timing.longTasks.reduce((sum, [, duration]) => sum + Math.max(0, duration - 50), 0),
    pageScriptMs,
    mediagrabPageMs: extensionOrigin ? profileMs(profile, fromOrigin(extensionOrigin)) : 0,
    pageHeapMb: await heapMb(cdp),
  };
  if (worker && workerProfile) {
    metrics.workerBusyMs = profileMs(workerProfile, notIdle);
    metrics.workerHeapMb = await heapMb(worker);
  }
  return { page, cdp, metrics, timeOrigin: timing.timeOrigin };
}

/** Waits until MediaGrab has recorded media for the tab and the count stopped changing. */
async function settledRecords(mg: ExtensionSession, tabId: number): Promise<TabStateResponse> {
  let previous = -1;
  let stableSince = Date.now();
  return until(
    () => mg.tabState(tabId),
    (state) => {
      if (state.records.length !== previous) {
        previous = state.records.length;
        stableSince = Date.now();
        return false;
      }
      return state.records.length > 0 && Date.now() - stableSince >= 1500;
    },
    { timeout: 30_000, interval: 250, what: `settled records in tab ${tabId}` },
  );
}

function detectionSpan(state: TabStateResponse, from: number): { first: number; last: number } {
  const times = state.records.map((record) => record.detectedAt);
  return { first: Math.min(...times) - from, last: Math.max(...times) - from };
}

/** Opens the popup for a tab and returns when its first media row appeared (ms after navigation). */
async function popupFirstRow(mg: ExtensionSession, tabId: number): Promise<number> {
  const popup = await mg.context.newPage();
  await popup.setViewportSize({ width: 420, height: 580 });
  await popup.addInitScript(() => {
    const observer = new MutationObserver(() => {
      if (document.querySelector('ul[aria-label="Detected media"] li')) {
        Object.assign(window, { __firstRow: performance.now() });
        observer.disconnect();
      }
    });
    observer.observe(document, { childList: true, subtree: true });
  });
  await popup.goto(mg.extensionUrl(`popup.html?tab=${tabId}`));
  const handle = await popup.waitForFunction(
    () => (window as unknown as { __firstRow?: number }).__firstRow,
    undefined,
    { timeout: 20_000 },
  );
  const firstRow = (await handle.jsonValue()) as number;
  await popup.close();
  return firstRow;
}

async function runBaseline(): Promise<Metrics> {
  const chromium = await startChromium(null);
  try {
    const timing = await plainLoads(chromium.context);
    const { metrics } = await loadHeavyPage(chromium.context, null, null);
    return { ...timing, ...metrics };
  } finally {
    await stopChromium(chromium);
  }
}

async function runInstalled(): Promise<Metrics> {
  const mg = await ExtensionSession.launch('standard');
  try {
    const timing = await plainLoads(mg.context);
    const worker = await mg.serviceWorkerTarget();
    const origin = mg.extensionUrl('');
    const loaded = await loadHeavyPage(mg.context, origin, worker);
    const { page, cdp } = loaded;
    const metrics = { ...timing, ...loaded.metrics };

    // Then a scan on request: the user clicks the toolbar button on that page.
    // Reopen the harness's messaging page first: opening a tab later would close
    // the popup, as it does for users.
    await mg.jobs();
    await page.bringToFront();
    await startProfiling(cdp);
    await startProfiling(worker);
    const clickedAt = Date.now();
    await mg.triggerAction(page);
    const state = await settledRecords(mg, await mg.tabId(page));
    const span = detectionSpan(state, clickedAt);
    metrics.scanFirstMs = span.first;
    metrics.scanLastMs = span.last;
    metrics.scanRecords = state.records.length;
    metrics.scanPageMs = profileMs(await stopProfiling(cdp), fromOrigin(origin));
    metrics.scanWorkerBusyMs = profileMs(await stopProfiling(worker), notIdle);
    worker.close();
    return metrics;
  } finally {
    await mg.close();
  }
}

async function runAutomatic(): Promise<Metrics> {
  const mg = await ExtensionSession.launch('e2e');
  try {
    const timing = await plainLoads(mg.context);
    const worker = await mg.serviceWorkerTarget();
    const loaded = await loadHeavyPage(mg.context, mg.extensionUrl(''), worker);
    const { page, timeOrigin } = loaded;
    const metrics = { ...timing, ...loaded.metrics };
    worker.close();
    const tabId = await mg.tabId(page);
    const state = await settledRecords(mg, tabId);
    const span = detectionSpan(state, timeOrigin);
    metrics.autoFirstMs = span.first;
    metrics.autoLastMs = span.last;
    metrics.autoRecords = state.records.length;

    metrics.popupWarmMs = await popupFirstRow(mg, tabId);
    // Close MediaGrab's pages so nothing wakes the worker, then stop it as the
    // browser does when it has been idle.
    for (const open of mg.context.pages()) {
      if (open.url().startsWith('chrome-extension://')) await open.close();
    }
    await mg.stopServiceWorker();
    await page.waitForTimeout(1000);
    metrics.popupColdMs = await popupFirstRow(mg, tabId);
    return metrics;
  } finally {
    await mg.close();
  }
}

function summarise(values: number[]): { median: number; min: number; max: number } {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 1
      ? (sorted[middle] ?? 0)
      : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
  return { median, min: sorted[0] ?? 0, max: sorted.at(-1) ?? 0 };
}

function sizes(): Array<{ file: string; raw: number; gzip: number }> {
  const root = join('.output', 'chrome-mv3');
  const files = listFiles(root);
  const background = files.filter((path) => /background-[^/\\]*\.js$/.test(path));
  const sizeOf = (paths: string[]) => {
    const contents = paths.map((path) => readFileSync(path));
    return {
      raw: contents.reduce((sum, data) => sum + data.length, 0),
      gzip: contents.reduce((sum, data) => sum + gzipSync(data, { level: 9 }).length, 0),
    };
  };
  return [
    { file: 'detector.js (runs in web pages)', ...sizeOf([join(root, 'detector.js')]) },
    { file: 'Background script (service worker)', ...sizeOf(background) },
    { file: 'Whole extension', ...sizeOf(files) },
  ];
}

const LABELS: Array<[key: string, label: string, unit: string]> = [
  ['domContentLoadedMs', `DOMContentLoaded (median of ${PLAIN_LOADS} loads)`, 'ms'],
  ['loadMs', `Load event (median of ${PLAIN_LOADS} loads)`, 'ms'],
  ['longTasks', 'Long tasks (over 50 ms)', ''],
  ['blockingMs', 'Total blocking time', 'ms'],
  ['pageScriptMs', "CPU time of the page's own script", 'ms'],
  ['mediagrabPageMs', "MediaGrab CPU time on the page's main thread", 'ms'],
  ['pageHeapMb', 'Page JS heap after garbage collection', 'MB'],
  ['workerBusyMs', 'Service worker busy time', 'ms'],
  ['workerHeapMb', 'Service worker JS heap after garbage collection', 'MB'],
  ['autoFirstMs', 'Navigation start to first media recorded', 'ms'],
  ['autoLastMs', 'Navigation start to last media recorded', 'ms'],
  ['autoRecords', 'Media items kept for the tab', ''],
  ['popupWarmMs', 'Popup: first media row, service worker running', 'ms'],
  ['popupColdMs', 'Popup: first media row, service worker stopped by the browser', 'ms'],
  ['scanFirstMs', 'Toolbar click to first media recorded', 'ms'],
  ['scanLastMs', 'Toolbar click to last media recorded', 'ms'],
  ['scanRecords', 'Media items kept for the tab', ''],
  ['scanPageMs', "MediaGrab CPU time on the page's main thread during the scan", 'ms'],
  ['scanWorkerBusyMs', 'Service worker busy time during the scan', 'ms'],
];

const format = (value: number, unit: string) =>
  unit === 'MB' ? `${value.toFixed(1)} MB` : unit === 'ms' ? `${Math.round(value)} ms` : `${value}`;

function report(results: Record<Scenario, Metrics[]>, browserVersion: string): string {
  const cell = (scenario: Scenario, key: string, unit: string) => {
    const values = results[scenario].map((run) => run[key]).filter((v) => v !== undefined);
    if (values.length === 0) return 'n/a';
    const { median, min, max } = summarise(values);
    return min === max
      ? format(median, unit)
      : `${format(median, unit)} (${format(min, unit)} to ${format(max, unit)})`;
  };
  const table = (title: string, keys: string[], scenarios: Scenario[], headings: string[]) => {
    const rows = LABELS.filter(([key]) => keys.includes(key)).map(
      ([key, label, unit]) =>
        `| ${label} | ${scenarios.map((scenario) => cell(scenario, key, unit)).join(' | ')} |`,
    );
    return [
      `### ${title}`,
      '',
      `| Measurement | ${headings.join(' | ')} |`,
      `| --- | ${headings.map(() => '---:').join(' | ')} |`,
      ...rows,
      '',
    ].join('\n');
  };
  const cpu = cpus()[0];
  return [
    `Measured ${new Date().toISOString().slice(0, 10)} with \`npm run perf\`: ${RUNS} runs per set-up, each in a fresh browser profile. Values are medians, with the range across runs in brackets.`,
    '',
    `- Browser: Chromium ${browserVersion} (headless), installed by Playwright`,
    `- System: ${osType()} ${release()}, ${cpu?.model.trim() ?? 'unknown CPU'} (${cpus().length} logical cores), ${Math.round(totalmem() / 1073741824)} GB RAM`,
    `- Node.js ${process.version}`,
    '',
    table(
      'Loading the heavy page',
      [
        'domContentLoadedMs',
        'loadMs',
        'longTasks',
        'blockingMs',
        'pageScriptMs',
        'mediagrabPageMs',
        'pageHeapMb',
        'workerBusyMs',
        'workerHeapMb',
      ],
      ['baseline', 'installed', 'automatic'],
      ['Without MediaGrab', 'Installed, no site access', 'Automatic detection'],
    ),
    table(
      'Automatic detection on an allowed site',
      ['autoFirstMs', 'autoLastMs', 'autoRecords', 'popupWarmMs', 'popupColdMs'],
      ['automatic'],
      ['Automatic detection'],
    ),
    table(
      'Scanning on request (no site access, toolbar button clicked)',
      ['scanFirstMs', 'scanLastMs', 'scanRecords', 'scanPageMs', 'scanWorkerBusyMs'],
      ['installed'],
      ['Installed, no site access'],
    ),
    '### Package size',
    '',
    '| File | Size | Gzip |',
    '| --- | ---: | ---: |',
    ...sizes().map(
      ({ file, raw, gzip }) =>
        `| ${file} | ${(raw / 1024).toFixed(1)} KB | ${(gzip / 1024).toFixed(1)} KB |`,
    ),
    '',
  ].join('\n');
}

test('measure MediaGrab on a heavy page', async () => {
  test.setTimeout(RUNS * 3 * 60_000);
  const results: Record<Scenario, Metrics[]> = { baseline: [], installed: [], automatic: [] };
  for (let run = 0; run < RUNS; run++) {
    results.baseline.push(await runBaseline());
    results.installed.push(await runInstalled());
    results.automatic.push(await runAutomatic());
  }
  const probe = await startChromium(null);
  const version = probe.browser.version();
  await stopChromium(probe);

  mkdirSync(OUT, { recursive: true });
  writeFileSync(
    join(OUT, 'results.json'),
    JSON.stringify({ runs: RUNS, version, results }, null, 2),
  );
  const summary = report(results, version);
  writeFileSync(join(OUT, 'summary.md'), summary);
  console.info(summary);
});
