// PNG reader for the CLI. The pages let the browser decode an image into a
// canvas; there is no canvas here, so this reads the file itself and hands
// back 8-bit RGBA, the shape the page code expects from getImageData().
//
// Every non-interlaced PNG: bit depths 1/2/4/8/16, greyscale, RGB, palette and
// either with alpha, tRNS in all three forms, all five filters. A 16-bit file
// comes back at 8 bits (round(v / 257), the exact mapping); the Normal Map
// Generator keeps full precision by going through shared/png.js decodePNG16
// instead. Colour management chunks (gAMA, cHRM, iCCP, sRGB) are ignored, so a
// file that carries one can differ from what a browser shows.

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

const u32 = (b, p) => ((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) >>> 0;

export function isPNG(bytes) {
  if (!bytes || bytes.length < 8) return false;
  for (let i = 0; i < 8; i++) if (bytes[i] !== SIGNATURE[i]) return false;
  return true;
}

// Undoes the per-row filter in place over `row`, given the previous row.
function unfilter(filter, row, prev, stride, bpp) {
  if (filter === 0) return;
  if (filter === 1) { for (let i = bpp; i < stride; i++) row[i] = (row[i] + row[i - bpp]) & 255; return; }
  if (filter === 2) { for (let i = 0; i < stride; i++) row[i] = (row[i] + prev[i]) & 255; return; }
  if (filter === 3) {
    for (let i = 0; i < stride; i++) row[i] = (row[i] + (((i >= bpp ? row[i - bpp] : 0) + prev[i]) >> 1)) & 255;
    return;
  }
  if (filter === 4) {
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? row[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      row[i] = (row[i] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
    }
    return;
  }
  throw new Error(`PNG: unknown row filter ${filter}`);
}

// { w, h, rgba, bitDepth, colorType, hasAlpha }. Throws with a readable
// message on anything it cannot read.
export function decodePNG(bytes, inflate) {
  if (!isPNG(bytes)) throw new Error('PNG: not a PNG file (only PNG input is supported)');
  let pos = 8, w = 0, h = 0, bitDepth = 0, colorType = -1, interlace = 0;
  let palette = null, transparency = null;
  const idat = [];
  while (pos + 8 <= bytes.length) {
    const len = u32(bytes, pos);
    const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
    const at = pos + 8;
    if (at + len > bytes.length) throw new Error(`PNG: truncated ${type} chunk`);
    if (type === 'IHDR') {
      w = u32(bytes, at); h = u32(bytes, at + 4);
      bitDepth = bytes[at + 8]; colorType = bytes[at + 9]; interlace = bytes[at + 12];
    } else if (type === 'PLTE') palette = bytes.subarray(at, at + len);
    else if (type === 'tRNS') transparency = bytes.subarray(at, at + len);
    else if (type === 'IDAT') idat.push(bytes.subarray(at, at + len));
    else if (type === 'IEND') break;
    pos = at + len + 4;
  }
  if (!w || !h) throw new Error('PNG: no image header');
  if (interlace) throw new Error('PNG: interlaced (Adam7) files are not supported; save it non-interlaced');
  const channels = CHANNELS[colorType];
  if (!channels) throw new Error(`PNG: unknown colour type ${colorType}`);
  if (![1, 2, 4, 8, 16].includes(bitDepth)) throw new Error(`PNG: unknown bit depth ${bitDepth}`);
  if (colorType === 3 && !palette) throw new Error('PNG: palette image without a PLTE chunk');
  if (!idat.length) throw new Error('PNG: no image data');

  let total = 0;
  for (const p of idat) total += p.length;
  const compressed = new Uint8Array(total);
  let o = 0;
  for (const p of idat) { compressed.set(p, o); o += p.length; }
  const raw = inflate(compressed);

  const bitsPerPixel = channels * bitDepth;
  const stride = Math.ceil(w * bitsPerPixel / 8), bpp = Math.max(1, bitsPerPixel >> 3);
  if (raw.length < h * (stride + 1)) throw new Error('PNG: image data is short');

  const rgba = new Uint8Array(w * h * 4);
  let row = new Uint8Array(stride), prev = new Uint8Array(stride), rp = 0;
  const maxValue = (1 << bitDepth) - 1;
  // Sub-byte samples are scaled to 0-255 the way the spec's sample depth
  // scaling does (1-bit 0/255, 2-bit 0/85/170/255, 4-bit v*17).
  const scale = bitDepth < 8 ? 255 / maxValue : 1;

  for (let y = 0; y < h; y++) {
    const filter = raw[rp++];
    row.set(raw.subarray(rp, rp + stride));
    rp += stride;
    unfilter(filter, row, prev, stride, bpp);
    for (let x = 0; x < w; x++) {
      let s0 = 0, s1 = 0, s2 = 0, s3 = maxValue;
      if (bitDepth === 16) {
        const q = x * channels * 2;
        s0 = (row[q] << 8) | row[q + 1];
        if (channels >= 3) { s1 = (row[q + 2] << 8) | row[q + 3]; s2 = (row[q + 4] << 8) | row[q + 5]; }
        if (channels === 2) s3 = (row[q + 2] << 8) | row[q + 3];
        if (channels === 4) s3 = (row[q + 6] << 8) | row[q + 7];
      } else if (bitDepth === 8) {
        const q = x * channels;
        s0 = row[q];
        if (channels >= 3) { s1 = row[q + 1]; s2 = row[q + 2]; }
        if (channels === 2) s3 = row[q + 1];
        if (channels === 4) s3 = row[q + 3];
      } else {
        const bit = x * bitDepth;
        s0 = (row[bit >> 3] >> (8 - bitDepth - (bit & 7))) & maxValue;
      }
      let r, g, b, a;
      if (colorType === 3) {
        const i = s0 * 3;
        r = palette[i]; g = palette[i + 1]; b = palette[i + 2];
        a = transparency && s0 < transparency.length ? transparency[s0] : 255;
      } else if (bitDepth === 16) {
        const to8 = (v) => Math.round(v / 257);
        r = to8(s0); g = channels >= 3 ? to8(s1) : r; b = channels >= 3 ? to8(s2) : r;
        a = channels === 2 || channels === 4 ? to8(s3) : 255;
        if (transparency && (channels === 1 || channels === 3)) {
          const t0 = (transparency[0] << 8) | transparency[1];
          if (channels === 1) a = s0 === t0 ? 0 : 255;
          else {
            const t1 = (transparency[2] << 8) | transparency[3], t2 = (transparency[4] << 8) | transparency[5];
            a = (s0 === t0 && s1 === t1 && s2 === t2) ? 0 : 255;
          }
        }
      } else {
        r = Math.round(s0 * scale); g = channels >= 3 ? Math.round(s1 * scale) : r; b = channels >= 3 ? Math.round(s2 * scale) : r;
        a = channels === 2 || channels === 4 ? Math.round(s3 * scale) : 255;
        if (transparency && (channels === 1 || channels === 3)) {
          if (channels === 1) a = s0 === (((transparency[0] << 8) | transparency[1]) & maxValue) ? 0 : 255;
          else {
            const t0 = (transparency[0] << 8) | transparency[1], t1 = (transparency[2] << 8) | transparency[3], t2 = (transparency[4] << 8) | transparency[5];
            a = (s0 === t0 && s1 === t1 && s2 === t2) ? 0 : 255;
          }
        }
      }
      const d = (y * w + x) * 4;
      rgba[d] = r; rgba[d + 1] = g; rgba[d + 2] = b; rgba[d + 3] = a;
    }
    const swap = prev; prev = row; row = swap; // this row is the next row's predictor
  }
  return { w, h, rgba, bitDepth, colorType, hasAlpha: colorType === 4 || colorType === 6 || !!transparency };
}

// The page's luminance: the same Rec. 709 weights and rounding as normals/app.js.
export function lumaFromRGBA(rgba, n) {
  const out = new Uint8Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    out[i] = Math.round(rgba[p] * .2126 + rgba[p + 1] * .7152 + rgba[p + 2] * .0722);
  }
  return out;
}
