// Compilează modulul nativ native/electron-libmpv pentru versiunea de Electron din package.json (doar pe Windows).
// Cere Visual Studio Build Tools cu „Desktop development with C++”. Rezultatul:
// native/electron-libmpv/build/Release/electron-libmpv.node (intră în installer, lângă app.asar).
// node scripts/build-libmpv.js
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');

if (process.platform !== 'win32') { console.log('electron-libmpv: doar pe Windows'); process.exit(0); }
const root = path.join(__dirname, '..');
const dir = path.join(root, 'native', 'electron-libmpv');
const electron = require(path.join(root, 'node_modules', 'electron', 'package.json')).version;
const gyp = require.resolve('node-gyp/bin/node-gyp.js', { paths: [root] });
const out = path.join(dir, 'build', 'Release', 'electron-libmpv.node');
const stamp = path.join(dir, 'build', 'ELECTRON');
if (fs.existsSync(out) && fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8').trim() === electron
  && fs.statSync(out).mtimeMs > Math.max(...['index.cc', 'binding.gyp'].map((f) => fs.statSync(path.join(dir, f)).mtimeMs))) {
  console.log(`electron-libmpv e deja compilat pentru Electron ${electron}`);
  process.exit(0);
}
console.log(`compilez electron-libmpv pentru Electron ${electron}`);
execFileSync(process.execPath, [gyp, 'rebuild', `--target=${electron}`, '--arch=x64', '--dist-url=https://electronjs.org/headers'],
  { cwd: dir, stdio: 'inherit' });
fs.writeFileSync(stamp, electron + '\n');
console.log('gata: ' + path.relative(root, out));
