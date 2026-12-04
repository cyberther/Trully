// Motorul de torente, legat direct de o sursă locală (fără DHT, trackere sau internet).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const { TorrentEngine } = require('../src/torrents');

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
