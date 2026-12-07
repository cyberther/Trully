// „Acest calculator” pe Windows: filmul redat de libmpv chiar în fereastra Trully, așa cum e în fișier, fără conversie
// (imagine HDR/SDR, orice codec, subtitrări text și imagine desenate de mpv), cu sunetul decodat sau trimis
// neschimbat (Dolby, DTS) spre receiver. libmpv desenează fiecare cadru într-o textură D3D11 partajată
// (native/electron-libmpv), iar Trully o trimite paginii (sharedTexture din Electron), care o afișează în player.
// Are aceleași comenzi ca o sesiune Cast (load, play, pause, seek, setTracks, volum).
const EventEmitter = require('events');
const path = require('path');
const fs = require('fs');

// ---------- Motorul: un singur player libmpv pentru toată aplicația ----------

let engine = null; // { Mpv, dll } sau { error }
// Unde sunt modulul nativ și libmpv-2.dll: în installer lângă app.asar (app.asar.unpacked) și în resources/libmpv;
// în dezvoltare, în native/electron-libmpv/build și vendor/libmpv.
function libmpvFiles() {
  const root = path.join(__dirname, '..');
  // index.js stă în app.asar, iar .node lângă el, în app.asar.unpacked (Electron îl găsește singur acolo)
  const addon = path.join(root, 'native', 'electron-libmpv');
  const node = path.join('native', 'electron-libmpv', 'build', 'Release', 'electron-libmpv.node');
  const built = [root.replace(/app\.asar$/, 'app.asar.unpacked'), root].some((r) => fs.existsSync(path.join(r, node)));
  const dll = [process.resourcesPath && path.join(process.resourcesPath, 'libmpv', 'libmpv-2.dll'), path.join(root, 'vendor', 'libmpv', 'libmpv-2.dll')]
    .filter(Boolean).find((f) => fs.existsSync(f));
  return { addon: built ? addon : null, dll };
}
// Se poate reda cu libmpv pe acest calculator? Doar Windows; modulul și libmpv trebuie să existe.
function libmpvAvailable() {
  if (process.platform !== 'win32') return false;
  if (!engine) {
    const { addon, dll } = libmpvFiles();
    if (!addon || !dll) engine = { error: !addon ? 'modulul electron-libmpv lipsește' : 'libmpv-2.dll lipsește' };
    else {
      try { engine = { Mpv: require(addon), dll }; } catch (e) { engine = { error: e.message }; }
    }
  }
  return !engine.error;
}
function libmpvError() { libmpvAvailable(); return engine && engine.error; }

// Playerul și drumul cadrelor spre fereastră; creat la prima redare, păstrat cât rulează Trully.
class Engine {
  constructor({ getTarget, log }) {
    this.getTarget = getTarget; // () => webContents-ul ferestrei Trully (sau null)
    this.log = log;
    this.hdr = false;
    this.inFlight = 0;
    this.listener = null; // sesiunea care primește evenimentele mpv
    this.size = { w: 1280, h: 720 };
    this.player = new engine.Mpv({
      libmpvPath: engine.dll, width: this.size.w, height: this.size.h,
      onEvent: (e) => { if (e && this.listener) this.listener(e); },
      onFrame: (f) => this.frame(f),
    });
    const init = this.player.initialize({ width: this.size.w, height: this.size.h, hdr: true, preferGpu: true });
    if (!init || !init.ok) throw new Error('libmpv nu a pornit: ' + ((init && init.error) || 'necunoscut'));
    this.backend = init.backend;
    this.hdrPossible = !!init.hdrSupported;
    this.log(`libmpv: ${init.backend}${init.sharedTexture ? '' : ' (fără textură partajată)'}${init.hdrSupported ? ', HDR posibil' : ''}`);
    const set = (k, v) => this.player.property(k, String(v));
    set('hwdec', 'auto-safe');
    set('keep-open', 'yes'); // la final rămâne ultimul cadru; Trully anunță sfârșitul (eof-reached)
    set('idle', 'yes');
    set('cache', 'yes');
    set('demuxer-max-bytes', '512MiB');
    set('demuxer-max-back-bytes', '128MiB');
    set('target-prim', 'bt.709');
    set('target-trc', 'srgb');
    set('sub-font-size', 46);
    set('sub-border-size', 2.5);
    set('input-default-bindings', 'no');
    set('osc', 'no');
    set('screenshot-directory', '');
  }

  // Ecranul ferestrei are HDR pornit: imaginea pleacă liniară, cu luminile peste alb (scRGB); altfel mpv face
  // conversia HDR → SDR (tone mapping), ca VLC.
  setHdr(on) {
    on = !!on && this.hdrPossible;
    if (on === this.hdr) return;
    this.hdr = on;
    this.player.property('target-trc', on ? 'linear' : 'srgb');
    this.player.property('target-peak', on ? '1000' : 'auto');
    this.player.resize(this.size.w, this.size.h, on);
    this.log(on ? 'libmpv: ecran HDR, imaginea merge HDR' : 'libmpv: ecran SDR, mpv convertește HDR → SDR');
  }

