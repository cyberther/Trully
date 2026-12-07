// Serverul local: telecomanda de pe telefon și fișierele cerute de televizor (pe intervale de octeți).
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MediaServer } = require('../src/server');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const TOKEN = 'a'.repeat(32);

// un server cu o telecomandă falsă; stateDelay: cât durează să se pregătească starea
async function start({ stateDelay = 0 } = {}) {
  const phone = { stateCalls: 0, n: 0, commands: [] };
  const server = new MediaServer(() => {});
  server.remote = {
    token: () => TOKEN, page: () => null, art: async () => null,
    state: async () => { phone.stateCalls++; await wait(stateDelay); return { n: phone.n }; },
    command: async (d) => { phone.commands.push(d); return { ok: true }; },
  };
  const port = await server.start(0);
  return { server, port, phone };
}

// o cerere scrisă de mână, în bucățile date (ca pachetele de pe rețea)
function rawRequest(port, parts) {
  return new Promise((resolve, reject) => {
    const s = net.connect(port, '127.0.0.1');
    let out = '';
    s.on('data', (d) => { out += d; });
    s.on('end', () => resolve(out));
    s.on('error', reject);
    s.on('connect', async () => {
      for (const p of parts) { s.write(p); await wait(60); }
    });
  });
}

function post(port, body, split) {
  const head = `POST /r/${TOKEN}/cmd HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n`;
  return rawRequest(port, split == null ? [head, body] : [head, body.subarray(0, split), body.subarray(split)]);
}

test('telecomanda: starea ajunge pe telefon de fiecare dată când se schimbă', async () => {
  const { server, port, phone } = await start();
  try {
    const events = [];
    const req = http.get({ port, path: `/r/${TOKEN}/events` }, (res) => res.on('data', (d) => events.push(String(d))));
    await wait(300);
    phone.n = 1; await wait(600);
    phone.n = 2; await wait(600);
    req.destroy();
    assert.strictEqual(events.filter((e) => e.startsWith('data')).length, 3);
  } finally { server.stop(); }
});

test('telecomanda: un telefon care pleacă chiar la conectare nu lasă verificarea pornită', async () => {
  const { server, port, phone } = await start({ stateDelay: 150 });
  try {
    const s = net.connect(port, '127.0.0.1', () => {
      s.write(`GET /r/${TOKEN}/events HTTP/1.1\r\nHost: x\r\n\r\n`);
      setTimeout(() => s.destroy(), 50); // pleacă în timp ce se pregătește prima stare
    });
    await wait(500);
    const after = phone.stateCalls;
    await wait(1500);
    assert.strictEqual(phone.stateCalls - after, 0, 'starea nu se mai cere pentru un telefon plecat');
  } finally { server.stop(); }
});

test('telecomanda: diacriticele rămân întregi când comanda sosește în mai multe pachete', async () => {
  const { server, port, phone } = await start();
  try {
    const body = Buffer.from(JSON.stringify({ action: 'playFile', value: 'D:\\Filme\\Ștefan cel Mare (1975).mkv' }));
    const split = body.indexOf(Buffer.from('Ș')) + 1; // între cei doi octeți ai lui „Ș”
    const reply = await post(port, body, split);
    assert.match(reply, /^HTTP\/1\.1 200/);
    assert.strictEqual(phone.commands[0].value, 'D:\\Filme\\Ștefan cel Mare (1975).mkv');
  } finally { server.stop(); }
});

test('telecomanda: limita de 16 KB se măsoară în octeți', async () => {
  const { server, port, phone } = await start();
  try {
    // 9000 de „Ș”: sub 16384 de caractere, dar 18000 de octeți
    const body = Buffer.from(JSON.stringify({ action: 'playFile', value: 'Ș'.repeat(9000) }));
    const reply = await post(port, body);
    assert.match(reply, /^HTTP\/1\.1 413/);
    assert.strictEqual(phone.commands.length, 0);
  } finally { server.stop(); }
});

test('fișierul pentru televizor: intervalele de octeți', async (t) => {
  const { server, port } = await start();
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'trully-srv-')), 'film.mp4');
  fs.writeFileSync(file, Buffer.alloc(1000));
  t.after(() => { server.stop(); fs.rmSync(path.dirname(file), { recursive: true, force: true }); });
  const token = server.register({ file, contentType: 'video/mp4' });
  const get = (range) => new Promise((resolve) => http.get({ port, path: `/v/${token}/file`, headers: range ? { Range: range } : {} }, (res) => {
    let n = 0;
    res.on('data', (d) => { n += d.length; });
    res.on('end', () => resolve([res.statusCode, res.headers['content-range'] || '', n]));
  }));
  assert.deepStrictEqual(await get(null), [200, '', 1000]);
  assert.deepStrictEqual(await get('bytes=0-'), [206, 'bytes 0-999/1000', 1000]);
  assert.deepStrictEqual(await get('bytes=100-199'), [206, 'bytes 100-199/1000', 100]);
  assert.deepStrictEqual(await get('bytes=-100'), [206, 'bytes 900-999/1000', 100]);
  assert.deepStrictEqual(await get('bytes=900-5000'), [206, 'bytes 900-999/1000', 100]);
  assert.deepStrictEqual(await get('bytes=1000-'), [416, 'bytes */1000', 0]);
  assert.deepStrictEqual(await get('bytes=10-5'), [416, 'bytes */1000', 0]);
  assert.deepStrictEqual(await get('bytes=-0'), [416, 'bytes */1000', 0]);
});
