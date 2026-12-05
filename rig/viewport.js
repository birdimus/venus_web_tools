// The animator's viewport: the handles drawn over the skinned preview, the
// gizmo on the selected handle, and the drags that key them. It draws on its
// own canvas, laid over the preview's, and follows the preview's orbit camera
// (shared/orbit.js), redrawing whenever the camera or the pose changes.
//
//   const vp = createViewport({ canvas, overlay, orbit, host });
//   vp.update();          // the pose or the selection changed
//
// `host` answers: ctx() (handles.js's { poser, pose, ev, frame }, or null),
// selected() (a handle id), tool() ('move' | 'rotate'), space() (gizmo axes),
// extras() ({ onion: [poses], baked }), parents(); and is told select(handle),
// drag(ops) while a drag runs and commit(ops) when it ends.
import { handlesOf, gizmoFrame, moveOps, rotateOps, limbGhosts, boneLines } from './lib/handles.js';
import { readTokens } from '../shared/ui.js';

const FOV = 35 * Math.PI / 180;
const GIZMO_PX = 64;
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
function qrot(q, v) {
  const [x, y, z, w] = q;
  const tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
}
const AXES = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

// Distance from p to the segment ab, in pixels.
function segDist(p, a, b) {
  const abx = b[0] - a[0], aby = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / (abx * abx + aby * aby || 1)));
  return Math.hypot(p[0] - a[0] - abx * t, p[1] - a[1] - aby * t);
}

