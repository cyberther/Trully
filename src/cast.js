// Controlul Chromecast-ului prin protocolul CASTV2, folosind Default Media Receiver.
const { Client, DefaultMediaReceiver } = require('castv2-client');
const EventEmitter = require('events');
const { tr } = require('./renderer/i18n');

const p = (fn) => new Promise((resolve, reject) => fn((err, res) => (err ? reject(err) : resolve(res))));

class CastSession extends EventEmitter {
  constructor(device) {
    super();
    this.device = device;
    this.client = null;
    this.player = null;
    this.closed = false;
  }

  async connect() {
    this.client = new Client();
    this.client.on('error', (err) => this._fail(err));
    this.client.on('close', () => this._fail(new Error(tr("Conexiunea cu televizorul s-a închis"))));
    this.client.on('status', (status) => this.emit('volume', status?.volume));
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(tr("Televizorul nu răspunde"))), 10000);
      this.client.connect({ host: this.device.address, port: this.device.port }, () => {
        clearTimeout(timer);
        resolve();
      });
      this.client.once('error', (e) => { clearTimeout(timer); reject(e); });
    });
    await this._launch();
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
    return p((cb) => this.player.getStatus(cb));
  }

  // fără răspuns în 8 s: playerul de pe televizor nu mai există
  play() {
    let timer;
    return Promise.race([
      p((cb) => this.player.play(cb)),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(tr("Televizorul nu răspunde"))), 8000); }),
    ]).finally(() => clearTimeout(timer));
  }
  pause() { return p((cb) => this.player.pause(cb)); }
  seek(t) { return p((cb) => this.player.seek(t, cb)); }

  setTracks(activeTrackIds, textTrackStyle) {
    const data = { type: 'EDIT_TRACKS_INFO', activeTrackIds };
    if (textTrackStyle) data.textTrackStyle = textTrackStyle;
    return p((cb) => this.player.media.sessionRequest(data, cb));
  }

  setVolume(level) {
    return p((cb) => this.client.setVolume({ level: Math.max(0, Math.min(1, level)) }, cb));
  }

  setMuted(muted) {
    return p((cb) => this.client.setVolume({ muted }, cb));
  }

  getVolume() {
    return p((cb) => this.client.getVolume(cb));
  }

  async stop() {
    this.closed = true;
    try {
      if (this.player) await p((cb) => this.client.stop(this.player, cb));
    } catch (_) { /* televizorul poate fi deja oprit */ }
    this.close();
  }

  close() {
    this.closed = true;
    try { this.client && this.client.close(); } catch (_) {}
  }
}

module.exports = { CastSession };
