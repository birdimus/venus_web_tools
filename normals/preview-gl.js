// Lit material preview: one fullscreen GGX shader over the generated normal
// map. WebGL2 preferred, WebGL1 fallback; the GLSL is a template so both
// versions share it. Normals upload as RGBA16F half floats when the context
// supports it, otherwise from the 8-bit normal canvas.
import { packHalfFloatNormals } from './lib/half.js';

const MAX_PREVIEW_SIZE = 2048;
const NEUTRAL_ALBEDO = [145, 148, 144, 255];

// Throws if the shader fails to compile. `available` is false without WebGL.
export function createPreview(canvas) {
  const contextOptions = { alpha: true, antialias: false, premultipliedAlpha: false };
  const gl2 = canvas.getContext('webgl2', contextOptions);
  const gl = gl2 || canvas.getContext('webgl', contextOptions);
  const isWebGL2 = !!gl2;
  if (!gl) return { available: false, setNormals() {}, setAlbedo() {}, render() {} };

  function compile(type, src) {
    const sh = gl.createShader(type); gl.shaderSource(sh, src); gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
    return sh;
  }

  const sampleTexture = isWebGL2 ? 'texture' : 'texture2D';
  const fragmentOut = isWebGL2 ? 'fragColor' : 'gl_FragColor';
  const vs = isWebGL2
    ? `#version 300 es\nin vec2 p; out vec2 uv; void main(){uv=p*.5+.5;gl_Position=vec4(p,0.,1.);}`
    : `attribute vec2 p; varying vec2 uv; void main(){uv=p*.5+.5;gl_Position=vec4(p,0.,1.);}`;
  const fs = `${isWebGL2 ? '#version 300 es\n' : ''}precision highp float;
    ${isWebGL2 ? 'in' : 'varying'} vec2 uv;
    ${isWebGL2 ? 'out vec4 fragColor;' : ''}
    uniform sampler2D nTex,cTex;
    uniform float flipY,roughness,metalness,diffuseStrength,useAlbedo,normalIsFloat;
    uniform vec2 lightXY;
    const float PI=3.14159265359;
    float distributionGGX(vec3 n,vec3 h,float r){
      float a=r*r,a2=a*a,nh=max(dot(n,h),0.);
      float d=nh*nh*(a2-1.)+1.;
      return a2/max(PI*d*d,.00001);
    }
    float geometrySchlickGGX(float nv,float r){
      float k=(r+1.);k=k*k*.125;
      return nv/max(nv*(1.-k)+k,.00001);
    }
    vec3 fresnelSchlick(float hv,vec3 f0){return f0+(1.-f0)*pow(1.-hv,5.);}
    void main(){
      vec3 raw=${sampleTexture}(nTex,uv).rgb;
      vec3 decoded=mix(raw*2.-1.,raw,normalIsFloat);
      vec3 n=normalize(vec3(decoded.r,decoded.g*flipY,max(decoded.b,.001)));
      vec3 sampledAlbedo=${sampleTexture}(cTex,uv).rgb;
      vec3 srgbAlbedo=mix(vec3(.58),sampledAlbedo,useAlbedo);
      vec3 alb=pow(srgbAlbedo,vec3(2.2));
      vec3 l=normalize(vec3(lightXY,1.15));
      vec3 v=vec3(0.,0.,1.);
      vec3 h=normalize(l+v);
      float nl=max(dot(n,l),0.),nv=max(dot(n,v),.0001),hv=max(dot(h,v),0.);
      vec3 f0=mix(vec3(.04),alb,metalness);
      vec3 f=fresnelSchlick(hv,f0);
      float d=distributionGGX(n,h,roughness);
      float g=geometrySchlickGGX(nv,roughness)*geometrySchlickGGX(nl,roughness);
      vec3 specular=(d*g*f)/max(4.*nv*nl,.0001);
      vec3 kd=(1.-f)*(1.-metalness);
      vec3 diffuse=kd*alb*(diffuseStrength/PI);
      vec3 col=(diffuse+specular)*nl*3.2+alb*.035*(1.-metalness)*diffuseStrength;
      col=col/(col+vec3(1.));
      col=pow(max(col,0.),vec3(1./2.2));
      ${fragmentOut}=vec4(col,1.);
    }`;

  const program = gl.createProgram();
  gl.attachShader(program, compile(gl.VERTEX_SHADER, vs)); gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(program); gl.useProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1,1,-1,-1,1,-1,1,1,-1,1,1]), gl.STATIC_DRAW);
  const posLoc = gl.getAttribLocation(program, 'p'); gl.enableVertexAttribArray(posLoc); gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
  const loc = {};
  for (const name of ['flipY', 'lightXY', 'roughness', 'metalness', 'diffuseStrength', 'useAlbedo', 'normalIsFloat']) loc[name] = gl.getUniformLocation(program, name);

  function makeTexture(pixel) {
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(pixel)); return t;
  }
  function probeHalfFloatNormals() {
    if (!isWebGL2 || typeof gl.RGBA16F === 'undefined' || typeof gl.HALF_FLOAT === 'undefined') return false;
    const probe = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, probe);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    while (gl.getError() !== gl.NO_ERROR) {}
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 1, 1, 0, gl.RGBA, gl.HALF_FLOAT, new Uint16Array([0, 0, 0x3c00, 0x3c00]));
    const supported = gl.getError() === gl.NO_ERROR;
    gl.deleteTexture(probe);
    return supported;
  }

  let halfFloatNormalsAvailable = probeHalfFloatNormals(), normalTextureIsFloat = false;
  const texNormal = makeTexture([128, 128, 255, 255]), texColor = makeTexture(NEUTRAL_ALBEDO);
  const NORMAL_UNIT = 0, COLOR_UNIT = 1;
  gl.uniform1i(gl.getUniformLocation(program, 'nTex'), NORMAL_UNIT); gl.uniform1i(gl.getUniformLocation(program, 'cTex'), COLOR_UNIT);
  // makeTexture leaves its texture bound to whichever unit was active; put each on its own unit.
  gl.activeTexture(gl.TEXTURE0 + NORMAL_UNIT); gl.bindTexture(gl.TEXTURE_2D, texNormal);
  gl.activeTexture(gl.TEXTURE0 + COLOR_UNIT); gl.bindTexture(gl.TEXTURE_2D, texColor);
  let lastParams = { flipY: 1, lightX: .44, lightY: .44, roughness: .5, metalness: 0, diffuse: 1, useAlbedo: false };

  function previewSize(w, h) {
    const m = Math.min(MAX_PREVIEW_SIZE, gl.getParameter(gl.MAX_TEXTURE_SIZE)), scale = Math.min(1, m / Math.max(w, h));
    return [Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale))];
  }
  function uploadCanvas(tex, unit, source) {
    gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, tex); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  }
  function uploadFloatNormals(normalFloat, w, h, pw, ph) {
    if (!halfFloatNormalsAvailable || !normalFloat) return false;
    const packed = packHalfFloatNormals(normalFloat, w, h, pw, ph);
    gl.activeTexture(gl.TEXTURE0 + NORMAL_UNIT); gl.bindTexture(gl.TEXTURE_2D, texNormal); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    while (gl.getError() !== gl.NO_ERROR) {}
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, pw, ph, 0, gl.RGBA, gl.HALF_FLOAT, packed);
    const uploaded = gl.getError() === gl.NO_ERROR;
    if (!uploaded) halfFloatNormalsAvailable = false;
    return uploaded;
  }

  // normalFloat: xyz per pixel at w x h. fallbackCanvas: the 8-bit normal map,
  // used when half-float textures are unavailable.
  function setNormals(normalFloat, w, h, fallbackCanvas) {
    const [pw, ph] = previewSize(w, h);
    normalTextureIsFloat = uploadFloatNormals(normalFloat, w, h, pw, ph);
    if (!normalTextureIsFloat) {
      const n = document.createElement('canvas'); n.width = pw; n.height = ph;
      n.getContext('2d').drawImage(fallbackCanvas, 0, 0, pw, ph);
      uploadCanvas(texNormal, NORMAL_UNIT, n);
    }
  }
  // image: the texture to light, or null for neutral grey.
  function setAlbedo(image) {
    if (!image) {
      gl.activeTexture(gl.TEXTURE0 + COLOR_UNIT); gl.bindTexture(gl.TEXTURE_2D, texColor);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(NEUTRAL_ALBEDO));
      return;
    }
    const w = image.width || image.naturalWidth, h = image.height || image.naturalHeight, [pw, ph] = previewSize(w, h);
    const c = document.createElement('canvas'); c.width = pw; c.height = ph; c.getContext('2d').drawImage(image, 0, 0, pw, ph);
    uploadCanvas(texColor, COLOR_UNIT, c);
  }
  // params: { flipY, lightX, lightY, roughness, metalness, diffuse, useAlbedo }.
  // Omit to redraw with the previous ones (e.g. after a resize).
  function render(params) {
    if (params) lastParams = params;
    const p = lastParams;
    const dpr = Math.min(devicePixelRatio || 1, 2), rect = canvas.getBoundingClientRect(), w = Math.max(1, Math.round(rect.width * dpr)), h = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    gl.viewport(0, 0, w, h); gl.useProgram(program);
    gl.uniform1f(loc.flipY, p.flipY); gl.uniform2f(loc.lightXY, p.lightX, p.lightY);
    gl.uniform1f(loc.roughness, p.roughness); gl.uniform1f(loc.metalness, p.metalness);
    gl.uniform1f(loc.diffuseStrength, p.diffuse); gl.uniform1f(loc.useAlbedo, p.useAlbedo ? 1 : 0);
    gl.uniform1f(loc.normalIsFloat, normalTextureIsFloat ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  return { available: true, setNormals, setAlbedo, render };
}
