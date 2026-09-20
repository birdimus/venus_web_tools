// DEFLATE by hand, because the CLI runs under jsc, which has no
// DecompressionStream/CompressionStream (the pages get both from the browser).
// inflate() reads PNG input; deflate() writes it, so a file the CLI produces is
// the same bytes under jsc and under Node. DOM-free, no imports.
//
// Both halves are complete: stored, fixed and dynamic Huffman. The encoder is
// lazy-matched LZ77 into blocks of 32768 tokens, each emitted in whichever of
// the three forms is smallest, which lands within a few percent of zlib -6 --
// and far ahead of the stored-block fallback in shared/png.js, which is what
// jsc would otherwise get.

const LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

// ---------- inflate ----------

// Canonical Huffman table: counts per bit length, then symbols in code order.
function huffman(lengths, n) {
  const counts = new Uint16Array(16), symbols = new Uint16Array(n);
  for (let i = 0; i < n; i++) counts[lengths[i]]++;
  counts[0] = 0;
  const offsets = new Uint16Array(16);
  for (let len = 1; len < 16; len++) offsets[len + 1] = offsets[len] + counts[len];
  for (let i = 0; i < n; i++) if (lengths[i]) symbols[offsets[lengths[i]]++] = i;
  return { counts, symbols };
}

const FIXED_LIT = (() => {
  const l = new Uint8Array(288);
  for (let i = 0; i < 288; i++) l[i] = i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8;
  return huffman(l, 288);
})();
const FIXED_DIST = huffman(new Uint8Array(30).fill(5), 30);

class BitReader {
  constructor(bytes, pos) { this.b = bytes; this.p = pos; this.bit = 0; this.n = 0; }
  bits(count) {
    let v = this.bit, n = this.n;
    while (n < count) {
      if (this.p >= this.b.length) throw new Error('inflate: truncated stream');
      v |= this.b[this.p++] << n;
      n += 8;
    }
    this.bit = v >>> count; this.n = n - count;
    return v & ((1 << count) - 1);
  }
  // One symbol: walk the canonical code one bit at a time, counting how many
  // codes of each length come before it (RFC 1951 3.2.2, read backwards).
  symbol(table) {
    let code = 0, first = 0, index = 0;
    for (let len = 1; len < 16; len++) {
      code |= this.bits(1);
      const count = table.counts[len];
      if (code - first < count) return table.symbols[index + (code - first)];
      index += count; first = (first + count) << 1; code <<= 1;
    }
    throw new Error('inflate: bad Huffman code');
  }
  align() { this.bit = 0; this.n = 0; }
}

class Sink {
  constructor(hint) { this.a = new Uint8Array(Math.max(1024, hint | 0)); this.len = 0; }
  need(extra) {
    if (this.len + extra <= this.a.length) return;
    let size = this.a.length;
    while (size < this.len + extra) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.a.subarray(0, this.len));
    this.a = next;
  }
  byte(v) { this.need(1); this.a[this.len++] = v; }
  copy(distance, length) {
    if (distance > this.len) throw new Error('inflate: distance past the start of the output');
    this.need(length);
    let from = this.len - distance;
    for (let i = 0; i < length; i++) this.a[this.len++] = this.a[from++];
  }
  done() { return this.a.subarray(0, this.len); }
}

