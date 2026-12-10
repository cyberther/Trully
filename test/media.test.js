// Decizia de redare: direct, copiere video sau conversie, pentru câteva fișiere tipice.
const test = require('node:test');
const assert = require('node:assert');
const media = require('../src/media');

const h264 = { codec: 'h264', height: 1080, width: 1920, pixFmt: 'yuv420p', profile: 'High', level: 41 };
const hevcHdr = { codec: 'hevc', height: 2160, width: 3840, pixFmt: 'yuv420p10le', profile: 'Main 10', hdr: true };
const file = (name, format, video, audio) => ({ file: `/filme/${name}`, format, video, audio, subtitles: [], external: [] });
const aac = [{ index: 0, codec: 'aac', channels: 2, default: true }];
const eac3 = [{ index: 0, codec: 'eac3', channels: 6, default: true }];

const chromecast = { ...media.deviceCaps({ model: 'Chromecast' }), audioSystem: 'stereo' };
const googleTv = { ...media.deviceCaps({ model: 'BRAVIA 4K' }), audioSystem: 'stereo' };

test('MP4 H.264 + AAC merge direct și pe un Chromecast vechi', () => {
  assert.ok(media.canDirectPlay(file('a.mp4', 'mov,mp4,m4a,3gp,3g2,mj2', h264, aac), 0, chromecast));
});

test('MKV H.264 merge direct pe Google TV, nu și pe un Chromecast vechi', () => {
  const f = file('a.mkv', 'matroska,webm', h264, aac);
  assert.ok(media.canDirectPlay(f, 0, googleTv));
  assert.ok(!media.canDirectPlay(f, 0, chromecast));
});

test('HEVC HDR 4K: direct pe Google TV, conversie pe un Chromecast vechi', () => {
  const f = file('a.mkv', 'matroska,webm', hevcHdr, aac);
  assert.ok(media.canDirectPlay(f, 0, googleTv));
  assert.ok(!media.canCopyVideo(f, chromecast));
});

test('sunet E-AC3 pe boxele televizorului: video copiat, nu transcodat', () => {
  const f = file('a.mkv', 'matroska,webm', h264, eac3);
  assert.ok(!media.canDirectPlay(f, 0, googleTv), 'Dolby nu trece direct fără soundbar');
  assert.ok(media.canCopyVideo(f, googleTv), 'imaginea se poate copia; se convertește doar sunetul');
});

test('forceTranscode oprește și redarea directă, și copierea', () => {
  const f = file('a.mp4', 'mov,mp4,m4a,3gp,3g2,mj2', h264, aac);
  assert.ok(!media.canDirectPlay(f, 0, { ...googleTv, forceTranscode: true }));
  assert.ok(!media.canCopyVideo(f, { ...googleTv, forceTranscode: true }));
});

test('CopyHlsSession.destroy nu se agață când sunt segmente în așteptare', async () => {
  // regresie: Stop imediat după derulare lăsa promisiunile din coadă nerezolvate și ieșirea se bloca
  const s = Object.create(media.CopyHlsSession.prototype);
  Object.assign(s, { jobs: new Map(), dir: require('os').tmpdir() + '/trully-copy-test-' + process.pid, destroyed: false });
  let release;
  const slow = new Promise((r) => { release = r; });
  s._run = async (n) => {
    if (s.destroyed) throw new Error('sesiune închisă');
    if (n < 2) await slow;
    return n;
  };
  const jobs = [0, 1, 2, 3].map((n) => s.limit(() => s._run(n)).finally(() => s.jobs.delete(n)));
  jobs.forEach((j, n) => s.jobs.set(n, j));
  const done = s.destroy();
  release();
  await Promise.race([done, new Promise((_, rej) => setTimeout(() => rej(new Error('destroy s-a agățat')), 2000))]);
  const results = await Promise.allSettled(jobs);
  assert.strictEqual(results[2].status, 'rejected');
  assert.strictEqual(results[3].status, 'rejected');
});

