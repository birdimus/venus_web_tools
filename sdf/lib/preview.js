// Pixel math for the field view, the PNG export and the test render. The
// canvas work (sizing, zoomed drawImage) stays in app.js.

// Pack mapped [0,1] channels into RGBA bytes. A missing channel either
// replicates channel 1 (preview: a 1-channel field reads as grey) or takes a
// constant byte (export: unused channels are 255).
export function fieldsToRGBA(ch1, ch2, ch3, n, missing) {
  const out = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    const r = Math.round(ch1[i]*255);
    out[i*4] = r;
    out[i*4+1] = ch2 ? Math.round(ch2[i]*255) : (missing === 'replicate' ? r : missing);
    out[i*4+2] = ch3 ? Math.round(ch3[i]*255) : (missing === 'replicate' ? r : missing);
    out[i*4+3] = 255;
  }
  return out;
}

// What an SDF shader does, on the CPU, in place on `rd` (RGBA bytes holding the
// bilinearly resampled channels, dw x dh). Reconstruct the scalar field AFTER
// sampling: median(R,G,B) for 3ch; 2ch convex: min(R,G) when positive-inside
// (AND = intersection of the two half-planes), max(R,G) when positive-outside
// (sign flips the Boolean; 2ch B carries the 1-channel field and is not part
// of the decode). Then fwidth-based smoothstep antialiasing into alpha.
export function shadeCoverage(rd, dw, dh, { chan, sign, ink = [235, 235, 235] }) {
  const sdf=new Float32Array(dw*dh);
  for(let i=0;i<dw*dh;i++){
    const r=rd[i*4]/255, g=rd[i*4+1]/255, b=rd[i*4+2]/255;
    let v;
    if(chan===3){ v=Math.max(Math.min(r,g),Math.min(Math.max(r,g),b)); } // median
    else if(chan===2){ v=sign>0?Math.min(r,g):Math.max(r,g); }
    else { v=r; }
    sdf[i]=v;
  }
  const sdfAt=(x,y)=>{x=x<0?0:x>=dw?dw-1:x; y=y<0?0:y>=dh?dh-1:y; return sdf[y*dw+x];};
  for(let y=0;y<dh;y++)for(let x=0;x<dw;x++){
    const i=(y*dw+x)*4;
    const d=sdf[y*dw+x];
    const dx=(sdfAt(x+1,y)-sdfAt(x-1,y))*0.5;
    const dy=(sdfAt(x,y+1)-sdfAt(x,y-1))*0.5;
    const w=(Math.abs(dx)+Math.abs(dy))*0.75+1e-6; // fwidth, like a shader
    let a=(d-(0.5-w))/(2*w); a=Math.max(0,Math.min(1,a)); a=a*a*(3-2*a);
    rd[i]=ink[0]; rd[i+1]=ink[1]; rd[i+2]=ink[2]; rd[i+3]=Math.round(a*255);
  }
}
