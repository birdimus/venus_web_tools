// PNG in and out for the tools: the repo's own writers from shared/png.js,
// driven by the CLI's deflate and row filter, and the CLI's reader on the way
// in. The pixels are the page's; the zlib stream is not, because nothing can
// reproduce a browser's.

import { decodePNG, lumaFromRGBA } from './png-read.js';
import { inflate, deflate } from './zlib.js';
import { decodePNG16, encodePNG8, encodePNG16, encodeRGB16PNG, encodeGray16PNG } from '../../shared/png.js';
import { adaptiveFilter } from './png-filter.js';

export const cliDeflate = (data) => deflate(data, 6);

function concat(parts) {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// { w, h, rgba } — 8-bit RGBA, what the pages read out of a canvas.
export function readImage(io, path) {
  return decodePNG(io.readBinary(path), inflate);
}

// The two input paths of Normal Map from Image, in the order loadDepth() tries
// them: a 16-bit PNG keeps full precision, anything else is 8-bit luminance.
export async function readDepth(io, path) {
  const bytes = io.readBinary(path);
  const wide = await decodePNG16(bytes, async (z) => inflate(z));
  if (wide) return { w: wide.w, h: wide.h, luma: wide.luma8, depthFloat: wide.luma, bits: 16 };
  const img = decodePNG(bytes, inflate);
  return { w: img.w, h: img.h, luma: lumaFromRGBA(img.rgba, img.w * img.h), depthFloat: null, bits: img.bitDepth };
}

export async function writePNG8(io, path, w, h, channels, bytes) {
  const file = concat(await encodePNG8(w, h, channels, bytes, cliDeflate, adaptiveFilter));
  io.writeBinary(path, file);
  return file.length;
}

// Grey, RGB or RGBA from 16-bit samples (the baker's maps).
export async function writePNG16(io, path, w, h, channels, values) {
  const file = concat(await encodePNG16(w, h, channels, values, cliDeflate, adaptiveFilter));
  io.writeBinary(path, file);
  return file.length;
}

export async function writeNormal16(io, path, w, h, floats) {
  const file = concat(await encodeRGB16PNG(w, h, floats, cliDeflate, adaptiveFilter));
  io.writeBinary(path, file);
  return file.length;
}

export async function writeGray16(io, path, w, h, values) {
  const file = concat(await encodeGray16PNG(w, h, values, false, cliDeflate, adaptiveFilter));
  io.writeBinary(path, file);
  return file.length;
}

// RGBA bytes out of the pages' Uint8ClampedArray canvas buffers.
export function asBytes(view) {
  return view instanceof Uint8Array ? view : new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
}