  resize(w, h) {
    if (!(w > 16 && h > 16)) return;
    this.size = { w: Math.round(w), h: Math.round(h) };
    this.player.resize(this.size.w, this.size.h, this.hdr);
  }

  // Cadrul desenat de libmpv: importat aici și trimis paginii; libmpv îl primește înapoi când nu-l mai folosește nimeni.
  frame(f) {
    const release = () => { try { this.player.releaseFrame(f.slotId, f.generation); } catch (_) {} };
    const target = this.getTarget();
    if (!target || target.isDestroyed() || !f.handle || this.inFlight >= 2) { release(); return; }
    const { sharedTexture } = require('electron');
    let imported;
    try {
      imported = sharedTexture.importSharedTexture({
        textureInfo: {
          pixelFormat: f.pixelFormat,
          codedSize: { width: f.width, height: f.height },
          colorSpace: { primaries: 'bt709', transfer: this.hdr ? 'linear' : 'srgb', matrix: 'rgb', range: 'full' },
          handle: f.handle,
        },
        allReferencesReleased: () => { this.inFlight--; release(); },
      });
    } catch (e) {
      release();
      if (!this.importFailed) { this.importFailed = true; this.log('libmpv: cadrul nu a putut fi importat: ' + e.message); }
      return;
    }
    this.inFlight++;
    sharedTexture.sendSharedTexture({ frame: target.mainFrame, importedSharedTexture: imported }, { hdr: this.hdr })
      .catch(() => {})
      .finally(() => imported.release());
  }

  // Ieșirile audio văzute de libmpv (WASAPI): [{ name: 'wasapi/{...}', description }]
  audioDevices() {
    const list = this.player.getRawProperty('audio-device-list', 'node');
    return (Array.isArray(list) ? list : []).filter((d) => String(d.name).startsWith('wasapi/'));
  }
}
let theEngine = null;
function getEngine(opts) {
  if (!libmpvAvailable()) throw new Error(libmpvError());
  if (!theEngine) theEngine = new Engine(opts);
  return theEngine;
}
function currentEngine() { return theEngine; }

// ---------- Sesiunea: comenzile ca la Cast ----------

const OBSERVE = { 'time-pos': 'double', duration: 'double', pause: 'flag', 'paused-for-cache': 'flag', 'idle-active': 'flag',
  'eof-reached': 'flag', volume: 'double', mute: 'flag', seeking: 'flag', 'current-ao': 'string', 'audio-params/format': 'string' };

class LibmpvSession extends EventEmitter {
  // opts: { getTarget, log, audioDevice, passthrough, getPosition, onShow }
  constructor(opts = {}) {
    super();
    this.opts = opts;
    this.log = opts.log || (() => {});
    this.closed = false;
    this.props = { 'time-pos': 0, duration: null, pause: false, 'paused-for-cache': false, 'idle-active': true, 'eof-reached': false,
      volume: 100, mute: false, seeking: false, 'current-ao': null };
    this.idleReason = null;
    this.loadWait = null;
    this.media = null;
    this.activeTrackIds = [];
    this.addedSub = null;
  }

  async connect() {
    this.engine = getEngine({ getTarget: this.opts.getTarget, log: this.log });
    this.player = this.engine.player;
    this.listen = (e) => this._event(e);
    this.engine.listener = this.listen;
    this.player.unobserveAll();
    for (const [name, fmt] of Object.entries(OBSERVE)) this.player.observeProperty(name, fmt);
    this._audio();
  }

  // ieșirea audio și sunetul direct (setările „Acest calculator”)
  _audio() {
    const p = this.player;
    p.property('audio-device', this.opts.audioDevice || 'auto');
    const direct = !!this.opts.passthrough;
    p.property('audio-exclusive', direct ? 'yes' : 'no');
    p.property('audio-spdif', direct ? 'ac3,eac3,dts,dts-hd,truehd' : '');
    this.passthrough = direct;
  }

  cmd(...c) {
    if (this.closed) return Promise.reject(new Error('libmpv închis'));
    const r = this.player.command(...c.map(String));
    return r < 0 ? Promise.reject(new Error('libmpv: comanda ' + c[0] + ' a eșuat (' + r + ')')) : Promise.resolve();
  }
  set(name, value) {
    if (this.closed) return Promise.reject(new Error('libmpv închis'));
    const r = this.player.property(name, typeof value === 'boolean' ? (value ? 'yes' : 'no') : String(value));
    return r < 0 ? Promise.reject(new Error(`libmpv: ${name} (${r})`)) : Promise.resolve();
  }
  get(name, fmt = 'string') { return this.closed ? null : this.player.getRawProperty(name, fmt); }

