// Filme din torrent, redate cât se descarcă (WebTorrent).
// Fișierul ales se scrie pe disc ca un film obișnuit; cât timp nu e complet, FFmpeg și televizorul
// îl citesc prin serverul Trully, iar fiecare citire cere cu prioritate bucățile de care are nevoie.
// WebRTC e scos intenționat (vezi stubs/webrtc-polyfill): folosim doar conexiuni BitTorrent obișnuite.
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const EventEmitter = require('events');

const VIDEO = /\.(mkv|mp4|m4v|avi|mov|webm|ts|m2ts|wmv|mpg|mpeg|ogv)$/i;

// Trackere publice deschise, adăugate la fiecare torrent (ca orice client BitTorrent): fără ele,
// sursele depind doar de DHT, care pe unele rețele pornește greu și nu găsește nimic.
const PUBLIC_TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'http://tracker.opentrackr.org:1337/announce',
  'udp://open.demonii.com:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://tracker.openbittorrent.com:6969/announce',
  'udp://explodie.org:6969/announce',
];

// Criptarea protocolului (MSE/PE, ca în qBittorrent): 0 oprită, 1 preferată, 2 obligatorie.
const ENCRYPTION = { off: 0, prefer: 1, require: 2 };

class TorrentEngine extends EventEmitter {
  // privacy: { encryption: 'prefer' | 'require' | 'off', stealth: bool }
  constructor({ dir, log, privacy }) {
    super();
    this.dir = dir;
    this.log = log || (() => {});
    this.clientPromise = null;
    this.selected = new Map(); // infoHash -> indexul fișierului pornit
    this.privacy = { encryption: 'prefer', stealth: true, ...privacy };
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
      await new Promise((r) => client.destroy(() => r()));
    } else this.pendingRestart = true;
  }

  client() {
    if (this.pendingRestart && this.clientPromise) {
      // setări schimbate cât rulau torrente: clientul nou pornește când nu mai e niciunul
      const old = this.clientPromise;
      old.then((c) => {
        if (c.torrents.length) return;
        this.pendingRestart = false;
        if (this.clientPromise === old) this.clientPromise = null;
        c.destroy();
      }).catch(() => {});
    }
    if (!this.clientPromise) {
      this.clientPromise = (async () => {
        const entry = pathToFileURL(require.resolve('webtorrent')).href;
        const { default: WebTorrent } = await import(entry);
        const stealth = !!this.privacy.stealth;
        const client = new WebTorrent({
          utp: false,
          // TRULLY_NO_WEBSEEDS (doar pentru teste): numai surse BitTorrent, fără descărcare HTTP
          webSeeds: !process.env.TRULLY_NO_WEBSEEDS,
          secure: ENCRYPTION[this.privacy.encryption] ?? 1,
          // nu cerem ruterului să deschidă porturi (UPnP / NAT-PMP)
          natUpnp: false,
          natPmp: false,
          // mod discret: fără numele și versiunea programului, fără anunțuri în rețeaua locală
          ...(stealth ? { peerId: require('crypto').randomBytes(20), userAgent: '', lsd: false } : {}),
        });
        client.on('error', (e) => this.log('torrent: ' + e.message));
        return client;
      })();
      this.clientPromise.catch(() => { this.clientPromise = null; });
    }
    return this.clientPromise;
  }

  // source: link magnet, adresă http(s) a unui .torrent sau cale spre un fișier .torrent
  async open(source, { timeoutMs = 60000 } = {}) {
    const client = await this.client();
    let input = String(source).trim();
    if (!/^magnet:/i.test(input) && !/^https?:/i.test(input)) input = await fs.promises.readFile(input);
    const existing = await Promise.resolve(client.get(input)).catch(() => null);
    const torrent = existing || client.add(input, { path: this.dir, deselect: true, announce: PUBLIC_TRACKERS });
    if (!torrent.ready) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { cleanup(); reject(new Error('timeout')); }, timeoutMs);
        const ok = () => { cleanup(); resolve(); };
        const fail = (e) => { cleanup(); reject(e); };
        const cleanup = () => { clearTimeout(timer); torrent.off('ready', ok); torrent.off('error', fail); };
        torrent.once('ready', ok);
        torrent.once('error', fail);
      }).catch((e) => {
        if (!existing) torrent.destroy();
        throw e;
      });
    }
    // nu descărcăm nimic până nu alege utilizatorul fișierul
    torrent.files.forEach((f) => f.deselect());
    return this.describe(torrent);
  }

  describe(torrent) {
    const files = torrent.files
      .map((f, index) => ({ index, name: f.name, path: f.path, length: f.length, video: VIDEO.test(f.name) }))
      .filter((f) => f.video)
      .sort((a, b) => b.length - a.length);
    return { infoHash: torrent.infoHash, name: torrent.name, length: torrent.length, files };
  }

  async torrent(infoHash) {
    const client = await this.client();
    const t = await Promise.resolve(client.get(infoHash));
    if (!t) throw new Error('torrent necunoscut');
    return t;
  }

  // Pornește descărcarea unui singur fișier, în ordine, și întoarce ce trebuie pentru redare.
  async select(infoHash, index) {
    const t = await this.torrent(infoHash);
    const file = t.files[index];
    if (!file) throw new Error('fișier necunoscut');
    t.files.forEach((f, i) => { if (i !== index) f.deselect(); });
    file.select();
    this.selected.set(infoHash, index);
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
      open: (start, end) => file.createReadStream({ start, end }),
    };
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

  async list() {
    if (!this.clientPromise) return [];
    const client = await this.client();
    // doar torrentele din care s-a pornit un film; progresul e al acelui film
    return client.torrents.filter((t) => t.ready && this.selected.has(t.infoHash)).map((t) => {
      const index = this.selected.get(t.infoHash);
      const f = t.files[index];
      return { ...this.describe(t), name: f ? f.name : t.name, progress: f ? f.progress : t.progress,
        down: t.downloadSpeed, peers: t.numPeers, selected: index };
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
    await new Promise((resolve) => client.remove(t, { destroyStore: false }, () => resolve()));
    if (deleteFiles) {
      const target = single || dir;
      // ștergem doar în folderul de torrente al aplicației
      if (target && path.resolve(target).startsWith(path.resolve(this.dir) + path.sep)) {
        await fs.promises.rm(target, { recursive: true, force: true }).catch((e) => this.log(e.message));
      }
    }
  }

  // Oprește tot traficul (conexiuni noi și cele deschise), fără să piardă ce s-a descărcat.
  async pauseAll() {
    if (!this.clientPromise) return;
    const client = await this.client();
    for (const t of client.torrents) {
      t.pause();
      t.wires.slice().forEach((w) => w.destroy());
      if (t.discovery && t.discovery.tracker) t.discovery.tracker.stop?.();
    }
  }

  async resumeAll() {
    if (!this.clientPromise) return;
    const client = await this.client();
    for (const t of client.torrents) {
      t.resume();
      if (t.discovery && t.discovery.tracker) t.discovery.tracker.start?.();
    }
  }

  async destroy() {
    if (!this.clientPromise) return;
    const client = await this.clientPromise.catch(() => null);
    if (client) await new Promise((r) => client.destroy(() => r()));
  }
}

module.exports = { TorrentEngine, VIDEO };
