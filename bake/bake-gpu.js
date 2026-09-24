// The hemisphere maps on the GPU (bake/NOTES.md §3): WebGPU on the main
// thread, fed by the worker's split job. The BVH bake.wasm built uploads once
// per high mesh; each strip's G-buffer goes up, kernels.wgsl runs one
// invocation per texel, and its 16-bit values come back as the planes
// Job::put_hemisphere takes (AO, thickness, bent, the baked ones). A strip
// runs in pieces of about PIECE_RAYS rays, so no submission is long enough
// for a GPU watchdog and a cancel lands between pieces.

const PIECE_RAYS = 32e6;
const MAP_AO = 4, MAP_THICKNESS = 8, MAP_BENT = 16;

// null where there is no WebGPU; throws if the kernels do not compile.
export async function createGpuBaker() {
  if (typeof navigator === 'undefined' || !navigator.gpu) return null;
  let adapter = null;
  try { adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }); } catch (_) { adapter = null; }
  if (!adapter) return null;
  const device = await adapter.requestDevice({
    requiredLimits: {
      maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
      maxBufferSize: adapter.limits.maxBufferSize,
    },
  });
  let lost = false;
  device.lost.then(() => { lost = true; });
  const code = await (await fetch(new URL('./kernels.wgsl', import.meta.url))).text();
  const module = device.createShaderModule({ code });
  const errors = (await module.getCompilationInfo()).messages.filter(m => m.type === 'error');
  if (errors.length) throw new Error(`kernels.wgsl: ${errors.map(m => `${m.lineNum}:${m.linePos} ${m.message}`).join('; ')}`);
  const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'main' } });

  let high = null; // { key, nodes, tris } buffers
  const pool = {};
  // A buffer of at least `size` bytes, kept between strips.
  function buffer(name, size, usage) {
    const b = pool[name];
    if (b && b.size >= size) return b;
    if (b) b.destroy();
    return (pool[name] = device.createBuffer({ size: Math.max(16, Math.ceil(size / 4) * 4), usage }));
  }
  function upload(data, usage) {
    const b = device.createBuffer({ size: Math.max(16, Math.ceil(data.byteLength / 4) * 4), usage: usage | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(b, 0, data);
    return b;
  }

  return {
    info: adapter.info || {},
    get lost() { return lost; },
    // Whether the high mesh `key` (the worker's count) is on the GPU.
    hasHigh: (key) => !!high && high.key === key,
    // The packed BVH: 32-byte nodes and nine floats per slot.
    setHigh(key, nodes, tris) {
      if (high) { high.nodes.destroy(); high.tris.destroy(); }
      high = { key, nodes: upload(nodes, GPUBufferUsage.STORAGE), tris: upload(tris, GPUBufferUsage.STORAGE) };
    },
    // One strip: { gbuffer: Float32Array, uniform: Uint8Array(64) } from the
    // split job. The planes as Uint16Array, or null when cancelled.
    async strip({ gbuffer, uniform }, isCancelled = () => false) {
      if (!high) throw new Error('the GPU has no high mesh');
      const u = new DataView(uniform.buffer, uniform.byteOffset, 64);
      const width = u.getUint32(0, true), rows = u.getUint32(4, true), spp = u.getUint32(12, true);
      const rays = u.getUint32(16, true), maps = u.getUint32(20, true);
      const texels = width * rows;
      const kinds = (maps & (MAP_AO | MAP_BENT) ? 1 : 0) + (maps & MAP_THICKNESS ? 1 : 0);
      const gbuf = buffer('gbuf', gbuffer.byteLength, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
      device.queue.writeBuffer(gbuf, 0, gbuffer);
      const outBytes = texels * 5 * 4;
      const out = buffer('out', outBytes, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
      const read = buffer('read', outBytes, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
      const ub = buffer('uniform', 64, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
      const group = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [high.nodes, high.tris, gbuf, out, ub].map((b, k) => ({ binding: k, resource: { buffer: b } })),
      });
      const piece = Math.max(64, Math.min(texels, Math.floor(PIECE_RAYS / Math.max(1, spp * rays * kinds) / 64) * 64));
      const block = uniform.slice();
      for (let first = 0; first < texels; first += piece) {
        new DataView(block.buffer).setUint32(60, first, true);
        device.queue.writeBuffer(ub, 0, block);
        const groups = Math.ceil(Math.min(piece, texels - first) / 64);
        const wy = Math.ceil(groups / 32768), wx = Math.ceil(groups / wy);
        const enc = device.createCommandEncoder();
        const pass = enc.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, group);
        pass.dispatchWorkgroups(wx, wy);
        pass.end();
        if (first + piece >= texels) enc.copyBufferToBuffer(out, 0, read, 0, outBytes);
        device.queue.submit([enc.finish()]);
        await device.queue.onSubmittedWorkDone();
        if (lost) throw new Error('the GPU device was lost');
        if (isCancelled()) return null;
      }
      await read.mapAsync(GPUMapMode.READ, 0, outBytes);
      const v = new Uint32Array(read.getMappedRange(0, outBytes));
      const planes = new Uint16Array(texels * ((maps & MAP_AO ? 1 : 0) + (maps & MAP_THICKNESS ? 1 : 0) + (maps & MAP_BENT ? 3 : 0)));
      let o = 0;
      if (maps & MAP_AO) { for (let i = 0; i < texels; i++) planes[o + i] = v[i * 5]; o += texels; }
      if (maps & MAP_THICKNESS) { for (let i = 0; i < texels; i++) planes[o + i] = v[i * 5 + 1]; o += texels; }
      if (maps & MAP_BENT) {
        for (let i = 0; i < texels; i++) { planes[o + i * 3] = v[i * 5 + 2]; planes[o + i * 3 + 1] = v[i * 5 + 3]; planes[o + i * 3 + 2] = v[i * 5 + 4]; }
      }
      read.unmap();
      return planes;
    },
    destroy() {
      if (high) { high.nodes.destroy(); high.tris.destroy(); high = null; }
      for (const b of Object.values(pool)) b.destroy();
      device.destroy();
    },
  };
}
