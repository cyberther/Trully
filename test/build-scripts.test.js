// Scripturile de build: installerul nu atinge fișiere din afara lui și nu descarcă ce nu folosește;
// testul de pornire (smoke) citește tot ce scrie aplicația înainte să decidă.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const pkg = require('../package.json');

test('npm run dist nu reface iconițele (ar rescrie fișiere din git și din proiectul de televizor alăturat)', () => {
  for (const s of [pkg.scripts.dist, pkg.scripts['dist:mac']]) assert.doesNotMatch(s, /make-icon/);
  // iconițele sunt deja în proiect; le reface doar „npm run icon”
  for (const f of ['build/icon.png', 'build/icon-mac.png', 'src/renderer/icon.png', 'src/remote/icon-192.png', 'src/remote/icon-512.png']) {
    assert.ok(fs.existsSync(path.join(ROOT, f)), f + ' lipsește');
  }
  assert.match(pkg.scripts.icon, /make-icon/);
});

test('npm run dist nu descarcă mpv: nu intră în installer (Trully îl descarcă la prima folosire)', () => {
  assert.doesNotMatch(pkg.scripts.dist, /fetch-mpv/);
  const packaged = JSON.stringify([pkg.build.files, pkg.build.extraResources, pkg.build.win, pkg.build.mac]);
  assert.doesNotMatch(packaged, /vendor\/mpv/);
});

// o „aplicație” care scrie mult (ca jurnalul real), apoi linia finală, și iese imediat după ea.
// Ca Trully (main.js, smokeTest): iese abia după ce linia finală a plecat; pe macOS scrierea în pipe e
// asincronă, iar process.exit() chemat imediat taie ce n-a plecat încă (așa pica testul în CI pe Mac).
function fakeApp(code, lines = 20000) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trully-smoke-'));
  const file = path.join(dir, 'app.js');
  fs.writeFileSync(file, `
    for (let i = 0; i < ${lines}; i++) process.stdout.write('[smoke] ok   modulul ' + i + ' ' + 'x'.repeat(80) + '\\n');
    process.stdout.write('[smoke] done 10/10\\n', () => process.exit(${code}));
  `);
  return file;
}
const smoke = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'scripts/smoke.js'), ...args], { encoding: 'utf8', maxBuffer: 64 << 20 });

test('smoke: linia finală venită la sfârșitul unui jurnal lung e citită (testul trece)', () => {
  const app = fakeApp(0);
  for (let i = 0; i < 5; i++) {
    const r = smoke(process.execPath, app);
    assert.strictEqual(r.status, 0, r.stdout.split('\n').slice(-3).join('\n'));
  }
});

test('smoke: aplicația care iese cu eroare pică testul', () => {
  const r = smoke(process.execPath, fakeApp(3, 10));
  assert.strictEqual(r.status, 1);
});

test('smoke: executabil lipsă: mesaj clar și cod 1, fără eroare neprinsă', () => {
  const r = smoke(path.join(os.tmpdir(), 'nu-exista', 'Trully.exe'));
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /\[smoke\] nu pot porni aplicația/);
  assert.doesNotMatch(r.stderr, /Unhandled|node:internal|at /);
});
