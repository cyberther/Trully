# Product

## Platform

web

(Electron desktop app for Windows; the UI is HTML/CSS/JS in `src/renderer/`.)

## Users

- Primary: the author, who sits at a desk PC while the TV is in another room. They start a film or an episode on the PC, then walk to the TV and watch there. They mostly watch series, episode by episode, continuing where they left off.
- Secondary (intended): friends and other people the author gives the app to, on their own Windows PCs. They may be less technical and have never seen the app.

## Product Purpose

Trully sends films and series from a Windows PC to a TV with Google Cast (Chromecast, Google TV, Android TV), so they play on the TV with the right picture, sound and subtitles, without the user thinking about formats. Success: pick an episode, press play once, walk to the TV, and it is already playing with the correct subtitles and sound; the next episode follows by itself.

## Positioning

A local, private replacement for an abandoned commercial caster (Airflow): it handles the files people actually have (MKV, AC3/DTS/TrueHD, PGS/VobSub, Romanian subtitles in old encodings) and adapts them to the TV and sound system automatically: direct play when possible, video copy with audio conversion, or full transcoding with hardware encoders; Dolby passthrough to a soundbar; OCR for image subtitles; OpenSubtitles search.

## Operating Context

- The PC is not where the viewing happens. After pressing play, the user is usually away from the PC; anything that needs a decision at the PC after that is a failure.
- Watching is mostly serial: the same series over many evenings, resuming mid-episode, moving to the next episode.
- Devices found on the home network by mDNS; can be added by IP.
- Windows Firewall asks once for network access; the TV cannot read the film until it is allowed.
- Files are dropped in or picked from folders; there is no library database.

## Capabilities and Constraints

- Playback queue; resume position per file; automatic next item when one finishes.
- Modes: direct play, "video copiat" (H.264 copied, audio converted), transcoding (NVENC/Quick Sync/AMF/x264), surround (Dolby AC3/E-AC3 passthrough or conversion to Dolby).
- Audio track choice; subtitles: external files, embedded text, image subtitles burned in or converted by OCR, sync offset, size and background; OpenSubtitles search/download (needs the user's own free API key).
- Seek with thumbnail preview, volume, mute.
- Settings: max quality, audio system (stereo / Dolby Digital / Dolby Digital Plus), force transcode, copy H.264, subtitle style, OpenSubtitles key and login.
- Chromecast does not pass DTS; HLS with TS segments cannot carry Dolby audio.
- No telemetry, no accounts other than the optional OpenSubtitles login.
- UI language: Romanian.

## Brand Commitments

- Name: Trully (formerly Zbor), after the author's Yorkshire terrier. Icon: the Yorkie's face in profile, from the author's own photo (`build/icon-source.webp`); the same photo, with the aquarium replaced by a TV, is the first-run illustration.

## Evidence on Hand

- Working app verified on a Sony BRAVIA 8 II (Google TV) with a Dolby soundbar.
- No testimonials, users, press or metrics exist; none may be invented.

## Product Principles

1. One press and walk away: after play is pressed, nothing should need the PC again.
2. Continue, don't search: the next thing to watch (resume or next episode) is always the most obvious action.
3. Explain in human words: formats, codecs and conversions are handled silently; when the user must know, say what will happen in plain Romanian.
4. Works for someone who has never seen it: first run, empty states and errors guide a non-technical person.
5. Honest status: always show what the TV is doing and why (preparing sound, converting, waiting for the TV), with time left when known.
