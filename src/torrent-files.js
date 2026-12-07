// Un fișier dintr-un torrent e descărcat doar dacă e întreg pe disc, nu doar după procentul ținut minte:
// pe un folder din rețea (NAS), ultimele bucăți pot rămâne nescrise deși torrentul le-a verificat. Așa a
// rămas Street Fighter cu 33 MB lipsă la final: reluat de acolo, televizorul primea „416” de la Trully.
// saved: torrentul ținut minte ({ progress, files }); stat: fs.statSync (în teste, simulat).
const fs = require('fs');

function torrentFileState(saved, index, file, stat = fs.statSync) {
  if (!saved || !saved.progress || !(saved.progress[index] >= 1)) return { complete: false };
  let size;
  try { size = stat(file).size; } catch (_) { return { complete: false }; }
  const entry = (saved.files || []).find((f) => f.index === index);
  const length = entry && entry.length;
  if (!length || size >= length) return { complete: true };
  return { complete: false, short: { size, length } };
}

module.exports = { torrentFileState };
