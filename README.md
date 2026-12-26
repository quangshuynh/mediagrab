<p align="center">
  <img src="docs/assets/logo.svg" width="96" height="96" alt="MediaGrab logo">
</p>

<h1 align="center">MediaGrab</h1>

<p align="center">
  Find the video, audio, images, subtitles and unencrypted streams on a web page,
  and save the ones you are allowed to save.<br>
  Free and open source. No account, no tracking, no limits.
</p>

<p align="center">
  <a href="https://github.com/quangshuynh/mediagrab/releases/latest"><b>Download the latest release</b></a>
  for Chrome, Brave or Edge<br>
  <a href="#install">Install</a> &middot;
  <a href="#update">Update</a> &middot;
  <a href="#known-limitations">Known limitations</a> &middot;
  <a href="#troubleshooting">Troubleshooting</a>
</p>

<p align="center">
  <img src="docs/screenshots/popup-video.png" width="360" alt="The MediaGrab popup listing the videos and subtitles found on a page">
  &nbsp;
  <img src="docs/screenshots/popup-stream-quality.png" width="360" alt="Choosing the quality and audio track of HLS and DASH streams in the popup">
</p>

MediaGrab is a browser extension. It reads the current page, lists the media
it finds with what is actually known about each item (format, resolution,
duration, size), and downloads what you pick through the browser's own
download manager. Everything happens on your device: MediaGrab has no server,
sends nothing anywhere, and asks for website access only when you want media
to be detected without a click.

