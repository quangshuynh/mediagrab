# Changelog

All notable changes to MediaGrab are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[semantic versioning](https://semver.org/).

## [1.0.1] - 2026-12-22

A release of fixes, found by testing 1.0.0 in depth: with slow and broken
connections, on public websites, in Google Chrome and Brave as well as Chromium,
and by updating a real installation. It needs no new permissions, and your
settings, history and allowed websites are kept when you update.

**Updating from 1.0.0:** replace the files in the folder you installed MediaGrab
from, then click the reload arrow on its card on the extensions page. Reload
pages that were already open.

### Fixed

#### Downloads

- A web page that a server sends in place of a file, for example because a
  sign-in has expired, is no longer saved as "lesson.mp4" and reported as a
  success. The download fails, says why, and can be tried again.
- A download can be cancelled while the browser is still starting it. Before, it
  was shown as cancelled and the file was saved all the same.
- One slow server no longer holds up every other download in the queue.
- File names no longer repeat their extension ("clip.mp4.mp4") and always end
  in the one of the real format.

#### Streams (HLS and DASH)

- Large tracks that are a single file, as in many DASH streams, can be downloaded
  over slow connections. Before, each part had 30 seconds in total; now a
  download fails only when nothing arrives for that long, and a broken connection
  continues where it stopped.
- Sound and picture stay together when a part of one track is missing, and in
  DASH streams whose tracks start at different times.
- HLS qualities are listed once each, with the sound that belongs to them.
- Progress follows the real size of large files, and is shown while the MP4 file
  is created.
- Cancelled and failed downloads delete their temporary files, also those left
  behind when the browser was closed.

#### Detection

- The pieces and partial playlists of a stream no longer appear next to it as if
  they were videos.
- A file that a website redirects, as archive.org does, is listed once.
- When a page goes on to its next video without reloading, the title follows,
  also when the page sets it late. Embedded players are listed once.
- Photos that a page loads only when you scroll to them are listed while an
  invisible placeholder stands in for them. Before, the popup left them out,
  because the size of the placeholder was taken for theirs.
- Tracking pixels that load slowly no longer stay in the list as if they were
  pictures.
- Links to pages _about_ a file, such as Wikipedia's, are not listed as files.
- Files are no longer named "Download" or "MP4 (12 MB)" after the text of their
  link.

#### Access to websites

- Taking access away and excluding a site take effect at once, in pages that are
  already open too. Before, those pages were watched until they were reloaded.
- Excluded sites are not scanned inside other pages either.
- Pages that the browser loads in advance are left alone until you open them.
- International site names such as "bücher.example" are accepted in the lists of
  sites, and entries that are not websites are pointed out.
- _Settings_ says that open pages need a reload after you allow access.

#### Privacy

- Downloads from private windows are removed from the browser's list of downloads
  when they end, and from MediaGrab's list when the last private window closes.
  They cause no notification.
- More kinds of signed links are redacted in history, inventory and exports.
- _Forget detected media after_ also works while the browser stays open.

#### Popup, manager and settings

- Typing in a dialog is no longer interrupted when a download makes progress.
  Dialogs and menus keep the keyboard where it belongs.
- The manager fits windows below 1280 pixels, and long names no longer push
  buttons out of sight. All text is legible in both themes.
- Videos and streams that can be saved come first, interface sounds last.
- _Reset to defaults_ asks first, and says that it empties the list of excluded
  sites.
- The popup no longer stays on "Scanning the page" when MediaGrab starts slowly.
- The library no longer asks you to start a video that is already playing.

#### Updating

- The new version runs as soon as its files are in place and the browser starts
  again. Before, the browser could go on running the previous background script
  from its cache until the reload arrow was clicked.

### Compatibility

- All automated tests pass in Chromium 159 and Brave 159, and in Google Chrome 159
  and Microsoft Edge 159 all but one, which cannot run there.
  `docs/compatibility.md` states what was tested in each browser.
- Checked on public pages of MDN, Wikimedia, archive.org, YouTube, Vimeo's player
  and several stream players. The live Skool website was not part of these
  tests; `docs/testing.md` has a checklist for people with a classroom.

## [1.0.0] - 2026-12-03

The first release: media detection and downloading for Chromium browsers.

### Added

- Detection on request: clicking the toolbar button scans the current page
  once, without standing website access (`activeTab`).
- Automatic detection on sites the user allows, one by one from the popup or
  all websites with a switch in Settings (off until turned on, revocable, kept
  through browser restarts and updates), including content added later,
  lazy-loaded images, frames, single-page-app navigation and pages restored
  from the back/forward cache.
- Read-only network detection of media and stream manifests that players load
  in the background, reading only four response headers.
- Deterministic classification of video, audio, images, subtitles and streams
  from content type, `type` attributes, file extensions and elements, with
  duplicate merging, likely-advertisement and thumbnail detection, and
  "Unknown" for anything not known.
- Downloads through the browser's download manager: queue with a concurrency
  limit, progress with speed and time left, pause, resume, cancel, automatic
  retries after network errors, duplicate-name handling and safe file names.
- HLS and DASH downloads (video on demand, unencrypted) with quality, audio
  track and subtitle selection, assembled on disk in an offscreen document.
- MP4 output for streams: MPEG-TS (H.264 and AAC) and fragmented MP4 segments
  are saved as one standard MP4 file without re-encoding, and separate video
  and audio renditions are joined into it. The file is checked before it is
  saved; when MP4 cannot hold a stream's codecs, the original files are kept
  and a transport stream is never renamed to `.mp4`.
- Player recognition: video players and embeds from YouTube, Vimeo, Loom,
  Wistia, Skool, Mux and other platforms, recognised from their public
  addresses, including players in shadow DOM, lazily loaded frames and Media
  Source players, with title, thumbnail, duration and a link to the video's
  page. Players, media and what can be downloaded are listed separately.
- Page and player statuses: _No media detected_, _Video player detected_,
  _Additional site permission required_, _Playback has not started_,
  _Stream detected_, _Media source unavailable_, _Official download required_
  and _Protected media unsupported_, each with what to do next.
- Links to official download tools where a platform allows downloads only
  through them (YouTube Studio for your own uploads).
- Diagnostics in the popup: detector and site access state, readable and
  unreadable frames, what was found and filtered, and why; a report to copy or
  save that contains statuses, counts and site origins only.
- Course pages that change lessons without reloading are followed, and
  streams from video CDNs that allow any site to read their files are saved
  with the toolbar button alone.
- Clear refusals, with reasons, for encrypted and DRM-protected streams, live
  streams, Media Source players, unsupported streaming formats and manifests.
- Popup with search, category filters, sorting, preview, details, copy links,
  hiding items, stream quality selection and a download queue summary.
- Manager page with the library of detected media (grouping by site or type,
  multi-select, batch download, preview), downloads, history and settings.
- Creator workflow: source tracking, attribution taken only from what pages
  state, tags, projects, file name templates and inventory export to CSV,
  JSON and Markdown.
- Settings for detection, downloads, privacy and appearance, with import,
  export and reset; light and dark themes. Buttons, switches, drop-down
  lists, text boxes and checkboxes change when the pointer is over them.
- Documentation, real screenshots, unit tests, end-to-end tests in real
  Chromium and reproducible performance measurements.
- Release packages that are checked automatically before publishing
  (manifest, permissions, files, references, test data, secrets and
  checksums) and installed and updated in a clean browser profile in CI.

### Compatibility

- Tested in Chromium 159 and Brave 1.100. Chrome and Edge use the same
  package and are expected to work; check them by hand as described in
  `docs/testing.md`. Not every website is supported: see
  `docs/compatibility.md` for players, platforms and how far each was checked,
  and `docs/limitations.md` for what MediaGrab does not do.

### Security and privacy

- No accounts, telemetry, analytics, ads or remote code.
- Every page message validated against a schema; privileged requests accepted
  only from MediaGrab's own pages.
- Signed and secret URL parameters redacted from history and exports; saved
  file locations stored relative to the download folder.
- Private windows off by default; one-step clearing of all stored data.
