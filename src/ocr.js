// OCR pentru subtitrări imagine (PGS de pe Blu-ray, VobSub de pe DVD, DVB) → WebVTT.
//
// FFmpeg desenează fiecare subtitrare ca imagine (sub2video), cu timestampul ei. O imagine
// nouă = început de replică, imagine goală = sfârșit. Decupăm textul, îl inversăm (negru pe
// alb, cum îi place lui Tesseract) și îl citim cu tesseract.js.
const { spawn, execFile } = require('child_process');
const crypto = require('crypto');
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');
const { FFMPEG, FFPROBE } = require('./media');

const LANGS = {
  rum: 'ron', ron: 'ron', rom: 'ron', ro: 'ron', eng: 'eng', en: 'eng', fre: 'fra', fra: 'fra', fr: 'fra',
  ger: 'deu', deu: 'deu', de: 'deu', spa: 'spa', es: 'spa', ita: 'ita', it: 'ita', hun: 'hun', hu: 'hun',
  por: 'por', pt: 'por', dut: 'nld', nld: 'nld', pol: 'pol', pl: 'pol', cze: 'ces', ces: 'ces',
  bul: 'bul', rus: 'rus', ukr: 'ukr', srp: 'srp', hrv: 'hrv', gre: 'ell', ell: 'ell', tur: 'tur', swe: 'swe',
};
const tessLang = (code) => LANGS[(code || '').toLowerCase()] || 'eng';

// PNG minimal, tonuri de gri pe 8 biți
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (buf) => { let c = 0xffffffff; for (const v of buf) c = crcTable[(c ^ v) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
}
function grayPng(pixels, w, h) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 0;
  const raw = Buffer.alloc((w + 1) * h);
  for (let y = 0; y < h; y++) pixels.copy(raw, y * (w + 1) + 1, y * w, (y + 1) * w);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 1 })), chunk('IEND', Buffer.alloc(0))]);
}

// Decupează zona cu text și o face neagră pe alb. Întoarce null dacă imaginea e goală.
function prepare(frame, w, h) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (frame[row + x] > 150) { // pixel de text (alb sau colorat deschis)
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0 || (x1 - x0) * (y1 - y0) < 30) return null;
  const pad = 12;
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad);
  x1 = Math.min(w - 1, x1 + pad); y1 = Math.min(h - 1, y1 + pad);
  const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
  const out = Buffer.alloc(cw * ch);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const v = frame[(y0 + y) * w + x0 + x];
      out[y * cw + x] = v > 150 ? 0 : 255; // textul → negru, contur și fundal → alb
    }
  }
  return grayPng(out, cw, ch);
}

