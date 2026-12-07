// build/icon.ico pentru Windows (installer, Trully.exe, scurtături), din build/icon.png.
// Ca în electron.exe: mărimile mici ca bitmap pe 32 de biți (cu transparență), 256×256 ca PNG. electron-builder 26
// făcea din icon.png un .ico numai cu PNG-uri, iar Windows le arăta pe cele mici ca iconița generică de program.
// node scripts/make-ico.js (rulează și din make-icon.js)
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const SRC = path.join(root, 'build', 'icon.png');
const OUT = path.join(root, 'build', 'icon.ico');
const VENDOR_FF = path.join(root, 'vendor', 'ffmpeg', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
const FF = fs.existsSync(VENDOR_FF) ? VENDOR_FF : require('ffmpeg-static');
const SIZES = [16, 24, 32, 48, 64, 128, 256];

const scaled = (size, format) => execFileSync(FF, ['-v', 'error', '-i', SRC, '-vf', `scale=${size}:${size}:flags=lanczos`,
  '-frames:v', '1', ...(format === 'png' ? ['-f', 'image2pipe', '-c:v', 'png'] : ['-f', 'rawvideo', '-pix_fmt', 'bgra']), '-'], { maxBuffer: 64 << 20 });

// bitmap pe 32 de biți: antetul, pixelii BGRA de jos în sus, apoi masca AND (zero: transparența vine din alfa)
function bitmap(size) {
  const bgra = scaled(size, 'raw');
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8); // imaginea + masca
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  header.writeUInt32LE(size * size * 4, 20);
  const rows = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) bgra.copy(rows, (size - 1 - y) * size * 4, y * size * 4, (y + 1) * size * 4);
  const mask = Buffer.alloc(Math.ceil(size / 32) * 4 * size);
  return Buffer.concat([header, rows, mask]);
}

const images = SIZES.map((s) => ({ size: s, data: s === 256 ? scaled(256, 'png') : bitmap(s) }));
const dir = Buffer.alloc(6 + images.length * 16);
dir.writeUInt16LE(0, 0);
dir.writeUInt16LE(1, 2);
dir.writeUInt16LE(images.length, 4);
let offset = dir.length;
images.forEach((im, i) => {
  const o = 6 + i * 16;
  dir[o] = im.size === 256 ? 0 : im.size;
  dir[o + 1] = im.size === 256 ? 0 : im.size;
  dir.writeUInt16LE(1, o + 4);   // planuri
  dir.writeUInt16LE(32, o + 6);  // biți pe pixel
  dir.writeUInt32LE(im.data.length, o + 8);
  dir.writeUInt32LE(offset, o + 12);
  offset += im.data.length;
});
fs.writeFileSync(OUT, Buffer.concat([dir, ...images.map((im) => im.data)]));
console.log(`build/icon.ico: ${SIZES.join(', ')} px (256 ca PNG), ${Math.round(offset / 1024)} KB`);
