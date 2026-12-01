# Troubleshooting

## MediaGrab finds nothing on a page

- **Click the button again after the page has finished loading.** Players
  often add their media late. With automatic detection on, MediaGrab picks
  that up by itself; on click it scans what is there at that moment. The
  refresh button in the popup scans again.
- **Start playback.** Many players only request the media, or the stream
  manifest, when you press play. MediaGrab then sees the request (on sites
  where it has access) and lists the stream.
- **Check the page type.** Browser pages (`chrome://`, `edge://`), extension
  stores, the new tab page and local files cannot be scanned. The popup says so.
- **Check your filters.** The category tabs, the search box, _Show likely
  advertisements_, _Smallest image to list_ and _Smallest file to list_ hide
  items. Hidden items appear again under "N hidden items" in the popup.
- **Check site rules.** Sites under _Never scan these sites_ are never scanned,
  not even on click. With _Where to detect automatically_ set to _Only the
  sites listed below_, other sites are only scanned on click.

## An item says it cannot be downloaded

The popup explains why. The common cases:

| Message                               | Meaning                                                                                                           |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Encrypted or DRM-protected            | The stream is protected. MediaGrab does not download protected media.                                             |
| Live stream                           | Live recording is not supported in this version.                                                                  |
| Media Source Extensions (`blob:` URL) | The player streams data piece by piece. If MediaGrab also found an HLS or DASH stream on the page, download that. |
| Fragments without a manifest          | The player loads segments MediaGrab cannot put back together.                                                     |
| Unsupported streaming format          | Adobe HDS and Microsoft Smooth Streaming are not supported.                                                       |

See [limitations.md](limitations.md).

## A download fails

- **"The server refused access to this file (403 Forbidden)" or "requires you
  to be signed in"**: the server does not allow this download outside its own
  player, or the link expired. Reload the page, play the media, then try
  again. MediaGrab does not work around access controls.
- **Network errors** are retried automatically (twice by default, see
  _Automatic retries_). _Retry_ in the downloads list tries again and resumes
  partial files where the server allows it.
- **"The browser did not start the download"**: the browser did not respond
  within 30 seconds. Check the browser's own downloads page (`chrome://downloads`)
  for a prompt or a blocked download, then retry.
- **Stream errors** name the failing segment or manifest. Signed stream links
  expire: reload the page and start the download again.

## Downloads land in an unexpected place

Files are saved by the browser into its download folder, inside the
subfolder set under _Settings → Downloads and file names_ (`MediaGrab` by
default) and the file name template (`{domain}/{title}.{extension}` by
default). Turn on _Ask where to save each file_ to choose each time. The
browser's own setting "Ask where to save each file before downloading" also
applies.

## A stream downloaded as two files

Some HLS and DASH streams keep video and audio in separate tracks. MediaGrab
saves them as two files (the popup says so before you download). Joining them
requires FFmpeg, for example:

```sh
ffmpeg -i "Title.mp4" -i "Title (audio).m4a" -c copy "Title (joined).mp4"
```

An optional companion app that does this from MediaGrab is planned
([companion.md](companion.md)).

## Automatic detection stopped working on a site

- The site's access may have been removed: check _Settings → Site access_ or
  the browser's extension details (_Site access_).
- _Detect automatically on allowed sites_ may be off.
- After updating MediaGrab by loading a different folder, permissions start
  from scratch: allow the site again.

## Nothing works in private windows

That is the default. Turn on _Allow in Incognito_ in the browser's extension
details and _Work in private windows_ in MediaGrab's settings.

## Resetting MediaGrab

_Settings → Settings file → Reset to defaults_ restores the settings;
_Settings → Privacy and stored data → Clear all data_ removes detected media,
finished downloads, history and the inventory. Removing and re-adding the
extension starts completely fresh.

## Reporting a problem

Open an issue with the bug report form. Mention the browser and version,
MediaGrab's version (on the extensions page), the steps, and a public page
or minimal HTML file that shows the problem. Do not post private or signed
links.
