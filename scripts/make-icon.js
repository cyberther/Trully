// Iconița: Yorkie-ul pe pătratul verde-albastru (build/icon-yorkie.webp, colțuri rotunjite, transparente).
// Unde sistemul taie altfel (cerc, dreptunghi, Android TV vechi), chipul stă în centru, mai mic,
// iar restul se umple cu aceeași culoare de fundal. Ilustrația de bun venit folosește fotografia cu acvariul.
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const VENDOR_FF = path.join(root, 'vendor', 'ffmpeg', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
const FF = fs.existsSync(VENDOR_FF) ? VENDOR_FF : require('ffmpeg-static');
const SRC = path.join(root, 'build', 'icon-source.webp');
const YORKIE = path.join(root, 'build', 'icon-yorkie.webp');
const BG = '0x014F55'; // fundalul iconiței
const APK = path.join(root, '..', 'TrullyAPK', 'app', 'src', 'main', 'res');
// chipul singur: fundalul verde-albastru devine transparent, ca marginea vechiului pătrat să nu se vadă
// (colțurile transparente se umplu întâi cu fundalul, altfel colorkey le face negre)
const FACE = `[1:v]format=rgba[src];color=c=${BG}:s=1254x1254:d=0.04,format=rgba[cbg];[cbg][src]overlay=0:0,format=rgba,colorkey=${BG}:0.12:0.08`;

const ff = (args, opts) => execFileSync(FF, ['-v', 'error', '-y', ...args], opts);
const out = (p) => { fs.mkdirSync(path.dirname(p), { recursive: true }); return p; };

// așa cum e: pătratul rotunjit, cu colțurile transparente (Windows, fereastra Trully)
function rounded(size, file) {
  ff(['-i', YORKIE, '-vf', `scale=${size}:${size}:flags=lanczos,format=rgba`, '-frames:v', '1', out(file)]);
}

// pătrat plin, fără transparență: chipul la scale din latură, în centru, restul în culoarea fundalului
function filled(size, scale, file) {
  const inner = Math.round(size * scale);
  ff(['-f', 'lavfi', '-i', `color=c=${BG}:s=${size}x${size}:d=0.04`, '-i', YORKIE, '-filter_complex',
    `${FACE},scale=${inner}:${inner}:flags=lanczos[f];[0:v][f]overlay=(W-w)/2:(H-h)/2,format=rgb24`,
    '-frames:v', '1', out(file)]);
}

// Android (adaptive icon): planul din față e transparent, cu iconița plină în zona sigură (66% din 108 dp);
// sistemul pune dedesubt fundalul de aceeași culoare și taie forma pe care o vrea (cerc, pătrat, picătură)
function adaptiveForeground(size, file) {
  const inner = Math.round(size * 0.62);
  ff(['-f', 'lavfi', '-i', `color=c=black@0:s=${size}x${size}:d=0.04,format=rgba`, '-i', YORKIE,
    '-filter_complex', `${FACE},scale=${inner}:${inner}:flags=lanczos[f];[0:v][f]overlay=(W-w)/2:(H-h)/2,format=rgba`,
    '-frames:v', '1', out(file)]);
}

// bannerul Android TV (16:9): fundal plin, chipul în stânga și numele în dreapta
function banner(w, h, file) {
  const face = Math.round(h * 0.8);
  const font = 'segoeuib.ttf'; // din C:/Windows/Fonts (ffmpeg rulează acolo, ca drumul să nu aibă „:”)
  ff(['-f', 'lavfi', '-i', `color=c=${BG}:s=${w}x${h}:d=0.04`, '-i', YORKIE, '-filter_complex',
    `${FACE},scale=${face}:${face}:flags=lanczos[f];[0:v][f]overlay=${Math.round(h * 0.08)}:(H-h)/2,` +
    `drawtext=fontfile=${font}:text=Trully:fontcolor=0xF8DDB0:fontsize=${Math.round(h * 0.27)}:x=${Math.round(h * 0.08 + face + h * 0.05)}:y=(h-text_h)/2-${Math.round(h * 0.03)},format=rgb24`,
    '-frames:v', '1', out(file)], { cwd: 'C:/Windows/Fonts' });
}

// Scena: acvariul (stânga sus, ~0..495 × 0..470 în poza de 1600×900) devine un televizor pe același dulap.
function tvScene(out) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  execFileSync(FF, ['-v', 'error', '-y', '-i', SRC,
    '-filter_complex',
    // pe ecran rulează chiar acvariul (Yorkie-ul se uită tot la pești, acum la televizor);
    // ramă neagră, o umbră fină pe dulap și un luciu discret pe ecran
    '[0:v]split[src][full];' +
    '[src]crop=470:400:4:30,scale=478:436,eq=contrast=1.05:saturation=1.1[scr];' +
    'color=c=0x0B0B0F:s=504x480:d=0.04[bez];' +
    '[full][bez]overlay=x=-6:y=-10[a];' +
    '[a][scr]overlay=x=0:y=10[b];' +
    '[b]drawbox=x=0:y=470:w=498:h=5:color=black@0.35:t=fill,' +
    'drawbox=x=0:y=10:w=478:h=436:color=white@0.03:t=fill,' +
    'scale=1280:720:flags=lanczos[o]',
    '-map', '[o]', '-frames:v', '1', '-q:v', '3', out]);
}

// Windows (installer, scurtătură, bara de activități) și fereastra Trully; din icon.png se face și icon.ico
rounded(512, path.join(root, 'build', 'icon.png'));
require('./make-ico');
rounded(256, path.join(root, 'src', 'renderer', 'icon.png'));
// Mac (Dock, Finder): pătratul rotunjit la 824 px pe o pânză transparentă de 1024, cu marginea cerută de macOS
ff(['-f', 'lavfi', '-i', 'color=c=black@0:s=1024x1024:d=0.04,format=rgba', '-i', YORKIE, '-filter_complex',
  '[1:v]scale=824:824:flags=lanczos,format=rgba[f];[0:v][f]overlay=100:100,format=rgba', '-frames:v', '1', out(path.join(root, 'build', 'icon-mac.png'))]);
// telecomanda de pe telefon (iOS / Android taie singure colțurile; „maskable” cere chipul în cercul de 80%)
filled(192, 0.8, path.join(root, 'src', 'remote', 'icon-192.png'));
filled(512, 0.8, path.join(root, 'src', 'remote', 'icon-512.png'));
// aplicația de pe televizor, dacă proiectul e alături
if (fs.existsSync(APK)) {
  filled(96, 0.88, path.join(APK, 'mipmap-xhdpi', 'ic_launcher.png'));
  filled(144, 0.88, path.join(APK, 'mipmap-xxhdpi', 'ic_launcher.png'));
  filled(192, 0.88, path.join(APK, 'mipmap-xxxhdpi', 'ic_launcher.png'));
  adaptiveForeground(216, path.join(APK, 'mipmap-xhdpi', 'ic_launcher_foreground.png'));
  adaptiveForeground(432, path.join(APK, 'mipmap-xxxhdpi', 'ic_launcher_foreground.png'));
  banner(320, 180, path.join(APK, 'drawable', 'banner.png'));
  banner(640, 360, path.join(APK, 'drawable-xhdpi', 'banner.png'));
}
tvScene(path.join(root, 'src', 'renderer', 'art', 'tv-scene.jpg'));
console.log('iconița și scena gata');
