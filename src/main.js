// Procesul principal Trully: leagă descoperirea, serverul media, transcodarea și controlul Cast.
const { app, BrowserWindow, ipcMain, dialog, powerSaveBlocker, shell, safeStorage, Tray, Menu, nativeImage, protocol } = require('electron');

// Imaginile bibliotecii (cadre din filme, postere TMDB) vin direct de pe disc prin trully-img://, nu ca
// base64 prin IPC (+33% mărime, codare pe procesul principal, decodare și păstrare în renderer).
// CORS pornit: interfața citește culoarea medie a imaginii (lumina din jur) dintr-un canvas.
protocol.registerSchemesAsPrivileged([{ scheme: 'trully-img', privileges: { standard: true, secure: true, corsEnabled: true, supportFetchAPI: true } }]);
const path = require('path');
const fs = require('fs');
const os = require('os');
const { addAbortListener } = require('node:events');
const { tr, setLanguage } = require('./renderer/i18n');

const { Discovery, localAddressFor: subnetAddressFor } = require('./discovery');
const { DlnaSession, dlnaCaps, dlnaPrefs } = require('./dlna');
// Cast și telecomanda Android TV se încarcă la prima folosire (castv2-client cu protobufjs și
// criptografia pentru asociere: ~50 ms la fiecare pornire, deși multe sesiuni nu le folosesc)
const castModule = () => require('./cast');
const tvRemoteModule = () => require('./tvremote');
const { LocalSession } = require('./local-session');
const mirrorSync = require('./mirror');
const { TorrentEngine } = require('./torrents');
const { MediaServer, localAddressFor } = require('./server');
const { Store } = require('./store');
const media = require('./media');
const { OpenSubtitles, saveNextToVideo } = require('./opensubtitles');
const { Library, parse: parseName, code: epCode, isNetwork, hostOf, reachable } = require('./library');
const { MpvSession, mpvBinary, audioDevices, setMpvDir, installMpv } = require('./mpv-session');
const { TrullyTvSession, request: tvRequest } = require('./trullytv-session');
const { Tmdb } = require('./tmdb');
const { MediaServers, isRemote } = require('./mediaservers');
const { LocalName, LOCAL_NAME } = require('./hostname');

// Doar pentru dezvoltare: un folder de date separat, ca testele să nu atingă biblioteca reală.
if (process.env.TRULLY_USERDATA && !app.isPackaged) app.setPath('userData', process.env.TRULLY_USERDATA);
// A doua pornire (link magnet, fișier) îi dă primei argumentele și se închide normal, fără să facă
// altceva: app.exit() o oprea înainte să apuce să predea linkul, iar fără oprire crea fereastră și iconiță.
// Pornit ca administrator (de exemplu de installer, la final): Windows nu lasă programele obișnuite (browserul,
// la clic pe un link magnet) să-i trimită ceva, iar linkurile se pierdeau fără nicio urmă. Fără argumente,
// ne repornim ca program obișnuit, prin Explorer, și închidem copia de administrator. O singură dată la
// câteva secunde, ca să nu intrăm în buclă acolo unde Windows rulează totul ca administrator.
function runningElevated() {
  if (process.platform !== 'win32') return false;
  try { return /S-1-16-12288|S-1-16-16384/.test(require('child_process').execFileSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'whoami.exe'), ['/groups'], { windowsHide: true, timeout: 4000 }).toString()); }
  catch (_) { return false; }
}
function relaunchUnelevated() {
  // testul de pornire din CI rulează pe un runner cu drepturi de administrator: trebuie să ruleze chiar aici
  if (process.env.TRULLY_SMOKE === '1') return false;
  if (!app.isPackaged || process.argv.slice(1).some((a) => !a.startsWith('--'))) return false;
  if (!runningElevated()) return false;
  const marker = path.join(os.tmpdir(), 'trully-unelevate.txt');
  try { if (Date.now() - Number(fs.readFileSync(marker, 'utf8')) < 15000) return false; } catch (_) {}
  try {
    fs.writeFileSync(marker, String(Date.now()));
    require('child_process').spawn('explorer.exe', [process.execPath], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    return true;
  } catch (_) { return false; }
}
const relaunched = relaunchUnelevated();
if (relaunched) app.exit(0);
// testul de pornire din CI rulează cu un folder de date separat (nu atinge setările, nici instanța deja pornită)
if (process.env.TRULLY_SMOKE === '1') app.setPath('userData', path.join(os.tmpdir(), 'trully-smoke-' + process.pid));
const primaryInstance = !relaunched && app.requestSingleInstanceLock();
if (!primaryInstance) app.quit();
// Filmul din fereastra Trully: fără planul video hardware al Windows (DirectComposition overlay). Acela rămânea
// uneori la mărimea de dinainte de ecranul complet, cu imaginea comprimată sus (mai ales cu filmul pe pauză).
app.commandLine.appendSwitch('disable-direct-composition-video-overlays');
const STREAM_ERRORS = /ERR_STREAM_WRITE_AFTER_END|ERR_STREAM_DESTROYED|ERR_STREAM_PREMATURE_CLOSE|ECONNRESET|EPIPE|ECONNABORTED/;
process.on('uncaughtException', (e) => {
  const msg = (e && (e.code || '') + ' ' + (e.stack || e.message)) || String(e);
  try { console.log('[trully] eroare prinsă:', msg); } catch (_) {}
  fileLog('eroare prinsă: ' + msg);
  try { if (typeof send === 'function') send('log', 'eroare prinsă: ' + String(e && e.message)); } catch (_) {}
  // o conexiune închisă de televizor nu e un motiv de oprire; orice altceva îl doar jurnalizăm
  if (!STREAM_ERRORS.test(msg)) try { require('electron').dialog.showErrorBox('Trully', String(e && e.message || e)); } catch (_) {}
});
process.on('unhandledRejection', (e) => { try { console.log('[trully] promisiune respinsă:', e && (e.stack || e.message || e)); } catch (_) {} fileLog('promisiune respinsă: ' + (e && (e.stack || e.message || e))); });

let win = null;
let closing = false;
let relaunchFiles = null;
let store, discovery, server, opensubs, library, detectedEncoder;

function installedLanguage() {
  if (app.isPackaged) {
    try {
      const file = path.join(path.dirname(process.execPath), 'installer-language.txt');
      const code = fs.readFileSync(file, 'utf8').trim();
      if (['en', 'fr', 'it', 'es', 'ja'].includes(code)) return code;
    } catch (_) { /* older installer */ }
  }
  // Mac / Linux: fără installer cu alegerea limbii, luăm limba sistemului dacă Trully o are
  if (process.platform !== 'win32') {
    const sys = (app.getPreferredSystemLanguages?.()[0] || app.getLocale() || '').slice(0, 2).toLowerCase();
    if (['en', 'fr', 'it', 'es', 'ja', 'ro'].includes(sys)) return sys;
    return 'en';
  }
  return 'ro';
}

// Tokenul OpenSubtitles e criptat cu DPAPI (contul Windows), prin safeStorage.
const secret = {
  encrypt: (s) => (safeStorage.isEncryptionAvailable() ? 'enc:' + safeStorage.encryptString(s).toString('base64') : 'raw:' + s),
  decrypt: (s) => (s.startsWith('enc:') ? safeStorage.decryptString(Buffer.from(s.slice(4), 'base64')) : s.slice(4)),
};
// Fiecare instanță are folderul ei temporar, ca două instanțe (ex. cea instalată și una de test)
// să nu-și șteargă una alteia segmentele în timpul redării.
const TMP_ROOT = path.join(os.tmpdir(), 'trully');
const TMP = path.join(TMP_ROOT, String(process.pid));

// Șterge folderele rămase de la instanțe închise; un fișier blocat nu oprește pornirea.
function cleanStaleTemp() {
  let entries = [];
  try { entries = fs.readdirSync(TMP_ROOT, { withFileTypes: true }); } catch (_) { return; }
  for (const e of entries) {
    const pid = /^\d+$/.test(e.name) ? +e.name : null;
    if (pid) {
      try { process.kill(pid, 0); continue; } catch (err) { if (err.code === 'EPERM') continue; } // încă rulează
    } else {
      // foldere de la versiuni mai vechi (fără PID): le ștergem doar dacă n-au mai fost atinse de 12 ore,
      // ca să nu stricăm redarea unei instanțe vechi care rulează acum
      try { if (Date.now() - fs.statSync(path.join(TMP_ROOT, e.name)).mtimeMs < 12 * 3600e3) continue; } catch (_) { continue; }
    }
    try { fs.rmSync(path.join(TMP_ROOT, e.name), { recursive: true, force: true }); } catch (_) { /* în uz: rămâne pentru data viitoare */ }
  }
}
const DOLBY_STEREO_START_PERCENT = 10;
const queue = []; // { file, name }
const infoCache = new Map();

// Starea redării curente
const cur = {
  session: null,     // CastSession
  deviceId: null,
  token: null,
  item: null,
  info: null,
  index: -1,
  audioIndex: 0,
  subtitle: 'none',  // id din subtitleChoices()
  subOffset: 0,
  mode: null,        // 'direct' | 'hls'
  status: null,
  poll: null,
  lastSave: 0,
  loading: false,
};
let wakeLock = null;

const send = (ch, data) => {
  if (ch === 'volume' && data) cur.volume = data;
  if (win && !win.isDestroyed()) win.webContents.send(ch, data);
};
// Jurnalul Trully, și pe disc: %APPDATA%\\Trully\\trully.log (ultimul ~1 MB; cel vechi rămâne ca trully.old.log)
let logFile = null;
function fileLog(line) {
  try {
    if (!logFile) {
      logFile = path.join(app.getPath('userData'), 'trully.log');
      try { if (fs.statSync(logFile).size > 1 << 20) fs.renameSync(logFile, path.join(app.getPath('userData'), 'trully.old.log')); } catch (_) {}
    }
    const d = new Date();
    const ts = d.toISOString().slice(0, 10) + ' ' + d.toTimeString().slice(0, 8);
    fs.appendFileSync(logFile, ts + '  ' + String(line).replace(/\s+$/, '') + '\n');
  } catch (_) {}
}
const log = (msg) => { console.log('[trully]', msg); fileLog(msg); send('log', String(msg)); };
// linkurile din jurnal: fără parametrii lungi (trackere), ca să rămână lizibil
const shortArg = (a) => (/^magnet:/i.test(a) ? a.replace(/&tr=[^&]*/g, '').slice(0, 120) : a);

// ---------- Fereastra ----------

let quitting = false; // Ieșire din meniul de lângă ceas (sau Windows se închide): atunci chiar ne oprim
let tray = null;
const winShape = { maximized: false, bounds: null, busy: false }; // forma ferestrei înainte de ecranul complet
// pornit de Windows la logare: fără fereastră, doar lângă ceas
let hiddenStart = process.argv.includes('--hidden');

function showWindow() {
  if (closing) return;
  if (!win || win.isDestroyed()) { createWindow(); return; }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createTray() {
  if (tray || !['win32', 'darwin'].includes(process.platform)) return;
  // pe Mac iconița stă în bara de meniu, sus, lângă ceas
  const size = process.platform === 'darwin' ? 18 : 16;
  const img = nativeImage.createFromPath(path.join(__dirname, 'renderer', 'icon.png')).resize({ width: size, height: size });
  tray = new Tray(img);
  tray.setToolTip('Trully');
  const menu = () => Menu.buildFromTemplate([
    { label: tr("Deschide Trully"), click: showWindow },
    { type: 'separator' },
    { label: tr("Ieșire"), click: () => { quitting = true; if (win && !win.isDestroyed()) win.close(); else app.quit(); } },
  ]);
  tray.setContextMenu(menu());
  // pe Mac clicul deschide meniul (ca la celelalte iconițe din bara de meniu)
  if (process.platform !== 'darwin') tray.on('click', showWindow);
  tray.on('double-click', showWindow);
  tray.refreshMenu = () => tray.setContextMenu(menu());
}

// Pornire odată cu Windows (doar în aplicația instalată), fără fereastră
function applyOpenAtLogin() {
  if (!app.isPackaged || !['win32', 'darwin'].includes(process.platform)) return;
  try {
    if (process.platform === 'darwin') app.setLoginItemSettings({ openAtLogin: !!store.settings.openAtLogin, openAsHidden: true });
    else app.setLoginItemSettings({ openAtLogin: !!store.settings.openAtLogin, args: ['--hidden'] });
  }
  catch (e) { log('login: ' + e.message); }
}

function createWindow() {
  win = new BrowserWindow({
    show: !hiddenStart,
    width: 1280, height: 820, minWidth: 940, minHeight: 620,
    backgroundColor: '#0B0B0F', title: 'Trully', autoHideMenuBar: true,
    // bară de titlu proprie; butoanele de fereastră rămân cele native (Windows: dreapta, Mac: semafoarele din stânga)
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 18 } }
      : { titleBarStyle: 'hidden', titleBarOverlay: { color: '#00000000', symbolColor: '#BDB7AE', height: 52 } }),
    icon: path.join(__dirname, 'renderer', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.once('closed', () => { win = null; closing = true; });
  hiddenStart = false;
  // X: Trully rămâne pornit lângă ceas (telecomanda de pe telefon merge mai departe)
  win.on('close', (e) => {
    if (quitting || store.settings.keepInTray === false || !tray) return;
    e.preventDefault();
    win.hide();
    if (!store.settings.trayHintShown) {
      store.setSettings({ trayHintShown: true });
      try {
        tray.displayBalloon({ iconType: 'info', title: 'Trully',
          content: tr("Trully rămâne pornit aici, lângă ceas, ca telecomanda de pe telefon să meargă. Ieșire: clic dreapta pe iconiță.") });
      } catch (_) {}
    }
  });
  // Cum era fereastra înainte de ecranul complet (maximizată sau mărimea ei), ținut la zi cât nu e pe tot
  // ecranul; așa revine corect și când intri cu F11 sau butonul din player.
  const keepShape = () => {
    if (!win || win.isDestroyed() || win.isFullScreen() || win.isMinimized() || winShape.busy) return;
    const max = win.isMaximized();
    const bounds = win.getBounds();
    // cât intră sau iese din ecranul complet, fereastra are o clipă mărimea ecranului: nu o ținem minte
    const scr = require('electron').screen.getDisplayMatching(bounds).bounds;
    if (!max && bounds.width >= scr.width && bounds.height >= scr.height) return;
    winShape.maximized = max;
    if (!max) winShape.bounds = bounds;
  };
  ['resize', 'move', 'maximize', 'unmaximize', 'show'].forEach((ev) => win.on(ev, keepShape));
  keepShape();
  win.on('enter-full-screen', () => { winShape.busy = false; send('fullscreen', true); });
  // La ieșire refacem forma după ce Windows chiar a terminat ieșirea (nu după un timp fix, care uneori era
  // prea scurt și lăsa fereastra mai mică, cu filmul comprimat), apoi mai verificăm o dată puțin mai târziu.
  win.on('leave-full-screen', () => {
    send('fullscreen', false);
    const restore = () => {
      if (!win || win.isDestroyed() || win.isFullScreen()) return;
      if (winShape.maximized) { if (!win.isMaximized()) win.maximize(); }
      else if (winShape.bounds && !win.isMaximized()) {
        const b = win.getBounds(), w = winShape.bounds;
        if (b.width !== w.width || b.height !== w.height || b.x !== w.x || b.y !== w.y) win.setBounds(w);
      }
      win.webContents.invalidate();
    };
    winShape.busy = true;
    setTimeout(restore, 60);
    setTimeout(() => { restore(); winShape.busy = false; }, 450);
  });
  rendererReady = false;
  win.webContents.on('did-finish-load', flushPending);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // Doar pentru dezvoltare: TRULLY_SNAPSHOT=cale.png salvează o captură a ferestrei și închide aplicația.
  // TRULLY_SNAPSHOTS=[{file, js, wait}] face mai multe capturi la rând.
  if (process.env.TRULLY_SNAPSHOTS && !app.isPackaged) {
    win.webContents.once('did-finish-load', () => setTimeout(async () => {
      for (const s of JSON.parse(process.env.TRULLY_SNAPSHOTS)) {
        if (s.size) win.setContentSize(s.size[0], s.size[1]);
        if (s.js) {
          const v = await win.webContents.executeJavaScript(s.js).catch((e) => console.log('[trully] js:', e.message));
          if (v != null) console.log('[trully] js =>', typeof v === 'string' ? v : JSON.stringify(v));
        }
        await new Promise((r) => setTimeout(r, s.wait || 1500));
        fs.writeFileSync(s.file, (await win.webContents.capturePage()).toPNG());
      }
      app.exit(0);
    }, 4000));
  }
  if (process.env.TRULLY_SNAPSHOT && !app.isPackaged) {
    win.webContents.once('did-finish-load', () => setTimeout(async () => {
      if (process.env.TRULLY_SNAPSHOT_JS) { await win.webContents.executeJavaScript(process.env.TRULLY_SNAPSHOT_JS); await new Promise((r) => setTimeout(r, 1500)); }
      const img = await win.webContents.capturePage();
      fs.writeFileSync(process.env.TRULLY_SNAPSHOT, img.toPNG());
      console.log(tr("[trully] televizoare găsite:"), JSON.stringify(discovery.list()));
      app.exit(0);
    }, 6000));
  }
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

// Linkurile magnet (din browser) și fișierele .torrent primite la pornire: le deschide fila Torrente.
const launchArgs = (argv) => argv.slice(app.isPackaged ? 1 : 2);
function torrentArgs(argv) {
  return launchArgs(argv).filter((a) => /^magnet:\?/i.test(a) || (/\.torrent$/i.test(a) && fs.existsSync(a)));
}
let rendererReady = false;
const pendingTorrents = [];
const pendingFiles = [];
function openExternalTorrents(sources) {
  for (const s of sources) {
    if (rendererReady && win && !win.isDestroyed()) send('torrent:external', s);
    else { pendingTorrents.push(s); log('link primit înainte de fereastră: îl deschid după pornire'); }
  }
}
function flushPending() {
  rendererReady = true;
  if (pendingFiles.length) addToLibrary(pendingFiles.splice(0));
  openExternalTorrents(pendingTorrents.splice(0));
}
// Trully deschide linkurile magnet (doar în aplicația instalată; în dezvoltare nu atingem Windows-ul)
function applyMagnetHandler() {
  if (!app.isPackaged) return;
  // alegerea din installer (pagina „Linkuri magnet”), aplicată o dată după fiecare instalare
  try {
    const file = path.join(path.dirname(process.execPath), 'installer-magnet.txt');
    const at = fs.statSync(file).mtimeMs;
    if (at !== store.settings.magnetInstallerAt) {
      store.setSettings({ magnetLinks: fs.readFileSync(file, 'utf8').trim() !== 'off', magnetInstallerAt: at });
    }
  } catch (_) { /* instalat fără pagina asta */ }
  // Mac: pornit din dmg sau din Downloads, macOS rulează o copie temporară (App Translocation), iar
  // înregistrarea pentru linkurile magnet nu ține. Doar o notăm în jurnal; interfața arată cum se rezolvă.
  if (process.platform === 'darwin' && isTranslocated()) log('rulez dintr-o copie temporară (App Translocation): mută Trully în Applications');
  try {
    if (store.settings.magnetLinks !== false) {
      const ok = app.setAsDefaultProtocolClient('magnet');
      if (process.platform === 'darwin') log('linkuri magnet: ' + (ok ? 'Trully e aplicația implicită' : 'macOS nu a acceptat Trully ca aplicație implicită'));
      registerMagnetApp(true);
    }
    else { if (app.isDefaultProtocolClient('magnet')) app.removeAsDefaultProtocolClient('magnet'); registerMagnetApp(false); }
  } catch (e) { log('magnet: ' + e.message); }
}

// Windows 10/11: o aplicație nu poate deveni singură „aplicația pentru linkuri magnet” dacă ai ales alta
// (de exemplu qBittorrent). O înscriem ca opțiune (Capabilities), ca să apară în lista din Setările Windows,
// unde o alegi o dată. Totul în HKCU, fără drepturi de administrator.
const MAGNET_PROGID = 'Trully.Magnet';
function regRun(args) {
  return new Promise((resolve) => require('child_process').execFile('reg', args, { windowsHide: true, timeout: 8000 },
    (e, out) => resolve({ ok: !e, out: String(out || '') })));
}
async function registerMagnetApp(on) {
  if (process.platform !== 'win32') return;
  const exe = process.execPath;
  const caps = 'HKCU\\Software\\Trully\\Capabilities';
  if (!on) {
    await regRun(['delete', 'HKCU\\Software\\RegisteredApplications', '/v', 'Trully', '/f']);
    await regRun(['delete', 'HKCU\\Software\\Trully\\Capabilities', '/f']);
    await regRun(['delete', 'HKCU\\Software\\Classes\\' + MAGNET_PROGID, '/f']);
    return;
  }
  const add = (key, name, value) => regRun(['add', key, ...(name == null ? ['/ve'] : ['/v', name]), '/t', 'REG_SZ', '/d', value, '/f']);
  const cls = 'HKCU\\Software\\Classes\\' + MAGNET_PROGID;
  await add(cls, null, 'Magnet link (Trully)');
  await add(cls, 'URL Protocol', '');
  await add(cls + '\\DefaultIcon', null, `"${exe}",0`);
  await add(cls + '\\shell\\open\\command', null, `"${exe}" "%1"`);
  await add(caps, 'ApplicationName', 'Trully');
  await add(caps, 'ApplicationDescription', 'Trully');
  await add(caps + '\\URLAssociations', 'magnet', MAGNET_PROGID);
  await add('HKCU\\Software\\RegisteredApplications', 'Trully', 'Software\\Trully\\Capabilities');
}

// Cine deschide acum linkurile magnet, întrebat chiar pe Windows (ca browserul): alegerea salvată,
// altfel aplicația înscrisă pentru „magnet” (de exemplu qBittorrent), altfel intrarea simplă din registru.
const PROG_NAMES = [[/qbittorrent/i, 'qBittorrent'], [/utorrent/i, 'µTorrent'], [/bittorrent/i, 'BitTorrent'], [/transmission/i, 'Transmission'],
  [/deluge/i, 'Deluge'], [/vuze|azureus/i, 'Vuze'], [/tixati/i, 'Tixati'], [/stremio/i, 'Stremio'], [/webtorrent/i, 'WebTorrent']];
const isTranslocated = () => process.platform === 'darwin' && /\/AppTranslocation\//.test(process.execPath);
async function magnetOwner() {
  if (process.platform === 'darwin') {
    if (isTranslocated()) return { trully: false, translocated: true, name: 'Trully' };
    if (app.isDefaultProtocolClient('magnet')) return { trully: true, name: 'Trully' };
    const info = await app.getApplicationInfoForProtocol('magnet:?xt=urn:btih:0').catch(() => null);
    const name = (info && info.name) || app.getApplicationNameForProtocol('magnet:?xt=urn:btih:0') || '';
    if (/trully/i.test(name)) return { trully: true, name: 'Trully' };
    const hit = PROG_NAMES.find(([re]) => re.test(name));
    return { trully: false, name: hit ? hit[1] : name.replace(/\.app$/i, '') || tr("nicio aplicație") };
  }
  if (process.platform !== 'win32') return { trully: true, name: 'Trully' };
  const info = await app.getApplicationInfoForProtocol('magnet:?xt=urn:btih:0').catch(() => null);
  const where = info ? info.path + ' ' + info.name : app.getApplicationNameForProtocol('magnet:?xt=urn:btih:0');
  if (!where.trim()) return { trully: false, name: tr("nicio aplicație") };
  const trully = path.resolve(info && info.path ? info.path : '').toLowerCase() === path.resolve(process.execPath).toLowerCase() || /trully/i.test(where);
  const hit = PROG_NAMES.find(([re]) => re.test(where));
  return { trully, name: trully ? 'Trully' : hit ? hit[1] : ((info && info.name) || where).replace(/.exe$/i, '') };
}
ipcMain.handle('magnet:status', () => magnetOwner().catch(() => null));
// pagina din Setările Windows unde alegi Trully pentru linkurile magnet
ipcMain.handle('magnet:choose', async () => {
  // Mac: alegerea se face direct, fără o pagină de setări a sistemului
  if (process.platform === 'darwin') {
    if (isTranslocated()) return { ok: false, translocated: true };
    return { ok: app.isPackaged ? app.setAsDefaultProtocolClient('magnet') : false };
  }
  if (app.isPackaged) await registerMagnetApp(true);
  await shell.openExternal('ms-settings:defaultapps?registeredAppUser=Trully').catch(() => shell.openExternal('ms-settings:defaultapps'));
});

// Mac: linkurile magnet, fișierele .torrent și filmele deschise cu Trully vin prin evenimente, nu în argv.
// Pot sosi înainte ca aplicația să fie gata, așa că trec prin același drum ca a doua pornire de pe Windows.
function openFromMac(arg) {
  if (closing) return;
  const torrentsIn = /^magnet:\?/i.test(arg) || /\.torrent$/i.test(arg) ? [arg] : [];
  const files = torrentsIn.length ? [] : [arg];
  if (!app.isReady() || !rendererReady) { pendingFiles.push(...files); pendingTorrents.push(...torrentsIn); if (app.isReady()) showWindow(); return; }
  showWindow();
  if (files.length) addToLibrary(files);
  openExternalTorrents(torrentsIn);
}
app.on('open-url', (e, url) => { e.preventDefault(); log('deschis din sistem: ' + shortArg(url)); openFromMac(url); });
app.on('open-file', (e, file) => { e.preventDefault(); log('deschis din sistem: ' + shortArg(file)); openFromMac(file); });
// Mac: clic pe iconița din Dock cu fereastra ascunsă
app.on('activate', () => { if (app.isReady()) showWindow(); });

app.on('second-instance', (_e, argv) => {
  log('a doua pornire: ' + argv.slice(1).map(shortArg).join(' '));
  const torrentsIn = torrentArgs(argv);
  const files = launchArgs(argv).filter((a) => fs.existsSync(a) && !/\.torrent$/i.test(a));
  // Dacă fereastra s-a închis, repornim după ce se termină curățarea.
  if (closing) {
    log('a doua pornire în timp ce Trully se închide: o reiau după');
    relaunchFiles ??= [];
    relaunchFiles.push(...files);
    return;
  }
  if (!app.isReady() || !rendererReady) { pendingFiles.push(...files); openExternalTorrents(torrentsIn); if (app.isReady()) showWindow(); return; }
  showWindow();
  if (files.length) addToLibrary(files);
  openExternalTorrents(torrentsIn);
});

// Test de pornire pentru CI (TRULLY_SMOKE=1): verifică modulele din installer chiar așa cum au fost împachetate
// (motorul de torrente, Cast, mDNS, OCR, FFmpeg), apoi iese cu 0 sau 1. Folosește un folder de date temporar.
async function smokeTest() {
  const checks = {
    webtorrent: () => import('webtorrent'),
    'webrtc-polyfill': () => import('webrtc-polyfill'),
    'castv2-client': async () => require('castv2-client'),
    // modulele încărcate la prima folosire trebuie să existe în pachet
    'cast.js + tvremote.js': async () => { castModule(); tvRemoteModule(); return 'ok'; },
    'bonjour-service': async () => require('bonjour-service'),
    'tesseract.js': async () => require('tesseract.js'),
    ffmpeg: () => new Promise((resolve, reject) => require('child_process').execFile(media.FFMPEG, ['-hide_banner', '-version'],
      { windowsHide: true, timeout: 15000 }, (e, out) => (e ? reject(e) : resolve(out.split('\n')[0])))),
    encoder: () => media.detectEncoder(),
    // imaginile bibliotecii prin trully-img:// (protocolul înregistrat în aplicația împachetată)
    'trully-img': async () => {
      const dir = IMG_DIRS.frames();
      const name = 'f'.repeat(40) + '.jpg';
      await fs.promises.mkdir(dir, { recursive: true });
      await fs.promises.writeFile(path.join(dir, name), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
      const res = await require('electron').net.fetch(`trully-img://frames/${name}`);
      if (res.status !== 200 || (await res.arrayBuffer()).byteLength !== 4) throw new Error('HTTP ' + res.status);
      return 'ok';
    },
    // informativ: pe runnerele fără placă video iese „procesor”, nu e o eroare
    decodare: async () => (await media.detectHwDecoder()) || 'procesor',
  };
  let failed = 0;
  for (const [name, check] of Object.entries(checks)) {
    try { const r = await check(); console.log(`[smoke] ok   ${name}${typeof r === 'string' ? ': ' + r : ''}`); }
    catch (e) { failed++; console.log(`[smoke] FAIL ${name}: ${e.message}`); }
  }
  const total = Object.keys(checks).length;
  try { fs.rmSync(app.getPath('userData'), { recursive: true, force: true }); } catch (_) {}
  // ieșim abia după ce linia finală a ajuns în pipe (scrierea în pipe e asincronă)
  process.stdout.write(`[smoke] done ${total - failed}/${total}\n`, () => app.exit(failed ? 1 : 0));
}

// trully-img://frames/<sha1>.jpg și trully-img://tmdb/<id>.jpg (vezi imgproto.js)
const IMG_DIRS = {
  frames: () => path.join(app.getPath('userData'), 'frames'),
  tmdb: () => path.join(app.getPath('userData'), 'tmdb-images'),
};
function registerImageProtocol() {
  const { imageResponse } = require('./imgproto');
  protocol.handle('trully-img', (req) => imageResponse(req.url, IMG_DIRS));
}

app.whenReady().then(async () => {
  if (!primaryInstance) return;
  registerImageProtocol();
  if (process.env.TRULLY_SMOKE === '1') return smokeTest();
  fileLog('──── Trully ' + app.getVersion() + ' pornit' + (runningElevated() ? ' CA ADMINISTRATOR (linkurile din browser nu pot ajunge la el)' : '') + ' · ' + process.argv.slice(app.isPackaged ? 1 : 2).map(shortArg).join(' '));
  setMpvDir(path.join(app.getPath('userData'), 'mpv'));
  migrateFromZbor();
  store = new Store(app.getPath('userData'));
  store.onChange = () => invalidateLibraryView();
  // redarea simultană se alege de fiecare dată: un dispozitiv uitat bifat și-ar trezi televizorul la filmele următoare
  if (store.settings.mirrorDevices?.length) store.setSettings({ mirrorDevices: [] });
  // limba aleasă în installer: la prima pornire după fiecare instalare (apoi o schimbi din Setări)
  let installedAt = null;
  try { installedAt = app.isPackaged ? fs.statSync(path.join(path.dirname(process.execPath), 'installer-language.txt')).mtimeMs : null; } catch (_) {}
  if (installedAt && installedAt !== store.settings.languageInstallerAt) {
    store.setSettings({ language: installedLanguage(), languageInstallerAt: installedAt });
  } else if (!['ro', 'en', 'fr', 'it', 'es', 'ja'].includes(store.settings.language)) store.settings.language = installedLanguage();
  setLanguage(store.settings.language);
  library = new Library(store);
  // biblioteca apare din lista de la pornirea trecută; discul se parcurge în fundal
  library.scanAsync().then((changed) => { if (changed) { sendLibrary(true); fillDurations(); enrichLibrary(); } })
    .catch((e) => log(tr("scanarea bibliotecii: ") + e.message));
  servers = new MediaServers({ dir: app.getPath('userData'), secret, version: app.getVersion(), log });
  library.remoteAvailable = (f) => servers.available(f);
  applyRemote();
  tmdb = new Tmdb({ dir: app.getPath('userData'), getKey: () => store.settings.tmdbKey, getLanguage: () => store.settings.language, log });
  fillDurations();
  opensubs = new OpenSubtitles(store, secret, app.getVersion());
  media.setClarity(store.settings.audioClarity);
  cleanStaleTemp();
  server = new MediaServer(log);
  server.remote = phoneRemote();
  await server.start(PHONE_PORT);
  log(tr("telecomanda de pe telefon: portul {}", server.phonePort));
  discovery = new Discovery(log);
  // televizorul pe care rulează acum un film rămâne în listă, chiar dacă ratează câteva verificări
  discovery.keep = (id) => !!(cur.deviceId === id && cur.session && !cur.session.closed);
  // „trully.local”: linkul telecomenzii rămâne valabil când se schimbă IP-ul calculatorului
  new LocalName(lanAddress, log).start();
  discovery.on('change', () => {
    for (const d of discovery.list()) if (d.trullyTv) rememberTvApp(d);
    send('devices', deviceList());
  });
  for (const m of manualDevices()) {
    if (m.kind === 'cast') discovery.addManual(m.address);
    else if (m.kind === 'trullytv') discovery.addManualTv({ id: m.tvId, name: m.name }, m.address);
    else discovery.pinDlna(m.address);
  }
  discovery.start();
  media.detectEncoder().then((e) => {
    detectedEncoder = e;
    log(tr("encoder video: ") + e);
    send('encoder', e);
  });
  createWindow();
  createTray();
  applyOpenAtLogin();
  setTimeout(() => enrichLibrary(), 4000);
  // cache-ul ffprobe: rezultatele nefolosite de 90 de zile (fișiere mutate sau șterse), după pornire
  setTimeout(() => media.pruneCache(probeCacheDir()).catch(() => {}), 60000);
  // folderele din rețea: acum, apoi la 10 minute (episoade noi pe NAS)
  setTimeout(refreshNetwork, 1500);
  setInterval(refreshNetwork, 10 * 60 * 1000);
  // Jellyfin / Plex: lista de filme, acum și la 10 minute
  setTimeout(refreshRemote, 2500);
  setInterval(refreshRemote, 10 * 60 * 1000);
  if (process.env.TRULLY_SELFTEST && !app.isPackaged) require('./selftest')({ addToQueue, getCur: () => cur, discovery, log, play, ipcMain, app });
  // fișiere deschise cu „Deschide cu Trully”
  const args = launchArgs(process.argv).filter((a) => fs.existsSync(a) && !/\.torrent$/i.test(a));
  const torrentsIn = torrentArgs(process.argv);
  pendingFiles.push(...args);
  pendingTorrents.push(...torrentsIn);
  applyMagnetHandler();
});

// Aplicația se numea „Zbor”: la prima pornire ca Trully preluăm setările, biblioteca și OCR-ul vechi.
function migrateFromZbor() {
  const dst = app.getPath('userData');
  const src = path.join(app.getPath('appData'), 'Zbor');
  try {
    if (fs.existsSync(path.join(dst, 'trully.json')) || !fs.existsSync(path.join(src, 'zbor.json'))) return;
    fs.mkdirSync(dst, { recursive: true });
    fs.copyFileSync(path.join(src, 'zbor.json'), path.join(dst, 'trully.json'));
    for (const d of ['ocr', 'keyframes', 'subtitles']) {
      if (fs.existsSync(path.join(src, d))) fs.cpSync(path.join(src, d), path.join(dst, d), { recursive: true });
    }
    console.log(tr("[trully] am preluat datele din Zbor"));
  } catch (e) { console.log(tr("[trully] preluarea datelor din Zbor a eșuat:"), e.message); }
}

// Oprirea curată: redarea, FFmpeg, torrentele, serverul, fișierele temporare, ultima salvare.
// Rulează o singură dată, oricum s-ar închide aplicația: fereastra, „Ieșire” din tray, Cmd+Q sau Dock → Quit
// pe Mac (acolo Electron nu trimite window-all-closed).
let shutdownTask = null;
let shutdownDone = false;
function shutdown() {
  if (shutdownTask) return shutdownTask;
  shutdownTask = (async () => {
    closing = true;
    // fereastra dispare imediat (pe Mac rămânea vizibilă cât se oprea totul)
    for (const w of BrowserWindow.getAllWindows()) w.hide();
    if (tray) { tray.destroy(); tray = null; }
    cur.loadAbort?.abort();
    await stopPlayback(true).catch(() => {});
    discovery && discovery.stop();
    await torrents?.destroy().catch(() => {});
    if (store && store.settings.torrentCleanOnQuit) await deleteTorrentDownloads().catch((e) => console.log(e.message));
    server && server.stop();
    try {
      fs.rmSync(TMP, { recursive: true, force: true });
    } catch (e) {
      log(tr("nu am putut șterge fișierele temporare: ") + e.message);
    }
  })();
  return shutdownTask;
}

// Ce trebuie făcut la ieșire chiar dacă oprirea s-a agățat: ultima salvare și repornirea cerută.
function finishQuit() {
  try { store && store.flush(); } catch (e) { console.log(e.message); }
  if (relaunchFiles) {
    const args = app.isPackaged ? relaunchFiles : [app.getAppPath(), ...relaunchFiles];
    app.relaunch({ args });
  }
}

app.on('before-quit', (e) => {
  quitting = true;
  // a doua pornire (Trully deja deschis) doar predă fișierele primei instanțe și iese: n-are ce opri
  if (shutdownDone || !primaryInstance) return;
  // amânăm ieșirea până termină oprirea curată; dacă ceva se agață, ieșim oricum după 10 s
  e.preventDefault();
  Promise.race([shutdown(), new Promise((r) => setTimeout(r, 10000))])
    .catch(() => {})
    .finally(() => { shutdownDone = true; finishQuit(); app.quit(); });
});

app.on('window-all-closed', () => { app.quit(); });

// ---------- Coada de redare ----------

function expand(paths) {
  const out = [];
  for (const p of paths) {
    let st;
    try { st = fs.statSync(p); } catch (_) { continue; }
    if (st.isDirectory()) {
      const entries = fs.readdirSync(p).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      out.push(...expand(entries.map((e) => path.join(p, e)).filter((e) => {
        try { return fs.statSync(e).isDirectory() || media.VIDEO_EXT.includes(path.extname(e).toLowerCase()); } catch (_) { return false; }
      })));
    } else if (media.VIDEO_EXT.includes(path.extname(p).toLowerCase()) || ['.mp3', '.m4a', '.flac'].includes(path.extname(p).toLowerCase())) {
      out.push(p);
    }
  }
  return out;
}

function queueView() {
  return queue.map((q, i) => ({
    file: q.file, name: q.name, current: i === cur.index,
    resume: store.getPosition(q.file),
  }));
}

function addToQueue(paths) {
  const files = expand(paths).filter((f) => !queue.some((q) => q.file === f));
  files.forEach((f) => queue.push({ file: f, name: path.basename(f) }));
  send('queue', queueView());
  return files.length;
}

// ---------- Biblioteca ----------

let libTimer = null;
function sendLibrary(now) {
  invalidateLibraryView();
  clearTimeout(libTimer);
  const go = () => send('library', libraryView());
  if (now) go(); else libTimer = setTimeout(go, 800);
}

function addToLibrary(paths) {
  const added = library.addRoots(paths);
  sendLibrary(true);
  fillDurations();
  enrichLibrary();
  if (paths.some(isNetwork)) refreshNetwork();
  return added;
}

// ---------- Jellyfin și Plex ----------
let servers = null;

// filmele serverelor intră în bibliotecă; durata o știm de la server. „Văzut” îl preluăm o singură
// dată, la prima apariție a filmului (după aceea contează ce bifezi în Trully).
function applyRemote() {
  const files = servers.files();
  const imported = new Set(store.data.remoteImported || []);
  let dirty = false;
  for (const f of files) {
    if (f.duration && library.duration(f.file) == null) library.setDuration(f.file, f.duration);
    if (!imported.has(f.file)) {
      imported.add(f.file);
      dirty = true;
      if (f.watched && !store.data.watched[f.file]) store.data.watched[f.file] = Date.now();
    }
  }
  if (dirty) { store.data.remoteImported = [...imported]; store.save(); }
  library.setRemote(files.map((f) => f.file));
}

let remoteScan = null;
function refreshRemote() {
  if (!servers || !servers.sources.length) return Promise.resolve();
  if (remoteScan) return remoteScan;
  remoteScan = servers.syncAll()
    .then(() => { applyRemote(); sendLibrary(true); enrichLibrary(); })
    .catch((e) => log('servere media: ' + e.message))
    .finally(() => { remoteScan = null; });
  return remoteScan;
}

function serverError(e, url) {
  if (e.code === 'AUTH') return tr("Utilizator sau parolă greșită.");
  if (['ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EHOSTUNREACH', 'ECONNRESET', 'EAI_AGAIN'].includes(e.code)) return tr("Nu răspunde nimic la {}. Verifică adresa (Jellyfin: de obicei http://IP:8096) și că serverul e pornit.", url);
  if (e.code === 'BADJSON' || e.code === 'HTTP') return tr("La {} nu răspunde un server Jellyfin.", url);
  if (e instanceof TypeError) return tr("Adresa nu e bună. Scrie-o așa: http://192.168.1.10:8096");
  return e.message;
}

// înainte de redare: filmul de pe Jellyfin / Plex se citește prin serverul local, ca un torrent
async function prepareRemote(file) {
  let src;
  try { src = await servers.source(file); }
  catch (e) {
    const s = servers.sourceOf(file);
    const name = s ? s.name : 'Jellyfin / Plex';
    if (e.code === 'AUTH') throw new Error(tr("Trully nu mai are acces la {}. Conectează din nou serverul, din Bibliotecă.", name));
    if (e.code === 'MISSING' || e.code === 'HTTP') throw new Error(tr("Filmul nu mai e pe {}. Caută episoade noi, din Bibliotecă.", name));
    throw new Error(tr("{} nu răspunde, iar filmul e pe el. Verifică să fie pornit și conectat la rețea.", name));
  }
  media.setInput(file, server.addStream(file, { length: src.length, open: src.open }));
  infoCache.delete(file);
}

ipcMain.handle('srv:discover', () => servers.discover());
ipcMain.handle('srv:jellyfin', async (_e, { url, user, pass } = {}) => {
  try {
    const s = await servers.loginJellyfin(url, String(user || ''), String(pass || ''));
    applyRemote(); sendLibrary(true); enrichLibrary();
    return { name: s.name, count: (s.items || []).length };
  } catch (e) { throw new Error(serverError(e, String(url || ''))); }
});
ipcMain.handle('srv:plexStart', async () => {
  const pin = await servers.startPlex().catch(() => { throw new Error(tr("Nu pot ajunge la plex.tv. Verifică internetul.")); });
  shell.openExternal(pin.url);
  return pin.id;
});
ipcMain.handle('srv:plexCheck', async (_e, id) => {
  const r = await servers.finishPlex(id).catch(() => null);
  if (!r) return { pending: true };
  applyRemote(); sendLibrary(true); enrichLibrary();
  return { added: r.added.map((s) => ({ name: s.name, count: (s.items || []).length })), unreachable: r.unreachable };
});
ipcMain.handle('srv:remove', (_e, id) => { servers.remove(id); applyRemote(); sendLibrary(true); });

// Citește din nou folderele din rețea (în fundal), apoi actualizează biblioteca.
let netScan = null;
function refreshNetwork() {
  if (!library || !library.roots.some(isNetwork)) return Promise.resolve();
  if (netScan) return netScan;
  netScan = library.scanNetwork()
    .then(() => { sendLibrary(true); fillDurations(); enrichLibrary(); })
    .catch((e) => log(tr("folderele din rețea: ") + e.message))
    .finally(() => { netScan = null; });
  return netScan;
}

const withTimeout = (p, ms, err) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error(err), { code: 'ETIMEDOUT' })), ms))]);
const run = (cmd, args, timeout = 15000) => new Promise((resolve) => require('child_process').execFile(cmd, args,
  { windowsHide: true, timeout }, (e, out, errOut) => resolve({ ok: !e, out: String(out || ''), err: String(errOut || '') })));

