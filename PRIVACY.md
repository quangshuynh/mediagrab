# Privacy

MediaGrab is local-first. It has no server, no account and no analytics, and
it never sends information about you, your browsing or your downloads to
anyone. This document lists everything it reads, stores and requests, so you
can check that claim against the source code.

## What MediaGrab reads

### Web pages

MediaGrab reads a page only when you ask it to, or when the page is on a site you
allowed for automatic detection: one by one, or all websites at once. You ask by
clicking its toolbar button, by using its keyboard shortcut, or by choosing _Save
with MediaGrab_ in the browser's menu. MediaGrab then reads the page that is open
in that tab, and goes on when it changes without reloading. It does not read the
next page by itself, although the browser's `activeTab` permission lasts until the
tab goes to another website. Sites you list under _Never scan these sites_ are
never read, not even after a click. When you take access away or exclude a site,
MediaGrab stops reading its pages at once, including those that are open. A page
that the browser loads in advance is not read until you open it.

On a page it reads:

- media elements and their attributes: `<video>`, `<audio>`, `<source>`,
  `<img>` (including `srcset` and common lazy-loading attributes), `<picture>`,
  `<track>`, `<embed>`, `<object>`, and links that point to media files,
  including elements inside web components (shadow DOM);
- the state of media players: whether they are playing, their duration and
  size, and whether they use Media Source or encrypted media, to tell you
  what each player allows;
- the addresses of embedded frames (`<iframe>` `src` or `data-src`) and their
  `title` and `allow` attributes, to recognise players such as YouTube, Vimeo,
  Loom or Wistia from the provider and video id in the address. MediaGrab
  never contacts the provider to do this;
- the page title and metadata that helps describe and attribute the media:
  Open Graph video, audio, title, image and site name tags; `author`,
  `publisher` and licence `<meta>` tags and `rel="license"` links; and the
  `author`, `creator`, `publisher` and `license` fields of JSON-LD blocks;
- the browser's resource timing list (the addresses the page loaded), to find
  media fetched by scripts.

Some of what it reads serves only to tell which video belongs to which player, and
does not leave the page: attributes near a player that may name its video, the
address that the page states for itself (`og:url`, canonical link), and when you
last clicked. MediaGrab's background script learns the result, such as "the second
player asked for this stream".

When you choose _Save with MediaGrab_, the browser tells it what you clicked: the
kind of element and its address, or the address of the link. Text you have marked is
sent along by the browser, and is not looked at.

It does not read the text you type, form contents, cookies, local storage or
other page data, and it never changes the page.

### Network responses

If _Watch network requests_ is on (the default) and MediaGrab has access to
the site, it observes responses the page receives and reads exactly four
response headers: `Content-Type`, `Content-Length`, `Content-Range` and
`Content-Disposition`. It does not read request headers (so never `Cookie` or
`Authorization`), response bodies, or traffic of sites it has no access to,
and it ignores its own requests. Observation is read-only: MediaGrab cannot
block or change requests.

## What MediaGrab stores

All data stays in your browser profile.

| Data                                  | Where                                      | Kept until                                                                                                                                                                                 |
| ------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Settings                              | `chrome.storage.local`                     | You reset them or remove MediaGrab                                                                                                                                                         |
| Media detected in open tabs           | `chrome.storage.session` (memory)          | The tab closes, the media is idle for longer than _Forget detected media after_ (2 hours by default; checked every minute while MediaGrab runs, and when it starts), or the browser closes |
| Media of pages a tab showed before    | `chrome.storage.session` (memory)          | The same. Only what can be saved is kept, at most 100 items for each tab. With _Keep media of earlier pages_ turned off, and in private windows, it is forgotten when the page is left     |
| Download queue                        | `chrome.storage.session` (memory)          | You clear finished downloads, or the browser closes. Downloads from private windows: at the latest when the last private window closes                                                     |
| Download history                      | IndexedDB                                  | _Keep download history for_ (90 days by default; can be off)                                                                                                                               |
| Media inventory (attribution records) | IndexedDB                                  | You delete the entry                                                                                                                                                                       |
| Stream segments being joined          | Origin private file system                 | The download has finished, failed or been cancelled. What a closed browser leaves behind is deleted when MediaGrab starts next                                                             |
| Downloaded files                      | Your download folder, saved by the browser | You delete them                                                                                                                                                                            |