// Raw DEFLATE starting at `pos`; `hint` sizes the first output buffer.
export function inflateRaw(bytes, pos = 0, hint = 0) {
  const r = new BitReader(bytes, pos), out = new Sink(hint);
  for (;;) {
    const final = r.bits(1), type = r.bits(2);
    if (type === 0) {
      r.align();
      const len = bytes[r.p] | (bytes[r.p + 1] << 8);
      const nlen = bytes[r.p + 2] | (bytes[r.p + 3] << 8);
      if ((len ^ 0xffff) !== nlen) throw new Error('inflate: bad stored block length');
      r.p += 4;
      if (r.p + len > bytes.length) throw new Error('inflate: truncated stored block');
      out.need(len);
      out.a.set(bytes.subarray(r.p, r.p + len), out.len);
      out.len += len; r.p += len;
    } else if (type === 1 || type === 2) {
      let lit = FIXED_LIT, dist = FIXED_DIST;
      if (type === 2) {
        const nlen = r.bits(5) + 257, ndist = r.bits(5) + 1, ncode = r.bits(4) + 4;
        const clen = new Uint8Array(19);
        for (let i = 0; i < ncode; i++) clen[CODE_LENGTH_ORDER[i]] = r.bits(3);
        const ctable = huffman(clen, 19);
        const lengths = new Uint8Array(nlen + ndist);
        for (let i = 0; i < lengths.length;) {
          const sym = r.symbol(ctable);
          if (sym < 16) lengths[i++] = sym;
          else if (sym === 16) {
            if (!i) throw new Error('inflate: no length to repeat');
            const prev = lengths[i - 1];
            for (let n = 3 + r.bits(2); n--;) lengths[i++] = prev;
          } else if (sym === 17) { for (let n = 3 + r.bits(3); n--;) lengths[i++] = 0; }
          else { for (let n = 11 + r.bits(7); n--;) lengths[i++] = 0; }
        }
        lit = huffman(lengths.subarray(0, nlen), nlen);
        dist = huffman(lengths.subarray(nlen), ndist);
      }
      for (;;) {
        const sym = r.symbol(lit);
        if (sym < 256) { out.byte(sym); continue; }
        if (sym === 256) break;
        const l = sym - 257;
        if (l >= LENGTH_BASE.length) throw new Error('inflate: bad length symbol');
        const length = LENGTH_BASE[l] + r.bits(LENGTH_EXTRA[l]);
        const d = r.symbol(dist);
        if (d >= DIST_BASE.length) throw new Error('inflate: bad distance symbol');
        out.copy(DIST_BASE[d] + r.bits(DIST_EXTRA[d]), length);
      }
    } else throw new Error('inflate: reserved block type');
    if (final) break;
  }
  return out.done();
}

// zlib container (RFC 1950). The Adler-32 trailer is not checked: a PNG's own
// CRCs already cover the data, and half the writers in the wild get it wrong.
export function inflate(bytes) {
  if (bytes.length < 2) throw new Error('inflate: not a zlib stream');
  const cmf = bytes[0], flg = bytes[1];
  if ((cmf & 15) !== 8) throw new Error('inflate: not deflate-compressed');
  if (((cmf << 8) | flg) % 31) throw new Error('inflate: bad zlib header');
  if (flg & 0x20) throw new Error('inflate: preset dictionaries are not supported');
  return inflateRaw(bytes, 2, bytes.length * 4);
}

// ---------- deflate ----------

