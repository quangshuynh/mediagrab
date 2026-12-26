# Compatibility

Which browsers and websites MediaGrab was tested with, how, and what is not
known. The results on this page were measured on 2026-12-25 with version 1.1.0,
unless a section names another date.

- [How to read this page](#how-to-read-this-page)
- [Browsers](#browsers)
- [Menu, shortcuts and permission prompt](#menu-shortcuts-and-permission-prompt)
- [Sites and players](#sites-and-players)
- [Detection on public pages](#detection-on-public-pages)
- [Downloads from public pages](#downloads-from-public-pages)
- [Skool](#skool)
- [Differences between browsers](#differences-between-browsers)

## How to read this page

There are three kinds of evidence, and one does not replace another:

- **Test pages.** The automated tests run in a real browser with the real extension,
  on pages that belong to this project. They show that MediaGrab handles pages built
  like that. They say nothing certain about any website.
- **Public websites.** A script opened real pages and compared the list in the popup
  with what the page shows. Websites change: these results are true for the day they
  were measured.
- **The browser's own menu, keys and prompts,** which web tests cannot reach. A
  script for Windows operated them like a person does.

| Word        | Meaning                                                         |
| ----------- | --------------------------------------------------------------- |
| Passed      | Done with this version, with the expected result                |
| Failed      | Done with this version, with another result                     |
| Skipped     | The test cannot run in this browser; the reason is below        |
| Not checked | Nobody has tried it with this version, so the result is unknown |

## Browsers

| Browser                      | Package  | Browser tests     | Package tests       | Menu, shortcuts and prompt | Public websites                                |
| ---------------------------- | -------- | ----------------- | ------------------- | -------------------------- | ---------------------------------------------- |
| Chromium 161.0.8219.4        | `chrome` | 152 of 152 passed | 3 of 3 passed       | Passed                     | Passed: all those below                        |
| Chromium 159.0.8154.6        | `chrome` | 152 of 152 passed | 3 of 3 passed       | Passed                     | Passed: all those below                        |
| Google Chrome 159.0.8154.113 | `chrome` | 152 of 152 passed | 2 passed, 1 skipped | Passed                     | Passed: 12 of the pages, with the same results |
| Brave 159.1.101.68           | `chrome` | 152 of 152 passed | 3 of 3 passed       | Passed                     | Passed: 12 of the pages, with the same results |
| Microsoft Edge 159.0.4402.55 | `edge`   | 152 of 152 passed | 2 passed, 1 skipped | Not checked                | Not checked                                    |

- Google Chrome, Microsoft Edge and Brave are at version 159 now. Chromium 161 comes
  with the testing tool and shows what they will do some weeks from now.
- Chromium, Google Chrome and Brave were tested on Windows 11. Microsoft Edge is not
  installed on the computer used for development: its tests ran on Linux, in the
  [release candidate workflow](releasing.md#2-try-a-release-candidate). The workflow
  also ran them in Google Chrome and Chromium, with the same results as on Windows.
- **Package tests** install the ZIP file in a new profile, save a video, and update the
  published version 1.0.0 to it, once with a restart of the browser.
- **Skipped in Google Chrome and Microsoft Edge:** the test that access to websites
  survives a restart of the browser. These browsers forget an extension that a testing
  tool installed as soon as they close. That settings and history survive was tested.
- **Not checked in any browser:** downloads from public websites with this version (see
  [below](#downloads-from-public-pages)), and macOS.

| Other browsers                             | State                                                                                                                                                                 |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chrome, Edge and Brave 116 to 158          | Expected to work, not checked. MediaGrab uses no browser feature newer than version 116 ([list](#why-version-116)); opening the popup by itself needs version 127 [1] |
| Opera, Vivaldi and other Chromium browsers | Not checked                                                                                                                                                           |
| Chromium browsers before version 116       | Not supported: the browser refuses to install MediaGrab                                                                                                               |
| Firefox                                    | Not supported, planned; see [below](#firefox)                                                                                                                         |
| Safari                                     | Not supported, not planned                                                                                                                                            |

1. When _Save with MediaGrab_ needs an answer from you, it opens the popup. Older
   versions show an exclamation mark on the icon instead; click it.

The Chrome and Edge packages hold the same files. They are published separately so
that each browser has a clearly named download.

## Menu, shortcuts and permission prompt

The browser draws these itself, so a web test cannot use them. A script for Windows
opened the shipped extension in a new profile, opened the real menu, pressed the real
keys and answered the real prompt, on this project's test pages. All of it passed in
Chromium, Google Chrome and Brave, in each with the same result.

| What was done                                                                                         | Result                                                                                                                  |
| ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Right click on a video, a sound and a picture                                                         | _Save with MediaGrab_ is there                                                                                          |
| Right click on a link to a file (also in capital letters or with a query) and to a stream             | _Save link with MediaGrab_ is there                                                                                     |
| Right click on a picture that is a link to a file                                                     | Both, in a submenu                                                                                                      |
| Right click on a link to a page, and on text                                                          | No entry                                                                                                                |
| Choosing the entry on a video, a sound, a picture, a link and a stream, without access to any website | The files are the same as on the server. The stream was saved as one MP4 file                                           |
| Alt+Shift+G                                                                                           | MediaGrab opens and has scanned the page                                                                                |
| Alt+Shift+M                                                                                           | The download manager opens; if it is open already, it comes to the front                                                |
| _Detect automatically here_, then _Deny_                                                              | Nothing changes, and MediaGrab does not ask again by itself                                                             |
| The same, then _Allow_                                                                                | MediaGrab may read this website and no other. After the page is loaded again, the number is on the icon without a click |
| _Allow access_ for two streams on a server that MediaGrab may not read                                | One prompt covers both. Then both can be downloaded                                                                     |
| The same on a server that answers only its own pages                                                  | One prompt. Then _Stream found, but not available_ with the server's refusal, and no further question                   |

**Not checked with the real prompt:** _Allow access to all websites_ in Settings, that
access survives a restart of the browser, and _Allow access_ next to a download. The
automated tests cover what follows after such an answer.

## Sites and players

MediaGrab does not support every website. It recognises players and media that
a page shows or loads in the open, and saves only what it can read without
getting around how a site controls access. Finding something and being able to
save it are two different things, so they are listed separately.

| Site or player                                                 | What is recognised                                                                   | What can be saved                                                       | Seen on public websites                                                                                                                          |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Video, audio, image and subtitle files in a page               | The file with its format, and size and length where known. Other formats beneath it  | Yes                                                                     | Yes: MDN, Wikimedia Commons, Wikipedia, archive.org, ReactPlayer's demo                                                                          |
| Files behind addresses without an extension                    | From the server's answer; needs access to the site [1]                               | Yes                                                                     | No: test pages only                                                                                                                              |
| HLS and DASH streams, on demand and not encrypted              | One entry per stream, with its qualities, audio tracks and subtitles, and its player | Yes, as one MP4 file when its codecs allow it [2]                       | Yes: hls.js, dash.js, Apple, Plyr, Video.js, Media Chrome, Mux, player.style, ReactPlayer's demo                                                 |
| Media Source players (`blob:` addresses)                       | The player, and its stream when MediaGrab can see it                                 | The stream                                                              | Yes: hls.js, dash.js, Plyr, Video.js, Media Chrome, Mux                                                                                          |
| Players inside web components (shadow DOM)                     | Like all others. Closed ones too, which only test pages showed                       | As above                                                                | Yes: Media Chrome, Mux, player.style                                                                                                             |
| Media that loads only when it is scrolled to or played         | Once the page names it                                                               | As above                                                                | Yes: a demo of the browser's lazy loading, Wikipedia                                                                                             |
| Pages that change without reloading                            | The media of the page that is open; what was found before under _This site_          | As above                                                                | Yes: YouTube, ReactPlayer's demo                                                                                                                 |
| Encrypted and DRM-protected media                              | As protected                                                                         | Never                                                                   | Yes: a protected stream in Vimeo's player                                                                                                        |
| Live streams                                                   | As live                                                                              | No                                                                      | No: test pages only                                                                                                                              |
| YouTube watch pages, Shorts and embedded videos                | Title, length, picture size, and links to the official ways to download              | No. For your own uploads: YouTube Studio                                | Yes                                                                                                                                              |
| Vimeo player and embedded videos                               | Title, subtitles, and the stream or that it is protected                             | Files and unencrypted streams that the player loads                     | Yes: two public videos, one of them protected. The website vimeo.com itself showed a check for humans, which MediaGrab's tests do not get around |
| Loom embeds and pages                                          | Title, format, size and length                                                       | Files and unencrypted streams, after you allow the player's site        | Yes: the sample video of Loom's documentation, and loom.com                                                                                      |
| Wistia embeds                                                  | Title, format, subtitles; size and length once it plays                              | Files and unencrypted streams, after you allow the player's site        | Yes: the sample video of Wistia's documentation, and wistia.com                                                                                  |
| Dailymotion, Facebook, TikTok and Twitch                       | The player, with a link to the platform                                              | No: only through the platform's own tools                               | Yes: one embedded video each, and a clip of Twitch                                                                                               |
| Mux, JW Player, Brightcove, Bunny Stream and Cloudflare Stream | From the address of the embed or stream                                              | Files and unencrypted streams                                           | Mux: yes. The others: no                                                                                                                         |
| Vidyard, Google Drive and Streamable embeds                    | From the address of the embed                                                        | Files and unencrypted streams, after you allow the player's site        | No                                                                                                                                               |
| Players MediaGrab does not know, in frames from other sites    | When the frame asks for what players need [3]                                        | After you allow the player's site                                       | Yes: Spotify in ReactPlayer's demo                                                                                                               |
| Skool classroom                                                | Lesson videos, embedded players, and changing lessons without reloading              | Lesson streams that are not encrypted and that Skool's server gives out | **No**: see [Skool](#skool)                                                                                                                      |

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

Opened in Chromium with access to all websites, without signing in anywhere. The list
in the popup was compared with what the page really offers. Nothing was downloaded.

### Websites

| Page                                                       | Result                                                                                                                                                              |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MDN: `<video>`, `<audio>` and `<track>` pages              | The sample files, once each, with sizes and lengths, their other formats and subtitles beneath them                                                                 |
| MDN: a media file opened directly                          | The file, with size and length                                                                                                                                      |
| Wikimedia Commons: a video                                 | One entry with 6 other versions and 31 subtitle languages, the original file, and the pictures of the page. Once it plays, its stream comes first in the same entry |
| Wikimedia Commons: a sound and a picture                   | The original file, its other version, and earlier versions, which are named by their date                                                                           |
| Wikipedia: an article with videos and recordings           | 3 videos and 2 recordings with their titles, other versions and subtitles; the pictures. A video that plays is still one entry, with its stream first               |
| archive.org: a public domain film                          | The MP4, AVI and Ogg files under their names. The MP4 file is listed twice, because the page uses two addresses for it                                              |
| archive.org: a LibriVox audiobook                          | The chapters in their order, in their formats                                                                                                                       |
| hls.js and dash.js demos                                   | One stream each, with 5 and 10 qualities, and the length of the video in the player                                                                                 |
| Apple's HLS examples (MPEG-TS and fragmented MP4)          | One stream each, with 5 and 8 qualities                                                                                                                             |
| Plyr, Video.js, Media Chrome, Mux and player.style         | One entry for each video, with its qualities. Preview pictures for the seek bar are called that, and no longer subtitles                                            |
| ReactPlayer's demo, one player after the other             | A file, HLS, DASH and Mux: the one that plays comes first, and each has an entry of its own                                                                         |
| A page with 100 pictures that load while scrolling         | 100 pictures, with their sizes once they have loaded                                                                                                                |
| Shaka Player's demo, before a video is chosen              | _Media source unavailable_, and the pictures of its list                                                                                                            |
| Blender's download folder (only ZIP files)                 | Nothing, which is right                                                                                                                                             |
| YouTube: a watch page                                      | The video with title, length and picture size, _Official download required_ and the official links. The sounds of YouTube's buttons are not in its way              |
| YouTube: another video without reloading the page          | The new title, length and picture size; the last two only once an advertisement in front of the video is over                                                       |
| YouTube Shorts, opened directly, and the next by arrow key | Each Short with its title, length and picture size, _Official download required_                                                                                    |
| loom.com and a shared Loom video                           | The videos with sizes and lengths. Clips that play by themselves are marked _Preview_                                                                               |
| wistia.com                                                 | The page's video with 6 qualities and 7 subtitle languages; clips that play by themselves are marked _Preview_                                                      |
| vimeo.com                                                  | **Not checked:** the website showed a check for humans                                                                                                              |

### With nothing but a click

Most people allow nothing and click MediaGrab's button on the page. The websites above
were opened this way too, with the package as it is published. Left out were loom.com,
wistia.com, ReactPlayer's demo and going from one YouTube video to the next. The results
were the same, with these differences:

| Page                                       | Without access to it                                                                                                                                                                                            |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| All pages with files                       | The size of a file is mostly unknown: only the server's answer tells it                                                                                                                                         |
| Streams that were loaded before the click  | The same streams and qualities. The popup mostly says _Same length as the video in the page's player_, as it has not seen the player ask for the stream                                                         |
| Video.js                                   | Only the player. The page makes more requests than the browser remembers, so the stream cannot be seen any more. The popup says what helps: detect automatically on this site, then reload the page             |
| MDN: `<video>`, `<audio>`, `<track>` pages | Only pictures. The examples run in frames of another website, which _Diagnostics_ lists with an _Allow_ button                                                                                                  |
| Wikimedia Commons and Wikipedia: videos    | _Playback has not started_. After you play the video and open MediaGrab again, its stream is listed first. On Wikipedia, whose player tries several formats, those it tried before are entries of their own [1] |

1. With access, MediaGrab has read before that the page names them for the same video.

### Players embedded in another page

| Player                                                 | Without access to its site                                   | With access                                                                                 |
| ------------------------------------------------------ | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| YouTube                                                | The player, _Official download required_, the official links | Also title, and once it plays, length and picture size                                      |
| Vimeo, a protected video                               | The player, _Allow player.vimeo.com_                         | _Protected media unsupported_: the stream is encrypted (PlayReady). Four subtitle languages |
| Vimeo, a video that is not protected                   | Not checked                                                  | One stream with 4 qualities, two sound tracks and English subtitles                         |
| Loom                                                   | The player, _Allow loom.com_                                 | One WebM file, 1280 × 800, 20 seconds                                                       |
| Wistia                                                 | The player, _Allow fast.wistia.net_                          | One MP4 file with English subtitles; size and length once it plays                          |
| Twitch (video and clip), Facebook, TikTok, Dailymotion | Not checked                                                  | The player, _Official download required_. No video or sound that it loads is offered        |

## Downloads from public pages

**These downloads were made with version 1.0.1 on 2026-12-22. They were not repeated
with version 1.1.0,** and are on the list of
[manual checks](testing.md#manual-checks-before-a-release). How MediaGrab saves files and
streams is tested automatically with local files, whose copies are compared byte for
byte or played back.

All of this media is openly licensed or a public test stream. Each saved file was read
with FFprobe and decoded from beginning to end with FFmpeg without an error.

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

**Nobody has checked this version on the live website.** Lessons are visible only to
members of a classroom, and none was available to these tests.

What is known about the live website comes from the maintainer:

| Date          | Version        | What was seen in a real classroom                                                                                                                                               |
| ------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-03    | 1.0.0          | A lesson was detected, and its lowest quality was saved and played with sound                                                                                                   |
| December 2026 | 1.0.0 or 1.0.1 | 93 entries, many of them repeated HLS playlists; HTTP 403 when they were read; repeated questions for access to delivery servers; an entry of 720 × 900 pixels and five seconds |

What is known about this version comes from a
[synthetic course page](testing.md#the-course-page) that behaves in the way that was
reported. It shows 27 entries in versions 1.0.0 and 1.0.1:

| On the test page                                   | Before                                                                                                                                              | Version 1.1.0                                                                                    |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| A lesson whose stream is requested again and again | 27 entries, each with a download button                                                                                                             | One entry with its qualities, and the clip beside it marked _Preview_                            |
| The server answers only its own pages (HTTP 403)   | 27 requests, 27 errors, and _Allow access_ although access was there                                                                                | One request, one entry that says so, no question for access                                      |
| The addresses have expired                         | The same                                                                                                                                            | "The address of this stream has expired", no request; found again after the page is loaded again |
| MediaGrab has no access to the delivery servers    | 25 questions for three servers                                                                                                                      | One question                                                                                     |
| The next lesson is opened                          | Several entries for it. None when the page asked for its stream early; the stream of the lesson before under the new title when an answer came late | The lesson that is open, once; the one before under _This site_                                  |
| One embedded player shows all lessons              | In 1.0.1 five more entries with each lesson, all under the title of the one that is open                                                            | The lesson that is open, once                                                                    |

**This does not prove that lessons on Skool can be saved.** If Skool's server answers
only its own player, MediaGrab says so and does not get around it. Whether that is the
case, or whether the addresses had only expired, can be found out only in a classroom:
the [Skool checklist](testing.md#skool-checklist) says what to try, and which results
are safe to share.

MediaGrab saves only what the lesson loads in your signed-in browser. It never gets
around sign-in, memberships, expired links or encryption, and whether you may keep a
lesson is up to its owner.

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
  it either. The extensions page is `brave://extensions`. Brave writes the shortcuts
  as Shift+Alt+G and Shift+Alt+M; the keys are the same.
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