History and inventory entries store links without user names, passwords and URL
fragments. Query parameters that look signed or secret (such as `token`,
`signature`, `key`, `auth`, `session` and long opaque values) are replaced by
`REDACTED`, also in signed parts of the path and in addresses inside the query.
One thing cannot be recognised: a secret in the path that looks like any other
folder name is kept. File locations are stored relative to your download folder,
never as the absolute path (which contains your account name). The live list of
detected media keeps full addresses because they are needed to download; it
lives in memory only.

## What MediaGrab requests

MediaGrab makes no requests to any server of its own. It only requests
addresses the page itself uses:

- the media you download, through the browser's download manager, exactly like
  a download you start yourself. If the server calls a short video or sound a
  web page, MediaGrab requests the beginning of it once more, with the cookies
  the browser attaches, to see whether it is the file; nothing of it is stored;
- the segments and manifests of an HLS or DASH stream you download, and the
  manifests of the first eight streams in the list you have open (to show their
  qualities). Streams of earlier pages are read only when you ask. What a server
  refused is not requested again by itself. These requests go to the stream's own
  server, and the browser attaches the cookies it would attach for the page's
  player. When the server accepts the request only without cookies (as many video
  CDNs do), MediaGrab repeats it without them and sends later requests to that
  server without them too. MediaGrab never reads or stores those cookies;
- preview images of detected media, if _Show thumbnails_ is on (the smallest size
  that the page offers and that is large enough, none above 10 MB), and the media
  you choose to preview. For YouTube videos this is the video's public
  thumbnail on YouTube's image server (`i.ytimg.com`), the image YouTube's
  own player shows, requested without a referrer.

## Permissions

| Permission                 | Why                                                                                                                                                              |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `downloads`                | Save files through the browser's download manager (the only install warning: "Manage your downloads")                                                            |
| `activeTab`                | Read the current page when you click the toolbar button, use the shortcut or choose _Save with MediaGrab_                                                        |
| `scripting`                | Run the detector in pages you clicked or allowed                                                                                                                 |
| `storage`                  | Settings and the in-memory list of detected media                                                                                                                |
| `webRequest`               | Observe response headers of allowed sites (read only)                                                                                                            |
| `offscreen`                | Join stream segments into a file in a background document                                                                                                        |
| `contextMenus`             | Show _Save with MediaGrab_ in the browser's menu. It gives access to nothing by itself                                                                           |
| `notifications` (optional) | Tell you when a download finishes, only if you turn that on                                                                                                      |
| Website access (optional)  | Requested per site, or for all sites, only when you ask for automatic detection. Revocable under _Settings → Site access_ or in the browser's extension settings |

## Private windows

MediaGrab does not run in private (incognito) windows unless you enable it
both in the browser (_Allow in Incognito_) and in MediaGrab's settings
(_Work in private windows_). Media detected in private windows is kept in
memory only. A download from a private window is never added to history or the
inventory and causes no notification. When it has finished it is removed from
the browser's list of downloads, and when the last private window closes it is
removed from MediaGrab's list too. The file itself stays in your download folder.

**Cookies:** the browser requests a download that an extension starts from a
private window with the cookies of your ordinary windows, not with those of the
private window. A website you are signed in to elsewhere can therefore recognise
you. MediaGrab cannot change this. The setting says so, and it is off by default.

## Deleting your data

- _Settings → Privacy and stored data → Clear all data_ deletes the detected
  media, the list of finished downloads, the history and the inventory in one
  step. Settings are kept; _Settings file → Reset to defaults_ restores them.
- History and inventory entries can also be deleted one by one.
- Removing the extension deletes everything it stored. Files you downloaded
  stay in your download folder.

## Exports

Settings exports and inventory exports (CSV, JSON, Markdown) are files you save
yourself; MediaGrab does not send them anywhere. Inventory exports contain the
redacted source links and the attribution you recorded.

The diagnostics report (_Diagnostics → Copy report_ or _Save report_) is made for
sharing in a bug report. It contains MediaGrab's version, the browser's name and
major version, the origins (scheme, host and port) of the page, its embedded
frames, the media found and servers that did not give a stream out, media formats,
statuses, HTTP status codes, whether an address has a time limit and whether that
has passed, counts and the time of the last scan. It never contains the rest of an
address, titles, file names, cookies or other page content. MediaGrab does not
send it anywhere.

## Changes

Changes to this document are listed in the [changelog](CHANGELOG.md).
Questions or concerns: open an issue, or for anything sensitive follow
[SECURITY.md](SECURITY.md).
