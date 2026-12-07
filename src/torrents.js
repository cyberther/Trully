// Filme din torrent, redate cât se descarcă (WebTorrent).
// Fișierul ales se scrie pe disc ca un film obișnuit; cât timp nu e complet, FFmpeg și televizorul
// îl citesc prin serverul Trully, iar fiecare citire cere cu prioritate bucățile de care are nevoie.
// WebRTC e scos intenționat (vezi stubs/webrtc-polyfill): folosim doar conexiuni BitTorrent obișnuite.
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { Transform, pipeline } = require('stream');
const EventEmitter = require('events');

const VIDEO = /\.(mkv|mp4|m4v|avi|mov|webm|ts|m2ts|wmv|mpg|mpeg|ogv)$/i;

// Trackere publice deschise, adăugate la fiecare torrent (ca orice client BitTorrent): fără ele,
// sursele depind doar de DHT, care pe unele rețele pornește greu și nu găsește nimic.
const PUBLIC_TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'http://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://open.demonii.com:1337/announce',
  'udp://open.tracker.cl:1337/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://explodie.org:6969/announce',
  'udp://tracker.qu.ax:6969/announce',
  'udp://tracker.ducks.party:1984/announce',
  'udp://tracker-udp.gbitt.info:80/announce',
  'udp://tracker.tryhackx.org:6969/announce',
  'udp://tracker.theoks.net:6969/announce',
  'udp://tracker.bittor.pw:1337/announce',
  'udp://tracker.peerfect.org:6969/announce',
  'udp://tracker.corpscorp.online:80/announce',
  'udp://tracker.nyaa.vc:6969/announce',
  'http://tracker2.dler.org:80/announce',
  'http://tracker.dler.org:6969/announce',
  'http://tracker.renfei.net:8080/announce',
];

// Cât cerem urgent în fața locului unde citește playerul: piesele urgente se cer de la mai mulți
// parteneri deodată, iar cele de la un partener lent trec la unul mai rapid.
const READ_AHEAD = 8 << 20;
// Cât film descărcat în fața redării ajunge ca să lăsăm și descărcările din fundal să meargă.
const BUFFER_LOW = 32 << 20;
const BUFFER_OK = 128 << 20;

// Criptarea protocolului (MSE/PE, ca în qBittorrent): 0 oprită, 1 preferată, 2 obligatorie.
const ENCRYPTION = { off: 0, prefer: 1, require: 2 };

// Criptare „preferată”. WebTorrent (3.0.21) nu revine la conexiune simplă dacă sursa nu știe criptare (rămâne
// fără ea), iar când sursa știe, o lasă să aleagă traficul în clar. Aici, spre fiecare sursă, încercările alternează:
// întâi numai criptat, apoi (dacă a căzut) simplu. Conexiunile primite rămân cum le face biblioteca.
let fallbackPatched = false;
async function encryptionWithFallback() {
  if (fallbackPatched) return;
  const file = path.join(path.dirname(require.resolve('webtorrent')), 'lib', 'peer.js');
  const { default: Peer } = await import(pathToFileURL(file).href);
  if (fallbackPatched) return;
  fallbackPatched = true;
  const create = Peer.createTCPOutgoingPeer;
  const attempts = new Map(); // torrent + adresa sursei -> câte încercări am făcut
  Peer.createTCPOutgoingPeer = (addr, swarm, throttleGroups, source, secure = 0) => {
    if (secure !== ENCRYPTION.prefer) return create(addr, swarm, throttleGroups, source, secure);
    const key = swarm.infoHash + ' ' + addr;
    const n = attempts.get(key) || 0;
    if (attempts.size > 5000) attempts.clear();
    attempts.set(key, n + 1);
    return create(addr, swarm, throttleGroups, source, n % 2 === 0 ? ENCRYPTION.require : ENCRYPTION.off);
  };
}

