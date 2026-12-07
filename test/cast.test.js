// Chromecast: o problemă de rețea nu rupe sesiunea; ne reconectăm și ne alăturăm filmului care rulează.
const test = require('node:test');
const assert = require('node:assert');
const EventEmitter = require('events');
const { DefaultMediaReceiver } = require('castv2-client');
const { CastSession } = require('../src/cast');

// Un Chromecast simulat: tv.online (răspunde în rețea), tv.appRunning (aplicația de redare e pornită)
function fakeTv() {
  const tv = { online: true, appRunning: false, connects: 0, loads: 0, clients: [] };
  class FakePlayer extends EventEmitter {
    constructor() { super(); this.media = { currentSession: null, sessionRequest: (d, cb) => cb(null, {}) }; }
    getStatus(cb) { this.media.currentSession = { mediaSessionId: 1 }; cb(null, { playerState: 'PLAYING', currentTime: 42 }); }
    load(media, opts, cb) { tv.loads++; cb(null, { playerState: 'PLAYING' }); }
    play(cb) { cb(null, { playerState: 'PLAYING' }); }
    pause(cb) { cb(null, { playerState: 'PAUSED' }); }
  }
  class FakeClient extends EventEmitter {
    connect(opts, cb) {
      tv.connects++;
      tv.clients.push(this);
      if (tv.online) setImmediate(cb);
      else setImmediate(() => this.emit('error', new Error('connect ECONNREFUSED')));
    }
    launch(App, cb) { tv.appRunning = true; cb(null, (tv.player = new FakePlayer())); }
    getSessions(cb) {
      if (tv.hangSessions && tv.connects > 1) return; // conexiunea merge, dar televizorul nu răspunde
      cb(null, tv.appRunning ? [{ appId: DefaultMediaReceiver.APP_ID, transportId: 't1' }] : []);
    }
    join(app, App, cb) { cb(null, (tv.player = new FakePlayer())); }
    getVolume(cb) { cb(null, { level: 0.5 }); }
    stop(player, cb) { tv.appRunning = false; cb(null); }
    close() { this.closed = true; }
  }
  // rețeaua cade: conexiunea curentă dă eroare (ca la „Device timeout” după 15 s fără răspuns)
  tv.dropNetwork = () => { tv.online = false; tv.clients[tv.clients.length - 1].emit('error', new Error('Device timeout')); };
  tv.Client = FakeClient;
  return tv;
}

const device = { name: 'Sufragerie', address: '192.168.1.20', port: 8009 };

test('Wi-Fi căzut câteva secunde: ne reconectăm la filmul care rulează, fără să-l reîncărcăm', async () => {
  const tv = fakeTv();
  const s = new CastSession(device, { Client: tv.Client, reconnectFor: 20000 });
  const events = [];
  for (const e of ['reconnecting', 'reconnected', 'closed']) s.on(e, () => events.push(e));
  await s.connect();
  await s.load({}, {});
  tv.dropNetwork();
  assert.deepStrictEqual(events, ['reconnecting']);
  assert.strictEqual(s.closed, false, 'sesiunea nu se închide la prima problemă');
  await assert.rejects(s.status(), 'starea periodică eșuează pe loc cât ne reconectăm');
  setTimeout(() => { tv.online = true; }, 1500); // rețeaua revine
  await s.reconnecting;
  assert.deepStrictEqual(events, ['reconnecting', 'reconnected']);
  assert.strictEqual(tv.loads, 1, 'filmul nu se reîncarcă');
  assert.strictEqual((await s.status()).currentTime, 42);
  await s.pause();
});

test('o comandă dată cât ne reconectăm așteaptă reconectarea', async () => {
  const tv = fakeTv();
  const s = new CastSession(device, { Client: tv.Client, reconnectFor: 20000 });
  await s.connect();
  tv.dropNetwork();
  setTimeout(() => { tv.online = true; }, 500);
  const st = await s.play();
  assert.strictEqual(st.playerState, 'PLAYING');
});

test('aplicația de pe televizor închisă între timp: sesiunea se termină (nu ne alăturăm la nimic)', async () => {
  const tv = fakeTv();
  const s = new CastSession(device, { Client: tv.Client, reconnectFor: 20000 });
  let closedWith = null;
  s.on('closed', (e) => { closedWith = e.message; });
  await s.connect();
  tv.dropNetwork();
  tv.appRunning = false;
  tv.online = true;
  await s.reconnecting;
  assert.ok(s.closed);
  assert.match(closedWith, /s-a închis/);
});

test('rețeaua nu revine în timp: abia atunci televizorul e deconectat', async () => {
  const tv = fakeTv();
  const s = new CastSession(device, { Client: tv.Client, reconnectFor: 2500 });
  let closed = 0;
  s.on('closed', () => closed++);
  await s.connect();
  tv.dropNetwork();
  await s.reconnecting;
  assert.ok(s.closed);
  assert.strictEqual(closed, 1);
  assert.ok(tv.connects >= 2, 'a încercat să se reconecteze');
});

test('televizorul acceptă conexiunea dar nu răspunde: reconectarea nu se agață, comenzile nu așteaptă la nesfârșit', async () => {
  const tv = fakeTv();
  const s = new CastSession(device, { Client: tv.Client, reconnectFor: 2500, stepTimeout: 300 });
  let closed = 0;
  s.on('closed', () => closed++);
  await s.connect();
  tv.hangSessions = true;
  tv.dropNetwork();
  tv.online = true;
  const t0 = Date.now();
  await assert.rejects(s.play());
  assert.ok(Date.now() - t0 < 6000, 'comanda renunță odată cu reconectarea');
  assert.ok(s.closed);
  assert.strictEqual(closed, 1);
});

test('aplicația închisă de utilizator (Back / Home): sesiunea se termină imediat, fără reconectare', async () => {
  const tv = fakeTv();
  const s = new CastSession(device, { Client: tv.Client, reconnectFor: 20000 });
  const events = [];
  for (const e of ['reconnecting', 'closed']) s.on(e, () => events.push(e));
  await s.connect();
  tv.player.emit('close');
  assert.deepStrictEqual(events, ['closed']);
});
