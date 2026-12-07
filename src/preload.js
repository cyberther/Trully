const { contextBridge, ipcRenderer, webUtils, sharedTexture } = require('electron');

contextBridge.exposeInMainWorld('trully', {
  invoke: (channel, data) => ipcRenderer.invoke(channel, data),
  on: (channel, fn) => ipcRenderer.on(channel, (_e, data) => fn(data)),
  pathForFile: (file) => webUtils.getPathForFile(file),
});

// sistemul de operare ca clasă pe <body> (platform-darwin, platform-win32), pentru ce diferă în interfață:
// pe Mac butoanele ferestrei sunt în stânga
window.addEventListener('DOMContentLoaded', () => document.body.classList.add('platform-' + process.platform), { once: true });

// ---------- „Acest calculator” cu libmpv (Windows) ----------
// libmpv desenează filmul în procesul principal; fiecare cadru vine aici ca textură partajată și e afișat cu
// WebGPU în pânza #pvGpu din player (aceeași pagină; pânza e în DOM-ul comun cu interfața). Pe un ecran cu HDR
// pornit, pânza e în rgba16float cu toneMapping „extended”: luminile peste alb ajung la ecran.
if (process.platform === 'win32' && sharedTexture && navigator.gpu) {
  let device = null;
  let context = null;
  let pipeline = null;
  let sampler = null;
  let hdrMode = null;
  let pending = null; // cel mai nou cadru încă nedesenat
  let canvas = null;
  let ready = null;

  const setup = () => {
    ready ??= (async () => {
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
      device = await adapter.requestDevice();
      sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
      const module = device.createShaderModule({ code: `
        @group(0) @binding(0) var s: sampler;
        @group(0) @binding(1) var t: texture_external;
        struct O { @builtin(position) p: vec4f, @location(0) uv: vec2f };
        @vertex fn vs(@builtin(vertex_index) i: u32) -> O {
          var pos = array<vec2f, 3>(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3));
          var o: O; o.p = vec4f(pos[i], 0, 1); o.uv = vec2f((pos[i].x + 1) / 2, 1 - (pos[i].y + 1) / 2); return o;
        }
        @fragment fn fs(o: O) -> @location(0) vec4f { return textureSampleBaseClampToEdge(t, s, o.uv); }
      ` });
      pipeline = device.createRenderPipeline({ layout: 'auto', vertex: { module, entryPoint: 'vs' },
        fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba16float' }] }, primitive: { topology: 'triangle-list' } });
    })();
    return ready;
  };
  const configure = (hdr) => {
    if (hdrMode === hdr && context) return;
    context = context || canvas.getContext('webgpu');
    context.configure({ device, format: 'rgba16float', alphaMode: 'opaque', colorSpace: 'srgb', toneMapping: { mode: hdr ? 'extended' : 'standard' } });
    hdrMode = hdr;
  };
  const drop = (p) => { try { p.frame.close(); } catch (_) {} try { p.tex.release(); } catch (_) {} };

  const draw = () => {
    requestAnimationFrame(draw);
    if (!pending || !device) return;
    const p = pending;
    pending = null;
    try {
      configure(p.hdr);
      const ext = device.importExternalTexture({ source: p.frame });
      const bind = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: sampler }, { binding: 1, resource: ext }] });
      const enc = device.createCommandEncoder();
      const pass = enc.beginRenderPass({ colorAttachments: [{ view: context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }] });
      pass.setPipeline(pipeline); pass.setBindGroup(0, bind); pass.draw(3); pass.end();
      device.queue.submit([enc.finish()]);
      // primul cadru după „mpv:show”: interfața scoate „Se încarcă…”
      if (canvas.dataset.waiting) { delete canvas.dataset.waiting; canvas.dispatchEvent(new Event('mpvframe')); }
    } catch (e) { console.error('libmpv: ' + e.message); }
    drop(p);
  };

  sharedTexture.setSharedTextureReceiver(async ({ importedSharedTexture }, info = {}) => {
    if (!canvas) { importedSharedTexture.release(); return; }
    await setup();
    // doar cel mai nou cadru contează: unul încă nedesenat se eliberează
    if (pending) drop(pending);
    pending = { tex: importedSharedTexture, frame: importedSharedTexture.getVideoFrame(), hdr: !!info.hdr };
  });

  window.addEventListener('DOMContentLoaded', () => {
    canvas = document.getElementById('pvGpu');
    if (!canvas) return;
    // mărimea playerului în pixeli reali: libmpv desenează exact la ea (fără scalări în plus)
    const fit = () => {
      const r = canvas.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const w = Math.round(r.width * devicePixelRatio);
      const h = Math.round(r.height * devicePixelRatio);
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      ipcRenderer.send('mpv:resize', w, h);
    };
    new ResizeObserver(fit).observe(canvas);
    // ecranul ferestrei are HDR pornit (se schimbă când muți fereastra sau pornești HDR în Windows)
    const hdr = window.matchMedia('(dynamic-range: high)');
    const sendHdr = () => ipcRenderer.send('mpv:hdr', hdr.matches);
    hdr.addEventListener('change', sendHdr);
    sendHdr();
    requestAnimationFrame(draw);
  }, { once: true });
}
