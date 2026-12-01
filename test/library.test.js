// Biblioteca: recunoașterea numelor și lista fără recitirea discului la reîmprospătarea serverelor media.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Library, parse } = require('../src/library');
const { Store } = require('../src/store');

test('recunoaște episoade și filme', () => {
  assert.deepStrictEqual(parse('/m/Breaking.Bad.S01E02.720p.mkv'), { kind: 'episode', series: 'Breaking Bad', season: 1, episode: 2, epTitle: '' });
  assert.deepStrictEqual(parse('/m/Show 2x05.mp4'), { kind: 'episode', series: 'Show', season: 2, episode: 5, epTitle: '' });
  assert.deepStrictEqual(parse('/m/The.Matrix.1999.1080p.BluRay.mkv'), { kind: 'movie', title: 'The Matrix', year: 1999 });
  assert.deepStrictEqual(parse('/m/Film (2020).mkv'), { kind: 'movie', title: 'Film', year: 2020 });
});

test('scanarea ignoră „sample” și fișierele ascunse; setRemote nu recitește discul', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trully-lib-'));
  const movies = path.join(dir, 'filme');
  fs.mkdirSync(movies);
  fs.writeFileSync(path.join(movies, 'Film.2020.1080p.mkv'), '');
  fs.writeFileSync(path.join(movies, 'sample.mkv'), '');
  fs.writeFileSync(path.join(movies, '.ascuns.mkv'), '');
  const lib = new Library(new Store(dir));
  lib.addRoots([movies]);
  assert.deepStrictEqual(lib.files.map((f) => path.basename(f)), ['Film.2020.1080p.mkv']);

  fs.writeFileSync(path.join(movies, 'Nou.2021.mkv'), '');
  lib.setRemote(['jellyfin://server/1']);
  assert.strictEqual(lib.files.length, 2, 'reîmprospătarea serverului media nu trebuie să recitească discul');
  lib.scan();
  assert.strictEqual(lib.files.length, 3);
});

test('un folder scos din bibliotecă nu revine la reîmprospătarea serverelor media', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trully-lib-'));
  const a = path.join(dir, 'a');
  const b = path.join(dir, 'b');
  fs.mkdirSync(a);
  fs.mkdirSync(b);
  fs.writeFileSync(path.join(a, 'Unu.2020.mkv'), '');
  fs.writeFileSync(path.join(b, 'Doi.2021.mkv'), '');
  const lib = new Library(new Store(dir));
  lib.addRoots([a, b]);
  assert.strictEqual(lib.files.length, 2);
  lib.hide([b]);
  lib.setRemote([]);
  assert.deepStrictEqual(lib.files.map((f) => path.basename(f)), ['Unu.2020.mkv']);
});

test('pornire: biblioteca apare din lista salvată, apoi scanarea asincronă o actualizează', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trully-lib-'));
  const movies = path.join(dir, 'filme');
  fs.mkdirSync(path.join(movies, 'Sub'), { recursive: true });
  fs.writeFileSync(path.join(movies, 'A.2020.mkv'), '');
  fs.writeFileSync(path.join(movies, 'Sub', 'B.2021.mp4'), '');
  const store = new Store(dir);
  const lib = new Library(store);
  lib.addRoots([movies]);
  store.flush();
  await new Promise((r) => setTimeout(r, 100)); // lista se scrie în fundal

  fs.writeFileSync(path.join(movies, 'C.2022.mkv'), '');
  fs.rmSync(path.join(movies, 'A.2020.mkv'));
  const next = new Library(new Store(dir)); // pornirea următoare
  assert.deepStrictEqual(next.files.map((f) => path.basename(f)).sort(), ['A.2020.mkv', 'B.2021.mp4'], 'imediat, din lista salvată');
  assert.strictEqual(await next.scanAsync(), true);
  assert.deepStrictEqual(next.files.map((f) => path.basename(f)).sort(), ['B.2021.mp4', 'C.2022.mkv'], 'după scanare, ce e pe disc');
  assert.strictEqual(await next.scanAsync(), false, 'nicio schimbare: false');
});

test('un folder scos din bibliotecă: fișierele lui ies fără recitirea discului', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trully-lib-'));
  const a = path.join(dir, 'a');
  const b = path.join(dir, 'b');
  fs.mkdirSync(a);
  fs.mkdirSync(b);
  fs.writeFileSync(path.join(a, 'Unu.2020.mkv'), '');
  fs.writeFileSync(path.join(b, 'Doi.2021.mkv'), '');
  const lib = new Library(new Store(dir));
  lib.addRoots([a, b]);
  lib.removeRoot(b);
  assert.deepStrictEqual(lib.files.map((f) => path.basename(f)), ['Unu.2020.mkv']);
});

test('un folder adăugat sau scos în timpul unei scanări nu se pierde, respectiv nu revine', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trully-lib-'));
  const mk = (name, files) => { const d = path.join(dir, name); fs.mkdirSync(d); for (const f of files) fs.writeFileSync(path.join(d, f), ''); return d; };
  const a = mk('a', ['Unu.2020.mkv']);
  const b = mk('b', ['Doi.2021.mkv']);
  const c = mk('c', ['Trei.2022.mkv']);
  const lib = new Library(new Store(dir));
  lib.addRoots([a, b]);
  const scan = lib.scanAsync();
  lib.addRoots([c]); // în timpul scanării
  lib.removeRoot(b);
  await scan;
  assert.deepStrictEqual(lib.files.map((f) => path.basename(f)).sort(), ['Trei.2022.mkv', 'Unu.2020.mkv']);
});

test('prima pornire fără lista salvată: biblioteca nu e goală', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trully-lib-'));
  const m = path.join(dir, 'm');
  fs.mkdirSync(m);
  fs.writeFileSync(path.join(m, 'Film.2020.mkv'), '');
  const store = new Store(dir);
  store.data.library = { roots: [m] };
  assert.strictEqual(new Library(store).files.length, 1);
});
