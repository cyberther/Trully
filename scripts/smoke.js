// Pornește aplicația compilată în modul de test (TRULLY_SMOKE=1) și iese cu codul ei.
// Folosire: node scripts/smoke.js <calea către executabil>
// Ex.: dist/mac-arm64/Trully.app/Contents/MacOS/Trully  sau  dist/win-unpacked/Trully.exe
const { spawn } = require('child_process');

const exe = process.argv[2];
if (!exe) { console.error('lipsește calea către aplicația compilată'); process.exit(2); }

const proc = spawn(exe, [], { env: { ...process.env, TRULLY_SMOKE: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
proc.stdout.on('data', (d) => process.stdout.write(d));
proc.stderr.on('data', (d) => process.stderr.write(d));
const timer = setTimeout(() => {
  console.error('[smoke] aplicația nu a terminat testul în 120 s');
  proc.kill('SIGKILL');
  process.exit(1);
}, 120000);
proc.on('exit', (code) => {
  clearTimeout(timer);
  console.log(`[smoke] cod de ieșire: ${code}`);
  process.exit(code === 0 ? 0 : 1);
});
