// Analiza fișierelor, decizia redare directă / transcodare, sesiuni HLS și subtitrări.
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { tr } = require('./renderer/i18n');

const unpacked = (p) => p.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
// FFmpeg actual (scripts/fetch-ffmpeg.js → vendor/ffmpeg, în aplicația instalată resources/ffmpeg);
// dacă lipsește, cel din ffmpeg-static / ffprobe-static.
function binary(name, fallback) {
  const dirs = [process.resourcesPath && path.join(process.resourcesPath, 'ffmpeg'), path.join(__dirname, '..', 'vendor', 'ffmpeg')];
  for (const dir of dirs.filter(Boolean)) {
    const p = path.join(dir, name);
    if (fs.existsSync(p)) return p;
  }
  // ffmpeg-static / ffprobe-static sunt doar pentru dezvoltare (în aplicația instalată e FFmpeg din resources)
  try { return fallback(); } catch (_) { return name; }
}
const EXE = process.platform === 'win32' ? '.exe' : '';
const FFMPEG = binary('ffmpeg' + EXE, () => unpacked(require('ffmpeg-static')));
const FFPROBE = binary('ffprobe' + EXE, () => unpacked(require('ffprobe-static').path));

const SEGMENT = 6; // secunde per segment HLS
const VIDEO_EXT = ['.mp4', '.m4v', '.mkv', '.avi', '.mov', '.webm', '.ts', '.m2ts', '.mts', '.wmv', '.flv', '.mpg', '.mpeg', '.vob', '.3gp', '.ogv', '.divx', '.xvid', '.rmvb'];
const SUB_EXT = ['.srt', '.vtt', '.ass', '.ssa', '.sub', '.smi', '.sami'];
const TEXT_SUB_CODECS = ['subrip', 'srt', 'ass', 'ssa', 'webvtt', 'mov_text', 'text', 'microdvd', 'sami'];
const IMAGE_SUB_CODECS = ['hdmv_pgs_subtitle', 'dvd_subtitle', 'dvb_subtitle', 'xsub'];

// ---------- Încălzirea FFmpeg (Windows) ----------
// Pe Windows, pornirea lui ffmpeg.exe sau ffprobe.exe (câte 110 MB) ține pe loc firul care o face: 0,3 s pe un
// calculator rapid, secunde pe un laptop vechi (Windows Defender le verifică). E rapidă (câteva ms) doar cât
// rulează deja o copie a aceluiași program. Așa că un fir separat (worker) pornește la începutul pornirii Trully
// câte un ffmpeg și un ffprobe care doar așteaptă date pe intrare (fără procesor) și rămân deschise cât rulează
// Trully. Prima pornire, cea lentă, are loc în acel fir; după ea, toate pornirile din procesul principal (encoderul,
// analiza, miniaturile, conversia) durează câteva milisecunde. Până e gata, primele porniri de aici o așteaptă.
// Cele două se închid singure când se închide Trully (chiar și la o oprire bruscă): li se închide intrarea.
let warm = Promise.resolve();
let warmWorker = null;
function warmUp(log = () => {}) {
  if (process.platform !== 'win32' || warmWorker) return warm;
  const exes = [FFMPEG, FFPROBE].filter((f) => fs.existsSync(f));
  if (!exes.length) return warm;
  const t0 = Date.now();
  warm = new Promise((resolve) => {
    const done = (msg) => { clearTimeout(cap); resolve(); if (msg) log(msg); };
    // un fir agățat nu ține pe loc FFmpeg-ul pentru totdeauna
    const cap = setTimeout(() => done('încălzirea FFmpeg durează prea mult; nu o mai aștept'), 30000);
    try {
      const { Worker } = require('worker_threads');
      warmWorker = new Worker(`
        const { spawn } = require('child_process');
        const { workerData, parentPort } = require('worker_threads');
        // ffmpeg: citește sunet brut de pe intrare (care nu vine niciodată); ffprobe: așteaptă datele de analizat
        const waitArgs = (exe) => /ffprobe/i.test(exe) ? ['-v', 'quiet', '-i', 'pipe:0']
          : ['-hide_banner', '-v', 'quiet', '-f', 's16le', '-ar', '8000', '-ac', '1', '-i', 'pipe:0', '-f', 'null', '-'];
        const ms = workerData.map((exe) => {
          const t = Date.now();
          const p = spawn(exe, waitArgs(exe), { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
          p.on('error', () => {});
          return Date.now() - t;
        });
        parentPort.postMessage(ms);
      `, { eval: true, workerData: exes });
      // firul nu ține Trully (sau testele) pornite
      warmWorker.unref();
      warmWorker.once('message', (ms) => {
        done(`FFmpeg pregătit în fundal în ${((Date.now() - t0) / 1000).toFixed(1)} s (${exes.map((e, i) => path.basename(e) + ' ' + (ms[i] / 1000).toFixed(1) + ' s').join(', ')})`);
      });
      warmWorker.once('error', (e) => done('încălzirea FFmpeg: ' + e.message));
    } catch (e) { done('încălzirea FFmpeg: ' + e.message); }
  });
  return warm;
}

function run(cmd, args, opts = {}) {
  // primele porniri așteaptă încălzirea (de obicei gata deja)
  return warm.then(() => runNow(cmd, args, opts));
}
function runNow(cmd, args, opts) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 64 * 1024 * 1024, windowsHide: true, ...opts }, (err, stdout, stderr) => {
      if (err) { err.stderr = stderr; return reject(err); }
      resolve({ stdout, stderr });
    });
  });
}

// Fișiere care încă se descarcă (torrent): FFmpeg le citește prin serverul local, nu de pe disc.
const inputs = new Map();
function setInput(file, url) { if (url) inputs.set(file, url); else inputs.delete(file); }
const input = (file) => inputs.get(file) || file;
const isStreaming = (file) => inputs.has(file);

// ---------- Encodere hardware ----------

const ENCODERS = {
  h264_nvenc: ['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', '23', '-b:v', '0', '-profile:v', 'high', '-forced-idr', '1'],
  // -forced_idr: cadrele cheie forțate la 6 s devin IDR, deci segmentele HLS se taie exact unde spune lista
  // (fără el, derularea se poate bloca pe Intel Quick Sync și AMD)
  h264_qsv: ['-c:v', 'h264_qsv', '-preset', 'faster', '-global_quality', '23', '-profile:v', 'high', '-forced_idr', '1'],
  // Mac: encoderul hardware al sistemului. Calitatea constantă (-q:v) există doar pe Apple Silicon;
  // pe Mac-urile cu Intel folosim un bitrate fix.
  h264_videotoolbox: ['-c:v', 'h264_videotoolbox', ...(process.arch === 'arm64' ? ['-q:v', '60'] : ['-b:v', '8M']), '-profile:v', 'high', '-realtime', '1'],
  h264_amf: ['-c:v', 'h264_amf', '-quality', 'speed', '-rc', 'cqp', '-qp_i', '22', '-qp_p', '24', '-profile:v', 'high', '-forced_idr', '1'],
  libx264: ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-profile:v', 'high'],
};

let encoderPromise = null;

// ---------- Segmente HLS vechi ----------
// Segmentele rămase cu mai mult de PRUNE_BEHIND în urma celui cerut acum de televizor se șterg din
// folderul temporar (în fundal, cel mult o dată la 10 cereri). Fără asta, un film transcodat 2 ore lăsa
// câțiva GB, iar unul în modul „copiere” (segmente la bitrate-ul original) ocupa cât tot filmul.
// O derulare înapoi mai departe de atât regenerează segmentele (un FFmpeg nou, ca la orice derulare).
const PRUNE_BEHIND = 30; // segmente de 6 s = 3 minute
function pruneBehind(session, n) {
  session.pruneTick = (session.pruneTick || 0) + 1;
  if (session.pruneTick % 10 !== 1 || n <= PRUNE_BEHIND) return;
  // de aici în jos segmentele pot lipsi: highestReady() începe numărătoarea de aici, nu de la startSeg
  session.prunedBelow = Math.max(session.prunedBelow || 0, n - PRUNE_BEHIND);
  fsp.readdir(session.dir).then((names) => {
    for (const name of names) {
      const m = /^seg_(\d+)\.ts$/.exec(name);
      if (m && +m[1] < n - PRUNE_BEHIND) fsp.rm(path.join(session.dir, name), { force: true }).catch(() => {});
    }
  }).catch(() => {});
}

