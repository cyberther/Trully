// trully-img://: imaginile bibliotecii de pe disc, fără ieșire din foldere
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { imageResponse } = require('../src/imgproto');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trully-img-'));
fs.mkdirSync(path.join(root, 'frames'));
const name = 'a'.repeat(40) + '.jpg';
fs.writeFileSync(path.join(root, 'frames', name), Buffer.from([0xff, 0xd8, 0xff]));
fs.writeFileSync(path.join(root, 'secret.txt'), 'nu');
const dirs = { frames: () => path.join(root, 'frames') };

test('servește imaginea, cu CORS și cache', async () => {
  const r = await imageResponse(`trully-img://frames/${name}`, dirs);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.headers.get('access-control-allow-origin'), '*');
  assert.deepStrictEqual([...new Uint8Array(await r.arrayBuffer())], [0xff, 0xd8, 0xff]);
});

test('nicio ieșire din folder și niciun nume nepermis', async () => {
  for (const url of [
    'trully-img://frames/../secret.txt', 'trully-img://frames/%2e%2e%2fsecret.txt', 'trully-img://frames/..%5Csecret.txt',
    'trully-img://tmdb/' + name, 'trully-img://constructor/' + name, 'trully-img://frames/secret.txt', 'nu-e-url',
  ]) {
    const r = await imageResponse(url, dirs);
    assert.notStrictEqual(r.status, 200, url);
  }
});

test('o imagine care lipsește: 404', async () => {
  assert.strictEqual((await imageResponse('trully-img://frames/' + 'b'.repeat(40) + '.jpg', dirs)).status, 404);
});

test('un % stricat în adresă: 404, nu eroare', async () => {
  assert.strictEqual((await imageResponse('trully-img://frames/%E0%A4%A.jpg', dirs)).status, 404);
});
