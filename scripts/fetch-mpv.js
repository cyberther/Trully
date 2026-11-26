// Descarcă mpv pentru Windows (build-ul shinchiro, o versiune fixă), verifică suma SHA-256
// și îl pune în vendor/mpv. Îl folosește modul „sunet direct”: redare pe acest calculator cu sunetul
// trimis neschimbat (TrueHD, DTS-HD) spre receiverul de pe HDMI. Rulează singur la npm run dist.
// node scripts/fetch-mpv.js
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { execFileSync } = require('child_process');

const { VERSION, URL, SHA256, LICENSE, KEEP } = require('../src/mpv-release');

const out = path.join(__dirname, '..', 'vendor', 'mpv');
const stamp = path.join(out, 'VERSION');

(async () => {
  if (fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8').trim() === VERSION && fs.existsSync(path.join(out, 'mpv.exe'))) {
    console.log(`mpv ${VERSION} e deja în vendor/mpv`);
    return;
  }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'trully-mpv-'));
  try {
    console.log('descarc', URL);
    const res = await fetch(URL);
    if (!res.ok) throw new Error(`descărcarea a eșuat: HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    const sum = crypto.createHash('sha256').update(buf).digest('hex');
    if (sum !== SHA256) throw new Error(`suma SHA-256 nu se potrivește (${sum}); nu folosesc arhiva`);
    const archive = path.join(work, 'mpv.7z');
    fs.writeFileSync(archive, buf);
    const x = path.join(work, 'x');
    const sevenZip = require('7zip-bin').path7za;
    execFileSync(sevenZip, ['x', '-y', '-o' + x, archive], { stdio: 'ignore' });
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out, { recursive: true });
    // doar playerul și licențele; fără installerul de asocieri de fișiere și fără actualizatorul lui
    for (const name of fs.readdirSync(x)) {
      if (KEEP.test(name)) fs.copyFileSync(path.join(x, name), path.join(out, name));
    }
    const doc = path.join(x, 'doc');
    if (fs.existsSync(doc)) for (const name of fs.readdirSync(doc)) if (/licen|copying/i.test(name)) fs.copyFileSync(path.join(doc, name), path.join(out, name));
    if (!fs.existsSync(path.join(out, 'mpv.exe'))) throw new Error('mpv.exe lipsește din arhivă');
    // arhiva nu are textul licenței: notăm licența și unde e codul sursă
    fs.writeFileSync(path.join(out, 'LICENSE.txt'), LICENSE);
    fs.writeFileSync(stamp, VERSION + '\n');
    console.log(`mpv ${VERSION} pus în vendor/mpv (SHA-256 verificat)`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