  _event(e) {
    if (this.closed) return;
    if (e.type === 'property-change') {
      const before = this.props.volume + '|' + this.props.mute;
      this.props[e.name] = e.value;
      if (e.name === 'volume' || e.name === 'mute') {
        if (before !== this.props.volume + '|' + this.props.mute) this.emit('volume', this._volume());
      }
      if (e.name === 'eof-reached' && e.value) { this.idleReason = 'FINISHED'; this.props['idle-active'] = true; }
      if (['pause', 'paused-for-cache', 'idle-active', 'seeking', 'eof-reached'].includes(e.name)) this._emitStatus();
    } else if (e.type === 'file-loaded') {
      this.idleReason = null;
      this.props['eof-reached'] = false;
      if (this.loadWait) { const w = this.loadWait; this.loadWait = null; clearTimeout(w.timer); w.resolve(); }
      this._watchAudio();
    } else if (e.type === 'end-file') {
      // reason: eof | stop | quit | error | redirect
      if (this.loadWait && e.reason === 'error') {
        const w = this.loadWait; this.loadWait = null; clearTimeout(w.timer);
        w.reject(new Error('libmpv nu a putut deschide fișierul' + (e.error ? ': ' + e.error : '')));
        return;
      }
      if (e.reason === 'eof') this.idleReason = 'FINISHED';
      else if (e.reason === 'error') this.idleReason = 'ERROR';
      else if (e.reason === 'stop' || e.reason === 'quit') this.idleReason = 'INTERRUPTED';
      if (e.reason === 'eof' || e.reason === 'error') {
        this.props['idle-active'] = true;
        this._emitStatus();
      }
    }
  }

  // Sunetul direct pe o ieșire care nu-l acceptă (căști, boxe, HDMI-ul unui monitor): libmpv nu deschide nicio
  // ieșire și filmul stă pe loc. După 3 s fără ieșire audio, trecem pe sunetul decodat, pe aceeași ieșire.
  _watchAudio() {
    clearTimeout(this.audioTimer);
    if (!this.passthrough) return;
    this.audioTimer = setTimeout(() => {
      if (this.closed || !this.passthrough) return;
      const hasAudio = this.get('aid') !== 'no' && this.get('aid') !== null;
      if (!hasAudio || this.get('current-ao')) return;
      this.log('libmpv: ieșirea audio nu acceptă sunetul neschimbat; îl decodez');
      this.passthrough = false;
      this.player.property('audio-exclusive', 'no');
      this.player.property('audio-spdif', '');
      this.player.command('ao-reload');
      this.emit('passthrough-failed');
    }, 3000);
  }

  // doar când se schimbă starea (mpv anunță aceeași schimbare de mai multe ori)
  _emitStatus() {
    const st = this._status();
    const key = st.playerState + '|' + (st.idleReason || '');
    if (key === this.lastKey) return;
    this.lastKey = key;
    this.emit('status', st);
  }

  _volume() { return { level: Math.max(0, Math.min(1, (this.props.volume || 0) / 100)), muted: !!this.props.mute }; }

  _status() {
    const p = this.props;
    const playerState = p['idle-active'] ? 'IDLE' : (p['paused-for-cache'] || p.seeking) && !p.pause ? 'BUFFERING' : p.pause ? 'PAUSED' : 'PLAYING';
    return {
      playerState, currentTime: Number(p['time-pos']) || 0, idleReason: playerState === 'IDLE' ? this.idleReason : undefined,
      volume: this._volume(), activeTrackIds: this.activeTrackIds,
      media: p.duration ? { duration: p.duration } : undefined,
    };
  }

