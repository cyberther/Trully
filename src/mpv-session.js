// „Acest calculator · sunet direct”: redare cu mpv, pe tot ecranul, cu sunetul trimis neschimbat
// (TrueHD, DTS-HD MA, Dolby Digital Plus, DTS) spre receiverul legat pe HDMI, cum face Kodi.
// Are aceleași comenzi ca o sesiune Cast; mpv e controlat prin canalul lui JSON (named pipe).
const EventEmitter = require('events');
const net = require('net');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');

// mpv nu vine cu installerul: îl descarcă Trully la prima folosire, în folderul lui de date (setMpvDir).
// Instalările vechi îl au în resources/mpv; copia de dezvoltare, în vendor/mpv.
let mpvDir = null;
function setMpvDir(dir) { mpvDir = dir; }
function mpvBinary() {
  const dirs = [mpvDir, process.resourcesPath && path.join(process.resourcesPath, 'mpv'), path.join(__dirname, '..', 'vendor', 'mpv')];
  for (const dir of dirs.filter(Boolean)) {
    const p = path.join(dir, 'mpv.exe');
    if (fs.existsSync(p)) return p;
  }
  return null;
}

// Ieșirile audio pe care le vede mpv (WASAPI): [{ name: 'wasapi/{...}', description }]
function audioDevices() {
  const bin = mpvBinary();
  if (!bin) return Promise.resolve([]);
  return new Promise((resolve) => {
    execFile(bin.replace(/mpv\.exe$/i, 'mpv.com'), ['--no-config', '--audio-device=help'], { windowsHide: true, timeout: 10000 }, (_err, stdout) => {
      const out = [];
      for (const line of String(stdout || '').split(/\r?\n/)) {
        const m = line.match(/^\s*'([^']+)'\s+\((.*)\)\s*$/);
        if (m && m[1].startsWith('wasapi/')) out.push({ name: m[1], description: m[2] });
      }
      resolve(out);
    });
  });
}

class MpvSession extends EventEmitter {
  // opts: { audioDevice, geometry, log }
  constructor(opts = {}) {
    super();
    this.opts = opts;
    this.log = opts.log || (() => {});
    this.closed = false;
    this.proc = null;
    this.sock = null;
    this.reqId = 0;
    this.waiting = new Map();
    this.buf = '';
    this.props = { 'time-pos': 0, duration: null, pause: false, 'paused-for-cache': false, 'idle-active': true, volume: 100, mute: false, seeking: false };
    this.idleReason = null;
    this.loadWait = null;
    this.media = null;
    this.activeTrackIds = [];
    this.addedSub = null;
  }

  async connect() {
    const bin = mpvBinary();
    if (!bin) throw new Error('mpv lipsește');
    this.pipe = '\\\\.\\pipe\\trully-mpv-' + crypto.randomBytes(8).toString('hex');
    const args = [
      '--no-config', '--idle=yes', '--force-window=yes', '--fullscreen', '--no-terminal',
      '--input-ipc-server=' + this.pipe, '--title=Trully', '--keep-open=no', '--osc=yes',
      '--hwdec=auto-safe', '--vo=gpu-next', '--target-colorspace-hint=yes',
      // sunetul neschimbat spre receiver: WASAPI exclusiv + passthrough pentru toate formatele Dolby/DTS
      '--ao=wasapi', '--audio-exclusive=yes', '--audio-spdif=ac3,eac3,dts,dts-hd,truehd',
      '--cache=yes', '--demuxer-max-bytes=512MiB', '--cursor-autohide=1000', '--save-position-on-quit=no',
      '--sub-font-size=46', '--sub-border-size=2.5',
    ];
    if (this.opts.audioDevice) args.push('--audio-device=' + this.opts.audioDevice);
    if (this.opts.geometry) args.push('--geometry=' + this.opts.geometry);
    if (this.opts.extraArgs) args.push(...this.opts.extraArgs); // doar pentru teste
    this.proc = spawn(bin, args, { windowsHide: false, stdio: 'ignore' });
    this.proc.on('exit', () => this._fail(null));
    this.proc.on('error', (e) => this._fail(e));
    // canalul de comenzi apare după ce mpv pornește
    for (let i = 0; i < 100 && !this.sock; i++) {
      await new Promise((r) => setTimeout(r, 100));
      if (this.closed) throw new Error('mpv s-a oprit la pornire');
      this.sock = await new Promise((resolve) => {
        const s = net.connect(this.pipe);
        s.once('connect', () => resolve(s));
        s.once('error', () => resolve(null));
      });
    }
    if (!this.sock) throw new Error('mpv nu răspunde');
    this.sock.setEncoding('utf8');
    this.sock.on('data', (d) => this._data(d));
    this.sock.on('close', () => this._fail(null));
    let n = 1;
    for (const p of Object.keys(this.props)) this._send({ command: ['observe_property', n++, p] });
  }

