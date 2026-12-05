# SDF from Mask: implementation notes for 2-field and 3-field output

Working notes for replacing the 3-channel path in `sdf/index.html`, written 2026-09-17
after profiling the current code and reading the msdfgen 1.13 source. Sections:

1. What the current 3-channel path does and why it fails
2. Shared front end: bitmap to oriented polylines with real corners
3. Two-field output (R, G; decode with `min`)
4. Three-field output (true MSDF; decode with `median`)
5. Optimizations
6. Validation
7. References
8. Review of the implementation (commit 70241b1), including corrections to sections 2.2, 2.3 and 6

Terminology. *Working pixels* are input-image pixels (the mask, the distance transform).
*Texels* are output pixels. `f = inputWidth / outSize` converts texels to working pixels;
`spread_w = spread * f` is the spread in working pixels. *Convex corner* points outward
(tip of a V, end of a serif); *concave corner* points inward (inner corner of an L).

---

## 1. Current state

Measured with the page's own functions run under JavaScriptCore (`jsc`) on a synthetic
mask (a 45-degree diamond, a ring, an axis-aligned square), spread 16, output 256:

| Input   | Traced segments | Distance evaluations | 3-ch time | 1-ch time |
|---------|-----------------|----------------------|-----------|-----------|
| 256²    | 854             | 3.7 M                | 95 ms     | 7 ms      |
| 512²    | 1708            | 29 M                 | 0.65 s    | 16 ms     |
| 1024²   | 3420            | 235 M                | 4.9 s     | 58 ms     |
| 2048²   | 6824            | 1.9 B                | ~40 s     | 227 ms    |

Two independent defects:

- **Cost.** The vector search radius is `1.5 * spread_w`, the grid cell equals that radius,
  and every segment is inserted into every cell within the radius. Work is therefore
  (pixels within the band) × (segments within the radius), and both factors grow with input
  size. Everything runs synchronously on the main thread, so the tab freezes.
- **No corner information.** Marching squares turns every diagonal or curve into a staircase
  of 1 px segments (91% of segments were 1 px long). Every step is a 90-degree turn, so
  `isCorner` flags every vertex (853 colour changes across 854 segments) and the colouring is
  pixel noise. Each channel stores the unsigned Euclidean distance to the nearest segment of
  its colour with the sign copied from the mask. msdfgen stores the signed *perpendicular*
  distance with the sign taken from edge orientation; that is the mechanism that makes the
  median reconstruct a corner. Result: `median(R,G,B)` equalled the 1-channel field to within
  0.71 px everywhere (the residue is a half-pixel convention offset). At a pixel 2.5 px
  diagonally outside a square corner all channels read -3.536; msdfgen reads -2.5.

Douglas-Peucker on the traced contours fixes only the cost: at 1 px tolerance 6824 segments
become 232, but every vertex of a polygonised circle is still a "corner" under msdfgen's
vertex-angle test (92 segments, 92 corners). Corner detection has to be scale-aware
(section 2.3); msdfgen never needs this because its input is Bézier outlines from fonts or SVG.

Other things to know about the page:

- The 2-channel case is half wired. `drawPreview` decodes it as `min(r,g)` and `download`
  writes 255 into blue, but the channel selector has no 2-ch button and `generate` has no
  branch for `S.chan === 2` (it would fall into `computeMSDF`).
- `traceContours` follows "the first unused edge", so contour orientation is arbitrary per
  contour and at saddle vertices (two inside pixels touching diagonally) it may join two
  contours or split one. Both field types below need consistent orientation (section 2.1).
- The 1-channel field measures pixel-centre to pixel-centre (±1 at the boundary); the vector
  field measures pixel-centre to pixel-edge (±0.5). Pick one convention when mixing them.

---

## 2. Shared front end: bitmap to polylines with real corners

Both output types need the same thing msdfgen gets for free from a font: a closed outline
per contour, consistently oriented, made of smooth runs separated by an explicit list of
corners with a tangent on each side. This is the only genuinely hard part, and it is
unavoidable: a corner is exactly the information a raster distance field throws away.

### 2.1 Trace and orient

Keep the marching-squares tracer (vertices on pixel corners, integer coordinates). Then:

- Compute the signed area of each contour and reverse it as needed so outer contours are
  counter-clockwise and holes clockwise (or the opposite; just be consistent). With the mask
  available, an alternative is to test the pixel on one side of any edge.
- Resolve saddle vertices with a fixed turn policy (potrace's `turnpolicy`, section 2.1 of
  the potrace paper): when four edges meet, always turn the same way relative to the current
  direction rather than taking the first unused edge.
- Drop contours enclosing less than about one texel of area (`f²` working pixels); they cannot
  be represented at output resolution and only add segments.

### 2.2 Simplify

Douglas-Peucker with tolerance 0.75 to 1.0 working px, run on the closed contour by splitting
it at the point farthest from vertex 0 and simplifying both halves. Tolerance must exceed
0.5 px or a 45-degree staircase survives (measured: 0.5 px kept 94% of segments, 0.75 px
kept 11%, 1.0 px kept 3%). Potrace's optimal-polygon step (paper section 2.2, "straight
paths" plus a penalty minimisation) is the higher-quality alternative if DP corner placement
turns out to wobble; it is also what its corner test below expects.

Line segments are sufficient for distance evaluation. There is no need to fit Béziers: with
tolerance ≤ 1 working px the polyline error is far below one texel.

### 2.3 Corners

Do not classify polyline vertices by their turn angle: after simplification a curve is a
chain of chords whose turn angles are all above msdfgen's default threshold (3 rad, which
flags any turn above about 8 degrees). Estimate tangents over a window instead.

Recommended method (chord-angle, in the spirit of Chetverikov and Szabó's high-curvature
point detector):

1. Window `W = max(4, 3 * f)` working pixels, so about three texels of arc on each side.
2. For every polyline vertex `v`, take the point `a` at arc length `W` before `v` and the
   point `b` at arc length `W` after `v` (interpolated along the polyline). Left tangent is
   `v - a`, right tangent is `b - v`. Turn angle is the angle between them.
3. Candidate corner if the turn exceeds `θ_c`. Start at 30 degrees; expose it as a
   "corner angle" control the way msdfgen exposes `-angle`. Raster tangents over a 4 px
   window are noisy by a few degrees, so msdfgen's 8-degree default is too low here.
4. Non-maximum suppression: keep only vertices whose turn is a local maximum within `±W`
   along the contour.
5. Record for each corner its position, its two tangents, and its type: convex if the turn
   has the same sign as the contour orientation, concave otherwise.