// \\NAS\Filme, NAS\Filme sau //NAS/Filme → \\NAS\Filme (fără bară la final)
function networkPath(input) {
  let p = String(input || '').trim().replace(/\//g, '\\').replace(/\\+$/, '');
  p = '\\\\' + p.replace(/^\\+/, '');
  if (!/^\\\\[^\\/:*?"<>|\s][^\\/:*?"<>|]*(\\[^\\/:*?"<>|]+)+$/.test(p)) return null;
  return p;
}

// Utilizatorul și parola pentru NAS, păstrate de Windows (Manager de acreditări), nu de Trully
async function saveNetCredential(host, user, pass) {
  await run('net', ['use', '\\\\' + host + '\\IPC$', '/delete', '/y'], 8000); // o conexiune veche, cu alt cont
  const r = await run('cmdkey', ['/add:' + host, '/user:' + user, '/pass:' + pass]);
  if (!r.ok) throw new Error(tr("Windows nu a putut salva utilizatorul și parola pentru {}.", host));
}

function netError(e, host, p) {
  if (e.code === 'EACCES' || e.code === 'EPERM') return tr("Acces refuzat la {}. Scrie utilizatorul și parola contului de pe NAS.", p);
  if (e.code === 'ETIMEDOUT') return tr("{} nu răspunde. Verifică să fie pornit și conectat la rețea.", host);
  if (['ENOENT', 'ENOTDIR', 'EINVAL', 'UNKNOWN'].includes(e.code)) return tr("Nu găsesc folderul {}. Verifică numele folderului partajat.", p);
  return e.message;
}

ipcMain.handle('net:add', async (_e, { folder, user, pass } = {}) => {
  const p = networkPath(folder);
  if (!p) throw new Error(tr("Scrie adresa așa: \\\\NAS\\Filme"));
  const host = hostOf(p);
  if (!(await reachable(host, 4000))) throw new Error(tr("{} nu răspunde. Verifică numele (sau scrie adresa IP) și că e pornit.", host));
  if (user) await saveNetCredential(host, String(user), String(pass || ''));
  try { await withTimeout(fs.promises.readdir(p), 20000, 'timeout'); }
  catch (e) { throw new Error(netError(e, host, p)); }
  const added = addToLibrary([p]);
  return { added, folder: p };
});

// NAS-urile din rețea care se anunță singure (Synology, QNAP, Mac-uri, multe routere cu disc)
ipcMain.handle('net:discover', () => new Promise((resolve) => {
  const found = new Map();
  let b = null;
  try {
    const { Bonjour } = require('bonjour-service');
    b = new Bonjour();
    b.find({ type: 'smb' }, (svc) => {
      const host = String(svc.host || '').replace(/\.$/, '');
      if (host) found.set(host.toLowerCase(), { name: svc.name || host, host });
    });
  } catch (e) { log('smb: ' + e.message); }
  setTimeout(() => { try { b && b.destroy(); } catch (_) {} resolve([...found.values()]); }, 3000);
}));

// Folderele partajate ale unui NAS (după ce știm utilizatorul și parola, dacă cere)
ipcMain.handle('net:shares', async (_e, { host, user, pass } = {}) => {
  host = String(host || '').trim().replace(/^\\+/, '').split(/[\\/]/)[0];
  if (!host || /[\s"*?<>|]/.test(host)) throw new Error(tr("Scrie numele sau adresa IP a NAS-ului."));
  if (!(await reachable(host, 4000))) throw new Error(tr("{} nu răspunde. Verifică numele (sau scrie adresa IP) și că e pornit.", host));
  if (user) await saveNetCredential(host, String(user), String(pass || ''));
  const r = await run('net', ['view', '\\\\' + host]);
  if (!r.ok) {
    if (/\b5\b/.test(r.err) || /denied|refuzat/i.test(r.err)) throw new Error(tr("Acces refuzat la {}. Scrie utilizatorul și parola contului de pe NAS.", host));
    return { host, shares: [] }; // unele NAS-uri nu-și arată folderele: le scrii de mână
  }
  // tabelul lui „net view”: după linia cu liniuțe, numele e prima coloană; fără cele ascunse ($)
  const lines = r.out.split(/\r?\n/);
  const start = lines.findIndex((l) => /^-{8,}/.test(l.trim()));
  const shares = [];
  for (const l of lines.slice(start + 1)) {
    if (!/\S\s{2,}\S/.test(l)) continue;
    const [name, type] = l.split(/\s{2,}/);
    if (!name || name.endsWith('$') || /print|imprim|ipc/i.test(type || '')) continue;
    shares.push(name.trim());
  }
  return { host, shares };
});

ipcMain.handle('net:remove', (_e, p) => { library.removeRoot(p); sendLibrary(true); });

// ---------- TMDB: imagini, descrieri, titluri de episoade ----------
let tmdb = null;
let enriching = false;

// Biblioteca, cu ce știm deja de la TMDB (fără rețea).
// Vederea bibliotecii (cu datele TMDB) e cerută des: telecomanda de pe telefon o cere la fiecare secundă,
// lista „Continuă” și „Biblioteca” de pe telefon la fel. O reconstruim doar după o schimbare (o salvare în
// setări: poziții, văzute, foldere; o trimitere a bibliotecii către interfață) sau după cel mult 5 s,
// ca plasă de siguranță pentru o schimbare care n-a trecut prin niciuna dintre acestea.
let libViewCache = null;
let libViewAt = 0;
function invalidateLibraryView() { libViewCache = null; }
function libraryView() {
  if (libViewCache && Date.now() - libViewAt < 5000) return libViewCache;
  libViewCache = buildLibraryView();
  libViewAt = Date.now();
  return libViewCache;
}
function buildLibraryView() {
  const v = library.view();
  v.servers = servers ? servers.view() : [];
  if (!tmdb || !tmdb.enabled) return v;
  const movieMeta = (m) => tmdb.cachedMovie(m.title, m.year);
  const episodeMeta = (show, e) => {
    const ep = show && tmdb.cachedEpisode(show.id, e.season, e.episode);
    return { ...e, epTitle: e.epTitle || (ep && ep.title) || e.epTitle, overview: ep && ep.overview, meta: show ? { image: show.image, overview: show.overview, title: show.title } : null };
  };
  v.movies = v.movies.map((m) => ({ ...m, meta: movieMeta(m) }));
  v.series = v.series.map((sr) => {
    const show = tmdb.cachedShow(sr.title);
    const episodes = sr.episodes.map((e) => episodeMeta(show, e));
    const byFile = new Map(episodes.map((e) => [e.file, e]));
    return { ...sr, meta: show, episodes, next: sr.next ? byFile.get(sr.next.file) : null };
  });
  if (v.continue) {
    const c = v.continue;
    if (c.kind === 'episode') {
      const show = tmdb.cachedShow(c.series);
      v.continue = episodeMeta(show, c);
      Object.assign(v.continue, { seriesKey: c.seriesKey, seriesTitle: c.seriesTitle, reason: c.reason, at: c.at });
    } else v.continue = { ...c, meta: movieMeta(c) };
  }
  return v;
}

// În fundal, câte un titlu pe rând: filmele, serialele și sezoanele care nu sunt încă în cache.
async function enrichLibrary() {
  if (enriching || !tmdb || !tmdb.enabled) return;
  enriching = true;
  try {
    const v = library.view();
    let n = 0;
    const tick = () => { if (++n % 5 === 0) sendLibrary(); };
    for (const m of v.movies) { await tmdb.movie(m.title, m.year); tick(); }
    for (const sr of v.series) {
      const show = await tmdb.show(sr.title);
      tick();
      if (show && show.id) for (const season of sr.seasons) { await tmdb.season(show.id, season); tick(); }
    }
  } catch (e) {
    log(tr("TMDB: ") + (e.code === 'BAD_KEY' ? tr("cheia nu e bună") : e.message));
  } finally {
    enriching = false;
    sendLibrary(true);
  }
}

ipcMain.handle('tmdb:image', async (_e, id) => {
  const p = tmdb && tmdb.imagePath(id);
  return p ? `trully-img://tmdb/${path.basename(p)}` : null;
});
ipcMain.handle('tmdb:check', async () => {
  if (!tmdb || !tmdb.enabled) return { ok: false, empty: true };
  try { await tmdb.check(); torMetaFailedAt = 0; enrichLibrary(); fillTorrentMeta(); return { ok: true }; }
  catch (e) { return { ok: false, error: e.code === 'BAD_KEY' ? tr("Cheia nu e bună.") : e.message }; }
});

// Durata fiecărui episod (pentru „se termină la…”), aflată în fundal, câte un fișier pe rând.
let durationsRunning = false;
async function fillDurations() {
  if (durationsRunning) return;
  durationsRunning = true;
  try {
    for (const f of library.missingDurations()) {
      try {
        const info = await getInfo(f);
        library.setDuration(f, Math.round(info.duration));
      } catch (_) { library.setDuration(f, 0); }
      sendLibrary();
    }
  } finally {
    durationsRunning = false;
  }
}

// Redă un fișier din bibliotecă; după el urmează restul episoadelor serialului.
async function playFile({ file, deviceId, fromStart = false }) {
  if (torrentIncomplete(file)) {
    const ref = torrentRef(file);
    if (ref) return playTorrent({ infoHash: ref.infoHash, index: ref.index, deviceId, fromStart });
  }
  queue.length = 0;
  library.upNext(file).forEach((f) => queue.push({ file: f, name: path.basename(f) }));
  if (fromStart) store.clearPosition(file);
  return play({ index: 0, deviceId, startAt: fromStart ? 0 : null });
}

// Analiza ffprobe a unui fișier: în memorie pe durata sesiunii, pe disc între porniri (fișierele locale)
const probeCacheDir = () => path.join(app.getPath('userData'), 'probe-cache');
async function getInfo(file) {
  if (!infoCache.has(file)) infoCache.set(file, media.probeCached(file, probeCacheDir()).catch((e) => { infoCache.delete(file); throw e; }));
  return infoCache.get(file);
}

// Lista de subtitrări disponibile pentru un fișier
const subOffsetKey = (file, c) => file + '|' + (c ? (c.path ? path.basename(c.path) : c.id) : 'none');
function subtitleChoices(info, extraExternal = []) {
  const out = [{ id: 'none', label: tr("Fără subtitrare") }];
  const ext = [...info.external, ...extraExternal.filter((e) => !info.external.some((x) => x.path === e.path))];
  ext.forEach((s, i) => out.push({ id: 'ext:' + i, kind: 'external', path: s.path, label: tr("{} (fișier)", s.name), cast: true }));
  info.subtitles.forEach((s) => {
    const name = [s.language && s.language.toUpperCase(), s.title, s.forced && tr("forțată")].filter(Boolean).join(' · ') || tr("Pista {}", s.index + 1);
    if (s.text) out.push({ id: 'emb:' + s.index, kind: 'embedded', index: s.index, label: `${name} (${s.codec})`, cast: true });
    else if (s.image) {
      const cached = fs.existsSync(ocrCachePath(info.file, s.index));
      out.push({ id: 'ocr:' + s.index, kind: 'ocr', index: s.index, cast: cached, cached,
        label: tr("{} (text prin OCR{})", name, cached ? '' : tr(", durează câteva minute")) });
      out.push({ id: 'img:' + s.index, kind: 'image', index: s.index, label: tr("{} (imagine, arsă în video)", name), cast: false });
    }
  });
  return out;
}

// ---------- OCR pentru subtitrări imagine ----------

const ocrJobs = new Map(); // cheie cache -> Promise

function ocrCachePath(file, subIndex) {
  let st = { size: 0, mtimeMs: 0 };
  try { st = fs.statSync(file); } catch (_) {}
  const key = require('crypto').createHash('sha1').update(`${file}|${st.size}|${st.mtimeMs}|${subIndex}`).digest('hex');
  return path.join(app.getPath('userData'), 'ocr', key + '.vtt');
}

function runOcr(info, subIndex) {
  const out = ocrCachePath(info.file, subIndex);
  if (ocrJobs.has(out)) return ocrJobs.get(out);
  const { ocrSubtitleTrack } = require('./ocr');
  const sub = info.subtitles[subIndex];
  log(tr("OCR pornit: {}, pista {} ({})", info.name, subIndex + 1, sub.language || tr("limbă necunoscută")));
  let last = -1;
  const job = ocrSubtitleTrack({
    file: info.file, subIndex, language: sub.language, duration: info.duration, start: info.start,
    cacheDir: path.join(app.getPath('userData'), 'tessdata'),
    onProgress: (p) => {
      const pct = Math.floor(p * 100);
      if (pct !== last) { last = pct; send('ocr', { file: info.file, subIndex, pct }); }
    },
  }).then(async ({ vtt, count }) => {
    await fs.promises.mkdir(path.dirname(out), { recursive: true });
    await fs.promises.writeFile(out, vtt, 'utf8');
    log(tr("OCR gata: {} replici", count));
    send('ocr', { file: info.file, subIndex, pct: 100, done: true });
    return out;
  }).catch((e) => {
    log(tr("OCR eșuat: ") + e.message);
    send('ocr', { file: info.file, subIndex, error: e.message });
    throw e;
  }).finally(() => ocrJobs.delete(out));
  ocrJobs.set(out, job);
  return job;
}

// ---------- Redare ----------

// „Acest calculator”: redare în fereastra Trully. Apare primul în lista de dispozitive.
function localDevice() {
  return { id: 'local', name: tr("Acest calculator"), model: 'local', address: '127.0.0.1', localAddress: '127.0.0.1', local: true };
}
// „Acest calculator · sunet direct”: mpv pe tot ecranul, sunetul neschimbat spre receiverul de pe HDMI.
function nativeDevice() {
  if (process.platform !== 'win32') return null;
  // mpv se descarcă la prima folosire (needsMpv: încă nu e pe calculator)
  return { id: 'native', name: tr("Acest calculator · sunet direct"), model: 'native', address: '127.0.0.1', localAddress: '127.0.0.1', native: true, needsMpv: !mpvBinary() };
}
let mpvInstalling = null;
ipcMain.handle('mpv:install', () => {
  mpvInstalling ??= installMpv((p) => send('mpv:progress', p))
    .then(() => { log(tr("mpv instalat")); send('devices', deviceList()); return true; })
    .finally(() => { mpvInstalling = null; });
  return mpvInstalling;
});
ipcMain.handle('mpv:info', () => ({ size: require('./mpv-release').SIZE, installed: !!mpvBinary() }));
function getDevice(id) {
  if (id === 'local') return localDevice();
  if (id === 'native') return nativeDevice();
  const d = discovery.get(id);
  if (d || !String(id).startsWith('trullytv:')) return d;
  // aplicația de pe televizor e închisă: folosim ultima adresă cunoscută (o pornim la redare)
  const tvId = String(id).slice(9);
  const r = tvAppDevices()[tvId];
  return r && tvAppStore()[tvId] ? { ...r, id, tvId, model: 'trullytv', trullyTv: true, paired: true, sleeping: true } : undefined;
}
function deviceList() {
  const live = discovery.list().map((d) => (d.trullyTv ? { ...d, paired: !!tvAppToken(d) } : d));
  const remembered = Object.entries(tvAppDevices())
    .filter(([tvId]) => tvAppStore()[tvId] && !live.some((d) => d.trullyTv && d.tvId === tvId))
    .map(([tvId, d]) => ({ ...d, id: 'trullytv:' + tvId, tvId, model: 'trullytv', trullyTv: true, paired: true, sleeping: true, group: false,
      // ținut minte dintr-o rețea în care calculatorul nu mai e (alt Wi-Fi): nu-l putem porni de aici
      otherNetwork: !subnetAddressFor(d.address), forgettable: true }));
  // fără boxe: filmul are nevoie de ecran
  const all = [localDevice(), nativeDevice(), ...live.filter((d) => !d.noVideo), ...remembered].filter(Boolean);
  keepSelected(all);
  // Un televizor cu aplicația Trully și cu Chromecast apare o singură dată: întâi aplicația,
  // Chromecast doar dacă aplicația nu pornește (DLNA e deja ascuns pentru el). Neasociată, alegerea
  // televizorului deschide asocierea (codul de pe ecranul lui).
  const hidden = new Set();
  for (const d of all) {
    const c = d.trullyTv ? castTwin(d) : null;
    if (c) { hidden.add(c.id); d.castId = c.id; }
  }
  if (hidden.has(store.settings.lastDevice)) {
    const t = all.find((d) => d.castId === store.settings.lastDevice);
    if (t) store.setSettings({ lastDevice: t.id });
  }
  // adăugate după IP: se pot „uita” din listă
  const manual = new Set(manualDevices().map((m) => m.address));
  return all.filter((d) => !hidden.has(d.id))
    .map((d) => (!d.forgettable && (d.model === 'manual' || ((d.dlna || d.trullyTv) && manual.has(d.address))) ? { ...d, forgettable: true } : d))
    .sort(deviceOrder);
}
// Televizorul ales rămâne în listă și când nu mai răspunde: altfel selecția trecea pe tăcute la „Acest calculator”,
// iar filmul pornea pe PC. Redarea pe el spune clar că nu e în rețea.
function keepSelected(all) {
  const id = store.settings.lastDevice;
  if (!id || id === 'local' || id === 'native') return;
  const d = all.find((x) => x.id === id);
  if (d && !d.sleeping) {
    const info = { id, name: d.name, model: d.model, address: d.address, dlna: d.dlna ? true : undefined, group: !!d.group };
    if (JSON.stringify(store.data.selectedDevice) !== JSON.stringify(info)) { store.data.selectedDevice = info; store.save(); }
  } else if (!d) {
    const last = store.data.selectedDevice;
    if (last && last.id === id) all.push({ id, name: last.name, model: last.model, address: last.address, group: last.group, missing: true });
  }
}

// Ordine stabilă în listă: întâi calculatorul, apoi dispozitivele din rețea după nume. Un televizor care adoarme sau se
// trezește (ori care răspunde mai târziu la căutare) rămâne pe același loc.
function deviceOrder(a, b) {
  const rank = (d) => (d.local ? 0 : d.native ? 1 : 2);
  return rank(a) - rank(b) || String(a.name).localeCompare(String(b.name), undefined, { sensitivity: 'base', numeric: true }) || String(a.id).localeCompare(String(b.id));
}
// Chromecast-ul de la aceeași adresă cu aplicația Trully (același televizor)
function castTwin(d) {
  if (!d || !d.address) return null;
  return discovery.list().find((x) => !x.trullyTv && !x.dlna && !x.group && x.model !== 'manual' && x.address === d.address) || null;
}
// La redare: aplicația Trully dacă pornește, altfel Chromecast-ul aceluiași televizor.
const pairAsked = new Set(); // televizoare cu aplicația neasociată pentru care am cerut deja codul
// Aplicația de pe televizor n-a răspuns deloc (cererea a expirat sau n-a ajuns): nu are rost să încercăm alt format.
const noAnswer = (device, e) => !!(device && device.trullyTv) && (e.name === 'AbortError' || /operation was aborted|fetch failed/i.test(e.message));
const noAnswerError = (device) => Object.assign(new Error(tr("{} nu răspunde. Verifică să fie aprins și aplicația Trully deschisă.", device.name)), { noAnswer: true });
const mirrorRetried = new Map(); // id -> filmul pentru care am reîncercat deja
// Redarea simultană care a căzut din cauza rețelei mai încearcă o dată, peste 20 de secunde.
function retryMirror(id, m, e) {
  const file = cur.info && cur.info.file;
  if (!file || mirrorRetried.get(id) === file || !(e.noAnswer || /fetch failed|aborted|ECONN|ETIMEDOUT|EHOSTUNREACH/i.test(e.message))) return;
  mirrorRetried.set(id, file);
  setTimeout(() => {
    if (mirrors.get(id) !== m || !cur.info || cur.info.file !== file || !mirrorIds().includes(id)) return;
    log(tr("redare simultană: mai încerc o dată pe {}", m.name || id));
    startMirror(id).catch((err) => log(tr("redare simultană: ") + err.message));
  }, 20000);
}
let lastPlayError = null; // eroarea ultimei porniri nereușite (nu și una anulată de utilizator)
async function pickTarget(deviceId) {
  const d = getDevice(deviceId);
  if (!d || !d.trullyTv) return deviceId;
  if (cur.session && !cur.session.closed && cur.deviceId === deviceId) return deviceId;
  const cast = castTwin(d);
  if (!cast) return deviceId;
  // aplicația e pe televizor, dar neasociată: filmul merge acum pe Chromecast, iar pe calculator
  // apare o dată cererea codului; după asociere, data viitoare pornește în aplicație
  if (!tvAppToken(d)) {
    if (!pairAsked.has(d.id)) { pairAsked.add(d.id); send('tvapp:pair', { deviceId: d.id, name: d.name }); }
    else send('toast', tr("Trimit prin Chromecast: acest calculator nu e asociat cu aplicația Trully de pe {}. Ca să meargă prin aplicație, alege televizorul din colțul de sus și scrie codul de pe ecranul lui.", d.name));
    log(tr("aplicația Trully de pe {} nu e asociată; trimit prin Chromecast", d.name));
    return cast.id;
  }
  try {
    await tvAppReady(d);
    return deviceId;
  } catch (e) {
    log(tr("aplicația Trully de pe {} nu a pornit; trimit prin Chromecast", d.name) + ' (' + e.message + ')');
    send('toast', tr("Aplicația Trully de pe televizor nu a pornit. Trimit prin Chromecast."));
    return cast.id;
  }
}

// Ieșirea audio pentru sunetul direct: cea aleasă în setări, altfel una HDMI / de receiver, altfel cea implicită.
async function nativeAudioDevice() {
  const chosen = store.settings.nativeAudioDevice;
  if (chosen) return chosen;
  const list = await audioDevices().catch(() => []);
  // doar receivere recunoscute după nume; ieșirea HDMI a unui monitor nu e un receiver
  const avr = list.find((d) => /denon|marantz|yamaha|onkyo|pioneer|integra|arcam|anthem|avr|receiver/i.test(d.description));
  return avr ? avr.name : null;
}
// Ecranul pe care pornește mpv: cel ales, altfel cel mai mare ecran secundar (de obicei televizorul), altfel cel principal.
function nativeGeometry() {
  const { screen } = require('electron');
  const all = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay();
  const d = all.find((x) => String(x.id) === String(store.settings.nativeScreen))
    || all.filter((x) => x.id !== primary.id).sort((a, b) => b.size.width * b.size.height - a.size.width * a.size.height)[0]
    || primary;
  const p = screen.dipToScreenPoint ? screen.dipToScreenPoint({ x: d.bounds.x + 40, y: d.bounds.y + 40 })
    : { x: (d.bounds.x + 40) * (d.scaleFactor || 1), y: (d.bounds.y + 40) * (d.scaleFactor || 1) };
  // mpv: „+-100” înseamnă 100 de pixeli la stânga / deasupra ecranului principal
  return `640x360+${Math.round(p.x)}+${Math.round(p.y)}`;
}
function nativeAudioName(a) {
  if (!a) return tr("sunet");
  const c = String(a.codec || '').toLowerCase();
  const prof = String(a.profile || '');
  if (c === 'truehd') return /atmos/i.test(a.title || '') ? 'Dolby TrueHD Atmos' : 'Dolby TrueHD';
  if (c === 'eac3') return 'Dolby Digital Plus';
  if (c === 'ac3') return 'Dolby Digital';
  if (c === 'dts') return /ma/i.test(prof) ? 'DTS-HD MA' : /hra|hi/i.test(prof) ? 'DTS-HD HRA' : /x/i.test(prof) ? 'DTS:X' : 'DTS';
  return c.toUpperCase();
}
// Ce poate reda dispozitivul. Pe calculator: H.264 + AAC/MP3/Opus în MP4/WebM direct, restul convertit;
// sunetul iese în stereo din calculator, deci fără Dolby spre soundbar.
// ---------- Sunetul fiecărui televizor (soundbar cu Dolby sau boxele lui) ----------
// Chromecast-ul unui televizor cu aplicația Trully folosește setarea aplicației (același televizor).
function audioKey(id) {
  const twin = deviceList().find((x) => x.castId === id);
  return twin ? twin.id : id;
}
function audioMap() {
  if (!store.settings.audioByDevice || typeof store.settings.audioByDevice !== 'object') {
    // prima pornire cu setarea pe televizor: alegerea de până acum rămâne la televizorul cu aplicația
    // Trully (cel principal); celelalte pornesc în stereo, pe boxele lor
    const map = {};
    const was = store.settings.audioSystem || 'stereo';
    if (was !== 'stereo') for (const tvId of Object.keys(tvAppStore())) map['trullytv:' + tvId] = was;
    store.setSettings({ audioByDevice: map });
  }
  return store.settings.audioByDevice;
}
function audioSystemFor(id) {
  if (!id || id === 'local' || id === 'native') return 'stereo';
  const v = audioMap()[audioKey(id)];
  return ['stereo', 'dd', 'ddp'].includes(v) ? v : 'stereo';
}

// Alegerile fiecărui televizor DLNA (subtitrarea separat / în imagine, HDR), salvate după id-ul lui
function dlnaPrefsFor(d) {
  const saved = (store.data.dlnaPrefs && d && store.data.dlnaPrefs[d.id]) || {};
  return { ...dlnaPrefs(d, saved), hdrLocked: !!(d && tvCapsFor(d.id) !== 'auto') };
}
// „Televizorul știe HEVC, HDR și MKV”: alegerea fiecărui televizor.
function tvCapsMap() {
  if (!store.settings.tvCapsByDevice || typeof store.settings.tvCapsByDevice !== 'object') {
    // prima pornire cu setarea pe televizor: alegerea de până acum rămâne la televizorul ales; celelalte pe „Automat”
    const map = {};
    const was = store.settings.tvCaps;
    const last = store.settings.lastDevice;
    if (['yes', 'no'].includes(was) && last && last !== 'local' && last !== 'native') map[audioKey(last)] = was;
    store.setSettings({ tvCapsByDevice: map });
  }
  return store.settings.tvCapsByDevice;
}
function tvCapsFor(id) {
  const v = id && tvCapsMap()[audioKey(id)];
  return ['yes', 'no'].includes(v) ? v : 'auto';
}
// Ce știe dispozitivul, iar conversia nu trece de rezoluția pe care o poate afișa.
function deviceSettings(id) {
  const s = deviceProfile(id);
  return { ...s, maxHeight: Math.min(s.maxHeight || 1080, s.uhd === false ? 1080 : 2160) };
}
function deviceProfile(id) {
  const d = getDevice(id);
  if (d && d.local) return { ...store.settings, audioSystem: 'stereo', hevc: false, hdr: false, mkv: false, uhd: true, local: true };
  if (d && d.native) return { ...store.settings, hevc: true, hdr: true, mkv: true, uhd: true, native: true };
  const audio = { audioSystem: audioSystemFor(id) };
  if (d && d.trullyTv) {
    const caps = (tvCapsCache.get(d.id) || {}).caps || {};
    const hevc = !Array.isArray(caps.video) || !caps.video.length || caps.video.includes('hevc');
    const hdr = !Array.isArray(caps.hdr) || caps.hdr.length > 0;
    return { ...store.settings, ...audio, hevc, hdr, mkv: true, uhd: true, trullyTv: true };
  }
  const forced = tvCapsFor(id);
  if (d && d.dlna) return { ...store.settings, ...audio, ...(forced !== 'auto' ? media.deviceCaps(d, forced) : dlnaCaps(d, dlnaPrefsFor(d))), dlna: true };
  return { ...store.settings, ...audio, ...media.deviceCaps(d, forced) };
}

// Deschide o conexiune cu un dispozitiv, fără să atingă redarea curentă (o folosesc și dispozitivele care redau simultan).
async function createSession(deviceId) {
  const device = getDevice(deviceId);
  if (!device) throw new Error(tr("Televizorul nu mai e în rețea"));
  if (!device.local && !device.native) log(tr("mă conectez la {} ({})", device.name, device.address));
  if (device.trullyTv && !tvAppToken(device)) {
    send('tvapp:pair', { deviceId, name: device.name });
    throw new Error(tr("Asociază întâi aplicația Trully de pe televizor: scrie codul care apare pe ecranul lui."));
  }
  if (device.trullyTv) await tvAppReady(device);
  if (device.native && !mpvBinary()) {
    // mpv încă nu e descărcat: Trully de pe calculator întreabă utilizatorul
    send('mpv:needed');
    throw new Error(tr("Pentru sunet direct, Trully trebuie să descarce întâi playerul mpv. Acceptă descărcarea în Trully, pe calculator."));
  }
  const s = device.local ? new LocalSession(send)
    : device.trullyTv ? new TrullyTvSession(device, tvAppToken(device), () => ({
      background: !!store.settings.subBackground, scale: store.settings.subSize || 1, position: store.settings.subPosition || 0 }))
    : device.dlna ? new DlnaSession(device, log)
    : device.native ? new MpvSession({ audioDevice: await nativeAudioDevice(), geometry: nativeGeometry(), log, getPosition: () => store.settings.subPosition || 0,
      extraArgs: process.env.TRULLY_MPV_ARGS && !app.isPackaged ? JSON.parse(process.env.TRULLY_MPV_ARGS) : undefined })
      : new (castModule().CastSession)(device);
  try {
    await s.connect();
  } catch (e) {
    if (e.code !== 'UNPAIRED' || !device.trullyTv) throw e;
    // televizorul nu mai știe de acest calculator (aplicație reinstalată, date șterse): o luăm de la capăt.
    // Dar numai dacă răspunde chiar el: alt televizor ajuns la aceeași adresă nu ne șterge asocierea.
    if (s.info && s.info.id && s.info.id !== device.tvId) throw new Error(tr("Televizorul nu mai e în rețea"));
    delete tvAppStore()[device.tvId];
    store.save();
    tvCapsCache.delete(device.id);
    log(tr("aplicația Trully de pe {} nu mai e asociată; cer codul din nou", device.name));
    send('devices', deviceList());
    send('tvapp:pair', { deviceId, name: device.name });
    throw new Error(tr("Asociază întâi aplicația Trully de pe televizor: scrie codul care apare pe ecranul lui."));
  }
  if (device.trullyTv) {
    const load = s.load.bind(s);
    s.load = async (...args) => {
      const result = await load(...args);
      tvOnScreen(device).catch((e) => log(tr("nu am putut aduce aplicația Trully pe ecran: ") + e.message));
      return result;
    };
  }
  return { s, device };
}

async function ensureSession(deviceId) {
  if (cur.session && !cur.session.closed && cur.deviceId === deviceId) return cur.session;
  if (cur.session) cur.session.close();
  const { s, device } = await createSession(deviceId);
  s.on('status', (st) => {
    if (!cur.loading && cur.session === s) onStatus(st);
  });
  s.on('volume', (volume) => {
    if (cur.session === s && volume) send('volume', volume);
  });
  // Chromecast: legătura s-a rupt, dar filmul rulează mai departe pe televizor; ne reconectăm singuri
  s.on('reconnecting', (err) => {
    if (cur.session !== s) return;
    log(tr("legătura cu {} s-a întrerupt ({}); mă reconectez, filmul rulează mai departe", device.name, err && err.message));
    send('toast', tr("Legătura cu televizorul s-a întrerupt. Mă reconectez…"));
  });
  s.on('reconnected', () => {
    if (cur.session !== s) return;
    log(tr("m-am reconectat la {}", device.name));
    send('toast', tr("M-am reconectat la televizor."));
  });
  s.on('closed', (err) => {
    if (cur.session !== s) return;
    cancelDolbyUpgrade();
    log(err ? err.message : tr("deconectat"));
    cur.session = null;
    stopPolling();
    stopAllMirrors().catch(() => {});
    send('status', { state: 'DISCONNECTED', message: err && err.message });
  });
  cur.session = s;
  cur.deviceId = deviceId;
  store.setSettings({ lastDevice: deviceId });
  return s;
}

// ---------- Același film pe mai multe dispozitive ----------
// Dispozitivul ales sus rămâne cel principal: el comandă. Pe lângă el, fiecare dispozitiv bifat în lista „Trimite pe”
// primește același film, cu propriul flux (fiecare televizor își primește formatul: direct, copiat sau convertit), pornit
// din punctul în care e principalul. Pauza, reluarea și derularea merg la toate; volumul rămâne al fiecăruia.
// Din când în când se compară pozițiile, iar cine a rămas în urmă sau a luat-o înainte e derulat (vezi mirror.js).
const mirrors = new Map(); // id din setări -> { id, deviceId, name, session, token, state, status, at, drift, lastSeekAt, error }
const mirrorTickets = new Map(); // id -> număr; o pornire mai nouă îl schimbă, iar cea veche se oprește singură
let mirrorTimer = null;
let lastMirrorView = '';

const mirrorIds = () => (Array.isArray(store.settings.mirrorDevices) ? store.settings.mirrorDevices : []);
function primaryPosition() {
  const st = cur.status;
  if (!st) return 0;
  return mirrorSync.expected({ state: st.playerState, pos: st.currentTime, at: cur.statusAt }, Date.now());
}
function mirrorView() {
  return mirrorIds().filter((id) => id !== cur.deviceId).map((id) => {
    const m = mirrors.get(id);
    const d = getDevice(id);
    return { id, follow: !!m && followed() === m, offset: mirrorTune(id).offset || 0, name: (m && m.name) || (d && d.name) || id, state: m ? m.state : cur.info ? 'LOADING' : 'IDLE', drift: m && m.drift != null ? m.drift : null, error: (m && m.error) || null };
  });
}
function sendMirrors() {
  const view = mirrorView();
  const key = JSON.stringify(view);
  if (key === lastMirrorView) return;
  lastMirrorView = key;
  send('mirrors', view);
}
// Ce a învățat Trully despre fiecare dispozitiv: cât durează să încarce filmul și cât durează reluarea după o derulare.
// Se păstrează între porniri, ca data viitoare filmul să pornească aproape de sincron.
const mirrorTune = (id) => (store.data.mirrorTune && store.data.mirrorTune[id]) || {};
function saveMirrorTune(id, patch) {
  store.data.mirrorTune = { ...(store.data.mirrorTune || {}), [id]: { ...mirrorTune(id), ...patch } };
  store.save();
}
const bumpMirror = (id) => { const n = (mirrorTickets.get(id) || 0) + 1; mirrorTickets.set(id, n); return n; };

async function teardownMirror(m) {
  if (m.session) {
    try { await m.session.pause(); } catch (_) { /* oricum îl oprim */ }
    try { await m.session.stop(); } catch (_) { /* era deja oprit */ }
  }
  if (m.token) discardStream(m.token);
}
async function stopMirror(id) {
  bumpMirror(id);
  const m = mirrors.get(id);
  if (!m) return;
  mirrors.delete(id);
  await teardownMirror(m);
  if (!mirrors.size) stopMirrorLoop();
  sendMirrors();
}
async function stopAllMirrors() {
  await Promise.all([...mirrors.keys()].map((id) => stopMirror(id)));
}

// Pornește filmul curent pe un dispozitiv însoțitor, din punctul principalului. Nu atinge redarea principală.
async function startMirror(id) {
  const ticket = bumpMirror(id);
  const old = mirrors.get(id);
  if (old) { mirrors.delete(id); await teardownMirror(old); }
  if (!cur.info || cur.index < 0 || !queue[cur.index]) return;
  const q = queue[cur.index];
  const tune = mirrorTune(id);
  const m = { id, state: 'LOADING', drift: null, error: null, lastSeekAt: 0, name: (getDevice(id) || {}).name, lead: Number.isFinite(tune.lead) ? tune.lead : undefined };
  mirrors.set(id, m);
  sendMirrors();
  const stale = () => mirrors.get(id) !== m || mirrorTickets.get(id) !== ticket || !cur.info || cur.info.file !== q.file;
  let session = null;
  let token = null;
  try {
    const target = await pickTarget(id);
    const device = getDevice(target);
    if (!mirrorSync.canMirror(device)) throw new Error(tr("Acest dispozitiv nu poate reda simultan."));
    if (target === cur.deviceId) { mirrors.delete(id); sendMirrors(); return; } // e chiar dispozitivul principal
    m.deviceId = target;
    m.name = device.name;
    const info = cur.info;
    const audioIndex = cur.audioIndex;
    const offset = cur.subOffset || 0;
    const chosen = (cur.choices || []).find((c) => c.id === cur.subtitle) || null;
    const tvApp = !!device.trullyTv;
    const dlnaTarget = !!device.dlna;
    const tvCaps = tvApp ? await tvAppCaps(device) : null;
    const settings = deviceSettings(target);
    const tvVideoOk = !tvApp || media.tvAppVideoOk(info.video, tvCaps);
    const burn = chosen && chosen.kind === 'image' && !tvApp ? chosen.index : null;
    let surround = dlnaTarget ? null : tvApp ? (tvVideoOk ? tvAppAudioPlan(info, audioIndex, tvCaps) : null) : media.surroundPlan(info, audioIndex, burn, settings);
    if (surround && surround.kind === 'prepare') surround = null; // copia cu sunet Dolby se pregătește doar pentru dispozitivul principal
    const streaming = media.isStreaming(q.file);
    const indexable = !streaming || /\.(mkv|webm|mka)$/i.test(q.file);
    ({ s: session } = await createSession(target));
    if (stale()) throw Object.assign(new Error('stale'), { stale: true });

    let noDirect = false;
    let noCopy = false;
    let usedMode = null;
    for (let attempt = 0; ; attempt++) {
      const direct = !!surround && !noDirect || (tvApp && !noDirect && tvVideoOk) || (!tvApp && !noDirect && burn == null && media.canDirectPlay(info, audioIndex, settings));
      let keyframes = null;
      if (!direct && !dlnaTarget && !noCopy && indexable && burn == null && media.canCopyVideo(info, settings)) {
        try {
          const kf = await Promise.race([media.keyframeIndex(q.file, path.join(app.getPath('userData'), 'keyframes')), new Promise((r) => setTimeout(() => r(LATE), 4000))]);
          if (kf !== LATE && media.CopyHlsSession.usable(kf, info)) keyframes = kf;
        } catch (_) { /* fără index: conversie completă */ }
      }
      const mode = surround && !noDirect ? 'surround' : direct ? 'direct' : dlnaTarget ? 'ts' : keyframes ? 'copy' : 'hls';
      const item = { file: q.file, contentType: media.contentTypeFor(q.file), subs: new Map() };
      token = server.register(item);
      if (dlnaTarget) item.dlna = true;
      if (mode === 'ts') {
        item.ts = new media.TsStream({ burnText: null, info, audioIndex, burnSubtitle: burn, maxHeight: settings.maxHeight, encoder: await media.detectEncoder(),
          copyVideo: media.canCopyVideo(info, settings), log, audioDelay: audioDelayFor(target) / 1000, hwdec: store.settings.hwDecode === false ? null : undefined });
      } else if (mode === 'copy') {
        item.hls = new media.CopyHlsSession({ info, audioIndex, keyframes, dir: path.join(TMP, token), log, audioDelay: audioDelayFor(target) / 1000 });
      } else if (mode === 'hls') {
        item.hls = new media.HlsSession({ info, audioIndex, burnSubtitle: burn, maxHeight: settings.maxHeight, encoder: await media.detectEncoder(),
          dir: path.join(TMP, token), log, audioDelay: audioDelayFor(target) / 1000, hwdec: store.settings.hwDecode === false ? null : undefined });
      }
      // subtitrarea aleasă pe principal (celelalte nu se pregătesc: pe dispozitivul însoțitor nu se schimbă din aplicație)
      const tracks = [];
      if (chosen && chosen.cast) {
        const posInFile = device.trullyTv ? 0 : (store.settings.subPosition || 0);
        let prepared;
        item.subs.set(1, () => {
          prepared ??= (chosen.kind === 'ocr' ? fs.promises.readFile(ocrCachePath(q.file, chosen.index), 'utf8')
            : media.cachedSubtitleVtt(q.file, chosen, path.join(app.getPath('userData'), 'text-subtitles')))
            .then((vtt) => media.shiftVtt(vtt, offset)).catch((e) => { prepared = null; throw e; });
          return posInFile ? prepared.then((vtt) => media.padVtt(vtt, posInFile)) : prepared;
        });
        tracks.push({ trackId: 1, type: 'TEXT', subtype: 'SUBTITLES', name: chosen.label, trackContentId: server.urlFor(device.address, token, 'sub/1.vtt', device.localAddress),
          trackContentType: 'text/vtt', language: castSubtitleLanguage(chosen.kind === 'external' ? null : info.subtitles[chosen.index]?.language) });
      }
      const mediaInfo = {
        contentId: server.urlFor(device.address, token, direct ? 'file' : mode === 'ts' ? 'stream.ts' : 'index.m3u8', device.localAddress),
        contentType: direct ? item.contentType : mode === 'ts' ? 'video/mp2t' : 'application/x-mpegurl',
        streamType: 'BUFFERED', duration: info.duration || undefined,
        metadata: { type: 0, metadataType: 0, title: path.basename(q.file, path.extname(q.file)), subtitle: 'Trully' },
        tracks, textTrackStyle: textTrackStyle(),
      };
      if (!direct && mode !== 'ts') { mediaInfo.hlsSegmentFormat = 'ts'; mediaInfo.hlsVideoSegmentFormat = 'mpeg2_ts'; }
      if (dlnaTarget) mediaInfo.dlna = { live: mode === 'ts' };
      if (tvApp) {
        const preparedFile = mode === 'hls' || mode === 'copy';
        mediaInfo.tvApp = { audioIndex: preparedFile ? 0 : audioIndex, embeddedSubtitle: !preparedFile && chosen && chosen.kind === 'image' ? chosen.index : null, ...tvHeading(q.file) };
      }
      // până se încarcă, principalul mai merge înainte: cât, a învățat Trully de data trecută pe acest dispozitiv
      const startAt = Math.max(0, primaryPosition() + (Number.isFinite(tune.load) ? tune.load : 3));
      const loadBegan = Date.now();
      const autoplay = !cur.status || cur.status.playerState !== 'PAUSED';
      try {
        const loaded = await session.load(mediaInfo, { autoplay, currentTime: startAt, activeTrackIds: tracks.length ? [1] : [] });
        if (loaded?.playerState === 'IDLE' && loaded.idleReason === 'ERROR') throw new Error(tr("Televizorul nu a acceptat fluxul."));
        if (stale()) throw Object.assign(new Error('stale'), { stale: true });
        m.status = loaded || null;
        m.at = Date.now();
        usedMode = mode;
        {
          const took = Math.min(20, Math.max(1, (Date.now() - loadBegan) / 1000));
          saveMirrorTune(id, { load: Number.isFinite(tune.load) ? Math.round((0.5 * tune.load + 0.5 * took) * 10) / 10 : Math.round(took * 10) / 10 });
        }
        break;
      } catch (e) {
        discardStream(token);
        token = null;
        if (e.stale || attempt >= 2) throw e;
        if (noAnswer(device, e)) throw noAnswerError(device);
        if ((mode === 'direct' || mode === 'surround') && !noDirect) { noDirect = true; log(tr("{} a refuzat redarea directă ({}); trec pe conversie", device.name, e.message)); }
        else if (mode === 'copy' && !noCopy) { noCopy = true; log(tr("{} a refuzat imaginea copiată ({}); trec pe conversie completă", device.name, e.message)); }
        else throw e;
      }
    }
    m.session = session;
    m.token = token;
    // DLNA raportează poziția în secunde întregi, iar fluxul convertit pentru DLNA pornește de la capăt la fiecare derulare:
    // acolo corectăm doar un decalaj mai mare, ca să nu derulăm degeaba
    m.tolerance = usedMode === 'ts' ? 4 : device.dlna ? 2.5 : mirrorSync.DRIFT;
    m.state = (m.status && m.status.playerState) || 'BUFFERING';
    session.on('status', (st) => { if (mirrors.get(id) === m && st) { m.status = st; m.at = Date.now(); } });
    session.on('closed', () => {
      if (mirrors.get(id) !== m) return;
      mirrors.delete(id);
      if (m.token) discardStream(m.token);
      if (!mirrors.size) stopMirrorLoop();
      log(tr("{} s-a deconectat; nu mai redă simultan", m.name));
      send('toast', tr("{} s-a deconectat și nu mai redă simultan.", m.name));
      sendMirrors();
    });
    log(tr("redare simultană pe {}", m.name));
    startMirrorLoop();
    sendMirrors();
  } catch (e) {
    // o pornire mai nouă a luat locul acesteia (alt film, sau a fost oprit): doar facem ordine
    // dar nu dăm „stop” televizorului care între timp a devenit principal: i-am opri filmul
    if (session && id !== cur.deviceId && (!m.session || m.session !== session)) { try { await session.stop(); } catch (_) { /* nu s-a conectat */ } }
    if (token && !(m.session && m.token === token)) discardStream(token);
    if (e && e.stale) { if (mirrors.get(id) === m) { mirrors.delete(id); sendMirrors(); } return; }
    if (mirrors.get(id) === m) { m.state = 'ERROR'; m.error = e.message; mirrors.set(id, m); retryMirror(id, m, e); }
    log(tr("redare simultană pe {}: ", m.name || id) + e.message);
    send('toast', tr("Nu pot reda simultan pe {}: {}", m.name || id, e.message));
    sendMirrors();
  }
}

// Filmul s-a schimbat (alt episod, alt dispozitiv principal) sau s-a bifat un dispozitiv: pornim ce trebuie, oprim ce a rămas.
function syncMirrors() {
  const wanted = mirrorIds().filter((id) => id !== cur.deviceId && getDevice(id));
  for (const id of [...mirrors.keys()]) if (!wanted.includes(id)) stopMirror(id).catch(() => {});
  for (const id of wanted) startMirror(id).catch((e) => log(tr("redare simultană: ") + e.message));
  sendMirrors();
}

function startMirrorLoop() {
  if (mirrorTimer) return;
  mirrorTimer = setInterval(() => mirrorTick(false).catch(() => {}), 2500);
  if (mirrorTimer.unref) mirrorTimer.unref();
}
function stopMirrorLoop() { clearInterval(mirrorTimer); mirrorTimer = null; localRate(1); }
const localRate = (rate) => { if (cur.session instanceof LocalSession) cur.session.setRate(rate); };

// Televizorul pe care îl urmează calculatorul: primul care redă. DLNA raportează secunde întregi, prea grosier.
function followed() {
  if (!(cur.session instanceof LocalSession)) return null;
  return [...mirrors.values()].find((m) => m.session && !m.session.closed && m.tolerance === mirrorSync.DRIFT
    && !['ERROR', 'LOADING', 'IDLE'].includes(m.state)) || null;
}

// Aduce calculatorul la poziția televizorului (minus corecția aleasă de utilizator). Întoarce diferența măsurată.
async function followTv(m, st) {
  const local = cur.status;
  const now = Date.now();
  const target = mirrorSync.expected({ state: st.playerState, pos: st.currentTime || 0, at: m.at }, now) - (mirrorTune(m.id).offset || 0);
  const diff = target - mirrorSync.expected({ state: local.playerState, pos: local.currentTime || 0, at: cur.statusAt }, now);
  const f = mirrorSync.follow(diff);
  if (f.jump) {
    localRate(1);
    if (now - (m.lastJumpAt || 0) > 5000) { m.lastJumpAt = now; await cur.session.seek(Math.max(0, target + 0.2)); }
  } else localRate(f.rate);
  return Math.round(diff * 10) / 10;
}

// Compară fiecare dispozitiv însoțitor cu cel principal și îl aduce la același punct. force: „Sincronizează acum”.
let mirrorBusy = false;
let mirrorPolledAt = 0;
async function mirrorTick(force) {
  if (mirrorBusy || !cur.status || cur.loading) return;
  // totul pe pauză: ajunge o întrebare la 10 s (pauza și reluarea date din Trully pleacă oricum imediat)
  const idle = cur.status.playerState === 'PAUSED' && [...mirrors.values()].every((m) => m.state === 'PAUSED');
  if (!force && idle && Date.now() - mirrorPolledAt < 10000) return;
  mirrorPolledAt = Date.now();
  mirrorBusy = true;
  try {
    const primary = { state: cur.status.playerState, pos: cur.status.currentTime || 0, at: cur.statusAt || Date.now() };
    const leader = followed();
    if (!leader) localRate(1);
    for (const m of [...mirrors.values()]) {
      if (!m.session || m.session.closed) continue;
      let st = null;
      const asked = Date.now();
      try { st = await m.session.status(); } catch (_) { /* tranzitoriu */ }
      if (!st || mirrors.get(m.id) !== m) continue;
      m.status = st;
      m.at = Math.round((asked + Date.now()) / 2); // poziția e de la mijlocul drumului întrebare–răspuns
      m.state = st.playerState || m.state;
      if (st.playerState === 'IDLE' && st.idleReason === 'ERROR') { m.error = tr("Televizorul a oprit redarea."); sendMirrors(); continue; }
      if (m === leader && st.playerState === 'PLAYING' && cur.status.playerState === 'PLAYING') {
        try { m.drift = await followTv(m, st); } catch (e) { log(tr("redare simultană pe {}: ", m.name) + e.message); }
        continue;
      }
      if (m === leader) localRate(1);
      const d = mirrorSync.plan(primary, { state: st.playerState, pos: st.currentTime || 0, at: m.at }, { now: Date.now(), lastSeekAt: m.lastSeekAt, force, lead: m.lead, drift: m.tolerance });
      m.drift = d.drift;
      // după o derulare, decalajul rămas arată cât durează reluarea pe acest televizor; data viitoare derulăm mai înainte cu atât
      if (m.seekPending && st.playerState === 'PLAYING' && d.drift != null && Date.now() - m.lastSeekAt > 4000) {
        m.lead = mirrorSync.nextLead(m.lead, d.drift);
        m.seekPending = false;
        saveMirrorTune(m.id, { lead: Math.round(m.lead * 10) / 10 });
      }
      try {
        if (d.action === 'pause') await m.session.pause();
        else if (d.action === 'play') await m.session.play();
        else if (d.action === 'seek') { m.lastSeekAt = Date.now(); m.seekPending = true; await m.session.seek(d.to); }
      } catch (e) { log(tr("redare simultană pe {}: ", m.name) + e.message); }
    }
    sendMirrors();
  } finally { mirrorBusy = false; }
}

// Comanda dată pe dispozitivul principal se repetă și pe celelalte.
function mirrorsDo(fn) {
  for (const m of mirrors.values()) {
    if (m.session && !m.session.closed) Promise.resolve().then(() => fn(m.session)).catch((e) => log(tr("redare simultană pe {}: ", m.name) + e.message));
  }
}

function textTrackStyle() {
  const s = store.settings;
  return {
    fontScale: s.subSize, foregroundColor: s.subColor === 'yellow' ? '#FFD84AFF' : '#FFFFFFFF', fontFamily: 'Sans-Serif',
    edgeType: s.subBackground ? 'NONE' : 'DROP_SHADOW', edgeColor: '#000000FF',
    backgroundColor: s.subBackground ? '#000000AA' : '#00000000', windowType: 'NONE',
  };
}

async function play({ index, deviceId, audioIndex = null, subtitle = 'auto', startAt = null, extraSubs = null,
  noDirect = false, noCopy = false, quickStereo = false, preparedDolby = null, autoplay = true }) {
  if (cur.loading) {
    // Alt film se încarcă: îl anulăm și pornim cererea nouă (ultimul clic câștigă).
    const ticket = cur.playTicket = (cur.playTicket || 0) + 1;
    (cur.prepareAbort || cur.loadAbort)?.abort();
    for (let i = 0; i < 250 && cur.loading; i++) await new Promise((r) => setTimeout(r, 100));
    if (ticket !== cur.playTicket) return; // a venit între timp un clic mai nou
    if (cur.loading) {
      send('toast', tr("Televizorul încă încarcă filmul anterior. Încearcă din nou peste câteva secunde."));
      return;
    }
  }
  cur.playTicket = (cur.playTicket || 0) + 1;
  cancelDolbyUpgrade();
  cur.loading = true;
  cur.loadStartedAt = Date.now();
  cur.startLogged = false;
  const attempt = new AbortController();
  cur.loadAbort = attempt;
  let token;
  let retryStereo = null;
  let backgroundDolby = null;
  try {
    const q = queue[index];
    if (!q) throw new Error(tr("Nimic de redat"));
    send('status', { state: 'LOADING', title: q.name, file: q.file, message: tr("Pornesc…") });
    if (isNetwork(q.file) && !(await reachable(hostOf(q.file), 4000))) {
      throw new Error(tr("{} nu răspunde, iar filmul e pe el. Verifică să fie pornit și conectat la rețea.", hostOf(q.file)));
    }
    deviceId = await pickTarget(deviceId);
    attempt.signal.throwIfAborted();
    // televizorul reda simultan și devine principal: oprim întâi redarea însoțitoare de pe el
    if (mirrors.has(deviceId)) await stopMirror(deviceId);
    const sameFile = cur.info && cur.info.file === q.file;

    // La trecerea pe Dolby repornim întâi aplicația de pe televizor: un player curat comută
    // sigur ieșirea audio pe Dolby (altfel soundbarul poate rămâne fără sunet).
    const relaunch = preparedDolby
      ? ensureSession(deviceId).then((s) => s.relaunch()).then(() => null, (e) => e)
      : null;
    if (extraSubs == null) extraSubs = sameFile ? cur.extraSubs || [] : [];
    // fișier din torrent: îl alegem pentru descărcare (și redeschidem torrentul, dacă trebuie)
    if (q.torrent) await prepareTorrent(q);
    if (isRemote(q.file)) await prepareRemote(q.file);
    // torrent în descărcare: totul se citește prin serverul local, pe măsură ce sosesc bucățile
    const streaming = media.isStreaming(q.file);
    send('status', { state: 'LOADING', title: q.name, file: q.file,
      message: preparedDolby ? tr("Trec la sunet Dolby…") : streaming && q.torrent ? tr("Caut surse pentru torrent…") : undefined });
    const since = () => ((Date.now() - cur.loadStartedAt) / 1000).toFixed(1);
    if (streaming && q.torrent) {
      await waitForTorrentStart(q, attempt.signal);
      log(tr("torrent: începutul filmului descărcat după {} s", since()));
    }
    let info;
    try {
      info = await getInfo(q.file);
      if (streaming && q.torrent) log(tr("torrent: informațiile filmului citite după {} s", since()));
    } catch (e) {
      if (!streaming || !q.torrent) throw e;
      log(tr("torrent: ") + e.message);
      throw new Error(tr("Nu am primit destule date din torrent ca să pornesc filmul. Sursele sunt prea puține sau prea lente."));
    }
    if (audioIndex == null) audioIndex = preferredAudioIndex(info);
    const choices = subtitleChoices(info, extraSubs);

    // Alegere automată: subtitrare externă, altfel prima pistă text în română, altfel nimic.
    const autoPicked = subtitle === 'auto';
    if (subtitle === 'auto') {
      // din torrent nu alegem singuri subtitrări din fișier: extragerea lor ar aștepta tot filmul
      // subtitrările imagine (PGS) le alegem singuri doar pentru cine le redă așa cum sunt (Trully TV, mpv);
      // pentru Chromecast, DLNA și fereastra Trully ar trebui arse în imagine, adică tot filmul transcodat
      const dev = getDevice(deviceId) || {};
      const imageOk = !!(dev.native || dev.trullyTv);
      const embedded = choices.filter((c) => (!streaming && (c.kind === 'embedded' || (c.kind === 'image' && imageOk))) || c.cached);
      subtitle = (media.pickSubtitle(choices, info, embedded, store.settings.subLanguages) || choices[0]).id;
    }
    const chosen = choices.find((c) => c.id === subtitle) || choices[0];
    // sincronizarea reglată se ține minte pentru filmul și subtitrarea asta
    const offset = (store.data.subOffsets || {})[subOffsetKey(q.file, chosen)] || 0;
    // subtitrarea aleasă se extrage de acum, în paralel cu indexarea cadrelor, nu după ea
    if (!streaming && (chosen.kind === 'embedded' || chosen.kind === 'external')) media.cachedSubtitleVtt(q.file, chosen, path.join(app.getPath('userData'), 'text-subtitles')).catch(() => {});
    // cu mpv nimic nu se convertește: fișierul, sunetul și subtitrările imagine merg așa cum sunt
    const nativeTarget = !!(getDevice(deviceId) || {}).native;
    // aplicația Trully de pe televizor redă singură subtitrările imagine (PGS) și aproape orice format
    const tvApp = !!(getDevice(deviceId) || {}).trullyTv;
    // televizoarele DLNA nu redau HLS: primesc fișierul sau un flux continuu, convertit din mers; Dolby nu pregătim
    const dlnaTarget = !!(getDevice(deviceId) || {}).dlna;
    const tvCaps = tvApp ? await tvAppCaps(getDevice(deviceId)) : null;
    const burn = chosen.kind === 'image' && !nativeTarget && !tvApp ? chosen.index : null;

    // setările plus ce știe televizorul ales (HEVC, HDR, MKV, 4K)
    const settings = deviceSettings(deviceId);
    if (info.video && info.video.hdr) {
      log(tr("imagine {} ({}, {}x{}): ", info.video.hdr, info.video.codec, info.video.width, info.video.height) +
        (media.videoPassable(info.video, settings) ? tr("merge direct pe televizor") : tr("se convertește în SDR")));
    }
    // Sunet surround spre soundbar / receiver (Dolby), dacă e ales în setări.
    let surround = nativeTarget || dlnaTarget ? null : preparedDolby?.plan ?? (noDirect ? null
      : tvApp ? (media.tvAppVideoOk(info.video, tvCaps) ? tvAppAudioPlan(info, audioIndex, tvCaps) : null) : media.surroundPlan(info, audioIndex, burn, settings));
    let playFile = preparedDolby?.file || q.file;
    if (!preparedDolby && surround?.kind === 'prepare') {
      const result = await prepareDolbyForPlayback(q, info, audioIndex, burn, surround, settings, attempt);
      attempt.signal.throwIfAborted();
      if (result.background) {
        backgroundDolby = result.background;
        surround = null;
        noDirect = true;
        quickStereo = true;
      } else {
        playFile = result.file;
      }
      send('status', { state: 'LOADING', title: q.name, file: q.file });
    }
    // DLNA: multe televizoare (LG și altele) ignoră subtitrarea trimisă separat, așa că o desenăm în imagine, ceea ce
    // înseamnă conversia întregului film. Samsung o citește separat; alegerea se ține minte pentru fiecare televizor.
    const dlnaBurn = dlnaTarget && burn == null && chosen.id !== 'none' && !!chosen.cast && dlnaPrefsFor(getDevice(deviceId)).subs === 'burn';
    const direct = nativeTarget || !!surround || (tvApp && !noDirect && media.tvAppVideoOk(info.video, tvCaps)) || (!tvApp && !noDirect && burn == null && !dlnaBurn && media.canDirectPlay(info, audioIndex, settings));

    // H.264 într-un container sau cu un sunet pe care TV-ul nu-l ia: copiem video-ul,
    // convertim doar sunetul. Trebuie întâi indexate cadrele cheie (o dată per fișier).
    let keyframes = null;
    // MKV-urile au indexul în fișier (citit în câțiva KB), deci merge și pentru torrente și servere media
    // (fără index în fișier, un torrent sau un server media n-are cum fi indexat: nici nu încercăm)
    const indexable = !streaming || /\.(mkv|webm|mka)$/i.test(q.file);
    if (!direct && !dlnaTarget && !quickStereo && !noCopy && indexable && burn == null && media.canCopyVideo(info, settings)) {
      send('status', { state: 'LOADING', title: q.name, file: q.file, message: tr("Pregătesc fișierul…") });
      try {
        const indexing = media.keyframeIndex(q.file, path.join(app.getPath('userData'), 'keyframes'));
        const kf = await Promise.race([indexing, new Promise((r) => setTimeout(() => r(LATE), 4000))]);
        attempt.signal.throwIfAborted();
        if (kf === LATE) {
          log(tr("indexez cadrele filmului în fundal; până atunci îl convertesc, ca să pornească acum"));
          indexing.then(() => log(tr("cadrele filmului sunt indexate: data viitoare pornește fără conversie")), () => {});
        } else if (media.CopyHlsSession.usable(kf, info)) keyframes = kf;
        else log(tr("cadrele cheie sunt prea rare pentru copiere; transcodez"));
      } catch (e) { attempt.signal.throwIfAborted(); log(tr("indexarea cadrelor cheie a eșuat: ") + e.message); }
    }
    const mode = nativeTarget ? 'native' : surround ? 'surround' : direct ? 'direct' : dlnaTarget ? 'ts' : keyframes ? 'copy' : 'hls';

    attempt.signal.throwIfAborted();
    // Fluxul vechi rămâne disponibil până când televizorul confirmă noua încărcare.
    const item = { file: playFile, contentType: media.contentTypeFor(playFile), subs: new Map() };
    token = server.register(item);
    if (dlnaTarget) item.dlna = true;
    if (mode === 'ts') {
      item.ts = new media.TsStream({
        burnText: dlnaBurn ? { file: path.join(TMP, token + '-sub.srt'), scale: store.settings.subSize || 1,
          position: store.settings.subPosition || 0, background: !!store.settings.subBackground, yellow: store.settings.subColor === 'yellow' } : null,
        info, audioIndex, burnSubtitle: burn, maxHeight: settings.maxHeight, encoder: await media.detectEncoder(),
        copyVideo: !quickStereo && media.canCopyVideo(info, settings), log, audioDelay: audioDelayFor(deviceId) / 1000,
        hwdec: store.settings.hwDecode === false ? null : undefined,
      });
    } else if (mode === 'copy') {
      item.hls = new media.CopyHlsSession({ info, audioIndex, keyframes, dir: path.join(TMP, token), log, audioDelay: audioDelayFor(deviceId) / 1000 });
    } else if (mode === 'hls') {
      const encoder = await media.detectEncoder();
      item.hls = new media.HlsSession({
        info, audioIndex, burnSubtitle: burn, maxHeight: settings.maxHeight, encoder,
        dir: path.join(TMP, token), log, audioDelay: audioDelayFor(deviceId) / 1000,
        hwdec: store.settings.hwDecode === false ? null : undefined,
      });
    }

    const relaunchError = await relaunch;
    if (relaunchError) throw relaunchError;
    const session = await ensureSession(deviceId);
    attempt.signal.throwIfAborted();
    const device = getDevice(deviceId) || session.device;

    // Pregătim înainte de LOAD pista selectată. Celelalte se convertesc la cerere.
    const tracks = [];
    let trackId = 1;
    const subtitleCache = path.join(app.getPath('userData'), 'text-subtitles');
    for (const c of choices.filter((x) => x.cast)) {
      const id = trackId++;
      c.trackId = id;
      const subPositionInFile = device.trullyTv || device.native ? 0 : (store.settings.subPosition || 0);
      const prepareTrack = async () => {
        if (c.kind === 'ocr') {
          return fs.promises.readFile(ocrCachePath(q.file, c.index), 'utf8');
        }
        // doar pentru teste, în versiunea de dezvoltare: simulează un disc lent (TRULLY_TEST_SLOW_SUBS=milisecunde)
        if (!app.isPackaged && process.env.TRULLY_TEST_SLOW_SUBS) await new Promise((r) => setTimeout(r, +process.env.TRULLY_TEST_SLOW_SUBS));
        try {
          return await media.cachedSubtitleVtt(q.file, c, subtitleCache);
        } catch (e) {
          // torrent terminat între timp, dar citit încă de la adresa veche: mai încercăm o dată de pe disc
          if (!q.torrent || !media.isStreaming(q.file) || !torrentComplete(q)) throw e;
          media.setInput(q.file, null);
          return media.cachedSubtitleVtt(q.file, c, subtitleCache);
        }
      };
      let prepared;
      item.subs.set(id, () => {
        prepared ??= prepareTrack().then((vtt) => media.shiftVtt(vtt, offset)).catch((e) => {
          prepared = null;
          if (cur.token === token) {
            send('toast', q.torrent && media.isStreaming(q.file)
              ? tr("Subtitrarea din film apare după ce se termină descărcarea. Între timp poți căuta una online.")
              : tr("Nu am putut pregăti subtitrarea „{}”.", c.label));
          }
          throw e;
        });
        // aplicația de pe televizor și mpv mută singure subtitrarea; restul o primesc în fișier
        // fereastra Trully respectă „line:”; Chromecast-ul (playerul Android al televizorului) nu, deci rânduri goale
        if (!subPositionInFile) return prepared;
        return prepared.then((vtt) => (device.local ? media.positionVtt(vtt, subPositionInFile) : media.padVtt(vtt, subPositionInFile)));
      });
      tracks.push({
        trackId: id, type: 'TEXT', subtype: 'SUBTITLES', name: c.label,
        trackContentId: server.urlFor(device.address, token, `sub/${id}.vtt`, device.localAddress), trackContentType: 'text/vtt',
        language: castSubtitleLanguage(c.kind === 'external' ? null : info.subtitles[c.index]?.language),
      });
    }

    let initialTrack = chosen.trackId;
    let lateTrack = null; // subtitrarea încă se pregătește: o pornim când e gata, cu filmul deja pornit
    if (initialTrack) {
      send('status', { state: 'LOADING', title: q.name, file: q.file, message: tr("Pregătesc subtitrarea…") });
      let cancellation;
      try {
        const interrupted = new Promise((_, reject) => {
          cancellation = addAbortListener(attempt.signal, () => reject(attempt.signal.reason));
        });
        const ready = item.subs.get(initialTrack)();
        const waitFor = item.ts && item.ts.burnText ? ready : Promise.race([ready, new Promise((r) => setTimeout(() => r(LATE), 2500))]);
        if (await Promise.race([waitFor, interrupted]) === LATE) {
          lateTrack = initialTrack;
          initialTrack = null;
          log(tr("subtitrarea „{}” se pregătește; pornesc filmul și o adaug când e gata", chosen.label));
          ready.catch(() => {});
        }
      } catch (e) {
        attempt.signal.throwIfAborted();
        log(tr("Nu am putut pregăti subtitrarea „{}”.", chosen.label) + ' ' + e.message);
        send('toast', tr("Nu am putut pregăti subtitrarea „{}”.", chosen.label));
        initialTrack = null;
      } finally {
        cancellation?.[Symbol.dispose]();
      }
      attempt.signal.throwIfAborted();
      if (initialTrack && item.ts && item.ts.burnText) {
        try {
          const vtt = await media.cachedSubtitleVtt(q.file, chosen, path.join(app.getPath('userData'), 'text-subtitles'))
            .catch(() => (chosen.kind === 'ocr' ? fs.promises.readFile(ocrCachePath(q.file, chosen.index), 'utf8') : Promise.reject(new Error('vtt'))));
          await fs.promises.mkdir(TMP, { recursive: true });
          await fs.promises.writeFile(item.ts.burnText.file, media.vttToSrt(media.shiftVtt(vtt, offset)), 'utf8');
        } catch (e) {
          log(tr("Nu am putut pregăti subtitrarea „{}”.", chosen.label) + ' ' + e.message);
          item.ts.burnText = null;
          item.ts.copyVideo = !quickStereo && media.canCopyVideo(info, settings);
        }
      }
    }

    const mediaInfo = {
      contentId: server.urlFor(device.address, token, direct ? 'file' : mode === 'ts' ? 'stream.ts' : 'index.m3u8', device.localAddress),
      contentType: direct ? item.contentType : mode === 'ts' ? 'video/mp2t' : 'application/x-mpegurl',
      streamType: 'BUFFERED',
      duration: info.duration || undefined,
      metadata: { type: 0, metadataType: 0, title: path.basename(q.file, path.extname(q.file)), subtitle: 'Trully' },
      tracks,
      textTrackStyle: textTrackStyle(),
    };
    if (!direct && mode !== 'ts') { mediaInfo.hlsSegmentFormat = 'ts'; mediaInfo.hlsVideoSegmentFormat = 'mpeg2_ts'; }
    if (dlnaTarget) mediaInfo.dlna = { live: mode === 'ts' };
    if (tvApp) {
      // copia cu sunet Dolby are o singură pistă audio și fără subtitrări din fișier
      const prepared = playFile !== q.file || mode === 'hls' || mode === 'copy';
      mediaInfo.tvApp = {
        audioIndex: prepared ? 0 : audioIndex,
        embeddedSubtitle: !prepared && chosen.kind === 'image' ? chosen.index : null,
        ...tvHeading(q.file),
      };
    }
    if (nativeTarget) {
      // fișierul de pe disc; un torrent încă în descărcare se citește prin serverul Trully
      mediaInfo.native = {
        file: streaming ? null : playFile, aid: audioIndex + 1,
        sid: chosen.kind === 'image' ? chosen.index + 1 : null, audioDelay: audioDelayFor(deviceId) / 1000,
      };
    }

    if (startAt == null) {
      const saved = store.getPosition(q.file);
      startAt = saved ? saved.pos : 0;
    }

    const nativeAudio = info.audio[audioIndex];
    const passthrough = nativeAudio && /^(truehd|eac3|ac3|dts)$/i.test(nativeAudio.codec || '');
    const audioLabel = nativeTarget ? (passthrough ? tr("{} neschimbat spre receiver", nativeAudioName(nativeAudio)) : tr("{} decodat de calculator", nativeAudioName(nativeAudio)))
      : surround ? ({ ac3: 'Dolby Digital', eac3: 'Dolby Digital Plus' }[surround.target] || surround.target) : null;
    const label = {
      surround: tr("{} spre soundbar{}", audioLabel, surround && surround.kind === 'prepare' ? tr(" (sunet convertit)") : ''),
      direct: tr("redare directă"), copy: tr("video copiat, sunet convertit"), hls: tr("transcodare"), native: audioLabel,
      ts: item.ts && item.ts.copyVideo ? tr("DLNA: video copiat, sunet convertit") : tr("DLNA: transcodare"),
    }[mode];
    log(`${label}: ${q.name}${startAt ? tr(" de la {}s", Math.round(startAt)) : ''}`);

    let loaded;
    try {
      loaded = await session.load(mediaInfo, {
        autoplay, currentTime: startAt,
        activeTrackIds: initialTrack && !(item.ts && item.ts.burnText) ? [initialTrack] : [],
      });
      if (loaded?.playerState === 'IDLE' && loaded.idleReason === 'ERROR') {
        throw new Error(tr("Televizorul nu a acceptat fluxul."));
      }
    } catch (e) {
      if (!attempt.signal.aborted && noAnswer(getDevice(deviceId), e)) throw noAnswerError(getDevice(deviceId));
      // Televizorul n-a acceptat fișierul direct (ex. un Chromecast fără MKV): trecem pe conversie.
      if (!attempt.signal.aborted && (mode === 'direct' || mode === 'surround') && !noDirect) {
        log(tr("televizorul a refuzat redarea directă ({}); trec pe conversie", e.message));
        retryStereo = { index, deviceId, audioIndex, subtitle: chosen.id, startAt, extraSubs, noDirect: true,
          quickStereo: !!preparedDolby, autoplay };
      } else if (!attempt.signal.aborted && mode === 'copy' && !noCopy) {
        // imaginea copiată n-a mers (ex. un HEVC pe care televizorul nu-l știe): o dată cu conversie completă
        log(tr("televizorul a refuzat imaginea copiată ({}); trec pe conversie completă", e.message));
        retryStereo = { index, deviceId, audioIndex, subtitle: chosen.id, startAt, extraSubs, noDirect: true, noCopy: true, autoplay };
      } else throw e;
    }
    if (!retryStereo) {
      attempt.signal.throwIfAborted();
      const previousToken = cur.token;
      Object.assign(cur, {
        token, item, info, index, audioIndex, subtitle: chosen.trackId && !initialTrack ? 'none' : chosen.id, mode, choices, audioLabel, subtitlePicked: false,
        extraSubs, subOffset: offset, subPositionLoaded: store.settings.subPosition || 0, lastPos: startAt || 0,
      });
      if (previousToken) discardStream(previousToken);
      if (!wakeLock) wakeLock = powerSaveBlocker.start('prevent-app-suspension');
      startPolling();
      onStatus(loaded || { playerState: 'BUFFERING', currentTime: startAt });
      send('queue', queueView());
      send('nowPlaying', nowPlaying());
      syncMirrors();
      if (backgroundDolby) {
        upgradeToDolbyWhenReady(backgroundDolby, token);
        backgroundDolby = null;
      }
      queueIntro(q.file);
      if (queue[index + 1]) queueIntro(queue[index + 1].file);
      // genericul se caută după primul minut de redare: la pornire, discul și procesorul sunt ale filmului
      // (iar când mai rămân sub 10 minute, checkNextPrompt îl cere oricum)
      setTimeout(() => { if (cur.info && cur.info.file === q.file) queueCredits(q.file); }, 60000);
      setNextPrompt(null);
      tvPromptSent = '';
      if (autoPicked && !preparedDolby && !media.isStreaming(q.file)) {
        autoSubtitle(q.file, info, choices, token).catch((e) => log(tr("subtitrare automată: ") + e.message));
      }
      if (lateTrack) {
        const started = Date.now();
        item.subs.get(lateTrack)().then(async () => {
          // tot același film, iar subtitrarea n-a fost schimbată între timp
          if (cur.token !== token || cur.session !== session || cur.subtitle !== 'none' || cur.subtitlePicked) return;
          await session.setTracks([lateTrack], textTrackStyle());
          if (cur.token !== token) return;
          cur.subtitle = chosen.id;
          log(tr("subtitrarea „{}” adăugată după {} s", chosen.label, ((Date.now() - started) / 1000).toFixed(1)));
          send('nowPlaying', nowPlaying());
        }).catch((e) => log(tr("Nu am putut pregăti subtitrarea „{}”.", chosen.label) + ' ' + e.message));
      }
      if (initialTrack && !(item.ts && item.ts.burnText) && !loaded?.activeTrackIds?.includes(initialTrack)) {
        session.setTracks([initialTrack], textTrackStyle()).catch((e) => {
          if (cur.token === token) send('toast', tr("Televizorul nu a activat subtitrarea: ") + e.message);
        });
      }
      return true;
    }
  } catch (e) {
    if (attempt.signal.aborted) return false;
    lastPlayError = e;
    log(tr("eroare: ") + e.message);
    send('status', { state: 'ERROR', message: e.message });
  } finally {
    if (backgroundDolby && cur.dolbyUpgrade === backgroundDolby) cancelDolbyUpgrade();
    if (token && token !== cur.token) discardStream(token);
    cur.loading = false;
    cur.loadAbort = null;
    cur.prepareAbort = null;
  }
  if (retryStereo) {
    send('toast', tr("Televizorul nu a acceptat fișierul direct, așa că îl convertesc (sunet stereo)."));
    return play(retryStereo);
  }
  return false;
}

function surroundCacheFolder() {
  return path.join(app.getPath('userData'), 'surround-cache');
}

async function pruneSurroundCache(dir, keep) {
  const entries = await fs.promises.readdir(dir).catch((e) => {
    if (e.code === 'ENOENT') return [];
    throw e;
  });
  const copies = await Promise.all(entries.filter((name) => /^[a-f0-9]{64}\.mkv$/.test(name)).map(async (name) => {
    const file = path.join(dir, name);
    const stat = await fs.promises.lstat(file).catch(() => null);
    return stat?.isFile() ? { file, size: stat.size, lastUsed: stat.mtimeMs } : null;
  }));
  let count = 0;
  let size = 0;
  for (const copy of copies.filter(Boolean).sort((a, b) => b.lastUsed - a.lastUsed)) {
    count++;
    size += copy.size;
    if ((count > 2 || size > 24 * 1024 ** 3) && !keep.includes(copy.file)) {
      await fs.promises.rm(copy.file, { force: true });
    }
  }
}

function cancelDolbyUpgrade() {
  const job = cur.dolbyUpgrade;
  if (!job) return;
  cur.dolbyUpgrade = null;
  job.controller.abort();
  send('dolbyProgress', null);
}

async function prepareDolbyForPlayback(q, info, audioIndex, burn, plan, settings, attempt) {
  const job = { controller: new AbortController(), plan, message: null };
  const cancellation = addAbortListener(attempt.signal, () => job.controller.abort());
  let resolveStereo;
  let stereoRequested = false;
  const stereo = new Promise((resolve) => { resolveStereo = resolve; });
  const startStereo = () => {
    if (stereoRequested || job.controller.signal.aborted) return;
    stereoRequested = true;
    cur.stereoRequest = null;
    resolveStereo({ background: job });
  };
  cur.prepareAbort = attempt;
  const onProgress = (message, percent) => {
    job.message = message;
    if (job.controller.signal.aborted) return;
    if (cur.dolbyUpgrade === job) send('dolbyProgress', message);
    else if (cur.prepareAbort === attempt && !stereoRequested) {
      // din torrent, copia Dolby așteaptă tot filmul: pornim imediat în stereo
      if (percent >= DOLBY_STEREO_START_PERCENT || media.isStreaming(q.file)) startStereo();
      else {
        cur.stereoRequest = startStereo;
        send('status', { state: 'LOADING', title: q.name, file: q.file, message, canStartStereo: true });
      }
    }
  };
  job.result = prepareSurroundFile(q, info, audioIndex, burn, plan, settings, job.controller.signal, onProgress)
    .then((file) => ({ file }), (error) => ({ error }));
  try {
    const result = await Promise.race([job.result, stereo]);
    if (result.error) throw result.error;
    if (result.background) {
      attempt.signal.throwIfAborted();
      cur.dolbyUpgrade = job;
      send('dolbyProgress', job.message);
    }
    return result;
  } finally {
    cancellation[Symbol.dispose]();
    cur.prepareAbort = null;
    cur.stereoRequest = null;
  }
}

function upgradeToDolbyWhenReady(job, token) {
  job.result.then(({ file, error }) => {
    if (cur.dolbyUpgrade !== job || cur.token !== token) return;
    cancelDolbyUpgrade();
    if (error) {
      log(tr("eroare: ") + error.message);
      send('toast', tr("Nu am putut pregăti sunetul Dolby. Redarea continuă în stereo."));
      return;
    }
    return play({
      index: cur.index, deviceId: cur.deviceId, audioIndex: cur.audioIndex, subtitle: cur.subtitle,
      startAt: currentPosition(), autoplay: cur.status?.playerState !== 'PAUSED',
      preparedDolby: { file, plan: job.plan },
    });
  }).catch((e) => log(tr("eroare: ") + e.message));
}

async function prepareSurroundFile(q, info, audioIndex, burn, plan, settings, signal, report) {
  signal.throwIfAborted();
  // un torrent în descărcare se schimbă pe disc: îl identificăm după torrent, nu după dată
  const source = q.torrent ? { size: q.torrent.length, mtimeMs: q.torrent.infoHash, ctimeMs: q.torrent.index }
    : await fs.promises.stat(q.file);
  const key = JSON.stringify([1, q.file, source.size, source.mtimeMs, source.ctimeMs,
    audioIndex, plan.target, burn, plan.videoCopy, plan.videoCopy ? null : settings.maxHeight]);
  const dir = surroundCacheFolder();
  const out = path.join(dir, require('crypto').createHash('sha256').update(key).digest('hex') + '.mkv');
  await fs.promises.mkdir(dir, { recursive: true });
  try {
    const now = new Date();
    await fs.promises.utimes(out, now, now);
    return out;
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const what = plan.target === 'eac3' ? 'Dolby Digital Plus' : 'Dolby Digital';
  log(tr("pregătesc sunet {} pentru {}{}", what, q.name, plan.videoCopy ? '' : tr(" (și convertesc imaginea)")));
  report(tr("Pregătesc sunetul {}… {}%", what, 0), 0);
  let last = -1;
  const t0 = Date.now();
  try {
    await media.prepareSurround({
      info, audioIndex, target: plan.target, videoCopy: plan.videoCopy, encoder: await media.detectEncoder(),
      burnSubtitle: burn, maxHeight: settings.maxHeight, out, signal,
      onProgress: (p) => {
        const pct = Math.floor(p * 100);
        if (pct === last) return;
        last = pct;
        const elapsed = (Date.now() - t0) / 1000;
        const eta = p > 0.03 ? Math.round(elapsed / p - elapsed) : null;
        report(tr("Pregătesc sunetul {}… {}%", what, pct) + (eta != null ? tr(" (încă ~{})", eta < 60 ? eta + ' s' : Math.round(eta / 60) + ' min') : ''), pct);
      },
    });
  } finally {
    await fs.promises.rm(out + '.tmp', { force: true }).catch(() => {});
  }
  log(tr("sunet {} gata în {} s", what, Math.round((Date.now() - t0) / 1000)));
  await pruneSurroundCache(dir, [out, cur.item?.file]).catch((e) => log(e.message));
  return out;
}

function nowPlaying() {
  if (!cur.info) return null;
  const e = library.entry(cur.info.file);
  const nextQ = queue[cur.index + 1];
  const device = cur.deviceId && getDevice(cur.deviceId);
  return {
    file: cur.info.file, entry: e, next: nextQ ? library.entry(nextQ.file) : null,
    remainingInQueue: queue.slice(cur.index + 1).map((q) => library.duration(q.file) || 0).reduce((a, b) => a + b, 0),
    device: device ? device.name : null, deviceId: cur.deviceId,
    viaCast: deviceList().some((d) => d.castId === cur.deviceId),
    index: cur.index, name: cur.info.name, duration: cur.info.duration, mode: cur.mode, audioLabel: cur.audioLabel,
    tsCopy: cur.mode === 'ts' && !!(cur.item && cur.item.ts && cur.item.ts.copyVideo),
    audio: cur.info.audio, audioIndex: cur.audioIndex,
    subtitles: (cur.choices || []).map(({ id, label }) => ({ id, label })), subtitle: cur.subtitle,
    dlnaPrefs: device && device.dlna ? dlnaPrefsFor(device) : null,
    subOffset: cur.subOffset, video: cur.info.video, intro: introFor(cur.info.file), nextPrompt: nextPromptView(),
    audioDelay: audioDelayFor(cur.deviceId), sleep: sleepState(),
  };
}

async function releaseItem() {
  if (cur.token) {
    const t = cur.token;
    cur.token = null;
    await server.unregister(t);
  }
}

function discardStream(token) {
  server.unregister(token).catch((e) => log(tr("eroare: ") + e.message));
}

async function stopPlayback(disconnect) {
  clearSleep();
  stopAllMirrors().catch(() => {});
  cancelDolbyUpgrade();
  stopPolling();
  savePosition(true);
  cur.finishedFile = null;
  if (cur.session) {
    if (disconnect) await cur.session.stop();
    else { try { await cur.session.pause(); } catch (_) {} await cur.session.stop(); }
    cur.session = null;
  }
  await releaseItem();
  cur.item = null;
  cur.info = null;
  cur.index = -1;
  if (wakeLock != null) { powerSaveBlocker.stop(wakeLock); wakeLock = null; }
  send('status', { state: 'IDLE' });
  send('queue', queueView());
  send('nowPlaying', null);
  await pruneSurroundCache(surroundCacheFolder(), []).catch((e) => log(e.message));
}

const LATE = Symbol('late');
let lastSentStatus = null;
function onStatus(st) {
  if (!st) return;
  cur.status = st;
  cur.statusAt = Date.now();
  if (st.currentTime > 0) cur.lastPos = st.currentTime;
  const out = {
    state: st.playerState, position: st.currentTime || 0,
    duration: (st.media && st.media.duration) || (cur.info && cur.info.duration) || 0,
    volume: st.volume, idleReason: st.idleReason,
  };
  // aceeași stare și aproape aceeași poziție, trimisă de curând: n-o mai trimitem încă o dată
  const prev = lastSentStatus;
  const same = prev && prev.state === out.state && prev.idleReason === out.idleReason && prev.duration === out.duration
    && Math.abs(prev.position - out.position) < 0.75 && Date.now() - prev.at < 900;
  if (!same) { send('status', out); lastSentStatus = { ...out, at: Date.now() }; }
  savePosition(false);
  if (st.playerState === 'PLAYING') {
    if (!cur.startLogged && cur.loadStartedAt) {
      cur.startLogged = true;
      log(tr("redarea a pornit după {} s", ((Date.now() - cur.loadStartedAt) / 1000).toFixed(1)));
    }
    prefetchNextEpisode(st);
    prewarmNextSubtitle(st);
    prewarmNextTorrent();
  }
  if (st.playerState === 'IDLE' && st.idleReason === 'FINISHED' && !cur.loading) {
    if (cur.info) store.setPosition(cur.info.file, cur.info.duration, cur.info.duration);
    const next = cur.index + 1;
    if (sleepTimer && sleepTimer.mode === 'episode') {
      sleepTimer = null;
      const deviceId = cur.deviceId;
      send('toast', tr("Episodul s-a terminat; temporizatorul a oprit redarea. Noapte bună!"));
      stopPlayback(false)
        .then(() => (store.settings.sleepTvOff ? tvStandby(deviceId) : null))
        .catch((e) => log(e.message));
    } else if (next < queue.length) play({ index: next, deviceId: cur.deviceId, startAt: 0 });
    else stopPlayback(false);
  } else if (st.playerState === 'IDLE' && st.idleReason === 'ERROR' && cur.mode === 'copy' && !cur.loading && !cur.copyRetried && cur.info) {
    // imaginea copiată s-a oprit în timpul filmului (ex. un segment din torrent n-a sosit la timp):
    // o dată, de unde rămăsese, cu conversie completă
    const at = (store.getPosition(cur.info.file) || {}).pos || 0;
    log(tr("redarea cu imaginea copiată s-a oprit; reiau de la {} s cu conversie completă", Math.round(at)));
    send('toast', tr("Am avut o problemă cu fluxul; reiau filmul cu conversie."));
    const retry = { index: cur.index, deviceId: cur.deviceId, audioIndex: cur.audioIndex, startAt: at, noDirect: true, noCopy: true };
    cur.copyRetried = true;
    play(retry).catch((e) => { log(e.message); send('status', { state: 'ERROR', message: e.message }); });
  } else if (st.playerState === 'IDLE' && st.idleReason === 'ERROR') {
    // „Transcodează mereu” ajută doar dacă filmul n-a pornit deloc
    send('status', { state: 'ERROR', message: cur.startLogged ? tr("Redarea s-a oprit pe televizor. Apasă Play ca să o reiei.")
      : tr("Televizorul nu a putut reda fișierul. Încearcă „Transcodează mereu” din setări.") });
  }
  if (st.request) tvButtonRequest(st.request);
  checkNextPrompt(st);
  pushTvPrompt();
}

function savePosition(force) {
  const st = cur.status;
  if (!cur.info || !st || !st.currentTime) return;
  // marcat văzut (trecut la următorul din generic): poziția de acum nu-l mai face „început”
  if (cur.finishedFile === cur.info.file) return;
  // pauza e un moment bun de salvat: cine pune pauză poate închide calculatorul
  const paused = st.playerState === 'PAUSED' && cur.lastSavedState !== 'PAUSED';
  cur.lastSavedState = st.playerState;
  if (!force && !paused && Date.now() - cur.lastSave < 15000) return;
  cur.lastSave = Date.now();
  store.setPosition(cur.info.file, st.currentTime, cur.info.duration);
  if (force || paused || Date.now() - (cur.lastLibrarySend || 0) > 60000) { cur.lastLibrarySend = Date.now(); sendLibrary(); }
}

function startPolling() {
  stopPolling();
  const session = cur.session;
  let checkingVolume = false;
  let lastVolume = '';
  const sendVolume = (v) => { const k = JSON.stringify(v); if (k !== lastVolume) { lastVolume = k; send('volume', v); } };
  const pollVolume = async () => {
    if (checkingVolume || cur.session !== session || session.closed) return;
    checkingVolume = true;
    try {
      const volume = await session.getVolume();
      if (volume && cur.session === session) sendVolume(volume);
    } catch (_) { /* tranzitoriu */ }
    finally { checkingVolume = false; }
  };
  pollVolume();
  cur.poll = setInterval(async () => {
    pollVolume();
    if (cur.session !== session || session.closed || cur.loading) return;
    try {
      const st = await session.status();
      if (st && cur.session === session) onStatus(st);
    } catch (_) { /* tranzitoriu */ }
  }, 1000);
}

function stopPolling() { clearInterval(cur.poll); cur.poll = null; }

function currentPosition() { return (cur.status && cur.status.currentTime) || 0; }

// ---------- IPC ----------

ipcMain.handle('init', async () => ({
  devices: deviceList(), settings: publicSettings(store.settings), queue: queueView(), nowPlaying: nowPlaying(),
  version: app.getVersion(), encoder: detectedEncoder, library: libraryView(), dolbyProgress: cur.dolbyUpgrade?.message,
  remotePaired: remotePairedList(), mirrors: mirrorView(),
  status: cur.status ? { state: cur.status.playerState, position: cur.status.currentTime } : null,
}));

// ---------- Biblioteca: IPC ----------

ipcMain.handle('library:get', () => libraryView());
ipcMain.handle('library:add', (_e, paths) => addToLibrary(paths || []));
ipcMain.handle('library:pick', async (_e, { folder } = {}) => {
  const r = await dialog.showOpenDialog(win, {
    title: folder ? tr("Alege folderul cu filme sau seriale") : tr("Alege fișiere video"),
    properties: folder ? ['openDirectory', 'multiSelections'] : ['openFile', 'multiSelections'],
    filters: folder ? undefined : [{ name: 'Video', extensions: media.VIDEO_EXT.map((e) => e.slice(1)) }],
  });
  return r.canceled ? 0 : addToLibrary(r.filePaths);
});
ipcMain.handle('library:hide', (_e, files) => { library.hide(files || []); sendLibrary(true); });
ipcMain.handle('library:removeRoot', (_e, p) => { library.removeRoot(p); sendLibrary(true); });
ipcMain.handle('library:rescan', async () => { await library.scanAsync(); await Promise.all([refreshNetwork(), refreshRemote()]); fillDurations(); sendLibrary(true); enrichLibrary(); return libraryView(); });
ipcMain.handle('library:watched', (_e, { files, watched }) => {
  for (const f of files || []) { library.markWatched(f, watched); if (watched) store.clearPosition(f); }
  sendLibrary(true);
});
ipcMain.handle('library:reveal', (_e, file) => shell.showItemInFolder(file));
ipcMain.handle('play:file', (_e, opts) => playFile(opts));
ipcMain.handle('tv:caps', () => {
  const d = getDevice(store.settings.lastDevice) || discovery.list()[0];
  return d ? { name: d.name, ...deviceSettings(d.id) } : null;
});

// Ce sunet și ce subtitrare va avea un fișier, spus pe înțeles (pentru cartonul de pe Acasă).
const LANG_RO = { ro: 'română', en: 'engleză', fr: 'franceză', de: 'germană', es: 'spaniolă', it: 'italiană', hu: 'maghiară' };
function castSubtitleLanguage(language) {
  const code = (language || 'und').toLowerCase();
  return ({ jpn: 'ja', rum: 'ro', ron: 'ro', eng: 'en', fre: 'fr', fra: 'fr', ger: 'de', deu: 'de', spa: 'es', ita: 'it', hun: 'hu' })[code] || code;
}
// Pista audio cu care pornește filmul: limba aleasă în Setări (nu comentariul regizorului), altfel cea implicită.
function preferredAudioIndex(info) {
  const byDefault = info.audio.find((a) => a.default);
  const want = store.settings.audioLang;
  if (want) {
    const same = info.audio.filter((a) => castSubtitleLanguage(a.language) === want && !/comment|comentar/i.test(a.title || ''));
    const hit = same.find((a) => a.default) || same[0];
    if (hit) return hit.index;
  }
  return byDefault ? byDefault.index : 0;
}
const CODEC = { ac3: 'Dolby Digital', eac3: 'Dolby Digital Plus', dts: 'DTS', truehd: 'Dolby TrueHD', aac: 'AAC', flac: 'FLAC', opus: 'Opus', mp3: 'MP3' };
ipcMain.handle('media:summary', async (_e, file) => {
  let info;
  try { info = await getInfo(file); } catch (_) { return null; }
  const out = [];
  const opts = deviceSettings(store.settings.lastDevice);
  // imaginea: rezoluție și HDR, și dacă HDR-ul ajunge pe televizor
  const v = info.video;
  if (v) {
    const res = v.height >= 1700 ? '4K' : v.height >= 1000 ? '1080p' : v.height >= 700 ? '720p' : `${v.height}p`;
    if (v.hdr) out.push({ icon: 'hdr', text: media.videoPassable(v, opts) ? `${res} ${v.hdr}` : `${res} ${v.hdr} → SDR` });
    else if (v.height >= 1700) out.push({ icon: 'hdr', text: res });
  }
  const aud = info.audio[preferredAudioIndex(info)] || info.audio[0];
  if (aud) {
    // pe aplicația Trully de pe televizor decide ce știe ea să redea, nu alegerea din Setări → Sunet
    const target = getDevice(store.settings.lastDevice);
    const tvApp = !!(target && target.trullyTv && tvAppToken(target));
    const caps = tvApp ? await tvAppCaps(target) : null;
    const ch = aud.channels >= 8 ? '7.1' : aud.channels >= 6 ? '5.1' : aud.channels === 1 ? 'mono' : 'stereo';
    const plan = tvApp ? tvAppAudioPlan(info, aud.index, caps) : media.surroundPlan(info, aud.index, null, opts);
    const name = CODEC[aud.codec] || aud.codec.toUpperCase();
    let text;
    if (opts.native) text = /^(truehd|eac3|ac3|dts)$/i.test(aud.codec || '')
      ? tr("{} neschimbat spre receiver", `${nativeAudioName(aud)} ${ch}`) : tr("{} decodat de calculator", `${name} ${ch}`);
    else if (tvApp && !plan) text = caps ? tr("{} {}, redat de televizor", name, ch) : tr("Sunet {}", ch);
    else if (plan && plan.kind === 'direct') text = tr("{} {} spre soundbar", name, ch);
    else if (plan) text = `${name} ${ch} → ${plan.target === 'eac3' ? 'Dolby Digital Plus' : 'Dolby Digital'}`;
    else text = aud.channels > 2 ? tr("{} {}, redat stereo", name, ch) : tr("Sunet {}", ch);
    out.push({ icon: 'sound', text });
  }
  const localizedLanguage = (s) => tr(LANG_RO[castSubtitleLanguage(s.language)] || '');
  const ext = info.external.map(localizedLanguage);
  const emb = info.subtitles.filter((s) => s.text || s.image).map(localizedLanguage);
  const langs = [...new Set([...ext, ...emb].filter(Boolean))];
  out.push({ icon: 'cc', text: langs.length ? tr("Subtitrare {}", langs.slice(0, 2).join(', ')) : ext.length || emb.length ? tr("Are subtitrare") : tr("Fără subtitrare") });
  return out;
});

// Cadre din fișiere (pentru Acasă și bibliotecă), păstrate pe disc.
const frameJobs = new Map();
// ffprobe pentru plăcile bibliotecii: cel mult 2 odată (o grilă nouă cerea câte unul pentru fiecare placă,
// toate deodată). Redarea nu trece prin limitatorul ăsta.
const frameProbeLimit = media.limiter(2);
ipcMain.handle('frame', async (_e, { file, t, width = 480 }) => {
  const crypto = require('crypto');
  // fără I/O sincron pe procesul principal (un HDD adormit bloca interfața și serverul pentru televizor)
  const st = await fs.promises.stat(file).catch(() => null);
  if (!st) return null;
  const at = Math.max(0, Math.round(t != null ? t : Math.min(600, (library.duration(file) || 600) * 0.12)));
  const key = crypto.createHash('sha1').update(`${file}|${st.size}|${at}|${width}`).digest('hex');
  const out = path.join(app.getPath('userData'), 'frames', key + '.jpg');
  if (!(await fs.promises.access(out).then(() => true, () => false))) {
    if (!frameJobs.has(out)) {
      // dacă poziția cerută e după sfârșitul fișierului (durată estimată greșit), luăm un cadru din interior
      const grab = async () => {
        const inf = await frameProbeLimit(() => getInfo(file)).catch(() => null);
        const hdr = !!(inf && inf.video && inf.video.hdr);
        return media.thumbnail(file, at, width, hdr).catch(() =>
          media.thumbnail(file, Math.min(at, ((inf && inf.duration) || 0) * 0.4), width, hdr));
      };
      frameJobs.set(out, grab().then(async (jpg) => {
        await fs.promises.mkdir(path.dirname(out), { recursive: true });
        await fs.promises.writeFile(out, jpg);
      }).finally(() => frameJobs.delete(out)));
    }
    try { await frameJobs.get(out); } catch (_) { return null; }
  }
  return `trully-img://frames/${key}.jpg`;
});

// lista deschisă de utilizator: căutare și verificare imediată; schimbările ajung prin evenimentul „devices”
ipcMain.handle('devices:refresh', () => { discovery.refresh(true); return deviceList(); });
// rapoartele playerului din fereastră („Acest calculator”)
ipcMain.handle('local:report', (_e, st) => { if (cur.session instanceof LocalSession) cur.session.report(st); });
// Dispozitivele adăugate după IP, ținute minte între porniri: [{ address, kind: 'cast' | 'dlna' }]
function manualDevices() {
  if (!Array.isArray(store.data.manualDevices)) store.data.manualDevices = [];
  return store.data.manualDevices;
}
ipcMain.handle('devices:add', async (_e, ip) => {
  ip = String(ip || '').trim();
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) throw new Error(tr("Adresă IP invalidă"));
  const r = await discovery.addByAddress(ip);
  if (!r) throw new Error(tr("La {} nu răspunde nici aplicația Trully, nici un Chromecast sau televizor DLNA. Verifică adresa și că televizorul e pornit.", ip));
  store.data.manualDevices = [...manualDevices().filter((m) => m.address !== ip),
    { address: ip, kind: r.kind, ...(r.kind === 'trullytv' ? { tvId: r.tvId, name: r.name } : {}) }];
  store.save();
  log(`adăugat după IP: ${ip} (${r.kind === 'cast' ? 'Chromecast' : r.kind === 'trullytv' ? 'aplicația Trully' : 'DLNA'})`);
  send('devices', deviceList());
  return r.id;
});
// „Nu-mi apare televizorul”: caută din nou, apoi verifică rețeaua și ce răspunde în ea
ipcMain.handle('devices:diagnose', async () => {
  const { gather, analyze } = require('./netcheck');
  discovery.refresh(true);
  const facts = await gather({ devices: deviceList() }); // căutarea durează ~3 s, timp în care și lista se actualizează
  facts.devices = deviceList();
  const result = analyze(facts);
  log('diagnostic rețea: ' + result.checks.map((c) => `[${c.state}] ${c.title}`).join(' | '));
  send('devices', facts.devices);
  return result;
});
// „Uită”: un dispozitiv adăugat după IP, sau un televizor cu aplicația Trully ținut minte (rămâne asociat:
// când apare din nou în rețea, revine în listă fără cod)
ipcMain.handle('devices:forget', (_e, id) => {
  id = String(id || '');
  const d = deviceList().find((x) => x.id === id);
  if (id.startsWith('trullytv:')) {
    delete tvAppDevices()[id.slice(9)];
    const added = manualDevices().find((m) => m.kind === 'trullytv' && m.tvId === id.slice(9));
    if (added) {
      discovery.forgetManual(added.address);
      store.data.manualDevices = manualDevices().filter((m) => m !== added);
    }
  } else if (d && d.address) {
    discovery.forgetManual(d.address);
    store.data.manualDevices = manualDevices().filter((m) => m.address !== d.address);
  }
  if (store.settings.lastDevice === id) store.setSettings({ lastDevice: null });
  store.save();
  send('devices', deviceList());
  return deviceList();
});

ipcMain.handle('files:pick', async (_e, { folder } = {}) => {
  const r = await dialog.showOpenDialog(win, {
    properties: folder ? ['openDirectory', 'multiSelections'] : ['openFile', 'multiSelections'],
    filters: folder ? undefined : [{ name: 'Video', extensions: media.VIDEO_EXT.map((e) => e.slice(1)) }, { name: tr("Toate"), extensions: ['*'] }],
  });
  if (r.canceled) return 0;
  return addToQueue(r.filePaths);
});

ipcMain.handle('queue:add', (_e, paths) => addToQueue(paths || []));
ipcMain.handle('queue:remove', (_e, i) => {
  if (i === cur.index) return queueView();
  queue.splice(i, 1);
  if (i < cur.index) cur.index--;
  send('queue', queueView());
  return queueView();
});
ipcMain.handle('queue:clear', () => {
  const keep = cur.index >= 0 ? queue[cur.index] : null;
  queue.length = 0;
  if (keep) { queue.push(keep); cur.index = 0; }
  send('queue', queueView());
  return queueView();
});
ipcMain.handle('queue:resetPosition', (_e, i) => {
  if (queue[i]) store.setPosition(queue[i].file, 0, 0);
  send('queue', queueView());
});

ipcMain.handle('play', (_e, opts) => play(opts));

ipcMain.handle('control', (_e, { action, value }) => control(action, value));

// Comenzile de redare, aceleași din fereastră și de pe telefon.
async function control(action, value) {
  const s = cur.session;
  if (action === 'quickStereo' && cur.stereoRequest) {
    const startStereo = cur.stereoRequest;
    cur.stereoRequest = null;
    startStereo();
    return;
  }
  if (action === 'stop') {
    if (cur.loadAbort) cur.loadAbort.abort();
    return stopPlayback(false);
  }
  // Televizor asociat ca telecomandă: volumul merge spre soundbar, ca de pe telecomanda fizică.
  const deviceId = cur.deviceId || store.settings.lastDevice;
  if (['volumeStep', 'mute'].includes(action) && isRemotePaired(deviceId)) {
    return remoteVolume(deviceId, action === 'mute' ? 0 : Math.sign(value) * Math.min(10, Math.abs(value | 0) || 1));
  }
  // Televizorul a închis aplicația de redare (Home, asocierea telecomenzii, altă aplicație): Play pornește
  // filmul din nou pe același televizor, din locul unde rămăsese.
  const canRestart = () => cur.info && cur.index >= 0 && cur.deviceId && !cur.loading;
  const restart = () => {
    // la închidere televizorul poate raporta 0: atunci contează ultima poziție văzută
    const at = currentPosition() || cur.lastPos || 0;
    log(tr("televizorul a închis redarea; o pornesc din nou de la {}", Math.round(at) + 's'));
    // pornit prin Chromecast ca rezervă: reluarea încearcă întâi aplicația Trully a aceluiași televizor
    const owner = deviceList().find((d) => d.castId === cur.deviceId);
    return play({ index: cur.index, deviceId: owner ? owner.id : cur.deviceId, startAt: at, audioIndex: cur.audioIndex, subtitle: cur.subtitle, extraSubs: cur.extraSubs });
  };
  if (action === 'play' && (!s || s.closed) && canRestart()) return restart();
  if (!s) return;
  switch (action) {
    // fără răspuns de la player (aplicația de pe televizor a dispărut fără să anunțe): tot din nou
    case 'play': mirrorsDo((x) => x.play()); return s.play().catch((e) => { if (canRestart()) return restart(); throw e; });
    case 'pause': mirrorsDo((x) => x.pause()); return s.pause();
    case 'seek': {
      const to = Math.max(0, Math.min(value, (cur.info && cur.info.duration - 1) || value));
      mirrorsDo((x) => x.seek(to));
      return s.seek(to);
    }
    case 'skip': {
      const to = Math.max(0, currentPosition() + value);
      mirrorsDo((x) => x.seek(to));
      return s.seek(to);
    }
    case 'volume': return s.setVolume(value);
    case 'mute': return s.setMuted(!!value);
    case 'next':
      if (cur.index + 1 >= queue.length) return;
      // „următorul” apăsat din genericul de final: episodul de acum e văzut
      if (inCredits()) finishCurrent();
      return play({ index: cur.index + 1, deviceId: cur.deviceId, startAt: 0 });
    case 'prev': if (cur.index > 0) return play({ index: cur.index - 1, deviceId: cur.deviceId, startAt: 0 }); return;
  }
}

// Mută filmul pe alt dispozitiv (televizor ↔ acest calculator), din același punct.
async function moveTo(deviceId) {
  if (!cur.info || cur.deviceId === deviceId || cur.index < 0) return false;
  const at = currentPosition();
  const keep = { index: cur.index, audioIndex: cur.audioIndex, subtitle: cur.subtitle, extraSubs: cur.extraSubs };
  const old = cur.session;
  const from = cur.deviceId;
  cancelDolbyUpgrade();
  stopPolling();
  cur.session = null;
  if (old) old.stop().catch(() => {});
  log(tr("mut filmul pe {} de la {}", (getDevice(deviceId) || {}).name || deviceId, Math.round(at) + 's'));
  lastPlayError = null;
  const moved = await play({ ...keep, deviceId, startAt: at });
  if (moved || !lastPlayError || !getDevice(from)) return moved;
  const name = (id) => (getDevice(id) || {}).name || id;
  log(tr("mutarea pe {} n-a mers; revin pe {}", name(deviceId), name(from)));
  send('toast', tr("Nu pot reda pe {}. Revin pe {}.", name(deviceId), name(from)));
  return play({ ...keep, deviceId: from, startAt: at });
}
ipcMain.handle('play:move', (_e, deviceId) => moveTo(deviceId));

// Redare simultană: bifezi un dispozitiv în lista „Trimite pe”; dacă rulează un film, pornește pe el din același punct.
ipcMain.handle('mirror:toggle', async (_e, { deviceId, on }) => {
  const device = getDevice(deviceId);
  if (on && !mirrorSync.canMirror(device)) throw new Error(tr("Acest dispozitiv nu poate reda simultan."));
  const set = new Set(mirrorIds());
  if (on) set.add(deviceId); else set.delete(deviceId);
  store.setSettings({ mirrorDevices: [...set] });
  if (on) { if (cur.info && deviceId !== cur.deviceId) startMirror(deviceId).catch((e) => log(tr("redare simultană: ") + e.message)); }
  else await stopMirror(deviceId);
  sendMirrors();
  return { mirrorDevices: [...set], mirrors: mirrorView() };
});
ipcMain.handle('mirror:sync', async () => { await mirrorTick(true); return mirrorView(); });
// Corecția fină: cât întârzie imaginea televizorului față de ce raportează el (procesarea imaginii).
ipcMain.handle('mirror:offset', (_e, { deviceId, step }) => {
  if (!mirrorIds().includes(deviceId)) return mirrorView();
  const next = Math.max(-2, Math.min(2, (mirrorTune(deviceId).offset || 0) + (step > 0 ? 0.1 : -0.1)));
  saveMirrorTune(deviceId, { offset: Math.round(next * 10) / 10 });
  sendMirrors();
  return mirrorView();
});

// ---------- Torrente: redare cât se descarcă ----------
// Fișierul se salvează în Video\Trully Torrents. Cât nu e complet, FFmpeg și televizorul îl citesc
// prin serverul local; când e gata, intră în bibliotecă ca orice film.

let torrents = null;
const torrentFiles = new Map(); // cale fișier -> { infoHash, index, name, length }
let torrentTimer = null;

const defaultTorrentDir = () => path.join(app.getPath('videos'), 'Trully Torrents');
function torrentDir() {
  if (process.env.TRULLY_TORRENTS && !app.isPackaged) return process.env.TRULLY_TORRENTS; // doar pentru teste
  return store.settings.torrentDir || defaultTorrentDir();
}
// Folderul descărcărilor: unde e, deschiderea lui, alegerea altuia.
function torrentFolderInfo() { return { path: torrentDir(), custom: !!store.settings.torrentDir }; }
async function setTorrentDir(dir) {
  store.setSettings({ torrentDir: dir || '' });
  // motorul pornit ține folderul vechi: îl repornim dacă nu descarcă nimic acum
  if (torrents && !torrents.selected.size && !torrents.downloads.size) {
    const old = torrents;
    torrents = null;
    await old.destroy().catch(() => {});
  } else if (torrents) {
    send('toast', tr("Folderul nou se folosește după ce se termină descărcările de acum (sau după repornirea Trully)."));
  }
  sendTorrents();
  return torrentFolderInfo();
}
ipcMain.handle('torrent:folder', () => torrentFolderInfo());
ipcMain.handle('torrent:folderOpen', async () => {
  fs.mkdirSync(torrentDir(), { recursive: true });
  return shell.openPath(torrentDir());
});
ipcMain.handle('torrent:folderPick', async () => {
  const r = await dialog.showOpenDialog(win, { title: tr("Alege folderul pentru descărcări"), defaultPath: torrentDir(), properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? torrentFolderInfo() : setTorrentDir(r.filePaths[0]);
});
ipcMain.handle('torrent:folderReset', () => setTorrentDir(''));

// Șterge filmele descărcate din torrentele din listă (doar fișierele lor, nimic altceva din folder).
// Torrentele rămân în listă și se pot descărca din nou.
// Șterge fișierele descărcate ale unui torrent: doar fișierele lui, una câte una, apoi folderele lui
// rămase goale. Nu șterge niciodată un folder întreg: în el pot fi și fișierele tale, cu același nume.
async function deleteTorrentFiles(e) {
  const dir = path.resolve(torrentDir());
  const inside = (p) => path.resolve(p).startsWith(dir + path.sep);
  const rel = Array.isArray(e.allPaths) && e.allPaths.length ? e.allPaths : (e.files || []).map((f) => f.path);
  let removed = 0;
  const folders = new Set();
  for (const r of rel) {
    const p = path.join(torrentDir(), r);
    if (!inside(p)) continue;
    try { await fs.promises.unlink(p); removed++; } catch (err) { if (err.code !== 'ENOENT') { log(err.message); continue; } }
    for (let d = path.dirname(p); inside(d); d = path.dirname(d)) folders.add(d);
  }
  // cele mai adânci întâi; rmdir merge doar pe foldere goale
  for (const d of [...folders].sort((a, b) => b.length - a.length)) { try { fs.rmdirSync(d); } catch (_) {} }
  for (const f of (e.files || []).map((x) => path.join(torrentDir(), x.path))) if (library.roots.includes(f)) library.removeRoot(f);
  return removed;
}

async function deleteTorrentDownloads() {
  const dir = path.resolve(torrentDir());
  let removed = 0;
  for (const e of savedTorrents()) {
    const n = await deleteTorrentFiles(e);
    if (n) { removed++; e.progress = {}; }
  }
  store.save();
  // folderul implicit, rămas gol, îl scoatem și pe el
  if (!store.settings.torrentDir) { try { fs.rmdirSync(dir); } catch (_) {} }
  return removed;
}
function torrentPrivacy() {
  return { encryption: store.settings.torrentEncryption, stealth: store.settings.torrentStealth };
}
function torrentEngine() {
  if (!torrents) {
    torrents = new TorrentEngine({ dir: torrentDir(), log, privacy: torrentPrivacy() });
    torrents.setLimits(store.settings.torrentDownLimit, store.settings.torrentUpLimit);
  }
  return torrents;
}

// VPN activ: un adaptor de rețea cu nume de VPN și adresă. E o verificare după nume, nu o garanție;
// ce trece efectiv prin VPN decide programul VPN-ului.
const VPN_ADAPTER = /wireguard|wintun|\bwg\d*\b|\btun\d*\b|\btap\b|tap-windows|openvpn|vpn|nordlynx|proton|mullvad|surfshark|windscribe|expressvpn|private internet|\bpia\b|cloudflare warp|ivpn|hide\.me|cyberghost|tailscale|zerotier/i;
let vpnCache = { at: 0, name: null };
async function activeVpn() {
  if (Date.now() - vpnCache.at < 8000) return vpnCache.name;
  let name = null;
  for (const [n, addrs] of Object.entries(os.networkInterfaces())) {
    if (VPN_ADAPTER.test(n) && (addrs || []).some((a) => !a.internal)) { name = n; break; }
  }
  // adaptoarele cu nume generic („Local Area Connection 2”) se recunosc după descriere
  if (!name && process.platform === 'win32') {
    const out = await new Promise((resolve) => require('child_process').execFile('getmac', ['/v', '/fo', 'csv', '/nh'],
      { windowsHide: true, timeout: 5000 }, (err, stdout) => resolve(err ? '' : stdout)));
    for (const line of out.split(/\r?\n/)) {
      const [conn, desc, , transport] = (line.match(/"([^"]*)"/g) || []).map((s) => s.slice(1, -1));
      // conectat = are o legătură TCP/IP (\Device\Tcpip_...), indiferent de limba Windows
      if (transport && transport.startsWith('\\Device\\') && (VPN_ADAPTER.test(desc || '') || VPN_ADAPTER.test(conn || ''))) { name = conn; break; }
    }
  }
  vpnCache = { at: Date.now(), name };
  return name;
}
async function requireVpn() {
  if (store.settings.torrentVpnOnly && !(await activeVpn())) {
    throw new Error(tr("Nu văd niciun VPN pornit, iar în setări ai ales torrente doar prin VPN. Pornește VPN-ul și încearcă din nou."));
  }
}
let vpnPaused = false;

function startTorrentStats() {
  if (torrentTimer) return;
  // un singur tick odată: activeVpn() (getmac pe Windows) poate dura câteva secunde, iar tick-urile
  // suprapuse rulau de două ori aceeași muncă (inclusiv finalizarea unui torrent descărcat)
  let tickBusy = false;
  torrentTimer = setInterval(async () => {
    if (tickBusy) return;
    tickBusy = true;
    try { await torrentTick(); } catch (e) { log('torrente: ' + e.message); } finally { tickBusy = false; }
  }, 1500);
}

// Progresul torrentelor se scrie pe disc la fiecare 1% față de ultima salvare (nu față de tick-ul
// anterior: o descărcare lentă crește sub 1% pe tick și n-ar mai fi salvată deloc), la final sau la scădere.
const lastSavedProgress = new Map();
function progressWorthSaving(infoHash, index, progress) {
  const key = infoHash + ':' + index;
  const last = lastSavedProgress.get(key);
  if (last != null && progress < 1 && progress >= last && progress - last < 0.01) return false;
  lastSavedProgress.set(key, progress);
  return true;
}

async function torrentTick() {
  {
    if (!torrentFiles.size && !torrentEngine().downloads.size) { clearInterval(torrentTimer); torrentTimer = null; send('torrent', null); sendTorrents(); return; }
    // „doar prin VPN”: dacă VPN-ul cade, oprim traficul torrentelor până revine
    const vpnMissing = store.settings.torrentVpnOnly && !(await activeVpn());
    if (vpnMissing !== vpnPaused) {
      vpnPaused = vpnMissing;
      await (vpnMissing ? torrentEngine().pauseAll() : torrentEngine().resumeAll()).catch((e) => log(e.message));
      send('toast', vpnMissing
        ? tr("VPN-ul s-a oprit: am pus torrentele pe pauză până pornește din nou.")
        : tr("VPN-ul e pornit din nou: torrentele continuă."));
    }
    for (const [file, t] of torrentFiles) {
      const st = await torrentEngine().stats(t.infoHash, t.index).catch(() => null);
      if (!st) { torrentFiles.delete(file); continue; }
      const saved = savedTorrents().find((x) => x.infoHash === t.infoHash);
      if (saved) {
        saved.progress = saved.progress || {};
        saved.progress[t.index] = st.progress;
        if (progressWorthSaving(t.infoHash, t.index, st.progress)) store.save();
      }
      const current = cur.info && cur.info.file === file;
      if (current) send('torrent', st);
      if (st.done && !t.completed) {
        t.completed = true;
        log(tr("torrent descărcat complet: {}", t.name));
        // de acum se citește de pe disc, ca orice fișier
        media.setInput(file, null);
        server.removeStream(file);
        addToLibrary([file]);
      }
      // după ce s-a terminat și nu mai rulează, nu mai trimitem bucăți altora
      // (doar dacă torrentul nu descarcă între timp alt episod)
      if (t.completed && !current && Date.now() - (t.added || 0) > 60000) {
        torrentFiles.delete(file);
        if (torrentEngine().selected.get(t.infoHash) === t.index) {
          // alt episod se descarcă încă în fundal: torrentul rămâne deschis pentru el
          if (torrentEngine().downloads.has(t.infoHash)) torrentEngine().selected.delete(t.infoHash);
          else torrentEngine().remove(t.infoHash).catch((e) => log(e.message));
        }
      }
    }
    await backgroundDownloadStats();
    const playingTorrent = [...torrentFiles].find(([file]) => cur.info && cur.info.file === file);
    const running = lastSentStatus && ['PLAYING', 'BUFFERING', 'LOADING'].includes(lastSentStatus.state);
    await torrentEngine().balance(playingTorrent && running ? playingTorrent[1].infoHash : null).catch((e) => log(e.message));
    sendTorrents();
  }
}

// Până sosesc primele bucăți: arătăm câte surse are torrentul și cât a sosit, ca să nu pară blocat.
// Dacă în 2 minute n-a sosit nimic, spunem de ce în loc să așteptăm la nesfârșit.
// Episoadele descărcate în fundal (fără să ruleze): progresul și ce facem când sunt gata.
async function backgroundDownloadStats() {
  const eng = torrentEngine();
  if (!eng.downloads.size) return;
  const list = await eng.list().catch(() => []);
  for (const t of list) {
    const saved = savedTorrents().find((x) => x.infoHash === t.infoHash);
    let changed = false;
    for (const index of eng.downloads.get(t.infoHash) || []) {
      const f = t.active[index];
      if (!f) continue;
      if (saved) {
        saved.progress = saved.progress || {};
        saved.progress[index] = f.progress;
        // pe disc doar la fiecare 1% (sau la final): o salvare scrie tot trully.json cu fsync
        if (progressWorthSaving(t.infoHash, index, f.progress)) changed = true;
      }
      if (f.done) {
        log(tr("torrent descărcat complet: {}", f.name));
        addToLibrary([f.file]);
        if (await eng.stopDownload(t.infoHash, index)) eng.remove(t.infoHash).catch((e) => log(e.message));
      }
    }
    if (saved && changed) store.save();
  }
}
// Loc pe disc pentru ce mai e de descărcat din fișier (plus o rezervă). Un folder care nu spune cât are liber
// (unele din rețea) nu blochează descărcarea.
const SPACE_RESERVE = 500e6;
async function requireSpace(infoHash, index) {
  const saved = savedTorrents().find((x) => x.infoHash === infoHash);
  const file = saved && (saved.files || []).find((f) => f.index === index);
  if (!file) return;
  const need = file.length * (1 - Math.min(1, (saved.progress || {})[index] || 0));
  if (need <= 0) return;
  const disk = await fs.promises.statfs(torrentDir()).catch(() => null);
  const free = disk ? disk.bavail * disk.bsize : 0;
  if (free > 0 && free < need + SPACE_RESERVE) {
    throw new Error(tr("Nu e destul loc în folderul descărcărilor: mai sunt {} GB, iar filmul cere {} GB.", (free / 1e9).toFixed(1), (need / 1e9).toFixed(1)));
  }
}

// Descărcarea unui episod fără să-l pornești, și oprirea ei.
async function downloadTorrentFile({ infoHash, index }) {
  const saved = savedTorrents().find((x) => x.infoHash === infoHash);
  if (!saved || !(saved.files || []).some((f) => f.index === index)) throw new Error(tr("Torrentul nu mai e în listă."));
  await requireVpn();
  await requireSpace(infoHash, index);
  await ensureTorrentOpen(infoHash);
  await torrentEngine().download(infoHash, index);
  startTorrentStats();
  sendTorrents();
}
async function stopTorrentFile({ infoHash, index }) {
  const eng = torrentEngine();
  if (await eng.stopDownload(infoHash, index)) await eng.remove(infoHash).catch((e) => log(e.message));
  sendTorrents();
}
ipcMain.handle('torrent:download', (_e, args) => downloadTorrentFile(args));
ipcMain.handle('torrent:stopDownload', (_e, args) => stopTorrentFile(args));

// În ultimele 15 minute ale unui episod din torrent, începem să descărcăm episodul următor,
// ca să pornească imediat, fără să așteptăm după el.
const PREFETCH_SECONDS = 15 * 60;
// Subtitrarea episodului următor, scoasă din fișier în fundal după primul minut din episodul curent:
// așa episodul următor pornește imediat cu ea (prima scoatere citește tot fișierul și durează).
function prewarmNextSubtitle(st) {
  const next = queue[cur.index + 1];
  if (!next || next.torrent || cur.loading || isRemote(next.file) || media.isStreaming(next.file)) return;
  if (cur.prewarmed === next.file || !cur.loadStartedAt || Date.now() - cur.loadStartedAt < 90000) return;
  cur.prewarmed = next.file;
  (async () => {
    const info = await getInfo(next.file);
    const choices = subtitleChoices(info, []);
    // aceeași alegere ca la pornire: externă, altfel română, altfel cea implicită, altfel prima din fișier
    const embedded = choices.filter((c) => c.kind === 'embedded');
    const pick = media.pickSubtitle(choices, info, embedded, store.settings.subLanguages);
    if (!pick) return;
    const t0 = Date.now();
    await media.cachedSubtitleVtt(next.file, pick, path.join(app.getPath('userData'), 'text-subtitles'));
    log(tr("subtitrarea episodului următor e gata ({} s)", ((Date.now() - t0) / 1000).toFixed(1)));
  })().catch((e) => log(tr("subtitrarea episodului următor: ") + e.message));
}

// Începutul și finalul episodului următor din torrent, cu prioritate mică, după primul minut și jumătate
// din cel curent: dacă îl pornești înainte de descărcarea din ultimele 15 minute, pornește imediat.
function prewarmNextTorrent() {
  const q = queue[cur.index];
  const next = queue[cur.index + 1];
  if (!q || !q.torrent || !next || !next.torrent || next.torrent.infoHash !== q.torrent.infoHash) return;
  if (cur.warmedNext === next.file || cur.loading || !cur.loadStartedAt || Date.now() - cur.loadStartedAt < 90000) return;
  cur.warmedNext = next.file;
  prewarmTorrent(next.torrent).catch((e) => log(tr("torrent: ") + e.message));
}

// Pregătire înainte de clic (pagina torrentului, mouse-ul peste un episod, episodul următor): torrentul
// se conectează și ia începutul și finalul fișierului. Un torrent deschis doar pentru asta se închide
// după 3 minute dacă nu pornești nimic din el.
const warmTimers = new Map();
async function prewarmTorrent({ infoHash, index }) {
  if (!infoHash || index == null || vpnPaused) return false;
  const saved = savedTorrents().find((x) => x.infoHash === infoHash);
  if (!saved || (saved.progress && saved.progress[index] >= 1)) return false;
  if (store.settings.torrentVpnOnly && !(await activeVpn())) return false;
  const eng = torrentEngine();
  const wasOpen = await eng.isOpen(infoHash);
  await ensureTorrentOpen(infoHash);
  const warmed = await eng.prewarm(infoHash, index);
  if (!wasOpen || warmTimers.has(infoHash)) {
    clearTimeout(warmTimers.get(infoHash));
    warmTimers.set(infoHash, setTimeout(() => {
      warmTimers.delete(infoHash);
      if (eng.selected.has(infoHash) || eng.downloads.has(infoHash)) return;
      eng.remove(infoHash).then(() => sendTorrents()).catch((e) => log(e.message));
    }, 3 * 60000));
  }
  return warmed;
}
ipcMain.handle('torrent:prewarm', (_e, args) => prewarmTorrent(args || {}).catch((e) => { log(tr("torrent: ") + e.message); return false; }));

function nextSeasonEpisode(q) {
  const now = parseName(q.name);
  if (now.kind !== 'episode' || !now.series || !now.season) return null;
  const series = now.series.toLowerCase();
  let best = null;
  for (const e of savedTorrents()) {
    if (e.infoHash === q.torrent.infoHash) continue;
    for (const f of e.files || []) {
      const p = parseName(f.name);
      if (p.kind !== 'episode' || p.season !== now.season + 1 || (p.series || '').toLowerCase() !== series) continue;
      if (!best || p.episode < best.episode) {
        best = { episode: p.episode, name: f.name, file: path.join(torrentDir(), f.path), torrent: { infoHash: e.infoHash, index: f.index } };
      }
    }
  }
  return best;
}

function prefetchNextEpisode(st) {
  const q = queue[cur.index];
  // după ultimul episod al torrentului: primul din sezonul următor, dacă e în alt torrent din listă
  const next = queue[cur.index + 1] || (q && q.torrent ? nextSeasonEpisode(q) : null);
  if (!q || !q.torrent || !next || !next.torrent) return;
  if (cur.prefetched === next.file || cur.loading || Date.now() < (cur.prefetchRetryAt || 0)) return;
  const duration = (st.media && st.media.duration) || (cur.info && cur.info.duration) || 0;
  if (!duration || duration - (st.currentTime || 0) > PREFETCH_SECONDS) return;
  cur.prefetched = next.file;
  const saved = savedTorrents().find((x) => x.infoHash === next.torrent.infoHash);
  if (saved && saved.progress && saved.progress[next.torrent.index] >= 1) return;
  // prin downloadTorrentFile, care deschide torrentul: episodul curent redat de pe disc nu-l ține deschis
  downloadTorrentFile(next.torrent).then(() => log(tr("descarc de acum episodul următor: {}", next.name))).catch((e) => {
    // n-a mers (fără VPN, torrent greu de deschis): mai încercăm peste un minut
    if (cur.prefetched === next.file) { cur.prefetched = null; cur.prefetchRetryAt = Date.now() + 60000; }
    log(tr("torrent: ") + e.message);
  });
}

const torrentComplete = (q) => {
  const saved = savedTorrents().find((x) => x.infoHash === q.torrent.infoHash);
  return !!(saved && saved.progress && saved.progress[q.torrent.index] >= 1 && fs.existsSync(q.file));
};
async function waitForTorrentStart(q, signal) {
  let end = Date.now() + 120000;
  let lastHave = -1;
  const need = Math.min(q.torrent.length, 3 << 20);
  for (;;) {
    signal.throwIfAborted();
    const st = await torrentEngine().startProgress(q.torrent.infoHash, q.torrent.index, need).catch(() => null);
    if (!st) throw new Error(tr("Torrentul a fost oprit."));
    if (st.ready) return;
    if (st.have > lastHave) { lastHave = st.have; end = Math.max(end, Date.now() + 120000); }
    if (Date.now() > end) {
      throw new Error(st.peers
        ? tr("Sursele torrentului nu trimit date ({} surse găsite, dar niciuna nu trimite). Încearcă mai târziu sau alt torrent.", st.peers)
        : tr("Nu am găsit nicio sursă pentru acest torrent. Poate nu-l mai trimite nimeni."));
    }
    send('status', { state: 'LOADING', title: q.name, file: q.file,
      message: st.peers
        ? tr("Descarc începutul filmului: {} MB din {} · {} surse · {} MB/s", (st.have / 1e6).toFixed(1), (st.total / 1e6).toFixed(0), st.peers, (st.down / 1e6).toFixed(1))
        : tr("Caut surse pentru torrent…") });
    await new Promise((r) => setTimeout(r, 1000));
  }
}

// ---------- Torrentele ținute minte (fila Torrente) ----------
// Lista rămâne între porniri. Un torrent se redeschide (conexiuni, descărcare) abia când pornești ceva din el.
function savedTorrents() {
  if (!Array.isArray(store.data.torrents)) store.data.torrents = [];
  return store.data.torrents;
}
const torrentMetaDir = () => path.join(app.getPath('userData'), 'torrent-files');
const torrentMetaFile = (infoHash) => path.join(torrentMetaDir(), String(infoHash).replace(/[^0-9a-f]/gi, '') + '.torrent');

function rememberTorrent(t, source) {
  const list = savedTorrents();
  let e = list.find((x) => x.infoHash === t.infoHash);
  if (!e) { e = { infoHash: t.infoHash, addedAt: Date.now(), progress: {} }; list.unshift(e); }
  e.name = t.name;
  e.length = t.length;
  e.single = !!t.single;
  e.files = t.files.map(({ index, name, path: p, length }) => ({ index, name, path: p, length }));
  if (Array.isArray(t.allPaths)) e.allPaths = t.allPaths; // toate fișierele (și subtitrări, imagini), pentru ștergere
  if (typeof source === 'string' && /^magnet:/i.test(source.trim())) e.magnet = source.trim();
  if (t.torrentFile) {
    try {
      fs.mkdirSync(torrentMetaDir(), { recursive: true });
      fs.writeFileSync(torrentMetaFile(t.infoHash), t.torrentFile);
    } catch (err) { log(err.message); }
  }
  store.save();
  return e;
}

function torrentSourceOf(e) {
  try { return fs.readFileSync(torrentMetaFile(e.infoHash)); } catch (_) { return e.magnet || null; }
}

const torrentOpenError = (e) => new Error(e.code === 'PRIVATE'
  ? tr("E un torrent privat (de pe un tracker cu cont). Trackerele private acceptă doar programele aprobate de ele, cum e qBittorrent, iar Trully nu e printre ele. Descarcă-l cu qBittorrent într-un folder din Bibliotecă și pornește-l de acolo.")
  : e.message === 'timeout'
    ? tr("Nu am găsit nicio sursă pentru acest torrent într-un minut. Poate nu-l mai trimite nimeni.")
    : tr("Nu am putut deschide torrentul: ") + e.message);

// Deschide torrentul din lista ținută minte, dacă nu e deja deschis.
async function ensureTorrentOpen(infoHash) {
  const eng = torrentEngine();
  if (await eng.isOpen(infoHash)) return;
  const e = savedTorrents().find((x) => x.infoHash === infoHash);
  const src = e && torrentSourceOf(e);
  if (!src) throw new Error(tr("Torrentul nu mai e deschis. Apasă din nou pe Deschide."));
  try {
    rememberTorrent(await eng.open(src), null);
  } catch (err) { throw torrentOpenError(err); }
}

// Înainte de redarea unui fișier din torrent: îl alegem pentru descărcare și îl servim cât sosește.
async function prepareTorrent(q) {
  const { infoHash, index } = q.torrent;
  clearTimeout(warmTimers.get(infoHash));
  warmTimers.delete(infoHash);
  const saved = savedTorrents().find((x) => x.infoHash === infoHash);
  const complete = saved && saved.progress && saved.progress[index] >= 1 && fs.existsSync(q.file);
  if (complete) { media.setInput(q.file, null); server.removeStream(q.file); return; }
  await requireVpn();
  await requireSpace(infoHash, index);
  send('status', { state: 'LOADING', title: q.name, file: q.file, message: tr("Caut surse pentru torrent…") });
  await ensureTorrentOpen(infoHash);
  let sel;
  try {
    sel = await torrentEngine().select(infoHash, index);
  } catch (e) {
    if (e.code !== 'GONE') throw e;
    // s-a închis chiar acum: încă o încercare
    await ensureTorrentOpen(infoHash);
    sel = await torrentEngine().select(infoHash, index);
  }
  if (sel.done()) { media.setInput(sel.file, null); server.removeStream(sel.file); }
  else { media.setInput(sel.file, server.addStream(sel.file, { length: sel.length, open: sel.open })); infoCache.delete(sel.file); }
  torrentFiles.set(sel.file, { infoHash, index, name: sel.name, length: sel.length, completed: sel.done(), added: Date.now() });
  startTorrentStats();
}

// Ce arată fila Torrente: fiecare torrent cu episoadele (sau filmul) lui, ce s-a descărcat și ce ai văzut.
async function torrentsView() {
  const active = torrents ? await torrents.list().catch(() => []) : [];
  const playing = cur.info && cur.info.file;
  const loadingFile = cur.loading && queue[cur.index] ? queue[cur.index].file : null;
  return savedTorrents().map((e) => {
    const a = active.find((x) => x.infoHash === e.infoHash);
    const items = (e.files || []).map((f) => {
      const file = path.join(torrentDir(), f.path);
      const p = parseName(f.name);
      const pos = store.getPosition(file);
      const live = a && a.active && a.active[f.index];
      const downloaded = live ? live.progress : ((e.progress || {})[f.index] || 0);
      return {
        index: f.index, file, name: f.name, length: f.length, kind: p.kind,
        season: p.season || null, episode: p.episode || null, code: p.kind === 'episode' ? epCode(p.season, p.episode) : null,
        title: p.kind === 'episode' ? p.epTitle : p.title, series: p.series || null, year: p.year || null,
        downloaded, downloading: !!(live && downloaded < 1), waiting: !!(live && live.waiting),
        background: !!(live && a.selected !== f.index),
        position: pos ? pos.pos : null, lastAt: pos ? pos.at : 0, duration: library.duration(file),
        watched: !!store.data.watched[file], playing: playing === file || loadingFile === file,
      };
    });
    items.sort((x, y) => (x.kind === 'episode' ? 0 : 1) - (y.kind === 'episode' ? 0 : 1)
      || (x.season || 0) - (y.season || 0) || (x.episode || 0) - (y.episode || 0) || x.name.localeCompare(y.name));
    const episodes = items.filter((x) => x.kind === 'episode');
    // ce urmează: un episod început, altfel primul nevăzut după ultimul văzut
    let next = null;
    if (episodes.length) {
      next = episodes.filter((x) => x.position && !x.watched).sort((x, y) => y.lastAt - x.lastAt)[0] || null;
      if (!next) {
        let last = -1;
        episodes.forEach((x, i) => { if (x.watched) last = i; });
        next = episodes.slice(last + 1).find((x) => !x.watched) || null;
      }
    }
    const top = parseName(e.name || '');
    const lookup = torrentLookup(e);
    const meta = torrentMeta(lookup);
    if (meta && meta.kind === 'tv') {
      for (const x of episodes) {
        const ep = tmdb.cachedEpisode(meta.id, x.season, x.episode);
        if (!ep) continue;
        if (ep.title) x.title = ep.title;
        Object.assign(x, { overview: ep.overview || '', still: ep.still || null, runtime: ep.runtime || null });
      }
    }
    if (tmdb && tmdb.enabled && torrentNeedsMeta(lookup, meta)) scheduleTorrentMeta();
    const fileTitle = (episodes[0] && episodes[0].series) || (items.length === 1 ? items[0].title : top.series || top.title) || e.name;
    return {
      infoHash: e.infoHash, name: e.name, length: e.length, addedAt: e.addedAt,
      title: (meta && meta.title) || fileTitle, fileTitle, meta,
      kind: episodes.length ? 'series' : 'movie',
      seasons: [...new Set(episodes.map((x) => x.season))],
      items, next: next ? next.index : null,
      active: a ? { down: a.down, peers: a.peers } : null,
      watchedCount: items.filter((x) => x.watched).length,
    };
  });
}

// ---------- TMDB pentru torrente: poster, descriere, titlurile și cadrele episoadelor ----------
// după ce titlu căutăm: serialul (din numele episoadelor) sau filmul (titlu + an)
function torrentLookup(e) {
  const files = (e.files || []).map((f) => parseName(f.name));
  const eps = files.filter((p) => p.kind === 'episode');
  const top = parseName(e.name || '');
  if (eps.length) return { kind: 'tv', title: eps[0].series || top.series || top.title || e.name, seasons: [...new Set(eps.map((p) => p.season))] };
  const one = files.length === 1 ? files[0] : top;
  return { kind: 'movie', title: one.title || top.title || e.name, year: one.year || top.year || null };
}
function torrentMeta(l) {
  if (!tmdb || !tmdb.enabled || !l.title) return null;
  const m = l.kind === 'tv' ? tmdb.cachedShow(l.title) : tmdb.cachedMovie(l.title, l.year);
  return m ? { id: m.id, kind: l.kind, title: m.title, overview: m.overview, year: m.year, rating: m.rating, genres: m.genres || [], image: m.image, poster: m.poster } : null;
}
function torrentNeedsMeta(l, meta) {
  if (!l.title) return false;
  if (l.kind === 'movie') return tmdb.needsMovie(l.title, l.year);
  if (tmdb.needsShow(l.title)) return true;
  return !!meta && l.seasons.some((n) => tmdb.needsSeason(meta.id, n));
}
// câte un titlu pe rând, în fundal; după o eroare de rețea mai încercăm abia peste 10 minute
let torMetaRunning = false, torMetaAgain = false, torMetaFailedAt = 0, torMetaTimer = null;
function scheduleTorrentMeta() {
  if (torMetaTimer || Date.now() - torMetaFailedAt < 10 * 60e3) return;
  torMetaTimer = setTimeout(() => { torMetaTimer = null; fillTorrentMeta(); }, 300);
}
async function fillTorrentMeta() {
  if (!tmdb || !tmdb.enabled) return;
  if (torMetaRunning) { torMetaAgain = true; return; }
  torMetaRunning = true;
  try {
    for (const e of savedTorrents()) {
      const l = torrentLookup(e);
      if (!l.title) continue;
      if (l.kind === 'tv') {
        const show = await tmdb.show(l.title);
        if (show && show.id) for (const n of l.seasons) await tmdb.season(show.id, n);
      } else await tmdb.movie(l.title, l.year);
      sendTorrents();
    }
  } catch (e) {
    torMetaFailedAt = Date.now();
    log(tr("TMDB: ") + (e.code === 'BAD_KEY' ? tr("cheia nu e bună") : e.message));
  } finally {
    torMetaRunning = false;
    if (torMetaAgain) { torMetaAgain = false; fillTorrentMeta(); }
  }
}
ipcMain.handle('tmdb:still', async (_e, p) => {
  const id = tmdb && tmdb.enabled ? await tmdb.still(p).catch(() => null) : null;
  const file = id && tmdb.imagePath(id);
  return file ? `trully-img://tmdb/${path.basename(file)}` : null;
});
// „Nu e filmul ăsta”: căutăm pe TMDB și ținem minte alegerea
ipcMain.handle('tmdb:search', async (_e, { infoHash, query }) => {
  if (!tmdb || !tmdb.enabled) throw new Error(tr("Adaugă mai întâi cheia TMDB în Setări."));
  const e = savedTorrents().find((x) => x.infoHash === infoHash);
  if (!e) throw new Error(tr("Torrentul nu mai e în listă."));
  const l = torrentLookup(e);
  const q = String(query || '').trim() || l.title;
  try { return { kind: l.kind, query: q, items: await tmdb.search(l.kind, q) }; }
  catch (err) { throw new Error(err.code === 'BAD_KEY' ? tr("Cheia TMDB nu e bună.") : tr("TMDB nu răspunde: {}", err.message)); }
});
ipcMain.handle('tmdb:choose', async (_e, { infoHash, id }) => {
  const e = savedTorrents().find((x) => x.infoHash === infoHash);
  if (!e || !tmdb || !tmdb.enabled || !Number.isInteger(id)) return false;
  const l = torrentLookup(e);
  const m = await tmdb.choose(l.kind, l.title, l.year, id);
  if (l.kind === 'tv') for (const n of l.seasons) await tmdb.season(m.id, n).catch(() => null);
  sendTorrents();
  sendLibrary(true);
  return true;
});

let torrentsSendTimer = null;
function sendTorrents() {
  if (torrentsSendTimer) return;
  torrentsSendTimer = setTimeout(async () => {
    torrentsSendTimer = null;
    send('torrents', await torrentsView().catch(() => []));
  }, 150);
}

ipcMain.handle('torrent:pick', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: tr("Alege un fișier .torrent"), properties: ['openFile'],
    filters: [{ name: 'Torrent', extensions: ['torrent'] }],
  });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('torrent:open', (_e, source) => openTorrentSource(source));
async function openTorrentSource(source) {
  if (!source || !String(source).trim()) throw new Error(tr("Lipește un link magnet sau alege un fișier .torrent."));
  await requireVpn();
  log('deschid torrentul: ' + shortArg(String(source)));
  let t;
  try {
    t = await torrentEngine().open(source);
  } catch (e) {
    log(tr("torrent: ") + e.message);
    throw torrentOpenError(e);
  }
  if (!t.files.length) {
    // nimic de redat: nu-l ținem deschis
    torrentEngine().remove(t.infoHash).catch(() => {});
    throw new Error(tr("Torrentul nu conține niciun film."));
  }
  log('torrent găsit: ' + t.name + ' (' + t.files.length + ' filme)');
  rememberTorrent(t, source);
  // deschis doar ca să vedem ce conține: nu-l ținem conectat până nu pornești ceva din el
  if (!torrentEngine().selected.has(t.infoHash) && !torrentEngine().downloads.has(t.infoHash)) torrentEngine().remove(t.infoHash).catch(() => {});
  sendTorrents();
  return { infoHash: t.infoHash };
}

ipcMain.handle('torrent:saved', () => torrentsView());

ipcMain.handle('torrent:play', (_e, args) => playTorrent(args));
async function playTorrent({ infoHash, index, deviceId, fromStart }) {
  const savedFile = ((savedTorrents().find((x) => x.infoHash === infoHash) || {}).files || []).find((f) => f.index === index);
  if (savedFile) send('status', { state: 'LOADING', title: savedFile.name, file: path.join(torrentDir(), savedFile.path), message: tr("Pornesc…") });
  const view = (await torrentsView()).find((x) => x.infoHash === infoHash);
  if (!view) throw new Error(tr("Torrentul nu mai e în listă."));
  // coada: toate fișierele torrentului, în ordine, ca „⏭” să pornească episodul următor
  queue.length = 0;
  for (const it of view.items) queue.push({ file: it.file, name: it.name, torrent: { infoHash, index: it.index, length: it.length } });
  const at = Math.max(0, view.items.findIndex((it) => it.index === index));
  if (fromStart) store.clearPosition(view.items[at].file);
  return play({ index: at, deviceId, startAt: fromStart ? 0 : null });
}

// Oprește descărcarea (torrentul rămâne în listă, ce s-a descărcat rămâne pe disc).
async function stopTorrent(infoHash) {
  for (const [file, t] of torrentFiles) {
    if (t.infoHash !== infoHash) continue;
    if (cur.info && cur.info.file === file) await stopPlayback(false);
    media.setInput(file, null);
    server.removeStream(file);
    torrentFiles.delete(file);
  }
  await torrentEngine().remove(infoHash);
}
ipcMain.handle('torrent:stop', async (_e, infoHash) => {
  await stopTorrent(infoHash);
  sendTorrents();
});

// Scoate torrentul din listă; deleteFiles: șterge și filmele descărcate (doar din folderul Trully Torrents).
ipcMain.handle('torrent:forget', async (_e, { infoHash, deleteFiles }) => {
  for (const k of lastSavedProgress.keys()) if (k.startsWith(infoHash + ':')) lastSavedProgress.delete(k);
  const e = savedTorrents().find((x) => x.infoHash === infoHash);
  await stopTorrent(infoHash);
  store.data.torrents = savedTorrents().filter((x) => x.infoHash !== infoHash);
  store.save();
  fs.promises.rm(torrentMetaFile(infoHash), { force: true }).catch(() => {});
  if (deleteFiles && e) {
    await deleteTorrentFiles(e);
    await library.scanAsync();
    sendLibrary(true);
  }
  sendTorrents();
});

// ---------- Telecomanda televizorului (volumul soundbarului) ----------
// Volumul Cast schimbă doar difuzoarele televizorului. Cu soundbar pe HDMI, volumul se schimbă
// prin tastele telecomenzii, pe care le trimitem prin protocolul de telecomandă Google TV.

let remoteData = null; // { identity: { cert, key }, paired: { [deviceId]: true } }
const remotes = new Map(); // deviceId -> TvRemote
let pendingPairing = null; // { deviceId, pairing }

function remoteFile() { return path.join(app.getPath('userData'), 'tv-remote.json'); }
// Cheia telecomenzii se păstrează criptată cu protecția Windows (DPAPI, prin safeStorage):
// doar contul tău de Windows o poate citi.
function remoteStore() {
  if (!remoteData) {
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(remoteFile(), 'utf8')); } catch (_) {}
    remoteData = { paired: saved.paired || {}, identity: saved.identity || null };
    if (saved.identityEnc) {
      try { remoteData.identity = JSON.parse(safeStorage.decryptString(Buffer.from(saved.identityEnc, 'base64'))); }
      catch (e) { log(tr("cheia telecomenzii nu se poate citi; televizorul trebuie asociat din nou")); remoteData = { paired: {}, identity: null }; }
    }
    if (saved.identity && safeStorage.isEncryptionAvailable()) saveRemoteStore(); // fișier vechi, necriptat
  }
  return remoteData;
}
function saveRemoteStore() {
  const d = remoteStore();
  const out = { paired: d.paired };
  if (d.identity) {
    if (safeStorage.isEncryptionAvailable()) out.identityEnc = safeStorage.encryptString(JSON.stringify(d.identity)).toString('base64');
    else out.identity = d.identity;
  }
  fs.writeFileSync(remoteFile(), JSON.stringify(out));
}
function remoteIdentity() {
  const d = remoteStore();
  if (!d.identity) { d.identity = tvRemoteModule().makeIdentity(); saveRemoteStore(); }
  return d.identity;
}
// Telecomanda e asociată cu televizorul, nu cu un anume dispozitiv din listă: aplicația Trully de pe
// același televizor (aceeași adresă) folosește aceeași asociere, ca volumul să meargă spre soundbar.
function isRemotePaired(deviceId) {
  if (!deviceId) return false;
  const paired = remoteStore().paired;
  if (paired[deviceId]) return true;
  const d = getDevice(deviceId);
  return !!(d && d.trullyTv && Object.keys(paired).some((id) => { const c = discovery.get(id); return c && c.address === d.address; }));
}
function remotePairedList() { return Object.keys(remoteStore().paired); }
function sendRemoteState() { send('remote', { paired: remotePairedList() }); }

function forgetRemote(deviceId) {
  const d = getDevice(deviceId);
  delete remoteStore().paired[deviceId];
  // aplicația Trully de pe televizor folosește asocierea televizorului cu aceeași adresă
  if (d && d.trullyTv) {
    for (const id of Object.keys(remoteStore().paired)) {
      const c = discovery.get(id);
      if (c && c.address === d.address) delete remoteStore().paired[id];
    }
  }
  saveRemoteStore();
  remotes.get(deviceId)?.close();
  remotes.delete(deviceId);
  sendRemoteState();
}

function remoteFor(deviceId) {
  const device = getDevice(deviceId);
  if (!device) throw new Error(tr("Televizorul nu mai e în rețea"));
  let r = remotes.get(deviceId);
  if (!r || r.host !== device.address) {
    r?.close();
    r = new (tvRemoteModule().TvRemote)(device.address, remoteIdentity());
    remotes.set(deviceId, r);
  }
  return r;
}

// steps: număr de apăsări (+ sus, − jos); 0 = fără sunet / cu sunet
async function remoteVolume(deviceId, steps) {
  const r = remoteFor(deviceId);
  try {
    if (steps === 0) await r.toggleMute();
    else if (steps > 0) await r.volumeUp(steps);
    else await r.volumeDown(-steps);
  } catch (e) {
    if (e.code === 'NOT_PAIRED') {
      forgetRemote(deviceId);
      throw new Error(tr("Televizorul nu mai recunoaște Trully ca telecomandă. Asociază-l din nou din Setări → Sunet."));
    }
    throw e;
  }
  return { remote: true };
}

ipcMain.handle('remote:pairStart', async (_e, deviceId) => {
  const device = discovery.get(deviceId);
  if (!device) throw new Error(tr("Televizorul nu mai e în rețea"));
  pendingPairing?.pairing.cancel();
  pendingPairing = null;
  try {
    pendingPairing = { deviceId, pairing: await tvRemoteModule().startPairing(device.address, remoteIdentity()) };
  } catch (e) {
    log(tr("asocierea a eșuat: ") + e.message);
    throw new Error(tr("Televizorul nu a pornit asocierea. Verifică să fie pornit și în aceeași rețea."));
  }
  return true;
});
ipcMain.handle('remote:pairFinish', async (_e, code) => {
  const p = pendingPairing;
  if (!p) throw new Error(tr("Pornește din nou asocierea."));
  try {
    await p.pairing.finish(code);
  } catch (e) {
    if (e.code === 'BAD_CODE') throw new Error(tr("Codul nu se potrivește. Verifică cele 6 caractere de pe televizor."));
    pendingPairing = null;
    log(tr("asocierea a eșuat: ") + e.message);
    throw new Error(tr("Asocierea nu a reușit. Încearcă din nou."));
  }
  pendingPairing = null;
  remoteStore().paired[p.deviceId] = true;
  saveRemoteStore();
  sendRemoteState();
  log(tr("televizorul e asociat ca telecomandă: volumul merge spre soundbar"));
  return true;
});
ipcMain.handle('remote:pairCancel', () => { pendingPairing?.pairing.cancel(); pendingPairing = null; });
ipcMain.handle('remote:forget', (_e, deviceId) => forgetRemote(deviceId));

ipcMain.handle('track:audio', (_e, audioIndex) => {
  if (!cur.info || !cur.info.audio.some((track) => track.index === audioIndex)) return false;
  if (cur.audioIndex === audioIndex) return true;
  return play({ index: cur.index, deviceId: cur.deviceId, audioIndex, subtitle: cur.subtitle, startAt: currentPosition() });
});

ipcMain.handle('track:subtitle', (_e, id) => setSubtitle(id));

// Ecran complet pentru toată fereastra (nu doar pentru film), ca bara de comenzi să rămână la îndemână.
// La ieșire, fereastra revine maximizată dacă era maximizată înainte.
// (forma ferestrei se reface în evenimentul leave-full-screen, din createWindow)
// Culoarea simbolurilor ferestrei (minimizare, mărire, închidere), după tema aleasă.
ipcMain.handle('window:symbols', (_e, color) => {
  if (!win || win.isDestroyed() || process.platform === 'darwin' || typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) return;
  try { win.setTitleBarOverlay({ color: '#00000000', symbolColor: color, height: 52 }); } catch (e) { log(e.message); }
});
ipcMain.handle('window:fullscreen', (_e, on) => {
  if (!win || win.isDestroyed()) return false;
  const want = typeof on === 'boolean' ? on : !win.isFullScreen();
  if (want === win.isFullScreen()) return want;
  if (want) { winShape.busy = true; setTimeout(() => { if (win && !win.isDestroyed() && !win.isFullScreen()) winShape.busy = false; }, 1500); }
  win.setFullScreen(want);
  return want;
});

// ---------- Aplicația Trully de pe televizor ----------
function tvAppStore() {
  if (!store.data.tvApps || typeof store.data.tvApps !== 'object') store.data.tvApps = {};
  return store.data.tvApps;
}
function tvAppToken(device) {
  const enc = device && tvAppStore()[device.tvId];
  if (!enc) return null;
  try { return secret.decrypt(enc); } catch (_) { return null; }
}
// Televizoarele cu aplicația Trully asociată: ultima adresă, portul și adresa MAC (pentru Wake-on-LAN).
function tvAppDevices() {
  if (!store.data.tvAppDevices || typeof store.data.tvAppDevices !== 'object') store.data.tvAppDevices = {};
  return store.data.tvAppDevices;
}
function rememberTvApp(d) {
  if (!d.trullyTv || !d.tvId || !tvAppStore()[d.tvId]) return;
  const all = tvAppDevices();
  const prev = all[d.tvId] || {};
  const next = { name: d.name, address: d.address, port: d.port, localAddress: d.localAddress, mac: prev.mac || null };
  const changed = JSON.stringify({ ...prev, lastSeen: undefined }) !== JSON.stringify(next) || !(Date.now() - (prev.lastSeen || 0) < 3600e3);
  next.lastSeen = changed ? Date.now() : prev.lastSeen;
  all[d.tvId] = next;
  if (changed) store.save();
  if (!next.mac || prev.address !== d.address) {
    // adresa MAC din tabela ARP a Windows-ului, cât timp televizorul e pornit
    require('child_process').execFile('arp', ['-a', d.address], { windowsHide: true, timeout: 5000 }, (_e, out) => {
      const m = String(out || '').match(/([0-9a-f]{2}[-:]){5}[0-9a-f]{2}/i);
      if (m && all[d.tvId]) { all[d.tvId].mac = m[0].replace(/-/g, ':').toLowerCase(); store.save(); }
    });
  }
}
// Wake-on-LAN: „pachetul magic” trezește televizorul din standby dacă are pornit „Remote start”.
function wakeOnLan(mac, localAddress) {
  const hex = String(mac || '').replace(/[^0-9a-f]/gi, '');
  if (hex.length !== 12) return;
  const m = Buffer.from(hex, 'hex');
  const pkt = Buffer.concat([Buffer.alloc(6, 0xff), ...Array(16).fill(m)]);
  const sock = require('dgram').createSocket('udp4');
  sock.once('error', () => { try { sock.close(); } catch (_) {} });
  sock.bind(0, localAddress || undefined, () => {
    sock.setBroadcast(true);
    const targets = ['255.255.255.255'];
    const iface = localAddress && Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && i.address === localAddress);
    if (iface) {
      const n = (ip) => ip.split('.').reduce((a, b) => (a << 8) + (+b), 0) >>> 0;
      const b = (n(iface.address) | (~n(iface.netmask) >>> 0)) >>> 0;
      targets.push([b >>> 24, (b >>> 16) & 255, (b >>> 8) & 255, b & 255].join('.'));
    }
    let left = targets.length * 3;
    for (let i = 0; i < 3; i++) for (const t of targets) sock.send(pkt, 9, t, () => { if (--left === 0) sock.close(); });
  });
}
// Aplicația Trully de pe televizor trebuie să ruleze: dacă nu răspunde, aprindem televizorul
// (Wake-on-LAN și tasta de pornire a telecomenzii Android TV) și deschidem aplicația (trully://open).
const tvReadyAt = new Map(); // id -> când a trecut ultima verificare
// Aceeași pornire verifică televizorul la alegere și la conectare; a doua oară, în 10 s, nu mai întrebăm.
async function tvAppReady(device) {
  if (Date.now() - (tvReadyAt.get(device.id) || 0) < 10000) return;
  await checkTvApp(device);
  tvReadyAt.set(device.id, Date.now());
}
async function checkTvApp(device) {
  const ping = () => tvRequest(device, null, 'GET', '/info', null, 2500).then(() => true, () => false);
  const info = await tvRequest(device, null, 'GET', '/info', null, 2500).catch(() => null);
  if (info) {
    // de la 0.2.6 aplicația vine singură pe ecran când primește filmul; verificăm după (tvOnScreen), fără să-l întârziem
    if (info.foreground === false && !versionAtLeast(info.version, '0.2.6')) await tvAppToFront(device);
    return;
  }
  send('status', { state: 'LOADING', title: '', message: tr("Pornesc televizorul și aplicația Trully…") });
  log(tr("aplicația Trully de pe {} nu răspunde; pornesc televizorul și aplicația", device.name));
  const known = tvAppDevices()[device.tvId] || {};
  if (known.mac) wakeOnLan(known.mac, device.localAddress);
  const r = new (tvRemoteModule().TvRemote)(device.address, remoteIdentity());
  let woke = false;
  let notPaired = false;
  let tries = 0;
  let sentAt = 0;
  const began = Date.now();
  const answered = () => log(tr("aplicația Trully de pe {} răspunde după {} s", device.name, ((Date.now() - began) / 1000).toFixed(0)));
  try {
    const end = began + 35000;
    while (Date.now() < end) {
      if (await ping()) return answered();
      // la fiecare 6 s, după ceas: o comandă pierdută (televizor abia aprins) se trimite din nou
      if (Date.now() - sentAt >= 6000) {
        sentAt = Date.now();
        tries++;
        try {
          // a doua oară nu mai apăsăm POWER pe un televizor care încă se declară oprit: l-ar stinge la loc
          if (!woke || r.started !== false) {
            await r.wake();
            woke = true;
            await new Promise((res) => setTimeout(res, 1500));
          }
          await r.launch('trully://open');
          log(tr("comanda de deschidere trimisă spre {} (încercarea {})", device.name, tries));
        } catch (e) {
          log(tr("comanda de deschidere n-a ajuns la {}: {}", device.name, e.message));
          if (e.code === 'NOT_PAIRED' && !/ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH/.test(e.message)) notPaired = true;
          if (known.mac) wakeOnLan(known.mac, device.localAddress);
        }
      }
      await new Promise((res) => setTimeout(res, 1000));
    }
  } finally {
    r.close();
  }
  if (await ping()) return answered();
  throw new Error(notPaired
    ? tr("Ca Trully să poată aprinde televizorul și deschide aplicația, asociază telecomanda: Setări → Sunet → Asociază televizorul. Până atunci, deschide aplicația Trully de pe televizor.")
    : tr("Aplicația Trully de pe televizor nu a pornit. Verifică să fie aprins televizorul și deschide aplicația de pe el."));
}

function versionAtLeast(v, min) {
  const a = String(v || '0').split('.').map(Number);
  const b = min.split('.').map(Number);
  for (let i = 0; i < b.length; i++) if ((a[i] || 0) !== b[i]) return (a[i] || 0) > b[i];
  return true;
}
// După ce filmul a ajuns în aplicație: dacă tot nu e pe ecran (fără permisiunea „afișare peste alte aplicații”)
// sau televizorul e în standby, intervine telecomanda.
async function tvOnScreen(device) {
  await new Promise((res) => setTimeout(res, 1500));
  const info = await tvRequest(device, null, 'GET', '/info', null, 2500).catch(() => null);
  if (info && info.foreground === false) return tvAppToFront(device);
  if (!isRemotePaired(device.id)) return;
  const r = new (tvRemoteModule().TvRemote)(device.address, remoteIdentity());
  try {
    if ((await r.powerState()) === false) await r.wake();
  } finally {
    r.close();
  }
}
async function tvAppToFront(device) {
  const r = new (tvRemoteModule().TvRemote)(device.address, remoteIdentity());
  try {
    // televizorul poate fi în standby, cu aplicația încă răspunzând: întâi îl aprindem (dacă e deja aprins, nimic)
    await r.wake();
    await new Promise((res) => setTimeout(res, 1500));
    await r.launch('trully://open');
    for (let i = 0; i < 16; i++) {
      await new Promise((res) => setTimeout(res, 500));
      const st = await tvRequest(device, null, 'GET', '/info', null, 2500).catch(() => null);
      if (st && st.foreground !== false) return;
    }
    log(tr("aplicația Trully de pe {} nu a venit pe ecran", device.name));
  } catch (e) {
    // fără telecomanda asociată nu o putem aduce în față; filmul pornește oricum
    log(tr("nu am putut aduce aplicația Trully pe ecran: ") + e.message);
    if (e.code === 'NOT_PAIRED') send('toast', tr("Deschide aplicația Trully de pe televizor: filmul rulează în ea. Ca s-o deschid singur, asociază telecomanda din Setări → Sunet."));
  } finally {
    r.close();
  }
}
// Ce acceptă televizorul: sunetul trimis neschimbat la soundbar / receiver și cel decodat de el.
const tvCapsCache = new Map();
async function tvAppCaps(device) {
  const hit = tvCapsCache.get(device.id);
  if (hit && Date.now() - hit.at < 5 * 60000) return hit.caps;
  const caps = await tvRequest(device, tvAppToken(device), 'GET', '/info', null, 5000).catch(() => null);
  if (caps) tvCapsCache.set(device.id, { at: Date.now(), caps });
  return caps;
}
// Pista audio merge direct dacă televizorul o trimite mai departe sau o decodează; altfel o convertim
// în Dolby (Digital Plus dacă trece neschimbat spre soundbar, altfel Dolby Digital).
function tvAppAudioPlan(info, audioIndex, caps) {
  const a = info.audio[audioIndex];
  if (!a || !info.video || !caps) return null;
  const ok = new Set([...(caps.audioPassthrough || []), ...(caps.audioDecode || [])]);
  const name = { ac3: 'ac3', eac3: 'eac3', dts: /ma|hra|hi/i.test(a.profile || '') ? 'dtshd' : 'dts', truehd: 'truehd', mlp: 'truehd',
    aac: 'aac', opus: 'opus', flac: 'flac', mp3: 'mp3' }[a.codec] || a.codec;
  // DTS-HD are mereu nucleul DTS: merge dacă televizorul acceptă măcar DTS
  if (ok.has(name) || (name === 'dtshd' && ok.has('dts')) || ['pcm_s16le', 'pcm_s24le', 'vorbis'].includes(a.codec)) return null;
  const pass = new Set(caps.audioPassthrough || []);
  return { kind: 'prepare', target: pass.has('eac3') || ok.has('eac3') ? 'eac3' : 'ac3', videoCopy: true };
}
ipcMain.handle('tvapp:pairStart', async (_e, deviceId) => {
  const d = getDevice(deviceId);
  if (!d || !d.trullyTv) throw new Error(tr("Televizorul nu mai e în rețea"));
  await tvRequest(d, null, 'POST', '/pair/start', {});
  return { name: d.name };
});
ipcMain.handle('tvapp:pairFinish', async (_e, { deviceId, code }) => {
  const d = getDevice(deviceId);
  if (!d || !d.trullyTv) throw new Error(tr("Televizorul nu mai e în rețea"));
  try {
    const { token } = await tvRequest(d, null, 'POST', '/pair', { code: String(code || '').trim() });
    tvAppStore()[d.tvId] = secret.encrypt(token);
    store.save();
    rememberTvApp(d);
    tvCapsCache.delete(d.id);
    log(tr("aplicația Trully de pe {} e asociată", d.name));
    send('devices', deviceList());
    return true;
  } catch (e) {
    throw new Error(e.status === 403 ? tr("Cod greșit. Verifică cifrele de pe televizor.") : e.status === 410 ? tr("Codul a expirat. Cere unul nou.") : e.message);
  }
});

// Alegerile televizorului DLNA pe care rulează filmul; filmul repornește din același punct, cu noua alegere.
ipcMain.handle('dlna:prefs', async (_e, patch = {}) => {
  const d = cur.deviceId && getDevice(cur.deviceId);
  if (!d || !d.dlna) throw new Error(tr("Filmul nu rulează pe un televizor DLNA."));
  const next = { ...((store.data.dlnaPrefs || {})[d.id] || {}) };
  if (['separate', 'burn'].includes(patch.subs)) next.subs = patch.subs;
  if (['auto', 'yes', 'no'].includes(patch.hdr)) next.hdr = patch.hdr;
  store.data.dlnaPrefs = { ...(store.data.dlnaPrefs || {}), [d.id]: next };
  store.save();
  log(`DLNA ${d.name}: subtitrarea ${next.subs || 'auto'}, HDR ${next.hdr || 'auto'}`);
  if (cur.session && cur.info) {
    await play({ index: cur.index, deviceId: cur.deviceId, audioIndex: cur.audioIndex, subtitle: cur.subtitle, startAt: currentPosition() });
  }
  return dlnaPrefsFor(d);
});

// Setările sunetului direct: ieșirile audio văzute de mpv și ecranele.
ipcMain.handle('native:options', async () => {
  if (!nativeDevice()) return null;
  const { screen } = require('electron');
  const primary = screen.getPrimaryDisplay();
  return {
    devices: await audioDevices().catch(() => []),
    auto: await nativeAudioDevice().then((d) => (store.settings.nativeAudioDevice ? null : d)).catch(() => null),
    screens: screen.getAllDisplays().map((d, i) => ({
      id: String(d.id), primary: d.id === primary.id,
      label: tr("Ecranul {} · {}×{}", i + 1, Math.round(d.size.width * (d.scaleFactor || 1)), Math.round(d.size.height * (d.scaleFactor || 1))) + (d.id === primary.id ? tr(" (principal)") : ''),
    })),
  };
});
async function setSubtitle(id) {
  if (!cur.info || !cur.session || cur.loading) return;
  const prev = (cur.choices || []).find((c) => c.id === cur.subtitle) || {};
  const next = (cur.choices || []).find((c) => c.id === id) || { id: 'none' };
  // OCR încă nefăcut: îl pornim în fundal și, când e gata, reîncărcăm din poziția curentă.
  if (next.kind === 'ocr' && !next.cached) {
    const info = cur.info;
    runOcr(info, next.index).then(() => {
      if (cur.info && cur.info.file === info.file) {
        return play({ index: cur.index, deviceId: cur.deviceId, audioIndex: cur.audioIndex, subtitle: id, startAt: currentPosition() });
      }
    }).catch(() => {});
    send('nowPlaying', nowPlaying()); // selectorul revine la pista curentă până termină OCR
    return;
  }
  // Subtitrările imagine sunt arse în video, deci schimbarea lor cere repornirea fluxului (la fel pe DLNA, unde le desenăm pe toate).
  if (prev.kind === 'image' || next.kind === 'image' || (getDevice(cur.deviceId) || {}).dlna) {
    return play({ index: cur.index, deviceId: cur.deviceId, audioIndex: cur.audioIndex, subtitle: id, startAt: currentPosition() });
  }
  const { session, token, item } = cur;
  cur.subtitlePicked = true;
  if (next.trackId) await item.subs.get(next.trackId)();
  if (cur.session !== session || cur.token !== token || cur.loading) return;
  await session.setTracks(next.trackId ? [next.trackId] : [], textTrackStyle());
  if (cur.session !== session || cur.token !== token) return;
  cur.subtitle = next.id;
  send('nowPlaying', nowPlaying());
}

ipcMain.handle('subtitle:offset', (_e, offset) => {
  if (!cur.info) return;
  cur.subOffset = Math.round(offset * 10) / 10;
  const key = subOffsetKey(cur.info.file, (cur.choices || []).find((c) => c.id === cur.subtitle));
  const saved = { ...(store.data.subOffsets || {}) };
  if (cur.subOffset) saved[key] = cur.subOffset; else delete saved[key];
  store.data.subOffsets = saved;
  store.save();
  // TV-ul nu reîncarcă singur fișierul VTT, așa că reîncărcăm din poziția curentă.
  return play({ index: cur.index, deviceId: cur.deviceId, audioIndex: cur.audioIndex, subtitle: cur.subtitle, startAt: currentPosition() });
});

ipcMain.handle('subtitle:pick', async () => {
  if (!cur.info) return;
  const r = await dialog.showOpenDialog(win, {
    properties: ['openFile'], filters: [{ name: tr("Subtitrări"), extensions: media.SUB_EXT.map((e) => e.slice(1)) }],
  });
  if (r.canceled) return;
  const p = r.filePaths[0];
  const extra = [...(cur.extraSubs || []).filter((e) => e.path !== p), { path: p, name: path.basename(p), language: '' }];
  const choices = subtitleChoices(cur.info, extra);
  const id = choices.find((c) => c.path === p).id;
  return play({ index: cur.index, deviceId: cur.deviceId, audioIndex: cur.audioIndex, subtitle: id, startAt: currentPosition(), extraSubs: extra });
});

ipcMain.handle('subtitle:style', async () => {
  if (cur.session && cur.info) {
    const c = (cur.choices || []).find((x) => x.id === cur.subtitle) || {};
    // înălțimea e în fișierul VTT pe Chromecast și în fereastra Trully: îl reîncărcăm din poziția curentă
    const d = getDevice(cur.deviceId) || {};
    const pos = store.settings.subPosition || 0;
    if (c.trackId && !d.trullyTv && !d.native && (cur.subPositionLoaded || 0) !== pos) {
      return play({ index: cur.index, deviceId: cur.deviceId, audioIndex: cur.audioIndex, subtitle: cur.subtitle, startAt: currentPosition() });
    }
    await cur.session.setTracks(c.trackId ? [c.trackId] : [], textTrackStyle());
  }
});

const SAFE_SETTINGS = ['sleepTvOff', 'subPosition', 'nativeAudioDevice', 'nativeScreen', 'maxHeight', 'forceTranscode', 'subSize', 'subBackground', 'subColor', 'lastDevice', 'osApiKey', 'subLanguages', 'copyVideo', 'hwDecode', 'audioSystem', 'tvCaps', 'autoSubs', 'tmdbKey',
  'torrentEncryption', 'torrentStealth', 'torrentVpnOnly', 'torrentDownLimit', 'torrentUpLimit', 'audioLang', 'audioClarity', 'torrentCleanOnQuit', 'magnetLinks', 'theme', 'keepInTray', 'openAtLogin'];
ipcMain.handle('settings:set', (_e, patch) => {
  const clean = Object.fromEntries(Object.entries(patch || {}).filter(([k]) => SAFE_SETTINGS.includes(k)));
  // sunetul se alege pentru televizorul selectat
  if ('audioSystem' in clean) {
    const v = ['stereo', 'dd', 'ddp'].includes(clean.audioSystem) ? clean.audioSystem : 'stereo';
    const target = clean.lastDevice || store.settings.lastDevice;
    if (audioSystemFor(target) !== v) cancelDolbyUpgrade();
    if (target && target !== 'local' && target !== 'native') store.setSettings({ audioByDevice: { ...audioMap(), [audioKey(target)]: v } });
    delete clean.audioSystem;
  }
  if ('audioLang' in clean && !/^[a-z]{0,3}$/.test(clean.audioLang)) delete clean.audioLang;
  const clarityChanged = 'audioClarity' in clean && clean.audioClarity !== store.settings.audioClarity;
  if (clarityChanged) {
    media.setClarity(clean.audioClarity);
    // fluxul convertit se reface din poziția curentă
    if (cur.info && ['hls', 'copy', 'ts'].includes(cur.mode) && !cur.loading) {
      setImmediate(() => play({ index: cur.index, deviceId: cur.deviceId, audioIndex: cur.audioIndex, subtitle: cur.subtitle, startAt: currentPosition(), extraSubs: cur.extraSubs }).catch((e) => log(tr("eroare: ") + e.message)));
    }
  }
  // și „ce știe televizorul” se alege pentru televizorul selectat
  if ('tvCaps' in clean) {
    const v = ['yes', 'no'].includes(clean.tvCaps) ? clean.tvCaps : 'auto';
    const target = clean.lastDevice || store.settings.lastDevice;
    if (tvCapsFor(target) !== v) cancelDolbyUpgrade();
    if (target && target !== 'local' && target !== 'native') store.setSettings({ tvCapsByDevice: { ...tvCapsMap(), [audioKey(target)]: v } });
    delete clean.tvCaps;
  }
  if ('torrentEncryption' in clean && !['prefer', 'require', 'off'].includes(clean.torrentEncryption)) delete clean.torrentEncryption;
  if ('theme' in clean && !['classic', 'neon', 'grid', 'galaxy'].includes(clean.theme)) delete clean.theme;
  if (['maxHeight', 'forceTranscode', 'copyVideo', 'audioSystem', 'tvCaps'].some(
    (key) => Object.hasOwn(clean, key) && clean[key] !== store.settings[key],
  )) cancelDolbyUpgrade();
  const saved = store.setSettings(clean);
  if (torrents && ('torrentDownLimit' in clean || 'torrentUpLimit' in clean)) {
    torrents.setLimits(store.settings.torrentDownLimit, store.settings.torrentUpLimit);
  }
  if (torrents && ('torrentEncryption' in clean || 'torrentStealth' in clean)) torrents.configure(torrentPrivacy()).catch((e) => log(e.message));
  if ('magnetLinks' in clean) applyMagnetHandler();
  if ('openAtLogin' in clean) applyOpenAtLogin();
  return publicSettings(saved);
});
ipcMain.handle('vpn:status', () => activeVpn());

// ---------- Despre ----------
// installerele stau în repo-uri separate, doar cu release-uri; „latest” duce mereu la ultima versiune
const RELEASES = { app: 'https://github.com/cyberther/Trully-Releases/releases/latest', tv: 'https://github.com/cyberther/Trully-TV-Releases/releases/latest' };
function vendorVersion(name) {
  for (const dir of [process.resourcesPath && path.join(process.resourcesPath, name), path.join(__dirname, '..', 'vendor', name)]) {
    try { if (dir) return fs.readFileSync(path.join(dir, 'VERSION'), 'utf8').trim(); } catch (_) {}
  }
  return null;
}
// Versiunile tuturor părților: Trully, aplicația de pe televizoarele asociate, telecomanda, componentele.
async function aboutInfo() {
  const tvs = deviceList().filter((d) => d.trullyTv && d.paired);
  const tvApps = await Promise.all(tvs.map(async (d) => {
    const info = await tvRequest(d, null, 'GET', '/info', null, 2500).catch(() => null);
    return { name: d.name, version: info && info.version, android: info && info.android };
  }));
  return {
    version: app.getVersion(), tvApps,
    phone: { url: server && server.port ? phoneUrl() : null },
    parts: { ffmpeg: vendorVersion('ffmpeg'), mpv: vendorVersion('mpv'), electron: process.versions.electron, chromium: process.versions.chrome },
    releases: RELEASES,
  };
}
ipcMain.handle('about:info', () => aboutInfo());
ipcMain.handle('about:open', (_e, which) => { if (RELEASES[which]) shell.openExternal(RELEASES[which]); });
// Tokenurile nu pleacă spre interfață.
// audioSystem: cel al televizorului selectat (interfața arată și schimbă setarea lui)
function publicSettings(s) {
  const { osToken, remoteToken, audioByDevice, ...rest } = s;
  return { ...rest, audioSystem: audioSystemFor(s.lastDevice), tvCaps: tvCapsFor(s.lastDevice) };
}

// ---------- Telecomanda de pe telefon ----------
// O pagină servită de Trully în rețeaua locală, la http://<IP>:47821/r/<cod secret>/.
// Codul (128 de biți) se păstrează între porniri; „Schimbă linkul” îl înlocuiește.
const PHONE_PORT = 47821;
const PHONE_PAGES = {
  'index.html': 'text/html; charset=utf-8', 'remote.css': 'text/css; charset=utf-8', 'remote.js': 'text/javascript; charset=utf-8',
  'manifest.webmanifest': 'application/manifest+json; charset=utf-8', 'icon-192.png': 'image/png', 'icon-512.png': 'image/png',
  'sw.js': 'text/javascript; charset=utf-8',
};
// textele paginii, traduse la servire
const PHONE_TEXT = ['Sari peste intro', 'Episodul anterior', 'Înapoi 10 secunde', 'Redă sau pauză', 'Înainte 30 de secunde', 'Episodul următor',
  'Mai încet', 'Mai tare', 'Fără sunet', 'Mut', 'Subtitrare', 'Oprește', 'Nu rulează nimic acum.', 'Continuă', 'Poziție',
  'Nu mă pot conecta la Trully. Verifică să fie pornit și pe aceeași rețea Wi-Fi.',
  'Oprire automată', 'Oprită', 'Peste 15 min', 'Peste 30 min', 'Peste 60 min', 'Peste 90 min', 'La final',
  'Pune telecomanda pe ecranul de start', 'Din meniul browserului alege „Adaugă pe ecranul de start”.',
  'Apasă pe butonul Partajează, apoi „Adaugă pe ecranul principal”.', 'Închide', 'Telecomanda Trully',
  'Acum', 'Bibliotecă', 'Caută', 'Seriale', 'Filme', 'Înapoi', 'Nimic nu se potrivește.', 'Sezonul',
  'Niciun torrent încă. Lipește mai sus un link magnet.', 'Lipește un link magnet', 'Stinge și televizorul', 'Torrente', 'Deschide',
  'Se descarcă', 'Descărcat', 'Rulează acum', 'Caut surse…', 'Trimite pe', 'Alege televizorul', 'Descarcă', 'Oprește descărcarea'];

function phoneToken() {
  if (!/^[0-9a-f]{32}$/.test(store.settings.remoteToken || '')) store.setSettings({ remoteToken: require('crypto').randomBytes(16).toString('hex') });
  return store.settings.remoteToken;
}

// adresa calculatorului din aceeași rețea cu televizoarele (nu un adaptor virtual)
function lanAddress() {
  const tv = discovery && discovery.list().find((d) => d.address && d.address !== '127.0.0.1');
  return localAddressFor(tv ? tv.address : null);
}
// după nume (trully.local), nu după IP: routerul poate da calculatorului alt IP
function phoneUrl() { return `http://${LOCAL_NAME}:${server.phonePort}/r/${phoneToken()}/`; }
function phoneIpUrl() { return `http://${lanAddress()}:${server.phonePort}/r/${phoneToken()}/`; }

function phoneContinue() {
  const lib = libraryView();
  const items = [];
  for (const sr of lib.series) {
    if (sr.next && sr.lastActivity && sr.watchedCount < sr.episodes.length) {
      items.push({ at: sr.lastActivity, file: sr.next.file, title: sr.title, detail: [sr.next.code, sr.next.epTitle].filter(Boolean).join(' · ') });
    }
  }
  for (const m of lib.movies) {
    if (m.position && !m.watched) items.push({ at: m.lastAt || 0, file: m.file, title: m.title, detail: tr("rămas la {}", fmtTime(m.position)) });
  }
  return items.sort((a, b) => b.at - a.at).slice(0, 6).map(({ at, ...rest }) => rest);
}
const fmtTime = (sec) => {
  sec = Math.floor(sec || 0);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), x = sec % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0');
};

function phoneState() {
  const np = nowPlaying();
  const st = cur.status || {};
  const device = getDevice(cur.deviceId || store.settings.lastDevice);
  let now = null;
  if (np) {
    const e = np.entry || {};
    const playing = ['PLAYING', 'BUFFERING'].includes(st.playerState);
    const label = { PLAYING: tr("În redare"), PAUSED: tr("Pe pauză"), BUFFERING: tr("Se încarcă"), IDLE: tr("Oprit") }[st.playerState] || '';
    const intro = introNow();
    now = {
      file: np.file,
      title: e.kind === 'episode' ? e.series : (e.title || np.name),
      subtitle: e.kind === 'episode' ? [e.code, e.epTitle].filter(Boolean).join(' · ') : (e.year ? String(e.year) : ''),
      position: currentPosition(), duration: np.duration || 0, playing,
      stateLabel: label, message: cur.loading ? tr("Se încarcă…") : '',
      hasPrev: cur.index > 0, hasNext: cur.index + 1 < queue.length,
      muted: !!(cur.volume && cur.volume.muted),
      subtitles: np.subtitles, subtitleId: np.subtitle,
      intro: intro ? { label: tr("Sari peste intro") } : null,
      next: nextPromptView() ? { ...nextPromptView(), cancel: tr("Anulează") } : null,
      sleep: sleepState(), isEpisode: e.kind === 'episode',
      sleepTvOff: !!store.settings.sleepTvOff, canTvOff: canTvOff(cur.deviceId),
    };
  }
  return {
    lang: store.settings.language || 'ro', theme: store.settings.theme || 'classic', version: app.getVersion(), device: device ? device.name : '', deviceId: device ? device.id : null,
    devices: phoneDevices(), now, continue: phoneContinue(), lan: lanAddress() + ':' + server.phonePort,
  };
}

// Dispozitivele pe care le poate alege telefonul (cele neasociate se asociază din Trully, de pe calculator).
function phoneDevices() {
  return deviceList().map((d) => (d.trullyTv && !d.paired && d.castId ? { ...getDevice(d.castId), id: d.castId } : d))
    .filter((d) => d && !(d.trullyTv && !d.paired)).map((d) => ({
    id: d.id, name: d.name,
    kind: d.local ? tr("Fereastra Trully de pe calculator") : d.native ? tr("Calculator · sunet direct spre receiver")
      : d.trullyTv ? (d.castId ? tr("Aplicația Trully · altfel Chromecast") : d.sleeping ? tr("Aplicația Trully · o pornesc la redare") : tr("Aplicația Trully de pe televizor"))
        : d.dlna ? tr("Televizor DLNA") : d.group ? tr("Grup de boxe") : 'Chromecast',
  }));
}
async function phoneCommand({ action, value } = {}) {
  const allowed = ['play', 'pause', 'skip', 'seek', 'next', 'prev', 'stop', 'volumeStep', 'mute', 'subtitle', 'playFile', 'skipIntro', 'nextNow', 'nextCancel', 'sleep',
    'sleepTvOff', 'playTorrent', 'openTorrent', 'device', 'torrentDownload'];
  if (!allowed.includes(action)) return phoneState();
  try {
    if (action === 'playFile') {
      // doar fișiere din bibliotecă
      if (typeof value === 'string' && library.files.includes(value)) {
        await playFile({ file: value, deviceId: cur.deviceId || store.settings.lastDevice || 'local' });
      }
    } else if (action === 'subtitle') {
      await setSubtitle(String(value));
    } else if (action === 'nextNow') {
      await nextEpisodeNow();
    } else if (action === 'nextCancel') {
      cancelNextPrompt();
    } else if (action === 'skipIntro') {
      await skipIntro();
    } else if (action === 'device') {
      // alt televizor: îl ținem minte pentru redare și, dacă rulează ceva, mutăm filmul acolo
      if (typeof value === 'string' && phoneDevices().some((d) => d.id === value)) {
        store.setSettings({ lastDevice: value });
        send('settings', publicSettings(store.settings));
        if (cur.info && cur.deviceId !== value) moveTo(value).catch((e) => log(tr("telecomanda telefon: ") + e.message));
      }
    } else if (action === 'sleepTvOff') {
      store.setSettings({ sleepTvOff: !!value });
      send('settings', publicSettings(store.settings));
    } else if (action === 'playTorrent') {
      const v = value || {};
      if (typeof v.infoHash === 'string' && savedTorrents().some((x) => x.infoHash === v.infoHash) && Number.isInteger(v.index)) {
        playTorrent({ infoHash: v.infoHash, index: v.index, deviceId: cur.deviceId || store.settings.lastDevice || 'local' })
          .catch((e) => log(tr("telecomanda telefon: ") + e.message));
      }
    } else if (action === 'torrentDownload') {
      const v = value || {};
      if (typeof v.infoHash === 'string' && Number.isInteger(v.index)) {
        try { await (v.on ? downloadTorrentFile(v) : stopTorrentFile(v)); }
        catch (e) { return { ...phoneState(), error: e.message }; }
      }
    } else if (action === 'openTorrent') {
      // de pe telefon doar linkuri magnet (nu căi de fișiere de pe calculator)
      if (typeof value === 'string' && /^magnet:\?/i.test(value.trim()) && value.length < 12000) {
        try { await openTorrentSource(value.trim()); }
        catch (e) { return { ...phoneState(), error: e.message }; }
      }
    } else if (action === 'sleep') {
      setSleep(value === 'episode' ? 'episode' : +value || null);
    } else if (action === 'volumeStep' && !isRemotePaired(cur.deviceId || store.settings.lastDevice)) {
      // fără telecomanda TV asociată: volumul Cast, în pași de 5%
      const level = Math.max(0, Math.min(1, ((cur.volume && cur.volume.level) || 0.5) + Math.sign(+value || 1) * 0.05));
      await control('volume', level);
    } else if (['skip', 'seek'].includes(action)) {
      if (Number.isFinite(+value)) await control(action, +value);
    } else {
      await control(action, value);
    }
  } catch (e) { log(tr("telecomanda telefon: ") + e.message); }
  await new Promise((r) => setTimeout(r, 250));
  return phoneState();
}

// Biblioteca pentru telefon: seriale (cu sezoane și episoade) și filme, fără date inutile.
function phoneLibrary() {
  const v = libraryView();
  const playing = cur.info && cur.info.file;
  const ep = (e) => ({
    file: e.file, code: e.code, title: e.epTitle || '', watched: !!e.watched,
    progress: e.position && e.duration ? Math.min(1, e.position / e.duration) : 0, playing: e.file === playing,
  });
  const series = v.series.map((sr) => {
    const seasons = [];
    for (const e of sr.episodes) {
      let g = seasons.find((x) => x.season === e.season);
      if (!g) { g = { season: e.season, episodes: [] }; seasons.push(g); }
      g.episodes.push(ep(e));
    }
    return {
      key: sr.key, title: (sr.meta && sr.meta.title) || sr.title, image: (sr.meta && sr.meta.image) || null,
      watched: sr.watchedCount, total: sr.episodes.length, started: !!sr.lastActivity,
      next: sr.next ? { ...ep(sr.next), resume: !!sr.next.position } : null, seasons,
    };
  });
  const movies = v.movies.map((m) => ({
    file: m.file, title: (m.meta && m.meta.title) || m.title, year: m.year || '', image: (m.meta && m.meta.image) || null,
    watched: !!m.watched, progress: m.position && m.duration ? Math.min(1, m.position / m.duration) : 0,
    resume: !!m.position, playing: m.file === playing,
  }));
  return { series, movies };
}
// Torrentele pentru telefon: lista și fișierele fiecăruia, fără căi de pe disc.
async function phoneTorrents() {
  const list = await torrentsView();
  return list.map((t) => ({
    infoHash: t.infoHash, title: t.title, kind: t.kind, seasons: t.seasons, next: t.next, length: t.length,
    active: t.active, watched: t.watchedCount, image: (t.meta && t.meta.image) || null,
    year: (t.meta && t.meta.year) || null,
    items: t.items.map((x) => ({
      index: x.index, code: x.code, title: x.title || x.name, season: x.season, kind: x.kind, length: x.length,
      downloaded: x.downloaded, downloading: x.downloading, background: x.background, watched: x.watched, playing: x.playing,
      progress: x.position && x.duration ? Math.min(1, x.position / x.duration) : 0,
    })),
  }));
}
async function phoneImage(id) {
  const p = tmdb && tmdb.imagePath(id);
  return p ? fs.promises.readFile(p) : null;
}

const phoneArtCache = new Map();
async function phoneArt() {
  if (!cur.info || !cur.info.video) return null;
  // cadru fix (ca în bibliotecă): imaginea nu se schimbă cât rulează filmul
  const t = Math.round(Math.min(600, (cur.info.duration || 600) * 0.12));
  const key = cur.info.file + '|' + t;
  if (!phoneArtCache.has(key)) {
    phoneArtCache.set(key, await media.thumbnail(cur.info.file, Math.min(t, Math.max(0, (cur.info.duration || t) - 5)), 640, !!cur.info.video.hdr, true));
    if (phoneArtCache.size > 20) phoneArtCache.delete(phoneArtCache.keys().next().value);
  }
  return phoneArtCache.get(key);
}

function phoneRemote() {
  return {
    token: phoneToken,
    page: (name) => {
      if (!PHONE_PAGES[name]) return null;
      if (name.endsWith('.png')) return { body: fs.readFileSync(path.join(__dirname, 'remote', name)), type: PHONE_PAGES[name] };
      let body = fs.readFileSync(path.join(__dirname, 'remote', name), 'utf8');
      if (name === 'manifest.webmanifest') body = body.split('Telecomanda Trully').join(tr('Telecomanda Trully'));
      if (name === 'index.html') {
        // cele mai lungi întâi: „Oprește descărcarea” înainte de „Oprește”
        for (const text of [...PHONE_TEXT].sort((x, y) => y.length - x.length)) body = body.split(text).join(tr(text));
        body = body.replace('<html lang="ro">', `<html lang="${store.settings.language || 'ro'}">`);
      }
      return { body, type: PHONE_PAGES[name] };
    },
    state: phoneState,
    command: phoneCommand,
    art: phoneArt,
    seen: phoneSeen,
    library: phoneLibrary,
    torrents: phoneTorrents,
    image: phoneImage,
  };
}

// Primul semn de la un telefon (după ce s-a deschis fereastra cu codul): îi spunem interfeței.
let phoneWaiting = false;
function phoneSeen(address) {
  if (!phoneWaiting) return;
  phoneWaiting = false;
  log(tr("telefon conectat: {}", String(address || '').replace(/^::ffff:/, '')));
  send('phone:connected');
}
ipcMain.handle('phone:waiting', (_e, on) => { phoneWaiting = !!on; });

ipcMain.handle('phone:info', () => {
  const url = phoneUrl();
  const qr = require('qrcode-generator')(0, 'M');
  qr.addData(url);
  qr.make();
  return { url, ipUrl: phoneIpUrl(), qr: qr.createDataURL(6, 2), sameNetwork: !!(discovery && discovery.list().length) };
});
ipcMain.handle('phone:reset', () => {
  store.setSettings({ remoteToken: require('crypto').randomBytes(16).toString('hex') });
  return true;
});

ipcMain.handle('settings:language', (_e, language) => {
  if (!['ro', 'en', 'fr', 'it', 'es', 'ja'].includes(language)) return;
  const previous = store.settings.language;
  store.settings.language = language;
  try {
    store.flush();
  } catch (e) {
    store.settings.language = previous;
    throw e;
  }
  setLanguage(language);
  if (cur.info && cur.choices) {
    const labels = new Map(subtitleChoices(cur.info, cur.extraSubs).map(({ id, label }) => [id, label]));
    for (const choice of cur.choices) choice.label = labels.get(choice.id) || choice.label;
  }
});

// ---------- Previzualizare la derulare ----------

const thumbCache = new Map(); // `${file}|${t}` -> data URL
ipcMain.handle('thumb', async (_e, arg) => {
  const t = typeof arg === 'object' && arg ? arg.t : arg;
  if (!cur.info || !cur.info.video) return null;
  if (arg && arg.file && arg.file !== cur.info.file) return null;
  const key = cur.info.file + '|' + t;
  if (!thumbCache.has(key)) {
    const jpg = await media.thumbnail(cur.info.file, t, 320, !!(cur.info.video && cur.info.video.hdr), true);
    thumbCache.set(key, 'data:image/jpeg;base64,' + jpg.toString('base64'));
    if (thumbCache.size > 400) thumbCache.delete(thumbCache.keys().next().value);
  }
  return thumbCache.get(key);
});

// ---------- OpenSubtitles ----------

// ---------- Subtitrare automată de pe OpenSubtitles ----------
// Când filmul nu are subtitrare în prima limbă preferată, o căutăm după hash (potrivită exact cu fișierul)
// și o punem singuri. O singură încercare pe fișier în 7 zile, ca să nu consumăm descărcările zilnice.
const LANG_CODES = { ro: ['ro', 'rum', 'ron'], en: ['en', 'eng'], fr: ['fr', 'fre', 'fra'], de: ['de', 'ger', 'deu'], es: ['es', 'spa'], it: ['it', 'ita'], hu: ['hu', 'hun'] };
function hasSubtitleIn(info, extra, lang) {
  const codes = LANG_CODES[lang] || [lang];
  const ext = [...info.external, ...(extra || [])].some((e) => codes.some((c) => new RegExp('(^|[._\\s-])' + c + '([._\\s-]|$)', 'i').test(e.language || e.name || '')));
  const emb = info.subtitles.some((t) => (t.text || t.image) && codes.includes((t.language || '').toLowerCase()));
  return ext || emb;
}

// Fără potrivire după hash, acceptăm o subtitrare doar dacă e pentru același film: cuvintele din numele
// fișierului se regăsesc în titlul ei, iar anul (dacă îl știm) e același.
function sameTitle(parsed, item) {
  const norm = (t) => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const words = norm(parsed.query).split(' ').filter((w) => w.length > 1);
  if (!words.length) return false;
  const title = ' ' + norm(item.title) + ' ';
  const found = words.filter((w) => title.includes(' ' + w + ' ')).length;
  if (found / words.length < 0.8) return false;
  if (parsed.year && !title.includes(' ' + parsed.year + ' ')) return false;
  return true;
}

async function autoSubtitle(file, info, choices, token) {
  if (!store.settings.autoSubs || !opensubs.status().hasKey) return;
  const lang = (store.settings.subLanguages || 'ro').toLowerCase().split(/[\s,]+/).filter(Boolean)[0] || 'ro';
  if (hasSubtitleIn(info, cur.extraSubs, lang)) return;
  store.data.autoSubs ||= {};
  const last = store.data.autoSubs[file];
  if (last && Date.now() - last < 7 * 864e5) return;
  const r = await opensubs.search({ file, languages: lang });
  // notată abia acum: o pană de rețea nu trebuie să blocheze căutarea o săptămână
  store.data.autoSubs[file] = Date.now();
  store.save();
  // potrivirea exactă (hash) e sigură; altfel doar una făcută de oameni, nu tradusă automat
  // fără hash: dintre cele pentru același film, cea cu numele de versiune cel mai apropiat de fișier
  // (aceeași sursă — remux, bluray, web — înseamnă de obicei aceeași sincronizare), apoi cea mai descărcată
  const tokens = (t) => new Set(String(t || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1));
  const titleWords = tokens(`${r.parsed.query || ''} ${r.parsed.year || ''}`);
  const mine = new Set([...tokens(path.basename(file, path.extname(file)))].filter((w) => !titleWords.has(w)));
  const overlap = (x) => [...tokens(x.release)].filter((w) => mine.has(w)).length;
  const byName = r.items.filter((x) => x.language === lang && !x.machine && x.downloads >= 50 && sameTitle(r.parsed, x))
    .sort((a, b) => overlap(b) - overlap(a) || b.downloads - a.downloads);
  const best = r.items.find((x) => x.language === lang && x.hashMatch) || byName[0];
  if (!best) { log(tr("subtitrare automată: nimic în {} pentru {}", lang, path.basename(file))); return; }
  const dl = await opensubs.download({ fileId: best.fileId, videoFile: file, language: lang });
  const saved = await saveNextToVideo(file, lang, dl.ext, dl.buffer, path.join(app.getPath('userData'), 'subtitles'));
  infoCache.delete(file);
  log(tr("subtitrare automată: {} ({})", path.basename(saved), best.hashMatch ? tr("potrivită exact") : tr("după nume")));
  // dacă filmul rulează tot, trecem pe ea din același punct
  if (cur.token !== token || !cur.info || cur.info.file !== file) return;
  const extra = [...(cur.extraSubs || []).filter((e) => e.path !== saved), { path: saved, name: path.basename(saved), language: lang }];
  const fresh = subtitleChoices(await getInfo(file), extra);
  const id = fresh.find((c) => c.path === saved).id;
  send('toast', best.hashMatch
    ? tr("Am găsit pe OpenSubtitles subtitrare în {}, potrivită exact cu fișierul. O pornesc.", lang.toUpperCase())
    : tr("Am găsit pe OpenSubtitles subtitrare în {}. O pornesc; dacă nu e sincronizată, o poți potrivi din Sunet și subtitrare.", lang.toUpperCase()));
  await play({ index: cur.index, deviceId: cur.deviceId, audioIndex: cur.audioIndex, subtitle: id, startAt: currentPosition(), extraSubs: extra });
}

ipcMain.handle('os:status', () => opensubs.status());
ipcMain.handle('os:login', (_e, { username, password }) => opensubs.login(username, password).catch((e) => {
  log(tr("OpenSubtitles, autentificare: ") + e.message);
  throw e;
}));
ipcMain.handle('os:logout', () => opensubs.logout());
ipcMain.handle('os:search', async (_e, { file, query, languages }) => {
  const r = await opensubs.search({ file, query, languages });
  return { ...r, status: opensubs.status() };
});
ipcMain.handle('os:download', async (_e, { file, fileId, language }) => {
  const dl = await opensubs.download({ fileId, videoFile: file, language });
  const saved = await saveNextToVideo(file, language, dl.ext, dl.buffer, path.join(app.getPath('userData'), 'subtitles'));
  log(tr("subtitrare descărcată: {}", saved));
  infoCache.delete(file); // ca fișierul nou să apară în listă
  send('queue', queueView());
  // Dacă filmul rulează acum, trecem direct pe subtitrarea nouă.
  if (cur.info && cur.info.file === file) {
    const extra = [...(cur.extraSubs || []).filter((e) => e.path !== saved), { path: saved, name: path.basename(saved), language }];
    const choices = subtitleChoices(await getInfo(file), extra);
    const id = choices.find((c) => c.path === saved).id;
    await play({ index: cur.index, deviceId: cur.deviceId, audioIndex: cur.audioIndex, subtitle: id, startAt: currentPosition(), extraSubs: extra });
  }
  return { path: saved, status: opensubs.status() };
});

// ---------- Întârzierea sunetului (per dispozitiv) ----------
// Se aplică doar fluxurilor convertite de Trully (HLS). La redarea directă televizorul citește singur fișierul.
function audioDelayFor(deviceId) {
  const v = (store.settings.audioDelays || {})[deviceId || ''];
  return Number.isFinite(v) ? v : 0;
}
ipcMain.handle('audio:delay', async (_e, ms) => {
  const deviceId = cur.deviceId || store.settings.lastDevice;
  if (!deviceId) return;
  const value = Math.max(-2000, Math.min(2000, Math.round((+ms || 0) / 10) * 10));
  store.setSettings({ audioDelays: { ...(store.settings.audioDelays || {}), [deviceId]: value } });
  send('nowPlaying', nowPlaying());
  // fluxul convertit se reface din poziția curentă, cu noul decalaj
  if (cur.info && ['hls', 'copy', 'ts'].includes(cur.mode) && !cur.loading) {
    return play({ index: cur.index, deviceId: cur.deviceId, audioIndex: cur.audioIndex, subtitle: cur.subtitle, startAt: currentPosition(), extraSubs: cur.extraSubs });
  }
});

// ---------- Temporizator de oprire ----------
let sleepTimer = null; // { mode: 30 | 60 | 90 | 'episode', endsAt, timer }
function sleepState() { return sleepTimer ? { mode: sleepTimer.mode, endsAt: sleepTimer.endsAt || null } : null; }
function clearSleep() {
  if (sleepTimer && sleepTimer.timer) clearTimeout(sleepTimer.timer);
  sleepTimer = null;
}
function setSleep(mode) {
  clearSleep();
  if (mode === 'episode') sleepTimer = { mode };
  else if ([15, 30, 45, 60, 90, 120].includes(+mode)) {
    const ms = +mode * 60000;
    sleepTimer = { mode: +mode, endsAt: Date.now() + ms, timer: setTimeout(sleepFire, ms) };
  }
  if (sleepTimer) log(tr("temporizator: {}", mode === 'episode' ? tr("la finalul episodului") : tr("peste {} min", mode)));
  send('nowPlaying', nowPlaying());
  return sleepState();
}
async function sleepFire() {
  sleepTimer = null;
  if (!cur.info) return;
  const deviceId = cur.deviceId;
  send('toast', tr("Temporizatorul a oprit redarea. Noapte bună!"));
  await stopPlayback(false).catch((e) => log(e.message));
  if (store.settings.sleepTvOff) await tvStandby(deviceId);
}
// Stinge televizorul (standby) prin telecomanda Android TV, dacă e asociată. Pe calculator nu stingem nimic.
function canTvOff(deviceId) {
  const d = deviceId && getDevice(deviceId);
  return !!(d && !d.local && !d.native && isRemotePaired(deviceId));
}
async function tvStandby(deviceId) {
  const d = deviceId && getDevice(deviceId);
  if (!d || d.local || d.native) return;
  if (!canTvOff(deviceId)) {
    send('toast', tr("Nu am putut stinge televizorul: asociază telecomanda din Setări → Sunet."));
    return;
  }
  // televizorul închide aplicația abia după oprire; o mică pauză ca tasta să ajungă după
  await new Promise((r) => setTimeout(r, 1500));
  try { await remoteFor(deviceId).standby(); log(tr("televizorul {} e în standby", d.name)); }
  catch (e) {
    log(tr("nu am putut stinge televizorul: ") + e.message);
    if (e.code === 'NOT_PAIRED') {
      forgetRemote(deviceId);
      send('toast', tr("Televizorul nu mai recunoaște Trully ca telecomandă, așa că nu l-am putut stinge. Asociază-l din nou din Setări → Sunet."));
    }
  }
}
ipcMain.handle('sleep:set', (_e, mode) => setSleep(mode));

// ---------- Sari peste intro ----------
// Când pornește un episod, îl comparăm în fundal cu episoade vecine din același sezon (amprente audio,
// vezi intro.js). Rezultatul (sau „nimic”) se păstrează în intros.json, pentru ambele episoade.
const introLib = require('./intro');
let introData = null;
const introPrints = new Map(); // fișier -> amprentă (doar în sesiunea curentă)
const introQueue = [];
let introBusy = false;

function introStore() {
  if (!introData) {
    try { introData = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'intros.json'), 'utf8')); } catch (_) { introData = {}; }
  }
  return introData;
}
function saveIntros() {
  fs.promises.writeFile(path.join(app.getPath('userData'), 'intros.json'), JSON.stringify(introStore())).catch((e) => log(e.message));
}
function introFor(file) {
  const e = introStore()[file];
  return e && e.end ? { start: e.start, end: e.end } : null;
}
// butonul apare din intro până cu 3 s înainte de final
function introNow() {
  const it = cur.info && introFor(cur.info.file);
  if (!it || cur.loading) return null;
  const pos = currentPosition();
  return pos >= Math.max(0, it.start - 1) && pos < it.end - 3 ? it : null;
}
async function skipIntro() {
  const it = cur.info && introFor(cur.info.file);
  if (it) await control('seek', it.end);
}
ipcMain.handle('intro:skip', () => skipIntro());

