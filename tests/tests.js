// Testes que rodam no navegador. Cada teste lança erro se falhar.
import { decodePaint, encodePaint } from '../src/io/paint.js';
import { load3MF, parseMeshBody } from '../src/io/threemf.js';
import { repairTopology, meshReport, meshHealth, bbox, paintAreas, meshVolume, weightOf, maxFilament } from '../src/geo/mesh.js';
import { PaintEditor, paintFromMesh } from '../src/geo/painttools.js';
import { alignDownMatrix, rotationMatrix, applyAroundCenter, rotateGroup, arrangeOnBed, arrangeByFilament, platesUsed, movePart, snapDelta, gridLines, plateCenter, plateIndexAt, plateOf } from '../src/geo/transform.js';
import { run } from '../src/geo/client.js';
import { normPin, copyPinSettings, holeSides, fitPinDepth, pinLevel } from '../src/geo/pins.js';
import { measureFace, rankFaces, weakSupport } from '../src/geo/layflat.js';
import { loadFile, explainImportError, memoryHint, BIG_FILE } from '../src/io/load.js';
import { build3MF, buildBambu3MF, toSTL, platePlacements } from '../src/io/export.js';
import { createSceneStore } from '../src/io/scenestore.js';
import { judge, closeText } from '../src/importreport.js';
import { rigidFit, planarPatch, faceMatch } from '../src/geo/assemble.js';
import { transformPoints } from '../src/geo/mesh.js';
import { smoothTrace, hugSurface, isClosedTrace, closableTrace, isTraceSlip, traceNormal, membrane } from '../src/geo/contour.js';
import { curveRegion, smoothPath, signedArea } from '../src/geo/curvecut.js';
import { planeFrom, handlePoints, tiltFromHit, mmAfterShift, projectToPlane, splitDirections, faceCamera, pinsCrossed } from '../src/geo/cutplane.js';
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import { pickWithGroup, groupParts, groupIds, makePart, state as appState, commit, undo, redo } from '../src/state.js';

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const assert = (cond, msg) => { if (!cond) throw new Error(msg || 'falhou'); };
const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;

const area = (p0, p1, p2) => {
  const u = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
  const v = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
  return Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
};
const A = [0, 0, 0], B = [10, 0, 0], C = [0, 10, 0];
const decode = (hex) => {
  const out = [];
  decodePaint(hex, A, B, C, (p0, p1, p2, s) => out.push({ p: [p0, p1, p2], s }));
  return out;
};

// --- Pintura ---------------------------------------------------------------------

test('folha simples: estados 0, 1 e 2', () => {
  assert(decode('0')[0].s === 0);
  assert(decode('4')[0].s === 1, 'estado 1 = "4"');
  assert(decode('8')[0].s === 2, 'estado 2 = "8"');
});

test('estado estendido 3..16 e 17+', () => {
  for (const s of [3, 5, 16, 17, 40, 255]) {
    const hex = encodePaint({ state: s });
    const d = decode(hex);
    assert(d.length === 1 && d[0].s === s, `estado ${s} -> ${hex} -> ${d[0]?.s}`);
  }
});

test('ida e volta: árvores com 1, 2 e 3 lados divididos', () => {
  const trees = [
    { sides: 1, special: 0, children: [{ state: 1 }, { state: 2 }] },
    { sides: 1, special: 2, children: [{ state: 3 }, { state: 0 }] },
    { sides: 2, special: 1, children: [{ state: 1 }, { state: 2 }, { state: 4 }] },
    { sides: 3, special: 0, children: [{ state: 1 }, { sides: 1, special: 1, children: [{ state: 5 }, { state: 2 }] }, { state: 0 }, { state: 7 }] },
  ];
  for (const t of trees) {
    const hex = encodePaint(t);
    const d = decode(hex);
    const leaves = [];
    // O formato grava (e o decodificador emite) os filhos do último para o primeiro
    const walk = (n) => (n.children ? [...n.children].reverse().forEach(walk) : leaves.push(n.state));
    walk(t);
    assert(d.length === leaves.length, `folhas ${d.length} != ${leaves.length} (${hex})`);
    d.forEach((x, i) => assert(x.s === leaves[i], `folha ${i}: ${x.s} != ${leaves[i]} (${hex})`));
    const total = d.reduce((s, x) => s + area(...x.p), 0);
    assert(near(total, 50, 1e-6), `área ${total} != 50`);
  }
});

test('subdivisão de 3 lados gera 4 triângulos de mesma área', () => {
  const d = decode(encodePaint({ sides: 3, special: 0, children: [{ state: 1 }, { state: 1 }, { state: 1 }, { state: 1 }] }));
  assert(d.length === 4);
  d.forEach((x) => assert(near(area(...x.p), 12.5), 'área diferente'));
});

test('string real do PrusaSlicer/Bambu: "4" e "8" em triângulo inteiro', () => {
  assert(decode('4').length === 1);
});

// --- 3MF -----------------------------------------------------------------------

function make3MF(modelXml, extra = {}) {
  const files = {
    '[Content_Types].xml': strToU8('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'),
    '_rels/.rels': strToU8('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>'),
    '3D/3dmodel.model': strToU8(modelXml),
  };
  for (const [k, v] of Object.entries(extra)) files[k] = strToU8(v);
  return zipSync(files).buffer;
}

const TETRA = `<mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="0" y="10" z="0"/><vertex x="0" y="0" z="10"/></vertices>
<triangles><triangle v1="0" v2="2" v3="1" PAINT0/><triangle v1="0" v2="1" v3="3"/><triangle v1="1" v2="2" v3="3" PAINT2/><triangle v1="0" v2="3" v3="2"/></triangles></mesh>`;

test('3MF Bambu: componentes em outro arquivo, pintura e cores dos filamentos', () => {
  const sub = `<?xml version="1.0"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>
    <object id="1" type="model">${TETRA.replace('PAINT0', 'paint_color="8"').replace('PAINT2', 'paint_color="4"')}</object></resources><build/></model>`;
  const main = `<?xml version="1.0"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06"><resources>
    <object id="2" type="model"><components><component p:path="/3D/Objects/object_1.model" objectid="1" transform="1 0 0 0 1 0 0 0 1 5 0 0"/></components></object>
    </resources><build><item objectid="2" transform="1 0 0 0 1 0 0 0 1 100 100 0"/></build></model>`;
  const settings = '<?xml version="1.0"?><config><object id="2"><metadata key="name" value="Tetra"/><metadata key="extruder" value="3"/><part id="1" subtype="normal_part"><metadata key="extruder" value="3"/></part></object></config>';
  const project = JSON.stringify({ filament_colour: ['#FF0000', '#00FF00', '#0000FF'] });
  const r = load3MF(make3MF(main, { '3D/Objects/object_1.model': sub, 'Metadata/model_settings.config': settings, 'Metadata/project_settings.config': project }), 'x');
  assert(r.parts.length === 1, 'uma peça');
  const p = r.parts[0];
  assert(p.name === 'Tetra', 'nome ' + p.name);
  assert(r.colors.join() === '#ff0000,#00ff00,#0000ff', 'cores ' + r.colors);
  assert(p.paint, 'tem pintura');
  assert([...p.paint.fil].sort().join() === '1,2,3,3', 'filamentos ' + [...p.paint.fil]);
  assert(p.filament === 3, 'filamento principal = cor de maior área: ' + p.filament);
  assert(near(p.positions[0], 105), 'transformação aplicada: x=' + p.positions[0]);
});

test('3MF Creality Print 7.3: cores com transparência, face_property, filamento herdado e mesas', () => {
  // Mesmo formato de um projeto real do Creality Print (Pokéball): base do Bambu, cores #RRGGBBAA e um
  // atributo face_property nos triângulos que não é cor
  const sub = `<?xml version="1.0"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>
    <object id="1" type="model">${TETRA.replace('PAINT0', 'face_property="3"').replace('PAINT2', '')}</object>
    <object id="2" type="model">${TETRA.replace('PAINT0', '').replace('PAINT2', 'face_property="3"')}</object></resources><build/></model>`;
  const main = `<?xml version="1.0"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" requiredextensions="p">
    <metadata name="Application">Creality_Print V7.3.0.6157 Release</metadata><resources>
    <object id="10" type="model"><components>
      <component p:path="/3D/Objects/object_1.model" objectid="1" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>
      <component p:path="/3D/Objects/object_1.model" objectid="2" transform="1 0 0 0 1 0 0 0 1 20 0 0"/></components></object>
    <object id="11" type="model"><components><component p:path="/3D/Objects/object_1.model" objectid="1" transform="1 0 0 0 1 0 0 0 1 0 0 0"/></components></object>
    </resources><build><item objectid="10" transform="1 0 0 0 1 0 0 0 1 150 150 0" printable="1"/>
    <item objectid="11" transform="1 0 0 0 1 0 0 0 1 510 150 0" printable="1"/></build></model>`;
  const settings = `<?xml version="1.0"?><config>
    <object id="10"><metadata key="name" value="Bola"/><metadata key="extruder" value="4"/>
      <part id="1" subtype="normal_part"><metadata key="name" value="Casca"/></part>
      <part id="2" subtype="normal_part"><metadata key="name" value="Botão"/><metadata key="extruder" value="2"/></part></object>
    <object id="11"><metadata key="name" value="Peça"/><metadata key="extruder" value="3"/>
      <part id="1" subtype="normal_part"><metadata key="name" value="Cinza"/></part></object>
    <plate><metadata key="plater_id" value="1"/><model_instance><metadata key="object_id" value="10"/></model_instance></plate>
    <plate><metadata key="plater_id" value="2"/><model_instance><metadata key="object_id" value="11"/></model_instance></plate></config>`;
  const project = JSON.stringify({ filament_colour: ['#000000FF', '#FF0000FF', '#808080FF', '#FFFFFFFF'] });
  const r = load3MF(make3MF(main, { '3D/Objects/object_1.model': sub, 'Metadata/model_settings.config': settings, 'Metadata/project_settings.config': project }), 'x');
  assert(r.colors.join() === '#000000,#ff0000,#808080,#ffffff', 'cores ' + r.colors);
  assert(r.parts.length === 3, 'peças: ' + r.parts.length);
  const by = Object.fromEntries(r.parts.map((p) => [p.name, p]));
  assert(by.Casca && by['Botão'] && by.Cinza, 'nomes ' + r.parts.map((p) => p.name));
  assert(by.Casca.filament === 4, 'peça sem extruder herda o do objeto: ' + by.Casca.filament);
  assert(by['Botão'].filament === 2, 'extruder da peça: ' + by['Botão'].filament);
  assert(by.Cinza.filament === 3, 'outro objeto: ' + by.Cinza.filament);
  assert(r.parts.every((p) => !p.paint), 'face_property não vira pintura');
  assert(by.Casca.plate === 1 && by['Botão'].plate === 1 && by.Cinza.plate === 2, 'mesas ' + r.parts.map((p) => p.plate));
  assert(near(by['Botão'].positions[0], 170), 'transformação do componente: x=' + by['Botão'].positions[0]);
});

test('3MF Bambu: modificador é ignorado', () => {
  const main = `<?xml version="1.0"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>
    <object id="1" type="model">${TETRA.replace(/PAINT\d/g, '')}</object>
    <object id="3" type="model">${TETRA.replace(/PAINT\d/g, '')}</object>
    <object id="2" type="model"><components><component objectid="1"/><component objectid="3"/></components></object>
    </resources><build><item objectid="2"/></build></model>`;
  const settings = '<config><object id="2"><part id="1" subtype="normal_part"/><part id="3" subtype="modifier_part"/></object></config>';
  const r = load3MF(make3MF(main, { 'Metadata/model_settings.config': settings }), 'x');
  assert(r.parts.length === 1, 'peças: ' + r.parts.length);
});

test('3MF padrão: basematerials vira filamento; unidade em polegadas', () => {
  const main = `<?xml version="1.0"?><model unit="inch" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>
    <basematerials id="5"><base name="a" displaycolor="#112233FF"/><base name="b" displaycolor="#445566FF"/></basematerials>
    <object id="1" type="model" pid="5" pindex="0">${TETRA.replace('PAINT0', 'pid="5" p1="1"').replace('PAINT2', '')}</object>
    </resources><build><item objectid="1"/></build></model>`;
  const r = load3MF(make3MF(main), 'x');
  const p = r.parts[0];
  // As cores viram filamentos na ordem em que aparecem nos triângulos
  assert(r.colors.join() === '#445566,#112233', 'cores ' + r.colors);
  assert(p.paint && [...p.paint.fil].sort().join() === '1,2,2,2', 'filamentos');
  const maxX = Math.max(...p.positions.filter((_, i) => i % 3 === 0));
  assert(near(maxX, 254, 1e-3), 'polegada -> mm: ' + maxX);
});

// --- Geometria (worker / manifold) ----------------------------------------------

const cube = (s) => {
  const v = [];
  for (const z of [0, s]) for (const y of [0, s]) for (const x of [0, s]) v.push(x, y, z);
  const f = [0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5];
  return { positions: new Float32Array(v), indices: new Uint32Array(f), paint: null };
};

test('3MF Flash Studio (Orca-Flashforge): prefixo slic3rpe sem declaração e texto gravado (peça negativa)', async () => {
  // Como um projeto real do Flash Studio 2.4.2: o model_settings.config usa <slic3rpe:shape>/<slic3rpe:text> sem
  // xmlns:slic3rpe (o navegador recusava o XML e se perdiam nomes, filamentos, mesas e o tipo das peças)
  const meshXml = (m, dx = 0, dy = 0, dz = 0) => {
    const P = m.positions, I = m.indices;
    let v = '', t = '';
    for (let i = 0; i < P.length; i += 3) v += `<vertex x="${P[i] + dx}" y="${P[i + 1] + dy}" z="${P[i + 2] + dz}"/>`;
    for (let i = 0; i < I.length; i += 3) t += `<triangle v1="${I[i]}" v2="${I[i + 1]}" v3="${I[i + 2]}"/>`;
    return `<mesh><vertices>${v}</vertices><triangles>${t}</triangles></mesh>`;
  };
  const sub = `<?xml version="1.0"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>
    <object id="1" type="model">${meshXml(cube(10))}</object>
    <object id="2" type="model">${meshXml(cube(4), 3, 3, 8)}</object></resources><build/></model>`;
  const main = `<?xml version="1.0"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" requiredextensions="p">
    <metadata name="Application">BambuStudio-02.06.00.51</metadata><resources>
    <object id="5" type="model"><components>
      <component p:path="/3D/Objects/Lid.model" objectid="1"/><component p:path="/3D/Objects/Lid.model" objectid="2"/></components></object>
    <object id="7" type="model"><components><component p:path="/3D/Objects/Lid.model" objectid="1"/></components></object>
    </resources><build><item objectid="5" transform="1 0 0 0 1 0 0 0 1 100 100 0"/><item objectid="7" transform="1 0 0 0 1 0 0 0 1 400 100 0"/></build></model>`;
  const settings = `<?xml version="1.0" encoding="UTF-8"?>
<config>
  <object id="5"><metadata key="name" value="PLA Lid"/><metadata key="extruder" value="4"/>
    <part id="1" subtype="normal_part"><metadata key="name" value="Lid_50_v2.stl"/></part>
    <part id="2" subtype="negative_part"><metadata key="name" value="PLA"/>
   <slic3rpe:shape scale="2.2e-06" depth="1" use_surface="1" transform="1 0 0 0 1 0 0 0 1 0 0 0" />
   <slic3rpe:text text="PLA" style_name="NORMAL" line_height="4.6" horizontal="center" vertical="middle" />
    </part></object>
  <object id="7"><metadata key="name" value="Lid"/><metadata key="extruder" value="2"/>
    <part id="1" subtype="normal_part"><metadata key="name" value="Lisa"/></part></object>
  <plate><metadata key="plater_id" value="1"/><model_instance><metadata key="object_id" value="7"/></model_instance></plate>
  <plate><metadata key="plater_id" value="2"/><model_instance><metadata key="object_id" value="5"/></model_instance></plate>
</config>`;
  const project = JSON.stringify({ filament_colour: ['#24E4A0', '#A341F7', '#000000', '#D5C5A1'], printer_model: 'Flashforge Creator 5 Pro' });
  const r = load3MF(make3MF(main, { '3D/Objects/Lid.model': sub, 'Metadata/model_settings.config': settings, 'Metadata/project_settings.config': project }), 'x');
  assert(r.parts.length === 2, 'a peça negativa não vira peça: ' + r.parts.map((p) => p.name));
  const [lid, plain] = r.parts;
  assert(lid.name === 'Lid_50_v2.stl' && plain.name === 'Lisa', 'nomes ' + r.parts.map((p) => p.name));
  assert(lid.filament === 4 && plain.filament === 2, 'filamentos ' + r.parts.map((p) => p.filament));
  assert(lid.plate === 2 && plain.plate === 1, 'mesas ' + r.parts.map((p) => p.plate));
  assert(lid.negatives?.length === 1 && !plain.negatives, 'negativa só na peça do mesmo objeto');
  const v = await run('validate', { mesh: { positions: lid.positions, indices: lid.indices }, negatives: lid.negatives });
  assert(v.carved && near(v.volume, 1000 - 4 * 4 * 2, 1e-2), 'gravado: volume ' + v.volume);
  const w = await run('validate', { mesh: { positions: plain.positions, indices: plain.indices } });
  assert(!w.carved && near(w.volume, 1000, 1e-2), 'sem negativa: volume ' + w.volume);
});

test('importação: erro de cada tipo vira mensagem com causa e o que tentar', async () => {
  const file = { name: 'boneco.3mf', size: 21.8 * 1024 * 1024 };
  const kinds = [
    [new RangeError('Array buffer allocation failed'), 'memory'],
    [Object.assign(new Error('O processamento parou'), { fatal: true }), 'memory'],
    [new Error('invalid zip data'), 'corrupt'],
    [new Error('Nenhuma geometria encontrada no 3MF.'), 'corrupt'],
    [new Error('algo estranho'), 'other'],
  ];
  for (const [err, kind] of kinds) {
    const r = explainImportError(err, file);
    assert(r.kind === kind, `${err.message}: ${r.kind} ≠ ${kind}`);
    assert(r.text.includes('boneco.3mf') && r.text.includes('não foi alterada'), 'texto: ' + r.text);
  }
  assert(explainImportError(new RangeError('x'), file).text.includes('21,8 MB'), 'tamanho no aviso de memória');
  // Formato não suportado e arquivo corrompido, pelo leitor de verdade
  let e1 = null;
  try { await loadFile(new File(['oi'], 'nota.txt')); } catch (err) { e1 = err; }
  assert(e1 && explainImportError(e1, { name: 'nota.txt' }).kind === 'format', 'txt: ' + e1?.message);
  let e2 = null;
  try { await loadFile(new File([new Uint8Array([80, 75, 3, 4, 1, 2, 3])], 'quebrado.3mf')); } catch (err) { e2 = err; }
  assert(e2 && explainImportError(e2, { name: 'quebrado.3mf' }).kind === 'corrupt', '3mf quebrado: ' + e2?.message);
  let e3 = null;
  try { await loadFile(new File([new Uint8Array(84)], 'vazio.stl')); } catch (err) { e3 = err; }
  assert(e3 && explainImportError(e3, { name: 'vazio.stl' }).kind === 'corrupt', 'stl vazio: ' + e3?.message);
  // Aviso de memória só para arquivo grande
  assert(memoryHint({ name: 'a.3mf', size: BIG_FILE + 1 }) && !memoryHint({ name: 'b.3mf', size: 1000 }), 'aviso de memória');
});

test('worker: depois de abortar (memória), a chamada falha como fatal e o próximo pedido funciona', async () => {
  let err = null;
  try { await run('crashTest'); } catch (e) { err = e; }
  assert(err?.fatal, 'erro fatal: ' + err?.message);
  const r = await run('validate', { mesh: cube(10) });
  assert(near(r.volume, 1000, 1e-3), 'worker novo funciona: ' + r.volume);
});

test('3MF: cópias do mesmo objeto (vários <item>) entram todas e são contadas', () => {
  const main = `<?xml version="1.0"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>
    <object id="1" type="model">${TETRA.replace(/PAINT\d/g, '')}</object></resources><build>
    ${[0, 1, 2, 3, 4, 5].map((i) => `<item objectid="1" transform="1 0 0 0 1 0 0 0 1 ${i * 20} 0 0"/>`).join('')}</build></model>`;
  const settings = '<config><object id="1"><metadata key="name" value="Boneco"/></object></config>';
  const r = load3MF(make3MF(main, { 'Metadata/model_settings.config': settings }), 'x');
  assert(r.parts.length === 6, 'peças: ' + r.parts.length);
  assert(r.copies.length === 1 && r.copies[0].count === 6 && r.copies[0].imported === 6 && r.copies[0].name === 'Boneco', 'cópias ' + JSON.stringify(r.copies));
});

test('3MF do Bambu: cópias listadas só nas mesas (1 <item>, 6 model_instance) são contadas e avisadas', () => {
  const main = `<?xml version="1.0"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>
    <object id="1" type="model">${TETRA.replace(/PAINT\d/g, '')}</object></resources><build><item objectid="1"/></build></model>`;
  const inst = [0, 1, 2, 3, 4, 5].map((i) => `<model_instance><metadata key="object_id" value="1"/><metadata key="instance_id" value="${i}"/></model_instance>`).join('');
  const settings = `<config><object id="1"><metadata key="name" value="snowman 3d model.stl"/></object>
    <plate><metadata key="plater_id" value="1"/>${inst}</plate></config>`;
  const r = load3MF(make3MF(main, { 'Metadata/model_settings.config': settings }), 'x');
  assert(r.parts.length === 1, 'peças: ' + r.parts.length);
  assert(r.copies.length === 1 && r.copies[0].count === 6 && r.copies[0].imported === 1, 'cópias ' + JSON.stringify(r.copies));
});

test('worker: cubo é malha fechada', async () => {
  const r = await run('validate', { mesh: cube(10) });
  assert(near(r.volume, 1000, 1e-3), 'volume ' + r.volume);
});

test('worker: corte em Z gera duas metades', async () => {
  const { parts: r } = await run('cut', { part: cube(10), normal: [0, 0, 1], offset: 4, conn: { enabled: false } });
  assert(r.length === 2, 'peças ' + r.length);
});

test('worker: ajustar 100 mm numa mesa de 40 mm gera 3×3×3 blocos', async () => {
  const r = await run('fit', { part: cube(100), bed: [40, 40, 40], margin: 0, allowRotate: false, conn: { enabled: false } });
  assert(r.counts.join() === '3,3,3', 'contagem ' + r.counts);
  assert(r.parts.length === 27, 'peças ' + r.parts.length);
});

test('worker: ajustar em blocos: nenhum pino é atravessado por outro corte, e os pinos editados na prévia valem', async () => {
  const args = { part: cube(100), bed: [60, 60, 60], margin: 0, allowRotate: false, conn: { enabled: true, kind: 'dowel', shape: 'cyl', style: 'prism', diameter: 5, length: 12, tolerance: 0.15, wall: 2, perArea: 0 } };
  const vol = async (r) => { let v = 0; for (const p of r.parts) if (!p.pin) { const c = await run('validate', { mesh: p }); assert(!c.repair, 'bloco fechado'); v += c.volume; } return v; };
  const auto = await run('fit', args);
  assert(auto.parts.filter((p) => !p.pin).length === 8 && auto.cutsWithoutPins === 0, 'blocos');
  // Eixo do pino = eixo do próprio corte (x, y ou z = 50); nos outros dois, longe de 50
  for (const s of auto.pinSites) s.p.forEach((v, k) => assert(Math.abs(s.n[k]) > 0.5 ? near(v, 50, 0.01) : Math.abs(v - 50) > s.r + 1, `pino no meio de outro corte: ${s.p}`));
  const plan = await run('fitplan', args);
  assert(plan.pieces.length === 8 && plan.joints.length === 12 && plan.joints.every((j) => j.specs.length && j.face.length), `divisas ${plan.joints.length}`);
  const lists = plan.joints.map((j) => j.specs);
  const j = plan.joints[0], mid = [j.face, j.face, j.face].map((f, k) => { let s = 0; for (let i = k; i < f.length; i += 3) s += f[i]; return s / (f.length / 3); });
  const ok = await run('jointCheck', { joint: 0, pins: lists[0] });
  assert(ok.pins.every((q) => !q.issues.length), 'automáticos sem problema: ' + JSON.stringify(ok.pins.map((q) => q.issues)));
  // Encostado no canto: a parede do bloco é a do corte vizinho, não a da peça inteira
  const edge = await run('pinCheck', { joint: 0, pin: { ...lists[0][0], p: [50, 49, 25] } });
  assert(edge.issues.some((q) => q.type === 'face'), 'pino em cima do corte vizinho: ' + JSON.stringify(edge.issues));
  const same = await vol(auto);
  const cut = await run('fit', { ...args, plan: plan.plan, pins: lists });
  assert(cut.pins === auto.pins && near(await vol(cut), same, 0.5), 'prévia sem mexer = automático');
  // Um pino preso de 8 mm no meio da primeira divisa e nenhum nas outras; a prévia já foi usada: refaz as contas
  const pins = lists.map((_, i) => (i ? [] : [{ ...lists[0][0], p: mid, kind: 'plug', male: 'up', size: 8, up: 5, down: 5 }]));
  const one = await run('fit', { ...args, plan: plan.plan, pins });
  assert(one.pins === 1 && one.parts.length === 8 && one.cutsWithoutPins === 0, `pinos ${one.pins}, peças ${one.parts.length}`);
  const c = Math.PI, want = 1e6 + c * 16 * 5 - c * 4.15 ** 2 * 5.3;
  assert(near(await vol(one), want, 6), `volume ${await vol(one)} (esperado ${want})`);
  // Cabe na mesa: não há divisa
  assert((await run('fitplan', { ...args, bed: [200, 200, 200] })).joints.length === 0, 'cabe');
});

test('worker: pinos soltos geram furos e peças de pino', async () => {
  const conn = { enabled: true, mode: 'separate', diameter: 5, length: 10, tolerance: 0.2, wall: 2 };
  const { parts: r } = await run('cut', { part: cube(40), normal: [1, 0, 0], offset: 20, conn });
  const pins = r.filter((x) => x.pin);
  assert(pins.length >= 1, 'sem pinos');
  const vol = await run('validate', { mesh: r[0] });
  assert(vol.volume < 20 * 40 * 40 - 50, 'furo não foi feito: ' + vol.volume);
});

test('worker: furos dos pinos ficam inteiros dentro do material (não vazam)', async () => {
  // Peça de exemplo cortada em X no meio: cada furo deve remover o volume completo do cilindro
  const ex = await run('example');
  const conn = { enabled: true, mode: 'separate', diameter: 5, length: 12, tolerance: 0.2, wall: 2 };
  const { parts, pins } = await run('cut', { part: ex, normal: [1, 0, 0], offset: 10, conn });
  assert(pins >= 1, 'nenhum pino');
  const orig = (await run('validate', { mesh: ex })).volume;
  let sum = 0;
  for (const h of parts.filter((x) => !x.pin)) sum += (await run('validate', { mesh: h })).volume;
  const expected = pins * Math.PI * 2.7 * 2.7 * 12.8;
  const removed = orig - sum;
  assert(Math.abs(removed - expected) < expected * 0.03, `removido ${removed.toFixed(0)} != esperado ${expected.toFixed(0)}`);
});

test('worker: formatos de pino têm o volume certo (cilindro, quadrado, triângulo)', async () => {
  const ex = await run('example');
  const expected = { cyl: Math.PI * 2.5 * 2.5 * 12, sq: 5 * 5 * 12, tri: 3 * Math.sqrt(3) * 2.5 * 2.5 * 12 };
  for (const shape of Object.keys(expected)) {
    const conn = { enabled: true, mode: 'separate', shape, diameter: 5, length: 12, tolerance: 0.2, wall: 2 };
    const { parts } = await run('cut', { part: ex, normal: [1, 0, 0], offset: 10, conn });
    const pin = parts.find((p) => p.pin);
    assert(pin, `${shape}: sem pino`);
    const v = (await run('validate', { mesh: pin })).volume;
    assert(Math.abs(v - expected[shape]) < expected[shape] * 0.02, `${shape}: volume ${v.toFixed(1)} != ${expected[shape].toFixed(1)}`);
  }
});

