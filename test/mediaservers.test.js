// Jellyfin / Plex: verificarea dinaintea redării cere un singur octet, chiar dacă serverul trimite tot filmul.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MediaServers } = require('../src/mediaservers');

test('serverul ignoră cererea de un octet: Trully nu descarcă tot filmul degeaba', async () => {
  let sent = 0;
  const chunk = Buffer.alloc(1 << 20);
  const TOTAL = 64;
  const srv = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Length': TOTAL * chunk.length });
    let n = 0;
    const pump = () => {
      while (n < TOTAL && !res.destroyed) { n++; sent += chunk.length; if (!res.write(chunk)) return res.once('drain', pump); }
      res.end();
    };
    res.on('error', () => {});
    pump();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trully-ms-'));
    const ms = new MediaServers({ dir, secret: { encrypt: (s) => s, decrypt: (s) => s }, version: '1' });
    const s = ms.add({ kind: 'jellyfin', url: 'http://127.0.0.1:' + srv.address().port, userId: 'u', name: 'Acasă' }, 'tok');
    const file = 'trully:\\jellyfin\\' + s.id + '\\x\\Film (2020).mkv';
    s.items = [{ id: 'x', file, size: 1 }];
    const src = await ms.source(file);
    assert.strictEqual(src.length, TOTAL * chunk.length, 'lungimea vine din antet');
    await new Promise((r) => setTimeout(r, 1000));
    assert.ok(sent < TOTAL * chunk.length / 2, `citit ${Math.round(sent / 1048576)} MB din ${TOTAL}`);
  } finally {
    srv.close();
    srv.closeAllConnections();
  }
});
