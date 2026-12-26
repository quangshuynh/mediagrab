# Testing

MediaGrab has four layers of automated checks. All of them run in CI on every
push and pull request.

| Layer            | Command                                                     | Runs in                                                         | Covers                                                                                                       |
| ---------------- | ----------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Static checks    | `npm run typecheck`, `npm run lint`, `npm run format:check` | Node                                                            | Types, lint rules, formatting, invisible-character check                                                     |
| Unit tests       | `npm test`                                                  | Vitest with WXT's fake browser, happy-dom where a DOM is needed | `src/core` logic, background services, detector scanning, stream assembly, React components, release scripts |
| End-to-end tests | `npm run test:e2e`                                          | The Chromium build Playwright installs, with the real extension | Installation, permissions, detection, players, downloads, streams, UI, settings                              |
| Release package  | `npm run verify:package`, `npm run test:package`            | Node, then Chromium with the release ZIP                        | Package contents and checksums; installing the release package, and updating the last release to it          |

`npm run check` runs the first two layers.

## Unit tests

Unit tests live next to the code (`src/**/*.test.ts`). They cover, among
others: format and MIME tables, classification and confidence, canonical keys
and merging, ad and thumbnail heuristics, URL scheme checks and redaction,
file name sanitisation and templates, the download state machine, queue and
retry timing, HLS and DASH parsing and planning (including encrypted, live,
byte-range and timeline cases), WebVTT merging, settings migration and repair,
inventory export escaping (including spreadsheet formula injection), the tab
store's bounds and restart recovery, and the detection service's handling of
network events. They also cover provider recognition from embed, page and
media addresses; player titles, page and player statuses; the diagnostics
summary and the privacy of its exported report; remuxing MPEG-TS and
fragmented MP4 into MP4 (with gaps, timeline breaks and time offsets) and
validating the result; slow, broken and silent connections while a stream is
fetched, and the clean-up after them; detector registration across
service-worker restarts; the offscreen document's life; and the scripts that
check release packages and write release notes.

What belongs together is tested in both directions: which players, streams,
qualities and files are joined, and which are not, although their names, addresses
or lengths are alike. So are the reasons why a stream cannot be read, addresses
that expire, pages that a tab showed before, the menu and the shortcuts of Quick
Grab, and the limits of the browser's session storage.

Two of the MP4 tests read the finished file with FFprobe and decode all of it
with FFmpeg. They are skipped on computers without FFmpeg. The workflows install
it, and fail if it is missing.

`npm run test:coverage` writes a coverage report to `coverage/`.

## End-to-end tests

The harness (`tests/e2e/harness.ts`) starts Chromium with a fresh profile and
the unpacked extension, then connects over the DevTools protocol. That allows
what a plain Playwright launch cannot:

- **The real toolbar button.** `Extensions.triggerAction` clicks MediaGrab's
  button for a tab, which opens the real popup and grants `activeTab` exactly
  as a user's click does. The popup is driven through its DevTools target.
- **Real downloads.** Files are saved by the browser's download manager into a
  temporary download folder and checked byte for byte (SHA-256) against the
  fixtures. Assembled streams are checked for the right container and played
  back in Chromium to prove they are valid media.
- **Service-worker restarts.** The worker is stopped through the DevTools
  protocol (and the stop is confirmed) to test state recovery.
- **Ordinary domain names.** Names under `.test` (reserved for testing)
  resolve to the fixture servers, so pages can be opened on a domain name
  such as `videos.test` as well as on `127.0.0.1` and `localhost`, which
  MediaGrab treats as single hosts.
- **Permission requests.** A test cannot answer the browser's permission
  prompt, so tests record each request MediaGrab makes and check that the
  browser accepted it and is waiting for the user, rather than refusing it.
- **Quick Grab.** The browser's menu and shortcuts are not part of a page, so tests
  read the entries that MediaGrab made for each kind of element, and hand the
  extension the event that the browser sends when one is chosen. Everything that
  follows is real: the download, its name, the queue and the sign on the icon.

The fixture site (`tests/fixtures/site`, served by `tests/server/serve.mjs` on
two origins) has pages for each media type, HLS (MPEG-TS and fragmented MP4,
separate audio, subtitles), DASH (separate audio and video), encrypted and live
streams, Media Source players, dynamic content, frames, a single-page app,
advertisements, attribution metadata, refused, redirected, interrupted and slow
downloads, web pages sent in place of files, streams whose pieces only the site's own
pages may read, and a heavy page. Player pages (`tests/fixtures/site/players`) add
web components with open, closed and nested shadow roots, a course classroom whose
lessons change without reloading (a stream from the second origin, a YouTube-style
embed, a Loom-style embed, a lazily loaded frame), several players on one page with
different statuses, a player that loads its stream before MediaGrab is opened, and a
video that its page takes away until someone starts it. Embeds use reserved test video
ids and never load the real providers. The fixture media is generated by FFmpeg from
synthetic sources and is public domain (CC0); see `tests/fixtures/site/README.md`.