// ---------- Episodul următor (când începe genericul de final) ----------
// Genericul: capitolul „Credits” din fișier, altfel după imagine (text pe negru, vezi intro.js).
// Rezultatul se păstrează în credits.json. Fără generic găsit, propunerea apare în ultimele 20 s.
const NEXT_COUNTDOWN = 10;
let creditsData = null;
const creditsQueue = [];
let creditsBusy = false;

function creditsStore() {
  if (!creditsData) {
    try { creditsData = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'credits.json'), 'utf8')); } catch (_) { creditsData = {}; }
  }
  return creditsData;
}
function saveCredits() {
  fs.promises.writeFile(path.join(app.getPath('userData'), 'credits.json'), JSON.stringify(creditsStore())).catch((e) => log(e.message));
}
// v2: luminozitatea se măsoară pe 8 biți (format=gray). Un „negăsit” fără v2 era pe măsurătoarea veche.
const CREDITS_VERSION = 2;
function creditsKnown(file) {
  const e = creditsStore()[file];
  return !!e && !(e.none && e.v !== CREDITS_VERSION);
}
function creditsFor(file) {
  const e = creditsStore()[file];
  return e && e.start ? { start: e.start } : null;
}
function chapterCredits(file) {
  return new Promise((resolve) => require('child_process').execFile(media.FFPROBE, ['-v', 'error', '-show_chapters', '-of', 'json', file],
    { windowsHide: true, maxBuffer: 8 << 20, timeout: 20000 }, (err, out) => {
      if (err) return resolve(null);
      try {
        const ch = (JSON.parse(out).chapters || []).find((c) => /credit|outro|end ?title|generic/i.test((c.tags && c.tags.title) || ''));
        resolve(ch ? Number(ch.start_time) : null);
      } catch (_) { resolve(null); }
    }));
}
function queueCredits(file) {
  const e = library.entry(file);
  if (!e || e.kind !== 'episode' || media.isStreaming(file) || torrentIncomplete(file) || creditsKnown(file) || creditsQueue.includes(file)) return;
  creditsQueue.push(file);
  runCreditsQueue();
}
async function runCreditsQueue() {
  if (creditsBusy) return;
  creditsBusy = true;
  try {
    while (creditsQueue.length) {
      const file = creditsQueue.shift();
      if (creditsKnown(file)) continue;
      let start = null, how = tr("capitol");
      try {
        start = await chapterCredits(file);
        if (start == null) {
          how = tr("imagine");
          const dur = library.duration(file) || (await media.probe(file)).duration;
          const span = Math.min(introLib.SCAN, dur);
          let r = introLib.creditsFromBrightness(await introLib.brightness(media.FFMPEG, file), span);
          // negăsit din cadrele cheie (pot fi foarte rare): o dată cu toate cadrele, ca înainte
          if (r == null) r = introLib.creditsFromBrightness(await introLib.brightness(media.FFMPEG, file, undefined, false), span);
          if (r != null) start = dur - span + r;
        }
      } catch (e) { log(tr("generic: ") + e.message); continue; }
      creditsStore()[file] = start != null ? { start: +start.toFixed(1), at: Date.now() } : { none: true, v: CREDITS_VERSION, at: Date.now() };
      saveCredits();
      if (start != null) log(tr("genericul din {} începe la {} ({})", path.basename(file), fmtClock(start), how));
    }
  } finally {
    creditsBusy = false;
  }
}
const fmtClock = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

