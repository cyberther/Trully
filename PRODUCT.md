# Product

## Platform

web

(Electron desktop app for Windows and macOS on Apple Silicon; the UI is HTML/CSS/JS in `src/renderer/`. The phone remote is a separate web page in `src/remote/`, served by the app.)

## Users

- Primary: the author, who sits at a desk PC while the TV is in another room. They start a film or an episode on the PC, then walk to the TV and watch there. They mostly watch series, episode by episode, continuing where they left off.
- Secondary (intended): friends and other people the author gives the app to, on their own Windows PCs or Macs. They may be less technical and have never seen the app.

## Product Purpose

Trully plays films and series from a PC on a TV, so they run with the right picture, sound and subtitles without the user thinking about formats. Targets: Google Cast (Chromecast, Google TV, Android TV), DLNA TVs (Samsung, LG and others), the Trully TV app on Android TV, and the PC itself (in the Trully window; on Windows also "direct sound" through mpv, with the audio passed unchanged to a receiver over HDMI). Success: pick an episode, press play once, walk to the TV, and it is already playing with the correct subtitles and sound; the next episode follows by itself.

## Positioning

A local, private replacement for an abandoned commercial caster (Airflow): it handles the files people actually have (MKV, AC3/DTS/TrueHD, PGS/VobSub, subtitles in old encodings) and adapts them to the TV and sound system automatically: direct play when possible, video copy with audio conversion, or full transcoding with hardware encoders; Dolby passthrough to a soundbar; OCR for image subtitles. It also plays torrents while they download and the libraries of the user's own Jellyfin and Plex servers.

## Operating Context

- The PC is not where the viewing happens. After pressing play, the user is usually away from the PC; anything that needs a decision at the PC after that is a failure. The phone remote is how they control playback from the sofa.
- Since 0.34.0, closing the window quits Trully, so the phone remote works only while Trully is open, unless the user turns on "stay next to the clock" in Settings → Startup.
- Watching is mostly serial: the same series over many evenings, resuming mid-episode, moving to the next episode.
- Devices are found on the home network by mDNS (Cast, Trully TV) and SSDP (DLNA); they can also be added by IP.
- Windows Firewall (or macOS "Local Network" permission) asks once for network access; the TV cannot read the film until it is allowed.
- The library is kept between runs: folders on the PC or on a NAS, plus Jellyfin and Plex servers. Files can also be dropped in.

## Capabilities and Constraints

- Library: series grouped by season and episode, films, watched state, "Continue" on the home screen, posters and descriptions from TMDB (needs the user's own free key).
- Playback queue; resume position per file; "Next episode" offered at the end credits with a countdown, and "Skip intro".
- Modes: direct play, "video copiat" (H.264/HEVC copied, audio converted), transcoding (NVENC/Quick Sync/AMF on Windows, VideoToolbox on Mac, x264 fallback), HDR converted to SDR for TVs without HDR, surround (Dolby AC3/E-AC3 passthrough or conversion to Dolby), stereo with clearer dialogue or a night mode.
- Audio track choice; subtitles: external files, embedded text, image subtitles burned in or converted by OCR, sync offset, size, position and background; OpenSubtitles search and automatic download (needs the user's own free API key).
- Torrents: magnet links and .torrent files play while downloading; only the chosen file downloads; protocol encryption, a discreet mode and a "VPN only" option that stops all torrent traffic when the VPN drops.
- Phone remote: scan a QR code; play, seek, volume, subtitles, sleep timer, the library and torrents on the phone.
- Sleep timer, optionally putting the TV in standby through the paired Android TV remote.
- Seek with thumbnail preview, volume, mute.
- Settings: max quality, audio system (stereo / Dolby Digital / Dolby Digital Plus), force transcode, copy video, subtitle style, theme (Classic, Neon, Grid, Galaxy), language, startup.
- Chromecast does not pass DTS; HLS with TS segments cannot carry Dolby audio.
- Mac: direct sound (mpv) and NAS folders are Windows-only so far; the Mac build has not yet been tried on a real Mac and is not signed or notarized.
- No telemetry and no Trully account. Optional sign-ins only to services the user already has: OpenSubtitles, TMDB, Jellyfin, Plex.
- UI languages: Romanian, English, French, Italian, Spanish, Japanese.

## Brand Commitments

- Name: Trully (formerly Zbor), after the author's Yorkshire terrier. Icon: the Yorkie on a teal square (`build/icon-yorkie.webp`). The first-run illustration is the author's own photo of the Yorkie (`build/icon-source.webp`), with the aquarium replaced by a TV.

## Evidence on Hand

- Working app verified on a Sony BRAVIA 8 II (Google TV) with a Dolby soundbar.
- No testimonials, users, press or metrics exist; none may be invented.

## Product Principles

1. One press and walk away: after play is pressed, nothing should need the PC again.
2. Continue, don't search: the next thing to watch (resume or next episode) is always the most obvious action.
3. Explain in human words: formats, codecs and conversions are handled silently; when the user must know, say what will happen in plain words, in the user's language.
4. Works for someone who has never seen it: first run, empty states and errors guide a non-technical person.
5. Honest status: always show what the TV is doing and why (preparing sound, converting, waiting for the TV), with time left when known.
