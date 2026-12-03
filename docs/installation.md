# Installing MediaGrab

MediaGrab runs in Chromium browsers version 116 or later: Google Chrome,
Microsoft Edge and Brave (see [compatibility.md](compatibility.md)). It is
not in an extension store yet, so it is installed as an unpacked extension.

## From a release package

1. Download the package for your browser from the
   [latest release](https://github.com/quangshuynh/mediagrab/releases/latest):
   `mediagrab-<version>-chrome.zip` for Chrome and Brave,
   `mediagrab-<version>-edge.zip` for Edge.
2. Extract the ZIP into a folder you will keep, for example
   `Documents/Extensions/MediaGrab`. The browser loads the extension from this
   folder each time it starts, so do not delete it.
3. Open the extensions page: `chrome://extensions` in Chrome,
   `brave://extensions` in Brave, `edge://extensions` in Edge.
4. Turn on **Developer mode**: a switch at the top right in Chrome and Brave,
   in the left sidebar in Edge.
5. Click **Load unpacked**.
6. Select the folder you extracted (the one that contains `manifest.json`).

MediaGrab now appears in the browser's extensions menu (the puzzle-piece
icon). Pin it so its button is always on the toolbar.

To check the package, compare its SHA-256 checksum with the
`SHA256SUMS.txt` file attached to the release:

```powershell
Get-FileHash .\mediagrab-1.0.0-chrome.zip -Algorithm SHA256
```

```sh
sha256sum mediagrab-1.0.0-chrome.zip
```

## What the browser asks

- **At installation:** only "Manage your downloads". MediaGrab has no access
  to any website at this point.
- **When you click the button:** nothing. The click itself lets MediaGrab read
  that one tab until it navigates elsewhere.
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
- **When you turn on download notifications:** the browser asks for the
  notifications permission.

## Private windows

MediaGrab does not run in private windows by default. To use it there, turn on
_Allow in Incognito_ (Chrome, Brave) or _Allow in InPrivate_ (Edge) in the
extension's details page, and _Work in private windows_ in MediaGrab's
settings.

## Updating

1. Download and extract the new release over the old folder (or into a new
   folder).
2. On the extensions page, click the reload icon on MediaGrab's card (or, if
   you used a new folder, remove the old card and load the new folder).

Settings, history and the media inventory are kept when you reload the same
folder (the release package test checks this on every change: it installs
the package in a clean profile, changes settings, saves a file, updates the
extension in place and checks that all of it is still there). Loading a
different folder installs a separate copy with its own data.

## Removing

Click **Remove** on MediaGrab's card on the extensions page. This deletes
everything MediaGrab stored. Files you downloaded stay in your download
folder.

## Building it yourself

You need Node.js 20.19 or later and npm.

```sh
git clone https://github.com/quangshuynh/mediagrab.git
cd mediagrab
npm ci
npm run build        # Chrome and Brave: .output/chrome-mv3
npm run build:edge   # Edge: .output/edge-mv3
```

Then follow steps 3 to 6 above with the `.output/...` folder. `npm run package`
creates the same ZIP files that releases contain.
