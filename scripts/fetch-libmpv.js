// Descarcă libmpv pentru „Acest calculator” pe Windows (build LGPL de la zhongfly/mpv-winbuild, o versiune fixă),
// verifică suma SHA-256 și pune libmpv-2.dll în vendor/libmpv. Rulează singur înainte de împachetare (npm run dist).
// node scripts/fetch-libmpv.js
//
// zhongfly păstrează doar build-urile din ultimele ~2 luni, așa că arhiva e pusă și într-un Release al repo-ului
// Trully (tagul libmpv-<VERSION>, pre-release, niciodată „Latest”). Se încearcă întâi copia din Trully.
// Pentru o versiune nouă: descarcă mpv-dev-lgpl-x86_64-<versiune>.7z de la zhongfly, pune-o într-un Release
// libmpv-<versiune> al repo-ului Trully, apoi schimbă aici VERSION și SHA256.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { execFileSync } = require('child_process');

const VERSION = '20261207-git-afd386480c';
const FILE = `mpv-dev-lgpl-x86_64-${VERSION}.7z`;
const URLS = [
  `https://github.com/cyberther/Trully/releases/download/libmpv-${VERSION}/${FILE}`,
  `https://github.com/zhongfly/mpv-winbuild/releases/download/2026-12-07-afd386480c/${FILE}`,
];
const SHA256 = '9be6211ccbe3eb44a1debcfe88de46f02976b142b152a0c661cc42f9b551d6a0';

const LICENSE = [
  'libmpv, build ' + VERSION + ' (zhongfly/mpv-winbuild, LGPL)',
  'Licensed under the GNU Lesser General Public License, version 2.1 or later (LGPL-2.1-or-later).',
  'Full license text: https://www.gnu.org/licenses/old-licenses/lgpl-2.1.html',
  'Source code: https://github.com/mpv-player/mpv and https://github.com/zhongfly/mpv-winbuild',
  'Trully loads libmpv-2.dll at run time; you can replace it with another build of the same API.',
  '',
].join('\n');

const out = path.join(__dirname, '..', 'vendor', 'libmpv');
const stamp = path.join(out, 'VERSION');

async function download() {
  let last;
  for (const url of URLS) {
    try {
      console.log('descarc', url);
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (e) { last = e; console.log('  nu merge: ' + e.message); }
  }
  throw new Error('libmpv nu se poate descărca: ' + (last && last.message));
}

(async () => {
  if (process.platform !== 'win32') { console.log('libmpv: doar pe Windows'); return; }
  if (fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8').trim() === VERSION && fs.existsSync(path.join(out, 'libmpv-2.dll'))) {
    console.log(`libmpv ${VERSION} e deja în vendor/libmpv`);
    return;
  }
  const archive = await download();
  const sum = crypto.createHash('sha256').update(archive).digest('hex');
  if (sum !== SHA256) throw new Error(`suma SHA-256 nu se potrivește (${sum}); nu folosesc arhiva`);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'trully-libmpv-'));
  try {
    const file = path.join(work, FILE);
    fs.writeFileSync(file, archive);
    execFileSync(require('7zip-bin').path7za, ['x', '-y', '-o' + work, file, 'libmpv-2.dll'], { stdio: 'ignore' });
    fs.mkdirSync(out, { recursive: true });
    fs.copyFileSync(path.join(work, 'libmpv-2.dll'), path.join(out, 'libmpv-2.dll'));
    fs.writeFileSync(path.join(out, 'LICENSE.txt'), LICENSE);
    fs.writeFileSync(stamp, VERSION + '\n');
    console.log(`libmpv ${VERSION} pus în vendor/libmpv (SHA-256 verificat)`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
