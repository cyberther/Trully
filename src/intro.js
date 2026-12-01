// „Sari peste intro”: găsim muzica de început comună a două episoade din același sezon.
// Din primele minute de sunet facem amprente scurte (ca Chromaprint): la fiecare 32 ms, pe ferestre de 128 ms,
// cum se schimbă energia între benzi de frecvență vecine. Intro-ul e cea mai lungă zonă în care amprentele
// celor două episoade se potrivesc des (nu doar ici-colo, cum se întâmplă la întâmplare).
const { spawn } = require('child_process');

const RATE = 8000;           // Hz, mono
const FRAME = 1024;          // eșantioane pe fereastră (0,128 s)
const HOP = 256;             // pas între cadre (32 ms)
const BANDS = 12;            // benzi logaritmice între ~100 Hz și ~3,5 kHz → 11 biți pe cadru
const SECONDS = 420;         // căutăm în primele 7 minute
const MIN_INTRO = 15;        // secunde: mai scurt nu e intro
const MAX_INTRO = 150;
const MIN_CREDITS = 20;      // secunde: genericul de final are măcar atât
const FRAME_S = HOP / RATE;
const WINDOW = 62;           // cadre (~2 s) pe care măsurăm cât de des se potrivesc
const DENSITY = 0.3;         // la întâmplare ~11% (3 biți din 11); același sunet trece de 50%

// PCM mono 8 kHz din primele SECONDS secunde
function decode(ffmpeg, input, signal) {
  return new Promise((resolve, reject) => {
    const args = ['-hide_banner', '-v', 'error', '-nostdin', '-t', String(SECONDS), '-i', input, '-map', '0:a:0',
      '-ac', '1', '-ar', String(RATE), '-f', 's16le', 'pipe:1'];
    const proc = spawn(ffmpeg, args, { windowsHide: true });
    const chunks = [];
    proc.stdout.on('data', (d) => chunks.push(d));
    proc.once('error', reject);
    const abort = () => proc.kill('SIGKILL');
    signal?.addEventListener('abort', abort, { once: true });
    proc.on('close', (code) => {
      signal?.removeEventListener('abort', abort);
      if (signal?.aborted) return reject(signal.reason);
      const buf = Buffer.concat(chunks);
      if (code !== 0 && buf.length < RATE * 2 * 30) return reject(new Error('ffmpeg ' + code));
      resolve(new Int16Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 2)));
    });
  });
}

// FFT radix-2 pe loc (re, im de lungime FRAME)
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}

// o amprentă de 11 biți pe cadru; cadrele fără sunet primesc -1
function fingerprint(pcm) {
  const edges = [];
  for (let b = 0; b <= BANDS; b++) edges.push(Math.round((100 * Math.pow(3500 / 100, b / BANDS)) / (RATE / FRAME)));
  const win = new Float64Array(FRAME).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FRAME - 1)));
  const frames = Math.max(0, Math.floor((pcm.length - FRAME) / HOP) + 1);
  const energies = [];
  const re = new Float64Array(FRAME), im = new Float64Array(FRAME);
  const loud = [];
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    for (let i = 0; i < FRAME; i++) { const v = pcm[f * HOP + i] / 32768; re[i] = v * win[i]; im[i] = 0; sum += v * v; }
    loud.push(Math.sqrt(sum / FRAME));
    fft(re, im);
    const e = new Float64Array(BANDS);
    for (let b = 0; b < BANDS; b++) {
      let acc = 0;
      for (let k = edges[b]; k < Math.max(edges[b] + 1, edges[b + 1]); k++) acc += re[k] * re[k] + im[k] * im[k];
      e[b] = Math.log(acc + 1e-9);
    }
    energies.push(e);
  }
  const out = new Int32Array(frames).fill(-1);
  const back = FRAME / HOP;
  for (let f = back; f < frames; f++) {
    if (loud[f] < 0.004) continue; // liniște
    let v = 0;
    for (let b = 0; b < BANDS - 1; b++) {
      const d = (energies[f][b] - energies[f][b + 1]) - (energies[f - back][b] - energies[f - back][b + 1]);
      if (d > 0) v |= 1 << b;
    }
    out[f] = v;
  }
  return out;
}

const popcount = (x) => { let c = 0; while (x) { x &= x - 1; c++; } return c; };