test('decodarea pe placa video care eșuează trece singură pe procesor', { skip: !require('fs').existsSync(media.FFMPEG), timeout: 120000 }, async () => {
  const os = require('os');
  const fs = require('fs');
  const path = require('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trully-hw-'));
  const clip = path.join(dir, 'clip.mkv');
  require('child_process').execFileSync(media.FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=25:d=8',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '25', clip]);
  const info = await media.probe(clip);
  const logs = [];
  const s = new media.HlsSession({ info, audioIndex: 0, maxHeight: 180, encoder: 'libx264', dir: path.join(dir, 'hls'), log: (m) => logs.push(m) });
  s.hwdec = 'trully-nu-exista';
  try {
    const seg = await s.getSegment(0);
    assert.ok(fs.existsSync(seg));
    assert.strictEqual(s.hwdec, null);
    assert.ok(logs.some((l) => /decodarea pe procesor/.test(l)));
  } finally { await s.destroy(); }
});

test('limitatorul: cel mult N deodată, iar cererile urgente trec în fața cozii', async () => {
  const limit = media.limiter(2);
  let active = 0;
  let peak = 0;
  const order = [];
  const job = (name, ms) => () => new Promise((r) => {
    active++; peak = Math.max(peak, active);
    setTimeout(() => { active--; order.push(name); r(name); }, ms);
  });
  const all = [limit(job('a', 30)), limit(job('b', 30)), limit(job('c', 5)), limit(job('d', 5)), limit(job('urgent', 5), true)];
  await Promise.all(all);
  assert.strictEqual(peak, 2);
  assert.ok(order.indexOf('urgent') < order.indexOf('c'), `ordinea: ${order}`);
});

test('cache-ul ffprobe pe disc: a doua oară fără ffprobe; subtitrările .srt noi se văd; fișier schimbat = analiză nouă', { skip: !require('fs').existsSync(media.FFMPEG), timeout: 60000 }, async () => {
  const os = require('os');
  const fs = require('fs');
  const path = require('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trully-probe-'));
  const film = path.join(dir, 'Film.2020.mkv');
  require('child_process').execFileSync(media.FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:d=2',
    '-c:v', 'libx264', '-preset', 'ultrafast', film]);
  const cache = path.join(dir, 'cache');
  const first = await media.probeCached(film, cache);
  await new Promise((r) => setTimeout(r, 100)); // scrierea în cache e în fundal
  assert.strictEqual(fs.readdirSync(cache).length, 1);
  const json = JSON.parse(fs.readFileSync(path.join(cache, fs.readdirSync(cache)[0]), 'utf8'));
  assert.strictEqual(json.external, undefined, 'subtitrările de lângă film nu se țin în cache');

  fs.writeFileSync(path.join(dir, 'Film.2020.ro.srt'), '1\n00:00:00,000 --> 00:00:01,000\nSalut\n');
  const second = await media.probeCached(film, cache);
  assert.strictEqual(second.duration, first.duration);
  assert.strictEqual(second.external.length, 1, 'subtitrarea adăugată după analiză apare');

  const later = new Date(Date.now() + 5000);
  fs.utimesSync(film, later, later);
  await media.probeCached(film, cache);
  await new Promise((r) => setTimeout(r, 100));
  assert.strictEqual(fs.readdirSync(cache).length, 2, 'fișierul modificat are altă cheie');
});

test('segmentele HLS rămase cu peste 3 minute în urmă se șterg; cele recente și cele înainte rămân', async () => {
  const os = require('os');
  const fs = require('fs');
  const path = require('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trully-prune-'));
  for (let k = 0; k <= 120; k++) fs.writeFileSync(path.join(dir, `seg_${k}.ts`), '');
  const s = Object.create(media.CopyHlsSession.prototype);
  Object.assign(s, { dir, count: 200, streaming: false, jobs: new Map(), segPath: (n) => path.join(dir, `seg_${n}.ts`) });
  s.make = async (n) => s.segPath(n);
  await s.getSegment(100);
  await new Promise((r) => setTimeout(r, 200));
  const left = fs.readdirSync(dir).map((n) => +/\d+/.exec(n)[0]).sort((a, b) => a - b);
  assert.strictEqual(left[0], 70, 'păstrează ultimele 3 minute (30 de segmente)');
  assert.ok(left.includes(120), 'segmentele de după poziție rămân');
});

test('după ștergerea segmentelor vechi, FFmpeg-ul care rulează nu e repornit degeaba', async () => {
  const os = require('os');
  const fs = require('fs');
  const path = require('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trully-prune2-'));
  const s = Object.create(media.HlsSession.prototype);
  Object.assign(s, { dir, count: 300, startSeg: 0, proc: {}, failures: 0 });
  for (let k = 0; k <= 105; k++) fs.writeFileSync(s.segPath(k), '');
  let restarts = 0;
  s.startAt = () => { restarts++; };
  await s.getSegment(100); // declanșează ștergerea segmentelor 0–69
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(!fs.existsSync(s.segPath(10)));
  assert.strictEqual(s.highestReady(), 105, 'numără de la primul segment păstrat');
  fs.writeFileSync(s.segPath(107), '');
  setTimeout(() => fs.writeFileSync(s.segPath(106), ''), 100); // FFmpeg-ul care rulează îl produce
  await s.getSegment(106);
  assert.strictEqual(restarts, 0);
});

