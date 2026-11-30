# Animation Importer: notes

Written 2026-09-24, with the page. §1 is the review of the prototype this
replaced, §2 the conventions every part is written to, §3 the `.anim` format
additions as they were discussed (venus's working agreement: a core data
structure changes only after a discussion — each is stated with its cost and
its reversal), §4 the plan as built, then Status.

---

## 1. The prototype: `examples/anim-clip-tool` (untracked, agent-built)

"Clip Import": ~3 000 lines of ES modules with Node tests and a `dist/`
bundle, importing the FBX example's parser by a path that does not exist as
checked in. Its model is `Clip { tracks[{bone, times, trans, rot, scale}],
events, rootMotion, additive, loop{in, out, crossfade, cycleOffset} }` and a
rig of bones with local TRS and an optional skinned mesh; its ops are
resample, greedy key reduction, a loop-point search (a 15 Hz grid, pose
distance), a loop crossfade (smoothstep the tail into frame 0), root-motion
extraction and recomposition (xz, y, yaw about +Y, absolute per key),
additive (over the first frame or the bind), mirror (x → −x, Left/Right
name swap), an automatic bone map (prefix strip), validation. The UI holds
a rig and a clip list with a bone-map table, a WebGL2 skinned preview (64
bones at most, a stick figure, onion ghosts, the root's trajectory, an A/B
overlay), a canvas timeline with loop handles, draggable event diamonds and
a playhead, a transport with speed and ping-pong, and tabs Clip / Root /
Motion / Events / Check. It exports GLB with LINEAR samplers and the events
in `animations[].extras`.

Findings (measured under jsc where stated):

1. **Mirror is the inverse rotation.** Reflecting a rotation across the YZ
   plane conjugates it: `q' = (x, −y, −z, w)`. The example writes
   `(−x, y, z, w)`; on Rz(60°) its result is 120° from the right answer (the
   translation is right; its test checks only the translation).
2. **Additive** `q = ref⁻¹·q` is a delta in the bone's own frame, which is
   what venus's `sample_additive` composes with `rot · delta` — but only when
   the base pose equals the reference; the convention had to be written down
   and tested, not assumed (§2).
3. **FBX evaluation is linear between keys** on Euler channels with unwrap;
   venus's evaluator (cubic, weighted, auto-tangent, a port of ufbx blessed
   against Maya at 0.01°) exists because linear is wrong on 7 of 9 corpus
   files. Nothing of the parsing was needed.
4. Events are free strings in glTF `extras`; venus gets a section with
   stable ids.
