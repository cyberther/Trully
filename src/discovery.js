// Găsește Chromecast-urile din rețea prin mDNS (_googlecast._tcp).
const { Bonjour } = require('bonjour-service');
const EventEmitter = require('events');

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

class Discovery extends EventEmitter {
  constructor() {
    super();
    this.devices = new Map();
    this.manual = new Map();
  }

  start() {
    this.bonjour = new Bonjour();
    this.browser = this.bonjour.find({ type: 'googlecast' });
    this.browser.on('up', (s) => this._add(s));
    this.browser.on('txt-update', (s) => this._add(s));
    this.browser.on('down', (s) => {
      const id = (s.txt && s.txt.id) || s.name;
      if (this.devices.delete(id)) this.emit('change');
    });
    // mDNS mai pierde pachete; reîntrebăm periodic.
    this.timer = setInterval(() => this.refresh(), 30000);
  }

  _add(s) {
    const txt = s.txt || {};
    const id = txt.id || s.name;
    const address =
      (s.addresses || []).find((a) => IPV4.test(a)) ||
      (s.referer && IPV4.test(s.referer.address) ? s.referer.address : null);
    if (!address) return;
    this.devices.set(id, {
      id,
      name: txt.fn || s.name,
      model: txt.md || '',
      address,
      port: s.port || 8009,
      group: txt.md === 'Google Cast Group',
    });
    this.emit('change');
  }

  addManual(address, name) {
    const id = 'manual:' + address;
    this.manual.set(id, { id, name: name || address, model: 'manual', address, port: 8009, group: false });
    this.emit('change');
    return id;
  }

  refresh() {
    try { this.browser && this.browser.update(); } catch (_) { /* ignore */ }
  }

  get(id) {
    return this.devices.get(id) || this.manual.get(id);
  }

  list() {
    return [...this.devices.values(), ...this.manual.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  stop() {
    clearInterval(this.timer);
    try { this.browser && this.browser.stop(); } catch (_) {}
    try { this.bonjour && this.bonjour.destroy(); } catch (_) {}
  }
}

module.exports = { Discovery };