  _send(msg) {
    if (!this.sock || this.sock.destroyed) return Promise.reject(new Error('mpv închis'));
    const id = ++this.reqId;
    msg.request_id = id;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.sock.write(JSON.stringify(msg) + '\n');
      setTimeout(() => { if (this.waiting.delete(id)) reject(new Error('mpv nu a răspuns')); }, 10000);
    });
  }

  cmd(...command) { return this._send({ command }); }
  set(name, value) { return this.cmd('set_property', name, value); }

  _data(d) {
    this.buf += d;
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i);
      this.buf = this.buf.slice(i + 1);
      if (!line.trim()) continue;
      let m;
      try { m = JSON.parse(line); } catch (_) { continue; }
      if (m.request_id && this.waiting.has(m.request_id)) {
        const w = this.waiting.get(m.request_id);
        this.waiting.delete(m.request_id);
        if (m.error && m.error !== 'success') w.reject(new Error('mpv: ' + m.error)); else w.resolve(m.data);
      } else if (m.event) this._event(m);
    }
  }

  _event(m) {
    if (m.event === 'property-change') {
      const before = this.props.volume + '|' + this.props.mute;
      this.props[m.name] = m.data;
      if (m.name === 'volume' || m.name === 'mute') {
        if (before !== this.props.volume + '|' + this.props.mute) this.emit('volume', this._volume());
      }
      if (['pause', 'paused-for-cache', 'idle-active', 'seeking'].includes(m.name)) this._emitStatus();
    } else if (m.event === 'file-loaded') {
      this.idleReason = null;
      if (this.loadWait) { const w = this.loadWait; this.loadWait = null; clearTimeout(w.timer); w.resolve(); }
    } else if (m.event === 'end-file') {
      // reason: eof | stop | quit | error | redirect
      if (this.loadWait && m.reason === 'error') {
        const w = this.loadWait; this.loadWait = null; clearTimeout(w.timer);
        w.reject(new Error('mpv nu a putut deschide fișierul' + (m.file_error ? ': ' + m.file_error : '')));
        return;
      }
      if (m.reason === 'eof') this.idleReason = 'FINISHED';
      else if (m.reason === 'error') this.idleReason = 'ERROR';
      else if (m.reason === 'stop' || m.reason === 'quit') this.idleReason = 'INTERRUPTED';
      if (m.reason === 'eof' || m.reason === 'error') {
        this.props['idle-active'] = true;
        this._emitStatus();
      }
    }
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
    this.media = media;
    this.addedSub = null;
    this.activeTrackIds = [];
    const n = media.native || {};
    const options = {
      start: String(Math.max(0, opts.currentTime || 0)),
      pause: opts.autoplay === false ? 'yes' : 'no',
      aid: n.aid ? String(n.aid) : 'auto',
      sid: n.sid ? String(n.sid) : 'no',
      'audio-delay': String(n.audioDelay || 0),
    };
    let wait = null;
    const loaded = new Promise((resolve, reject) => {
      const timer = setTimeout(() => { if (this.loadWait === wait) this.loadWait = null; reject(new Error('mpv nu a pornit filmul')); }, 60000);
      wait = { resolve, reject, timer };
      this.loadWait = wait;
    });
    loaded.catch(() => {}); // respinsă fără nimeni care s-o aștepte, dacă loadfile eșuează
    this.idleReason = null;
    try {
      await this._send({ command: { name: 'loadfile', url: n.file || media.contentId, flags: 'replace', options } });
    } catch (e) {
      clearTimeout(wait.timer);
      if (this.loadWait === wait) this.loadWait = null;
      throw e;
    }
    await loaded;
    this.props['idle-active'] = false;
    this.props['time-pos'] = Number(options.start) || 0;
    this.props.duration = await this._send({ command: ['get_property', 'duration'] }).catch(() => this.props.duration);
    this.lastKey = null;
    if (opts.activeTrackIds && opts.activeTrackIds.length) await this.setTracks(opts.activeTrackIds, media.textTrackStyle).catch((e) => this.log('mpv: ' + e.message));
    else if (media.textTrackStyle) await this._style(media.textTrackStyle).catch(() => {});
    return this._status();
  }

  status() { return Promise.resolve(this._status()); }
  play() { return this.set('pause', false); }
  pause() { return this.set('pause', true); }
  seek(t) { return this.cmd('seek', Math.max(0, t), 'absolute'); }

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
      this.addedSub = await this._send({ command: ['get_property', 'sid'] }).catch(() => null);
    } else if (!(this.media && this.media.native && this.media.native.sid)) {
      await this.set('sid', 'no').catch(() => {});
    }
    await this._style(style);
  }

  // Volumul mpv schimbă doar sunetul PCM; cel trimis neschimbat (Dolby/DTS) îl reglează receiverul.
  async setVolume(level) { const v = Math.round(Math.max(0, Math.min(1, level)) * 100); await this.set('volume', v); this.props.volume = v; return this._volume(); }
  async setMuted(muted) { await this.set('mute', !!muted); this.props.mute = !!muted; return this._volume(); }
  getVolume() { return Promise.resolve(this._volume()); }
  relaunch() { return Promise.resolve(); }

  async stop() {
    await this.cmd('stop').catch(() => {});
    this.close();
  }

  _fail(err) {
    if (this.closed) return;
    this.closed = true;
    for (const w of this.waiting.values()) w.reject(new Error('mpv închis'));
    this.waiting.clear();
    if (this.loadWait) { clearTimeout(this.loadWait.timer); this.loadWait.reject(new Error('mpv s-a închis')); this.loadWait = null; }
    try { this.sock && this.sock.destroy(); } catch (_) {}
    try { if (this.proc && this.proc.exitCode == null) this.proc.kill(); } catch (_) {}
    this.emit('closed', err);
  }

  close() {
    if (this.closed) return;
    this.cmd('quit').catch(() => {});
    setTimeout(() => this._fail(null), 1500);
  }
}

