---
name: nyx-mesh
description: Convert an FBX, OBJ, glTF or GLB into a venus .mesh headless with the nyx CLI: the engine's 64-byte vertex format, MikkTSpace tangents, bounds, the skeleton of an FBX skin, byte-identical to venus-mesh-tool. Use whenever a mesh file has to become a venus asset, or an FBX has to be checked for what it carries before it does.
---

# nyx mesh

The Mesh Importer on icosahedra.com without the page: `mesh.wasm` is
venus-mesh-tool's own import and export code (venus_engine `core/mesh_import`
and `engine/mesh_export`) compiled to wasm and driven by `mesh/lib/mesh-job.js`.
The defaults are the page's controls, and the output is byte-identical to
`venus-mesh-tool` for the same file and settings.

## Command

```bash
nyx mesh <file> [options]
nyx mesh --help             # the full flag table with defaults
```

- Input: OBJ, FBX 7.x binary or ASCII (FBX 6.x is refused: re-export as 7.x), glTF
  with its buffers inside (`data:` URIs), or GLB. Output: `<file>.mesh` in the
  current directory, or `--out <path>`.
- `--scale 1`: uniform scale on positions. Unreal FBX is centimetres: `0.01`.
- `--axes "x y z"`: a signed permutation. `"x z -y"` means venus.x = in.x,
  venus.y = in.z, venus.z = −in.y. `--flip-yz` is that preset (Blender and 3ds
  Max Z-up); `"-y z -x"` is Unreal's FBX exporter. The two are mutually
  exclusive.
- `--flip-winding`: reverse every triangle. `--flip-v`: v → 1 − v on every UV
  set. `--no-generate-normals`: leave zero normals where the file has none.
- `--mesh <name|index>`: which FBX geometry when the file has several (default
  the first); it takes only the clusters of the skin bound to it.
  `--bake-transform`: apply its owner model's world transform (the model chain
  with pivots and pre/post rotation, then the geometric transform) in f64
  before scale and axes; a mirroring transform reverses the triangles, bind
  poses stay as stored. Without it the geometry comes out in its own space,
  as `venus-mesh-tool` always wrote it.
- `--json` prints the run summary (counts, index width, split and reversed
  triangles, dropped sets, the health report, bounds, bytes) on stdout.

## Operating rules

1. **Match the source's space.** OBJ and FBX store V up and venus samples V
   down: pass `--flip-v` unless the file was authored in venus space. glTF
   stores V down already, so no flip. Unreal FBX is meant with
   `--scale 0.01 --axes "-y z -x" --flip-winding --flip-v`.
2. **Read stderr.** The tool warns on triangles wound against their normals
   (99% of Unreal exports are clockwise: venus culls them as back faces unless
   you `--flip-winding`), overlapping or out-of-range UVs, UV or colour sets
   beyond what the format carries (six UV sets on a static mesh, four on a
   skinned one; two colour sets), and skin clusters that bind another geometry.
   The `.mesh` is written anyway; `--quiet` silences the warnings, not the
   exit code.
3. **Tangents are always MikkTSpace on uv0**, the convention Blender, Unreal,
   Unity and glTF share; corners that disagree split their vertex (the summary
   says how many). Tangents in the file are ignored.
4. **The vertex cap is 2 097 152 after the split**, 8 388 608 indices, 128
   bones. A file past a cap fails with exit 2 and the count.
5. **Byte identity is the contract.** The same file and flags give the same
   bytes here, on the page and from `venus-mesh-tool`; the golden suite holds
   all three together.
6. Errors go to stderr. Exit codes: 0 success · 1 usage error · 2 runtime failure.

## Examples

```bash
nyx mesh dog.fbx --scale 0.1
nyx mesh rock.obj --flip-yz --flip-v --out content/rock.mesh
nyx mesh door.fbx --axes "-y z -x" --scale 0.01 --flip-winding --flip-v --json
nyx mesh scene.fbx --mesh Door_01
```
