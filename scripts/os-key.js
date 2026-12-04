// Înainte de compilare: cheia OpenSubtitles a aplicației, din variabila OPENSUBTITLES_KEY (în CI, secretul cu același nume),
// scrisă în src/os-key.js, care nu intră în git. Fără variabilă, aplicația cere cheia utilizatorului, ca până acum.
const fs = require('fs');
const path = require('path');

const key = (process.env.OPENSUBTITLES_KEY || '').trim();
const target = path.join(__dirname, '..', 'src', 'os-key.js');
if (!key) {
  console.log('OPENSUBTITLES_KEY lipsește: compilez fără cheie OpenSubtitles.');
} else {
  const covered = Buffer.from(key, 'utf8').reverse().toString('base64');
  fs.writeFileSync(target, `module.exports = '${covered}';\n`);
  console.log('Cheia OpenSubtitles e pusă în aplicație.');
}
