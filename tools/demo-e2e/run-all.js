// Runs every demo flow in order. Pass flow numbers to run only some: node run-all.js 1 2 5
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const dir = path.join(__dirname, 'flows');
const only = process.argv.slice(2).map(Number);
const flows = fs.readdirSync(dir).filter((f) => /^\d\d-.*\.js$/.test(f)).sort()
  .filter((f) => !only.length || only.includes(Number(f.slice(0, 2))));
let failed = 0;
for (const f of flows) {
  console.log(`\n=== ${f}`);
  const r = spawnSync(process.execPath, [path.join(dir, f)], { stdio: 'inherit', env: process.env });
  if (r.status !== 0) { failed++; console.log(`!!! ${f} stopped early (see its video and issues)`); }
}
console.log(`\n${flows.length - failed} of ${flows.length} flows ran to the end.`);
process.exitCode = failed ? 1 : 0;
