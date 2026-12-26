# Changelog

All notable changes to MediaGrab are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[semantic versioning](https://semver.org/).

## [Unreleased]

### Fixed

- The menu of an entry stays open when the page finds more media meanwhile, and
  when you open it right after scrolling. Before, it could close by itself when
  the list was scrolled down.

## [1.1.0] - 2026-12-25

One entry for each video, media saved from the browser's own menu, and answers
that say what is in the way. It began with a report from a course website: dozens
of entries for its lessons, and a server that refused to give them out.

This version includes everything listed under
[1.0.1](https://github.com/quangshuynh/mediagrab/blob/main/CHANGELOG.md#101---2026-12-22),
which was not published by itself.

**Updating from 1.0.0:** replace the files in the folder you installed MediaGrab
from, then click the reload arrow on its card on the extensions page. Reload
pages that were already open. Your settings, history and allowed websites are
kept. The new menu entries need the browser's `contextMenus` permission, about
which it does not ask you.

### Added

#### One entry for each video

- A stream is listed once, with its qualities, sound tracks and subtitles beneath
  it, together with the player that shows it. The other formats, the subtitles
  and the cover picture of a file are beneath that file.
- Only what the page itself ties together is joined, never what has a similar
  name or address. Where it is not certain which player shows a stream, or to
  which stream a playlist belongs, MediaGrab says so.
- Short clips that play by themselves without sound, as pages show them in place
  of a picture, are marked _Preview_ and listed after the videos.

#### This page, this site, all pages

- The popup shows the media of the page in front. Its new selection also shows
  what you found on _This site_ or on _All pages_, marked _Earlier page_ or
  _Other tab_.
- Media of the pages that a tab showed before is kept until the tab closes, so a
  lesson can still be saved after opening the next one. Turn this off with
  _Settings → Privacy and stored data → Keep media of earlier pages_. Nothing is
  kept of private windows.
- The manager can show only open or earlier pages, and group media by page.

#### Quick Grab

- **Save with MediaGrab** in the menu that opens with a right click on a video, a
  sound or a picture, and **Save link with MediaGrab** on links to media files
  and streams. Both work without access to the website, and use the same queue,
  file names and history as all other downloads.
- **Keyboard shortcuts:** Alt+Shift+G opens MediaGrab and scans the page,
  Alt+Shift+M opens the download manager. Change them on the browser's page for
  extension shortcuts, which _Settings → Quick Grab_ opens.
- The icon shows for a moment that something is being saved. If it could not be
  saved, the icon keeps an exclamation mark and the popup says why.

#### Diagnostics

- _Not available_ lists the reasons why media of a page cannot be saved: missing
  site access, a refusal or an error of the server with its HTTP status, an
  expired address, an invalid manifest, encryption, a live stream or a format
  that is not supported.
- _Scan and check again_ asks the servers once more. By itself, MediaGrab does not
  repeat a request that was refused.
- Where a page may have loaded its stream before you opened MediaGrab, the popup says
  how to find it: detect automatically on this site, then reload the page.

### Changed

- **Videos of Twitch, TikTok, Facebook and Dailymotion are no longer offered** when
  their own players load them, on their websites and in embedded players. These
  platforms allow downloads only through their own tools, as the documentation has
  said since 1.0.0. The popup links to the video's page instead. Pictures,
  subtitles and links to files are still listed there.
- _Best first_ begins with what the page plays now, then other videos and sounds,
  then larger pictures before smaller ones.
- Only the first eight streams of a list are read by themselves. The others are
  read when you ask for them, or when you download them.
- What is already in the download queue is not added a second time.
- Lists load pictures in the smallest size that will do, and draw 60 entries at a
  time.

### Fixed

#### Streams

- Streams whose address is signed anew for every request are listed once, not once
  for each request, and their qualities no longer appear as streams of their own.
- MediaGrab asks for access to a website only where access can help, and once for
  all servers of the streams in the list. A server that refuses is not mistaken
  for missing access.
- A refusal says so with its HTTP status, and an expired address says that it has
  expired, each with what you can do about it. Refused streams no longer count
  as found.
- When the addresses of a stream or file run out before the download starts,
  MediaGrab asks for new ones once. _Retry_ works after you reload the page.
- When the pieces of a stream are on another server than its manifest, and
  MediaGrab may not read that server, the download names it, offers _Allow access_
  and then goes on by itself. Before, it failed after several attempts and did not
  name the server. The same applies when the access that a click gave to a tab ends
  while a stream is waiting in the queue.
- A live stream is listed once, however often its player loads the playlist again.
- When the browser plays a stream by itself, the files of its single qualities are
  not listed as videos of their own. Neither are the numbered pieces of DASH streams
  such as those of Wikipedia.
- A stream no longer stays on "Reading the stream manifest" when the browser
  stops MediaGrab's background script in the meantime.
- A page with only an encrypted stream says that it is protected.

#### Pages that change without reloading

- The list shows the streams of the video that is open, and only those, also when
  the page asks for them before it changes its address, or answers arrive late.
- When one embedded player shows all lessons, the ones before no longer stay in the
  list under the title of the new one.
- Pages that name what they show behind a `#` in the address are told apart.
- What a player shows is known again when the page puts a new player in its place.
- When one of several players goes on to the next video, the streams of the others
  stay in the list.
- A film that follows an advertisement in the same player is listed as the film, with
  its own size and length.
- A name that a page gives its player a moment after the address has changed is the
  name of the new video.
- The video that a page names in its head, for sharing, is the one of the page that
  is open, and no longer that of the page before.
- When only the site of an embedded player is allowed, lessons that open as pages of
  their own are no longer taken for one page.

#### Detection

- Players are read at once when a page has loaded. Before, a busy page could take
  one apart before MediaGrab had seen it.
- Videos and pictures whose addresses are filled in later are listed once, and each
  version of a video has its own size.
- A video keeps its own title and size when its player still names the files of the
  one before. Players in several frames with the same address are told apart.
- A video for which the page names several formats stays one entry when its player
  tries them one after the other, as Wikipedia's does.
- Media is also found when a page adds it together with thousands of other elements.
- A picture that links to its own file is no longer hidden.
- A YouTube video stays in the list, with its official links, while an advertisement
  plays in front of it, and afterwards. Before, the advertisement hid it for good.
- Pages that say about themselves that they have no advertisements are no longer
  taken for one.
- The sounds of a page's buttons come last, however the page loads them.
- Preview pictures for the seek bar are not called subtitles, and chapters are
  called chapters.
- Pages that load thousands of small files no longer keep their videos out of the
  list.

#### Popup and manager

- Menus are in full view, whichever row they belong to. Before, a list could cut
  off half of them.
- Notices and the download queue stay in sight when the browser gives the popup
  little room.
- A page with nothing but small icons, which the list leaves out, is no longer said
  to have media.
- Nothing is lost when many tabs with hundreds of media files are open. Before, the
  browser refused to store more than ten megabytes.
- MediaGrab no longer holds on to parts of a page that the page itself has dropped,
  which cost memory on pages that stay open for long.

### Compatibility

- All automated tests pass in Google Chrome 159, Brave 159, and Chromium 159 and 161 on
  Windows, and in Google Chrome 159, Microsoft Edge 159 and Chromium 161 on Linux. One
  of them cannot run in Google Chrome and Microsoft Edge.
- The browser's own menu, shortcuts and permission prompt were tried in Chromium,
  Google Chrome and Brave on Windows.
- What MediaGrab finds was checked on 30 public pages and with ten embedded players.
  Downloads from public websites were not repeated with this version.
- **Skool:** nobody has checked this version on the live website. It was tested on a
  made-up course page that behaves as was reported. Here is
  [what is known](https://github.com/quangshuynh/mediagrab/blob/main/docs/compatibility.md#skool),
  and a [checklist](https://github.com/quangshuynh/mediagrab/blob/main/docs/testing.md#skool-checklist)
  for anyone with access to a classroom.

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
