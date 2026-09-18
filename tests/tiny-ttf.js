// Writes the harness's tiny TrueType fixture to disk, for the venus crate's tests:
//   jsc -m tests/tiny-ttf.js -- path/to/tiny.ttf [--ttc]
import { tinyTTF, tinyTTC } from './lib/harness.js';

const args = Array.from(typeof arguments === 'undefined' ? [] : arguments);
const out = args.find(a => !a.startsWith('--')) || 'tiny.ttf';
const bytes = args.includes('--ttc') ? tinyTTC(2) : tinyTTF();
writeFile(out, bytes);
print(`wrote ${out} (${bytes.length} bytes)`);
