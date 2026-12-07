// Controlul Chromecast-ului prin protocolul CASTV2, folosind Default Media Receiver.
const { Client, DefaultMediaReceiver } = require('castv2-client');
const EventEmitter = require('events');
const { tr } = require('./renderer/i18n');

const p = (fn) => new Promise((resolve, reject) => fn((err, res) => (err ? reject(err) : resolve(res))));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Cât încercăm să refacem legătura după o problemă de rețea (Wi-Fi căzut, router repornit), înainte
// să declarăm televizorul deconectat. Filmul rulează mai departe pe televizor între timp.
const RECONNECT_FOR = 60000;
// Cât așteptăm fiecare răspuns în timpul reconectării: un televizor care acceptă conexiunea dar tace
// nu trebuie să țină reconectarea (și comenzile care o așteaptă) la nesfârșit.
const STEP_TIMEOUT = 8000;
const within = (ms, promise) => {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(tr("Televizorul nu răspunde"))), ms); })])
    .finally(() => clearTimeout(timer));
};

class CastSession extends EventEmitter {
  // options.Client: doar pentru teste (un Chromecast simulat)
  constructor(device, { Client: ClientClass = Client, reconnectFor = RECONNECT_FOR, stepTimeout = STEP_TIMEOUT } = {}) {
    super();
    this.device = device;
    this.Client = ClientClass;
    this.reconnectFor = reconnectFor;
    this.stepTimeout = stepTimeout;
    this.client = null;
    this.player = null;
    this.closed = false;
    this.reconnecting = null;
  }

  async connect() {
    this.client = await this._open(10000);
    await this._launch();
  }