function nextPromptView() {
  const p = cur.nextPrompt;
  return p ? { seconds: Math.max(0, Math.ceil(p.remaining)), label: p.label } : null;
}
function setNextPrompt(p) {
  if (!p && !cur.nextPrompt) return;
  cur.nextPrompt = p;
  send('nextPrompt', nextPromptView());
}
// La fiecare stare: de la începutul genericului, „Episodul următor” cu numărătoare (10 s cât rulează filmul).
function checkNextPrompt(st) {
  const file = cur.info && cur.info.file;
  const nextQ = queue[cur.index + 1];
  const e = file && library.entry(file);
  const dur = (st.media && st.media.duration) || (cur.info && cur.info.duration) || 0;
  const pos = st.currentTime || 0;
  // cu temporizatorul „după episodul ăsta”, nu trecem mai departe
  if (!nextQ || !e || e.kind !== 'episode' || !dur || cur.loading || (sleepTimer && sleepTimer.mode === 'episode')) return setNextPrompt(null);
  if (!creditsKnown(file) && dur - pos < 600) queueCredits(file);
  const c = creditsFor(file);
  const at = c ? c.start : dur - 20;
  if (pos < at - 2) { if (cur.nextDismissed === file) cur.nextDismissed = null; return setNextPrompt(null); }
  if (cur.nextDismissed === file || pos >= dur - 0.5 || st.playerState === 'IDLE') return setNextPrompt(null);
  const now = Date.now();
  let p = cur.nextPrompt;
  if (!p || p.file !== file) {
    const ne = library.entry(nextQ.file);
    p = { file, remaining: NEXT_COUNTDOWN, tick: now, label: ne && ne.kind === 'episode' ? tr("Episodul următor · {}", ne.code) : tr("Episodul următor") };
  } else {
    if (st.playerState === 'PLAYING') p.remaining -= (now - p.tick) / 1000;
    p.tick = now;
  }
  if (p.remaining <= 0) return nextEpisodeNow();
  setNextPrompt(p);
}
// Episodul curent e văzut: din generic, sau aproape de final, trecerea la următorul îl marchează așa.
function finishCurrent() {
  if (!cur.info) return;
  store.setPosition(cur.info.file, cur.info.duration, cur.info.duration);
  cur.finishedFile = cur.info.file;
}
// Suntem în genericul de final? (genericul găsit; altfel ultimele 7% din episod sau ultimele 20 s)
function inCredits() {
  const file = cur.info && cur.info.file;
  const st = cur.status;
  const dur = (st && st.media && st.media.duration) || (cur.info && cur.info.duration) || 0;
  const pos = (st && st.currentTime) || 0;
  if (!file || !dur || !pos) return false;
  const c = creditsFor(file);
  return c ? pos >= c.start - 2 : pos >= Math.min(dur - 20, dur * 0.93);
}
function nextEpisodeNow() {
  if (!cur.info || cur.index + 1 >= queue.length) return null;
  cur.nextDismissed = cur.info.file;
  setNextPrompt(null);
  finishCurrent(); // văzut
  log(tr("episodul următor"));
  return play({ index: cur.index + 1, deviceId: cur.deviceId, startAt: 0 }).catch((e) => log(e.message));
}
function cancelNextPrompt() {
  if (cur.info) cur.nextDismissed = cur.info.file;
  setNextPrompt(null);
  pushTvPrompt();
}
ipcMain.handle('next:now', () => nextEpisodeNow());
ipcMain.handle('next:cancel', () => cancelNextPrompt());

