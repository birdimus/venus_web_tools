// Flat view of cli/, plus the harness the scenarios drive the tools with. The
// tools take an `io`, so a whole run happens in memory: the wasm binaries and
// the input files go in as a Map, and every write comes back as one.
import * as zlib from '../../cli/lib/zlib.js';
import { decodePNG, lumaFromRGBA, isPNG } from '../../cli/lib/png-read.js';
import { adaptiveFilter } from '../../cli/lib/png-filter.js';
import { parseArgs, helpText, UsageError } from '../../cli/lib/args.js';
import { memoryIO, joinPath, baseName, utf8Bytes } from '../../cli/lib/runtime.js';
import { main, topHelp, TOOLS } from '../../cli/lib/router.js';
import { resampleRGBA, formatBytes } from '../../cli/lib/image.js';
import { cliDeflate } from '../../cli/lib/pngio.js';
import { manifestText, moduleGraph, WASM, EXTRAS } from '../../cli/lib/manifest.js';
import * as web from '../../api/nyx.js';
import { encodePNG8 } from '../../shared/png.js';
import { concatBytes } from '../lib/harness.js';

// Every wasm the tools can ask for, keyed the way joinPath('.', file) spells
// it. The list is the manifest's, so the install and the tests cannot disagree
// about what the CLI needs.
function wasmFiles() {
  const files = new Map();
  for (const path of WASM) files.set(path, readFile(path, 'binary'));
  return files;
}

export const api = {
  ...zlib, decodePNG, lumaFromRGBA, isPNG, adaptiveFilter, resampleRGBA, formatBytes,
  parseArgs, helpText, UsageError, joinPath, baseName, utf8Bytes, topHelp, cliDeflate,
  toolNames: () => Object.keys(TOOLS),

  // A PNG the reader can be pointed at, written by the repo's own encoder.
  async png(w, h, channels, bytes, filter = null) {
    return concatBytes(await encodePNG8(w, h, channels, bytes, cliDeflate, filter));
  },

  // One `nyx ...` invocation. inputs: extra files by path.
  async cli(argv, inputs = {}) {
    const files = wasmFiles();
    for (const [path, bytes] of Object.entries(inputs)) files.set(path, bytes);
    const io = memoryIO({ argv, root: '.', files });
    await main(io);
    const written = {};
    for (const [path, bytes] of [...io.written].sort((a, b) => (a[0] < b[0] ? -1 : 1))) written[path] = bytes;
    return {
      exit: io.exitCode,
      stdout: normalize(io.stdout.join('\n')),
      stderr: normalize(io.stderr.join('\n')),
      written,
      paths: Object.keys(written),
    };
  },

  // The same invocation through api/nyx.js, the browser host. It fetches its
  // wasm, so the loader is the one thing the test has to supply.
  toBase64: web.toBase64, toBytes: web.toBytes,
  async browser(command, inputs = {}) {
    return web.run(command, inputs, { load: diskLoad });
  },
  // The flat calls take no loader, so the cache is primed first, which is what
  // a page's first run does anyway.
  browserSpec: (tool) => web.spec(tool),
  async browserTool(tool, input, options) {
    await web.preload(diskLoad);
    return web[tool](input, options);
  },

  // A tool's spec through the help renderer, so a flag added without help text shows up.
  async toolHelp(name) {
    const tool = await import(`../../cli/${name}.js`);
    return helpText(tool.spec);
  },
  // The two places every flag is written out for a reader.
  llms: () => read('llms.txt'),
  page: () => read('cli/index.html'),

  // The install manifest: what it should say, and what is committed.
  manifest: () => manifestText((path) => read(path)),
  committedManifest: () => read('cli/manifest.txt'),
  manifestFiles: () => [...EXTRAS, ...moduleGraph((path) => read(path)), ...WASM],
  fileSizes: (paths) => paths.map(path => {
    try { const b = readFile(path, 'binary'); return b && b.length ? 'ok' : 'EMPTY'; }
    catch (_) { return 'MISSING'; }
  }),

  async toolSpec(name) {
    const tool = await import(`../../cli/${name}.js`);
    const options = {};
    for (const [flag, option] of Object.entries(tool.spec.options)) {
      options[flag] = { type: option.type, def: option.def, choices: option.choices || null, min: option.min, max: option.max, neg: !!option.neg, repeat: !!option.repeat };
    }
    return { usage: tool.spec.usage, positional: tool.spec.positional || [], options };
  },
};

const diskLoad = (path) => readFile(path, 'binary');

// Timings are the one thing a run cannot repeat, so they never reach a digest.
function normalize(text) {
  return text.replace(/\d+\.\d+s\b/g, '<s>').replace(/"seconds": [\d.]+/g, '"seconds": <s>');
}
