const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { TrullyTvSession } = require('../src/trullytv-session');

// un televizor de probă: ține minte ce comenzi și ce încărcări primește
async function fakeTv() {
  const got = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      got.push({ path: req.url, body: body ? JSON.parse(body) : null });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ playerState: 'PLAYING', currentTime: 0 }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { got, server, device: { address: '127.0.0.1', port: server.address().port } };
}

const subs = (got) => got.filter((g) => g.path === '/cmd' && g.body.action === 'subtitle').map((g) => g.body.value);

test('Trully TV: subtitrarea text din film merge la televizor ca pistă din fișier, fără fișiere separate', async () => {
  const tv = await fakeTv();
  try {
    const s = new TrullyTvSession(tv.device, 't');
    await s.load({ contentId: 'http://pc/v/x/file', metadata: { title: 'Film' }, tracks: [], tvApp: { audioIndex: 0, embeddedSubtitle: 3 } });
    const load = tv.got.find((g) => g.path === '/load').body;
    assert.deepStrictEqual(load.subtitle, { kind: 'embedded', index: 3 });
    assert.deepStrictEqual(load.externalSubs, []);

    await s.setTracks([]); // doar aspectul trimis din nou: pista din fișier rămâne
    await s.setEmbedded(5);
    await s.setEmbedded(null);
    await s.setTracks([2]);
    await s.setTracks([]); // după o pistă separată, „nicio pistă” înseamnă chiar niciuna
    assert.deepStrictEqual(subs(tv.got), [
      { kind: 'embedded', index: 3 }, { kind: 'embedded', index: 5 }, { kind: 'none' },
      { kind: 'external', id: '2' }, { kind: 'none' },
    ]);
  } finally { tv.server.close(); }
});