  // O conexiune nouă la Chromecast. Erorile ei contează doar cât e conexiunea curentă.
  async _open(timeout) {
    const client = new this.Client();
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(tr("Televizorul nu răspunde"))), timeout);
        client.once('error', (e) => { clearTimeout(timer); reject(e); });
        client.connect({ host: this.device.address, port: this.device.port }, () => { clearTimeout(timer); resolve(); });
      });
    } catch (e) {
      try { client.close(); } catch (_) {}
      throw e;
    }
    client.on('error', (err) => { if (this.client === client) this._lost(err); });
    client.on('close', () => { if (this.client === client) this._lost(new Error(tr("Conexiunea cu televizorul s-a închis"))); });
    client.on('status', (status) => { if (this.client === client) this.emit('volume', status?.volume); });
    return client;
  }

  // Legătura cu televizorul s-a rupt (rețea, semnalul „ești acolo?” fără răspuns 15 s). Dacă rula un
  // film, nu renunțăm: refacem conexiunea și ne alăturăm aplicației care rulează deja, fără să reîncărcăm
  // filmul. Închiderea aplicației de pe televizor (Back, Home) e altceva: vine ca „close” pe player.
  _lost(err) {
    if (this.closed || this.reconnecting) return;
    const old = this.client;
    this.client = null;
    try { old && old.close(); } catch (_) {}
    if (!this.player) { this._fail(err); return; }
    this.emit('reconnecting', err);
    this.reconnecting = this._reconnect(err).finally(() => { this.reconnecting = null; });
  }

  async _reconnect(err) {
    const deadline = Date.now() + this.reconnectFor;
    let delay = 1000;
    while (!this.closed && Date.now() < deadline) {
      await sleep(delay);
      delay = Math.min(delay * 2, 8000);
      if (this.closed) return;
      let client = null;
      try {
        client = await this._open(this.stepTimeout);
        const apps = await within(this.stepTimeout, p((cb) => client.getSessions(cb)));
        const app = (apps || []).find((a) => a.appId === DefaultMediaReceiver.APP_ID);
        if (!app) {
          // televizorul răspunde, dar aplicația de redare nu mai e pornită: filmul s-a oprit
          try { client.close(); } catch (_) {}
          this._fail(new Error(tr("Aplicația de pe televizor s-a închis")));
          return;
        }
        const player = await within(this.stepTimeout, p((cb) => client.join(app, DefaultMediaReceiver, cb)));
        await within(this.stepTimeout, p((cb) => player.getStatus(cb))); // reface sesiunea media: pauza, derularea merg din nou
        if (this.closed) { try { client.close(); } catch (_) {} return; }
        this.client = client;
        this._attach(player);
        this.emit('reconnected');
        return;
      } catch (_) {
        if (client && this.client !== client) { try { client.close(); } catch (_) {} }
      }
    }
    if (!this.closed) this._fail(err);
  }

  // Comenzile date cât ne reconectăm așteaptă reconectarea (sau eșuează dacă nu reușește).
  async _ready() {
    if (this.reconnecting) await this.reconnecting;
    if (this.closed || !this.client) throw new Error(tr("Conexiunea cu televizorul s-a închis"));
  }

  async _launch() {
    // Televizoarele Google TV refuză uneori prima lansare (CANCELLED) cât își trezesc serviciul Cast.
    let player;
    for (let attempt = 1; ; attempt++) {
      try {
        player = await p((cb) => this.client.launch(DefaultMediaReceiver, cb));
        break;
      } catch (e) {
        if (attempt >= 4 || !/CANCELLED|TIMEOUT|SYSTEM_ERROR/i.test(e.message)) throw e;
        await new Promise((r) => setTimeout(r, 1500 * attempt));
      }
    }
    this._attach(player);
  }

  _attach(player) {
    player.on('status', (s) => { if (this.player === player) this.emit('status', s); });
    player.on('close', () => {
      if (this.player === player) this._fail(new Error(tr("Aplicația de pe televizor s-a închis")));
    });
    this.player = player;
  }

  // Închide aplicația de redare de pe televizor și o pornește din nou, cu un player curat.
  // La trecerea din stereo pe Dolby, televizorul poate rămâne cu ieșirea audio pe vechiul format.
  async relaunch() {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    for (let attempt = 1; ; attempt++) {
      const old = this.player;
      this.player = null;
      if (old) await p((cb) => this.client.stop(old, cb)).catch(() => {});
      // așteptăm ca televizorul să confirme că aplicația veche s-a oprit (altfel lansarea nouă
      // poate nimeri aplicația care tocmai se închide și se închide și ea)
      for (let i = 0; i < 16; i++) {
        const apps = await p((cb) => this.client.getSessions(cb)).catch(() => null);
        if (apps && !apps.some((a) => a.appId === DefaultMediaReceiver.APP_ID)) break;
        await sleep(500);
      }
      await sleep(700);
      await this._launch();
      // noua aplicație trebuie să rămână deschisă
      const player = this.player;
      let closed = false;
      const onClose = () => { closed = true; };
      player.once('close', onClose);
      await sleep(1200);
      player.off('close', onClose);
      if (!closed && this.player === player) return;
      if (attempt >= 3) throw new Error(tr("Aplicația de pe televizor s-a închis"));
    }
  }

  _fail(err) {
    if (this.closed) return;
    this.closed = true;
    this.emit('closed', err);
  }

  async load(media, opts) {
    await this._ready();
    let timer;
    try {
      const status = await Promise.race([
        p((cb) => this.player.load(media, opts, cb)),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            this.close();
            reject(new Error(tr("Televizorul nu a confirmat încărcarea fluxului.")));
          }, 20000);
        }),
      ]);
      if (status) this.player.media.currentSession = status;
      return status;
    } finally {
      clearTimeout(timer);
    }
  }

  status() {
    // cât ne reconectăm, întrebările periodice de stare eșuează pe loc (nu așteaptă)
    if (this.reconnecting || !this.client) return Promise.reject(new Error(tr("Reconectez televizorul")));
    return p((cb) => this.player.getStatus(cb));
  }

  // fără răspuns în 8 s: playerul de pe televizor nu mai există
  async play() {
    await this._ready();
    let timer;
    return Promise.race([
      p((cb) => this.player.play(cb)),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(tr("Televizorul nu răspunde"))), 8000); }),
    ]).finally(() => clearTimeout(timer));
  }
  async pause() { await this._ready(); return p((cb) => this.player.pause(cb)); }
  async seek(t) { await this._ready(); return p((cb) => this.player.seek(t, cb)); }

  async setTracks(activeTrackIds, textTrackStyle) {
    await this._ready();
    const data = { type: 'EDIT_TRACKS_INFO', activeTrackIds };
    if (textTrackStyle) data.textTrackStyle = textTrackStyle;
    return p((cb) => this.player.media.sessionRequest(data, cb));
  }

  async setVolume(level) {
    await this._ready();
    return p((cb) => this.client.setVolume({ level: Math.max(0, Math.min(1, level)) }, cb));
  }

  async setMuted(muted) {
    await this._ready();
    return p((cb) => this.client.setVolume({ muted }, cb));
  }

  getVolume() {
    if (this.reconnecting || !this.client) return Promise.reject(new Error(tr("Reconectez televizorul")));
    return p((cb) => this.client.getVolume(cb));
  }

  async stop() {
    this.closed = true;
    try {
      if (this.player && this.client) await p((cb) => this.client.stop(this.player, cb));
    } catch (_) { /* televizorul poate fi deja oprit */ }
    this.close();
  }

  close() {
    this.closed = true;
    try { this.client && this.client.close(); } catch (_) {}
  }
}

module.exports = { CastSession };
