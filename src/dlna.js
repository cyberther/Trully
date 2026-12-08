// Televizoare DLNA / UPnP (Samsung, LG, Panasonic, Philips, console...): găsite prin SSDP,
// comandate prin SOAP (AVTransport pentru redare, RenderingControl pentru volum).
// Sesiunea are aceleași comenzi ca o sesiune Cast, ca restul aplicației să nu știe diferența.
const dgram = require('dgram');
const EventEmitter = require('events');
const { tr } = require('./renderer/i18n');

const SSDP_ADDR = '239.255.255.250';
const SSDP_PORT = 1900;
const RENDERER = 'urn:schemas-upnp-org:device:MediaRenderer:1';
const AVT = 'urn:schemas-upnp-org:service:AVTransport:1';
const RC = 'urn:schemas-upnp-org:service:RenderingControl:1';
const CM = 'urn:schemas-upnp-org:service:ConnectionManager:1';
const MISSED_SCANS = 3; // un televizor care nu mai răspunde la 3 căutări la rând dispare din listă

const xmlEsc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const xmlUnesc = (s) => String(s ?? '').replace(/&(lt|gt|quot|apos|amp|#(\d+)|#x([0-9a-f]+));/gi, (m, n, d, h) =>
  d ? String.fromCodePoint(+d) : h ? String.fromCodePoint(parseInt(h, 16)) : { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }[n.toLowerCase()]);
const tag = (xml, name) => { const m = new RegExp(`<(?:\\w+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${name}>`, 'i').exec(xml); return m ? xmlUnesc(m[1].trim()) : ''; };

// 5025.3 -> "1:23:45"; "1:23:45.120" -> 5025.12
const hms = (t) => { t = Math.max(0, Math.floor(t || 0)); return `${Math.floor(t / 3600)}:${String(Math.floor(t / 60) % 60).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; };
const secs = (s) => {
  const m = /^(\d+):(\d{1,2}):(\d{1,2})(?:\.(\d+))?$/.exec(String(s || '').trim());
  return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] + (m[4] ? +('0.' + m[4]) : 0) : 0;
};

async function soap(url, service, action, args = {}, timeout = 8000) {
  const body = '<?xml version="1.0" encoding="utf-8"?>' +
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>' +
    `<u:${action} xmlns:u="${service}">` + Object.entries(args).map(([k, v]) => `<${k}>${xmlEsc(v)}</${k}>`).join('') +
    `</u:${action}></s:Body></s:Envelope>`;
  let res, text;
  try {
    res = await fetch(url, {
      method: 'POST', body, signal: AbortSignal.timeout(timeout),
      headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPACTION: `"${service}#${action}"` },
    });
    text = await res.text();
  } catch (e) {
    // fără numele comenzii, jurnalul spunea doar „The operation was aborted due to timeout”
    if (e.name === 'TimeoutError') throw Object.assign(new Error(tr("{}: televizorul n-a răspuns în {} s", action, Math.round(timeout / 1000))), { code: 'ETIMEDOUT' });
    throw e;
  }
  if (!res.ok) {
    const desc = tag(text, 'errorDescription') || `HTTP ${res.status}`;
    throw Object.assign(new Error(`${action}: ${desc}`), { upnpCode: +tag(text, 'errorCode') || null });
  }
  return text;
}

// ---------- Căutarea în rețea ----------

function searchMessage(st) {
  return Buffer.from(['M-SEARCH * HTTP/1.1', `HOST: ${SSDP_ADDR}:${SSDP_PORT}`, 'MAN: "ssdp:discover"', 'MX: 2', `ST: ${st}`, '', ''].join('\r\n'));
}

class DlnaDiscovery extends EventEmitter {
  constructor(log = () => {}, { ssdpPort = SSDP_PORT, sweepDelay = 4000 } = {}) {
    super();
    this.log = log;
    this.ssdpPort = ssdpPort; // portul la care întrebăm direct televizoarele adăugate după IP (alt port doar în teste)
    this.sweepDelay = sweepDelay;
    this.devices = new Map(); // id -> device
    this.known = new Map(); // tot ce am văzut în sesiunea asta: filmul pornit pe un televizor nu se pierde dacă
    // acesta nu răspunde câteva minute la căutare (UDP se mai pierde)
    this.seen = new Map(); // id -> câte căutări a ratat
    this.descs = new Map(); // location -> Promise<device|null>
    this.sockets = new Map(); // adresa locală -> socket
    this.pinned = new Set(); // televizoare adăugate după IP: le întrebăm direct (unicast), nu doar prin multicast
    this.answered = new Set(); // ce a răspuns la căutarea curentă
  }

  // addresses: adresele IPv4 ale calculatorului (din Discovery)
  scan(addresses) {
    for (const [addr, s] of this.sockets) if (!addresses.includes(addr)) { try { s.close(); } catch (_) {} this.sockets.delete(addr); }
    const msg = searchMessage(RENDERER);
    // Răspunsurile vin pe socketuri create la prima căutare; ele scriu mereu în setul căutării curente.
    // (Înainte, fiecare socket ținea setul primei căutări, iar un televizor DLNA ieșea din listă la
    // fiecare a treia căutare, deși răspundea, și reapărea abia la următoarea.)
    const answered = new Set();
    this.answered = answered;
    for (const addr of addresses) {
      let s = this.sockets.get(addr);
      if (!s) {
        s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
        s.on('error', (e) => { this.log(`DLNA (${addr}): ${e.message}`); try { s.close(); } catch (_) {} this.sockets.delete(addr); });
        s.on('message', (m, r) => {
          const loc = /^LOCATION:\s*(\S+)/im.exec(m.toString());
          if (loc) this._found(loc[1], r.address, addr, this.answered);
        });
        this.sockets.set(addr, s);
        s.bind(0, addr, () => this._send(s, msg));
      } else this._send(s, msg);
    }
    // după 4 s: ce n-a răspuns de câteva ori iese din listă
    clearTimeout(this.sweep);
    this.sweep = setTimeout(() => {
      let changed = false;
      for (const id of this.devices.keys()) {
        if (answered.has(id)) { this.seen.set(id, 0); continue; }
        const n = (this.seen.get(id) || 0) + 1;
        this.seen.set(id, n);
        if (n >= MISSED_SCANS) { this.devices.delete(id); this.seen.delete(id); changed = true; }
      }
      if (changed) this.emit('change');
    }, this.sweepDelay);
  }

  _send(s, msg) {
    const send = () => {
      try { s.send(msg, SSDP_PORT, SSDP_ADDR); } catch (_) {}
      for (const ip of this.pinned) try { s.send(msg, this.ssdpPort, ip); } catch (_) {}
    };
    send();
    setTimeout(send, 700);
  }

  // Televizorul de la o adresă anume (adăugat după IP): îl întrebăm direct, fără multicast, care poate fi
  // blocat de router. Dacă e un televizor DLNA, intră în listă și rămâne întrebat direct la fiecare căutare.
  probeAddress(ip, localAddress, { timeout = 3500, port = this.ssdpPort } = {}) {
    const msg = searchMessage(RENDERER);
    return new Promise((resolve) => {
      const s = dgram.createSocket('udp4');
      let done = false;
      const finish = (d) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try { s.close(); } catch (_) {}
        resolve(d || null);
      };
      const timer = setTimeout(() => finish(null), timeout);
      s.on('error', () => finish(null));
      s.on('message', async (m, r) => {
        const loc = /^LOCATION:\s*(\S+)/im.exec(m.toString());
        if (!loc || r.address !== ip) return;
        const got = new Set();
        await this._found(loc[1], r.address, localAddress || s.address().address, got);
        const id = [...got][0];
        if (!id) return;
        this.pinned.add(ip);
        this.answered.add(id);
        finish(this.devices.get(id));
      });
      s.bind(0, localAddress || undefined, () => {
        for (const wait of [0, 600, 1500]) setTimeout(() => { if (!done) try { s.send(msg, port, ip); } catch (_) {} }, wait);
      });
    });
  }

  async _found(location, address, localAddress, answered) {
    let url;
    try { url = new URL(location); } catch (_) { return; }
    // descrierea vine doar de la adresa care a răspuns (nu urmăm adrese din altă parte)
    if (url.hostname !== address || !/^https?:$/.test(url.protocol)) return;
    if (!this.descs.has(location)) this.descs.set(location, this._describe(location).catch((e) => { this.log(`DLNA ${address}: ${e.message}`); return null; }));
    const d = await this.descs.get(location);
    if (!d) { setTimeout(() => this.descs.delete(location), 5 * 60e3); return; }
    answered.add(d.id);
    const known = this.devices.get(d.id);
    // și adresele de comandă: după o repornire, unele televizoare răspund pe alt port
    if (!known || known.address !== address || known.localAddress !== localAddress
      || known.dlna.avt !== d.dlna.avt || known.dlna.rc !== d.dlna.rc) {
      this.devices.set(d.id, { ...d, address, localAddress });
      this.known.set(d.id, this.devices.get(d.id));
      this.emit('change');
    }
  }

  async _describe(location) {
    const res = await fetch(location, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error('descriere HTTP ' + res.status);
    const xml = (await res.text()).slice(0, 512 * 1024);
    const base = tag(xml, 'URLBase') || location;
    // doar serviciile aparatului „MediaRenderer” (un receiver are și un MediaServer, cu alt ConnectionManager)
    let part = xml;
    const at = xml.search(/<deviceType>urn:schemas-upnp-org:device:MediaRenderer:/i);
    if (at >= 0) {
      part = xml.slice(at);
      const next = part.slice(12).search(/<deviceType>/i);
      if (next >= 0) part = part.slice(0, next + 12);
    }
    const services = {};
    for (const m of part.matchAll(/<service>([\s\S]*?)<\/service>/gi)) {
      const type = tag(m[1], 'serviceType');
      const ctrl = tag(m[1], 'controlURL');
      if (type && ctrl) try { services[type.replace(/:\d+$/, '')] = new URL(ctrl, base).href; } catch (_) {}
    }
    const avt = services[AVT.replace(/:\d+$/, '')];
    if (!avt) return null;
    const rc = services[RC.replace(/:\d+$/, '')] || null;
    const cm = services[CM.replace(/:\d+$/, '')] || null;
    // doar aparatele care primesc imagine: un receiver audio (ex. Denon) nu e televizor
    let sink = '';
    if (cm) {
      try { sink = tag(await soap(cm, CM, 'GetProtocolInfo', {}, 5000), 'Sink'); } catch (_) { sink = ''; }
      if (sink && !/video\//i.test(sink)) return null;
    }
    const who = `${tag(xml, 'manufacturer')} ${tag(xml, 'modelName')} ${tag(xml, 'friendlyName')}`;
    if (!sink && /avr|receiver|speaker|soundbar|sonos|heos|denon|marantz|yamaha|onkyo|bose|audio/i.test(who)) return null;
    const udn = tag(xml, 'UDN') || location;
    return {
      id: 'dlna:' + udn.replace(/^uuid:/i, ''),
      name: tag(xml, 'friendlyName') || 'DLNA',
      model: [tag(xml, 'manufacturer'), tag(xml, 'modelName')].filter(Boolean).join(' '),
      port: Number(new URL(location).port) || 80,
      group: false,
      dlna: { avt, rc, sink },
    };
  }

  list() { return [...this.devices.values()]; }
  get(id) { return this.devices.get(id) || this.known.get(id); }

  stop() {
    clearTimeout(this.sweep);
    for (const s of this.sockets.values()) try { s.close(); } catch (_) {}
    this.sockets.clear();
  }
}

// ---------- Ce poate reda televizorul ----------

// MIME-ul pe care îl așteaptă televizorul pentru un tip de fișier (Samsung vrea video/x-mkv, LG video/x-matroska)
function dlnaMime(contentType, sink = '') {
  if (contentType === 'video/x-matroska') return /video\/x-mkv/i.test(sink) ? 'video/x-mkv' : 'video/x-matroska';
  if (contentType === 'video/mp2t') return /video\/mp2t/i.test(sink) ? 'video/mp2t' : 'video/mpeg';
  return contentType;
}

const MODERN = /samsung|lg|sony|bravia|philips|panasonic|hisense|tcl|sharp|toshiba|vestel|android/i;
// Samsung (Tizen) citește subtitrarea trimisă separat (sec:CaptionInfo); LG și altele de obicei o ignoră.
const SEPARATE_SUBS = /samsung|\[tv\]|tizen/i;
const who = (device) => `${(device && device.model) || ''} ${(device && device.name) || ''}`;
// Samsung din 2008–2013 (UE32EH6030: U = LED, E = Europa, 32 inch, E = 2012): fără HEVC, HDR sau 4K; ce mai
// știe se vede din lista pe care o anunță. Codurile noi rămân la „modern”: QE…, UE55RU…, UE43TU…, iar din 2021
// anul (A, B, C, D) e urmat de U: UE55AU7100, UE55CU7100.
const LEGACY_SAMSUNG = /\b[ULP][A-Z]\d{2}[A-F](?!U)[A-Z]?\d{3,4}/i;
const isModern = (device) => MODERN.test(who(device)) && !LEGACY_SAMSUNG.test(who(device));

// Alegerile unui televizor DLNA, ținute minte pentru fiecare: subtitrarea trimisă separat sau desenată în
// imagine, și HDR (auto / yes / no). Fără alegere salvată: separat doar la Samsung; HDR automat = mărcile moderne.
function dlnaPrefs(device, saved = {}) {
  const subsAuto = SEPARATE_SUBS.test(who(device)) ? 'separate' : 'burn';
  return {
    subs: ['separate', 'burn'].includes(saved && saved.subs) ? saved.subs : subsAuto,
    subsAuto,
    hdr: ['auto', 'yes', 'no'].includes(saved && saved.hdr) ? saved.hdr : 'auto',
    hdrAuto: isModern(device),
  };
}

// Ce poate reda direct, după ce anunță televizorul (lista „Sink”), după producător și după alegerile lui.
function dlnaCaps(device, prefs = dlnaPrefs(device)) {
  const sink = (device.dlna && device.dlna.sink) || '';
  const modern = isModern(device);
  return {
    mkv: /matroska|x-mkv/i.test(sink) || modern,
    hevc: /hevc|h265/i.test(sink) || modern,
    hdr: prefs.hdr === 'yes' || (prefs.hdr === 'auto' && prefs.hdrAuto),
    uhd: /3840|2160|uhd|4k/i.test(sink) || modern,
  };
}

// ---------- Sesiunea ----------

const FEATURES_FILE = 'DLNA.ORG_OP=01;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000';
const FEATURES_LIVE = 'DLNA.ORG_OP=00;DLNA.ORG_CI=1;DLNA.ORG_FLAGS=01500000000000000000000000000000';

function didl({ title, url, mime, live, duration, srt }) {
  const res = `<res protocolInfo="http-get:*:${xmlEsc(mime)}:${live ? FEATURES_LIVE : FEATURES_FILE}"${duration ? ` duration="${hms(duration)}.000"` : ''}>${xmlEsc(url)}</res>`;
  const subs = srt ? `<res protocolInfo="http-get:*:text/srt:*">${xmlEsc(srt)}</res><sec:CaptionInfoEx sec:type="srt">${xmlEsc(srt)}</sec:CaptionInfoEx><sec:CaptionInfo sec:type="srt">${xmlEsc(srt)}</sec:CaptionInfo>` : '';
  return '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" ' +
    'xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/" xmlns:dlna="urn:schemas-dlna-org:metadata-1-0/" xmlns:sec="http://www.sec.co.kr/">' +
    `<item id="trully" parentID="-1" restricted="1"><dc:title>${xmlEsc(title || 'Trully')}</dc:title>` +
    `<upnp:class>object.item.videoItem.movie</upnp:class>${res}${subs}</item></DIDL-Lite>`;
}

class DlnaSession extends EventEmitter {
  // startWait: cât așteaptă load() să pornească televizorul (ca refuzul să ajungă la cel care a cerut filmul);
  // startTimeout: după cât timp de la Play un film care tot n-a pornit e socotit refuzat
  constructor(device, log = () => {}, { startWait = 20000, startTimeout = 90000, playTimeout = 10000 } = {}) {
    super();
    this.device = device;
    this.log = log;
    this.playTimeout = playTimeout;
    this.startWait = startWait;
    this.startTimeout = startTimeout;
    this.closed = false;
    this.failures = 0;
    this.media = null;
    this.base = 0; // la fluxul convertit: momentul din film de la care a pornit fluxul
    this.activeTrackIds = [];
    this.volume = { level: 1, muted: false };
    this.last = { playerState: 'IDLE', currentTime: 0 };
    this.wasPlaying = false;
    this.stopping = false;
    this.gen = 0; // crește la fiecare reîncărcare: o verificare pornită înainte nu mai e crezută
    this.reloading = null; // { at }: filmul se reîncarcă (Stop + fișier nou), televizorul pare oprit
    this.held = null; // { at }: încărcat pe pauză, fără Play; televizorul stă oprit până la play()
    this.playSentAt = 0;
    this.errorReported = false;
  }

  _avt(action, args = {}, timeout) { return soap(this.device.dlna.avt, AVT, action, { InstanceID: 0, ...args }, timeout); }
  _rc(action, args = {}) {
    if (!this.device.dlna.rc) return Promise.reject(new Error(tr("fără control de volum")));
    return soap(this.device.dlna.rc, RC, action, { InstanceID: 0, Channel: 'Master', ...args });
  }

  async connect() {
    await this._avt('GetTransportInfo', {}, 6000);
  }

  _live() { return !!(this.media && this.media.dlna && this.media.dlna.live); }

  // adresa fluxului, pentru fluxul convertit pornit dintr-un anumit moment
  _url(start) {
    const u = this.media.contentId.split('?')[0];
    const q = [];
    if (this._live()) q.push('t=' + Math.max(0, Math.floor(start)));
    if (this.activeTrackIds[0]) q.push('sub=' + this.activeTrackIds[0]);
    return q.length ? `${u}?${q.join('&')}` : u;
  }

  async _setUri(start) {
    const m = this.media;
    const d = m.dlna || {};
    const sub = this.activeTrackIds[0] && (m.tracks || []).find((x) => x.trackId === this.activeTrackIds[0]);
    const srt = sub ? sub.trackContentId.replace(/\.vtt$/, '.srt') : null;
    const url = this._url(start);
    const meta = didl({
      title: m.metadata && m.metadata.title, url, live: !!d.live, srt,
      mime: dlnaMime(m.contentType, this.device.dlna.sink),
      duration: m.duration ? m.duration - (d.live ? start : 0) : 0,
    });
    // unele televizoare refuză un nou fișier cât rulează altul
    await this._avt('Stop', {}, 5000).catch(() => {});
    try {
      await this._avt('SetAVTransportURI', { CurrentURI: url, CurrentURIMetaData: meta }, 15000);
    } catch (e) {
      // 701 „Transition not available”: televizorul încă încarcă filmul de dinainte; încă o oprire, apoi o dată
      if (e.upnpCode !== 701 && !/Transition not available/i.test(e.message)) throw e;
      this.log('DLNA: televizorul încă schimba filmul; îl opresc și încerc din nou');
      await this._avt('Stop', {}, 5000).catch(() => {});
      await new Promise((r) => setTimeout(r, 1500));
      await this._avt('SetAVTransportURI', { CurrentURI: url, CurrentURIMetaData: meta }, 15000);
    }
    this.base = d.live ? Math.max(0, Math.floor(start)) : 0;
  }

  // Așteaptă până televizorul chiar redă (unele încarcă câteva secunde).
  // Întoarce 'playing', 'error' (televizorul a refuzat fișierul) sau 'timeout' (și la anulare).
  async _waitPlaying(ms, signal) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms && !this.closed && !(signal && signal.aborted)) {
      const ti = await this._avt('GetTransportInfo', {}, 5000).catch(() => '');
      const st = tag(ti, 'CurrentTransportState');
      if (st === 'PLAYING' || st === 'PAUSED_PLAYBACK') return 'playing';
      if (tag(ti, 'CurrentTransportStatus') === 'ERROR_OCCURRED') return 'error';
      await new Promise((r) => setTimeout(r, 500));
    }
    return 'timeout';
  }

  // Filmul se reîncarcă (Stop + fișier nou): cât durează, televizorul pare oprit, dar nu s-a terminat nimic.
  // O verificare făcută între timp vede „se încarcă”, din momentul cerut.
  async _reload(at, fn) {
    const gen = ++this.gen;
    const wasPlaying = this.wasPlaying;
    this.reloading = { at };
    this.wasPlaying = false;
    this.errorReported = false;
    this.playSentAt = 0;
    try { await fn(); } catch (e) {
      if (this.gen === gen) this.wasPlaying = wasPlaying; // a rămas filmul de dinainte (sau nimic)
      throw e;
    } finally {
      if (this.gen === gen) this.reloading = null;
    }
  }

  async _play() {
    try {
      await this._avt('Play', { Speed: 1 }, this.playTimeout);
    } catch (e) {
      // Unele televizoare (LG UN73) răspund la Play abia după ce filmul chiar pornește; un flux convertit din
      // mers (4K HEVC, subtitrare în imagine) le ia peste 10 s, iar mutarea pe ele eșua mereu. Cât n-au refuzat
      // nimic, mergem mai departe: _afterPlay și verificările de după văd dacă pornește sau nu.
      if (e.code !== 'ETIMEDOUT') throw e;
      this.log(`DLNA: televizorul n-a confirmat Play în ${Math.round(this.playTimeout / 1000)} s; aștept să pornească`);
    }
    this.playSentAt = Date.now();
  }

  // După Play: la fișierul direct, derularea la poziția de pornire, abia când televizorul chiar redă.
  // wait = așteaptă pornirea și când nu e de derulat (ca load() să afle dacă televizorul refuză fișierul).
  async _afterPlay(at, { wait, signal } = {}) {
    const seek = !this._live() && at > 1;
    if (!wait && !seek) return;
    const started = await this._waitPlaying(this.startWait, signal);
    if (!seek || this.closed || (signal && signal.aborted)) return;
    if (started === 'playing') await this._avt('Seek', { Unit: 'REL_TIME', Target: hms(at) }, 10000).catch((e) => this.log('DLNA: ' + e.message));
    else if (started === 'timeout') this.log(`DLNA: filmul n-a pornit în ${Math.round(this.startWait / 1000)} s; nu sar la ${hms(at)}`);
  }

  // media: ca la Cast, plus media.dlna = { live } (live = flux convertit, fără derulare a televizorului)
  // opts.signal: anulează așteptarea pornirii (alt film cerut între timp)
  load(media, opts = {}) { return this._load(media, opts, true); }

  // consume: eroarea televizorului se socotește anunțată (vezi _status)
  async _load(media, opts, consume) {
    this.media = media;
    this.activeTrackIds = opts.activeTrackIds || [];
    const start = opts.currentTime || 0;
    this.stopping = false;
    this.held = null;
    await this._reload(start, async () => {
      await this._setUri(start);
      // pe pauză: fără Play; televizorul stă oprit, iar poziția se ține minte până la play()
      if (opts.autoplay === false) this.held = { at: start };
      else await this._play();
    });
    if (!this.held) await this._afterPlay(start, { wait: true, signal: opts.signal });
    return this._status(consume).catch(() => ({ playerState: 'BUFFERING', currentTime: start, media: media.duration ? { duration: media.duration } : undefined }));
  }

  // verificarea periodică (ce întoarce merge spre interfață)
  status() { return this._status(true); }

  _buffering(at) {
    this.last = { ...this.last, playerState: 'BUFFERING', idleReason: undefined, currentTime: at, activeTrackIds: this.activeTrackIds };
    return this.last;
  }

  // consume = false: eroarea e întoarsă, dar și următoarea verificare o anunță (cine a cerut nu se uită la ea)
  async _status(consume) {
    if (this.reloading) return this._buffering(this.reloading.at);
    const gen = this.gen;
    let ti, pi;
    try {
      [ti, pi] = await Promise.all([this._avt('GetTransportInfo', {}, 5000), this._avt('GetPositionInfo', {}, 5000)]);
      this.failures = 0;
    } catch (e) {
      if (++this.failures >= 5) this._fail(new Error(tr("Televizorul nu mai răspunde.")));
      throw e;
    }
    // răspunsul e de dinaintea unei reîncărcări: nu mai spune nimic despre filmul de acum
    if (gen !== this.gen) return this._status(consume);
    const state = tag(ti, 'CurrentTransportState');
    const rel = secs(tag(pi, 'RelTime'));
    const duration = (this.media && this.media.duration) || secs(tag(pi, 'TrackDuration')) || 0;
    let currentTime = this.base + rel;
    let playerState = { PLAYING: 'PLAYING', PAUSED_PLAYBACK: 'PAUSED', TRANSITIONING: 'BUFFERING' }[state] || 'IDLE';
    let idleReason;
    if (playerState === 'PLAYING') { this.wasPlaying = true; this.held = null; this.errorReported = false; }
    if (this.held) { playerState = 'PAUSED'; currentTime = this.held.at; }
    // refuzat: televizorul anunță eroarea sau n-a pornit deloc la mult timp după Play
    const failed = tag(ti, 'CurrentTransportStatus') === 'ERROR_OCCURRED';
    const late = !this.wasPlaying && !this.stopping && this.playSentAt > 0 && Date.now() - this.playSentAt > this.startTimeout;
    if ((playerState === 'IDLE' || playerState === 'BUFFERING') && (failed || late || this.errorReported)) {
      playerState = 'IDLE';
      // o singură dată: altfel aplicația ar arăta eroarea la fiecare verificare
      if (!this.errorReported) {
        idleReason = 'ERROR';
        if (consume) this.errorReported = true;
        this.log(failed ? 'DLNA: televizorul nu poate reda fluxul' : `DLNA: filmul n-a pornit în ${Math.round(this.startTimeout / 1000)} s`);
      }
    } else if (playerState === 'IDLE') {
      if (!this.wasPlaying && !this.stopping) playerState = 'BUFFERING'; // încă încarcă
      // oprit la final (sau din telecomanda televizorului)
      else idleReason = !this.stopping && duration && this.last.currentTime > duration - 20 ? 'FINISHED' : 'CANCELLED';
    }
    this.last = {
      playerState, idleReason, currentTime: playerState === 'IDLE' ? this.last.currentTime : currentTime,
      volume: this.volume, activeTrackIds: this.activeTrackIds, media: duration ? { duration } : undefined,
    };
    return this.last;
  }

  async play() {
    if (this.held) {
      // încărcat pe pauză: abia acum pornește (și, la fișierul direct, sare la poziția ținută minte)
      const { at } = this.held;
      await this._play();
      this.held = null;
      await this._afterPlay(at);
    } else await this._avt('Play', { Speed: 1 });
    return this._status(false);
  }

  pause() {
    if (this.held) return this._status(false); // nu rulează nimic
    return this._avt('Pause').then(() => this._status(false));
  }

  async seek(t) {
    if (this.held) {
      // pe pauză: fluxul convertit se pregătește din noul moment, fișierul direct sare acolo la play()
      if (this._live()) await this._reload(t, () => this._setUri(t));
      this.held = { at: t };
    } else if (this._live()) {
      // fluxul convertit pornește din nou din momentul cerut
      await this._reload(t, async () => { await this._setUri(t); await this._play(); });
    } else {
      await this._avt('Seek', { Unit: 'REL_TIME', Target: hms(t) }, 10000);
    }
    return this._status(false).catch(() => null);
  }

  // subtitrarea se schimbă reîncărcând filmul din același loc (televizoarele DLNA nu au comandă pentru asta);
  // un film pe pauză rămâne pe pauză
  async setTracks(ids) {
    const next = ids || [];
    if (String(next) === String(this.activeTrackIds) || !this.media) { this.activeTrackIds = next; return this.last; }
    const paused = !!this.held || this.last.playerState === 'PAUSED';
    const at = this.held ? this.held.at : this.last.currentTime || 0;
    return this._load(this.media, { currentTime: at, activeTrackIds: next, autoplay: !paused }, false);
  }

  async getVolume() {
    try {
      const [v, m] = await Promise.all([this._rc('GetVolume'), this._rc('GetMute').catch(() => '')]);
      this.volume = { level: Math.max(0, Math.min(1, (+tag(v, 'CurrentVolume') || 0) / 100)), muted: tag(m, 'CurrentMute') === '1' };
    } catch (_) { /* fără volum */ }
    return this.volume;
  }

  async setVolume(level) {
    await this._rc('SetVolume', { DesiredVolume: Math.round(Math.max(0, Math.min(1, level)) * 100) });
    return this.getVolume();
  }

  async setMuted(muted) {
    await this._rc('SetMute', { DesiredMute: muted ? 1 : 0 });
    return this.getVolume();
  }

  relaunch() { return Promise.resolve(); }

  async stop() {
    this.stopping = true;
    await this._avt('Stop', {}, 5000).catch(() => {});
    this.close();
  }

  _fail(err) {
    if (this.closed) return;
    this.closed = true;
    this.emit('closed', err);
  }

  close() { this.closed = true; }
}

module.exports = { searchMessage, SSDP_ADDR, SSDP_PORT, DlnaDiscovery, DlnaSession, dlnaCaps, dlnaPrefs, dlnaMime, hms, secs };
