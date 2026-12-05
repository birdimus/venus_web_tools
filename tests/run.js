// Golden-output regression tests for the DOM-free processing modules.
//
//   jsc -m tests/run.js                 check every page against tests/golden.json
//   jsc -m tests/run.js -- sdf dxt      check only these pages
//   jsc -m tests/run.js -- --update     rewrite golden.json from the current code
//
// Run from the repo root (jsc resolves read()/writeFile() against the cwd).
// A failure throws, which is the only way to get a non-zero exit code out of jsc.
import { digest } from './lib/harness.js';

const GOLDEN = 'tests/golden.json';
const PAGES = ['sdf', 'dxt', 'normals', 'font', 'bake', 'mesh', 'anim', 'rig', 'cli'];

const args = Array.from(typeof arguments === 'undefined' ? [] : arguments);
const update = args.includes('--update');
const pages = args.filter(a => !a.startsWith('--'));
const selected = pages.length ? pages : PAGES;

let golden = {};
try { golden = JSON.parse(read(GOLDEN)); } catch (e) { if (!update) throw new Error(`cannot read ${GOLDEN}: ${e}`); }

let failed = 0, checked = 0;
for (const page of selected) {
  const { api } = await import(`./api/${page}.js`);
  const { run } = await import(`./scenarios/${page}.js`);
  const t0 = Date.now();
  const results = await run(api);
  const digests = {};
  for (const [name, value] of Object.entries(results)) digests[name] = digest(value);
  if (update) { golden[page] = digests; print(`${page}: captured ${Object.keys(digests).length} digests`); continue; }
  const want = golden[page] || {};
  for (const name of new Set([...Object.keys(want), ...Object.keys(digests)])) {
    checked++;
    if (want[name] === digests[name]) continue;
    failed++;
    print(`FAIL ${page} ${name}\n     want ${want[name]}\n     got  ${digests[name]}`);
  }
  print(`${page}: ${Object.keys(digests).length} checks in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

if (update) {
  writeFile(GOLDEN, JSON.stringify(golden, null, 1) + '\n');
  print(`wrote ${GOLDEN}`);
} else {
  if (failed) throw new Error(`RESULT: FAIL (${failed} of ${checked})`);
  print(`RESULT: PASS (${checked} checks)`);
}