test('worker: pirâmide vira pino fixo (sem peça solta)', async () => {
  const ex = await run('example');
  const conn = { enabled: true, mode: 'separate', shape: 'pyr', diameter: 6, length: 12, tolerance: 0.2, wall: 2 };
  const r = await run('cut', { part: ex, normal: [1, 0, 0], offset: 10, conn });
  assert(r.pins >= 1 && !r.parts.some((p) => p.pin), 'pirâmide deveria ser fixa');
});

test('worker: número da junta é gravado nas duas faces', async () => {
  const ex = await run('example');
  const vol = async (parts) => { let s = 0; for (const p of parts) s += (await run('validate', { mesh: p })).volume; return s; };
  const plain = await run('cut', { part: ex, normal: [1, 0, 0], offset: 10, conn: { enabled: false, labels: false } });
  const lab = await run('cut', { part: ex, normal: [1, 0, 0], offset: 10, joint: 18, conn: { enabled: false, labels: true } });
  assert(lab.joints === 1, 'junta não gravada');
  const removed = (await vol(plain.parts)) - (await vol(lab.parts));
  assert(removed > 10 && removed < 200, `volume gravado ${removed.toFixed(1)} mm³ fora do esperado`);
});

test('worker: peça de teste de folga tem um furo por folga', async () => {
  const r = await run('testpiece', { shape: 'cyl', diameter: 5, length: 12, from: 0.1, to: 0.3, step: 0.1 });
  assert(r.tolerances.join() === '0.1,0.2,0.3', 'folgas ' + r.tolerances);
  assert(r.parts.length === 2 && r.parts[1].pin, 'barra + pino');
  const v = await run('validate', { mesh: r.parts[0] });
  assert(v.volume > 0, 'barra vazia');
});

test('worker: corte inclinado usa a normal certa', async () => {
  const n = [1, 0, 1].map((v) => v / Math.SQRT2);
  const { parts: r } = await run('cut', { part: cube(10), normal: n, offset: 10 / Math.SQRT2, conn: { enabled: false } });
  assert(r.length === 2);
  const v0 = (await run('validate', { mesh: r[0] })).volume;
  assert(near(v0, 500, 1e-2), 'metade do volume: ' + v0);
});

test('worker: dividir por cor', async () => {
  const ex = await run('example');
  const { parts: r } = await run('colorsplit', { part: ex, depth: 1.5 });
  assert(r.length === 3, 'cores ' + r.length);
  const vols = await Promise.all(r.map((x) => run('validate', { mesh: x }).then((v) => v.volume)));
  const total = (await run('validate', { mesh: ex })).volume;
  const sum = vols.reduce((a, b) => a + b, 0);
  assert(near(sum, total, total * 1e-3), `soma dos volumes ${sum} != ${total}`);
});

test('dividir por cor ignora manchas desprezíveis (triângulos que ficaram sem pintar)', async () => {
  // Cubo de 20 mm todo na cor 2, menos um triângulo minúsculo na cor 1
  const c = cube(20);
  const flat = [];
  for (let i = 0; i < c.indices.length; i++) flat.push(...c.positions.subarray(c.indices[i] * 3, c.indices[i] * 3 + 3));
  flat.push(0, 0, 20, 0.5, 0, 20, 0, 0.5, 20); // 0,125 mm² no topo
  const fil = new Uint8Array(13).fill(2);
  fil[12] = 1;
  const ok = await run('colorsplit', { part: { ...c, paint: { tris: new Float32Array(flat), fil } }, depth: 1 }).then(() => false, (e) => e.message);
  assert(ok && ok.includes('uma cor só'), 'deveria recusar: ' + ok);
});

test('reparo de topologia: aresta com 3 triângulos e furo', () => {
  const c = cube(10);
  // tira um triângulo (abre um furo) e duplica outro com orientação invertida (aresta usada 3x)
  const idx = Array.from(c.indices);
  idx.splice(0, 3);
  idx.push(idx[3], idx[5], idx[4]);
  const r = repairTopology({ positions: c.positions, indices: new Uint32Array(idx) });
  assert(r.ok, 'não consertou');
  assert(r.filled > 0, 'não fechou buraco');
});

test('leitor rápido de malha 3MF: atributos em qualquer ordem', () => {
  const r = parseMeshBody(`<vertices><vertex z="3" x="1" y="2"/><vertex x="4" y="5" z="6"/><vertex x="7" y="8" z="9"/></vertices>
    <triangles><triangle paint_color="4" v3="2" v1="0" v2="1"/><triangle v1="2" v2="1" v3="0" pid="7" p1="1"/></triangles>`);
  assert(Array.from(r.pos).join() === '1,2,3,4,5,6,7,8,9', 'vértices ' + Array.from(r.pos));
  assert(Array.from(r.idx).join() === '0,1,2,2,1,0', 'triângulos');
  assert(r.paint[0] === '4' && r.hasPaint && r.pid[1] === '7' && r.p1[1] === '1', 'atributos');
});

test('exportar 3MF e reabrir: peças, cores e posição na mesa', async () => {
  const parts = [{ ...cube(10), name: 'a', filament: 1 }, { ...cube(20), name: 'b', filament: 2 }];
  const { bytes, plates } = build3MF(parts, [{ color: '#ff0000' }, { color: '#00ff00' }], [100, 100, 100], 'teste');
  assert(plates === 1, 'mesas ' + plates);
  const r = load3MF(bytes.buffer, 'teste');
  assert(r.parts.length === 2, 'peças ' + r.parts.length);
  assert(r.parts[1].filament === 2, 'filamento da peça b: ' + r.parts[1].filament);
  for (const p of r.parts) {
    const zs = p.positions.filter((_, i) => i % 3 === 2);
    assert(near(Math.min(...zs), 0, 1e-4), 'apoiada em z=0');
  }
});

test('STL binário tem o tamanho certo', () => {
  const stl = toSTL({ ...cube(10) });
  assert(stl.length === 84 + 12 * 50, 'bytes ' + stl.length);
});

// --- Malha e transformações (fase A) ---------------------------------------------------

test('diagnóstico: cubo fechado sem defeitos; sem 1 triângulo mostra 3 bordas abertas', () => {
  const c = cube(10);
  const ok = meshReport(c.positions, c.indices);
  assert(ok.openEdges === 0 && ok.nonManifoldEdges === 0 && ok.flippedEdges === 0 && ok.pieces === 1, JSON.stringify(ok));
  const broken = meshReport(c.positions, c.indices.slice(3));
  assert(broken.openEdges === 3 && broken.openSegments.length === 18, 'bordas ' + broken.openEdges);
});

test('worker: remover pedaços pequenos mantém só o grande', async () => {
  const big = cube(20), small = cube(1);
  const off = big.positions.length / 3;
  const positions = new Float32Array([...big.positions, ...small.positions.map((v, i) => v + (i % 3 === 0 ? 50 : 0))]);
  const indices = new Uint32Array([...big.indices, ...small.indices.map((i) => i + off)]);
  const r = await run('cleanup', { part: { positions, indices }, minVolume: 5 });
  assert(r.removed === 1 && r.kept === 1, `removidos ${r.removed}`);
});

test('worker: simplificar reduz triângulos e mantém malha fechada', async () => {
  const ex = await run('example');
  const r = await run('simplify', { part: ex, keepPercent: 30 });
  assert(r.after < r.before * 0.5, `${r.before} → ${r.after}`);
  const v = await run('validate', { mesh: r });
  assert(v.volume > 0, 'malha inválida');
});

test('transformações: girar 90°, deitar na face e organizar sem sobrepor', async () => {
  const c = cube(10);
  const tall = { positions: c.positions.map((v, i) => (i % 3 === 2 ? v * 3 : i % 3 === 1 ? v * 2 : v)), indices: c.indices, paint: null };
  const rot = applyAroundCenter(tall, rotationMatrix(1, 90));
  const b = bbox(rot.positions);
  assert(Math.abs(b.size[0] - 30) < 1e-3 && Math.abs(b.min[2]) < 1e-6, 'giro Y: ' + b.size);
  const m = alignDownMatrix([0, 1, 0]);
  assert(Math.abs(m[5]) < 1e-9 && Math.abs(m[6] + 1) < 1e-9, 'alinhar +Y para baixo: ' + m.slice(4, 7));
  const n = await run('layflat', { part: rot });
  assert(Math.abs(Math.abs(n.normal[2]) - 1) < 1e-6, 'melhor face deveria ser horizontal: ' + n.normal);
  const { parts, plates } = arrangeOnBed([tall, tall, tall, tall], [50, 50, 40], 2);
  const boxes = parts.map((p) => bbox(p.positions));
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const A = boxes[i], B = boxes[j];
    const overlap = A.min[0] < B.max[0] - 1e-6 && B.min[0] < A.max[0] - 1e-6 && A.min[1] < B.max[1] - 1e-6 && B.min[1] < A.max[1] - 1e-6;
    assert(!overlap, `peças ${i} e ${j} sobrepostas`);
  }
  assert(plates === 1, 'deveria caber em 1 mesa: ' + plates);
});
/**
 * Malha fechada feita de células de uma grade (xs × ys × zs): `filled(i, j, k)` diz quais células são cheias.
 * Gera só as faces entre célula cheia e vazia, com vértices compartilhados: dá peças côncavas sem manifold.
 */
function cellMesh(xs, ys, zs, filled) {
  const nx = xs.length - 1, ny = ys.length - 1, nz = zs.length - 1;
  const full = (i, j, k) => i >= 0 && j >= 0 && k >= 0 && i < nx && j < ny && k < nz && filled(i, j, k);
  const positions = [], indices = [], ids = new Map();
  const vid = (i, j, k) => {
    const key = `${i},${j},${k}`;
    if (!ids.has(key)) { ids.set(key, positions.length / 3); positions.push(xs[i], ys[j], zs[k]); }
    return ids.get(key);
  };
  const quad = (a, b, c, d) => indices.push(a, b, c, a, c, d);
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) for (let k = 0; k < nz; k++) {
    if (!full(i, j, k)) continue;
    if (!full(i - 1, j, k)) quad(vid(i, j, k), vid(i, j, k + 1), vid(i, j + 1, k + 1), vid(i, j + 1, k));
    if (!full(i + 1, j, k)) quad(vid(i + 1, j, k), vid(i + 1, j + 1, k), vid(i + 1, j + 1, k + 1), vid(i + 1, j, k + 1));
    if (!full(i, j - 1, k)) quad(vid(i, j, k), vid(i + 1, j, k), vid(i + 1, j, k + 1), vid(i, j, k + 1));
    if (!full(i, j + 1, k)) quad(vid(i, j + 1, k), vid(i, j + 1, k + 1), vid(i + 1, j + 1, k + 1), vid(i + 1, j + 1, k));
    if (!full(i, j, k - 1)) quad(vid(i, j, k), vid(i, j + 1, k), vid(i + 1, j + 1, k), vid(i + 1, j, k));
    if (!full(i, j, k + 1)) quad(vid(i, j, k + 1), vid(i + 1, j, k + 1), vid(i + 1, j + 1, k + 1), vid(i, j + 1, k + 1));
  }
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices), paint: null };
}
/** Pote aberto em cima: 40 × 40 × 20 mm, fundo e paredes de 2 mm. */
const openBox = () => cellMesh([0, 2, 38, 40], [0, 2, 38, 40], [0, 2, 20], (i, j, k) => k === 0 || i !== 1 || j !== 1);

test('deitar: pote aberto apoia no fundo; de boca para baixo avisa pouco apoio', async () => {
  const box = openBox();
  const v = await run('validate', { mesh: box });
  assert(near(v.volume, 40 * 40 * 20 - 36 * 36 * 18, 1), 'pote fechado? volume ' + v.volume);
  const down = measureFace(box.positions, box.indices, [0, 0, -1], 1600);
  const mouth = measureFace(box.positions, box.indices, [0, 0, 1], 1600);
  assert(near(down.contact, 1600, 1) && near(down.overhang, 0, 1e-6) && near(down.height, 20, 1e-4), 'fundo: ' + JSON.stringify(down));
  assert(near(mouth.contact, 40 * 40 - 36 * 36, 1), 'boca para baixo só a borda encosta: ' + mouth.contact);
  assert(near(mouth.overhang, 36 * 36, 1), 'boca para baixo: o fundo fica no ar ' + mouth.overhang);
  assert(!weakSupport(down) && weakSupport(mouth), 'aviso de pouco apoio só de boca para baixo');
  const ranked = rankFaces(box.positions, box.indices, [{ normal: [0, 0, 1], area: 1600 }, { normal: [1, 0, 0], area: 800 }, { normal: [0, 0, -1], area: 1600 }]);
  assert(ranked[0].normal[2] < -0.999, 'melhor face deveria ser o fundo: ' + ranked[0].normal);
  // No worker: as candidatas vêm do fecho convexo (fundo e boca têm a mesma área nele; antes era empate)
  const r = await run('layflat', { part: box });
  assert(r.normal[2] < -0.999, 'worker: melhor face deveria ser o fundo: ' + r.normal);
  assert(r.options.length >= 3 && r.options.some((o) => o.normal[2] > 0.999 && weakSupport(o)), 'opção de boca para baixo com aviso');
  // Em pé (de lado): toca só a parede, 40 × 20 mm, sem suporte (as paredes ficam a 90°)
  const side = r.options.find((o) => Math.abs(o.normal[0]) > 0.999);
  assert(side && near(side.contact, 800, 1) && near(side.height, 40, 1e-4), 'de lado: ' + JSON.stringify(side));
});

test('organizar: margem da borda separada do espaço entre peças', () => {
  const bed = [100, 100, 100];
  const r = arrangeOnBed([cube(20), cube(20), cube(20)], bed, 2, true, 0, 10);
  const bs = r.parts.map((p) => bbox(p.positions)).sort((a, b) => a.min[0] - b.min[0]);
  assert(near(bs[0].min[0], -50 + 10, 1e-4) && near(bs[0].min[1], -50 + 10, 1e-4), 'margem da borda: ' + bs[0].min);
  assert(near(bs[1].min[0] - bs[0].max[0], 2, 1e-4), 'espaço entre peças: ' + (bs[1].min[0] - bs[0].max[0]));
  assert(r.plates === 1, 'mesas ' + r.plates);
  // 4ª peça: 10 + 3·20 + 2·2 = 74 e mais 20 + 10 de margem passaria de 100 → nova fileira
  const r4 = arrangeOnBed([cube(20), cube(20), cube(20), cube(20)], bed, 2, true, 0, 10);
  const ys = new Set(r4.parts.map((p) => Math.round(bbox(p.positions).min[1])));
  assert(ys.size === 2, 'quarta peça deveria ir para a segunda fileira: ' + [...ys]);
  // Sem margem informada, a borda usa o espaço (como antes)
  const old = arrangeOnBed([cube(20)], bed, 5);
  assert(near(bbox(old.parts[0].positions).min[0], -45, 1e-4), 'padrão antigo');
});
// --- Pintura no app (fase B) ------------------------------------------------------------

const areaOf = (paint) => {
  const m = paintAreas(paint);
  return (f) => m.get(f) || 0;
};

test('pincel: área pintada cresce, aproxima o círculo e a área total não muda', () => {
  const c = cube(20);
  const ed = new PaintEditor(paintFromMesh(c.positions, c.indices, 1));
  const n0 = ed.n;
  const r1 = ed.brush([10, 10, 20], 3, 2); // centro do topo, raio 3 mm
  assert(r1.changed > 0 && r1.split, 'deveria subdividir e pintar');
  const a1 = areaOf(ed.toPaint())(2);
  assert(Math.abs(a1 - Math.PI * 9) / (Math.PI * 9) < 0.15, `área ${a1.toFixed(2)} longe de π·3² = ${(Math.PI * 9).toFixed(2)}`);
  ed.brush([14, 10, 20], 3, 2);
  const p = ed.toPaint();
  const a2 = areaOf(p)(2);
  assert(a2 > a1 * 1.3, `a segunda pincelada deveria aumentar a área: ${a1} -> ${a2}`);
  const total = areaOf(p)(1) + a2;
  assert(near(total, 2400, 1e-2), 'área total ' + total);
  assert(ed.n > n0, 'triângulos ' + ed.n);
  // Reagrupar o miolo do traço: menos triângulos, mesmas áreas por cor
  const nFine = ed.n;
  assert(ed.coarsen() > 0 && ed.n < nFine, `reagrupar: ${nFine} -> ${ed.n}`);
  const pc = ed.toPaint();
  assert(near(areaOf(pc)(2), a2, 1e-3) && near(areaOf(pc)(1) + areaOf(pc)(2), 2400, 1e-2), 'reagrupar mudou a área');
  // Apagar volta para a cor do corpo
  ed.brush([10, 10, 20], 10, 1);
  assert(areaOf(ed.toPaint())(2) < a2, 'apagar deveria reduzir a área');
});

test('preencher por ângulo: no cubo, pinta só a face clicada (30°) ou tudo (100°)', () => {
  const c = cube(10);
  const ed = new PaintEditor(paintFromMesh(c.positions, c.indices, 1));
  ed.brush([5, 5, 10], 1, 1); // subdivide o topo sem mudar a cor (junções em T)
  ed.brush([5, 5, 10], 1, 3);
  const seed = ed.nearest([2, 2, 10]);
  ed.fillByAngle(seed, 30, 2);
  const a = areaOf(ed.toPaint());
  assert(near(a(2), 100, 1e-3) && a(3) === 0, `topo: cor 2 = ${a(2)}, cor 3 = ${a(3)}`);
  ed.fillByAngle(seed, 100, 2);
  assert(near(areaOf(ed.toPaint())(2), 600, 1e-3), 'tudo ' + areaOf(ed.toPaint())(2));
});

test('faixa de altura: pinta exatamente entre Z1 e Z2', () => {
  const c = cube(10);
  const ed = new PaintEditor(paintFromMesh(c.positions, c.indices, 1));
  ed.heightRange(2, 5, 4);
  const a = areaOf(ed.toPaint());
  assert(near(a(4), 4 * 10 * 3, 1e-3), 'faixa ' + a(4));
  assert(near(a(1) + a(4), 600, 1e-3), 'total ' + (a(1) + a(4)));
});

test('pintura feita no app divide por cor no worker', async () => {
  const c = cube(20);
  const ed = new PaintEditor(paintFromMesh(c.positions, c.indices, 1));
  ed.heightRange(15, 20, 2); // tampa de 5 mm com o topo
  const r = await run('colorsplit', { part: { ...c, paint: ed.toPaint() }, depth: 1 });
  assert(r.parts.length === 2, 'peças ' + r.parts.length);
});

test('dividir só a região clicada: 2 manchas da mesma cor, sai 1 peça nova', async () => {
  const c = cube(20);
  const ed = new PaintEditor(paintFromMesh(c.positions, c.indices, 1));
  ed.brush([5, 5, 20], 3, 2);   // mancha A no topo
  ed.brush([15, 15, 20], 3, 2); // mancha B no topo, separada de A
  ed.coarsen();
  const region = ed.regionOf(ed.nearest([5, 5, 20]));
  let areaA = 0;
  for (const i of region) areaA += ed.area(i);
  const areaAll = areaOf(ed.toPaint())(2);
  assert(areaA > 20 && areaA < areaAll * 0.6, `região ${areaA} de ${areaAll}`);
  assert(ed.outline(region).length > 0, 'contorno vazio');
  const r = await run('colorsplit', { part: { ...c, paint: ed.toPaint() }, depth: 1, region });
  assert(r.parts.length === 2, 'peças ' + r.parts.length);
  const [rest, piece] = r.parts;
  assert(piece.filament === 2 && !piece.paint, 'a peça nova tem a cor 2');
  // O resto continua com a mancha B pintada (para dividir depois)
  assert(near(areaOf(rest.paint)(2), areaAll - areaA, 1e-3), 'pintura do resto ' + areaOf(rest.paint)(2));
  const [vr, vp] = await Promise.all(r.parts.map((x) => run('validate', { mesh: x }).then((v) => v.volume)));
  assert(near(vr + vp, 8000, 0.5), `soma dos volumes ${vr + vp}`);
  assert(near(vp, areaA * 1, areaA * 0.15), `volume da peça ${vp} ≈ área × profundidade ${areaA}`);
});

const vol = (m) => run('validate', { mesh: m }).then((v) => v.volume);
const topPainted = (s, fil = 2) => {
  const c = cube(s);
  const ed = new PaintEditor(paintFromMesh(c.positions, c.indices, 1));
  ed.fillByAngle(ed.nearest([s / 2, s / 2, s]), 10, fil);
  return { ...c, paint: ed.toPaint() };
};

test('encaixe com folga: vão = área × folga (topo inteiro do cubo)', async () => {
  const part = topPainted(20);
  const r = await run('colorsplit', { part, depth: 1, gap: 0.3 });
  assert(r.parts.length === 2, 'peças ' + r.parts.length);
  const [vb, vc] = await Promise.all(r.parts.map(vol));
  assert(near(vc, 400, 0.5), 'peça de cor ' + vc);
  const gapVol = 8000 - vb - vc;
  assert(near(gapVol, 400 * 0.3, 0.5), `vão ${gapVol} != 120`);
});

test('encaixe com folga: mancha redonda, vão ≈ área × folga + perímetro × profundidade × folga', async () => {
  const c = cube(20);
  const ed = new PaintEditor(paintFromMesh(c.positions, c.indices, 1));
  ed.brush([10, 10, 20], 4, 2);
  ed.coarsen();
  const A = areaOf(ed.toPaint())(2);
  const P = 2 * Math.sqrt(Math.PI * A); // perímetro do círculo de mesma área
  const part = { ...c, paint: ed.toPaint() };
  const g = 0.2, d = 1;
  const [b0, c0] = await Promise.all((await run('colorsplit', { part, depth: d })).parts.map(vol));
  const [b1, c1] = await Promise.all((await run('colorsplit', { part, depth: d, gap: g })).parts.map(vol));
  assert(near(c1, c0, 1e-3), `a peça de cor não muda com a folga: ${c0} -> ${c1}`);
  assert(near(b0 + c0, 8000, 0.5), 'sem folga a soma é o cubo');
  const gapVol = 8000 - b1 - c1;
  const expected = A * g + P * d * g;
  assert(Math.abs(gapVol - expected) / expected < 0.25, `vão ${gapVol.toFixed(2)} longe de ${expected.toFixed(2)}`);
});

test('encaixe com folga: área de contato sem folga no meio da mancha', async () => {
  const part = topPainted(20);
  const gapOf = async (contact) => {
    const r = await run('colorsplit', { part, depth: 1, gap: 0.3, contact });
    const [vb, vc] = await Promise.all(r.parts.map(vol));
    assert(near(vc, 400, 0.5), `peça de cor ${vc} (contato ${contact})`);
    return 8000 - vb - vc;
  };
  // Topo inteiro (400 mm²) com folga 0,3: vão = (1 - contato) × 400 × 0,3
  const g0 = await gapOf(0), g50 = await gapOf(50), g100 = await gapOf(100);
  assert(near(g0, 120, 0.5), 'sem contato ' + g0);
  assert(Math.abs(g50 - 60) < 2, 'contato 50% ' + g50);
  assert(g100 < 0.5, 'contato 100% ' + g100);
});

test('pino entre peça de cor e corpo: mancha plana', async () => {
  const conn = { enabled: true, shape: 'cyl', diameter: 4, length: 8, tolerance: 0.2, wall: 1.5, perArea: 0 };
  const part = topPainted(30);
  const r = await run('colorsplit', { part, depth: 2, gap: 0.2, conn });
  assert(r.pins >= 1 && !r.notFlat, `pinos ${r.pins}, não planas ${r.notFlat}`);
  const [vb, vc] = await Promise.all(r.parts.map(vol));
  // Peça de cor = placa 30×30×2 + pino (raio 2, 4 mm para fora + 0,4 mm dentro da placa, menos a sobreposição)
  const pin = Math.PI * 4 * 4 * r.pins;
  assert(Math.abs(vc - 1800 - pin) < pin * 0.1, `peça de cor ${vc} (esperado ≈ ${1800 + pin})`);
  // Corpo perde o fundo (2,2 mm) e o furo (raio 2,2, 4,4 mm)
  const hole = Math.PI * 2.2 * 2.2 * 4.4 * r.pins;
  assert(Math.abs(27000 - 900 * 2.2 - hole - vb) < hole * 0.15, `corpo ${vb}`);
});

test('pino entre peça de cor e corpo: manchas curvas (esfera e torre do exemplo) usam a normal local', async () => {
  const conn = { enabled: true, shape: 'cyl', diameter: 4, length: 8, tolerance: 0.2, wall: 1.5, perArea: 0 };
  const ex = await run('example');
  const plain = await run('colorsplit', { part: ex, depth: 1.5 });
  const re = await run('colorsplit', { part: ex, depth: 1.5, conn });
  assert(re.pins >= 2 && re.notFlat === 0, `exemplo: pinos ${re.pins}, sem pino ${re.notFlat}`);
  const sum = async (r, f) => (await Promise.all(r.parts.filter((p) => f(p.filament)).map(vol))).reduce((a, b) => a + b, 0);
  // Peças de cor ganham os pinos (raio 2, 4 mm para fora); o corpo perde os furos (raio 2,2, 4,4 mm)
  const pin = Math.PI * 4 * 4 * re.pins, hole = Math.PI * 2.2 * 2.2 * 4.4 * re.pins;
  const dc = (await sum(re, (f) => f !== 1)) - (await sum(plain, (f) => f !== 1));
  const db = (await sum(plain, (f) => f === 1)) - (await sum(re, (f) => f === 1));
  assert(Math.abs(dc - pin) < pin * 0.15, `pinos ${dc.toFixed(1)} (esperado ≈ ${pin.toFixed(1)})`);
  assert(Math.abs(db - hole) < hole * 0.15, `furos ${db.toFixed(1)} (esperado ≈ ${hole.toFixed(1)})`);
  // Cada peça (de cor e corpo) é uma peça só: o pino está preso nela e não sobram lascas de volume zero
  for (const p of re.parts) {
    const d = await run('decompose', { part: { ...p, paint: null } });
    assert(d.length === 0, `peça cor ${p.filament} se partiu em ${d.length}`);
  }
});

test('depois de dividir: peça em pé é deitada e cada cor vai para a sua mesa', async () => {
  const c = cube(20);
  const ed = new PaintEditor(paintFromMesh(c.positions, c.indices, 1));
  ed.fillByAngle(ed.nearest([20, 10, 10]), 10, 2); // lado X = 20: placa de cor em pé (1 × 20 × 20)
  const r = await run('colorsplit', { part: { ...c, paint: ed.toPaint() }, depth: 1 });
  const split = [...r.parts, { ...cube(5), filament: 2 }]; // mais uma peça da cor 2
  const flat = [];
  for (const p of split) {
    const { normal } = await run('layflat', { part: p });
    flat.push({ ...applyAroundCenter(p, alignDownMatrix(normal)), filament: p.filament });
  }
  const plate = bbox(flat[1].positions);
  assert(near(plate.size[2], 1, 1e-3), 'placa de cor deitada: altura ' + plate.size[2]);
  const bed = [100, 100, 100];
  // Uma peça já ocupa a mesa 0: as novas começam na mesa 1
  const first = platesUsed([cube(10)], bed);
  assert(first === 1, 'mesas usadas ' + first);
  assert(platesUsed([movePart(cube(10), 130, 0, 0)], bed) === 2, 'peça na mesa 1 conta 2 mesas');
  const a = arrangeByFilament(flat, bed, 5, first);
  assert(a.plates === 2 && a.byFilament.map((g) => g.filament).join() === '1,2', 'mesas ' + JSON.stringify(a.byFilament));
  const boxes = a.parts.map((p) => bbox(p.positions));
  boxes.forEach((b, i) => {
    const k = plateOf(a.parts[i], bed);
    assert(near(b.min[2], 0, 1e-4), `peça ${i} fora da mesa em Z: ${b.min[2]}`);
    assert(k === first + (flat[i].filament - 1), `peça ${i} (F${flat[i].filament}) na mesa ${k}`);
    const [cx, cy] = plateCenter(k, bed);
    assert(b.min[0] >= cx - 50 - 1e-4 && b.max[0] <= cx + 50 + 1e-4 && b.min[1] >= cy - 50 - 1e-4 && b.max[1] <= cy + 50 + 1e-4, `peça ${i} sai da mesa`);
  });
  // As duas peças da cor 2 não se sobrepõem
  const [p, q] = [boxes[1], boxes[2]];
  assert(p.max[0] <= q.min[0] || q.max[0] <= p.min[0] || p.max[1] <= q.min[1] || q.max[1] <= p.min[1], 'peças da cor 2 sobrepostas');
});