test('derulare înapoi peste segmentele șterse, apoi înainte: FFmpeg repornește unde trebuie (nu așteaptă 90 s)', async () => {
  const os = require('os');
  const fs = require('fs');
  const path = require('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trully-prune3-'));
  const s = Object.create(media.HlsSession.prototype);
  Object.assign(s, { dir, count: 1000, startSeg: 0, proc: {}, failures: 0 });
  const starts = [];
  s.kill = () => {};
  const realStart = media.HlsSession.prototype.startAt;
  s.startAt = function (n) { starts.push(n); this.startSeg = n; this.prunedBelow = 0; }; // ca startAt real: resetează
  assert.match(realStart.toString(), /this\.prunedBelow = 0/, 'startAt real resetează prunedBelow');
  for (let k = 460; k <= 510; k++) fs.writeFileSync(s.segPath(k), '');
  s.prunedBelow = 470; // am redat până la 500, segmentele de sub 470 au fost șterse
  setTimeout(() => fs.writeFileSync(s.segPath(100), ''), 50);
  await s.getSegment(100); // derulare înapoi: segment șters → FFmpeg nou de la 100
  assert.deepStrictEqual(starts, [100]);
  setTimeout(() => fs.writeFileSync(s.segPath(400), ''), 50);
  await s.getSegment(400); // apoi înainte: FFmpeg-ul de la 100 e departe → FFmpeg nou de la 400
  assert.deepStrictEqual(starts, [100, 400]);
});

test('aplicația Trully de pe televizor: direct doar ce spune că decodează', () => {
  const { tvAppVideoOk } = require('../src/media');
  const caps = { video: ['h264'], hdr: [] };
  assert.equal(tvAppVideoOk({ codec: 'h264' }, caps), true);
  assert.equal(tvAppVideoOk({ codec: 'hevc' }, caps), false);
  assert.equal(tvAppVideoOk({ codec: 'h264', hdr: 'HDR10' }, caps), false);
  assert.equal(tvAppVideoOk({ codec: 'hevc' }, null), true);
});

test('subtitrarea de pornire urmează limbile preferate', () => {
  const { pickSubtitle } = require('../src/media');
  const info = { external: [{ path: 'f.en.srt', language: 'en' }, { path: 'f.srt', language: '' }], subtitles: [{ language: 'rum' }, { language: 'eng' }] };
  const tracks = [{ kind: 'embedded', index: 0, id: 'emb:0' }, { kind: 'embedded', index: 1, id: 'emb:1' }];
  const named = { kind: 'external', path: 'f.en.srt', id: 'ext:0' };
  const unnamed = { kind: 'external', path: 'f.srt', id: 'ext:1' };
  assert.equal(pickSubtitle([named, ...tracks], info, tracks, 'ro,en').id, 'emb:0');
  assert.equal(pickSubtitle([named, ...tracks], info, tracks, 'en,ro').id, 'ext:0');
  assert.equal(pickSubtitle([named, unnamed, ...tracks], info, tracks, 'ro,en').id, 'ext:1');
  assert.equal(pickSubtitle(tracks, info, tracks, 'fr').id, 'emb:0');
  assert.equal(pickSubtitle([], info, [], 'ro'), null);
});

test('conversia HDR → SDR (tone mapping pe procesor) nu trece de 1080p; imaginea SDR păstrează limita aleasă', () => {
  assert.strictEqual(media.convertHeight({ hdr: true }, 2160), 1080);
  assert.strictEqual(media.convertHeight({ hdr: true }, 720), 720);
  assert.strictEqual(media.convertHeight({ hdr: false }, 2160), 2160);
  assert.strictEqual(media.convertHeight(null, 2160), 2160);
});

// ---------- Codarea subtitrărilor vechi (fără UTF-8) ----------

