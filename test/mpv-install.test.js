// Descărcarea lui mpv: o rețea care se blochează la mijloc nu lasă descărcarea agățată la nesfârșit.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { setMpvDir, installMpv } = require('../src/mpv-session');

const realFetch = global.fetch;
test.afterEach(() => { global.fetch = realFetch; });

test('descărcarea care nu mai primește nimic se oprește cu o eroare (se poate încerca din nou)', async () => {
  setMpvDir(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'trully-mpv-')), 'mpv'));
  // primul MB vine, apoi nimic: ca o conexiune înghețată
  global.fetch = async (_url, init = {}) => {
    const body = new ReadableStream({
      start(c) {
        c.enqueue(new Uint8Array(1 << 20));
        init.signal?.addEventListener('abort', () => c.error(init.signal.reason), { once: true });
      },
    });
    return { ok: true, status: 200, headers: new Headers({ 'content-length': String(34 << 20) }), body };
  };
  const t0 = Date.now();
  const result = await Promise.race([
    installMpv(() => {}, { idleTimeout: 300 }).then(() => 'gata', (e) => 'eroare: ' + e.message),
    new Promise((r) => setTimeout(() => r('agățată'), 3000)),
  ]);
  assert.match(result, /^eroare/);
  assert.ok(Date.now() - t0 < 3000);
});
