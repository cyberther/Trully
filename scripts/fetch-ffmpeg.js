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

// Mac (Apple Silicon): aceeași versiune ca pe Windows, din build-urile statice ale lui Martin Riedl
// (ffmpeg.martin-riedl.de, release, semnate; cu VideoToolbox, libass, zimg, x264, dav1d), cu SHA-256 verificat.
// ffmpeg-static de pe npm se oprește la FFmpeg 6.1.1. Pentru o versiune nouă: pe ffmpeg.martin-riedl.de, la
// „Release” pentru macOS arm64, ia adresa versionată (…/download/macos/arm64/<număr>_<versiune>/) și sumele din
// ffmpeg.zip.sha256 și ffprobe.zip.sha256.
const MAC = {
  version: '9.1',
  base: 'https://ffmpeg.martin-riedl.de/download/macos/arm64/1795207104_9.1/',
  files: {
    'ffmpeg.zip': '1f66e9a690a7f1c9e60b012379f8869c11818d1797f45b21dbb2f2564ba61ae1',
    'ffprobe.zip': '6ef2df5f575042923a28537ab37adf936f28bf3e7b85de23a1447ed447ec1dbd',
  },
};
const MAC_LICENSE = [
  'FFmpeg ' + MAC.version + ' (static build for macOS arm64 by Martin Riedl, https://ffmpeg.martin-riedl.de)',
  'Built with --enable-gpl --enable-version3: licensed under the GNU General Public License, version 3 or later.',
  'Full license text: https://www.gnu.org/licenses/gpl-3.0.html',
  'Source code: https://ffmpeg.org and https://gitlab.com/martinriedl/ffmpeg-build-script',
  '',
].join('\n');

async function fromRiedl() {
  if (fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8').trim() === 'riedl-' + MAC.version
    && fs.existsSync(path.join(out, 'ffmpeg')) && fs.existsSync(path.join(out, 'ffprobe'))) {
    console.log(`FFmpeg ${MAC.version} e deja în vendor/ffmpeg`);
    return;
  }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'trully-ffmpeg-'));
  try {
    fs.mkdirSync(out, { recursive: true });
    for (const [file, sha] of Object.entries(MAC.files)) {
      const url = MAC.base + file;
      console.log('descarc', url);
      const res = await fetch(url);
      if (!res.ok) throw new Error(`descărcarea a eșuat: HTTP ${res.status}`);
      const zip = Buffer.from(await res.arrayBuffer());
      const sum = crypto.createHash('sha256').update(zip).digest('hex');
      if (sum !== sha) throw new Error(`${file}: suma SHA-256 nu se potrivește (${sum}); nu folosesc arhiva`);
      const zipFile = path.join(work, file);
      fs.writeFileSync(zipFile, zip);
      const dir = path.join(work, path.basename(file, '.zip'));
      fs.mkdirSync(dir);
      // ditto păstrează semnătura și atributele executabilului
      execFileSync('ditto', ['-x', '-k', zipFile, dir], { stdio: 'inherit' });
      const name = path.basename(file, '.zip');
      fs.copyFileSync(path.join(dir, name), path.join(out, name));
      fs.chmodSync(path.join(out, name), 0o755);
    }
    fs.writeFileSync(path.join(out, 'LICENSE.txt'), MAC_LICENSE);
    fs.writeFileSync(stamp, 'riedl-' + MAC.version + '\n');
    const info = execFileSync(path.join(out, 'ffmpeg'), ['-hide_banner', '-version']).toString().split('\n')[0];
    console.log(`FFmpeg ${MAC.version} pus în vendor/ffmpeg (SHA-256 verificat): ${info}`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

(async () => {
  if (process.platform !== 'win32') return fromRiedl();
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
