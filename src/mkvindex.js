// Cadrele cheie ale unui MKV / WebM citite din indexul fișierului (Cues), nu din tot filmul.
// Un MKV are la început un cuprins (SeekHead) care spune unde e indexul; indexul are câte o intrare
// pentru cadrele cheie ale pistei video. Citim doar câțiva KB: merge la fel de repede pe HDD, pe NAS
// și pe torrente (prin serverul local, cu HTTP Range), unde nu putem citi tot fișierul.
const fsp = require('fs/promises');

const ID = {
  EBML: 0x1a45dfa3, DocType: 0x4282,
  Segment: 0x18538067, SeekHead: 0x114d9b74, Seek: 0x4dbb, SeekID: 0x53ab, SeekPosition: 0x53ac,
  Info: 0x1549a966, TimecodeScale: 0x2ad7b1,
  Tracks: 0x1654ae6b, TrackEntry: 0xae, TrackNumber: 0xd7, TrackType: 0x83,
  Cues: 0x1c53bb6b, CuePoint: 0xbb, CueTime: 0xb3, CueTrackPositions: 0xb7, CueTrack: 0xf7,
  Cluster: 0x1f43b675,
};
const MAX_CUES_BYTES = 16 * 1024 * 1024;

// ID-ul unui element (cu bitul de lungime păstrat, cum e scris în specificație)
function readId(buf, pos) {
  const first = buf[pos];
  if (first === undefined) return null;
  let len = 1;
  while (len <= 4 && !(first & (0x80 >> (len - 1)))) len++;
  if (len > 4 || pos + len > buf.length) return null;
  let id = 0;
  for (let i = 0; i < len; i++) id = id * 256 + buf[pos + i];
  return { id, len };
}

// Mărimea unui element; size = -1 pentru „necunoscută” (toți biții 1)
function readSize(buf, pos) {
  const first = buf[pos];
  if (first === undefined) return null;
  let len = 1;
  while (len <= 8 && !(first & (0x80 >> (len - 1)))) len++;
  if (len > 8 || pos + len > buf.length) return null;
  let value = first & (0xff >> len);
  let allOnes = value === (0xff >> len);
  for (let i = 1; i < len; i++) {
    value = value * 256 + buf[pos + i];
    if (buf[pos + i] !== 0xff) allOnes = false;
  }
  return { size: allOnes ? -1 : value, len };
}

function readHeader(buf, pos) {
  const id = readId(buf, pos);
  if (!id) return null;
  const size = readSize(buf, pos + id.len);
  if (!size) return null;
  return { id: id.id, size: size.size, dataStart: pos + id.len + size.len };
}

const uint = (buf, start, size) => { let v = 0; for (let i = 0; i < size; i++) v = v * 256 + buf[start + i]; return v; };

// Copiii unui element aflat complet în buf
function* children(buf, start, end) {
  let pos = start;
  while (pos < end) {
    const h = readHeader(buf, pos);
    if (!h || h.size < 0 || h.dataStart + h.size > end) return;
    yield h;
    pos = h.dataStart + h.size;
  }
}

function fileReader(file) {
  let handle = null;
  return {
    async read(offset, length) {
      handle ??= await fsp.open(file, 'r');
      const buf = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buf, 0, length, offset);
      return buf.subarray(0, bytesRead);
    },
    async close() { if (handle) await handle.close().catch(() => {}); },
  };
}

function httpReader(url, timeout = 15000) {
  return {
    async read(offset, length) {
      const res = await fetch(url, { headers: { Range: `bytes=${offset}-${offset + length - 1}` }, signal: AbortSignal.timeout(timeout) });
      // un server fără Range ar trimite tot fișierul (zeci de GB): renunțăm fără să-l citim
      if (res.status !== 206) {
        await res.body?.cancel().catch(() => {});
        throw new Error('HTTP ' + res.status + (res.status === 200 ? ' (fără Range)' : ''));
      }
      return Buffer.from(await res.arrayBuffer());
    },
    async close() {},
  };
}

// Citește un element întreg de la poziția dată: întâi antetul, apoi datele
async function readElement(reader, pos, maxBytes) {
  const head = await reader.read(pos, 16);
  const h = readHeader(head, 0);
  if (!h || h.size < 0 || h.size > maxBytes) return null;
  const buf = await reader.read(pos, h.dataStart + h.size);
  if (buf.length < h.dataStart + h.size) return null;
  return { id: h.id, buf, start: h.dataStart, end: h.dataStart + h.size };
}

