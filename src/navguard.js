// Unde are voie să meargă fereastra Trully. Pagina are acces la tot Trully (preload), deci rămâne
// doar pe interfața ei: reîncărcarea e voie, linkurile web se deschid în browser, restul se oprește.
function navigationAction(url, appUrl) {
  let u, app;
  try { u = new URL(url); app = new URL(appUrl); } catch (_) { return 'block'; }
  if (u.protocol === 'http:' || u.protocol === 'https:') return 'external';
  if (u.protocol === app.protocol && u.host === app.host && u.pathname === app.pathname) return 'allow';
  return 'block';
}

module.exports = { navigationAction };