Potrace's alternative (paper section 2.3.3): for each vertex compute the parameter `α` of
the Bézier that would round it, corner if `α > αmax`, default `αmax = 1`. It works on the
optimal polygon rather than on a DP polyline.

After corners are fixed, refit the tangents on each side by least squares over the run
between the corner and the next corner, clipped to `W`. These fitted tangents, not the raw
chords, define the edge lines used below.

Limits to state in the UI: features and gaps smaller than about `f` working pixels are
sub-texel and cannot be preserved by any field; corners are quantised to the working grid
(≤ 0.5 px), which becomes ≤ `0.5 / f` texels.

---

## 3. Two-field output

> Superseded in part: the concave half of this section (cut wedges, the `max` merge in 3.2
> step 3, and the prediction in 3.1 that it looks better than Euclidean rounding) was built,
> measured and removed. See 8.6. The convex construction is as described.

Reference: Green 2007, section 4.3 "Sharp corners": "with two channels, the intersection of
two edges can be accurately represented by performing a logical AND in the pixel shader. In
Figure 8, we have stored these two edge distances in the red and green channels of a single
texture, resulting in a well-preserved pointy corner." The rest of this section is how to
build those two fields from raster distance transforms and what happens at concave corners.

### 3.1 The limit

With one decode rule the two channels can sharpen only one corner type. A convex corner is
an intersection of two half-planes (decode `min`); a concave corner is a union (decode
`max`). The shader cannot switch per texel: just outside a convex corner and just inside
the arm of a concave corner the texel holds the same pair of values, one positive and one
negative, but must decode to opposite signs. This is why the MSDF thesis adds a third
channel and takes the median. Choose `min`: convex corners come out as sharp as MSDF,
concave corners get single-channel pseudo-distance quality (a straight-edged field with a
slightly softened crease, visibly better than Euclidean rounding). For text that is the
right trade: stroke ends, serifs and the apexes of A, V, W, M are convex; the inner corners
of L, T, E, H are the minority.

### 3.2 Construction

Inputs: mask `S`, corner list from section 2. All raster, all O(n).

1. **Two masks.** `A = S`, `B = S`. For each corner with apex `P`, incoming tangent `t1`
   (edge 1 arriving at `P`) and outgoing tangent `t2` (edge 2 leaving `P`):
   - Wedge for `A`: the sector at `P` between the *continuation* of edge 1 (ray `P + s·t1`)
     and edge 2 (ray `P + s·t2`), radius `L`. Its boundary through `P` is edge 1 continued
     straight.
   - Wedge for `B`: the sector between edge 1 (ray `P - s·t1`) and the *backward
     continuation* of edge 2 (ray `P - s·t2`), radius `L`. Its boundary through `P` is edge 2
     continued straight.
   - Convex corner: the wedges lie outside `S`. Add them: `A |= wedgeA`, `B |= wedgeB`.
   - Concave corner: the wedges lie inside `S`. Cut them: `A &= ~wedgeA`, `B &= ~wedgeB`.
   - Rasterise each wedge as the triangle `(P, P + L·u, P + L·v)` with a scanline fill.
   - `L = clamp(spread_w / sin(turn), 2·spread_w, 8·spread_w)`. The chord that closes the
     wedge creates a fake corner at distance `L`; the other channel hides it as long as
     `L·sin(turn) > spread_w`. Very acute corners hit the cap and may show a small blob on the
     extension line; msdfgen has the analogous acute-corner artefact.
2. **Two signed fields.** `fieldA = computeSDF(A)`, `fieldB = computeSDF(B)` (four unsigned
   Felzenszwalb passes in total, about 120 ms at 1024²).
3. **Merge.** Default `R = fieldA`, `G = fieldB`. Within radius `L + spread_w` of every
   concave apex write `R = G = max(fieldA, fieldB)` instead. The radius must cover the whole
   cut wedge plus the spread band; a texel inside a cut wedge with `R = fieldA < 0` would
   decode to a hole. Where a convex and a concave apex are closer than that, the nearer apex
   wins. Away from corners the two fields are identical, so regimes join seamlessly.
4. **Downsample per channel** (the existing box filter, each channel separately), map with
   `0.5 + d / (2·spread_w)`, clamp.
5. **Blue channel.** Either 255 (current `download`) or, more usefully, the plain 1-channel
   field for glow, outline and shadow effects at no extra cost.

Why it works, in one line per case (`d1`, `d2` = perpendicular distances to the two edge
lines):
- convex, outside, in the corner's cone: `min(-d1, -d2) = -max(d1, d2)`, the sharp field.
- convex, inside: both channels equal the distance to the nearer real edge.
- concave, inside, in the cone: `max(d1, d2)`, the sharp union field.
- concave, outside: both channels equal the plain field.
- along an edge, in `A`, `B` and `S` alike the nearest boundary is that edge.

Channel `G` is discontinuous along the ray where the nearest feature switches from edge 1
to the apex, but there it is always the larger of the two, so the `min` never sees the
jump, including after bilinear interpolation. Same for `R` on the other ray.

### 3.3 Robust wedges

A wedge of length `2·spread_w` can cross a neighbouring stroke (tight counters, small text)
and fill a gap in `A`. If another wedge fills the same gap in `B`, the gap disappears. Two
mitigations, in order of effort:

- Clip every wedge to pixels whose nearest boundary point belongs to that corner's two
  edges. This needs the argmin of the distance transform: extend `dt1d` to return the
  parabola index, so each working pixel knows its nearest boundary pixel, then map boundary
  pixels to polyline runs. Exact and cheap.
- Otherwise clip wedges to `dilate(S, spread_w)` and accept artefacts in gaps narrower than
  two spreads, which is also where MSDF without error correction fails.

### 3.4 Decode

```glsl
float d = min(texture(t, uv).r, texture(t, uv).g);   // sample first, combine after
float w = fwidth(d) * 0.75;                           // or screenPxRange as in msdfgen
float a = smoothstep(0.5 - w, 0.5 + w, d);
```

Sampling must happen per channel before the `min`; the page's preview already does this.

---

## 4. Three-field output (MSDF)

Port msdfgen rather than approximate it. The local copy at
`~/Downloads/godot-master/thirdparty/msdfgen/core/` is upstream 1.13
(commit 1874bcf, 2025). Files: `edge-coloring.cpp`, `edge-segments.cpp`,
`edge-selectors.cpp`, `contour-combiners.cpp`, `ShapeDistanceFinder.hpp`, `msdfgen.cpp`,
`MSDFErrorCorrection.cpp`, `generator-config.h`.