### The course page

`tests/fixtures/site/players/course.html` was made after a report from a real
classroom: dozens of entries for one lesson, refusals with HTTP 403, repeated
questions for access, and a short clip with the name of the lesson. It copies no
website. It behaves the way video services with signed addresses do, and the
parameters of its address choose what happens:

| Parameter                     | What the page does                                                                       |
| ----------------------------- | ---------------------------------------------------------------------------------------- |
| `lesson=N`                    | Shows lesson N. The others open without loading the page again                           |
| `again=N`                     | The player asks for its stream N more times, each time under a newly signed address      |
| `climb=MS`                    | The player goes on to higher qualities, one after the other                              |
| `ahead`                       | The player takes hold of its element before it asks for the stream, not after            |
| `slow=MS`                     | The service takes a while to answer with a playlist                                      |
| `preview`                     | A silent clip that repeats stands next to the lesson                                     |
| `ttl=S`, `parts=S`            | Addresses of streams, or of their qualities, expire after S seconds                      |
| `restricted`                  | The service answers only requests that come from its own pages (HTTP 403 for all others) |
| `early=MS`, `late=MS`         | The next lesson's stream is asked for before the address changes, the last one's after   |
| `after=MS`                    | The next lesson comes a while after its address. The one before plays on until then      |
| `framed=stays`, `framed=anew` | The lessons play in a frame of the service: the same one for all, or one for each        |
| `anonymous`                   | Nothing near a player says which video it shows                                          |
| `fragments`                   | The address names the lesson after its `#`                                               |
| `run=NAME`                    | A mark for the requests of one test in the server's log                                  |

The server writes down each request. Tests read that log to prove what the popup
cannot show: that a server which refuses is asked once, that an expired address is
not asked for at all, and that opening the popup again asks nobody.

**These tests show how MediaGrab handles such a page. They prove nothing about
Skool**, whose pages and servers may work differently and can change at any time.

### Two builds

Automated browsers cannot answer permission prompts, so two builds are tested:

- `.output/chrome-mv3`, the shipped build, for installation, permissions and
  scanning on click (no website access);
- `.output/chrome-mv3-e2e`, built with `MEDIAGRAB_E2E=1`, which is the same
  production build plus host access to the two fixture origins. A test checks
  that every file except `manifest.json` is identical between the two, and
  that the manifests differ only in `host_permissions`.

### Running

```sh
npx playwright install chromium   # once
npm run test:e2e                  # builds both variants, then runs the tests
SKIP_BUILD=1 npm run test:e2e     # reuse existing builds
HEADED=1 npm run test:e2e         # watch the browser
```

On Linux the harness adds `--no-sandbox` (needed in containers). Failed tests
leave a Playwright trace in `test-results/`.

`BROWSER_PATH` runs the same suite in another installed Chromium browser, such
as Brave, Google Chrome or Microsoft Edge:

```powershell
$env:BROWSER_PATH = "C:\Program Files\Google\Chrome\Application\chrome.exe"
npm run test:e2e
```

Google Chrome and Microsoft Edge no longer accept an extension on the command
line. The harness installs it over a DevTools pipe instead, which these browsers
offer for testing. They forget such an extension when they close, so the one
package test that needs website access to survive a restart is skipped there;
all other tests run.

### Release package

`npm run package` builds the Chrome and Edge ZIPs and `SHA256SUMS.txt`, then
runs `npm run verify:package`, which reads the ZIPs directly and fails on: a
manifest that is not at the root or has the wrong version, permissions other
than the expected ones, host permissions or static content scripts, missing
icons or pages, references to files that are not in the package, source maps,
TypeScript, test files, fixture addresses or test video ids, anything that
looks like a key or token, and checksums that do not match.

It also requires the background script to carry the version in its name. When
only an extension's files are replaced, Chromium goes on running the background
script it has in its cache, even after a restart; a script with another name is
always the new one.

`npm run test:package` extracts the ZIP (the Edge package when `BROWSER_PATH`
names Edge, otherwise the Chrome package) and uses it as people do:

1. **Clean installation.** No website access is granted, every page opens
   without an error, and a saved file is compared byte for byte.