// Încărcarea bibliotecii WebTorrent (sute de fișiere): ține procesul principal ocupat de la ~0,4 s pe un
// calculator rapid până la câteva secunde pe un laptop vechi cu HDD, iar fereastra arăta „Not responding”.
// O singură dată pe sesiune; main.js o pornește în fundal după pornire, nu abia la primul link magnet.
// Doar încarcă modulul: clientul (DHT, trackere, conexiuni) pornește tot la primul torrent.
let webTorrentModule = null;
function loadWebTorrent() {
  if (!webTorrentModule) {
    webTorrentModule = (async () => {
      const { default: WebTorrent } = await import(pathToFileURL(require.resolve('webtorrent')).href);
      await encryptionWithFallback();
      return WebTorrent;
    })();
    webTorrentModule.catch(() => { webTorrentModule = null; });
  }
  return webTorrentModule;
}

class TorrentEngine extends EventEmitter {
  // privacy: { encryption: 'prefer' | 'require' | 'off', stealth: bool }
  // clientOptions: opțiuni WebTorrent în plus (doar în teste, ex. fără DHT și trackere)
  constructor({ dir, log, privacy, clientOptions }) {
    super();
    this.dir = dir;
    this.log = log || (() => {});
    this.clientOptions = clientOptions || {};
    this.clientPromise = null;
    this.selected = new Map(); // infoHash -> indexul fișierului pornit
    this.downloads = new Map(); // infoHash -> Set de indexuri descărcate în fundal (fără să ruleze)
    this.errors = new Map(); // infoHash -> ultima eroare a torrentului
    this.readAt = new Map(); // infoHash -> { index, piece }: ultima poziție citită de player
    this.readers = new Map(); // infoHash -> Set de citiri deschise, fiecare cu { index, piece }
    this.offline = false; // „doar prin VPN” și VPN-ul e oprit: nimic nu pleacă în rețea
    this.silenced = new Set(); // căutările (torrent-discovery) cu trackerele închise cât e pauza
    this.quietSockets = new WeakSet(); // socketurile DHT care nu trimit nimic cât e pauza
    this.yielded = new Map(); // infoHash -> Set de descărcări din fundal oprite cât redarea are nevoie de viteză
    this.privacy = { encryption: 'prefer', stealth: true, ...privacy };
    this.limits = { down: -1, up: -1 }; // octeți pe secundă; -1 = fără limită
  }

  // Limitele de viteză, în MB/s; 0 = fără limită. Se aplică imediat și torrentelor care rulează.
  setLimits(down, up) {
    const bytes = (v) => (Number(v) > 0 ? Math.round(Number(v) * 1e6) : -1);
    this.limits = { down: bytes(down), up: bytes(up) };
    if (!this.current) return;
    this.current.throttleDownload(this.limits.down);
    this.current.throttleUpload(this.limits.up);
  }

  // Setările noi se aplică imediat dacă nu rulează niciun torrent, altfel la următorul torrent nou.
  async configure(privacy) {
    const next = { ...this.privacy, ...privacy };
    if (JSON.stringify(next) === JSON.stringify(this.privacy)) return;
    this.privacy = next;
    if (!this.clientPromise) return;
    const client = await this.clientPromise.catch(() => null);
    if (client && !client.torrents.length) {
      this.clientPromise = null;
      this.current = null;
      await new Promise((r) => client.destroy(() => r()));
    } else this.pendingRestart = true;
  }

  client() {
    // clientul s-a închis singur (WebTorrent îl închide la o eroare fatală, de exemplu a DHT-ului):
    // pornim altul, altfel open() l-ar primi la nesfârșit pe cel închis și ar bloca aplicația
    if (this.current && this.current.destroyed) {
      this.current = null;
      this.clientPromise = null;
    }
    // setări schimbate cât rulau torrente: clientul nou pornește când nu mai e niciunul.
    // Verificarea e sincronă, ca să nu închidem clientul chiar când cineva adaugă un torrent în el.
    if (this.pendingRestart && this.current && !this.current.torrents.length) {
      const old = this.current;
      this.pendingRestart = false;
      this.current = null;
      this.clientPromise = null;
      old.destroy();
    }
    if (!this.clientPromise) {
      this.clientPromise = (async () => {
        const WebTorrent = await loadWebTorrent();
        const stealth = !!this.privacy.stealth;
        const client = new WebTorrent({
          utp: false,
          // TRULLY_NO_WEBSEEDS (doar pentru teste): numai surse BitTorrent, fără descărcare HTTP
          webSeeds: !process.env.TRULLY_NO_WEBSEEDS,
          downloadLimit: this.limits.down,
          uploadLimit: this.limits.up,
          secure: ENCRYPTION[this.privacy.encryption] ?? 1,
          // nu cerem ruterului să deschidă porturi (UPnP / NAT-PMP)
          natUpnp: false,
          natPmp: false,
          // mod discret: fără numele și versiunea programului, fără anunțuri în rețeaua locală
          ...(stealth ? { peerId: require('crypto').randomBytes(20), userAgent: '', lsd: false } : {}),
          ...this.clientOptions,
        });
        client.on('error', (e) => this.log('torrent: ' + e.message));
        // pornit cât VPN-ul e oprit: DHT-ul tace de la început
        if (this.offline) this._silence(client);
        this.current = client;
        return client;
      })();
      this.clientPromise.catch(() => { this.clientPromise = null; });
    }
    return this.clientPromise;
  }

