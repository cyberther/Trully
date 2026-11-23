// Descarcă FFmpeg și ffprobe (build „essentials” de la Gyan, o versiune fixă), verifică suma SHA-256
// și le pune în vendor/ffmpeg. Rulează singur înainte de împachetare (npm run dist).
// node scripts/fetch-ffmpeg.js
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { execFileSync } = require('child_process');

const VERSION = '9.1';
const URL = `https://github.com/GyanD/codexffmpeg/releases/download/${VERSION}/ffmpeg-${VERSION}-essentials_build.zip`;
const SHA256 = 'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd';

const out = path.join(__dirname, '..', 'vendor', 'ffmpeg');
const stamp = path.join(out, 'VERSION');

(async () => {
  if (fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8').trim() === VERSION
    && fs.existsSync(path.join(out, 'ffmpeg.exe')) && fs.existsSync(path.join(out, 'ffprobe.exe'))) {
    console.log(`FFmpeg ${VERSION} e deja în vendor/ffmpeg`);
    return;
  }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'trully-ffmpeg-'));
  try {
    console.log('descarc', URL);
    const res = await fetch(URL);
    if (!res.ok) throw new Error(`descărcarea a eșuat: HTTP ${res.status}`);
    const zip = Buffer.from(await res.arrayBuffer());
    const sum = crypto.createHash('sha256').update(zip).digest('hex');
    if (sum !== SHA256) throw new Error(`suma SHA-256 nu se potrivește (${sum}); nu folosesc arhiva`);
    const zipFile = path.join(work, 'ffmpeg.zip');
    fs.writeFileSync(zipFile, zip);
    // tar din Windows (bsdtar) desface și arhive zip
    execFileSync('tar', ['-xf', zipFile, '-C', work], { stdio: 'inherit' });
    const find = (name) => {
      const stack = [work];
      while (stack.length) {
        const dir = stack.pop();
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          const p = path.join(dir, e.name);
          if (e.isDirectory()) stack.push(p);
          else if (e.name.toLowerCase() === name) return p;
        }
      }
      throw new Error(name + ' lipsește din arhivă');
    };
    fs.mkdirSync(out, { recursive: true });
    for (const exe of ['ffmpeg.exe', 'ffprobe.exe']) fs.copyFileSync(find(exe), path.join(out, exe));
    fs.copyFileSync(find('license'), path.join(out, 'LICENSE.txt'));
    fs.writeFileSync(stamp, VERSION + '\n');
    console.log(`FFmpeg ${VERSION} pus în vendor/ffmpeg (SHA-256 verificat)`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