// Ce scrie sus pe ecranul televizorului: serialul și episodul (cu numele de la TMDB, dacă le știm), sau filmul.
function tvHeading(file) {
  const e = library.entry(file);
  if (e.kind === 'episode') {
    const show = tmdb && tmdb.enabled ? tmdb.cachedShow(e.series) : null;
    const ep = show ? tmdb.cachedEpisode(show.id, e.season, e.episode) : null;
    const name = (ep && ep.title) || e.epTitle || '';
    return { heading: (show && show.title) || e.series, subheading: [e.code, name].filter(Boolean).join(' · ') };
  }
  const m = tmdb && tmdb.enabled ? tmdb.cachedMovie(e.title, e.year) : null;
  return { heading: (m && m.year) || (e.year ? String(e.year) : ''), subheading: (m && m.title) || e.title || path.basename(file) };
}

// Aplicația de pe televizor arată singură butoanele: îi spunem doar ce și când (o dată pe schimbare).
let tvPromptSent = '';
function pushTvPrompt() {
  const s = cur.session;
  if (!s || s.closed || typeof s.prompt !== 'function') { tvPromptSent = ''; return; }
  const it = introNow();
  const next = nextPromptView();
  const file = cur.info && cur.info.file;
  const nextQ = queue[cur.index + 1];
  const nextInfo = next && nextQ ? tvHeading(nextQ.file) : null;
  const nextCode = nextQ && library.entry(nextQ.file).code;
  const credits = file && creditsFor(file);
  const want = {
    intro: it ? { label: tr("Sari peste intro"), to: it.end } : null,
    next: next ? {
      label: next.label, seconds: next.seconds, cancel: tr("Rămân aici"), play: tr("Redă acum"),
      heading: nextCode ? tr("Urmează · {}", nextCode) : tr("Urmează"),
      title: nextInfo ? nextInfo.subheading.replace(/^S\d+E\d+ · /, '') : '',
    } : null,
    // pe bară: unde sunt intro-ul și genericul; butoanele ⏮ ⏭ doar când există episodul
    marks: { intro: file ? introFor(file) : null, credits: credits ? credits.start : null },
    nav: { prev: cur.index > 0, next: cur.index + 1 < queue.length },
  };
  const key = JSON.stringify(want);
  if (key === tvPromptSent) return;
  tvPromptSent = key;
  s.prompt(want).catch(() => { tvPromptSent = ''; });
}
// apăsat pe telecomanda televizorului
function tvButtonRequest(r) {
  if (r === 'prev') control('prev').catch((e) => log(e.message));
  else if (r === 'next') (cur.nextPrompt ? nextEpisodeNow() : control('next').catch((e) => log(e.message)));
  else if (r === 'nextCancel') cancelNextPrompt();
}

