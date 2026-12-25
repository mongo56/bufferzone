# Buffer Zone

A clean player for a Plex server (your own or a friend's) or a Jellyfin server: Windows, Mac, Android TV and LG webOS TVs. Android TV supports Plex only for now.

*Not affiliated with or endorsed by Plex Inc. or the Jellyfin project.*

## Download

Get the newest build from [Releases](https://github.com/dkrb56/bufferzone/releases/latest):

- `BufferZone-<version>-setup.exe` — Windows installer, with Start menu and desktop shortcuts and an uninstaller. It updates itself from Settings → Account.
- `BufferZone-<version>-portable.exe` — Windows, no installation.
- `BufferZone-<version>-mac.dmg` — Mac with an Apple chip (M1 or newer, 2020+), macOS 12 or newer. It does not update itself: Settings → Account shows a **Download** button that opens the release page. See [Mac](#mac).
- `BufferZone-tv-<version>.apk` — Android TV and Google TV.
- `com.dkrb56.bufferzone_<version>_all.ipk` — LG webOS TV 5 or newer (2020+). See [webos/INSTALL.md](webos/INSTALL.md).

## Mac

1. Download `BufferZone-<version>-mac.dmg` and open it.
2. Drag **Buffer Zone** to the **Applications** folder.
3. Open Buffer Zone from Applications. The app is not signed by Apple, so macOS shows a warning. Click **Done**.
4. Open **System Settings → Privacy & Security**.
5. Scroll down. Next to "Buffer Zone was blocked", click **Open Anyway**.
6. Confirm with **Open Anyway** and your Mac password. After this, the app opens normally.

Alternative: open Terminal and run `xattr -dr com.apple.quarantine "/Applications/Buffer Zone.app"`, then open the app.

For a new version, download the new dmg and drag the app to Applications again (replace the old one). Then do steps 3 to 6 again.

## Start

Double-click `Start Buffer Zone.bat`, or run `npm start` in this folder.

First start: click **Sign in with Plex**. Your browser opens plex.tv. Sign in there. The app gets a token and never sees your password.

## Jellyfin

Choose **Jellyfin** on the first screen, or later in Settings → Account → **Use Jellyfin**. The sign-in to the other kind of server stays, so you can change back at any time.

1. Type the address of the server, for example `192.168.1.10`. Port 8096 is added for you.
2. The app shows a code. In Jellyfin on a phone or computer, open your user menu → **Quick Connect** and type it. You can also sign in with a password.

Needs Jellyfin 10.10 or newer; written against version 12. Differences from Plex:

- The watchlist shows your Jellyfin favourites, so it holds only titles that are on the server.
- Text subtitles inside a video file are drawn by the app (or the LG player). The server takes them out of the file, which can take a while the first time.
- Skip intro needs a Jellyfin plugin that makes media segments. Seek bar previews need trickplay images on the server.
- Profiles and parental controls are the users of the Jellyfin server; the app has no profile switch for them.
- No volume boost on an LG TV.

## Features

- Icon rail navigation: Home, Search, Movies, Series, Kids, Watchlist, Multi-view, pinned items and Settings.
- Home shows only the server you choose: Continue Watching and Next Up on the left, your watchlist on the right. Tabs filter by library, folder chips filter the watchlist. ↑/↓ and Space play from the list.
- Watchlist folders: make your own folders and put titles in them. Drag a title onto a folder, or use the folder button on a title. A title can be in more than one folder. Select one or more folder chips to filter: the selection applies to the watchlist page and to both columns of home (an episode counts for its series; titles that are not on the watchlist always show on home), and the app keeps it after a restart. Folders are saved on this computer, because Plex has no watchlist folders.
- Library pages: sort, genre filter, "unwatched only", grid or list view, collections and an A–Z letter rail. The app remembers the filter per library.
- Search palette (Ctrl+F or /) for movies, series and episodes. Enter opens, Ctrl+Enter plays.
- Watchlist from your Plex account, matched to titles on the server. Add or remove titles from detail pages.
- Pin series, movies or collections to the sidebar.
- Multi-view: up to four streams at once. Click a tile to move the audio to it.
- Plex Home profiles ("Who's watching?") with parental controls per managed profile: rating limit, unrated titles, libraries, PIN to leave and Multi-view.
- Quality: Direct Play (original file) or a fixed bitrate. If a file cannot play directly, the app switches to a converted stream. On an LG TV, a second sound track, Dolby TrueHD and MPEG-TS files also play directly when the TV can play them; the playback stats say why a stream is converted.
- Audio and subtitle selection in the player. The app remembers your choice per series.
- Subtitle style: size, color, background and position (Settings).
- Skip intro / skip credits buttons (optional automatic skip).
- Seek bar previews: a picture of the spot and its chapter name, when the server made preview thumbnails; otherwise the picture of the chapter, when the file has chapter pictures. Chapter marks on the seek bar, a Chapters list in the player, and Page Up / Page Down (CH − / CH + on an LG remote) to jump between chapters.
- Next-episode countdown and auto-play.
- Watch progress and watched status sync to the server.

## Player keys

| Key | Action |
| --- | --- |
| Space / K | Play / pause |
| ← / → | Back 10 s / forward 30 s |
| ↑ / ↓ | Volume |
| F | Fullscreen |
| M | Mute |
| S | Skip intro / credits |
| N | Next episode |
| Page Up / Page Down | Previous / next chapter (on an LG remote: CH − / CH +) |
| D | Show or hide the playback stats |
| Esc | Leave fullscreen, then leave the player |

## Android TV

The `android/` folder holds a native Android TV version (Kotlin, Compose, ExoPlayer) with the same features and design.

- Sign-in: the TV shows a code; type it at **plex.tv/link** on a phone or computer.
- Playback: Direct Play through ExoPlayer, so MKV, HEVC, AC3/EAC3 (or passthrough to a soundbar) and embedded subtitles play without conversion when the TV supports them. Otherwise the app switches to a converted stream.
- Remote: OK = play/pause, left/right = back 10 s / forward 30 s, up/down = controls, Back = close.
- Watchlist folders and settings are saved on the TV.

Build (needs the Android SDK and Android Studio's Java):

```
cd android
gradlew assembleDebug
```

The APK is `android/app/build/outputs/apk/debug/app-debug.apk`. Install it with `adb install` (developer options and USB or network debugging on the TV), or copy it to a USB stick and open it with a file manager on the TV.

## Share as a portable exe

Run `npm run dist`. It builds `dist\BufferZone-<version>-portable.exe`: one file that runs without installation on 64-bit Windows.

- The exe has no personal data. Each person signs in with their own Plex account and needs access to a Plex server.
- The exe is not code-signed, so Windows SmartScreen can warn on the first start. Click **More info**, then **Run anyway**.
- Each start unpacks the app to a temporary folder, so it starts a few seconds slower than the installed version.

## LG webOS

The `webos/` folder builds the shared app (`renderer/`) into a webOS package with a remote-control layer and a small JS service that sends the Plex requests (the Plex server does not allow browser requests from a TV app). Embedded text subtitles (for example SRT in MKV) are drawn by the TV's own player (`luna://com.webos.media`), so those files play directly; the subtitle colour and size map to the TV's fixed choices. Build: `cd webos && npm install && npm run build`. Install: [webos/INSTALL.md](webos/INSTALL.md).

## Build all platforms

`npm run build:all` builds the Windows exe, the Android TV APK and the webOS package into `dist/`. All three take their version from `package.json`.

## Development

- Icons are Lucide SVGs, built into `renderer/js/icons.js` by `node scripts/build-icons.js`. Add a name to the list in that script to use a new icon.
- Colors and sizes are CSS variables at the top of `renderer/styles.css`.

## Files

- Settings and token: `%APPDATA%\Buffer Zone\` (token is encrypted with Windows DPAPI).
- Log for troubleshooting: `%APPDATA%\Buffer Zone\buffer-zone.log`. Tokens are masked.
- Mac: settings, token and log are in `~/Library/Application Support/Buffer Zone/` (the token is encrypted with the macOS Keychain).

## License

Buffer Zone is released under the [MIT License](LICENSE). It includes open-source software from other projects; see [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt). Each build ships both files.

Buffer Zone is not affiliated with, endorsed by or sponsored by Plex Inc. "Plex" is a trademark of Plex Inc. and is used here only to describe the servers that this app connects to.
