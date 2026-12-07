// Setările: salvare completă, copie .bak și recuperare dintr-un trully.json stricat.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Store } = require('../src/store');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'trully-store-'));

test('salvează și citește înapoi', () => {
  const dir = tmpDir();
  const s = new Store(dir);
  s.data.positions['/filme/a.mkv'] = 42;
  s.flush();
  assert.strictEqual(new Store(dir).data.positions['/filme/a.mkv'], 42);
});

test('un trully.json stricat nu șterge datele: le ia din .bak și păstrează fișierul stricat', () => {
  const dir = tmpDir();
  const s = new Store(dir);
  s.data.positions['/filme/a.mkv'] = 42;
  s.flush();
  s.data.positions['/filme/b.mkv'] = 7;
  s.flush();
  fs.writeFileSync(path.join(dir, 'trully.json'), '{stricat');
  const again = new Store(dir);
  assert.strictEqual(again.data.positions['/filme/a.mkv'], 42);
  assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('trully.json.corrupt-')));
});

test('prima pornire: setările implicite', () => {
  const s = new Store(tmpDir());
  assert.strictEqual(s.settings.copyVideo, true);
  assert.deepStrictEqual(s.data.positions, {});
});

test('un trully.json care nu se poate citi (dar nu e stricat) rămâne pe loc', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, () => {
  const dir = tmpDir();
  const s = new Store(dir);
  s.data.positions['/filme/a.mkv'] = 42;
  s.flush();
  s.flush();
  const file = path.join(dir, 'trully.json');
  fs.chmodSync(file, 0o000);
  try {
    new Store(dir);
    assert.ok(fs.existsSync(file), 'fișierul bun nu trebuie mutat deoparte');
    assert.ok(!fs.readdirSync(dir).some((f) => f.startsWith('trully.json.corrupt-')));
  } finally { fs.chmodSync(file, 0o644); }
});

test('getPosition găsește aceeași cale cu altă literă (Windows) și vede scrierile noi', { skip: process.platform !== 'win32' }, () => {
  const s = new Store(tmpDir());
  s.setPosition('C:\\Filme\\A.mkv', 100, 7200);
  assert.strictEqual(s.getPosition('c:\\filme\\a.mkv').pos, 100);
  s.setPosition('C:\\Filme\\B.mkv', 200, 7200);
  assert.strictEqual(s.getPosition('c:\\filme\\b.mkv').pos, 200, 'indexul se reface după o scriere');
});

test('orice salvare anunță schimbarea (invalidează vederea bibliotecii)', () => {
  const s = new Store(tmpDir());
  let n = 0;
  s.onChange = () => n++;
  s.setPosition('/filme/a.mkv', 100, 7200);
  s.clearPosition('/filme/a.mkv');
  assert.strictEqual(n, 2);
});

// ---------- Închiderea ferestrei: implicit ieșire, nu rămâne lângă ceas ----------

test('prima pornire: închiderea ferestrei oprește Trully', () => {
  assert.strictEqual(new Store(tmpDir()).settings.keepInTray, false);
});

test('actualizare: cine avea „rămâi lângă ceas” salvat (vechiul implicit) trece o dată pe ieșire', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'trully.json'), JSON.stringify({ settings: { keepInTray: true, maxHeight: 2160 }, positions: {} }));
  const s = new Store(dir);
  assert.strictEqual(s.settings.keepInTray, false);
  assert.strictEqual(s.settings.maxHeight, 2160, 'restul setărilor rămâne');
});

test('cine pornește din nou „rămâi lângă ceas” după actualizare îl păstrează', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'trully.json'), JSON.stringify({ settings: { keepInTray: true }, positions: {} }));
  const s = new Store(dir);
  s.setSettings({ keepInTray: true });
  s.flush();
  assert.strictEqual(new Store(dir).settings.keepInTray, true);
});

// ---------- trully.json blocat de alt program (antivirus, backup) la pornire ----------

// readFileSync aruncă EBUSY pentru numele date, de `times` ori (Infinity = mereu)
function lockFiles(names, times = Infinity) {
  const original = fs.readFileSync;
  let left = times;
  fs.readFileSync = function (f, ...rest) {
    if (names.includes(path.basename(String(f))) && left > 0) {
      left--;
      throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
    }
    return original.call(this, f, ...rest);
  };
  return () => { fs.readFileSync = original; };
}
const quick = { readRetries: 3, retryDelay: 10 };

test('trully.json blocat, fără copie: nu e suprascris cu setările implicite', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'trully.json');
  fs.writeFileSync(file, JSON.stringify({ settings: { maxHeight: 2160 }, positions: {}, library: ['C:\\Filme'] }));
  const unlock = lockFiles(['trully.json', 'trully.json.bak']);
  let s;
  try { s = new Store(dir, quick); } finally { unlock(); }
  assert.strictEqual(s.readOnly, true);
  s.setSettings({ maxHeight: 720 });
  s.flush();
  s.flush();
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).library, ['C:\\Filme'], 'fișierul bun e neatins');
  assert.ok(!fs.existsSync(file + '.bak'), 'nici copia nu e înlocuită');
});

