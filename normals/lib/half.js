// IEEE 754 half floats for the RGBA16F normal preview texture.

const float32Scratch = new Float32Array(1), uint32Scratch = new Uint32Array(float32Scratch.buffer);
export function float32ToFloat16Bits(value) {
  float32Scratch[0]=value;
  const bits=uint32Scratch[0], sign=(bits>>>16)&0x8000, exponent=(bits>>>23)&0xff, mantissa=bits&0x7fffff;
  if(exponent===0xff) return sign|0x7c00|(mantissa?0x0200:0);
  let halfExponent=exponent-112;
  if(halfExponent>=31) return sign|0x7c00;
  if(halfExponent<=0) {
    if(halfExponent<-10) return sign;
    const subnormal=(mantissa|0x800000)>>(1-halfExponent);
    return sign|((subnormal+0x1000)>>13);
  }
  let rounded=mantissa+0x1000;
  if(rounded&0x800000) {
    rounded=0;
    if(++halfExponent>=31) return sign|0x7c00;
  }
  return sign|(halfExponent<<10)|(rounded>>13);
}

// Nearest-neighbour resample of the float normals to pw x ph as RGBA half
// floats, bottom row first (the upload does not flip).
export function packHalfFloatNormals(normalFloat, w, h, pw, ph) {
  const packed = new Uint16Array(pw * ph * 4);
  for (let y = 0; y < ph; y++) {
    const sy = Math.min(h - 1, Math.floor(y * h / ph));
    const targetRow = ph - 1 - y;
    for (let x = 0; x < pw; x++) {
      const sx = Math.min(w - 1, Math.floor(x * w / pw));
      const si = (sy * w + sx) * 3, di = (targetRow * pw + x) * 4;
      packed[di] = float32ToFloat16Bits(normalFloat[si]);
      packed[di + 1] = float32ToFloat16Bits(normalFloat[si + 1]);
      packed[di + 2] = float32ToFloat16Bits(normalFloat[si + 2]);
      packed[di + 3] = 0x3c00;
    }
  }
  return packed;
}
