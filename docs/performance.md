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

In each run the page is loaded six times:

1. **Five timing loads**, with nothing attached: `DOMContentLoaded` and the load
   event from the Navigation Timing API. The median of the five counts. DevTools
   profiling changes page-load timing, so it is kept out of these loads.
2. **One profiled load**, under the V8 CPU profiler (sampling every 0.1 ms) for the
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

Measured 2026-12-22 with `npm run perf`: 10 runs per set-up, each in a fresh browser profile. Values are medians, with the range across runs in brackets.

- Browser: Chromium 159.0.8154.6 (headless), installed by Playwright
- System: Windows_NT 10.0.26300, AMD Ryzen 9 9950X3D 16-Core Processor (32 logical cores), 31 GB RAM
- Node.js v24.18.0

#### Loading the heavy page

| Measurement                                     |         Without MediaGrab | Installed, no site access |       Automatic detection |
| ----------------------------------------------- | ------------------------: | ------------------------: | ------------------------: |
| DOMContentLoaded (median of 5 loads)            |  105 ms (36 ms to 113 ms) |  121 ms (93 ms to 141 ms) |  121 ms (96 ms to 140 ms) |
| Load event (median of 5 loads)                  |  248 ms (94 ms to 442 ms) |  145 ms (94 ms to 513 ms) |  161 ms (97 ms to 509 ms) |
| Long tasks (over 50 ms)                         |                0 (0 to 1) |                         0 |                         0 |
| Total blocking time                             |      0 ms (0 ms to 34 ms) |                      0 ms |                      0 ms |
| CPU time of the page's own script               |    23 ms (14 ms to 40 ms) |    18 ms (11 ms to 22 ms) |    20 ms (14 ms to 28 ms) |
| MediaGrab CPU time on the page's main thread    |                      0 ms |                      0 ms |    53 ms (45 ms to 74 ms) |
| Page JS heap after garbage collection           | 2.3 MB (2.3 MB to 2.8 MB) | 2.7 MB (2.3 MB to 2.7 MB) | 3.4 MB (3.0 MB to 3.7 MB) |
| Service worker busy time                        |                       n/a |       0 ms (0 ms to 7 ms) |  118 ms (97 ms to 178 ms) |
| Service worker JS heap after garbage collection |                       n/a | 1.9 MB (1.9 MB to 1.9 MB) | 2.5 MB (2.5 MB to 2.6 MB) |

#### Automatic detection on an allowed site

| Measurement                                                   |          Automatic detection |
| ------------------------------------------------------------- | ---------------------------: |
| Navigation start to first media recorded                      |    224 ms (187 ms to 289 ms) |
| Navigation start to last media recorded                       | 1343 ms (1271 ms to 1816 ms) |
| Media items kept for the tab                                  |                          400 |
| Popup: first media row, service worker running                |    191 ms (167 ms to 255 ms) |
| Popup: first media row, service worker stopped by the browser |    193 ms (168 ms to 273 ms) |

#### Scanning on request (no site access, toolbar button clicked)

| Measurement                                                  | Installed, no site access |
| ------------------------------------------------------------ | ------------------------: |
| Toolbar click to first media recorded                        | 453 ms (388 ms to 493 ms) |
| Toolbar click to last media recorded                         | 494 ms (440 ms to 836 ms) |
| Media items kept for the tab                                 |                       400 |
| MediaGrab CPU time on the page's main thread during the scan |    35 ms (29 ms to 41 ms) |
| Service worker busy time during the scan                     |   98 ms (87 ms to 132 ms) |

#### Package size

| File                               |     Size |     Gzip |
| ---------------------------------- | -------: | -------: |
| detector.js (runs in web pages)    |  28.7 KB |   9.7 KB |
| Background script (service worker) | 181.9 KB |  55.0 KB |
| Whole extension                    | 903.7 KB | 391.9 KB |

## What the numbers show

- **Installed but not given access, MediaGrab runs no code in the page** (0 ms),
  and its service worker stays idle while the page loads. The median
  `DOMContentLoaded` was 16 ms later than without it, less than the loads
  differ among themselves.
- **Automatic detection on a very heavy page used about 53 ms of the page's
  main-thread time in total**, in slices of at most 8 ms. The page's own script,
  which builds the 2,940 elements, used about 20 ms. The page's JavaScript heap
  was about 1 MB larger than without MediaGrab.
- **Load times** fall into two groups, with and without any extension, so
  their medians move by more than MediaGrab's share. A separate comparison with
  30 loads per set-up, interleaved, gave a median `DOMContentLoaded` of 93 ms
  without MediaGrab and 117 ms with automatic detection: on this page, watching
  costs about 20 ms. Version 1.0.0 took 114 ms in the same comparison, so this
  has not changed.
- **Long tasks:** no run with MediaGrab installed had one.
- **The service worker** spent about 118 ms classifying and storing what the
  page reported and kept a 2.5 MB heap with 400 items for the tab, the cap
  that bounds memory on pages like this.
- **Detection kept up with the page:** the detector starts with the page. First
  results came about 0.2 seconds after navigation, and everything, including the
  images inserted after one second, was recorded by about 1.3 seconds.
- **Scanning on request** found the page's first media about 0.45 seconds after
  the click, and all of it about 0.5 seconds after it.
- **The popup** showed its first media row about 190 ms after opening, whether or
  not the browser had stopped the idle service worker before.

## Reproducing

```sh
npx playwright install chromium   # once
npm run build:test-extensions
npm run perf                      # about 10 minutes; PERF_RUNS=3 for a quicker run
```

Results are written to `test-results/performance/summary.md` (the tables
above) and `results.json` (every run). Absolute numbers depend on the machine;
compare set-ups measured in the same run.

Notes:

- Loads in a fresh profile vary a lot between runs, with or without any
  extension, which is why each set-up is measured in ten fresh profiles and
  ranges are shown.
- The CPU profiler slows page loads down and makes them more variable, so load
  timing comes from separate loads with no DevTools tooling attached.
- The test build used for automatic detection is the shipped build plus access
  to the fixture site; the end-to-end tests check that every other file is
  identical.
