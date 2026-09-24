// The cage editor: the low mesh, the cage's edges and one point per weld
// group (lib/cage.js), in WebGL2. Tap a point to select it (shift adds),
// drag a point to push or pull its selection along the normals, or in slide
// mode to move it across them; drag elsewhere to orbit. Points are coloured
// by the last validation: --ok, --error (inside the high mesh or behind the
// low), --highlight (leaning), --muted before any; the selection in --ink.
import { createOrbit, program, bounds } from '../shared/orbit.js';
import { tokenRGB } from '../shared/ui.js';

const MESH_VS = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNrm;
uniform mat4 uMVP;
out vec3 vN; out vec3 vPos;
void main() { vN = aNrm; vPos = aPos; gl_Position = uMVP * vec4(aPos, 1.0); }`;
const MESH_FS = `#version 300 es
precision highp float;
in vec3 vN; in vec3 vPos;
uniform vec3 uColour, uLight;
out vec4 fragColor;
void main() {
  vec3 n = normalize(vN);
  if (dot(cross(dFdx(vPos), dFdy(vPos)), n) < 0.) n = -n;
  fragColor = vec4(uColour * (.35 + .65 * max(dot(n, normalize(uLight)), 0.)), 1.);
}`;
const LINE_VS = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aCol;
uniform mat4 uMVP;
uniform float uPx;
out vec3 vC;
void main() { vC = aCol; gl_Position = uMVP * vec4(aPos, 1.0); gl_PointSize = uPx; }`;
const LINE_FS = `#version 300 es
precision highp float;
in vec3 vC;
uniform float uAlpha, uRound;
out vec4 fragColor;
void main() {
  if (uRound > 0.) { vec2 d = gl_PointCoord - .5; if (dot(d, d) > .25) discard; }
  fragColor = vec4(vC, uAlpha);
}`;

const PICK_PX = 22;

