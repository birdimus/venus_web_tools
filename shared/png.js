// PNG reader and writers, by hand: browsers decode PNGs through an 8-bit canvas, and
// canvas.toBlob premultiplies alpha. 16-bit for the Normal Map Generator, 8-bit for the
// Font Atlas Generator, both for the Texture Baker. DOM-free (runs under jsc); the
// encoders return the file as a list of byte chunks for new Blob(parts, {type: 'image/png'}).
//
// The reader takes its inflate and the writers their deflate and, optionally, a
// row filter, so a caller off the browser can supply its own: under jsc there
// is no (De)CompressionStream, and the writers would otherwise fall back to
// stored blocks. cli/lib/ has all three; the pages pass none of them, so what
// they write is unchanged (filter 0 on every row).

const PNG_SIGNATURE = new Uint8Array([137,80,78,71,13,10,26,10]);

// zlib inflate through DecompressionStream; null when unsupported or corrupt.
export async function inflateZlib(compressed) {
  if (!('DecompressionStream' in globalThis)) return null;
  try {
    const ds = new DecompressionStream('deflate');
    const writer = ds.writable.getWriter();
    writer.write(compressed); writer.close();
    return new Uint8Array(await new Response(ds.readable).arrayBuffer());
  } catch (_) { return null; }
}

// buf: the file as a Uint8Array. Returns {w,h,luma:Float32Array(0-255),luma8},
// or null when it is not a 16-bit PNG or unsupported.
export async function decodePNG16(buf, inflate = inflateZlib) {
  if (buf.length < 33 || buf[0] !== 137 || buf[1] !== 80 || buf[2] !== 78 || buf[3] !== 71 ||
      buf[4] !== 13 || buf[5] !== 10 || buf[6] !== 26 || buf[7] !== 10) return null;
  let pos = 8, w = 0, h = 0, bitDepth = 0, colorType = -1, interlace = 0;
  const idatParts = [];
  while (pos + 8 <= buf.length) {
    const len = (buf[pos] << 24) | (buf[pos + 1] << 16) | (buf[pos + 2] << 8) | buf[pos + 3];
    const type = (buf[pos + 4] << 24) | (buf[pos + 5] << 16) | (buf[pos + 6] << 8) | buf[pos + 7];
    if (type === 0x49484452) { // IHDR
      w = (buf[pos + 8] << 24) | (buf[pos + 9] << 16) | (buf[pos + 10] << 8) | buf[pos + 11];
      h = (buf[pos + 12] << 24) | (buf[pos + 13] << 16) | (buf[pos + 14] << 8) | buf[pos + 15];
      bitDepth = buf[pos + 16]; colorType = buf[pos + 17]; interlace = buf[pos + 20];
    } else if (type === 0x49444154) { // IDAT
      idatParts.push(buf.subarray(pos + 8, pos + 8 + len));
    } else if (type === 0x49454E44) { // IEND
      break;
    }
    pos += 8 + len + 4;
  }
  if (!w || !h || bitDepth !== 16 || interlace !== 0) return null;
  if (colorType !== 0 && colorType !== 2 && colorType !== 4 && colorType !== 6) return null;
  if (!idatParts.length) return null;
  let total = 0;
  for (const p of idatParts) total += p.length;
  const compressed = new Uint8Array(total);
  let o = 0;
  for (const p of idatParts) { compressed.set(p, o); o += p.length; }
  const raw = await inflate(compressed);
  if (!raw) return null;
  const channels = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 4 ? 2 : 4;
  const bpp = channels * 2, stride = w * bpp;
  if (raw.length < h * (stride + 1)) return null;
  const out = new Float32Array(w * h);
  const luma8 = new Uint8Array(w * h);
  const prev = new Uint8Array(stride), row = new Uint8Array(stride);
  let rp = 0;
  for (let y = 0; y < h; y++) {
    const filter = raw[rp++];
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? row[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      let v = raw[rp++];
      if (filter === 1) v = (v + a) & 255;
      else if (filter === 2) v = (v + b) & 255;
      else if (filter === 3) v = (v + ((a + b) >> 1)) & 255;
      else if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
      }
      row[i] = v;
    }
    for (let x = 0; x < w; x++) {
      const px = x * bpp;
      let r, g, b;
      if (channels === 1) { r = g = b = (row[px] << 8) | row[px + 1]; }
      else { r = (row[px] << 8) | row[px + 1]; g = (row[px + 2] << 8) | row[px + 3]; b = (row[px + 4] << 8) | row[px + 5]; }
      const lum = (r * .2126 + g * .7152 + b * .0722) / 257;
      out[y * w + x] = lum;
      luma8[y * w + x] = Math.round(lum);
    }
    prev.set(row);
  }
  return { w, h, luma: out, luma8 };
}

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();
export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
export function writeU32(out, offset, value) {
  out[offset] = value >>> 24; out[offset + 1] = value >>> 16;
  out[offset + 2] = value >>> 8; out[offset + 3] = value;
}
export function pngChunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  writeU32(out, 0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  writeU32(out, 8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
export function zlibStore(data) {
  const blocks = Math.ceil(data.length / 65535), out = new Uint8Array(2 + data.length + blocks * 5 + 4);
  let o = 0, p = 0, a = 1, b = 0;
  out[o++] = 0x78; out[o++] = 0x01;
  while (p < data.length) {
    const len = Math.min(65535, data.length - p), final = p + len === data.length;
    out[o++] = final ? 1 : 0;
    out[o++] = len & 255; out[o++] = len >>> 8;
    const nlen = (~len) & 65535; out[o++] = nlen & 255; out[o++] = nlen >>> 8;
    out.set(data.subarray(p, p + len), o);
    for (let i = p; i < p + len; i++) { a = (a + data[i]) % 65521; b = (b + a) % 65521; }
    o += len; p += len;
  }
  writeU32(out, o, ((b << 16) | a) >>> 0);
  return out;
}
export async function deflate(data) {
  if ('CompressionStream' in globalThis) {
    const stream = new CompressionStream('deflate');
    const writer = stream.writable.getWriter(); writer.write(data); writer.close();
    return new Uint8Array(await new Response(stream.readable).arrayBuffer());
  }
  return zlibStore(data);
}
export async function encodeRGB16PNG(w, h, floatNormals, compress = deflate, filter = null) {
  const stride = 1 + w * 6, raw = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    const row = y * stride; raw[row] = 0;
    for (let x = 0; x < w; x++) {
      const source = (y * w + x) * 3, target = row + 1 + x * 6;
      for (let channel = 0; channel < 3; channel++) {
        const n = Math.max(-1, Math.min(1, floatNormals[source + channel]));
        const v = Math.round(Math.max(0, Math.min(1, n * .5 + .5)) * 65535);
        const i = target + channel * 2; raw[i] = v >>> 8; raw[i + 1] = v & 255;
      }
    }
    if ((y & 255) === 255) await new Promise(r => setTimeout(r, 0));
  }
  if (filter) filter(raw, h, stride, 6);
  const compressed = await compress(raw);
  const ihdr = new Uint8Array(13);
  writeU32(ihdr, 0, w); writeU32(ihdr, 4, h);
  ihdr[8] = 16; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return [PNG_SIGNATURE, pngChunk('IHDR', ihdr), pngChunk('IDAT', compressed), pngChunk('IEND', new Uint8Array())];
}
export async function encodeGray16PNG(w, h, values, doInvert, compress = deflate, filter = null) {
  const stride = 1 + w * 2, raw = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    const row = y * stride; raw[row] = 0;
    for (let x = 0; x < w; x++) {
      let v = values[y * w + x]; if (doInvert) v = 65535 - v;
      const i = row + 1 + x * 2; raw[i] = v >>> 8; raw[i + 1] = v & 255;
    }
    if ((y & 255) === 255) await new Promise(r => setTimeout(r, 0));
  }
  if (filter) filter(raw, h, stride, 2);
  const compressed = await compress(raw);
  const ihdr = new Uint8Array(13);
  writeU32(ihdr, 0, w); writeU32(ihdr, 4, h);
  ihdr[8] = 16; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return [PNG_SIGNATURE, pngChunk('IHDR', ihdr), pngChunk('IDAT', compressed), pngChunk('IEND', new Uint8Array())];
}


