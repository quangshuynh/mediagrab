# Compatibility

Which browsers and websites MediaGrab was tested with, how, and what is not
known. The results on this page were measured on 2026-12-22 with version 1.0.1.

- [What the words mean](#what-the-words-mean)
- [Browsers](#browsers)
- [Sites and players](#sites-and-players)
- [Detection on public pages](#detection-on-public-pages)
- [Downloads from public pages](#downloads-from-public-pages)
- [Skool](#skool)
- [Differences between browsers](#differences-between-browsers)

## What the words mean

| Status           | Meaning                                                                                                                                         |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Fully tested     | All automated browser tests and all release package tests pass in this browser, and media from public websites was found and downloaded with it |
| Partially tested | The same, with a gap that is stated                                                                                                             |
| Expected to work | It has the same engine and the browser features MediaGrab needs, but nobody has tried this version of MediaGrab in it                           |
| Not tested       | Nothing is known                                                                                                                                |
| Unsupported      | It does not work there                                                                                                                          |

In all tests a script operates the real browser: it opens pages, clicks
MediaGrab's toolbar button, uses the popup and reads the files that were
saved. A script cannot answer the browser's own permission prompts. That step
is on the list of [manual checks](testing.md#manual-checks-before-a-release).

## Browsers

| Browser                                    | Package          | Status           | Evidence                                                                                                                                                                                                                                                                                       |
| ------------------------------------------ | ---------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chromium 159.0.8154.6                      | `chrome`         | Fully tested     | All 98 browser tests and 3 package tests, also in CI for every change; all the websites below                                                                                                                                                                                                  |
| Brave 159.1.101.67                         | `chrome`         | Fully tested     | All 98 browser tests and 3 package tests; four public pages, with downloads                                                                                                                                                                                                                    |
| Google Chrome 159.0.8154.113               | `chrome`         | Partially tested | All 98 browser tests and 2 of the 3 package tests; four public pages, with downloads. The gap: Chrome forgets an extension that a testing tool installed as soon as it closes, so the test that access to websites survives a restart cannot run in it. Settings and history were tested there |
| Microsoft Edge 159.0.4402.55               | `edge`           | Partially tested | All 98 browser tests and 2 of the 3 package tests, in the [release candidate workflow](releasing.md#2-try-a-release-candidate). The gaps: the same package test as in Google Chrome cannot run, and no public website was opened in Edge                                                       |
| Chrome, Edge and Brave 116 to 158          | `chrome`, `edge` | Expected to work | MediaGrab uses no browser feature newer than version 116 ([list](#why-version-116)). Older versions were not tried                                                                                                                                                                             |
| Opera, Vivaldi and other Chromium browsers | `chrome`         | Not tested       |                                                                                                                                                                                                                                                                                                |
| Chromium browsers before version 116       |                  | Unsupported      | The browser refuses to install MediaGrab                                                                                                                                                                                                                                                       |
| Firefox                                    |                  | Unsupported      | Planned; see [below](#firefox)                                                                                                                                                                                                                                                                 |
| Safari                                     |                  | Unsupported      | Not planned                                                                                                                                                                                                                                                                                    |

Chromium, Brave and Google Chrome were tested on Windows 11, and Chromium,
Google Chrome and Microsoft Edge on Linux. macOS was not tried.

The Chrome and Edge packages hold the same files. They are published
separately so that each browser has a clearly named download.

## Sites and players

MediaGrab does not support every website. It recognises players and media that
a page shows or loads in the open, and saves only what it can read without
getting around how a site controls access. Finding something and being able to
save it are two different things, so they are listed separately.

| Site or player                                                 | What is recognised                                                      | What can be saved                                                | Tried on real websites                                                                                                                       |
| -------------------------------------------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Video, audio, image and subtitle files in a page               | The file with its format, and size and length where known               | Yes                                                              | Yes: MDN, Wikimedia Commons, Wikipedia, archive.org                                                                                          |
| Files behind addresses without an extension                    | From the server's answer; needs access to the site [1]                  | Yes                                                              | No: test pages only                                                                                                                          |
| HLS and DASH streams, on demand and not encrypted              | One entry per stream, with its qualities, audio tracks and subtitles    | Yes, as one MP4 file when its codecs allow it [2]                | Yes: hls.js, dash.js, Apple, Unified Streaming, Plyr, Video.js, Wikimedia Commons                                                            |
| Media Source players (`blob:` addresses)                       | The player, and its stream when MediaGrab can see it                    | The stream                                                       | Yes: hls.js, dash.js, Plyr, Video.js                                                                                                         |
| Encrypted and DRM-protected media                              | As protected                                                            | Never                                                            | Yes: a protected stream in Vimeo's player                                                                                                    |
| Live streams                                                   | As live                                                                 | No                                                               | No: test pages only                                                                                                                          |
| YouTube watch pages, Shorts and embedded videos                | Title, length, picture size, and links to the official ways to download | No. For your own uploads: YouTube Studio                         | Yes                                                                                                                                          |
| Vimeo player and embedded videos                               | Title, subtitles, and the stream or that it is protected                | Files and unencrypted streams that the player loads              | Yes: one public video, which is protected. The website vimeo.com itself showed a check for humans, which MediaGrab's tests do not get around |
| Loom and Wistia embeds                                         | From the address of the embed                                           | Files and unencrypted streams, after you allow the player's site | No                                                                                                                                           |
| Dailymotion, Facebook, TikTok and Twitch embeds                | From the address of the embed                                           | No: only through the platform's own tools                        | No                                                                                                                                           |
| Mux, JW Player, Brightcove, Bunny Stream and Cloudflare Stream | From the address of the embed or stream                                 | Files and unencrypted streams                                    | Mux: yes, on Video.js's own website. The others: no                                                                                          |
| Vidyard, Google Drive and Streamable embeds                    | From the address of the embed                                           | Files and unencrypted streams, after you allow the player's site | No                                                                                                                                           |
| Players MediaGrab does not know, in frames from other sites    | When the frame asks for what players need [3]                           | After you allow the player's site                                | No: test pages only                                                                                                                          |
| Skool classroom                                                | Lesson videos, embedded players, and changing lessons without reloading | Lesson streams that are not encrypted                            | Not for this version: see [Skool](#skool)                                                                                                    |

1. Such files are recognised by the type and the file name the server sends.
   MediaGrab sees those only on sites it may access; after a click on its
   button alone it relies on the page's content.
2. Separate picture and sound are joined into the same file. When an MP4 file
   cannot hold the codecs, the original files are kept. See
   [streaming.md](streaming.md#mp4-output).
3. Frames that ask for autoplay and full screen, encrypted media or
   picture-in-picture. _Diagnostics_ lists the other frames too, with an
   _Allow_ button in case one of them holds a player after all.

An embedded player runs on its own website, which the browser protects
separately. MediaGrab lists it with _Additional site permission required_ and
an _Allow_ button until it may read that website.

## Detection on public pages

Opened in Chromium with the shipped extension and access to all websites. The
list in the popup was compared with what the page really offers.

| Page                                                       | Result                                                                                                                                                  |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MDN: `<video>`, `<audio>` and `<track>` pages              | The sample files, with sizes and lengths, no duplicates                                                                                                 |
| MDN: a media file opened directly                          | The file, with size and length                                                                                                                          |
| Wikimedia Commons: video, audio and image pages            | The original file and its other formats; earlier versions named by their date. Subtitles only in the first moments: the page removes them after loading |
| Wikipedia: an article with many recordings                 | 10 videos, 8 recordings and the images                                                                                                                  |
| archive.org: a public domain film                          | The MP4, AVI and Ogg files under their names. The MP4 file is listed twice, because the page uses two addresses for it                                  |
| hls.js demo                                                | One HLS stream with 5 qualities, and a note for the player                                                                                              |
| dash.js sample                                             | One DASH stream with 10 qualities                                                                                                                       |
| Apple's HLS example (fragmented MP4)                       | One stream with 8 qualities                                                                                                                             |
| Plyr and Video.js websites                                 | One stream each (5 and 7 qualities), the poster image, and a subtitle track that holds preview pictures                                                 |
| Blender's download folder (only ZIP files)                 | Nothing, which is right                                                                                                                                 |
| YouTube watch page                                         | The video first, with title, length and picture size, _Official download required_ and the official links                                               |
| YouTube Shorts, opened directly, and the next by arrow key | Each Short with its title, length and picture size, _Official download required_                                                                        |
| YouTube: another video without reloading the page          | The new title at once. The length can be that of an advertisement until the video itself starts                                                         |
| YouTube and Vimeo videos embedded in a page                | One entry per player with the title. Vimeo's stream is refused as protected; its 4 subtitles are listed                                                 |
| vimeo.com                                                  | Not checked: the website showed a check for humans                                                                                                      |

After a click on MediaGrab's button without access to any website, four of
these pages were opened in Chromium, Brave and Google Chrome: nothing was
listed before the click, and the page's media after it.

## Downloads from public pages

Files chosen in the popup and saved by Chromium. All of this media is openly
licensed or a public test stream. Each saved file was read with FFprobe and
decoded from beginning to end with FFmpeg without an error.

| Source                                                             | Saved as                                    | Length  |
| ------------------------------------------------------------------ | ------------------------------------------- | ------- |
| MDN `flower.mp4` and `flower.webm`                                 | The same files, 1.1 MB and 0.6 MB           | 5.1 s   |
| Wikimedia `Example.ogg` and `Example.jpg`                          | The same files, 105 KB and 9 KB             | 6.1 s   |
| archive.org: Big Buck Bunny (through a redirect)                   | The same MP4 file, 61.9 MB                  | 596.5 s |
| hls.js demo: Big Buck Bunny (HLS, MPEG-TS, H.264 and AAC)          | One MP4 file, 19.6 MB                       | 634.6 s |
| dash.js sample: Big Buck Bunny (DASH, separate sound)              | One MP4 file, 21.0 MB                       | 634.6 s |
| Wikimedia: Big Buck Bunny (HLS and DASH, VP9 and Opus)             | One MP4 file each, 38.9 MB                  | 634.6 s |
| Wikimedia: the same film as DASH in WebM                           | Two files, picture 31.3 MB and sound 6.6 MB | 634.6 s |
| Unified Streaming: Tears of Steel (HLS, the entry with sound only) | One M4A file, 6.0 MB                        | 734.0 s |

`flower.webm`, `Example.ogg`, `Example.jpg` and the hls.js demo's stream were
also saved in Brave and Google Chrome, after a click on MediaGrab's button and
without access to any website, with the same results.

Seven public test streams (Akamai, Axinom, Apple, Unified Streaming, DASH-IF
and Mux; H.264, HEVC and AAC) were also compared with their sources after
joining: the same number of frames, identical decoded pictures and sound, and
no frame shown more than 0.1 ms earlier or later than in the source.

## Skool

**The live website was not tested with this version.** Lessons are only visible
to members of a classroom, and no classroom was available to these tests.

- What is tested automatically is a page built like a classroom: a lesson video
  inside a web component, lessons that change without reloading, and lessons
  with embedded YouTube, Vimeo, Loom and Wistia players. These tests show that
  MediaGrab handles such a page. They do not prove that it works on Skool
  itself, which can change at any time.
- For version 1.0.0 the maintainer reported on 2026-12-03 that a lesson in their
  own classroom was detected and that its lowest quality played with sound.
  That check has not been repeated for this version.

If you have access to a classroom, the
[Skool checklist](testing.md#skool-checklist) says what to try and which results
are safe to share. MediaGrab saves only what the lesson loads in
your signed-in browser. It never gets around sign-in, memberships, expired
links or encryption, and whether you may keep a lesson is up to its owner.

## Why version 116

| API                                                         | Used for                                                   | Available since |
| ----------------------------------------------------------- | ---------------------------------------------------------- | --------------- |
| `chrome.runtime.getContexts`                                | Finding the offscreen document                             | Chrome 116      |
| `AbortSignal.any`                                           | Cancelling a stream's requests                             | Chrome 116      |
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
- **HLS without a player script:** recent versions of these browsers play HLS
  by themselves, so a page can use a stream like a file, and a stream's address
  can be opened directly. MediaGrab lists the stream in both cases.

## Firefox

Firefox supports Manifest V3 but not offscreen documents, and it runs the
background as an event page rather than a service worker. Most of MediaGrab is
browser-independent (`src/core`), and WXT can build for Firefox; the work left
is moving stream assembly into the background page, adapting permission
requests, and running the test suite in Firefox.