// Descarcă mpv (versiunea fixă din mpv-release.js), verifică SHA-256 și îl pune în mpvDir.
// onProgress(fracție 0..1). Doar după ce utilizatorul a acceptat descărcarea.
// idleTimeout: dacă nu mai vine nimic atâtea ms, descărcarea se oprește cu o eroare (se poate încerca din nou),
// în loc să rămână agățată la nesfârșit pe o rețea înghețată.
async function installMpv(onProgress = () => {}, { idleTimeout = 30000 } = {}) {
  const rel = require('./mpv-release');
  if (!mpvDir) throw new Error('mpvDir lipsește');
  const os = require('os');
  const crypto = require('crypto');
  const { execFile } = require('child_process');
  const ctrl = new AbortController();
  let idle = null;
  const stall = () => {
    clearTimeout(idle);
    idle = setTimeout(() => ctrl.abort(new Error('descărcarea s-a oprit (nu mai vine nimic din rețea)')), idleTimeout);
  };
  const chunks = [];
  let got = 0;
  stall();
  try {
    const res = await fetch(rel.URL, { signal: ctrl.signal });
    if (!res.ok || !res.body) throw new Error('HTTP ' + res.status);
    const total = Number(res.headers.get('content-length')) || rel.SIZE;
    for await (const c of res.body) {
      stall();
      chunks.push(c);
      got += c.length;
      onProgress(Math.min(0.95, got / total));
    }
  } catch (e) {
    throw ctrl.signal.aborted ? ctrl.signal.reason : e;
  } finally {
    clearTimeout(idle);
  }
  const buf = Buffer.concat(chunks);
  const sum = crypto.createHash('sha256').update(buf).digest('hex');
  if (sum !== rel.SHA256) throw new Error('amprenta SHA-256 nu se potrivește; arhiva nu e folosită');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'trully-mpv-'));
  try {
    const archive = path.join(work, 'mpv.7z');
    fs.writeFileSync(archive, buf);
    const x = path.join(work, 'x');
    const sevenZip = require('7zip-bin').path7za.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
    await new Promise((resolve, reject) => execFile(sevenZip, ['x', '-y', '-o' + x, archive], { windowsHide: true }, (e) => (e ? reject(e) : resolve())));
    const tmp = mpvDir + '.new';
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp, { recursive: true });
    for (const name of fs.readdirSync(x)) if (rel.KEEP.test(name)) fs.copyFileSync(path.join(x, name), path.join(tmp, name));
    if (!fs.existsSync(path.join(tmp, 'mpv.exe'))) throw new Error('mpv.exe lipsește din arhivă');
    fs.writeFileSync(path.join(tmp, 'LICENSE.txt'), rel.LICENSE);
    fs.writeFileSync(path.join(tmp, 'VERSION'), rel.VERSION + '\n');
    fs.rmSync(mpvDir, { recursive: true, force: true });
    fs.renameSync(tmp, mpvDir);
    onProgress(1);
    return path.join(mpvDir, 'mpv.exe');
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

module.exports = { MpvSession, mpvBinary, audioDevices, setMpvDir, installMpv };