// Cea mai lungă zonă comună: votăm decalajul din potrivirile exacte, apoi, pe fiecare decalaj bun,
// marcăm cadrele asemănătoare (cel mult 3 biți diferiți) și păstrăm zona în care, pe ferestre de ~2 s,
// cel puțin DENSITY din cadre se potrivesc.
function commonSegment(a, b, { min = MIN_INTRO, max = MAX_INTRO } = {}) {
  const index = new Map();
  for (let j = 0; j < b.length; j++) {
    if (b[j] < 0) continue;
    if (!index.has(b[j])) index.set(b[j], []);
    index.get(b[j]).push(j);
  }
  const votes = new Map();
  for (let i = 0; i < a.length; i++) {
    const js = a[i] >= 0 && index.get(a[i]);
    if (!js || js.length > 60) continue; // valori prea comune nu spun nimic
    for (const j of js) votes.set(i - j, (votes.get(i - j) || 0) + 1);
  }
  const offsets = [...votes.entries()].sort((x, y) => y[1] - x[1]).slice(0, 10).map(([d]) => d);
  let best = null;
  for (const d of offsets) {
    const i0 = Math.max(0, d), i1 = Math.min(a.length, b.length + d);
    if (i1 - i0 < WINDOW) continue;
    const hit = new Uint8Array(i1 - i0);
    for (let i = i0; i < i1; i++) {
      const j = i - d;
      hit[i - i0] = a[i] >= 0 && b[j] >= 0 && popcount(a[i] ^ b[j]) <= 3 ? 1 : 0;
    }
    // densitate pe fereastră glisantă, centrată
    let acc = 0;
    const dense = new Uint8Array(hit.length);
    for (let k = 0; k < hit.length; k++) {
      acc += hit[k];
      if (k >= WINDOW) acc -= hit[k - WINDOW];
      if (k >= WINDOW - 1 && acc / WINDOW >= DENSITY) dense.fill(1, k - WINDOW + 1, k + 1);
    }
    let runStart = -1;
    for (let k = 0; k <= dense.length; k++) {
      if (k < dense.length && dense[k]) { if (runStart < 0) runStart = k; continue; }
      if (runStart >= 0) {
        // capetele exacte: primul și ultimul cadru potrivit din zonă
        let s0 = runStart, s1 = k - 1;
        while (s0 < s1 && !hit[s0]) s0++;
        while (s1 > s0 && !hit[s1]) s1--;
        if (!best || s1 - s0 > best.a1 - best.a0) best = { a0: s0 + i0, a1: s1 + i0, b0: s0 + i0 - d, b1: s1 + i0 - d };
        runStart = -1;
      }
    }
  }
  if (!best) return null;
  const len = (best.a1 - best.a0) * FRAME_S;
  if (len < min || len > max) return null;
  return {
    a: { start: +(best.a0 * FRAME_S).toFixed(1), end: +(best.a1 * FRAME_S).toFixed(1) },
    b: { start: +(best.b0 * FRAME_S).toFixed(1), end: +(best.b1 * FRAME_S).toFixed(1) },
  };
}

// Genericul de final: melodia diferă des de la un episod la altul, deci îl căutăm după imagine: luminozitatea medie a ultimelor minute, un cadru la 2 s.
// Genericul e text pe fundal negru: luminozitate aproape de negru (16), câteva zeci de secunde la rând.
// format=gray: măsurăm mereu pe 8 biți. La video pe 10 biți (x265, HDR) negrul e 64, nu 16, iar genericul nu era găsit niciodată.
// format=gray întinde valorile pe toată scala: negrul e 0 (nu 16). Pragul 12 e vechiul 24 pe scala nouă, cu loc pentru
// textul alb al genericului; o scenă de noapte rămâne peste el (17-30).
const SCAN = 360;
// keyOnly (implicit): doar cadrele cheie (-skip_frame nokey) și cel mult 2 fire: o mostră la 2 s nu cere
// decodarea fiecărui cadru din ultimele 6 minute (mii de cadre 4K) și nu concurează cu conversia filmului.
// Un fișier cu cadre cheie foarte rare (un minut între ele) dă prea puține mostre: cine nu găsește genericul
// așa reîncearcă o dată cu keyOnly = false (toate cadrele).
function brightness(ffmpeg, input, signal, keyOnly = true) {
  return brightnessScan(ffmpeg, input, signal, keyOnly);
}
function brightnessScan(ffmpeg, input, signal, keyOnly) {
  return new Promise((resolve, reject) => {
    const args = ['-hide_banner', '-v', 'error', '-nostdin', '-threads', '2', ...(keyOnly ? ['-skip_frame', 'nokey'] : []), '-sseof', String(-SCAN), '-i', input, '-an', '-sn', '-dn',
      '-vf', 'fps=0.5,scale=96:-2,format=gray,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-', '-f', 'null', '-'];
    const proc = spawn(ffmpeg, args, { windowsHide: true });
    let out = '';
    proc.stdout.on('data', (d) => { out += d; });
    proc.once('error', reject);
    const abort = () => proc.kill('SIGKILL');
    signal?.addEventListener('abort', abort, { once: true });
    proc.on('close', (code) => {
      signal?.removeEventListener('abort', abort);
      if (signal?.aborted) return reject(signal.reason);
      const samples = [];
      let t = null;
      for (const line of out.split(/\r?\n/)) {
        const m = /pts_time:([\d.]+)/.exec(line);
        if (m) t = +m[1];
        const y = /YAVG=([\d.]+)/.exec(line);
        if (y && t != null) { samples.push({ t, y: +y[1] }); t = null; }
      }
      if (!samples.length) return reject(new Error('ffmpeg ' + code));
      resolve(samples);
    });
  });
}

// începutul genericului (secunde de la începutul zonei citite), sau null.
// Zona întunecată cea mai lungă care ține până aproape de final (logoul studioului de la sfârșit e permis).
function creditsFromBrightness(samples, span) {
  const dark = samples.map((s) => s.y <= 12);
  let best = null;
  // capătul zonei: orice cadru întunecat din ultimele 45 s (după el poate veni logoul studioului, luminos)
  for (let e = dark.length - 1; e >= 0 && span - samples[e].t <= 45; e--) {
    if (!dark[e]) continue;
    // înapoi cât timp, de la i la capăt, cel puțin 85% din cadre sunt întunecate
    let darkCount = 0, start = -1;
    for (let i = e; i >= 0; i--) {
      if (dark[i]) darkCount++;
      const ratio = darkCount / (e - i + 1);
      if (dark[i] && ratio >= 0.85) start = i;
      else if (e - i >= 5 && ratio < 0.6) break;
    }
    if (start >= 0 && samples[e].t - samples[start].t >= MIN_CREDITS && (best == null || start < best)) best = start;
  }
  return best == null ? null : samples[best].t;
}

module.exports = { decode, fingerprint, commonSegment, brightness, creditsFromBrightness, SCAN, SECONDS };