### 4.1 Shape

- Contours: the oriented polylines of section 2, each edge a `LinearSegment`. msdfgen's
  `Shape::normalize()` splits single-edge contours in thirds and pushes apart edges that
  meet at a cusp (a 180-degree turn, `deconvergeEdge`); with simplified polylines the first
  never triggers and the second only at hairline spikes, which section 2.1 already drops.
- Corners: the explicit list from section 2.3, *not* the vertex-angle test in
  `edgeColoringSimple`. Port the colouring but feed it `corners[]` per contour.
- A bitmap yields non-overlapping contours, so `SimpleContourCombiner` is enough
  (`overlapSupport = false`). Only vector input with self-intersections needs the
  `OverlappingContourCombiner` winding logic.

### 4.2 Colouring (`edge-coloring.cpp`)

The existing JS port of `edgeColoringSimple` matches 1.13 except the teardrop case, which
should use `symmetricalTrichotomy(i, m)` (returns -1/0/1 balanced over the contour) instead
of `i / m` thirds. Rules the port must keep:

- Colours are the secondary colours `CYAN=6`, `MAGENTA=5`, `YELLOW=3`; adjacent splines share
  exactly one channel.
- `switchColor` with the `banned` colour on the last spline so it does not clash with the
  first; `initColor`/`seedExtract3` and `seedExtract2` consume the seed exactly as upstream
  so a seed control reproduces upstream output.
- Contours with one corner get three colours split by `symmetricalTrichotomy`; contours with
  fewer than three edges are split into thirds first.

Alternatives worth exposing later: `edgeColoringInkTrap` (stable when the shortest edges are
removed; better for ink-trap typefaces) and `edgeColoringByDistance` (assigns different
colours to edges that are close together; best average quality, much slower because it
solves a graph problem over all edge pairs).

### 4.3 Per-texel distance (`edge-selectors.cpp`, `edge-segments.cpp`)

This is the part the current code lacks. For one query point `p`, per channel:

1. For every edge carrying the channel, `LinearSegment::signedDistance(p, param)`:
   `param = dot(p - a, b - a) / |b - a|²`; if `0 < param < 1` the distance is the signed
   orthogonal distance (sign from which side of the edge `p` lies, via the cross product with
   the edge direction); otherwise the distance to the nearer endpoint, signed by
   `cross(p - a, b - a)`, with a `dot` tie-breaker = |cos| between the edge direction and the
   endpoint-to-point vector. `SignedDistance::operator<` compares `|distance|` first and
   prefers the smaller `dot` on ties, which picks the edge that is more perpendicular to the
   query at a shared vertex.
2. Keep the minimum true distance and its edge (`addEdgeTrueDistance`).
3. Perpendicular candidates: at the edge's start vertex, if `p` is on this edge's side of
   the corner bisector (`add > 0`, the dot with the normalised sum of the previous and current
   directions) and lies behind the start point along the edge (`getPerpendicularDistance`
   with `-aDir` requires `dot(p - a, -aDir) > 0`), take the perpendicular distance to the
   edge's infinite line when it is smaller than the true distance and feed it to
   `addEdgePerpendicularDistance`, which tracks the largest negative and smallest positive
   perpendicular distance separately. Mirror case at the end vertex (`bdd > 0`, `bDir`).
4. `computeDistance`: start from the perpendicular minimum with the same sign as the true
   minimum, then let the nearest edge override it with `distanceToPerpendicularDistance`
   when `p` is beyond its endpoint and that perpendicular distance is smaller in magnitude.

The sign is the side of the edge given by `cross(p - a, b - a)`, so which orientation
reads as inside is fixed by contour winding; msdfgen's `Shape::orientContours()` (Shape.h:
"attempts to orient them to conform to the non-zero winding rule") is the reference for
arbitrary input, and section 2.1 makes the choice once for bitmaps. Verify with the corner
test in section 6, and keep the `S.sign` flip as a final multiply.

Query points are output texel centres mapped into working space
(`transformation.unproject(x + .5, y + .5)`), one query per texel, no supersampling. The
generator walks rows in alternating x direction so consecutive queries are neighbours, which
is what makes the edge cache (section 5.2) effective.

Distance mapping: `0.5 + d / pxRange` with `pxRange` in texels (`2·spread` here).

### 4.4 Error correction (`MSDFErrorCorrection.cpp`)

Without this pass, an MSDF shows the well-known blobs where two same-coloured edges are
close, and thin features can vanish. Upstream does it in four steps on the output texels:

1. `protectCorners`: for every colour change along a contour (a corner), mark the four
   texels enveloping the corner as protected.
2. `protectEdges`: mark texels where an edge passes between them and the channel values
   agree with that (`edgeBetweenTexels`), and texels with extreme channel values
   (`protectExtremeChannels`).
3. `findErrors`: for each texel and each of its 8 neighbours, check whether the interpolated
   median between the two would cross 0.5 in a way the individual channels do not
   (`hasLinearArtifact`, and `hasDiagonalArtifact` through the bilinear quad). The expected
   per-texel delta is `minDeviationRatio` (default 1.111) times one texel of distance; a
   larger jump is an artefact. With a distance check mode other than
   `DO_NOT_CHECK_DISTANCE` it also evaluates the true shape distance at the suspected
   position and only flags the texel if the correction improves the error by
   `minImproveRatio` (default 1.111).
4. `apply`: every flagged texel gets all three channels set to their median, i.e. it becomes
   locally single-channel.

Modes: `EDGE_PRIORITY` (default: fix artefacts unless doing so damages an edge or corner),
`INDISCRIMINATE`, `EDGE_ONLY`, `DISABLED`. The shape-free variants
`msdfFastEdgeErrorCorrection` and `msdfFastDistanceErrorCorrection` are the ones to port
first; the true-distance check can use the 1-channel distance transform sampled at the texel
instead of a shape query, which is cheaper than upstream.

### 4.5 Decode

Standard msdfgen shader: `median(r, g, b)`, then
`screenPxRange = pxRange * (screenTexelSize / textureTexelSize)`, clamped to ≥ 1,
`alpha = clamp((median - 0.5) * screenPxRange + 0.5, 0, 1)`. The preview's
sample-then-median order is already right. A fourth channel holding the true SDF
(`generateMTSDF`) gives effects the same 1-channel data as section 3.2 step 5.

### 4.6 Raster shortcut (approximation only)

