// Telecomanda Android TV față de un televizor simulat: server TLS local care vorbește același protocol.
const test = require('node:test');
const assert = require('node:assert');
const tls = require('tls');
const { TvRemote, startPairing, makeIdentity, _test } = require('../src/tvremote');
const { encode, decode, varint } = _test;

const frame = (msg) => Buffer.concat([varint(msg.length), msg]);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const client = makeIdentity();
const server = makeIdentity();

// televizorul simulat: onConn(socket, mesajele primite) pentru fiecare conexiune
function fakeTv(onConn) {
  const srv = tls.createServer({ cert: server.cert, key: server.key, requestCert: true, rejectUnauthorized: false }, (s) => {
    const got = [];
    s.on('error', () => {});
    s.on('data', _test.framer((m) => got.push(decode(m))));
    onConn(s, got);
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve(srv)));
}
// telecomanda e gata: configurare, activ, apoi (opțional) starea pornit / standby
function handshake(s, started, delay = 0) {
  s.write(frame(encode([[1, [[1, 622]]]])));
  setTimeout(() => s.write(frame(encode([[2, [[1, 622]]]]))), 20);
  if (started != null) setTimeout(() => s.write(frame(encode([[40, [[1, started]]]]))), 40 + delay);
}
const keysSent = (got) => got.filter((m) => m[10]).map((m) => decode(m[10][0])[1][0]);

test('un mesaj stricat de la televizor nu ajunge eroare prinsă (fereastră pe calculator)', async () => {
  const uncaught = [];
  const onUncaught = (e) => uncaught.push(e);
  process.on('uncaughtException', onUncaught);
  const srv = await fakeTv((s) => s.write(frame(Buffer.from([0x0b])))); // câmp de tip 3: necunoscut
  try {
    const r = new TvRemote('127.0.0.1', client, srv.address().port);
    await assert.rejects(r.connect(), (e) => e.code === 'BAD_MESSAGE');
    await wait(50);
    assert.deepStrictEqual(uncaught, []);
  } finally {
    process.off('uncaughtException', onUncaught);
    srv.close();
  }
});

test('framer: mesajul stricat e raportat, cele bune de după merg mai departe', () => {
  const ok = [];
  const bad = [];
  const feed = _test.framer((m) => ok.push(decode(m)), (e) => bad.push(e));
  feed(Buffer.concat([frame(Buffer.from([0x0b])), frame(encode([[2, 200]]))]));
  assert.strictEqual(bad.length, 1);
  assert.deepStrictEqual(ok, [{ 2: [200] }]);
});

test('doar refuzul televizorului înseamnă „neasociat”, nu orice cădere de rețea', () => {
  const code = (message, c) => _test.remoteErrorCode(Object.assign(new Error(message), { code: c }));
  assert.strictEqual(code('read ECONNRESET', 'ECONNRESET'), 'NOT_PAIRED');
  assert.strictEqual(code('alert certificate unknown'), 'NOT_PAIRED');
  assert.strictEqual(code('socket hang up', 'ECONNRESET'), 'NOT_PAIRED');
  assert.strictEqual(code('read ETIMEDOUT', 'ETIMEDOUT'), 'ETIMEDOUT');
  assert.strictEqual(code('connect EHOSTUNREACH 192.168.1.20:6466', 'EHOSTUNREACH'), 'EHOSTUNREACH');
  assert.strictEqual(code('read ENETUNREACH', 'ENETUNREACH'), 'ENETUNREACH');
});

test('standby după reconectare: starea veche „pornit” nu trimite POWER unui televizor deja stins', async () => {
  let n = 0;
  const conns = [];
  const srv = await fakeTv((s, got) => {
    conns.push({ s, got });
    n++;
    if (n === 1) handshake(s, true);          // prima dată: pornit
    else handshake(s, false, 300);            // după reconectare: în standby, spus puțin mai târziu
  });
  try {
    const r = new TvRemote('127.0.0.1', client, srv.address().port);
    assert.strictEqual(await r.powerState(), true);
    const closed = new Promise((res) => r.once('closed', res));
    conns[0].s.destroy();
    await closed;
    await r.standby();
    await wait(200);
    assert.deepStrictEqual(keysSent(conns[1].got), [], 'televizorul era stins: POWER l-ar fi aprins');
    r.close();
  } finally {
    srv.close();
  }
});

