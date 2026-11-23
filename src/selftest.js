// Doar pentru dezvoltare (ZBOR_SELFTEST=<json>, aplicație nepachetată): rulează un scenariu
// pe un televizor real, prin aceleași funcții ca interfața, și scrie ce se întâmplă.
module.exports = function selftest({ addToQueue, getCur, discovery, log, play, ipcMain, app }) {
  const cfg = JSON.parse(process.env.ZBOR_SELFTEST);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const invoke = (ch, arg) => ipcMain._invokeHandlers.get(ch)({ sender: null }, arg);
  const t0 = Date.now();
  const out = (...a) => console.log(`[test ${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);
  const status = async () => { const s = getCur().session; return s ? s.status() : null; };
  const waitPlaying = async (ms) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const st = await status().catch(() => null);
      if (st && st.playerState === 'PLAYING' && st.currentTime > 0.5) return st;
      await sleep(500);
    }
    return status().catch(() => null);
  };

  (async () => {
    let dev;
    for (let i = 0; i < 40 && !(dev = discovery.list().find((d) => d.name === cfg.device)); i++) await sleep(250);
    if (!dev) throw new Error('televizorul nu a fost găsit');
    addToQueue(cfg.files);

    // 1. fișier H.264 + AC3: trebuie să meargă cu video copiat
    await play({ index: 0, deviceId: dev.id, startAt: 0 });
    let st = await waitPlaying(30000);
    out('fișier 1 mod:', getCur().mode, '| stare:', st && st.playerState, '| poziție:', st && st.currentTime.toFixed(1), '| subtitrare activă:', JSON.stringify(st && st.activeTrackIds));
    const thumb = await invoke('thumb', 30);
    out('miniatură la 30s:', thumb ? Math.round(thumb.length * 0.75 / 1024) + ' KB jpeg' : 'nimic');
    await invoke('control', { action: 'seek', value: 60 });
    await sleep(2000);
    st = await waitPlaying(20000);
    await sleep(2000);
    st = await status();
    out('după derulare la 60s:', st && st.playerState, st && st.currentTime.toFixed(1));

    // 2. fișier cu subtitrare PGS (imagine): OCR, apoi pornește singur cu subtitrarea text
    await play({ index: 1, deviceId: dev.id, startAt: 0 });
    st = await waitPlaying(30000);
    out('fișier 2 mod:', getCur().mode, '| stare:', st && st.playerState, '| opțiuni subtitrare:', getCur().choices.map((c) => c.id).join(', '));
    await invoke('track:subtitle', 'ocr:0');
    for (let i = 0; i < 120 && getCur().subtitle !== 'ocr:0'; i++) await sleep(500);
    st = await waitPlaying(30000);
    out('după OCR: subtitrare', getCur().subtitle, '| piste active pe TV:', JSON.stringify(st && st.activeTrackIds), '| stare', st && st.playerState);
    await sleep(cfg.watch || 4000);

    await invoke('control', { action: 'stop' });
    out('oprit');
  })().catch((e) => out('EȘEC', e && e.stack || e)).finally(() => setTimeout(() => app.quit(), 1500));
};
