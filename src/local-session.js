// „Acest calculator”: redare în fereastra Trully, cu aceleași comenzi ca o sesiune Cast.
// Playerul propriu-zis (un <video>, cu hls.js pentru conversia din mers) e în interfață;
// aici doar îi trimitem comenzi și ținem minte ce raportează.
const EventEmitter = require('events');

class LocalSession extends EventEmitter {
  constructor(send) {
    super();
    this.send = send;
    this.closed = false;
    this.seq = 0;
    this.pending = null;
    this.state = { playerState: 'IDLE', currentTime: 0 };
    this.volume = { level: 1, muted: false };
    this.activeTrackIds = [];
  }

  async connect() {}

  // de la interfață: { seq, playerState, currentTime, duration, idleReason, volume, loaded, error }
  report(st) {
    if (!st || st.seq !== this.seq) return; // raport de la un film încărcat înainte
    if (st.volume) {
      const changed = st.volume.level !== this.volume.level || st.volume.muted !== this.volume.muted;
      this.volume = st.volume;
      if (changed) this.emit('volume', this.volume);
    }
    if (this.pending && (st.loaded || st.error)) {
      const { resolve, reject, timer } = this.pending;
      this.pending = null;
      clearTimeout(timer);
      if (st.error) { reject(new Error(st.error)); return; }
      this._set(st);
      resolve(this._status());
      return;
    }
    if (st.playerState) {
      this._set(st);
      this.emit('status', this._status());
    }
  }

  _set(st) {
    this.state = {
      playerState: st.playerState || this.state.playerState,
      currentTime: Number.isFinite(st.currentTime) ? st.currentTime : this.state.currentTime,
      idleReason: st.idleReason,
      duration: st.duration,
    };
  }

  _status() {
    return {
      ...this.state, volume: this.volume, activeTrackIds: this.activeTrackIds,
      media: this.state.duration ? { duration: this.state.duration } : undefined,
    };
  }

  load(media, opts = {}) {
    const seq = ++this.seq;
    this.activeTrackIds = opts.activeTrackIds || [];
    if (this.pending) { clearTimeout(this.pending.timer); this.pending.reject(new Error('înlocuit')); }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending && this.pending.seq === seq) this.pending = null;
        reject(new Error('Playerul nu a pornit filmul.'));
      }, 60000);
      this.pending = { seq, resolve, reject, timer };
      this.send('local:load', { seq, media, opts });
    });
  }

  _cmd(cmd, value) { this.send('local:cmd', { seq: this.seq, cmd, value }); }
  status() { return Promise.resolve(this._status()); }
  play() { this._cmd('play'); return Promise.resolve(); }
  pause() { this._cmd('pause'); return Promise.resolve(); }
  seek(t) { this._cmd('seek', t); return Promise.resolve(); }
  setRate(rate) { this._cmd('rate', rate); } // doar aici: urmărirea unui televizor în redare simultană
  setTracks(ids, style) { this.activeTrackIds = ids; this._cmd('tracks', { ids, style }); return Promise.resolve(); }
  setVolume(level) { this.volume = { ...this.volume, level: Math.max(0, Math.min(1, level)) }; this._cmd('volume', this.volume); return Promise.resolve(this.volume); }
  setMuted(muted) { this.volume = { ...this.volume, muted }; this._cmd('volume', this.volume); return Promise.resolve(this.volume); }
  getVolume() { return Promise.resolve(this.volume); }
  relaunch() { return Promise.resolve(); }

  async stop() {
    this._cmd('stop');
    this.close();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this._cmd('stop');
  }
}

module.exports = { LocalSession };
