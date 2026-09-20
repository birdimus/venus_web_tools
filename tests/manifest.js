// Writes cli/manifest.txt from the CLI's import graph.
//
//   jsc -m tests/manifest.js            rewrite cli/manifest.txt
//   jsc -m tests/manifest.js -- --check print it instead of writing
//
// Run from the repo root after adding or removing a CLI import. The golden
// suite (tests/scenarios/cli.js, `manifest.*`) fails when the committed file
// and the graph disagree, so this is never optional bookkeeping.
import { manifestText } from '../cli/lib/manifest.js';

const args = Array.from(globalThis.arguments || []);
const text = manifestText((path) => read(path));

if (args.includes('--check')) {
  print(text);
} else {
  writeFile('cli/manifest.txt', text);
  print(`wrote cli/manifest.txt (${text.trim().split('\n').filter(l => l && !l.startsWith('#')).length} files)`);
}
