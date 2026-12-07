// Verificare repetată, una câte una: următoarea pornește abia după ce s-a terminat cea dinainte
// (cu setInterval, o verificare mai lentă decât pauza pornea alta peste ea, de exemplu la confirmarea Plex).
// check() întoarce undefined cât timp nu e gata; o eroare e doar încă o încercare.
// Rezultatul: { value } la reușită, { timedOut: true } după `timeout` ms, { stopped: true } după stop().
(function (root) {
  function pollSequential(check, { every = 2000, timeout = 5 * 60 * 1000 } = {}) {
    let timer = null;
    let finish = null;
    const started = Date.now();
    const promise = new Promise((resolve) => {
      let done = false;
      finish = (result) => { if (done) return; done = true; clearTimeout(timer); resolve(result); };
      const tick = async () => {
        if (done) return;
        if (Date.now() - started > timeout) { finish({ timedOut: true }); return; }
        let value;
        try { value = await check(); } catch (_) { value = undefined; }
        if (done) return;
        if (value !== undefined) { finish({ value }); return; }
        timer = setTimeout(tick, every);
      };
      timer = setTimeout(tick, every);
    });
    return { promise, stop: () => finish({ stopped: true }) };
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { pollSequential };
  else root.trullyPoll = { pollSequential };
})(typeof window !== 'undefined' ? window : globalThis);
