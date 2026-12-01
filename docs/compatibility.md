# Browser compatibility

MediaGrab is a Manifest V3 extension for Chromium-based browsers, version 116
or later.

## Status

| Browser                                    | Package  | Status      | How it was checked                                                                                                                                                                                                                                       |
| ------------------------------------------ | -------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chromium 159                               | `chrome` | Supported   | Full end-to-end suite (49 tests), locally and in CI on every push                                                                                                                                                                                        |
| Brave 1.100 (Chromium 158)                 | `chrome` | Supported   | Full end-to-end suite (49 tests) run locally with `BROWSER_PATH`, all passing                                                                                                                                                                            |
| Google Chrome 116+                         | `chrome` | Supported   | Same engine and extension APIs as Chromium. Chrome no longer accepts unpacked extensions from the command line (checked with Chrome 158), so the automated suite cannot run in it; install and use it as described in [installation.md](installation.md) |
| Microsoft Edge 116+                        | `edge`   | Supported   | Same engine and extension APIs. Not covered by automated tests                                                                                                                                                                                           |
| Opera, Vivaldi and other Chromium browsers | `chrome` | Not tested  | Expected to work if they support Manifest V3 and the APIs below                                                                                                                                                                                          |
| Firefox                                    |          | Not yet     | Planned; see [roadmap.md](roadmap.md)                                                                                                                                                                                                                    |
| Safari                                     |          | Not planned |                                                                                                                                                                                                                                                          |

The Chrome and Edge packages are currently the same build (their ZIP files
are byte for byte identical); they are published separately so each browser
has a clearly named download.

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
