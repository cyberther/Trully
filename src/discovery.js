// Găsește Chromecast-urile din rețea prin mDNS (_googlecast._tcp), aplicația Trully de pe
// televizoare și televizoarele DLNA (prin SSDP).
const { Bonjour } = require('bonjour-service');
const { DlnaDiscovery } = require('./dlna');
const EventEmitter = require('events');
const os = require('os');

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

class Discovery extends EventEmitter {
  constructor(log = () => {}) {
    super();
    this.log = log;
    this.interfaces = new Map();
    this.manual = new Map();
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
    browser.on('down', (s) => {
      const id = (s.txt && s.txt.id) || s.name;
      if (devices.delete(id)) this.emit('change');
    });
    // aplicația Trully de pe televizor (Android TV / Google TV)
    const tvBrowser = bonjour.find({ type: 'trully' });
    tvBrowser.on('up', (s) => this._addTv(s, localAddress, devices));
    tvBrowser.on('txt-update', (s) => this._addTv(s, localAddress, devices));
    tvBrowser.on('down', (s) => {
      if (devices.delete('trullytv:' + ((s.txt && s.txt.id) || s.name))) this.emit('change');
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
    devices.set(id, {
      id,
      name: txt.fn || s.name,
      model: txt.md || '',
      address,
      localAddress,
      port: s.port || 8009,
      group: txt.md === 'Google Cast Group',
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
    devices.set(id, { id, name, model: 'trullytv', address, localAddress, port: s.port || 47830, group: false, trullyTv: true, tvId: txt.id || s.name });
    this.emit('change');
  }

  addManual(address, name) {
    const id = 'manual:' + address;
    this.manual.set(id, { id, name: name || address, model: 'manual', address, port: 8009, group: false });
    this.emit('change');
    return id;
  }

  refresh() {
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
  }

  get(id) {
    for (const { devices } of this.interfaces.values()) {
      if (devices.has(id)) return devices.get(id);
    }
    return this.manual.get(id) || this.dlna.get(id);
  }

  list() {
    const devices = new Map(this.manual);
    for (const source of this.interfaces.values()) {
      for (const [id, device] of source.devices) {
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

module.exports = { Discovery };