It does not bypass DRM, paywalls, logins or any other access restriction.
Encrypted and DRM-protected media is recognised and explained, never
downloaded. It does not work on every website either: see
[Known limitations](#known-limitations).

## Contents

- [Features](#features)
- [Supported browsers](#supported-browsers)
- [Install](#install) and [update](#update)
- [Using MediaGrab](#using-mediagrab)
- [Permissions and privacy](#permissions-and-privacy)
- [Known limitations](#known-limitations)
- [Troubleshooting](#troubleshooting)
- [Supported media](#supported-media)
- [Performance](#performance)
- [Source code, building and testing](#source-code-building-and-testing)
- [Documentation](#documentation)
- [Contributing](#contributing) and [licence](#licence)

## Features

- **Finds media where pages keep it:** players, links, lazy-loaded images,
  frames, web components, and the files and streams a player requests in the
  background.
- **One entry for each video:** qualities, sound tracks, subtitles, other formats
  and the cover picture are beneath the video they belong to. What cannot be told
  for certain is said, not guessed.
- **Quick Grab:** _Save with MediaGrab_ in the menu of the right mouse button, and
  keyboard shortcuts to scan the page and to open the download manager.
- **Saves streams as one MP4 file:** HLS and DASH video on demand, with a
  choice of quality, audio track and subtitles. Separate sound and picture are
  joined without re-encoding. No other program is needed.
- **A download queue:** pause, resume, cancel, automatic retries, safe file
  names, and long videos that are written to disk instead of filling memory.
- **Says what is possible:** each item shows whether it can be downloaded and,
  if not, why. Unknown values are shown as unknown, never guessed.
- **Recognises players:** YouTube, Vimeo, Loom, Wistia and others, with title
  and length, and a link to the platform's own download tool where there is
  one.
- **Keeps an overview:** the popup shows this page, this site or all pages. A
  manager page has search, batch download, history, and an inventory of sources,
  creators and licences to export.
- **Explains itself:** _Diagnostics_ shows why something was not found or cannot
  be saved, in a report that contains no page addresses or titles.

Every feature with its status: [docs/features.md](docs/features.md).

<p align="center">
  <img src="docs/screenshots/manager-library.png" width="820" alt="The manager page with detected media grouped by type, and a preview with details">
</p>

## Supported browsers

| Browser                                    | Package  | Status                                                                                  |
| ------------------------------------------ | -------- | --------------------------------------------------------------------------------------- |
| Brave                                      | `chrome` | Fully tested                                                                            |
| Chromium                                   | `chrome` | Fully tested, on every change                                                           |
| Google Chrome                              | `chrome` | Partially tested: everything except one test that Chrome does not let testing tools run |
| Microsoft Edge                             | `edge`   | Partially tested: the automated tests pass, but no website was tried in Edge itself     |
| Opera, Vivaldi and other Chromium browsers | `chrome` | Not tested                                                                              |
| Firefox, Safari                            |          | Not supported                                                                           |

MediaGrab needs version 116 of these browsers or later. The tests ran in version
159, the current one, and in Chromium 161, on Windows and Linux; macOS was not tried.
What each status means and which websites were checked:
[docs/compatibility.md](docs/compatibility.md).

## Install

You need nothing but the browser: no Node.js, no Git, no FFmpeg, no account.
MediaGrab is not in an extension store yet, so you install it from a ZIP file:

1. Download the ZIP file for your browser from the
   [latest release](https://github.com/quangshuynh/mediagrab/releases/latest):
   `mediagrab-<version>-chrome.zip` for Chrome and Brave,
   `mediagrab-<version>-edge.zip` for Edge.
2. Extract it into a folder you will keep. The browser loads MediaGrab from
   that folder every time it starts, so do not move or delete it.
3. Open the extensions page: type `chrome://extensions` in the address bar
   (Brave: `brave://extensions`, Edge: `edge://extensions`).
4. Turn on **Developer mode** (top right in Chrome and Brave, left sidebar in
   Edge).
5. Click **Load unpacked** and select the extracted folder, the one that
   contains `manifest.json`.
6. Click the puzzle-piece icon in the toolbar and pin MediaGrab.

The only warning at installation is "Manage your downloads". More detail,
checksums and removing: [docs/installation.md](docs/installation.md).

## Update

Your settings, allowed sites, history and inventory belong to the folder you
installed from, so keep that folder:

1. Download and extract the new ZIP file.
2. Copy the new files into the folder you installed MediaGrab from, and
   replace the old ones.
3. On the extensions page, click the reload arrow on MediaGrab's card.

**Do not click _Remove_:** that deletes everything MediaGrab stored. Loading
the new version from another folder installs a second copy that starts empty.
To be on the safe side, _Settings → Settings file → Export settings_ saves
your settings to a file first.

## Using MediaGrab

- **Scan a page**: click the MediaGrab button or press Alt+Shift+G. The popup
  lists what it found, most useful items first; the tabs above the list filter by
  category.
- **Download**: use the download button on an item, or the menu (⋯) for
  _Download as…_, preview, details, copying the media or page link, opening the
  source page, and hiding items. The line below an item opens what belongs to it,
  such as other formats and subtitles.
- **Save without opening MediaGrab**: right-click a video, a sound, a picture or a
  link to a media file and choose _Save with MediaGrab_. The icon shows for a
  moment that it is being saved. Alt+Shift+M opens the download manager. The menu
  entries can be turned off, and the shortcuts changed, under _Settings → Quick
  Grab_.
- **Streams**: pick a quality (and audio track or subtitles where the stream
  offers them), then download. Progress shows segment by segment, and the
  result is one MP4 file whenever the stream's codecs allow it.
- **Earlier pages**: the popup lists the page in front. Choose _This site_ or _All
  pages_ next to the search field for what you found before, for example the
  previous lesson of a course. It is kept until you close the tab.
- **Players**: the status at the top of the popup sums up the page, and each
  player says what is possible: download the stream it plays, start playback
  and scan again, allow its site, or use the platform's own download tool.
- **Diagnostics**: _Diagnostics_ in the popup explains what was found and
  filtered, why something cannot be saved, which frames MediaGrab can read, and
  what to try next. _Copy report_ and _Save report_ give a summary you can share in
  an issue.
- **Detect automatically**: choose _Detect automatically here_ in the popup,
  and the browser asks you to allow that one site. To detect media on every
  website without allowing sites one by one, turn on _Allow access to all
  websites_ under _Settings → Site access_. It is off until you turn it on,
  and you can turn it off or remove single sites there at any time. Pages that
  are already open need a reload.
- **Manage**: the manager page (layout icon in the popup) has the full library,
  the download queue, history, the media inventory and settings.

<p align="center">
  <img src="docs/screenshots/popup-players.png" width="360" alt="Players on one page, each with its own answer: a Loom embed that needs access to its site, and a YouTube embed that points to YouTube Studio">
  &nbsp;
  <img src="docs/screenshots/popup-diagnostics.png" width="360" alt="The diagnostics panel with the page status, detector and site access state, what was found and filtered, and buttons to copy or save the report">
</p>

<p align="center">
  <img src="docs/screenshots/manager-downloads.png" width="820" alt="The download queue with two downloads in progress, one waiting, and finished downloads">
</p>

More screenshots, all taken from the real extension by
`npm run screenshots`: [history](docs/screenshots/manager-history.png),
[media inventory](docs/screenshots/manager-inventory.png),
[settings](docs/screenshots/manager-settings.png),
[file names](docs/screenshots/manager-settings-downloads.png),
[Quick Grab](docs/screenshots/manager-quick-grab.png),
[site access](docs/screenshots/manager-site-access.png),
[first scan without site access](docs/screenshots/popup-permission-prompt.png),
[a course lesson with a stream](docs/screenshots/popup-lesson-stream.png),
[lessons of this site](docs/screenshots/popup-this-site.png),
[a YouTube lesson](docs/screenshots/popup-youtube.png),
[audio](docs/screenshots/popup-audio.png),
[images](docs/screenshots/popup-images.png),
[protected media](docs/screenshots/popup-unsupported.png),
[empty page](docs/screenshots/popup-empty.png) and
[dark theme](docs/screenshots/popup-dark.png).

## Permissions and privacy

MediaGrab has no account, telemetry, analytics, ads or remote code, and it
installs without access to any website.

| What the browser asks                       | When                                                          | What it is for                                                                  |
| ------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| "Manage your downloads"                     | At installation                                               | Saving files through the browser's download manager                             |
| Nothing                                     | When you click MediaGrab's button or use its shortcut         | Reading the page that is open in that one tab                                   |
| Nothing                                     | When you choose _Save with MediaGrab_                         | Saving the one thing you clicked on                                             |
| "Read and change your data on" one site     | When you choose _Detect automatically here_                   | Detecting media on that site without a click                                    |
| "Read and change your data on all websites" | When you turn on _Allow access to all websites_ in _Settings_ | The same on every website, except those you list under _Never scan these sites_ |
| Notifications                               | When you turn on _Notify me when a download finishes_         | That message                                                                    |

"Read and change" is the browser's wording for any access to a site. MediaGrab
reads media and never changes a page. You can take access back at any time
under _Settings → Site access_; it ends at once, also in pages that are open.

- It only requests addresses the page itself uses: the media you download or
  preview, the manifest of a stream it shows you, and preview images if you
  leave thumbnails on.
- It reads four response headers (type, length, range, suggested file name).
  Never cookies, passwords, request bodies or what you type.
- History stores links without credentials and signed parameters. Private
  windows are off by default. Everything can be cleared in one step.

Everything it reads, stores and requests: [PRIVACY.md](PRIVACY.md). Reporting a
vulnerability: [SECURITY.md](SECURITY.md).

## Known limitations

- **Protected media is never downloaded:** encrypted streams, DRM, and
  anything behind a login or paywall you have no access to.
- **Videos of YouTube, Twitch, TikTok, Facebook and Dailymotion are recognised, not
  downloaded.** These platforms allow downloads only through their own tools;
  MediaGrab links to the video's page, and to the platform's tools where it knows
  them.
- **Not every website works.** Some players hide their stream so that only
  they can play it, and some servers answer nobody but their own pages. MediaGrab
  then says so.
- **Skool classrooms** were tried only on a made-up course page that behaves as was
  reported. Nobody has checked this version on the live site yet, and lessons whose
  server refuses MediaGrab cannot be saved: see
  [what is known](docs/compatibility.md#skool).
- **Live streams** are recognised, not recorded.
- **No automatic updates**, because MediaGrab is not in a store yet.

The full list, with reasons: [docs/limitations.md](docs/limitations.md).

## Troubleshooting

| Problem                                            | Try this                                                                                                                              |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Nothing is found                                   | Start playback, then click _Scan again_. After allowing access to a site, reload its pages that were already open                     |
| A player asks for another site's permission        | Click _Allow_ next to it. Embedded players run on their own site, which the browser protects separately                               |
| The popup closes when the browser asks             | That is how the browser does it. Answer its question, then click the MediaGrab button again                                           |
| The server refuses the file or sends a web page    | The link has expired or needs a sign-in. Reload the page, play the video, and download again                                          |
| _Save with MediaGrab_ is missing from the menu     | The player has a menu of its own, or covers its video. Use the MediaGrab button                                                       |
| "Manifest file is missing" when loading the folder | Select the folder that contains `manifest.json`. Some programs extract into a folder inside a folder                                  |
| MediaGrab is gone after a restart                  | The folder it was loaded from was moved or deleted. Put it back, or load it again                                                     |
| Settings are gone after an update                  | The new version was loaded from another folder, as a second copy. Remove that copy, and replace the files in the first folder instead |

More: [docs/troubleshooting.md](docs/troubleshooting.md). Still stuck? Open an
[issue](https://github.com/quangshuynh/mediagrab/issues) and attach the
report from _Diagnostics → Copy report_.

## Supported media

| Category  | Formats                                                                                                                                                                                                                    |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Video     | MP4, M4V, WebM, MOV, MKV, AVI, MPEG, OGV, 3GP, WMV, FLV, MPEG-TS (`.m2ts`, `.mts`)                                                                                                                                         |
| Audio     | MP3, AAC, M4A/M4B, WAV, FLAC, Ogg, Opus, WebA, WMA, AIFF, MKA, AMR, MIDI                                                                                                                                                   |
| Images    | JPEG, PNG, APNG, WebP, AVIF, GIF, SVG, BMP, ICO, TIFF, HEIC/HEIF, JPEG XL                                                                                                                                                  |
| Subtitles | WebVTT, SRT, TTML/DFXP, ASS/SSA                                                                                                                                                                                            |
| Streams   | HLS (`.m3u8`: MPEG-TS and fragmented MP4 segments, byte ranges, alternative audio and WebVTT subtitles) and DASH (`.mpd`: `SegmentTemplate` with or without `SegmentTimeline`, `SegmentList`, single-file representations) |

Recognised but not downloaded, each with an explanation in the popup:
encrypted or DRM-protected streams (HLS `EXT-X-KEY`, DASH `ContentProtection`),
live streams, multi-period DASH, Adobe HDS and Microsoft Smooth Streaming,
players fed through Media Source Extensions (`blob:` URLs) when no manifest is
visible, and fragmented playback without a manifest. MediaGrab tells _detected_
apart from _downloadable_ and never presents a manifest as if it were the video.
Details: [docs/formats.md](docs/formats.md) and
[docs/streaming.md](docs/streaming.md).

## Performance

Measured in real Chromium with `npm run perf` on a page with 600 images, 40
videos and 2,000 links (medians of ten runs; method and all numbers in
[docs/performance.md](docs/performance.md)):

- Installed without site access, MediaGrab runs no code in pages.
- With automatic detection, it used about 41 ms of the page's main thread in
  total, in slices of at most 8 ms, and added about 1.3 MB to the page's memory.
- The popup shows its first results about 80 ms after opening; a scan on
  click finds the page's media in about 0.4 seconds.
- Lists with thousands of entries stay responsive, because only a part of them is
  drawn at a time.

## Source code, building and testing

The code is in this repository, under the [MIT licence](LICENSE). Building it
needs Node.js 20.19 or later (the project pins 24 in `.nvmrc`); using it does
not.

```sh
npm ci                  # install dependencies
npm run dev             # development build with live reload (Chrome)
npm run build           # production build in .output/chrome-mv3
npm run build:edge      # production build for Edge
npm run package         # release ZIPs for Chrome and Edge in .output/, then verifies them
npm run verify:package  # checks the release ZIPs and SHA256SUMS.txt again
npm run check           # typecheck, lint, formatting and unit tests
npm run test:e2e        # end-to-end tests in real Chromium (builds first)
npm run test:package    # installs the release ZIP in a clean profile and updates to it
```

The end-to-end tests load the real extension into the Chromium build that
Playwright installs (`npx playwright install chromium`), drive the real popup,
download real files from a local fixture site and verify them byte for byte.
See [docs/development.md](docs/development.md) and
[docs/testing.md](docs/testing.md).

### Architecture

```
web page                 service worker                    extension pages
┌──────────────┐  report  ┌──────────────────────────┐ port ┌───────────────────┐
│ detector.js  │ ───────▶ │ detection → tab store    │ ◀──▶ │ popup, manager    │
│ (DOM scan,   │          │ classification, dedupe   │      │ (React)           │
│  observers)  │          │ download queue           │      └───────────────────┘
└──────────────┘          │ webRequest (read only)   │ msg  ┌───────────────────┐
                          └──────────────────────────┘ ◀──▶ │ offscreen document│
                                    │ chrome.downloads      │ HLS/DASH assembly │
                                    ▼                       │ into OPFS         │
                              your download folder          └───────────────────┘
```

Built with TypeScript (strict), React, WXT and Vite, Tailwind CSS, Lucide
icons, Zod for validating every message, Vitest and Playwright. Browser APIs
are reached through a thin platform layer so the core logic is plain,
testable TypeScript. Read [docs/architecture.md](docs/architecture.md) for the
module layout, the permission model, state handling across service-worker
restarts and the reasons behind each choice.

## Documentation

- [Installation](docs/installation.md), [troubleshooting](docs/troubleshooting.md) and [all features](docs/features.md)
- [Browsers and websites tested](docs/compatibility.md) and [known limitations](docs/limitations.md)
- [Supported formats](docs/formats.md) and [streaming](docs/streaming.md)
- [Architecture](docs/architecture.md), [development](docs/development.md), [testing](docs/testing.md) and [releasing](docs/releasing.md)
- [Performance](docs/performance.md)
- [Companion app design (FFmpeg)](docs/companion.md)
- [Roadmap](docs/roadmap.md) and [progress checklist](docs/progress.md)
- [Changelog](CHANGELOG.md)

## Contributing

Issues and pull requests are welcome. Please read
[CONTRIBUTING.md](CONTRIBUTING.md) first; it explains the project's limits
(no DRM or access-control circumvention, no site-specific extractors that
defeat restrictions) and how to run the checks.

Only download media you have the right to save. A file being reachable does
not make it free to reuse: check the source and its licence. MediaGrab records
the creator and licence only when the page states them.

## Licence

[MIT](LICENSE). The fixture media in `tests/fixtures` is generated for this
project and dedicated to the public domain (CC0).
