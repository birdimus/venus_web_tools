// The layout exports of the Font Atlas Generator: msdf-atlas-gen's JSON
// shape (what most engine importers read) and the download file names.
// Records come straight from the wasm (see font-job.js GLYPH_STRIDE /
// KERN_STRIDE); y_origin was applied there. DOM-free (runs under jsc).

import { GLYPH_STRIDE, KERN_STRIDE, MODE } from './font-job.js';

export function modeName(mode) {
  return mode === MODE.SDF ? 'sdf' : mode === MODE.MTSDF ? 'mtsdf' : 'msdf';
}

const r6 = (v) => Math.round(v * 1e6) / 1e6;

// OpenType's weight classes by their usual names; another value is "Weight n".
const WEIGHT_NAMES = { 100: 'Thin', 200: 'ExtraLight', 300: 'Light', 400: 'Regular', 500: 'Medium', 600: 'SemiBold', 700: 'Bold', 800: 'ExtraBold', 900: 'Black' };
export function weightName(weight) {
  const w = Math.round(weight);
  return WEIGHT_NAMES[w] || `Weight ${w}`;
}

// The names of the instance a job bakes: a weight (params.weight, 0 = the
// default instance) renames the style, keeping its italic or oblique
// ("Italic" at 700 is "Bold Italic"); without one the file's names stand.
export function instanceNames(names, weight) {
  if (!weight || !names) return names;
  const slant = /(italic|oblique)/i.exec(names.style || '');
  const w = weightName(weight);
  const style = slant ? (w === 'Regular' ? slant[1] : `${w} ${slant[1]}`) : w;
  return { ...names, style, full: names.family ? `${names.family} ${style}` : names.full };
}

// result: { w, h, glyphs, glyphCount, kerning, kerningCount }; params: { mode, pxPerEm, pxRange, yOrigin, weight };
// metrics: the wasm's 12 floats (the job's, for a weight); names: { family, style } (instanceNames()).
export function layoutJSON(result, params, metrics, names) {
  const glyphs = [];
  for (let i = 0; i < result.glyphCount; i++) {
    const g = result.glyphs.subarray(i * GLYPH_STRIDE, (i + 1) * GLYPH_STRIDE);
    const rec = { unicode: g[0], advance: r6(g[2]) };
    if (g[9] !== g[7]) { // a box (l != r)
      rec.planeBounds = { left: r6(g[3]), bottom: r6(g[4]), right: r6(g[5]), top: r6(g[6]) };
      rec.atlasBounds = { left: r6(g[7]), bottom: r6(g[8]), right: r6(g[9]), top: r6(g[10]) };
    }
    glyphs.push(rec);
  }
  const kerning = [];
  for (let i = 0; i < result.kerningCount; i++) {
    const k = result.kerning.subarray(i * KERN_STRIDE, (i + 1) * KERN_STRIDE);
    kerning.push({ unicode1: k[0], unicode2: k[1], advance: r6(k[2]) });
  }
  const doc = {
    atlas: {
      type: modeName(params.mode),
      distanceRange: params.pxRange,
      distanceRangeMiddle: 0,
      size: params.pxPerEm,
      width: result.w,
      height: result.h,
      yOrigin: params.yOrigin === 1 ? 'top' : 'bottom',
    },
    name: names && names.family ? (names.style ? `${names.family} ${names.style}` : names.family) : undefined,
    metrics: {
      emSize: 1,
      lineHeight: r6(metrics[4] + metrics[3]),
      ascender: r6(metrics[1]),
      descender: r6(metrics[2]),
      underlineY: r6(metrics[7]),
      underlineThickness: r6(metrics[8]),
    },
    glyphs,
    kerning,
    // Not part of msdf-atlas-gen's schema: how this atlas was generated.
    generator: {
      outline: params.curves ? 'curves' : 'raster',
      rasterFactor: params.upscale || 8,
      fallbacks: result.fallbacks || 0,
    },
  };
  if (params.weight) doc.generator.weight = params.weight;
  if (doc.name === undefined) delete doc.name;
  return JSON.stringify(doc, null, 2) + '\n';
}

// sourcesans3-regular + msdf + 48 px -> "sourcesans3-regular-msdf-48px".
export function exportBaseName(family, style, fileName, mode, pxPerEm) {
  let stem = family ? (style && style !== 'Regular' ? `${family} ${style}` : family) : String(fileName || 'font').replace(/\.[^.]+$/, '');
  stem = stem.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'font';
  return `${stem}-${modeName(mode)}-${Math.round(pxPerEm)}px`;
}