  // Torrentul e deschis acum (are conexiuni)?
  async isOpen(infoHash) {
    if (!this.current) return false;
    const t = await Promise.resolve(this.current.get(infoHash)).catch(() => null);
    // ready: abia atunci știm ce e deja pe disc; până atunci open() așteaptă
    return !!(t && !t.destroyed && t.ready);
  }

  // source: link magnet, adresă http(s) a unui .torrent, cale spre un fișier .torrent sau conținutul lui
  // timeoutMs: cât așteptăm lista de fișiere de la surse. checkMs: odată ce o avem, WebTorrent verifică
  // ce e deja descărcat (pe un folder din rețea durează minute) și n-are nevoie de nicio sursă.
  async open(source, { timeoutMs = 60000, checkMs = 15 * 60000 } = {}) {
    // un torrent nou s-ar anunța imediat la trackere și în DHT, pe conexiunea fără VPN
    if (this.offline) throw Object.assign(new Error('offline'), { code: 'OFFLINE' });
    const client = await this.client();
    let input = Buffer.isBuffer(source) ? source : String(source).trim();
    if (!Buffer.isBuffer(input) && !/^magnet:/i.test(input) && !/^https?:/i.test(input)) input = await fs.promises.readFile(input);
    // Torrentele private (de pe trackere cu cont) nu le deschidem: trackerul acceptă doar clienții
    // aprobați de el, iar trackerele publice și DHT-ul pe care le folosim ar anunța torrentul în afara lui.
    if (Buffer.isBuffer(input) && /:privatei1e/.test(input.toString('latin1'))) throw Object.assign(new Error('private'), { code: 'PRIVATE' });
    const existing = await Promise.resolve(client.get(input)).catch(() => null);
    if (client.destroyed) return this.open(source, { timeoutMs, checkMs });
    const torrent = existing || client.add(input, { path: this.dir, deselect: true, announce: PUBLIC_TRACKERS });
    // un torrent care cade după ce s-a deschis dispare din client: păstrăm motivul ca să-l putem spune
    if (!existing) torrent.on('error', (e) => { if (torrent.infoHash) this.errors.set(torrent.infoHash, e.message); this.log('torrent: ' + e.message); });
    if (!torrent.ready) {
      await new Promise((resolve, reject) => {
        const expire = () => { cleanup(); reject(new Error('timeout')); };
        let timer = setTimeout(expire, timeoutMs);
        const checking = () => { clearTimeout(timer); timer = setTimeout(expire, checkMs); };
        const ok = () => { cleanup(); resolve(); };
        const fail = (e) => { cleanup(); reject(e); };
        const cleanup = () => { clearTimeout(timer); torrent.off('ready', ok); torrent.off('error', fail); torrent.off('metadata', meta); };
        // un magnet poate duce tot la un torrent privat: îl închidem imediat ce aflăm
        const meta = () => {
          if (torrent.private) { cleanup(); reject(Object.assign(new Error('private'), { code: 'PRIVATE' })); } else checking();
        };
        torrent.once('metadata', meta);
        if (torrent.metadata) checking();
        torrent.once('ready', ok);
        torrent.once('error', fail);
      }).catch((e) => {
        if (!existing) torrent.destroy();
        throw e;
      });
    }
    if (torrent.private) {
      if (!existing) torrent.destroy();
      throw Object.assign(new Error('private'), { code: 'PRIVATE' });
    }
    // nu descărcăm nimic până nu alege utilizatorul fișierul; un torrent deja deschis (redat sau descărcat
    // în fundal) își păstrează selecția, altfel l-am opri când același magnet e deschis din nou
    if (!existing) torrent.files.forEach((f) => f.deselect());
    // fișierul .torrent (cu lista de fișiere): îl păstrăm ca să-l redeschidem fără să căutăm din nou
    const meta = torrent.torrentFile ? Buffer.from(torrent.torrentFile) : null;
    return { ...this.describe(torrent), torrentFile: meta };
  }