// ---------- Decodare pe placa video ----------
// La conversie, FFmpeg decodează filmul pe placa video (D3D11VA pe Windows: NVIDIA, Intel, AMD;
// VideoToolbox pe Mac) și doar filtrele și encoderul lucrează pe cadrele copiate în memorie. Un 4K HEVC
// HDR decodat pe procesor poate fi mai lent decât filmul; pe placa video, primul segment iese mult mai repede.
// Se folosește doar dacă un test scurt merge pe calculatorul ăsta; la o eroare în timpul filmului, sesiunea
// trece singură înapoi pe decodarea pe procesor.
let hwDecoder = null;
let hwDecoderPromise = null;
function detectHwDecoder() {
  if (!hwDecoderPromise) {
    hwDecoderPromise = (async () => {
      const candidate = process.platform === 'win32' ? 'd3d11va' : process.platform === 'darwin' ? 'videotoolbox' : null;
      if (!candidate) return null;
      const clip = path.join(require('os').tmpdir(), `trully-hwdec-${process.pid}.mp4`);
      try {
        await run(FFMPEG, ['-hide_banner', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:d=0.5', '-c:v', 'libx264',
          '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', clip], { timeout: 15000 });
        await run(FFMPEG, ['-hide_banner', '-v', 'error', '-hwaccel', candidate, '-i', clip, '-vf', 'scale=320:-2,format=yuv420p',
          '-f', 'null', '-'], { timeout: 15000 });
        hwDecoder = candidate;
      } catch (_) { hwDecoder = null; }
      fsp.rm(clip, { force: true }).catch(() => {});
      return hwDecoder;
    })();
  }
  return hwDecoderPromise;
}
// Decodarea pe placa video a eșuat în timpul unui film: nu o mai folosim până la repornirea aplicației
// (altfel fiecare film ar pierde întâi o încercare). Unele codecuri pe care placa nu le știe trec singure
// pe procesor, fără eroare, deci o eroare aici înseamnă o problemă reală a plăcii sau a driverului.
function hwDecoderFailed(log) {
  if (hwDecoder) (log || (() => {}))('decodarea pe placa video a eșuat; o opresc până la repornirea Trully');
  hwDecoder = null;
}
// decodarea pentru o sesiune: setarea utilizatorului (null = oprită), apoi testul de la pornire; nu pentru
// imaginea întrețesută (unele drivere o decodează greșit fără să dea eroare)
const hwFor = (option, v) => (option === null || !v || v.interlaced ? null : option || hwDecoder);
// opțiunile de intrare pentru decodarea pe placa video (gol dacă nu se folosește)
const hwInput = (hw) => (hw ? ['-hwaccel', hw] : []);
function detectEncoder() {
  if (!encoderPromise) {
    encoderPromise = (async () => {
      const candidates = process.platform === 'darwin' ? ['h264_videotoolbox'] : ['h264_nvenc', 'h264_qsv', 'h264_amf'];
      for (const name of candidates) {
        try {
          await run(FFMPEG, ['-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:d=0.5',
            '-pix_fmt', 'yuv420p', ...ENCODERS[name], '-f', 'null', '-'], { timeout: 15000 });
          return name;
        } catch (_) { /* nu e disponibil */ }
      }
      return 'libx264';
    })();
    // decodarea pe placa video se testează după encoder (nu întârzie alegerea lui)
    encoderPromise.then(() => detectHwDecoder()).catch(() => {});
  }
  return encoderPromise;
}

// ---------- Analiza fișierului ----------

