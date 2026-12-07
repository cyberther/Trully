// Iconița Windows (build/icon.ico): mărimile mici ca bitmap, 256×256 ca PNG, ca în electron.exe.
// electron-builder 26 făcea din icon.png un .ico numai cu PNG-uri, pe care Windows nu le arată în mărimile mici:
// installerul și Trully.exe aveau iconița generică de program.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const pkg = require('../package.json');

const ICO = path.join(__dirname, '..', 'build', 'icon.ico');

function entries(buf) {
  assert.strictEqual(buf.readUInt16LE(0), 0, 'rezervat');
  assert.strictEqual(buf.readUInt16LE(2), 1, 'tip: iconiță');
  const n = buf.readUInt16LE(4);
  return Array.from({ length: n }, (_, i) => {
    const o = 6 + i * 16;
    const size = buf.readUInt32LE(o + 8);
    const off = buf.readUInt32LE(o + 12);
    const data = buf.subarray(off, off + size);
    return { w: buf[o] || 256, h: buf[o + 1] || 256, png: data.subarray(0, 4).toString('hex') === '89504e47', data };
  });
}

test('icon.ico are toate mărimile Windows; mici ca bitmap, 256 ca PNG', () => {
  const list = entries(fs.readFileSync(ICO));
  assert.deepStrictEqual(list.map((e) => e.w), [16, 24, 32, 48, 64, 128, 256]);
  for (const e of list) {
    assert.strictEqual(e.png, e.w === 256, `${e.w}×${e.w}: ${e.png ? 'PNG' : 'bitmap'}`);
    if (!e.png) {
      // BITMAPINFOHEADER: 40 de octeți, înălțimea dublă (imaginea + masca), 32 de biți
      assert.strictEqual(e.data.readUInt32LE(0), 40);
      assert.strictEqual(e.data.readInt32LE(4), e.w);
      assert.strictEqual(e.data.readInt32LE(8), e.w * 2);
      assert.strictEqual(e.data.readUInt16LE(14), 32);
      const mask = Math.ceil(e.w / 32) * 4 * e.w;
      assert.strictEqual(e.data.length, 40 + e.w * e.w * 4 + mask);
    }
  }
});

test('iconița nu e goală: colțurile sunt transparente, mijlocul e opac (Yorkie pe verde-albastru)', () => {
  const e = entries(fs.readFileSync(ICO)).find((x) => x.w === 32);
  const px = (x, y) => 40 + ((31 - y) * 32 + x) * 4; // rândurile bitmap-ului sunt de jos în sus
  assert.ok(e.data[px(0, 0) + 3] < 40, 'colțul e transparent');
  assert.ok(e.data[px(16, 16) + 3] > 200, 'mijlocul e opac');
});

test('Windows folosește icon.ico (nu lasă electron-builder să-l facă din PNG)', () => {
  assert.strictEqual(pkg.build.win.icon, 'build/icon.ico');
});
