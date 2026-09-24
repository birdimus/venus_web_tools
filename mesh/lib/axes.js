// The axis map: three signed source axes, "x z -y" meaning venus.x = in.x,
// venus.y = in.z, venus.z = -in.y. The parser is venus core/mesh_import
// options.rs parse_axes, message for message, so the page and the CLI refuse
// what venus-mesh-tool refuses with the same words.

export const PRESETS = [
  { id: 'identity', label: 'Identity', axes: 'x y z', note: 'The file\'s axes as they are.' },
  { id: 'zup', label: 'Z-up to Y-up', axes: 'x z -y', note: 'venus-mesh-tool\'s flip_yz: Blender and 3ds Max exports.' },
  { id: 'unreal', label: 'Unreal FBX', axes: '-y z -x', note: 'Unreal\'s FBX exporter; pair with scale 0.01, Flip winding and Flip V.' },
];
export const IDENTITY = [[0, 1], [1, 1], [2, 1]];
const NAMES = ['x', 'y', 'z'];

// "x z -y" -> [[0, 1], [2, 1], [1, -1]]: (source axis, sign) per output axis.
export function parseAxes(s) {
  const tokens = String(s).trim().split(/\s+/).filter(t => t.length);
  if (tokens.length !== 3) throw new Error(`axes needs exactly 3 tokens, got ${tokens.length} in '${s}'`);
  const map = [], used = [false, false, false];
  for (const tok of tokens) {
    const neg = tok.startsWith('-'), axis = neg ? tok.slice(1) : tok;
    const src = NAMES.indexOf(axis);
    if (src < 0) throw new Error(`axes token '${tok}' is not one of x/y/z (optionally '-'-prefixed)`);
    if (used[src]) throw new Error(`axes '${s}' uses source axis '${axis}' twice (must be a permutation)`);
    used[src] = true;
    map.push([src, neg ? -1 : 1]);
  }
  return map;
}

export function formatAxes(map) {
  return map.map(([src, sign]) => `${sign < 0 ? '-' : ''}${NAMES[src]}`).join(' ');
}

// The preset whose map this is, or 'custom'.
export function presetFor(s) {
  let map;
  try { map = parseAxes(s); } catch (_) { return 'custom'; }
  const text = formatAxes(map);
  const p = PRESETS.find(p => p.axes === text);
  return p ? p.id : 'custom';
}

// "x z -y" as words: "X stays X · Y takes Z · Z takes −Y".
export function axesToWords(map) {
  return map.map(([src, sign], i) => {
    const from = `${sign < 0 ? '−' : ''}${NAMES[src].toUpperCase()}`;
    return src === i && sign > 0 ? `${NAMES[i].toUpperCase()} stays` : `${NAMES[i].toUpperCase()} takes ${from}`;
  }).join(' · ');
}