Three distance transforms over boundary pixels tagged with each colour give, per texel, the
nearest boundary pixel per channel; the perpendicular distance to that pixel's fitted tangent
line, signed by the cross product, reproduces `computeDistance` for the *nearest* edge. It
does not reproduce step 3 of section 4.3, the perpendicular candidates from non-nearest
edges, so regions beyond a corner where another edge's extension is closer come out
different from upstream. Use only if the vector port is too slow after section 5, which the
measurements say it will not be.

---

## 5. Optimizations

Ordered by payoff.

### 5.1 Segment count

Simplification is the lever, not the grid: 6824 → 232 segments at 2048² with 1 px
tolerance. With a few hundred segments, msdfgen's own strategy of testing every edge per
texel is fine at 256² (65 k texels × 232 edges ≈ 15 M cheap tests), and the grid becomes an
optimisation for 1024² output only.

### 5.2 Evaluate at output resolution

The current pipeline evaluates at working resolution and box-averages the mapped values.
msdfgen evaluates once per output texel. At 2048² input and 256² output that is 65 k queries
instead of 2.3 M, a 35× cut before any other change, and averaging is not needed for a field
that is piecewise planar by construction. Keep the working-resolution distance transform for
the 1-channel output and for the band test below.

### 5.3 Band test

Texels whose 1-channel distance exceeds `spread_w + f` decode to 0 or 1 regardless of
channel content. Write the clamped value and skip the vector query. Use `spread_w + f`, not
`1.5 × spread_w`; the margin only has to cover interpolation reach.

### 5.4 Edge cache (upstream `EdgeCache`)

Per edge, upstream caches the last query point, its absolute distance, and the domain and
perpendicular distances at both ends. `isEdgeRelevant` skips an edge when, given how far the
query moved (`DISTANCE_DELTA_FACTOR = 1.001` times the move), it cannot beat the current
minimum in any of those quantities. Serpentine row order keeps the move to one texel. With
hundreds of edges this replaces the grid entirely; port it if profiling shows the per-texel
loop dominating after 5.1 to 5.3.

### 5.5 Grid, if kept

Fixed cell size (8 or 16 working px) independent of spread, insert each segment into the
cells its own bounding box touches, and walk the `ceil(radius / cell)` neighbourhood at query
time. Same candidate set as now, far less insertion work, and the cell size no longer scales
with input.

### 5.6 Working-resolution cap

The distance transform is O(n) but 2048² still costs 227 ms per signed field and four fields
for the two-field path. Tracing and simplification are cheap at full resolution (32 ms at
2048²), and polylines scale for free, so trace at full input resolution and rasterise the
mask, wedges and transforms at `min(input, 4 × outSize)`. Area-average the source before
thresholding when downscaling; thresholding then downscaling aliases.

### 5.7 Responsiveness

Everything after `getImageData` is DOM-free. Move it into a Web Worker created from an
inline text script, the pattern `dxt/index.html` already uses, and transfer the mask in and
the Float32 channels out. Post progress per row block. Keep a token like `normals/` so a
new Generate cancels the previous job. If it stays on the main thread, yield every 64 rows
with `await` and re-check the token after each yield.

### 5.8 Inner-loop details

Float32Array for fields, not Float64 (the transform itself can stay Float64 for the
parabola arithmetic). `Math.sqrt(dx*dx + dy*dy)` rather than `Math.hypot` in hot loops.
Preallocate per-channel min arrays once. Precompute per segment: direction, inverse
squared length, and the unit normals used for the perpendicular tests.

---

## 6. Validation

Numeric harness. There is no Node on this machine, but macOS ships the JavaScriptCore shell,
and the algorithms are ES modules under `sdf/lib/` (see 8.7), so a driver imports them
directly:

```sh
alias jsc=/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc
jsc -m tests/run.js -- sdf          # golden regression checks (tests/scenarios/sdf.js)
jsc -m bench.js -- 1024             # ad hoc: import { runSdfJob } from './sdf/lib/pipeline.js'
```

Checks that distinguish a working implementation from the current one:

- Corner test: a pixel 2.5 px diagonally outside an axis-aligned square corner must decode
  to -2.5 (perpendicular distance), not -3.536 (Euclidean). Two-field: `min(R,G)`;
  three-field: `median`.
- `|median - sdf1|` over the band must be non-zero near corners and near zero along
  straight edges.
- Colour changes per contour must equal corner count, not segment count.
- Time at 2048² input must be within a small factor of the 1-channel time.
- Visual: a glyph rasterised at 2048 px, encoded at 64 texels, rendered at 8× in the test
  view. Compare against msdfgen's own output for the same glyph from an SVG
  (`msdfgen msdf -svg glyph.svg -size 64 64 -pxrange 8 -o ref.png`); the core library in
  the Godot tree builds without dependencies, and the CLI needs FreeType only for font
  input.

---

## 7. References

- Viktor Chlumský, *msdfgen*, https://github.com/Chlumsky/msdfgen. Local copy of 1.13:
  `~/Downloads/godot-master/thirdparty/msdfgen/core/`. Master's thesis "Shape Decomposition
  for Multi-channel Distance Fields" (CTU Prague, 2015), linked from the README:
  https://github.com/Chlumsky/msdfgen/files/3050967/thesis.pdf. Modes `sdf`, `psdf`
  (perpendicular/pseudo distance, single channel, sharp corners with artefacts), `msdf`,
  `mtsdf`.
- Chris Green, "Improved Alpha-Tested Magnification for Vector Textures and Special
  Effects", SIGGRAPH 2007 course *Advanced Real-Time Rendering in 3D Graphics and Games*,
  Valve. Section 4.3 "Sharp corners" is the two-channel AND method; Figure 8 shows it.
  https://steamcdn-a.akamaihd.net/apps/valve/2007/SIGGRAPH2007_AlphaTestedMagnification.pdf
- Pedro Felzenszwalb and Daniel Huttenlocher, "Distance Transforms of Sampled Functions",
  *Theory of Computing* 8(19), 2012. The `dt1d` / `distanceTransform` in the page.
  https://cs.brown.edu/people/pfelzens/dt/
- Peter Selinger, "Potrace: a polygon-based tracing algorithm", 2003. Path decomposition
  with turn policy (2.1), optimal polygon from straight paths (2.2), corner detection via the
  Bézier parameter α with default `αmax = 1` (2.3.3).
  https://potrace.sourceforge.net/potrace.pdf
- David Douglas and Thomas Peucker, "Algorithms for the reduction of the number of points
  required to represent a digitized line or its caricature", *Cartographica* 10(2), 1973.
- Dmitry Chetverikov and Zsolt Szabó, "A simple and efficient algorithm for detection of
  high curvature points in planar curves", Proc. 23rd Workshop of the Austrian Pattern
  Recognition Group, 1999. Chord-angle corner detection on digital curves.