async function probe(file) {
  const { stdout } = await run(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', input(file)], { timeout: 180000 });
  const data = JSON.parse(stdout);
  const streams = data.streams || [];
  const lang = (s) => (s.tags && (s.tags.language || s.tags.LANGUAGE)) || '';
  const title = (s) => (s.tags && (s.tags.title || s.tags.TITLE)) || '';

  const video = streams.find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
  const audio = streams.filter((s) => s.codec_type === 'audio').map((s, i) => ({
    index: i, codec: s.codec_name, profile: s.profile || null, channels: s.channels || 2, language: lang(s), title: title(s),
    default: !!(s.disposition && s.disposition.default),
  }));
  const subtitles = streams.filter((s) => s.codec_type === 'subtitle').map((s, i) => ({
    index: i, codec: s.codec_name, language: lang(s), title: title(s),
    image: IMAGE_SUB_CODECS.includes(s.codec_name),
    text: TEXT_SUB_CODECS.includes(s.codec_name),
    default: !!(s.disposition && s.disposition.default),
    forced: !!(s.disposition && s.disposition.forced),
  }));

  return {
    file,
    name: path.basename(file),
    format: (data.format && data.format.format_name) || '',
    start: parseFloat((data.format && data.format.start_time) || '0') || 0,
    duration: parseFloat((data.format && data.format.duration) || (video && video.duration) || '0') || 0,
    video: video ? {
      codec: video.codec_name, width: video.width, height: video.height,
      pixFmt: video.pix_fmt, profile: video.profile || '', level: video.level || 0,
      interlaced: video.field_order && !['progressive', 'unknown'].includes(video.field_order),
      ...hdrInfo(video),
    } : null,
    audio,
    subtitles,
    external: await findExternalSubs(file),
  };
}

// HDR10 / HDR10+ / HLG / Dolby Vision, din metadatele fluxului video.
function hdrInfo(v) {
  const side = v.side_data_list || [];
  const dovi = side.find((s) => /DOVI/i.test(s.side_data_type || ''));
  const plus = side.some((s) => /HDR10\+|dynamic metadata/i.test(s.side_data_type || ''));
  let hdr = null;
  if (v.color_transfer === 'smpte2084') hdr = plus ? 'HDR10+' : 'HDR10';
  else if (v.color_transfer === 'arib-std-b67') hdr = 'HLG';
  if (dovi) hdr = 'Dolby Vision';
  return { hdr, dvProfile: dovi ? dovi.dv_profile : null, transfer: v.color_transfer || null };
}

// probe() cu rezultatul ținut pe disc (în cacheDir), pentru fișierele locale: la repornire, un film deja
// analizat nu mai pornește ffprobe (0,3–3 s pe un HDD sau NAS). Cheia: calea, mărimea, data modificării și
// versiunea formatului (PROBE_VERSION: crește-o când se schimbă ce întoarce probe()). Subtitrările de lângă
// film (.srt) nu se țin în cache: pot apărea oricând, fără ca filmul să se schimbe.
const PROBE_VERSION = 1;
async function probeCached(file, cacheDir) {
  if (!cacheDir || isStreaming(file)) return probe(file);
  const st = await fsp.stat(file);
  const key = require('crypto').createHash('sha1').update(`${PROBE_VERSION}|${file}|${st.size}|${st.mtimeMs}`).digest('hex');
  const cacheFile = path.join(cacheDir, key + '.json');
  try {
    const info = JSON.parse(await fsp.readFile(cacheFile, 'utf8'));
    if (info && info.file === file) {
      // folosit acum: data fișierului din cache se actualizează (curățarea șterge doar ce nu se mai folosește)
      const now = new Date();
      fsp.utimes(cacheFile, now, now).catch(() => {});
      return { ...info, external: await findExternalSubs(file) };
    }
  } catch (_) { /* nu e în cache */ }
  const info = await probe(file);
  const { external, ...rest } = info;
  fsp.mkdir(cacheDir, { recursive: true }).then(() => fsp.writeFile(cacheFile, JSON.stringify(rest))).catch(() => {});
  return info;
}

// Șterge din cache rezultatele nefolosite de mult (fișiere mutate, șterse sau înlocuite).
async function pruneCache(dir, maxAgeDays = 90) {
  const limit = Date.now() - maxAgeDays * 86400000;
  const names = await fsp.readdir(dir).catch(() => []);
  for (const n of names) {
    const f = path.join(dir, n);
    const st = await fsp.stat(f).catch(() => null);
    if (st && st.mtimeMs < limit) await fsp.rm(f, { force: true }).catch(() => {});
  }
}

// Subtitrările de lângă film: Film.srt, Film.ro.srt, Film_en.srt, Film-forced.srt. Nu și ale altui film care doar
// începe la fel („Shrek 2.srt” e a lui „Shrek 2.mkv”, nu a lui „Shrek.mkv”; „Aliens.srt” nu e a lui „Alien.mkv”):
// după numele filmului vine un separator sau nimic, iar dintre filmele din folder câștigă cel cu numele cel mai lung.
async function findExternalSubs(file) {
  const dir = path.dirname(file);
  const base = path.basename(file, path.extname(file)).toLowerCase();
  let entries = [];
  try { entries = await fsp.readdir(dir); } catch (_) { return []; }
  const stem = (e) => path.basename(e, path.extname(e)).toLowerCase();
  const films = entries.filter((e) => VIDEO_EXT.includes(path.extname(e).toLowerCase())).map(stem);
  if (!films.includes(base)) films.push(base);
  const belongs = (sub, film) => sub.startsWith(film) && (sub.length === film.length || /[._\-\s]/.test(sub[film.length]));
  const owner = (sub) => films.filter((f) => belongs(sub, f)).sort((x, y) => y.length - x.length)[0];
  return entries
    .filter((e) => SUB_EXT.includes(path.extname(e).toLowerCase()) && owner(stem(e)) === base)
    .map((e) => {
      // ex: Film.ro.srt -> „ro”
      const rest = e.slice(base.length, -path.extname(e).length).replace(/^[._\-\s]+/, '');
      return { path: path.join(dir, e), name: e, language: rest };
    });
}

// ---------- Ce știe televizorul ----------
//
// Cast nu spune direct ce codecuri acceptă, așa că ghicim după model. Testat pe BRAVIA (Google TV):
// HEVC 10-bit HDR10 merge în MKV direct, MP4 direct și în HLS cu segmente TS copiate.
// setting: 'auto' | 'yes' | 'no' (Setări → „Televizorul știe HEVC, HDR și MKV”).
function deviceCaps(device, setting = 'auto') {
  if (setting === 'yes') return { hevc: true, hdr: true, mkv: true, uhd: true };
  if (setting === 'no') return { hevc: false, hdr: false, mkv: false, uhd: false };
  const m = `${(device && device.model) || ''} ${(device && device.name) || ''}`;
  const androidTv = /bravia|google tv|android|shield|philips|tcl|hisense|sharp|xiaomi|mi box|toshiba|skyworth|onn|streamer|nokia|motorola|kiwi|thomson|grundig|jvc/i.test(m);
  const ultra = /chromecast ultra/i.test(m);
  return { hevc: androidTv || ultra, hdr: androidTv || ultra, mkv: androidTv, uhd: androidTv || ultra };
}

// Aplicația Trully de pe televizor spune ce imagine decodează și ce HDR afișează. Fără raport, presupunem că merge.
function tvAppVideoOk(v, caps) {
  if (!v || !caps || !Array.isArray(caps.video) || !caps.video.length) return true;
  const name = { h264: 'h264', hevc: 'hevc', av1: 'av1', vp9: 'vp9', mpeg2video: 'mpeg2' }[v.codec];
  if (name && !caps.video.includes(name)) return false;
  return !(v.hdr && Array.isArray(caps.hdr) && !caps.hdr.length);
}

// Poate televizorul afișa imaginea așa cum e (fără conversie)?
function videoPassable(v, opts) {
  if (!v || v.interlaced) return false;
  const maxH = opts.uhd ? 2160 : 1080;
  if (v.height > maxH + 16) return false;
  if (v.codec === 'h264') {
    return ['yuv420p', 'yuvj420p'].includes(v.pixFmt) && !/High 10|4:2:2|4:4:4/.test(v.profile) && (!v.level || v.level <= 52);
  }
  if (v.codec === 'hevc') {
    if (!opts.hevc) return false;
    if (!['yuv420p', 'yuvj420p', 'yuv420p10le'].includes(v.pixFmt)) return false;
    if (v.hdr && !opts.hdr) return false;
    // Dolby Vision profil 5 nu are strat HDR10 de rezervă: îl trimitem doar unui televizor cu HDR
    return true;
  }
  return false;
}

// Poate Chromecast-ul să redea fișierul așa cum e?
function canDirectPlay(info, audioIndex, opts) {
  if (opts.forceTranscode || !info.video) return info.video ? false : isAudioDirect(info, audioIndex);
  const fmt = info.format; // ex: „mov,mp4,m4a,3gp,3g2,mj2” sau „matroska,webm”
  const ext = path.extname(info.file).toLowerCase();
  const mp4 = /mp4|mov/.test(fmt) && ['.mp4', '.m4v', '.mov'].includes(ext);
  const webm = ext === '.webm' && fmt.includes('webm');
  const mkv = opts.mkv && ext === '.mkv' && fmt.includes('matroska');
  const v = info.video;
  const videoOk = webm ? ['vp8', 'vp9'].includes(v.codec) : videoPassable(v, opts);
  // Redarea directă folosește pista audio implicită a fișierului.
  const a = info.audio[audioIndex];
  const defIdx = (info.audio.find((x) => x.default) || { index: 0 }).index;
  // Dolby trece direct doar spre un soundbar / receiver; pe boxele televizorului primește AAC stereo
  // (unele televizoare nu decodează Dolby primit prin Chromecast și rămân fără sunet)
  const dolby = opts.mkv && ['dd', 'ddp'].includes(opts.audioSystem);
  const okCodecs = ['aac', 'mp3', 'opus', 'vorbis', 'flac', ...(dolby ? ['ac3', 'eac3'] : [])];
  const audioOk = !a || (audioIndex === defIdx && okCodecs.includes(a.codec));
  return (mp4 || webm || mkv) && videoOk && audioOk;
}

// HDR (PQ / HLG) → SDR, ca imaginea convertită să nu iasă spălată.
// Tone mappingul rulează pe procesor: la 4K un segment de 6 s durează cam 11 s, deci filmul se oprește. Peste 1080p nu merge.
const TONEMAP_MAX_HEIGHT = 1080;
const convertHeight = (v, maxHeight) => (v && v.hdr ? Math.min(maxHeight, TONEMAP_MAX_HEIGHT) : maxHeight);
// Imaginea convertită încape în 16:9 la înălțimea dată (1080 → 1920×1080), cu proporțiile păstrate: un film lat de
// 3840×2020 iese 1920×1010, nu 2054×1080, pe care televizoarele Full HD (Samsung din 2012) îl refuză.
function fitScale(height, flags = '') {
  const h = height || 1080;
  return `scale=w='min(${Math.round(h * 16 / 9)},iw)':h='min(${h},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2${flags}`;
}
function hdrToSdr(fmtOut = 'yuv420p') {
  return 'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,' +
    `zscale=t=bt709:m=bt709:r=tv,format=${fmtOut}`;
}

function isAudioDirect(info) {
  const a = info.audio[0];
  return !!a && ['aac', 'mp3', 'opus', 'vorbis', 'flac'].includes(a.codec) && /mp3|mp4|m4a|ogg|flac|webm/.test(info.format);
}

// ---------- Sunet surround (Dolby) prin soundbar / receiver ----------
//
// Testat pe Google TV (BRAVIA): MKV/MP4 redat direct trece AC3 și E-AC3 nemodificate spre
// soundbar (passthrough). DTS se redă fără sunet, iar HLS cu segmente TS nu acceptă Dolby.
// Deci: Dolby compatibil → redare directă; altfel pregătim o copie MKV cu sunet Dolby.

const AUDIO_SYSTEMS = {
  stereo: { passthrough: [], target: null },
  dd: { passthrough: ['ac3'], target: 'ac3' },          // Dolby Digital 5.1
  ddp: { passthrough: ['ac3', 'eac3'], target: 'eac3' }, // Dolby Digital Plus (și Atmos în DD+)
};

function defaultAudioIndex(info) {
  const d = info.audio.find((a) => a.default);
  return d ? d.index : 0;
}

// Întoarce null (sunet stereo obișnuit) sau { kind: 'direct' | 'prepare', target, videoCopy }.
function surroundPlan(info, audioIndex, burnSubtitle, opts) {
  const sys = AUDIO_SYSTEMS[opts.audioSystem] || AUDIO_SYSTEMS.stereo;
  const a = info.audio[audioIndex];
  if (!sys.target || !a || !info.video || opts.forceTranscode) return null;
  const surroundSource = a.channels > 2 || ['ac3', 'eac3', 'dts', 'truehd', 'mlp'].includes(a.codec);
  if (!surroundSource) return null;
  const videoCopy = burnSubtitle == null && canCopyVideo(info, opts);
  const containerOk = /matroska|mp4|mov/.test(info.format) && ['.mkv', '.mp4', '.m4v', '.mov'].includes(path.extname(info.file).toLowerCase());
  // Redarea directă folosește pista audio implicită a fișierului.
  if (videoCopy && containerOk && audioIndex === defaultAudioIndex(info) && sys.passthrough.includes(a.codec)) {
    return { kind: 'direct', target: a.codec, videoCopy: true };
  }
  return { kind: 'prepare', target: sys.target, videoCopy };
}

// Copie MKV: video copiat (sau convertit dacă trebuie), sunetul ales → AC3/E-AC3 5.1.
function prepareSurround({ info, audioIndex, target, videoCopy, encoder, burnSubtitle, maxHeight, out, onProgress, signal }) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const args = ['-hide_banner', '-v', 'error', '-nostdin', '-y', '-i', input(info.file)];
    if (videoCopy) {
      args.push('-map', '0:v:0', '-c:v', 'copy');
    } else {
      const scale = fitScale(maxHeight);
      const pre = info.video.interlaced ? 'yadif=0:-1:1,' : '';
      const outFmt = encoder === 'h264_qsv' ? 'nv12' : 'yuv420p';
      const fmt = info.video.hdr ? hdrToSdr(outFmt) : `format=${outFmt}`;
      if (burnSubtitle != null) {
        args.push('-filter_complex', `[0:v:0][0:s:${burnSubtitle}]overlay=eof_action=pass,${pre}${scale},${fmt}[v]`, '-map', '[v]');
      } else {
        args.push('-map', '0:v:0', '-vf', `${pre}${scale},${fmt}`);
      }
      args.push(...ENCODERS[encoder]);
    }
    const ch = Math.min(6, info.audio[audioIndex].channels || 6);
    args.push('-map', `0:a:${audioIndex}`, '-c:a', target, '-b:a', target === 'eac3' ? '768k' : '640k', '-ac', String(ch),
      '-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1', '-f', 'matroska', '-progress', 'pipe:1', out + '.tmp');
    const proc = spawn(FFMPEG, args, { windowsHide: true });
    const abort = () => proc.kill('SIGKILL');
    signal?.addEventListener('abort', abort, { once: true });
    proc.once('error', reject);
    let err = '';
    proc.stderr.on('data', (d) => { err = (err + d).slice(-3000); });
    proc.stdout.on('data', (d) => {
      const m = String(d).match(/out_time_us=(\d+)/g);
      if (m && onProgress && info.duration) onProgress(Math.min(0.999, parseInt(m[m.length - 1].split('=')[1], 10) / 1e6 / info.duration));
    });
    proc.on('close', async (code) => {
      signal?.removeEventListener('abort', abort);
      if (signal?.aborted) return reject(signal.reason);
      if (code !== 0) return reject(new Error(tr("pregătirea sunetului a eșuat: ") + err.trim().split('\n').pop()));
      try { await fsp.rename(out + '.tmp', out); resolve(out); } catch (e) { reject(e); }
    });
  });
}

