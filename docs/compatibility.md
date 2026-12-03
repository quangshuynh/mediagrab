# Browser compatibility

MediaGrab is a Manifest V3 extension for Chromium-based browsers, version 116
or later.

## Browsers

| Browser                                    | Package  | Status           | How it was checked                                                                                                                                                                                                                                                             |
| ------------------------------------------ | -------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Chromium 159                               | `chrome` | Tested           | Full end-to-end suite (63 tests) and the release package install and update test (2 tests), locally and in CI on every push; public sites checked on 2026-12-03 (see below)                                                                                                    |
| Brave 1.100 (Chromium 158)                 | `chrome` | Tested           | Full end-to-end suite (63 tests) and package test (2 tests) run locally with `BROWSER_PATH`, all passing; public sites checked on 2026-12-03                                                                                                                                   |
| Google Chrome 116+                         | `chrome` | Expected to work | Same engine and extension APIs as Chromium. Chrome no longer loads unpacked extensions from the command line (checked with Chrome 158), so the automated suite cannot run in it. Check it by hand before each release: [testing.md](testing.md#manual-checks-before-a-release) |
| Microsoft Edge 116+                        | `edge`   | Expected to work | Same engine, extension APIs and package contents as Chrome. Not covered by automated tests and not yet checked by hand: [testing.md](testing.md#manual-checks-before-a-release)                                                                                                |
| Opera, Vivaldi and other Chromium browsers | `chrome` | Not tested       | Expected to work if they support Manifest V3 and the APIs below                                                                                                                                                                                                                |
| Firefox                                    |          | Not yet          | Planned; see [roadmap.md](roadmap.md)                                                                                                                                                                                                                                          |
| Safari                                     |          | Not planned      |                                                                                                                                                                                                                                                                                |

The Chrome and Edge packages are currently the same build (their ZIP files
are byte for byte identical); they are published separately so each browser
has a clearly named download.

## Sites and players

MediaGrab does not support every website. It recognises players and media
that a page shows or loads in the open, and it saves only what it can read
without getting around how a site controls access. This table says what it
does with each kind of player, and how far that has been checked.

| Site or player                                                      | Player recognition                                                  | Direct download            | Streaming download                                    | Official download required | Unsupported                     | Manually verified                                                  | Untested                                     |
| ------------------------------------------------------------------- | ------------------------------------------------------------------- | -------------------------- | ----------------------------------------------------- | -------------------------- | ------------------------------- | ------------------------------------------------------------------ | -------------------------------------------- |
| Video or audio file in a page (`<video>`, `<audio>`, links)         | Yes                                                                 | Yes                        | n/a                                                   | No                         | Encrypted media, live streams   | Yes: public MDN sample file, saved byte for byte identical [1]     |                                              |
| Media behind addresses without a file extension                     | Yes, from the response's type and file name (needs site access) [2] | Yes                        | n/a                                                   | No                         |                                 | Test fixtures only                                                 | Live sites                                   |
| HLS (TS or fragmented MP4) and DASH, unencrypted, on demand         | Yes, with qualities and audio and subtitle tracks                   | n/a                        | Yes, one MP4 file without re-encoding [3]             | No                         | Live streams, encrypted streams | Yes: public Mux HLS test stream (TS) saved as a valid MP4 file [1] | DASH and fragmented MP4 on live sites        |
| Media Source players (`blob:` addresses)                            | Yes, as a player                                                    | No                         | Yes, when the stream it plays is visible to MediaGrab | No                         | When the stream cannot be seen  | Test fixtures only                                                 | Live sites                                   |
| Encrypted or DRM-protected media (EME, Widevine, PlayReady)         | Yes, as protected                                                   | No                         | No                                                    | No                         | Always                          | Test fixtures only                                                 |                                              |
| Skool classroom: native lesson video                                | Yes, including lessons that change without reloading the page       | If the lesson loads a file | Yes, when the lesson's stream is unencrypted [4]      | No                         | Encrypted lessons               | No: no classroom access during development                         | The live site                                |
| Skool classroom: YouTube lessons                                    | Yes: title, thumbnail, YouTube link                                 | No                         | No                                                    | Yes                        |                                 | YouTube embeds checked with a public video [1]                     | The live site                                |
| Skool classroom: Loom, Vimeo and Wistia lessons                     | Yes; asks for access to the player's site [5]                       | If the player loads a file | If the player loads an unencrypted stream             | No (the owner decides)     | Encrypted players               | Vimeo embed recognition checked with a public video [1]            | The live site; Loom and Wistia on live sites |
| YouTube watch pages, Shorts and embeds                              | Yes: title, thumbnail, duration, YouTube link                       | No                         | No                                                    | Yes (YouTube Studio)       | Downloading from the player     | Yes, Chromium and Brave [1]                                        |                                              |
| vimeo.com video pages                                               | From the page address                                               | Not checked                | Not checked                                           | No (the owner decides)     |                                 | No: vimeo.com showed a human check to the automated browser        | Yes                                          |
| Dailymotion, Facebook, TikTok, Twitch embeds                        | From the embed address                                              | No                         | No                                                    | Yes                        | Downloading from the player     | No                                                                 | Live sites                                   |
| Mux, JW Player, Brightcove, Bunny Stream, Cloudflare Stream players | From the embed or stream address                                    | If a file is loaded        | If the stream is unencrypted and visible              | No                         | Encrypted streams               | Mux public test stream only [1]                                    | Players on live sites                        |
| Vidyard, Google Drive, Streamable embeds                            | From the embed address                                              | If a file is loaded        | If the stream is unencrypted and visible              | No (the owner decides)     |                                 | No                                                                 | Live sites                                   |
| Unknown players in frames from other sites                          | When the frame asks for player features [6]                         | After access               | After access                                          | No                         |                                 | Test fixtures only                                                 | Live sites                                   |

1. Checked on 2026-12-03 with the shipped build in Chromium 159 and Brave
   1.100, opened with the toolbar button: the MDN sample
   (`developer.mozilla.org/shared-assets/videos/flower.mp4`, CC0), the Mux
   public HLS test stream (`test-streams.mux.dev`), YouTube's first public
   upload (`jNQXAC9IVRw`) on its watch page, a Short, its embed page and an
   embed in a local page, and a public Vimeo video embedded in a local page.
   Saved files were checked with `ffprobe` and a full decode with `ffmpeg`.
2. HTTP 206 partial responses, generic types such as
   `application/octet-stream` and `Content-Disposition` file names are read
   from the response headers. MediaGrab sees response headers only on sites it
   may access; with the toolbar button alone it relies on the page content and
   the browser's resource timing.
3. Video and audio are joined into one MP4 file when they are separate
   renditions. When an MP4 file cannot hold the stream's codecs, the original
   files are kept unchanged. See [streaming.md](streaming.md).
4. MediaGrab saves what the lesson page itself loads in your signed-in
   browser. It never bypasses sign-in, memberships, signed address limits or
   encryption.
5. Embedded players run in a frame from the player's own site. MediaGrab
   needs access to that site to look inside the frame; the popup offers an
   _Allow_ button for it. Without access the player is listed with the status
   _Additional site permission required_.
6. Frames whose `allow` attribute asks for autoplay and full screen,
   encrypted media or picture-in-picture. Diagnostics list the other frames
   too, marked _No player found_, with an _Allow_ button in case one of them
   holds a player MediaGrab does not recognise.

### Page behaviour covered by automated tests

The end-to-end suite (synthetic pages, no real sites) covers players added
after the page loads, lazily loaded frames (`data-src`), lessons that change
through single-page-app navigation, media inside open, closed and nested
shadow roots, several players on one page with their own statuses, media
loaded before the popup is opened, site access requests that reach the
browser's prompt, and a service worker restart. The release package tests add
access to all websites kept through a browser restart and an update, and its
removal. See [testing.md](testing.md).

## Why version 116

| API                                                         | Used for                                                   | Available since |
| ----------------------------------------------------------- | ---------------------------------------------------------- | --------------- |
| `chrome.runtime.getContexts`                                | Finding the offscreen document                             | Chrome 116      |
| `chrome.offscreen` (reason `BLOBS`)                         | Stream assembly                                            | Chrome 109      |
| `documentId` and `documentLifecycle` in `webRequest` events | Ignoring requests of previous, prerendered or cached pages | Chrome 106      |
| `chrome.storage.session`                                    | Detected media and download queue in memory                | Chrome 102      |
| `chrome.scripting.registerContentScripts`                   | Automatic detection on allowed sites                       | Chrome 96       |
| Origin private file system writable streams                 | Writing stream files to disk                               | Chrome 86       |

The manifest's `minimum_chrome_version` is 116, so older browsers refuse to
install it instead of failing later.

## Differences between browsers

- **Brave:** Shields may block requests on some sites, including media from
  ad networks. Media that Brave blocks never loads, so MediaGrab does not see
  it either. The extensions page is `brave://extensions`.
- **Edge:** the extensions page is `edge://extensions`, with _Developer mode_
  in the left sidebar; private windows are called InPrivate.
- **Chrome:** on some versions, Chrome shows a notice about developer-mode
  extensions after start-up. This is expected for unpacked extensions.

## Firefox

Firefox supports Manifest V3 but not offscreen documents, and it runs the
background as an event page rather than a service worker. Most of MediaGrab is
browser-independent (`src/core`), and WXT can build for Firefox; the work left
is moving stream assembly into the background page, adapting permission
requests, and running the test suite in Firefox.