// Televizorul simulat care ține minte dacă e pornit și răspunde la POWER (câmpul 10, tasta 26) cu noua stare.
// ignore: câte apăsări POWER ignoră (Sony ignoră uneori tasta: imediat după conectare sau cât se trezește).
function powerTv({ on, ignore = 0, quietMs = 0 }) {
  const tv = { on, presses: [], connectedAt: 0 };
  tv.ready = fakeTv((s, got) => {
    tv.connectedAt = Date.now();
    handshake(s, tv.on);
    const seen = new Set();
    const timer = setInterval(() => {
      got.forEach((m, i) => {
        if (seen.has(i) || !m[10]) return;
        seen.add(i);
        const k = decode(m[10][0]);
        if (k[1][0] !== 26) return;
        tv.presses.push(Date.now() - tv.connectedAt);
        if (tv.presses.length <= ignore || Date.now() - tv.connectedAt < quietMs) return; // ignorată
        tv.on = !tv.on;
        s.write(frame(encode([[40, [[1, tv.on]]]])));
      });
    }, 10);
    s.on('close', () => clearInterval(timer));
  });
  return tv;
}
const opts = { settle: 150, confirmFor: 400 };

test('aprinderea: televizorul ignoră prima apăsare POWER → Trully mai apasă o dată și vede că s-a aprins', async () => {
  const tv = powerTv({ on: false, ignore: 1 });
  const srv = await tv.ready;
  try {
    const r = new TvRemote('127.0.0.1', client, srv.address().port, opts);
    const w = await r.wake();
    assert.strictEqual(tv.on, true);
    assert.strictEqual(tv.presses.length, 2);
    assert.deepStrictEqual({ state: w.state, key: w.key, confirmed: w.confirmed }, { state: false, key: 'POWER', confirmed: true });
    r.close();
  } finally { srv.close(); }
});

test('aprinderea reușită din prima: o singură apăsare (a doua l-ar stinge la loc)', async () => {
  const tv = powerTv({ on: false });
  const srv = await tv.ready;
  try {
    const r = new TvRemote('127.0.0.1', client, srv.address().port, opts);
    await r.wake();
    await wait(600);
    assert.strictEqual(tv.on, true);
    assert.strictEqual(tv.presses.length, 1);
    r.close();
  } finally { srv.close(); }
});

test('stingerea: apasă până când televizorul spune standby, cel mult de 3 ori', async () => {
  const tv = powerTv({ on: true, ignore: 1 });
  const srv = await tv.ready;
  try {
    const r = new TvRemote('127.0.0.1', client, srv.address().port, opts);
    await r.standby();
    assert.strictEqual(tv.on, false);
    assert.strictEqual(tv.presses.length, 2);
    r.close();
  } finally { srv.close(); }
});

test('un televizor care nu răspunde deloc la POWER primește cel mult 3 apăsări', async () => {
  const tv = powerTv({ on: false, ignore: 99 });
  const srv = await tv.ready;
  try {
    const r = new TvRemote('127.0.0.1', client, srv.address().port, opts);
    const w = await r.wake();
    assert.strictEqual(tv.presses.length, 3);
    assert.strictEqual(w.confirmed, false);
    r.close();
  } finally { srv.close(); }
});

test('prima tastă pe o conexiune nouă pleacă abia după pauza de așezare (imediat, televizorul o ignoră)', async () => {
  const tv = powerTv({ on: false, quietMs: 120 });
  const srv = await tv.ready;
  try {
    const r = new TvRemote('127.0.0.1', client, srv.address().port, opts);
    await r.wake();
    assert.ok(tv.presses[0] >= 140, `prima apăsare la ${tv.presses[0]} ms de la conectare`);
    assert.strictEqual(tv.on, true);
    assert.strictEqual(tv.presses.length, 1);
    r.close();
  } finally { srv.close(); }
});

test('asocierea refuzată de televizor închide conexiunea', async () => {
  let serverClosed;
  const done = new Promise((res) => { serverClosed = res; });
  const srv = await fakeTv((s) => {
    s.on('close', serverClosed);
    s.once('data', () => s.write(frame(encode([[1, 2], [2, 400]]))));
  });
  try {
    await assert.rejects(startPairing('127.0.0.1', client, srv.address().port), (e) => e.status === 400);
    const t = await Promise.race([done.then(() => 'închisă'), wait(1500).then(() => 'încă deschisă')]);
    assert.strictEqual(t, 'închisă');
  } finally {
    srv.close();
  }
});
