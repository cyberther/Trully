// Răspunsul pentru trully-img://<folder>/<nume>.jpg: imaginile bibliotecii servite direct de pe disc.
// Doar nume simple (16–40 de cifre hexa + .jpg) din folderele cunoscute: nicio cale, deci nicio ieșire
// din folder. CORS deschis: interfața citește culoarea medie a imaginii dintr-un canvas.
const fs = require('fs');
const path = require('path');

const NAME = /^[0-9a-f]{16,40}\.jpg$/;

async function imageResponse(url, dirs) {
  let u;
  try { u = new URL(url); } catch (_) { return new Response(null, { status: 400 }); }
  const dir = Object.prototype.hasOwnProperty.call(dirs, u.hostname) ? dirs[u.hostname] : null;
  let name;
  try { name = decodeURIComponent(u.pathname.replace(/^\//, '')); } catch (_) { return new Response(null, { status: 404 }); }
  if (!dir || !NAME.test(name)) return new Response(null, { status: 404 });
  const data = await fs.promises.readFile(path.join(dir(), name)).catch(() => null);
  if (!data) return new Response(null, { status: 404 });
  return new Response(data, {
    headers: { 'Content-Type': 'image/jpeg', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'max-age=31536000, immutable' },
  });
}

module.exports = { imageResponse };
