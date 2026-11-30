// The Animation Importer off the main thread. mesh.wasm (the Mesh
// Importer's module: venus's importer, the .mesh writer and reader, and
// the animation half — the FBX sampler, the .anim writer, the engine's
// loader and sampler) is fetched once, here. The rig lives in its memory
// as an open .mesh file (dropped, or exported from a skinned source under
// the rig-space params); every clip file stays open as a source, so a
// knob change re-exports without re-parsing; every export stays held for
// posing. Messages run one at a time; an export supersedes the same clip's
// earlier exports and is cancelled by a newer one for that clip only.
// Protocol:
//   in  { type:'rig', jobId, kind:'mesh', name, bytes }                 bytes transferred; the engine's reader
//       { type:'rig', jobId, kind:'source', name, bytes, params }       mesh-job export under params, then read back
//       { type:'clip', jobId, id, name, bytes }                         a source held per clip id; its takes listed
//       { type:'export', jobId, id, params }                            defaultAnimParams()'s shape; the skeleton is the rig
//       { type:'suggestLoop', jobId, id, params, minLoop }              where the whole take cycles, a query; not cancellable
//       { type:'pose', jobId, id, time }                                the held export (or viewed file) at `time` seconds of the clip
//       { type:'view-anim', jobId, id, name, bytes }                    a dropped .anim: the loader; posed on the rig
//       { type:'remove', jobId, id }                                    frees the clip's source and export
//       { type:'cancel', id? }                                          this clip's exports not yet finished, or every one
//   out { type:'rigged', jobId, kind, name, bones, names, parents, counts, bounds, arrays, report, warnings, elapsed }   arrays transferred
//       { type:'clip', jobId, id, name, stacks }
//       { type:'exported', jobId, id, bytes, report, rate, lines, warnings, header, name, fileName, resource, events, rootMotion, elapsed }   bytes and rootMotion transferred
//       { type:'suggestLoop', jobId, id, verdict, in, out, gapDeg, stepDeg, line }
//       { type:'posed', jobId, id, time, bones, dq }                    dq transferred; bones 0 = no pose; { skipped: true } when a newer pose superseded it
//       { type:'viewed-anim', jobId, id, info, name, boneNames, events, rootMotion, header, resource }
//       { type:'removed', jobId, id }
//       { type:'error', jobId, message }
import { createMesh } from '../mesh/lib/mesh-job.js';
import { animationOf } from '../mesh/lib/anim-job.js';

const fetchWasm = (file) => fetch(new URL(file, import.meta.url))
  .then(r => { if (!r.ok) throw new Error(`${file}: HTTP ${r.status}`); return r.arrayBuffer(); })
  .then(buf => new Uint8Array(buf));
const modPromise = fetchWasm('../mesh/mesh.wasm').then(createMesh);
modPromise.catch(() => {}); // surfaces per job, as an error message

let rig = null; // { kind, name, source, file }
const clips = new Map(); // id -> { name, source, export, file }
let queue = Promise.resolve();
const liveJobs = new Map(); // clip id -> Set of { cancelled }
const latestPose = new Map(); // clip id -> the newest pose jobId

// What the preview and the rig panel need of an open .mesh file, kept open
// (its handle is every export's skeleton).
function rigSummary(file) {
  const counts = file.counts(), skeleton = file.skeleton(), arrays = file.arrays(), bounds = file.bounds();
  return { bones: counts.bones, names: skeleton.names, parents: skeleton.parents, counts, bounds, arrays };
}
const transfers = (arrays) => Object.values(arrays).filter(v => ArrayBuffer.isView(v)).map(v => v.buffer);

function dropRig() {
  if (!rig) return;
  if (rig.file) rig.file.free();
  if (rig.source) rig.source.free();
  rig = null;
  // The exports were written for that skeleton; the page re-exports.
  for (const c of clips.values()) { if (c.export) { c.export.free(); c.export = null; } }
}
function dropExport(c) { if (c.export) { c.export.free(); c.export = null; } }

