// Genericul de final găsit după imagine, doar din cadrele cheie.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const intro = require('../src/intro');
const media = require('../src/media');

test('genericul întunecat de la final e găsit (doar cadre cheie)', { skip: !fs.existsSync(media.FFMPEG), timeout: 120000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trully-credits-'));
  const clip = path.join(dir, 'ep.mkv');
  execFileSync(media.FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=25:d=90', '-f', 'lavfi', '-i', 'color=c=black:s=160x90:r=25:d=60',
    '-filter_complex', '[1:v]drawbox=x=50:y=40:w=60:h=4:color=white:t=fill[c];[0:v][c]concat=n=2:v=1[v]', '-map', '[v]',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '125', clip]);
  const samples = await intro.brightness(media.FFMPEG, clip);
  const start = intro.creditsFromBrightness(samples, 150);
  assert.ok(start != null && Math.abs(start - 90) <= 6, `genericul la ${start} s, așteptat ~90 s`);
});