---

## 8. Review of the implementation (commit 70241b1, 2026-09-17)

Section 1 describes the code before this commit. This section compares the new code with
sections 2 to 6. All numbers come from the worker source run under `jsc`.

Harness. The command in section 6 no longer works: the algorithms now live in the worker
text block, and the `// ---------- pipeline ----------` marker occurs twice. Use:

```sh
cat > prelude.js <<'EOF2'
var onmessage; const LOGS = [];
globalThis.postMessage = () => {};
globalThis.setTimeout = (fn) => Promise.resolve().then(fn);
globalThis.console = { log: (...a) => LOGS.push(a.join(' ')) };
EOF2
{ cat prelude.js; sed -n '/id="sdfWorkerSource"/,/^<\/script>/p' sdf/index.html | sed '1d;$d'; cat driver.js; } > bench.js
```

### 8.1 What matches

- Section 6 corner test, three-field: exact. Texel centres 0.5, 1.5, 2.5, 4.5 texels
  diagonally outside a square corner decode to -0.500, -1.500, -2.500, -4.500 at f = 1, 4, 8.
  A concave corner (L shape) is equally exact. Straight edges are exact.
- Two-field: convex and concave corners both read the same value as a straight edge at the
  same perpendicular distance, so both are sharp at texel centres. No holes or blobs on the
  L-shape test.
- Colour changes per contour equal the corner count (4 and 4 on the square and diamond at
  256 and 512), not the segment count.
- Time on the section 1 mask, spread 16, output 256:

  | Input | Segments | Corners | 1-ch  | 2-ch   | 3-ch   | 3-ch before |
  |-------|----------|---------|-------|--------|--------|-------------|
  | 256²  | 51       | 8       | 10 ms | 29 ms  | 103 ms | 95 ms       |
  | 512²  | 98       | 8       | 14 ms | 50 ms  | 124 ms | 0.65 s      |
  | 1024² | 156      | 9       | 51 ms | 192 ms | 171 ms | 4.9 s       |
  | 2048² | 317      | 9       | 58 ms | 221 ms | 299 ms | ~40 s       |

- Implemented as written: 2.1 orientation and sub-texel drop, 2.2 closed Douglas-Peucker,
  2.3 window, threshold, convex/concave typing and line-fit tangents, 3.2 wedges, merge and
  blue channel, 3.3 argmin clipping, 3.4 decode (the preview also flips to `max` for
  +outside), 4.2 colouring with `symmetricalTrichotomy` and BigInt seed, 4.3 distance
  selection (checked line by line against `edge-selectors.cpp` and `edge-segments.cpp`),
  4.4 error correction (shape-free, no distance check), 5.2, 5.3, 5.4, 5.6, 5.7 worker.
  The edge cache prunes 88 to 93% of edge tests.

### 8.2 Defects

1. **Saddle turn policy crosses instead of turning (2.1).** `traceContoursFE` scores
   candidates "straightest first". At a saddle all four edges exist, so it always goes
   straight, which swaps the inside from one side of the path to the other. Two 40 px
   squares touching diagonally trace as one figure-8 with signed area 0 and the contour is
   dropped: the vector paths see no shape and three-field output fills the whole band with
   1.0. With 60 px and 30 px squares the figure-8 survives and the smaller square decodes
   with inverted sign (0.34 just inside its edge, should be 0.66). Potrace chooses between
   left and right only. Exclude the straight candidate at a saddle.
2. **Two corners on one apex create a ghost shape (2.3, 4.1).** Non-maximum suppression
   uses `turn[j] > turn[i]`, so two vertices with equal turn both survive. Both are then
   snapped to the same fitted apex in `msdfBuildShape`, leaving an edge 0.06 px long with its
   own colour and an arbitrary direction. Its perpendicular extension claims a half-plane.
   This happens on the section 1 diamond at 1024² and 2048² (5 corners instead of 4): a
   mirrored triangle about 25 texels wide decodes as inside below the bottom apex, and error
   correction does not catch it. Break ties by index, and drop or merge edges shorter than
   about 1 px after snapping.
3. **Leftover vertex next to a snapped apex.** Simplification leaves two vertices at a
   diagonal tip, e.g. (415,255) and (415,257). Only one is snapped, so a 1 px stub remains
   and carries the next spline's colour. msdfgen then treats the tip as a chamfer: beyond the
   right diamond apex the median reads -0.79, -1.76, -2.72 where a pointed corner gives
   -0.35, -1.06, -1.77. The 0.5 contour is off by only 0.25 texel, but outline and glow
   offsets get a flat tip. Remove polyline vertices within the fit's 2 px skip distance of
   an apex.
4. **Corners closer together than W are lost (2.3).** See 8.4: this one is the notes' fault.
   A stem 2 or 3 texels wide gets 2 of its 4 corners; 6 texels wide gets all 4. At 2 texels
   the surviving tangent is rotated 22 degrees ([0.92, -0.38] for [1, 0]) and the apex lands
   3.3 working px (0.41 texel) off, because `origRunPts` walks W past the next corner.
   `runPts`, which stops at the next corner as section 2.3 asks, exists but is never called.
5. *(Gone: the merge loop was removed with the concave handling, see 8.6.)*
   **Two-field merge is O(pixels × corners²).** For every pixel inside every concave
   corner's disc the code searches all corners for the nearest apex. 144 L shapes (864
   corners) at 2048² → 256: 2-ch 45 s, of which 45.0 s is that loop; 216 corners: 2.9 s of
   3.2 s. Compute nearest apex once per pixel: seed `distanceTransformArgmin` with the apex
   pixels and look the type up from the argmin.
6. **Three-field cost at 1024 output.** Same 864-corner input → 1024²: 16.6 s, 16.0 s of it
   in the per-texel loop (every texel still visits every edge to ask the cache). This is the
   case section 5.5 kept the grid for; it was not implemented. Error correction is 0.55 s.
7. **Cancellation does not cancel (5.7).** `generate()` posts `cancel` then `generate` back
   to back. The worker handles them in that order, and `runJob` resets `W.cancelled = false`
   before the first job's next timer fires, so the first job runs to completion alongside the
   second (simulated queue: both results posted). It also reads the second job's `W.spread`
   for error correction. Compare a per-job id instead (`if (W.jobId !== myJobId) return`),
   as the dead main-thread copy does with `S.genToken`. The 1-ch and 2-ch jobs never await,
   so their `W.cancelled` checks cannot fire at all.
