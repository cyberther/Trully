// Argumentele cu care e pornit Trully: filmele deschise cu „Deschide cu Trully”, linkurile magnet și fișierele
// .torrent (de la browser sau de la a doua pornire). packaged = app.isPackaged; exists = fs.existsSync (în teste, simulat).
const fs = require('fs');

// în aplicația instalată primul argument e programul; în dezvoltare (electron .), și calea aplicației
const launchArgs = (argv, packaged) => argv.slice(packaged ? 1 : 2);

function torrentArgs(argv, packaged, exists = fs.existsSync) {
  return launchArgs(argv, packaged).filter((a) => /^magnet:\?/i.test(a) || (/\.torrent$/i.test(a) && exists(a)));
}

function fileArgs(argv, packaged, exists = fs.existsSync) {
  return launchArgs(argv, packaged).filter((a) => exists(a) && !/\.torrent$/i.test(a));
}

// A doua pornire venită cât Trully se închide: tot ce a adus (filme și torrente) trece la repornire,
// unde e citit din nou ca la orice pornire. Înainte trecea doar filmele, iar linkul magnet se pierdea.
function relaunchArgs(argv, packaged, exists = fs.existsSync) {
  return [...fileArgs(argv, packaged, exists), ...torrentArgs(argv, packaged, exists)];
}

// Ce trebuie deschis după repornire trece printr-un fișier, nu prin argumentele lui app.relaunch: pe Windows,
// repornirea nu mai are loc dacă după un link magnet vine vreun argument (alt link, un film, un .torrent).
// Fișierul e citit o singură dată; unul mai vechi de MAX_AGE (repornirea n-a mai avut loc) e ignorat.
const MAX_AGE = 2 * 60 * 1000;

function saveHandoff(file, items, at = Date.now()) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ at, items }));
  fs.renameSync(tmp, file);
}

function takeHandoff(file, now = Date.now()) {
  let data = null;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { /* lipsește sau e stricat */ }
  try { fs.rmSync(file, { force: true }); } catch (_) {}
  if (!data || !Array.isArray(data.items) || !(now - Number(data.at) < MAX_AGE)) return [];
  return data.items.filter((x) => typeof x === 'string' && x);
}

module.exports = { launchArgs, torrentArgs, fileArgs, relaunchArgs, saveHandoff, takeHandoff };
