// Telecomanda Google TV / Android TV (protocolul „Android TV Remote v2”, porturile 6466 și 6467).
// Prin ea trimitem tastele de volum exact ca telecomanda fizică, iar televizorul le duce spre
// soundbar / receiver prin HDMI-CEC. Volumul Cast schimbă doar difuzoarele televizorului.
const tls = require('tls');
const crypto = require('crypto');
const EventEmitter = require('events');
const forge = require('node-forge');

const PAIR_PORT = 6467;
const REMOTE_PORT = 6466;
const KEY = { POWER: 26, VOLUME_UP: 24, VOLUME_DOWN: 25, VOLUME_MUTE: 164, WAKEUP: 224, SLEEP: 223 };

// ---------- protobuf minim (doar ce folosesc mesajele de aici) ----------

function varint(n) {
  const out = [];
  do {
    let b = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) b |= 0x80;
    out.push(b);
  } while (n > 0);
  return Buffer.from(out);
}

// fields: [[nr, valoare]] — număr → varint, string/Buffer → lungime + octeți, array → mesaj imbricat
function encode(fields) {
  const parts = [];
  for (const [nr, value] of fields) {
    if (value == null) continue;
    if (typeof value === 'number' || typeof value === 'boolean') {
      parts.push(varint(nr << 3), varint(Number(value)));
    } else {
      const bytes = Array.isArray(value) ? encode(value) : Buffer.isBuffer(value) ? value : Buffer.from(String(value));
      parts.push(varint((nr << 3) | 2), varint(bytes.length), bytes);
    }
  }
  return Buffer.concat(parts);
}

function readVarint(buf, pos) {
  let result = 0;
  let mul = 1;
  for (;;) {
    if (pos >= buf.length) throw new RangeError('varint incomplet');
    const b = buf[pos++];
    result += (b & 0x7f) * mul;
    if (!(b & 0x80)) return [result, pos];
    mul *= 128;
  }
}

// Întoarce { nr: [valori] }; valorile imbricate rămân Buffer (se decodează la nevoie).
function decode(buf) {
  const out = {};
  let pos = 0;
  while (pos < buf.length) {
    let key;
    [key, pos] = readVarint(buf, pos);
    const nr = Math.floor(key / 8);
    const type = key & 7;
    let value;
    if (type === 0) [value, pos] = readVarint(buf, pos);
    else if (type === 2) {
      let len;
      [len, pos] = readVarint(buf, pos);
      value = buf.subarray(pos, pos + len);
      pos += len;
    } else if (type === 5) { value = buf.readUInt32LE(pos); pos += 4; }
    else if (type === 1) { value = Number(buf.readBigUInt64LE(pos)); pos += 8; }
    else throw new Error('tip protobuf necunoscut ' + type);
    (out[nr] ||= []).push(value);
  }
  return out;
}

// Mesajele vin precedate de lungime (varint); pot sosi lipite sau rupte în mai multe pachete.
// Un mesaj pe care nu-l putem citi merge la onBad: altfel eroarea ar ieși din evenimentul socketului
// și ar ajunge fereastră de eroare pe calculator.
function framer(onMessage, onBad = () => {}) {
  let pending = Buffer.alloc(0);
  return (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    for (;;) {
      let len, start;
      try { [len, start] = readVarint(pending, 0); } catch (_) { return; }
      if (pending.length < start + len) return;
      const msg = pending.subarray(start, start + len);
      pending = pending.subarray(start + len);
      try { onMessage(msg); } catch (e) { onBad(Object.assign(e, { code: 'BAD_MESSAGE' })); }
    }
  };
}

const frame = (msg) => Buffer.concat([varint(msg.length), msg]);

// ---------- certificatul clientului (televizorul îl ține minte după asociere) ----------

