# Performance

MediaGrab's performance is measured, not estimated. `npm run perf` runs the
measurements below in real Chromium; the numbers under [Results](#results) are
copied unedited from one such run, and the raw values of every run are written to
`test-results/performance/results.json`. The two sections after them were measured
separately.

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

Measured 2026-12-26 with `npm run perf`: 10 runs per set-up, each in a fresh browser profile. Values are medians, with the range across runs in brackets.

- Browser: Chromium 161.0.8219.4 (headless), installed by Playwright
- System: Windows_NT 10.0.26300, AMD Ryzen 9 9950X3D 16-Core Processor (32 logical cores), 61 GB RAM
- Node.js v24.18.0

#### Loading the heavy page

| Measurement                                     |         Without MediaGrab | Installed, no site access |       Automatic detection |
| ----------------------------------------------- | ------------------------: | ------------------------: | ------------------------: |
| DOMContentLoaded (median of 5 loads)            |    22 ms (17 ms to 52 ms) |    57 ms (51 ms to 74 ms) |    65 ms (61 ms to 75 ms) |
| Load event (median of 5 loads)                  |   58 ms (53 ms to 270 ms) |    58 ms (51 ms to 76 ms) |    66 ms (62 ms to 77 ms) |
| Long tasks (over 50 ms)                         |                         0 |                         0 |                         0 |
| Total blocking time                             |                      0 ms |                      0 ms |                      0 ms |
| CPU time of the page's own script               |       8 ms (8 ms to 9 ms) |      9 ms (7 ms to 11 ms) |       8 ms (7 ms to 9 ms) |
| MediaGrab CPU time on the page's main thread    |                      0 ms |                      0 ms |    41 ms (37 ms to 52 ms) |
| Page JS heap after garbage collection           | 2.8 MB (2.8 MB to 2.9 MB) | 2.8 MB (2.8 MB to 2.9 MB) | 4.2 MB (4.1 MB to 4.2 MB) |
| Service worker busy time                        |                       n/a |                      0 ms |    80 ms (53 ms to 95 ms) |
| Service worker JS heap after garbage collection |                       n/a | 2.1 MB (2.1 MB to 2.1 MB) | 3.1 MB (3.1 MB to 3.2 MB) |

#### Automatic detection on an allowed site

| Measurement                                                   |          Automatic detection |
| ------------------------------------------------------------- | ---------------------------: |
| Navigation start to first media recorded                      |     104 ms (96 ms to 121 ms) |
| Navigation start to last media recorded                       | 1219 ms (1148 ms to 1279 ms) |
| Media items kept for the tab                                  |                          400 |
| Popup: first media row, service worker running                |      77 ms (68 ms to 108 ms) |
| Popup: first media row, service worker stopped by the browser |      76 ms (73 ms to 127 ms) |

#### Scanning on request (no site access, toolbar button clicked)

| Measurement                                                  | Installed, no site access |
| ------------------------------------------------------------ | ------------------------: |
| Toolbar click to first media recorded                        | 337 ms (331 ms to 366 ms) |
| Toolbar click to last media recorded                         | 383 ms (372 ms to 734 ms) |
| Media items kept for the tab                                 |                       400 |
| MediaGrab CPU time on the page's main thread during the scan |    27 ms (24 ms to 32 ms) |
| Service worker busy time during the scan                     |   78 ms (70 ms to 104 ms) |

#### Package size

| File                               |     Size |     Gzip |
| ---------------------------------- | -------: | -------: |
| detector.js (runs in web pages)    |  52.6 KB |  17.7 KB |
| Background script (service worker) | 227.4 KB |  70.8 KB |
| Whole extension                    | 998.1 KB | 425.3 KB |

## What the numbers show

- **Installed but not given access, MediaGrab runs no code in the page** (0 ms),
  and its service worker stays idle while the page loads.
- **Automatic detection on a very heavy page used about 41 ms of the page's
  main-thread time in total**, in slices of at most 8 ms. The page's own script,
  which builds the 2,940 elements, used about 8 ms. The page's JavaScript heap
  was about 1.3 MB larger than without MediaGrab.
- **Load times:** `DOMContentLoaded` comes later with any extension that watches
  network requests, the load event does not: see
  [below](#what-watching-the-network-costs). MediaGrab's own share, the difference
  between installed and automatic detection, is about 8 ms on this page.
- **Long tasks:** there were none, with or without MediaGrab.
- **The service worker** spent about 80 ms classifying and storing what the
  page reported and kept a 3.1 MB heap with 400 items for the tab, the cap
  that bounds memory on pages like this.
- **Detection kept up with the page:** the detector starts with the page. First
  results came about 0.1 seconds after navigation, and everything, including the
  images inserted after one second, was recorded by about 1.2 seconds.
- **Scanning on request** found the page's first media about 0.3 seconds after
  the click, and all of it about 0.4 seconds after it.
- **The popup** showed its first media row about 77 ms after opening, whether or not
  the browser had stopped the idle service worker before.

The numbers of version 1.0.1 were measured in Chromium 159 and with other memory in the
same computer, so the two cannot be compared one by one.

## What watching the network costs

An extension that may see a page's requests makes the browser report each of them to
it. That alone holds up a page with hundreds of requests for a moment, whatever the
extension does with the reports. To find MediaGrab's part, the heavy page was loaded
60 times in each of seven set-ups, in turns:

| Set-up                                      |      `DOMContentLoaded` |              Load event |
| ------------------------------------------- | ----------------------: | ----------------------: |
| No extension                                | 26 ms (17 ms to 168 ms) | 75 ms (22 ms to 351 ms) |
| An extension that does nothing              | 27 ms (17 ms to 160 ms) | 68 ms (22 ms to 438 ms) |
| An extension that only registers a listener | 62 ms (24 ms to 144 ms) | 69 ms (29 ms to 314 ms) |
| MediaGrab 1.0.1, no site access             | 59 ms (24 ms to 177 ms) | 63 ms (29 ms to 178 ms) |
| MediaGrab 1.1.0, no site access             | 58 ms (20 ms to 139 ms) | 61 ms (25 ms to 140 ms) |
| MediaGrab 1.0.1, automatic detection        | 61 ms (22 ms to 160 ms) | 65 ms (26 ms to 455 ms) |
| MediaGrab 1.1.0, automatic detection        | 69 ms (33 ms to 148 ms) | 72 ms (38 ms to 413 ms) |

- **`DOMContentLoaded`** comes about 35 ms later as soon as an extension registers a
  listener, even one that does nothing in it. That part is the browser's, and version
  1.0.1 had it as well. Turning off _Watch network requests_ in Settings does not
  remove it: the listener stays, and ignores what it gets.
- **The load event,** which waits for the page's 600 pictures, does not come later. Its
  medians differ by less than one load differs from the next.

## Long lists and many tabs

Measured on the same computer, with version 1.0.1 and this version one after the other:
the library in five runs, three in Chromium 161 and two in 159, the rest in one. They
show the order of magnitude. All but the last two lines were measured on the local test
page.

| What                                                                                 | 1.0.1          | 1.1.0          |
| ------------------------------------------------------------------------------------ | -------------- | -------------- |
| **Library with 4,400 items, while a page adds 30 pictures a second for ten seconds** |                |                |
| Rows in the page                                                                     | 4,400          | 60             |
| Time in which the library did not react, in total                                    | 1.8 to 2.6 s   | 0.3 to 0.5 s   |
| The longest single pause                                                             | 0.5 to 0.7 s   | 0.06 to 0.13 s |
| From typing a search to its result                                                   | 0.2 to 0.8 s   | 0.02 to 0.07 s |
| **Twelve tabs with 400 items each**                                                  |                |                |
| Stored in the browser's session storage, which holds 10 MB                           | 10.2 MB        | 4.9 MB         |
| Items left after the browser stopped the background script                           | 3,600 of 4,800 | 4,800 of 4,800 |
| **Popup on the start page of wistia.com, which has 40 pictures**                     |                |                |
| Pictures it loads to show them small                                                 | 1.9 MB         | 0.6 MB         |
| Memory they take once decoded                                                        | 154 MB         | 20 MB          |

- Lists draw 60 entries, and 60 more each time you reach the end. Searching, sorting
  and selecting work on all of them.
- What is stored is the text of each tab's list. When all of them together come to
  more than 8 MB, media of earlier pages makes room first, then the tabs in which
  nothing has happened for the longest time. Their pages are scanned again when you
  open MediaGrab there.
- **Many streams on one page:** with 400 streams that have been read, a report of the
  page that brings nothing new takes 0.3 ms, and reading one more stream 4 ms (12 ms in
  1.0.1).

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
