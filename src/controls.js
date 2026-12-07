// Calculele comenzilor de redare, fără Electron (ca să poată fi testate).

// Unde ajunge o derulare: cel mult la o secundă înainte de final. Cu durata necunoscută (0, de exemplu un .ts
// fără durată în antet), exact unde ai cerut; înainte, „durata − 1” dădea −1 și orice derulare ajungea la început.
function seekTarget(value, duration) {
  const to = Math.max(0, +value || 0);
  return Number.isFinite(duration) && duration > 1 ? Math.min(to, duration - 1) : to;
}

// Volumul după un pas de pe telefon (5%, în sus sau în jos). 0 e o valoare reală: înainte era luat drept
// „necunoscut”, iar un „volum jos” la 0 îl ridica la 45%. Doar volumul chiar necunoscut pornește de la jumătate.
function phoneVolume(level, direction) {
  const from = Number.isFinite(level) ? level : 0.5;
  const next = from + Math.sign(+direction || 1) * 0.05;
  return Math.round(Math.max(0, Math.min(1, next)) * 100) / 100;
}

module.exports = { seekTarget, phoneVolume };