5. Key reduction is inapplicable (venus is dense frames with constant
   elision, at the file's rate unless one is set); resampling is venus's `fps`.
6. The loop-point search mixes degrees and metres with a fixed weight and
   prefers longer loops; usable as a heuristic. It runs in Rust here so the
   page and the CLI agree, and it leaves the root out entirely: a travelling,
   turning root never meets itself, and the limbs' cycle is what is asked.
7. Root motion is extracted from the root's own track; a loop with extracted
   planar motion teleports at the wrap unless the consumer integrates
   deltas — the file stores the displacement per frame and the engine's
   consumer differences it across the loop frame (built: §4's follow-ups).
8. Chrome: hex colours in canvas and CSS, `innerHTML` templating, `style=""`,
   Node-only tests, the 64-bone cap (venus allows 128). Rewritten on the
   design system, not ported.

What carried over: the rig + clips workflow, the timeline and transport, the
op vocabulary, the validation list, and "Mark event (M)".

---

## 2. Conventions

venus space after `axes` and `scale` is Y-up. Every op runs in
`engine/anim_export` on the **local tracks** (per bone, against the engine
parent) after `tracks::build`, in this order: **mirror → root motion → loop
crossfade → additive** — extraction before the crossfade so a travelling
root is not slid back to frame 0 over the blend, mirror first so the
extracted displacement comes out mirrored. The page, `ico anim` and
`venus-mesh-tool anim` call the same function with the same options, and
the goldens hold all three to the same bytes.

- **Trim**: `range = [start, stop]` in seconds of the take (the page shows
  seconds from the take's start; the driver and the CLI use the file's
  seconds). The sampler runs over the range, so frame 0 lands on `start`
  exactly; `keyframe_count = round((stop − start)·fps) + 1`; the rate
  measure snaps the end to the file's frame grid first so its samples nest.
  A split is two exports with two ranges.
- **Rate**: the file's (`fps` 0 on the wire), or one the author sets,
  uncapped; the report measures what the engine's lerp misses at each
  segment's middle against the curves. `auto` (1–8× by measure) is gone
  (2026-09-25): frames past the file's rate buy nothing a keyframe the
  author places does not.
- **Loop frame** (a loop): read off the take's authored frames — the
  pose's largest joint gap from the last frame to the first against its
  largest joint step into the last, the root's travel and turn left out.
  Within half a step (or 0.01° / 1e-4 units) the last frame is the loop
  frame; beyond, the take was authored one file frame short and the loop
  point is one file frame after its last frame. At any rate the cycle is
  resampled onto `round(period·fps)` frames so the loop frame lands on one;
  the speed change is reported when `period·fps` is not whole, and frames
  above the file's rate that fall past the take's end are eased from its
  last frame to the first. A wrap that moves more than a step and a half
  is warned about ("the wrap jumps"). `append` / `never` force the close.
- **Suggested loop** (a query, never applied): the pair of the whole
  take's authored frames at least 0.5 s apart whose poses match best (a
  ≤ 1024-point grid at about 15 Hz, then every frame within a grid step of
  its best), the root left out, longer candidates preferred by half a unit
  per second, judged as the loop frame is — present, one file frame short,
  or no clean loop past a step and a half. Every report prints it; the page
  draws it on the timeline and applies it on a click.
- **Loop crossfade**: the last `loop_blend` seconds overlap the first — the
  tail blends onto the head (smoothstep, shortest-path slerp) and the clip
  ends that much sooner, so pose and motion run on across the wrap.
  Extracted root motion blends the same way, the tail's travel first turned
  into the heading the clip starts at (venus #1420).
- **Mirror** across the YZ plane, through the binds: each bone's world
  becomes `M·W_pair·B_pair⁻¹·M·B_i` (M the reflection, B the bind worlds),
  re-localised — the plain `q' = (x, −y, −z, w)` when the binds are mirror
  images, and right for Maya's behaviour-mirrored rigs too. Pairs by name —
  `Left/Right` words, `L_/R_`, `Lf_/Rt_`, `L./R.`, `L-/R-` prefixes, `_L_`
  infixes, `_L/_R`, `.L/.R`, `-L/-R` suffixes and their variants — only
  when the partner exists; an unpaired bone off the mirror plane is
  reported; the rest mirror in place.
- **Root motion**: the skeleton's first root, or a named bone; per frame the
  root's local splits into yaw about +Y (`atan2(fwd.x, fwd.z)` of the
  rotated +Z, the right axis when +Z is near vertical) and a remainder;
  `xz`, `y` and/or the yaw change since frame 0 leave the track for the
  `root_motion` section: `[x, y, z, yaw]` f32 per frame, the displacement
  since frame 0, yaw in radians. The root's track keeps x = z = 0 and frame
  0's height on the extracted lanes (a yaw alone turns the kept position
  back), so it turns about itself; a bone with a parent keeps frame 0's
  values. `translate(sample.xyz) · yaw(sample.yaw)` over the flattened track
  is the original pose, centred on frame 0's root. A one-short loop
  extrapolates the samples across its loop frame; the consumer differences
  across the wrap.
- **Additive**: `delta_q = ref⁻¹·q_k`, `delta_t = t_k − t_ref`, the reference
  frame 0 of the clip or the bind locals; `clip.additive: true`. Verified on
  every export: the deltas composed over the references through the engine's
  `sample_additive` at weight 1 give the source back. The page shows that
  composition.
- **Events**: named tracks, `events: [{name, keys: [{time, value}]}]`,
  at most 64 tracks and 64 events, each key an i32 value (0 when none is
  given), within the clip; the loader flattens them into one list in firing
  order, times on a 1/8192 s grid, the track index packed beside the time.
  Events of one name share a track. Names longer than 30 bytes are cut and
  reported.
- **Clip metadata**: `clip.name` (the page's default: the file's stem, and
  the take's name when there are several; the CLI's the same), `clip.source`
  ("file: take", informational), `clip.loop_hint` (the clip is a cycle: the
  engine plays it looped when the resource table leaves `loop_mode` at Default),
  `clip.additive`, `clip.root_motion`.
- **Determinism**: a lane whose whole range is within the constant tolerance
  is flat, and a flat lane within the tolerance of zero is written as zero;
  root-motion samples and varying minima snap their dust the same way. The
  arithmetic's residue (1e-17 from a native `sin` against the wasm's) would
  otherwise land in the header, and the two builds would write different
  bytes for the same clip — the cross-repo gate exists to forbid that.

---

## 3. The `.anim` additions (discussed and agreed 2026-09-24)

Every key is optional on read (an absent one keeps its default), so files
written before them load unchanged; the parser is strict the other way (an
unknown key fails), so a clip written after this does not load in an engine
built before it. The default export's digest moved once because the writer
always emits the new keys.