  describe(torrent) {
    const files = torrent.files
      .map((f, index) => ({ index, name: f.name, path: f.path, length: f.length, video: VIDEO.test(f.name) }))
      .filter((f) => f.video)
      .sort((a, b) => b.length - a.length);
    return { infoHash: torrent.infoHash, name: torrent.name, length: torrent.length, single: torrent.files.length === 1, files,
      allPaths: torrent.files.map((f) => f.path) };
  }

  async torrent(infoHash) {
    const client = await this.client();
    const t = await Promise.resolve(client.get(infoHash)).catch(() => null);
    if (!t || t.destroyed) {
      const why = this.errors.get(infoHash);
      throw Object.assign(new Error(why || 'torrent necunoscut'), { code: 'GONE' });
    }
    return t;
  }

  // Cerem din nou tot ce trebuie să continue, după orice renunțare la un fișier. WebTorrent (3.0.21) lasă
  // greșită poziția în lista de bucăți cerute când taie un fișier vecin: bucăți din cel rămas nu mai sunt
  // cerute niciodată (descărcare blocată până la stop și play). La fel pentru bucata comună celor două.
  reselect(t) {
    const hash = t.infoHash;
    const paused = this.yielded.get(hash);
    for (const i of this.downloads.get(hash) || []) {
      if (t.files[i] && !(paused && paused.has(i))) t.files[i].select(0);
    }
    const playing = this.selected.get(hash);
    if (playing != null && t.files[playing]) t.files[playing].select(1);
  }

  // Pornește descărcarea unui singur fișier, în ordine, și întoarce ce trebuie pentru redare.
  async select(infoHash, index) {
    const t = await this.torrent(infoHash);
    const file = t.files[index];
    if (!file) throw new Error('fișier necunoscut');
    const background = this.downloads.get(infoHash);
    if (background) background.delete(index); // îl pornim: nu mai e o descărcare din fundal
    const paused = this.yielded.get(infoHash);
    if (paused) paused.delete(index);
    t.files.forEach((f, i) => { if (i !== index && !(background && background.has(i))) f.deselect(); });
    this.selected.set(infoHash, index);
    this.reselect(t); // cel care rulează are prioritate față de cele din fundal
    // începutul și finalul (aici țin MKV și MP4 indexul) au prioritate
    const piece = t.pieceLength;
    const first = Math.floor(file.offset / piece);
    const last = Math.floor((file.offset + file.length - 1) / piece);
    t.critical(first, Math.min(last, first + Math.ceil((4 << 20) / piece)));
    t.critical(Math.max(first, last - Math.ceil((2 << 20) / piece)), last);
    return {
      infoHash, index,
      file: path.join(this.dir, file.path),
      name: file.name,
      length: file.length,
      done: () => file.done || file.progress >= 1,
      // flux de citire pentru un interval de octeți (blochează până sosesc bucățile)
      open: (start, end) => this.readStream(t, file, infoHash, index, start, end),
    };
  }