  // media: ca la Cast, plus media.native = { file, aid, sid, audioDelay }
  async load(media, opts = {}) {
    if (this.opts.onShow) this.opts.onShow(media);
    this.media = media;
    this.addedSub = null;
    this.activeTrackIds = [];
    const n = media.native || {};
    // opțiunile acestui fișier (ca la „loadfile … options”); valorile nu au virgule
    const options = [
      'start=' + Math.max(0, opts.currentTime || 0),
      'pause=' + (opts.autoplay === false ? 'yes' : 'no'),
      'aid=' + (n.aid ? n.aid : 'auto'),
      'sid=' + (n.sid ? n.sid : 'no'),
      'audio-delay=' + (n.audioDelay || 0),
    ].join(',');
    let wait = null;
    const loaded = new Promise((resolve, reject) => {
      const timer = setTimeout(() => { if (this.loadWait === wait) this.loadWait = null; reject(new Error('libmpv nu a pornit filmul')); }, 60000);
      wait = { resolve, reject, timer };
      this.loadWait = wait;
    });
    loaded.catch(() => {});
    this.idleReason = null;
    this.props['eof-reached'] = false;
    this._audio();
    try {
      await this.cmd('loadfile', n.file || media.contentId, 'replace', '-1', options);
    } catch (e) {
      clearTimeout(wait.timer);
      if (this.loadWait === wait) this.loadWait = null;
      throw e;
    }
    await loaded;
    // Pista audio (și subtitrarea imagine) se pun și după încărcare: la al doilea film pe același player, mpv
    // păstra pista de dinainte și ignora „aid” din loadfile (filmul mutat de pe televizor revenea în altă limbă).
    await this.set('aid', n.aid ? n.aid : 'auto').catch((e) => this.log('libmpv: pista audio: ' + e.message));
    if (n.sid) await this.set('sid', n.sid).catch(() => {});
    this.props['idle-active'] = false;
    this.props['time-pos'] = Math.max(0, opts.currentTime || 0);
    this.props.duration = Number(this.get('duration', 'double')) || this.props.duration;
    this.lastKey = null;
    if (opts.activeTrackIds && opts.activeTrackIds.length) await this.setTracks(opts.activeTrackIds, media.textTrackStyle).catch((e) => this.log('libmpv: ' + e.message));
    else if (media.textTrackStyle) await this._style(media.textTrackStyle).catch(() => {});
    return this._status();
  }

  status() { return Promise.resolve(this._status()); }
  play() {
    // reluat după final: de la început nu, ci de unde cere Trully (seek-ul vine separat)
    return this.set('pause', false);
  }
  pause() { return this.set('pause', true); }
  seek(t) { this.idleReason = null; return this.cmd('seek', Math.max(0, t), 'absolute'); }
  setRate(r) { return this.set('speed', r || 1); }

  async _style(style) {
    if (!style) return;
    await this.set('sub-scale', style.fontScale || 1).catch(() => {});
    if (style.foregroundColor) await this.set('sub-color', style.foregroundColor.slice(0, 7)).catch(() => {});
    const bg = style.backgroundColor && !/00$/.test(style.backgroundColor);
    await this.set('sub-border-style', bg ? 'background-box' : 'outline-and-shadow').catch(() => {});
    // mai sus față de marginea de jos (mpv numără pe o înălțime de 720)
    const pos = this.opts.getPosition ? this.opts.getPosition() : 0;
    await this.set('sub-margin-y', Math.round(22 + pos * 720)).catch(() => {});
  }

  // ids: pistele text (VTT de la serverul Trully), ca la Cast. O pistă imagine e aleasă prin media.native.sid.
  async setTracks(ids, style) {
    this.activeTrackIds = ids || [];
    if (this.addedSub != null) { await this.cmd('sub-remove', this.addedSub).catch(() => {}); this.addedSub = null; }
    const id = this.activeTrackIds[0];
    const track = id && this.media && (this.media.tracks || []).find((t) => t.trackId === id);
    if (track) {
      await this.cmd('sub-add', track.trackContentId, 'select', track.name || '');
      // sub-add e asincron: pista nouă apare după ce mpv o încarcă
      for (let i = 0; i < 40 && this.addedSub == null; i++) {
        await new Promise((r) => setTimeout(r, 50));
        const list = this.get('track-list', 'node');
        const sub = Array.isArray(list) && list.find((t) => t.type === 'sub' && t.external && t.selected);
        if (sub) this.addedSub = sub.id;
      }
    } else if (!(this.media && this.media.native && this.media.native.sid)) {
      await this.set('sid', 'no').catch(() => {});
    }
    await this._style(style);
  }

  // Volumul schimbă doar sunetul decodat; cel trimis neschimbat (Dolby/DTS) îl reglează receiverul.
  async setVolume(level) { const v = Math.round(Math.max(0, Math.min(1, level)) * 100); await this.set('volume', v); this.props.volume = v; return this._volume(); }
  async setMuted(muted) { await this.set('mute', !!muted); this.props.mute = !!muted; return this._volume(); }
  getVolume() { return Promise.resolve(this._volume()); }
  relaunch() { return Promise.resolve(); }

  async stop() {
    await this.cmd('stop').catch(() => {});
    this.close();
  }

  close() {
    if (this.closed) return;
    clearTimeout(this.audioTimer);
    try { this.player.command('stop'); } catch (_) {}
    // o sesiune nouă poate avea deja motorul: doar dacă e încă al acesteia
    if (this.engine && this.engine.listener === this.listen) this.engine.listener = null;
    this.closed = true;
    if (this.loadWait) { clearTimeout(this.loadWait.timer); this.loadWait.reject(new Error('libmpv oprit')); this.loadWait = null; }
    this.emit('closed', null);
  }
}

module.exports = { LibmpvSession, libmpvAvailable, libmpvError, currentEngine, getEngine };