async function handle(msg, job) {
  const mod = await modPromise;
  const anim = animationOf(mod);
  const { jobId, id } = msg;
  if (msg.type === 'rig') {
    const t0 = performance.now();
    const bytes = new Uint8Array(msg.bytes);
    dropRig();
    if (msg.kind === 'mesh') {
      const file = mod.openFile(bytes);
      rig = { kind: 'mesh', name: msg.name, source: null, file };
      const s = rigSummary(file);
      postMessage({ type: 'rigged', jobId, kind: 'mesh', name: msg.name, ...s, report: null, warnings: [], elapsed: (performance.now() - t0) / 1000 }, transfers(s.arrays));
    } else {
      const source = mod.open(msg.name, bytes);
      let exported;
      try { exported = source.export(msg.params); } catch (e) { source.free(); throw e; }
      const file = mod.openFile(exported.bytes);
      rig = { kind: 'source', name: msg.name, source, file };
      const s = rigSummary(file);
      postMessage({ type: 'rigged', jobId, kind: 'source', name: msg.name, ...s, report: exported.report, warnings: exported.warnings, elapsed: (performance.now() - t0) / 1000 }, transfers(s.arrays));
    }
  } else if (msg.type === 'clip') {
    const source = mod.open(msg.name, new Uint8Array(msg.bytes), { clip: true });
    const old = clips.get(id);
    if (old) { dropExport(old); if (old.source) old.source.free(); if (old.file) old.file.free(); }
    clips.set(id, { name: msg.name, source, export: null, file: null });
    postMessage({ type: 'clip', jobId, id, name: msg.name, stacks: anim.stacks(source) });
  } else if (msg.type === 'export') {
    const c = clips.get(id);
    if (!c || !c.source) throw new Error('that clip is not open');
    if (!rig) throw new Error('drop a rig first');
    if (job.cancelled) return;
    const t0 = performance.now();
    const exported = anim.export(c.source, { ...msg.params, skeleton: rig.file.handle });
    if (job.cancelled) { exported.free(); return; }
    dropExport(c);
    c.export = exported;
    const { bytes, report, rate, lines, warnings, header, name, fileName, resource, events, rootMotion } = exported;
    postMessage({ type: 'exported', jobId, id, bytes, report, rate, lines, warnings, header, name, fileName, resource, events, rootMotion, elapsed: (performance.now() - t0) / 1000 }, [bytes.buffer, ...(rootMotion ? [rootMotion.buffer] : [])]);
  } else if (msg.type === 'suggestLoop') {
    const c = clips.get(id);
    if (!c || !c.source) throw new Error('that clip is not open');
    if (!rig) throw new Error('drop a rig first');
    const r = anim.suggestLoop(c.source, { ...msg.params, skeleton: rig.file.handle }, msg.minLoop);
    postMessage({ type: 'suggestLoop', jobId, id, ...r });
  } else if (msg.type === 'pose') {
    if (latestPose.get(id) !== jobId) { postMessage({ type: 'posed', jobId, id, skipped: true }); return; }
    const c = clips.get(id);
    let dq = null;
    if (c && c.export) dq = c.export.pose(msg.time);
    else if (c && c.file && rig) dq = c.file.pose(rig.file, msg.time);
    postMessage({ type: 'posed', jobId, id, time: msg.time, bones: dq ? dq.length / 8 : 0, dq }, dq ? [dq.buffer] : []);
  } else if (msg.type === 'view-anim') {
    const file = anim.openFile(new Uint8Array(msg.bytes));
    const old = clips.get(id);
    if (old) { dropExport(old); if (old.source) old.source.free(); if (old.file) old.file.free(); }
    clips.set(id, { name: msg.name, source: null, export: null, file });
    postMessage({ type: 'viewed-anim', jobId, id, info: file.info, name: file.name(), boneNames: file.boneNames(), events: file.events(), rootMotion: file.rootMotion(), header: file.header(), resource: file.resource(msg.name) });
  } else if (msg.type === 'remove') {
    const c = clips.get(id);
    if (c) { dropExport(c); if (c.source) c.source.free(); if (c.file) c.file.free(); clips.delete(id); }
    postMessage({ type: 'removed', jobId, id });
  } else throw new Error(`unknown message ${msg.type}`);
}

self.onmessage = (e) => {
  const msg = e.data;
  if (msg.type === 'cancel') {
    for (const [id, jobs] of liveJobs) if (msg.id === undefined || id === msg.id) for (const j of jobs) j.cancelled = true;
    return;
  }
  const job = { cancelled: false };
  if (msg.type === 'export') {
    const jobs = liveJobs.get(msg.id) || new Set();
    for (const j of jobs) j.cancelled = true; // a newer export of this clip supersedes
    jobs.add(job);
    liveJobs.set(msg.id, jobs);
  }
  if (msg.type === 'pose') latestPose.set(msg.id, msg.jobId);
  queue = queue.then(() => handle(msg, job)).catch(err => {
    postMessage({ type: 'error', jobId: msg.jobId, message: String(err && err.message || err).replace(/^(?:mesh|anim): /, '') });
  }).finally(() => { const jobs = liveJobs.get(msg.id); if (jobs) { jobs.delete(job); if (!jobs.size) liveJobs.delete(msg.id); } });
};
