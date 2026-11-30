---
name: ico-anim
description: Bring an FBX animation take onto a rig as a venus .anim clip headless with the ico CLI — trimmed, looped, mirrored, made additive, its root motion extracted, its events authored — byte-identical to venus-mesh-tool anim. Use whenever an FBX animation has to become a venus clip, or a take has to be inspected for what it carries before it does.
---

# ico anim

The Animation Importer on icosahedra.com without the page: the animation
half of `mesh.wasm` is venus's own FBX sampler and `venus-mesh-tool anim`'s
writer (venus_engine `core/mesh_import` and `engine/anim_export`), driven by
`mesh/lib/anim-job.js`. The defaults are the page's controls, and the output
is byte-identical to `venus-mesh-tool anim` for the same file and settings.

## Command

```bash
ico anim <clip> [options]
ico anim --help             # the full flag table with defaults
```

- Input: an FBX 7.x (binary or ASCII) with at least one animation take, with
  or without its skin. Output: `<name>.anim` in the current directory, or
  `--out <path>`.
- `--skeleton hero.mesh`: the venus `.mesh` the clip is for — the bones are
  matched by name (30 bytes), a bone the take does not animate holds its bind
  pose, an animated model with no bone is ignored; both are reported.
  `--skeleton self` (the default) uses the clip file's own skin, which a
  Mixamo "without skin" export does not have.
- `--scale` and `--axes` (or `--flip-yz`): the rig's space — pass the SAME
  values the `.mesh` was imported with, or the clip lands in another space.
- `--stack <name|index>` picks the take (default the first). `--fps` is the
  file's rate (the default) or a number; the rate line says what the
  engine's lerp misses between frames at it.
- `--range A:B` keeps seconds A–B of the take (the file's seconds: a Mixamo
  take starting at 8.5 s is trimmed with `8.5:9.5`); a split is two runs.
  Every run prints where the whole take cycles — the suggested loop, judged
  as present, one file frame short, or no clean loop — and never applies
  it: give it as `--range` and `--loop`.
- `--loop` marks a cycle (the file's loop hint plays it looped when the resource
  table says nothing); its loop frame lands on a frame at any rate.
  `--loop-frame auto` reads it off the take's ends (the last frame when it
  repeats the first within half its step, else one file frame later);
  `append|never` force it. `--loop-blend 0.2` crossfades the last 0.2 s onto
  the start instead: the clip ends that much sooner.
- `--mirror` reflects across the YZ plane and swaps the Left/Right pairs
  (`Left/Right`, `L_/R_`, `_L/_R`, `.L/.R`, `-L/-R`, `Lf/Rt` and their
  variants) through each pair's bind, so behaviour-mirrored rigs come out
  right; an unpaired bone off the mirror plane is reported. `--additive
  first|bind` writes deltas over the first frame or the bind pose, for an
  additive layer.
- `--root-motion xz,y,yaw` (any of the three) takes the root's motion out of
  its track into the file's `root_motion` section: per-frame `[x, y, z, yaw]`
  displacement since frame 0, the root's track left at x = z = 0 and frame
  0's height on those lanes; `--root-bone Hips` names the bone (default the
  skeleton's first root).
- `--event 0.25:footstep:0` (repeatable; `T:NAME[:VALUE]`): an event at T
  seconds of the clip on the track NAME, carrying VALUE (a whole number,
  default 0): `0.25:footstep:0 0.75:footstep:1` is one track whose value
  tells the feet apart; at most 64.
- `--retarget-from skin|joint_orient|frame K` writes a clip of another
  skeleton's for `--skeleton`'s: the rig keeps its bone lengths and takes the
  clip's turns since its rest pose. `joint_orient` is a skinless Maya file's
  rest; `--rest idle.fbx` (or a `.mesh`) reads it off another file holding the
  character. `--bone-map rigs.bonemap` says which model each bone takes where
  names differ (`map: HandIndex HandIndex1` lines, `map: - Root` for a bone that
  takes none). `--ground-contact` holds the feet, and hands near the ground, in
  place; off unless given. The default name ends in the rig's.
- `--name walk` names the clip in the file (default: the file's stem, and the
  take's name when the file has several; the output file and the
  `anim_clips.yaml` entry are named from it); `--json` prints the summary
  (the counts, the rate and its lerp gap, how the loop closed, the suggested
  loop, what each op did, the events as written, the `anim_clips.yaml`
  entry, the warnings) on stdout.

## Operating rules

1. **The rig's space is the mesh's.** Import the `.mesh` first, note its
   scale and axes, and pass the same to every clip for it. A clip for a
   skeleton the file does not carry needs `--skeleton <mesh>`.
2. **Read stderr.** Rest-filled bones and ignored models mean the names do
   not match (Mixamo's `mixamorig:` prefix, for instance; retargeting by name
   map is not built yet). A loop whose wrap jumps is warned about: check the
   suggested loop, or use `--loop-blend`. Root motion from a bone that is not
   a root, a loop blend on a travelling root without root motion, and an
   additive clip with root motion are warned about, not refused.
3. **Root motion moves nothing by itself.** The clip plays in place on the
   extracted lanes; the engine's `AnimController` reports each frame's step
   as `RootDelta`, and a script moves the character by it.
4. **Byte identity is the contract.** The same file and flags give the same
   bytes here, on the page and from `venus-mesh-tool anim`, on every machine;
   the golden suite holds all three together.
5. Errors go to stderr. Exit codes: 0 success · 1 usage error · 2 runtime failure.

## Examples

```bash
ico anim walk.fbx --skeleton hero.mesh --loop
ico anim walk.fbx --skeleton hero.mesh --loop --range 0.1:1.2 --root-motion xz,yaw --event 0.25:footstep_l --event 0.75:footstep_r
ico anim "Samba Dancing.fbx" --stack mixamo.com --range 2:4 --scale 0.01 --name samba
ico anim hit.fbx --skeleton hero.mesh --additive first --json
```