function contentTypeFor(file) {
  const ext = path.extname(file).toLowerCase();
  return ({ '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/mp4', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
    '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.flac': 'audio/flac', '.ogg': 'audio/ogg' })[ext] || 'video/mp4';
}

// ---------- Sesiune HLS cu transcodare la cerere ----------
//
// Playlistul e generat dinainte (VOD, segmente fixe de 6 s), iar FFmpeg pornește de la
// segmentul cerut. Cadrele cheie sunt forțate la fiecare 6 s, deci segmentele din rulări
// diferite se potrivesc între ele și derularea oriunde în film funcționează.

// Erorile de scriere în folderul temporar (nu de conversie). Pe Windows, antivirusul (Windows Defender) ține
// deschis câteva clipe fiecare fișier nou, iar redenumirea seg_N.ts.tmp → seg_N.ts eșuează („Operation not permitted”).
const WRITE_ERROR = /failed to rename|Failed to open (file|segment)|Operation not permitted|Permission denied/i;
// După prima asemenea eroare, și filmele următoare scriu direct (până la repornirea Trully): altfel fiecare
// film nou pierdea întâi câteva secunde cu o încercare sortită eșecului.
let writeDirect = false;

class HlsSession {
  // audioDelay (secunde): sunetul mai târziu (+) sau mai devreme (−) față de imagine
  constructor({ info, audioIndex, burnSubtitle, maxHeight, encoder, dir, log, audioDelay = 0, hwdec }) {
    this.audioDelay = audioDelay || 0;
    this.info = info;
    this.audioIndex = audioIndex || 0;
    this.burnSubtitle = burnSubtitle; // index de subtitrare imagine, sau null
    this.maxHeight = maxHeight || 1080;
    this.encoder = encoder;
    this.hwdec = hwFor(hwdec, info.video); // decodarea pe placa video, dacă testul de la pornire a mers
    this.root = dir; // folderul sesiunii; dir e cel în care scrie FFmpeg-ul de acum
    this.dir = dir;
    this.direct = writeDirect; // segmentele scrise direct, fără .tmp și redenumire (vezi WRITE_ERROR)
    this.attempt = 0;
    this.log = log || (() => {});
    this.count = Math.max(1, Math.ceil(info.duration / SEGMENT));
    this.proc = null;
    this.startSeg = -1;
    this.failures = 0;
  }

  playlist() {
    let out = '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:' + SEGMENT +
      '\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-PLAYLIST-TYPE:VOD\n';
    for (let i = 0; i < this.count; i++) {
      const d = i === this.count - 1 ? this.info.duration - i * SEGMENT : SEGMENT;
      out += '#EXTINF:' + Math.max(0.1, d).toFixed(3) + ',\nseg/' + i + '.ts\n';
    }
    return out + '#EXT-X-ENDLIST\n';
  }

  segPath(n) { return path.join(this.dir, 'seg_' + n + '.ts'); }
  // Cu hls_flags=temp_file, FFmpeg redenumește segmentul abia când e complet. Scrise direct: un segment e
  // complet când FFmpeg a trecut la următorul sau a terminat filmul.
  ready(n) {
    if (!this.direct) return fs.existsSync(this.segPath(n));
    return fs.existsSync(this.segPath(n + 1)) || (this.done && fs.existsSync(this.segPath(n)));
  }

  highestReady() {
    let n = Math.max(this.startSeg, this.prunedBelow || 0, 0);
    while (n < this.count && this.ready(n)) n++;
    return n - 1;
  }

  async getSegment(n) {
    if (n < 0 || n >= this.count) throw new Error(tr("segment inexistent"));
    await fsp.mkdir(this.dir, { recursive: true });
    if (!this.ready(n)) {
      // FFmpeg-ul care rulează îl produce curând doar dacă n e după începutul lui și după segmentele șterse
      // (un segment șters, de dinainte, cere un FFmpeg nou: altfel am aștepta 90 s după unul care nu vine)
      const ahead = this.proc && n >= Math.max(this.startSeg, this.prunedBelow || 0) && n <= this.highestReady() + 3;
      if (!ahead) this.startAt(n);
      const t0 = Date.now();
      while (!this.ready(n)) {
        if (Date.now() - t0 > 90000) throw new Error(tr("transcodarea e prea lentă"));
        if (!this.proc && !this.ready(n)) {
          // o încercare în plus când prima eroare a venit de la decodarea pe placa video
          if (this.failures > 2 + (this.hwFailed ? 1 : 0)) throw new Error(tr("FFmpeg a eșuat"));
          this.startAt(n);
        }
        await new Promise((r) => setTimeout(r, 150));
      }
    }
    pruneBehind(this, n);
    return this.segPath(n);
  }

  startAt(n) {
    this.kill();
    // scrise direct: fiecare FFmpeg într-un folder nou, ca să nu rămână segmente vechi, neterminate, sub același nume
    if (this.direct) {
      this.dir = path.join(this.root, 'w' + (++this.attempt));
      try { fs.mkdirSync(this.dir, { recursive: true }); } catch (_) {}
    }
    this.startSeg = n;
    // un FFmpeg nou (derulare): segmentele vechi de după n nu mai contează pentru numărătoare
    this.prunedBelow = 0;
    this.done = false;
    const start = n * SEGMENT;
    const info = this.info;
    const v = info.video;
    const scale = fitScale(convertHeight(v, this.maxHeight), ':flags=bicubic');
    const pre = [];
    if (v && v.interlaced) pre.push('yadif=0:-1:1');
    const outFmt = this.encoder === 'h264_qsv' ? 'nv12' : 'yuv420p';
    // HDR convertit în H.264 SDR: fără tone mapping, imaginea iese spălată
    const vf = [...pre, scale, v && v.hdr ? hdrToSdr(outFmt) : `format=${outFmt}`].join(',');

    const args = ['-hide_banner', '-v', 'error', '-nostdin', '-y'];
    if (v) args.push(...hwInput(this.hwdec));
    if (start > 0) args.push('-ss', String(start));
    args.push('-i', input(info.file));
    // decalajul sunetului: același fișier, a doua oară, doar pentru sunet, mutat în timp
    const shifted = this.audioDelay && info.audio.length;
    if (shifted) {
      if (start > 0) args.push('-ss', String(start));
      args.push('-itsoffset', this.audioDelay.toFixed(3), '-i', input(info.file));
    }

    if (v) {
      if (this.burnSubtitle != null) {
        args.push('-filter_complex', `[0:v:0][0:s:${this.burnSubtitle}]overlay=eof_action=pass,${vf}[v]`, '-map', '[v]');
      } else {
        args.push('-map', '0:v:0', '-vf', vf);
      }
      args.push(...ENCODERS[this.encoder], '-force_key_frames', `expr:gte(t,n_forced*${SEGMENT})`);
      if (this.encoder === 'libx264') args.push('-sc_threshold', '0');
    }
    if (info.audio.length) {
      args.push('-map', `${shifted ? 1 : 0}:a:${this.audioIndex}`, '-c:a', 'aac', '-ac', '2', '-b:a', '192k', '-af', stereoFilter('aresample=async=1:first_pts=0'));
    }
    args.push('-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1',
      '-output_ts_offset', String(start), '-muxdelay', '0',
      '-f', 'hls', '-hls_time', String(SEGMENT), '-hls_list_size', '0',
      '-hls_flags', this.direct ? 'independent_segments' : 'temp_file+independent_segments', '-hls_segment_type', 'mpegts',
      '-start_number', String(n), '-hls_segment_filename', path.join(this.dir, 'seg_%d.ts'),
      path.join(this.dir, 'ff.m3u8'));

    this.log(`ffmpeg de la segmentul ${n} (${this.encoder}${this.hwdec ? ', decodare ' + this.hwdec : ''})`);
    const proc = spawn(FFMPEG, args, { windowsHide: true });
    let err = '';
    proc.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
    proc.on('exit', (code) => {
      if (this.proc !== proc) return;
      this.proc = null;
      if (code === 0) { this.done = true; return; }
      if (proc.killedByUs) return;
      this.failures++;
      this.log(tr("ffmpeg a eșuat: ") + err.trim());
      // FFmpeg n-a putut scrie sau redenumi fișierele din folderul temporar: nu e vina plăcii video, nici a encoderului
      if (WRITE_ERROR.test(err)) {
        if (!this.direct) {
          this.direct = true;
          writeDirect = true;
          this.log('Windows nu a lăsat FFmpeg să redenumească segmentele (de obicei antivirusul le verifică chiar atunci); de acum le scrie direct, într-un folder nou');
        }
        return;
      }
      // întâi renunțăm la decodarea pe placa video, apoi (la încă o eroare) la encoderul hardware
      if (this.hwdec) {
        this.log('trec pe decodarea pe procesor');
        this.hwdec = null;
        this.hwFailed = true;
        hwDecoderFailed(this.log);
      } else if (this.encoder !== 'libx264') {
        this.log('trec pe encoderul software libx264');
        this.encoder = 'libx264';
      }
    });
    this.proc = proc;
  }

