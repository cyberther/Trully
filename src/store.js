// Setări și poziția de redare per fișier, salvate ca JSON în folderul aplicației.
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  language: null,
  maxHeight: 1080,
  forceTranscode: false,
  subSize: 1.0,
  subBackground: false,
  subColor: 'white', // white | yellow
  lastDevice: null,
  volumeStep: 0.05,
  copyVideo: true,       // copiază video H.264 în loc să-l re-encodeze
  hwDecode: true,        // la conversie, decodează filmul pe placa video (dacă testul de la pornire merge)
  audioSystem: 'stereo', // stereo | dd (Dolby Digital 5.1) | ddp (Dolby Digital Plus); ultima alegere
  audioByDevice: null,    // { idTelevizor: stereo | dd | ddp }: soundbarul e al unui televizor anume
  tvCaps: 'auto',        // auto | yes | no: televizorul știe HEVC, HDR și MKV
  autoSubs: true,        // caută singur subtitrarea pe OpenSubtitles când lipsește în limba preferată
  torrentEncryption: 'prefer', // prefer | require | off (criptarea protocolului BitTorrent, MSE/PE)
  torrentStealth: true,  // mod discret: fără numele programului, fără căutare în rețeaua locală
  torrentVpnOnly: false, // torrentele pornesc doar cu un VPN activ
  torrentDownLimit: 0, // MB/s; 0 = fără limită
  torrentUpLimit: 0,
  audioLang: '', // limba pistei audio preferate (ro, en, ...); gol = pista implicită din fișier
  audioClarity: '', // la conversia în stereo: '' | dialog | night
  torrentDir: '', // folderul descărcărilor; gol = Videos\Trully Torrents
  torrentCleanOnQuit: false, // la închidere șterge filmele descărcate din torrente
  magnetLinks: true,          // linkurile magnet din browser se deschid cu Trully
  keepInTray: false,          // închiderea ferestrei lasă Trully pornit lângă ceas (telecomanda merge mai departe); implicit: ieșire
  openAtLogin: false,         // pornește odată cu Windows, fără fereastră
  trayHintShown: false,
  theme: 'classic',           // tema Trully de pe calculator (și a telecomenzii): classic | neon | grid | galaxy
  sleepTvOff: false, // temporizatorul stinge și televizorul (prin telecomanda Android TV)
  subPosition: 0, // subtitrarea mai sus față de marginea de jos (fracțiune din înălțime)
  nativeAudioDevice: '', // „Acest calculator” (libmpv, Windows): ieșirea audio; gol = cea implicită a Windows
  localPassthrough: false, // „Acest calculator”: Dolby / DTS trimise neschimbate spre receiver
  subLanguages: 'ro,en', // limbi preferate pentru OpenSubtitles
  osApiKey: '',
  tmdbKey: '',           // cheie TMDB (v3) sau token de citire (v4), pentru imagini și descrieri
  osToken: null,
  osUser: null,
  osBaseUrl: null,
  osRemaining: null,
};

// așteptare sincronă (doar la pornire, cât un alt program ține trully.json blocat)
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

class Store {
  // readRetries, retryDelay: cât încercăm din nou un trully.json blocat (alte valori doar în teste)
  constructor(dir, { readRetries = 10, retryDelay = 200 } = {}) {
    this.file = path.join(dir, 'trully.json');
    this.data = { settings: { ...DEFAULTS }, positions: {} };
    this.readOnly = false;
    // trully.json, iar dacă lipsește sau e stricat, copia de la salvarea dinainte (trully.json.bak).
    // Un fișier stricat nu e suprascris cu setările implicite: îl păstrăm alături, ca să nu se piardă biblioteca.
    const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
    // blocat de antivirus, backup sau OneDrive (EBUSY, EPERM): de obicei doar o clipă, așa că mai încercăm
    const readPatiently = (f) => {
      for (let i = 0; ; i++) {
        try { return read(f); } catch (e) {
          if (e instanceof SyntaxError || e.code === 'ENOENT' || i >= readRetries) throw e;
          pause(retryDelay);
        }
      }
    };
    let saved = null;
    let locked = false;
    try { saved = readPatiently(this.file); } catch (e) {
      // doar un fișier chiar stricat (JSON invalid) e mutat deoparte; unul blocat rămâne pe loc,
      // iar pentru pornirea asta citim copia
      if (e instanceof SyntaxError) {
        try { fs.renameSync(this.file, `${this.file}.corrupt-${Date.now()}`); } catch (_) {}
      } else if (e.code !== 'ENOENT') locked = true;
      if (e.code !== 'ENOENT') console.log('[trully] trully.json nu se poate citi (' + e.message + '); încerc copia trully.json.bak');
      try { saved = read(this.file + '.bak'); } catch (_) { /* prima pornire */ }
    }
    // Blocat și fără copie: pornim cu setările implicite, dar nu salvăm nimic în sesiunea asta. Altfel primele
    // două salvări ar înlocui trully.json și apoi copia cu datele goale, iar biblioteca s-ar pierde definitiv.
    if (locked && !saved) {
      this.readOnly = true;
      console.log('[trully] trully.json e blocat de alt program: pornesc cu setările implicite și nu salvez nimic până la repornire');
    }
    if (saved) this.data = { ...saved, settings: { ...DEFAULTS, ...(saved.settings || {}) }, positions: saved.positions || {} };
    // Până la 0.33.1, închiderea ferestrei lăsa implicit Trully lângă ceas, iar setarea e salvată la toată lumea
    // (fișierul ține toate setările, și pe cele implicite). O singură dată trecem pe ieșire; cine o pornește
    // din nou în Setări → Pornire o păstrează.
    if (!this.data.trayDefaultOff) {
      this.data.settings.keepInTray = false;
      this.data.trayDefaultOff = true;
    }
  }