function makeIdentity() {
  // cheia o face Node (rapid, nativ); forge doar semnează certificatul
  const pair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const keys = {
    privateKey: forge.pki.privateKeyFromPem(pair.privateKey.export({ type: 'pkcs1', format: 'pem' })),
    publicKey: forge.pki.publicKeyFromPem(pair.publicKey.export({ type: 'spki', format: 'pem' })),
  };
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = '01' + crypto.randomBytes(8).toString('hex');
  cert.validity.notBefore = new Date(Date.now() - 864e5);
  cert.validity.notAfter = new Date(Date.now() + 20 * 365 * 864e5);
  const attrs = [{ name: 'commonName', value: 'Trully' }];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  return { cert: forge.pki.certificateToPem(cert), key: forge.pki.privateKeyToPem(keys.privateKey) };
}

function connectTls(host, port, identity) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host, port, cert: identity.cert, key: identity.key, rejectUnauthorized: false, timeout: 8000 });
    socket.once('secureConnect', () => { socket.setTimeout(0); resolve(socket); });
    socket.once('timeout', () => { socket.destroy(); reject(new Error('timeout')); });
    socket.once('error', reject);
  });
}

// Televizorul care nu ne cunoaște închide conexiunea TLS (alertă de certificat, ECONNRESET).
// O cădere de rețea (ETIMEDOUT, EHOSTUNREACH…) nu înseamnă că asocierea s-a pierdut: n-o ștergem pentru ea.
const REFUSED = /ECONNRESET|certificate|alert|socket hang up|closed/i;
const remoteErrorCode = (e) => (REFUSED.test(e.message) ? 'NOT_PAIRED' : e.code);

const hexBytes =(hex) => Buffer.from(hex.length % 2 ? '0' + hex : hex, 'hex');

// ---------- asocierea (o singură dată per televizor) ----------
// startPairing() → pe televizor apare un cod de 6 caractere → finish(code).

async function startPairing(host, identity, port = PAIR_PORT) {
  const socket = await connectTls(host, port, identity);
  const waiters = [];
  let failed = null;
  const fail = (e) => { failed = e; while (waiters.length) waiters.shift().reject(e); };
  socket.on('data', framer((msg) => {
    const m = decode(msg);
    const status = m[2] && m[2][0];
    const w = waiters.shift();
    if (!w) return;
    if (status !== 200) w.reject(Object.assign(new Error('pairing ' + status), { status }));
    else w.resolve(m);
  }, (e) => { fail(e); socket.destroy(); }));
  socket.on('error', fail);
  socket.on('close', () => fail(new Error('închis')));
  const send = (fields) => new Promise((resolve, reject) => {
    if (failed) return reject(failed);
    waiters.push({ resolve, reject });
    socket.write(frame(encode([[1, 2], [2, 200], ...fields])));
  });

  const hex6 = [[1, 3], [2, 6]]; // HEXADECIMAL, 6 simboluri
  try {
    await send([[10, [[1, 'atvremote'], [2, 'Trully']]]]);
    await send([[20, [[1, hex6], [3, 1]]]]);   // opțiuni: intrare hex, rol INPUT
    await send([[30, [[1, hex6], [2, 1]]]]);   // configurare → televizorul afișează codul
  } catch (e) {
    socket.destroy(); // televizorul a refuzat un pas: nu lăsăm conexiunea deschisă
    throw e;
  }

  return {
    async finish(code) {
      code = String(code).trim().toUpperCase();
      if (!/^[0-9A-F]{6}$/.test(code)) throw Object.assign(new Error('cod invalid'), { code: 'BAD_CODE' });
      const server = socket.getPeerCertificate();
      const client = new crypto.X509Certificate(identity.cert).publicKey.export({ format: 'jwk' });
      const h = crypto.createHash('sha256');
      h.update(Buffer.from(client.n, 'base64url'));
      h.update(Buffer.from(client.e, 'base64url'));
      h.update(hexBytes(server.modulus));
      h.update(hexBytes(String(server.exponent).replace(/^0x/, '')));
      h.update(Buffer.from(code.slice(2), 'hex'));
      const secret = h.digest();
      if (secret[0] !== parseInt(code.slice(0, 2), 16)) throw Object.assign(new Error('cod greșit'), { code: 'BAD_CODE' });
      try { await send([[40, [[1, secret]]]]); } finally { socket.end(); }
    },
    cancel() { socket.destroy(); },
  };
}