  kill() {
    if (this.proc) {
      this.proc.killedByUs = true;
      try { this.proc.kill('SIGKILL'); } catch (_) {}
      this.proc = null;
    }
  }

  async destroy() {
    this.kill();
    await fsp.rm(this.root, { recursive: true, force: true }).catch(() => {});
  }
}

// ---------- HLS cu video copiat (fără re-encodare) ----------
//
// Video-ul copiat se poate tăia doar la cadrele cheie existente, așa că întâi le indexăm,
// apoi fiecare segment e un interval [cadru cheie, cadru cheie) ≥ 6 s. Fiecare segment se
// produce de un FFmpeg separat, foarte rapid (doar audio-ul se convertește).

// ---------- Flux continuu MPEG-TS (televizoare DLNA) ----------
//
// Televizoarele DLNA nu redau HLS: primesc un singur flux, convertit din mers. Derularea
// pornește un flux nou din momentul cerut (adresa are ?t=secunde).

// Subtitrarea text desenată în imagine (libass). Fluxul pornește de la `start`, cu ceasul de la 0: îl mutăm
// la poziția reală doar pentru subtitrare, ca replicile să apară la momentul lor. Mărimea, înălțimea și
// fundalul vin din setările Trully, ca pe celelalte televizoare.
// ffmpeg rulează din folderul subtitrării (vezi pipe): în filtru intră doar numele simplu al fișierului,
// așa că un drum cu „:”, apostrof sau spații (numele contului Windows) nu poate strica filtrul.
function burnTextFilter({ file, scale = 1, position = 0, background = false, yellow = false }, start = 0) {
  const p = path.basename(String(file)).replace(/[^\w.-]/g, '_');
  const style = [
    'FontName=Segoe UI', `FontSize=${Math.round(20 * Math.min(2.5, Math.max(0.5, scale)))}`,
    `PrimaryColour=${yellow ? '&H004AD8FF' : '&H00FFFFFF'}`, 'OutlineColour=&H00000000',
    background ? 'BorderStyle=4,BackColour=&H55000000,Outline=1,Shadow=0' : 'BorderStyle=1,Outline=2,Shadow=1',
    `MarginV=${Math.round(18 + Math.min(0.4, Math.max(0, position)) * 288)}`,
  ].join(',');
  return [`setpts=PTS+${Math.max(0, start)}/TB`, `subtitles=filename='${p}':force_style='${style}'`, 'setpts=PTS-STARTPTS'];
}

class TsStream {
  // burnText: { file, scale, position, background } = subtitrare text (SRT) desenată în imagine,
  // pentru televizoarele DLNA care ignoră subtitrarea trimisă separat
  constructor({ info, audioIndex, burnSubtitle, burnText, maxHeight, encoder, copyVideo, log, audioDelay = 0, hwdec }) {
    this.info = info;
    this.audioIndex = audioIndex || 0;
    this.burnSubtitle = burnSubtitle;
    this.burnText = burnText || null;
    this.maxHeight = maxHeight || 1080;
    this.encoder = encoder;
    this.hwdec = hwFor(hwdec, info.video);
    this.copyVideo = !!copyVideo && burnSubtitle == null && !this.burnText;
    this.log = log || (() => {});
    this.audioDelay = audioDelay || 0;
    this.proc = null;
  }

  args(start) {
    const info = this.info;
    const v = info.video;
    const args = ['-hide_banner', '-v', 'error', '-nostdin'];
    if (v && !this.copyVideo) args.push(...hwInput(this.hwdec));
    if (start > 0) args.push('-ss', String(start));
    args.push('-i', input(info.file));
    const shifted = this.audioDelay && info.audio.length;
    if (shifted) {
      if (start > 0) args.push('-ss', String(start));
      args.push('-itsoffset', this.audioDelay.toFixed(3), '-i', input(info.file));
    }
    if (v) {
      if (this.copyVideo) {
        args.push('-map', '0:v:0', '-c:v', 'copy');
        if (v.codec === 'h264') args.push('-bsf:v', 'h264_mp4toannexb');
        else if (v.codec === 'hevc') args.push('-bsf:v', 'hevc_mp4toannexb');
      } else {
        const outFmt = this.encoder === 'h264_qsv' ? 'nv12' : 'yuv420p';
        const vf = [...(v.interlaced ? ['yadif=0:-1:1'] : []), fitScale(convertHeight(v, this.maxHeight), ':flags=bicubic'),
          v.hdr ? hdrToSdr(outFmt) : `format=${outFmt}`, ...(this.burnText ? burnTextFilter(this.burnText, start) : [])].join(',');
        if (this.burnSubtitle != null) args.push('-filter_complex', `[0:v:0][0:s:${this.burnSubtitle}]overlay=eof_action=pass,${vf}[v]`, '-map', '[v]');
        else args.push('-map', '0:v:0', '-vf', vf);
        args.push(...ENCODERS[this.encoder], '-g', '60');
      }
    }
    if (info.audio.length) {
      args.push('-map', `${shifted ? 1 : 0}:a:${this.audioIndex}`, '-c:a', 'aac', '-ac', '2', '-b:a', '192k', '-af', stereoFilter('aresample=async=1:first_pts=0'));
    }
    args.push('-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1', '-muxdelay', '0', '-f', 'mpegts', 'pipe:1');
    return args;
  }

  // un singur flux odată: o cerere nouă (derulare, reîncercare) îl oprește pe cel vechi
  pipe(req, res, start, headers) {
    res.writeHead(200, headers);
    if (req.method === 'HEAD') return res.end();
    this.kill();
    const proc = spawn(FFMPEG, this.args(start), { windowsHide: true, ...(this.burnText ? { cwd: path.dirname(this.burnText.file) } : {}) });
    this.proc = proc;
    this.log(tr("flux DLNA de la {} s ({})", Math.round(start), this.copyVideo ? tr("video copiat") : this.encoder) + (this.burnText ? tr(", subtitrarea în imagine") : ''));
    let err = '';
    proc.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
    // pipe() închide singur răspunsul când stdout se termină; dacă televizorul închide primul, ne oprim
    proc.stdout.pipe(res);
    proc.stdout.on('error', () => {});
    res.on('error', () => {});
    proc.on('error', (e) => { this.log(tr("ffmpeg a eșuat: ") + e.message); if (!res.writableEnded) res.end(); });
    proc.on('exit', (code) => {
      if (this.proc === proc) this.proc = null;
      if (code && !proc.killedByUs) {
        this.log(tr("ffmpeg a eșuat: ") + err.trim());
        if (!this.copyVideo && this.hwdec) { this.log('trec pe decodarea pe procesor'); this.hwdec = null; hwDecoderFailed(this.log); }
        else if (!this.copyVideo && this.encoder !== 'libx264') { this.log('trec pe encoderul software libx264'); this.encoder = 'libx264'; }
      }
    });
    res.on('close', () => {
      proc.stdout.unpipe(res);
      if (proc.exitCode == null) { proc.killedByUs = true; try { proc.kill('SIGKILL'); } catch (_) {} }
    });
  }

  kill() {
    if (this.proc) {
      this.proc.killedByUs = true;
      try { this.proc.kill('SIGKILL'); } catch (_) {}
      this.proc = null;
    }
  }