  // Citirea filmului care rulează. Pe măsură ce avansează (sau după o derulare), piesele din fața ei
  // devin urgente. WebTorrent singur marchează doar piesa la care a ajuns, abia când o așteaptă.
  // Fiecare citire deschisă își ține poziția: televizorul și FFmpeg citesc deodată și de la începutul
  // filmului, și indexul de la final.
  readStream(t, file, infoHash, index, start, end) {
    const piece = t.pieceLength;
    const ahead = Math.max(2, Math.min(16, Math.ceil(READ_AHEAD / piece)));
    const lastPiece = Math.floor((file.offset + file.length - 1) / piece);
    const reader = { index, piece: -1 };
    if (!this.readers.has(infoHash)) this.readers.set(infoHash, new Set());
    const open = this.readers.get(infoHash);
    open.add(reader);
    let marked = -1;
    const mark = (pos) => {
      const p = Math.floor((file.offset + Math.min(pos, file.length - 1)) / piece);
      reader.piece = p;
      this.readAt.set(infoHash, { index, piece: p });
      if (p === marked || t.destroyed) return;
      marked = p;
      try { t.critical(p, Math.min(lastPiece, p + ahead)); } catch (_) {}
    };
    mark(start || 0);
    let pos = start || 0;
    const counter = new Transform({
      transform(chunk, _enc, done) { pos += chunk.length; mark(pos); done(null, chunk); },
    });
    // închiderea cititorului (de exemplu la o derulare) închide și fluxul din torrent
    return pipeline(file.createReadStream({ start, end }), counter, () => {
      open.delete(reader);
      if (!open.size && this.readers.get(infoHash) === open) this.readers.delete(infoHash);
    });
  }

  // Câți octeți din film sunt deja descărcați, la rând, de unde citește playerul. Cu mai multe citiri
  // deschise contează cea mai din urmă: citirea indexului de la final (descărcat primul) nu face bufferul
  // să pară plin cât începutul filmului încă așteaptă. Fără citiri deschise: ultima poziție cunoscută.
  async bufferedAhead(infoHash) {
    const open = this.readers.get(infoHash);
    const positions = open && open.size ? [...open] : this.readAt.has(infoHash) ? [this.readAt.get(infoHash)] : [];
    if (!positions.length) return 0;
    const t = await this.torrent(infoHash).catch(() => null);
    if (!t || !t.bitfield) return 0;
    let least = Infinity;
    for (const at of positions) {
      const file = t.files[at.index];
      if (!file) return 0;
      if (file.done || file.progress >= 1) continue;
      const lastPiece = Math.floor((file.offset + file.length - 1) / t.pieceLength);
      let p = at.piece;
      while (p <= lastPiece && t.bitfield.get(p)) p++;
      if (p <= lastPiece) least = Math.min(least, (p - at.piece) * t.pieceLength);
    }
    return least;
  }

  // Cât rulează un film din torrent cu puțin descărcat în față, descărcările din fundal (episoadele
  // următoare, din oricare torrent) stau, ca toată viteza să meargă la film; pornesc iar când bufferul
  // e plin. playing: infoHash-ul filmului care rulează, sau null (nimic, sau e pe pauză).
  async balance(playing) {
    const ahead = playing ? await this.bufferedAhead(playing) : Infinity;
    const client = this.current;
    if (!client) return;
    if (ahead < BUFFER_LOW) {
      let added = 0;
      for (const [hash, set] of this.downloads) {
        const t = await this.torrent(hash).catch(() => null);
        if (!t) continue;
        for (const i of set) {
          const f = t.files[i];
          if (!f || f.done || f.progress >= 1 || (this.yielded.get(hash) || new Set()).has(i)) continue;
          if (hash === playing && this.selected.get(hash) === i) continue;
          f.deselect();
          if (!this.yielded.has(hash)) this.yielded.set(hash, new Set());
          this.yielded.get(hash).add(i);
          added++;
        }
        this.reselect(t);
      }
      if (added) this.log('torrent: descărcările din fundal așteaptă, filmul are prioritate');
    } else if (ahead >= BUFFER_OK && this.yielded.size) {
      for (const [hash, set] of this.yielded) {
        const t = await this.torrent(hash).catch(() => null);
        const still = this.downloads.get(hash);
        if (t) for (const i of set) if (still && still.has(i) && t.files[i]) t.files[i].select(0);
      }
      this.yielded.clear();
      this.log('torrent: bufferul e plin, descărcările din fundal continuă');
    }
  }

