// OCR: anularea oprește tot, iar un FFmpeg care nu pornește nu ajunge fereastră de eroare.
const test = require('node:test');
const assert = require('node:assert');
const child = require('child_process');

// tesseract.js simulat: workerul pornește încet (ca la prima descărcare a datelor limbii)
const tessPath = require.resolve('tesseract.js');
require.cache[tessPath] = {
  id: tessPath, filename: tessPath, loaded: true,
  exports: {
    createWorker: async () => {
      await new Promise((r) => setTimeout(r, 200));
      return { setParameters: async () => {}, recognize: async () => ({ data: { text: '' } }), terminate: async () => {} };
    },
  },
};

// pornirile FFmpeg (spawn), numărate; ocr.js se încarcă după, ca să folosească varianta asta
const realSpawn = child.spawn;
const spawned = [];
let spawnBinary = null;
child.spawn = (bin, args, opts) => { spawned.push(bin); return realSpawn(spawnBinary || bin, args, opts); };
const { ocrSubtitleTrack } = require('../src/ocr');
test.after(() => { child.spawn = realSpawn; });

test('anulat cât se pregătesc workerii OCR: FFmpeg nu mai pornește', async () => {
  spawned.length = 0;
  const ctrl = new AbortController();
  setTimeout(() => ctrl.abort(), 50);
  await assert.rejects(ocrSubtitleTrack({ file: 'nu-exista.mkv', subIndex: 0, signal: ctrl.signal }), /anulat/);
  assert.deepStrictEqual(spawned, []);
});

test('FFmpeg nu poate porni: OCR eșuează cu o eroare, fără eroare neprinsă', async () => {
  const uncaught = [];
  const onUncaught = (e) => uncaught.push(e);
  process.on('uncaughtException', onUncaught);
  spawnBinary = 'C:/nu-exista/ffmpeg-lipsa.exe';
  try {
    await assert.rejects(ocrSubtitleTrack({ file: 'nu-exista.mkv', subIndex: 0 }));
    await new Promise((r) => setTimeout(r, 100));
    assert.deepStrictEqual(uncaught.map((e) => e.message), []);
  } finally {
    spawnBinary = null;
    process.off('uncaughtException', onUncaught);
  }
});
