// Golden scenarios for mesh/lib and the importer's wasm: the harness's eight
// fixture meshes (the one cube as FBX in five variants, GLB and OBJ) through
// open, export and the engine's reader. The `export.<fixture>.default`
// digests are the cross-repo byte gate: venus's
// engine/mesh_export/tests/fixtures.rs pins the same strings for the same
// files, so a change that moves one here must move it there for the same
// reason. Then every knob, the file reader on the exported bytes, the
// refusals, and the axis and report formatters the page and the CLI share.
import { tinyFBX, tinyFBXAscii, tinyGLB, tinyOBJ, digest } from '../lib/harness.js';

const FIXTURES = {
  'tiny.fbx': () => tinyFBX(),
  'tiny-skinned.fbx': () => tinyFBX({ skinned: true }),
  'tiny-sets.fbx': () => tinyFBX({ uvSets: 2, colors: true }),
  'tiny-rig.fbx': () => tinyFBX({ hierarchy: true }),
  'tiny-nonormals.fbx': () => tinyFBX({ normals: false }),
  'tiny-two.fbx': () => tinyFBX({ geometries: 2, skinned: true }),
  'tiny-odd.fbx': () => tinyFBX({ oddities: true }),
  'tiny.glb': () => tinyGLB(),
  'tiny.obj': null, // text: filled below
  'tiny-nonormals.obj': null,
};

const same = (a, b) => {
  if (!a || !b || a.length !== b.length) return `LENGTH ${a && a.length} vs ${b && b.length}`;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return `DIFFERS at ${i}: ${a[i]} vs ${b[i]}`;
  return 'identical';
};

function caught(fn) {
  try { fn(); return 'no error'; } catch (e) { return String(e.message || e); }
}

// The export without its bytes: what the report pane shows.
function exportSummary(e) {
  return { report: e.report, warnings: e.warnings, health: e.health, problem: e.problem };
}

