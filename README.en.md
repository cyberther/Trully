# Trully

[Română](README.md) · **English**

Movies and series from your PC, on the TV through Chromecast / Google TV or right on the computer, with automatic transcoding, subtitles and a phone remote.

## What it does

### Library
- Add your movie and series folders once. Trully recognises series by name (S02E06), orders them by season and episode, and remembers what you watched and where you stopped.
- Home shows only what you started and haven't finished; the episode to continue is shown large, with the time it ends, the sound and the subtitles.
- The next episode starts on its own. A "Skip intro" button appears once Trully has recognised the series' opening.
- Posters and descriptions from TMDB, with a free key (Settings → TMDB).

### Where it plays
- Finds Chromecasts and Google TVs on the network by itself (mDNS); if one doesn't show up, add it by IP.
- "This computer": the same movie also plays on the PC, in the app window. You can move it between the PC and the TV from the same point.
- **The same movie on several devices at once** (two TVs or more): in the "Cast to" list, press "+" next to each device that should play it too. The one picked at the top stays the main one and is in charge: pause, resume and seeking (from the phone too) go to all of them, while volume stays separate. Each TV gets its own stream (direct, copied or converted, whatever it supports), started from the same point, and Trully compares them from time to time and seeks the one that fell behind or ran ahead. Ticked devices stay ticked, so the next episode starts on all of them. The subtitle and audio track of the main device are used by the others at start. "Sync now" brings everything to the same point.

### Picture and sound
- Plays MP4/MKV with H.264 or HEVC directly, including 4K and HDR (HDR10, HLG). On TVs without HDR, the picture is converted to SDR with tone mapping.
- Everything else (AVI, MPEG-2, VC-1, HEVC on older Chromecasts) is transcoded on the fly to HLS, with a hardware encoder when available (NVIDIA NVENC, Intel Quick Sync, AMD AMF), otherwise x264. H.264 in MKV is only copied.
- Pick your sound system: the TV speakers (stereo) or a soundbar / receiver with Dolby Digital 5.1 or Dolby Digital Plus / Atmos. DTS and TrueHD are converted to Dolby.
- Adjustable audio delay per device, for lip-synced sound.
- The volume of an HDMI soundbar changes from the app, once the TV is paired (Android TV Remote protocol).
- Seek anywhere, with a thumbnail when you hover the bar. Sleep timer after 15–90 minutes or at the end of the episode.

### Subtitles
- External files (SRT, ASS/SSA, VTT, SUB, SMI), found by the movie's name, and embedded tracks.
- Search and download from OpenSubtitles.com, by hand or automatically on start, by file hash and by title (free API key).
- Image subtitles (PGS, VobSub) can be turned into text with OCR (Tesseract).
- Recognises older Romanian subtitles (Windows-1250) and fixes ş/ţ to ș/ț. Sync in ±0.5 s steps, adjustable size and background.

### Torrents
- Torrents tab: paste a magnet link or pick a .torrent file, and the movie starts while it downloads.
- For series, episodes are listed by season, with what was downloaded and what you watched; ⏭ starts the next episode from the torrent.
- Only what you start is downloaded. Torrents stay in the list between launches and connect only when you start something.
- Privacy: protocol encryption (MSE/PE), stealth mode, no UPnP, and a "VPN only" option that pauses torrents when the VPN drops.

### Phone remote
- Scan the QR code in the app and your phone becomes a remote: playback, seeking, volume, subtitles, sleep timer.
- The library is on the phone too: pick a movie or an episode and it starts on the chosen device.
- It can be added to the home screen like an app. It works only on your home network, with a secret code in the address.

### Other
- Interface in Romanian and English.
- Keeps the PC awake while casting.

## Development

```powershell
npm install
npm start
```

## Installer

```powershell
npm run dist
```

The result is `dist\Trully-Setup-<version>.exe`. The script downloads FFmpeg (checked by SHA-256) into `vendor/ffmpeg` and bundles it in the installer.

On the first playback, Windows Firewall asks whether Trully may use the network. Choose **Private networks**, otherwise the TV cannot read the movie.

## Layout

- `src/main.js`: main process, queue, playback logic
- `src/discovery.js`: finding TVs (mDNS)
- `src/cast.js`: TV control (Cast protocol)
- `src/local-session.js`: playback on this computer
- `src/server.js`: local HTTP server the TV and the phone read from
- `src/media.js`: FFprobe analysis, direct / copy / transcode decision, HLS sessions, subtitles, thumbnails
- `src/library.js`: library, series and episodes
- `src/torrents.js`: torrents (WebTorrent)
- `src/tvremote.js`: TV remote (Android TV Remote), for volume
- `src/intro.js`: recognising series openings
- `src/tmdb.js`: posters and descriptions from TMDB
- `src/opensubtitles.js`: OpenSubtitles.com client
- `src/ocr.js`: OCR for image subtitles
- `src/remote/`: the phone remote
- `src/renderer/`: the interface
