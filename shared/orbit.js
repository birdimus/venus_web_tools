// The orbit camera the preview and the cage editor share: yaw and pitch about
// a target, a distance, and an up axis (Y for most OBJ and glTF files, Z for
// the heightfield test pair and many DCC exports). Drag orbits, right- or
// shift-drag pans, the wheel or a pinch zooms, a double-click frames the mesh.

const FOV = 35 * Math.PI / 180;

function mul(a, b) {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  }
  return o;
}
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// Bounds of three floats per vertex: centre and radius.
export function bounds(positions) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let k = 0; k < 3; k++) { const v = positions[i + k]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; }
  }
  if (!(lo[0] <= hi[0])) return { centre: [0, 0, 0], radius: 1 };
  return { centre: [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2], radius: Math.max(1e-6, Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2) };
}

export function createOrbit(canvas, onChange) {
  const cam = { yaw: 0.65, pitch: 0.4, dist: 3, target: [0, 0, 0], radius: 1, zUp: false };
  let home = { centre: [0, 0, 0], radius: 1 };

  // A Y-up offset to world: Z-up turns it +90° about X.
  const world = (v) => (cam.zUp ? [v[0], -v[2], v[1]] : v);
  const upAxis = () => (cam.zUp ? [0, 0, 1] : [0, 1, 0]);

  function frame(b = home) {
    home = b;
    cam.target = b.centre.slice();
    cam.radius = b.radius;
    cam.dist = b.radius / Math.sin(FOV / 2) * 1.08;
    cam.yaw = 0.65; cam.pitch = 0.4;
  }

  // View and projection for a viewport of w × h device pixels.
  function matrices(w, h) {
    const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch), cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
    const off = world([cp * sy * cam.dist, sp * cam.dist, cp * cy * cam.dist]);
    const eye = [cam.target[0] + off[0], cam.target[1] + off[1], cam.target[2] + off[2]];
    const back = unit(sub(eye, cam.target));
    const right = unit(cross(upAxis(), back));
    const up = cross(back, right);
    const view = new Float32Array([
      right[0], up[0], back[0], 0, right[1], up[1], back[1], 0, right[2], up[2], back[2], 0,
      -dot(right, eye), -dot(up, eye), -dot(back, eye), 1,
    ]);
    const near = Math.max(cam.dist - cam.radius * 2, cam.dist * 0.01), far = cam.dist + cam.radius * 2;
    const f = 1 / Math.tan(FOV / 2), aspect = w / Math.max(1, h);
    const proj = new Float32Array(16);
    proj[0] = f / aspect; proj[5] = f; proj[10] = (far + near) / (near - far); proj[11] = -1; proj[14] = 2 * far * near / (near - far);
    return { view, proj, mvp: mul(proj, view), eye, right, up, back };
  }

  // World units per CSS pixel at the target's depth.
  const worldPerPixel = () => 2 * cam.dist * Math.tan(FOV / 2) / Math.max(1, canvas.clientHeight);

  // The world ray from the eye through CSS pixel (x, y) of the canvas.
  function ray(x, y) {
    const m = matrices(canvas.width, canvas.height);
    const nx = 2 * x / Math.max(1, canvas.clientWidth) - 1, ny = 1 - 2 * y / Math.max(1, canvas.clientHeight);
    const t = Math.tan(FOV / 2), aspect = canvas.width / Math.max(1, canvas.height);
    const dir = unit([0, 1, 2].map(i => m.right[i] * nx * t * aspect + m.up[i] * ny * t - m.back[i]));
    return { origin: m.eye, dir };
  }

  // Pointer handling. `grab(e)` (optional) may claim a pointerdown for
  // editing; it gets the CSS position and returns true to take the drag.
  const pointers = new Map();
  let pinch = 0, lastTap = 0;
  const hooks = { grab: null, drag: null, release: null, tap: null };
  const css = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };

  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    if (canvas.tabIndex >= 0) canvas.focus({ preventScroll: true }); // preventDefault below stops the usual focus
    const p = css(e);
    const pt = { x: p[0], y: p[1], moved: 0, pan: e.button === 2 || e.shiftKey && !hooks.grab, edit: false };
    pointers.set(e.pointerId, pt);
    if (pointers.size === 1 && hooks.grab && e.button === 0 && hooks.grab(p, e)) pt.edit = true;
    if (pointers.size === 2) {
      const [a, b] = Array.from(pointers.values());
      pinch = Math.hypot(a.x - b.x, a.y - b.y);
      for (const q of pointers.values()) q.edit = false;
    }
    e.preventDefault();
  });
  canvas.addEventListener('pointermove', (e) => {
    const pt = pointers.get(e.pointerId);
    if (!pt) return;
    const p = css(e), dx = p[0] - pt.x, dy = p[1] - pt.y;
    pt.x = p[0]; pt.y = p[1]; pt.moved += Math.abs(dx) + Math.abs(dy);
    if (pointers.size === 2) {
      const [a, b] = Array.from(pointers.values());
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch > 0 && d > 0) cam.dist = Math.min(cam.radius * 60, Math.max(cam.radius * 0.05, cam.dist * pinch / d));
      pinch = d;
      onChange();
      return;
    }
    if (pt.edit) { if (hooks.drag) hooks.drag(dx, dy, pt.moved); return; }
    if (pt.pan || e.buttons === 2 || (e.shiftKey && !hooks.grab)) {
      const k = worldPerPixel(), m = matrices(canvas.width, canvas.height);
      for (let i = 0; i < 3; i++) cam.target[i] += (-m.right[i] * dx + m.up[i] * dy) * k;
    } else {
      cam.yaw -= dx * 0.008;
      cam.pitch = Math.max(-1.5, Math.min(1.5, cam.pitch + dy * 0.008));
    }
    onChange();
  });
  const up = (e) => {
    const pt = pointers.get(e.pointerId);
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = 0;
    if (!pt) return;
    if (pt.edit) { if (hooks.release) hooks.release(pt.moved); return; }
    if (pt.moved < 6 && pointers.size === 0 && e.type === 'pointerup') {
      const now = performance.now();
      if (now - lastTap < 320) { frame(); onChange(); lastTap = 0; return; }
      lastTap = now;
      if (hooks.tap) hooks.tap(css(e), e);
    }
  };
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    cam.dist = Math.min(cam.radius * 60, Math.max(cam.radius * 0.05, cam.dist * Math.exp(e.deltaY * 0.0012)));
    onChange();
  }, { passive: false });

  return {
    cam, hooks, matrices, worldPerPixel, ray, frame,
    setZUp(z) { cam.zUp = !!z; onChange(); },
    // Fit the canvas's backing store to its CSS box; true when it changed.
    fit() {
      const dpr = Math.min(devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.round(canvas.clientWidth * dpr)), h = Math.max(1, Math.round(canvas.clientHeight * dpr));
      if (canvas.width === w && canvas.height === h) return false;
      canvas.width = w; canvas.height = h;
      return true;
    },
  };
}

// A WebGL program from two sources; throws with the log.
export function program(gl, vs, fs) {
  const sh = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const p = gl.createProgram();
  gl.attachShader(p, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const loc = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) { const u = gl.getActiveUniform(p, i); loc[u.name.replace(/\[0\]$/, '')] = gl.getUniformLocation(p, u.name); }
  return { p, loc };
}
