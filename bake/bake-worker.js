// The Texture Baker off the main thread. The meshes live in bake.wasm's
// memory here: the high mesh with its BVH, the low mesh with its MikkTSpace
// frames. Messages run one at a time; a bake yields between row strips so a
// `cancel` lands within one. bake.wasm (OBJ, glTF and the baker) is fetched
// once, here; import.wasm (FBX) only when an FBX arrives, and its mesh is
// moved into bake.wasm. Protocol:
//   in  { type:'load', jobId, slot:'high'|'low'|'cage', name, bytes }    bytes transferred
//       { type:'testPair', jobId, which:'heightfield'|'cube', n }
//       { type:'cage', jobId, op:'generate', distance, relax }           distance in mesh units
//       { type:'cage', jobId, op:'validate', positions, maxAngle }
//       { type:'cage', jobId, op:'obj', positions }
//       { type:'packed', jobId }                                         the high mesh's BVH, for the GPU
//       { type:'bake', jobId, params, cage, dither, gpu }                cage: Float32Array or null
//       { type:'planes', jobId, planes }                                 a strip's hemisphere maps, or null
//       { type:'cancel' }                                                every bake not yet finished
//   out { type:'loaded', jobId, slot, mesh }                             see summary() and lowArrays()
//       { type:'pair', jobId, high, low }
//       { type:'cage', jobId, positions | status | text }
//       { type:'packed', jobId, serial, nodes, tris }                    transferred
//       { type:'strip', jobId, y0, y1, gbuffer, uniform }                gpu bakes: fill it, answer 'planes'
//       { type:'progress', jobId, done, total }
//       { type:'result', jobId, width, height, maps:{ name:{u16, u8, channels} }, coverage, stats, elapsed }
//       { type:'error', jobId, message }
import { createBake, createImporter, runBakeJob, runSplitJob, isFBX } from './lib/bake-job.js';
import { yieldToEvents } from '../shared/wasm.js';

const fetchWasm = (file) => fetch(new URL(`./${file}`, import.meta.url))
  .then(r => { if (!r.ok) throw new Error(`${file}: HTTP ${r.status}`); return r.arrayBuffer(); })
  .then(buf => new Uint8Array(buf));
const bakePromise = fetchWasm('bake.wasm').then(createBake);
bakePromise.catch(() => {}); // surfaces per job, as an error message
let importerPromise = null;
const importer = () => (importerPromise ??= fetchWasm('import.wasm').then(createImporter));

// The loaded meshes: high { mesh, obj } (obj is the BVH), low { mesh, obj }.
const held = { high: null, low: null };
let highSerial = 0; // counts high meshes, so the page knows which one its GPU holds
let queue = Promise.resolve();
const liveJobs = new Set(); // bake jobs not yet finished: { cancelled }
const stripWaiters = new Map(); // jobId -> resolve(planes | null) of the strip the page is filling

// A file into bake.wasm, through import.wasm when it is an FBX.
async function importFile(bake, name, buffer) {
  const bytes = new Uint8Array(buffer);
  let mesh, format;
  if (!isFBX(name, bytes)) { mesh = bake.importMesh(name, bytes); format = mesh.format; }
  else {
    const fbx = (await importer()).importMesh(name, bytes);
    try { mesh = bake.meshFrom(fbx.arrays()); format = 'fbx'; } finally { fbx.free(); }
  }
  // An unknown file reads as an OBJ with nothing in it.
  if (!mesh.triangles) { mesh.free(); throw new Error('no triangles: not a mesh, or an empty one'); }
  return { mesh, format };
}

function release(slot) {
  const h = held[slot];
  if (!h) return;
  h.obj.free(); h.mesh.free();
  held[slot] = null;
}

function summary(mesh, format, uv) {
  return { vertices: mesh.vertices, triangles: mesh.triangles, format, health: mesh.health(uv), problem: mesh.problem(uv) };
}

// What the preview and the cage editor need of the low mesh, transferable.
function lowArrays(mesh, obj) {
  const a = mesh.arrays();
  return { ...a, tangents: obj.tangents(), smoothNormals: obj.smoothNormals() };
}
function transfers(o) {
  return Object.values(o).filter(v => ArrayBuffer.isView(v)).map(v => v.buffer);
}

function setHigh(bake, mesh, format) {
  release('high');
  const obj = bake.high(mesh);
  held.high = { mesh, obj };
  return { ...summary(mesh, format, false), info: obj.info, serial: ++highSerial };
}
function setLow(bake, mesh, format) {
  release('low');
  const obj = bake.low(mesh);
  held.low = { mesh, obj };
  const arrays = lowArrays(mesh, obj);
  return { mesh: { ...summary(mesh, format, true), info: obj.info, arrays }, list: transfers(arrays) };
}

