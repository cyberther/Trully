// Găsește Chromecast-urile din rețea prin mDNS (_googlecast._tcp), aplicația Trully de pe
// televizoare și televizoarele DLNA (prin SSDP).
const { Bonjour } = require('bonjour-service');
const { DlnaDiscovery } = require('./dlna');
const EventEmitter = require('events');
const os = require('os');
const net = require('net');

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
// Un Chromecast sau o aplicație Trully TV care nu mai răspunde de atâtea ori la rând iese din listă.
// mDNS scoate un dispozitiv doar când trimite el „plec”; unul scos din priză sau cu Wi-Fi-ul căzut nu
// trimite nimic și ar rămâne în listă până la repornirea Trully. Verificăm deci activ portul lui.
const MISSED_CHECKS = 3;
const CHECK_TIMEOUT = 2500;

// Răspunde dispozitivul? O conexiune TCP la portul Cast / al aplicației, închisă imediat.
function reachable(address, port, timeout = CHECK_TIMEOUT) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: address, port });
    const done = (ok) => { socket.destroy(); resolve(ok); };
    socket.setTimeout(timeout, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

// Adresa IPv4 ca număr, pentru comparații de rețea.
const ipNum = (ip) => String(ip).split('.').reduce((n, x) => ((n << 8) | (+x & 255)) >>> 0, 0);
// Sunt două adrese în aceeași rețea (aceeași mască)?
function sameSubnet(a, b, mask) {
  if (!IPV4.test(a || '') || !IPV4.test(b || '') || !IPV4.test(mask || '')) return false;
  const m = ipNum(mask);
  return ((ipNum(a) & m) >>> 0) === ((ipNum(b) & m) >>> 0);
}
// Adresa calculatorului din rețeaua în care e `ip`, sau null dacă `ip` nu e în nicio rețea a calculatorului.
function localAddressFor(ip, nics = os.networkInterfaces()) {
  for (const nic of Object.values(nics).flat()) {
    if (nic && nic.family === 'IPv4' && !nic.internal && sameSubnet(nic.address, ip, nic.netmask)) return nic.address;
  }
  return null;
}

class Discovery extends EventEmitter {
  constructor(log = () => {}, { probe = reachable } = {}) {
    super();
    this.log = log;
    this.interfaces = new Map();
    this.manual = new Map();
    this.misses = new Map(); // id -> câte verificări la rând a ratat
    this.probe = probe;
    // dispozitivul pe care rulează acum un film nu iese din listă (îl setează aplicația)
    this.keep = () => false;
    this.dlna = new DlnaDiscovery(log);
    this.dlna.on('change', () => this.emit('change'));
  }

  start() {
    this.refresh();
    this.timer = setInterval(() => this.refresh(), 30000);
  }

  _open(localAddress) {
    // Pe Windows, ruta implicită multicast poate alege un adaptor virtual.
    const bonjour = new Bonjour({ interface: localAddress, bind: '0.0.0.0' },
      (error) => this.log(`mDNS (${localAddress}): ${error.message}`));
    const browser = bonjour.find({ type: 'googlecast' });
    const devices = new Map();
    browser.on('up', (s) => this._add(s, localAddress, devices));
    browser.on('txt-update', (s) => this._add(s, localAddress, devices));
    // „plec” anunțat în rețea: televizorul pe care rulează un film rămâne (un serviciu Cast repornit
    // anunță asta și revine imediat); pentru el contează doar verificarea activă
    browser.on('down', (s) => {
      const id = (s.txt && s.txt.id) || s.name;
      if (this.keep(id)) return;
      if (devices.delete(id)) this.emit('change');
    });
    // aplicația Trully de pe televizor (Android TV / Google TV)
    const tvBrowser = bonjour.find({ type: 'trully' });
    tvBrowser.on('up', (s) => this._addTv(s, localAddress, devices));
    tvBrowser.on('txt-update', (s) => this._addTv(s, localAddress, devices));
    tvBrowser.on('down', (s) => {
      const id = 'trullytv:' + ((s.txt && s.txt.id) || s.name);
      if (this.keep(id)) return;
      if (devices.delete(id)) this.emit('change');
    });
    return { bonjour, browser, tvBrowser, devices };
  }

  _add(s, localAddress, devices) {
    const txt = s.txt || {};
    const id = txt.id || s.name;
    const address =
      (s.addresses || []).find((a) => IPV4.test(a)) ||
      (s.referer && IPV4.test(s.referer.address) ? s.referer.address : null);
    if (!address) return;
    this.misses.delete(id);
    devices.set(id, {
      id,
      fqdn: s.fqdn,
      name: txt.fn || s.name,
      model: txt.md || '',
      address,
      localAddress,
      port: s.port || 8009,
      group: txt.md === 'Google Cast Group',
      noVideo: txt.ca != null && txt.ca !== '' && !(Number(txt.ca) & 1),
    });
    this.emit('change');
  }

  _addTv(s, localAddress, devices) {
    const txt = s.txt || {};
    const address =
      (s.addresses || []).find((a) => IPV4.test(a)) ||
      (s.referer && IPV4.test(s.referer.address) ? s.referer.address : null);
    if (!address) return;
    const id = 'trullytv:' + (txt.id || s.name);
    const name = String(s.name || '').replace(/^Trully\s*·\s*/, '') || address;
    this.misses.delete(id);
    devices.set(id, { id, fqdn: s.fqdn, name, model: 'trullytv', address, localAddress, port: s.port || 47830, group: false, trullyTv: true, tvId: txt.id || s.name });
    this.emit('change');
  }

  // Adăugat după IP: Chromecast dacă răspunde portul Cast, altfel un televizor DLNA (Samsung, LG...),
  // întrebat direct. Întoarce { id, kind } sau null dacă la adresă nu răspunde niciunul.
  async addByAddress(address) {
    const info = await this.tvInfo(address);
    if (info) return { id: this.addManualTv(info, address), kind: 'trullytv', tvId: info.id, name: info.name };
    if (await this.probe(address, 8009)) return { id: this.addManual(address), kind: 'cast' };
    const d = await this.dlna.probeAddress(address, localAddressFor(address));
    if (d) { this.emit('change'); return { id: d.id, kind: 'dlna' }; }
    return null;
  }

  // un televizor DLNA adăugat după IP înainte: îl întrebăm direct la fiecare căutare (intră în listă când e pornit)
  pinDlna(address) { this.dlna.pinned.add(address); }

  // Răspunde la adresă aplicația Trully? Întoarce { id, name } sau null.
  async tvInfo(address, port = 47830) {
    try {
      const res = await fetch(`http://${address}:${port}/info`, { signal: AbortSignal.timeout(2500) });
      const info = await res.json();
      return res.ok && typeof info.id === 'string' && /^[\w-]{4,64}$/.test(info.id) ? { id: info.id, name: String(info.name || address).slice(0, 80) } : null;
    } catch (_) { return null; }
  }

  addManualTv({ id: tvId, name }, address) {
    const id = 'trullytv:' + tvId;
    this.manual.set(id, { id, name, model: 'trullytv', address, localAddress: localAddressFor(address), port: 47830, group: false, trullyTv: true, tvId });
    this.emit('change');
    return id;
  }

  // „Uită” un dispozitiv adăugat după IP
  forgetManual(address) {
    let tv = false;
    for (const [id, d] of this.manual) if (d.trullyTv && d.address === address) tv = this.manual.delete(id);
    const had = tv | this.manual.delete('manual:' + address) | this.dlna.pinned.delete(address);
    for (const [id, d] of this.dlna.devices) if (d.address === address) { this.dlna.devices.delete(id); this.dlna.known.delete(id); }
    this.emit('change');
    return !!had;
  }

  addManual(address, name) {
    const id = 'manual:' + address;
    this.manual.set(id, { id, name: name || address, model: 'manual', address, port: 8009, group: false });
    this.emit('change');
    return id;
  }

  // Verifică toate dispozitivele mDNS; ce n-a răspuns de MISSED_CHECKS ori la rând iese din listă.
  // now = true (lista tocmai deschisă de utilizator): ce nu răspunde e verificat încă o dată după 2 s,
  // iar dacă tot nu răspunde iese imediat, fără să aștepte un minut și jumătate.
  async check(now = false) {
    if (this.checking) return this.checking;
    this.checking = (async () => {
      const all = [];
      for (const source of this.interfaces.values()) for (const d of source.devices.values()) all.push([source, d]);
      const failed = [];
      await Promise.all(all.map(async ([source, d]) => {
        if (await this.probe(d.address, d.port)) { this.misses.delete(d.id); this.gone?.delete(d.id); }
        else failed.push([source, d]);
      }));
      if (now && failed.length) {
        await new Promise((r) => setTimeout(r, 2000));
        for (const [source, d] of failed.splice(0)) {
          if (await this.probe(d.address, d.port)) this.misses.delete(d.id);
          else { this.misses.set(d.id, MISSED_CHECKS - 1); failed.push([source, d]); }
        }
      }
      let changed = false;
      for (const [source, d] of failed) {
        const n = (this.misses.get(d.id) || 0) + 1;
        this.misses.set(d.id, n);
        if (n < MISSED_CHECKS || this.keep(d.id) || !source.devices.has(d.id)) continue;
        // un televizor în standby reapare și dispare la câteva minute: o scriem o singură dată
        this.gone ||= new Set();
        if (!this.gone.has(d.id)) this.log(`${d.name} (${d.address}) nu mai răspunde; îl scot din listă`);
        this.gone.add(d.id);
        source.devices.delete(d.id);
        this.misses.delete(d.id);
        // și din lista bibliotecii mDNS: altfel, când revine, n-ar mai anunța „up” și n-ar reapărea
        const browser = d.trullyTv ? source.tvBrowser : source.browser;
        try { if (d.fqdn && browser) browser.removeService(d.fqdn); } catch (_) {}
        changed = true;
      }
      if (changed) this.emit('change');
    })().finally(() => { this.checking = null; });
    return this.checking;
  }

  refresh(now = false) {
    const addresses = new Set(Object.values(os.networkInterfaces()).flat()
      .filter((nic) => nic.family === 'IPv4' && !nic.internal && !nic.address.startsWith('169.254.'))
      .map((nic) => nic.address));
    for (const [address, source] of this.interfaces) {
      if (!addresses.has(address)) {
        this._close(address, source);
        if (source.devices.size) this.emit('change');
      }
    }
    try { this.dlna.scan([...addresses]); } catch (error) { this.log('DLNA: ' + error.message); }
    for (const address of addresses) {
      try {
        const source = this.interfaces.get(address);
        if (source) { source.browser.update(); source.tvBrowser && source.tvBrowser.update(); }
        else this.interfaces.set(address, this._open(address));
      } catch (error) { this.log(`mDNS (${address}): ${error.message}`); }
    }
    return this.check(now).catch((e) => this.log('verificarea dispozitivelor: ' + e.message));
  }

  get(id) {
    for (const { devices } of this.interfaces.values()) {
      if (devices.has(id)) return devices.get(id);
    }
    return this.manual.get(id) || this.dlna.get(id);
  }

  list() {
    const devices = new Map(this.manual);
    // Chromecast adăugat după IP și găsit apoi și prin mDNS: rămâne cel adăugat (alegerea și „uită” merg),
    // cu numele din rețea. Un grup Cast are aceeași adresă, dar alt port: e alt dispozitiv.
    const manualCast = new Map([...this.manual.values()].filter((d) => d.model === 'manual').map((d) => [`${d.address}:${d.port}`, d]));
    for (const source of this.interfaces.values()) {
      for (const [id, device] of source.devices) {
        const m = !device.trullyTv && manualCast.get(`${device.address}:${device.port}`);
        if (m) { devices.set(m.id, { ...m, name: device.name }); continue; }
        if (!devices.has(id)) devices.set(id, device);
      }
    }
    // un televizor cu Chromecast sau cu aplicația Trully apare o singură dată (DLNA e doar rezerva)
    const addresses = new Set([...devices.values()].map((d) => d.address));
    for (const d of this.dlna.list()) if (!addresses.has(d.address)) devices.set(d.id, d);
    return [...devices.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  _close(address, { browser, tvBrowser, bonjour }) {
    this.interfaces.delete(address);
    try { browser.stop(); } catch (_) {}
    try { tvBrowser && tvBrowser.stop(); } catch (_) {}
    try { bonjour.destroy(); } catch (_) {}
  }

  stop() {
    clearInterval(this.timer);
    this.dlna.stop();
    for (const [address, source] of this.interfaces) this._close(address, source);
  }
}

module.exports = { Discovery, sameSubnet, localAddressFor };
