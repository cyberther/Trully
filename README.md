# Trully

**Română** · [English](README.en.md)

Filmele și serialele de pe PC, pe televizor prin Chromecast / Google TV sau direct pe calculator, cu transcodare automată, subtitrări și telecomandă pe telefon.

## Ce știe

### Bibliotecă
- Adaugi o dată folderele cu filme și seriale. Trully recunoaște serialele după nume (S02E06), le ordonează pe sezoane și episoade, ține minte ce ai văzut și unde ai rămas.
- Acasă arată doar ce ai început și n-ai terminat; episodul de continuat e mare, cu ora la care se termină, sunetul și subtitrarea.
- Episodul următor pornește singur. Butonul „Sari peste intro” apare când Trully a recunoscut generic-ul serialului.
- Postere și descrieri de la TMDB, cu o cheie gratuită (Setări → TMDB).

### Unde rulează
- Găsește singur Chromecast-urile și televizoarele Google TV din rețea (mDNS); dacă unul nu apare, îl adaugi după IP.
- „Acest calculator”: același film rulează și pe PC, în fereastra aplicației. Îl poți muta între PC și televizor din același punct.
- **Același film pe mai multe dispozitive deodată** (două televizoare sau mai multe): în lista „Trimite pe” apeși „+” lângă fiecare dispozitiv care să redea și el. Cel ales sus rămâne principalul și comandă: pauza, reluarea și derularea (și de pe telefon) merg la toate, volumul rămâne al fiecăruia. Fiecare televizor primește fluxul lui (direct, copiat sau convertit, după ce știe), pornit din același punct, iar Trully le compară din când în când și îl derulează pe cel rămas în urmă sau care a luat-o înainte. Dispozitivele bifate rămân bifate: următorul episod pornește pe toate. Subtitrarea și sunetul de pe principal le primesc și celelalte la pornire. „Sincronizează acum” aduce totul la același punct.

### Imagine și sunet
- Redă direct MP4/MKV cu H.264 sau HEVC, inclusiv 4K și HDR (HDR10, HLG). Pe televizoarele fără HDR, imaginea se convertește în SDR cu tone mapping.
- Restul (AVI, MPEG-2, VC-1, HEVC pe Chromecast-uri vechi) se transcodează din mers în HLS, cu encoder hardware când există (NVIDIA NVENC, Intel Quick Sync, AMD AMF), altfel x264. H.264 din MKV doar se copiază.
- Sistem audio la alegere: boxele televizorului (stereo) sau soundbar / receiver cu Dolby Digital 5.1 sau Dolby Digital Plus / Atmos. DTS și TrueHD se convertesc în Dolby.
- Întârziere audio reglabilă pe fiecare dispozitiv, pentru sunet sincronizat cu buzele.
- Volumul soundbarului de pe HDMI se schimbă din aplicație, după asocierea cu televizorul (protocolul Android TV Remote).
- Derulare oriunde, cu miniatură când treci peste bară. Oprire automată după 15–90 de minute sau la finalul episodului.

### Subtitrări
- Fișiere externe (SRT, ASS/SSA, VTT, SUB, SMI), detectate după numele filmului, și piste încorporate.
- Căutare și descărcare de pe OpenSubtitles.com, manual sau automat la pornire, după hash-ul fișierului și după titlu (cheie API gratuită).
- Subtitrările imagine (PGS, VobSub) se pot transforma în text prin OCR (Tesseract).
- Recunoaște subtitrările românești vechi (Windows-1250) și repară ş/ţ în ș/ț. Sincronizare în pași de ±0,5 s, mărime și fundal reglabile.

### Torrente
- Fila Torrente: lipești un link magnet sau alegi un fișier .torrent, iar filmul pornește cât se descarcă.
- La seriale, episoadele apar pe sezoane, cu ce s-a descărcat și ce ai văzut; ⏭ pornește episodul următor din torrent.
- Se descarcă doar ce pornești. Torrentele rămân în listă între porniri și se conectează doar când pornești ceva.
- Confidențialitate: criptarea protocolului (MSE/PE), mod discret, fără UPnP, și opțiunea „doar prin VPN”, care oprește torrentele când VPN-ul cade.

### Telecomandă pe telefon
- Scanezi codul QR din aplicație și telefonul devine telecomandă: redare, derulare, volum, subtitrare, oprire automată.
- Biblioteca e și pe telefon: alegi un film sau un episod și pornește pe dispozitivul ales.
- Se poate pune pe ecranul de start, ca o aplicație. Merge doar în rețeaua de acasă, cu un cod secret în adresă.

### Altele
- Interfață în română și engleză.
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

Rezultatul e `dist\Trully-Setup-<versiune>.exe`. Scriptul descarcă FFmpeg (verificat după SHA-256) în `vendor/ffmpeg` și îl pune în installer.

La prima redare, Windows Firewall întreabă dacă Trully poate folosi rețeaua. Alege **Rețele private**, altfel televizorul nu poate citi filmul.

## Structura

- `src/main.js`: procesul principal, coada, logica de redare
- `src/discovery.js`: găsirea televizoarelor (mDNS)
- `src/cast.js`: controlul televizorului (protocolul Cast)
- `src/local-session.js`: redarea pe acest calculator
- `src/mirror.js`: redarea simultană pe mai multe dispozitive: când se derulează un dispozitiv însoțitor (funcție pură, testată)
- `src/server.js`: serverul HTTP local din care citesc televizorul și telefonul
- `src/media.js`: analiză FFprobe, decizia direct / copiere / transcodare, sesiuni HLS, subtitrări, miniaturi
- `src/library.js`: biblioteca, serialele și episoadele
- `src/torrents.js`: torrentele (WebTorrent)
- `src/tvremote.js`: telecomanda televizorului (Android TV Remote), pentru volum
- `src/intro.js`: recunoașterea generic-ului serialelor
- `src/tmdb.js`: postere și descrieri de la TMDB
- `src/opensubtitles.js`: clientul OpenSubtitles.com
- `src/ocr.js`: OCR pentru subtitrări imagine
- `src/remote/`: telecomanda de pe telefon
- `src/renderer/`: interfața
