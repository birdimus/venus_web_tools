// What the page's report pane and status line say, as functions of the
// worker's plain data: DOM-free so the CLI's summary and the goldens share
// them.

const count = (n) => Math.round(n).toLocaleString('en-US');
const pct = (n, d) => `${(100 * n / Math.max(1, d)).toFixed(1)}%`;

export function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

// "cube · 12 tris"
export function geometryLabel(g) {
  return `${g.name || 'geometry'} · ${count(g.triangles)} tris`;
}

// The source grid: Format / Units / Meshes / Models.
export function sourceRows(info) {
  const format = { obj: 'OBJ', fbx: `FBX ${info.version ? (info.version / 1000).toFixed(1) : ''}`.trim(), gltf: 'glTF 2.0' }[info.format] || info.format || '—';
  const units = info.format === 'fbx' ? (info.unitScale === 1 ? '1 cm per unit' : `${info.unitScale} cm per unit`) : '—';
  return [['Format', format], ['Units', units], ['Meshes', String(info.geometries.length)], ['Models', String(info.models.length)]];
}

// Corners in the file to vertices written: what welding and MikkTSpace did.
export function weldLine(corners, vertices) {
  if (!corners) return '—';
  return `${count(corners)} → ${count(vertices)} (${(vertices / corners * 100).toFixed(0)}%)`;
}

const vec = (v) => `[${v.map(x => sig(x)).join(', ')}]`;
export function sig(x) {
  if (!Number.isFinite(x)) return '—';
  if (x === 0) return '0';
  const a = Math.abs(x);
  return a >= 100 ? x.toFixed(0) : a >= 1 ? x.toPrecision(3) : x.toPrecision(2);
}

// The summary grid: [label, value] pairs.
export function summaryRows({ report, file, source, bytes, elapsed }) {
  const g = source && source.geometries[report.params ? report.params.mesh : 0];
  const rows = [
    ['Vertices', count(report.vertices)],
    ['Indices', `${count(report.indices)} · u${report.indexWidth}`],
    ['Triangles', count(report.triangles)],
    ['Bones', report.bones ? count(report.bones) : 'none'],
    ['Corners → vertices', g ? weldLine(g.corners, report.vertices) : '—'],
    ['File', formatBytes(bytes)],
  ];
  if (file) {
    rows.push(['AABB centre', vec(file.bounds.aabb.centre)], ['AABB extents', vec(file.bounds.aabb.extents)], ['Sphere radius', sig(file.bounds.sphere.radius)]);
  }
  const dropped = [];
  if (report.droppedUvSets) dropped.push(`${report.droppedUvSets} UV`);
  if (report.droppedColorSets) dropped.push(`${report.droppedColorSets} colour`);
  if (report.droppedUv45.length) dropped.push(report.droppedUv45.join(', '));
  rows.push(['Dropped sets', dropped.length ? dropped.join(' · ') : 'none']);
  if (elapsed !== undefined) rows.push(['Import', `${elapsed.toFixed(2)} s`]);
  return rows;
}

// The health list: { level: 'info' | 'warn' | 'error', text }, worst first.
// The figures are venus's health report on the imported mesh and the
// export report; the wording follows venus-mesh-tool's where it has one.
export function healthItems(health, report) {
  const items = [];
  const h = health, t = report.triangles || h.triangles;
  const add = (level, text) => items.push({ level, text });
  if (!h.triangles) add('error', 'No triangles.');
  if (h.uvChecked && h.zeroUvArea === h.triangles && h.triangles) add('error', 'No UVs: every triangle has zero UV area.');
  if (report.reversed) {
    const share = `${count(report.reversed)} of ${count(t)} triangles (${pct(report.reversed, t)})`;
    if (report.reversed * 2 > t) add('warn', `${share} are wound clockwise around their normals; venus culls them as back faces (set Flip winding if the source is wound that way).`);
    else add('warn', `${share} are wound against their normals (mixed winding, double-sided geometry?); their tangent frames follow the winding, as in every engine.`);
  }
  if (h.uvChecked && h.uvOverlap > 0.005) add('warn', `${Math.max(1, Math.round(h.uvOverlap * 100))}% of the UV area is covered twice.`);
  if (h.uvChecked && h.outsideUnitSquare) add('warn', `UVs outside 0–1 on ${pct(h.outsideUnitSquare, h.triangles)} of triangles.`);
  if (h.degenerate) add('warn', `${count(h.degenerate)} degenerate triangles.`);
  if (h.uvChecked && h.zeroUvArea && h.zeroUvArea !== h.triangles) add('warn', `${count(h.zeroUvArea)} triangles with no UV area.`);
  if (report.droppedUvSets) add('warn', `${report.droppedUvSets} UV sets beyond the format's six were dropped.`);
  if (report.droppedColorSets) add('warn', `${report.droppedColorSets} colour sets beyond the format's two were dropped.`);
  if (report.droppedUv45.length) add('warn', `Skinned: the vertex tail holds bones, so ${report.droppedUv45.join(' and ')} were dropped.`);
  if (report.defaultedLookups) add('warn', `${count(report.defaultedLookups)} layer lookups fell outside their arrays and took the default.`);
  if (report.truncatedBoneNames) add('warn', `${count(report.truncatedBoneNames)} bone names longer than 30 bytes were truncated.`);
  if (report.clustersIgnored) add('info', `${count(report.clustersIgnored)} skin clusters bind another geometry and were ignored.`);
  if (report.split) add('info', `MikkTSpace: ${count(report.split)} vertices split where corners disagree.`);
  if (report.normalsGenerated) add('info', `${count(report.normalsGenerated)} triangles had no normals; flat ones were generated.`);
  if (h.uvChecked && h.uvIslands) add('info', `${count(h.uvIslands)} UV island${h.uvIslands === 1 ? '' : 's'}.`);
  if (!items.length) add('info', 'No problems found.');
  return items;
}

// "DONE IN 0.4 S · 9,448 VERTICES · 15,920 TRIS · 78 BONES · U16"
export function statusLine(report, elapsed) {
  const parts = [`Done in ${elapsed.toFixed(1)} s`, `${count(report.vertices)} vertices`, `${count(report.triangles)} tris`];
  if (report.bones) parts.push(`${count(report.bones)} bones`);
  parts.push(`u${report.indexWidth}`);
  return parts.join(' · ');
}

// The download name: the file's stem, and the geometry's name when the
// file has more than one.
export function outputName(fileName, source, index) {
  const stem = String(fileName || 'mesh').replace(/\.[^.]+$/, '').replace(/\s+/g, '-') || 'mesh';
  const many = source && source.geometries.length > 1;
  const g = many ? (source.geometries[index] || {}).name : '';
  return `${stem}${many && g ? `-${String(g).replace(/[^\w.-]+/g, '-')}` : ''}.mesh`;
}