// --- 3MF do Bambu/Orca ---------------------------------------------------------------

const areasOf = (paint) => Object.fromEntries([...paintAreas(paint)].map(([k, v]) => [k, v]));
const sameAreas = (a, b, tol) => {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) if (!near(a[k] || 0, b[k] || 0, tol)) return false;
  return true;
};
const FILS = [{ color: '#ffffff' }, { color: '#ff0000' }, { color: '#0000ff' }];

test('3MF Bambu/Orca: pintura feita no app vai e volta igual, com cores, nomes e mesas', () => {
  const a = cube(20);
  let ed = new PaintEditor(paintFromMesh(a.positions, a.indices, 1));
  ed.brush([10, 10, 20], 5, 2);
  ed.coarsen();
  const pa = { ...movePart({ ...a, paint: ed.toPaint() }, -50, 0, 0), name: 'Pincel', filament: 1 };
  const b = movePart(cube(20), 300, 0, 0); // mesa 1 da cena (mesa de 256: x de 148 a 404)
  ed = new PaintEditor(paintFromMesh(b.positions, b.indices, 3));
  ed.heightRange(10, 20, 2);
  const pb = { ...b, paint: ed.toPaint(), name: 'Faixa', filament: 3 };
  const r = buildBambu3MF([pa, pb], FILS, [256, 256, 256], 'teste', 5);
  assert(r.kept && r.plates === 2, `mesas ${r.plates}, mantidas ${r.kept}`);
  const back = load3MF(r.bytes.buffer, 'x');
  assert(back.colors.join() === '#ffffff,#ff0000,#0000ff', 'cores ' + back.colors);
  const [qa, qb] = back.parts;
  assert(qa.name === 'Pincel' && qb.name === 'Faixa', 'nomes');
  assert(qa.plate === 1 && qb.plate === 2, `mesas ${qa.plate}, ${qb.plate}`);
  assert(qb.filament === 3 || qb.filament === 2, 'filamento da faixa ' + qb.filament);
  assert(sameAreas(areasOf(pa.paint), areasOf(qa.paint), 1e-3), 'pincel: ' + JSON.stringify([areasOf(pa.paint), areasOf(qa.paint)]));
  assert(sameAreas(areasOf(pb.paint), areasOf(qb.paint), 1e-3), 'faixa: ' + JSON.stringify([areasOf(pb.paint), areasOf(qb.paint)]));
  // Posição: a mesa 2 do Bambu começa em 1,2 × largura; a peça fica no mesmo lugar dentro da mesa
  const bb = bbox(qb.positions);
  assert(near(bb.min[0], 256 * 1.2 + (300 - 148), 1e-3) && near(bb.min[1], 128, 1e-3), 'posição ' + bb.min);
});

test('3MF Bambu/Orca: pintura lida do Bambu e malha refeita (resto da região) continuam certas', async () => {
  // Pintura do slicer (árvore com "8" e "4") volta igual
  const sub = `<?xml version="1.0"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>
    <object id="1" type="model">${TETRA.replace('PAINT0', 'paint_color="8"').replace('PAINT2', 'paint_color="4"')}</object></resources><build><item objectid="1"/></build></model>`;
  const orig = load3MF(make3MF(sub), 'x').parts[0];
  const r1 = buildBambu3MF([{ ...orig, name: 't' }], FILS, [256, 256, 256], 't');
  const p1 = load3MF(r1.bytes.buffer, 'x').parts[0];
  assert(sameAreas(areasOf(orig.paint), areasOf(p1.paint), 1e-4), 'tetraedro: ' + JSON.stringify([areasOf(orig.paint), areasOf(p1.paint)]));
  // Resto de uma divisão por região: a malha foi refeita pelo manifold, a pintura não coincide com ela
  const c = cube(20);
  const ed = new PaintEditor(paintFromMesh(c.positions, c.indices, 1));
  ed.brush([5, 5, 20], 3, 2);
  ed.brush([15, 15, 20], 3, 2);
  ed.coarsen();
  const region = ed.regionOf(ed.nearest([5, 5, 20]));
  const { parts } = await run('colorsplit', { part: { ...c, paint: ed.toPaint() }, depth: 1, region });
  const rest = { ...parts[0], name: 'resto', filament: 1 };
  const r2 = buildBambu3MF([rest], FILS, [256, 256, 256], 'r');
  const p2 = load3MF(r2.bytes.buffer, 'x').parts[0];
  const a0 = areasOf(rest.paint)[2], a1 = areasOf(p2.paint)[2] || 0;
  assert(Math.abs(a1 - a0) / a0 < 0.1, `mancha B: ${a1.toFixed(2)} de ${a0.toFixed(2)} mm²`);
});

test('3MF Bambu/Orca: peça fora das mesas da cena faz distribuir de novo', () => {
  const p = { ...movePart(cube(10), 0, 200, 0), name: 'fora', filament: 1 }; // y além da mesa
  const r = buildBambu3MF([p], FILS, [100, 100, 100], 'f', 5);
  assert(!r.kept && r.plates === 1, `mantidas ${r.kept}, mesas ${r.plates}`);
  const b = bbox(load3MF(r.bytes.buffer, 'x').parts[0].positions);
  assert(b.min[0] >= 5 - 1e-3 && b.max[1] <= 95 + 1e-3 && near(b.min[2], 0, 1e-4), 'dentro da área útil ' + b.min + ' ' + b.max);
});

test('3MF Bambu/Orca: perfis com nome do Parte3D, material e densidade (Bambu Studio mostra o peso)', () => {
  // No Bambu Studio 2.9, perfil sem nome aparecia como "predefinição personalizada" vazia e o peso do fatiamento dava 0 g
  const p = { ...cube(10), name: 'c', filament: 1 };
  const ps = (r) => JSON.parse(strFromU8(unzipSync(r.bytes)['Metadata/project_settings.config']));
  const a = ps(buildBambu3MF([p], FILS, [180, 180, 180], 'c', 5, { printer: 'Bambu Lab A1 mini', material: 'PETG', density: 1.27 }));
  assert(a.printer_settings_id === 'Parte3D · Bambu Lab A1 mini' && a.print_settings_id === a.printer_settings_id, 'impressora ' + a.printer_settings_id);
  assert(a.filament_settings_id.join() === 'Parte3D PETG,Parte3D PETG,Parte3D PETG', 'filamentos ' + a.filament_settings_id);
  assert(a.filament_type.every((t) => t === 'PETG') && a.filament_density.every((d) => d === '1.27'), 'material ' + a.filament_type + ' ' + a.filament_density);
  assert(a.printable_area[2] === '180x180', 'mesa do arquivo ' + a.printable_area);
  const b = ps(buildBambu3MF([p], FILS, [180, 180, 180], 'c', 5));
  assert(b.printer_settings_id === 'Parte3D' && b.filament_type[0] === 'PLA' && b.filament_density[0] === '1.24', 'padrão ' + JSON.stringify(b).slice(0, 200));
  // O Flash Studio (Orca-Flashforge) abria com erro: extrusora relativa padrão sem "G92 E0" na troca de camada
  assert(/G92 E0/.test(b.before_layer_change_gcode), 'G92 E0 antes de cada camada: ' + b.before_layer_change_gcode);
  // Saia padrão do slicer (1 volta) saía da mesa com peça de 200 mm na AD5X
  assert(b.skirt_loops === '0', 'sem saia: ' + b.skirt_loops);
});

test('3MF Bambu/Orca: id de cada malha é único no projeto (Bambu Studio trocava as malhas)', () => {
  // Com id="1" em todos os arquivos 3D/Objects/object_N.model, o Bambu Studio 2.9 misturava as malhas entre as
  // peças ao abrir (no Pokéball de 33 peças, cascas apareciam no lugar de pinos e saíam da mesa)
  const parts = [cube(10), cube(20), cube(30)].map((c, i) => ({ ...movePart(c, i * 40, 0, 0), name: `p${i}`, filament: 1 }));
  const z = unzipSync(buildBambu3MF(parts, FILS, [256, 256, 256], 'u', 5).bytes);
  const main = strFromU8(z['3D/3dmodel.model']);
  const cfg = strFromU8(z['Metadata/model_settings.config']);
  const ids = new Set();
  for (const [, top, path, objid] of main.matchAll(/<object id="(\d+)"[^>]*>\s*<components>\s*<component p:path="\/([^"]+)" objectid="(\d+)"/g)) {
    const inner = strFromU8(z[path]).match(/<object id="(\d+)"/)[1];
    assert(inner === objid, `${path}: id ${inner} ≠ objectid ${objid}`);
    assert(!ids.has(objid), 'id de malha repetido: ' + objid);
    ids.add(objid);
    const part = cfg.split(`<object id="${top}">`)[1].match(/<part id="(\d+)"/)[1];
    assert(part === objid, `parte ${part} ≠ malha ${objid} (objeto ${top})`);
  }
  assert(ids.size === 3, 'malhas: ' + ids.size);
});

// --- Juntar peças num modelo pintado (B6) --------------------------------------------

test('juntar: duas peças sem pintura viram um modelo com a cor de cada uma', async () => {
  const a = { ...cube(10), filament: 1 };
  const b = { ...movePart(cube(10), 10, 0, 0), filament: 3 }; // encostada em a (x = 10)
  const r = await run('union', { parts: [a, b] });
  assert(near(await vol(r), 2000, 0.01), 'volume');
  const ar = areasOf(r.paint);
  // A face encostada some: cada peça fica com 5 faces de 100 mm² à mostra
  assert(near(ar[1], 500, 1e-3) && near(ar[3], 500, 1e-3), 'áreas ' + JSON.stringify(ar));
  // Mesma cor: sem pintura
  const s = await run('union', { parts: [a, { ...b, filament: 1 }] });
  assert(!s.paint && s.filament === 1, 'uma cor só não precisa de pintura');
});

test('juntar: dividir por cor e juntar de volta devolve a pintura original', async () => {
  const c = cube(20);
  const ed = new PaintEditor(paintFromMesh(c.positions, c.indices, 1));
  ed.brush([10, 10, 20], 5, 2);
  ed.fillByAngle(ed.nearest([20, 10, 10]), 10, 3); // lado X = 20 inteiro na cor 3
  ed.coarsen();
  const part = { ...c, paint: ed.toPaint(), filament: 1 };
  const before = areasOf(part.paint);
  const split = await run('colorsplit', { part, depth: 1 });
  assert(split.parts.length === 3, 'peças ' + split.parts.length);
  const r = await run('union', { parts: split.parts });
  assert(near(await vol(r), 8000, 0.5), 'volume ' + (await vol(r)));
  const after = areasOf(r.paint);
  assert(r.filament === 1, 'cor principal ' + r.filament);
  // A peça da cor 3 (lado X = 20, 1 mm de espessura) aparece como uma faixa de 1 mm nas 4 faces vizinhas:
  // 4 × 20 mm² passam da cor 1 para a 3. É o que a divisão fez de fato; juntar só mostra isso.
  assert(Math.abs(after[2] - before[2]) / before[2] < 0.02, `F2: ${after[2]} vs ${before[2]}`);
  assert(near(after[3], before[3] + 80, 0.5) && near(after[1], before[1] - 80, 0.5), `F1 ${after[1]} / F3 ${after[3]}`);
  // Peças pintadas também: a pintura delas vai junto (sem a parte escondida)
  const p2 = { ...movePart(cube(20), 20, 0, 0), filament: 2 };
  const u = await run('union', { parts: [{ ...r }, p2] });
  const au = areasOf(u.paint);
  assert(near(au[3], 80, 0.5) && near(au[2], after[2] + 2000, 1), 'lado F3 escondido (sobram as faixas), cubo novo F2: ' + JSON.stringify(au));
});

test('3MF Bambu/Orca: peças montadas (uma em cima da outra) continuam montadas', () => {
  const a = { ...cube(10), name: 'baixo', filament: 1 };
  const b = { ...movePart(cube(10), 0, 0, 10), name: 'cima', filament: 2 };
  const back = load3MF(buildBambu3MF([a, b], FILS, [256, 256, 256], 'm').bytes.buffer, 'x').parts;
  const [za, zb] = back.map((p) => bbox(p.positions).min[2]);
  assert(near(za, 0, 1e-4) && near(zb, 10, 1e-4), `z ${za}, ${zb}`);
});

test('juntar: exemplo dividido e juntado volta com a mesma pintura, sem folhas soltas', async () => {
  const ex = await run('example');
  const { parts } = await run('colorsplit', { part: ex, depth: 1.5 });
  const u = await run('union', { parts });
  assert((await run('decompose', { part: u })).length === 0, 'a união é uma peça só');
  const a0 = areasOf(ex.paint), a1 = areasOf(u.paint);
  for (const f of [1, 2, 3]) assert(near(a1[f], a0[f], 0.5), `F${f}: ${a1[f]} vs ${a0[f]}`);
});

// --- Corte manual: alças e pinos escolhidos ----------------------------------------

test('plano de corte: alças de inclinação e seta devolvem os mesmos valores', () => {
  const box = { min: [-10, -20, 0], max: [30, 20, 50] };
  for (const axis of [0, 1, 2]) {
    for (const [ta, tb] of [[0, 0], [25, -40], [-55, 12]]) {
      const pl = planeFrom(box, axis, 17, ta, tb);
      // O ponto do plano está no plano e a normal tem tamanho 1
      const d = pl.normal[0] * pl.point[0] + pl.normal[1] * pl.point[1] + pl.normal[2] * pl.point[2];
      assert(near(d, pl.offset, 1e-9) && near(Math.hypot(...pl.normal), 1, 1e-12), 'plano');
      const hp = handlePoints(pl, axis, ta, tb);
      for (const [k, t] of [['a', ta], ['b', tb]]) {
        // A alça fica no plano, e acertar nela devolve a mesma inclinação
        const h = hp[k];
        const dh = pl.normal[0] * h[0] + pl.normal[1] * h[1] + pl.normal[2] * h[2];
        assert(near(dh, pl.offset, 1e-9), `alça ${k} fora do plano (eixo ${axis})`);
        assert(near(tiltFromHit(axis, k, pl.point, h), t, 1e-9), `inclinação ${k}: ${tiltFromHit(axis, k, pl.point, h)} != ${t}`);
      }
      // Empurrar 5 mm ao longo da normal: o novo plano fica 5 mm adiante
      const moved = planeFrom(box, axis, mmAfterShift(pl, axis, 5), ta, tb);
      assert(near(moved.offset - pl.offset, 5, 1e-9), `seta: ${moved.offset - pl.offset}`);
    }
  }
  assert(near(tiltFromHit(2, 'a', [0, 0, 0], [10, 0, -100]), 60), 'limite de 60°');
  const q = projectToPlane([3, 4, 9], [0, 0, 1], 2);
  assert(q.join() === '3,4,2', 'projeção ' + q);
});

test('worker: seção do corte e pinos escolhidos (largura de cada um, fora da borda ficam de fora)', async () => {
  const sec = await run('section', { part: cube(40), normal: [0, 0, 1], offset: 20 });
  assert(near(sec.area, 1600, 1e-3) && sec.indices.length > 0, 'área da seção ' + sec.area);
  const conn = { enabled: false, mode: 'separate', shape: 'cyl', diameter: 5, length: 10, tolerance: 0.2, wall: 2,
    points: [{ p: [12, 12, 25], d: 4 }, { p: [28, 26, 20], d: 8 }, { p: [39, 20, 20], d: 5 }] };
  const r = await run('cut', { part: cube(40), normal: [0, 0, 1], offset: 20, conn });
  assert(r.pins === 2 && r.skipped === 1, `pinos ${r.pins}, de fora ${r.skipped}`);
  const pins = r.parts.filter((x) => x.pin).map((x) => bbox(x.positions).size[0]).sort((a, b) => a - b);
  assert(pins.length === 2 && near(pins[0], 4, 0.05) && near(pins[1], 8, 0.05), 'larguras ' + pins);
  // Os furos estão onde foram clicados (o primeiro foi projetado de z = 25 para o plano)
  const halves = r.parts.filter((x) => !x.pin);
  const removed = 2 * 40 * 40 * 20 - (await Promise.all(halves.map((h) => run('validate', { mesh: h })))).reduce((s, v) => s + v.volume, 0);
  const expected = [4, 8].reduce((s, d) => s + Math.PI * (d / 2 + 0.2) ** 2 * (10 + 0.8), 0);
  assert(Math.abs(removed - expected) < expected * 0.03, `furos ${removed.toFixed(0)} != ${expected.toFixed(0)}`);
  // Seção da metade de baixo em x = 12, que passa pelo centro do furo de 4 mm (4,4 × 5,4 mm de furo)
  const low = halves.find((h) => bbox(h.positions).max[2] < 20.01);
  const s12 = await run('section', { part: low, normal: [1, 0, 0], offset: 12 });
  assert(near(s12.area, 40 * 20 - 4.4 * 5.4, 0.5), 'furo fora do lugar: área ' + s12.area.toFixed(2));
});

// --- Corte por curva -------------------------------------------------------------

test('curva: região do lado esquerdo, anti-horária, e suavização mantém as pontas', () => {
  // Reta de oeste para leste: a região é o norte (y > 0) e contém a peça toda desse lado
  const poly = curveRegion([[-5, 0], [5, 0]], false, [0, 0], 10);
  assert(signedArea(poly) > 0, 'sentido');
  const inside = (x, y) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [xi, yi] = poly[i], [xj, yj] = poly[j]; if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c; } return c; };
  assert(inside(-9, 3) && inside(9, 3) && !inside(-9, -3) && !inside(9, -3), 'lado norte inteiro');
  // Fechada no sentido horário vira anti-horária
  const sq = curveRegion([[0, 0], [0, 1], [1, 1], [1, 0]], true, [0, 0], 5);
  assert(near(signedArea(sq), 1), 'quadrado ' + signedArea(sq));
  const sm = smoothPath([[0, 0], [10, 0], [10, 10]], false, 3);
  assert(sm[0].join() === '0,0' && sm.at(-1).join() === '10,10' && sm.length === 24, 'suavizar ' + sm.length);
});

test('worker: corte por curva aberta (em L e em U) e fechada', async () => {
  const vols = async (points, closed, normal = [0, 0, 1]) => {
    const r = await run('curvecut', { part: cube(40), points, normal, closed });
    return r.volumes.map((v) => Math.round(v)).sort((a, b) => a - b).join();
  };
  // Em L, olhando de cima: separa x < 20, y > 10 (20 × 30 × 40)
  assert(await vols([[-5, 10, 20], [20, 10, 20], [20, 45, 20]], false) === '24000,40000', 'L');
  // Em U (volta para trás): o miolo x 5..35, y < 30 (30 × 30 × 40)
  assert(await vols([[5, -5, 20], [5, 30, 20], [35, 30, 20], [35, -5, 20]], false) === '28000,36000', 'U');
  // Fechada: retângulo 20 × 10 recortado de cima a baixo
  assert(await vols([[10, 10, 99], [30, 10, 99], [30, 20, 99], [10, 20, 99]], true) === '8000,56000', 'fechada');
  // Olhando de lado (ao longo de Y), reta inclinada que corta a peça em dois prismas iguais
  assert(await vols([[0, 0, 0], [40, 0, 40]], false, [0, 1, 0]) === '32000,32000', 'diagonal');
  let msg = '';
  try { await run('curvecut', { part: cube(40), points: [[100, 0, 0], [100, 10, 0]], normal: [0, 0, 1] }); } catch (e) { msg = e.message; }
  assert(msg.includes('não divide'), 'curva fora da peça: ' + msg);
});

// --- Texto, formas e bordas ---------------------------------------------------------

test('worker: formas na superfície (sólido, furo, cone de lado, esfera, peça separada)', async () => {
  const top = { point: [20, 20, 40], normal: [0, 0, 1], right: [1, 0, 0] };
  const st = (tool, mode, at = top) => run('stamp', { part: cube(40), tool, mode, ...at });
  const box = { kind: 'box', width: 10, depth: 6, height: 3 };
  assert(near((await st(box, 'add')).volumeChange, 180, 0.01), 'cubo sólido');
  assert(near((await st(box, 'hole')).volumeChange, -180, 0.01), 'cubo furo');
  const cyl = (await st({ kind: 'cyl', width: 6, height: 5 }, 'hole')).volumeChange;
  const cylExp = -0.5 * 48 * 9 * Math.sin((2 * Math.PI) / 48) * 5;
  assert(near(cyl, cylExp, 0.05), `cilindro ${cyl} != ${cylExp}`);
  // Cone na face lateral: 2 mm enterrados, sobra um cone de 6 mm com base de raio 3,75
  const cone = (await st({ kind: 'cone', width: 10, height: 6 }, 'add', { point: [40, 20, 20], normal: [1, 0, 0], right: [0, 1, 0] })).volumeChange;
  assert(Math.abs(cone - (Math.PI * 3.75 ** 2 * 6) / 3) < 3, 'cone ' + cone);
  const sph = (await st({ kind: 'sphere', width: 10 }, 'add')).volumeChange;
  assert(Math.abs(sph - (2 / 3) * Math.PI * 125) < 8, 'meia esfera ' + sph);
  const sep = (await st(box, 'separate')).parts[0];
  const v = (await run('validate', { mesh: sep })).volume;
  assert(near(v, 180, 0.01) && near(bbox(sep.positions).min[2], 40, 1e-4), 'peça separada encostada: ' + v);
});

test('worker: texto em alto e baixo relevo, de pé para quem olha, e pintura mantida', async () => {
  const at = { point: [20, 0, 20], normal: [0, -1, 0], right: [1, 0, 0] };
  const tool = { kind: 'text', text: 'AB', size: 8, height: 1 };
  const up = await run('stamp', { part: cube(40), tool, mode: 'add', ...at });
  const down = await run('stamp', { part: cube(40), tool, mode: 'hole', ...at });
  assert(up.volumeChange > 20 && near(up.volumeChange, -down.volumeChange, 0.5), `relevo ${up.volumeChange} / ${down.volumeChange}`);
  // Na face da frente (y = 0), olhando de -Y: o texto é mais largo (X) que alto (Z) e sai para -Y
  const b = bbox(up.parts[0].positions);
  assert(near(b.min[1], -1, 1e-3), 'altura do relevo ' + b.min[1]);
  const front = [];
  const P = up.parts[0].positions;
  for (let i = 0; i < P.length; i += 3) if (P[i + 1] < -0.5) front.push([P[i], P[i + 2]]);
  const w = Math.max(...front.map((q) => q[0])) - Math.min(...front.map((q) => q[0]));
  const h = Math.max(...front.map((q) => q[1])) - Math.min(...front.map((q) => q[1]));
  assert(w > h * 1.3 && near(h, 8, 1), `texto ${w.toFixed(1)} × ${h.toFixed(1)}`);
  // Peça pintada (exemplo): um furo numa parte lisa mantém a pintura
  const ex = await run('example');
  const hole = await run('stamp', { part: { ...ex, filament: 1 }, tool: { kind: 'cyl', width: 4, height: 3 }, mode: 'hole', point: [-80, 0, 30], normal: [0, 0, 1] });
  assert(hole.parts[0].paint && hole.parts[0].paint.fil.length > 0, 'pintura perdida');
});

test('worker: arredondar e chanfrar bordas de um cubo', async () => {
  const a = 20, r = 2;
  const round = await run('roundEdges', { part: cube(a), radius: r, kind: 'round' });
  const exp = (a - 2 * r) ** 3 + 6 * (a - 2 * r) ** 2 * r + 3 * Math.PI * r * r * (a - 2 * r) + (4 / 3) * Math.PI * r ** 3;
  assert(Math.abs(round.after - exp) < exp * 0.01, `arredondado ${round.after.toFixed(0)} != ${exp.toFixed(0)}`);
  const b = bbox(round.parts[0].positions);
  assert(b.size.every((s) => near(s, a, 0.05)), 'medidas ' + b.size);
  const ch = await run('roundEdges', { part: cube(a), radius: r, kind: 'chamfer' });
  // Chanfro de 45°: cada uma das 12 arestas perde um prisma de seção r²/2
  assert(ch.after < a ** 3 - 12 * (r * r / 2) * (a - 2 * r) && ch.after > a ** 3 - 12 * (r * r / 2) * a, 'chanfro ' + ch.after);
});

// --- Montar e soldar ---------------------------------------------------------------

const turn = (axis, deg, t) => {
  // Giro em torno de um eixo qualquer (unitário) + translação, coluna-maior
  const [x, y, z] = axis, a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), C = 1 - c;
  return [c + x * x * C, y * x * C + z * s, z * x * C - y * s, 0, x * y * C - z * s, c + y * y * C, z * y * C + x * s, 0,
    x * z * C + y * s, y * z * C - x * s, c + z * z * C, 0, t[0], t[1], t[2], 1];
};
const maxDiff = (a, b) => { let m = 0; for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i])); return m; };

test('montar: movimento rígido de volta é achado; peça que mudou de forma não', () => {
  const home = cube(10).positions;
  const ax = [0.36, 0.48, 0.8];
  const moved = transformPoints(home, turn(ax, 73, [120, -40, 7]));
  const m = rigidFit(moved, home);
  assert(m && maxDiff(transformPoints(moved, m), home) < 1e-4, 'volta');
  const scaled = home.map((v) => v * 1.1);
  assert(rigidFit(scaled, home) === null, 'escala não é movimento rígido');
});

test('encostar faces: metade de um corte girada e afastada volta ao lugar', async () => {
  // Cubo com um ressalto fora do centro: a seção não é simétrica
  const base = await run('stamp', { part: cube(40), tool: { kind: 'box', width: 10, depth: 6, height: 8 }, mode: 'add', point: [20, 30, 40], normal: [0, 0, 1], right: [1, 0, 0] });
  const { parts } = await run('cut', { part: base.parts[0], normal: [1, 0, 0], offset: 20, conn: { enabled: false } });
  const [A, B] = parts;
  const faceTri = (p, nx) => {
    for (let t = 0; t < p.indices.length / 3; t++) {
      const v = [0, 1, 2].map((k) => p.indices[t * 3 + k]);
      if (v.every((i) => Math.abs(p.positions[i * 3] - 20) < 1e-4)) {
        const pp = planarPatch(p.positions, p.indices, t);
        if (pp && Math.abs(pp.normal[0] - nx) < 1e-6) return pp;
      }
    }
    return null;
  };
  const fa = faceTri(A, -1);
  assert(fa && near(fa.area, 40 * 40 + 6 * 8, 1e-2), 'face A ' + fa?.area);
  const T = turn([0.6, 0, 0.8], 131, [80, 55, -30]);
  const Bm = { positions: transformPoints(B.positions, T), indices: B.indices };
  // Face de B depois de movida: acha pelo triângulo correspondente
  const fbHome = faceTri(B, 1);
  const tri = (() => { for (let t = 0; t < B.indices.length / 3; t++) { const pp = planarPatch(B.positions, B.indices, t); if (pp && Math.abs(pp.normal[0] - 1) < 1e-6 && Math.abs(pp.centroid[0] - 20) < 1e-4) return t; } return -1; })();
  const fb = planarPatch(Bm.positions, Bm.indices, tri);
  assert(fbHome && fb && near(fb.area, fbHome.area, 1e-2), 'face B');
  const { matrix, mismatch } = faceMatch(fa, fb);
  const back = transformPoints(Bm.positions, matrix);
  assert(maxDiff(back, B.positions) < 0.02 && mismatch < 0.05, `erro ${maxDiff(back, B.positions)} contorno ${mismatch}`);
});

test('worker: soldar duas metades encostadas dá uma peça só com as duas cores', async () => {
  const { parts } = await run('cut', { part: cube(40), normal: [1, 0, 0], offset: 20, conn: { enabled: false } });
  const u = await run('union', { parts: parts.map((p, i) => ({ ...p, filament: i + 1 })) });
  assert(u.pieces === 1 && near(u.volume, 64000, 1e-2), `peças ${u.pieces}, volume ${u.volume}`);
  const areas = areasOf(u.paint);
  assert(near(areas[1] || 0, 4800, 0.5) && near(areas[2] || 0, 4800, 0.5), 'áreas ' + JSON.stringify(areas));
  const apart = await run('union', { parts: [parts[0], { ...parts[1], positions: parts[1].positions.map((v, i) => (i % 3 === 0 ? v + 50 : v)) }] });
  assert(apart.pieces === 2, 'separadas deveriam dar 2 partes: ' + apart.pieces);
});

// --- Esboço, voxels e fronteira de cor -------------------------------------------------

