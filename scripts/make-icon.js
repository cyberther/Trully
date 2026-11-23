// Desenează iconița Zbor (un avion de hârtie pe un pătrat albastru) ca PNG 256x256, fără dependențe.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const S = 256, SS = 4; // supersampling pentru margini netede
const inRounded = (x, y, r) => {
  const cx = Math.min(Math.max(x, r), S - r), cy = Math.min(Math.max(y, r), S - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
};
const inTri = (px, py, [a, b, c]) => {
  const s = (p1, p2, p3) => (p1[0] - p3[0]) * (p2[1] - p3[1]) - (p2[0] - p3[0]) * (p1[1] - p3[1]);
  const p = [px, py], d1 = s(p, a, b), d2 = s(p, b, c), d3 = s(p, c, a);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
};
// avionul de hârtie: aripa mare albă și cea mică, mai închisă
const wing = [[58, 128], [204, 62], [112, 150]];
const wing2 = [[112, 150], [204, 62], [138, 196]];
const fold = [[112, 150], [138, 196], [118, 170]];

const px = Buffer.alloc(S * S * 4);
for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
  let r = 0, g = 0, b = 0, a = 0;
  for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
    const fx = x + (sx + 0.5) / SS, fy = y + (sy + 0.5) / SS;
    if (!inRounded(fx, fy, 56)) continue;
    const t = (fx + fy) / (2 * S); // gradient diagonal
    let c = [22 + 40 * t, 70 + 110 * t, 170 + 85 * t];
    if (inTri(fx, fy, wing)) c = [255, 255, 255];
    else if (inTri(fx, fy, wing2)) c = [214, 232, 250];
    else if (inTri(fx, fy, fold)) c = [160, 196, 235];
    r += c[0]; g += c[1]; b += c[2]; a += 255;
  }
  const n = SS * SS, i = (y * S + x) * 4, cov = a / 255;
  px[i] = cov ? r / cov : 0; px[i + 1] = cov ? g / cov : 0; px[i + 2] = cov ? b / cov : 0; px[i + 3] = a / n;
}

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (buf) => { let c = 0xffffffff; for (const v of buf) c = crcTable[(c ^ v) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4); ihdr[8] = 8; ihdr[9] = 6;
const raw = Buffer.alloc((S * 4 + 1) * S);
for (let y = 0; y < S; y++) px.copy(raw, y * (S * 4 + 1) + 1, y * S * 4, (y + 1) * S * 4);
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
]);

const root = path.join(__dirname, '..');
for (const out of ['build/icon.png', 'src/renderer/icon.png']) {
  fs.mkdirSync(path.dirname(path.join(root, out)), { recursive: true });
  fs.writeFileSync(path.join(root, out), png);
}
console.log('iconiță scrisă');
