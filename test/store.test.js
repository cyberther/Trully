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