  // Pregătire înainte de clic: torrentul e deja conectat, iar începutul și finalul fișierului (unde țin
  // MKV și MP4 indexul) se descarcă cu prioritate mică. La clic, filmul pornește din ce e deja aici.
  async prewarm(infoHash, index) {
    const t = await this.torrent(infoHash);
    const file = t.files[index];
    if (!file || file.done || file.progress >= 1) return false;
    const piece = t.pieceLength;
    const first = Math.floor(file.offset / piece);
    const last = Math.floor((file.offset + file.length - 1) / piece);
    const head = Math.max(1, Math.ceil((4 << 20) / piece));
    const tail = Math.max(1, Math.ceil((2 << 20) / piece));
    t.select(first, Math.min(last, first + head - 1), 0);
    t.select(Math.max(first, last - tail + 1), last, 0);
    return true;
  }

  // Descarcă un fișier fără să-l pornească (episodul următor, de exemplu).
  async download(infoHash, index) {
    const t = await this.torrent(infoHash);
    const file = t.files[index];
    if (!file) throw new Error('fișier necunoscut');
    if (!this.downloads.has(infoHash)) this.downloads.set(infoHash, new Set());
    this.downloads.get(infoHash).add(index);
    file.select(0);
    return path.join(this.dir, file.path);
  }

  // Oprește descărcarea din fundal a unui fișier (ce s-a descărcat rămâne pe disc).
  // Întoarce true dacă torrentul nu mai are nimic de făcut.
  async stopDownload(infoHash, index) {
    const set = this.downloads.get(infoHash);
    if (set) set.delete(index);
    if (set && !set.size) this.downloads.delete(infoHash);
    const paused = this.yielded.get(infoHash);
    if (paused) { paused.delete(index); if (!paused.size) this.yielded.delete(infoHash); }
    const t = await this.torrent(infoHash).catch(() => null);
    if (t && t.files[index] && this.selected.get(infoHash) !== index) {
      t.files[index].deselect();
      this.reselect(t);
    }
    return !this.selected.has(infoHash) && !this.downloads.has(infoHash);
  }

  // Ce descarcă acum torrentul: fișierul care rulează și cele din fundal.
  active(infoHash) {
    const out = new Set(this.downloads.get(infoHash) || []);
    if (this.selected.has(infoHash)) out.add(this.selected.get(infoHash));
    return out;
  }

  async stats(infoHash, index) {
    const t = await this.torrent(infoHash).catch(() => null);
    if (!t) return null;
    const f = t.files[index];
    return {
      infoHash, name: f ? f.name : t.name,
      progress: f ? f.progress : t.progress,
      downloaded: f ? f.downloaded : t.downloaded,
      length: f ? f.length : t.length,
      down: t.downloadSpeed, up: t.uploadSpeed, peers: t.numPeers,
      done: f ? (f.done || f.progress >= 1) : t.done,
    };
  }

  // Cât din începutul fișierului a sosit: bucățile (pieces) care acoperă primii `need` octeți.
  // Torrentele mari au bucăți de 16–32 MB: una se verifică abia când sosește toată, așa că numărăm și
  // octeții primiți din bucățile încă neterminate. ready = toate bucățile de început sunt verificate.
  async startProgress(infoHash, index, need) {
    const t = await this.torrent(infoHash).catch(() => null);
    if (!t) return null;
    const f = t.files[index];
    if (!f) return null;
    const piece = t.pieceLength;
    const first = Math.floor(f.offset / piece);
    const last = Math.floor((f.offset + Math.max(1, Math.min(need, f.length)) - 1) / piece);
    let have = 0, total = 0, ready = true;
    for (let i = first; i <= last; i++) {
      const len = i === t.pieces.length - 1 ? (t.length - i * piece) : piece;
      total += len;
      if (t.bitfield && t.bitfield.get(i)) { have += len; continue; }
      ready = false;
      const p = t.pieces[i];
      if (p && typeof p.missing === 'number') have += Math.max(0, len - p.missing);
    }
    return { have, total, ready: ready || !!(f.done || f.progress >= 1), peers: t.numPeers, down: t.downloadSpeed };
  }