export function createViewport({ canvas, overlay, orbit, host }) {
  const g = overlay.getContext('2d');
  const tok = readTokens('--accent', '--chan-r', '--chan-g', '--chan-b', '--warn', '--ink', '--muted', '--dim', '--well', '--ok', '--error');
  let cam = null;              // this frame's matrices and sizes
  let handles = [];            // with screen positions
  let hover = null;            // { handle, part } under the pointer
  let drag = null;             // the drag in progress
  let dirty = true, sig = '';

  // ---- projection ----
  function measure() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    const m = orbit.matrices(canvas.width, canvas.height);
    cam = { w, h, m };
  }
  function project(p) {
    const M = cam.m.mvp;
    const x = M[0] * p[0] + M[4] * p[1] + M[8] * p[2] + M[12];
    const y = M[1] * p[0] + M[5] * p[1] + M[9] * p[2] + M[13];
    const w = M[3] * p[0] + M[7] * p[1] + M[11] * p[2] + M[15];
    if (w <= 1e-6) return null;
    return [(x / w + 1) / 2 * cam.w, (1 - y / w) / 2 * cam.h];
  }
  // World units per pixel at p's depth.
  function pixel(p) {
    const d = Math.max(1e-4, -dot(sub(p, cam.m.eye), cam.m.back));
    return 2 * d * Math.tan(FOV / 2) / Math.max(1, cam.h);
  }
  const ray = (x, y) => orbit.ray(x, y);
  function rayPlane(r, origin, n) {
    const d = dot(r.dir, n);
    if (Math.abs(d) < 1e-6) return null;
    const t = dot(sub(origin, r.origin), n) / d;
    return t > 0 ? add(r.origin, scale(r.dir, t)) : null;
  }
  // The parameter along the line origin + s·axis closest to the ray.
  function rayLine(r, origin, axis) {
    const w0 = sub(r.origin, origin);
    const a = dot(axis, axis), b = dot(axis, r.dir), c = dot(r.dir, r.dir), d = dot(axis, w0), e = dot(r.dir, w0);
    const den = a * c - b * b;
    if (Math.abs(den) < 1e-9) return null;
    return (c * d - b * e) / den;
  }

  // ---- the gizmo of the selected handle ----
  function gizmoOf(h, ctx) {
    const tool = host.tool();
    const canMove = !!h.move, canRot = !!h.rotate;
    const mode = tool === 'move' ? (canMove ? 'move' : canRot ? 'rotate' : null) : (canRot ? 'rotate' : canMove ? 'move' : null);
    if (!mode) return null;
    let frame = [0, 0, 0, 1];
    try { frame = gizmoFrame(ctx, h, host.space()); } catch { /* world */ }
    const at = h.at, size = GIZMO_PX * pixel(at);
    const axes = h.hinge && mode === 'rotate' ? [unit(h.hinge)] : AXES.map(a => qrot(frame, a));
    const colors = h.hinge && mode === 'rotate' ? [tok['--warn']] : [tok['--chan-r'], tok['--chan-g'], tok['--chan-b']];
    const parts = [];
    if (mode === 'move') {
      axes.forEach((a, i) => parts.push({ kind: 'axis', axis: a, color: colors[i], tip: add(at, scale(a, size)) }));
      parts.push({ kind: 'free' });
    } else {
      axes.forEach((a, i) => parts.push({ kind: 'ring', axis: a, color: colors[i], radius: size }));
      if (!h.hinge) parts.push({ kind: 'view', axis: cam.m.back, color: tok['--muted'], radius: size * 1.2 });
    }
    return { mode, at, size, parts };
  }
  function ringPoints(at, axis, radius, n = 48) {
    const u = unit(Math.abs(axis[1]) < 0.9 ? cross(axis, [0, 1, 0]) : cross(axis, [1, 0, 0])), v = cross(axis, u);
    const pts = [];
    for (let i = 0; i <= n; i++) {
      const t = i / n * Math.PI * 2;
      pts.push(add(at, add(scale(u, Math.cos(t) * radius), scale(v, Math.sin(t) * radius))));
    }
    return pts;
  }

  // ---- hit testing ----
  function hitGizmo(p, giz) {
    if (!giz) return null;
    const c = project(giz.at);
    if (!c) return null;
    let best = null, bestD = 7;
    for (const part of giz.parts) {
      let d = Infinity;
      if (part.kind === 'axis') { const t = project(part.tip); if (t) d = segDist(p, c, t); }
      else if (part.kind === 'free') d = Math.max(Math.abs(p[0] - c[0]), Math.abs(p[1] - c[1])) <= 7 ? 0 : Infinity;
      else {
        const pts = ringPoints(giz.at, part.axis, part.radius).map(project);
        for (let i = 1; i < pts.length; i++) if (pts[i] && pts[i - 1]) d = Math.min(d, segDist(p, pts[i - 1], pts[i]));
        // A ring seen edge-on in front of the handle wins over the one behind.
      }
      if (d < bestD || (d === 0 && bestD > 0)) { best = part; bestD = d; }
    }
    return best;
  }
  function hitHandle(p) {
    let best = null, bestD = Infinity;
    for (const h of handles) {
      if (!h.screen) continue;
      let d;
      if (h.shape === 'ground' || h.shape === 'square') {
        d = Infinity;
        const pts = h.outline;
        for (let i = 1; i < pts.length; i++) if (pts[i] && pts[i - 1]) d = Math.min(d, segDist(p, pts[i - 1], pts[i]));
        if (d > 6) continue;
        d += 4; // a point handle on top of the outline wins
      } else {
        d = Math.hypot(p[0] - h.screen[0], p[1] - h.screen[1]);
        if (d > 10) continue;
      }
      if (d < bestD) { best = h; bestD = d; }
    }
    return best;
  }

  // ---- drawing ----
  const colorOf = (h, sel) => (sel ? tok['--accent'] : h.side === 'left' ? tok['--chan-b'] : h.side === 'right' ? tok['--chan-r'] : tok['--warn']);
  function polyline(pts, close = false) {
    g.beginPath();
    let pen = false;
    for (const q of pts) { if (!q) { pen = false; continue; } if (pen) g.lineTo(q[0], q[1]); else { g.moveTo(q[0], q[1]); pen = true; } }
    if (close) g.closePath();
    g.stroke();
  }
  function lines(list, color, alpha, width = 1, dash = null) {
    g.save();
    g.globalAlpha = alpha; g.strokeStyle = color; g.lineWidth = width;
    if (dash) g.setLineDash(dash);
    g.beginPath();
    for (const [a, b] of list) { const pa = project(a), pb = project(b); if (!pa || !pb) continue; g.moveTo(pa[0], pa[1]); g.lineTo(pb[0], pb[1]); }
    g.stroke();
    g.restore();
  }

  function draw() {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const W = Math.max(1, Math.round(canvas.clientWidth * dpr)), H = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (overlay.width !== W || overlay.height !== H) { overlay.width = W; overlay.height = H; }
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, W, H);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const ctx = host.ctx();
    handles = [];
    if (!ctx) return;
    measure();
    const parents = host.parents();
    const extras = host.extras();
    for (const [i, pose] of (extras.onion || []).entries()) lines(boneLines(pose, parents), i < extras.onion.length / 2 ? tok['--chan-b'] : tok['--chan-g'], 0.35);
    lines(boneLines(ctx.pose, parents), tok['--ink'], 0.28);
    for (const gh of Object.values(limbGhosts(ctx))) {
      lines([[gh.fk[0], gh.fk[1]], [gh.fk[1], gh.fk[2]]], tok['--chan-b'], 0.8, 1.5, [4, 3]);
      lines([[gh.ik[0], gh.ik[1]], [gh.ik[1], gh.ik[2]]], tok['--warn'], 0.8, 1.5, [4, 3]);
    }
    const selId = host.selected();
    handles = handlesOf(ctx).map(h => ({ ...h, screen: h.at ? project(h.at) : null }));
    for (const h of handles) {
      if (h.shape === 'ground') h.outline = ringPoints(h.at, [0, 1, 0], h.radius, 40).map(project);
      else if (h.shape === 'square') {
        let q = [0, 0, 0, 1];
        try { q = gizmoFrame(ctx, h, 'local'); } catch { /* world */ }
        const r = h.radius;
        h.outline = [[-r, -r], [r, -r], [r, r], [-r, r], [-r, -r]].map(([x, z]) => project(add(h.at, qrot(q, [x, 0, z]))));
      }
    }
    for (const h of handles) {
      if (!h.screen) continue;
      const sel = h.id === selId, hov = hover && hover.handle && hover.handle.id === h.id;
      g.save();
      g.globalAlpha = h.dim && !sel ? 0.45 : 1;
      g.strokeStyle = colorOf(h, sel); g.fillStyle = colorOf(h, sel);
      g.lineWidth = sel || hov ? 2.25 : 1.5;
      const [x, y] = h.screen;
      if (h.link) { const l = project(h.link); if (l) { g.save(); g.setLineDash([3, 3]); g.globalAlpha *= 0.7; g.beginPath(); g.moveTo(x, y); g.lineTo(l[0], l[1]); g.stroke(); g.restore(); } }
      if (h.outline) polyline(h.outline);
      else if (h.shape === 'ring') { g.beginPath(); g.arc(x, y, 6.5, 0, Math.PI * 2); g.stroke(); }
      else if (h.shape === 'dot') { g.beginPath(); g.arc(x, y, hov || sel ? 5 : 4, 0, Math.PI * 2); g.fill(); }
      else if (h.shape === 'box') g.strokeRect(x - 6, y - 6, 12, 12);
      else if (h.shape === 'diamond') { g.beginPath(); g.moveTo(x, y - 7); g.lineTo(x + 7, y); g.lineTo(x, y + 7); g.lineTo(x - 7, y); g.closePath(); g.stroke(); }
      else if (h.shape === 'cross') { g.beginPath(); g.moveTo(x - 6, y - 6); g.lineTo(x + 6, y + 6); g.moveTo(x + 6, y - 6); g.lineTo(x - 6, y + 6); g.stroke(); }
      g.restore();
    }
    // The gizmo, over everything.
    const selH = handles.find(h => h.id === selId);
    const giz = selH ? gizmoOf(selH, ctx) : null;
    if (giz) {
      const c = project(giz.at);
      for (const part of giz.parts) {
        const active = (drag && drag.part === part.kind && drag.axisKey === String(part.axis)) || (hover && hover.part === part);
        g.save();
        g.lineWidth = active ? 3 : 1.75;
        if (part.kind === 'axis') {
          const t = project(part.tip);
          if (c && t) {
            g.strokeStyle = part.color; g.fillStyle = part.color;
            g.beginPath(); g.moveTo(c[0], c[1]); g.lineTo(t[0], t[1]); g.stroke();
            const a = Math.atan2(t[1] - c[1], t[0] - c[0]);
            g.beginPath(); g.moveTo(t[0], t[1]);
            g.lineTo(t[0] - 9 * Math.cos(a - 0.4), t[1] - 9 * Math.sin(a - 0.4));
            g.lineTo(t[0] - 9 * Math.cos(a + 0.4), t[1] - 9 * Math.sin(a + 0.4));
            g.closePath(); g.fill();
          }
        } else if (part.kind === 'free') {
          if (c) { g.strokeStyle = tok['--ink']; g.strokeRect(c[0] - 5, c[1] - 5, 10, 10); }
        } else {
          g.strokeStyle = part.color;
          polyline(ringPoints(giz.at, part.axis, part.radius).map(project));
        }
        g.restore();
      }
    }
  }

  // ---- interaction ----
  function hitAt(p) {
    const ctx = host.ctx();
    if (!ctx) return null;
    measure();
    const selH = handles.find(h => h.id === host.selected());
    const giz = selH ? gizmoOf(selH, ctx) : null;
    const part = hitGizmo(p, giz);
    if (part) return { handle: selH, part, giz };
    const h = hitHandle(p);
    return h ? { handle: h, part: null } : null;
  }

  orbit.hooks.grab = (p, e) => {
    const hit = hitAt(p);
    if (!hit) return false;
    let { handle, part } = hit;
    if (!part) {
      host.select(handle);
      // A drag on the handle itself: a free move, or a turn about the view.
      const ctx = host.ctx();
      const giz = gizmoOf(handle, ctx);
      if (!giz) { drag = { inert: true }; return true; }
      part = giz.mode === 'move' ? { kind: 'free' } : (handle.hinge ? giz.parts[0] : { kind: 'view', axis: cam.m.back });
    }
    const ctx = host.ctx();
    measure();
    const at = handle.at, r = ray(p[0], p[1]);
    drag = { handle, part: part.kind, axis: part.axis, axisKey: String(part.axis), ctx, start: p.slice(), cur: p.slice(), at, ops: null, moved: 0 };
    if (part.kind === 'axis') drag.s0 = rayLine(r, at, part.axis);
    else if (part.kind === 'free') drag.h0 = rayPlane(r, at, cam.m.back);
    else {
      // A ring: where it was grabbed, for the tangent when it is seen edge-on.
      const c = project(at);
      drag.c = c;
      drag.facing = dot(part.axis, cam.m.back);
      const rr = (part.radius || GIZMO_PX * pixel(at));
      const hitp = rayPlane(r, at, part.axis);
      const rad = hitp ? unit(sub(hitp, at)) : unit(cross(part.axis, cam.m.back));
      const tan = unit(cross(part.axis, rad));
      const p0 = project(add(at, scale(rad, rr))), p1 = project(add(add(at, scale(rad, rr)), scale(tan, rr * 0.05)));
      drag.tdir = p0 && p1 ? [(p1[0] - p0[0]), (p1[1] - p0[1])] : [1, 0];
      const tl = Math.hypot(drag.tdir[0], drag.tdir[1]) || 1;
      drag.tdir = [drag.tdir[0] / tl, drag.tdir[1] / tl];
      drag.rpx = GIZMO_PX;
    }
    canvas.closest('.preview-stage').classList.add('is-dragging');
    dirty = true;
    return true;
  };
  orbit.hooks.drag = (dx, dy) => {
    if (!drag || drag.inert) return;
    drag.cur[0] += dx; drag.cur[1] += dy;
    const r = ray(drag.cur[0], drag.cur[1]);
    let ops = [];
    if (drag.part === 'axis') {
      const s = rayLine(r, drag.at, drag.axis);
      if (s !== null && drag.s0 !== null) ops = moveOps(drag.ctx, drag.handle, scale(drag.axis, s - drag.s0));
    } else if (drag.part === 'free') {
      const h1 = rayPlane(r, drag.at, cam.m.back);
      if (h1 && drag.h0) ops = moveOps(drag.ctx, drag.handle, sub(h1, drag.h0));
    } else {
      let angle;
      if (Math.abs(drag.facing) > 0.3 && drag.c) {
        const a0 = Math.atan2(drag.start[1] - drag.c[1], drag.start[0] - drag.c[0]);
        let d = Math.atan2(drag.cur[1] - drag.c[1], drag.cur[0] - drag.c[0]) - a0;
        // Continuous across the ±π seam while the drag winds round.
        const prev = drag.angle || 0;
        while (d - prev > Math.PI) d -= 2 * Math.PI;
        while (d - prev < -Math.PI) d += 2 * Math.PI;
        drag.angle = d;
        angle = -d * Math.sign(drag.facing);
      } else {
        const mx = drag.cur[0] - drag.start[0], my = drag.cur[1] - drag.start[1];
        angle = (mx * drag.tdir[0] + my * drag.tdir[1]) / drag.rpx;
      }
      ops = rotateOps(drag.ctx, drag.handle, drag.axis, angle);
    }
    drag.ops = ops;
    host.drag(ops);
  };
  orbit.hooks.release = () => {
    const d = drag;
    drag = null;
    canvas.closest('.preview-stage').classList.remove('is-dragging');
    if (d && !d.inert && d.ops && d.ops.length) host.commit(d.ops);
    else if (d && !d.inert) host.drag(null);
    dirty = true;
  };
  canvas.addEventListener('pointermove', (e) => {
    if (e.buttons) return;
    const r = canvas.getBoundingClientRect();
    const hit = hitAt([e.clientX - r.left, e.clientY - r.top]);
    const next = hit ? { handle: hit.handle, part: hit.part } : null;
    if ((next && next.handle.id) !== (hover && hover.handle.id) || (next && next.part) !== (hover && hover.part)) { hover = next; dirty = true; }
    canvas.closest('.preview-stage').classList.toggle('is-hover', !!hit);
  });
  canvas.addEventListener('pointerleave', () => { if (hover) { hover = null; dirty = true; } });

  // Redraw when the camera, the canvas or the content changes.
  function loop() {
    requestAnimationFrame(loop);
    const c = orbit.cam;
    const s = `${c.yaw},${c.pitch},${c.dist},${c.target},${c.zUp},${canvas.clientWidth},${canvas.clientHeight}`;
    if (s !== sig) { sig = s; dirty = true; }
    if (!dirty) return;
    dirty = false;
    draw();
  }
  requestAnimationFrame(loop);

  return {
    update() { dirty = true; },
    dragging: () => !!(drag && !drag.inert),
    handles: () => handles,
  };
}
