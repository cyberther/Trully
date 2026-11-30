# Trully: note pentru Claude Code

Trully trimite filme și seriale de pe calculator pe televizor (Google Cast, DLNA, aplicația Trully TV pe Android TV)
sau le redă pe calculator. Electron + Node, fără framework în interfață. Detalii: README.md, PRODUCT.md, DESIGN.md.
Comentariile și textele din interfață sunt în română; textele noi trec prin `tr()` (src/renderer/i18n.js).

## Comenzi
- `npm start`: pornește aplicația din sursă
- `npm test`: testele (`test/*.test.js`, Node fără Electron): biblioteca, setările, decizia direct / copiere / conversie
- `node scripts/smoke.js <aplicația compilată>`: pornește installerul despachetat cu `TRULLY_SMOKE=1` și verifică modulele (CI îl rulează pe Mac și Windows)
- `npm run dist`: installer Windows (`dist/Trully-Setup-<v>.exe`), rulează doar pe Windows
- `npm run dist:mac`: dmg pentru Mac Apple Silicon (`dist/Trully-<v>-mac-arm64.dmg`), rulează doar pe macOS
- CI: `.github/workflows/build.yml` compilează ambele la fiecare push; installerele sunt în Actions → rularea → Artifacts
- Release: crește versiunea în package.json, scrie `docs/release-notes/vX.Y.Z.md`, apoi `git tag vX.Y.Z && git push origin vX.Y.Z`;
  CI publică singur Release-ul cu `dmg` și `exe` (sau: Actions → Build → Run workflow cu „release” bifat), în Trully
  și în repo-ul de descărcări `cyberther/trully-releases` (cu secretul `TRULLY_RELEASES_TOKEN`)

## Unde e codul legat de sistem
- `src/media.js`: binarele FFmpeg (`.exe` doar pe Windows), encoderele (NVENC/Quick Sync/AMF pe Windows, VideoToolbox pe Mac, x264 rezervă)
  și decodarea pe placa video (`detectHwDecoder`: D3D11VA / VideoToolbox, testată la pornire, cu revenire pe procesor)
- `src/mkvindex.js`: cadrele cheie din indexul MKV/WebM (Cues), pentru modul „copiere” fără citirea întregului fișier
- `src/main.js`: tray (Windows: lângă ceas; Mac: bara de meniu), pornire la logare, linkuri magnet
  (Windows: registru HKCU; Mac: `open-url` / `open-file` + `protocols` în package.json), fereastra
  (Windows: `titleBarOverlay`; Mac: `hiddenInset`, semafoarele în stânga, `body.platform-darwin` în CSS)
- `scripts/fetch-ffmpeg.js`: Windows descarcă build-ul Gyan (SHA-256 verificat); Mac copiază din ffmpeg-static
- `scripts/after-pack.js`: Electron fuses; pe Mac reface semnătura ad-hoc (altfel Apple Silicon nu pornește aplicația)

## Starea portării pe Mac (în main din 0.26.0)
Gata: build dmg arm64, FFmpeg cu VideoToolbox/zscale/tonemap/libass, Cast, DLNA, Trully TV, torrente, telecomanda de pe telefon.
De testat pe un Mac real: descoperirea televizoarelor (macOS cere permisiunea „Rețea locală” la prima pornire),
transcodarea cu VideoToolbox (segmente HLS cu keyframe la 6 s), iconița din bara de meniu, linkurile magnet.
Lipsește încă pe Mac:
- „Acest calculator · sunet direct” (mpv): doar pe Windows; pe Mac ar merge cu mpv din Homebrew și `--ao=coreaudio`, socket Unix în loc de named pipe
- folderele din rețea (NAS): folosesc `net use` / `cmdkey` de pe Windows; pe Mac ar trebui citite din `/Volumes`
- semnare și notarizare Apple (cont Apple Developer); până atunci, după instalare: `xattr -cr /Applications/Trully.app`
- build pentru Mac cu Intel (x64)

## Reguli
- Windows-ul nu are voie să se schimbe: orice ramură nouă pe platformă trebuie să lase comportamentul de pe Windows identic.
- Fără telemetrie și fără conturi noi (vezi PRODUCT.md).
