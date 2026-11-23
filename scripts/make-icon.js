// Iconița și ilustrația Trully, din poza Yorkie-ului (build/icon-source.webp):
// - build/icon.png (512) și src/renderer/icon.png (256): fața în profil, colțuri rotunjite
// - src/renderer/art/tv-scene.jpg: aceeași poză, cu acvariul înlocuit de un televizor
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const root = path.join(__dirname, '..');
const FF = require('ffmpeg-static');
const SRC = path.join(root, 'build', 'icon-source.webp');

// ---------- PNG RGBA ----------
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (buf) => { let c = 0xffffffff; for (const v of buf) c = crcTable[(c ^ v) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};
function png(rgba, S) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((S * 4 + 1) * S);
  for (let y = 0; y < S; y++) rgba.copy(raw, y * (S * 4 + 1) + 1, y * S * 4, (y + 1) * S * 4);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// Fața: decupaj pătrat din poză, colțuri rotunjite (cu margini netede).
function icon(size, out) {
  const rgba = execFileSync(FF, ['-v', 'error', '-i', SRC, '-vf',
    `crop=420:420:905:150,scale=${size}:${size}:flags=lanczos,eq=saturation=1.08:contrast=1.04,format=rgba`,
    '-frames:v', '1', '-f', 'rawvideo', '-'], { maxBuffer: 64 << 20 });
  const r = size * 0.22, ss = 4;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let cov = 0;
    for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) {
      const fx = x + (sx + 0.5) / ss, fy = y + (sy + 0.5) / ss;
      const cx = Math.min(Math.max(fx, r), size - r), cy = Math.min(Math.max(fy, r), size - r);
      if ((fx - cx) ** 2 + (fy - cy) ** 2 <= r * r) cov++;
    }
    rgba[(y * size + x) * 4 + 3] = Math.round((cov / (ss * ss)) * 255);
  }
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, png(rgba, size));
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

icon(512, path.join(root, 'build', 'icon.png'));
icon(256, path.join(root, 'src', 'renderer', 'icon.png'));
tvScene(path.join(root, 'src', 'renderer', 'art', 'tv-scene.jpg'));
console.log('iconița și scena gata');