8. **Colour state is reset per contour (4.2).** Upstream calls `initColor(seed)` once per
   shape and carries `color` across contours; `msdfColorContour` re-initialises per contour,
   so with seed 0 every contour starts MAGENTA (upstream: MAGENTA, then YELLOW, ...). Decode
   is unaffected; it breaks "a seed control reproduces upstream output".

### 8.3 Not done, or left over

- No "corner angle" control and no seed control (2.3, 4.2); `buildFrontEnd` always runs with
  30 degrees and seed 0. No statement of limits in the UI.
- No distance-checked error correction (4.4) and no MTSDF alpha (4.5). Both were optional.
- Progress is posted at four phase boundaries only; the three-field row loop posts nothing.
- The main `<script>` still contains a byte-identical copy of the worker's algorithms (1687
  lines, differing only in `S.`/`W.` and the token check). `generate()` never calls it.
- Dead in both copies: `traceContours`, `contourToSegments`, `colorEdgesSimple`,
  `pointToSegmentSq`, `isSharpTurn`, `norm2`, `findCorners`, `edgeInwardNormal`, `runPts`,
  `msdfEvalTexel`, `msdfChanAddEdge`, `msdfChanClear`, and `rasterizeTriangle` unless
  `clipWedges` is false, which no caller passes. The comment block above "three-field MSDF
  output" describes a two-channel function that no longer exists.
- `msdfSegDist` maps a zero cross product to +1; upstream `nonZeroSign` maps it to -1. No
  effect found on linear segments (the perpendicular distance is 0 there).

Older than this commit, but they matter more now that one path is exact:

- The pixel-centre convention from section 1 is unchanged, and the box filter window is
  `k+1` wide starting at `floor(x·k)`, so it is centred half a working pixel late. 1-ch and
  2-ch output is shifted by (-0.125, -0.125) texel at f ≥ 4 and by half a texel at f = 1;
  on a straight edge 1-ch reads 0.45 / -0.75 where 3-ch reads the exact 0.5 / -0.5. The shape
  moves slightly when switching channel modes.
- Spread and padding are scaled by `ww / outW`, but a texel covers `pw / ow` working px
  because the padding is added inside the output size. 1024² input, size 256, pad 16: a
  texel is 4.5 px, not 4, so "spread 8" is 7.11 texels and "pad 16" is 14.2. Error correction
  is told `pxRange = 2·spread` (16) while the data has 14.2, and a user's shader constant
  will be wrong by the same ratio.

### 8.4 Corrections to these notes

- **Section 2.2, tolerance.** "0.75 to 1.0 working px" was measured on a 45-degree diamond,
  a circle and an axis-aligned square, which are the easy slopes. A 600 px square rotated by
  10, 20 and 35 degrees keeps 165, 353 and 395 vertices at tolerance 1.0 and 4 at 1.5: a
  staircase on a general slope has vertices up to 0.71 px on both sides of the true line, so
  a chord between two same-side vertices sees 1.41 px. Use 1.5. Corner detection still found
  4 corners at every angle, so this costs edges (and at low f, wobble), not corners.