// ---------- telecomanda ----------

// Televizorul (Sony BRAVIA, verificat) ignoră uneori tastele: imediat după conectare sau cât abia se trezește
// (după Wake-on-LAN). settle: pauza dintre conectare și prima tastă; confirmFor: cât așteptăm, după POWER,
// să spună noua stare înainte să mai apăsăm o dată; tries: cel mult atâtea apăsări POWER.
const TIMING = { settle: 1200, confirmFor: 3000, tries: 3 };

class TvRemote extends EventEmitter {
  constructor(host, identity, port = REMOTE_PORT, timing = {}) {
    super();
    this.host = host;
    this.port = port;
    this.timing = { ...TIMING, ...timing };
    this.identity = identity;
    this.socket = null;
    this.volume = null; // { level, max, muted }
    this.ready = null;
  }

  // Se rezolvă când televizorul acceptă comenzi; respinge cu code 'NOT_PAIRED' dacă nu ne cunoaște.
  connect() {
    if (this.ready) return this.ready;
    // starea pornit / standby e a conexiunii: după o reconectare o spune din nou televizorul
    this.started = undefined;
    this.ready = (async () => {
      let socket;
      try {
        socket = await connectTls(this.host, this.port, this.identity);
      } catch (e) {
        throw Object.assign(new Error(e.message), { code: remoteErrorCode(e) });
      }
      this.socket = socket;
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('televizorul nu a răspuns telecomenzii')), 8000);
        // mesaj stricat: înainte de „gata” respinge conectarea, după închide conexiunea (se reface la nevoie)
        socket.on('data', framer((msg) => this._onMessage(msg, () => { clearTimeout(timer); resolve(); }),
          (e) => { clearTimeout(timer); reject(e); socket.destroy(); }));
        socket.once('error', (e) => { clearTimeout(timer); reject(Object.assign(e, { code: remoteErrorCode(e) })); });
        socket.once('close', () => { clearTimeout(timer); reject(Object.assign(new Error('închis'), { code: 'NOT_PAIRED' })); });
      });
      this.readyAt = Date.now();
      socket.on('close', () => { this.socket = null; this.ready = null; this.emit('closed'); });
      socket.on('error', () => {});
    })();
    this.ready.catch(() => { this.ready = null; try { this.socket && this.socket.destroy(); } catch (_) {} this.socket = null; });
    return this.ready;
  }

  _send(fields) {
    if (this.socket) this.socket.write(frame(encode(fields)));
  }

  _onMessage(msg, onReady) {
    const m = decode(msg);
    if (m[1]) {
      // RemoteConfigure: răspundem cu funcțiile noastre și datele „telefonului”
      this._send([[1, [[1, 622], [2, [[1, 'Trully'], [2, 'Trully'], [3, 1], [4, '1'], [5, 'trully'], [6, '1.0.0']]]]]]);
    } else if (m[2]) {
      this._send([[2, [[1, 622]]]]); // RemoteSetActive
      onReady();
    } else if (m[8]) {
      const ping = decode(m[8][0]);
      this._send([[9, [[1, (ping[1] && ping[1][0]) || 0]]]]);
    } else if (m[40]) {
      // RemoteStart: televizorul spune dacă e pornit
      const st = decode(m[40][0]);
      this.started = !!(st[1] && st[1][0]);
      this.emit('start', this.started);
      onReady();
    } else if (m[50]) {
      const v = decode(m[50][0]);
      this.volume = { level: (v[7] && v[7][0]) || 0, max: (v[6] && v[6][0]) || 0, muted: !!(v[8] && v[8][0]) };
      this.emit('volume', this.volume);
    }
  }

  // pe o conexiune abia deschisă, televizorul ignoră comenzile: le trimitem după pauza de așezare
  async _settled() {
    await this.connect();
    const wait = (this.readyAt || 0) + this.timing.settle - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  }

  async key(code, times = 1) {
    await this._settled();
    for (let i = 0; i < times; i++) {
      this._send([[10, [[1, code], [2, 3]]]]); // apăsare scurtă
      if (times > 1) await new Promise((r) => setTimeout(r, 120));
    }
  }

  // Aprinde televizorul din standby (tasta WAKEUP nu-l stinge dacă e deja pornit).
  // Sony (și alte Google TV) ignoră WAKEUP / SLEEP primite prin telecomandă; POWER merge, dar comută.
  // Așa că trimitem POWER doar când televizorul spune că e în starea opusă.
  // Starea (pornit / în standby) vine puțin după conectare; o așteptăm cel mult 3 secunde.
  async powerState() {
    await this.connect();
    if (this.started === undefined) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 3000);
        this.once('start', () => { clearTimeout(timer); resolve(); });
      });
    }
    return this.started;
  }
  // POWER până când televizorul spune starea dorită (want: true = pornit). Apăsăm doar cât spune sigur
  // starea opusă: cu starea necunoscută (de exemplu după o reconectare) POWER l-ar putea comuta înapoi.
  async _powerTo(want) {
    let presses = 0;
    for (let i = 0; i < this.timing.tries; i++) {
      if (await this.powerState() !== !want) break;
      await this.key(KEY.POWER);
      presses++;
      const outcome = await new Promise((resolve) => {
        if (this.started === want) { resolve('gata'); return; }
        const done = (v) => { clearTimeout(timer); this.off('start', onStart); this.off('closed', onClosed); resolve(v); };
        const onStart = (s) => { if (s === want) done('gata'); };
        const onClosed = () => done('închis');
        const timer = setTimeout(() => done('fără răspuns'), this.timing.confirmFor);
        this.on('start', onStart);
        this.on('closed', onClosed);
      });
      if (outcome === 'gata') return { presses, confirmed: true };
      if (outcome === 'închis') break; // televizorul a închis legătura (se aprinde / se stinge): nu mai apăsăm orbește
    }
    return { presses, confirmed: this.started === want };
  }

  // întoarce ce a văzut și ce a făcut, pentru jurnal:
  // { state: true | false | undefined, key: 'POWER' | 'WAKEUP', presses, confirmed }
  async wake() {
    const state = await this.powerState();
    if (state === false) return { state, key: 'POWER', ...(await this._powerTo(true)) };
    await this.key(KEY.WAKEUP);
    return { state, key: 'WAKEUP' };
  }
  async standby() {
    const state = await this.powerState();
    if (state === true) return { state, key: 'POWER', ...(await this._powerTo(false)) };
    if (state !== false) return this.key(KEY.POWER);
  }

  // Deschide o aplicație după adresa ei (ex. trully://open), ca un link apăsat pe televizor.
  async launch(url) {
    await this._settled();
    this._send([[90, [[1, url]]]]); // RemoteAppLinkLaunchRequest
  }

  volumeUp(times) { return this.key(KEY.VOLUME_UP, times); }
  volumeDown(times) { return this.key(KEY.VOLUME_DOWN, times); }
  toggleMute() { return this.key(KEY.VOLUME_MUTE); }

  close() {
    // end(): ce a rămas de trimis (ultima tastă) pleacă întâi; distrus oricum după o secundă
    const s = this.socket;
    if (s) {
      try { s.end(); } catch (_) {}
      setTimeout(() => { try { s.destroy(); } catch (_) {} }, 1000).unref?.();
    }
    this.socket = null;
    this.ready = null;
  }
}

module.exports = { TvRemote, startPairing, makeIdentity, _test: { encode, decode, varint, framer, remoteErrorCode } };
