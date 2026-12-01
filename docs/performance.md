# Performance

MediaGrab's performance is measured, not estimated. `npm run perf` runs the
measurements below in real Chromium; the numbers on this page are copied
unedited from one such run, and the raw values of every run are written to
`test-results/performance/results.json`.

## How it is measured

`tests/perf/performance.spec.ts` loads
[`perf.html`](../tests/fixtures/site/perf.html), a deliberately heavy page:
600 images, 40 videos and 2,000 links (200 of them to audio files), plus 300
more images inserted one second after load. Each run starts Chromium with a
fresh profile, in three set-ups, interleaved run by run:

- **Without MediaGrab**: no extension at all.
- **Installed, no site access**: the shipped build with its default
  permissions. MediaGrab cannot read the page, so this shows the cost of
  merely having it installed. Afterwards the toolbar button is clicked to scan
  the page once (`activeTab`).
- **Automatic detection**: the test build, which may access the fixture site,
  so MediaGrab watches the page as it does on a site the user allowed.

In each run the page is loaded twice:

1. **Timing load**, with nothing attached: `DOMContentLoaded` and the load
   event from the Navigation Timing API. DevTools profiling changes page-load
   timing, so it is kept out of this load.
2. **Profiled load**, under the V8 CPU profiler (sampling every 0.1 ms) for the
   page and for MediaGrab's service worker, observed for four seconds after the
   late images were inserted:
   - MediaGrab's CPU time on the page's main thread: profile samples whose
     call stack contains MediaGrab's scripts (`chrome-extension://…`),
     including the browser functions they call;
   - long tasks (over 50 ms) and total blocking time, from a
     `PerformanceObserver` installed before the page's own scripts;
   - the page's and the service worker's JavaScript heap after a forced
     garbage collection;
   - the service worker's busy (non-idle) time.

Detection timing uses MediaGrab's own timestamps for each recorded item,
compared with the page's navigation start or the moment of the click (same
system clock). Popup timing opens the popup page for the tab and records when
the first media row is rendered, once with the service worker running and once
after the browser stopped it (the stop is confirmed through the DevTools
protocol before the popup opens).

## Results

Measured 2026-12-01 with `npm run perf`: 10 runs per set-up, each in a fresh browser profile. Values are medians, with the range across runs in brackets.

- Browser: Chromium 159.0.8154.6 (headless), installed by Playwright
- System: Windows_NT 10.0.26300, AMD Ryzen 7 7700X 8-Core Processor (16 logical cores), 31 GB RAM
- Node.js v24.18.0

#### Loading the heavy page

| Measurement                                     |         Without MediaGrab | Installed, no site access |       Automatic detection |
| ----------------------------------------------- | ------------------------: | ------------------------: | ------------------------: |
| DOMContentLoaded (no profiler attached)         |    25 ms (21 ms to 51 ms) |   30 ms (27 ms to 105 ms) |    27 ms (24 ms to 36 ms) |
| Load event (no profiler attached)               |    33 ms (27 ms to 79 ms) |   37 ms (32 ms to 106 ms) |    35 ms (32 ms to 46 ms) |
| Long tasks (over 50 ms)                         |                         0 |                         0 |                0 (0 to 1) |
| Total blocking time                             |                      0 ms |                      0 ms |      0 ms (0 ms to 34 ms) |
| CPU time of the page's own script               |     11 ms (9 ms to 16 ms) |    12 ms (11 ms to 15 ms) |     11 ms (9 ms to 17 ms) |
| MediaGrab CPU time on the page's main thread    |                      0 ms |                      0 ms |    41 ms (30 ms to 49 ms) |
| Page JS heap after garbage collection           | 2.7 MB (2.7 MB to 2.7 MB) | 2.7 MB (2.7 MB to 2.7 MB) | 3.5 MB (3.5 MB to 3.6 MB) |
| Service worker busy time                        |                       n/a |                      0 ms |   88 ms (60 ms to 116 ms) |
| Service worker JS heap after garbage collection |                       n/a | 1.7 MB (1.7 MB to 1.7 MB) | 2.3 MB (2.2 MB to 2.3 MB) |

#### Automatic detection on an allowed site

| Measurement                                                   |          Automatic detection |
| ------------------------------------------------------------- | ---------------------------: |
| Navigation start to first media recorded                      |    586 ms (143 ms to 719 ms) |
| Navigation start to last media recorded                       | 1304 ms (1260 ms to 1727 ms) |
| Media items kept for the tab                                  |                          400 |
| Popup: first media row, service worker running                |    128 ms (113 ms to 157 ms) |
| Popup: first media row, service worker stopped by the browser |    148 ms (127 ms to 233 ms) |

#### Scanning on request (no site access, toolbar button clicked)

| Measurement                                                  | Installed, no site access |
| ------------------------------------------------------------ | ------------------------: |
| Toolbar click to first media recorded                        | 340 ms (321 ms to 393 ms) |
| Toolbar click to last media recorded                         | 396 ms (355 ms to 669 ms) |
| Media items kept for the tab                                 |                       400 |
| MediaGrab CPU time on the page's main thread during the scan |    18 ms (15 ms to 26 ms) |
| Service worker busy time during the scan                     |    63 ms (51 ms to 76 ms) |

#### Package size

| File                            |     Size |     Gzip |
| ------------------------------- | -------: | -------: |
| detector.js (runs in web pages) |  19.8 KB |   6.6 KB |
| background.js (service worker)  | 159.2 KB |  47.7 KB |
| Whole extension                 | 808.6 KB | 361.6 KB |

## What the numbers show

- **Installed but not given access, MediaGrab costs nothing measurable.** It
  ran no code in the page (0 ms) and its service worker stayed idle while the
  page loaded. Load timings with and without it are within the run-to-run
  spread.
- **Automatic detection on a very heavy page used about 41 ms of the page's
  main-thread time in total**, in slices of at most 8 ms. The page's own script, which builds the 2,940 elements, used
  about 11 ms. The page's JavaScript heap grew by 0.8 MB.
- **Long tasks:** none in nine of ten runs with automatic detection; one run
  had a single long task (34 ms of blocking time). The long-task API does not
  say which script caused it.
- **The service worker** spent about 88 ms classifying and storing what the
  page reported and kept a 2.3 MB heap with 400 items for the tab, the cap
  that bounds memory on pages like this.
- **Detection kept up with the page:** first results about 0.6 seconds after
  navigation (the detector starts when the page becomes idle), and everything,
  including the images inserted after one second, recorded by about 1.3
  seconds.
- **Scanning on request** found the page's media about 0.34 seconds after the
  click.
- **The popup** showed its first media row about 130 ms after opening, and
  about 150 ms when the browser had stopped the idle service worker and it had
  to start again and restore its state.

## Reproducing

```sh
npx playwright install chromium   # once
npm run build:test-extensions
npm run perf                      # about 8 minutes; PERF_RUNS=3 for a quicker run
```

Results are written to `test-results/performance/summary.md` (the tables
above) and `results.json` (every run). Absolute numbers depend on the machine;
compare set-ups measured in the same run.

Notes:

- Loads in a fresh profile vary a lot between runs, with or without any
  extension, which is why each set-up is measured in ten fresh profiles and
  ranges are shown.
- The CPU profiler slows page loads down and makes them more variable, so load
  timing comes from a separate load with no DevTools tooling attached.
- The test build used for automatic detection is the shipped build plus access
  to the fixture site; the end-to-end tests check that every other file is
  identical.