- **Section 2.3, step 4.** Suppressing every candidate within ±W of a stronger one assumes
  corners are at least W = 3 texels apart. Stem ends and serifs are not. Suppression should
  apply only between candidates that belong to the same turn: accept directly any simplified
  vertex whose own turn exceeds the threshold and whose two adjacent segments are both longer
  than about one texel, and use the windowed test with suppression for the rest. Clip the
  window and the line fit at the neighbouring corner.
  (Superseded: 8.5 implements the cited paper's variable-arm triangle instead of this.)
- **Low f.** Nothing above holds when the input is less than about 4× the output. At f = 2
  the 35-degree apex of a triangle was placed 3.5 working px (1.75 texels) off, because the
  fit sees only 4 px of staircase. Either state the limit in the UI or fall back to 1-ch.

### 8.5 Fixes applied to defects 1 to 4 (2026-09-17, after 70241b1)

Only the output defects were fixed. 8.2 items 5 to 8 and everything in 8.3 are unchanged.
The edits were applied identically to the worker block and to the unused main-thread copy,
so the two still differ only in `S.`/`W.` and the token check.

What each fix rests on:

| Defect | Fix | Basis |
|---|---|---|
| 1 saddle | `traceContoursFE` rewritten: every boundary edge is directed with the inside pixel on its right, so a vertex has one outgoing edge, or a left and a right turn at a saddle and never a straight one. Always turn right (stay on the same inside pixel; diagonal neighbours become separate contours). Orientation now falls out of the construction, so the mask-sampling and contour-reversal code is gone. | potrace `decompose.c`, `findpath`: the "ambiguous turn" branch turns right or left by policy. Right-turn-always with the inside on the right is its `white` policy. |
| 2 doubled corner | Suppression has a total order (sharpness, then index), so two candidates at one corner cannot both survive. `msdfBuildShape` also skips an edge whose endpoints coincide. | The tie-break is ordinary logic. Skipping degenerate edges is what upstream does on import (`ext/import-font.cpp`, `if (endpoint != context->position)`). |
| 3 stub beside an apex | Corners are found first, on the dense contour. Each run between two corners is then simplified on its own (`simplifyOpen`), starting and ending at the fitted apexes, with the 2 dense points on each side of a corner left out. A corner is therefore exactly one vertex. | Apex = intersection of the two fitted lines is potrace `trace.c`, `adjust_vertices`. Dropping the points next to the corner is mine; it reuses the 2 px the line fit already skipped. |
| 4 close corners | `findCornersFE` replaced by `findCornersIPAN` + `fitCornersFE`. The line fit now stops 2 steps before the neighbouring corner and falls back to the chord between the two corners when fewer than 5 points remain. | IPAN99 as published (section 7, first entry): arms from `dMin` to `dMax`, stop at the first violated condition, sharpest admissible triangle, neighbourhood `dMin`. Section 2.3 above had reduced this to one fixed arm of 3 texels, which is what lost the corners. |

Three parts of the detector are **not** from the paper. They were added because the
paper's algorithm alone still returned 2 of 4 corners on stems narrower than `2·dMin`:

- 3-point averaging of the contour before measuring angles. The paper assumes an
  8-connected chain; pixel-corner steps zigzag half a pixel more. Without it a circle with
  ±1 px boundary noise got 14 to 28 corners, with it 0 to 2.
- An arm is admissible only if the contour under it stays within 1.5 px of the chord.
  Otherwise the midpoint of a stem end inscribes a triangle that wraps both real corners and
  ties with them, or beats them, on sharpness.
- Greedy suppression (sharpest first, against accepted corners only, distance `< dMin`). The
  paper discards a candidate that has any sharper neighbour, including one that is itself
  discarded, which lets the point between two corners remove one of them.

Parameters: `dMin = max(7, f)`, `dMax = dMin + 2`, turn ≥ 30 degrees (the paper's 7, +2 and
150 degrees, with `dMin` raised to one texel). Line-fit window `max(16, 3f)` steps: with the
old floor of 4, and also with 9 or 12, a 35-degree apex was placed 0.6 to 1.4 px off at
f ≤ 4; with 16 the worst case measured is 0.34 px.

Results, same harness:

- Saddles: both pairs of touching squares trace as two contours and decode 0.66 just inside
  either square.
- Section 1 diamond: 4 edges, 4 corners at every input size, no ghost triangle, apexes
  symmetric to 0.1 px.
- Stems 2, 3 and 6 texels wide at f = 8: 4 corners each, tangents exactly axis-aligned,
  apexes exact. Also 1 and 1.5 texels at f = 8.
- Square with a square hole, a letter A with counter, a 5-point star: corner counts exact
  (8, 11, 10), convex/concave split correct, no sign errors in 2-ch or 3-ch. Straight slanted
  edges now collapse to one segment (letter A outline 433 → 8 vertices, star 223 → 10),
  because each run starts on its fitted apex; the tolerance problem in 8.4 remains only for
  contours without corners.
- Circles of radius 3 and 12 texels and a rounded rectangle of radius 6 at f = 8: 0 corners
  (before: 4 false corners on each of the first and last). Noisy circle: 0 corners and 0 sign
  errors (before: 7 blob texels in 3-ch). Thresholded smooth noise: 53 corners (before 118).
- Section 6 corner test still exact; section 8.1 timings unchanged within noise.
- All three channel modes and both signs run through the worker's `onmessage` handler.
  Not yet loaded in a browser.

Limits that remain:

- Corners closer than `dMin` working px are not resolved, and neither corner is kept. At
  f = 4 that is a stem under 1.75 texels; at f = 2 it is every stem under 3.5 texels. The
  input should be at least 4× the output, 8× for small text.
- A dot of radius 2 to 3 texels can still get 4 to 8 shallow corners when its radius is
  under about `2·dMin` working px (radius 3 texels at f = 4, radius 2 at f = 8). Each moves
  the outline by about 0.25 texel. Raising the 30-degree threshold trades this against
  losing genuine 135-degree corners; this is what the unexposed "corner angle" control is for.

### 8.6 Concave handling removed from two-field output (2026-09-17)

`buildTwoField` now adds wedges for convex corners only. Concave corners get no cut wedges
and there is no merge step, so both channels hold the plain field there and a concave corner
renders exactly as it does in 1-channel output.

Why. Rendered the way a GPU does it (bilinear sample per channel, then decode), distance
from the rendered corner to the true corner along the diagonal, in texels, mean of 16
sub-texel placements of an L shape at f = 8, straight-edge offset subtracted:

| Decode | Convex corner | Concave corner |
|---|---|---|
| 1-ch | 0.445 | 0.636 |
| 2-ch, convex only (now) | 0.001 | 0.636 |
| 2-ch with cut wedges and `max` merge (before) | 0.001 | 0.627 |
| 3-ch | 0.002 | 0.002 |

The merge wrote the same value into R and G, which leaves one interpolated field, and that
interpolation is what rounds the corner whether the stored values are mitred or round.
Section 3.1's "visibly better than Euclidean rounding" was wrong: the gain was 1.4%. The
only real difference was inside the shape away from the edge (mitred rather than round
offset contours, e.g. for an inset stroke). Green 2007 describes only the AND for convex
corners; the concave construction was this document's own.

What it buys:

- `min(R,G)` can no longer fall below the plain field, because both masks are now supersets
  of the shape. Measured maximum shortfall on a square with a hole, a letter A, a star and a
  plus sign: 0.000 texel everywhere (before: 1.8, 4.2, 1.2 and 3.8 texels inside the shape,
  the mechanism by which a missed merge disc would have decoded as a hole).
- The O(pixels × corners²) loop is gone. 144 L shapes at 2048²: 45 s → 0.20 s at 256 output,
  25 s → 0.77 s at 1024.
- No "nearer apex wins" rule and no seam between corner regimes.

Kept on purpose: concave corners still take part in the 0.4× nearest-corner cap on wedge
length and in the owner map, so a convex wedge stops short of a neighbouring concave corner
exactly as before. `numCorners` now counts the corners that were sharpened (convex only).
Only the two-field digests in `tests/golden.json` changed (21 of 68 for sdf).

### 8.7 File layout after the site cleanup (2026-09-17)

The page no longer carries its code inline. Section references in code comments still point
here; what moved:

| Was (in `sdf/index.html`) | Now |
|---|---|
| worker text, sections 1-3 of the pipeline | `sdf/lib/edt.js`, `contours.js`, `two-field.js` |
| `msdf*`, `buildThreeField`, error correction | `sdf/lib/msdf.js`, `msdf-ec.js` |
| `runJob` | `runSdfJob(msg, {isCancelled, onProgress})` in `sdf/lib/pipeline.js` |
| `onmessage` | `sdf/sdf-worker.js`, a module worker (5.7) |
| shader emulation inside `drawPreview` | `fieldsToRGBA`, `shadeCoverage` in `sdf/lib/preview.js` |
| state, canvases, wiring | `sdf/app.js` |

Everything under `sdf/lib/` is DOM-free and runs under jsc. The worker global `W` is gone:
`sign`, `pxRange` and `isCancelled` are parameters, and the three-field diagnostics that
used to be a `console.log` come back as `stats` on the result.

Resolved from 8.2 and 8.3 by that move:

- **8.2 #7, cancellation.** Each `generate` message gets its own `{cancelled}` flag in
  `sdf-worker.js`; `cancel` (or a newer job) sets the flag of the job that is running, so a
  superseded three-field job stops at its next 64-row yield and never posts a result.
- The main-script copy of the algorithms is deleted.
- Dead code removed: `traceContours`, `contourToSegments`, `colorEdgesSimple`,
  `pointToSegmentSq`, `isSharpTurn`, `norm2`, `findCorners`, `edgeInwardNormal`, the unused
  `MSDF_CYAN…` constants and the orphaned two-channel comment block. Kept on purpose:
  `msdfEvalTexel` / `msdfChanAddEdge` / `msdfChanClear` as the reference evaluator (the test
  suite asserts the EdgeCache path is bit-identical to it), and `rasterizeTriangle` for
  `clipWedges: false`.

### 8.8 The generator moves to Rust / WebAssembly (2026-09-18)

`sdf/lib/{edt,contours,two-field,msdf,msdf-ec,pipeline}.js` are now venus_engine
`core/sdf` (`edt.rs`, `contours.rs`, `two_field.rs`, `msdf_color.rs`, `msdf_dist.rs`,
`msdf_ec.rs`, the job in `lib.rs`), shipped as `sdf/sdf.wasm` through `core/sdf_wasm` and
driven by `sdf/lib/sdf-job.js` inside the worker. The port is faithful: the same
algorithms, evaluation order and f64 arithmetic (sections 2 to 5 and 8.5 to 8.6 describe
the Rust as they described the JS; the code cites them by number). Before the goldens were
re-captured, every output of the golden job matrix and of the shape at 512² and 1024² was
compared against the JS under jsc: bit-identical in all three modes, `stats` included, so
the libm `acos` / `atan2` / `hypot` in the front end agree with `Math.*` on these inputs.
Only the `progress` strings moved in `tests/golden.json`; the per-function checks
(`edt.*`, `contours.*`, `twoField.*`, `msdf.*`) are unit tests in the crate now, including
"the EdgeCache evaluator equals the plain one bit for bit".

What changed in behaviour: the job is a state machine (`Job::step`) and the three-field
texel loop runs 32 output rows per step, so progress moves through it and a cancel lands
within a step (8.3's "the three-field row loop posts nothing" is closed). The msdfgen
license travels with the binary (`sdf/LICENSE-msdfgen.txt`, and in the crate).

Measured under jsc, the JS this replaced against the wasm (spread 16, `thr` 128; "simple"
is a disc with a square hole and a diagonal bar, "L grid" is 144 L shapes, 864 edges,
720 corners):

| Input | Mode, output | JS | wasm |
|---|---|---|---|
| simple 2048² | 1-ch, 256 | 77 ms | 55 ms |
| simple 2048² | 2-ch, 256 | 264 ms | 189 ms |
| simple 2048² | 3-ch, 256 | 345 ms | 139 ms |
| simple 2048² | 3-ch, 1024 | 1.8 s | 0.59 s |
| L grid 2048² | 2-ch, 256 | 298 ms | 209 ms |
| L grid 2048² | 3-ch, 256 | 1.47 s | 0.47 s |
| L grid 2048² | 3-ch, 1024 | 18.0 s | 5.2 s |

A `+simd128` build was measured too and shipped nothing: under 2 % on every row, as
expected for scalar, branchy f64 code. The three-field loop is still O(texels × edges)
(8.2 #6); the exact edge grid of 5.5 is the next step, on top of these numbers.
Inherited and kept for parity, each a separate change with its own golden update: the
`spread_working = spread · ww / out_w` mismatch under padding (8.3), `dp_tol` 1.0 versus
the 1.5 that measured better (8.4), and the box-window offset in the 1-/2-channel downsample.

### 8.9 The edge grid of 5.5, built exact (2026-09-18)

8.2 #6 is closed. Each output texel now tests only the candidate list of its grid cell
(`core/sdf/src/msdf_grid.rs`); the cell is `max(spread_w + f, longest side / 64)` working
px. The lists are built once per job so that the result is bit-identical to the exhaustive
evaluator, which needed two bounds, because msdfgen's selector is not local: an edge far
past a corner still contributes its perpendicular distance wherever the endpoint wedge test
(`add > 0` / `bdd > 0`) passes.

- **True distances.** Per colour, `dc` = the smallest distance from the cell centre to an
  edge of that colour. A texel in the cell has its nearest such edge within `dc + diag/2`,
  and any edge farther than `dc + diag` from the centre is strictly farther from the texel
  than that, so keeping edges within `dc + diag` keeps the exact nearest and no tie can
  come from outside.
- **Pseudo-distances.** With turn angle `a` at an endpoint, a point `t` past it along the
  edge line and `s` off it passes the wedge test only when `|s| > t cot(a/2)`, and its
  contribution only matters while `|s| < band` (`spread_w + f`): a patch `band tan(a/2)`
  long and `band` wide on both sides. Every edge whose patch overlaps the cell is kept. An
  excluded edge's contribution is at least `band`, which never beats a kept value below
  `band`, and where the exhaustive minimum is that large both clamp to the same 0 or 1.

Candidates are visited in ascending edge index, so `sd_less` ties resolve as the exhaustive
loop's did; the EdgeCache and the serpentine order are no longer used by the job (the cached
evaluator stays in the crate as msdfgen's own pruning, tested bit-identical to the plain one).
`cells_equal_exhaustive_bit_exact` compares every texel, after the [0, 1] mapping, on the
fixture shape, a rectangle, an L grid and a 150-degree star; the golden job matrix did not
move a single output digest. `stats.pruned` now counts the edges the lists left out.

Measured under jsc (same cases as 8.8):

| Input | Mode, output | JS | 8.8 wasm | wasm + cell lists |
|---|---|---|---|---|
| simple 2048² | 3-ch, 256 | 345 ms | 139 ms | 87 ms |
| simple 2048² | 3-ch, 1024 | 1.8 s | 0.59 s | 0.37 s |
| L grid 2048² | 3-ch, 256 | 1.47 s | 0.47 s | 0.11 s |
| L grid 2048² | 3-ch, 1024 | 18.0 s | 5.2 s | 0.45 s |

1-ch and 2-ch are unchanged (55 and 189 ms). On the L-grid fixture a texel visits 10.6 of
96 edges. What remains of the three-field time at 1024 output is error correction, the
front end and the EDT, in that order.

### 8.10 Vector shapes for the font page (2026-09-18)

The crate now also takes Bézier outlines directly (`msdf_edge.rs`,
`msdf_vector.rs` in venus `core/sdf`): the case section 2 said msdfgen gets
for free. Lines keep the arithmetic above, so nothing here moved; curves use
msdfgen's own `signedDistance` (cubic solver, 4-start Newton search), corners
come from tangent discontinuities at msdfgen's default angle, contours are
combined with the overlapping-contour combiner, and the error correction
gained the distance-checked pass (4.4's optional item). Verified against
msdfgen built from source on a glyph: identical colours and fields. On real
fonts the decoded boundary error is 2–4× lower than the raster front end for
MSDF and 3–5× lower for SDF (venus `core/font/CLAUDE.md` has the table); the
one thing the raster front end does better, self-overlapping contours, is
detected per glyph and handed back to it. Every edge is still tested for
every texel; a 5.5-style grid for curves is the open optimisation.

