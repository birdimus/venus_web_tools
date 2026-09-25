// Timing harness (jsc): jsc -m tests/bench.js -- normals|sdf [sizes...]
//                       jsc -m tests/bench.js -- font [path/to/font.ttf]
//                       jsc -m tests/bench.js -- bake [sizes...]
//                       jsc -m tests/bench.js -- mesh [grid]
// Prints milliseconds per stage/mode at 512, 1024 and 2048 px (font: per
// mode and em size on a real font, SourceCodePro from the venus checkout by
// default). Numbers are the baseline any follow-up is measured against; not
// part of the goldens. readFile(path, 'binary') is a jsc shell builtin.

const args = (globalThis.arguments || []).slice();
const page = args.shift() || 'normals';
const sizes = args.length && page !== 'font' ? args.map(Number) : [512, 1024, 2048];
const now = () => Date.now();

function syntheticHeight(w, h) {
  const src = new Uint8Array(w * h);
  for (let i = 0; i < src.length; i++) src[i] = (Math.sin(i * 0.01) * 100 + 128 + ((i * 7919) % 31)) | 0;
  return src;
}

async function benchNormals() {
  const { createHeightfield, controlParams } = await import('../normals/lib/heightfield.js');
  const { adaptiveEQRadii } = await import('../normals/lib/eq.js');
  const raw = { blackPoint: 0, whitePoint: 100, gamma: 1, sharpen: 0.5, smooth: 1, invert: false, eqGains: [2, 2, 2, 2, 2], power: 15.02, convention: 'gl', dithering: true, aoIntensity: 1 };
  for (const simd of [false, true]) {
    const file = simd ? 'normals/heightfield-simd.wasm' : 'normals/heightfield.wasm';
    const hf = await createHeightfield(readFile(file, 'binary'));
    for (const s of sizes) {
      const w = s, h = s, radii = adaptiveEQRadii(w, h);
      const session = hf.createSession(w, h);
      session.setSourceU8(syntheticHeight(w, h));
      const noYield = () => Promise.resolve();
      const perStage = new Array(12).fill(0);
      let last = now();
      const onStage = () => {};
      const opts = { yieldFn: noYield, onProgress: () => {}, onStage };
      let t0 = now();
      const p = controlParams(raw, radii, [Math.min(2048, w), Math.min(2048, h)]);
      // per-stage timing through onProgress deltas
      let prev = t0; const stageMs = {};
      await session.generate(p, { ...opts, onProgress: () => {}, onStage: (st) => { const t = now(); stageMs[st] = (stageMs[st] || 0) + (t - prev); prev = t; } });
      const cold = now() - t0;
      t0 = now(); await session.generate(p, opts); const warm = now() - t0;
      const p2 = controlParams({ ...raw, eqGains: [2, 4, 2, 1, 2] }, radii, [Math.min(2048, w), Math.min(2048, h)]);
      t0 = now(); await session.generate(p2, opts); const band = now() - t0;
      t0 = now(); session.exportNormals(); const exp = now() - t0;
      const blurs = [4, 5, 6, 7].map(k => stageMs[k] | 0);
      print(`${file} ${w}x${h}: radii=[${radii}] cold=${cold}ms warm(EQ-drag)=${warm}ms warmBandMode=${band}ms export=${exp}ms | levels+sharpen+smooth=${(stageMs[1]|0)+(stageMs[2]|0)+(stageMs[3]|0)}ms blurs=[${blurs}]ms combine=${stageMs[8]|0}ms normals=${stageMs[9]|0}ms ao=${stageMs[10]|0}ms height=${stageMs[11]|0}ms`);
      session.free();
    }
  }
}

function makeRGBA(w, h, kind) {
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255; // opaque -> luminance path
  const set = (x, y) => { const i = (y * w + x) * 4; rgba[i] = rgba[i + 1] = rgba[i + 2] = 255; };
  if (kind === 'simple') {
    const cx = w / 2, cy = h / 2, r = w * 0.3;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const dx = x - cx, dy = y - cy;
      if ((dx * dx + dy * dy < r * r && !(Math.abs(dx) < r * 0.3 && Math.abs(dy) < r * 0.3)) || (Math.abs(dx - dy) < w * 0.02 && Math.abs(dx) < r)) set(x, y);
    }
  } else {
    const cell = w / 12; // 144 L shapes: 864 edges
    for (let gy = 0; gy < 12; gy++) for (let gx = 0; gx < 12; gx++) {
      const x0 = Math.floor(gx * cell + cell * 0.15), y0 = Math.floor(gy * cell + cell * 0.15), s = Math.floor(cell * 0.7), t = Math.floor(cell * 0.25);
      for (let y = y0; y < y0 + s; y++) for (let x = x0; x < x0 + t; x++) set(x, y);
      for (let y = y0 + s - t; y < y0 + s; y++) for (let x = x0; x < x0 + s; x++) set(x, y);
    }
  }
  return rgba;
}