function vttTime(t) {
  t = Math.max(0, t);
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${s.toFixed(3).padStart(6, '0')}`;
}

function cleanText(text, lang) {
  let t = text.replace(/\r/g, '').split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
  t = t.replace(/\|/g, 'I').replace(/ {2,}/g, ' ');
  if (lang === 'ron') t = t.replace(/ş/g, 'ș').replace(/Ş/g, 'Ș').replace(/ţ/g, 'ț').replace(/Ţ/g, 'Ț'); // sedilă → virgulă
  return t;
}

// Timestampul primului pachet al pistei: sub2video numără timpul de la el, nu de la începutul filmului.
function firstSubtitlePts(file, subIndex) {
  return new Promise((resolve) => {
    execFile(FFPROBE, ['-v', 'error', '-select_streams', `s:${subIndex}`, '-show_entries', 'packet=pts_time',
      '-read_intervals', '%+#1', '-of', 'csv=p=0', file], { windowsHide: true, timeout: 60000 }, (err, out) => {
      const t = parseFloat(String(out || '').trim().split('\n')[0]);
      resolve(err || !isFinite(t) ? null : t);
    });
  });
}

// Rulează OCR pe pista de subtitrare `subIndex` (index între pistele de subtitrare).
// onProgress(fracție 0..1). Întoarce textul WebVTT.
async function ocrSubtitleTrack({ file, subIndex, language, duration, start = 0, cacheDir, onProgress, signal }) {
  const Tesseract = require('tesseract.js');
  const lang = tessLang(language);
  const cancelled = () => { if (signal && signal.aborted) throw new Error('anulat'); };
  cancelled();
  const firstPts = await firstSubtitlePts(file, subIndex);
  const workers = await Promise.all([0, 1].map(() => Tesseract.createWorker(lang, 1, {
    cachePath: cacheDir, // datele limbii se descarcă o dată și rămân aici
    logger: () => {},
  })));
  try {
    // anulat cât se pregăteau workerii (prima dată se descarcă datele limbii): FFmpeg nu mai pornește
    cancelled();
    for (const w of workers) await w.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '1' });

    const cues = []; // { start, end, png, text }
    let firstFrameTime = Infinity;
    await new Promise((resolve, reject) => {
      const args = ['-hide_banner', '-v', 'info', '-nostdin', '-copyts', '-i', file,
        '-filter_complex', `[0:s:${subIndex}]scale='min(1280,iw)':-2,format=gray,showinfo[o]`,
        '-map', '[o]', '-fps_mode', 'passthrough', '-f', 'rawvideo', '-'];
      const proc = spawn(FFMPEG, args, { windowsHide: true });
      // FFmpeg care nu poate porni: eroare pentru OCR, nu eroare neprinsă (fereastră pe calculator)
      proc.on('error', (e) => reject(new Error('FFmpeg nu a pornit: ' + e.message)));
      if (signal) signal.addEventListener('abort', () => proc.kill('SIGKILL'), { once: true });
      let w = 0, h = 0, frameSize = 0;
      const times = [];
      let errBuf = '';
      let pending = Buffer.alloc(0);
      const frames = [];
      let frameNo = 0;
      let lastHash = null;
      let open = null;

      const handle = () => {
        while (frames.length && times.length > frameNo) {
          const frame = frames.shift();
          const t = times[frameNo++];
          if (!isFinite(t) || (duration && t > duration + 60)) continue;
          const hash = crypto.createHash('md5').update(frame).digest('hex');
          if (hash === lastHash) continue;
          lastHash = hash;
          if (open) { open.end = t; cues.push(open); open = null; }
          const png = prepare(frame, w, h);
          if (png) open = { start: t, end: null, png };
          if (onProgress && duration) onProgress(Math.min(0.5, (t / duration) * 0.5));
        }
      };

      proc.stderr.on('data', (d) => {
        errBuf += d;
        const lines = errBuf.split('\n');
        errBuf = lines.pop();
        for (const l of lines) {
          const m = l.match(/n:\s*\d+\s+pts:\s*-?\d+\s+pts_time:(-?[\d.e+]+).*?s:(\d+)x(\d+)/);
          if (m) {
            if (!w) { w = +m[2]; h = +m[3]; frameSize = w * h; }
            times.push(parseFloat(m[1]));
            if (times.length === 1) firstFrameTime = times[0];
          }
        }
        handle();
      });
      proc.stdout.on('data', (d) => {
        pending = pending.length ? Buffer.concat([pending, d]) : d;
        while (frameSize && pending.length >= frameSize) {
          frames.push(Buffer.from(pending.subarray(0, frameSize)));
          pending = pending.subarray(frameSize);
        }
        handle();
      });
      proc.on('close', (code) => {
        // dimensiunea poate veni după primele date
        while (frameSize && pending.length >= frameSize) {
          frames.push(Buffer.from(pending.subarray(0, frameSize)));
          pending = pending.subarray(frameSize);
        }
        handle();
        if (open) { open.end = open.start + 4; cues.push(open); }
        if (signal && signal.aborted) return reject(new Error('anulat'));
        code === 0 ? resolve() : reject(new Error('FFmpeg nu a putut citi pista de subtitrare'));
      });
    });

    // OCR, cu doi workeri în paralel
    let done = 0;
    let next = 0;
    await Promise.all(workers.map(async (worker) => {
      while (next < cues.length) {
        if (signal && signal.aborted) throw new Error('anulat');
        const cue = cues[next++];
        const { data } = await worker.recognize(cue.png);
        cue.text = cleanText(data.text || '', lang);
        cue.png = null;
        done++;
        if (onProgress) onProgress(0.5 + (done / cues.length) * 0.5);
      }
    }));

    // Timpii sub2video pornesc de la primul pachet; îi mutăm pe axa filmului (relativ la început).
    const t0 = cues.length ? Math.min(...cues.map((c) => c.start), firstFrameTime) : 0;
    const shift = firstPts != null ? (firstPts - start) - t0 : 0;
    let vtt = 'WEBVTT\n\n';
    for (const c of cues) {
      if (!c.text || c.end - c.start < 0.1) continue;
      vtt += `${vttTime(c.start + shift)} --> ${vttTime(c.end + shift)}\n${c.text}\n\n`;
    }
    return { vtt, count: cues.length };
  } finally {
    await Promise.allSettled(workers.map((w) => w.terminate()));
  }
}

module.exports = { ocrSubtitleTrack, tessLang };