export async function run(api) {
  const out = {};
  out['mesh.wasm'] = api.wasmBytes();
  out['params.default'] = api.defaultParams();
  out['constants'] = { PARAMS_SIZE: api.PARAMS_SIZE, FORMATS: api.FORMATS, MODEL_KINDS: api.MODEL_KINDS };

  const mod = await api.mesh();
  const bytesOf = {};
  for (const [name, make] of Object.entries(FIXTURES)) {
    bytesOf[name] = make ? make() : api.utf8Encode(tinyOBJ({ normals: !name.includes('nonormals') }));
  }

  // Every fixture: what it lists, what it exports, what the engine reads back.
  const exported = {};
  for (const [name, bytes] of Object.entries(bytesOf)) {
    const source = mod.open(name, bytes);
    out[`source.${name}`] = source.info;
    const e = source.export();
    exported[name] = e;
    out[`export.${name}.default`] = e.bytes;
    out[`export.${name}.report`] = exportSummary(e);
    const file = api.fileSummary(mod.openFile(e.bytes));
    out[`file.${name}.counts`] = file.counts;
    out[`file.${name}.bounds`] = file.bounds;
    out[`file.${name}.attributes`] = file.attributes;
    out[`file.${name}.skeleton`] = file.skeleton;
    out[`file.${name}.header`] = file.headerText;
    for (const [key, arr] of Object.entries(file.arrays)) out[`file.${name}.arrays.${key}`] = arr;
    source.free();
  }

  // The knobs, on the plain cube.
  {
    const source = mod.open('tiny.fbx', bytesOf['tiny.fbx']);
    for (const preset of api.PRESETS) {
      if (preset.id === 'identity') continue;
      out[`export.tiny.fbx.${preset.id}`] = source.export({ axes: preset.axes }).bytes;
    }
    out['export.tiny.fbx.scale0.1'] = source.export({ scale: 0.1 }).bytes;
    out['export.tiny.fbx.flipWinding'] = source.export({ flipWinding: true }).bytes;
    out['export.tiny.fbx.flipV'] = source.export({ flipV: true }).bytes;
    out['export.tiny.fbx.axesEqual'] = same(source.export({ axes: '-y z -x' }).bytes, source.export({ axes: api.PRESETS.find(p => p.id === 'unreal').axes }).bytes);
    out['export.tiny.fbx.resolvedParams'] = source.export({ axes: ' x  z -y ', scale: 2 }).report.params;
    // A flipped-winding export is not the plain one; a knob that is the default is.
    out['export.tiny.fbx.flipWindingMoves'] = same(out['export.tiny.fbx.flipWinding'], exported['tiny.fbx'].bytes).startsWith('DIFFERS') ? 'differs' : 'SAME?!';
    out['export.tiny.fbx.defaultsAgain'] = same(source.export({ ...api.defaultParams() }).bytes, exported['tiny.fbx'].bytes);
    // Refusals of a bad params snapshot leave the source usable.
    out['errors.badIndex'] = caught(() => source.export({ mesh: 3 }));
    out['errors.badAxes'] = caught(() => source.export({ axes: 'x x y' }));
    out['errors.scale'] = caught(() => source.export({ scale: 0 }));
    out['errors.afterRefusal'] = same(source.export().bytes, exported['tiny.fbx'].bytes);
    source.free();
  }
  {
    const source = mod.open('tiny-nonormals.fbx', bytesOf['tiny-nonormals.fbx']);
    out['export.tiny-nonormals.fbx.noNormals'] = exportSummary(source.export({ generateNormals: false }));
    out['export.tiny-nonormals.fbx.noNormals.bytes'] = source.export({ generateNormals: false }).bytes;
    source.free();
  }

  // The geometry pick and the transform bake (venus core/mesh_import Source):
  // mesh 1 of the two-geometry file, its own skin only; the rig's model chain
  // baked; an identity bake changes nothing; the odd file only warns.
  // engine/mesh_export/tests/fixtures.rs pins the same digests.
  {
    const two = mod.open('tiny-two.fbx', bytesOf['tiny-two.fbx']);
    const mesh1 = two.export({ mesh: 1 });
    out['export.tiny-two.fbx.mesh1'] = mesh1.bytes;
    out['export.tiny-two.fbx.mesh1.report'] = exportSummary(mesh1);
    out['export.tiny-two.fbx.mesh1.skeleton'] = api.fileSummary(mod.openFile(mesh1.bytes)).skeleton;
    out['export.tiny-two.fbx.mesh0.isSkinned'] = same(exported['tiny-two.fbx'].bytes, exported['tiny-skinned.fbx'].bytes);
    out['errors.badIndexOfTwo'] = caught(() => two.export({ mesh: 2 }));
    two.free();
    const rig = mod.open('tiny-rig.fbx', bytesOf['tiny-rig.fbx']);
    const baked = rig.export({ bakeTransform: true });
    out['export.tiny-rig.fbx.bakeTransform'] = baked.bytes;
    out['export.tiny-rig.fbx.bakeTransform.report'] = exportSummary(baked);
    out['export.tiny-rig.fbx.bakeTransform.bounds'] = api.fileSummary(mod.openFile(baked.bytes)).bounds;
    out['export.tiny-rig.fbx.bakeTransform.moves'] = same(baked.bytes, exported['tiny-rig.fbx'].bytes).startsWith('DIFFERS') ? 'differs' : 'SAME?!';
    rig.free();
    const skinned = mod.open('tiny-skinned.fbx', bytesOf['tiny-skinned.fbx']);
    out['export.tiny-skinned.fbx.bakeIdentity'] = same(skinned.export({ bakeTransform: true }).bytes, exported['tiny-skinned.fbx'].bytes);
    // The bind poses follow the axis map as the positions do (venus #387).
    out['export.tiny-skinned.fbx.zup'] = skinned.export({ axes: 'x z -y' }).bytes;
    out['export.tiny-skinned.fbx.unreal'] = skinned.export({ axes: '-y z -x', scale: 0.01, flipWinding: true, flipV: true }).bytes;
    skinned.free();
    out['export.tiny-odd.fbx.isPlain'] = same(exported['tiny-odd.fbx'].bytes, exported['tiny.fbx'].bytes);
  }

  // The skinned cube read back: the file agrees with the report.
  {
    const e = exported['tiny-skinned.fbx'];
    const file = mod.openFile(e.bytes);
    const c = file.counts();
    out['file.roundTrip'] = c.vertices === e.report.vertices && c.indices === e.report.indices && c.bones === e.report.bones && c.indexWidth === e.report.indexWidth
      ? 'counts agree' : `DIFFER: ${JSON.stringify(c)} vs ${JSON.stringify(e.report)}`;
    const a = file.arrays();
    out['file.roundTrip.lanes'] = { withBones: Object.keys(a).sort(), weights0: Array.from(a.boneWeights.slice(0, 8)), indices0: Array.from(a.boneIndices.slice(0, 8)) };
    file.free();
    const plain = mod.openFile(exported['tiny.obj'].bytes);
    out['file.static.lanes'] = Object.keys(plain.arrays()).sort();
    plain.free();
  }

  // Refusals.
  out['errors.empty'] = caught(() => mod.open('x.obj', new Uint8Array(0)));
  out['errors.png'] = caught(() => mod.open('x.png', new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13])));
  const v1 = new Uint8Array(80);
  v1.set([0x4d, 0x45, 0x53, 0x48]);
  out['errors.v1'] = caught(() => mod.openFile(v1));
  out['errors.notAMesh'] = caught(() => mod.openFile(bytesOf['tiny.obj']));
  out['errors.fileEmpty'] = caught(() => mod.openFile(new Uint8Array(0)));

  // The whole job, as the CLI runs it.
  {
    const r = api.runMeshJob(mod, 'tiny.glb', bytesOf['tiny.glb'], {});
    out['job.run'] = { report: r.report, warnings: r.warnings, problem: r.problem, counts: r.file.counts, geometries: r.source.geometries.length };
    out['job.run.bytes'] = same(r.bytes, exported['tiny.glb'].bytes);
  }

  // What is a .mesh: by name, by the YAML document start, by V1's magic.
  out['isMeshFile'] = [
    api.isMeshFile('dog.mesh', null), api.isMeshFile('', exported['tiny.fbx'].bytes), api.isMeshFile('', v1),
    api.isMeshFile('cube.obj', bytesOf['tiny.obj']), api.isMeshFile('', bytesOf['tiny.glb']), api.isMeshFile('', new Uint8Array(2)),
  ];

  // The axis map: venus's parse_axes, message for message.
  for (const p of api.PRESETS) out[`axes.parse.${p.id}`] = api.parseAxes(p.axes);
  out['axes.errors'] = ['x y', 'x y q', 'x x y', '--y z x', 'x y z w', ''].map(s => caught(() => api.parseAxes(s)));
  out['axes.format'] = api.PRESETS.map(p => api.formatAxes(api.parseAxes(p.axes)));
  out['axes.presetFor'] = [' x  z -y ', '-y z -x', 'y x z', 'x y z', 'nope'].map(api.presetFor);
  out['axes.words'] = api.PRESETS.map(p => api.axesToWords(api.parseAxes(p.axes))).concat(api.axesToWords(api.parseAxes('y x -z')));
  out['axes.identity'] = api.IDENTITY;

  // The report formatters.
  {
    const e = exported['tiny-skinned.fbx'], s = out['source.tiny-skinned.fbx'];
    const file = api.fileSummary(mod.openFile(e.bytes));
    out['report.summary.skinned'] = api.summaryRows({ report: e.report, file, source: s, bytes: e.bytes.length, elapsed: 0.42 });
    out['report.summary.bare'] = api.summaryRows({ report: exported['tiny.obj'].report, file: null, source: null, bytes: 2552 });
    out['report.health.skinned'] = api.healthItems(e.health, e.report);
    out['report.health.nonormals'] = api.healthItems(exported['tiny-nonormals.fbx'].health, exported['tiny-nonormals.fbx'].report);
    out['report.health.clean'] = api.healthItems({ vertices: 4, triangles: 2, degenerate: 0, woundAgainstNormals: 0, uvChecked: true, zeroUvArea: 0, outsideUnitSquare: 0, uvIslands: 1, uvOverlap: 0 },
      { triangles: 2, reversed: 0, split: 0, droppedUv45: [], droppedUvSets: 0, droppedColorSets: 0, defaultedLookups: 0, truncatedBoneNames: 0, normalsGenerated: 0, clustersIgnored: 0 });
    out['report.health.worst'] = api.healthItems({ vertices: 0, triangles: 0, degenerate: 0, woundAgainstNormals: 0, uvChecked: true, zeroUvArea: 0, outsideUnitSquare: 0, uvIslands: 0, uvOverlap: 0 },
      { triangles: 0, reversed: 0, split: 0, droppedUv45: [], droppedUvSets: 0, droppedColorSets: 0, defaultedLookups: 0, truncatedBoneNames: 0, normalsGenerated: 0, clustersIgnored: 0 });
    out['report.health.wordings'] = [
      api.healthItems({ vertices: 4, triangles: 10, degenerate: 1, woundAgainstNormals: 8, uvChecked: true, zeroUvArea: 2, outsideUnitSquare: 3, uvIslands: 2, uvOverlap: 0.25 },
        { triangles: 10, reversed: 8, split: 3, droppedUv45: ['uv4', 'uv5'], droppedUvSets: 1, droppedColorSets: 1, defaultedLookups: 7, truncatedBoneNames: 2, normalsGenerated: 4, clustersIgnored: 5 }),
      api.healthItems({ vertices: 4, triangles: 10, degenerate: 0, woundAgainstNormals: 2, uvChecked: true, zeroUvArea: 0, outsideUnitSquare: 0, uvIslands: 1, uvOverlap: 0 },
        { triangles: 10, reversed: 2, split: 0, droppedUv45: [], droppedUvSets: 0, droppedColorSets: 0, defaultedLookups: 0, truncatedBoneNames: 0, normalsGenerated: 0, clustersIgnored: 0 }),
    ];
    out['report.status'] = [api.statusLine(e.report, 0.42), api.statusLine(exported['tiny.obj'].report, 12.345)];
    out['report.outputName'] = [
      api.outputName('dogHero_v016.fbx', s, 0),
      api.outputName('scene.fbx', { geometries: [{ name: 'body' }, { name: 'hat brim' }] }, 1),
      api.outputName('scene.fbx', { geometries: [{ name: 'body' }, { name: 'hat brim' }] }, 0),
      api.outputName('', null, 0), api.outputName('my rock.obj', null, 0),
    ];
    out['report.sourceRows'] = Object.keys(bytesOf).map(name => api.sourceRows(out[`source.${name}`]));
    out['report.geometryLabel'] = api.geometryLabel(s.geometries[0]);
    out['report.weldLine'] = [api.weldLine(24, 24), api.weldLine(47760, 9456), api.weldLine(0, 0)];
    out['report.formatBytes'] = [0, 1023, 1024, 1536, 1048576, 708144].map(api.formatBytes);
    out['report.sig'] = [0, 1, 1.732, 123.456, 0.00123, NaN].map(api.sig);
  }
  // The ASCII spelling of tiny.fbx (venus's own reader, 2026-09-24): the same
  // listing and the same bytes as the binary file, so the ASCII path is held
  // to the cross-repo gate through it.
  {
    const ascii = api.utf8Encode(tinyFBXAscii());
    const source = mod.open('tiny-ascii.fbx', ascii);
    out['source.tiny-ascii.fbx'] = source.info;
    out['source.tiny-ascii.fbx.asBinary'] = JSON.stringify(source.info) === JSON.stringify(out['source.tiny.fbx']) ? 'the same listing' : 'DIFFERS';
    out['export.tiny-ascii.fbx.asBinary'] = same(source.export().bytes, exported['tiny.fbx'].bytes);
    source.free();
    out['errors.fbx61'] = caught(() => mod.open('old.fbx', api.utf8Encode('; FBX 6.1.0 project file\nObjects:  {\n}\n')));
  }

  // The vertex inspector's picking over the exported cube's decoded arrays
  // (mesh/lib/pick.js): a ray at the +x face lands on it, and the corner
  // nearest the hit is one of three vertices the file keeps at that point,
  // split on normal and tangent (the cube's faces share one UV quad); a ray
  // beside the cube, or one pointing away, misses. The skinned and two-set
  // cubes carry their lanes into the records.
  {
    const cube = api.fileSummary(mod.openFile(exported['tiny.obj'].bytes)).arrays;
    const face = api.pick(cube, [3, 0.6, 0.7], [-1, 0, 0]);
    out['pick.face'] = face;
    out['pick.coincident'] = api.coincident(cube.positions, face.vertex);
    out['pick.corner'] = api.pick(cube, [3, 0.99, 0.99], [-1, 0, 0]).records.map(r => [r.index, r.differs]);
    out['pick.miss'] = [api.pick(cube, [3, 5, 0], [-1, 0, 0]), api.pick(cube, [3, 0, 0], [1, 0, 0])];
    const lanes = (name) => api.pick(api.fileSummary(mod.openFile(exported[name].bytes)).arrays, [3, 0.6, 0.7], [-1, 0, 0]).records
      .map(({ index, uv1, colour, bones, weights, differs }) => ({ index, uv1, colour, bones, weights, differs }));
    out['pick.skinned'] = lanes('tiny-skinned.fbx');
    out['pick.sets'] = lanes('tiny-sets.fbx');
  }

  // Animation: the skinned cube with a take (the tip turns 0 -> 90 degrees
  // about Z over one second, two linear keys, 30 fps) through the sampler
  // and the clip writer, for the file's own skin; the bytes are the
  // cross-repo gate venus's engine/anim_export/tests/fixtures.rs pins; the
  // pose is the engine's own sampler, hierarchy pass and dual quaternions.
  const anim = api.animationOf(mod);
  out['anim.params.default'] = api.defaultAnimParams();
  out['anim.constants'] = { ANIM_PARAMS_SIZE: api.ANIM_PARAMS_SIZE };
  const animBytes = tinyFBX({ skinned: true, animated: true });
  const animSource = mod.open('tiny-anim.fbx', animBytes);
  out['anim.stacks.tiny-anim.fbx'] = anim.stacks(animSource);
  out['anim.stacks.tiny.fbx'] = anim.stacks(mod.open('tiny.fbx', bytesOf['tiny.fbx']));
  const a = anim.export(animSource);
  out['anim.export.tiny-anim.default'] = a.bytes;
  out['anim.export.tiny-anim.report'] = { report: a.report, lines: a.lines, warnings: a.warnings };
  out['anim.export.tiny-anim.pose'] = { t0: a.pose(0), t05: a.pose(0.5), t1: a.pose(1) };
  const a15 = anim.export(animSource, { fps: 15, loop: true });
  out['anim.export.tiny-anim.fps15loop'] = { report: a15.report, lines: a15.lines, bytes: digest(a15.bytes) };
  a15.free();
  // Velocity on every variable track (the tip's rotation): per-frame deltas
  // the engine blends as a cubic; the loader reads them back.
  const aVel = anim.export(animSource, { velocity: 'always' });
  out['anim.export.tiny-anim.velocityAlways'] = { report: aVel.report, lines: aVel.lines, bytes: digest(aVel.bytes), pose05: aVel.pose(0.5) };
  aVel.free();
  out['anim.errors.velocity'] = caught(() => anim.export(animSource, { velocity: 'sometimes' }));
  // The exported mesh as the skeleton: the same bones, the same clip.
  const meshFile = mod.openFile(animSource.export().bytes);
  const aMesh = anim.export(animSource, { skeleton: meshFile.handle });
  out['anim.export.tiny-anim.meshSkeleton'] = same(aMesh.bytes, a.bytes);
  aMesh.free();
  // The clip read back as a file, and posed on that mesh.
  const clip = anim.openFile(a.bytes);
  out['anim.file.info'] = clip.info;
  out['anim.file.boneNames'] = clip.boneNames();
  out['anim.file.pose'] = same(clip.pose(meshFile, 0.5), a.pose(0.5));
  clip.free();
  meshFile.free();
  a.free();
  out['anim.errors.noStack'] = caught(() => anim.export(animSource, { stack: 3 }));
  out['anim.errors.noSkin'] = caught(() => anim.export(mod.open('tiny.fbx', bytesOf['tiny.fbx'])));
  out['anim.errors.loopFrame'] = caught(() => anim.export(animSource, { loopFrame: 'sometimes' }));
  out['anim.errors.notAClip'] = caught(() => anim.openFile(animBytes));
  animSource.free();

  return out;
}