2. **Update with the reload arrow.** The last release is installed, its settings
   are changed and a file is saved. Then its files are replaced and the reload
   arrow on the extensions page is clicked. The new version must run, with the
   settings and the history still there.
3. **Update with access to all websites.** The same with a browser restart in
   place of the reload arrow, and with MediaGrab's page open from before. The
   access must still be there, automatic detection must work on a site never
   allowed by itself while excluded sites stay excluded, and turning the switch
   off in _Settings_ must end it, while the toolbar button still scans.
   Because a test cannot answer the browser's prompt, a first version that
   requires the access stands in for the user's answer: the browser keeps access
   it granted when the next version makes it optional.

`PREVIOUS_PACKAGE` names the ZIP of the release to update from. The workflows
download the last release from GitHub and check it against its checksums.
Without `PREVIOUS_PACKAGE`, the new package is updated to a copy of itself with a
higher version number.

### Notes on the test browser

- The harness passes `--disable-field-trial-config`. Unbranded Chromium
  otherwise enables its testing field-trial configuration, and one of those
  experiments leaves the first `chrome.downloads.download()` call of a session
  pending forever. Real Chrome users do not run that configuration; MediaGrab
  still guards against a download that never starts (it fails after 30 seconds
  and can be retried).
- Chromium resumes some interrupted downloads by itself, so MediaGrab's own
  retry logic is tested with a server error (503) rather than a dropped
  connection.
- The harness tells the browser it has a mouse (`--blink-settings` with a fine
  pointer that can hover). Headless Chromium on Linux reports no pointer at
  all, so hover styles, which apply only where the pointer can hover, never
  showed in CI, while the same tests passed on Windows.

## What is not automated

