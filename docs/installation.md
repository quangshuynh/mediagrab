# Installing MediaGrab

MediaGrab runs in Chromium browsers version 116 or later: Google Chrome,
Microsoft Edge and Brave (see [compatibility.md](compatibility.md) for what
was tested). It is not in an extension store yet, so you install it from a ZIP
file. You need nothing but the browser: no Node.js, Git, FFmpeg or other
tools, and no administrator rights.

## From a release package

1. Download the package for your browser from the
   [latest release](https://github.com/quangshuynh/mediagrab/releases/latest):
   `mediagrab-<version>-chrome.zip` for Chrome and Brave,
   `mediagrab-<version>-edge.zip` for Edge. The "Source code" files on the
   same page are for developers.
2. Extract the ZIP into a folder you will keep, for example
   `Documents/Extensions/MediaGrab`. The browser loads the extension from this
   folder each time it starts, so do not move, rename or delete it.
3. Open the extensions page: type `chrome://extensions` in the address bar in
   Chrome, `brave://extensions` in Brave, `edge://extensions` in Edge.
4. Turn on **Developer mode**: a switch at the top right in Chrome and Brave,
   in the left sidebar in Edge.
5. Click **Load unpacked**.
6. Select the folder you extracted (the one that contains `manifest.json`).

MediaGrab now appears in the browser's extensions menu (the puzzle-piece
icon). Pin it so its button is always on the toolbar.

To try it, open a page with a video, for example this
[public sample](https://developer.mozilla.org/shared-assets/videos/flower.mp4)
from MDN, and click MediaGrab's button.

### Checking the download

Each release comes with a `SHA256SUMS.txt` file. The checksum of the ZIP file
you downloaded must be the one in that file:

```powershell
Get-FileHash .\mediagrab-*.zip -Algorithm SHA256
```

```sh
sha256sum mediagrab-*.zip   # macOS: shasum -a 256 mediagrab-*.zip
```

## What the browser asks

- **At installation:** only "Manage your downloads". MediaGrab has no access
  to any website at this point.
- **When you click the button, use its shortcut or choose _Save with MediaGrab_:**
  nothing. The click itself lets MediaGrab read the page that is open in that tab.
- **When you choose _Detect automatically here_:** the browser asks whether
  MediaGrab may read and change data on that site. Allow it to have MediaGrab
  watch the site's pages as you browse. Allowed sites are listed under
  _Settings → Site access_, where you can remove them.
- **When you turn on _Allow access to all websites_** (_Settings → Site
  access_): the browser asks whether MediaGrab may read and change data on
  all websites. Allow it to have MediaGrab watch every website as you browse,
  except the sites under _Never scan these sites_. The browser keeps this
  access when it restarts and when MediaGrab is updated. Turning the switch
  off removes it, together with the sites allowed one by one.

  Access you allow applies to pages opened from then on: reload the ones that
  are already open. Access you take away ends at once, in open pages too.

- **When you turn on download notifications:** the browser asks for the
  notifications permission.

## Private windows

MediaGrab does not run in private windows by default. To use it there, turn on
_Allow in Incognito_ (Chrome, Brave) or _Allow in InPrivate_ (Edge) in the
extension's details page, and _Work in private windows_ in MediaGrab's
settings. Downloads from private windows are kept in no history, but the
browser requests them with the cookies of your ordinary windows (see
[PRIVACY.md](../PRIVACY.md#private-windows)).

## Updating

The browser does not update an unpacked extension by itself. Your settings,
allowed sites, download history and media inventory belong to the folder
MediaGrab was loaded from, so an update replaces the files in that folder:

1. If you like, save your settings first: _Settings → Settings file → Export
   settings_.
2. Let running downloads finish. Reloading MediaGrab stops them.
3. Download the new package and extract it.
4. Copy the extracted files into the folder you installed MediaGrab from, and
   replace the files that are there. (You may empty the folder first. Files of
   the old version that stay behind do no harm.)
5. On the extensions page, click the reload arrow on MediaGrab's card. The card
   shows the new version. Reload pages that were open to have media detected in
   them again.

What to avoid:

- **Do not click _Remove_.** The browser then deletes everything MediaGrab
  stored, and allowed sites have to be allowed again.
- **Do not load the new version from another folder.** The browser installs it
  as a second copy, with its own, empty settings. If that happened, remove the
  second copy and replace the files in the first folder instead.

This way of updating is tested for every change: the last published release is
installed in a clean profile, used, and updated to the new package; its
settings, history and access to websites must still be there, and the new
version must be the one that runs.

## Removing

Click **Remove** on MediaGrab's card on the extensions page. This deletes
everything MediaGrab stored. Files you downloaded stay in your download
folder.

## Building it yourself

Only for this do you need development tools: Node.js 20.19 or later, npm and
Git.

```sh
git clone https://github.com/quangshuynh/mediagrab.git
cd mediagrab
npm ci
npm run build        # Chrome and Brave: .output/chrome-mv3
npm run build:edge   # Edge: .output/edge-mv3
```

Then follow steps 3 to 6 above with the `.output/...` folder. `npm run package`
creates the same ZIP files that releases contain.