export function createCageEditor(canvas) {
  const gl = canvas.getContext('webgl2', { antialias: true, alpha: false });
  if (!gl) return { available: false, setMesh() {}, setModel() {}, setStatus() {}, refresh() {} };
  const meshProg = program(gl, MESH_VS, MESH_FS), lineProg = program(gl, LINE_VS, LINE_FS);
  const col = (name) => tokenRGB(name).map(c => c / 255);
  const C = {
    back: col('--well'), mesh: col('--muted'), wire: col('--accent'),
    none: col('--muted'), ok: col('--ok'), bad: col('--error'), lean: col('--highlight'), sel: col('--ink'),
  };
  let requested = 0;
  const orbit = createOrbit(canvas, () => request());
  const meshVao = gl.createVertexArray(), meshPos = gl.createBuffer(), meshNrm = gl.createBuffer(), meshIdx = gl.createBuffer();
  const wireVao = gl.createVertexArray(), pointVao = gl.createVertexArray();
  const cagePos = gl.createBuffer(), wireCol = gl.createBuffer(), edgeIdx = gl.createBuffer();
  const pointPos = gl.createBuffer(), pointCol = gl.createBuffer();
  let meshCount = 0, edgeCount = 0, low = null, model = null, status = null;
  let mode = 'push', grabbed = -1, snapshotTaken = false, toggleOff = false;
  const api = { available: true, orbit, onEdit: null, onSelect: null };

  // low: { positions, normals, indices }.
  api.setMesh = function (m, { zUp = false } = {}) {
    low = m;
    gl.bindVertexArray(meshVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, meshPos); gl.bufferData(gl.ARRAY_BUFFER, m.positions, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, meshNrm); gl.bufferData(gl.ARRAY_BUFFER, m.normals, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, meshIdx); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, m.indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    meshCount = m.indices.length;
    // Every triangle edge once per triangle: the cage's wireframe.
    const idx = m.indices, edges = new Uint32Array(idx.length * 2);
    for (let f = 0; f < idx.length; f += 3) {
      edges.set([idx[f], idx[f + 1], idx[f + 1], idx[f + 2], idx[f + 2], idx[f]], f * 2);
    }
    gl.bindVertexArray(wireVao);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, edgeIdx); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, edges, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    edgeCount = edges.length;
    model = null; status = null;
    orbit.cam.zUp = zUp;
    orbit.frame(bounds(m.positions));
    request();
  };

  // The lib/cage.js model to show and edit, or null.
  api.setModel = function (m) { model = m; status = null; upload(); };
  // Per-vertex CAGE_STATUS bytes from a validation, or null (unvalidated).
  api.setStatus = function (s) { status = s && model ? model.groupStatus(s) : null; upload(); };
  api.setMode = function (m) { mode = m; };
  api.refresh = function () { upload(); };

  function upload() {
    if (!model) { request(); return; }
    const n = model.positions.length / 3, colours = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) colours.set(C.wire, i * 3);
    gl.bindVertexArray(wireVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, cagePos); gl.bufferData(gl.ARRAY_BUFFER, model.positions, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, wireCol); gl.bufferData(gl.ARRAY_BUFFER, colours, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    // One point per group, at its representative.
    const reps = model.reps, pts = new Float32Array(reps.length * 3), pc = new Float32Array(reps.length * 3);
    reps.forEach((r, k) => {
      pts.set(model.positions.subarray(r * 3, r * 3 + 3), k * 3);
      let c = C.none;
      if (status) { const s = status.get(r); c = s === 0 ? C.ok : s === 2 ? C.lean : C.bad; }
      if (model.selection.has(r)) c = C.sel;
      pc.set(c, k * 3);
    });
    gl.bindVertexArray(pointVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, pointPos); gl.bufferData(gl.ARRAY_BUFFER, pts, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, pointCol); gl.bufferData(gl.ARRAY_BUFFER, pc, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    request();
  }

  function render() {
    requested = 0;
    orbit.fit();
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(C.back[0], C.back[1], C.back[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (!low) return;
    const m = orbit.matrices(canvas.width, canvas.height);
    gl.enable(gl.DEPTH_TEST);
    gl.useProgram(meshProg.p);
    gl.uniformMatrix4fv(meshProg.loc.uMVP, false, m.mvp);
    gl.uniform3fv(meshProg.loc.uColour, C.mesh);
    gl.uniform3fv(meshProg.loc.uLight, [0, 1, 2].map(i => m.right[i] * 0.4 + m.up[i] * 0.6 + m.back[i]));
    gl.bindVertexArray(meshVao);
    gl.drawElements(gl.TRIANGLES, meshCount, gl.UNSIGNED_INT, 0);
    if (model) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(lineProg.p);
      gl.uniformMatrix4fv(lineProg.loc.uMVP, false, m.mvp);
      gl.uniform1f(lineProg.loc.uRound, 0);
      gl.uniform1f(lineProg.loc.uAlpha, 0.5);
      gl.bindVertexArray(wireVao);
      gl.drawElements(gl.LINES, edgeCount, gl.UNSIGNED_INT, 0);
      gl.disable(gl.BLEND);
      gl.uniform1f(lineProg.loc.uRound, 1);
      gl.uniform1f(lineProg.loc.uAlpha, 1);
      gl.uniform1f(lineProg.loc.uPx, 9 * Math.min(devicePixelRatio || 1, 2));
      gl.bindVertexArray(pointVao);
      gl.drawArrays(gl.POINTS, 0, model.reps.length);
    }
    gl.bindVertexArray(null);
  }
  function request() { if (!requested) requested = requestAnimationFrame(render); }

  // The group under a CSS position: among the points within PICK_PX, those
  // within 6 px of the nearest, the front-most.
  function pick(p) {
    if (!model) return -1;
    const m = orbit.matrices(canvas.width, canvas.height).mvp, w = canvas.clientWidth, h = canvas.clientHeight;
    const hits = [];
    for (const r of model.reps) {
      const x = model.positions[r * 3], y = model.positions[r * 3 + 1], z = model.positions[r * 3 + 2];
      const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
      if (cw <= 0) continue;
      const sx = ((m[0] * x + m[4] * y + m[8] * z + m[12]) / cw * 0.5 + 0.5) * w;
      const sy = (0.5 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / cw * 0.5) * h;
      const d = Math.hypot(sx - p[0], sy - p[1]);
      if (d <= PICK_PX) hits.push({ r, d, depth: cw });
    }
    if (!hits.length) return -1;
    const best = Math.min(...hits.map(q => q.d));
    return hits.filter(q => q.d <= best + 6).sort((a, b) => a.depth - b.depth)[0].r;
  }

  orbit.hooks.grab = (p, e) => {
    const r = pick(p);
    if (r < 0) return false;
    grabbed = r; snapshotTaken = false;
    toggleOff = e.shiftKey && model.selection.has(r); // a shift-tap on a selected point drops it
    if (!model.selection.has(r)) {
      if (!e.shiftKey) model.selection.clear();
      model.selection.add(r);
      upload();
      if (api.onSelect) api.onSelect();
    }
    return true;
  };
  orbit.hooks.drag = (dx, dy, moved) => {
    if (moved < 4 || grabbed < 0) return;
    if (!snapshotTaken) { model.snapshot(); snapshotTaken = true; }
    const k = orbit.worldPerPixel();
    if (mode === 'push') model.push(-dy * k);
    else {
      const mm = orbit.matrices(canvas.width, canvas.height);
      model.slide([0, 1, 2].map(i => (mm.right[i] * dx - mm.up[i] * dy) * k));
    }
    upload();
    if (api.onEdit) api.onEdit(false);
  };
  orbit.hooks.release = () => {
    if (snapshotTaken) { if (api.onEdit) api.onEdit(true); }
    else if (toggleOff) {
      model.selection.delete(grabbed);
      upload();
      if (api.onSelect) api.onSelect();
    }
    grabbed = -1; snapshotTaken = false; toggleOff = false;
  };
  orbit.hooks.tap = (p, e) => {
    if (!model) return;
    if (!e.shiftKey) model.selection.clear();
    upload();
    if (api.onSelect) api.onSelect();
  };

  api.render = request;
  api.setZUp = (z) => { orbit.setZUp(z); orbit.frame(); request(); };
  return api;
}
