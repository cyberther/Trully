// Un fișier dintr-un torrent e „descărcat” doar dacă e întreg pe disc, nu doar după procentul ținut minte.
// Street Fighter: torrentul era marcat 100%, dar pe NAS fișierul avea cu 33 MB mai puțin; reluat aproape de
// final, televizorul primea „416” de la Trully, iar conversia de rezervă era prea lentă pentru 4K.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { torrentFileState } = require('../src/torrent-files');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trully-tf-'));
const file = path.join(dir, 'Film (2026).mkv');
const saved = (progress, length = 1000) => ({ progress: { 0: progress }, files: [{ index: 0, name: 'Film (2026).mkv', length }] });

test('descărcat și întreg pe disc: complet', () => {
  fs.writeFileSync(file, Buffer.alloc(1000));
  assert.deepStrictEqual(torrentFileState(saved(1), 0, file), { complete: true });
});

test('marcat 100%, dar pe disc mai scurt (scriere pierdută pe NAS): nu e complet, cu cât lipsește', () => {
  fs.writeFileSync(file, Buffer.alloc(990));
  assert.deepStrictEqual(torrentFileState(saved(1), 0, file), { complete: false, short: { size: 990, length: 1000 } });
});

test('marcat 100%, dar fișierul lipsește: nu e complet', () => {
  assert.deepStrictEqual(torrentFileState(saved(1), 0, path.join(dir, 'lipsa.mkv')), { complete: false });
});

test('descărcarea nu s-a terminat: nu e complet (fără să citim discul)', () => {
  let read = 0;
  const st = torrentFileState(saved(0.5), 0, file, () => { read++; return { size: 1000 }; });
  assert.deepStrictEqual(st, { complete: false });
  assert.strictEqual(read, 0);
});

test('torrent vechi, fără lungimea fișierului ținută minte: contează doar că există (ca înainte)', () => {
  fs.writeFileSync(file, Buffer.alloc(10));
  assert.deepStrictEqual(torrentFileState({ progress: { 0: 1 } }, 0, file), { complete: true });
});
