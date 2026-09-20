// Adaptive PNG row filtering. shared/png.js writes filter 0 on every row,
// which is right for the pages: their 8-bit PNGs come from canvas.toBlob (the
// browser filters those itself) and the 16-bit ones are written once, in a tab,
// where a few hundred KB cost nothing.
//
// A CLI writes every PNG through shared/png.js, so without this the files are
// 1.5-3x what a browser writes. This is libpng's heuristic: per row, the filter
// whose output has the smallest sum of absolute signed differences.

// raw: the scanlines shared/png.js built, each a filter byte plus stride-1
// bytes of row. Rewritten in place.
export function adaptiveFilter(raw, h, stride, bpp) {
  const rowBytes = stride - 1;
  if (rowBytes <= 0 || h <= 0) return raw;
  const previous = new Uint8Array(rowBytes), current = new Uint8Array(rowBytes);

  const filtered = (type, a, b, c, value) => {
    if (type === 0) return value;
    if (type === 1) return (value - a) & 255;
    if (type === 2) return (value - b) & 255;
    if (type === 3) return (value - ((a + b) >> 1)) & 255;
    const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return (value - (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
  };

  for (let y = 0; y < h; y++) {
    const at = y * stride + 1;
    current.set(raw.subarray(at, at + rowBytes));
    let bestType = 0, bestScore = Infinity;
    for (let type = 0; type <= 4; type++) {
      let score = 0;
      for (let i = 0; i < rowBytes; i++) {
        const a = i >= bpp ? current[i - bpp] : 0, b = previous[i], c = i >= bpp ? previous[i - bpp] : 0;
        const v = filtered(type, a, b, c, current[i]);
        score += v < 128 ? v : 256 - v;
      }
      if (score < bestScore) { bestScore = score; bestType = type; }
    }
    raw[at - 1] = bestType;
    if (bestType) {
      for (let i = 0; i < rowBytes; i++) {
        const a = i >= bpp ? current[i - bpp] : 0, b = previous[i], c = i >= bpp ? previous[i - bpp] : 0;
        raw[at + i] = filtered(bestType, a, b, c, current[i]);
      }
    }
    previous.set(current);
  }
  return raw;
}
