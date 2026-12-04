// Același film pe mai multe dispozitive: ce face un dispozitiv însoțitor ca să țină pasul cu cel principal.
// Funcția e pură (fără rețea, fără Electron), ca s-o putem testa. Dispozitivul principal comandă: pauză, reluare și
// derulare le primesc și celelalte; dacă un dispozitiv rămâne în urmă sau o ia înainte, îl derulăm la poziția principalului.
//
// Un televizor nu poate fi sincronizat la milisecundă: după o derulare, fiecare își umple din nou memoria tampon, iar
// întârzierea diferă de la un model la altul. De aceea corectăm doar o diferență mai mare de DRIFT secunde și nu mai
// des de COOLDOWN, ca să nu derulăm una după alta (fiecare derulare e ea însăși o pauză de câteva secunde).

const DRIFT = 1.5;         // diferența de la care derulăm dispozitivul însoțitor, în secunde
const PAUSED_DRIFT = 0.6;  // pe pauză, imaginea trebuie să fie aceeași, așa că toleranța e mai mică
const COOLDOWN = 15000;    // cât așteptăm între două derulări de corectare, în milisecunde
const LEAD = 0.8;          // derulăm puțin înainte, cât durează reluarea pe televizor

const BUSY = new Set(['BUFFERING', 'LOADING']);

// Unde ar trebui să fie acum un player: poziția raportată, plus timpul scurs de atunci dacă rulează.
function expected(st, now) {
  const pos = Number(st.pos) || 0;
  return st.state === 'PLAYING' && st.at ? pos + Math.max(0, now - st.at) / 1000 : pos;
}

// primary, mirror: { state: 'PLAYING' | 'PAUSED' | 'BUFFERING' | 'IDLE', pos (s), at (când s-a raportat, ms) }
// întoarce { action: 'none' | 'pause' | 'play' | 'seek', to?, drift } (drift = principal − însoțitor, în secunde, sau null)
function plan(primary, mirror, { now = Date.now(), lastSeekAt = 0, force = false, drift = DRIFT, pausedDrift = PAUSED_DRIFT, cooldown = COOLDOWN, lead } = {}) {
  if (!Number.isFinite(lead)) lead = LEAD;
  if (!primary || !mirror) return { action: 'none', drift: null };
  // încarcă sau s-a oprit: nu e momentul să-l atingem
  if (BUSY.has(primary.state) || BUSY.has(mirror.state) || mirror.state === 'IDLE' || primary.state === 'IDLE') return { action: 'none', drift: null };
  const p = expected(primary, now);
  const m = expected(mirror, now);
  const diff = p - m;
  const rounded = Math.round(diff * 10) / 10;
  const mayCorrect = force || now - lastSeekAt >= cooldown;

  if (primary.state === 'PAUSED') {
    if (mirror.state === 'PLAYING') return { action: 'pause', drift: rounded };
    if (mirror.state === 'PAUSED' && Math.abs(diff) > pausedDrift && mayCorrect) return { action: 'seek', to: Math.max(0, p), drift: rounded };
    return { action: 'none', drift: rounded };
  }
  // principalul rulează
  if (mirror.state === 'PAUSED') return { action: 'play', drift: rounded };
  if (Math.abs(diff) > (force ? 0.4 : drift) && mayCorrect) return { action: 'seek', to: Math.max(0, p + lead), drift: rounded };
  return { action: 'none', drift: rounded };
}

// După o derulare, decalajul care a rămas arată cât durează reluarea pe televizorul ăsta (fiecare model își umple memoria tampon
// în alt ritm): data viitoare derulăm mai înainte cu atât. Cu 0,8 din decalaj, în două-trei corecții ajunge la valoarea bună.
function nextLead(lead, drift, { min = 0.3, max = 8, gain = 0.8 } = {}) {
  const l = (Number.isFinite(lead) ? lead : LEAD) + gain * (Number(drift) || 0);
  return Math.min(max, Math.max(min, l));
}

// Când principalul e calculatorul, el urmează televizorul: pe calculator putem schimba viteza foarte puțin (nu se
// aude), pe când o derulare pe televizor îl oprește câteva secunde și lasă oricum o diferență.
// diff = unde ar trebui să fie calculatorul − unde e (secunde). jump: diferența e prea mare, derulăm calculatorul.
const FOLLOW_OK = 0.08, FOLLOW_JUMP = 1.5, FOLLOW_MAX = 0.08;
function follow(diff) {
  const d = Math.abs(diff);
  if (d > FOLLOW_JUMP) return { jump: true, rate: 1 };
  if (d < FOLLOW_OK) return { jump: false, rate: 1 };
  return { jump: false, rate: Math.round((1 + Math.max(-FOLLOW_MAX, Math.min(FOLLOW_MAX, diff / 4))) * 1000) / 1000 };
}

// Un dispozitiv trebuie să fie în rețea și să nu fie calculatorul (fereastra Trully sau mpv).
function canMirror(device) {
  return !!device && !device.local && !device.native;
}

module.exports = { follow, plan, expected, canMirror, nextLead, DRIFT, PAUSED_DRIFT, COOLDOWN, LEAD };