test('trully.json blocat doar o clipă: e citit după câteva încercări', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'trully.json'), JSON.stringify({ settings: { maxHeight: 2160 }, positions: {} }));
  const unlock = lockFiles(['trully.json'], 2);
  let s;
  try { s = new Store(dir, quick); } finally { unlock(); }
  assert.strictEqual(s.settings.maxHeight, 2160);
  assert.ok(!s.readOnly);
});

test('trully.json blocat, dar copia se poate citi: pornește din copie și salvează normal', () => {
  const dir = tmpDir();
  const s = new Store(dir);
  s.setSettings({ maxHeight: 2160 });
  s.flush();
  s.flush();
  const unlock = lockFiles(['trully.json']);
  let again;
  try { again = new Store(dir, quick); } finally { unlock(); }
  assert.strictEqual(again.settings.maxHeight, 2160);
  assert.ok(!again.readOnly);
});

// ---------- Aceeași cale cu alte majuscule (NAS) ----------

const win = { skip: process.platform !== 'win32' };

test('film văzut până la capăt pe cealaltă scriere a căii: nu mai rămâne „început”', win, () => {
  const s = new Store(tmpDir());
  s.setPosition('\\\\NAS\\Filme\\Dune.mkv', 2400, 9000);
  s.setPosition('\\\\nas\\filme\\Dune.mkv', 8990, 9000);
  assert.strictEqual(s.getPosition('\\\\NAS\\Filme\\Dune.mkv'), null);
  assert.ok(s.data.watched['\\\\NAS\\Filme\\Dune.mkv'], 'văzut și pe scrierea din bibliotecă');
  assert.ok(s.data.watched['\\\\nas\\filme\\Dune.mkv']);
});

test('„de la început” pe cealaltă scriere a căii șterge poziția', win, () => {
  const s = new Store(tmpDir());
  s.setPosition('\\\\NAS\\Filme\\Dune.mkv', 2400, 9000);
  s.clearPosition('\\\\nas\\filme\\Dune.mkv');
  assert.strictEqual(s.getPosition('\\\\NAS\\Filme\\Dune.mkv'), null);
});

test('poziția nouă pe cealaltă scriere înlocuiește poziția veche (o singură intrare)', win, () => {
  const s = new Store(tmpDir());
  s.setPosition('\\\\NAS\\Filme\\Dune.mkv', 2400, 9000);
  s.setPosition('\\\\nas\\filme\\Dune.mkv', 5000, 9000);
  assert.strictEqual(s.getPosition('\\\\NAS\\Filme\\Dune.mkv').pos, 5000);
  assert.strictEqual(Object.keys(s.data.positions).length, 1);
});

test('intrările duble rămase de la versiunile vechi se unesc la următoarea salvare', win, () => {
  const s = new Store(tmpDir());
  s.data.positions['\\\\NAS\\Filme\\Dune.mkv'] = { pos: 2400, duration: 9000, at: 1 };
  s.data.positions['\\\\nas\\filme\\dune.mkv'] = { pos: 3000, duration: 9000, at: 2 };
  s.setPosition('\\\\Nas\\Filme\\Dune.mkv', 6000, 9000);
  assert.strictEqual(Object.keys(s.data.positions).length, 1);
  assert.strictEqual(s.getPosition('\\\\NAS\\Filme\\Dune.mkv').pos, 6000);
});

test('salvarea din fundal scrie datele, iar una imediată făcută între timp nu e înlocuită de ea', async () => {
  const dir = tmpDir();
  const s = new Store(dir);
  s.data.positions['/filme/a.mkv'] = 1;
  await s.flushAsync();
  assert.strictEqual(new Store(dir).data.positions['/filme/a.mkv'], 1);
  // salvarea din fundal pornește cu 2; înainte să termine, ieșirea salvează pe loc 3
  s.data.positions['/filme/a.mkv'] = 2;
  const pending = s.flushAsync();
  s.data.positions['/filme/a.mkv'] = 3;
  s.flush();
  await pending;
  assert.strictEqual(new Store(dir).data.positions['/filme/a.mkv'], 3);
  assert.ok(!fs.existsSync(path.join(dir, 'trully.json.async.tmp')));
});

test('schimbările făcute cât se scrie în fundal se salvează imediat după', async () => {
  const dir = tmpDir();
  const s = new Store(dir);
  s.data.positions['/filme/a.mkv'] = 1;
  const first = s.flushAsync();
  s.data.positions['/filme/a.mkv'] = 2;
  s.flushAsync();
  await first;
  for (let i = 0; i < 50 && (s.writing || s.writeAgain); i++) await (s.writing || new Promise((r) => setTimeout(r, 10)));
  assert.strictEqual(new Store(dir).data.positions['/filme/a.mkv'], 2);
});
