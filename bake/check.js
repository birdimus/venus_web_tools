// bake/check.html: both backends on the test pairs, by hand (bake/NOTES.md
// §3, G2). The wasm bakes each case whole (runBakeJob), then again as a split
// job whose hemisphere maps come from kernels.wgsl (runSplitJob +
// bake-gpu.js). The one-ray maps come from the wasm both times and must be
// identical; the hemisphere maps sample the same Sobol directions with the
// same keys, in f32 on the GPU, so they must agree within sampling noise: a
// mean difference under a quarter of one ray's weight and no texel off by
// more than four rays' worth.
import { createBake, runBakeJob, runSplitJob, MAP_NAMES } from './lib/bake-job.js';
import { createGpuBaker } from './bake-gpu.js';

const $ = (id) => document.getElementById(id);
const noYield = () => Promise.resolve();
const ALL = ['normal', 'height', 'ao', 'thickness', 'bent'];
const HF = { units: true, front: 0.5, back: 0.1, padding: 4 };
const CUBE = { units: true, front: 1, back: 0.2, padding: 2 };
const CASES = [
  { name: 'heightfield · every map · 2×2 samples', pair: ['heightfield', 96], params: { ...HF, width: 128, height: 128, aa: 2, maps: ALL, aoRays: 32 } },
  { name: 'heightfield · AO uniform, 120°, weighted by distance', pair: ['heightfield', 96], params: { ...HF, width: 128, height: 128, maps: ['ao'], aoRays: 32, aoUniform: true, aoCone: 120, aoLimit: 0.05, aoAtten: [1, 2, 0] } },
  { name: 'heightfield · allow full occlusion, bias', pair: ['heightfield', 96], params: { ...HF, width: 128, height: 128, maps: ['ao', 'thickness'], aoRays: 16, aoAllowFull: true, aoBias: 0.002 } },
  { name: 'sphere over cube · AO, bent · DirectX', pair: ['cube'], params: { ...CUBE, width: 128, height: 96, maps: ['ao', 'bent'], aoRays: 32, directx: true } },
  { name: 'sphere over cube · bent, thickness · object space', pair: ['cube'], params: { ...CUBE, width: 128, height: 96, maps: ['bent', 'thickness'], aoRays: 32, objectSpace: true } },
  { name: 'heightfield 256² · AO 64 rays at 512² (timing)', pair: ['heightfield', 256], params: { ...HF, width: 512, height: 512, maps: ['ao'], aoRays: 64 } },
];

function row(cells, head = false) {
  const tr = document.createElement('tr');
  for (const c of cells) {
    const td = document.createElement(head ? 'th' : 'td');
    td.textContent = c;
    tr.appendChild(td);
  }
  $('results').appendChild(tr);
  return tr;
}

// Per map: texels that differ, the largest and mean difference (16-bit).
function compare(a, b) {
  let differ = 0, max = 0, sum = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i]);
    if (d) differ++;
    if (d > max) max = d;
    sum += d;
  }
  return { differ, max, mean: sum / a.length };
}

async function main() {
  const status = $('status');
  let gpu = null;
  try { gpu = await createGpuBaker(); } catch (e) { status.textContent = `WebGPU failed: ${e.message}`; return; }
  if (!gpu) { status.textContent = 'No WebGPU here: nothing to compare against.'; return; }
  status.textContent = `WebGPU: ${[gpu.info.vendor, gpu.info.architecture, gpu.info.description].filter(Boolean).join(' ')}`;
  const mod = await createBake(new Uint8Array(await (await fetch('./bake.wasm')).arrayBuffer()));
  row(['case', 'map', 'differing texels', 'max Δ', 'mean Δ', 'verdict', 'wasm', 'wasm + GPU'], true);
  let failures = 0, key = 0;
  for (const c of CASES) {
    const pair = mod.testPair(...c.pair);
    const high = mod.high(pair.high), low = mod.low(pair.low);
    gpu.setHigh(++key, high.nodes(), high.tris());
    let t0 = performance.now();
    const cpu = await runBakeJob(mod, high, low, c.params, { yieldFn: noYield });
    const cpuTime = performance.now() - t0;
    t0 = performance.now();
    const gpuRes = await runSplitJob(mod, high, low, c.params, { yieldFn: noYield, fill: (strip) => gpu.strip(strip) });
    const gpuTime = performance.now() - t0;
    const rays = c.params.aoRays, weight = 65535 / rays;
    let first = true;
    for (const name of MAP_NAMES) {
      if (!cpu.maps[name]) continue;
      const d = compare(cpu.maps[name].u16, gpuRes.maps[name].u16);
      const oneRay = name === 'normal' || name === 'height';
      const ok = oneRay ? d.differ === 0 : d.mean < weight / 4 && d.max <= 4 * weight;
      if (!ok) failures++;
      row([first ? c.name : '', name, `${d.differ} of ${cpu.maps[name].u16.length}`, d.max, d.mean.toFixed(2),
        ok ? (oneRay ? 'identical' : 'within noise') : 'FAIL', first ? `${cpuTime.toFixed(0)} ms` : '', first ? `${gpuTime.toFixed(0)} ms` : '']).classList.toggle('is-error', !ok);
      first = false;
    }
    high.free(); low.free(); pair.high.free(); pair.low.free();
  }
  status.textContent += failures ? ` · ${failures} FAILED` : ' · every map agrees';
  document.body.dataset.result = failures ? 'fail' : 'pass';
}
main().catch(e => { $('status').textContent = `error: ${e.message}`; document.body.dataset.result = 'error'; console.error(e); });
