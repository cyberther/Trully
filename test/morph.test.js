// morph: actualizează pe loc un element după unul construit din nou, ca rândurile și posterele care se schimbă
// în fiecare secundă (procentul descărcării) să rămână aceleași elemente: fără pâlpâit sub mouse.
const test = require('node:test');
const assert = require('node:assert');
const { morph, morphChildren } = require('../src/renderer/morph');

// un DOM minim, cât folosește morph: elemente, text, atribute, copii
class Node {
  constructor(type, name) { this.nodeType = type; this.nodeName = name; this.parentNode = null; this.childNodes = []; }
  _detach() { if (this.parentNode) { const s = this.parentNode.childNodes; s.splice(s.indexOf(this), 1); this.parentNode = null; } }
  appendChild(n) { n._detach(); n.parentNode = this; this.childNodes.push(n); return n; }
  removeChild(n) { n._detach(); return n; }
  replaceChild(n, old) { const i = this.childNodes.indexOf(old); n._detach(); this.childNodes.splice(this.childNodes.indexOf(old), 1, n); old.parentNode = null; n.parentNode = this; return old; }
}
class Text extends Node { constructor(data) { super(3, '#text'); this.data = data; } }
class El extends Node {
  constructor(tag, attrs = {}, ...kids) {
    super(1, tag.toUpperCase());
    this._a = new Map(Object.entries(attrs));
    for (const k of kids) this.appendChild(typeof k === 'string' ? new Text(k) : k);
  }
  get attributes() { return [...this._a].map(([name, value]) => ({ name, value })); }
  hasAttribute(n) { return this._a.has(n); }
  getAttribute(n) { return this._a.has(n) ? this._a.get(n) : null; }
  setAttribute(n, v) { this._a.set(n, String(v)); }
  removeAttribute(n) { this._a.delete(n); }
  get text() { return this.childNodes.map((c) => (c.nodeType === 3 ? c.data : c.text)).join(''); }
}
const el = (...a) => new El(...a);

// rândul unui episod, ca în pagina torrentului
const row = (pct, onclick) => {
  const r = el('div', { class: 'ep-row downloading', 'data-key': 'ep2' },
    el('span', { class: 'ep-code' }, 'S01E02'),
    el('div', { class: 'ep-state' }, `Se descarcă ${pct}%`, el('span', { class: 'bar' }, el('i', { style: `width: ${pct}%;` }))),
    el('button', { class: 'ep-play', 'aria-label': 'Pornește S01E02' }));
  r.onclick = onclick;
  return r;
};

test('rândul care se descarcă rămâne același element; se schimbă doar procentul și bara', () => {
  const box = el('div', {});
  const old = box.appendChild(row(20, () => 'vechi'));
  const state = old.childNodes[1];
  const bar = state.childNodes[1].childNodes[0];
  const play = old.childNodes[2];
  const handler = () => 'nou';
  const kept = morph(old, row(21, handler));
  assert.strictEqual(kept, old);
  assert.strictEqual(box.childNodes[0], old);
  assert.strictEqual(old.childNodes[1], state, 'starea rămâne același element');
  assert.strictEqual(old.childNodes[2], play, 'butonul Play rămâne (hover-ul nu se pierde)');
  assert.strictEqual(state.childNodes[1].childNodes[0], bar, 'bara rămâne: lățimea alunecă, nu sare');
  assert.strictEqual(state.text, 'Se descarcă 21%');
  assert.strictEqual(bar.getAttribute('style'), 'width: 21%;');
  assert.strictEqual(old.onclick, handler, 'clicul folosește datele noi');
});

test('atributele dispărute se scot; un copil de alt fel se înlocuiește; copiii în plus se adaugă sau se scot', () => {
  const a = el('button', { class: 'ep-dl', title: 'Oprește', 'aria-label': 'Oprește' }, el('svg', { class: 'ic' }));
  morph(a, el('button', { class: 'ep-dl', 'aria-label': 'Descarcă' }, el('span', {}), 'x'));
  assert.strictEqual(a.getAttribute('title'), null);
  assert.strictEqual(a.getAttribute('aria-label'), 'Descarcă');
  assert.deepStrictEqual(a.childNodes.map((c) => c.nodeName), ['SPAN', '#text']);
  morph(a, el('button', { class: 'ep-dl' }));
  assert.strictEqual(a.childNodes.length, 0);
});

test('o imagine păstrată (aceeași pentru rând) mutată în rândul nou ajunge înapoi în cel vechi', () => {
  const img = el('img', { class: 'ready' });
  const old = el('div', {}, el('div', { class: 'ep-thumb' }, img), 'S01E02 10%');
  const fresh = el('div', {}, el('div', { class: 'ep-thumb' }, img), 'S01E02 11%'); // keptImg: mutată în rândul nou
  assert.strictEqual(old.childNodes[0].childNodes.length, 0);
  morph(old, fresh);
  assert.strictEqual(old.childNodes[0].childNodes[0], img);
  assert.strictEqual(img.getAttribute('class'), 'ready', 'imaginea nu se stinge');
});

test('morphChildren: filele sezoanelor rămân aceleași butoane când nu se schimbă nimic', () => {
  const tabs = el('div', {});
  const make = (sel) => [1, 2].map((n) => el('button', { class: 'seg-btn', 'aria-selected': String(n === sel) }, `Sezonul ${n}`));
  morphChildren(tabs, make(1));
  const [b1, b2] = tabs.childNodes;
  morphChildren(tabs, make(1));
  assert.strictEqual(tabs.childNodes[0], b1);
  assert.strictEqual(tabs.childNodes[1], b2);
  morphChildren(tabs, make(2));
  assert.strictEqual(tabs.childNodes[1], b2);
  assert.strictEqual(b2.getAttribute('aria-selected'), 'true');
  morphChildren(tabs, make(2).slice(0, 1));
  assert.strictEqual(tabs.childNodes.length, 1);
});