test('worker: esboço extrudado (reto, com torção e topo menor), girado e tirado de uma peça', async () => {
  const sq = [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]];
  const up = { normal: [0, 0, 1], right: [1, 0, 0] };
  const a = await run('sketch', { points: sq, ...up, kind: 'extrude', height: 5 });
  const ba = bbox(a.parts[0].positions);
  assert(near(a.volume, 500, 1e-3) && near(ba.min[2], 0, 1e-4) && near(ba.max[2], 5, 1e-4), 'reto ' + a.volume);
  const t = await run('sketch', { points: sq, ...up, kind: 'extrude', height: 5, twist: 90, scaleTop: 0.5 });
  const exp = (5 * 100 * (1 + 0.5 + 0.25)) / 3;
  assert(Math.abs(t.volume - exp) < exp * 0.03, `torção ${t.volume.toFixed(1)} != ${exp.toFixed(1)}`);
  // Girar: retângulo 5 × 4 visto de frente (-Y); eixo vertical no ponto mais à esquerda (x = 5)
  const rect = [[5, 0, 0], [10, 0, 0], [10, 0, 4], [5, 0, 4]];
  const r = await run('sketch', { points: rect, normal: [0, -1, 0], right: [1, 0, 0], kind: 'revolve', angle: 360 });
  const br = bbox(r.parts[0].positions);
  assert(Math.abs(r.volume - Math.PI * 25 * 4) < 2 && near((br.min[0] + br.max[0]) / 2, 5, 0.05) && near(br.max[2], 4, 1e-3), 'giro ' + r.volume);
  // Tirar: quadrado 10 × 10 a 5 mm do topo de um cubo de 40, subindo 10 mm → tira 10 × 10 × 5
  const pocket = sq.map(([x, y]) => [x + 15, y + 15, 35]);
  const c = await run('sketch', { points: pocket, ...up, kind: 'extrude', height: 10, mode: 'cut', part: cube(40) });
  assert(near(c.volume, -500, 1e-2), 'bolsão ' + c.volume);
});

test('worker: reconstrução por voxels mantém a peça, arredonda com suavização e passa as cores', async () => {
  const flat = await run('voxelize', { part: cube(20), voxel: 1, smooth: 0 });
  assert(Math.abs(flat.volume - 8000) < 80, 'cubo ' + flat.volume);
  const round = await run('voxelize', { part: cube(20), voxel: 1, smooth: 2 });
  assert(round.volume < flat.volume - 50 && round.volume > 7000, 'suavizado ' + round.volume);
  const ex = await run('example');
  const before = areasOf(ex.paint);
  const v = await run('voxelize', { part: { ...ex, filament: 1 }, voxel: 2, smooth: 1 });
  const after = areasOf(v.parts[0].paint);
  for (const f of [2, 3]) assert(after[f] > before[f] * 0.6 && after[f] < before[f] * 1.6, `cor ${f}: ${after[f]?.toFixed(0)} x ${before[f].toFixed(0)}`);
});

test('fronteira de cor: mancha pequena some e a região grande mantém a área', () => {
  // Pele plana 20 × 20 mm de quadrados de 1 mm; metade esquerda cor 2 em dentes de serra; um pontinho cor 2 isolado
  const tris = [], fil = [];
  for (let i = 0; i < 20; i++) for (let j = 0; j < 20; j++) {
    const f = i < 10 + (j % 2) || (i === 16 && j === 15) ? 2 : 1;
    tris.push(i, j, 0, i + 1, j, 0, i + 1, j + 1, 0, i, j, 0, i + 1, j + 1, 0, i, j + 1, 0);
    fil.push(f, f);
  }
  const ed = new PaintEditor({ tris: new Float32Array(tris), fil: Uint8Array.from(fil) });
  const before = ed.areas();
  const changed = ed.smoothBoundary(2);
  const after = ed.areas();
  const a2 = (m) => (m instanceof Map ? m.get(2) : m[2]) || 0;
  assert(changed > 0, 'nada mudou');
  // Antes: 10,5 × 20 = 210 da serra + 1 do ponto; depois: o ponto some e a serra fica perto de 210
  assert(Math.abs(a2(after) - 210) < 12 && a2(before) === 211, `área cor 2: ${a2(before)} -> ${a2(after).toFixed(1)}`);
  // O ponto isolado (16,5; 15,5) voltou para a cor 1
  const k = ed.nearest([16.5, 15.5, 0]);
  assert(ed.fil[k] === 1, 'ponto isolado continua');
});

test('tela: números das peças ficam sobre cada peça, na ordem da lista', async () => {
  const { Viewer } = await import('../src/viewer.js');
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;left:-2000px;top:0;width:400px;height:300px';
  document.body.appendChild(box);
  const v = new Viewer(box);
  v.resize();
  const shift = (p, dx) => { const q = Float32Array.from(p.positions); for (let i = 0; i < q.length; i += 3) q[i] += dx; return { ...p, positions: q }; };
  const a = { ...cube(20), id: 'a', name: 'A', filament: 1 };
  const b = { ...shift(cube(20), 100), id: 'b', name: 'B', filament: 1 };
  const fil = [{ color: '#ffffff' }];
  v.setParts([a, b], fil, new Set(['b']));
  v.camera.position.set(50, -300, 100);
  v.controls.target.set(50, 0, 0);
  v.controls.update();
  v.updateLabels();
  const labels = [...box.querySelectorAll('.part-label')];
  const x = (el) => +el.style.transform.match(/translate\(([-\d.]+)px/)[1];
  assert(labels.length === 2 && labels[0].textContent === '1' && labels[1].textContent === '2', 'textos ' + labels.map((l) => l.textContent));
  assert(!labels[0].hidden && !labels[1].hidden && x(labels[0]) < x(labels[1]), 'posições');
  assert(labels[1].classList.contains('sel') && !labels[0].classList.contains('sel'), 'seleção');
  v.setParts([b], fil, new Set());
  assert(box.querySelectorAll('.part-label').length === 1 && box.querySelector('.part-label').textContent === '1', 'depois de excluir');
  v.dispose();
  box.remove();
});

test('grade de encaixe: canto cai na grade e as linhas da mesa saem do centro', () => {
  assert(near(snapDelta(3.2, 10, 5), 11.8, 1e-9), 'canto 3,2 + 10 → 15: ' + snapDelta(3.2, 10, 5));
  assert(near(snapDelta(-7, -1.4, 2), -1, 1e-9), 'canto -7 - 1,4 → -8: ' + snapDelta(-7, -1.4, 2));
  assert(snapDelta(3.2, 10, 0) === 10, 'sem grade não mexe');
  const g = gridLines(128, 10);
  assert(g.length === 25 && g[0] === -120 && g[12] === 0 && g[24] === 120, 'linhas ' + g.length);
  assert(gridLines(110, 5).length === 45, 'passo 5');
});

test('grupos: clicar numa peça seleciona o grupo; agrupar numera e desagrupar solta', () => {
  let parts = [1, 2, 3, 4].map((id) => ({ id, group: null }));
  parts = groupParts(parts, [2, 3]);
  assert(parts[1].group === 1 && parts[2].group === 1 && parts[0].group == null, 'grupo 1');
  parts = groupParts(parts, [4]);
  assert(parts[3].group === 2, 'grupo seguinte ' + parts[3].group);
  let sel = pickWithGroup(parts, new Set(), 3, false);
  assert(sel.size === 2 && sel.has(2) && sel.has(3), 'clique no grupo');
  sel = pickWithGroup(parts, sel, 2, false);
  assert(sel.size === 0, 'clicar de novo desmarca');
  sel = pickWithGroup(parts, new Set([1]), 2, true);
  assert(sel.size === 3, 'com Ctrl soma o grupo');
  sel = pickWithGroup(parts, sel, 3, true);
  assert(sel.size === 1 && sel.has(1), 'com Ctrl tira o grupo');
  parts = groupParts(parts, [2], false);
  assert(groupIds(parts, 3).join() === '3' && groupIds(parts, 2).join() === '2', 'desagrupar');
  assert(makePart({ positions: new Float32Array(9), indices: new Uint32Array(3), group: 5 }).group === 5, 'makePart guarda o grupo');
});

test('animação do corte: cada peça se afasta para o seu lado do plano (ou da original, na curva)', () => {
  const d = splitDirections([[0, 0, -5], [0, 3, 7], [1, 1, 0]], [0, 0, 0], [0, 0, 2]);
  assert(d[0].join() === '0,0,-1' && d[1].join() === '0,0,1' && d[2].join() === '0,0,0', 'plano ' + JSON.stringify(d));
  const c = splitDirections([[3, 4, 0], [0, 0, 0]], [0, 0, 0]);
  assert(near(c[0][0], 0.6) && near(c[0][1], 0.8) && c[1].join() === '0,0,0', 'curva ' + JSON.stringify(c));
});

test('esboço numa face: câmera de frente e bolsão para dentro da peça', async () => {
  const cam = faceCamera([5, 5, 40], [0, 0, 2], 100);
  assert(near(cam.position[2], 140) && near(cam.position[0], 5) && cam.position[1] < 5 && cam.position[1] > 4.8, 'câmera ' + cam.position);
  const side = faceCamera([40, 10, 10], [1, 0, 0], 50);
  assert(side.position.join() === '90,10,10' && side.target.join() === '40,10,10', 'lado ' + side.position);
  // Quadrado 10 × 10 na face de cima (z = 40) de um cubo de 40; "tirar" usa a normal para dentro (-Z)
  const sq = [[15, 15, 40], [25, 15, 40], [25, 25, 40], [15, 25, 40]];
  const c = await run('sketch', { points: sq, normal: [0, 0, -1], right: [1, 0, 0], kind: 'extrude', height: 5, mode: 'cut', part: cube(40) });
  assert(near(c.volume, -500, 1e-2), 'bolsão ' + c.volume);
  const b = bbox(c.parts[0].positions);
  assert(near(b.max[2], 40, 1e-4), 'o topo continua em 40');
  // "Somar" sai da face para fora (+Z): ressalto de 5 mm
  const a = await run('sketch', { points: sq, normal: [0, 0, 1], right: [1, 0, 0], kind: 'extrude', height: 5, mode: 'add', part: cube(40) });
  assert(near(a.volume, 500, 1e-2) && near(bbox(a.parts[0].positions).max[2], 45, 1e-4), 'ressalto ' + a.volume);
});

test('volume e peso: soma dos tetraedros bate com o manifold; peso = cm³ × densidade', async () => {
  assert(near(meshVolume(cube(20).positions, cube(20).indices), 8000, 1e-6), 'cubo');
  const ex = await run('example');
  const ref = (await run('validate', { mesh: ex })).volume;
  assert(near(meshVolume(ex.positions, ex.indices), ref, ref * 1e-6), `exemplo ${meshVolume(ex.positions, ex.indices)} != ${ref}`);
  assert(near(weightOf(8000, 1.24), 9.92, 1e-9), 'peso do cubo em PLA');
});

test('pino atravessado: o corte devolve onde ficaram os pinos e um plano novo perto deles é detectado', async () => {
  const conn = { enabled: true, shape: 'cyl', diameter: 5, length: 10, tolerance: 0.2, wall: 1.5, perArea: 0 };
  const r = await run('cut', { part: cube(40), normal: [0, 0, 1], offset: 20, conn });
  assert(r.pinSites?.length === r.pins && r.pins >= 1, `pinos ${r.pins}, lugares ${r.pinSites?.length}`);
  const s = r.pinSites[0];
  assert(near(s.p[2], 20, 1e-6) && near(s.half, 5.4, 1e-6) && s.r > 2.7, 'lugar ' + JSON.stringify(s));
  // Furo vai de z = 14,6 a 25,4: z = 23 atravessa, z = 30 não; um plano vertical pelo centro do pino atravessa
  assert(pinsCrossed(r.pinSites, [0, 0, 1], 23) === r.pins, 'z = 23');
  assert(pinsCrossed(r.pinSites, [0, 0, 1], 30) === 0, 'z = 30');
  assert(pinsCrossed(r.pinSites, [0, 0, 1], 20) === r.pins, 'no próprio plano o pino também cruza');
  assert(pinsCrossed([s], [2, 0, 0], 2 * s.p[0]) === 1 && pinsCrossed([s], [1, 0, 0], s.p[0] + s.r + 0.5) === 0, 'vertical');
});

test('app instalável: manifesto, ícones e todos os arquivos que o service worker guarda existem', async () => {
  const root = new URL('../', location.href);
  const man = await (await fetch(new URL('manifest.webmanifest', root))).json();
  assert(man.short_name === 'Parte3D' && man.display === 'standalone' && man.icons.length === 2, 'manifesto');
  for (const ic of man.icons) assert((await fetch(new URL(ic.src, root))).ok, 'ícone ' + ic.src);
  const sw = await (await fetch(new URL('sw.js', root))).text();
  const lists = { APP: /const APP = (\[[^\]]+\])/, CDN: /const CDN = (\[[^\]]+\])/ };
  const list = (name) => JSON.parse(sw.match(lists[name])[1].replace(/'/g, '"').replace(/,\s*\]/, ']'));
  const app = list('APP');
  assert(app.length > 20, 'lista APP ' + app.length);
  const missing = [];
  for (const f of app) if (!(await fetch(new URL(f, root), { method: 'HEAD' })).ok) missing.push(f);
  assert(!missing.length, 'faltam no servidor: ' + missing.join(', '));
  // Todo módulo de src/ que a página carrega está na lista (senão só fica offline depois de usado)
  const loaded = performance.getEntriesByType('resource').map((e) => new URL(e.name)).filter((u) => u.origin === location.origin && u.pathname.includes('/src/'))
    .map((u) => u.pathname.slice(u.pathname.indexOf('/src/') + 1));
  const notListed = [...new Set(loaded)].filter((f) => !app.includes(f));
  assert(!notListed.length, 'fora da lista APP: ' + notListed.join(', '));
  // As bibliotecas do CDN têm as mesmas versões do importmap dos testes
  const cdn = list('CDN');
  for (const u of ['three@0.170.0', 'manifold-3d@4.0.0', 'fflate@0.8.2', 'three-mesh-bvh@0.8.3']) assert(cdn.some((x) => x.includes(u)), 'CDN sem ' + u);
});

test('Mesas em grade de 2 colunas: centro, mesa de um ponto, organizar e exportar mantendo a mesa', () => {
  const bed = [100, 80, 100];
  // Mesa 0 na origem, 1 à direita, 2 embaixo da 0, 3 embaixo da 1 (vão de 20 mm)
  const c = [0, 1, 2, 3].map((k) => plateCenter(k, bed));
  assert(JSON.stringify(c) === JSON.stringify([[0, 0], [120, 0], [0, -100], [120, -100]]), 'centros ' + JSON.stringify(c));
  assert(plateIndexAt(0, 0, bed) === 0 && plateIndexAt(125, 5, bed) === 1 && plateIndexAt(-10, -95, bed) === 2
    && plateIndexAt(110, -130, bed) === 3, 'mesa de um ponto');
  assert(plateIndexAt(-100, 0, bed) === -1 && plateIndexAt(240, 0, bed) === -1 && plateIndexAt(0, 100, bed) === -1, 'fora da grade');
  // 5 cubos de 45 mm: 2 por mesa (fileira de 100 mm), começando na mesa 1 -> mesas 1, 2 e 3
  const cubes = [0, 1, 2, 3, 4].map(() => cube(45));
  const r = arrangeOnBed(cubes, bed, 3, true, 1);
  assert(r.plates === 3, 'mesas ' + r.plates);
  const ks = r.parts.map((p) => plateOf(p, bed)).sort().join();
  assert(ks === '1,1,2,2,3', 'mesas das peças ' + ks);
  r.parts.forEach((p, i) => {
    const b = bbox(p.positions);
    const [cx, cy] = plateCenter(plateOf(p, bed), bed);
    assert(b.min[0] >= cx - 50 - 1e-4 && b.max[0] <= cx + 50 + 1e-4 && b.min[1] >= cy - 40 - 1e-4 && b.max[1] <= cy + 40 + 1e-4, `peça ${i} sai da mesa`);
  });
  assert(platesUsed(r.parts, bed) === 4, 'mesas usadas ' + platesUsed(r.parts, bed));
  // Exportar: mantém as mesas da cena (a mesa 0 vazia some) e a posição dentro de cada mesa
  const pp = platePlacements(r.parts, bed);
  assert(pp.kept && pp.plates === 3, `exportação: ${pp.plates} mesas, mantidas ${pp.kept}`);
  r.parts.forEach((p, i) => {
    const b = bbox(p.positions);
    const s = pp.placements[i];
    const [cx, cy] = plateCenter(plateOf(p, bed), bed);
    assert(s.plate === plateOf(p, bed) - 1, `peça ${i}: mesa exportada ${s.plate}`);
    assert(near(b.min[0] + s.dx, b.min[0] - (cx - 50), 1e-4) && near(b.min[1] + s.dy, b.min[1] - (cy - 40), 1e-4), `peça ${i}: posição na mesa`);
  });
});

test('tela: todas as mesas desenhadas e numeradas; enquadrar mesa e todas cabem numa vista estreita', async () => {
  const THREE = await import('three');
  const { Viewer } = await import('../src/viewer.js');
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;left:-2000px;top:0;width:250px;height:400px'; // mais alta que larga
  document.body.appendChild(box);
  const v = new Viewer(box);
  v.resize();
  const bed = [200, 150, 100];
  v.setBed(bed);
  const plates = () => { const out = []; v.bedGroup.traverse((o) => { if (o.userData.plate !== undefined) out.push(o.userData.plate); }); return out; };
  const numbers = () => { const out = []; v.bedGroup.traverse((o) => { if (o.userData.plateNumber) out.push(o.userData.plateNumber); }); return out; };
  assert(plates().length === 1 && numbers().length === 0, 'uma mesa, sem número: ' + plates() + ' / ' + numbers());
  v.setPlates(3, 2);
  assert(plates().join() === '0,1,2' && numbers().join() === '1,2,3', 'três mesas numeradas: ' + plates() + ' / ' + numbers());
  // Os quatro cantos da mesa (e de todas as mesas) aparecem na tela depois de enquadrar
  const inView = (pts) => {
    v.camera.updateMatrixWorld();
    v.camera.lookAt(v.controls.target);
    v.camera.updateMatrixWorld();
    return pts.every(([x, y]) => { const p = new THREE.Vector3(x, y, 0).project(v.camera); return Math.abs(p.x) <= 1 && Math.abs(p.y) <= 1 && p.z < 1; });
  };
  const corners = (k) => { const [cx, cy] = plateCenter(k, bed); return [[cx - 100, cy - 75], [cx + 100, cy - 75], [cx - 100, cy + 75], [cx + 100, cy + 75]]; };
  v.framePlate(2);
  assert(inView(corners(2)), 'mesa 3 inteira na vista');
  v.frameAllPlates();
  assert(inView([...corners(0), ...corners(1), ...corners(2)]), 'todas as mesas na vista');
  v.dispose();
  box.remove();
});

/** Esfera UV fechada (pólos + anéis), para testes com malha densa. */
function uvSphere(r, rings, segs) {
  const pos = [0, 0, r];
  for (let i = 1; i < rings; i++) {
    const t = (Math.PI * i) / rings;
    for (let j = 0; j < segs; j++) {
      const f = (2 * Math.PI * j) / segs;
      pos.push(r * Math.sin(t) * Math.cos(f), r * Math.sin(t) * Math.sin(f), r * Math.cos(t));
    }
  }
  pos.push(0, 0, -r);
  const S = pos.length / 3 - 1;
  const at = (i, j) => 1 + (i - 1) * segs + (j % segs);
  const idx = [];
  for (let j = 0; j < segs; j++) idx.push(0, at(1, j), at(1, j + 1));
  for (let i = 1; i < rings - 1; i++) {
    for (let j = 0; j < segs; j++) idx.push(at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j), at(i + 1, j + 1), at(i, j + 1));
  }
  for (let j = 0; j < segs; j++) idx.push(S, at(rings - 1, j + 1), at(rings - 1, j));
  return { positions: new Float32Array(pos), indices: new Uint32Array(idx) };
}

test('Ajustar à impressora com número gravado numa malha densa (359 mil triângulos): todas as juntas e volume', async () => {
  // Antes, cada tentativa de gravar o número copiava a malha inteira e só liberava no fim: em malhas de milhões de
  // triângulos o WASM abortava ("Aborted()"). Aqui confere que a operação completa e não perde volume.
  const sph = uvSphere(30, 300, 600);
  assert(sph.indices.length / 3 === 2 * 600 * 299, 'triângulos ' + sph.indices.length / 3);
  const v0 = (await run('validate', { mesh: sph })).volume;
  const r = await run('fit', { part: { ...sph, paint: null }, bed: [40, 40, 40], margin: 0, allowRotate: false, conn: { enabled: false, labels: true } });
  // 12 divisas: 4 pares de blocos vizinhos em cada eixo, cada um com o próprio número
  assert(r.parts.length === 8 && r.joints === 12, `blocos ${r.parts.length}, juntas ${r.joints}`);
  let sum = 0;
  for (const p of r.parts) sum += (await run('validate', { mesh: p })).volume;
  assert(Math.abs(sum - v0) / v0 < 0.01, `volume ${sum.toFixed(0)} de ${v0.toFixed(0)}`);
});

test('Mesas criadas com "+" entram no desfazer (e voltam no refazer)', () => {
  const before = appState.extraPlates;
  assert(before === 0, 'começa sem mesas extras: ' + before);
  commit({ extraPlates: 3 }); // "+" duas vezes a partir de 1 mesa
  commit({ extraPlates: 2 }); // "×" na última
  assert(appState.extraPlates === 2, 'depois de remover: ' + appState.extraPlates);
  undo();
  assert(appState.extraPlates === 3, 'desfazer a remoção: ' + appState.extraPlates);
  undo();
  assert(appState.extraPlates === 0, 'desfazer a criação: ' + appState.extraPlates);
  redo();
  assert(appState.extraPlates === 3, 'refazer: ' + appState.extraPlates);
  undo();
});

test('maior filamento: peça com 1 milhão de triângulos pintados não estoura a pilha', () => {
  const fil = new Uint8Array(1000000).fill(2);
  fil[765432] = 7;
  assert(maxFilament([{ filament: 3, paint: { fil } }, { filament: 1, paint: null }]) === 7, 'pintura');
  assert(maxFilament([{ filament: 5, paint: null }]) === 5, 'sem pintura');
  assert(maxFilament([]) === 1, 'lista vazia');
});

// --- Dividir por cor para produção ---------------------------------------------------

// Cilindro em pé (raio r, altura H) pintado por faixas de altura: [[z0, z1, cor]...]
const bandedCylinder = (r, H, bands, segs = 48) => {
  const zs = [...new Set([0, H, ...bands.flatMap((b) => [b[0], b[1]])])].sort((a, b) => a - b);
  const pos = [], idx = [];
  for (const z of zs) for (let s = 0; s < segs; s++) pos.push(r * Math.cos((2 * Math.PI * s) / segs), r * Math.sin((2 * Math.PI * s) / segs), z);
  for (let l = 0; l + 1 < zs.length; l++) for (let s = 0; s < segs; s++) {
    const a = l * segs + s, b = l * segs + ((s + 1) % segs);
    idx.push(a, b, b + segs, a, b + segs, a + segs);
  }
  const c0 = pos.length / 3, top = (zs.length - 1) * segs;
  pos.push(0, 0, 0, 0, 0, H);
  for (let s = 0; s < segs; s++) { const n = (s + 1) % segs; idx.push(c0, n, s, c0 + 1, top + s, top + n); }
  const positions = new Float32Array(pos), indices = new Uint32Array(idx);
  const paint = paintFromMesh(positions, indices, 1);
  for (let i = 0; i < paint.fil.length; i++) {
    const z = (paint.tris[i * 9 + 2] + paint.tris[i * 9 + 5] + paint.tris[i * 9 + 8]) / 3;
    for (const [z0, z1, f] of bands) if (z > z0 && z < z1) paint.fil[i] = f;
  }
  return { positions, indices, paint };
};
const sizeOf = (p) => bbox(p.positions).size;

test('produção: faixa em volta do cilindro vira um disco inteiro de faces planas (não uma casca)', async () => {
  const part = bandedCylinder(10, 40, [[16, 24, 2]]);
  const r = await run('colorsplit', { part, depth: 1.5, method: 'producao' });
  assert(r.parts.length === 3, 'peças ' + r.parts.length);
  const total = await vol(part), v = await Promise.all(r.parts.map(vol));
  assert(near(v.reduce((a, b) => a + b, 0), total, total * 1e-3), 'a soma dos volumes não bate');
  const k = r.parts.findIndex((p) => p.filament === 2);
  assert(near(v[k], total * 0.2, total * 0.01), `disco ${v[k]} (esperado ≈ ${total * 0.2})`);
  assert(near(sizeOf(r.parts[k])[2], 8, 0.3), 'altura do disco ' + sizeOf(r.parts[k])[2]);
});

test('produção: mancha plana vira embutido com a profundidade e a folga pedidas', async () => {
  const c = cube(30);
  const ed = new PaintEditor(paintFromMesh(c.positions, c.indices, 1));
  ed.brush([15, 15, 30], 7, 2);
  ed.coarsen();
  const part = { ...c, paint: ed.toPaint() };
  const A = areaOf(part.paint)(2), gap = 0.2, d = 1.5;
  const r = await run('colorsplit', { part, depth: d, gap, method: 'producao' });
  assert(r.parts.length === 2, 'peças ' + r.parts.length);
  const [vb, vc] = await Promise.all(r.parts.map(vol));
  assert(near(sizeOf(r.parts[1])[2], d, 0.05), 'espessura ' + sizeOf(r.parts[1])[2]);
  assert(near(vc, A * d, A * d * 0.04), `embutido ${vc} (esperado ≈ ${A * d})`);
  const R = Math.sqrt(A / Math.PI), want = Math.PI * (R + gap) ** 2 * (d + gap) - A * d;
  assert(near(27000 - vb - vc, want, want * 0.15), `vão ${27000 - vb - vc} (esperado ≈ ${want})`);
});

test('produção: pinos soltos entre blocos, furos nas duas peças e nenhuma peça invade a outra', async () => {
  const conn = { enabled: true, mode: 'separate', shape: 'cyl', diameter: 5, length: 12, tolerance: 0.2, wall: 2, perArea: 0 };
  const part = bandedCylinder(10, 40, [[20, 40, 2]]);
  for (const t of [0, 1, 2]) part.paint.fil[part.paint.fil.length - 1 - 2 * t] = part.paint.fil[part.paint.fil.length - 1];
  const r = await run('colorsplit', { part, depth: 1.5, gap: 0.2, conn, method: 'producao' });
  const solid = r.parts.filter((p) => !p.pin), pins = r.parts.filter((p) => p.pin);
  assert(r.pins >= 1 && pins.length === r.pins && r.notFlat === 0, `pinos ${r.pins}, sem pino ${r.notFlat}`);
  const v = await Promise.all(solid.map(vol));
  const u = await run('union', { parts: solid.map((p) => ({ ...p, paint: null })) });
  assert(near(u.volume, v.reduce((a, b) => a + b, 0), 0.05), 'as peças se invadem');
});

test('produção: várias partes em sequência somam o modelo, sem invadir umas às outras (sem e com folga)', async () => {
  const part = bandedCylinder(10, 60, [[10, 22, 2], [22, 36, 3], [36, 48, 4]]);
  const total = await vol(part), A = total / 60;
  for (const gap of [0, 0.3]) {
    const r = await run('colorsplit', { part, depth: 1.5, gap, method: 'producao', blocks: true });
    const v = await Promise.all(r.parts.map(vol)), sum = v.reduce((a, b) => a + b, 0);
    assert(r.parts.length === 5, `peças ${r.parts.length}`);
    // 4 divisas: cada uma perde uma fatia da espessura da folga
    assert(near(total - sum, 4 * gap * A, gap ? 4 * gap * A * 0.1 : 0.5), `folga ${gap}: sobrou ${total - sum} (esperado ≈ ${4 * gap * A})`);
    const u = await run('union', { parts: r.parts.map((p) => ({ ...p, paint: null })) });
    assert(near(u.volume, sum, 0.05), `folga ${gap}: as peças se invadem`);
    for (const [f, h] of [[2, 12], [3, 14], [4, 12]]) {
      const p = r.parts.find((x) => x.filament === f);
      assert(near(sizeOf(p)[2], h, 0.35 + gap), `parte ${f}: altura ${sizeOf(p)[2]}`);
    }
  }
});

