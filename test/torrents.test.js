// Motorul de torente, legat direct de o sursă locală (fără DHT, trackere sau internet).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const net = require('net');
const { TorrentEngine, encryptionWithFallback, loadWebTorrent } = require('../src/torrents');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, ms) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) return false;
    await wait(50);
  }
  return true;
}

test('oprirea episodului vecin nu blochează descărcarea celui rămas', { timeout: 60000 }, async (t) => {
  const { default: WebTorrent } = await import(pathToFileURL(require.resolve('webtorrent')).href);
  const quiet = { dht: false, tracker: false, lsd: false, utp: false, natUpnp: false, natPmp: false, webSeeds: false };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trully-test-'));
  const show = path.join(root, 'show');
  const dir = path.join(root, 'dl');
  fs.mkdirSync(show);
  fs.mkdirSync(dir);
  for (const n of [1, 2]) fs.writeFileSync(path.join(show, `E0${n}.mkv`), crypto.randomBytes((6 << 20) + 12345 * n));

  // viteza limitată, ca să prindem primul episod aproape gata și al doilea neînceput
  const seeder = new WebTorrent({ ...quiet, uploadLimit: 2 << 20 });
  const client = new WebTorrent(quiet);
  t.after(async () => {
    await new Promise((r) => client.destroy(r));
    await new Promise((r) => seeder.destroy(r));
    fs.rmSync(root, { recursive: true, force: true });
  });
  const seed = await new Promise((r) => seeder.seed(show, { announce: [], pieceLength: 1 << 18 }, r));

  const engine = new TorrentEngine({ dir });
  engine.current = client;
  engine.clientPromise = Promise.resolve(client);
  const torrent = client.add(Buffer.from(seed.torrentFile), { path: dir, deselect: true });
  await new Promise((r) => torrent.once('ready', r));
  torrent.files.forEach((f) => f.deselect());
  torrent.addPeer(`127.0.0.1:${seeder.torrentPort}`);

  const [first, second] = torrent.files;
  await engine.download(torrent.infoHash, 0);
  await engine.download(torrent.infoHash, 1);
  assert.ok(await until(() => first.progress > 0.8, 20000), 'primul episod nu avansează');
  await engine.stopDownload(torrent.infoHash, 0);
  assert.ok(await until(() => second.progress >= 1, 20000), `al doilea episod s-a blocat la ${Math.round(second.progress * 100)}%`);
});

// O sursă și Trully legați printr-un releu care vede ce trece pe fir. 0 = fără criptare, 1 = preferată.
test('criptare preferată: merge și cu surse fără criptare, iar cu celelalte nu trimite în clar', { timeout: 90000 }, async (t) => {
  const { default: WebTorrent } = await import(pathToFileURL(require.resolve('webtorrent')).href);
  await encryptionWithFallback();
  const quiet = { dht: false, tracker: false, lsd: false, utp: false, natUpnp: false, natPmp: false, webSeeds: false };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trully-enc-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const film = path.join(root, 'film.mkv');
  fs.writeFileSync(film, crypto.randomBytes((1 << 20) + 321));

  for (const theirs of [0, 1]) {
    const seeder = new WebTorrent({ ...quiet, secure: theirs });
    const client = new WebTorrent({ ...quiet, secure: 1 });
    const sockets = new Set();
    const seen = [];
    const relay = net.createServer((a) => {
      const b = net.connect(seeder.torrentPort, '127.0.0.1');
      for (const [x, y] of [[a, b], [b, a]]) {
        sockets.add(x);
        x.on('data', (d) => { seen.push(d); y.write(d); });
        x.on('error', () => y.destroy());
        x.on('close', () => y.destroy());
      }
    });
    try {
      const seed = await new Promise((r) => seeder.seed(film, { announce: [], pieceLength: 1 << 18 }, r));
      await new Promise((r) => relay.listen(0, '127.0.0.1', r));
      const torrent = client.add(Buffer.from(seed.torrentFile), { path: fs.mkdtempSync(path.join(root, 'dl-')) });
      await new Promise((r) => torrent.once('ready', r));
      torrent.addPeer(`127.0.0.1:${relay.address().port}`);
      assert.ok(await until(() => torrent.progress >= 1, 30000), `sursa ${theirs}: doar ${Math.round(torrent.progress * 100)}%`);
      const plain = Buffer.concat(seen).includes('BitTorrent protocol');
      assert.equal(plain, theirs === 0, `sursa ${theirs}: trafic ${plain ? 'în clar' : 'criptat'}`);
    } finally {
      await new Promise((r) => client.destroy(r));
      await new Promise((r) => seeder.destroy(r));
      for (const s of sockets) s.destroy();
      relay.close();
    }
  }
});