export function adler32(bytes) {
  let a = 1, b = 0;
  // 5552 sums fit in 32 bits before the modulo is needed.
  for (let i = 0; i < bytes.length;) {
    const end = Math.min(i + 5552, bytes.length);
    for (; i < end; i++) { a += bytes[i]; b += a; }
    a %= 65521; b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}

const WINDOW = 32768, MIN_MATCH = 3, MAX_MATCH = 258;
const HASH_BITS = 15, HASH_SIZE = 1 << HASH_BITS;
const BLOCK_TOKENS = 32768;      // tokens per block: bounds memory, keeps the tree local
const N_LIT = 286, N_DIST = 30, N_CLEN = 19;

// Bits go out LSB-first; a Huffman code is a number read MSB-first, so code()
// reverses it on the way in.
class BitWriter {
  constructor(hint) { this.a = new Uint8Array(Math.max(64, hint | 0)); this.len = 0; this.bit = 0; this.n = 0; }
  byte(v) {
    if (this.len === this.a.length) {
      const next = new Uint8Array(this.a.length * 2);
      next.set(this.a); this.a = next;
    }
    this.a[this.len++] = v;
  }
  bits(value, count) {
    this.bit |= value << this.n; this.n += count;
    while (this.n >= 8) { this.byte(this.bit & 255); this.bit >>>= 8; this.n -= 8; }
  }
  code(value, count) {
    let r = 0;
    for (let i = 0; i < count; i++) r = (r << 1) | ((value >> i) & 1);
    this.bits(r, count);
  }
  align() { if (this.n) { this.byte(this.bit & 255); this.bit = 0; this.n = 0; } }
  bytes(src, from, to) { for (let i = from; i < to; i++) this.byte(src[i]); }
  done() { this.align(); return this.a.subarray(0, this.len); }
}

const lengthCode = (length) => { let i = LENGTH_BASE.length - 1; while (LENGTH_BASE[i] > length) i--; return i; };
const distanceCode = (distance) => { let i = DIST_BASE.length - 1; while (DIST_BASE[i] > distance) i--; return i; };

const FIXED_LIT_LEN = (() => { const l = new Uint8Array(N_LIT); for (let i = 0; i < N_LIT; i++) l[i] = i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8; return l; })();
const FIXED_DIST_LEN = new Uint8Array(N_DIST).fill(5);

// Canonical codes for a length table (RFC 1951 3.2.2), MSB-first numbers.
function canonical(lengths) {
  const counts = new Uint16Array(16);
  for (const l of lengths) counts[l]++;
  counts[0] = 0;
  const next = new Uint16Array(16);
  let code = 0;
  for (let bits = 1; bits < 16; bits++) { code = (code + counts[bits - 1]) << 1; next[bits] = code; }
  const codes = new Uint16Array(lengths.length);
  for (let i = 0; i < lengths.length; i++) if (lengths[i]) codes[i] = next[lengths[i]]++;
  return codes;
}

const FIXED_LIT_CODE = canonical(FIXED_LIT_LEN), FIXED_DIST_CODE = canonical(FIXED_DIST_LEN);

// Huffman code lengths for `freq`, none longer than maxBits. Over-deep trees
// are retried on a flattened histogram, which always terminates (all-1
// frequencies give a balanced tree, and log2(286) < 15).
function codeLengths(freqIn, n, maxBits) {
  const freq = Float64Array.from(freqIn.subarray(0, n));
  for (;;) {
    const leaves = [];
    for (let i = 0; i < n; i++) if (freq[i] > 0) leaves.push(i);
    const lengths = new Uint8Array(n);
    if (!leaves.length) return lengths;
    if (leaves.length === 1) { lengths[leaves[0]] = 1; return lengths; }
    leaves.sort((a, b) => freq[a] - freq[b] || a - b);
    const m = leaves.length, total = 2 * m - 1;
    const nodeFreq = new Float64Array(total), left = new Int32Array(total).fill(-1), right = new Int32Array(total).fill(-1);
    for (let i = 0; i < m; i++) nodeFreq[i] = freq[leaves[i]];
    // Two queues: sorted leaves, and the internal nodes, which come out sorted too.
    let leaf = 0, internal = m, next = m;
    const take = () => (leaf < m && (internal >= next || nodeFreq[leaf] <= nodeFreq[internal]) ? leaf++ : internal++);
    while (next < total) {
      const a = take(), b = take();
      nodeFreq[next] = nodeFreq[a] + nodeFreq[b];
      left[next] = a; right[next] = b;
      next++;
    }
    const stack = [total - 1, 0];
    let deepest = 0;
    while (stack.length) {
      const depth = stack.pop(), node = stack.pop();
      if (left[node] < 0) { lengths[leaves[node]] = depth; if (depth > deepest) deepest = depth; }
      else stack.push(left[node], depth + 1, right[node], depth + 1);
    }
    if (deepest <= maxBits) return lengths;
    for (let i = 0; i < n; i++) if (freq[i] > 0) freq[i] = Math.floor(freq[i] / 2) || 1;
  }
}

// The HLIT+HDIST length sequence, run-length coded with symbols 16/17/18.
function packCodeLengths(litLen, nLit, distLen, nDist) {
  const syms = [], extra = [], bits = [];
  const all = new Uint8Array(nLit + nDist);
  all.set(litLen.subarray(0, nLit), 0);
  all.set(distLen.subarray(0, nDist), nLit);
  for (let i = 0; i < all.length;) {
    const v = all[i];
    let run = 1;
    while (i + run < all.length && all[i + run] === v) run++;
    if (v === 0) {
      while (run >= 3) {
        const n = Math.min(run, 138);
        if (n <= 10) { syms.push(17); extra.push(n - 3); bits.push(3); }
        else { syms.push(18); extra.push(n - 11); bits.push(7); }
        i += n; run -= n;
      }
      for (; run > 0; run--, i++) { syms.push(0); extra.push(0); bits.push(0); }
    } else {
      syms.push(v); extra.push(0); bits.push(0);
      i++; run--;
      while (run >= 3) {
        const n = Math.min(run, 6);
        syms.push(16); extra.push(n - 3); bits.push(2);
        i += n; run -= n;
      }
      for (; run > 0; run--, i++) { syms.push(v); extra.push(0); bits.push(0); }
    }
  }
  return { syms, extra, bits };
}

// A token is a literal byte, or a match packed as sign bit | dist-1 | len-3.
const TOKEN_MATCH = -0x80000000;
const packMatch = (len, dist) => TOKEN_MATCH | ((dist - 1) << 9) | (len - MIN_MATCH);
const tokenIsMatch = (t) => t < 0;
const tokenLen = (t) => (t & 511) + MIN_MATCH;
const tokenDist = (t) => ((t & 0x7fffffff) >> 9) + 1;

// One block: whichever of stored / fixed / dynamic is smallest.
function emitBlock(w, data, from, to, tokens, count, final) {
  const litFreq = new Uint32Array(N_LIT), distFreq = new Uint32Array(N_DIST);
  litFreq[256] = 1;
  let extraBits = 0;
  for (let i = 0; i < count; i++) {
    const t = tokens[i];
    if (!tokenIsMatch(t)) { litFreq[t]++; continue; }
    const lc = lengthCode(tokenLen(t)), dc = distanceCode(tokenDist(t));
    litFreq[257 + lc]++; distFreq[dc]++;
    extraBits += LENGTH_EXTRA[lc] + DIST_EXTRA[dc];
  }
  // A block with no matches still needs one distance code, and a block whose
  // only symbol is the terminator needs a second literal, or the tree is empty.
  let anyDist = false;
  for (let i = 0; i < N_DIST; i++) if (distFreq[i]) { anyDist = true; break; }
  if (!anyDist) distFreq[0] = 1;
  let litUsed = 0;
  for (let i = 0; i < N_LIT; i++) if (litFreq[i]) litUsed++;
  if (litUsed < 2) litFreq[0] = litFreq[0] || 1;

  const litLen = codeLengths(litFreq, N_LIT, 15), distLen = codeLengths(distFreq, N_DIST, 15);
  let nLit = N_LIT; while (nLit > 257 && !litLen[nLit - 1]) nLit--;
  let nDist = N_DIST; while (nDist > 1 && !distLen[nDist - 1]) nDist--;

  const packed = packCodeLengths(litLen, nLit, distLen, nDist);
  const clFreq = new Uint32Array(N_CLEN);
  for (const s of packed.syms) clFreq[s]++;
  // zlib rejects an incomplete code-length tree, so never leave it with one symbol.
  let clUsed = 0;
  for (let i = 0; i < N_CLEN; i++) if (clFreq[i]) clUsed++;
  if (clUsed < 2) clFreq[clFreq[0] ? 1 : 0] = 1;
  const clLen = codeLengths(clFreq, N_CLEN, 7);
  let nClen = N_CLEN; while (nClen > 4 && !clLen[CODE_LENGTH_ORDER[nClen - 1]]) nClen--;

  // Costs in bits, block header excluded (the same 3 bits either way).
  let fixedBits = FIXED_LIT_LEN[256], dynBits = litLen[256];
  for (let i = 0; i < N_LIT; i++) if (litFreq[i] && i !== 256) { fixedBits += FIXED_LIT_LEN[i] * litFreq[i]; dynBits += litLen[i] * litFreq[i]; }
  for (let i = 0; i < N_DIST; i++) if (distFreq[i]) { fixedBits += 5 * distFreq[i]; dynBits += distLen[i] * distFreq[i]; }
  fixedBits += extraBits; dynBits += extraBits;
  let headerBits = 14 + 3 * nClen;
  for (let i = 0; i < packed.syms.length; i++) headerBits += clLen[packed.syms[i]] + packed.bits[i];
  dynBits += headerBits;
  const storedBits = ((8 - ((w.n + 3) & 7)) & 7) + 32 + 8 * (to - from);

  if (storedBits <= fixedBits && storedBits <= dynBits) {
    w.bits(final ? 1 : 0, 1); w.bits(0, 2);
    w.align();
    const len = to - from;
    w.byte(len & 255); w.byte(len >>> 8);
    w.byte(~len & 255); w.byte((~len >>> 8) & 255);
    w.bytes(data, from, to);
    return;
  }

  let litCode, distCode, litBits, distBits;
  if (dynBits < fixedBits) {
    w.bits(final ? 1 : 0, 1); w.bits(2, 2);
    w.bits(nLit - 257, 5); w.bits(nDist - 1, 5); w.bits(nClen - 4, 4);
    for (let i = 0; i < nClen; i++) w.bits(clLen[CODE_LENGTH_ORDER[i]], 3);
    const clCode = canonical(clLen);
    for (let i = 0; i < packed.syms.length; i++) {
      const s = packed.syms[i];
      w.code(clCode[s], clLen[s]);
      if (packed.bits[i]) w.bits(packed.extra[i], packed.bits[i]);
    }
    litCode = canonical(litLen); distCode = canonical(distLen);
    litBits = litLen; distBits = distLen;
  } else {
    w.bits(final ? 1 : 0, 1); w.bits(1, 2);
    litCode = FIXED_LIT_CODE; distCode = FIXED_DIST_CODE;
    litBits = FIXED_LIT_LEN; distBits = FIXED_DIST_LEN;
  }
  for (let i = 0; i < count; i++) {
    const t = tokens[i];
    if (!tokenIsMatch(t)) { w.code(litCode[t], litBits[t]); continue; }
    const len = tokenLen(t), dist = tokenDist(t), lc = lengthCode(len), dc = distanceCode(dist);
    w.code(litCode[257 + lc], litBits[257 + lc]);
    if (LENGTH_EXTRA[lc]) w.bits(len - LENGTH_BASE[lc], LENGTH_EXTRA[lc]);
    w.code(distCode[dc], distBits[dc]);
    if (DIST_EXTRA[dc]) w.bits(dist - DIST_BASE[dc], DIST_EXTRA[dc]);
  }
  w.code(litCode[256], litBits[256]);
}

// Raw DEFLATE. level 0 stores, 1 is a short hash chain, 6 and up the long one.
export function deflateRaw(data, level = 6) {
  const w = new BitWriter(data.length >> 1);
  const end = data.length;
  if (!end) { w.bits(1, 1); w.bits(1, 2); w.code(FIXED_LIT_CODE[256], FIXED_LIT_LEN[256]); return w.done(); }
  if (level === 0) {
    for (let p = 0; p < end;) {
      const len = Math.min(65535, end - p), final = p + len === end;
      w.bits(final ? 1 : 0, 1); w.bits(0, 2); w.align();
      w.byte(len & 255); w.byte(len >>> 8); w.byte(~len & 255); w.byte((~len >>> 8) & 255);
      w.bytes(data, p, p + len);
      p += len;
    }
    return w.done();
  }

  const head = new Int32Array(HASH_SIZE).fill(-1), prev = new Int32Array(WINDOW).fill(-1);
  const chain = level <= 1 ? 8 : level <= 4 ? 32 : 128;
  const lazy = level >= 4;
  const tokens = new Int32Array(BLOCK_TOKENS);
  let count = 0, blockFrom = 0;

  const hash = (i) => ((data[i] << 10) ^ (data[i + 1] << 5) ^ data[i + 2]) & (HASH_SIZE - 1);
  const insert = (i) => { const h = hash(i); prev[i & (WINDOW - 1)] = head[h]; head[h] = i; };
  // Longest match at `at`, ignoring anything not longer than `floor`.
  function findMatch(at, floor) {
    if (at + MIN_MATCH > end) return 0;
    const limit = Math.min(MAX_MATCH, end - at);
    if (floor >= limit) return 0;
    let best = floor, bestDist = 0, candidate = head[hash(at)], steps = chain;
    while (candidate >= 0 && steps-- > 0) {
      const distance = at - candidate;
      if (distance <= 0 || distance > WINDOW) break;
      if (data[candidate + best] === data[at + best] && data[candidate] === data[at]) {
        let n = 0;
        while (n < limit && data[candidate + n] === data[at + n]) n++;
        if (n > best) { best = n; bestDist = distance; if (n === limit) break; }
      }
      candidate = prev[candidate & (WINDOW - 1)];
    }
    return bestDist ? packMatch(best, bestDist) : 0;
  }

  for (let i = 0; i < end;) {
    let token = findMatch(i, MIN_MATCH - 1);
    let inserted = false;   // position i is already on its hash chain
    if (token && lazy && tokenLen(token) < MAX_MATCH && i + 1 < end) {
      // One step of lazy matching: a longer match one byte along wins, and the
      // byte it displaces goes out as a literal. i has to be on the chain
      // first, or the match at i+1 cannot see it.
      insert(i);
      inserted = true;
      const better = findMatch(i + 1, tokenLen(token));
      if (better) {
        tokens[count++] = data[i];
        i++; token = better; inserted = false;
        if (count === BLOCK_TOKENS) { emitBlock(w, data, blockFrom, i, tokens, count, false); blockFrom = i; count = 0; }
      }
    }
    if (token) {
      const len = tokenLen(token);
      tokens[count++] = token;
      for (let k = inserted ? 1 : 0; k < len; k++) if (i + k + MIN_MATCH <= end) insert(i + k);
      i += len;
    } else {
      tokens[count++] = data[i];
      if (!inserted && i + MIN_MATCH <= end) insert(i);
      i++;
    }
    if (count === BLOCK_TOKENS) { emitBlock(w, data, blockFrom, i, tokens, count, false); blockFrom = i; count = 0; }
  }
  emitBlock(w, data, blockFrom, end, tokens, count, true);
  return w.done();
}

// zlib stream (RFC 1950), the shape shared/png.js expects from CompressionStream.
export function deflate(data, level = 6) {
  const body = deflateRaw(data, level);
  const out = new Uint8Array(2 + body.length + 4);
  out[0] = 0x78; out[1] = 0x9c;
  out.set(body, 2);
  const sum = adler32(data), o = 2 + body.length;
  out[o] = sum >>> 24; out[o + 1] = (sum >>> 16) & 255; out[o + 2] = (sum >>> 8) & 255; out[o + 3] = sum & 255;
  return out;
}