test('produção: só a região clicada, e o resto continua pintado', async () => {
  const part = bandedCylinder(10, 60, [[10, 20, 2], [40, 50, 2]]);
  const ed = new PaintEditor(part.paint);
  const region = ed.regionOf(ed.nearest([10, 0, 15]));
  const r = await run('colorsplit', { part, depth: 1.5, region, method: 'producao' });
  const rest = r.parts.find((p) => p.suffix === 'resto'), piece = r.parts.find((p) => p.suffix === 'região cor 2');
  assert(rest && piece, 'peças: ' + r.parts.map((p) => p.suffix).join());
  assert(near(sizeOf(piece)[2], 10, 0.3), 'altura da região ' + sizeOf(piece)[2]);
  assert(rest.paint.fil.includes(2), 'o resto perdeu a outra faixa');
});

test('porta de entrada: promessa, selo, caminho principal e prévia para redes sociais', async () => {
  const html = await (await fetch('../index.html', { cache: 'no-store' })).text();
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const meta = (sel) => doc.querySelector(sel)?.getAttribute('content') || '';
  assert(/sem AMS/.test(meta('meta[name=description]')), 'meta description sem a promessa');
  for (const k of ['og:title', 'og:description', 'og:image', 'og:url']) assert(meta(`meta[property="${k}"]`), 'falta ' + k);
  // WhatsApp e Instagram só mostram imagem com endereço absoluto
  assert(/^https:\/\//.test(meta('meta[property="og:image"]')), 'og:image precisa de endereço absoluto');
  const img = new Image();
  img.src = '../icons/og.png';
  await img.decode();
  assert(img.naturalWidth === 1200 && img.naturalHeight === 630, `imagem ${img.naturalWidth}×${img.naturalHeight}`);
  assert(doc.querySelector('#welcome #welcome-example') && doc.querySelector('#welcome-open'), 'boas-vindas sem os botões');
  assert(/Separe em peças por cor e imprima sem AMS/.test(doc.getElementById('welcome').textContent), 'boas-vindas sem a promessa');
  const privacy = [...doc.querySelectorAll('.privacy')];
  assert(privacy.length >= 2 && privacy.every((p) => /não sai do seu computador/.test(p.textContent)), 'selo de privacidade');
  assert(privacy.some((p) => p.closest('.panel')?.querySelector('#dropzone')), 'selo longe do envio de arquivo');
  const steps = [...doc.querySelectorAll('#flow [data-step]')].map((b) => b.dataset.step).join();
  assert(steps === 'open,printer,colors,export', 'passos: ' + steps);
  // Texto e Esboço continuam existindo (só ficam atrás de "Mais")
  for (const k of ['stamp', 'sketch']) assert(doc.querySelector(`.panel.tool[data-panel="${k}"]`), 'sumiu a ferramenta ' + k);
});

test('app no celular: vista 3D com altura mínima, botões sem peça desligados, pino junto na exportação, status no desfazer', async () => {
  localStorage.removeItem('parte3d.panelOff');
  const frame = document.createElement('iframe');
  frame.style.cssText = 'width:375px;height:740px;border:0;position:absolute;left:-2000px;top:0';
  frame.src = '../index.html?teste=celular';
  document.body.appendChild(frame);
  try {
    const win = frame.contentWindow;
    const wait = async (f, ms = 60000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error('tempo esgotado'); await new Promise((r) => setTimeout(r, 100)); } };
    await wait(() => win.__parte3d && win.document.getElementById('btn-example'));
    const $ = (id) => win.document.getElementById(id);
    const S = win.__parte3d.state;
    // Sem peça: botões desligados e o cartão de boas-vindas à mostra
    for (const id of ['btn-export-3mf', 'btn-export-stl', 'btn-select-all', 'btn-delete']) assert($(id).disabled, id + ' devia estar desligado');
    assert(!$('welcome').hidden, 'boas-vindas escondidas com a cena vazia');
    const v = $('viewer').getBoundingClientRect();
    assert(v.width >= 370 && v.height >= 260, `vista 3D pequena demais: ${v.width}×${v.height}`);
    assert(win.document.documentElement.scrollWidth <= 375, 'página mais larga que a tela');
    // Exemplo e dividir por cor (lógica intocada: 3 peças + 1 pino)
    $('btn-example').click();
    await wait(() => S.parts.length === 1);
    assert(!$('btn-export-3mf').disabled && !$('btn-select-all').disabled && $('btn-delete').disabled, 'estado dos botões com peça');
    win.document.querySelector('#part-list li').click();
    $('btn-colorsplit').click();
    await wait(() => S.parts.length > 1 && $('busy').hidden, 120000);
    const pins = S.parts.filter((p) => p.pin);
    assert(S.parts.length === 4 && pins.length === 1, 'peças: ' + S.parts.map((p) => p.name).join());
    assert(S.selected.has(pins[0].id), 'o pino entra na seleção depois de dividir');
    assert(/^4 itens selecionados \(3 peças \+ 1 pino\)/.test($('part-totals').textContent), 'contador: ' + $('part-totals').textContent);
    // Pino fora da seleção: o resumo avisa e "Só as selecionadas" leva o pino junto
    win.document.querySelectorAll('#part-list li')[0].click();
    win.document.querySelectorAll('#part-list li')[1].dispatchEvent(new win.MouseEvent('click', { bubbles: true, ctrlKey: true }));
    win.document.querySelectorAll('#part-list li')[2].dispatchEvent(new win.MouseEvent('click', { bubbles: true, ctrlKey: true }));
    assert(!S.selected.has(pins[0].id) && S.selected.size === 3, 'seleção: ' + S.selected.size);
    assert(/Fora da seleção: 1 pino destas peças/.test($('part-totals').textContent), 'aviso do pino: ' + $('part-totals').textContent);
    $('export-only-selected').checked = true;
    $('export-only-selected').dispatchEvent(new win.Event('change'));
    assert(/3 peças \+ 1 pino/.test($('export-count').textContent), 'contagem da exportação: ' + $('export-count').textContent);
    // Desfazer/refazer trocam a mensagem da barra
    $('btn-undo').click();
    assert(/^Desfeito: a cena tem 1 peça/.test($('status').textContent), 'status ao desfazer: ' + $('status').textContent);
    $('btn-redo').click();
    assert(/^Refeito: a cena tem 4 peça/.test($('status').textContent), 'status ao refazer: ' + $('status').textContent);
    // "Só 3D" esconde o painel e a vista ocupa a tela
    $('btn-panel').click();
    await new Promise((r) => setTimeout(r, 50));
    assert($('viewer').getBoundingClientRect().height > 550, 'vista não cresceu sem o painel');
    $('btn-panel').click();
  } finally {
    frame.remove();
    localStorage.removeItem('parte3d.panelOff');
  }
});

test('app: marca, importação que pergunta, cores mantidas, nomes legíveis, Dividir honesto e plural certo', async () => {
  const frame = document.createElement('iframe');
  frame.style.cssText = 'width:1100px;height:760px;border:0;position:absolute;left:-3000px;top:0';
  frame.src = '../index.html?teste=marca';
  document.body.appendChild(frame);
  try {
    const win = frame.contentWindow;
    const wait = async (f, ms = 60000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error('tempo esgotado'); await new Promise((r) => setTimeout(r, 100)); } };
    await wait(() => win.__parte3d && win.document.getElementById('btn-example'));
    const $ = (id) => win.document.getElementById(id);
    const S = win.__parte3d.state;
    const css = win.getComputedStyle(win.document.documentElement);
    assert(css.getPropertyValue('--pantanal').trim().toUpperCase() === '#0F3D3E' && css.getPropertyValue('--agua').trim().toUpperCase() === '#2EC4B6', 'cores da marca');
    // Boas-vindas com o mascote oficial e o slogan; nada de widget estranho
    const m = win.document.querySelector('#welcome img.mascot');
    await m.decode();
    assert(m.naturalWidth >= 128 && /mascote/.test(m.src), 'mascote');
    assert(/Sua ideia, camada por camada\./.test($('welcome').textContent), 'slogan');
    assert(!/invoice/i.test(win.document.body.innerHTML), 'elemento alheio ao produto na página');
    // Sem peça: Dividir desligado
    assert($('btn-colorsplit').disabled, 'Dividir ligado sem peça');
    $('btn-example').click();
    await wait(() => S.parts.length === 1);
    const before = S.filaments.map((f) => f.color).join();
    assert($('btn-colorsplit').disabled && !$('colorsplit-hint').hidden, 'Dividir sem seleção devia estar desligado, com dica');
    // Arquivo novo com a cena ocupada: pergunta; "Adicionar" não muda a cor de nada
    const tri = (a, b, c) => `facet normal 0 0 0\nouter loop\nvertex ${a}\nvertex ${b}\nvertex ${c}\nendloop\nendfacet\n`;
    const P = ['0 0 0', '10 0 0', '0 10 0', '0 0 10'];
    const stl = 'solid t\n' + tri(P[0], P[2], P[1]) + tri(P[0], P[1], P[3]) + tri(P[1], P[2], P[3]) + tri(P[0], P[3], P[2]) + 'endsolid t\n';
    const dt = new win.DataTransfer();
    dt.items.add(new win.File([stl], 'Generic-Torus.stl'));
    $('file-input').files = dt.files;
    $('file-input').dispatchEvent(new win.Event('change', { bubbles: true }));
    await wait(() => $('ask').open, 5000);
    const values = [...$('ask-buttons').children].map((b) => b.value).join();
    assert(values === 'quiet,add,replace', 'escolhas: ' + values);
    [...$('ask-buttons').children].find((b) => b.value === 'add').click();
    await wait(() => S.parts.length === 2 && $('busy').hidden);
    assert(S.filaments.slice(0, 3).map((f) => f.color).join() === before.split(',').slice(0, 3).join(), 'cor de filamento mudou ao adicionar');
    assert(/nenhuma peça que já estava mudou de cor/.test($('status').textContent), 'explicação das cores: ' + $('status').textContent);
    const names = [...win.document.querySelectorAll('#part-list .name')].map((n) => n.textContent);
    assert(names.some((t) => /Argola/.test(t)) && !names.some((t) => /Generic-Torus/.test(t)), 'nome legível: ' + names.join(' | '));
    assert(S.parts.some((p) => p.name === 'Generic-Torus'), 'o nome interno não muda');
    // Erro velho some ao selecionar; Dividir liga com seleção
    $('status').classList.add('error');
    win.document.querySelector('#part-list li').click();
    assert(!$('status').classList.contains('error') && !$('btn-colorsplit').disabled, 'erro velho / Dividir');
    $('btn-colorsplit').click();
    await wait(() => S.parts.length > 2 && $('busy').hidden, 120000);
    const msg = $('status').textContent;
    assert(/^Dividido em 3 peças\. 1 pino entre as peças\./.test(msg) && !/\(s\)|divisa/.test(msg), 'mensagem final: ' + msg);
    assert(/^4 itens selecionados \(3 peças \+ 1 pino\)/.test($('overlay-info').textContent), 'contador: ' + $('overlay-info').textContent);
    assert(!$('fil-legend').hidden && /F1.*F2.*F3/.test($('fil-legend').textContent), 'legenda dos filamentos');
    // Excluir tudo: a tela vazia pequena aparece (não as boas-vindas de novo)
    S.selected.clear();
    $('btn-select-all').click();
    $('btn-delete').click();
    assert(!S.parts.length && !$('empty').hidden && $('welcome').hidden, 'tela vazia');
  } finally {
    frame.remove();
  }
});

test('app: trabalho protegido (Exemplo pergunta, inválido não apaga, cópias, memória), Filamentos explicado e pinos opcionais', async () => {
  localStorage.removeItem('parte3d.colorPins');
  const frame = document.createElement('iframe');
  frame.style.cssText = 'width:1100px;height:760px;border:0;position:absolute;left:-3000px;top:0';
  frame.src = '../index.html?teste=2b';
  document.body.appendChild(frame);
  try {
    let win = frame.contentWindow;
    const wait = async (f, ms = 60000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error('tempo esgotado'); await new Promise((r) => setTimeout(r, 100)); } };
    await wait(() => win.__parte3d && win.document.getElementById('btn-example'));
    let $ = (id) => win.document.getElementById(id);
    let S = win.__parte3d.state;
    const answer = async (value) => {
      await wait(() => $('ask').open, 5000);
      [...$('ask-buttons').children].find((b) => b.value === value).click();
      await wait(() => !$('ask').open, 5000);
    };
    const drop = (name, data) => {
      const dt = new win.DataTransfer();
      dt.items.add(new win.File([data], name));
      $('file-input').files = dt.files;
      $('file-input').dispatchEvent(new win.Event('change', { bubbles: true }));
    };
    const pieceVol = async () => {
      let v = 0;
      for (const p of S.parts.filter((x) => !x.pin)) v += await vol({ positions: p.positions, indices: p.indices });
      return v;
    };
    assert(/^v\d+\.\d+\.\d+$/.test($('app-version').textContent), 'versão no topo: ' + $('app-version').textContent);
    assert($('color-pins').checked && /Criar pinos de encaixe/.test($('color-pins').parentElement.textContent), 'checkbox de pinos marcada por padrão');
    // Divide o exemplo com pinos
    $('btn-example').click();
    await wait(() => S.parts.length === 1 && $('busy').hidden);
    win.document.querySelector('#part-list li').click();
    $('btn-colorsplit').click();
    await wait(() => S.parts.length === 4 && $('busy').hidden, 120000);
    const volPins = await pieceVol();
    const ids = S.parts.map((p) => p.id).join();
    // Exemplo de novo: pergunta, e cancelar mantém a divisão
    $('btn-example').click();
    await answer('quiet');
    await wait(() => /cancelado/.test($('status').textContent), 3000);
    assert(S.parts.map((p) => p.id).join() === ids && /cancelado/.test($('status').textContent), 'Exemplo apagou a divisão');
    // Arquivo inválido com "Substituir": mensagem clara e cena intacta
    drop('quebrado.3mf', 'isto não é um zip');
    await answer('replace');
    await wait(() => $('busy').hidden && !$('notice').hidden, 10000);
    assert(S.parts.map((p) => p.id).join() === ids, 'arquivo inválido apagou a cena');
    assert(/notice error/.test($('notice').className) && /quebrado\.3mf/.test($('notice-text').textContent), 'aviso: ' + $('notice-text').textContent);
    // Placa com 6 cópias: diz quantas entraram, quantas ficaram de fora e por quê
    const main = `<?xml version="1.0"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>
      <object id="1" type="model">${TETRA.replace(/PAINT\d/g, '')}</object></resources><build><item objectid="1"/></build></model>`;
    const inst = [0, 1, 2, 3, 4, 5].map((i) => `<model_instance><metadata key="object_id" value="1"/><metadata key="instance_id" value="${i}"/></model_instance>`).join('');
    const settings = `<config><object id="1"><metadata key="name" value="snowman 3d model.stl"/></object><plate><metadata key="plater_id" value="1"/>${inst}</plate></config>`;
    drop('copias.3mf', make3MF(main, { 'Metadata/model_settings.config': settings }));
    await answer('add');
    await wait(() => S.parts.length === 5 && $('busy').hidden, 20000);
    const note = $('notice-text').textContent;
    assert(/6 cópias.*entrou 1, ficaram 5 de fora.*Motivo/.test(note) && /Duplicar/.test(note), 'aviso de cópias: ' + note);
    // Arquivo grande: aviso de memória com Cancelar que não mexe na cena
    const before = S.parts.map((p) => p.id).join();
    drop('grande.3mf', new Uint8Array(16 * 1024 * 1024));
    await answer('add');
    await wait(() => $('ask').open && /Arquivo grande/.test($('ask-title').textContent), 5000);
    await answer('quiet');
    await wait(() => /não foi aberto/.test($('status').textContent), 3000);
    assert(S.parts.map((p) => p.id).join() === before && /não foi aberto/.test($('status').textContent), 'cancelar o arquivo grande');
    // Filamentos: explicação visível no painel e clique muda o filamento da peça selecionada
    assert(/Selecione uma peça e clique/.test($('filament-hint').textContent), 'explicação do painel Filamentos');
    S.selected.clear();
    [...win.document.querySelectorAll('#part-list li')].pop().click();
    const use = win.document.querySelectorAll('#filament-list .use');
    assert(use.length >= 3, 'botões de filamento: ' + use.length);
    use[2].click();
    assert(S.parts[S.parts.length - 1].filament === 3 && /F3/.test($('status').textContent), 'filamento da peça: ' + $('status').textContent);
    // Pinos desligados: só peças por cor, sem pinos nem furos, e o contador sem "+ pino"
    $('color-pins').checked = false;
    $('color-pins').dispatchEvent(new win.Event('change', { bubbles: true }));
    assert(localStorage.getItem('parte3d.colorPins') === '0', 'preferência não guardada');
    $('btn-example').click();
    await answer('replace');
    await wait(() => S.parts.length === 1 && $('busy').hidden);
    win.document.querySelector('#part-list li').click();
    $('btn-colorsplit').click();
    await wait(() => S.parts.length > 1 && $('busy').hidden, 120000);
    assert(S.parts.length === 3 && !S.parts.some((p) => p.pin), 'sem pinos: ' + S.parts.map((p) => p.name).join(' | '));
    assert(/^Dividido em 3 peças\. Sem pinos de encaixe/.test($('status').textContent), 'mensagem: ' + $('status').textContent);
    assert(/^3 peças selecionadas/.test($('overlay-info').textContent) && !/pino/.test($('overlay-info').textContent), 'contador: ' + $('overlay-info').textContent);
    const volNoPins = await pieceVol();
    assert(volNoPins - volPins > 20, `sem furos: ${volNoPins.toFixed(0)} mm³ sem pinos vs ${volPins.toFixed(0)} com pinos`);
    // Ao reabrir, a escolha continua
    win.location.reload();
    await new Promise((r) => setTimeout(r, 300));
    win = frame.contentWindow;
    await wait(() => win.__parte3d && win.document.getElementById('color-pins'));
    $ = (id) => win.document.getElementById(id);
    assert(!$('color-pins').checked, 'preferência de pinos esquecida ao reabrir');
  } finally {
    frame.remove();
    localStorage.removeItem('parte3d.colorPins');
  }
});

test('celular: região e curva com botões na vista, painel que aparece ao abrir, painel travado ao processar e alvos de toque', async () => {
  const frame = document.createElement('iframe');
  frame.style.cssText = 'width:375px;height:812px;border:0;position:absolute;left:-3000px;top:0';
  frame.src = '../index.html?teste=celular2';
  document.body.appendChild(frame);
  try {
    const win = frame.contentWindow;
    const wait = async (f, ms = 60000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error('tempo esgotado'); await new Promise((r) => setTimeout(r, 100)); } };
    await wait(() => win.__parte3d && win.document.getElementById('btn-example'));
    const $ = (id) => win.document.getElementById(id);
    const S = win.__parte3d.state;
    const side = win.document.querySelector('.sidebar');
    win.localStorage.setItem('parte3d.panelOff', '');
    $('btn-example').click();
    await wait(() => S.parts.length === 1 && $('busy').hidden);
    // Alvos de toque
    const h = (el) => el.getBoundingClientRect().height;
    assert(h(win.document.querySelector('#part-list .eye')) >= 40 && h(win.document.querySelector('#part-list li')) >= 44, 'ícones e linhas da lista pequenos demais');
    assert(h($('btn-undo')) >= 44, 'botões do topo pequenos demais');
    // Abrir a ferramenta rola a lista lateral até o painel, sem rolar a página
    win.document.querySelector('.tool-tile[data-panel=colors]').click();
    const panel = win.document.querySelector('.panel.tool[data-panel=colors]');
    await wait(() => Math.abs(panel.getBoundingClientRect().top - side.getBoundingClientRect().top) < 12, 3000);
    assert(win.scrollY === 0 && win.document.querySelector('.topbar').getBoundingClientRect().top === 0, 'a página rolou e escondeu a barra de cima');
    // Região: a barra aparece com "Separar região" desligado até escolher; "Sair" encerra
    $('region-on').click();
    assert(!$('mode-bar').hidden && $('mode-ok').disabled && /Separar região/.test($('mode-ok').textContent), 'barra da região');
    $('mode-cancel').click();
    assert(!$('region-on').checked && $('mode-bar').hidden, 'Sair da região');
    // Durante o processamento o painel não responde (nada de tocar Dividir duas vezes)
    win.document.querySelector('#part-list li').click();
    $('btn-colorsplit').click();
    await wait(() => !$('busy').hidden, 3000);
    assert(side.inert, 'painel ativo durante o processamento');
    await wait(() => $('busy').hidden && S.parts.length > 1, 120000);
    assert(!side.inert, 'painel continuou travado depois');
    // Curva: botões Terminar / Apagar ponto / Cancelar no lugar de Enter, Backspace e Esc
    S.selected.clear();
    win.document.querySelector('#part-list li').click();
    win.document.querySelector('.tool-tile[data-panel=cut]').click();
    $('btn-curve-draw').click();
    assert(!$('mode-bar').hidden && $('mode-bar').dataset.mode === 'curve' && $('mode-ok').disabled && /Terminar/.test($('mode-ok').textContent), 'barra da curva');
    $('mode-cancel').click();
    assert($('mode-bar').hidden && /cancelada/.test($('status').textContent), 'cancelar a curva');
  } finally {
    frame.remove();
  }
});

// --- Corte por contorno -------------------------------------------------------------------
const towerRing = (z, k = 64) => {
  // Torre do exemplo: cone de raio 14 (z = 25) a 10 (z = 75), centrado em x = -55; 40 lados
  const r = 14 - 4 * (z - 25) / 50;
  return Array.from({ length: k }, (_, i) => [-55 + r * Math.cos((i / k) * 2 * Math.PI), r * Math.sin((i / k) * 2 * Math.PI), z]);
};
const CONN = { enabled: true, mode: 'loose', diameter: 5, length: 10, tolerance: 0.15, wall: 2, shape: 'cyl', perArea: 0, labels: false };
const cylMesh = (r, z0, z1, segs = 48) => {
  const pos = [0, 0, z0, 0, 0, z1];
  for (let j = 0; j < segs; j++) { const a = (2 * Math.PI * j) / segs; pos.push(r * Math.cos(a), r * Math.sin(a), z0, r * Math.cos(a), r * Math.sin(a), z1); }
  const idx = [];
  for (let j = 0; j < segs; j++) {
    const a0 = 2 + j * 2, a1 = 2 + ((j + 1) % segs) * 2;
    idx.push(0, a1, a0, 1, a0 + 1, a1 + 1, a0, a1, a1 + 1, a0, a1 + 1, a0 + 1);
  }
  return { positions: new Float32Array(pos), indices: new Uint32Array(idx), paint: null };
};

test('contorno: traço só aceita volta fechada; normal do traço aponta para quem vê girar anti-horário', () => {
  const ring = towerRing(40);
  assert(isClosedTrace(ring), 'volta fechada recusada');
  assert(!isClosedTrace(ring.slice(0, 30)), 'meia volta aceita');
  const n = traceNormal(ring);
  assert(near(n[2], 1, 1e-6), 'normal ' + n);
  const s = smoothTrace(ring, 2, 0.3);
  assert(s.length > 50 && s.every((p) => near(p[2], 40, 1e-6)), 'suavizar tira a linha do lugar');
});

test('contorno: ponto que escorrega pela borda da silhueta é ignorado, parede vista de lado não', () => {
  // Elmo do Loki: na borda do chifre o raio passou raspando e acertou o elmo a ~100 mm, com o mouse parado
  assert(isTraceSlip(100, 3, 2), 'salto de 100 mm com o mouse quase parado');
  assert(!isTraceSlip(1, 3, 3), 'passo normal');
  assert(!isTraceSlip(4, 3, 3), 'parede bem inclinada (o ponto anda 4x mais do que o mouse)');
  assert(!isTraceSlip(30, 3, 90), 'mouse rápido, mas o salto acompanha');
  assert(!isTraceSlip(100, 0, 2), 'sem escala na tela: não decide');
});

test('contorno: quem passa do começo também fecha (as pontas que sobram saem); membrana passa pelo traço', () => {
  const ring = towerRing(40, 64);
  const over = [...ring, ...ring.slice(0, 12)]; // volta e mais um pedaço, como quem passa do ponto inicial
  const c = closableTrace(over);
  assert(c && c.length >= 60 && c.length <= 66, 'passou do começo: ' + (c && c.length));
  assert(isClosedTrace(over) && !isClosedTrace(ring.slice(0, 30)), 'meia volta não fecha');
  // Membrana: vale a altura do traço na borda, fica entre a menor e a maior dentro, plana se o traço é plano
  const poly = Array.from({ length: 40 }, (_, i) => { const a = (i / 40) * 2 * Math.PI; return [10 * Math.cos(a), 10 * Math.sin(a)]; });
  const h = poly.map(([x]) => 5 + 0.3 * x + 0.02 * x * x);
  const f = membrane(poly, h);
  assert(near(f(poly[3][0], poly[3][1]), h[3], 1e-6), 'na borda');
  const mid = f(0, 0);
  assert(mid > Math.min(...h) && mid < Math.max(...h), 'dentro: ' + mid);
  const g = membrane(poly, poly.map(() => 7));
  assert(near(g(2, -3), 7, 1e-9) && near(g(30, 0), 7, 1e-9), 'traço plano dá tampa plana');
});

// Chifre (cilindro r) saindo de uma esfera maciça de 40 mm, fora do centro: a base do chifre é curva (não cabe num
// plano). O traço é a junta chifre-esfera, como o Rick desenhou no elmo do Loki.
async function hornOnSphere(r = 10, cx = 18, top = 75) {
  const horn = cylMesh(r, 0, top);
  for (let i = 0; i < horn.positions.length; i += 3) horn.positions[i] += cx;
  const part = await run('union', { parts: [{ ...uvSphere(40, 48, 96), paint: null }, horn] });
  const rr = r + 0.05;
  const trace = Array.from({ length: 120 }, (_, i) => {
    const a = (i / 120) * 2 * Math.PI, x = cx + rr * Math.cos(a), y = rr * Math.sin(a);
    return [x, y, Math.sqrt(1600 - x * x - y * y)];
  });
  const normals = trace.map((p) => p.map((v) => v / 40));
  // Volume do chifre acima da esfera (integral na grade, com o fator do polígono de 48 lados)
  let above = 0;
  const N = 300, k = (48 * Math.sin((2 * Math.PI) / 48)) / (2 * Math.PI);
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
    const x = cx - r + ((i + 0.5) / N) * 2 * r, y = -r + ((j + 0.5) / N) * 2 * r;
    if ((x - cx) ** 2 + y ** 2 <= r * r) above += (top - Math.sqrt(1600 - x * x - y * y)) * ((2 * r) / N) ** 2;
  }
  const zmin = Math.min(...trace.map((p) => p[2]));
  return { part, trace, normals, above: above * k, zmin, r, cx };
}
const overlapOf = async (a, b) => (await vol(a)) + (await vol(b)) - (await vol(await run('union', { parts: [a, b] })));
const moved = (m, d) => {
  const p = Float32Array.from(m.positions);
  for (let i = 0; i < p.length; i += 3) { p[i] += d[0]; p[i + 1] += d[1]; p[i + 2] += d[2]; }
  return { positions: p, indices: m.indices, paint: null };
};

test('contorno: a peça girada dá o mesmo corte e o mesmo aparo que a peça reta (conta feita no sistema da tampa)', async () => {
  const h = await hornOnSphere(14, 16, 70);
  // Giro fora dos eixos (40° em X, depois 25° em Y)
  const [a, b] = [40, 25].map((g) => (g * Math.PI) / 180);
  const turn = ([x, y, z]) => {
    const y1 = y * Math.cos(a) - z * Math.sin(a), z1 = y * Math.sin(a) + z * Math.cos(a);
    return [x * Math.cos(b) + z1 * Math.sin(b), y1, -x * Math.sin(b) + z1 * Math.cos(b)];
  };
  const P = Float32Array.from(h.part.positions);
  for (let i = 0; i < P.length; i += 3) P.set(turn(P.subarray(i, i + 3)), i);
  const straight = { part: h.part, trace: h.trace, normals: h.normals, conn: { kind: 'none' }, cap: 'flat' };
  const tilted = { ...straight, part: { ...h.part, positions: P }, trace: h.trace.map(turn), normals: h.normals.map(turn) };
  const got = [];
  for (const q of [straight, tilted]) {
    const pv = await run('contourCut', { ...q, preview: true });
    const r = await run('contourCut', { ...q, normal: pv.normal });
    got.push([pv.preview.trim, await vol(r.parts[0]), await vol(r.parts[1])]);
    const t = pv.preview.meshes.find((m) => m.role === 'trim'), tb = bbox(t.positions), pb = bbox(q.part.positions);
    assert([0, 1, 2].every((k) => tb.min[k] > pb.min[k] - 0.1 && tb.max[k] < pb.max[k] + 0.1), 'aparo no lugar da peça');
    const all = bbox(Float32Array.from([...r.parts[0].positions, ...r.parts[1].positions]));
    assert([0, 1, 2].every((k) => near(all.min[k], pb.min[k], 0.01) && near(all.max[k], pb.max[k], 0.01)), 'partes voltam para o lugar');
  }
  got[0].forEach((v, k) => assert(Math.abs(v - got[1][k]) < Math.max(1, v * 1e-4), `reta ${got[0]} · girada ${got[1]}`));
});

