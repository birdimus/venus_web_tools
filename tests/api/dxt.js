// Flat view of dxt/lib for tests/scenarios/dxt.js, plus the few helpers the
// scenarios need that are not lib exports.
import * as util from '../../dxt/lib/util.js';
import * as formats from '../../dxt/lib/formats.js';
import * as pack from '../../dxt/lib/pack.js';
import * as mips from '../../dxt/lib/mips.js';
import * as dds from '../../dxt/lib/dds.js';
import * as views from '../../dxt/lib/views.js';
import * as codec from '../../dxt/lib/bcn-codec.js';

export const api = {
  ...util, ...formats, ...pack, ...mips, ...dds, ...views, ...codec,
  wasmBytes: (simd = false) => readFile(simd ? 'dxt/bcn-simd.wasm' : 'dxt/bcn.wasm', 'binary'),
  psnrLabel: (original, decoded, w, h, fmt) => views.formatPSNR(views.computePSNR(original, decoded, w, h, fmt)),
  formatTable() {
    const t = {};
    for (const [k, v] of Object.entries(formats.FORMATS)) t[k] = { name: v.name, channels: v.channels, dxgi: v.dxgi, dxgiSrgb: v.dxgiSrgb, note: v.note };
    return t;
  },
  presetTable() {
    const t = {};
    for (const [name, p] of Object.entries(pack.PRESETS)) t[name] = { badge: p.badge, roles: p.roles, mappings: p.mappings, format: p.format, srgb: p.srgb };
    return t;
  },
};
