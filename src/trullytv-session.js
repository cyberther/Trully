// Aplicația Trully de pe televizor (Android TV / Google TV): un player complet, comandat prin HTTP.
// Are aceleași comenzi ca o sesiune Cast, ca restul aplicației să nu știe diferența.
const { tr } = require('./renderer/i18n');
const EventEmitter = require('events');

const TIMEOUT = 15000;

async function request(device, token, method, path, body, timeout = TIMEOUT) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(`http://${device.address}:${device.port}${path}`, {
      method, signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', ...(token ? { 'X-Trully-Token': token } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status });
    return data;
  } finally {
    clearTimeout(timer);
  }
}

class TrullyTvSession extends EventEmitter {
  // getStyle: () => { background, scale, position } din setările Trully
  constructor(device, token, getStyle = () => null) {
    super();
    this.getStyle = getStyle;
    this.device = device;
    this.token = token;
    this.closed = false;
    this.failures = 0;
    this.media = null;
    this.activeTrackIds = [];
    this.last = { playerState: 'IDLE', currentTime: 0 };
  }

  _req(method, path, body, timeout) { return request(this.device, this.token, method, path, body, timeout); }

  async connect() {
    const info = await this._req('GET', '/info');
    this.info = info;
    if (!info.paired) throw Object.assign(new Error('neasociat'), { code: 'UNPAIRED' });
  }

  _map(st) {
    if (!st) return null;
    this.last = {
      playerState: st.playerState, currentTime: st.currentTime || 0, idleReason: st.idleReason || undefined,
      volume: st.volume, activeTrackIds: this.activeTrackIds,
      media: st.duration ? { duration: st.duration } : undefined, audioFormat: st.audioFormat,
      request: st.request || undefined, // un buton apăsat pe telecomanda televizorului („Episodul următor”)
    };
    return this.last;
  }

  // media: ca la Cast, plus media.tvApp = { audioIndex, embeddedSubtitle }
  async load(media, opts = {}) {
    this.media = media;
    this.activeTrackIds = opts.activeTrackIds || [];
    const t = media.tvApp || {};
    this.embedded = t.embeddedSubtitle ?? null;
    const ext = this.activeTrackIds[0];
    const body = {
      url: media.contentId,
      title: media.metadata && media.metadata.title,
      start: opts.currentTime || 0,
      autoplay: opts.autoplay !== false,
      style: this.getStyle(),
      audioIndex: t.audioIndex ?? -1,
      heading: t.heading || '', subheading: t.subheading || '', // ce scrie sus pe ecranul televizorului
      externalSubs: (media.tracks || []).map((x) => ({ id: String(x.trackId), url: x.trackContentId, mime: 'text/vtt', label: x.name, lang: x.language || '' })),
      subtitle: ext ? { kind: 'external', id: String(ext) }
        : t.embeddedSubtitle != null ? { kind: 'embedded', index: t.embeddedSubtitle } : { kind: 'none' },
    };
    return this._map(await this._req('POST', '/load', body, 70000));
  }

  async status() {
    try {
      const st = await this._req('GET', '/status', null, 5000);
      this.failures = 0;
      this.failingSince = 0;
      return this._map(st);
    } catch (e) {
      // televizorul a ieșit din aplicație sau s-a oprit: cel puțin 4 întrebări fără răspuns și cel puțin
      // 20 s de tăcere (o pauză scurtă a Wi-Fi-ului nu rupe redarea; un răspuns la timp contează doar ca eroare)
      this.failingSince ||= Date.now();
      if (++this.failures >= 4 && Date.now() - this.failingSince >= 20000) {
        this._fail(new Error(tr("Aplicația Trully de pe televizor nu mai răspunde.")));
      }
      throw e;
    }
  }

  _cmd(action, value) { return this._req('POST', '/cmd', { action, value }).then((st) => this._map(st)); }
  play() { return this._cmd('play'); }
  pause() { return this._cmd('pause'); }
  seek(t) { return this._cmd('seek', t); }

  // ids gol păstrează subtitrarea din fișier aleasă acum (folosit și doar pentru a trimite aspectul din nou)
  async setTracks(ids) {
    this.activeTrackIds = ids || [];
    if (this.activeTrackIds[0]) this.embedded = null;
    const value = this.activeTrackIds[0] ? { kind: 'external', id: String(this.activeTrackIds[0]) }
      : this.embedded != null ? { kind: 'embedded', index: this.embedded } : { kind: 'none' };
    await this._cmd('style', this.getStyle());
    return this._cmd('subtitle', value);
  }

  // o subtitrare din fișier, citită de televizor (index = a câta pistă de subtitrare din film), sau null = niciuna
  async setEmbedded(index) {
    this.activeTrackIds = [];
    this.embedded = index ?? null;
    await this._cmd('style', this.getStyle());
    return this._cmd('subtitle', this.embedded != null ? { kind: 'embedded', index: this.embedded } : { kind: 'none' });
  }

  // butoanele de pe ecranul televizorului: { intro: { label, to }, next: { label, seconds, cancel } }
  prompt(value) { return this._cmd('prompt', value); }

  async setVolume(level) { const st = await this._cmd('volume', Math.max(0, Math.min(1, level))); return st.volume; }
  async setMuted(muted) { const st = await this._cmd('mute', !!muted); return st.volume; }
  getVolume() { return Promise.resolve(this.last.volume || { level: 1, muted: false }); }
  relaunch() { return Promise.resolve(); }

  async stop() {
    await this._cmd('stop').catch(() => {});
    this.close();
  }

  _fail(err) {
    if (this.closed) return;
    this.closed = true;
    this.emit('closed', err);
  }

  close() { this.closed = true; }
}

module.exports = { TrullyTvSession, request };