async function cueKeyframes(reader) {
  const head = await reader.read(0, 64 * 1024);
  const ebml = readHeader(head, 0);
  if (!ebml || ebml.id !== ID.EBML) return null;
  let docType = '';
  for (const c of children(head, ebml.dataStart, ebml.dataStart + ebml.size)) {
    if (c.id === ID.DocType) docType = head.toString('latin1', c.dataStart, c.dataStart + c.size);
  }
  if (!/^(matroska|webm)$/.test(docType)) return null;
  const seg = readHeader(head, ebml.dataStart + ebml.size);
  if (!seg || seg.id !== ID.Segment) return null;
  const segStart = seg.dataStart;

  // Elementele de la începutul segmentului (până la primul Cluster), din ce am citit deja
  const where = {};
  const parsed = {};
  for (let pos = segStart; pos < head.length;) {
    const h = readHeader(head, pos);
    if (!h || h.id === ID.Cluster || h.size < 0) break;
    if (h.dataStart + h.size <= head.length) parsed[h.id] ??= { buf: head, start: h.dataStart, end: h.dataStart + h.size };
    where[h.id] ??= pos;
    pos = h.dataStart + h.size;
  }
  // cuprinsul (SeekHead): unde sunt Info, Tracks, Cues; uneori trimite la un al doilea cuprins
  const seekHeads = [parsed[ID.SeekHead]].filter(Boolean);
  for (let i = 0; i < seekHeads.length && i < 3; i++) {
    const sh = seekHeads[i];
    for (const seek of children(sh.buf, sh.start, sh.end)) {
      if (seek.id !== ID.Seek) continue;
      let id = null;
      let at = null;
      for (const f of children(sh.buf, seek.dataStart, seek.dataStart + seek.size)) {
        if (f.id === ID.SeekID) id = uint(sh.buf, f.dataStart, f.size);
        if (f.id === ID.SeekPosition) at = segStart + uint(sh.buf, f.dataStart, f.size);
      }
      if (id == null || at == null) continue;
      if (id === ID.SeekHead && at !== where[ID.SeekHead]) {
        const more = await readElement(reader, at, 1024 * 1024);
        if (more && more.id === ID.SeekHead) seekHeads.push(more);
      } else where[id] ??= at;
    }
  }
  const get = async (id, max) => parsed[id] || (where[id] != null ? readElement(reader, where[id], max) : null);

  const info = await get(ID.Info, 1024 * 1024);
  let scale = 1000000;
  if (info) for (const c of children(info.buf, info.start, info.end)) if (c.id === ID.TimecodeScale) scale = uint(info.buf, c.dataStart, c.size);

  const tracks = await get(ID.Tracks, 4 * 1024 * 1024);
  if (!tracks) return null;
  let video = null;
  for (const t of children(tracks.buf, tracks.start, tracks.end)) {
    if (t.id !== ID.TrackEntry) continue;
    let num = null;
    let type = null;
    for (const f of children(tracks.buf, t.dataStart, t.dataStart + t.size)) {
      if (f.id === ID.TrackNumber) num = uint(tracks.buf, f.dataStart, f.size);
      if (f.id === ID.TrackType) type = uint(tracks.buf, f.dataStart, f.size);
    }
    if (type === 1) { video = num; break; }
  }
  if (video == null) return null;

  const cues = where[ID.Cues] != null ? await readElement(reader, where[ID.Cues], MAX_CUES_BYTES) : null;
  if (!cues || cues.id !== ID.Cues) return null;
  const times = [];
  for (const cp of children(cues.buf, cues.start, cues.end)) {
    if (cp.id !== ID.CuePoint) continue;
    let time = null;
    let forVideo = false;
    for (const f of children(cues.buf, cp.dataStart, cp.dataStart + cp.size)) {
      if (f.id === ID.CueTime) time = uint(cues.buf, f.dataStart, f.size);
      if (f.id === ID.CueTrackPositions) {
        for (const g of children(cues.buf, f.dataStart, f.dataStart + f.size)) {
          if (g.id === ID.CueTrack && uint(cues.buf, g.dataStart, g.size) === video) forVideo = true;
        }
      }
    }
    if (forVideo && time != null) times.push((time * scale) / 1e9);
  }
  if (!times.length) return null;
  times.sort((a, b) => a - b);
  // aceeași intrare scrisă de două ori (unele programe de muxare): o singură dată
  return times.filter((t, i) => i === 0 || t !== times[i - 1]);
}

// Cadrele cheie (secunde) din indexul MKV / WebM, sau null dacă fișierul nu are index utilizabil.
// source: calea fișierului sau un URL http(s) (torrent în descărcare, servit de serverul local).
async function mkvKeyframes(source) {
  const reader = /^https?:/i.test(source) ? httpReader(source) : fileReader(source);
  try { return await cueKeyframes(reader); } finally { await reader.close(); }
}

module.exports = { mkvKeyframes };
