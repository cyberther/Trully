const test = require('node:test');
const assert = require('node:assert');
const { navigationAction } = require('../src/navguard');

const APP = 'file:///C:/Program%20Files/Trully/resources/app.asar/src/renderer/index.html';

test('reîncărcarea interfeței e voie (și cu # sau ?)', () => {
  assert.strictEqual(navigationAction(APP, APP), 'allow');
  assert.strictEqual(navigationAction(APP + '#settings', APP), 'allow');
  assert.strictEqual(navigationAction(APP + '?x=1', APP), 'allow');
});

test('linkurile web se deschid în browser, nu în fereastră', () => {
  assert.strictEqual(navigationAction('https://www.themoviedb.org/settings/api', APP), 'external');
  assert.strictEqual(navigationAction('http://192.168.1.10:8096/web', APP), 'external');
});

test('alte fișiere, alte scheme sau adrese stricate: oprite', () => {
  assert.strictEqual(navigationAction('file:///C:/Users/x/Downloads/pagina.html', APP), 'block');
  assert.strictEqual(navigationAction('file:///C:/Program%20Files/Trully/resources/app.asar/src/remote/index.html', APP), 'block');
  assert.strictEqual(navigationAction('javascript:alert(1)', APP), 'block');
  assert.strictEqual(navigationAction('data:text/html,<b>x</b>', APP), 'block');
  assert.strictEqual(navigationAction('nu e adresă', APP), 'block');
});
