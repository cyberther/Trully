// Biblioteca: folderele și fișierele adăugate (păstrate între porniri), grupate în seriale și filme,
// plus ce ai văzut și ce urmează.
const fs = require('fs');
const net = require('net');
const path = require('path');

const VIDEO_EXT = ['.mp4', '.m4v', '.mkv', '.avi', '.mov', '.webm', '.ts', '.m2ts', '.mts', '.wmv', '.flv', '.mpg', '.mpeg', '.vob', '.3gp', '.ogv', '.divx', '.rmvb'];
const JUNK = /\b(2160p|1080p|720p|480p|4k|uhd|bluray|blu-ray|brrip|bdrip|web-?dl|webrip|web|hdtv|x264|x265|h\.?264|h\.?265|hevc|av1|dvdrip|xvid|remux|hdr10?|dv|dolby|atmos|ddp?5\.1|dd\+?|aac|ac3|dts|proper|repack|amzn|nf|dsnp|hmax|atvp|multi|ro|eng)\b.*$/i;

// Foldere din rețea (NAS sau alt calculator): \\NAS\Filme. Nu le citim niciodată pe loc (sincron):
// cât e oprit NAS-ul, Windows așteaptă zeci de secunde și Trully ar îngheța. Le citim în fundal,
// după ce vedem că serverul răspunde, și ținem minte lista ca biblioteca să apară imediat la pornire.
const isNetwork = (p) => /^\\\\[^\\]+\\[^\\]+/.test(p || '');
const hostOf = (p) => String(p).replace(/^\\\\/, '').split('\\')[0];
// răspunde serverul pe portul SMB (445)?
function reachable(host, ms = 2500) {
  return new Promise((res) => {
    const sock = net.connect({ host, port: 445 });
    const done = (ok) => { sock.destroy(); res(ok); };
    sock.setTimeout(ms, () => done(false));
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });
}
const isVideo = (name) => VIDEO_EXT.includes(path.extname(name).toLowerCase()) && !/sample/i.test(name);
// toate filmele dintr-un folder din rețea, citit în fundal (miniaturile Synology @eaDir și #recycle sărite)
async function walkNetwork(root) {
  const out = [];
  const walk = async (p, depth, top) => {
    let entries;
    try { entries = await fs.promises.readdir(p, { withFileTypes: true }); } catch (e) {
      if (top && e.code === 'ENOTDIR' && isVideo(p)) { out.push(p); return; }
      if (top) throw e;
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name.startsWith('#') || e.name.startsWith('@')) continue;
      const full = path.join(p, e.name);
      if (e.isDirectory()) { if (depth < 6) await walk(full, depth + 1, false); }
      else if (isVideo(e.name)) out.push(full);
    }
  };
  await walk(root, 0, true);
  return out.sort();
}