| addition | change | cost | reversal |
|---|---|---|---|
| events | `AnimEventV2 {time, name, id}` list in the header; the loader fills `AnimClipData.events` (which `sample_with_events` already dispatched and nothing filled) and `event_names` | one struct, two load-data fields, one clip field | delete them; the writer stops emitting; clips written with `events:` are re-exported |
| clip metadata + additive flag | `clip.name`, `clip.source`, `clip.loop_hint`, `clip.additive`, `clip.root_motion`; `AnimClipData.{clip_name, loop_hint, additive}` | six header fields, three clip fields | as above |
| root motion | `AnimSectionId::RootMotion`, `keyframe_count × 16` bytes after the keys, validated against the bytes present before its samples are sized (the #441 alloc gate); `AnimClipData.root_motion` | one variant, one field each side; no runtime reader yet | remove them |
| the loop hint's consumer | one branch at install: `loop_hint` sets `Loop` when the mode is still Default | one branch | delete the line |
| `AnimParams` v2 | 80 bytes: flags, range, loop blend, the events and names by pointer; `anim_loop_points`, `anim_export_header/event/root_motion`, `anim_file_name/header/event/root_motion` | the driver asserts the size, so wasm and driver land together | the 32-byte struct |
| `AnimParams` v3 (2026-09-25) | 96 bytes: the seconds (range, loop blend, min loop, event times) f64, so the page's bytes are the tool's for any range; flag 8 retired (`fps` 0 is the file's rate), unknown and contradictory flags refused, counts and pointers checked before use; `anim_suggest_loop` for `anim_loop_points`; `anim_export_name/file_name/def`, `anim_file_def`; events read by count | the driver asserts the size | v2 |

The YAML key for the loop hint is `loop_hint` (a `loop:` key would need a
key-override arm in `yaml_impl!`, which was declined).

---

## 4. The plan, as built

| step | where | what |
|---|---|---|
| 1 | site | `anim/lib/{clips,timeline-model,report}.js`, `tests/api/anim.js`, `tests/scenarios/anim.js` (the `anim.*` goldens moved from the mesh page) |
| 2 | site | the mesh worker loses its anim messages; `setupDrop` takes many files |
| 3 | site | `shared/mesh-preview.js` `setPose`: the engine's dual-quaternion skinning |
| 4 | site | `anim/timeline.js` |
| 5–9 | venus | `engine/animation` (the format), `core/mesh_import` (the range), `engine/anim_export` (`ops.rs`, the writer, the verification, the report, the deterministic quantiser), `mesh_tool anim` (the keys), `engine/mesh_export_wasm` (`AnimParams` v2) |
| 10 | site | the driver's v2 params, `tinyFBX({ cycle })`, the op goldens pinned in both repos |
| 11 | site | the page, the worker, the chrome, this file |
| 12 | site | `ico anim`, `ico.anim()`, `llms.txt`, the skill, the parity goldens |

Follow-ups, discussed 2026-09-25 and decided: **built** — the engine's
consumers of the additions (venus `engine/animation/CLAUDE.md` "What a sample
fires and moves": the last sample's events in a fixed eight-slot list on the
controller, not a queue, read in LateUpdate because a `play_on_start` rig
now samples between the scripts' Update and LateUpdate; the root-motion step
in the entity's own frame, yaw-compensated and wrap-aware, blended across
states, applied by nothing but a script's mover; the additive-mismatch
warning once per state; the loop hint re-read each sample, since a YAML
controller binds before its clips load; C# `AnimController.FiredEvents` /
`RootDelta`, `AnimationClip.Event*`) and the preview's Root motion check
(`lib/root-pose.js`: the sample lerped at the transport's time and
`T(d) · R_y(yaw)` as one dual quaternion on the left of every bone's, so the
rig walks off and snaps back at the wrap). **Not built, by decision**:
retargeting by name map on the page (built 2026-11-30 for scripts, names
exact: `ico anim --retarget-from`), glTF skins and clips, and a
header that writes its keys only when non-default (no reader outside this
repo, and every digest would move again).

## Status

Built 2026-09-24. venus: format additions `77e2979f`, the range `5b7fbf45`,
the ops `f66c68aa`, the tool keys `9159a378`, the wasm ABI `fbc4bd55`, loop
detection without the root and the cycle pins `f9ae5f88`, the deterministic
quantiser `e447d39b` and `ac103e93`, the design doc's §11 and the crate docs
`9356730b`. Site: steps 1–4 and 10–12 as commits on `main`, `ico anim` /
`ico.anim()` last (`e1d341a`: the flag table in `llms.txt` and on `/cli/`,
the skill, `anim.parity*` and `browser.flat.anim*` holding the CLI and the
flat call to the page's driver). The fourteen clip digests (`tiny-anim`,
thirteen `tiny-cycle` ops) are pinned identically in both repos; the suite
is 1104 checks. Every step of §4 is done; its follow-ups paragraph says what
was built after and what was decided against.

Revised 2026-09-25 after a review of the push (venus #1210–#1221): the rate
is the file's unless set (`auto` removed); a loop's frame lands on a frame
at any rate, present or one file frame short by motion; the suggested loop
replaces detection; the mirror goes through the binds; the root's extracted
lanes pin at 0; the crossfade overlaps; the default name, the file name and
the resource entry come from venus; `AnimParams` v3. Fifteen clip digests are
pinned in both repos (`rangeInexact` added: a start f32 cannot hold); the
suite is 1113 checks.
