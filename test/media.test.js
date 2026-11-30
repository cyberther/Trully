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