  async destroy() { this.kill(); }
}

// WebVTT -> SRT (televizoarele Samsung / LG citesc subtitrarea externă doar ca SRT)
function vttToSrt(vtt) {
  const blocks = String(vtt).replace(/\r/g, '').split(/\n{2,}/);
  const out = [];
  for (const b of blocks) {
    const lines = b.split('\n');
    const i = lines.findIndex((l) => l.includes('-->'));
    if (i < 0) continue;
    const time = lines[i].replace(/^\s*([\d:.]+)\s*-->\s*([\d:.]+).*$/, (m, a, z) => {
      const fix = (t) => { const p = t.split(':'); if (p.length === 2) p.unshift('0'); p[0] = p[0].padStart(2, '0'); return p.join(':').replace('.', ','); };
      return `${fix(a)} --> ${fix(z)}`;
    });
    const text = lines.slice(i + 1).join('\n').replace(/<(?!\/?[ibu]>)[^>]*>/g, '').trim();
    if (text) out.push(`${out.length + 1}\n${time}\n${text}`);
  }
  return out.join('\n\n') + '\n';
}

// Poate fi copiat video-ul pe Chromecast?
function canCopyVideo(info, opts) {
  const v = info.video;
  if (!v || opts.copyVideo === false || opts.forceTranscode) return false;
  // H.264, sau HEVC (și HDR) când televizorul le știe; HLS cu segmente TS le duce pe amândouă.
  return videoPassable(v, opts);
}

const { mkvKeyframes } = require('./mkvindex');
const kfCache = new Map();
// același fișier cerut de două ori cât se indexează: o singură citire
const kfJobs = new Map();
async function keyframeIndex(file, cacheDir) {
  // torrent în descărcare / server media: indexul din MKV se citește de fiecare dată (câteva milisecunde),
  // fără cache: fișierul din spatele aceleiași căi se poate schimba (Plex/Jellyfin îl înlocuiesc cu același id)
  if (isStreaming(file)) {
    const kf = /\.(mkv|webm|mka)$/i.test(file) ? await mkvKeyframes(input(file)).catch(() => null) : null;
    if (!kf) throw new Error(tr("fișierul nu are index de cadre cheie"));
    return kf;
  }
  const st = await fsp.stat(file);
  const key = `${file}|${st.size}|${st.mtimeMs}`;
  if (kfCache.has(key)) return kfCache.get(key);
  if (!kfJobs.has(key)) kfJobs.set(key, warm.then(() => keyframeIndexNow(file, cacheDir, key)).finally(() => kfJobs.delete(key)));
  return kfJobs.get(key);
}
async function keyframeIndexNow(file, cacheDir, key) {
  const crypto = require('crypto');
  const cacheFile = cacheDir && path.join(cacheDir, crypto.createHash('sha1').update(key).digest('hex') + '.json');
  if (cacheFile) {
    try { const kf = JSON.parse(await fsp.readFile(cacheFile, 'utf8')); kfCache.set(key, kf); return kf; } catch (_) {}
  }
  // MKV / WebM: indexul din fișier (Cues), câțiva KB în loc de tot filmul; merge și pe torrente
  let fromCues = null;
  if (/\.(mkv|webm|mka)$/i.test(file)) fromCues = await mkvKeyframes(input(file)).catch(() => null);
  const times = fromCues || await new Promise((resolve, reject) => {
    const proc = spawn(FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time,flags',
      '-of', 'csv=p=0', input(file)], { windowsHide: true });
    const out = [];
    let rest = '';
    proc.stdout.on('data', (d) => {
      const lines = (rest + d).split('\n');
      rest = lines.pop();
      for (const l of lines) {
        const [t, flags] = l.split(',');
        if (flags && flags[0] === 'K' && t !== 'N/A') out.push(parseFloat(t));
      }
    });
    const timer = setTimeout(() => { proc.kill('SIGKILL'); reject(new Error(tr("indexarea cadrelor cheie durează prea mult"))); }, 120000);
    proc.on('close', (code) => { clearTimeout(timer); code === 0 ? resolve(out) : reject(new Error(tr("ffprobe a eșuat"))); });
  });
  times.sort((a, b) => a - b);
  if (cacheFile) {
    try { await fsp.mkdir(cacheDir, { recursive: true }); await fsp.writeFile(cacheFile, JSON.stringify(times)); } catch (_) {}
  }
  kfCache.set(key, times);
  return times;
}

class CopyHlsSession {
  constructor({ info, audioIndex, keyframes, dir, log, audioDelay = 0 }) {
    this.audioDelay = audioDelay || 0;
    // torrent în descărcare / server media: un singur segment pre-încărcat (nu se mai bat pe aceleași
    // bucăți ale torrentului), mai mult timp per segment și o reîncercare
    this.streaming = isStreaming(info.file);
    this.info = info;
    this.audioIndex = audioIndex || 0;
    this.dir = dir;
    this.log = log || (() => {});
    this.jobs = new Map(); // n -> Promise
    // Timpii relativi la începutul fișierului (FFmpeg rulează cu -copyts -start_at_zero).
    const kf = keyframes.map((k) => k - (info.start || 0)).filter((k) => k >= -0.5);
    // Granițele segmentelor: primul cadru cheie la ≥ SEGMENT secunde după granița anterioară.
    const b = [0];
    for (const k of kf) if (k >= b[b.length - 1] + SEGMENT) b.push(k);
    const end = info.duration;
    if (end - b[b.length - 1] < 1 && b.length > 1) b.pop(); // fără coadă de sub o secundă
    this.bounds = b;
    this.end = end;
    this.count = b.length;
  }

  static usable(keyframes, info) {
    const kf = keyframes.map((k) => k - (info.start || 0));
    if (kf.length < 2 || kf[0] > 1) return false;
    let gap = 0;
    for (let i = 1; i < kf.length; i++) gap = Math.max(gap, kf[i] - kf[i - 1]);
    gap = Math.max(gap, info.duration - kf[kf.length - 1]);
    return gap <= 20;
  }

  range(n) { return [this.bounds[n], n + 1 < this.count ? this.bounds[n + 1] : this.end]; }

  playlist() {
    let max = 1;
    let body = '';
    for (let i = 0; i < this.count; i++) {
      const [a, b] = this.range(i);
      max = Math.max(max, b - a);
      body += '#EXTINF:' + Math.max(0.1, b - a).toFixed(3) + ',\nseg/' + i + '.ts\n';
    }
    return '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:' + Math.ceil(max) +
      '\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-PLAYLIST-TYPE:VOD\n' + body + '#EXT-X-ENDLIST\n';
  }

  segPath(n) { return path.join(this.dir, 'seg_' + n + '.ts'); }

  // Fiecare segment e produs de un FFmpeg scurt (video copiat, doar audio convertit).
  // Căutarea în fișier nu e exactă la copiere (MKV cade pe cadrul cheie dinainte, MPEG-TS pe
  // cel de după), așa că intrăm cu un segment mai devreme și aruncăm pachetele din afara
  // intervalului după timestamp (filtrul `noise=drop`), iar audio-ul îl tăiem cu atrim.
  async getSegment(n) {
    if (n < 0 || n >= this.count) throw new Error(tr("segment inexistent"));
    const file = await this.make(n);
    for (const k of this.streaming ? [n + 1] : [n + 1, n + 2, n + 3]) if (k < this.count) this.make(k).catch(() => {});
    pruneBehind(this, n);
    return file;
  }

  make(n) {
    if (fs.existsSync(this.segPath(n))) return Promise.resolve(this.segPath(n));
    if (!this.jobs.has(n)) {
      // cel mult 2 procese în paralel; cererea TV-ului trece înaintea pre-încărcărilor
      const once = () => this.limit(() => this._run(n));
      const job = (this.streaming ? once().catch((e) => { if (this.destroyed) throw e; this.log(tr("segmentul {} a eșuat; reîncerc", n)); return once(); }) : once())
        .finally(() => this.jobs.delete(n));
      this.jobs.set(n, job);
    }
    return this.jobs.get(n);
  }

  limit(fn) {
    this.active = this.active || 0;
    this.waiting = this.waiting || [];
    return new Promise((resolve, reject) => {
      const go = () => {
        this.active++;
        fn().then(resolve, reject).finally(() => { this.active--; const next = this.waiting.shift(); if (next) next(); });
      };
      if (this.active < 2) go(); else this.waiting.push(go);
    });
  }