// pe Windows majusculele din drumuri nu contează; \\\\NAS\\Filme și \\\\nas\\filme sunt același folder
const fileKey = (p) => (process.platform === 'win32' ? String(p).replace(/\//g, '\\').toLowerCase() : String(p));
const sameRoot = (a, b) => fileKey(a) === fileKey(b);

const tidy = (s) => s.replace(/[._]+/g, ' ').replace(/\s*[-–]\s*$/, '').replace(/\s+/g, ' ').trim();

// „The.Last.of.Us.S02E06.The.Price.1080p.mkv” → serial, sezon, episod, titlul episodului
function parse(file) {
  const base = path.basename(file, path.extname(file));
  const name = base.replace(/[._]+/g, ' ');
  let m = name.match(/^(.*?)\bS(\d{1,2})\s?E(\d{1,3})(?:\s?-?\s?E?\d{1,3})?\b(.*)$/i) || name.match(/^(.*?)\b(\d{1,2})x(\d{2,3})\b(.*)$/i);
  if (m) {
    let series = tidy(m[1].replace(/[([]?\b(19|20)\d{2}\b[)\]]?\s*$/, ''));
    if (!series) series = tidy(path.basename(path.dirname(file)).replace(/\bS(eason|ezonul)?\s*\d+\b.*$/i, ''));
    const epTitle = tidy(m[4].replace(JUNK, ''));
    return { kind: 'episode', series, season: +m[2], episode: +m[3], epTitle };
  }
  // Anul filmului e ultimul an din nume: „Blade Runner 2049 2017” e din 2017, iar „2049” ține de titlu.
  // Titlul e tot ce e înaintea anului, fără tăierea etichetelor de release (ele vin după an), ca
  // „Charlotte's Web (2006)” să nu rămână „Charlotte's”. Fără an, etichetele se taie ca înainte.
  let year = null;
  for (const m of name.matchAll(/[\s(\[]((?:19|20)\d{2})(?=[\s)\]]|$)/g)) year = m;
  const title = tidy(year ? name.slice(0, year.index) : name.replace(JUNK, '')) || base;
  return { kind: 'movie', title, year: year ? +year[1] : null };
}

const code = (s, e) => `S${String(s).padStart(2, '0')}E${String(e).padStart(2, '0')}`;
const keyOf = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const isVideoFile = (p) => VIDEO_EXT.includes(path.extname(p).toLowerCase()) && !/sample/i.test(path.basename(p));
// p e chiar r sau un fișier din folderul r
const isUnder = (p, r) => p === r || p.startsWith(r.endsWith(path.sep) ? r : r + path.sep);

// Fișierele video dintr-un folder (până la 6 niveluri; fără fișiere și foldere ascunse; scurtăturile se urmează)
function walkSync(p, depth, out) {
  let st;
  try { st = fs.statSync(p); } catch (_) { return; }
  if (st.isDirectory()) {
    if (depth > 6) return;
    let entries = [];
    try { entries = fs.readdirSync(p); } catch (_) { return; }
    for (const e of entries) if (!e.startsWith('.')) walkSync(path.join(p, e), depth + 1, out);
  } else if (isVideoFile(p)) out.push(p);
}
async function walkAsync(p, depth, out) {
  let st;
  try { st = await fs.promises.stat(p); } catch (_) { return; }
  if (st.isDirectory()) {
    if (depth > 6) return;
    let entries = [];
    try { entries = await fs.promises.readdir(p); } catch (_) { return; }
    for (const e of entries) if (!e.startsWith('.')) await walkAsync(path.join(p, e), depth + 1, out);
  } else if (isVideoFile(p)) out.push(p);
}

class Library {
  constructor(store) {
    this.store = store;
    if (!store.data.library) store.data.library = { roots: [] };
    if (!store.data.watched) store.data.watched = {};
    if (!store.data.durations) store.data.durations = {};
    if (!store.data.library.netFiles) store.data.library.netFiles = {};
    this.netState = {}; // folder din rețea → ok | offline | denied (până la prima verificare: checking)
    this.remote = []; // filmele de pe serverele Jellyfin / Plex (căi trully:\…)
    this.remoteAvailable = () => false;
    this.files = [];
    // Lista fișierelor locale de la ultima scanare, ca biblioteca să apară imediat la pornire; discul se
    // parcurge apoi în fundal (scanAsync), fără să blocheze procesul principal (un HDD adormit îl ținea
    // câteva secunde, iar odată cu el și serverul care trimite filmul la televizor).
    this.cacheFile = store.file ? path.join(path.dirname(store.file), 'library-files.json') : null;
    try { this.localFiles = this.cacheFile ? JSON.parse(fs.readFileSync(this.cacheFile, 'utf8')) : null; } catch (_) { this.localFiles = null; }
    // prima pornire după actualizare (încă fără listă): o scanare sincronă, ca înainte, ca biblioteca să nu
    // apară goală; de la pornirea următoare, lista salvată
    if (!Array.isArray(this.localFiles)) this.scan();
    else this.rebuild();
  }

  // ține minte lista fișierelor locale pentru pornirea următoare (în fundal)
  saveLocalCache() {
    if (!this.cacheFile) return;
    // scrierile una după alta (două deodată ar folosi același .tmp; pe Windows redenumirea poate eșua)
    const write = async () => {
      const tmp = this.cacheFile + '.tmp';
      await fs.promises.writeFile(tmp, JSON.stringify(this.localFiles));
      await fs.promises.rename(tmp, this.cacheFile);
    };
    this.cacheWrite = (this.cacheWrite || Promise.resolve()).then(write).catch(() => {});
  }

  // Parcurge discul fără să blocheze: true dacă lista fișierelor locale s-a schimbat.
  // O singură scanare odată; dacă folderele s-au schimbat între timp, încă o dată.
  // Folderele s-au schimbat (adăugat, scos, ascuns): o scanare în curs, pornită cu lista veche, se reia.
  markChanged() { if (this.scanning) this.scanAgain = true; }

  scanAsync() {
    if (this.scanning) { this.scanAgain = true; return this.scanning; }
    this.scanning = (async () => {
      let changed = false;
      do {
        this.scanAgain = false;
        const roots = this.roots.filter((r) => !isNetwork(r));
        const out = [];
        for (const r of roots) await walkAsync(r, 0, out);
        if (JSON.stringify(out) !== JSON.stringify(this.localFiles)) { this.localFiles = out; changed = true; }
      } while (this.scanAgain);
      if (changed) { this.rebuild(); this.saveLocalCache(); }
      return changed;
    })().finally(() => { this.scanning = null; });
    return this.scanning;
  }

  get roots() { return this.store.data.library.roots; }

  // Folderele noi se parcurg acum (tocmai au fost alese, deci discul e treaz); restul rămân din listă.
  addRoots(paths) {
    const fresh = [];
    for (const p of paths) {
      if (!this.roots.some((r) => sameRoot(r, p)) && (isNetwork(p) || fs.existsSync(p))) { this.roots.push(p); fresh.push(p); }
    }
    this.store.save();
    const found = [];
    for (const p of fresh) if (!isNetwork(p)) walkSync(p, 0, found);
    this.localFiles = [...this.localFiles, ...found.filter((f) => !this.localFiles.includes(f))];
    this.markChanged();
    this.rebuild();
    this.saveLocalCache();
    return fresh.length;
  }

  // Un folder scos: fișierele lui ies din listă fără să mai citim discul.
  removeRoot(p) {
    this.store.data.library.roots = this.roots.filter((r) => r !== p);
    delete this.store.data.library.netFiles[p];
    delete this.netState[p];
    this.store.save();
    this.localFiles = this.localFiles.filter((f) => !isUnder(f, p) || this.roots.some((r) => isUnder(f, r)));
    this.markChanged();
    this.rebuild();
    this.saveLocalCache();
  }

  // Scoate un serial sau un film: îl scoatem din rădăcini dacă e chiar o rădăcină, altfel îl ascundem.
  hide(files) {
    const set = new Set(files);
    const hidden = new Set(this.store.data.library.hidden || []);
    for (const f of files) {
      if (this.roots.includes(f)) this.store.data.library.roots = this.roots.filter((r) => r !== f);
      else hidden.add(f);
    }
    this.store.data.library.hidden = [...hidden];
    this.store.save();
    this.files = this.files.filter((f) => !set.has(f));
    // și din lista locală ținută minte, altfel reîmprospătarea serverelor media le-ar aduce înapoi
    if (this.localFiles) {
      const under = (f) => files.some((r) => f === r || f.startsWith(r.endsWith(path.sep) ? r : r + path.sep));
      this.localFiles = this.localFiles.filter((f) => !under(f));
      this.markChanged();
      this.saveLocalCache();
    }
  }

  // Parcurge discul (folderele locale) și reface lista. Reîmprospătarea Jellyfin/Plex/Emby (la 10 minute)
  // folosește rebuild(), fără să citească discul din nou: un HDD adormit nu mai îngheață aplicația.
  // Parcurgerea sincronă (teste și folosiri rare); aplicația folosește scanAsync().
  scan() {
    const out = [];
    for (const r of this.roots) if (!isNetwork(r)) walkSync(r, 0, out);
    this.localFiles = out;
    this.saveLocalCache();
    return this.rebuild();
  }

  // Lista finală din ce știm deja: fișierele locale de la ultima scanare, folderele din rețea, serverele media.
  rebuild() {
    const hidden = new Set(this.store.data.library.hidden || []);
    const net = this.store.data.library.netFiles;
    // doar fișierele din folderele de acum (lista salvată sau o scanare veche pot avea și foldere scoase)
    const localRoots = this.roots.filter((r) => !isNetwork(r));
    const out = this.localFiles.filter((f) => localRoots.some((r) => isUnder(f, r)));
    for (const r of this.roots) if (isNetwork(r)) out.push(...(net[r] || []));
    out.push(...this.remote);
    // un singur exemplar din fiecare fișier, chiar dacă e prins de două foldere sau scris cu alte majuscule
    // Dintre scrierile aceluiași fișier (alte majuscule, prins și de folder, și ca fișier adăugat de un torrent)
    // păstrăm pe cea care are progresul și „văzut” salvate: așa filmul rămâne pe Acasă, la „Continuă”.
    const data = this.store.data;
    const score = (f) => (data.positions && data.positions[f] ? 4 : 0) + (data.watched && data.watched[f] ? 2 : 0) + (this.roots.includes(f) ? 1 : 0);
    const best = new Map();
    for (const f of out) {
      if (hidden.has(f)) continue;
      const k = fileKey(f);
      const cur = best.get(k);
      if (!cur || score(f) > score(cur)) best.set(k, f);
    }
    this.files = [...best.values()];
    return this.files;
  }

  setRemote(files) { this.remote = files; this.rebuild(); }

  // Citește în fundal folderele din rețea. true = s-a schimbat ceva în listă.
  async scanNetwork() {
    const net = this.store.data.library.netFiles;
    let changed = false;
    for (const r of this.roots.filter(isNetwork)) {
      if (!(await reachable(hostOf(r)))) { this.netState[r] = 'offline'; continue; }
      try {
        const files = await walkNetwork(r);
        this.netState[r] = 'ok';
        if (JSON.stringify(files) !== JSON.stringify(net[r] || [])) { net[r] = files; changed = true; }
      } catch (e) {
        this.netState[r] = e.code === 'EACCES' || e.code === 'EPERM' ? 'denied' : 'offline';
      }
    }
    for (const k of Object.keys(net)) if (!this.roots.includes(k)) { delete net[k]; changed = true; }
    if (changed) { this.store.save(); this.rebuild(); }
    return changed;
  }

  // fișierul se poate citi acum? (cele din rețea doar cât serverul lor răspunde)
  available(file) {
    if (file.startsWith('trully:\\')) return this.remoteAvailable(file);
    const r = this.roots.find((x) => isNetwork(x) && (file === x || file.startsWith(x + '\\')));
    return !r || this.netState[r] === 'ok';
  }

  duration(file) {
    const d = this.store.data.durations[file];
    return d ? d.d : null;
  }

  setDuration(file, seconds) {
    this.store.data.durations[file] = { d: seconds };
    this.store.save();
  }

  missingDurations() { return this.files.filter((f) => this.duration(f) == null && !f.startsWith('trully:\\') && this.available(f)); }

  markWatched(file, watched) {
    if (watched) this.store.data.watched[file] = Date.now();
    else delete this.store.data.watched[file];
    this.store.save();
  }

  entry(file) {
    const p = parse(file);
    const pos = this.store.getPosition(file);
    return {
      file, ...p,
      code: p.kind === 'episode' ? code(p.season, p.episode) : null,
      duration: this.duration(file),
      position: pos ? pos.pos : null,
      lastAt: pos ? pos.at : null,
      watched: !!this.store.data.watched[file],
      watchedAt: this.store.data.watched[file] || null,
    };
  }

  // Seriale (cu episoadele în ordine) și filme.
  view() {
    const series = new Map();
    const movies = [];
    for (const f of this.files) {
      const e = this.entry(f);
      if (e.kind === 'episode') {
        const k = keyOf(e.series);
        if (!series.has(k)) series.set(k, { key: k, title: e.series, folder: path.dirname(f), episodes: [] });
        series.get(k).episodes.push(e);
      } else movies.push(e);
    }
    const list = [...series.values()].map((s) => {
      s.episodes.sort((a, b) => a.season - b.season || a.episode - b.episode);
      s.seasons = [...new Set(s.episodes.map((e) => e.season))];
      s.watchedCount = s.episodes.filter((e) => e.watched).length;
      s.next = this.nextInSeries(s);
      s.lastActivity = Math.max(0, ...s.episodes.map((e) => Math.max(e.lastAt || 0, e.watchedAt || 0)));
      return s;
    });
    list.sort((a, b) => b.lastActivity - a.lastActivity || a.title.localeCompare(b.title));
    movies.sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0) || a.title.localeCompare(b.title));
    const rootInfo = this.roots.map((r) => ({
      path: r, network: isNetwork(r), state: isNetwork(r) ? this.netState[r] || 'checking' : 'ok',
      count: this.files.filter((f) => f === r || f.startsWith(r + path.sep)).length,
    }));
    return { series: list, movies, continue: this.continueItem(list, movies), roots: this.roots, rootInfo };
  }

  // Episodul de continuat într-un serial: unul început, altfel primul nevăzut după ultimul văzut.
  nextInSeries(s) {
    const started = s.episodes.filter((e) => e.position && !e.watched).sort((a, b) => b.lastAt - a.lastAt)[0];
    if (started) return started;
    let lastIdx = -1;
    s.episodes.forEach((e, i) => { if (e.watched) lastIdx = i; });
    return s.episodes.slice(lastIdx + 1).find((e) => !e.watched) || null;
  }

  // Ce arătăm mare pe Acasă: lucrul cu cea mai recentă activitate.
  continueItem(series, movies) {
    const cands = [];
    for (const s of series) {
      if (s.next && s.lastActivity) cands.push({ ...s.next, seriesKey: s.key, seriesTitle: s.title, at: s.lastActivity, reason: s.next.position ? 'resume' : 'next' });
    }
    for (const m of movies) if (m.position) cands.push({ ...m, at: m.lastAt, reason: 'resume' });
    cands.sort((a, b) => b.at - a.at);
    if (cands.length) return cands[0];
    const s = series[0];
    if (s && s.next) return { ...s.next, seriesKey: s.key, seriesTitle: s.title, reason: 'start' };
    if (movies[0]) return { ...movies[0], reason: 'start' };
    return null;
  }

  // Ce se redă după un fișier: restul episoadelor serialului, în ordine, câte o copie din fiecare.
  // Același episod poate fi în două foldere (o copie veche în 720p și una nouă, una locală și una de pe NAS):
  // fără asta, după E01 ar porni încă o dată E01. Dintre copii, cea din folderul episodului pornit.
  upNext(file) {
    const e = parse(file);
    if (e.kind !== 'episode') return [file];
    const k = keyOf(e.series);
    const eps = this.files.map((f) => ({ f, p: parse(f) }))
      .filter((x) => x.p.kind === 'episode' && keyOf(x.p.series) === k)
      .sort((a, b) => a.p.season - b.p.season || a.p.episode - b.p.episode);
    // aceeași cale scrisă cu alte majuscule (de pe NAS, deschis din Explorer) e tot fișierul ăsta
    const at = eps.findIndex((x) => fileKey(x.f) === fileKey(file));
    if (at < 0) return [file];
    const here = fileKey(path.dirname(file));
    const inHere = (f) => fileKey(path.dirname(f)) === here;
    const id = (p) => `${p.season}x${p.episode}`;
    const picks = new Map(); // episod -> fișierul ales (în ordinea episoadelor)
    for (const x of eps.slice(at + 1)) {
      if (id(x.p) === id(e)) continue;
      const prev = picks.get(id(x.p));
      if (!prev || (inHere(x.f) && !inHere(prev))) picks.set(id(x.p), x.f);
    }
    return [file, ...picks.values()];
  }
}

module.exports = { Library, parse, code, VIDEO_EXT, isNetwork, hostOf, reachable };