test('contorno: base curva (chifre na esfera): tampa segue a curva, sem saia; tampa plana apara e a prévia mostra', async () => {
  const h = await hornOnSphere(14, 16, 70);
  const vt = await vol(h.part);
  const curve = await run('contourCut', { part: h.part, trace: h.trace, normals: h.normals, conn: { kind: 'none' } });
  const [c1, r1] = curve.parts;
  const v1 = await vol(c1), w1 = await vol(r1);
  assert(curve.cap === 'curve' && curve.pieces === 1 && curve.parts.length === 2, 'peças ' + curve.pieces);
  // A membrana fica até ~2,5 mm abaixo da esfera no meio do chifre (ela é lisa, a esfera curva): uns 3% a mais
  assert(Math.abs(v1 - h.above) / h.above < 0.05, `recorte ${v1.toFixed(0)} mm³, chifre acima da esfera ~${h.above.toFixed(0)}`);
  assert(Math.abs(v1 + w1 - vt) / vt < 0.001, 'soma');
  const b = bbox(c1.positions);
  assert(b.min[2] > h.zmin - 0.1, 'recorte não desce abaixo do traço: ' + b.min[2]);
  assert(b.min[0] > h.cx - h.r - 0.5 && b.max[0] < h.cx + h.r + 0.5, 'sem saia para fora do traço');
  // Tampa plana: a prévia mostra o aparo (em vermelho) antes; o corte leva a base junto
  const pv = await run('contourCut', { part: h.part, trace: h.trace, normals: h.normals, conn: { kind: 'none' }, cap: 'flat', preview: true });
  assert(pv.preview && pv.preview.cap === 'flat' && pv.preview.meshes.some((m) => m.role === 'trim'), 'prévia do aparo');
  const flat = await run('contourCut', { part: h.part, trace: h.trace, normals: h.normals, conn: { kind: 'none' }, cap: 'flat', normal: pv.normal });
  const v2 = await vol(flat.parts[0]);
  assert(v2 > v1 * 1.01, `a tampa plana leva a base junto: ${v2.toFixed(0)} vs ${v1.toFixed(0)}`);
  assert(Math.abs(pv.preview.trim - (v2 - v1)) / (v2 - v1) < 0.1, `aparo ${pv.preview.trim.toFixed(0)} vs ${(v2 - v1).toFixed(0)}`);
  // Plano perpendicular à normal do traço, no ponto mais baixo dele
  const n = flat.normal, along = (P) => { let m = Infinity; for (let i = 0; i < P.length; i += 3) m = Math.min(m, P[i] * n[0] + P[i + 1] * n[1] + P[i + 2] * n[2]); return m; };
  const low = Math.min(...h.trace.map((q) => q[0] * n[0] + q[1] * n[1] + q[2] * n[2]));
  assert(near(along(flat.parts[0].positions), low, 0.3), `tampa plana no ponto mais baixo do traço: ${along(flat.parts[0].positions)} vs ${low}`);
});

test('contorno: traço na base abaulada, fora do chifre: a tampa continua o domo (o resto não fica com um bolso)', async () => {
  // Como o elmo do Loki: o traço passa na placa abaulada, logo fora do colar. Só a membrana pelo traço afundava no
  // domo e o recorte levava uma lente da placa (~750 mm³ aqui); a tampa agora continua a superfície em volta.
  const h = await hornOnSphere(14, 16, 70);
  const rr = 14.6;
  const trace = Array.from({ length: 120 }, (_, i) => {
    const a = (i / 120) * 2 * Math.PI, x = 16 + rr * Math.cos(a), y = rr * Math.sin(a);
    return [x, y, Math.sqrt(1600 - x * x - y * y)];
  });
  const normals = trace.map((p) => p.map((v) => v / 40));
  const r = await run('contourCut', { part: h.part, trace, normals, conn: { kind: 'none' } });
  assert(r.pieces === 1 && r.parts.length === 2, 'peças');
  const vs = await vol({ ...uvSphere(40, 48, 96), paint: null }), vr = await vol(r.parts[1]);
  assert(vs - vr < 150, `o resto perdeu ${(vs - vr).toFixed(0)} mm³ da esfera (bolso na base)`);
  assert(vr - vs < 400, `o resto ficou com ${(vr - vs).toFixed(0)} mm³ do chifre`);
});

test('contorno: pinos na tampa curva, perpendiculares a ela, com furo nas duas peças; pino grande demais avisa e sugere', async () => {
  const h = await hornOnSphere();
  const none = await run('contourCut', { part: h.part, trace: h.trace, normals: h.normals, conn: { kind: 'none' } });
  const conn = { kind: 'pins', count: 2, diameter: 4, length: 10, tolerance: 0.15 };
  const pv = await run('contourCut', { part: h.part, trace: h.trace, normals: h.normals, conn, preview: true });
  assert(pv.preview.joint.placed === 2 && pv.preview.meshes.some((m) => m.role === 'joint'), 'prévia dos pinos: ' + JSON.stringify(pv.preview.joint));
  const r = await run('contourCut', { part: h.part, trace: h.trace, normals: h.normals, conn, normal: pv.normal });
  assert(r.pins === 2 && r.parts.filter((p) => p.pin).length === 2, 'pinos ' + r.pins);
  const hole = Math.PI * 2.15 ** 2 * 5.3 * 2 * 0.9;
  assert(await vol(none.parts[0]) - await vol(r.parts[0]) > hole && await vol(none.parts[1]) - await vol(r.parts[1]) > hole, 'furo nas duas peças');
  const big = await run('contourCut', { part: h.part, trace: h.trace, normals: h.normals, conn: { ...conn, count: 0, diameter: 19 }, preview: true });
  assert(big.preview.joint.placed === 0 && /Cabe pino de até/.test(big.preview.joint.warn), 'aviso: ' + big.preview.joint.warn);
});

test('contorno: base fina (placa de 3 mm) — o pino entra pouco nela e mais no poste; formatos hexagonal e cavilha', async () => {
  // Placa 80×80×3 com um poste de raio 10 em cima (o poste é o recorte, menor); traço no poste, 0,6 mm acima da placa
  const plate = cube(1);
  for (let i = 0; i < plate.positions.length; i += 3) {
    plate.positions[i] = plate.positions[i] * 80 - 40; plate.positions[i + 1] = plate.positions[i + 1] * 80 - 40; plate.positions[i + 2] *= 3;
  }
  const part = await run('union', { parts: [plate, cylMesh(10, 0, 40)] });
  const trace = Array.from({ length: 96 }, (_, i) => { const a = (i / 96) * 2 * Math.PI; return [10.05 * Math.cos(a), 10.05 * Math.sin(a), 3.6]; });
  const normals = trace.map(([x, y]) => [x / 10.05, y / 10.05, 0]);
  for (const shape of ['hex', 'dowel']) {
    const conn = { kind: 'pins', shape, count: 1, diameter: 5, length: 12, tolerance: 0.15 };
    const pv = await run('contourCut', { part, trace, normals, conn, preview: true });
    const j = pv.preview.joint;
    assert(j.placed === 1 && !j.warn && j.shape === shape, `${shape}: prévia ` + JSON.stringify(j));
    assert(j.shallow && j.shallow.side === 'o resto' && j.shallow.depth <= 2.5 && j.shallow.length > 11, `${shape}: fundo raso no resto ` + JSON.stringify(j.shallow));
    const r = await run('contourCut', { part, trace, normals, conn, normal: pv.normal });
    const [cut, rest, pin] = r.parts;
    assert(r.pins === 1 && pin?.pin, `${shape}: pino solto`);
    for (const m of [cut, rest, pin]) { const v = await run('validate', { mesh: m }); assert(v.volume > 0 && !v.repair, `${shape}: fechada`); }
    // O furo raso não fura a placa por baixo: a área do fundo da placa continua inteira
    const P = rest.positions, I = rest.indices;
    let bottom = 0;
    for (let t = 0; t < I.length; t += 3) {
      const [a, b2, c] = [I[t], I[t + 1], I[t + 2]].map((k) => [P[k * 3], P[k * 3 + 1], P[k * 3 + 2]]);
      if (a[2] < 0.01 && b2[2] < 0.01 && c[2] < 0.01) bottom += Math.abs((b2[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b2[1] - a[1])) / 2;
    }
    assert(Math.abs(bottom - 6400) < 1, `${shape}: fundo da placa intacto (${bottom.toFixed(1)} mm²)`);
    const ps = bbox(pin.positions).size;
    assert(Math.abs(ps[2] - (j.shallow.length)) < 0.05, `${shape}: comprimento do pino ${ps[2]} x ${j.shallow.length}`);
    if (shape === 'hex') assert(Math.abs(Math.max(ps[0], ps[1]) - 5 / Math.cos(Math.PI / 6)) < 0.05, 'hexágono de 5 mm entre faces: ' + ps);
  }
});

test('conectores como no Orca: preso, pressão (trava ao puxar), cônico e chanfrado', async () => {
  const base = { enabled: true, diameter: 6, length: 16, tolerance: 0.2, wall: 2, perArea: 0, labels: false, shape: 'cyl', style: 'prism' };
  const cut = (conn) => run('cut', { part: cube(40), normal: [0, 0, 1], offset: 20, conn });
  const closed = async (ps) => { for (const m of ps) { const v = await run('validate', { mesh: m }); assert(v.volume > 0 && !v.repair, 'fechada'); } };
  // Preso: sem peça solta; uma ganha o pino, a outra perde o furo (um pouco maior, pela folga)
  const plug = await cut({ ...base, kind: 'plug', mode: 'fixed' });
  assert(plug.pins >= 1 && plug.parts.length === 2 && !plug.parts.some((p) => p.pin), 'preso: ' + plug.parts.length);
  await closed(plug.parts);
  const [pa, pb] = await Promise.all(plug.parts.map(vol));
  assert(pa > 32000 && pb < 32000 && pa - 32000 > 0 && 32000 - pb > pa - 32000, `preso: ${pa.toFixed(0)} / ${pb.toFixed(0)}`);
  // Cônico preso: o pino tem menos volume que o reto
  const fr = await cut({ ...base, kind: 'plug', mode: 'fixed', style: 'frustum' });
  assert(await vol(fr.parts[0]) - 32000 < pa - 32000 - 10, 'cônico menor que o reto');
  // Pressão: montado, o ressalto fica no sulco (quase não encosta); puxando 0,5 mm, o ressalto bate na borda do sulco
  const snap = await cut({ ...base, kind: 'snap', mode: 'fixed' });
  assert(snap.pins >= 1 && snap.parts.length === 2, 'pressão: ' + snap.parts.length);
  await closed(snap.parts);
  const [s0, s1] = snap.parts;
  const zOf = (m) => bbox(m.positions);
  // A peça com o pino é a que sai do plano (passa de z = 20 para o outro lado)
  const pinUp = zOf(s1).min[2] < 19.5 ? s1 : s0, other = pinUp === s1 ? s0 : s1;
  const dir = zOf(pinUp).min[2] < 19.5 ? 1 : -1; // puxar = afastar a peça do pino
  const rest = await overlapOf(pinUp, other);
  const pulled = await overlapOf(moved(pinUp, [0, 0, dir * 0.5]), other);
  assert(rest < 0.5, 'montado sem forçar: ' + rest.toFixed(3));
  assert(pulled > rest + 0.3, 'puxando, o ressalto prende: ' + pulled.toFixed(3));
  // Chanfrado solto: pino solto com menos volume que o cilindro reto
  const ch = await cut({ ...base, kind: 'dowel', mode: 'separate', style: 'chamfer' });
  const pin = ch.parts.find((p) => p.pin);
  assert(pin, 'pino solto');
  const vp = await vol(pin), vcyl = Math.PI * 9 * 16;
  assert(vp < vcyl * 0.97 && vp > vcyl * 0.8, `chanfrado ${vp.toFixed(0)} x ${vcyl.toFixed(0)}`);
  // Hexagonal reto: furo hexagonal (pino solto de 6 mm entre faces)
  const hx = await cut({ ...base, kind: 'dowel', mode: 'separate', shape: 'hex' });
  const hp = bbox(hx.parts.find((p) => p.pin).positions).size;
  assert(Math.abs(Math.max(hp[0], hp[1]) - 6 / Math.cos(Math.PI / 6)) < 0.05, 'hexágono: ' + hp);
});

test('contorno: pino preso e de pressão perpendiculares à tampa, sem peça solta', async () => {
  const h = await hornOnSphere(14, 16, 70);
  for (const pinKind of ['plug', 'snap']) {
    const conn = { kind: 'pins', pinKind, shape: 'cyl', style: 'prism', count: 1, diameter: 5, length: 12, tolerance: 0.15 };
    const pv = await run('contourCut', { part: h.part, trace: h.trace, normals: h.normals, conn, preview: true });
    assert(pv.preview.joint.placed === 1 && pv.preview.meshes.some((m) => m.role === 'joint'), pinKind + ': prévia');
    const r = await run('contourCut', { part: h.part, trace: h.trace, normals: h.normals, conn, normal: pv.normal });
    assert(r.pins === 1 && r.parts.length === 2 && !r.parts.some((p) => p.pin), pinKind + ': peças ' + r.parts.map((p) => p.suffix));
    for (const m of r.parts) { const v = await run('validate', { mesh: m }); assert(v.volume > 0 && !v.repair, pinKind + ': fechada'); }
    assert(await overlapOf(r.parts[0], r.parts[1]) < 0.5, pinKind + ': montado sem forçar');
  }
});

test('encaixe individual: ficha normaliza, copia medidas sem mover e encurta para caber', () => {
  const a = normPin({ p: [1, 2, 3], kind: 'dowel', shape: 'sq', style: 'frustum', size: 6, len2: 9, up: 5, down: 7, tol: 0.2, angle: 190 });
  assert(a.style === 'prism' && a.len2 === 9 && a.angle === -170, 'cônico solto vira reto; giro dá a volta: ' + JSON.stringify(a));
  assert(normPin({ ...a, kind: 'snap' }).shape === 'cyl' && normPin({ ...a, shape: 'hex' }).len2 === 0, 'pressão é redondo; só o quadrado estica');
  assert(normPin({ ...a, size: 'x', up: 900 }).size === 5 && normPin({ ...a, up: 900 }).up === 60, 'limites');
  const b = copyPinSettings(a, normPin({ p: [9, 9, 9] }));
  assert(b.p[0] === 9 && b.size === 6 && b.shape === 'sq', 'copia só as medidas');
  assert(holeSides(a).length === 2 && holeSides(normPin({ ...a, kind: 'plug', male: 'up' }))[0] === 'down', 'lado do furo');
  const f = fitPinDepth(a, { up: 12, down: 2.4 });
  assert(f.up === 5 && f.down === 2.4 && fitPinDepth(a, { up: 0, down: 5 }) === null, 'encurta só o lado que não cabe');
  assert(pinLevel([]) === 'ok' && pinLevel([{ type: 'thin', side: 'up' }]) === 'warn' && pinLevel([{ type: 'near', other: 0 }]) === 'bad', 'gravidade');
});

test('encaixe individual no corte por plano: prévia, conferência e cada pino com as próprias medidas', async () => {
  const conn = { enabled: true, kind: 'dowel', mode: 'separate', diameter: 5, length: 12, tolerance: 0.2, wall: 2, perArea: 0, labels: false, shape: 'cyl', style: 'prism' };
  const box = cube(40);
  const at = { part: box, normal: [0, 0, 1], offset: 20 };
  const { edit } = await run('cutPlan', { ...at, conn });
  assert(edit.pins.length === 1 && !edit.pins[0].issues.length && near(edit.pins[0].spec.up, 6), 'prévia: ' + JSON.stringify(edit.pins.map((p) => [p.spec, p.issues])));
  assert(near(edit.normal[2], 1) && near(await vol(edit.up), 32000, 1) && near(await vol(edit.down), 32000, 1), 'as duas peças para a vista separada');
  let fa = 0;
  for (let i = 0; i < edit.face.length; i += 9) fa += area(edit.face.slice(i, i + 3), edit.face.slice(i + 3, i + 6), edit.face.slice(i + 6, i + 9));
  assert(near(fa, 1600, 0.5), 'área da face: ' + fa);
  const base = { ...edit.pins[0].spec };
  const chk = (o, others = [], full = false) => run('pinCheck', { pin: { ...base, ...o }, others, full });
  const kinds = async (...a) => (await chk(...a)).issues.map((i) => i.type).join();
  assert(await kinds({ p: [20, 20, 20] }) === '', 'no meio cabe');
  // Furo de raio 2,7: a 3,2 mm da borda sobra 0,5 mm de parede; a 2 mm passa da face e fura a parede
  assert(await kinds({ p: [3.2, 20, 20] }) === 'thin,thin', 'parede fina: ' + await kinds({ p: [3.2, 20, 20] }));
  assert(/face.*through/.test(await kinds({ p: [2, 20, 20] })), 'passa da face: ' + await kinds({ p: [2, 20, 20] }));
  assert(await kinds({ p: [20, 20, 20], up: 25 }) === 'through', 'fundo demais fura em cima');
  assert(await kinds({ p: [20, 20, 20] }, [{ ...base, p: [24, 20, 20] }]) === 'near' && await kinds({ p: [20, 20, 20] }, [{ ...base, p: [28, 20, 20] }]) === '', 'pinos encostados');
  const full = await chk({ p: [20, 20, 20] }, [], true);
  assert(Math.abs(full.room.up - 18.6) < 0.25, 'cabe até 18,6 mm (20 − folga − 1 de parede): ' + full.room.up);
  // Solto quadrado girado, preso em D e de pressão invertido, no mesmo corte
  const pins = [
    { ...base, p: [10, 10, 20], shape: 'sq', size: 4, len2: 8, up: 5, down: 9, angle: 45 },
    { ...base, p: [30, 10, 20], kind: 'plug', shape: 'd', size: 6, down: 7, male: 'up' },
    { ...base, p: [20, 30, 20], kind: 'snap', size: 6, up: 8, male: 'down' },
  ];
  const r = await run('cut', { ...at, conn: { ...conn, pins } });
  const loose = r.parts.filter((p) => p.pin), [A2, B2] = r.parts;
  assert(r.pins === 3 && r.parts.length === 3 && loose.length === 1, 'peças: ' + r.parts.map((p) => p.suffix));
  for (const m of r.parts) { const v = await run('validate', { mesh: m }); assert(v.volume > 0 && !v.repair, 'fechada: ' + m.suffix); }
  assert(near(await vol(loose[0]), 4 * 8 * 14, 0.5), 'pino retangular de 4 × 8 × 14: ' + await vol(loose[0]));
  assert(near(bbox(A2.positions).min[2], 13, 0.01) && near(bbox(B2.positions).max[2], 28, 0.01), `machos: A desce até ${bbox(A2.positions).min[2]}, B sobe até ${bbox(B2.positions).max[2]}`);
  assert(await overlapOf(A2, B2) < 0.5, 'montado sem forçar: ' + await overlapOf(A2, B2));
  // Furo quadrado girado 45° (4 × 8 de base na diagonal): fica com os lados retos em X e Y
  const holes = 32000 - await vol(B2) + (await vol(A2) - 32000);
  assert(holes > 0 && r.pinSites.length === 3, 'furos e registro dos pinos');
  const none = await run('cut', { ...at, conn: { ...conn, enabled: false, pins: [] } });
  assert(none.parts.length === 2 && near(await vol(none.parts[0]), 32000, 1), 'sem pinos: faces lisas');
});

test('contorno: borda cheia de vértices não vira um pino por migalha da face (era 8 no chifre do Loki)', async () => {
  // Cilindro oval com 1500 pontos na borda e 0,02 mm de ruído: recuar essa borda deixa ilhas de área quase zero
  const N = 1500, P = [], I = [];
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const R = Array.from({ length: N }, () => 1 + 0.02 * (rnd() - 0.5) / 14);
  for (const z of [0, 40]) for (let i = 0; i < N; i++) { const a = (i / N) * 2 * Math.PI; P.push(24 * R[i] * Math.cos(a), 14 * R[i] * Math.sin(a), z); }
  P.push(0, 0, 0, 0, 0, 40);
  for (let i = 0; i < N; i++) { const j = (i + 1) % N; I.push(i, j, N + j, i, N + j, N + i, 2 * N, j, i, 2 * N + 1, N + i, N + j); }
  const part = { positions: new Float32Array(P), indices: new Uint32Array(I) };
  const conn = { enabled: true, kind: 'dowel', mode: 'separate', diameter: 5, length: 12, tolerance: 0.15, wall: 1.2, perArea: 0, labels: false, shape: 'cyl', style: 'prism' };
  const r = await run('cut', { part, normal: [0, 0, 1], offset: 20, conn });
  assert(r.pins === 1, 'pinos: ' + r.pins);
});

test('encaixe individual no contorno: arrastar para a tampa curva, mudar um só e cortar como na prévia', async () => {
  const h = await hornOnSphere(14, 16, 70);
  const conn = { kind: 'pins', pinKind: 'dowel', shape: 'cyl', style: 'prism', count: 2, diameter: 4, length: 10, tolerance: 0.15 };
  const args = { part: h.part, trace: h.trace, normals: h.normals, conn };
  const pv = await run('contourCut', { ...args, preview: true });
  const { edit } = pv.preview;
  assert(edit.pins.length === 2 && edit.pins.every((q) => !q.issues.length), 'automáticos cabem: ' + JSON.stringify(edit.pins.map((q) => q.issues)));
  const [a, b] = edit.pins.map((q) => q.spec);
  // Fora da face (3 mm acima): a conferência leva o pino de volta para a tampa
  const lifted = await run('pinCheck', { pin: { ...a, p: a.p.map((v, k) => v + edit.normal[k] * 3) }, others: [], full: true });
  assert(Math.hypot(...lifted.p.map((v, k) => v - a.p[k])) < 0.05, 'volta para a tampa');
  const a2 = { ...a, kind: 'plug', shape: 'hex', size: 5, up: 4, male: 'down' };
  const r = await run('contourCut', { ...args, normal: pv.normal, pins: [a2, b] });
  assert(r.pins === 2 && r.parts.filter((p) => p.pin).length === 1, 'um preso e um solto: ' + r.parts.map((p) => p.suffix));
  for (const m of r.parts) { const v = await run('validate', { mesh: m }); assert(v.volume > 0 && !v.repair, 'fechada'); }
  const ps = bbox(r.parts.find((p) => p.pin).positions).size;
  assert(near(ps[2], b.up + b.down, 0.02) && near(ps[0], 4, 0.05), 'o outro pino não mudou: ' + ps);
  assert(await overlapOf(r.parts[0], r.parts[1]) < 0.5, 'montado sem forçar');
  // Sem mexer: igual ao corte automático de sempre
  const pv2 = await run('contourCut', { ...args, preview: true });
  const same = await run('contourCut', { ...args, normal: pv2.normal, pins: pv2.preview.edit.pins.map((q) => q.spec) });
  const auto = await run('contourCut', { ...args, normal: pv2.normal });
  for (let k = 0; k < 2; k++) assert(near(await vol(same.parts[k]), await vol(auto.parts[k]), 0.5), 'fichas = automático');
});

test('app: editar os encaixes na prévia do corte (arrastar, mudar um só, inverter, desfazer, tirar e cortar)', async () => {
  localStorage.removeItem('parte3d.jointApart');
  const frame = document.createElement('iframe');
  frame.style.cssText = 'width:1100px;height:760px;border:0;position:absolute;left:-3000px;top:0';
  frame.src = '../index.html?teste=encaixe';
  document.body.appendChild(frame);
  try {
    const win = frame.contentWindow;
    const wait = async (f, what = '', ms = 60000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error('tempo esgotado ' + what); await new Promise((r) => setTimeout(r, 30)); } };
    await wait(() => win.__parte3d && win.document.getElementById('btn-example'), 'abrir');
    const $ = (id) => win.document.getElementById(id);
    const { state: S, viewer: V, joints: J } = win.__parte3d;
    const set = (id, v) => { $(id).value = v; $(id).dispatchEvent(new win.Event('change', { bubbles: true })); };
    const c = cube(60);
    const dt = new win.DataTransfer();
    dt.items.add(new win.File([toSTL(c)], 'cubo.stl'));
    $('file-input').files = dt.files;
    $('file-input').dispatchEvent(new win.Event('change', { bubbles: true }));
    await wait(() => S.parts.length === 1 && $('busy').hidden, 'importar');
    if (!S.selected.size) win.document.querySelector('#part-list li').click();
    win.document.querySelector('#tool-grid [data-tool="cut"], #tool-grid button[data-panel="cut"]')?.click();
    win.document.querySelector('#conn-kind [data-kind="dowel"]').click();
    $('btn-cut-pins').click();
    await wait(() => J.active && $('busy').hidden, 'prévia');
    assert(S.parts.length === 1 && !$('joint-editor').hidden && J.items.length === 2, 'prévia não corta e mostra os pinos: ' + J.items.length);
    const settle = async () => { await new Promise((r) => setTimeout(r, 30)); await J.settle(); };
    // Só o pino escolhido muda
    set('je-size', 8);
    await settle();
    assert(J.items[0].spec.size === 8 && J.items[1].spec.size === 5, 'mudou só um: ' + J.items.map((q) => q.spec.size));
    // Arrastar com o mouse de verdade, da base do pino para o lado
    const el = V.renderer.domElement;
    const ev = (type, x, y, o = {}) => el.dispatchEvent(new win.PointerEvent(type, { clientX: x, clientY: y, button: 0, buttons: type === 'pointerup' ? 0 : 1, pointerId: 1, bubbles: true, ...o }));
    el.setPointerCapture = () => {};
    const p0 = [...J.items[1].spec.p], other = [...J.items[0].spec.p];
    const s0 = V.jointScreen(1);
    const to = [p0[0], p0[1] + (p0[1] > S.parts[0].positions[1] + 30 ? -6 : 6), p0[2]];
    const s1 = V.screenOf(S.parts[0].id, to);
    ev('pointerdown', ...s0); ev('pointermove', (s0[0] + s1[0]) / 2, (s0[1] + s1[1]) / 2); ev('pointermove', ...s1); ev('pointerup', ...s1);
    await settle();
    assert(Math.hypot(...J.items[1].spec.p.map((v, k) => v - to[k])) < 0.3, `arrastou até ${J.items[1].spec.p.map((v) => v.toFixed(2))}, esperado ${to}`);
    assert(J.items[0].spec.p.every((v, k) => near(v, other[k], 1e-4)) && J.selected === 1, 'o outro ficou no lugar');
    // Fundo demais: avisa em palavras, e "Encurtar" resolve
    set('je-up', 45);
    await settle();
    assert(!$('je-warn').hidden && /Fura a parede \(na peça A\)/.test($('je-warn').textContent) && !$('je-fit').hidden, 'aviso: ' + $('je-warn').textContent);
    $('je-fit').click();
    await settle();
    assert($('je-warn').hidden && J.items[1].spec.up < 30 && J.items[1].spec.up > 25, 'encurtou para ' + J.items[1].spec.up);
    $('je-undo').click(); $('je-undo').click();
    await settle();
    assert(near(J.items[1].spec.up, 6), 'desfazer volta o fundo: ' + J.items[1].spec.up);
    // Preso, invertido; vista separada; tirar o outro
    set('je-kind', 'plug');
    $('je-flip').click();
    await settle();
    assert(J.items[1].spec.male === 'down' && /nasce na peça B/.test($('je-male').textContent), 'invertido: ' + $('je-male').textContent);
    $('je-apart').click();
    assert(V.joint.up.visible && V.joint.up.position.length() > 10, 'peças separadas na tela');
    win.document.querySelectorAll('#je-list button')[0].click();
    $('je-remove').click();
    await settle();
    assert(J.items.length === 1 && S.parts.length === 1, 'tirou um, sem cortar nada');
    $('mode-ok').click();
    await wait(() => S.parts.length === 2 && $('busy').hidden, 'cortar');
    assert(!J.active && $('joint-editor').hidden && /1 conector \(1 preso\)/.test($('status').textContent), 'status: ' + $('status').textContent);
    const tops = S.parts.map((p) => bbox(p.positions).size[2]).sort((x, y) => x - y);
    assert(near(tops[0], 30, 0.1) && near(tops[1], 36, 0.1), 'o macho saiu na peça B: ' + tops);
  } finally {
    frame.remove();
    localStorage.removeItem('parte3d.jointApart');
    localStorage.removeItem('parte3d.conn');
  }
});

