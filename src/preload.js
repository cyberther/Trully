const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('trully', {
  invoke: (channel, data) => ipcRenderer.invoke(channel, data),
  on: (channel, fn) => ipcRenderer.on(channel, (_e, data) => fn(data)),
  pathForFile: (file) => webUtils.getPathForFile(file),
});

// sistemul de operare ca clasă pe <body> (platform-darwin, platform-win32), pentru ce diferă în interfață:
// pe Mac butoanele ferestrei sunt în stânga
window.addEventListener('DOMContentLoaded', () => document.body.classList.add('platform-' + process.platform), { once: true });