async function benchSdf() {
  const { createSdf, runSdfJob } = await import('../sdf/lib/sdf-job.js');
  const cases = [['simple', 1024, 1, 256], ['simple', 1024, 2, 256], ['simple', 1024, 3, 256], ['simple', 2048, 1, 256], ['simple', 2048, 2, 256], ['simple', 2048, 3, 256], ['simple', 2048, 3, 1024], ['manyL', 2048, 2, 256], ['manyL', 2048, 3, 256], ['manyL', 2048, 3, 1024]];
  {
    const file = 'sdf/sdf.wasm';
    const sdf = await createSdf(readFile(file, 'binary'));
    for (const [kind, size, chan, outSize] of cases) {
      if (!sizes.includes(size)) continue;
      const rgba = makeRGBA(size, size, kind);
      const msg = { chan, sign: 1, spread: 16, thr: 128, pad: 0, outSize, ww: size, wh: size, rgba: rgba.buffer };
      const t0 = now();
      const res = await runSdfJob(sdf, msg, { yieldFn: () => Promise.resolve() });
      print(`${file} ${kind} ${size}² chan${chan} out${outSize}: ${now() - t0}ms edges=${res.numEdges} corners=${res.numCorners} stats=${JSON.stringify(res.stats)}`);
    }
  }
}

async function benchFont() {
  const { createFont, runFontJob } = await import('../font/lib/font-job.js');
  const { resolve } = await import('../font/lib/charset.js');
  const path = args[0] || '/Users/birdimus/Documents/venus_engine-wasm/font_tool/example/SourceCodePro-Bold.ttf';
  let bytes;
  try { bytes = readFile(path, 'binary'); } catch (e) { print(`font: cannot read ${path}`); return; }
  const fonts = await createFont(readFile('font/font.wasm', 'binary'));
  const face = fonts.open(bytes, 0);
  if (!face) { print('font: not a font'); return; }
  print(`${face.names.family} ${face.names.style}: ${face.metrics[9]} glyphs`);
  const latin = resolve(['latin'], '', []);
  const cjk = resolve(['cjk_common'], '', []).filter(cp => cp >= 0x4e00).slice(0, 2000);
  const cases = [[1, 48, latin, 'latin'], [3, 48, latin, 'latin'], [4, 48, latin, 'latin'], [3, 32, latin, 'latin'], [3, 64, latin, 'latin'], [3, 32, cjk, 'cjk 2000']];
  for (const curves of [false, true]) for (const [mode, pxPerEm, cps, label] of cases) {
    const present = face.coverage(cps);
    let have = 0;
    for (let i = 0; i < present.length; i++) have += present[i];
    if (!have) { print(`mode ${mode} ${pxPerEm}px ${label}: skipped, the font has none of these`); continue; }
    const t0 = now();
    const res = await runFontJob(face, { mode, pxPerEm, pxRange: 8, glyphPadding: 1, atlasMax: 4096, curves }, cps, { yieldFn: () => Promise.resolve() });
    print(`${curves ? 'curves' : 'raster'} mode ${mode} ${String(pxPerEm).padStart(3)}px ${label.padEnd(9)} ${String(now() - t0).padStart(6)} ms  ${res.glyphCount} glyphs  ${res.w}x${res.h}`);
  }
  face.close();
}

// The baker on the heightfield test pair at scale: the grid is n × n (1024
// is 2.1 M triangles), baked at the given sizes (default 512 and 1024): BVH
// build, the one-ray maps, and AO at 16 rays on a quarter-size map.
async function benchBake() {
  const { createBake, runBakeJob } = await import('../bake/lib/bake-job.js');
  const bakeSizes = args.length ? args.map(Number) : [512, 1024];
  const grid = 1024;
  for (const file of ['bake/bake.wasm']) {
    const mod = await createBake(readFile(file, 'binary'));
    const { high, low } = mod.testPair('heightfield', grid);
    let t0 = now();
    const h = mod.high(high);
    print(`${file} heightfield ${h.info.triangles} tris: BVH ${now() - t0}ms, depth ${h.info.depth}`);
    const l = mod.low(low);
    const base = { units: true, front: 0.5, back: 0.1, padding: 0 };
    for (const size of bakeSizes) {
      t0 = now();
      let res = await runBakeJob(mod, h, l, { ...base, width: size, height: size, maps: ['normal', 'height'] }, { yieldFn: () => Promise.resolve() });
      let ms = now() - t0;
      print(`  normal+height ${size}²: ${ms}ms, ${(res.stats.rays / ms / 1000).toFixed(2)} M rays/s`);
      const q = size / 4;
      t0 = now();
      res = await runBakeJob(mod, h, l, { ...base, width: q, height: q, maps: ['ao'], aoRays: 16, aoLimit: 0 }, { yieldFn: () => Promise.resolve() });
      ms = now() - t0;
      print(`  AO 16 rays ${q}²: ${ms}ms, ${(res.stats.rays / ms / 1000).toFixed(2)} M rays/s`);
    }
    for (const x of [h, l, high, low]) x.free();
  }
}

