// Numele fix „trully.local” în rețeaua de acasă (mDNS), ca linkul telecomenzii de pe telefon
// să meargă și după ce routerul dă calculatorului alt IP (după o pană de curent, de exemplu).
// Răspundem doar cu adresa din rețeaua televizoarelor, nu cu adaptoarele virtuale (VPN, VirtualBox).
const mdns = require('multicast-dns');

const NAME = 'trully.local';

class LocalName {
  // getAddress: () => adresa IPv4 a calculatorului din rețeaua de acasă
  constructor(getAddress, log) {
    this.getAddress = getAddress;
    this.log = log || (() => {});
    this.address = null;
    this.m = null;
    this.timer = null;
  }

  start() {
    this._open();
    // adresa se poate schimba cât rulează Trully: o verificăm din minut în minut
    this.timer = setInterval(() => { if (this.getAddress() !== this.address) this._open(); }, 60000);
    return NAME;
  }

  _open() {
    this._close();
    const address = this.getAddress();
    if (!address || address === '127.0.0.1') return;
    this.address = address;
    try {
      this.m = mdns({ interface: address, bind: '0.0.0.0', reuseAddr: true });
    } catch (e) { this.log('trully.local: ' + e.message); this.m = null; return; }
    this.m.on('error', (e) => this.log('trully.local: ' + e.message));
    this.m.on('query', (q) => {
      const ask = (q.questions || []).some((x) => String(x.name).toLowerCase() === NAME && (x.type === 'A' || x.type === 'ANY'));
      if (!ask) return;
      this.m.respond({ answers: [{ name: NAME, type: 'A', ttl: 120, flush: true, data: this.address }] });
    });
    // ne anunțăm o dată la pornire, ca telefoanele să afle imediat adresa nouă
    this.m.respond({ answers: [{ name: NAME, type: 'A', ttl: 120, flush: true, data: this.address }] });
  }

  _close() {
    if (this.m) { try { this.m.destroy(); } catch (_) {} }
    this.m = null;
    this.address = null;
  }

  stop() { clearInterval(this.timer); this._close(); }
}

module.exports = { LocalName, LOCAL_NAME: NAME };
