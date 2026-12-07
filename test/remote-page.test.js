// Pagina telecomenzii de pe telefon, încărcată cu un DOM simulat: ce cereri pleacă atunci când se aprinde ecranul.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = fs.readFileSync(path.join(__dirname, '../src/remote/remote.js'), 'utf8');

function element() {
  return {
    hidden: true, textContent: '', value: '', src: '', dataset: {}, style: { setProperty() {} },
    classList: { toggle() {}, add() {}, remove() {} },
    setAttribute() {}, append() {}, appendChild() {}, addEventListener() {},
  };
}

// withEventSource: telefon nou (conexiune deschisă) sau vechi (întrebări repetate)
function loadPage({ withEventSource }) {
  const els = {};
  const listeners = {};
  const timers = [];
  const requests = [];
  const document = {
    hidden: false,
    documentElement: { dataset: {} },
    activeElement: null,
    getElementById: (id) => (els[id] ||= element()),
    querySelectorAll: () => [],
    createElement: () => element(),
    addEventListener: (type, fn) => (listeners[type] ||= []).push(fn),
  };
  const ctx = {
    document,
    location: { pathname: '/r/secret/', origin: 'http://192.168.1.10:47821', host: '192.168.1.10:47821', port: '47821', hostname: '192.168.1.10' },
    navigator: { userAgent: 'test' },
    localStorage: { getItem: () => null, setItem() {} },
    matchMedia: () => ({ matches: false }),
    AbortSignal: { timeout: () => undefined },
    fetch: async (url) => { requests.push(String(url)); return { ok: true, json: async () => ({}), text: async () => '[]' }; },
    setTimeout: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; },
    clearTimeout: (t) => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); },
    scrollTo() {},
  };
  if (withEventSource) ctx.EventSource = class { close() {} };
  ctx.window = ctx;
  vm.runInNewContext(SRC, ctx);
  const wake = async () => {
    document.hidden = false;
    for (const fn of listeners.visibilitychange || []) fn();
    for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
  };
  return { el: document.getElementById, timers, requests, wake };
}

test('telefon cu conexiune deschisă: aprinderea ecranului nu pornește întrebări repetate', async () => {
  const p = loadPage({ withEventSource: true });
  for (let i = 0; i < 3; i++) await p.wake();
  assert.deepStrictEqual(p.requests.filter((u) => u.endsWith('/state')), []);
  assert.deepStrictEqual(p.timers.filter((t) => t.fn.name === 'poll'), []);
});

test('telefon vechi (fără conexiune deschisă): o singură buclă de întrebări, oricâte aprinderi', async () => {
  const p = loadPage({ withEventSource: false });
  for (let i = 0; i < 3; i++) await p.wake();
  assert.strictEqual(p.timers.filter((t) => t.fn.name === 'poll').length, 1);
});

test('pe fila Torrente, aprinderea ecranului reia progresul descărcării', async () => {
  const p = loadPage({ withEventSource: true });
  p.el('torView').hidden = false; // fila Torrente e deschisă
  await p.wake();
  assert.ok(p.requests.some((u) => u.endsWith('/torrents')), 'lista torrentelor trebuie cerută din nou');
  await p.wake();
  assert.strictEqual(p.timers.filter((t) => t.fn.name === 'loadTorrents').length, 1, 'o singură buclă de progres');
});
