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