test('dividir cor: pinos editados um a um em cada divisa (prévia, conferência e corte)', async () => {
  const part = bandedCylinder(10, 60, [[20, 40, 2]]);
  const conn = { enabled: true, kind: 'dowel', mode: 'separate', shape: 'cyl', style: 'prism', diameter: 5, length: 12, tolerance: 0.2, wall: 2, perArea: 0 };
  const args = { part, depth: 1.5, gap: 0.2, conn, method: 'producao' };
  const auto = await run('colorsplit', args);
  const plan = await run('colorplan', args);
  assert(plan.joints.length === 2 && plan.joints.every((j) => j.specs.length >= 1 && j.face.length > 90), 'divisas: ' + plan.joints.map((j) => j.specs.length));
  // Sem mexer em nada, a prévia corta igual ao automático
  const same = await run('colorsplit', { ...args, plan: plan.plan, pins: plan.joints.map((j) => j.specs) });
  assert(same.parts.length === auto.parts.length && same.pins === auto.pins, `peças ${same.parts.length} / ${auto.parts.length}`);
  for (let k = 0; k < same.parts.length; k++) assert(near(await vol(same.parts[k]), await vol(auto.parts[k]), 0.5), 'volume da peça ' + k);
  // A prévia já foi usada: o número antigo refaz as contas e dá certo do mesmo jeito
  const p2 = await run('colorplan', args);
  const J = p2.joints, spec = (k, o) => ({ ...J[k].specs[0], ...o });
  const ok = await run('jointCheck', { joint: 0, pins: J[0].specs });
  assert(ok.pins.every((q) => !q.issues.length), 'automático sem aviso: ' + JSON.stringify(ok.pins.map((q) => q.issues)));
  const types = async (k, pin, extra = {}) => (await run('pinCheck', { joint: k, pin, ...extra })).issues.map((i) => i.type).join();
  assert(/face/.test(await types(0, spec(0, { size: 24 }))), 'grande demais passa da face');
  assert(/through|side/.test(await types(0, spec(0, { up: 30 }))), 'fundo demais atravessa a faixa');
  assert(/thin/.test(await types(0, spec(0, { size: 18.4 }))), 'parede fina: ' + await types(0, spec(0, { size: 18.4 })));
  // Dois pinos de divisas diferentes que se batem dentro da faixa de 20 mm
  const deep = [spec(0, { up: 13, down: 13 }), spec(1, { up: 13, down: 13 })];
  const foreign = [{ ...deep[1], fr: J[1].fr, joint: 2 }];
  assert(/near/.test(await types(0, deep[0], { others: [null, ...foreign] })), 'pino da outra divisa');
  // Uma divisa com pino preso quadrado, a outra sem nada
  const piece = J[0].up, mine = spec(0, { kind: 'plug', shape: 'sq', size: 6, up: 5, down: 5, male: 'up' });
  const r = await run('colorsplit', { ...args, plan: p2.plan, pins: [[mine], []] });
  assert(r.pins === 1 && r.notFlat === 0 && !r.parts.some((x) => x.pin), `pinos ${r.pins}`);
  const none = await run('colorsplit', { ...args, conn: { ...conn, enabled: false } });
  const fil = p2.pieces[piece].fil;
  const sum = async (q, f) => (await Promise.all(q.parts.filter((x) => x.filament === f).map(vol))).reduce((a, b) => a + b, 0);
  assert(near(await sum(r, fil) - await sum(none, fil), 36 * 5, 12), `macho de ${await sum(r, fil) - await sum(none, fil)} mm³`);
  const down = J[0].down < 0 ? p2.baseFil : p2.pieces[J[0].down].fil;
  if (down !== fil) assert(near(await sum(none, down) - await sum(r, down), 6.4 ** 2 * 5.2, 14), `furo de ${await sum(none, down) - await sum(r, down)} mm³`);
  for (const x of r.parts) { const h = meshReport(x.positions, x.indices); assert(!h.openEdges && !h.nonManifoldEdges, 'malha aberta'); }
});

test('app: ver e editar os encaixes do Dividir cor (duas divisas, desfazer, tirar e dividir)', async () => {
  const frame = document.createElement('iframe');
  frame.style.cssText = 'width:1100px;height:760px;border:0;position:absolute;left:-3000px;top:0';
  frame.src = '../index.html?teste=encaixecor';
  document.body.appendChild(frame);
  const old = localStorage.getItem('parte3d.colorPins');
  localStorage.removeItem('parte3d.colorPins');
  try {
    const win = frame.contentWindow;
    const wait = async (f, what = '', ms = 25000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error(`tempo esgotado ${what}: ${win.document.getElementById('status').textContent}`); await new Promise((r) => setTimeout(r, 30)); } };
    await wait(() => win.__parte3d && win.document.getElementById('btn-example'), 'abrir');
    const $ = (id) => win.document.getElementById(id);
    const { state: S, joints: J } = win.__parte3d;
    const set = (id, v) => { $(id).value = v; $(id).dispatchEvent(new win.Event('change', { bubbles: true })); };
    const settle = async () => { await new Promise((r) => setTimeout(r, 30)); await J.settle(); };
    // Cilindro com uma faixa de outra cor no meio: duas divisas
    const dt = new win.DataTransfer();
    dt.items.add(new win.File([toSTL(bandedCylinder(10, 60, [[20, 40, 2]]))], 'cilindro.stl'));
    $('file-input').files = dt.files;
    $('file-input').dispatchEvent(new win.Event('change', { bubbles: true }));
    await wait(() => S.parts.length === 1 && $('busy').hidden, 'importar');
    const p = S.parts[0];
    p.paint = paintFromMesh(p.positions, p.indices, 1);
    for (let i = 0; i < p.paint.fil.length; i++) {
      const z = (p.paint.tris[i * 9 + 2] + p.paint.tris[i * 9 + 5] + p.paint.tris[i * 9 + 8]) / 3;
      if (z > 20 && z < 40) p.paint.fil[i] = 2;
    }
    if (!S.selected.size) win.document.querySelector('#part-list li').click();
    $('btn-color-pins').click();
    await wait(() => J.active && $('busy').hidden, 'prévia');
    const n = $('cj-pick').options.length;
    assert(n === 2 && S.parts.length === 1 && !$('color-joints').hidden && J.items.length >= 1, `divisas ${n}, pinos ${J.items.length}: ${$('status').textContent}`);
    const total = J.items.length;
    set('je-size', 7);
    await settle();
    $('cj-next').click();
    await wait(() => $('cj-pick').value === '1' && J.active, 'segunda divisa');
    await settle();
    assert(J.items.length && J.items.every((q) => q.spec.size === 5), 'a outra divisa não mudou');
    while (J.items.length) { $('je-remove').click(); await settle(); }
    assert(/sem pino/.test($('cj-pick').options[1].textContent), $('cj-pick').options[1].textContent);
    $('cj-prev').click();
    await wait(() => $('cj-pick').value === '0' && J.active, 'voltar');
    await settle();
    assert(J.items[0].spec.size === 7, 'a mudança ficou guardada');
    $('je-undo').click();
    await settle();
    assert(J.items[0].spec.size === 5, 'desfazer da divisa continua valendo');
    set('je-kind', 'plug');
    await settle();
    $('mode-ok').click();
    await wait(() => S.parts.length > 1 && $('busy').hidden, 'dividir');
    assert(!J.active && $('color-joints').hidden && $('btn-colorsplit').textContent === 'Dividir peças selecionadas', 'prévia fechada');
    assert(S.parts.filter((p) => p.pin).length === total - 1 && /como na prévia/.test($('status').textContent) && /1 preso/.test($('status').textContent), 'status: ' + $('status').textContent);
    // Um desfazer só traz a peça de volta
    $('btn-undo').click();
    assert(S.parts.length === 1, 'desfazer');
  } finally {
    frame.remove();
    if (old != null) localStorage.setItem('parte3d.colorPins', old);
  }
});

test('app: ver e editar os encaixes do Ajustar à impressora (divisas, opção, desfazer e cortar)', async () => {
  const frame = document.createElement('iframe');
  frame.style.cssText = 'width:1100px;height:760px;border:0;position:absolute;left:-3000px;top:0';
  frame.src = '../index.html?teste=encaixeajuste';
  const keep = ['parte3d.conn', 'parte3d.printer'].map((k) => [k, localStorage.getItem(k)]);
  keep.forEach(([k]) => localStorage.removeItem(k));
  document.body.appendChild(frame);
  try {
    const win = frame.contentWindow;
    const wait = async (f, what = '', ms = 25000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error(`tempo esgotado ${what}: ${win.document.getElementById('status').textContent}`); await new Promise((r) => setTimeout(r, 30)); } };
    await wait(() => win.__parte3d && win.document.getElementById('btn-example'), 'abrir');
    const $ = (id) => win.document.getElementById(id);
    const { state: S, joints: J } = win.__parte3d;
    const set = (id, v) => { $(id).value = v; $(id).dispatchEvent(new win.Event('change', { bubbles: true })); };
    const settle = async () => { await new Promise((r) => setTimeout(r, 30)); await J.settle(); };
    const dt = new win.DataTransfer();
    dt.items.add(new win.File([toSTL(cube(90))], 'cubo.stl'));
    $('file-input').files = dt.files;
    $('file-input').dispatchEvent(new win.Event('change', { bubbles: true }));
    await wait(() => S.parts.length === 1 && $('busy').hidden, 'importar');
    if (!S.selected.size) win.document.querySelector('#part-list li').click();
    // Abre pela grade de ferramentas (leva o quadro de conectores para este painel)
    const tool = [...win.document.querySelectorAll('#tool-grid button')].find((b) => /Ajustar/.test(b.textContent));
    tool.click();
    win.document.querySelector('#conn-kind [data-kind="dowel"]').click();
    set('bed-x', 60); set('bed-y', 60); set('bed-margin', 0);
    $('btn-fit-pins').click();
    await wait(() => J.active && $('busy').hidden, 'prévia');
    assert($('cj-pick').options.length === 4 && S.parts.length === 1, `divisas ${$('cj-pick').options.length}`);
    assert($('color-joints').closest('[data-panel="fit"]') && !$('color-joints').hidden && $('mode-ok').textContent === 'Cortar', 'quadro no painel do Ajustar');
    assert(/blocos \d e \d, \d pino/.test($('cj-pick').options[0].textContent), $('cj-pick').options[0].textContent);
    const total = [...$('cj-pick').options].reduce((n, o) => n + +(/(\d+) pino/.exec(o.textContent)?.[1] || 0), 0);
    // Mudar o tipo no quadro refaz a prévia com os pinos novos
    win.document.querySelector('#conn-kind [data-kind="plug"]').click();
    await new Promise((r) => setTimeout(r, 50));
    await wait(() => J.active && $('busy').hidden, 'refazer');
    await settle();
    assert(J.items.length && J.items.every((q) => q.spec.kind === 'plug'), 'presos');
    set('je-size', 8);
    await settle();
    $('je-undo').click();
    await settle();
    assert(J.items[0].spec.size === 5, 'desfazer');
    set('je-kind', 'dowel');
    await settle();
    $('cj-next').click();
    await wait(() => $('cj-pick').value === '1' && J.active, 'segunda divisa');
    await settle();
    while (J.items.length) { $('je-remove').click(); await settle(); }
    $('mode-ok').click();
    await wait(() => S.parts.length > 1 && $('busy').hidden, 'cortar');
    assert(!J.active && $('color-joints').hidden && $('btn-fit').textContent === 'Ajustar peças selecionadas', 'prévia fechada');
    assert(S.parts.filter((p) => !p.pin).length === 4 && S.parts.filter((p) => p.pin).length === 1 && /1 solto/.test($('status').textContent) && /como na prévia/.test($('status').textContent), `de ${total}: ${$('status').textContent}`);
    $('btn-undo').click();
    assert(S.parts.length === 1, 'desfazer o corte');
  } finally {
    frame.remove();
    keep.forEach(([k, v]) => (v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v)));
  }
});

test('girar em conjunto: duas peças empilhadas giram juntas em torno do centro e o conjunto desce até a mesa', async () => {
  // Cubo de 10 na mesa e outro de 10 em cima dele (z 10 a 20)
  const a = cube(10), b = cube(10);
  for (let i = 2; i < b.positions.length; i += 3) b.positions[i] += 10;
  const out = rotateGroup([a, b], rotationMatrix(0, 90), [5, 5, 10]);
  const ba = bbox(out[0].positions), bb = bbox(out[1].positions);
  // 90° em X: o empilhado em Z vira lado a lado em Y; continuam encostados, e o conjunto apoia em Z = 0
  assert(near(Math.min(ba.min[2], bb.min[2]), 0, 1e-5), 'conjunto na mesa: ' + ba.min[2] + ' / ' + bb.min[2]);
  assert(near(ba.size[1], 10, 1e-5) && near(bb.size[1], 10, 1e-5) && near(Math.abs(ba.min[1] - bb.min[1]), 10, 1e-5), 'lado a lado em Y');
  assert(near(ba.min[2], bb.min[2], 1e-5), 'mesma altura');
  // Giro pequeno (1°): só muda um pouco e mantém o volume (pintura junto, se houver)
  const s = rotateGroup([a], rotationMatrix(2, 1), [5, 5, 5])[0];
  assert(near(bbox(s.positions).size[0], 10 * (Math.cos(Math.PI / 180) + Math.sin(Math.PI / 180)), 1e-4), '1° em Z');
});

test('contorno: cauda de andorinha trava puxando, desliza de lado, peças fechadas; face pequena avisa', async () => {
  const h = await hornOnSphere(14, 16, 70);
  const conn = { kind: 'dovetail', dtWidth: 8, dtDepth: 4, dtAngle: 15, tolerance: 0.15 };
  const pv = await run('contourCut', { part: h.part, trace: h.trace, normals: h.normals, conn, preview: true });
  assert(!pv.preview.joint.warn && pv.preview.meshes.some((m) => m.role === 'joint'), 'prévia da cauda: ' + pv.preview.joint.warn);
  assert(pv.preview.cap === 'ruled', 'tampa reta para deslizar: ' + pv.preview.cap);
  const r = await run('contourCut', { part: h.part, trace: h.trace, normals: h.normals, conn, normal: pv.normal });
  assert(r.parts.length === 2 && r.pieces === 1 && r.slide && !r.joint.warn, 'corte com cauda');
  const [cut, rest] = r.parts;
  for (const m of [cut, rest]) { const v = await run('validate', { mesh: m }); assert(v.volume > 0 && !v.repair, 'fechada'); }
  const vt = await vol(h.part);
  assert(await vol(cut) + await vol(rest) < vt && await vol(cut) + await vol(rest) > vt * 0.99, 'só a folga some');
  const n = r.normal;
  const pull = await overlapOf(moved(cut, n.map((x) => x * 2)), rest);
  const slide = await overlapOf(moved(cut, r.slide.map((x) => x * 2)), rest);
  assert(pull > 2, 'puxando, o trilho prende: ' + pull.toFixed(2));
  assert(slide < 0.5, 'deslizando, sai sem bater: ' + slide.toFixed(2));
  const small = await hornOnSphere(5, 18, 60);
  const s = await run('contourCut', { part: small.part, trace: small.trace, normals: small.normals, conn, preview: true });
  assert(/cauda/.test(s.preview.joint.warn || ''), 'face pequena: ' + s.preview.joint.warn);
});

/** Sólido de revolução em volta de Z: perfil [[r, z]] do eixo ao eixo, por fora. */
const lathe = (profile, segs = 64) => {
  const pos = [], idx = [], n = profile.length;
  const id = [];
  for (const [r, z] of profile) {
    id.push(pos.length / 3);
    if (r < 1e-9) { pos.push(0, 0, z); continue; }
    for (let s = 0; s < segs; s++) { const a = (s / segs) * 2 * Math.PI; pos.push(r * Math.cos(a), r * Math.sin(a), z); }
  }
  for (let k = 0; k + 1 < n; k++) for (let s = 0; s < segs; s++) {
    const t = (s + 1) % segs, A = profile[k][0] < 1e-9, B = profile[k + 1][0] < 1e-9;
    if (!A) idx.push(id[k] + s, id[k] + t, id[k + 1] + (B ? 0 : s));
    if (!B) idx.push(id[k] + (A ? 0 : t), id[k + 1] + t, id[k + 1] + s);
  }
  return { positions: new Float32Array(pos), indices: new Uint32Array(idx) };
};

test('contorno: cauda de andorinha num poste dentro de um copo bate na parede ao sair; sem a parede, desliza', async () => {
  const ring = Array.from({ length: 72 }, (_, i) => { const a = (i / 72) * 2 * Math.PI; return [14 * Math.cos(a), 14 * Math.sin(a), 14]; });
  const normals = ring.map((p) => [p[0] / 14, p[1] / 14, 0]); // de lado: não dizem para onde fica o poste
  const conn = { kind: 'dovetail', dtWidth: 8, dtDepth: 4, dtAngle: 15, tolerance: 0.15 };
  const post = [[34, 8], [14, 8], [14, 40], [0, 40]];
  const cup = lathe([[0, -30], [40, -30], [40, 30], [34, 30], ...post]), plate = lathe([[0, -30], [34, -30], ...post]);
  assert(await vol(cup) > 0 && await vol(plate) > 0, 'peças do teste viradas para fora');
  const a = await run('contourCut', { part: cup, trace: ring, normals, conn, preview: true });
  assert(/deslizar/.test(a.preview.joint.warn || ''), 'no copo devia bater: ' + a.preview.joint.warn);
  const b = await run('contourCut', { part: plate, trace: ring, normals, conn, preview: true });
  assert(!b.preview.joint.warn && near(b.preview.cutVolume, Math.PI * 14 * 14 * 26, 200), `na placa devia deslizar: ${b.preview.joint.warn}, ${b.preview.cutVolume}`);
});

test('contorno: num poste de parede reta não sobra película em volta do recorte, mesmo com o traço espaçado', async () => {
  for (const [r, step] of [[3, 0.6], [3, 1.2], [5, 2.4], [14, 1.2], [14, 4]]) {
    const n = Math.round((2 * Math.PI * r) / step);
    const part = lathe([[0, -40], [40, -40], [40, 8], [r, 8], [r, 40], [0, 40]]);
    const face = r * Math.cos(Math.PI / 64); // a parede é um prisma de 64 lados: o ponto fica na face, não no círculo
    const trace = Array.from({ length: n }, (_, i) => { const a = (i / n) * 2 * Math.PI; return [face * Math.cos(a), face * Math.sin(a), 12]; });
    const q = await run('contourCut', { part, trace, normals: trace.map((p) => [p[0] / face, p[1] / face, 0]), conn: { kind: 'none' }, cap: 'flat' });
    const [cut, rest] = q.parts;
    assert(bbox(rest.positions).max[2] < 12.1, `raio ${r}, pontos a cada ${step} mm: sobrou película até z ${bbox(rest.positions).max[2].toFixed(1)}`);
    assert(near(await vol(cut) + await vol(rest), await vol(part), 0.5), 'a soma dos volumes não bate');
  }
});

test('contorno: só o que afunda na peça volta para a superfície; o resto do traço não muda', () => {
  // Cilindro de raio 10 deitado em Z
  const near10 = (p) => { const l = Math.hypot(p[0], p[1]); return { p: [(p[0] / l) * 10, (p[1] / l) * 10, p[2]], inside: l < 10 }; };
  const ring = (R, n) => Array.from({ length: n }, (_, i) => { const a = (i / n) * 2 * Math.PI; return [R * Math.cos(a), R * Math.sin(a), 5]; });
  const depth = (pts) => Math.max(...pts.map((p, i) => { const q = pts[(i + 1) % pts.length]; return 10 - Math.hypot((p[0] + q[0]) / 2, (p[1] + q[1]) / 2); }));
  const deep = ring(9.7, 24), fixed = hugSurface(deep, near10, 0.05);
  assert(depth(deep) > 0.3 && depth(fixed) <= 0.051, `fundo ${depth(deep).toFixed(2)} → ${depth(fixed).toFixed(2)}`);
  const out = ring(10.2, 60), same = hugSurface(out, near10, 0.05);
  assert(same.length === 60 && same.every((p, i) => p === out[i]), 'traço por fora não devia mudar');
  assert(hugSurface(deep, () => null, 0.05).length === 24, 'sem superfície por perto fica como está');
});

test('contorno: trocar de encaixe na prévia aproveita as contas do traço e corta igual a começar do zero', async () => {
  const h = await hornOnSphere(14, 16, 70), base = { part: h.part, trace: h.trace, normals: h.normals };
  const dt = (w) => ({ kind: 'dovetail', dtWidth: w, dtDepth: 4, dtAngle: 15, tolerance: 0.15 });
  const pins = { kind: 'pins', count: 0, diameter: 5, length: 10, tolerance: 0.15, shape: 'cyl' };
  const steps = [[pins, 'curve'], [dt(8), 'curve'], [dt(6), 'curve'], [pins, 'flat'], [{ kind: 'none' }, 'curve'], [dt(8), 'flat'], [dt(8), 'curve'], [pins, 'curve']];
  const measure = async (r) => [r.preview.cutVolume, r.preview.trim, r.preview.joint.placed, ...await Promise.all(r.preview.meshes.map(vol))].map((x) => +x.toFixed(3)).join();
  // Seguidas, no mesmo traço
  const seq = [];
  for (const [conn, cap] of steps) seq.push(await measure(await run('contourCut', { ...base, conn, cap, preview: true })));
  const last = await run('contourCut', { ...base, conn: pins, cap: 'curve' });
  // Cada uma do zero: um corte de verdade no meio apaga o que estava guardado
  const cutVols = async (r) => (await Promise.all(r.parts.map(vol))).map((x) => x.toFixed(2)).join();
  const fresh = await run('contourCut', { ...base, conn: pins, cap: 'curve' });
  assert(await cutVols(last) === await cutVols(fresh), 'o corte depois das trocas saiu diferente');
  for (let i = 0; i < steps.length; i++) {
    const [conn, cap] = steps[i];
    await run('contourCut', { ...base, conn: { kind: 'none' }, cap: 'curve' });
    const alone = await measure(await run('contourCut', { ...base, conn, cap, preview: true }));
    assert(alone === seq[i], `passo ${i + 1}: ${seq[i]} em sequência, ${alone} do zero`);
  }
});

test('contorno: volta em torno da torre do exemplo separa recorte e resto, fechados, com tampa plana', async () => {
  const ex = await run('example');
  const r = await run('contourCut', { part: ex, trace: towerRing(40), conn: { enabled: false } });
  assert(r.parts.length === 2 && r.pieces === 1, 'peças: ' + r.parts.map((p) => p.suffix) + ' / ' + r.pieces);
  const [cut, rest] = r.parts;
  assert(cut.suffix === 'recorte' && rest.suffix === 'resto', 'nomes ' + r.parts.map((p) => p.suffix));
  const vc = await vol(cut), vr = await vol(rest), vt = await vol(ex);
  // Tronco de cone de z = 40 a 75 (raios 12,8 → 10), lados do polígono de 40
  const want = Math.PI * 35 / 3 * (12.8 ** 2 + 12.8 * 10 + 100) * (20 * Math.sin(Math.PI / 20) / Math.PI);
  assert(Math.abs(vc - want) / want < 0.02, `recorte ${vc.toFixed(0)} mm³, esperado ~${want.toFixed(0)}`);
  assert(Math.abs(vc + vr - vt) / vt < 0.001, `soma ${(vc + vr).toFixed(0)} vs ${vt.toFixed(0)}`);
  const b = bbox(cut.positions);
  assert(near(b.min[2], 40, 0.05) && b.max[2] > 74.9, 'tampa plana na altura do traço: ' + b.min[2]);
  assert(!cut.paint && cut.filament === 3, 'a torre azul vira uma peça azul: ' + cut.filament);
  assert(rest.paint && new Set(rest.paint.fil).has(2), 'o resto mantém a pintura');
});

test('contorno: peça oca (casca de 4 mm) com chifre: separa o chifre inteiro, as duas peças fechadas, sem vazar pela parede interna', async () => {
  const outer = uvSphere(40, 48, 96), inner = uvSphere(36, 48, 96);
  const no = outer.positions.length / 3;
  const ii = inner.indices.slice();
  for (let t = 0; t < ii.length; t += 3) [ii[t + 1], ii[t + 2]] = [ii[t + 2], ii[t + 1]];
  const shell = {
    positions: new Float32Array([...outer.positions, ...inner.positions]),
    indices: new Uint32Array([...outer.indices, ...Array.from(ii, (v) => v + no)]),
    paint: null,
  };
  const helm = await run('union', { parts: [shell, cylMesh(8, 37, 62)] });
  const z0 = Math.sqrt(40 ** 2 - 8.05 ** 2);
  const trace = Array.from({ length: 72 }, (_, i) => { const a = (i / 72) * 2 * Math.PI; return [8.05 * Math.cos(a), 8.05 * Math.sin(a), z0]; });
  const normals = trace.map((p) => p.map((v) => v / 40));
  const r = await run('contourCut', { part: helm, trace, normals, conn: { kind: 'none' } });
  const [cut, rest] = r.parts;
  const vc = await vol(cut), vr = await vol(rest), vt = await vol(helm);
  const horn = Math.PI * 64 * (62 - z0) * (24 * Math.sin(Math.PI / 24) / Math.PI);
  assert(Math.abs(vc - horn) / horn < 0.03, `chifre ${vc.toFixed(0)} mm³, esperado ~${horn.toFixed(0)}`);
  assert(Math.abs(vc + vr - vt) / vt < 0.001, `soma ${(vc + vr).toFixed(0)} vs ${vt.toFixed(0)}`);
  assert(bbox(cut.positions).min[2] > z0 - 0.05, 'o recorte desceu para dentro da casca: ' + bbox(cut.positions).min[2]);
  assert(r.pieces === 1 && bbox(rest.positions).min[2] < -39, 'o resto continua sendo a casca inteira');
  // Com pino: a casca de 4 mm é fina para metade do pino; ele entra pouco nela e mais no chifre, e nada vaza
  const rp = await run('contourCut', { part: helm, trace, normals, conn: CONN });
  assert(rp.pins >= 1 && rp.parts.filter((p) => p.pin).length === rp.pins, 'pinos ' + rp.pins);
  assert(rp.joint.shallow?.side === 'o resto' && rp.joint.shallow.depth < 3, 'raso na casca: ' + JSON.stringify(rp.joint.shallow));
  for (const m of rp.parts) { const v = await run('validate', { mesh: m }); assert(v.volume > 0 && !v.repair, 'fechada: ' + m.suffix); }
  assert(Math.abs((await vol(rp.parts[1])) - vr) > 1 && bbox(rp.parts[1].positions).min[2] < -39, 'furo na casca, que continua inteira');
});

test('contorno: com pinos, furos nas duas faces da tampa e pino solto; sem pinos, faces lisas; aberto é recusado', async () => {
  const ex = await run('example');
  const r = await run('contourCut', { part: ex, trace: towerRing(40), conn: CONN });
  const pins = r.parts.filter((p) => p.pin);
  assert(r.pins >= 1 && pins.length === r.pins, 'pinos: ' + r.pins);
  const plain = await run('contourCut', { part: ex, trace: towerRing(40), conn: { enabled: false } });
  const [c1, r1] = r.parts, [c0, r0] = plain.parts;
  const hole = Math.PI * 2.65 ** 2 * 5 * r.pins;
  assert(await vol(c0) - await vol(c1) > hole * 0.8 && await vol(r0) - await vol(r1) > hole * 0.8, 'furo nos dois lados');
  let msg = '';
  try { await run('contourCut', { part: ex, trace: towerRing(40).slice(0, 30), conn: { enabled: false } }); } catch (e) { msg = e.message; }
  assert(/aberto/.test(msg), 'mensagem: ' + msg);
});

