// The text preview: the atlas as a texture, the sample string laid out from
// the glyph records (advances, plane bounds, kerning), wrapped to the stage
// and shaded with the msdfgen reference shader. screenPxRange is computed on the CPU and passed
// as a uniform, so WebGL1 needs no derivative extension. WebGL2 preferred,
// WebGL1 fallback: the GLSL is a template so both share it.

const STRIDE = 11; // font-job.js GLYPH_STRIDE
const PAD = 8;     // CSS px kept clear at each edge: rows wrap at the stage width less twice this
const MAX_H = 4096; // CSS px: the most height render() asks for (past it the rows clip at the bottom)

// Where a row may break: the spaces a line breaks at (not U+00A0 or U+2007, which hold).
const isBreak = (cp) => cp === 0x20 || cp === 0x3000 || (cp >= 0x2000 && cp <= 0x200b && cp !== 0x2007);

// Throws if the shader fails to compile. `available` is false without WebGL.
export function createTextPreview(canvas) {
  const none = { screenPxRange: 0, missing: 0, tooBig: false, height: 0 };
  const contextOptions = { alpha: true, antialias: false, premultipliedAlpha: false };
  const gl2 = canvas.getContext('webgl2', contextOptions);
  const gl = gl2 || canvas.getContext('webgl', contextOptions);
  const isWebGL2 = !!gl2;
  if (!gl) return { available: false, setAtlas() {}, setGlyphs() {}, render() { return none; } };

  function compile(type, src) {
    const sh = gl.createShader(type); gl.shaderSource(sh, src); gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
    return sh;
  }
  const sampleTexture = isWebGL2 ? 'texture' : 'texture2D';
  const fragmentOut = isWebGL2 ? 'fragColor' : 'gl_FragColor';
  const vs = isWebGL2
    ? `#version 300 es\nin vec4 a; out vec2 uv; uniform vec2 uRes; void main(){uv=a.zw;vec2 c=a.xy/uRes*2.-1.;gl_Position=vec4(c.x,-c.y,0.,1.);}`
    : `attribute vec4 a; varying vec2 uv; uniform vec2 uRes; void main(){uv=a.zw;vec2 c=a.xy/uRes*2.-1.;gl_Position=vec4(c.x,-c.y,0.,1.);}`;
  const fs = `${isWebGL2 ? '#version 300 es\n' : ''}precision highp float;
    ${isWebGL2 ? 'in' : 'varying'} vec2 uv;
    ${isWebGL2 ? 'out vec4 fragColor;' : ''}
    uniform sampler2D uTex;
    uniform float uRange;
    uniform vec3 uInk;
    float median(float r,float g,float b){return max(min(r,g),min(max(r,g),b));}
    void main(){
      vec3 s=${sampleTexture}(uTex,uv).rgb;
      float sd=median(s.r,s.g,s.b);
      float a=clamp(uRange*(sd-.5)+.5,0.,1.);
      ${fragmentOut}=vec4(uInk,a);
    }`;
  const program = gl.createProgram();
  gl.attachShader(program, compile(gl.VERTEX_SHADER, vs)); gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(program); gl.useProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  const aLoc = gl.getAttribLocation(program, 'a'); gl.enableVertexAttribArray(aLoc); gl.vertexAttribPointer(aLoc, 4, gl.FLOAT, false, 0, 0);
  const loc = { uRes: gl.getUniformLocation(program, 'uRes'), uRange: gl.getUniformLocation(program, 'uRange'), uInk: gl.getUniformLocation(program, 'uInk') };
  gl.uniform1i(gl.getUniformLocation(program, 'uTex'), 0);
  const tex = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.clearColor(0, 0, 0, 0);
  const maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE);

  let atlas = { w: 0, h: 0 }, tooBig = false;
  let glyphs = new Map(), kerning = new Map(), metrics = null, yOrigin = 0;

  // bytes: w x h interleaved 1/3/4-channel atlas, row 0 at the top (no flip: v = 0 is the top row).
  function setAtlas(bytes, w, h, channels) {
    atlas = { w, h };
    tooBig = w > maxTexture || h > maxTexture;
    if (tooBig) return;
    const fmt = channels === 1 ? gl.LUMINANCE : channels === 3 ? gl.RGB : gl.RGBA;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, fmt, w, h, 0, fmt, gl.UNSIGNED_BYTE, bytes);
  }
  // records: the wasm's glyph and kerning tables; m: metricsObject(); origin: 0 bottom, 1 top.
  function setGlyphs(records, count, kern, kernCount, m, origin) {
    glyphs = new Map();
    for (let i = 0; i < count; i++) { const o = i * STRIDE; glyphs.set(records[o], records.subarray(o, o + STRIDE)); }
    kerning = new Map();
    for (let i = 0; i < kernCount; i++) { const o = i * 3; kerning.set(kern[o] * 0x110000 + kern[o + 1], kern[o + 2]); }
    metrics = m; yOrigin = origin;
  }
  // { text, px (CSS px per em), pxRange, pxPerEm (the atlas's), ink: [r, g, b] bytes }.
  // Returns `height`, the CSS px the wrapped rows need with the padding: the
  // caller grows the stage to it and renders again (rows depend on the width only).
  function render({ text, px, pxRange, pxPerEm, ink }) {
    const dpr = Math.min(devicePixelRatio || 1, 2), rect = canvas.getBoundingClientRect();
    const W = Math.max(1, Math.round(rect.width * dpr)), H = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    gl.viewport(0, 0, W, H); gl.useProgram(program); gl.clear(gl.COLOR_BUFFER_BIT);
    if (!metrics || tooBig || !atlas.w) return { ...none, tooBig };
    const s = px * dpr; // device px per em
    const pad = PAD * dpr, maxW = W - 2 * pad;
    let missing = 0;
    const kern = (a, b) => (a >= 0 ? kerning.get(a * 0x110000 + b) || 0 : 0) * s;
    // Each paragraph's glyphs (characters without one are skipped and counted),
    // then its rows: greedy, broken at the last space that keeps a row within
    // maxW, inside a word only when the word alone is wider. The spaces at a
    // break are dropped; a row starts without kerning against the one before.
    const rows = [];
    for (const line of String(text).split('\n')) {
      const list = [];
      for (const ch of line) { const cp = ch.codePointAt(0), g = glyphs.get(cp); if (g) list.push([cp, g]); else missing++; }
      let start = 0;
      do {
        let end = start, w = 0, prev = -1, lastBreak = -1;
        for (; end < list.length; end++) {
          const [cp, g] = list[end], adv = kern(prev, cp) + g[2] * s;
          if (end > start && !isBreak(cp) && w + adv > maxW) break;
          if (isBreak(cp)) lastBreak = end;
          w += adv; prev = cp;
        }
        let next = end;
        if (end < list.length && lastBreak > start) end = next = lastBreak;
        if (next < list.length) while (end > start && isBreak(list[end - 1][0])) end--;
        while (next < list.length && next > start && isBreak(list[next][0])) next++;
        if (end > start || next >= list.length) rows.push(list.slice(start, end)); // an empty paragraph is a blank row
        start = next;
      } while (start < list.length);
    }
    const lineH = (metrics.ascender - metrics.descender + metrics.lineGap) * s;
    const blockH = (rows.length - 1) * lineH + (metrics.ascender - metrics.descender) * s;
    // Centred, or from the top edge when the rows are taller than the stage.
    const top = Math.max(pad, (H - blockH) / 2);
    const verts = [];
    rows.forEach((row, li) => {
      let width = 0, prev = -1;
      for (const [cp, g] of row) { width += kern(prev, cp) + g[2] * s; prev = cp; }
      let pen = Math.max(pad, (W - width) / 2);
      const baseline = top + metrics.ascender * s + li * lineH;
      prev = -1;
      for (const [cp, g] of row) {
        pen += kern(prev, cp);
        if (g[9] !== g[7]) {
          const x0 = pen + g[3] * s, x1 = pen + g[5] * s, y0 = baseline - g[6] * s, y1 = baseline - g[4] * s;
          const u0 = g[7] / atlas.w, u1 = g[9] / atlas.w;
          const vt = yOrigin === 1 ? g[10] / atlas.h : 1 - g[10] / atlas.h, vb = yOrigin === 1 ? g[8] / atlas.h : 1 - g[8] / atlas.h;
          verts.push(x0, y0, u0, vt, x1, y0, u1, vt, x0, y1, u0, vb, x0, y1, u0, vb, x1, y0, u1, vt, x1, y1, u1, vb);
        }
        pen += g[2] * s; prev = cp;
      }
    });
    const screenPxRange = Math.max(1, pxRange * s / pxPerEm);
    gl.uniform2f(loc.uRes, W, H); gl.uniform1f(loc.uRange, screenPxRange); gl.uniform3f(loc.uInk, ink[0] / 255, ink[1] / 255, ink[2] / 255);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.DYNAMIC_DRAW);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (verts.length) gl.drawArrays(gl.TRIANGLES, 0, verts.length / 4);
    return { screenPxRange, missing, tooBig: false, height: Math.min(MAX_H, Math.ceil((blockH + 2 * pad) / dpr)) };
  }
  return { available: true, setAtlas, setGlyphs, render };
}