  async _run(n) {
    if (this.destroyed) throw new Error(tr("sesiune închisă"));
    await fsp.mkdir(this.dir, { recursive: true });
    const [a, b] = this.range(n);
    const last = n === this.count - 1;
    const out = this.segPath(n);
    const tmp = out + '.tmp';
    const pre = n > 0 ? Math.max(0, this.bounds[n - 1] - 1) : 0;
    const eps = 0.001;
    const drop = [a > 0 && `lt(pts*tb\\,${(a - eps).toFixed(6)})`, !last && `gte(pts*tb\\,${(b - eps).toFixed(6)})`].filter(Boolean).join('+');
    const args = ['-hide_banner', '-v', 'error', '-nostdin', '-y', '-copyts', '-start_at_zero'];
    if (pre > 0) args.push('-ss', pre.toFixed(6));
    if (!last) args.push('-to', (b + 3).toFixed(6));
    args.push('-i', input(this.info.file));
    // decalajul sunetului: a doua citire a fișierului, cu timpii sunetului mutați cu audioDelay;
    // atrim taie apoi același interval [a, b] pe axa mutată
    const d = this.audioDelay;
    const shifted = d && this.info.audio.length;
    if (shifted) {
      const apre = Math.max(0, pre - Math.max(0, d) - 1);
      if (apre > 0) args.push('-ss', apre.toFixed(6));
      if (!last) args.push('-to', (b + 3 + Math.abs(d)).toFixed(6));
      args.push('-itsoffset', d.toFixed(3), '-i', input(this.info.file));
    }
    args.push('-map', '0:v:0', '-c:v', 'copy');
    if (drop) args.push('-bsf:v', `noise=drop='${drop}'`);
    if (this.info.audio.length) {
      const trim = `atrim=start=${a.toFixed(6)}` + (last ? '' : `:end=${b.toFixed(6)}`);
      args.push('-map', `${shifted ? 1 : 0}:a:${this.audioIndex}`, '-c:a', 'aac', '-ac', '2', '-b:a', '192k',
        '-af', stereoFilter(`aresample=async=1,${trim}`));
    }
    args.push('-sn', '-dn', '-map_metadata', '-1', '-muxdelay', '0', '-muxpreload', '0', '-f', 'mpegts', tmp);
    await run(FFMPEG, args, { timeout: this.streaming ? 120000 : 60000 });
    await fsp.rename(tmp, out);
    return out;
  }

  kill() { /* procesele sunt scurte și se termină singure */ }

  async destroy() {
    this.destroyed = true;
    // sarcinile încă în așteptare pornesc acum și se opresc imediat („sesiune închisă”); altfel promisiunile
    // lor n-ar mai fi rezolvate niciodată și oprirea (și ieșirea din aplicație) ar aștepta la nesfârșit
    const queued = this.waiting || [];
    this.waiting = [];
    for (const go of queued) go();
    await Promise.allSettled([...this.jobs.values()]);
    await fsp.rm(this.dir, { recursive: true, force: true }).catch(() => {});
  }
}

// ---------- Subtitrări → WebVTT ----------

// Subtitrările românești vin des în Windows-1250, nu în UTF-8.
function decodeText(buf) {
  const text = decodeRaw(buf);
  // Windows-1250 are doar ş/ţ cu sedilă; în textele românești (au ă) le trecem în ș/ț corecte.
  if (/[ăĂ]/.test(text)) return text.replace(/ş/g, 'ș').replace(/Ş/g, 'Ș').replace(/ţ/g, 'ț').replace(/Ţ/g, 'Ț');
  return text;
}

function decodeRaw(buf) {
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.slice(3).toString('utf8');
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf.slice(2));
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf.slice(2));
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch (_) {}
  const cp1250 = new TextDecoder('windows-1250').decode(buf);
  const cp1252 = new TextDecoder('windows-1252').decode(buf);
  // Același octet e altă literă în cele două codări (0xE8: „č” sau „è”, 0xBA: „ş” sau „º”). Fiecare codare
  // primește un punct pentru literele obișnuite în limbile ei și pierde două pentru semnele care apar aproape
  // numai când codarea e greșită („ŕ” din „à” francez, „º” din „ş” românesc). O subtitrare are mii de rânduri,
  // așa că numărătoarea pe tot textul decide sigur. Înainte, literele vest-europene nu contau deloc, iar
  // „Très bien, à demain” ieșea „Trčs bien, ŕ demain”.
  const score = (s, good, rare) => (s.match(good) || []).length - 2 * (s.match(rare) || []).length;
  const a = score(cp1250, /[ăĂşŞţŢčČćĆđĐłŁńŃśŚźŹżŻőŐűŰřŘěĚůŮňŇęĘąĄ]/g, /[ŕŔĺĹľĽťŤďĎˇ˘˛˝˙\u0080-\u009f]/g);
  const b = score(cp1252, /[àÀèÈìÌòÒùÙãÃñÑêÊëËïÏœŒ¿¡]/g, /[ºªþÞðÐ¤¦¨¯¸¹²³¼½¾\u0080-\u009f]/g);
  if (a !== b) return a > b ? cp1250 : cp1252;
  // la egalitate (un text scurt): literele românești hotărăsc
  return /[ăĂşŞţŢ]/.test(cp1250) ? cp1250 : cp1252;
}

async function externalToVtt(srcPath, outPath) {
  const ext = path.extname(srcPath).toLowerCase();
  const text = decodeText(await fsp.readFile(srcPath));
  if (ext === '.vtt') { await fsp.writeFile(outPath, text, 'utf8'); return outPath; }
  const tmp = outPath + '.src' + ext;
  await fsp.writeFile(tmp, text, 'utf8');
  try {
    await run(FFMPEG, ['-hide_banner', '-v', 'error', '-y', '-sub_charenc', 'UTF-8', '-i', tmp, '-f', 'webvtt', outPath], { timeout: 60000 });
  } finally {
    fsp.rm(tmp, { force: true }).catch(() => {});
  }
  return outPath;
}

// O subtitrare din film se scoate citind tot fișierul (pistele text sunt împrăștiate printre cadre).
// Un film de 30 GB de pe un NAS se citește în câteva minute: limita crește cu mărimea (cel puțin 5 minute,
// apoi un minut pentru fiecare 600 MB), ca scoaterea să se termine și să rămână salvată.
const subtitleTimeout = (size) => Math.max(300000, Math.round((size || 0) / (10 * 1024 * 1024)) * 1000);

async function embeddedToVtt(file, subIndex, outPath, timeout = 300000) {
  await run(FFMPEG, ['-hide_banner', '-v', 'error', '-y', '-i', input(file), '-map', `0:s:${subIndex}`, '-f', 'webvtt', outPath], { timeout });
  return outPath;
}

// Mai multe piste text dintr-o singură citire a fișierului: outputs = [{ index, out }].
// Fiecare pistă reușită ajunge în `out`; la o eroare nu rămâne nimic pe jumătate.
async function embeddedManyToVtt(file, outputs, timeout = 300000) {
  const args = ['-hide_banner', '-v', 'error', '-y', '-i', input(file)];
  for (const o of outputs) args.push('-map', `0:s:${o.index}`, '-f', 'webvtt', o.out + '.tmp');
  try {
    await run(FFMPEG, args, { timeout });
    for (const o of outputs) await fsp.rename(o.out + '.tmp', o.out);
  } finally {
    for (const o of outputs) await fsp.rm(o.out + '.tmp', { force: true }).catch(() => {});
  }
}

function subtitleCachePath(source, kind, index, stat, cacheDir) {
  const key = JSON.stringify([source, kind, index, stat.size, stat.mtimeMs, stat.ctimeMs]);
  return path.join(cacheDir, require('crypto').createHash('sha256').update(key).digest('hex') + '.vtt');
}

const subtitleJobs = new Map();
const subtitleBatches = new Map(); // fișierul .vtt -> scoaterea comună în care e cuprins
// together: indicii tuturor pistelor text din film. Cerută una, se scot toate dintr-o singură citire:
// altfel fiecare pistă cerută citea iar tot filmul (40 de piste = 40 de citiri ale unui fișier de 30 GB).
async function cachedSubtitleVtt(file, choice, cacheDir, { together = [] } = {}) {
  const source = choice.kind === 'external' ? choice.path : file;
  const stat = await fsp.stat(source);
  const out = subtitleCachePath(source, choice.kind, choice.index, stat, cacheDir);
  let job = subtitleJobs.get(out);
  if (!job) {
    job = (async () => {
      const cached = () => fsp.readFile(out, 'utf8').catch((e) => { if (e.code === 'ENOENT') return null; throw e; });
      let text = await cached();
      if (text != null) return text;
      const timeout = subtitleTimeout(stat.size);
      if (choice.kind === 'embedded') {
        // pista e deja în scoaterea comună pornită de altă cerere: o așteptăm pe aceea
        const running = subtitleBatches.get(out);
        if (running) {
          await running.catch(() => {});
          if ((text = await cached()) != null) return text;
        }
        const others = [...new Set(together)].filter((i) => i !== choice.index)
          .map((index) => ({ index, out: subtitleCachePath(source, 'embedded', index, stat, cacheDir) }))
          .filter((o) => !subtitleJobs.has(o.out) && !subtitleBatches.has(o.out) && !fs.existsSync(o.out));
        if (others.length) {
          const outputs = [{ index: choice.index, out }, ...others];
          const batch = fsp.mkdir(cacheDir, { recursive: true }).then(() => embeddedManyToVtt(source, outputs, timeout));
          for (const o of outputs) subtitleBatches.set(o.out, batch);
          try {
            await batch;
          } catch (_) {
            // o pistă pe care FFmpeg n-o poate converti strică scoaterea comună: o luăm doar pe cea cerută
          } finally {
            for (const o of outputs) if (subtitleBatches.get(o.out) === batch) subtitleBatches.delete(o.out);
          }
          if ((text = await cached()) != null) return text;
        }
      }
      await fsp.mkdir(cacheDir, { recursive: true });
      const tmp = out + '.tmp';
      try {
        if (choice.kind === 'external') await externalToVtt(source, tmp);
        else await embeddedToVtt(source, choice.index, tmp, timeout);
        text = await fsp.readFile(tmp, 'utf8');
        await fsp.rename(tmp, out);
        return text;
      } finally {
        await fsp.rm(tmp, { force: true }).catch(() => {});
      }
    })().finally(() => subtitleJobs.delete(out));
    subtitleJobs.set(out, job);
  }
  return job;
}

