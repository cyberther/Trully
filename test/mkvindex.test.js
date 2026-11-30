// Indexul de cadre cheie citit din MKV (Cues) trebuie să fie identic cu cel găsit de ffprobe citind tot fișierul.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');
const { mkvKeyframes } = require('../src/mkvindex');

const ffmpeg = process.env.TRULLY_TEST_FFMPEG || require('ffmpeg-static');
const ffprobe = require('ffprobe-static').path;
const haveTools = fs.existsSync(ffmpeg) && fs.existsSync(ffprobe);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trully-mkv-'));

function make(name, args) {
  const out = path.join(dir, name);
  execFileSync(ffmpeg, ['-v', 'error', '-y', ...args, out]);
  return out;
}

function probeKeyframes(file) {
  const out = execFileSync(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time,flags', '-of', 'csv=p=0', file]).toString();
  return out.trim().split(/\r?\n/).map((l) => l.split(',')).filter(([, f]) => f && f[0] === 'K').map(([t]) => +t).sort((a, b) => a - b);
}

function assertSame(cues, probed) {
  assert.ok(cues, 'indexul lipsește');
  assert.strictEqual(cues.length, probed.length);
  cues.forEach((c, i) => assert.ok(Math.abs(c - probed[i]) < 0.0015, `cadrul ${i}: ${c} ≠ ${probed[i]}`));
}

test('MKV cu B-frames și cadre cheie neregulate', { skip: !haveTools }, async () => {
  const f = make('a.mkv', ['-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=24:d=30', '-f', 'lavfi', '-i', 'sine=d=30',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '50', '-keyint_min', '10', '-bf', '3', '-c:a', 'aac']);
  assertSame(await mkvKeyframes(f), probeKeyframes(f));
});

test('MKV cu indexul la început și timpi decalați', { skip: !haveTools }, async () => {
  const front = make('b.mkv', ['-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=25:d=10', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '25',
    '-cues_to_front', '1', '-reserve_index_space', '50000']);
  assertSame(await mkvKeyframes(front), probeKeyframes(front));
  const offset = make('c.mkv', ['-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=25:d=10', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '50',
    '-output_ts_offset', '10']);
  const cues = await mkvKeyframes(offset);
  assertSame(cues, probeKeyframes(offset));
  assert.ok(cues[0] >= 9.99);
});

test('prin HTTP Range (ca la torrente), fără să citească tot fișierul', { skip: !haveTools }, async () => {
  const f = path.join(dir, 'a.mkv');
  const size = fs.statSync(f).size;
  let bytes = 0;
  const server = http.createServer((req, res) => {
    const m = /bytes=(\d+)-(\d+)/.exec(req.headers.range || '');
    const start = +m[1];
    const end = Math.min(+m[2], size - 1);
    bytes += end - start + 1;
    res.writeHead(206, { 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
    fs.createReadStream(f, { start, end }).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const cues = await mkvKeyframes(`http://127.0.0.1:${server.address().port}/a.mkv`);
    assertSame(cues, probeKeyframes(f));
    assert.ok(bytes < 200 * 1024, `a citit ${bytes} octeți din ${size}`);
  } finally { server.close(); }
});

test('MP4 și fișiere care nu sunt MKV: fără index (rămâne ffprobe)', { skip: !haveTools }, async () => {
  const f = make('d.mp4', ['-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=25:d=3', '-c:v', 'libx264', '-preset', 'ultrafast']);
  assert.strictEqual(await mkvKeyframes(f), null);
  const junk = path.join(dir, 'junk.mkv');
  fs.writeFileSync(junk, Buffer.alloc(1000, 7));
  assert.strictEqual(await mkvKeyframes(junk), null);
});

test('torrent / server media: indexul se citește din flux, fără cache pe disc', { skip: !haveTools }, async () => {
  const media = require('../src/media');
  const f = path.join(dir, 'a.mkv');
  const size = fs.statSync(f).size;
  const server = http.createServer((req, res) => {
    const m = /bytes=(\d+)-(\d+)/.exec(req.headers.range || '');
    const start = +m[1];
    const end = Math.min(+m[2], size - 1);
    res.writeHead(206, { 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
    fs.createReadStream(f, { start, end }).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const virtual = path.join(dir, 'torrent', 'Film.2020.mkv');
  const cache = path.join(dir, 'kfcache');
  media.setInput(virtual, `http://127.0.0.1:${server.address().port}/a.mkv`);
  try {
    assertSame(await media.keyframeIndex(virtual, cache), probeKeyframes(f));
    assert.ok(!fs.existsSync(cache), 'fără cache pe disc pentru fluxuri');
    media.setInput(path.join(dir, 'torrent', 'Film.2020.mp4'), `http://127.0.0.1:${server.address().port}/a.mkv`);
    await assert.rejects(media.keyframeIndex(path.join(dir, 'torrent', 'Film.2020.mp4'), cache));
  } finally { server.close(); media.setInput(virtual, null); }
});