// ---------- Pauza pentru VPN: nimic nu pleacă în rețea cât VPN-ul e oprit ----------

const http = require('http');
const dgram = require('dgram');

test('VPN oprit: pauza nu anunță trackerele și oprește DHT-ul; reluarea le pornește din nou', { timeout: 60000 }, async (t) => {
  const { default: WebTorrent } = await import(pathToFileURL(require.resolve('webtorrent')).href);
  const quiet = { lsd: false, utp: false, natUpnp: false, natPmp: false, webSeeds: false };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trully-vpn-'));
  fs.writeFileSync(path.join(root, 'film.mkv'), crypto.randomBytes(1 << 20));

  const events = [];
  const tracker = http.createServer((req, res) => {
    events.push(new URL(req.url, 'http://x').searchParams.get('event') || 'periodic');
    res.end('d8:intervali1800e5:peerslee');
  });
  await new Promise((r) => tracker.listen(0, '127.0.0.1', r));
  // un nod DHT fals: vedem ce primește
  const dhtPackets = [];
  const node = dgram.createSocket('udp4');
  node.on('message', (m) => dhtPackets.push(m));
  await new Promise((r) => node.bind(0, '127.0.0.1', r));

  const seeder = new WebTorrent({ ...quiet, dht: false, tracker: false });
  const client = new WebTorrent({ ...quiet, dht: { bootstrap: [] } });
  t.after(async () => {
    await new Promise((r) => client.destroy(r));
    await new Promise((r) => seeder.destroy(r));
    tracker.close();
    node.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  await new Promise((r) => client.dht.listening ? r() : client.dht.once('listening', r));
  const seed = await new Promise((r) => seeder.seed(path.join(root, 'film.mkv'), { announce: [], pieceLength: 1 << 18 }, r));
  const engine = new TorrentEngine({ dir: path.join(root, 'dl') });
  engine.current = client;
  engine.clientPromise = Promise.resolve(client);
  const torrent = client.add(Buffer.from(seed.torrentFile), { path: path.join(root, 'dl'), announce: [`http://127.0.0.1:${tracker.address().port}/announce`] });
  await new Promise((r) => torrent.once('ready', r));
  assert.ok(await until(() => events.includes('started'), 5000), 'trackerul a primit anunțul de pornire');

  await engine.pauseAll();
  const before = events.length;
  client.dht.addNode({ host: '127.0.0.1', port: node.address().port });
  await wait(800);
  assert.deepStrictEqual(events.slice(before), [], 'niciun anunț la tracker cât VPN-ul e oprit');
  assert.strictEqual(dhtPackets.length, 0, 'nimic trimis prin DHT cât VPN-ul e oprit');
  await assert.rejects(engine.open('magnet:?xt=urn:btih:' + 'b'.repeat(40)), (e) => e.code === 'OFFLINE');

  await engine.resumeAll();
  assert.ok(await until(() => events.slice(before).includes('started'), 5000), 'trackerul e anunțat din nou la reluare');
  client.dht.addNode({ host: '127.0.0.1', port: node.address().port });
  assert.ok(await until(() => dhtPackets.length > 0, 5000), 'DHT-ul trimite din nou după reluare');
  assert.strictEqual(torrent.paused, false);
});

// ---------- Clientul WebTorrent căzut ----------

test('un client WebTorrent închis de o eroare e înlocuit, nu blochează aplicația', { timeout: 30000 }, async (t) => {
  const { default: WebTorrent } = await import(pathToFileURL(require.resolve('webtorrent')).href);
  const offline = { dht: false, tracker: false, lsd: false, utp: false, natUpnp: false, natPmp: false, webSeeds: false };
  const dead = new WebTorrent(offline);
  await new Promise((r) => dead.destroy(r));
  const engine = new TorrentEngine({ dir: os.tmpdir(), clientOptions: offline });
  engine.current = dead;
  engine.clientPromise = Promise.resolve(dead);
  t.after(() => engine.destroy());
  const fresh = await engine.client();
  assert.notStrictEqual(fresh, dead);
  assert.ok(!fresh.destroyed);
  await assert.rejects(engine.open('magnet:?xt=urn:btih:' + 'c'.repeat(40), { timeoutMs: 300 }), /timeout/);
});

test('după destroy(), motorul pornește un client nou', { timeout: 30000 }, async () => {
  const offline = { dht: false, tracker: false, lsd: false, utp: false, natUpnp: false, natPmp: false, webSeeds: false };
  const engine = new TorrentEngine({ dir: os.tmpdir(), clientOptions: offline });
  const first = await engine.client();
  await engine.destroy();
  const second = await engine.client();
  assert.notStrictEqual(second, first);
  assert.ok(!second.destroyed);
  await engine.destroy();
});

// ---------- Bufferul se măsoară de la citirea cea mai din urmă ----------

const { PassThrough } = require('stream');
// un torrent fals cu 100 de bucăți de 1000 de octeți; have: bucățile descărcate
function fakeTorrent(have) {
  const file = { offset: 0, length: 100 * 1000, progress: have.size / 100, createReadStream: ({ start, end }) => {
    const s = new PassThrough();
    if (have.has(Math.floor(start / 1000))) s.write(Buffer.alloc(500)); // ce e descărcat se citește imediat
    if (end != null && have.has(Math.floor(end / 1000))) s.end(); // o citire până la o adresă dată se încheie
    return s; // restul așteaptă bucățile
  } };
  return { pieceLength: 1000, files: [file], bitfield: { get: (i) => have.has(i) }, critical() {}, destroyed: false };
}

test('citirea indexului de la final nu face bufferul să pară plin', async () => {
  const engine = new TorrentEngine({ dir: os.tmpdir() });
  const t = fakeTorrent(new Set([98, 99])); // doar finalul (indexul MKV) e descărcat
  engine.torrent = async () => t;
  const film = engine.readStream(t, t.files[0], 'h', 0, 0, undefined);
  film.resume();
  const index = engine.readStream(t, t.files[0], 'h', 0, 98000, 99999);
  index.resume();
  await wait(50);
  assert.strictEqual(await engine.bufferedAhead('h'), 0);
  film.destroy();
});

test('bufferul ține de citirea cea mai din urmă cât sunt deschise mai multe', async () => {
  const engine = new TorrentEngine({ dir: os.tmpdir() });
  const have = new Set([10, 11, 12, 50, 51, 52, 53, 54, 55]);
  const t = fakeTorrent(have);
  engine.torrent = async () => t;
  const behind = engine.readStream(t, t.files[0], 'h', 0, 10000, undefined);
  const ahead = engine.readStream(t, t.files[0], 'h', 0, 50000, undefined);
  await wait(50);
  // „behind” a citit 500 de octeți din bucata 10, „ahead” din bucata 50
  assert.strictEqual(await engine.bufferedAhead('h'), 3 * 1000);
  behind.destroy();
  await wait(50);
  assert.strictEqual(await engine.bufferedAhead('h'), 6 * 1000, 'după închidere contează doar citirea rămasă');
  ahead.destroy();
  await wait(50);
  assert.strictEqual(await engine.bufferedAhead('h'), 6 * 1000, 'fără citiri deschise: ultima poziție cunoscută');
});

test('biblioteca WebTorrent se încarcă o singură dată, fără să pornească un client', async () => {
  const first = loadWebTorrent();
  assert.strictEqual(loadWebTorrent(), first, 'a doua cerere primește aceeași încărcare');
  const WebTorrent = await first;
  assert.strictEqual(typeof WebTorrent, 'function');
  // clientul pornit după încărcare folosește aceeași bibliotecă
  const eng = new TorrentEngine({ dir: os.tmpdir(), clientOptions: { dht: false, tracker: false, lsd: false, natUpnp: false, natPmp: false } });
  const client = await eng.client();
  assert.ok(client instanceof WebTorrent);
  await new Promise((r) => client.destroy(r));
});
