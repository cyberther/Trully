// Pornește aplicația compilată în modul de test (TRULLY_SMOKE=1) și iese cu codul ei.
// Folosire: node scripts/smoke.js <calea către executabil>
// Ex.: dist/mac-arm64/Trully.app/Contents/MacOS/Trully  sau  dist/win-unpacked/Trully.exe
const { spawn } = require('child_process');

const exe = process.argv[2];
if (!exe) { console.error('lipsește calea către aplicația compilată'); process.exit(2); }

const proc = spawn(exe, [], { env: { ...process.env, TRULLY_SMOKE: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
// succesul cere și linia finală „[smoke] done N/N”: un cod 0 fără ea înseamnă că testul nu a rulat
// (de exemplu aplicația s-a repornit singură și a ieșit)
let output = '';
proc.stdout.on('data', (d) => { output += d; process.stdout.write(d); });
proc.stderr.on('data', (d) => process.stderr.write(d));
const timer = setTimeout(() => {
  console.error('[smoke] aplicația nu a terminat testul în 120 s');
  proc.kill('SIGKILL');
  process.exit(1);
}, 120000);
proc.on('exit', (code) => {
  clearTimeout(timer);
  const done = output.match(/\[smoke\] done (\d+)\/(\d+)/);
  const complete = done && done[1] === done[2];
  console.log(`[smoke] cod de ieșire: ${code}${done ? '' : ' (fără linia finală: testul nu a rulat)'}`);
  process.exit(code === 0 && complete ? 0 : 1);
});
