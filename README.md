# Trully

Trimite filmele de pe PC pe televizor prin Chromecast, cu transcodare automată și subtitrări.

## Ce știe

- Bibliotecă: adaugi o dată folderele cu filme și seriale; Trully recunoaște serialele după nume (S02E06), le ordonează pe episoade, ține minte ce ai văzut și unde ai rămas.
- Acasă îți arată mare episodul de continuat, cu ora la care se termină, sunetul și subtitrarea, și îl pornește cu un singur buton; episodul următor urmează singur.

- Găsește singur Chromecast-urile din rețea (mDNS). Dacă unul nu apare, îl adaugi după IP.
- Redă direct fișierele compatibile: MP4/MKV cu H.264 sau HEVC, inclusiv 4K și HDR (HDR10, HLG) pe televizoarele Google TV / Android TV / Chromecast Ultra.
- Pe televizoarele fără HDR, imaginea HDR se convertește în SDR cu tone mapping (culori corecte). Restul (AVI, MPEG-2, VC-1, HEVC pe Chromecast-uri vechi etc.) le transcodează din mers în HLS, cu encoder hardware când există (NVIDIA NVENC, Intel Quick Sync, AMD AMF), altfel x264.
- Sistem audio la alegere (Setări → Sistem audio): boxele TV-ului (stereo) sau soundbar/receiver cu Dolby Digital 5.1 sau Dolby Digital Plus/Atmos. Sunetul Dolby merge neschimbat spre soundbar (MKV/MP4 redat direct). DTS, TrueHD și sunetul multicanal de alt tip se convertesc în Dolby înainte de redare, pentru că Chromecast nu transmite DTS.
- Fișierele H.264 care nu merg direct (MKV, sunet AC3/DTS) nu se re-encodează: video-ul se copiază, doar sunetul se convertește. Aproape fără procesor, imagine identică.
- Derulare oriunde în film, chiar și la transcodare, cu previzualizare (miniatură) când treci cu mouse-ul peste bară.
- Căutare și descărcare de subtitrări de pe OpenSubtitles.com (potrivire exactă după hash-ul fișierului). Subtitrarea se salvează lângă film. Cere o cheie API gratuită (Setări → OpenSubtitles).
- Subtitrările imagine (PGS, VobSub) pot fi transformate în text prin OCR (Tesseract), o singură dată per pistă.
- Subtitrări: fișiere externe (SRT, ASS/SSA, VTT, SUB, SMI), detectate automat după numele filmului, și piste încorporate text. Pistele imagine (PGS, VobSub) sunt arse în video.
- Recunoaște subtitrările în Windows-1250 (cele românești vechi) și repară diacriticele ş/ţ în ș/ț.
- Sincronizare subtitrare în pași de ±0,5 s, mărime și fundal reglabile.
- Alegerea pistei audio, coadă de redare, trecere automată la episodul următor.
- Ține minte unde ai rămas în fiecare film.
- Ține PC-ul treaz cât timp trimite.

## Dezvoltare

```powershell
npm install
npm start
```

## Installer

```powershell
npm run dist
```

Rezultatul e `dist\Trully-Setup-<versiune>.exe`. Installerul are două bife la final: iconiță pe Desktop și pornirea aplicației.

La prima redare, Windows Firewall întreabă dacă Trully poate folosi rețeaua. Alege **Rețele private**, altfel televizorul nu poate citi filmul.

## Structura

- `src/main.js`: procesul principal, coada, logica de redare
- `src/discovery.js`: găsirea televizoarelor (mDNS)
- `src/cast.js`: controlul televizorului (protocolul Cast)
- `src/server.js`: serverul HTTP local din care citește televizorul
- `src/media.js`: analiză FFprobe, decizia direct/copiere/transcodare, sesiuni HLS, subtitrări, miniaturi
- `src/opensubtitles.js`: clientul OpenSubtitles.com
- `src/ocr.js`: OCR pentru subtitrări imagine
- `src/selftest.js`: test pe un televizor real, doar în dezvoltare (`TRULLY_SELFTEST`)
- `src/renderer/`: interfața