async function introPrint(file) {
  if (!introPrints.has(file)) {
    const pcm = await introLib.decode(media.FFMPEG, file);
    introPrints.set(file, introLib.fingerprint(pcm));
    if (introPrints.size > 12) introPrints.delete(introPrints.keys().next().value);
  }
  return introPrints.get(file);
}

// un episod din torrent încă nedescărcat complet: FFmpeg nu-l poate citi (date lipsă)
function torrentRef(file) {
  for (const e of savedTorrents()) {
    for (const f of e.files || []) if (path.join(torrentDir(), f.path) === file) return { infoHash: e.infoHash, index: f.index };
  }
  return null;
}
function torrentIncomplete(file) {
  for (const e of savedTorrents()) {
    for (const f of e.files || []) if (path.join(torrentDir(), f.path) === file) return !((e.progress || {})[f.index] >= 1);
  }
  return false;
}
function queueIntro(file) {
  const e = library.entry(file);
  if (!e || e.kind !== 'episode' || media.isStreaming(file) || torrentIncomplete(file) || introStore()[file] || introQueue.includes(file)) return;
  introQueue.push(file);
  runIntroQueue();
}

async function runIntroQueue() {
  if (introBusy) return;
  introBusy = true;
  try {
    while (introQueue.length) {
      const file = introQueue.shift();
      if (introStore()[file]) continue;
      const me = library.entry(file);
      // episoade din același sezon, cele mai apropiate întâi
      const sib = library.files.map((x) => library.entry(x))
        .filter((x) => x.kind === 'episode' && x.file !== file && x.series.toLowerCase() === me.series.toLowerCase() && x.season === me.season)
        .sort((a, b) => Math.abs(a.episode - me.episode) - Math.abs(b.episode - me.episode)).slice(0, 3);
      if (!sib.length) continue;
      let found = null;
      try {
        const a = await introPrint(file);
        for (const other of sib) {
          const r = introLib.commonSegment(a, await introPrint(other.file));
          if (r) { found = { r, other }; break; }
        }
      } catch (e) { log(tr("intro: ") + e.message); continue; }
      const data = introStore();
      if (found) {
        data[file] = { ...found.r.a, at: Date.now() };
        if (!data[found.other.file] || !data[found.other.file].end) data[found.other.file] = { ...found.r.b, at: Date.now() };
        log(tr("intro găsit în {}: {}–{} s", path.basename(file), Math.round(found.r.a.start), Math.round(found.r.a.end)));
      } else data[file] = { none: true, at: Date.now() };
      saveIntros();
      if (cur.info && cur.info.file === file) send('nowPlaying', nowPlaying());
    }
  } finally {
    introBusy = false;
  }
}