  get settings() { return this.data.settings; }

  setSettings(patch) {
    Object.assign(this.data.settings, patch);
    this.save();
    return this.data.settings;
  }

  getPosition(file) {
    if (this.data.positions[file]) return this.data.positions[file];
    if (process.platform !== 'win32') return null;
    // Windows: aceeași cale cu altă literă mare / mică. Un index lowercase -> cheie, refăcut doar după o
    // scriere (biblioteca întreabă pentru fiecare fișier; o căutare liniară costa fișiere × poziții)
    if (!this.posIndex) this.posIndex = new Map(Object.keys(this.data.positions).map((k) => [k.toLowerCase(), k]));
    const k = this.posIndex.get(String(file).toLowerCase());
    return k ? this.data.positions[k] : null;
  }

  // Cheile salvate pentru același film. Pe Windows, și cele scrise cu alte majuscule (același film de pe NAS,
  // găsit pe alt drum): scrierea și ștergerea trebuie să le atingă pe toate, ca getPosition să nu găsească una veche.
  _sameFilm(file) {
    const keys = Object.prototype.hasOwnProperty.call(this.data.positions, file) ? [file] : [];
    if (process.platform !== 'win32') return keys;
    const low = String(file).toLowerCase();
    for (const k of Object.keys(this.data.positions)) if (k !== file && k.toLowerCase() === low) keys.push(k);
    return keys;
  }

  clearPosition(file) {
    for (const k of this._sameFilm(file)) delete this.data.positions[k];
    this.save();
  }

  setPosition(file, pos, duration) {
    const same = this._sameFilm(file);
    if (duration && pos > duration - 60) {
      // terminat: nu mai reluăm de aici și îl marcăm văzut (și pe scrierea căii sub care era salvat)
      this.data.watched = this.data.watched || {};
      for (const k of new Set([file, ...same])) this.data.watched[k] = Date.now();
      for (const k of same) delete this.data.positions[k];
    } else if (pos > 30) {
      // o singură intrare pe film: cea existentă (dublurile rămase de la versiunile vechi se unesc aici)
      const key = same[0] || file;
      for (const k of same) delete this.data.positions[k];
      this.data.positions[key] = { pos, duration, at: Date.now() };
    }
    // păstrăm doar ultimele 500
    const keys = Object.keys(this.data.positions);
    if (keys.length > 500) {
      keys.sort((a, b) => this.data.positions[a].at - this.data.positions[b].at)
        .slice(0, keys.length - 500).forEach((k) => delete this.data.positions[k]);
    }
    this.save();
  }

  save() {
    this.posIndex = null; // orice schimbare poate atinge pozițiile
    // cine ține o vedere calculată din setări (lista bibliotecii) o invalidează aici
    if (this.onChange) try { this.onChange(); } catch (_) {}
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.flushAsync().catch((e) => console.log('[trully] salvarea setărilor a eșuat: ' + e.message));
    }, 500);
  }

  // Salvarea obișnuită, în fundal: scrierea și confirmarea discului (fsync) nu mai opresc procesul principal.
  // Pe un laptop vechi, cu discul ocupat de un torrent, fsync-ul ținea fereastra blocată 7 s („Not responding”).
  // Una singură odată; ce s-a schimbat între timp se scrie imediat după. Redenumirile de la final rămân
  // sincrone (sunt rapide): o salvare imediată (flush, la ieșire) făcută între timp câștigă, iar aceasta
  // nu mai înlocuiește fișierul cu datele ei, mai vechi.
  flushAsync() {
    clearTimeout(this.timer);
    if (this.readOnly) return Promise.resolve();
    if (this.writing) { this.writeAgain = true; return this.writing; }
    const gen = this.gen = (this.gen || 0) + 1;
    const json = JSON.stringify(this.data);
    const tmp = this.file + '.async.tmp';
    this.writing = (async () => {
      await fs.promises.mkdir(path.dirname(this.file), { recursive: true });
      const fh = await fs.promises.open(tmp, 'w');
      try { await fh.writeFile(json); await fh.sync(); } finally { await fh.close(); }
      if (gen !== this.gen) { await fs.promises.rm(tmp, { force: true }); return; }
      try { fs.renameSync(this.file, this.file + '.bak'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      fs.renameSync(tmp, this.file);
    })().finally(() => {
      this.writing = null;
      if (this.writeAgain) {
        this.writeAgain = false;
        this.flushAsync().catch((e) => console.log('[trully] salvarea setărilor a eșuat: ' + e.message));
      }
    });
    return this.writing;
  }

  // Salvarea imediată (la ieșire, la schimbarea limbii): pe loc, cu datele de acum.
  flush() {
    clearTimeout(this.timer);
    if (this.readOnly) return; // trully.json era blocat la pornire: nu-l înlocuim cu datele goale
    this.gen = (this.gen || 0) + 1; // o salvare din fundal în curs nu mai înlocuiește fișierul după aceasta
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    // scris complet pe disc (fsync) înainte de înlocuire; versiunea de dinainte rămâne ca .bak
    const tmp = this.file + '.tmp';
    const fd = fs.openSync(tmp, 'w');
    try { fs.writeSync(fd, JSON.stringify(this.data)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    try { fs.renameSync(this.file, this.file + '.bak'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    fs.renameSync(tmp, this.file);
  }
}

module.exports = { Store };
