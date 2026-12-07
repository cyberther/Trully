# electron-libmpv (copie în Trully)

Modulul nativ care leagă libmpv de fereastra Trully: libmpv desenează filmul într-o textură D3D11 partajată,
iar Trully o afișează în pagină (sharedTexture din Electron).

- Sursa: https://github.com/REVENGE977/electron-libmpv, commitul din `UPSTREAM`, licență MIT (`LICENSE.md`).
- Neschimbată; Trully o compilează pentru versiunea lui de Electron cu `node scripts/build-libmpv.js` (doar pe Windows).
- libmpv însuși (`libmpv-2.dll`, LGPL) nu e aici: îl aduce `node scripts/fetch-libmpv.js` în `vendor/libmpv`.