- **The browser's own prompts, menu and shortcuts.** They are drawn by the browser
  and are out of reach for a test that runs everywhere. What leads up to them and
  what follows is tested: that the browser accepts a request for access and waits
  for the user, the explanation shown without access, declined requests, what
  happens in open pages when access is granted, taken away or limited by an
  exclusion, and what a chosen menu entry or shortcut does. For version 1.1.0 a
  script for Windows also operated the real prompt, menu and keys in three
  browsers; the results are in
  [compatibility.md](compatibility.md#menu-shortcuts-and-permission-prompt).
- **Real websites.** Tests never touch the internet. Site behaviour is
  represented by local pages. Public sites are checked before a release, and the
  results are recorded in [compatibility.md](compatibility.md).
- **Skool.** Lessons are visible only to members, so the live site can only be
  checked by someone with access: see the [checklist](#skool-checklist).

The automated suite does run in Google Chrome and Microsoft Edge, in the
_Release candidate_ workflow (see [releasing.md](releasing.md)).

## Manual checks before a release

Do these in Chrome and in Edge, with the ZIP file from the _Release candidate_
workflow and a browser profile without other extensions. Write the browser
version, the date and the result of each step into
[compatibility.md](compatibility.md).

1. **Install** as in [installation.md](installation.md). The only warning is
   "Manage your downloads".
2. **A public file:** open
   `https://developer.mozilla.org/shared-assets/videos/flower.mp4` and click
   MediaGrab. Expect _Media detected_ and one video of 5 seconds. Download it
   and check that it plays.
3. **Quick Grab:** right-click the video on that page and choose _Save with
   MediaGrab_. The icon shows a check mark and the file is saved. On a page with a
   link to a media file, right-click the link and choose _Save link with
   MediaGrab_. Press Alt+Shift+G: MediaGrab opens and scans the page. Press
   Alt+Shift+M: the download manager opens.
4. **A public stream:** open `https://hlsjs.video-dev.org/demo/` and start the
   video. Expect _Stream detected_ and one stream with its qualities. Download the
   lowest one and check that it plays with sound.
5. **YouTube:** open a public watch page and a Short. Expect _Official
   download required_, the video's title and length, links to the official ways
   to download, and no download button.
6. **One site, with the browser's prompt:** choose _Detect automatically here_
   on a site with media. The popup closes when the browser asks. Decline: nothing
   changes. Choose it again and allow it, reload the page, and check that the
   number on MediaGrab's icon appears without a click.
7. **Taking access away:** leave that page open, remove the site under
   _Settings → Site access_, and start another video on the page. Nothing new
   may be listed until you click MediaGrab's button.
8. **All websites:** turn on _Allow access to all websites_ and allow it. Media
   must be listed on another site without a click. Restart the browser: the
   switch is still on. Add a site under _Never scan these sites_: its pages say
   that they are excluded. Turn the switch off: nothing is detected until you
   click.
9. **Update** from the last release as in
   [installation.md](installation.md#updating): settings, history and allowed
   sites are kept, and the card shows the new version.

## Skool checklist

For anyone with access to a Skool classroom whose lessons they may save: your
own, or with the owner's permission. Use the newest version of MediaGrab, and
note the result of each step in the [form below](#what-to-share).

**A. A lesson with Skool's own video, after a click**

1. Reload the lesson. Click MediaGrab's button before you press play. Expect the
   player to be listed, with _Playback has not started_ or _Stream detected_.
2. Press play, let it run for a few seconds, and click MediaGrab's button again.
   Count the entries. Expect **one** for the lesson. A short clip that plays by
   itself may stand below it, marked _Preview_, and a line may say how many more
   playlists there are.
3. If MediaGrab asks for access, allow it, then click its button again. Count how
   often it asks. Expect no more than one question for the lesson.
4. Read the status at the top. With _Stream detected_, go on with step 6. With
   _Stream found, but not available_, do step 5 and then go to part B.
5. Read the text below the lesson. If it says that the address has **expired**,
   reload the lesson, press play, and click MediaGrab's button within a few seconds.
   If it says that the server **refused** the request, do the same, then choose
   _Check again_ once. If it is refused again right after reloading, the service
   answers only Skool's own player. MediaGrab does not get around that, and the
   lesson cannot be saved with it.
6. Compare the title in MediaGrab with the title of the lesson, and the length
   with the length the player shows.
7. Open the list of qualities. Note how many there are.
8. Download the lowest quality. Expect a progress display, then "Creating MP4
   file", then one MP4 file in your download folder.
9. Play the file. Check the beginning, the middle and the last seconds: picture
   and sound are there and in step, and the length is that of the lesson.
10. Start the highest quality and cancel it halfway. The entry says _Cancelled_
    and no file appears. Start it again and let it finish.

**B. Automatic detection, and the next lesson**

11. Choose _Detect automatically here_, allow it, and reload the lesson. Press
    play. The number on MediaGrab's icon appears without a click.
12. Open the next lesson from the course menu, without reloading the page. The
    list now shows that lesson, under its own title, and not the one before.
13. Choose _This site_ next to the search field. The lesson before is listed too,
    with its own title and the mark _Earlier page_.

**C. Lessons with other players,** if the classroom has any

14. A YouTube lesson: _Official download required_, with a link to the video on
    YouTube, and no download button.
15. A Loom, Vimeo or Wistia lesson: _Additional site permission required_. Click
    _Allow_, confirm, press play and scan again. Note the status that follows.

**D. The report**

16. Leave the lesson open, click MediaGrab's button, open _Diagnostics_ and
    choose _Copy report_ (or _Save report_). Do this also when all went well: the
    report says how the lesson was recognised.

### What to share

Copy this form into a
[bug report](https://github.com/quangshuynh/mediagrab/issues/new/choose) or a
comment, fill it in, and add the report from step 16:

```text
MediaGrab version:
Browser and version:
Date:
A1 Player listed before playback:            yes / no
A2 Entries after pressing play:              (number), previews: (number)
A3 Questions for access:                     (number), for which servers:
A4 Status at the top:
A5 Text if not available:                    expired / refused, HTTP status:
   Right after reloading the lesson:         works / expired / refused
A6 Title right, length right:                yes / no, yes / no
A7 Number of qualities:
A8 Lowest quality saved as MP4:              yes / no, message:
A9 Plays to the end, sound in step, length:  yes / no
A10 Cancelled cleanly, second try finished:  yes / no
B11 Detected without a click:                yes / no
B12 Next lesson followed:                    yes / no
B13 Lesson before under This site:           yes / no
C14 YouTube lesson explained:                yes / no / none in the classroom
C15 Loom, Vimeo or Wistia, status after Allow:
```

The diagnostics report is made to be shared. It is plain text: read it before you
paste it. It contains MediaGrab's version, the browser's name and main version,
the addresses of the websites involved without anything after the host name
(such as `https://www.skool.com`), statuses, HTTP status codes, whether an address
names a time that has passed, counts, media formats, and the time of the last scan
and how long it took. It does not contain the address or title of the lesson, file
names, links, tokens or cookies.

Please do **not** share:

- the address of the classroom or lesson, or its title;
- links copied with _Copy media link_: they can contain a personal access token;
- screenshots or recordings of the classroom, or names of members;
- recordings of the network traffic (HAR files), because they contain cookies;
- the downloaded lesson.

## Screenshots and performance

`npm run screenshots` captures every image in `docs/screenshots` from the real
extension running on the fixture site; nothing is mocked or edited.
`npm run perf` measures MediaGrab's cost on a heavy page; see
[performance.md](performance.md).
