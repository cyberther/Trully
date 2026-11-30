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
