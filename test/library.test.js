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

test('filmele cu un an în titlu: anul e ultimul din nume, titlul rămâne întreg', () => {
  const movie = (f) => { const p = parse('/m/' + f); return [p.title, p.year]; };
  assert.deepStrictEqual(movie('Blade.Runner.2049.2017.1080p.mkv'), ['Blade Runner 2049', 2017]);
  assert.deepStrictEqual(movie('Death Race 2000 (1975).mkv'), ['Death Race 2000', 1975]);
  assert.deepStrictEqual(movie('Wonder.Woman.1984.2020.2160p.mkv'), ['Wonder Woman 1984', 2020]);
  assert.deepStrictEqual(movie('[Movie] Space [2001].mkv'), ['[Movie] Space', 2001]);
  // cele care mergeau rămân la fel
  assert.deepStrictEqual(movie('1917.2019.1080p.mkv'), ['1917', 2019]);
  assert.deepStrictEqual(movie('2012 (2009).mkv'), ['2012', 2009]);
  assert.deepStrictEqual(movie('The.Matrix.1999.1080p.BluRay.x264-GRP.mkv'), ['The Matrix', 1999]);
  // fără an: etichetele de release se taie ca înainte
  assert.deepStrictEqual(movie('Inception.1080p.BluRay.mkv'), ['Inception', null]);
});

test('cuvintele care arată ca etichete de release rămân în titlul de dinaintea anului', () => {
  assert.strictEqual(parse("/m/Charlotte's Web (2006).mkv").title, "Charlotte's Web");
  assert.strictEqual(parse('/m/The.Proper.Way.2019.WEB-DL.mkv').title, 'The Proper Way');
});

// un serial cu fișierele date, în foldere sub o rădăcină comună
function seriesLibrary(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trully-lib-'));
  const full = files.map((f) => {
    const p = path.join(dir, f);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, '');
    return p;
  });
  const lib = new Library(new Store(dir));
  lib.addRoots([...new Set(files.map((f) => path.join(dir, f.split('/')[0])))]);
  return { lib, dir, full, rel: (list) => list.map((f) => path.relative(dir, f).split(path.sep).join('/')) };
}

test('același episod în două foldere nu se redă de două ori; urmează copiile din același folder', () => {
  const { lib, full, rel } = seriesLibrary([
    'Seriale/Dark/Dark.S01E01.720p.mkv', 'Seriale/Dark/Dark.S01E02.720p.mkv',
    'Descarcari/Dark.S01E01.1080p.mkv', 'Descarcari/Dark.S01E02.1080p.mkv', 'Descarcari/Dark.S01E03.1080p.mkv',
  ]);
  assert.deepStrictEqual(rel(lib.upNext(full[0])),
    ['Seriale/Dark/Dark.S01E01.720p.mkv', 'Seriale/Dark/Dark.S01E02.720p.mkv', 'Descarcari/Dark.S01E03.1080p.mkv']);
  assert.deepStrictEqual(rel(lib.upNext(full[2])),
    ['Descarcari/Dark.S01E01.1080p.mkv', 'Descarcari/Dark.S01E02.1080p.mkv', 'Descarcari/Dark.S01E03.1080p.mkv']);
});

test('episodul pornit pe o cale scrisă cu alte majuscule are și el episoadele următoare', { skip: process.platform !== 'win32' }, () => {
  const { lib, full } = seriesLibrary(['Seriale/Dark.S01E01.mkv', 'Seriale/Dark.S01E02.mkv', 'Seriale/Dark.S01E03.mkv']);
  const other = full[0].replace('Seriale', 'SERIALE');
  const queue = lib.upNext(other);
  assert.strictEqual(queue.length, 3);
  assert.strictEqual(queue[0], other, 'primul rămâne exact fișierul pornit');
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