test('app: corte por contorno traçado na tela, girando a vista no meio; Esc cancela e Desfazer volta', async () => {
  const frame = document.createElement('iframe');
  frame.style.cssText = 'width:1100px;height:760px;border:0;position:absolute;left:-3000px;top:0';
  frame.src = '../index.html?teste=contorno';
  document.body.appendChild(frame);
  try {
    const win = frame.contentWindow;
    const wait = async (f, ms = 60000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error('tempo esgotado'); await new Promise((r) => setTimeout(r, 100)); } };
    await wait(() => win.__parte3d && win.document.getElementById('btn-example'));
    const $ = (id) => win.document.getElementById(id);
    const { state: S, viewer: V } = win.__parte3d;
    $('btn-example').click();
    await wait(() => S.parts.length === 1 && $('busy').hidden);
    win.document.querySelector('#part-list li').click();
    win.document.querySelector('.tool-tile[data-panel=contour]').click();
    $('contour-joint').value = 'pins';
    $('contour-joint').dispatchEvent(new win.Event('change'));
    $('contour-cap').value = 'curve';
    $('btn-contour').click();
    assert(!$('mode-bar').hidden && $('mode-bar').dataset.mode === 'contour' && /Girar sem perder o traço/.test($('contour-how').textContent), 'modo contorno');
    const el = V.renderer.domElement, part = S.parts[0];
    const fire = (type, xy, buttons = 1) => el.dispatchEvent(new win.PointerEvent(type, { clientX: xy[0], clientY: xy[1], button: 0, buttons, pointerId: 1, bubbles: true }));
    const K = 120, z = 45, r = 14 - 4 * (z - 25) / 50;
    const ring = Array.from({ length: K }, (_, i) => { const a = (i / K) * 2 * Math.PI; return { p: [-55 + r * Math.cos(a), r * Math.sin(a), z], n: [Math.cos(a), Math.sin(a)] }; });
    const visible = (q) => { const c = V.camera.position; return (c.x - q.p[0]) * q.n[0] + (c.y - q.p[1]) * q.n[1] > 0; };
    const i0 = ring.findIndex((q, i) => visible(q) && !visible(ring[(i - 1 + K) % K]));
    let i = i0;
    fire('pointerdown', V.screenOf(part.id, ring[i].p));
    while (visible(ring[(i + 1) % K])) { i = (i + 1) % K; fire('pointermove', V.screenOf(part.id, ring[i].p)); }
    fire('pointerup', V.screenOf(part.id, ring[i].p), 0);
    assert(/1 trecho/.test($('mode-text').textContent) && $('mode-ok').disabled, 'meia volta não pode fechar');
    // Gira a vista 180° (como arrastar fora da peça) e continua de onde parou
    const t = V.controls.target, cp = V.camera.position;
    cp.set(2 * t.x - cp.x, 2 * t.y - cp.y, cp.z);
    V.controls.update();
    await new Promise((res) => setTimeout(res, 120));
    fire('pointerdown', V.screenOf(part.id, ring[i].p));
    while (i !== i0 && visible(ring[(i + 1) % K])) { i = (i + 1) % K; fire('pointermove', V.screenOf(part.id, ring[i].p)); }
    fire('pointermove', V.screenOf(part.id, ring[i0].p));
    fire('pointerup', V.screenOf(part.id, ring[i0].p), 0);
    // Soltar perto do começo fecha e corta (ou o botão "Fechar e cortar")
    const diag = () => `${$('mode-text').textContent} / ok ${$('mode-ok').disabled ? 'desligado' : 'ligado'} / ${$('status').textContent}`;
    if (!$('mode-bar').hidden && !$('mode-ok').disabled && $('mode-text').textContent !== 'Prévia do corte') $('mode-ok').click();
    // Com pinos, fechar abre a prévia (pinos em amarelo); "Cortar" confirma
    await wait(() => $('busy').hidden && ($('mode-text').textContent === 'Prévia do corte' || $('mode-ok').disabled), 60000);
    assert($('mode-text').textContent === 'Prévia do corte' && V.joint && win.__parte3d.joints.items.length === 1 && /Prévia em .*pino/.test($('status').textContent), 'prévia: ' + diag());
    assert($('mode-undo').textContent === 'Voltar ao traço' && $('mode-ok').textContent === 'Cortar', 'botões da prévia');
    $('mode-ok').click();
    await wait(() => (S.parts.length === 3 && $('busy').hidden) || (!$('mode-bar').hidden && $('mode-ok').disabled), 60000);
    assert(S.parts.length === 3, 'não cortou: ' + diag());
    const names = S.parts.map((p) => p.name).join();
    assert(/Exemplo\.recorte/.test(names) && /Exemplo\.resto/.test(names) && S.parts.some((p) => p.pin), 'peças: ' + names);
    assert(S.parts.find((p) => p.name === 'Exemplo.recorte').filament === 3, 'recorte azul');
    assert(/Cortado pelo contorno/.test($('status').textContent) && /pino/.test($('status').textContent), $('status').textContent);
    // Desfazer volta a peça inteira
    $('btn-undo').click();
    assert(S.parts.length === 1 && S.parts[0].name === 'Exemplo', 'desfazer o corte');
    // Esc cancela um traço em andamento sem mexer na peça
    win.document.querySelector('#part-list li').click();
    $('btn-contour').click();
    const a = V.screenOf(S.parts[0].id, ring[i0].p);
    fire('pointerdown', a); fire('pointermove', [a[0] + 15, a[1]]); fire('pointerup', [a[0] + 15, a[1]], 0);
    win.document.body.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert($('mode-bar').hidden && !V.traceGroup && S.parts.length === 1 && /cancelado/.test($('status').textContent), 'Esc');
  } finally {
    frame.remove();
  }
});

// --- Execução ----------------------------------------------------------------------

// --- Propor partes (sulcos) -----------------------------------------------------------

/** Esfera de raio 40 com chifres (cilindros r=10 até z=75) em x = cada valor de `xs`. */
async function sphereWithHorns(xs) {
  const horns = xs.map((cx) => {
    const h = cylMesh(10, 0, 75);
    for (let i = 0; i < h.positions.length; i += 3) h.positions[i] += cx;
    return h;
  });
  return run('union', { parts: [{ ...uvSphere(40, 48, 96), paint: null }, ...horns] });
}

/** Rótulo de cada triângulo a partir da resposta do segment. */
const segLabels = (r, parts = r.parts) => {
  const own = new Int32Array(r.area.length);
  parts.forEach((nodes, i) => nodes.forEach((b) => { own[b] = i; }));
  return Array.from(r.faceBasin, (b) => own[b]);
};

/** Rótulos dos triângulos do chifre em x = cx (centro no alto do cilindro) e da esfera longe dele. */
function hornAndBody(part, labels, cx) {
  const P = part.positions, I = part.indices;
  const horn = new Set(), body = new Set();
  for (let f = 0; f < I.length / 3; f++) {
    const c = [0, 1, 2].map((k) => (P[I[f * 3] * 3 + k] + P[I[f * 3 + 1] * 3 + k] + P[I[f * 3 + 2] * 3 + k]) / 3);
    if (Math.hypot(c[0] - cx, c[1]) < 10.5 && c[2] > 55) horn.add(labels[f]);
    else if (Math.hypot(...c) < 40.5 && Math.hypot(c[0] - cx, c[1]) > 16) body.add(labels[f]);
  }
  return { horn, body };
}

test('propor partes: chifre separado da esfera pelo sulco, e o corte sai em blocos fechados', async () => {
  const part = await sphereWithHorns([18]);
  const r = await run('segment', { part, k: 0 });
  assert(r.parts.length === 2, `esperava 2 partes, veio ${r.parts.length}`);
  assert(r.costs[0] < 0.35, `corte fora do sulco: custo ${r.costs[0]}`);
  const lab = segLabels(r);
  const { horn, body } = hornAndBody(part, lab, 18);
  assert(horn.size === 1 && body.size === 1 && [...horn][0] !== [...body][0], `chifre ${[...horn]} / corpo ${[...body]}`);
  // Cortar: pintura provisória por parte e o Dividir cor com tudo como bloco inteiro
  const paint = paintFromMesh(part.positions, part.indices, 1);
  lab.forEach((l, f) => { paint.fil[f] = l + 1; });
  const v0 = await vol(part);
  const out = await run('colorsplit', { part: { ...part, paint }, depth: 1.5, method: 'producao', blocks: true, conn: { ...CONN, enabled: false } });
  const pieces = out.parts.filter((x) => !x.pin);
  assert(pieces.length === 2, `esperava 2 peças, veio ${pieces.length}`);
  let sum = 0;
  for (const x of pieces) {
    const rep = meshReport(x.positions, x.indices);
    assert(!rep.openEdges && !rep.nonManifoldEdges && rep.pieces === 1, `${x.suffix}: malha aberta ou solta`);
    assert(/^parte /.test(x.suffix), `nome ${x.suffix}`);
    sum += await vol(x);
  }
  assert(Math.abs(sum - v0) < v0 * 0.01, `volume ${sum} contra ${v0}`);
});

test('propor partes: modelo simétrico com dois chifres dá três partes; juntar, subdividir e travar', async () => {
  const part = await sphereWithHorns([18, -18]);
  const r = await run('segment', { part, k: 0 });
  assert(r.parts.length === 3, `esperava 3 partes, veio ${r.parts.length}`);
  const lab = segLabels(r);
  const a = hornAndBody(part, lab, 18), b = hornAndBody(part, lab, -18);
  assert(a.horn.size === 1 && b.horn.size === 1 && [...a.horn][0] !== [...b.horn][0], 'cada chifre numa parte');
  assert(!a.body.has([...a.horn][0]) && !b.body.has([...b.horn][0]), 'chifre separado do corpo');
  // Travar o chifre da direita e pedir 2 partes: ele fica, o resto vira uma parte só
  const right = r.parts[[...a.horn][0]];
  const r2 = await run('segment', { part, k: 2, locked: [right] });
  assert(r2.parts.length === 2 && r2.locked.filter(Boolean).length === 1, `travada: ${r2.parts.length} partes`);
  assert(JSON.stringify(r2.parts[r2.locked.indexOf(true)]) === JSON.stringify(right), 'a parte travada mudou');
  // Subdividir a parte de baixo (esfera + chifre da esquerda) devolve o chifre
  const rest = r2.parts[r2.locked.indexOf(false)];
  const s = await run('segment', { part, split: rest });
  assert(s.split && s.cost < 0.35, `subdividir: custo ${s.cost}`);
  const lab3 = segLabels(s, [right, ...s.split]);
  const c = hornAndBody(part, lab3, -18);
  assert(c.horn.size === 1 && !c.body.has([...c.horn][0]), 'subdividir não separou o chifre');
  // Esfera lisa: nenhum sulco, uma parte só
  const plain = await run('segment', { part: { ...uvSphere(40, 48, 96), paint: null }, k: 0 });
  assert(plain.parts.length === 1, `esfera lisa: ${plain.parts.length} partes`);
});

// --- Seguir o sulco no contorno ---------------------------------------------------------

/** Volta em torno do chifre (cilindro r=10 em x=cx), `up` mm acima da junção com a esfera de raio 40. */
function hornRing(cx, up, n = 120) {
  const trace = [], normals = [];
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2;
    const x = cx + 10 * Math.cos(t), y = 10 * Math.sin(t);
    trace.push([x, y, Math.sqrt(1600 - x * x - y * y) + up + Math.sin(3 * t) * up * 0.3]);
    normals.push([Math.cos(t), Math.sin(t), 0]);
  }
  return { trace, normals };
}
/** Distância de um ponto à junção chifre-esfera (cilindro r=10 em x=cx com a esfera r=40). */
const toJunction = (p, cx) => Math.max(Math.abs(Math.hypot(p[0] - cx, p[1]) - 10), Math.abs(Math.hypot(...p) - 40));

test('seguir sulco: traço 3 mm acima da junção do chifre cai no sulco, e o corte sai fechado', async () => {
  const part = await sphereWithHorns([18]);
  const { trace, normals } = hornRing(18, 3);
  const r = await run('snapTrace', { part, trace, normals, tol: 5 });
  assert(!r.failed && r.points.length > 20, 'não achou caminho');
  assert(r.groove > 0.8, `só ${Math.round(r.groove * 100)}% no sulco`);
  const far = r.points.filter((p) => toJunction(p, 18) > 0.8).length;
  assert(far < r.points.length * 0.05, `${far} de ${r.points.length} pontos fora da junção`);
  assert(r.maxDev <= 5 + 3, `afastou ${r.maxDev} mm (tolerância 5)`);
  // Mesma volta com tolerância pequena: o sulco está longe demais, não pode pular para ele
  const near = await run('snapTrace', { part, trace, normals, tol: 1 });
  assert(near.failed || near.groove < 0.25, `tolerância de 1 mm achou ${Math.round(near.groove * 100)}% no sulco`);
  // O corte pelo traço novo: duas peças fechadas, e o recorte é o chifre inteiro (do sulco para cima)
  const out = await run('contourCut', { part, trace: r.points, normals: r.normals, conn: { kind: 'none' }, cap: 'curve' });
  const pieces = out.parts.filter((x) => !x.pin);
  assert(pieces.length === 2, `esperava 2 peças, veio ${pieces.length}`);
  for (const x of pieces) {
    const rep = meshReport(x.positions, x.indices);
    assert(!rep.openEdges && !rep.nonManifoldEdges && rep.pieces === 1, `${x.suffix}: malha aberta ou solta`);
  }
  // Volume do chifre acima da junção (integral numérica sobre o disco do cilindro)
  let horn = 0;
  const h = 0.25;
  for (let x = 8; x <= 28; x += h) for (let y = -10; y <= 10; y += h) {
    if (Math.hypot(x - 18, y) <= 10) horn += (75 - Math.sqrt(Math.max(0, 1600 - x * x - y * y))) * h * h;
  }
  const cut = await vol(pieces.find((x) => x.suffix === 'recorte'));
  assert(Math.abs(cut - horn) < horn * 0.04, `recorte ${cut.toFixed(0)} mm³, chifre ${horn.toFixed(0)} mm³`);
});

test('seguir sulco: esfera lisa não tem sulco (o traço fica como foi feito)', async () => {
  const part = { ...uvSphere(40, 48, 96), paint: null };
  const trace = [], normals = [];
  for (let i = 0; i < 100; i++) {
    const t = (i / 100) * Math.PI * 2;
    trace.push([30 * Math.cos(t), 30 * Math.sin(t), Math.sqrt(700)]);
    normals.push([30 * Math.cos(t) / 40, 30 * Math.sin(t) / 40, Math.sqrt(700) / 40]);
  }
  const r = await run('snapTrace', { part, trace, normals, tol: 4 });
  assert(r.failed || r.groove < 0.25, `esfera lisa: ${Math.round(r.groove * 100)}% no sulco`);
});

// --- Relatório da importação e Fechar malha ------------------------------------------

/** Cubo sem as faces de índice em `drop` e com as de `flip` viradas. */
const damaged = (s, drop = [], flip = []) => {
  const c = cube(s), out = [];
  for (let t = 0; t < c.indices.length / 3; t++) {
    if (drop.includes(t)) continue;
    const [a, b, d] = c.indices.subarray(t * 3, t * 3 + 3);
    out.push(...(flip.includes(t) ? [a, d, b] : [a, b, d]));
  }
  return { positions: c.positions, indices: new Uint32Array(out) };
};

test('relatório: cubo fechado, com buraco, do avesso e com uma face virada', async () => {
  const check = async (mesh) => { const v = await run('validate', { mesh, report: true }); return { v, j: judge(v, [20, 20, 20]) }; };
  const all = [...Array(12).keys()];
  let r = await check(damaged(20));
  assert(r.j.state === 'ok' && r.v.before.triangles === 12 && r.v.before.closed && near(r.v.volume, 8000, 0.1), 'fechado: ' + JSON.stringify(r.j));
  r = await check(damaged(20, [3]));
  assert(r.j.state === 'fixed' && r.v.before.openEdges === 3 && r.v.before.holes === 1 && near(r.v.volume, 8000, 0.1), 'buraco: ' + JSON.stringify(r.v.before));
  assert(/1 buraco tampado/.test(r.j.did.join()) && /tampa reta/.test(r.j.warn), 'conta o buraco e avisa da tampa: ' + JSON.stringify(r.j));
  r = await check(damaged(20, [], all));
  assert(r.v.insideOut && r.j.state === 'fixed' && near(r.v.volume, 8000, 0.1) && meshVolume(r.v.mesh.positions, r.v.mesh.indices) > 0, 'avesso: ' + JSON.stringify(r.j));
  r = await check(damaged(20, [], [5]));
  assert(r.j.state === 'fixed' && r.v.before.flippedEdges === 3 && near(r.v.volume, 8000, 0.1), 'face virada: ' + JSON.stringify(r.j));
});

test('relatório e Fechar malha: chapa sem espessura não vira "consertada"', async () => {
  const flat = { positions: new Float32Array([0, 0, 0, 20, 0, 0, 20, 20, 0, 0, 20, 0]), indices: new Uint32Array([0, 1, 2, 0, 2, 3]) };
  const v = await run('validate', { mesh: flat, report: true });
  assert(v.failed && judge(v).state === 'bad', 'chapa é defeito: ' + JSON.stringify(v));
  const r = await run('repair', { part: flat });
  assert(!r.ok && !r.positions && /Não consegui/.test(closeText(r)) && /ficou como estava/.test(closeText(r)), 'não finge: ' + closeText(r));
  // Cubo com uma chapa solta ao lado: fecha o cubo e diz que tirou a chapa
  const c = damaged(20, [3]);
  const both = { positions: new Float32Array([...c.positions, ...flat.positions.map((x, i) => (i % 3 === 2 ? 40 : x / 2))]), indices: new Uint32Array([...c.indices, ...flat.indices.map((i) => i + c.positions.length / 3)]) };
  const b = await run('repair', { part: both });
  assert(b.ok && b.dropped === 1 && near(b.volume, 8000, 1) && meshHealth(b.positions, b.indices).closed, 'cubo e chapa: ' + JSON.stringify({ ok: b.ok, d: b.dropped, v: b.volume }));
  assert(/saiu da peça/.test(closeText(b)), closeText(b));
  // Chapa grande com um cubinho solto: tirar a chapa seria perder a peça
  const k = cube(2);
  const big = { positions: new Float32Array([...k.positions, ...flat.positions.map((x, i) => (i % 3 === 2 ? 5 : x))]), indices: new Uint32Array([...k.indices, ...flat.indices.map((i) => i + 8)]) };
  assert(!(await run('repair', { part: big })).ok, 'não joga fora a maior parte');
});

test('Fechar malha: cubo com buraco e face virada fecha com o volume certo', async () => {
  const r = await run('repair', { part: damaged(20, [2], [7]) });
  assert(r.ok && near(r.volume, 8000, 1) && meshHealth(r.positions, r.indices).closed && r.filled > 0, JSON.stringify({ ok: r.ok, v: r.volume, f: r.filled }));
});

// --- Cena guardada no navegador ------------------------------------------------------

const dropDb = (name) => new Promise((res) => { const q = indexedDB.deleteDatabase(name); q.onsuccess = q.onerror = q.onblocked = () => res(); });

test('cena guardada: ida e volta, só malha nova é escrita, troca e limpeza', async () => {
  const name = `parte3d-teste-store-${Date.now()}`;
  const st = createSceneStore(name);
  const count = () => new Promise((res, rej) => { const q = indexedDB.open(name); q.onerror = () => rej(q.error); q.onsuccess = () => { const db = q.result, k = db.transaction('meshes').objectStore('meshes').count(); k.onsuccess = () => { db.close(); res(k.result); }; }; });
  try {
    const c = cube(10);
    const paint = { tris: c.positions.slice(0, 9), fil: [2] };
    const a = makePart({ ...c, name: 'A', filament: 3, group: 2, paint, home: c.positions, pins: [{ p: [1, 2, 3], r: 2 }] }), b = makePart({ ...cube(5), name: 'B', pin: true });
    b.hidden = true;
    const scene = { name: 'cena', filaments: [{ color: '#112233' }], nextJoint: 4, extraPlates: 1, parts: [a, b] };
    const w = await st.save('current', scene);
    assert(w.bytes === c.positions.byteLength + c.indices.byteLength + paint.tris.byteLength + 8 + cube(5).positions.byteLength + cube(5).indices.byteLength, 'tamanho ' + w.bytes);
    const r = await st.load('current');
    assert(r.name === 'cena' && r.nextJoint === 4 && r.extraPlates === 1 && r.filaments[0].color === '#112233', 'cena');
    const [p, q] = r.parts;
    assert(p.name === 'A' && p.filament === 3 && p.group === 2 && p.paint.fil[0] === 2 && p.home.length === p.positions.length && p.pins[0].r === 2, 'peça A inteira');
    assert(p.positions.every((x, i) => x === c.positions[i]) && q.pin && q.hidden, 'malha e peça B');
    await st.save('backup', scene);
    assert(await count() === 2, 'as duas gavetas dividem as malhas');
    await st.save('current', { ...scene, parts: [makePart({ ...cube(7), name: 'C' })] });
    assert(await count() === 3, 'só a nova entrou');
    await st.swap();
    assert((await st.info('current')).count === 2 && (await st.info('backup')).count === 1, 'trocou');
    await st.remove('backup');
    assert(await count() === 2 && await st.info('backup') === null, 'malha sem uso apagada');
    await st.move('current', 'backup');
    assert(await st.load('current') === null && (await st.load('backup')).parts.length === 2, 'moveu');
  } finally { await st.close(); await dropDb(name); }
});

test('app: relatório ao abrir, cena volta ao recarregar, Substituir e Resetar guardam a anterior', async () => {
  const tag = Date.now(), db = `parte3d-teste-${tag}`;
  const frame = document.createElement('iframe');
  frame.style.cssText = 'width:1100px;height:760px;border:0;position:absolute;left:-3000px;top:0';
  const wait = async (f, what = '', ms = 60000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error('tempo esgotado ' + what); await new Promise((r) => setTimeout(r, 30)); } };
  let win, $;
  const mode = () => win.__parte3d.keeper.info.mode;
  const load = async () => {
    const old = frame.contentWindow?.__parte3d;
    frame.src = `../index.html?teste=cena&guardar=${tag}&r=${Math.random()}`;
    await wait(() => frame.contentWindow?.__parte3d?.keeper && frame.contentWindow.__parte3d !== old, 'abrir');
    win = frame.contentWindow;
    $ = (id) => win.document.getElementById(id);
  };
  const drop = (mesh, name) => {
    const dt = new win.DataTransfer();
    dt.items.add(new win.File([toSTL(mesh)], name));
    $('file-input').files = dt.files;
    $('file-input').dispatchEvent(new win.Event('change', { bubbles: true }));
  };
  const answer = async (label) => {
    let b;
    await wait(() => (b = $('ask').open && [...$('ask-buttons').querySelectorAll('button')].find((x) => x.textContent === label)), 'pergunta ' + label);
    b.click();
  };
  document.body.appendChild(frame);
  try {
    await load();
    // Chapa: entra, avisa, e o Fechar malha não finge
    drop({ positions: new Float32Array([0, 0, 0, 20, 0, 0, 20, 20, 0, 0, 20, 0]), indices: new Uint32Array([0, 1, 2, 0, 2, 3]) }, 'chapa.stl');
    await wait(() => win.__parte3d.state.parts.length === 1 && $('busy').hidden, 'chapa');
    assert(!$('import-report').hidden && $('import-report').classList.contains('bad') && !$('notice').hidden && /não é fechada/.test($('notice-text').textContent), 'avisa: ' + $('notice-text').textContent);
    const flat = win.__parte3d.state.parts[0];
    $('import-report').querySelector('[data-fix]').click();
    await wait(() => /Não consegui fechar/.test($('status').textContent) && $('busy').hidden, 'fechar');
    assert(win.__parte3d.state.parts[0] === flat, 'peça como estava');
    // Substituir por um cubo com buraco: consertado, e a chapa vira a cena anterior
    drop(damaged(20, [3]), 'cubo.stl');
    await answer('Substituir');
    await wait(() => win.__parte3d.state.parts[0] !== flat && $('busy').hidden, 'cubo');
    assert(/tampa reta/.test($('notice-text').textContent) && $('import-report').querySelector('details').open, 'avisa da tampa reta');
    assert(/buraco tampado/.test($('import-report').textContent) && !$('import-report').classList.contains('bad'), $('import-report').textContent);
    await wait(() => mode() === 'saved' && win.__parte3d.keeper.info.backup?.name === 'chapa', 'guardar: ' + mode());
    // Seleção não faz guardar de novo
    const at = win.__parte3d.keeper.info.at;
    win.document.querySelector('#part-list li').click();
    assert(mode() === 'saved', 'seleção não conta');
    const want = Array.from(win.__parte3d.state.parts[0].positions);
    await load();
    await wait(() => win.__parte3d.state.parts.length === 1, 'reabrir');
    assert(win.__parte3d.state.name === 'cubo' && win.__parte3d.keeper.info.at === at && win.__parte3d.state.parts[0].positions.every((v, i) => v === want[i]), 'a mesma cena voltou');
    await wait(() => /aberta de novo/.test($('status').textContent), 'mensagem');
    // Resetar só a cena, e voltar
    $('btn-reset').click();
    await answer('Só a cena');
    await wait(() => !win.__parte3d.state.parts.length && $('busy').hidden && win.__parte3d.keeper.info.backup?.name === 'cubo', 'resetar');
    $('btn-prev-open').click();
    await wait(() => win.__parte3d.state.name === 'cubo' && win.__parte3d.state.parts.length === 1 && $('busy').hidden, 'voltar');
    assert($('prev-scene').hidden, 'cena vazia não vira anterior');
    // Se a última abertura não terminou, pergunta antes
    await wait(() => mode() === 'saved', 'guardar de novo');
    await win.__parte3d.keeper.flush();
    const flag = `parte3d-teste-${tag}.restoring`;
    frame.remove(); // fecha a página (o fechamento normal limpa a marca)
    localStorage.setItem(flag, '1');
    document.body.appendChild(frame);
    await load();
    await answer('Começar vazio');
    await wait(() => win.__parte3d.keeper.info.backup?.name === 'cubo', 'fica como anterior');
    assert(!win.__parte3d.state.parts.length && !localStorage.getItem(flag), 'começou vazio');
    // Desligar apaga
    await win.__parte3d.keeper.setOn(false);
    assert(win.__parte3d.keeper.info.backup === null && /some ao fechar/.test($('save-state').textContent), 'desligado');
  } finally {
    frame.remove();
    for (const k of Object.keys(localStorage)) if (k.startsWith(db)) localStorage.removeItem(k);
    await dropDb(db);
  }
});

const out = document.getElementById('out');
const results = [];
const only = new URLSearchParams(location.search).get('so');
// ?parte=k/n roda só uma fatia (k de 1 a n), para dividir a suíte entre vários Chromes ao mesmo tempo
const [slice, slices] = (new URLSearchParams(location.search).get('parte') || '1/1').split('/').map(Number);
// Teste que não termina: reprova com o nome dele e para por ali (o worker pode ter ficado preso), em vez de travar a página
const LIMIT = 150000;
let stuck = false;
for (const [i, t] of tests.entries()) {
  if (stuck) break;
  if (only && !t.name.includes(only)) continue;
  if (i % slices !== slice - 1) continue;
  const div = document.createElement('div');
  window.__running = { name: t.name, done: results.length, since: Date.now() }; // para dizer onde parou, se travar
  let timer;
  try {
    await Promise.race([t.fn(), new Promise((_, rej) => {
      timer = setTimeout(() => { stuck = true; rej(new Error(`não terminou em ${LIMIT / 1000} s; os testes seguintes não rodaram`)); }, LIMIT);
    })]);
    div.className = 'ok';
    div.textContent = `✔ ${t.name}`;
    results.push({ name: t.name, ok: true });
  } catch (err) {
    div.className = 'fail';
    div.innerHTML = `✖ ${t.name}<pre>${err.stack || err}</pre>`;
    results.push({ name: t.name, ok: false, error: String(err.message || err) });
  }
  clearTimeout(timer);
  out.appendChild(div);
}
const failed = results.filter((r) => !r.ok).length;
const sum = document.createElement('h2');
sum.textContent = failed ? `${failed} de ${results.length} falharam` : `Todos os ${results.length} testes passaram`;
sum.className = failed ? 'fail' : 'ok';
out.prepend(sum);
window.__results = { failed, total: results.length, results };