async function handle(msg, job) {
  const bake = await bakePromise;
  const { jobId } = msg;
  if (msg.type === 'load') {
    const { mesh, format } = await importFile(bake, msg.name, msg.bytes);
    if (msg.slot === 'high') {
      let out;
      try { out = setHigh(bake, mesh, format); } catch (e) { mesh.free(); throw e; }
      postMessage({ type: 'loaded', jobId, slot: 'high', mesh: out });
    } else if (msg.slot === 'low') {
      let out;
      try { out = setLow(bake, mesh, format); } catch (e) { mesh.free(); throw e; }
      postMessage({ type: 'loaded', jobId, slot: 'low', mesh: out.mesh }, out.list);
    } else {
      try {
        if (!held.low) throw new Error('load the low mesh before its cage');
        const positions = bake.cageFromMesh(held.low.mesh, mesh);
        postMessage({ type: 'loaded', jobId, slot: 'cage', mesh: { ...summary(mesh, format, true), positions } }, [positions.buffer]);
      } finally { mesh.free(); }
    }
  } else if (msg.type === 'testPair') {
    const pair = bake.testPair(msg.which, msg.n);
    let high, low;
    try { high = setHigh(bake, pair.high, 'made'); } catch (e) { pair.high.free(); pair.low.free(); throw e; }
    try { low = setLow(bake, pair.low, 'made'); } catch (e) { pair.low.free(); throw e; }
    postMessage({ type: 'pair', jobId, high, low: low.mesh }, low.list);
  } else if (msg.type === 'cage') {
    if (!held.low) throw new Error('no low mesh');
    if (msg.op === 'generate') {
      const positions = held.low.obj.cageGenerate(msg.distance, msg.relax);
      postMessage({ type: 'cage', jobId, positions }, [positions.buffer]);
    } else if (msg.op === 'validate') {
      const status = held.low.obj.cageValidate(msg.positions, held.high ? held.high.obj : null, msg.maxAngle);
      postMessage({ type: 'cage', jobId, status }, [status.buffer]);
    } else if (msg.op === 'obj') {
      postMessage({ type: 'cage', jobId, text: bake.cageOBJ(held.low.mesh, msg.positions) });
    } else throw new Error(`no cage operation ${msg.op}`);
  } else if (msg.type === 'packed') {
    if (!held.high) throw new Error('no high mesh');
    const nodes = held.high.obj.nodes(), tris = held.high.obj.tris();
    postMessage({ type: 'packed', jobId, serial: highSerial, nodes, tris }, [nodes.buffer, tris.buffer]);
  } else if (msg.type === 'bake') {
    if (!held.high || !held.low) throw new Error('load a high and a low mesh first');
    if (job.cancelled) return;
    const t0 = performance.now();
    // A cage makes a low of its own for this bake; the held one has none.
    const low = msg.cage ? bake.low(held.low.mesh, msg.cage) : held.low.obj;
    const options = {
      isCancelled: () => job.cancelled,
      yieldFn: yieldToEvents,
      dither: msg.dither,
      onProgress: (done, total) => postMessage({ type: 'progress', jobId, done, total }),
    };
    // With the GPU, the hemisphere maps of each strip are the page's to fill
    // (bake-gpu.js); null back fills it on the CPU.
    const fill = (strip) => new Promise((resolve) => {
      stripWaiters.set(jobId, resolve);
      postMessage({ type: 'strip', jobId, ...strip }, [strip.gbuffer.buffer, strip.uniform.buffer]);
    });
    let res;
    try {
      res = msg.gpu
        ? await runSplitJob(bake, held.high.obj, low, msg.params, { ...options, fill })
        : await runBakeJob(bake, held.high.obj, low, msg.params, { ...options, targetMs: 60 });
    } finally { if (low !== held.low.obj) low.free(); }
    if (!res || job.cancelled) return;
    const list = [res.coverage.buffer];
    for (const m of Object.values(res.maps)) list.push(m.u16.buffer, m.u8.buffer);
    postMessage({ type: 'result', jobId, ...res, elapsed: (performance.now() - t0) / 1000 }, list);
  } else throw new Error(`unknown message ${msg.type}`);
}

self.onmessage = (e) => {
  const msg = e.data;
  // A strip's planes answer a bake in progress, so they do not queue behind it.
  if (msg.type === 'planes') {
    const resolve = stripWaiters.get(msg.jobId);
    if (resolve) { stripWaiters.delete(msg.jobId); resolve(msg.planes || null); }
    return;
  }
  if (msg.type === 'cancel') {
    for (const j of liveJobs) j.cancelled = true;
    for (const resolve of stripWaiters.values()) resolve(null);
    stripWaiters.clear();
    return;
  }
  const job = { cancelled: false };
  if (msg.type === 'bake') {
    for (const j of liveJobs) j.cancelled = true; // a newer bake supersedes,
    for (const resolve of stripWaiters.values()) resolve(null); // and no older strip waits on
    stripWaiters.clear();
    liveJobs.add(job);
  }
  queue = queue.then(() => handle(msg, job)).catch(err => {
    postMessage({ type: 'error', jobId: msg.jobId, message: String(err && err.message || err).replace(/^bake: /, '') });
  }).finally(() => { liveJobs.delete(job); });
};
