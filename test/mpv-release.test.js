// Locul de unde Trully descarcă mpv pentru „sunet direct”.
const test = require('node:test');
const assert = require('node:assert');
const rel = require('../src/mpv-release');

test('mpv se descarcă din Release-ul repo-ului Trully, nu de la shinchiro (care șterge build-urile vechi)', () => {
  assert.strictEqual(rel.URL,
    `https://github.com/cyberther/Trully/releases/download/mpv-${rel.VERSION}/mpv-x86_64-${rel.VERSION}.7z`);
});

test('amprenta și mărimea arhivei sunt completate', () => {
  assert.match(rel.SHA256, /^[0-9a-f]{64}$/);
  assert.ok(Number.isInteger(rel.SIZE) && rel.SIZE > 1e6);
});
