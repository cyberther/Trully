// După împachetare: închidem opțiunile Electron care ar permite folosirea Trully.exe ca interpretor
// Node sau pornirea lui cu depanator (Electron fuses).
const path = require('path');
const { flipFuses, FuseVersion, FuseV1Options } = require('@electron/fuses');

module.exports = async (context) => {
  const name = context.packager.appInfo.productFilename;
  const mac = context.electronPlatformName === 'darwin';
  // pe Mac fuses se schimbă în pachetul .app; semnătura ad-hoc se reface, altfel Apple Silicon nu-l pornește
  const exe = mac ? path.join(context.appOutDir, `${name}.app`) : path.join(context.appOutDir, `${name}.exe`);
  await flipFuses(exe, {
    resetAdHocDarwinSignature: mac,
    version: FuseVersion.V1,
    [FuseV1Options.RunAsNode]: false,                       // ELECTRON_RUN_AS_NODE
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false, // NODE_OPTIONS
    [FuseV1Options.EnableNodeCliInspectArguments]: false,   // --inspect
    [FuseV1Options.EnableCookieEncryption]: true,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
  });
  console.log('  • fuses        RunAsNode, NODE_OPTIONS și --inspect oprite');
};
