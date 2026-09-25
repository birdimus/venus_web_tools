// The mesh preview the Texture Baker and the Mesh Importer share: a mesh in
// WebGL2, lit with /normals/' GGX and, for the baker, the baked maps on it,
// or shown through one of the inspect views (normals, tangents, UV checker,
// vertex colour, bone weights), with a wireframe and back-face culling on
// request. A tangent-space normal decodes exactly as the bake encoded it
// (venus_common.hlsl `tangentToWorld`): N and T interpolated per corner and
// left unnormalised, B = sign · cross(N, T), the sign the interpolated w's.
// The geometry is drawn unindexed, because the baker's MikkTSpace frames are
// per corner (a .mesh file's are per vertex; both are accepted). Maps upload
// as baked, row 0 first, and are sampled at (u, 1 − v) for the baker (row 0
// is v = 1) or at (u, v) for a .mesh (venus stores v down). `setMarker` puts
// a dot on a point of the mesh (the importer's vertex inspector), on top;
// `setPose` skins it with the engine's dual quaternions (the Animation
// Importer).
import { createOrbit, program, bounds } from './orbit.js';
import { tokenRGB } from './ui.js';

// venus_animation's MAX_BONE_CURVES: a clip poses up to this many bones.
export const MAX_BONES = 128;