  async list() {
    if (!this.clientPromise) return [];
    const client = await this.client();
    // torrentele din care rulează sau se descarcă ceva; progresul fiecărui fișier activ
    return client.torrents.filter((t) => t.ready && (this.selected.has(t.infoHash) || this.downloads.has(t.infoHash))).map((t) => {
      const index = this.selected.has(t.infoHash) ? this.selected.get(t.infoHash) : null;
      const f = index != null ? t.files[index] : null;
      const files = {};
      const paused = this.yielded.get(t.infoHash);
      for (const i of this.active(t.infoHash)) if (t.files[i]) files[i] = { waiting: !!(paused && paused.has(i)), progress: t.files[i].progress, done: !!(t.files[i].done || t.files[i].progress >= 1), file: path.join(this.dir, t.files[i].path), name: t.files[i].name };
      return { ...this.describe(t), name: f ? f.name : t.name, progress: f ? f.progress : t.progress,
        down: t.downloadSpeed, peers: t.numPeers, selected: index, active: files };
    });
  }

  // Oprește torrentul (descărcare și trimitere). deleteFiles: șterge și ce s-a descărcat.
  async remove(infoHash, { deleteFiles = false } = {}) {
    const client = await this.client();
    const t = await client.get(infoHash);
    if (!t) return;
    const dir = t.path && t.name ? path.join(t.path, t.name) : null;
    const single = t.files.length === 1 ? path.join(this.dir, t.files[0].path) : null;
    this.selected.delete(infoHash);
    this.downloads.delete(infoHash);
    this.readAt.delete(infoHash);
    this.readers.delete(infoHash);
    this.yielded.delete(infoHash);
    await new Promise((resolve) => client.remove(t, { destroyStore: false }, () => resolve()));
    if (deleteFiles) {
      const target = single || dir;
      // ștergem doar în folderul de torrente al aplicației
      if (target && path.resolve(target).startsWith(path.resolve(this.dir) + path.sep)) {
        await fs.promises.rm(target, { recursive: true, force: true }).catch((e) => this.log(e.message));
      }
    }
  }

  // VPN-ul s-a oprit: tot traficul stă (conexiuni, trackere, DHT), fără să piardă ce s-a descărcat.
  // Nimic nu are voie să plece acum, nici măcar anunțul „stopped” la trackere: ar ieși pe conexiunea fără VPN.
  // Torrentele rămân deschise (cu selecțiile și citirile lor), ca la reluare totul să continue de unde era.
  async pauseAll() {
    this.offline = true;
    if (!this.clientPromise) return;
    const client = await this.client();
    this._silence(client);
  }

  _silence(client) {
    // DHT-ul: pachetele nu mai pleacă (cererile lui expiră singure), socketul rămâne pentru reluare
    const dht = client.dht && client.dht._rpc && client.dht._rpc.socket && client.dht._rpc.socket.socket;
    if (dht && !this.quietSockets.has(dht)) {
      this.quietSockets.add(dht);
      const send = dht.send;
      dht.send = (...args) => {
        if (!this.offline) return send.apply(dht, args);
        const cb = args.find((a) => typeof a === 'function');
        if (cb) process.nextTick(cb, null);
      };
    }
    for (const t of client.torrents) {
      t.pause();
      t.wires.slice().forEach((w) => w.destroy());
      // trackerele se închid fără anunț (destroy, nu stop); la reluare se fac altele
      const d = t.discovery;
      if (d && d.tracker) {
        const tracker = d.tracker;
        d.tracker = null;
        tracker.destroy();
        this.silenced.add(d);
      }
    }
  }

  async resumeAll() {
    this.offline = false;
    if (!this.clientPromise) return;
    const client = await this.client();
    for (const t of client.torrents) {
      t.resume();
      const d = t.discovery;
      if (!d || d.destroyed) continue;
      // tracker nou (se anunță singur, „started”) și un anunț DHT acum, nu peste un sfert de oră
      if (this.silenced.has(d) && !d.tracker) d.tracker = d._createTracker();
      if (d.dht && typeof d._dhtAnnounce === 'function') d._dhtAnnounce();
    }
    this.silenced.clear();
  }

  async destroy() {
    if (!this.clientPromise) return;
    const client = await this.clientPromise.catch(() => null);
    // client() pornește de acum unul nou
    this.clientPromise = null;
    this.current = null;
    if (client && !client.destroyed) await new Promise((r) => client.destroy(() => r()));
  }
}

module.exports = { TorrentEngine, VIDEO, encryptionWithFallback, loadWebTorrent };
