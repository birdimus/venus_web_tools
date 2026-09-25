// `nyx <tool> ...`: the dispatch, kept apart from cli/main.js so the tests can
// run it against an in-memory io.

import { EXIT_OK, EXIT_USAGE, EXIT_FAIL } from './runtime.js';
import { helpText, UsageError } from './args.js';

export const TOOLS = {
  normals: { module: '../normals.js', blurb: 'height or depth image → normal, height and AO maps' },
  dxt: { module: '../dxt.js', blurb: 'channel packing → BC1/3/4/5/7 → DDS' },
  sdf: { module: '../sdf.js', blurb: 'shape image → 1-, 2- or 3-channel distance field' },
  font: { module: '../font.js', blurb: 'TTF/OTF/TTC → SDF, MSDF or MTSDF glyph atlas' },
  bake: { module: '../bake.js', blurb: 'high + low mesh → normal, height, AO, thickness, bent-normal maps' },
  mesh: { module: '../mesh.js', blurb: 'FBX, OBJ or glTF → venus .mesh' },
  anim: { module: '../anim.js', blurb: 'FBX take + rig → venus .anim: trim, loop, mirror, additive, root motion, events' },
};

export function topHelp() {
  const rows = Object.entries(TOOLS).map(([name, t]) => `  ${name.padEnd(9)}${t.blurb}`);
  return [
    'nyx — the icosahedra.com image tools, without a browser.',
    '',
    'usage:',
    '  nyx <tool> [options]',
    '  nyx <tool> --help        that tool\'s flags and defaults',
    '',
    'tools:',
    ...rows,
    '',
    'Each tool runs the page\'s own modules and wasm, and its defaults are the',
    'page\'s controls, so a default run writes what the page\'s download button',
    'writes. Input is PNG (any bit depth or colour type, non-interlaced); bake',
    'and mesh read meshes (OBJ, glTF, GLB, FBX), anim an FBX with takes.',
    '',
    'examples:',
    '  nyx normals height.png --out-dir out/',
    '  nyx dxt -a albedo.png --preset passthrough --format bc7',
    '  nyx sdf glyph.png --chan 3 --size 256',
    '  nyx font Inter.ttf --mode msdf --em 48',
    '  nyx bake rock_high.obj rock_low.obj --all',
    '  nyx mesh dog.fbx --scale 0.1',
    '  nyx anim walk.fbx --skeleton dog.mesh --loop',
    '',
    'exit codes: 0 success · 1 usage error · 2 runtime failure',
  ].join('\n');
}

export async function main(io) {
  const argv = io.argv, first = argv[0];
  let code = EXIT_OK;
  if (!first || first === '--help' || first === '-h' || first === 'help') {
    io.out(topHelp());
  } else if (!TOOLS[first]) {
    io.err(`nyx: unknown tool "${first}" (expected one of: ${Object.keys(TOOLS).join(', ')})`);
    io.err('run `nyx --help` for usage.');
    code = EXIT_USAGE;
  } else {
    const rest = argv.slice(1);
    try {
      const tool = await import(TOOLS[first].module);
      if (rest.includes('--help') || rest.includes('-h')) io.out(helpText(tool.spec));
      else await tool.run(io, rest);
    } catch (error) {
      const usage = error instanceof UsageError;
      io.err(`nyx ${first}: ${error && error.message ? error.message : error}`);
      if (usage) io.err(`run \`nyx ${first} --help\` for usage.`);
      code = usage ? EXIT_USAGE : EXIT_FAIL;
    }
  }
  io.exit(code);
  return code;
}