// Windows-1252 are aceleași litere ca latin1 pentru textele de mai jos
const cp1252 = (s) => Buffer.from(s, 'latin1');
// Windows-1250: literele românești și maghiare de aici, restul ASCII
const CP1250 = { ă: 0xe3, î: 0xee, â: 0xe2, ş: 0xba, ţ: 0xfe, Ş: 0xaa, Ţ: 0xde, ő: 0xf5, ű: 0xfb, é: 0xe9, ü: 0xfc, ö: 0xf6, á: 0xe1 };
const cp1250 = (s) => Buffer.from([...s].map((c) => CP1250[c] ?? c.charCodeAt(0)));

test('subtitrările în Windows-1252 (franceză, spaniolă, italiană) nu se strică', () => {
  assert.strictEqual(media.decodeText(cp1252('Très bien, à demain. Où êtes-vous ?')), 'Très bien, à demain. Où êtes-vous ?');
  assert.strictEqual(media.decodeText(cp1252('Il était très fatigué, le père.')), 'Il était très fatigué, le père.');
  assert.strictEqual(media.decodeText(cp1252('¿Dónde está? ¡España, señor!')), '¿Dónde está? ¡España, señor!');
  assert.strictEqual(media.decodeText(cp1252('Perché è così? Città, però.')), 'Perché è così? Città, però.');
});

test('subtitrările în Windows-1250 rămân corecte (română, maghiară), cu ș și ț cu virgulă', () => {
  assert.strictEqual(media.decodeText(cp1250('Aşa că ţara e în pace, şi Ştefan la fel.')), 'Așa că țara e în pace, și Ștefan la fel.');
  assert.strictEqual(media.decodeText(cp1250('E o casă în pădure.')), 'E o casă în pădure.');
  assert.strictEqual(media.decodeText(cp1250('Egész ő és ű külön.')), 'Egész ő és ű külön.');
});

test('UTF-8 (cu sau fără BOM) trece neschimbat', () => {
  assert.strictEqual(media.decodeText(Buffer.from('Știu că e în regulă — très bien', 'utf8')), 'Știu că e în regulă — très bien');
  assert.strictEqual(media.decodeText(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('Ăla', 'utf8')])), 'Ăla');
});

// ---------- Subtitrările de lângă film ----------

test('subtitrarea altui film cu nume mai lung nu e luată drept a filmului', async () => {
  const os = require('os');
  const fs = require('fs');
  const path = require('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trully-subs-'));
  for (const f of ['Shrek.mkv', 'Shrek 2.mkv', 'Shrek 2.srt', 'Shrek.ro.srt', 'Shrek_en.srt', 'Shrek.srt',
    'Alien.mkv', 'Aliens.srt', 'Alien.en.srt', 'Alien-forced.srt']) fs.writeFileSync(path.join(dir, f), '');
  const names = async (film) => (await media.findExternalSubs(path.join(dir, film))).map((e) => e.name).sort();
  assert.deepStrictEqual(await names('Shrek.mkv'), ['Shrek.ro.srt', 'Shrek.srt', 'Shrek_en.srt']);
  assert.deepStrictEqual(await names('Shrek 2.mkv'), ['Shrek 2.srt']);
  assert.deepStrictEqual(await names('Alien.mkv'), ['Alien-forced.srt', 'Alien.en.srt']);
});

test('FFmpeg care nu poate redenumi segmentele trece pe scriere directă, fără să renunțe la encoder', { skip: !require('fs').existsSync(media.FFMPEG), timeout: 120000 }, async () => {
  const os = require('os');
  const fs = require('fs');
  const path = require('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trully-write-'));
  const clip = path.join(dir, 'clip.mkv');
  require('child_process').execFileSync(media.FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=25:d=14',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '25', clip]);
  const info = await media.probe(clip);
  const logs = [];
  const hls = path.join(dir, 'hls');
  const s = new media.HlsSession({ info, audioIndex: 0, maxHeight: 180, encoder: 'libx264', dir: hls, log: (m) => logs.push(m) });
  // un folder cu numele fișierului temporar al segmentului 1: FFmpeg nu-l poate deschide („Failed to open file
  // seg_1.ts.tmp”), ca pe laptopul cu Windows Defender
  fs.mkdirSync(path.join(hls, 'seg_1.ts.tmp'), { recursive: true });
  fs.writeFileSync(path.join(hls, 'seg_1.ts.tmp', 'blocat'), '');
  try {
    // primul segment iese întreg; FFmpeg cade la al doilea
    assert.ok(fs.statSync(await s.getSegment(0)).size > 0);
    const next = await s.getSegment(1);
    assert.ok(fs.statSync(next).isFile() && fs.statSync(next).size > 0);
    assert.ok(s.direct, 'a trecut pe scriere directă');
    assert.notStrictEqual(path.dirname(next), hls, 'într-un folder nou');
    assert.strictEqual(s.encoder, 'libx264');
    assert.ok(!logs.some((l) => /decodarea pe procesor|encoderul software/.test(l)), logs.join('\n'));
    // segmentele fără .tmp (lista ff.m3u8 trece tot prin ff.m3u8.tmp, dar o eroare la ea nu oprește FFmpeg)
    assert.ok(!fs.readdirSync(path.dirname(next)).some((f) => /^seg_\d+\.ts\.tmp$/.test(f)), 'segmentele scrise fără .tmp');
  } finally { await s.destroy(); }
  assert.ok(!fs.existsSync(hls), 'folderul sesiunii, cu tot cu cele noi, e șters');
});