// The importer on a generated OBJ grid (224 x 224 quads is 100 352
// triangles): open (the scan), export (parse, MikkTSpace, the writer) and
// The Animation Importer on the cycle fixture: open, the default export and
// one with every op, the suggested loop, and 300 poses (the transport's budget).
async function benchAnim() {
  const { createMesh } = await import('../mesh/lib/mesh-job.js');
  const { animationOf } = await import('../mesh/lib/anim-job.js');
  const { tinyFBX } = await import('./lib/harness.js');
  const mod = await createMesh(readFile('mesh/mesh.wasm', 'binary'));
  const anim = animationOf(mod);
  const bytes = tinyFBX({ cycle: true });
  let t = Date.now();
  const source = mod.open('tiny-cycle.fbx', bytes);
  const open = Date.now() - t;
  t = Date.now();
  const plain = anim.export(source);
  const dflt = Date.now() - t;
  t = Date.now();
  const all = anim.export(source, { fps: 60, loop: true, loopBlend: 0.2, mirror: true, additive: 'bind', rootMotion: { xz: true, y: false, yaw: true }, events: [{ time: 0.5, name: 'step' }] });
  const every = Date.now() - t;
  t = Date.now();
  anim.suggestLoop(source);
  const loop = Date.now() - t;
  t = Date.now();
  for (let i = 0; i < 300; i++) all.pose(i / 150);
  const pose = (Date.now() - t) / 300;
  print(`mesh/mesh.wasm anim (${bytes.length} B FBX, ${plain.report.bones} bones): open ${open}ms, default export ${dflt}ms (${plain.bytes.length} B), every op ${every}ms (${all.bytes.length} B), suggested loop ${loop}ms, pose ${pose.toFixed(3)}ms each`);
  all.free(); plain.free(); source.free();
}

// the engine's reader on the result, as one run of the page or nyx mesh.
async function benchMesh() {
  const { createMesh, fileSummary } = await import('../mesh/lib/mesh-job.js');
  const grid = args.length ? +args[0] : 224;
  const lines = ['# grid'];
  for (let y = 0; y <= grid; y++) for (let x = 0; x <= grid; x++) {
    lines.push(`v ${x} ${Math.sin(x * 0.2) * Math.cos(y * 0.2)} ${y}`);
    lines.push(`vt ${x / grid} ${y / grid}`);
    lines.push('vn 0 1 0');
  }
  for (let y = 0; y < grid; y++) for (let x = 0; x < grid; x++) {
    const a = y * (grid + 1) + x + 1, b = a + 1, c = a + grid + 2, d = a + grid + 1;
    lines.push(`f ${a}/${a}/${a} ${b}/${b}/${b} ${c}/${c}/${c} ${d}/${d}/${d}`);
  }
  const text = lines.join('\n') + '\n', bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  const mod = await createMesh(readFile('mesh/mesh.wasm', 'binary'));
  let t0 = now();
  const source = mod.open('grid.obj', bytes);
  const open = now() - t0;
  t0 = now();
  const e = source.export();
  const exp = now() - t0;
  t0 = now();
  const file = fileSummary(mod.openFile(e.bytes));
  const read = now() - t0;
  print(`mesh/mesh.wasm grid ${grid}x${grid} (${(bytes.length / 1048576).toFixed(1)} MB OBJ): open ${open}ms, export ${exp}ms, read back ${read}ms; ${e.report.vertices} vertices, ${e.report.triangles} triangles, ${(e.bytes.length / 1048576).toFixed(2)} MB .mesh, ${file.counts.indices} indices read`);
  source.free();
}

if (page === 'normals') await benchNormals();
else if (page === 'sdf') await benchSdf();
else if (page === 'font') await benchFont();
else if (page === 'bake') await benchBake();
else if (page === 'mesh') await benchMesh();
else if (page === 'anim') await benchAnim();
else throw new Error(`unknown page ${page}`);
