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

// Mac: FFmpeg din ffmpeg-static / ffprobe-static (binarele pentru procesorul Mac-ului pe care rulează
// npm install), copiate în vendor/ffmpeg, ca installerul să le aibă în resources/ffmpeg ca pe Windows.
function fromStatic() {
  fs.mkdirSync(out, { recursive: true });
  const ffmpeg = require('ffmpeg-static');
  const ffprobe = require('ffprobe-static').path;
  for (const [src, name] of [[ffmpeg, 'ffmpeg'], [ffprobe, 'ffprobe']]) {
    if (!src || !fs.existsSync(src)) throw new Error(name + ' lipsește din ' + name + '-static (rulează npm install)');
    fs.copyFileSync(src, path.join(out, name));
    fs.chmodSync(path.join(out, name), 0o755);
  }
  const lic = path.join(path.dirname(require.resolve('ffmpeg-static/package.json')), 'ffmpeg.LICENSE');
  if (fs.existsSync(lic)) fs.copyFileSync(lic, path.join(out, 'LICENSE.txt'));
  const v = require('ffmpeg-static/package.json').version;
  fs.writeFileSync(stamp, 'static-' + v + '\n');
  const info = execFileSync(path.join(out, 'ffmpeg'), ['-hide_banner', '-version']).toString().split('\n')[0];
  console.log(`FFmpeg pus în vendor/ffmpeg din ffmpeg-static ${v}: ${info}`);
}

(async () => {
  if (process.platform !== 'win32') return fromStatic();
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