test('încălzirea FFmpeg: rulează într-un fir separat, iar pornirile de după o așteaptă', { skip: process.platform !== 'win32' || !require('fs').existsSync(media.FFMPEG), timeout: 60000 }, async () => {
  const logs = [];
  const warming = media.warmUp((m) => logs.push(m));
  // detectarea encoderului pornește abia după încălzire
  let encoderAt = 0;
  let warmAt = 0;
  warming.then(() => { warmAt = Date.now(); });
  await media.detectEncoder().then(() => { encoderAt = Date.now(); });
  assert.ok(warmAt && encoderAt >= warmAt);
  assert.ok(logs.some((l) => /FFmpeg pregătit în fundal/.test(l) && /ffprobe/.test(l)), logs.join('\n'));
});

test('subtitrările text din film se scot toate dintr-o singură citire; o pistă cerută apoi vine din cache', { skip: !require('fs').existsSync(media.FFMPEG), timeout: 60000 }, async () => {
  const os = require('os');
  const fs = require('fs');
  const path = require('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trully-subs-'));
  const film = path.join(dir, 'Film.mkv');
  const srts = ['Unu', 'Doi', 'Trei'].map((t, i) => {
    const p = path.join(dir, `s${i}.srt`);
    fs.writeFileSync(p, `1\n00:00:00,500 --> 00:00:01,500\n${t}\n`);
    return p;
  });
  require('child_process').execFileSync(media.FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:d=2',
    ...srts.flatMap((p) => ['-i', p]), '-map', '0', '-map', '1', '-map', '2', '-map', '3',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-c:s', 'srt', film]);
  const cache = path.join(dir, 'cache');
  const vtt = await media.cachedSubtitleVtt(film, { kind: 'embedded', index: 1 }, cache, { together: [0, 1, 2] });
  assert.match(vtt, /Doi/);
  assert.strictEqual(fs.readdirSync(cache).filter((f) => f.endsWith('.vtt')).length, 3, 'toate cele trei piste sunt salvate');
  assert.ok(!fs.readdirSync(cache).some((f) => f.endsWith('.tmp')), 'nu rămân fișiere pe jumătate');
  // altă pistă din același film: citită din cache, fără FFmpeg
  const files = fs.readdirSync(cache).length;
  assert.match(await media.cachedSubtitleVtt(film, { kind: 'embedded', index: 2 }, cache, { together: [0, 1, 2] }), /Trei/);
  assert.strictEqual(fs.readdirSync(cache).length, files);
});

test('o pistă pe care scoaterea comună n-o poate lua nu le strică pe celelalte: cea cerută se scoate singură', { skip: !require('fs').existsSync(media.FFMPEG), timeout: 60000 }, async () => {
  const os = require('os');
  const fs = require('fs');
  const path = require('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trully-subs-'));
  const film = path.join(dir, 'Film.mkv');
  const srt = path.join(dir, 's.srt');
  fs.writeFileSync(srt, '1\n00:00:00,500 --> 00:00:01,500\nSingura\n');
  require('child_process').execFileSync(media.FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:d=2',
    '-i', srt, '-map', '0', '-map', '1', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:s', 'srt', film]);
  // pista 7 nu există: FFmpeg refuză toată comanda comună
  const vtt = await media.cachedSubtitleVtt(film, { kind: 'embedded', index: 0 }, path.join(dir, 'cache'), { together: [0, 7] });
  assert.match(vtt, /Singura/);
});
