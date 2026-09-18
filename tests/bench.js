// Timing harness (jsc): jsc -m tests/bench.js -- normals|sdf [sizes...]
// Prints milliseconds per stage/mode at 512, 1024 and 2048 px. Numbers are
// the baseline any follow-up is measured against; not part of the goldens.
// readFile(path, 'binary') is a jsc shell builtin.

const args = (globalThis.arguments || []).slice();
const page = args.shift() || 'normals';
const sizes = args.length ? args.map(Number) : [512, 1024, 2048];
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

if (page === 'normals') await benchNormals();
else throw new Error(`unknown page ${page}`);
