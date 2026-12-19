# Pinterest Downloader for Premiere Pro

A Premiere Pro panel (Windows, Premiere 2022 and later, built for 2025 and 2026) that searches Pinterest for videos and images and puts them on your timeline.

- **Search** with All, Videos or Images filters and infinite scroll. Videos preview when you hover.
- **Filter by shape**: Any, Horizontal or Vertical, combined with the media type (for example, horizontal videos only). Horizontal quietly adds "horizontal" to the search, because about 9 in 10 Pinterest results are vertical. Both filters keep only results with the exact shape.
- **Copy credit**: a copy button on each result copies a one-line credit, ready to paste into a description: `Credit: <name> – <pinterest profile> | Original: <source link>`. The "Original" link is included when Pinterest knows where the post came from (for example an Instagram reel), and it's usually the better link to credit, because the pinner is often just re-posting.
- **Hover** a result and it starts downloading. A ring shows progress, and ✓ means the file is ready.
- **Drag** a ready result onto the timeline. Or click **+** (or double-click) to download it and insert it at the playhead on the targeted video track, in a `Pinterest` bin.
- **Files** go to `Downloads\PinterestDownloader\` as `pin_<hash>.mp4/.jpg`. A pin is never downloaded twice. Settings → **Clear downloads** removes only these `pin_*` files.
- **Updates**: when a new GitHub Release is published, the panel shows an "Update available" popup with the release notes. One click updates it in place.

## Install (Windows)

1. Download `PinterestDownloader-vX.Y.Z.zip` from the latest GitHub Release and extract it.
2. Double-click `install.bat`. It:
   - copies the panel to `%APPDATA%\Adobe\CEP\extensions\com.pinterestdl.panel`
   - turns on `PlayerDebugMode` for CEP 11–13. This lets Premiere load a personal, unsigned extension.
3. Restart Premiere Pro and open **Window → Extensions → Pinterest Downloader**.

Do this on each PC (your 2025 and 2026 machines). After that, updates come through the popup.

## Use

| Action | What happens |
|---|---|
| Type and press Enter | Searches Pinterest |
| Hover a card | Starts downloading in the background (can be turned off in Settings) |
| Drag a card with ✓ onto the timeline | Premiere imports it where you drop it |
| Drag a card that isn't ready | Starts the download. Drag again once ✓ shows |
| **+** or double-click | Downloads, imports into the `Pinterest` bin, and inserts at the playhead on the targeted video track |
| Settings | Download folder, insert or overwrite, bin name, hover download, ffmpeg path, clear downloads, check for updates |

Most Pinterest videos come down as a direct 720p MP4. A few are only available as a stream. For those, install [ffmpeg](https://www.gyan.dev/ffmpeg/builds/) and either add it to PATH or set its path in Settings.

## Publish an update

```bash
# commit your changes, then:
scripts/release.sh 1.1.0 "Added X, fixed Y"
```

This pushes an annotated tag `v1.1.0`. The GitHub Action (`.github/workflows/release.yml`) then:
1. stamps `1.1.0` into `CSXS/manifest.xml` and the repo name into `config.json`
2. zips the panel as `PinterestDownloader-v1.1.0.zip`
3. creates the GitHub Release, using the tag message as the notes

Installed panels check `api.github.com/repos/<repo>/releases/latest` each time they open. If the release is newer, they show the popup. Clicking **Update now** downloads the zip, unpacks it over the installed folder and reloads the panel. Settings are stored in `%APPDATA%\PinterestDownloader\settings.json`, so updates don't reset them.

Without the script: `git tag -a v1.1.0 -m "notes" && git push origin v1.1.0`.

## Develop

```
CSXS/manifest.xml     extension definition (version is stamped at release)
client/               panel UI: index.html, styles.css, app.js, cep.js (CEP bridge)
host/premiere.jsx     ExtendScript: import into bin, insert/overwrite at playhead
node/                 pinterest.js (search), downloader.js, updater.js, settings.js, http.js
scripts/try.js        test search + download without Premiere: node scripts/try.js "query" video
```

- Edit files directly in `%APPDATA%\Adobe\CEP\extensions\com.pinterestdl.panel`, or link that folder to the repo. Close and reopen the panel to reload it.
- Debug: with Premiere running, open `http://localhost:8088` in Chrome to get DevTools for the panel.

## Notes

Search uses Pinterest's internal web endpoint. Pinterest has no public search API. If Pinterest changes the endpoint, only `node/pinterest.js` needs fixing. This tool is meant for personal use.