// 8-bit PNG (grey, RGB or RGBA with straight alpha) from interleaved row-major bytes.
export async function encodePNG8(w, h, channels, bytes, compress = deflate, filter = null) {
  const colorType = channels === 1 ? 0 : channels === 3 ? 2 : channels === 4 ? 6 : -1;
  if (colorType < 0 || bytes.length !== w * h * channels) throw new Error('encodePNG8: bad channel count or length');
  const rowBytes = w * channels, stride = 1 + rowBytes, raw = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    raw[y * stride] = 0;
    raw.set(bytes.subarray(y * rowBytes, (y + 1) * rowBytes), y * stride + 1);
    if ((y & 255) === 255) await new Promise(r => setTimeout(r, 0));
  }
  if (filter) filter(raw, h, stride, channels);
  const compressed = await compress(raw);
  const ihdr = new Uint8Array(13);
  writeU32(ihdr, 0, w); writeU32(ihdr, 4, h);
  ihdr[8] = 8; ihdr[9] = colorType; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return [PNG_SIGNATURE, pngChunk('IHDR', ihdr), pngChunk('IDAT', compressed), pngChunk('IEND', new Uint8Array())];
}

// 16-bit PNG (grey, RGB or RGBA) from interleaved row-major 16-bit samples
// (the Texture Baker's maps, already quantised: no rounding here).
export async function encodePNG16(w, h, channels, values, compress = deflate, filter = null) {
  const colorType = channels === 1 ? 0 : channels === 3 ? 2 : channels === 4 ? 6 : -1;
  if (colorType < 0 || values.length !== w * h * channels) throw new Error('encodePNG16: bad channel count or length');
  const rowBytes = w * channels * 2, stride = 1 + rowBytes, raw = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    const row = y * stride; raw[row] = 0;
    const src = y * w * channels;
    for (let i = 0; i < w * channels; i++) {
      const v = values[src + i];
      raw[row + 1 + i * 2] = v >>> 8; raw[row + 2 + i * 2] = v & 255;
    }
    if ((y & 255) === 255) await new Promise(r => setTimeout(r, 0));
  }
  if (filter) filter(raw, h, stride, channels * 2);
  const compressed = await compress(raw);
  const ihdr = new Uint8Array(13);
  writeU32(ihdr, 0, w); writeU32(ihdr, 4, h);
  ihdr[8] = 16; ihdr[9] = colorType; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return [PNG_SIGNATURE, pngChunk('IHDR', ihdr), pngChunk('IDAT', compressed), pngChunk('IEND', new Uint8Array())];
}
