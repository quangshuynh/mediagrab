# Troubleshooting

## What the status at the top of the popup means

The popup sums up the page in one status, and each player it lists has its
own. _Diagnostics_ in the popup shows the details.

| Status                              | Meaning                                                                                 | What to do                                                                                                                                             |
| ----------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| No media detected                   | The scan found no media or player.                                                      | See [MediaGrab finds nothing on a page](#mediagrab-finds-nothing-on-a-page).                                                                           |
| Media detected                      | Files were found that can be saved, such as videos, sounds or pictures.                 | Download what you need.                                                                                                                                |
| Video player detected               | A player was found, but nothing it plays could be identified yet.                       | Start playback, then scan again.                                                                                                                       |
| Additional site permission required | A player or a stream comes from another site, and MediaGrab may not read that site.     | Click _Allow_ and confirm the browser's prompt. MediaGrab then reads the player or stream. See [below](#mediagrab-asks-for-access-to-another-site).    |
| Playback has not started            | The player has not loaded any media yet.                                                | Press play, then _Scan again_.                                                                                                                         |
| Stream detected                     | MediaGrab found an HLS or DASH stream it can save.                                      | Choose a quality and download.                                                                                                                         |
| Stream found, but not available     | MediaGrab found the page's stream, but its server did not give it out.                  | Read the reason below the stream. See [A stream is found, but cannot be read](#a-stream-is-found-but-cannot-be-read).                                  |
| Media source unavailable            | The player streams through Media Source Extensions and MediaGrab cannot see the stream. | Start playback, then scan again. If no stream is listed, choose _Detect automatically here_ and reload the page, so the stream is seen from the start. |
| Official download required          | The platform allows downloads only through its own tools (YouTube, for example).        | Use the link in the popup. For YouTube videos you uploaded, use YouTube Studio.                                                                        |
| Protected media unsupported         | The media is encrypted or protected with DRM.                                           | Nothing: MediaGrab does not download protected media.                                                                                                  |

## YouTube videos

YouTube allows downloading only through its own tools, so MediaGrab lists
YouTube videos (on watch pages, Shorts and embeds, with title, thumbnail and
duration) without downloading them. If you uploaded the video, download it
from YouTube Studio: see
[Download YouTube videos that you've uploaded](https://support.google.com/youtube/answer/56100).
The popup links to both.

## Course lessons (Skool and similar platforms)

- **Native lesson videos** are usually HLS streams. Open the lesson, press
  play, then click MediaGrab. The stream is listed with the lesson's title
  when the page shows it. To have lessons detected as you move between them,
  choose _Detect automatically here_ once for the course site, or turn on
  _Allow access to all websites_ in _Settings → Site access_.
- **Lessons with an embedded player** show the provider. YouTube lessons need
  YouTube's own tools. For Loom, Vimeo and Wistia lessons, click _Allow_ next
  to the player, so MediaGrab may read the player's frame; what the player
  then loads is listed if it is not encrypted. Whether the video may be
  downloaded is the owner's choice.
- **The lesson before** is not lost when you open the next one: choose _This
  site_ next to the search field.
- **"… refused the request (HTTP 403)"**: the lesson was found, but its server does
  not answer MediaGrab. See
  [A stream is found, but cannot be read](#a-stream-is-found-but-cannot-be-read).
- MediaGrab only sees what your browser loads for the lesson you have open.
  It never bypasses sign-in, memberships or signed links.

## A stream is found, but cannot be read

MediaGrab asks a stream's server for its manifest, which lists the qualities. When
that fails, the reason is below the stream, and _Check again_ asks once more. By
itself, MediaGrab does not repeat a request that was refused.

| Message                                      | Meaning and what helps                                                                                                                                                                                                                                   |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "MediaGrab needs access to … to read …"      | The browser keeps the server's answer from MediaGrab. Click _Allow access_: one question covers all servers of the streams in the list                                                                                                                   |
| "… refused the request (HTTP 403)"           | The server does not give the stream to MediaGrab. Either its address is too old: reload the page, start the video and check again. Or the service answers only its own player, which MediaGrab does not get around: such a video cannot be saved with it |
| "… asks for a sign-in (HTTP 401)"            | Sign in on the page, then check again                                                                                                                                                                                                                    |
| "The address of this stream has expired"     | Many services sign addresses for a limited time. Reload the page or start the video again; MediaGrab then finds the new address                                                                                                                          |
| "… has nothing at this address any more"     | The file was moved or deleted. Reload the page                                                                                                                                                                                                           |
| "… asks for a break after too many requests" | Wait a few minutes                                                                                                                                                                                                                                       |
| "… could not answer", "… did not answer"     | The server has a problem or is slow. Check again later                                                                                                                                                                                                   |
| "The server's answer is not a stream …"      | The manifest is damaged, or the answer is another page, for example a sign-in page                                                                                                                                                                       |
| "Something went wrong inside MediaGrab"      | It is not the server's fault. Check again; if it stays, please [report it](#reporting-a-problem)                                                                                                                                                         |

_Diagnostics_ sums this up for the page under _Not available_, and _Scan and check
again_ there asks for all of these streams once more.

## MediaGrab asks for access to another site

Players and streams often come from another site than the page. The browser
protects each site separately, so MediaGrab asks for the one it needs, and only
when access can help.

- **The popup closes while the browser asks.** Answer the browser's question, then
  click the MediaGrab button again.
- **Access to a site also turns on automatic detection there**, including the page's
  own site if you allow that. You can take it back under _Settings → Site access_.
- **A download may ask as well:** "MediaGrab needs access to … to read this stream."
  The pieces of the video are on another server than its manifest. Click _Allow
  access_ next to the download, and it goes on by itself.
- **If you say no**, nothing changes, and MediaGrab does not ask again by itself.

## MediaGrab finds nothing on a page

- **Click the button again after the page has finished loading.** Players
  often add their media late. With automatic detection on, MediaGrab picks
  that up by itself; on click it scans what is there at that moment. The
  refresh button in the popup scans again.
- **Start playback.** Many players only request the media, or the stream
  manifest, when you press play. MediaGrab then sees the request (on sites
  where it has access) and lists the stream.
- **Reload the page if you have just allowed access to the site.** Access
  applies to pages opened from then on. The same goes for pages that were open
  while MediaGrab was updated.
- **Check the page type.** Browser pages (`chrome://`, `edge://`), extension
  stores, the new tab page and local files cannot be scanned. The popup says so.
- **Check your filters.** The category tabs, the search box, _Show likely
  advertisements_, _Smallest image to list_ and _Smallest file to list_ hide
  items. Hidden items appear again under "N hidden items" in the popup.
- **Check site rules.** Sites under _Never scan these sites_ are never scanned,
  not even on click. With _Where to detect automatically_ set to _Only the
  sites listed below_, other sites are only scanned on click.
- **Look at the right page.** The popup lists the page in front. What you found on
  other pages is under _This site_ and _All pages_, next to the search field.
- **Open Diagnostics.** It shows whether the detector ran, which embedded
  frames MediaGrab can read, what was filtered out and why, what cannot be saved
  and why, and what to try next. A frame marked _No player found_ usually holds no
  video (sign-in, comments, advertisements); if the video plays inside it anyway,
  _Allow_ lets MediaGrab look.

## _Save with MediaGrab_ or a shortcut does not work

- **The entry is missing from the menu.** The browser shows it on videos, sounds and
  pictures, and on links that end like a media file. Players that cover their video
  with buttons, or show a menu of their own, leave no place for it: click the
  MediaGrab button instead. The entries can be turned off under _Settings → Quick
  Grab_, and are not shown on the browser's own pages.
- **The button shows "!".** Click it: the popup says why the file was not saved.
- **A shortcut does nothing.** Another extension or the browser itself may use the same
  keys, and MediaGrab's shortcut is then empty. _Settings → Quick Grab_ shows the
  present ones, and _Change shortcuts_ opens the browser's page for them.

## An item says it cannot be downloaded

The popup explains why. The common cases:

| Message                               | Meaning                                                                                                           |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Encrypted or DRM-protected            | The stream is protected. MediaGrab does not download protected media.                                             |
| Live stream                           | Live recording is not supported in this version.                                                                  |
| Media Source Extensions (`blob:` URL) | The player streams data piece by piece. If MediaGrab also found an HLS or DASH stream on the page, download that. |
| Fragments without a manifest          | The player loads segments MediaGrab cannot put back together.                                                     |
| Official download required            | The platform allows downloads only through its own tools. The popup links to them.                                |
| Unsupported streaming format          | Adobe HDS and Microsoft Smooth Streaming are not supported.                                                       |

See [limitations.md](limitations.md).

## A download fails

- **"The server refused access to this file (403 Forbidden)" or "requires you
  to be signed in"**: the server does not allow this download outside its own
  player, or the link expired. Reload the page, play the media, then try
  again. MediaGrab does not work around access controls.
- **"The server sent a web page instead of the file"**: the link leads to a
  sign-in page, an error page or a page about the file. MediaGrab discards it
  instead of saving it as a video. Reload the page, sign in if needed, and
  download again.
- **Network errors** are retried automatically (twice by default, see
  _Automatic retries_). _Retry_ in the downloads list tries again and resumes
  partial files where the server allows it.
- **"The browser did not start the download"**: the browser did not respond
  within 30 seconds. Check the browser's own downloads page (`chrome://downloads`)
  for a prompt or a blocked download, then retry.
- **Stream errors** name the failing segment or manifest. The addresses of many
  streams expire. MediaGrab asks for new ones once by itself; if that is not enough,
  reload the page, start the video and click _Retry_.
- **"There is not enough free browser storage"**: a stream is put together on
  your disk before it is saved, and making the MP4 file needs the same space
  once more. Free some disk space, or choose a lower quality.

## Downloads land in an unexpected place

Files are saved by the browser into its download folder, inside the
subfolder set under _Settings → Downloads and file names_ (`MediaGrab` by
default) and the file name template (`{domain}/{title}.{extension}` by
default). Turn on _Ask where to save each file_ to choose each time. The
browser's own setting "Ask where to save each file before downloading" also
applies.

## A stream was saved as `.ts` or as two files

MediaGrab saves streams as one MP4 file, with video and audio joined, when
MP4 can hold their codecs: H.264 and AAC in MPEG-TS, or any fragmented MP4
tracks. Otherwise it keeps the original files rather than produce a broken
MP4 (the popup says so before you download): a transport stream with other
codecs stays `.ts`, and video and audio in different formats stay separate.
FFmpeg can join or convert them, for example:

```sh
ffmpeg -i "Title.mp4" -i "Title (audio).m4a" -c copy "Title (joined).mp4"
```

[companion.md](companion.md) explains why MediaGrab has no FFmpeg companion
app for now. Details: [streaming.md](streaming.md#mp4-output).

## Automatic detection stopped working on a site

- The site's access may have been removed: check _Settings → Site access_ or
  the browser's extension details (_Site access_). Turning off _Allow access
  to all websites_ also removes the sites allowed one by one: allow them again.
- _Detect automatically on allowed sites_ may be off.
- Pages that were already open when you allowed the site need a reload.
- After updating MediaGrab by loading a different folder, permissions start
  from scratch: see [After an update](#after-an-update).

## After an update

- **The old version still runs:** click the reload arrow on MediaGrab's card on
  the extensions page. When only the files are replaced, the browser notices
  the change at its next start at the earliest.
- **Settings, history and allowed sites are gone:** the new version was loaded
  from another folder, or MediaGrab was removed first. If the old folder is
  still on the extensions page, remove the second copy, put the new files into
  the old folder and click its reload arrow. Otherwise import the settings you
  exported (_Settings → Settings file → Import settings_) and allow the sites
  again.
- **"Manifest file is missing or unreadable":** the files were extracted into a
  folder inside the folder. `manifest.json` must be at the top level.

[installation.md](installation.md#updating) describes the update step by step.

## Media appears again after _Clear detected media_

That is right for pages that are still open and allowed: MediaGrab goes on watching
them, and lists what they load next. Close them, or exclude the site.

## Nothing works in private windows

That is the default. Turn on _Allow in Incognito_ in the browser's extension
details and _Work in private windows_ in MediaGrab's settings.

## Resetting MediaGrab

_Settings → Settings file → Reset to defaults_ restores the settings after
asking once more. It also empties the lists of sites, so sites you excluded can
be scanned again. _Settings → Privacy and stored data → Clear all data_ removes
detected media, finished downloads, history and the inventory. Removing and
re-adding the extension starts completely fresh.

## Reporting a problem

Open an issue with the bug report form. Mention the browser and version,
MediaGrab's version (on the extensions page), the steps, and a public page
or minimal HTML file that shows the problem. Attach the diagnostics report
(_Diagnostics → Copy report_): it contains statuses, counts and site origins
only, never page addresses, titles or file names. Do not post private or
signed links, or anything from a course or membership you belong to.