// Un cadru JPEG mic la secunda `t`, pentru previzualizarea de la derulare.
// Câte procese deodată: limitator simplu, cu coadă; urgent = în fața cozii.
function limiter(max) {
  let active = 0;
  const waiting = [];
  const next = () => { const n = waiting.shift(); if (n) n(); };
  return (fn, urgent = false) => new Promise((resolve, reject) => {
    const go = () => { active++; Promise.resolve().then(fn).then(resolve, reject).finally(() => { active--; next(); }); };
    if (active < max) go(); else if (urgent) waiting.unshift(go); else waiting.push(go);
  });
}

// Cel mult 3 procese de miniaturi deodată (biblioteca poate cere zeci odată). Previzualizarea la derulare
// și imaginea de pe telefon trec în fața cozii (urgent): altfel așteptau după toate plăcile din bibliotecă.
const thumbLimit = limiter(3);
function thumbnail(file, t, width = 320, hdr = false, urgent = false) {
  return thumbLimit(() => warm.then(() => thumbnailNow(file, t, width, hdr)), urgent);
}

function thumbnailNow(file, t, width, hdr) {
  return new Promise((resolve, reject) => {
    // cadrele din filmele HDR trec prin tone mapping, altfel ies spălate
    const vf = `scale=${width}:-2:flags=bicubic,` + (hdr ? hdrToSdr('yuvj420p') : 'format=yuvj420p');
    const args = ['-hide_banner', '-v', 'error', '-nostdin', '-ss', String(Math.max(0, t)), '-i', input(file),
      '-map', '0:v:0', '-frames:v', '1', '-vf', vf, '-q:v', width > 400 ? '4' : '6',
      '-f', 'image2pipe', '-c:v', 'mjpeg', '-'];
    const proc = spawn(FFMPEG, args, { windowsHide: true });
    const chunks = [];
    const timer = setTimeout(() => { proc.kill('SIGKILL'); reject(new Error('timeout')); }, 8000);
    proc.stdout.on('data', (d) => chunks.push(d));
    proc.on('error', reject);
    proc.on('close', (code) => {
      clearTimeout(timer);
      const buf = Buffer.concat(chunks);
      if (code === 0 && buf.length) resolve(buf); else reject(new Error(tr("fără cadru")));
    });
  });
}

// Mută toate replicile cu `offset` secunde (pentru subtitrări desincronizate).
// Înălțimea subtitrării pentru playerele care nu au o setare proprie (Chromecast, fereastra Trully):
// fiecare replică primește „line:X%,end”, adică marginea ei de jos stă la X% din înălțimea ecranului.
// pos: 0 = jos, ca de obicei; 0.3 = cu 30% din ecran mai sus.
function positionVtt(text, pos) {
  if (!pos) return text;
  const pct = Math.max(40, Math.round(94 - pos * 100));
  return text.replace(/^((?:\d+:)?\d{2}:\d{2}\.\d{3} --> (?:\d+:)?\d{2}:\d{2}\.\d{3})([^\n\r]*)/gm,
    (_, timing, settings) => `${timing}${settings.replace(/\s*line:\S+/g, '')} line:${pct}%,end`);
}

// Chromecast-ul de pe Google TV / Android TV ignoră „line:”. Acolo ridicăm textul cu rânduri goale
// sub el (un spațiu care nu dispare), pe care orice player le așază deasupra marginii de jos.
function padVtt(text, pos) {
  const n = Math.round((pos || 0) / 0.055);
  if (n < 1) return text;
  const pad = '\n\u00A0'.repeat(n);
  return text.replace(/\r\n/g, '\n').split(/\n{2,}/).map((block) => (/-->/.test(block) ? block.replace(/\n+$/, '') + pad : block)).join('\n\n');
}

// Subtitrarea cu care pornește filmul, după „Limbi preferate”: în ordinea limbilor, întâi un fișier, apoi o pistă din
// film; un fișier fără limbă în nume (pus de tine lângă film) trece înaintea pistelor. pool: pistele din film permise.
const LANG_ALIASES = { rum: 'ro', ron: 'ro', eng: 'en', fre: 'fr', fra: 'fr', ger: 'de', deu: 'de', spa: 'es', ita: 'it', hun: 'hu', jpn: 'ja' };
const langCode = (s) => { const c = String(s || '').toLowerCase(); return LANG_ALIASES[c] || c; };
function fileLanguage(name) {
  const part = String(name || '').toLowerCase().split(/[._\s-]+/).map(langCode).find((p) => /^(ro|en|fr|de|es|it|hu|ja)$/.test(p));
  return part || '';
}
function pickSubtitle(choices, info, pool, languages) {
  const order = String(languages || 'ro').toLowerCase().split(/[\s,]+/).filter(Boolean).map(langCode);
  const files = choices.filter((c) => c.kind === 'external').map((c) => ({ c, lang: fileLanguage((info.external.find((e) => e.path === c.path) || {}).language) }));
  const trackLang = (c) => langCode((info.subtitles[c.index] || {}).language);
  const unnamed = files.find((f) => !f.lang);
  for (const [i, lang] of order.entries()) {
    const file = files.find((f) => f.lang === lang);
    if (file) return file.c;
    if (i === 0 && unnamed) return unnamed.c;
    const track = pool.find((c) => trackLang(c) === lang);
    if (track) return track;
  }
  return (files[0] && files[0].c) || pool.find((c) => (info.subtitles[c.index] || {}).default || (info.subtitles[c.index] || {}).forced) || pool[0] || null;
}

function shiftVtt(text, offset) {
  if (!offset) return text;
  const fmt = (t) => {
    t = Math.max(0, t);
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${s.toFixed(3).padStart(6, '0')}`;
  };
  const parse = (str) => {
    const parts = str.split(':').map(parseFloat);
    return parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts[0] * 60 + parts[1];
  };
  return text.replace(/((?:\d+:)?\d{2}:\d{2}\.\d{3}) --> ((?:\d+:)?\d{2}:\d{2}\.\d{3})/g,
    (_, a, b) => `${fmt(parse(a) + offset)} --> ${fmt(parse(b) + offset)}`);
}

// Conversia în stereo (AAC), la alegere: dialoguri mai clare (canalul central, unde se vorbește, mai tare față de
// efecte) sau mod de noapte (diferență mai mică între șoapte și explozii). Nu atinge redarea directă și nici Dolby.
const CLARITY = {
  dialog: 'aresample=ochl=stereo:center_mix_level=1.414:surround_mix_level=0.5:rematrix_maxval=1',
  night: 'aresample=ochl=stereo:rematrix_maxval=1,acompressor=threshold=0.05:ratio=4:attack=20:release=300:makeup=2,alimiter=limit=0.95:level=false',
};
let clarity = '';
function setClarity(mode) { clarity = CLARITY[mode] || ''; }
function stereoFilter(base) { return clarity ? `${clarity},${base}` : base; }

module.exports = {
  setClarity, stereoFilter, convertHeight, tvAppVideoOk, pickSubtitle,
  FFMPEG, FFPROBE, VIDEO_EXT, SUB_EXT, SEGMENT,
  warmUp, probe, probeCached, pruneCache, findExternalSubs, canDirectPlay, contentTypeFor, detectEncoder, detectHwDecoder, limiter,
  HlsSession, CopyHlsSession, TsStream, vttToSrt, canCopyVideo, keyframeIndex, externalToVtt,
  setInput, isStreaming, AUDIO_SYSTEMS, surroundPlan, prepareSurround, deviceCaps, videoPassable, hdrToSdr, embeddedToVtt, cachedSubtitleVtt, shiftVtt, positionVtt, padVtt, decodeText, thumbnail,
};