// With a pose set, the vertex is skinned as venus's skin_transform.vert.hlsl
// skins it: the four bones' dual quaternions blended by weight with the sign
// of each corrected against the first's, normalised by the real part,
// applied to the position (TransformPositionDQ) and, by the real part alone,
// to the normal and the tangent. The pose is the engine's own per-bone
// dual quaternions (world × inverse bind), one UBO of 128 bones.
const VS = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNrm;
layout(location=2) in vec4 aTan;
layout(location=3) in vec2 aUV;
layout(location=4) in vec4 aCol;
layout(location=5) in vec4 aBone;
layout(location=6) in vec4 aWeight;
uniform mat4 uMVP;
uniform float uPointSize;
uniform int uSkinned;
layout(std140) uniform Bones { vec4 uDQ[${2 * MAX_BONES}]; };
out vec3 vPos; out vec3 vN; out vec4 vT; out vec2 vUV; out vec4 vCol; out vec4 vBone; out vec4 vWeight;
vec3 rotateQ(vec4 q, vec3 v) { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
vec3 transformDQ(vec3 p, vec4 r, vec4 d) { return rotateQ(r, p) + 2.0 * (r.w * d.xyz - d.w * r.xyz + cross(r.xyz, d.xyz)); }
void main() {
  vec3 p = aPos, n = aNrm, t = aTan.xyz;
  if (uSkinned == 1) {
    ivec4 b = ivec4(aBone + 0.5) * 2;
    vec4 r0 = uDQ[b.x], r1 = uDQ[b.y], r2 = uDQ[b.z], r3 = uDQ[b.w];
    // A zero dot keeps the bone (sign(0) would drop it), as the engine's sign() does not.
    float w0 = aWeight.x, w1 = aWeight.y * sign(dot(r0, r1) + 1e-20), w2 = aWeight.z * sign(dot(r0, r2) + 1e-20), w3 = aWeight.w * sign(dot(r0, r3) + 1e-20);
    vec4 real = r0 * w0 + r1 * w1 + r2 * w2 + r3 * w3;
    vec4 dual = uDQ[b.x + 1] * w0 + uDQ[b.y + 1] * w1 + uDQ[b.z + 1] * w2 + uDQ[b.w + 1] * w3;
    float len = max(length(real), 1e-6);
    real /= len; dual /= len;
    p = transformDQ(aPos, real, dual); n = rotateQ(real, aNrm); t = rotateQ(real, aTan.xyz);
  }
  vPos = p; vN = n; vT = vec4(t, aTan.w); vUV = aUV; vCol = aCol; vBone = aBone; vWeight = aWeight;
  gl_Position = uMVP * vec4(p, 1.0);
  gl_PointSize = uPointSize;
}`;

// uMode: 0 lit, 1 normals, 2 tangents, 3 uv, 4 colour, 5 weights.
// uWire: 0 the fill, 1 the wireframe's lines, 2 the marker (a point sprite).
const FS = `#version 300 es
precision highp float;
in vec3 vPos; in vec3 vN; in vec4 vT; in vec2 vUV; in vec4 vCol; in vec4 vBone; in vec4 vWeight;
uniform sampler2D uNormal, uAO, uView;
uniform int uHasNormal, uHasAO, uObjectSpace, uDirectX, uTexture, uViewGrey, uVDown, uMode, uWire, uCull, uHasColor, uHasWeights;
uniform vec3 uEye, uLight, uBase, uWireColor, uAccent, uRim;
uniform float uRoughness;
out vec4 fragColor;
const float PI = 3.14159265359;
float distributionGGX(vec3 n, vec3 h, float r) {
  float a = r * r, a2 = a * a, nh = max(dot(n, h), 0.);
  float d = nh * nh * (a2 - 1.) + 1.;
  return a2 / max(PI * d * d, .00001);
}
float geometrySchlickGGX(float nv, float r) { float k = (r + 1.); k = k * k * .125; return nv / max(nv * (1. - k) + k, .00001); }
vec3 fresnelSchlick(float hv, vec3 f0) { return f0 + (1. - f0) * pow(1. - hv, 5.); }
vec3 hsv(float h, float s, float v) {
  vec3 k = vec3(1., 2. / 3., 1. / 3.);
  vec3 p = abs(fract(vec3(h) + k) * 6. - 3.);
  return v * mix(vec3(1.), clamp(p - 1., 0., 1.), s);
}
void main() {
  vec2 st = uVDown == 1 ? vUV : vec2(vUV.x, 1. - vUV.y);
  if (uWire == 1) { fragColor = vec4(uWireColor, 1.); return; }
  if (uWire == 2) {
    float r = length(gl_PointCoord - .5);
    if (r > .5) discard;
    fragColor = vec4(r > .34 ? uRim : uAccent, 1.);
    return;
  }
  if (uMode == 1) { fragColor = vec4(normalize(vN) * .5 + .5, 1.); return; }
  if (uMode == 2) { fragColor = vec4((normalize(vT.xyz) * .5 + .5) * (vT.w < 0. ? .55 : 1.), 1.); return; }
  if (uMode == 3) {
    vec2 cell = floor(st * 8.);
    float c = mod(cell.x + cell.y, 2.) < 1. ? .28 : .62;
    bool out_ = st.x < 0. || st.x > 1. || st.y < 0. || st.y > 1.;
    fragColor = vec4(out_ ? mix(vec3(c), uAccent, .55) : vec3(c), 1.);
    return;
  }
  if (uMode == 4) { fragColor = vec4(uHasColor == 1 ? vCol.rgb : vec3(.5), 1.); return; }
  if (uMode == 5) {
    float sum = clamp(vWeight.x + vWeight.y + vWeight.z + vWeight.w, 0., 1.);
    if (uHasWeights == 0 || sum <= 0.) { fragColor = vec4(vec3(.16), 1.); return; }
    float w = vWeight.x, b = vBone.x;
    if (vWeight.y > w) { w = vWeight.y; b = vBone.y; }
    if (vWeight.z > w) { w = vWeight.z; b = vBone.z; }
    if (vWeight.w > w) { w = vWeight.w; b = vBone.w; }
    fragColor = vec4(hsv(fract(floor(b + .5) * .618034), .75, 1.) * sum, 1.);
    return;
  }
  if (uTexture == 1) {
    vec3 c = texture(uView, st).rgb;
    fragColor = vec4(uViewGrey == 1 ? c.rrr : c, 1.);
    return;
  }
  vec3 n = normalize(vN);
  if (uHasNormal == 1) {
    vec3 e = texture(uNormal, st).rgb * 2. - 1.;
    if (uObjectSpace == 1) n = normalize(e);
    else {
      if (uDirectX == 1) e.y = -e.y;
      vec3 B = (vT.w >= 0. ? 1. : -1.) * cross(vN, vT.xyz);
      n = normalize(e.x * vT.xyz + e.y * B + e.z * vN);
    }
  }
  // The side of the surface in view, whatever the winding: the screen-space
  // geometric normal faces the eye; an open mesh seen from behind is lit from
  // behind. With culling on the back is gone, so the true front is lit as is.
  if (uCull == 0 && dot(cross(dFdx(vPos), dFdy(vPos)), vN) < 0.) n = -n;
  vec3 v = normalize(uEye - vPos);
  float ao = uHasAO == 1 ? texture(uAO, st).r : 1.;
  vec3 alb = pow(uBase, vec3(2.2));
  vec3 l = normalize(uLight), h = normalize(l + v);
  float nl = max(dot(n, l), 0.), nv = max(dot(n, v), .0001), hv = max(dot(h, v), 0.);
  vec3 f = fresnelSchlick(hv, vec3(.04));
  float d = distributionGGX(n, h, uRoughness);
  float g = geometrySchlickGGX(nv, uRoughness) * geometrySchlickGGX(nl, uRoughness);
  vec3 spec = (d * g * f) / max(4. * nv * nl, .0001);
  vec3 col = ((1. - f) * alb / PI + spec) * nl * 3.2 + alb * (.08 + .12 * max(dot(n, v), 0.));
  col *= ao;
  col = col / (col + vec3(1.));
  fragColor = vec4(pow(max(col, 0.), vec3(1. / 2.2)), 1.);
}`;

const NEUTRAL = [0.62, 0.62, 0.62];
export const VIEW_MODES = ['lit', 'normals', 'tangents', 'uv', 'colour', 'weights'];
// Floats per corner: pos3 nrm3 tan4 uv2 col4 bone4 weight4.
const STRIDE = 24;

// `available` is false without WebGL2.
export function createMeshPreview(canvas) {
  const gl = canvas.getContext('webgl2', { antialias: true, alpha: false });
  if (!gl) return { available: false, setMesh() {}, setMaps() {}, setView() {}, setMarker() {}, setPose() {}, render() {}, setZUp() {}, clear() {} };
  const prog = program(gl, VS, FS);
  // The pose: one uniform block of MAX_BONES dual quaternions, bound once.
  const bones = gl.createBuffer();
  gl.bindBuffer(gl.UNIFORM_BUFFER, bones);
  gl.bufferData(gl.UNIFORM_BUFFER, MAX_BONES * 32, gl.DYNAMIC_DRAW);
  gl.uniformBlockBinding(prog.p, gl.getUniformBlockIndex(prog.p, 'Bones'), 0);
  gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, bones);
  let skinned = false;
  const back = tokenRGB('--well').map(c => c / 255);
  const wireColor = tokenRGB('--accent').map(c => c / 255);
  let requested = 0, count = 0, meshReady = false, vDown = false, hasColor = false, hasWeights = false;
  const orbit = createOrbit(canvas, () => request());
  const vao = gl.createVertexArray(), vbo = gl.createBuffer(), ebo = gl.createBuffer();
  // The marker: one position through the same program, its other attributes constant.
  const markerVao = gl.createVertexArray(), markerVbo = gl.createBuffer();
  let marker = null;
  gl.bindVertexArray(markerVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, markerVbo);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);
  const texNormal = gl.createTexture(), texAO = gl.createTexture(), texView = gl.createTexture();
  for (const t of [texNormal, texAO, texView]) blank(t);
  let maps = { normal: null, ao: null, view: null, objectSpace: false, directx: false };
  let params = { roughness: 0.45, light: 40, texture: false };
  let view = { mode: 'lit', wireframe: false, cull: false };

  function blank(t) {
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([128, 128, 255, 255]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  }
  // One baked map (8-bit, row 0 first) into a texture.
  function upload(t, w, h, channels, bytes) {
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    const [internal, format] = channels === 1 ? [gl.R8, gl.RED] : [gl.RGB8, gl.RGB];
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, gl.UNSIGNED_BYTE, bytes);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  // The mesh: positions, normals, uvs, indices, four floats of tangent frame
  // per corner (the baker) or per vertex (a .mesh), and optionally colors,
  // boneIndices and boneWeights, four per vertex. `vDown`: the UVs run v down
  // the image, as venus stores them.
  function setMesh(m, { zUp = false, vDown: down = false } = {}) {
    const tris = m.indices.length / 3, vertices = m.positions.length / 3, corners = tris * 3;
    const perCorner = m.tangents.length === corners * 4;
    hasColor = !!m.colors; hasWeights = !!(m.boneIndices && m.boneWeights);
    const data = new Float32Array(corners * STRIDE);
    for (let c = 0; c < corners; c++) {
      const v = m.indices[c], o = c * STRIDE, t = perCorner ? c * 4 : v * 4;
      data[o] = m.positions[v * 3]; data[o + 1] = m.positions[v * 3 + 1]; data[o + 2] = m.positions[v * 3 + 2];
      data[o + 3] = m.normals[v * 3]; data[o + 4] = m.normals[v * 3 + 1]; data[o + 5] = m.normals[v * 3 + 2];
      data[o + 6] = m.tangents[t]; data[o + 7] = m.tangents[t + 1]; data[o + 8] = m.tangents[t + 2]; data[o + 9] = m.tangents[t + 3];
      data[o + 10] = m.uvs[v * 2]; data[o + 11] = m.uvs[v * 2 + 1];
      if (hasColor) for (let k = 0; k < 4; k++) data[o + 12 + k] = m.colors[v * 4 + k];
      if (hasWeights) for (let k = 0; k < 4; k++) { data[o + 16 + k] = m.boneIndices[v * 4 + k]; data[o + 20 + k] = m.boneWeights[v * 4 + k]; }
    }
    // Three edges per triangle, for the wireframe over the same corners.
    const edges = new Uint32Array(tris * 6);
    for (let i = 0; i < tris; i++) {
      const c = i * 3, o = i * 6;
      edges[o] = c; edges[o + 1] = c + 1; edges[o + 2] = c + 1; edges[o + 3] = c + 2; edges[o + 4] = c + 2; edges[o + 5] = c;
    }
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    const attr = (loc, n, off) => { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, n, gl.FLOAT, false, STRIDE * 4, off * 4); };
    attr(0, 3, 0); attr(1, 3, 3); attr(2, 4, 6); attr(3, 2, 10); attr(4, 4, 12); attr(5, 4, 16); attr(6, 4, 20);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, edges, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    count = corners;
    vDown = down;
    marker = null;
    skinned = false;
    meshReady = true;
    orbit.cam.zUp = zUp;
    orbit.frame(bounds(m.positions));
    setMaps(null);
  }

  // Each { w, h, channels, u8 } or null: `normal` lights the mesh, `ao`
  // darkens it, `view` is what texture mode shows unlit.
  function setMaps(next) {
    maps = { normal: null, ao: null, view: null, objectSpace: false, directx: false, ...next };
    for (const [t, m] of [[texNormal, maps.normal], [texAO, maps.ao], [texView, maps.view]]) if (m) upload(t, m.w, m.h, m.channels, m.u8);
    request();
  }

  // The pose to skin with: Float32Array(8 × bones) of dual quaternions (real
  // xyzw, dual xyzw per bone, as venus's vertex shader reads them), or null
  // for the rest pose. Bones beyond the mesh's are ignored; more than
  // MAX_BONES is refused.
  function setPose(dq) {
    if (dq) {
      if (dq.length > MAX_BONES * 8) throw new Error(`mesh-preview: ${dq.length / 8} bones; the preview skins up to ${MAX_BONES}`);
      gl.bindBuffer(gl.UNIFORM_BUFFER, bones);
      gl.bufferSubData(gl.UNIFORM_BUFFER, 0, dq);
    }
    skinned = !!dq;
    request();
  }

  // A point of the mesh to mark, or null. It moves with the camera, not the mesh.
  function setMarker(position) {
    marker = position ? Float32Array.from(position) : null;
    if (marker) { gl.bindBuffer(gl.ARRAY_BUFFER, markerVbo); gl.bufferData(gl.ARRAY_BUFFER, marker, gl.DYNAMIC_DRAW); }
    request();
  }

  // { mode: VIEW_MODES, wireframe, cull }; cull keeps venus's CCW front faces.
  function setView(next) {
    view = { ...view, ...next };
    if (!VIEW_MODES.includes(view.mode)) throw new Error(`mesh-preview: no view called ${view.mode}`);
    request();
  }

  function render() {
    requested = 0;
    orbit.fit();
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(back[0], back[1], back[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (!meshReady) return;
    const m = orbit.matrices(canvas.width, canvas.height);
    // The light: `params.light` degrees round the view axis, 50° off it.
    const a = params.light * Math.PI / 180, s = Math.sin(50 * Math.PI / 180), c = Math.cos(50 * Math.PI / 180);
    const L = [0, 1, 2].map(i => m.right[i] * Math.cos(a) * s + m.up[i] * Math.sin(a) * s + m.back[i] * c);
    gl.enable(gl.DEPTH_TEST);
    if (view.cull) { gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK); gl.frontFace(gl.CCW); } else gl.disable(gl.CULL_FACE);
    gl.useProgram(prog.p);
    const u = prog.loc;
    gl.uniformMatrix4fv(u.uMVP, false, m.mvp);
    gl.uniform3fv(u.uEye, m.eye);
    gl.uniform3fv(u.uLight, L);
    gl.uniform3fv(u.uBase, NEUTRAL);
    gl.uniform3fv(u.uWireColor, wireColor);
    gl.uniform3fv(u.uAccent, wireColor);
    gl.uniform3fv(u.uRim, back);
    gl.uniform1f(u.uRoughness, params.roughness);
    gl.uniform1i(u.uHasNormal, maps.normal ? 1 : 0);
    gl.uniform1i(u.uHasAO, maps.ao ? 1 : 0);
    gl.uniform1i(u.uObjectSpace, maps.objectSpace ? 1 : 0);
    gl.uniform1i(u.uDirectX, maps.directx ? 1 : 0);
    gl.uniform1i(u.uTexture, params.texture && maps.view ? 1 : 0);
    gl.uniform1i(u.uViewGrey, maps.view && maps.view.channels === 1 ? 1 : 0);
    gl.uniform1i(u.uVDown, vDown ? 1 : 0);
    gl.uniform1i(u.uMode, VIEW_MODES.indexOf(view.mode));
    gl.uniform1i(u.uCull, view.cull ? 1 : 0);
    gl.uniform1i(u.uHasColor, hasColor ? 1 : 0);
    gl.uniform1i(u.uHasWeights, hasWeights ? 1 : 0);
    gl.uniform1i(u.uSkinned, skinned && hasWeights ? 1 : 0);
    gl.uniform1i(u.uWire, 0);
    [texNormal, texAO, texView].forEach((t, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t); });
    gl.uniform1i(u.uNormal, 0); gl.uniform1i(u.uAO, 1); gl.uniform1i(u.uView, 2);
    gl.bindVertexArray(vao);
    // The fill sits a little behind the lines, so they read on top of it.
    if (view.wireframe) { gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1, 1); }
    gl.drawArrays(gl.TRIANGLES, 0, count);
    if (view.wireframe) {
      gl.disable(gl.POLYGON_OFFSET_FILL);
      gl.uniform1i(u.uWire, 1);
      gl.drawElements(gl.LINES, count * 2, gl.UNSIGNED_INT, 0);
    }
    if (marker) {
      gl.disable(gl.DEPTH_TEST);
      gl.uniform1i(u.uWire, 2);
      gl.uniform1i(u.uSkinned, 0);
      gl.uniform1f(u.uPointSize, 13 * Math.min(devicePixelRatio || 1, 2));
      gl.bindVertexArray(markerVao);
      gl.drawArrays(gl.POINTS, 0, 1);
    }
    gl.bindVertexArray(null);
  }
  function request() { if (!requested) requested = requestAnimationFrame(render); }

  return {
    available: true, orbit, setMesh, setMaps, setView, setMarker, setPose,
    // { roughness, light (degrees), texture (show the view map unlit) }
    render(next) { if (next) params = { ...params, ...next }; request(); },
    setZUp(z) { orbit.setZUp(z); orbit.frame(); request(); },
    clear() { meshReady = false; marker = null; request(); },
  };
}
