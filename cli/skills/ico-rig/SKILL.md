---
name: ico-rig
description: Author a character animation headless with the ico control rig — key controls, reach with IK, plant feet, set poses, look at things — on a venus .mesh skeleton, and bake it to an FBX take and a venus .anim. Use whenever a clip has to be made from scratch or edited by script rather than imported from an FBX, or a clip has to be checked for IK and contact problems before it is baked.
---

# ico rig

The control rig on icosahedra.com without a page: `rig/lib/` reads an
ico-clip (keys on animator controls, pin constraints, the exporter's
settings), solves every frame on the skeleton of a venus `.mesh`, writes the
pose as an FBX take, and `mesh/lib/anim-job.js` turns that into a venus
`.anim` — the same exporter `ico anim` runs, so `ico anim take.fbx
--skeleton rig.mesh` on the take writes the same bytes.

## Command

```bash
ico rig [clip.json] --skeleton rig.mesh [options]
ico rig --help             # the full flag table with defaults
```

- `--skeleton`: the venus `.mesh` (make one with `ico mesh hero.fbx`). Roles
  (hips, spine, leftUpperArm, ...; the VRM 1.0 names) come from the bone
  names — VRM, Mixamo, Unreal, Biped and Blender conventions — or from
  `--bone-map` lines `map: <role> <bone>`. `--inspect` prints what was found:
  roles, unroled bones, limb lengths, rest targets, foot pivots.
- The clip: an ico-clip JSON file, or none for a new one (`--fps`,
  `--frames`). Units are meters in character space (Y up, +Z forward, the
  character's left on +X), Euler degrees, whole frames, a whole fps.
- `--ops ops.json`: a JSON list of verbs applied first — `key`, `setPose`,
  `reach`, `plantFoot`, `rollFoot`, `lookAt`, `bendSpine`, `handPose`,
  `matchIkFk`, `hold`, `moveBody`, `retime`, `clean`, `setRange`,
  `setExport`, `deleteKey`, `moveKey`, `setInterp`, `rename`. Each compiles to ordinary keys or pins and is recorded in
  `meta.history`. `--save out.clip.json` keeps the edited clip.
- `--check`: solve and report the diagnostics, bake nothing. `--strict`:
  warnings block the bake as errors do.
- Output: `<name>.anim` (venus's name for the clip) or `--out`; `--fbx
  take.fbx` also writes the take. The exporter flags (`--loop`,
  `--loop-frame`, `--loop-blend`, `--mirror`, `--additive`, `--root-motion`,
  `--root-bone`, `--name`, `--event`) override the clip's `export` block.

The clip format, every control channel with its rest value, every verb with
its arguments and every diagnostic with its fix are in the site's
`llms.txt`, section `ico rig`.

## Operating rules

1. **Positions are character space.** `reach` and targets take meters from
   the character's root, Y up, facing +Z. Read the rest targets off
   `--inspect` before placing a hand or a foot.
2. **Legs rest in IK, arms in FK.** `reach` switches a limb to IK on its
   frame (`ikfk` 1, a step key); `matchIkFk` moves between the two without
   a pop.
3. **Check before you bake.** `--check --json` gives every diagnostic with
   its frames; fix the errors (they block) and read the warnings
   (`IK_UNREACHABLE`, `FOOT_SLIDE`, `JOINT_LIMIT`, `POLE_FLIP`, ...).
4. **Edit by verbs, keep the clip.** Save the clip with `--save` and run the
   next ops on it; the clip is the source, the `.anim` a build product.
5. Errors go to stderr. Exit codes: 0 success · 1 usage error · 2 runtime
   failure, validation errors included.

## Examples

```bash
ico rig --skeleton hero.mesh --inspect
ico rig --skeleton hero.mesh --frames 30 --name wave --ops wave.json --save wave.clip.json --fbx wave.fbx
ico rig wave.clip.json --skeleton hero.mesh --check --json
ico rig walk.clip.json --skeleton hero.mesh --loop --root-motion xz,yaw --event 0.25:footstep
```

with `wave.json`:

```json
[
  { "op": "setPose", "frame": 0, "pose": "idle" },
  { "op": "reach", "limb": "armL", "frame": 15, "position": [0.3, 1.3, 0.35] },
  { "op": "handPose", "hand": "handL", "frame": 15, "preset": "point" },
  { "op": "lookAt", "range": [0, 29], "target": [0.3, 1.3, 0.6] }
]
```
