// Writes the harness's mesh fixtures to disk, for the venus crate's tests
// (engine/mesh_export/tests/fixtures, and the two animated ones for
// engine/anim_export/tests/fixtures): the cube as FBX in every variant, as
// GLB and as OBJ.
//   jsc -m tests/tiny-mesh.js -- path/to/dir     (the directory must exist)
import { tinyFBX, tinyGLB, tinyOBJ } from './lib/harness.js';

const args = Array.from(typeof arguments === 'undefined' ? [] : arguments);
const dir = (args.find(a => !a.startsWith('--')) || '.').replace(/\/$/, '');
const ascii = (text) => Uint8Array.from(text, c => c.charCodeAt(0));
const files = {
  'tiny.fbx': tinyFBX(),
  'tiny-skinned.fbx': tinyFBX({ skinned: true }),
  'tiny-sets.fbx': tinyFBX({ uvSets: 2, colors: true }),
  'tiny-rig.fbx': tinyFBX({ hierarchy: true }),
  'tiny-nonormals.fbx': tinyFBX({ normals: false }),
  'tiny-two.fbx': tinyFBX({ geometries: 2, skinned: true }),
  'tiny-odd.fbx': tinyFBX({ oddities: true }),
  'tiny-anim.fbx': tinyFBX({ skinned: true, animated: true }),
  'tiny-cycle.fbx': tinyFBX({ cycle: true }),
  'tiny.glb': tinyGLB(),
  'tiny.obj': ascii(tinyOBJ()),
  'tiny-nonormals.obj': ascii(tinyOBJ({ normals: false })),
};
for (const [name, bytes] of Object.entries(files)) {
  const path = `${dir}/${name}`;
  try { writeFile(path, bytes); } catch (e) { throw new Error(`cannot write ${path}: jsc cannot create a directory, so make ${dir} first`); }
  print(`wrote ${path} (${bytes.length} bytes)`);
}
