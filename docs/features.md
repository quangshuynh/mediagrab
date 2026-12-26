# Features

Every feature with its status. What works on which website is a separate
question: see [compatibility.md](compatibility.md#sites-and-players).

| Area                     | What MediaGrab does                                                                                                                                       | Status                                         |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Detection on request     | Clicking the toolbar button scans the current page once (`activeTab`), with no standing website access                                                    | Supported                                      |
| Automatic detection      | On sites you allow (one by one, or all), watches pages as they change: lazy-loaded images, players added later, single-page-app navigation, frames        | Supported                                      |
| Network detection        | Notices media and stream manifests that players request in the background, reading only response type, size and suggested file name                       | Supported                                      |
| Page content             | `<video>`, `<audio>`, `<source>`, `<img>`, `srcset`, `<picture>`, lazy-loading attributes, `<track>`, media links, `<embed>`/`<object>`, Open Graph media | Supported                                      |
| Classification           | Deterministic: content type, `type` attribute, file extension, element; duplicates merged; ad and thumbnail detection; "Unknown" instead of guesses       | Supported                                      |
| Direct downloads         | Browser download manager, queue with a concurrency limit, pause, resume, cancel, automatic retries, duplicate-name handling, safe file names              | Supported                                      |
| Players and embeds       | Video players on the page, in shadow DOM and in frames (YouTube, Vimeo, Loom, Wistia and others), with title, thumbnail, duration and a link to the video | Supported (recognition)                        |
| One entry per video      | Qualities, sound tracks, subtitles, other formats and the cover picture beneath the video they belong to; what is uncertain is said                       | Supported                                      |
| Earlier pages            | The popup shows this page, this site or all pages; what a tab showed before stays until it closes, and can be turned off                                  | Supported                                      |
| Quick Grab               | _Save with MediaGrab_ in the browser's menu on media and links to media; shortcuts to scan the page and to open the download manager                      | Supported                                      |
| Page and player status   | One status per page and per player, from "Stream detected" to "Official download required", with what to do next                                          | Supported                                      |
| Diagnostics              | Why media was or was not found, and why it cannot be saved, with a report to share that contains no page addresses, titles or other page content          | Supported                                      |
| HLS and DASH             | Quality, audio track and subtitle selection; segments assembled into one MP4 file on disk without re-encoding or holding it in memory                     | Supported (VOD, unencrypted)                   |
| Separate audio and video | Joined into one MP4 file without re-encoding when both are fragmented MP4, or MPEG-TS with H.264 and AAC                                                  | Supported ([details](streaming.md#mp4-output)) |
| Encrypted, DRM, live     | Recognised, labelled and explained                                                                                                                        | Never downloaded / live: not in this version   |
| Official download tools  | Platforms that allow downloads only through their own tools are named, with a link to them (YouTube Studio for your own uploads)                          | Supported                                      |
| Popup                    | Search, category filters, sorting, preview, details, copy links, hide items, light and dark themes                                                        | Supported                                      |
| Manager page             | Library of detected media with grouping by type, website or page, multi-select and batch download; download queue; history; settings                      | Supported                                      |
| Creator tools            | Source tracking, attribution (creator and licence only when the page states them), tags, projects, file name templates, CSV / JSON / Markdown export      | Supported                                      |
| Settings                 | Import, export and reset; per-site allow and block lists; retention controls; one-click data clearing                                                     | Supported                                      |
| Firefox                  | Same code base, built for Firefox's Manifest V3                                                                                                           | Planned ([roadmap](roadmap.md))                |
