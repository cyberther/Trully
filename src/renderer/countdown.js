// Numărătoarea „Episodul următor” între două actualizări de la Trully (care vin cam o dată pe secundă, neregulat):
// ecranul o calculează singur, cadru cu cadru, ca bara să se umple continuu și secundele să scadă exact o dată pe
// secundă. p: { remaining (secunde, cu zecimale), total, running } de la Trully; elapsedMs: de când a sosit.
// (Telecomanda de pe telefon are aceeași socoteală în remote.js.)
(function (root) {
  function countdownAt(p, elapsedMs) {
    const total = p.total || 10;
    const start = p.remaining != null ? p.remaining : p.seconds; // versiunile vechi trimiteau doar secunde
    const left = Math.max(0, start - (p.running ? elapsedMs / 1000 : 0));
    return {
      seconds: Math.max(1, Math.ceil(left - 1e-9)),
      fraction: Math.round(Math.min(1, Math.max(0, 1 - left / total)) * 10000) / 10000,
    };
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { countdownAt };
  else root.trullyCountdown = { countdownAt };
})(typeof window !== 'undefined' ? window : globalThis);
