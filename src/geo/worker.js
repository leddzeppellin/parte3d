// Worker de geometria: todas as operações pesadas (cortes, booleanas, divisão
// por cor) rodam aqui, fora da tela, usando a biblioteca manifold-3d (WASM).
// Observação: import maps não valem dentro de workers, por isso as URLs completas.
import Module from 'https://cdn.jsdelivr.net/npm/manifold-3d@4.0.0/manifold.js';
import { filterPaint, paintAreas, weld, toFlat, bbox, repairTopology, unionPaint, meshHealth, orientFaces, splitShells } from './mesh.js';
import { loadFont, textContours } from './font.js';
import { curveRegion } from './curvecut.js';
import { closestDist2, PaintEditor } from './painttools.js';
import { smoothTrace, hugSurface, closableTrace, traceNormal, capContinuation } from './contour.js';
import { buildSegmenter, propose, bisect, valleyEdges, snapToGroove } from './segment.js';
import { findPatches, separationField, isoMesh, touchesBorder, interfaces, borderLoops, triIndex, holeFits, nearestOnTri } from './colorparts.js';
import { rankFaces } from './layflat.js';
import { normPin, holeSides } from './pins.js';

let M = null; // { Manifold, Mesh, CrossSection }
let FONT = null; // fonte para gravar números (carregada só quando precisa)
const NEEDS_FONT = new Set(['testpiece', 'stamp']);
const MAX_ROUND_TRIS = 20000;
const MAX_VOXELS = 8e6;
const ready = (async () => {
  const wasm = await Module();
  wasm.setup();
  M = wasm;
})();

self.onmessage = async (e) => {
  const { id, op, payload } = e.data;
  try {
    await ready;
    const progress = (value, text) => self.postMessage({ id, progress: { value, text } });
    const fn = OPS[op];
    if (!fn) throw new Error(`Operação desconhecida: ${op}`);
    if (!FONT && (payload?.conn?.labels || NEEDS_FONT.has(op))) FONT = await loadFont();
    const result = withCleanup(() => fn(payload, progress));
    self.postMessage({ id, ok: true, result });
  } catch (err) {
    self.postMessage({ id, ok: false, error: friendly(err) });
  }
};

// --- Gerência de memória do WASM --------------------------------------------
// Todo objeto Manifold/CrossSection criado durante uma operação é registrado
// e liberado no final.
let tracked = null;
const track = (obj) => { if (tracked && obj && obj.delete) tracked.push(obj); return obj; };
// Libera já um objeto que não será mais usado (em laços com malhas grandes, esperar o fim da operação estoura a
// memória do WASM). O `delete` repetido no fim da operação é ignorado.
const free = (obj) => { try { obj?.delete?.(); } catch { /* já liberado */ } };
function withCleanup(fn) {
  tracked = [];
  try {
    return fn();
  } finally {
    for (const o of tracked) { try { o.delete(); } catch { /* já liberado */ } }
    tracked = null;
  }
}

function friendly(err) {
  const code = err?.code || err?.name;
  if (code === 'NotManifold') {
    return 'A malha não é fechada (tem furos ou arestas soltas). Use "Reparar" ou corrija o modelo no slicer/Meshmixer.';
  }
  return err?.message || String(err);
}

// --- Conversões ---------------------------------------------------------------

/**
 * Converte para Manifold. Se a malha tiver defeitos, tenta (1) soldar vértices próximos e
 * (2) consertar a topologia. `info.repair` recebe o que foi feito.
 */
function toManifold(mesh, info = {}) {
  const attempt = (m) => {
    const mm = new M.Mesh({
      numProp: 3,
      vertProperties: m.positions instanceof Float32Array ? m.positions : new Float32Array(m.positions),
      triVerts: m.indices instanceof Uint32Array ? m.indices : new Uint32Array(m.indices),
    });
    mm.merge();
    return track(new M.Manifold(mm));
  };
  try {
    return attempt(mesh);
  } catch (err) {
    // Segunda tentativa: solda vértices próximos e remove triângulos ruins.
    const welded = weld(toFlat(mesh), 1e-3);
    try {
      const man = attempt(welded);
      info.repair = { welded: true, removed: 0, filled: 0 };
      return man;
    } catch { /* continua */ }
    // Terceira: só vira as faces que estão ao contrário das vizinhas (não perde nenhum triângulo).
    const oriented = orientFaces(welded);
    if (oriented.flipped) {
      try {
        const man = attempt(oriented.mesh);
        info.repair = { welded: true, removed: 0, filled: 0, flipped: oriented.flipped };
        return man;
      } catch { /* continua */ }
    }
    // Quarta: conserta arestas defeituosas e fecha buracos.
    const fixed = repairTopology(oriented.mesh);
    try {
      const man = attempt(fixed.mesh);
      info.repair = { welded: true, removed: fixed.removed, filled: fixed.filled, flipped: oriented.flipped };
      return man;
    } catch {
      throw err;
    }
  }
}

/** É um sólido de verdade (não vazio nem uma folha sem espessura)? */
function hasVolume(man) {
  if (man.isEmpty()) return false;
  const b = man.boundingBox();
  const d = [0, 1, 2].map((k) => b.max[k] - b.min[k]);
  return Math.abs(man.volume()) > 1e-6 * Math.max(...d) ** 3 * 1e-3;
}

/** Vira todas as faces para fora (malha inteira do avesso). */
function turnOut(man) {
  const m = fromManifold(man), I = m.indices;
  for (let t = 0; t < I.length; t += 3) { const x = I[t + 1]; I[t + 1] = I[t + 2]; I[t + 2] = x; }
  return track(new M.Manifold(new M.Mesh({ numProp: 3, vertProperties: m.positions, triVerts: I })));
}

function fromManifold(man) {
  const mesh = man.getMesh();
  const np = mesh.numProp;
  const nv = mesh.vertProperties.length / np;
  let positions;
  if (np === 3) positions = new Float32Array(mesh.vertProperties);
  else {
    positions = new Float32Array(nv * 3);
    for (let i = 0; i < nv; i++) {
      positions[i * 3] = mesh.vertProperties[i * np];
      positions[i * 3 + 1] = mesh.vertProperties[i * np + 1];
      positions[i * 3 + 2] = mesh.vertProperties[i * np + 2];
    }
  }
  return { positions, indices: new Uint32Array(mesh.triVerts) };
}

// --- Álgebra simples ------------------------------------------------------------

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Base ortonormal (u, v, n) com n = normal do plano. */
function basis(n) {
  const helper = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = norm(cross(helper, n));
  const v = cross(n, u);
  return { u, v, n };
}

/** Matriz coluna-maior que leva o sistema (u, v, n) para (x, y, z) global, com origem em o. */
function frameMatrix({ u, v, n }, o = [0, 0, 0]) {
  return [u[0], u[1], u[2], 0, v[0], v[1], v[2], 0, n[0], n[1], n[2], 0, o[0], o[1], o[2], 1];
}

/** Inversa de frameMatrix sem translação (leva global para o sistema u, v, n). */
function toFrameMatrix({ u, v, n }) {
  return [u[0], v[0], n[0], 0, u[1], v[1], n[1], 0, u[2], v[2], n[2], 0, 0, 0, 0, 1];
}

/** Cilindro com eixo ao longo de n, centrado em c. */
function cylinderAlong(fr, c, r, h) {
  const cyl = track(M.Manifold.cylinder(h, r, r, 32, true));
  return track(cyl.transform(frameMatrix(fr, c)));
}

// Formatos de conector. `r` é o raio INSCRITO (meia largura entre faces), para a folga ser
// igual em todas as faces do furo. Pirâmide: base quadrada no plano de corte, ponta para fora.
// Cavilha: cilindro com as pontas chanfradas (entra sem enroscar) e um rebaixo reto ao longo dela, por onde
// escapam o ar e a cola; o furo dela é um cilindro comum.
const SHAPES = {
  cyl: { segs: 32, taper: false },
  dowel: { segs: 32, taper: false, dowel: true },
  tri: { segs: 3, taper: false },
  sq: { segs: 4, taper: false },
  hex: { segs: 6, taper: false },
  d: { segs: 32, taper: false, flat: 0.5 }, // círculo com um lado chato (não gira)
  pyr: { segs: 4, taper: true },
};
/** Formato do furo de um conector (a cavilha entra num furo cilíndrico). */
const holeShape = (s) => (shapeOf(s).dowel ? 'cyl' : s);
const shapeOf = (s) => SHAPES[s] || SHAPES.cyl;
/** Raio do círculo que contém o formato (para conferir espaço). */
const circumR = (shape, r) => r / Math.cos(Math.PI / shapeOf(shape).segs);

/**
 * Estilo do conector (como no Orca): 'prism' reto, 'frustum' cônico (afina para a ponta, só preso), 'chamfer'
 * pontas chanfradas com rebaixo de ar e cola (a cavilha). `shape: 'dowel'` (antigo) = cilindro chanfrado.
 */
const connStyle = (conn) => (conn?.style || (shapeOf(conn?.shape).dowel ? 'chamfer' : 'prism'));

/**
 * Medidas do ressalto do pino de pressão (raio R; `tip` = quanto o pino sai do plano; `back` = quanto o sólido
 * começa atrás do plano): pino e furo usam os mesmos números, para o ressalto cair no sulco.
 */
function snapDims(R, tip, back = 0) {
  const b = Math.min(0.6, Math.max(0.25, R * 0.12));
  const zc = back + tip - Math.max(1.2, tip * 0.3);
  return { b, zc };
}

/**
 * Meio conector no sistema local: de z = 0 (plano de corte) até z = len (a ponta).
 * `o.loose`: pino solto (chanfro nas duas pontas); `o.style`: ver connStyle; `o.snap`: pino de pressão (ressalto
 * perto da ponta e fenda que deixa as duas metades flexionarem); `o.hole`: é o furo (sem chanfro nem fenda; no de
 * pressão, com o sulco onde o ressalto encaixa; no cônico, cônico também).
 */
function halfConnector(shape, r, len, loose = false, o = {}) {
  if (typeof loose === 'object') { o = loose; loose = !!o.loose; }
  let m = halfBody(shape, r, len, loose, o);
  const extra = o.pinR ? r - o.pinR : 0; // folga (no furo)
  const { flat } = shapeOf(shape);
  if (flat && !o.snap) {
    // Formato D: o lado chato também ganha a folga inteira
    const f = (r - extra) * flat + extra;
    m = track(m.subtract(track(track(M.Manifold.cube([4 * r, 4 * r, len + 2], false)).translate([f, -2 * r, -1]))));
  }
  if (o.len2 && shape === 'sq') {
    // Retângulo: estica na direção de uma das faces, com a mesma folga nos quatro lados
    m = track(track(track(m.rotate([0, 0, 45])).scale([(o.len2 / 2 + extra) / r, 1, 1])).rotate([0, 0, -45]));
  }
  return m;
}

/** O corpo do meio conector, antes do lado chato do D e do retângulo. */
function halfBody(shape, r, len, loose, o) {
  const s = shapeOf(shape);
  const style = o.style || (s.dowel ? 'chamfer' : 'prism');
  const segs = o.snap ? 32 : s.segs;
  const R = o.snap ? r : circumR(shape, r);
  if (o.snap) {
    // Ressalto calculado pelo raio do pino (o furo recebe r + folga: o sulco fica no mesmo lugar)
    const { b, zc } = snapDims(o.pinR ?? R, o.tip ?? len - (o.back || 0), o.back || 0);
    if (o.hole) {
      return track(M.Manifold.union([track(M.Manifold.cylinder(len, R, R, segs, false)),
        track(track(M.Manifold.cylinder(2 * b, R + b, R + b, segs, false)).translate([0, 0, zc - b]))]));
    }
    const c = Math.min(0.6, R * 0.3, len * 0.15);
    const body = track(M.Manifold.union([
      track(M.Manifold.cylinder(len - c, R, R, segs, false)),
      track(track(M.Manifold.cylinder(c, R, R - c, segs, false)).translate([0, 0, len - c])),
      // Ressalto em losango: sobe em 45° e desce em 45° (entra e sai sem quebrar)
      track(track(M.Manifold.cylinder(b, R, R + b, segs, false)).translate([0, 0, zc - b])),
      track(track(M.Manifold.cylinder(b, R + b, R, segs, false)).translate([0, 0, zc])),
    ]));
    // Fenda do meio até a ponta: as duas metades apertam ao entrar e abrem no sulco
    const w = Math.max(0.8, R * 0.45);
    const z0 = (o.back || 0) + Math.max(0.6, (o.tip ?? len) * 0.35);
    const slit = track(track(M.Manifold.cube([2 * (R + b) + 2, w, len - z0 + 1], false)).translate([-(R + b) - 1, -w / 2, z0]));
    return track(body.subtract(slit));
  }
  if (s.taper) return track(M.Manifold.cylinder(len, R, 0, segs, false)); // pirâmide (antiga)
  if (style === 'frustum' && !loose) return track(M.Manifold.cylinder(len, R, R * 0.6, segs, false));
  if (style !== 'chamfer' || o.hole) return track(M.Manifold.cylinder(len, R, R, segs, false));
  // Chanfro na ponta de fora (e na de baixo, se for pino solto: as duas pontas entram num furo)
  const c = Math.min(0.6, R * 0.3, len * 0.2);
  const z0 = loose ? c : 0;
  const parts = [track(track(M.Manifold.cylinder(len - c - z0, R, R, segs, false)).translate([0, 0, z0])),
    track(track(M.Manifold.cylinder(c, R, R - c, segs, false)).translate([0, 0, len - c]))];
  if (loose) parts.push(track(M.Manifold.cylinder(c, R - c, R, segs, false)));
  const body = track(M.Manifold.union(parts));
  // Rebaixo reto de 0,15·R num lado, de ponta a ponta
  const flat = R * 0.15;
  const cut = track(track(M.Manifold.cube([2 * R, 2 * R, len + 2], false)).translate([R - flat, -R, -1]));
  return track(body.subtract(cut));
}

/** Conector inteiro (dois lados do plano), já posicionado em p com eixo n. */
function connectorAlong(fr, p, shape, r, halfLen, o = {}) {
  const up = halfConnector(holeShape(shape), r, halfLen, false, { ...o, hole: o.hole ?? true });
  const down = track(up.mirror([0, 0, 1]));
  const both = track(M.Manifold.union([up, down]));
  return track(both.transform(frameMatrix(fr, p)));
}

/** Meio conector posicionado, saindo do plano para o lado `sign` (+1 = +n, -1 = -n), com `back` mm para dentro do outro lado. */
function halfAlong(fr, p, shape, r, len, sign, back = 0, o = {}) {
  let h = halfConnector(shape, r, len + back, false, { back, ...o });
  h = track(h.translate([0, 0, -back]));
  if (sign < 0) h = track(h.mirror([0, 0, 1]));
  return track(h.transform(frameMatrix(fr, p)));
}

// --- Conectores -----------------------------------------------------------------

function pointInPolys(x, y, polys) {
  let inside = false;
  for (const poly of polys) {
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i];
      const [xj, yj] = poly[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

/**
 * Escolhe onde colocar pinos na seção de corte: em cada "ilha" da seção, recuada
 * (raio + parede), um pino perto do centro; ilhas grandes recebem dois pinos.
 * Cada posição é conferida em 3D: o furo (mais uma parede mínima) precisa ficar todo
 * dentro do material dos dois lados do corte. Em superfícies curvas, um furo que está
 * dentro da seção ainda pode "vazar" pela lateral acima ou abaixo do corte.
 */
function connectorPoints(man, fr, offset, conn, section = null, surf = null, frames = null, depths = null) {
  const r = circumR(conn.shape, conn.diameter / 2 + conn.tolerance);
  const skin = Math.min(conn.wall, 1);
  const testR = r + skin;
  // Tampa curva (corte por contorno): o ponto fica sobre a superfície e o pino nasce perpendicular a ela
  const to3D = surf ? ([x, y]) => surf.point(x, y) : ([x, y]) => [
    fr.u[0] * x + fr.v[0] * y + fr.n[0] * offset,
    fr.u[1] * x + fr.v[1] * y + fr.n[1] * offset,
    fr.u[2] * x + fr.v[2] * y + fr.n[2] * offset,
  ];
  const frameAt = surf ? ([x, y]) => surf.frame(x, y) : () => fr;
  // Com `depths` (corte por contorno), o pino pode entrar mais fundo num lado que no outro (base fina)
  let lastDepth = null;
  const embedded = depths
    ? (c) => (lastDepth = pinDepths(man, frameAt(c), to3D(c), conn)) !== null
    : (c) => pinFits(man, frameAt(c), to3D(c), conn);
  const pts = [];
  const all2d = [];
  const islands = sectionIslands(man, fr, offset, r + conn.wall, section);
  const totalArea = islands.reduce((a, isl) => a + isl.sectionArea, 0) || 1;
  for (const island of islands) {
    const { cands, cx, cy, w, h, bigEnough, sectionArea } = island;
    cands.sort((a, b) => ((a[0] - cx) ** 2 + (a[1] - cy) ** 2) - ((b[0] - cx) ** 2 + (b[1] - cy) ** 2));
    // Quantidade escolhida: dividida entre as ilhas pela área. Automático: 1 pino (2 em ilhas grandes).
    // Por área: 1 pino a cada `perArea` cm² da face, até 9.
    const want = conn.count > 0
      ? Math.max(1, Math.round((conn.count * sectionArea) / totalArea))
      : conn.perArea > 0
        ? Math.min(9, Math.max(1, Math.round(sectionArea / (conn.perArea * 100))))
        : (bigEnough ? 2 : 1);
    const minSep = want > 1
      ? Math.max(Math.max(w, h) * (want === 2 ? 0.45 : 0.9 / Math.sqrt(want)), conn.diameter * 2.5)
      : 0;
    // Quantidade escolhida (2 ou mais): começa pelos pontos numa roda em volta do centro, para os pinos se
    // espalharem (pelo mais central, o primeiro pino tomaria o meio e não sobraria lugar para os outros)
    if (conn.count > 0 && want > 1) {
      const rho = Math.min(minSep / (2 * Math.sin(Math.PI / want)), Math.max(w, h) / 2);
      const dc = (a) => Math.abs(Math.hypot(a[0] - cx, a[1] - cy) - rho);
      cands.sort((a, b) => dc(a) - dc(b));
    }
    const accepted = [];
    let attempts = 0;
    // Distância mínima entre quaisquer dois pinos (de qualquer ilha): furos não podem se encostar
    const globalSep = 2 * testR + conn.wall;
    for (const c of cands) {
      if (attempts >= 30 + want * 10 || accepted.length >= want || all2d.length >= 24) break;
      if (accepted.some((a) => Math.hypot(a[0] - c[0], a[1] - c[1]) < minSep)) continue;
      if (all2d.some((a) => Math.hypot(a[0] - c[0], a[1] - c[1]) < globalSep)) continue;
      attempts++;
      if (embedded(c)) { accepted.push(c); all2d.push(c); depths?.push(lastDepth); }
    }
    pts.push(...accepted.map(to3D));
    frames?.push(...accepted.map(frameAt));
  }
  return pts;
}

/**
 * O furo do pino em p (eixo na normal do plano), mais uma parede mínima, fica todo dentro do
 * material dos dois lados do corte?
 */
function pinFits(man, fr, p, conn) {
  const skin = Math.min(conn.wall, 1);
  const testR = circumR(conn.shape, conn.diameter / 2 + conn.tolerance) + skin;
  const testLen = conn.length + conn.tolerance * 4 + skin * 2;
  const test = cylinderAlong(fr, p, testR, testLen);
  const inside = track(test.intersect(man));
  return inside.volume() >= test.volume() * 0.985;
}

/** Ilhas da seção de corte já recuadas, com pontos candidatos para pinos. */
function sectionIslands(man, fr, offset, inset, given = null) {
  let section = given;
  if (!section) {
    const local = man.transform(toFrameMatrix(fr));
    section = track(local.slice(offset));
    free(local); // cópia da malha inteira: com milhões de triângulos, guardar até o fim estoura a memória
  }
  const shrunk = track(section.offset(-inset, 'Round'));
  if (shrunk.isEmpty()) return [];
  const out = [];
  // Área da face original de cada ilha recuada (para "1 pino a cada N cm²")
  const fullIslands = section.decompose().map(track);
  // Recuar uma borda cheia de vértices deixa ilhas de área quase zero em volta da de verdade (no chifre do Loki eram 45,
  // e cada uma ganhava um pino). Só fica ilha minúscula se for a única daquele pedaço da face.
  const served = new Set();
  for (const island of shrunk.decompose().map(track).sort((p, q) => q.area() - p.area())) {
    const ib = island.bounds();
    const probe = [(ib.min[0] + ib.max[0]) / 2, (ib.min[1] + ib.max[1]) / 2];
    const owner = fullIslands.find((f) => {
      const fb = f.bounds();
      return probe[0] >= fb.min[0] && probe[0] <= fb.max[0] && probe[1] >= fb.min[1] && probe[1] <= fb.max[1];
    });
    if (owner && served.has(owner) && island.area() < 0.5) continue;
    if (owner) served.add(owner);
    const sectionArea = owner ? owner.area() : island.area();
    const polys = island.toPolygons();
    const bb = island.bounds();
    const w = bb.max[0] - bb.min[0];
    const h = bb.max[1] - bb.min[1];
    const step = Math.max(Math.min(w, h) / 12, 0.5);
    const cands = [];
    for (let x = bb.min[0] + step / 2; x <= bb.max[0]; x += step) {
      for (let y = bb.min[1] + step / 2; y <= bb.max[1]; y += step) {
        if (pointInPolys(x, y, polys)) cands.push([x, y]);
      }
    }
    if (!cands.length && polys[0]?.length) cands.push(polys[0][0]);
    if (!cands.length) continue;
    const area = island.area();
    out.push({
      cands, w, h, sectionArea, polys,
      cx: (bb.min[0] + bb.max[0]) / 2,
      cy: (bb.min[1] + bb.max[1]) / 2,
      bigEnough: area > 900 && Math.max(w, h) > 40,
    });
  }
  return out;
}

/** Sólido de texto (contornos 2D já posicionados) extrudado de z0 a z1 no sistema (u, v, n). */
function textSolid(fr, polys, z0, z1) {
  // O manifold-3d 4.0 só preenche contornos anti-horários (ignora a regra de preenchimento),
  // e as fontes vêm horárias. Orienta cada contorno pela profundidade de aninhamento:
  // par = contorno externo (anti-horário), ímpar = furo, como o miolo do 0 (horário).
  const area2 = (p) => { let a = 0; for (let i = 0, j = p.length - 1; i < p.length; j = i++) a += (p[j][0] - p[i][0]) * (p[j][1] + p[i][1]); return a; };
  const oriented = polys.map((p, i) => {
    const depth = polys.reduce((d, q, k) => d + (k !== i && pointInPolys(p[0][0], p[0][1], [q]) ? 1 : 0), 0);
    const ccw = area2(p) > 0;
    return (depth % 2 === 0) === ccw ? p : p.slice().reverse();
  });
  const cs = track(new M.CrossSection(oriented));
  const ex = track(cs.extrude(z1 - z0));
  const moved = track(ex.translate([0, 0, z0]));
  return track(moved.transform(frameMatrix(fr)));
}

/**
 * Grava `text` em baixo relevo nas duas faces do corte (mesmo número dos dois lados: as faces
 * com o mesmo número se encaixam). Procura um lugar dentro da seção, longe dos pinos, e diminui
 * a letra se não couber. No lado positivo o texto é espelhado para ser lido de fora.
 */
function engraveJoint(state, man, fr, offset, text, pins3d, pinR, section = null) {
  if (!FONT || !text) return false;
  const depth = 0.6;
  const pins2d = pins3d.map((p) => [dot(p, fr.u), dot(p, fr.v)]);
  for (const size of [8, 6, 4.5, 3.5]) {
    const tc = textContours(FONT, text, size);
    if (!tc.polys.length) return false;
    const halfDiag = Math.hypot(tc.width, tc.height) / 2;
    const islands = sectionIslands(man, fr, offset, halfDiag + 1, section).sort((a, b) => b.sectionArea - a.sectionArea);
    for (const isl of islands) {
      const c = isl.cands
        .slice()
        .sort((a, b) => ((a[0] - isl.cx) ** 2 + (a[1] - isl.cy) ** 2) - ((b[0] - isl.cx) ** 2 + (b[1] - isl.cy) ** 2))
        .find((q) => pins2d.every((p) => Math.hypot(p[0] - q[0], p[1] - q[1]) > halfDiag + pinR + 1.5));
      if (!c) continue;
      const at = (mirror) => tc.polys.map((poly) => {
        const pts = poly.map(([x, y]) => [(mirror ? -x : x) + c[0], y + c[1]]);
        return mirror ? pts.reverse() : pts;
      });
      state.neg = track(state.neg.subtract(textSolid(fr, at(false), offset - depth, offset + 0.1)));
      state.pos = track(state.pos.subtract(textSolid(fr, at(true), offset - 0.1, offset + depth)));
      return true;
    }
  }
  return false;
}
/** O furo de um lado só (sign = +1: para onde fr.n aponta), `depth` mm de fundo, com parede, fica dentro de `man`? */
function halfFits(man, fr, p, conn, sign, depth) {
  const skin = Math.min(conn.wall, 1);
  const testR = circumR(holeShape(conn.shape), conn.diameter / 2 + conn.tolerance) + skin;
  const len = depth + conn.tolerance * 2 + skin;
  // Começa 0,5 mm do outro lado: a boca do furo também precisa estar no material
  let local = track(track(M.Manifold.cylinder(len + 0.5, testR, testR, 24, false)).translate([0, 0, -0.5]));
  if (sign < 0) local = track(local.mirror([0, 0, 1]));
  const t = track(local.transform(frameMatrix(fr, p)));
  const inside = track(t.intersect(man));
  return inside.volume() >= t.volume() * 0.985;
}

/**
 * Quanto o pino entra em cada lado do corte em p: { pos, neg } (mm; pos = para onde fr.n aponta), ou null se não cabe.
 * Com parede dos dois lados, metade para cada lado; se um lado é fino (a placa embaixo de um chifre), o pino entra
 * menos nele e mais no outro, mantendo o comprimento. Cada lado precisa de pelo menos `minDepth` mm.
 */
function pinDepths(man, fr, p, conn) {
  const L = conn.length, half = L / 2;
  if (pinFits(man, fr, p, conn)) return { pos: half, neg: half };
  const minD = Math.min(half, Math.max(1.5, conn.minDepth || 0));
  // Fundo máximo de cada lado (até L - minD), por bisseção de 0,25 mm
  const reach = (sign) => {
    if (!halfFits(man, fr, p, conn, sign, minD)) return 0;
    let lo = minD, hi = L - minD;
    if (halfFits(man, fr, p, conn, sign, hi)) return hi;
    while (hi - lo > 0.25) { const m = (lo + hi) / 2; if (halfFits(man, fr, p, conn, sign, m)) lo = m; else hi = m; }
    return lo;
  };
  const a = reach(-1);
  if (!a) return null;
  const b = reach(1);
  if (!b) return null;
  // O lado fino fica com o que tem (até a metade); o outro completa o comprimento, se couber
  let neg = Math.min(half, a), pos = Math.min(L - neg, b);
  neg = Math.min(a, L - pos);
  const q = (x) => Math.floor(x * 4) / 4;
  return { pos: q(pos), neg: q(neg) };
}

/**
 * Põe os pinos nos pontos `pts` (raios `radii`), com eixo na normal fr.n (ou fr[i].n, um sistema por pino): furos nos dois lados e pino solto em
 * `pins`, ou pino fixo saindo de `pos` (o lado para onde fr.n aponta) para dentro de `neg`. Devolve { pos, neg }.
 */
function applyConnectors(pos, neg, fr, pts, radii, conn, pins, depths = null) {
  const tol = conn.tolerance;
  const snap = conn.kind === 'snap';
  const shape = snap ? 'cyl' : conn.shape || 'cyl';
  const style = connStyle(conn);
  const half = conn.length / 2;
  // Preso, pressão, cônico e a pirâmide antiga não imprimem soltos em pé sem suporte: o pino fica preso num lado
  const fixed = conn.mode === 'fixed' || conn.kind === 'plug' || snap || shape === 'pyr' || style === 'frustum';
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], r = radii[i];
    const f = Array.isArray(fr) ? fr[i] : fr; // um sistema por pino na tampa curva
    const d = depths?.[i];
    if (fixed) {
      // Pino preso num lado (0,4 mm enterrado nele), entrando no outro: no positivo saindo para o negativo; com
      // fundo diferente em cada lado (base fina), preso no raso e entrando no fundo
      const sgn = d && d.pos > d.neg ? 1 : -1;
      const L = d ? Math.min(half, Math.max(d.pos, d.neg)) : half;
      const pin = halfAlong(f, p, shape, r, L, sgn, 0.4, { style, snap, pinR: r, tip: L });
      const hole = halfAlong(f, p, holeShape(shape), r + tol, L + tol * 2, sgn, 0.1, { style, snap, hole: true, pinR: r, tip: L });
      if (sgn < 0) { pos = track(pos.add(pin)); neg = track(neg.subtract(hole)); }
      else { neg = track(neg.add(pin)); pos = track(pos.subtract(hole)); }
    } else {
      const hole = d
        ? track(M.Manifold.union([halfAlong(f, p, holeShape(shape), r + tol, d.pos + tol * 2, 1),
          halfAlong(f, p, holeShape(shape), r + tol, d.neg + tol * 2, -1)]))
        : connectorAlong(f, p, shape, r + tol, half + tol * 2);
      pos = track(pos.subtract(hole));
      neg = track(neg.subtract(hole));
      pins.push(halfConnector(shape, r, d ? d.pos + d.neg : conn.length, { loose: true, style }));
    }
  }
  return { pos, neg };
}

// --- Encaixes editados um a um (fichas, ver pins.js) ---------------------------------

/** Raio do círculo que contém o furo do pino. */
const specR = (q) => (q.len2 ? Math.hypot(q.size, q.len2) / 2 + q.tol * Math.SQRT2 : circumR(q.shape, q.size / 2 + q.tol));

/** Sistema do pino: o da face naquele ponto, girado `angle` graus em volta da normal. */
function pinFrame(fr, angle) {
  if (!angle) return fr;
  const a = (angle * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  return {
    u: [0, 1, 2].map((k) => fr.u[k] * c + fr.v[k] * s),
    v: [0, 1, 2].map((k) => fr.v[k] * c - fr.u[k] * s),
    n: fr.n,
  };
}

/**
 * Furo do pino no lado `side`, já no lugar. `grow` = folga além do pino (a folga da ficha, mais a parede a conferir)
 * e `deeper` = quanto o furo passa da ponta do pino.
 */
function specHole(q, f, side, depth, grow = q.tol, deeper = 2 * q.tol, back = 0.1) {
  const r = q.size / 2;
  return halfAlong(f, q.p, q.shape, r + grow, depth + deeper, side === 'up' ? 1 : -1, back,
    { style: q.style, snap: q.kind === 'snap', hole: true, pinR: r, tip: depth, len2: q.len2 });
}

/** O pino (sem folga). No solto, as duas metades; no preso, a parte que sai da peça mais `back` mm enterrados nela. */
function specBody(q, f, p = q.p, back = 0.4) {
  const r = q.size / 2;
  const o = { style: q.style, snap: q.kind === 'snap', pinR: r, len2: q.len2 };
  if (q.kind === 'dowel') {
    return track(M.Manifold.union([halfAlong(f, p, q.shape, r, q.up, 1, 0, o), halfAlong(f, p, q.shape, r, q.down, -1, 0, o)]));
  }
  const side = q.male === 'up' ? 'down' : 'up';
  return halfAlong(f, p, q.shape, r, q[side], side === 'up' ? 1 : -1, back, { ...o, tip: q[side] });
}

/** Lugar do furo de uma ficha (centro, eixo, raio e meio comprimento), para avisar se um corte novo atravessar o pino. */
function specSite(q, n) {
  const up = q.kind === 'dowel' || q.male === 'down' ? q.up + 2 * q.tol : 0;
  const down = q.kind === 'dowel' || q.male === 'up' ? q.down + 2 * q.tol : 0;
  return { p: q.p.map((v, a) => v + (n[a] * (up - down)) / 2), n, r: specR(q), half: (up + down) / 2 };
}

/** Aplica as fichas (cada uma com `fr`, o sistema da face no ponto) às duas peças; pinos soltos vão para `pins`. */
function applyPinSpecs(pos, neg, list, pins) {
  for (const q of list) {
    const f = pinFrame(q.fr, q.angle);
    if (q.kind === 'dowel') {
      pos = track(pos.subtract(specHole(q, f, 'up', q.up)));
      neg = track(neg.subtract(specHole(q, f, 'down', q.down)));
      pins.push(halfConnector(q.shape, q.size / 2, q.up + q.down, { loose: true, style: q.style, len2: q.len2 }));
    } else if (q.male === 'up') {
      pos = track(pos.add(specBody(q, f)));
      neg = track(neg.subtract(specHole(q, f, 'down', q.down)));
    } else {
      neg = track(neg.add(specBody(q, f)));
      pos = track(pos.subtract(specHole(q, f, 'up', q.up)));
    }
  }
  return { pos, neg };
}

/** Face plana de um corte, no formato que a conferência dos pinos usa. */
const planeSurf = (fr, offset) => ({
  fr, H: () => offset, frame: () => fr,
  point: (u, v) => [0, 1, 2].map((a) => fr.u[a] * u + fr.v[a] * v + fr.n[a] * offset),
});

/** Leva o ponto para cima da face do corte e devolve o sistema dela ali. */
function onCap(surf, p) {
  if (surf.snap) return { p: surf.snap(p), fr: surf.fr }; // divisa do Dividir cor: pinos todos paralelos à montagem
  const x = dot(p, surf.fr.u), y = dot(p, surf.fr.v);
  return { p: surf.point(x, y), fr: surf.frame(x, y) };
}

/** Pedaço da peça em volta da face do corte: conferir contra ele é muito mais rápido que contra a peça inteira. */
function localAround(whole, cs, surf, m) {
  const b = cs.bounds(), lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i <= 4; i++) for (let j = 0; j <= 4; j++) {
    const q = surf.point(b.min[0] + ((b.max[0] - b.min[0]) * i) / 4, b.min[1] + ((b.max[1] - b.min[1]) * j) / 4);
    for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], q[k]); hi[k] = Math.max(hi[k], q[k]); }
  }
  const crop = track(track(M.Manifold.cube([hi[0] - lo[0] + 2 * m, hi[1] - lo[1] + 2 * m, hi[2] - lo[2] + 2 * m], false)).translate([lo[0] - m, lo[1] - m, lo[2] - m]));
  return track(whole.intersect(crop));
}

/**
 * Confere um pino contra a peça: passa da face do corte? fura a parede? deixa menos de 1 mm de parede? encosta em
 * outro pino? Com `full`, mede também quanto cabe de cada lado naquele lugar (`room`, mm). `others` com `fr` são pinos
 * de outra divisa (já no lugar). `ctx.sides` (Dividir cor) = as duas peças: a ponta do furo tem de ficar na peça certa.
 */
function checkPin(ctx, spec, others = [], full = false) {
  const at = onCap(ctx.surf, spec.p);
  const q = { ...normPin(spec), p: at.p };
  const f = pinFrame(at.fr, q.angle);
  const issues = [];
  const { surf, cs } = ctx;
  const inside = (t, body) => { const v = t.volume(); return v <= 0 || track(t.intersect(body)).volume() >= v * 0.985; };
  const bodyFor = (depth) => (depth + specR(q) + 2 < ctx.margin ? ctx.local : ctx.whole);
  // Contorno do furo (com a folga), visto de cima da face: tem de caber nela
  const slice = track(halfConnector(q.shape, q.size / 2 + q.tol, 1, { hole: true, style: 'prism', pinR: q.size / 2, len2: q.len2 }).slice(0.5));
  const outline = slice.toPolygons().map((poly) => poly.map(([x, y]) => {
    const w = [0, 1, 2].map((k) => q.p[k] + f.u[k] * x + f.v[k] * y);
    return [dot(w, surf.fr.u), dot(w, surf.fr.v)];
  }));
  const foot = track(new M.CrossSection(outline, 'NonZero'));
  if (track(foot.intersect(cs)).area() < foot.area() * 0.985) issues.push({ type: 'face' });
  const skin = 1;
  for (const side of holeSides(q)) {
    const body = bodyFor(q[side]);
    if (!inside(specHole(q, f, side, q[side], q.tol, 2 * q.tol, 0), body)) issues.push({ type: 'through', side });
    // 0,5 mm para trás da face, como em halfFits: a mesma régua dos pinos automáticos
    else if (ctx.sides && !inside(specHole({ ...q, kind: q.kind === 'snap' ? 'plug' : q.kind, p: q.p.map((v, k) => v + f.n[k] * (side === 'up' ? 0.5 : -0.5) * q[side]) }, f, side, q[side] / 2, q.tol, 2 * q.tol, 0), ctx.sides[side])) issues.push({ type: 'side', side });
    else if (!inside(specHole(q, f, side, q[side], q.tol + skin, 2 * q.tol + skin, 0.5), body)) issues.push({ type: 'thin', side });
  }
  // Pino preso: a base enterrada (mais funda onde a divisa é curva) não pode sair pela pele da peça em que ele nasce
  if (ctx.back && q.kind !== 'dowel' && !inside(specHole({ ...q, kind: 'plug' }, f, q.male, ctx.back(q), 0, 0, 0), ctx.local)) issues.push({ type: 'through', side: q.male });
  others.forEach((o, i) => {
    if (!o) return;
    const oa = o.fr ? { p: o.p, fr: o.fr } : onCap(surf, o.p), oq = { ...normPin(o), p: oa.p };
    const d = Math.hypot(...oq.p.map((v, k) => v - q.p[k]));
    const long = [Math.max(q.up, q.down), Math.max(oq.up, oq.down)];
    if (d > specR(q) + specR(oq) + (o.fr ? long[0] + long[1] : Math.max(...long))) return;
    const of = pinFrame(oa.fr, oq.angle);
    const solid = (x, xf) => track(M.Manifold.union(['up', 'down'].map((s) => specHole(x, xf, s, holeSides(x).includes(s) ? x[s] : 0.4, x.tol + 0.4))));
    if (track(solid(q, f).intersect(solid(oq, of))).volume() > 0.01) issues.push({ type: 'near', other: i });
  });
  let room = null;
  if (full) {
    room = {};
    for (const side of ['up', 'down']) {
      const ok = (d) => inside(specHole(q, f, side, d, q.tol + skin, 2 * q.tol + skin, 0), bodyFor(d));
      // Primeiro no pedaço em volta da face (rápido); só se couber tudo ali mede na peça inteira, até 40 mm
      let lo = 1, hi = Math.max(2, Math.min(40, ctx.margin - specR(q) - 2.1));
      if (!ok(lo)) { room[side] = 0; continue; }
      if (ok(hi)) { lo = hi; hi = 40; if (lo >= hi || ok(hi)) { room[side] = 40; continue; } }
      while (hi - lo > 0.1) { const m = (lo + hi) / 2; if (ok(m)) lo = m; else hi = m; }
      room[side] = Math.floor(lo * 9.85) / 10; // desconta a tolerância de 1,5% da conferência
    }
  }
  // O sólido vai no sistema do pino (z = para fora da face): a página o arrasta sem pedir outro
  const mesh = fromManifold(specBody(q, basis([0, 0, 1]), [0, 0, 0]));
  return { p: q.p, fr: at.fr, issues, room, mesh };
}

/** Um pino automático (fundo `d` = { pos, neg }) como ficha. */
function autoSpec(p, d, conn) {
  const kind = conn.kind === 'plug' || conn.kind === 'snap' ? conn.kind : 'dowel';
  const { pos, neg } = d;
  const base = { p, kind, shape: conn.shape === 'dowel' ? 'cyl' : conn.shape, style: connStyle(conn), size: conn.diameter, tol: conn.tolerance, angle: 0 };
  if (kind === 'dowel') return normPin({ ...base, up: pos, down: neg });
  // Preso no lado raso, entrando no fundo (como em applyConnectors)
  const L = Math.min(conn.length / 2, Math.max(pos, neg));
  return normPin({ ...base, up: L, down: L, male: pos > neg ? 'down' : 'up' });
}

/** Guarda o que a prévia calculou fora da limpeza do fim da operação. */
function keepObjs(objs) {
  const out = objs.filter(Boolean);
  for (const o of out) { let k; while ((k = tracked.indexOf(o)) >= 0) tracked.splice(k, 1); }
  return [...new Set(out)];
}

/** O que a página precisa para editar os encaixes: pinos conferidos, a face do corte e as duas peças separadas. */
function editorData(ctx, specs, pos, neg, faceTris) {
  return {
    pins: specs.map((s, i) => ({ spec: s, ...checkPin(ctx, s, specs.map((o, k) => (k < i ? o : null)), true) })),
    face: new Float32Array(faceTris),
    up: fromManifold(pos), down: fromManifold(neg),
    normal: ctx.surf.fr.n,
  };
}

/**
 * Corta `man` no plano n·x = offset. Devolve { pos, neg, pins } em que pos fica
 * do lado para onde a normal aponta.
 */
function splitPlane(man, normal, offset, conn, label) {
  const n = norm(normal);
  let [pos, neg] = man.splitByPlane(n, offset);
  track(pos); track(neg);
  const pins = [];
  let placed = 0;
  let labeled = false;
  const both = !pos.isEmpty() && !neg.isEmpty();
  const fr = basis(n);
  let pts = [];
  let radii = [];
  let skipped = 0;
  if (conn?.pins && both) {
    // Pinos conferidos e editados na prévia, cada um com as próprias medidas
    const list = conn.pins.map((c) => {
      const q = normPin(c), k = dot(q.p, n) - offset;
      return { ...q, p: q.p.map((v, a) => v - n[a] * k), fr };
    });
    ({ pos, neg } = applyPinSpecs(pos, neg, list, pins));
    placed = list.length;
    pts = list.map((q) => q.p);
    const sites = list.map((q) => specSite(q, n));
    if (conn.labels && label) {
      const st = { pos, neg };
      labeled = engraveJoint(st, man, fr, offset, label, pts, Math.max(0, ...list.map(specR)));
      ({ pos, neg } = st);
    }
    return { pos, neg, pins, placed, labeled, skipped, sites };
  }
  if ((conn?.enabled || conn?.points?.length) && both) {
    if (conn.points?.length) {
      // Pinos escolhidos com o mouse: projetados no plano; os que não cabem ficam de fora
      for (const c of conn.points) {
        const k = dot(c.p, n) - offset;
        const p = [c.p[0] - n[0] * k, c.p[1] - n[1] * k, c.p[2] - n[2] * k];
        const d = Math.max(1, c.d || conn.diameter);
        if (pinFits(man, fr, p, { ...conn, diameter: d })) { pts.push(p); radii.push(d / 2); } else skipped++;
      }
    } else {
      pts = connectorPoints(man, fr, offset, conn);
      radii = pts.map(() => conn.diameter / 2);
    }
    placed = pts.length;
    ({ pos, neg } = applyConnectors(pos, neg, fr, pts, radii, conn, pins));
  }
  if (conn?.labels && label && both) {
    const st = { pos, neg };
    const pinR = pts.length ? circumR(conn.shape, Math.max(...radii) + conn.tolerance) : 0;
    labeled = engraveJoint(st, man, fr, offset, label, pts, pinR);
    ({ pos, neg } = st);
  }
  // Onde ficaram os pinos (furo: centro no plano, eixo n, raio do furo e meio comprimento), para avisar
  // quando um corte novo atravessar um deles
  const sites = pts.map((p, i) => ({
    p, n, r: circumR(conn.shape || 'cyl', radii[i] + conn.tolerance), half: conn.length / 2 + conn.tolerance * 2,
  }));
  return { pos, neg, pins, placed, labeled, skipped, sites };
}

// --- Texto e formas na superfície ---------------------------------------------------

/** Sistema (u, v, n) na superfície: n = normal para fora, u = direita da tela projetada no plano. */
function surfaceFrame(normal, right) {
  const n = norm(normal);
  if (right) {
    const k = dot(right, n);
    const r = [right[0] - n[0] * k, right[1] - n[1] * k, right[2] - n[2] * k];
    if (Math.hypot(r[0], r[1], r[2]) > 1e-3) {
      const u = norm(r);
      return { u, v: cross(n, u), n };
    }
  }
  return basis(n);
}

/** Sólido da ferramenta no sistema local, de z = 0 a z = H (a esfera fica centrada na origem). */
function toolSolid(tool, H) {
  const w = Math.max(0.1, tool.width || 10);
  const d = Math.max(0.1, tool.depth || w);
  switch (tool.kind) {
    case 'text': {
      if (!FONT) throw new Error('A fonte não carregou (precisa de internet na primeira vez).');
      const tc = textContours(FONT, String(tool.text || '').trim(), Math.max(1, tool.size || 10));
      if (!tc.polys.length) throw new Error('Escreva o texto.');
      return textSolid({ u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1] }, tc.polys, 0, H);
    }
    case 'box': return track(M.Manifold.cube([w, d, H], false).translate([-w / 2, -d / 2, 0]));
    case 'cyl': return track(M.Manifold.cylinder(H, w / 2, w / 2, 48, false));
    case 'cone': return track(M.Manifold.cylinder(H, w / 2, 0, 48, false));
    case 'sphere': return track(M.Manifold.sphere(w / 2, 48));
    default: throw new Error('Forma desconhecida: ' + tool.kind);
  }
}

/** Mantém a pintura que continua sobre a superfície da malha nova (o resto foi coberto ou removido). */
function keepPaint(out, part) {
  if (!part.paint) return null;
  const owner = new Int32Array(out.indices.length / 3);
  return unionPaint(out.positions, out.indices, owner, [{ paint: part.paint, filament: part.filament || 1 }]);
}

/** Como keepPaint, mas um pedaço que ficou de uma cor só sai sem pintura e com o filamento dessa cor. */
function paintOrFilament(out, part) {
  if (!part.paint) return { paint: null };
  const owner = new Int32Array(out.indices.length / 3);
  const p = unionPaint(out.positions, out.indices, owner, [{ paint: part.paint, filament: part.filament || 1 }], true);
  if (!p) return { paint: null };
  const used = new Set(p.fil);
  return used.size > 1 ? { paint: p } : { paint: null, filament: p.fil[0] };
}

// --- Esboço e voxels ----------------------------------------------------------------

const area2 = (p) => { let a = 0; for (let i = 0, j = p.length - 1; i < p.length; j = i++) a += p[j][0] * p[i][1] - p[i][0] * p[j][1]; return a / 2; };

function dedupe2(pts) {
  const out = [];
  for (const p of pts) { const q = out[out.length - 1]; if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-6) out.push(p); }
  while (out.length > 2 && Math.hypot(out[0][0] - out.at(-1)[0], out[0][1] - out.at(-1)[1]) < 1e-6) out.pop();
  return out;
}

/** Cor de cada triângulo novo = cor do triângulo pintado mais perto do centro dele. */
function transferPaint(out, part, scale) {
  const paint = part.paint;
  if (!paint?.fil.length) return null;
  const T = paint.tris, n = paint.fil.length;
  let ext = 0;
  for (let k = 0; k < n; k++) {
    const o = k * 9;
    ext += Math.max(Math.abs(T[o] - T[o + 3]), Math.abs(T[o + 1] - T[o + 4]), Math.abs(T[o + 2] - T[o + 5]));
  }
  const cell = Math.max(scale * 2, (ext / n) * 2, 1e-3);
  const key = (i, j, k) => `${i},${j},${k}`;
  const grid = new Map();
  for (let k = 0; k < n; k++) {
    const o = k * 9;
    const lo = [0, 1, 2].map((a) => Math.floor(Math.min(T[o + a], T[o + 3 + a], T[o + 6 + a]) / cell));
    const hi = [0, 1, 2].map((a) => Math.floor(Math.max(T[o + a], T[o + 3 + a], T[o + 6 + a]) / cell));
    for (let i = lo[0]; i <= hi[0]; i++) for (let j = lo[1]; j <= hi[1]; j++) for (let m = lo[2]; m <= hi[2]; m++) {
      const h = key(i, j, m);
      let l = grid.get(h);
      if (!l) grid.set(h, (l = []));
      l.push(k);
    }
  }
  const P = out.positions, I = out.indices, nt = I.length / 3;
  const tris = new Float32Array(nt * 9), fil = new Uint8Array(nt);
  for (let t = 0; t < nt; t++) {
    const c = [0, 1, 2].map((a) => (P[I[t * 3] * 3 + a] + P[I[t * 3 + 1] * 3 + a] + P[I[t * 3 + 2] * 3 + a]) / 3);
    const ci = c.map((v) => Math.floor(v / cell));
    let best = -1, bd = Infinity;
    for (let r = 1; r <= 4 && best < 0; r *= 2) {
      for (let i = ci[0] - r; i <= ci[0] + r; i++) for (let j = ci[1] - r; j <= ci[1] + r; j++) for (let m = ci[2] - r; m <= ci[2] + r; m++) {
        const l = grid.get(key(i, j, m));
        if (l) for (const k of l) { const d = closestDist2(c[0], c[1], c[2], T, k * 9); if (d < bd) { bd = d; best = k; } }
      }
    }
    for (let v = 0; v < 3; v++) for (let a = 0; a < 3; a++) tris[t * 9 + v * 3 + a] = P[I[t * 3 + v] * 3 + a];
    fil[t] = best >= 0 ? paint.fil[best] : (part.filament || 1);
  }
  return new Set(fil).size > 1 ? { tris, fil } : null;
}

/** Enfileira os pinos soltos na frente do modelo (em vez de ficarem dentro dele). */
function pinParts(pins, box) {
  let x = box.min[0] + 6;
  return pins.map((p, i) => {
    // Lado a lado, com espaço conforme a largura de cada pino (escolhidos à mão podem variar)
    const w = p.boundingBox().max[0] * 2;
    if (i) x += Math.max(12, w + 4) / 2;
    const moved = track(p.translate([x, box.min[1] - 12, 0]));
    x += Math.max(12, w + 4) / 2;
    return { ...fromManifold(moved), paint: null, pin: true, suffix: `pino ${i + 1}` };
  });
}

const sideFilter =(n, offset, positive) => (x, y, z) => (dot([x, y, z], n) >= offset) === positive;


// --- Corte por contorno -----------------------------------------------------------

const CAP_GRID = 90; // células da grade da tampa curva, no lado maior

/**
 * Malha fechada da região entre z = H (embaixo, uma altura por vértice da grade) e z = top (em cima), sobre a grade
 * u0 + i·du, v0 + j·dv, no sistema (u, v, n) da tampa (n = Z). Feita à mão: grade embaixo, tampa em cima e quatro
 * paredes.
 */
function heightSolid(Hgrid, u0, du, nu, v0, dv, nv, top) {
  const NV = nv + 1, nb = (nu + 1) * NV;
  const P = new Float32Array(nb * 6);
  const put = (k, u, v, z) => { P[k * 3] = u; P[k * 3 + 1] = v; P[k * 3 + 2] = z; };
  for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) {
    const k = i * NV + j, u = u0 + i * du, v = v0 + j * dv;
    put(k, u, v, Hgrid[k]);
    put(nb + k, u, v, top);
  }
  const T = [];
  const id = (i, j) => i * NV + j;
  for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
    const a = id(i, j), b = id(i + 1, j), c = id(i + 1, j + 1), d = id(i, j + 1);
    T.push(a, c, b, a, d, c); // embaixo, virada para -n
    T.push(nb + a, nb + b, nb + c, nb + a, nb + c, nb + d); // em cima
  }
  for (let i = 0; i < nu; i++) {
    let a = id(i, 0), b = id(i + 1, 0);
    T.push(a, b, nb + b, a, nb + b, nb + a); // v = v0
    a = id(i, nv); b = id(i + 1, nv);
    T.push(a, nb + b, b, a, nb + a, nb + b); // v = v1
  }
  for (let j = 0; j < nv; j++) {
    let a = id(0, j), b = id(0, j + 1);
    T.push(a, nb + b, b, a, nb + a, nb + b); // u = u0
    a = id(nu, j); b = id(nu, j + 1);
    T.push(a, b, nb + b, a, nb + b, nb + a); // u = u1
  }
  return track(new M.Manifold(new M.Mesh({ numProp: 3, vertProperties: P, triVerts: new Uint32Array(T) })));
}

/** Envelope de baixo das alturas `hs` em função de `vs` (faixas de v), liso, nunca acima do traço. */
function lowerEnvelope(vs, hs, v0, v1, bins = 48) {
  const w = (v1 - v0) / bins;
  const raw = new Array(bins).fill(Infinity);
  vs.forEach((v, i) => { const k = Math.min(bins - 1, Math.max(0, Math.floor((v - v0) / w))); raw[k] = Math.min(raw[k], hs[i]); });
  // Faixas sem ponto: a altura da vizinha mais perto
  const filled = raw.map((x, k) => {
    if (x < Infinity) return x;
    for (let d = 1; d < bins; d++) {
      if (k - d >= 0 && raw[k - d] < Infinity) return raw[k - d];
      if (k + d < bins && raw[k + d] < Infinity) return raw[k + d];
    }
    return 0;
  });
  const g = filled.map((x, k) => Math.min(x, (filled[Math.max(0, k - 1)] + 2 * x + filled[Math.min(bins - 1, k + 1)]) / 4));
  return (v) => {
    const f = (v - v0) / w - 0.5;
    const k = Math.max(0, Math.min(bins - 1, Math.floor(f)));
    const t = Math.max(0, Math.min(1, f - k));
    return g[k] + t * (g[Math.min(bins - 1, k + 1)] - g[k]);
  };
}

/**
 * Tampa do corte por contorno, no sistema fr (n = para o lado da protuberância):
 * 'curve' = membrana que passa pelo traço (segue a curva da base, sem aparar), 'flat' = plano no ponto mais baixo do
 * traço (apoia na mesa; apara o que fica entre o plano e o traço), 'ruled' = só sobe e desce ao longo de v (a cauda de
 * andorinha desliza ao longo de u). Devolve o cortador (coluna do traço, de pé sobre a tampa;
 * `cutterL` = o mesmo no sistema da tampa) e a tampa H(u, v).
 */
function capSurface(pts, fr, mode, grow, diag, ctx = null) {
  let poly = pts.map((p) => [dot(p, fr.u), dot(p, fr.v)]);
  let hs = pts.map((p) => dot(p, fr.n));
  if (area2(poly) < 0) { poly = poly.slice().reverse(); hs = hs.slice().reverse(); }
  let section = track(new M.CrossSection([poly], 'Positive'));
  if (section.isEmpty() || section.area() < 1e-3) return null;
  section = track(section.offset(grow, 'Round'));
  const sb = section.bounds();
  const pad = grow + 0.5;
  const u0 = sb.min[0] - pad, v0 = sb.min[1] - pad;
  const U = sb.max[0] + pad - u0, V = sb.max[1] + pad - v0;
  const cell = Math.max(Math.max(U, V) / CAP_GRID, 0.08);
  const low = Math.min(...hs);
  let f, nu, nv;
  if (mode === 'flat') { f = () => low; nu = 1; nv = 1; }
  else if (mode === 'ruled') {
    const g = lowerEnvelope(poly.map((q) => q[1]), hs, v0, v0 + V);
    f = (u, v) => g(v); nu = 1; nv = Math.ceil(V / cell);
  } else {
    // Até 240 pontos do traço bastam para a membrana (a grade é mais grossa que isso)
    const K = Math.min(240, poly.length);
    const idx = Array.from({ length: K }, (_, k) => Math.floor((k * poly.length) / K));
    const pk = idx.map((i) => poly[i]), hk = idx.map((i) => hs[i]);
    const req = Math.sqrt(Math.abs(area2(pk)) / Math.PI);
    const around = ctx ? surfaceAround(ctx, fr, pk, hk, grow, Math.min(12, Math.max(2, req * 0.3))) : [];
    f = capContinuation(pk, hk, around, req * 0.3);
    nu = Math.ceil(U / cell); nv = Math.ceil(V / cell);
  }
  const du = U / nu, dv = V / nv, NV = nv + 1;
  const Hgrid = new Float64Array((nu + 1) * NV);
  for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) Hgrid[i * NV + j] = f(u0 + i * du, v0 + j * dv);
  // Altura exata da tampa feita (mesmos triângulos da grade), para achar a face do corte depois
  const H = (u, v) => {
    const fu = Math.max(0, Math.min(nu - 1e-9, (u - u0) / du)), fv = Math.max(0, Math.min(nv - 1e-9, (v - v0) / dv));
    const i = Math.floor(fu), j = Math.floor(fv), s = fu - i, t = fv - j;
    const ha = Hgrid[i * NV + j], hb = Hgrid[(i + 1) * NV + j], hc = Hgrid[(i + 1) * NV + j + 1], hd = Hgrid[i * NV + j + 1];
    return s >= t ? ha + s * (hb - ha) + t * (hc - hb) : ha + t * (hd - ha) + s * (hc - hd);
  };
  let lowH = Infinity;
  for (const h of Hgrid) lowH = Math.min(lowH, h);
  const top = Math.max(...hs) + diag * 2 + 10;
  const hf = heightSolid(Hgrid, u0, du, nu, v0, dv, nv, top);
  // Tudo no sistema da tampa, com as paredes da coluna em pé: são milhares de triângulos finos e muito altos, e
  // inclinados a caixa de cada um cobriria a peça quase inteira (a booleana testaria tudo contra tudo: 10x mais lenta)
  const column = track(track(section.extrude(top - lowH + 2)).translate([0, 0, lowH - 1]));
  const cutterL = track(hf.intersect(column));
  const cutter = track(cutterL.transform(frameMatrix(fr)));
  const point = (u, v) => { const h = H(u, v); return [0, 1, 2].map((a) => fr.u[a] * u + fr.v[a] * v + fr.n[a] * h); };
  const frame = (u, v) => {
    const e = Math.max(0.05, cell / 2);
    const gu = (H(u + e, v) - H(u - e, v)) / (2 * e), gv = (H(u, v + e) - H(u, v - e)) / (2 * e);
    return basis(norm([0, 1, 2].map((a) => fr.n[a] - gu * fr.u[a] - gv * fr.v[a])));
  };
  return { fr, mode, section, cutter, cutterL, H, point, frame, low: lowH, poly, hs };
}

/**
 * Pontos [u, v, h] da superfície logo fora do traço (faixa de largura `w` em volta do polígono, no plano da tampa):
 * os vértices da peça ali, só os de cima (o lado para onde n aponta, onde o traço foi feito) e com altura plausível
 * para continuar a superfície do traço. Um por célula de ~1 mm. `ctx` = { vp, np } da malha inteira.
 */
function surfaceAround(ctx, fr, poly, hs, grow, w) {
  const { vp, np } = ctx;
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const [u, v] of poly) { u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
  u0 -= w; u1 += w; v0 -= w; v1 += w;
  const cell = Math.max(0.5, w / 6);
  const best = new Map();
  const n = poly.length;
  for (let k = 0; k < vp.length; k += np) {
    const p = [vp[k], vp[k + 1], vp[k + 2]];
    const u = dot(p, fr.u), v = dot(p, fr.v);
    if (u < u0 || u > u1 || v < v0 || v > v1) continue;
    if (pointInPolys(u, v, [poly])) continue;
    let bd = Infinity, hb = 0;
    for (let i = 0; i < n; i++) {
      const a = poly[i], b = poly[(i + 1) % n];
      const ex = b[0] - a[0], ey = b[1] - a[1], L2 = ex * ex + ey * ey;
      const t = L2 > 0 ? Math.max(0, Math.min(1, ((u - a[0]) * ex + (v - a[1]) * ey) / L2)) : 0;
      const d = (a[0] + t * ex - u) ** 2 + (a[1] + t * ey - v) ** 2;
      if (d < bd) { bd = d; hb = hs[i] + t * (hs[(i + 1) % n] - hs[i]); }
    }
    const d = Math.sqrt(bd);
    if (d < grow + 0.2 || d > w) continue;
    const h = dot(p, fr.n);
    if (Math.abs(h - hb) > d * 1.5 + 1) continue; // parede descendo ou outra peça: não continua a superfície
    const key = Math.floor(u / cell) * 100003 + Math.floor(v / cell);
    const old = best.get(key);
    if (!old || h > old[2]) best.set(key, [u, v, h]);
  }
  return [...best.values()];
}

/**
 * Divide `whole` pelo cortador: resto = maior pedaço de fora; recorte = o de dentro e as sobras grudadas nele. `restL` e
 * `cutL` são os mesmos no sistema da tampa.
 */
const splitByCutter = (whole, surf, dust) => startSplit(whole, surf, dust)?.finish() || null;

/** A divisão até saber o volume do recorte (`v`); `finish` junta as sobras (metade do tempo) e devolve as peças. */
function startSplit(whole, surf, dust) {
  // No sistema da tampa (paredes do cortador em pé), por velocidade: ver capSurface
  const back = frameMatrix(surf.fr);
  const [inside, outside] = track(whole.transform(toFrameMatrix(surf.fr))).split(surf.cutterL);
  track(inside); track(outside);
  const comps = outside.decompose().map(track);
  if (!comps.length || inside.isEmpty()) return null;
  let rest = comps[0];
  for (const c of comps) if (c.volume() > rest.volume()) rest = c;
  // O que se curva para fora da coluna (e não é o resto) vai junto com o recorte; poeira de conta (< dust) sai
  const extra = comps.filter((c) => c !== rest && c.volume() > dust);
  const finish = () => {
    let cut = extra.length ? track(M.Manifold.union([inside, ...extra])) : inside;
    const pieces = cut.decompose().map(track);
    const real = pieces.filter((c) => c.volume() > dust);
    if (!real.length) return null;
    if (real.length < pieces.length) cut = real.length === 1 ? real[0] : track(M.Manifold.union(real));
    return { rest: track(rest.transform(back)), cut: track(cut.transform(back)), restL: rest, cutL: cut, vCut: cut.volume(), pieces: real.length };
  };
  return { v: extra.reduce((a, c) => a + c.volume(), inside.volume()), finish };
}

/**
 * Face do corte numa peça já cortada: os triângulos que estão sobre a tampa (e virados para baixo, -n), no plano
 * (u, v) da tampa. É a "seção" para pôr pinos e conferir a cauda de andorinha, também na tampa curva.
 */
function capSection(piece, surf, tris = null) {
  const { fr, H } = surf;
  const mesh = piece.getMesh();
  const np = mesh.numProp, VP = mesh.vertProperties, TV = mesh.triVerts;
  const polys = [];
  const loc = (k) => {
    const x = VP[k * np], y = VP[k * np + 1], z = VP[k * np + 2];
    const p = [x, y, z];
    return [dot(p, fr.u), dot(p, fr.v), dot(p, fr.n), p];
  };
  for (let t = 0; t < TV.length; t += 3) {
    const a = loc(TV[t]), b = loc(TV[t + 1]), c = loc(TV[t + 2]);
    if (![a, b, c].every((q) => Math.abs(q[2] - H(q[0], q[1])) < 0.01)) continue;
    const nrm = cross([0, 1, 2].map((k) => b[3][k] - a[3][k]), [0, 1, 2].map((k) => c[3][k] - a[3][k]));
    const len = Math.hypot(nrm[0], nrm[1], nrm[2]);
    if (!(len > 1e-12) || dot(nrm, fr.n) > -0.2 * len) continue;
    tris?.push(...a[3], ...c[3], ...b[3]);
    polys.push([[a[0], a[1]], [c[0], c[1]], [b[0], b[1]]]); // virada para -n: no plano fica horária; inverte
  }
  if (!polys.length) return null;
  const cs = track(track(track(new M.CrossSection(polys, 'Positive')).offset(0.01, 'Miter')).offset(-0.01, 'Miter'));
  return cs.isEmpty() ? null : cs;
}

/** Maior raio de círculo que cabe na seção (meia espessura da parte mais grossa da face). */
function inscribedRadius(cs) {
  let lo = 0, hi = 0;
  const b = cs.bounds();
  hi = Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1]) / 2;
  for (let k = 0; k < 18; k++) {
    const mid = (lo + hi) / 2;
    const s = cs.offset(-mid, 'Round');
    const empty = s.isEmpty();
    s.delete();
    if (empty) hi = mid; else lo = mid;
  }
  return lo;
}

const rect2 = (x0, y0, x1, y1) => track(new M.CrossSection([[[x0, y0], [x1, y0], [x1, y1], [x0, y1]]], 'Positive'));
const fmt1 = (x) => (Math.round(x * 10) / 10).toLocaleString('pt-BR');

/**
 * Cauda de andorinha no corte por contorno: trilho (macho) saindo da face do resto, canaleta (fêmea) no recorte, aberta
 * num lado para o recorte entrar deslizando; o outro lado fecha (batente). A tampa precisa ser reta na direção de
 * deslizar ('ruled' ou plana), então procura a direção que menos apara a base, em que o trilho cabe com parede em
 * volta e o recorte sai deslizando sem bater no resto. Devolve { ok, split, surf, male, maleUp, slot } ou { ok: false, warn }.
 */
function planDovetail(whole, pts, n, cap, grow, dust, conn, diag, once) {
  const clamp = (x, a, b, d) => Math.min(b, Math.max(a, Number.isFinite(+x) && +x > 0 ? +x : d));
  const wB = clamp(conn.dtWidth, 3, 30, 8), dD = clamp(conn.dtDepth, 1.5, 10, 4);
  const ang = (clamp(conn.dtAngle, 5, 25, 15) * Math.PI) / 180;
  const tol = Math.max(0, conn.tolerance || 0), wall = 1.6;
  const spread = dD * Math.tan(ang), wTop = wB + 2 * spread;
  const b0 = basis(n);
  // Direções para deslizar: a que menos apara a base vem primeiro
  const cands = [];
  for (let k = 0; k < 8; k++) {
    const th = (k * Math.PI) / 8;
    const t = norm([0, 1, 2].map((a) => Math.cos(th) * b0.u[a] + Math.sin(th) * b0.v[a]));
    const fr = { u: t, v: cross(n, t), n };
    let score = 0;
    if (cap !== 'flat') {
      const vs = pts.map((p) => dot(p, fr.v)), hs = pts.map((p) => dot(p, n));
      const g = lowerEnvelope(vs, hs, Math.min(...vs) - 1, Math.max(...vs) + 1);
      for (let i = 0; i < pts.length; i++) {
        const q = pts[(i + 1) % pts.length];
        score += (hs[i] - g(vs[i])) * Math.hypot(q[0] - pts[i][0], q[1] - pts[i][1], q[2] - pts[i][2]);
      }
    }
    cands.push({ fr, score, k });
  }
  cands.sort((a, b) => a.score - b.score);
  let warn = null;
  let room = 0; // largura de trilho que caberia (para sugerir)
  const trap = [[-wB / 2, 0], [wB / 2, 0], [wB / 2 + spread, dD], [-wB / 2 - spread, dD]];
  const trapArea = ((wB + wTop) / 2) * dD;
  for (const c of cands.slice(0, 3)) {
    const { fr } = c;
    // Não depende da medida da cauda: fica guardado para a próxima prévia do mesmo traço
    const got = once(`cauda ${cap === 'flat' ? 'flat' : 'ruled'} ${c.k}`, () => {
      const surf = capSurface(pts, fr, cap === 'flat' ? 'flat' : 'ruled', grow, diag);
      const sp = surf && splitByCutter(whole, surf, dust);
      const cs = sp && capSection(sp.cut, surf);
      return cs ? { surf, sp, cs } : null;
    });
    if (!got) continue;
    const { surf, sp, cs } = got;
    const isl = cs.decompose().map(track).sort((a, b) => b.area() - a.area())[0];
    const ib = isl.bounds();
    room = Math.max(room, (ib.max[1] - ib.min[1]) - 2 * (wall + tol) - 2 * spread);
    const vc = (ib.min[1] + ib.max[1]) / 2;
    const half = wTop / 2 + tol + wall;
    const inter = track(cs.intersect(rect2(ib.min[0] - 20, vc - half, ib.max[0] + 20, vc + half)));
    if (inter.isEmpty()) { warn = warn || 'small'; continue; }
    const tb = inter.bounds();
    const ta = tb.min[0], tz = tb.max[0], ext = tz - ta;
    const stop = Math.max(wall, 3);
    if (ext < stop + Math.max(2 * wB, 8)) { warn = warn || 'small'; continue; }
    // Sistema do trilho: perfil no plano (b, m), comprido ao longo de t = fr.u; m = normal da tampa no meio
    const tm = (ta + tz) / 2;
    const e = 0.5;
    const gv = (surf.H(tm, vc + e) - surf.H(tm, vc - e)) / (2 * e);
    const m = norm([0, 1, 2].map((a) => n[a] - gv * fr.v[a]));
    const bdir = cross(m, fr.u);
    let dev = 0;
    for (let k = -4; k <= 4; k++) {
      const v = vc + (k / 4) * (wTop / 2 + tol);
      dev = Math.max(dev, Math.abs(surf.H(tm, v) - (surf.H(tm, vc) + gv * (v - vc))));
    }
    const embed = 1 + dev;
    const o = [0, 1, 2].map((a) => fr.v[a] * vc + n[a] * surf.H(tm, vc));
    const railFr = { u: bdir, v: m, n: fr.u };
    const prism = (cs2, a, b) => track(track(track(cs2.extrude(b - a)).translate([0, 0, a])).transform(frameMatrix(railFr, o)));
    // Trilho: o trapézio (largo em cima, é o que trava) mais uma base reta enterrada `embed` mm no resto
    const trapCS = track(new M.CrossSection([[[-wB / 2, -embed], [wB / 2, -embed], [wB / 2, 0], [wB / 2 + spread, dD], [-wB / 2 - spread, dD], [-wB / 2, 0]]], 'Positive'));
    const trap0 = track(new M.CrossSection([trap], 'Positive'));
    const slotCS = track(trap0.offset(tol, 'Miter'));
    const wallCS = track(trap0.offset(tol + wall, 'Miter'));
    for (const s of [-1, 1]) {
      // s = -1: o recorte entra (e sai) pelo lado de t menor; o batente fica no outro lado
      const t0 = s < 0 ? ta - 5 : ta + stop, t1 = s < 0 ? tz - stop : tz + 5;
      // Face contínua embaixo do trilho (não um anel de parede fina)
      const r0 = s < 0 ? ta : ta + stop, r1 = s < 0 ? tz - stop : tz;
      const foot = rect2(r0, vc - wTop / 2, r1, vc + wTop / 2);
      if (track(cs.intersect(foot)).area() < 0.95 * (r1 - r0) * wTop) { warn = warn || 'thin'; continue; }
      const rail = prism(trapCS, t0, t1);
      const maleUp = track(rail.intersect(sp.cut));
      if (maleUp.volume() < 0.9 * trapArea * (r1 - r0)) { warn = warn || 'thin'; continue; }
      // Parede em volta da canaleta, dentro do recorte (sem furar a superfície de fora nem o oco)
      const lo = s < 0 ? ta + wall : ta + stop - tol - wall, hi = s < 0 ? tz - stop + tol + wall : tz - wall;
      const test = track(prism(wallCS, lo, hi).intersect(surf.cutter));
      const tv = test.volume();
      if (tv <= 0 || track(test.intersect(whole)).volume() < 0.97 * tv) { warn = warn || 'thin'; continue; }
      // Deslizar: para sair, o recorte anda para o lado do batente (a ponta aberta da canaleta passa pelo trilho)
      // sem bater no resto. No sistema da tampa (deslizar = eixo X): ver capSurface
      let blocked = false;
      for (const k of [0.5, 1.05]) {
        const d = -s * k * (ext + 2);
        const moved = track(sp.cutL.translate([d, 0, 0]));
        if (track(moved.intersect(sp.restL)).volume() > Math.max(0.5, sp.vCut * 1e-4)) { blocked = true; break; }
      }
      if (blocked) { warn = 'blocked'; continue; }
      const male = track(rail.intersect(whole));
      const slot = prism(slotCS, s < 0 ? t0 - 1 : t0 - tol, s < 0 ? t1 + tol : t1 + 1);
      return { ok: true, split: sp, surf, male, maleUp, slot, slide: fr.u.map((x) => -x * s) };
    }
  }
  const msg = {
    blocked: 'a cauda de andorinha não tem por onde deslizar: em todas as direções o recorte bate na peça ao sair. Use pinos',
    thin: room >= 3
      ? `a face do corte é fina demais para essa cauda (parede ou oco no caminho). Cabe uma de até ${fmt1(room)} mm de largura, ou use pinos`
      : 'a face do corte é fina demais para cauda de andorinha (parede ou oco no caminho). Use pinos ou nenhum encaixe',
    small: room >= 3
      ? `a face do corte é pequena para essa cauda. Cabe uma de até ${fmt1(room)} mm de largura, ou use pinos`
      : 'a face do corte é pequena demais para cauda de andorinha. Use pinos ou nenhum encaixe',
  };
  return { ok: false, warn: msg[warn] || msg.small };
}


// O que a prévia do contorno calculou, para o corte logo depois não refazer (as booleanas são o que demora)
let contourCache = null; // { key, plan, objs } (com `color: { id, plan }`, é a prévia do Dividir cor ou do Ajustar)
let planCount = 0;
let segCache = null; // { key, seg, cache } da última peça analisada no Propor partes
let edgeCache = null; // { key, ve } contas de vale das arestas da última peça do Seguir sulco
// O que depende só do traço (peça montada, lado, tampas, divisões): mudar o encaixe ou a medida dele não refaz.
// Os objetos daqui aparecem também no plano de `contourCache`, mas quem os libera é `dropTraceCache`.
let traceCache = null; // { key, objs: Set, made: Map(nome → resultado) }
const TRACE_CACHE_TRIS = 6e5; // peça maior que isso não fica guardada (memória)
function dropTraceCache() {
  for (const o of traceCache?.objs || []) free(o);
  traceCache = null;
}
function dropContourCache(keepTrace = false) {
  for (const o of contourCache?.objs || []) free(o);
  contourCache = null;
  if (!keepTrace) dropTraceCache();
}

/** Chave da prévia: a mesma peça, o mesmo traço e as mesmas opções. */
function contourKey({ part, trace, cap = 'curve', conn = {}, normal = null }) {
  let h = 0;
  const mix = (x) => { h = (Math.imul(h ^ Math.round(x * 1e4), 2654435761) + 0x9e3779b9) | 0; };
  const P = part.positions;
  mix(P.length); mix(part.indices.length);
  for (let i = 0; i < P.length; i += 97) mix(P[i]);
  for (const p of trace || []) { mix(p[0]); mix(p[1]); mix(p[2]); }
  const c = { ...conn };
  return `${h}|${cap}|${JSON.stringify(c)}|${(trace || []).length}`;
}

/** Ponto da superfície mais próximo, só com os triângulos em volta do traço: ver hugSurface. */
function nearSurface({ positions: P, indices: I }, pts) {
  const lo = [0, 1, 2].map((k) => Math.min(...pts.map((p) => p[k])) - 6), hi = [0, 1, 2].map((k) => Math.max(...pts.map((p) => p[k])) + 6);
  const ids = [];
  for (let t = 0; t < I.length; t += 3) {
    let off = false;
    for (let k = 0; k < 3 && !off; k++) {
      const a = P[I[t] * 3 + k], b = P[I[t + 1] * 3 + k], c = P[I[t + 2] * 3 + k];
      off = Math.min(a, b, c) > hi[k] || Math.max(a, b, c) < lo[k];
    }
    if (!off) ids.push(t);
  }
  if (!ids.length) return () => null;
  const tris = new Float32Array(ids.length * 9);
  ids.forEach((t, i) => { for (let v = 0; v < 3; v++) for (let k = 0; k < 3; k++) tris[i * 9 + v * 3 + k] = P[I[t + v] * 3 + k]; });
  const index = triIndex(ids.length, (i, v, k) => tris[i * 9 + v * 3 + k]);
  return (p, reach) => {
    let best = Infinity, at = -1, q = null;
    for (const i of index.query({ min: p.map((v) => v - reach), max: p.map((v) => v + reach) })) {
      const r = nearestOnTri(p, tris, i * 9);
      if (r.d2 < best) { best = r.d2; at = i * 9; q = r.p; }
    }
    if (!q) return null;
    const e = (a, k) => tris[at + a * 3 + k] - tris[at + k];
    const n = cross([e(1, 0), e(1, 1), e(1, 2)], [e(2, 0), e(2, 1), e(2, 2)]);
    return { p: q, inside: dot([p[0] - q[0], p[1] - q[1], p[2] - q[2]], n) < 0 };
  };
}

/**
 * Contas do corte por contorno (sem aplicar os encaixes): lado, tampa, divisão, aparo e onde os encaixes nascem.
 * Ver OPS.contourCut.
 */
function planContour({ part, trace, normals, conn = {}, cap = 'curve', preview = false, normal: hint = null }, progress) {
  const closed = trace && closableTrace(trace);
  if (!closed) {
    throw new Error('O contorno está aberto: continue o traço até voltar perto do começo (o ponto inicial acende) para fechar a volta.');
  }
  progress?.(0.05, 'conferindo a peça');
  const key = contourKey({ part, trace });
  if (traceCache?.key !== key) {
    dropTraceCache();
    if (part.indices.length / 3 <= TRACE_CACHE_TRIS) traceCache = { key, objs: new Set(), made: new Map() };
  }
  /** Faz a conta uma vez por traço; os objetos do manifold que ela devolve ficam vivos até o traço ou a peça mudar. */
  const once = (name, make) => {
    const T = traceCache;
    if (T?.made.has(name)) return T.made.get(name);
    const r = make();
    if (T) {
      const found = [];
      const visit = (x, deep) => { if (x?.delete) found.push(x); else if (deep && x && typeof x === 'object') for (const v of Object.values(x)) visit(v, deep - 1); };
      visit(r, 2);
      for (const o of keepObjs(found)) T.objs.add(o);
      T.made.set(name, r);
    }
    return r;
  };
  const whole = once('peça', () => toManifold(part));
  const total = whole.volume();
  const box = whole.boundingBox();
  const diag = Math.hypot(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]);
  // Folga para fora do traço: a parede da coluna fica logo além da superfície (sem lascas finas no resto)
  const grow = Math.max(0.05, Math.min(0.3, diag / 1500));
  const pts = once('traço', () => {
    const s = smoothTrace(closed, 2, Math.max(0.05, diag / 2000));
    return hugSurface(s, nearSurface(part, s), grow * 0.6);
  });
  const n0 = traceNormal(pts);
  if (!n0) throw new Error('O contorno não dá a volta em nada: trace em volta da parte que quer separar.');
  const dust = Math.max(0.2, total * 1e-7);
  const kind = conn.kind || (conn.enabled ? 'pins' : 'none');
  const flat = cap === 'flat';
  // Vértices da peça, para a tampa curva continuar a superfície em volta do traço
  let verts = null;
  const surfaceOf = (n, mode) => {
    if (mode === 'curve' && !verts) { const wm = whole.getMesh(); verts = { vp: wm.vertProperties, np: wm.numProp }; }
    return capSurface(pts, basis(n), mode, grow, diag, verts);
  };
  const attempt = (n, mode, made = null) => {
    const surf = made || surfaceOf(n, mode);
    if (!surf) return null;
    const sp = splitByCutter(whole, surf, dust);
    return sp && { ...sp, surf, n };
  };
  const bad = (r) => !r || r.vCut <= Math.max(1e-3, total * 1e-6) || r.rest.volume() <= 1e-3;
  const refuse = () => new Error('O contorno não separa a peça em duas: trace em volta de uma parte que sai da peça (como um chifre ou uma alça), dando a volta completa.');
  // Lado da protuberância: o que a prévia já achou; senão, para onde aponta, em média, a superfície ao longo do
  // traço; na dúvida, o lado que recorta menos (a protuberância é a parte menor)
  progress?.(0.2, 'cortando ao longo do contorno');
  let side = 0;
  if (hint && Math.abs(dot(norm(hint), n0)) > 0.99) side = Math.sign(dot(hint, n0));
  else if (normals?.length === trace.length) {
    const s = normals.reduce((acc, m) => acc + dot(m, n0), 0) / normals.length;
    if (Math.abs(s) > 0.15) side = Math.sign(s);
  }
  let curve = null;
  if (!side) {
    curve = once('lado menor', () => {
      // Só o lado que recorta menos é terminado; o outro fica de reserva
      const fine = (v) => v > 1e-3 && v < total * 0.999;
      const sides = [n0, n0.map((v) => -v)].map((n) => {
        const surf = surfaceOf(n, 'curve'), half = surf && startSplit(whole, surf, dust);
        return half && { n, surf, half };
      }).filter(Boolean).sort((a, b) => fine(b.half.v) - fine(a.half.v) || a.half.v - b.half.v);
      for (const { n, surf, half } of sides) {
        const sp = half.finish();
        if (sp) return { ...sp, surf, n };
      }
      return null;
    });
    if (bad(curve)) throw refuse();
  }
  const n = curve ? curve.n : side > 0 ? n0 : n0.map((v) => -v), way = dot(n, n0) > 0 ? 1 : -1;
  // Tampa que segue a curva: a referência do aparo (só o cortador; a divisão só se for ela a usada)
  const curveSurf = curve ? curve.surf : once(`tampa ${way}`, () => surfaceOf(n, 'curve'));
  if (!curveSurf) throw new Error('O contorno não dá a volta em nada: trace em volta da parte que quer separar.');
  let chosen = null;
  let joint = null;
  const info = { kind, placed: 0, wanted: 0, warn: null };
  if (kind === 'dovetail') {
    progress?.(0.35, 'procurando por onde a cauda de andorinha desliza');
    joint = planDovetail(whole, pts, n, cap, grow, dust, conn, diag, (name, make) => once(`${name} ${way}`, make));
    if (joint.ok) chosen = { ...joint.split, surf: joint.surf, n };
    else info.warn = joint.warn;
  }
  if (!chosen && flat) chosen = once(`plana ${way}`, () => attempt(n, 'flat'));
  if (!chosen) chosen = curve || once(`curva ${way}`, () => attempt(n, 'curve', curveSurf));
  if (bad(chosen)) throw refuse();
  const capUsed = chosen.surf.mode;
  // Aparo: o que a tampa reta (plana, ou reta para a cauda deslizar) muda em relação à tampa que segue a curva
  let trim = 0, trimMan = null;
  if (capUsed !== 'curve') {
    progress?.(0.5, 'medindo o aparo da tampa');
    // No sistema da tampa usada, com as paredes dos dois cortadores em pé (ver capSurface)
    const toL = toFrameMatrix(chosen.surf.fr);
    const a = chosen.surf.cutterL, b = track(curveSurf.cutter.transform(toL));
    // A mais no recorte: dentro do cortador reto e fora do curvo (só olha o recorte, que é pequeno)
    const more = track(chosen.cutL.intersect(track(a.subtract(b))));
    const parts = [more];
    // A menos (o curvo pegaria e o reto não): raro na plana; acontece na tampa reta da cauda
    const less = track(b.subtract(a));
    if (less.volume() > 1e-3) parts.push(track(chosen.restL.intersect(less)));
    trimMan = track((parts.length > 1 ? track(M.Manifold.union(parts)) : more).transform(frameMatrix(chosen.surf.fr)));
    trim = trimMan.volume();
  }
  const pinPts = [], pinFrames = [], pinDepthsList = [];
  const faceTris = []; // triângulos da face do corte (para a página arrastar os pinos nela)
  let ctx3 = null; // o que a conferência de cada pino usa (checkPin)
  const pinConn = {
    shape: conn.pinKind === 'snap' ? 'cyl' : SHAPES[conn.shape] && !SHAPES[conn.shape].taper ? conn.shape : 'cyl',
    kind: conn.pinKind || 'dowel',
    style: conn.style || (conn.shape === 'dowel' ? 'chamfer' : 'prism'), mode: 'separate', wall: 1.2, perArea: 0, labels: false,
    count: Math.max(0, Math.round(+conn.count || 0)),
    diameter: Math.max(1, +conn.diameter || 5), length: Math.max(2, +conn.length || 12),
    tolerance: Math.max(0, +conn.tolerance || 0),
  };
  if (kind === 'pins') {
    progress?.(0.6, 'procurando lugar para os pinos');
    const cs = capSection(chosen.cut, chosen.surf, faceTris);
    // Conferir cada furo contra a peça inteira é uma booleana na malha grande por tentativa: confere contra um
    // pedaço em volta da face do corte (cabe o pino inteiro, com folga)
    let local = whole;
    if (cs) {
      const margin = Math.max(pinConn.length + 5, 26);
      local = localAround(whole, cs, chosen.surf, margin);
      pinPts.push(...connectorPoints(local, chosen.surf.fr, 0, pinConn, cs, chosen.surf, pinFrames, pinDepthsList));
      ctx3 = { whole, local, margin, cs, surf: chosen.surf };
    }
    info.placed = pinPts.length;
    info.wanted = pinConn.count || null;
    info.shape = pinConn.shape;
    // Pinos que entram menos num lado (parede fina): o comprimento que ficou e o fundo no lado mais raso
    const shallow = pinConn.kind === 'dowel' ? pinDepthsList.filter((d) => Math.abs(d.pos - d.neg) > 0.3) : [];
    if (shallow.length) {
      const minSide = Math.min(...shallow.map((d) => Math.min(d.pos, d.neg)));
      // Para que lado fr.n aponta, aqui: um cubinho logo depois da face, no recorte ou no resto?
      const k = pinDepthsList.indexOf(shallow[0]), f = pinFrames[k], q = pinPts[k];
      const probe = track(track(M.Manifold.cube([1, 1, 1], true)).translate(q.map((x, i) => x + f.n[i] * 0.8)));
      const nToCut = track(probe.intersect(chosen.cut)).volume() >= track(probe.intersect(chosen.rest)).volume();
      const posThin = shallow[0].pos < shallow[0].neg;
      const thin = posThin === nToCut ? 'o recorte' : 'o resto';
      const len = Math.min(...pinDepthsList.map((d) => d.pos + d.neg));
      info.shallow = { side: thin, depth: minSide, length: len };
    }
    if (!pinPts.length || (pinConn.count && pinPts.length < pinConn.count)) {
      const rmax = cs ? inscribedRadius(cs) : 0;
      const skin = Math.min(pinConn.wall, 1);
      const dmax = Math.floor(2 * (rmax - skin - pinConn.tolerance) * 2) / 2;
      info.warn = pinPts.length
        ? `couberam ${pinPts.length} de ${pinConn.count} pinos (a face do corte não tem lugar para mais com parede em volta)`
        : dmax >= 2 && dmax < pinConn.diameter
          ? `nenhum pino de ${fmt1(pinConn.diameter)} mm coube: a face do corte tem ~${fmt1(2 * rmax)} mm na parte mais grossa. Cabe pino de até ${fmt1(dmax)} mm (e talvez mais curto)`
          : dmax >= 2
            ? (() => {
              // Largura cabe: o que falta é fundo (parede fina de um dos lados). Procura a altura que cabe
              for (const f of [0.75, 0.5, 0.35]) {
                const L = Math.floor(pinConn.length * f * 2) / 2;
                if (L < 3) break;
                if (connectorPoints(local, chosen.surf.fr, 0, { ...pinConn, length: L, count: 1 }, cs, chosen.surf, null, []).length) {
                  return `nenhum pino coube com ${fmt1(pinConn.length)} mm de altura (um dos lados do corte tem parede fina): cabe pino de ${fmt1(L)} mm de altura`;
                }
              }
              return `nenhum pino coube com ${fmt1(pinConn.length)} mm de altura (um dos lados do corte tem parede fina): tente um pino mais curto ou corte sem encaixe`;
            })()
            : `a face do corte é fina demais para pinos (~${fmt1(2 * rmax)} mm na parte mais grossa): corte sem encaixe ou trace numa parte mais grossa`;
    }
  }
  return {
    pos: chosen.cut, neg: chosen.rest, pieces: chosen.pieces, vCut: chosen.vCut, n, capUsed, trim,
    trimMan: preview ? trimMan : null, info, pinPts, pinFrames, pinDepths: pinDepthsList, pinConn, box, ctx: ctx3, faceTris,
    joint: joint?.ok ? { male: joint.male, maleUp: joint.maleUp, slot: joint.slot, slide: joint.slide } : null,
  };
}

// --- Operações ------------------------------------------------------------------

const OPS = {
  // Só para os testes: simula o WASM abortando (falta de memória), para conferir que o worker é recriado
  crashTest() { throw new Error('Aborted(). Build with -sASSERTIONS for more info.'); },

  /**
   * Confere (e conserta) a malha de uma peça que está entrando. `report`: devolve também `before` (diagnóstico do que
   * veio no arquivo) e, se não der para fechar, `failed` com o motivo em vez de erro (falta de memória continua erro).
   */
  validate({ mesh, negatives, report = false }) {
    const info = {};
    let before = null;
    if (report) {
      before = meshHealth(mesh.positions, mesh.indices);
      // Vértices repetidos (cada face com os seus) parecem furos: conta de novo com eles juntos
      if (before.openEdges) { const w = weld(toFlat(mesh)); before = { ...meshHealth(w.positions, w.indices), triangles: before.triangles }; }
    }
    let man;
    try {
      man = toManifold(mesh, info);
      if (report && !hasVolume(man)) return { failed: 'flat', before };
    } catch (err) {
      if (!report || /abort|memory|out of bounds|allocation|array length/i.test(String(err?.message || err))) throw err;
      return { failed: 'open', before };
    }
    // Todas as faces viradas para dentro: o volume sai negativo e os cortes sairiam ao contrário
    const insideOut = report && man.volume() < 0;
    if (insideOut) man = turnOut(man);
    // Peças negativas do slicer (texto gravado, furos): subtraídas da peça. Uma negativa que não fecha é ignorada.
    let carved = false;
    if (negatives?.length) {
      const cutters = [];
      for (const n of negatives) {
        try { const c = toManifold(n); if (!c.isEmpty()) cutters.push(c); } catch { /* ignora */ }
      }
      if (cutters.length) {
        const before = man.volume();
        man = track(man.subtract(cutters.length > 1 ? track(M.Manifold.union(cutters)) : cutters[0]));
        carved = man.volume() < before - 1e-6;
      }
    }
    return { mesh: fromManifold(man), volume: man.volume(), tris: man.numTri(), repair: info.repair || null, carved, before, insideOut };
  },

  cut({ part, normal, offset, conn, joint = 1 }) {
    const man = toManifold(part);
    const n = norm(normal);
    const { pos, neg, pins, placed, labeled, skipped, sites } = splitPlane(man, n, offset, conn, String(joint));
    const out = [];
    if (!pos.isEmpty()) out.push({ ...fromManifold(pos), paint: filterPaint(part.paint, sideFilter(n, offset, true)), suffix: 'A' });
    if (!neg.isEmpty()) out.push({ ...fromManifold(neg), paint: filterPaint(part.paint, sideFilter(n, offset, false)), suffix: 'B' });
    out.push(...pinParts(pins, man.boundingBox()));
    if (out.filter((o) => !o.pin).length < 2) throw new Error('O plano de corte não atravessa a peça.');
    return { parts: out, pins: placed, skipped, joints: labeled ? 1 : 0, labelMissed: conn?.labels && !labeled, pinSites: sites };
  },

  /**
   * Prévia dos encaixes do corte por plano: põe os pinos automáticos (se `conn.enabled`) e devolve o mesmo pacote de
   * edição da prévia do contorno. O corte de verdade é a op `cut` com `conn.pins`.
   */
  cutPlan({ part, normal, offset, conn }) {
    dropContourCache();
    const whole = toManifold(part);
    const n = norm(normal), fr = basis(n);
    const [pos, neg] = whole.splitByPlane(n, offset).map(track);
    if (pos.isEmpty() || neg.isEmpty()) throw new Error('O plano de corte não atravessa a peça.');
    const surf = planeSurf(fr, offset);
    const faceTris = [];
    const cs = capSection(pos, surf, faceTris);
    if (!cs) throw new Error('A face deste corte é fina demais para encaixes: mova o plano.');
    const margin = Math.max(conn.length + 5, 26);
    const local = localAround(whole, cs, surf, margin);
    const ctx = { whole, local, margin, cs, surf };
    let pts = [];
    const depths = [];
    if (conn.enabled) {
      pts = connectorPoints(local, fr, offset, conn, cs);
      if (pts.length) for (let i = 0; i < pts.length; i++) depths.push({ pos: conn.length / 2, neg: conn.length / 2 });
      else pts = connectorPoints(local, fr, offset, conn, cs, surf, [], depths); // parede fina: entra menos num lado
    }
    const edit = editorData(ctx, pts.map((p, i) => autoSpec(p, depths[i], conn)), pos, neg, faceTris);
    contourCache = { key: null, plan: null, objs: keepObjs([whole, local, cs]), ctx };
    return { edit };
  },

  /** Confere um pino da prévia aberta (contorno ou plano): ver checkPin. */
  pinCheck({ pin, others = [], full = false, joint = null }) {
    const ctx = joint === null ? contourCache?.ctx : jointCtx(joint);
    if (!ctx) throw new Error('A prévia do corte se perdeu: volte e abra a prévia de novo.');
    return checkPin(ctx, pin, others, full);
  },

  /**
   * Prévia dos encaixes do Dividir cor (peças para montar, região ou Propor partes; mesmas opções do `colorsplit`):
   * calcula as peças sem pinos e devolve as malhas e as divisas que levam pino, cada uma com os pinos automáticos. O corte
   * é o `colorsplit` com `plan` (o número da prévia) e `pins` (uma lista de fichas por divisa).
   */
  colorplan(args, progress) {
    dropContourCache();
    const plan = planPieces(args.part, { ...args, region: args.region?.length ? args.region : null }, progress, true);
    const mesh = (m) => (m.isEmpty() ? { positions: new Float32Array(0), indices: new Uint32Array(0) } : fromManifold(m));
    const out = {
      plan: ++planCount, body: mesh(plan.body), baseFil: plan.baseFil,
      pieces: plan.pieces.map((p) => ({ ...mesh(p.solid), fil: p.fil, inlay: p.inlay })),
      joints: plan.joints.map((j) => ({ up: j.up, down: j.down, normal: j.dir, fr: basis(j.dir), area: j.area, face: j.face, specs: j.specs })),
    };
    contourCache = { key: null, plan: null, color: { id: out.plan, plan }, objs: keepObjs([plan.model, plan.body, ...plan.pieces.map((p) => p.solid)]) };
    return out;
  },

  /** Confere de uma vez os pinos de uma divisa da prévia do Dividir cor. */
  jointCheck({ joint, pins, foreign = [], full = true }) {
    const ctx = jointCtx(joint);
    if (!ctx) throw new Error('A prévia da divisão se perdeu: volte e abra a prévia de novo.');
    return { pins: pins.map((s, i) => ({ spec: s, ...checkPin(ctx, s, [...pins.map((o, k) => (k === i ? null : o)), ...foreign], full) })) };
  },

  /**
   * Corte por contorno: `trace` = pontos [x, y, z] desenhados sobre a superfície da peça (no sistema da peça), numa
   * volta fechada; `normals` (opcional) = normal da superfície em cada ponto, para saber de que lado fica a
   * protuberância. O traço vira uma coluna (no plano médio dele, para o lado da protuberância) de pé sobre a tampa:
   * `cap` = 'curve' (padrão: membrana que passa pelo traço, segue a curva da base sem aparar) ou 'flat' (plano no
   * ponto mais baixo do traço, para apoiar na mesa; apara a base, e a prévia mostra quanto). O corte atravessa a
   * parede inteira (peça oca também). Encaixe em `conn.kind`: 'none', 'pins' (perpendiculares à tampa, quantidade
   * `conn.count` ou automática, `diameter`, `length`) ou 'dovetail' (`dtWidth`, `dtDepth`, `dtAngle`), sempre com a
   * folga `conn.tolerance`. `preview` = só calcula e devolve o que mostrar antes de cortar (aparo e encaixes);
   * `normal` = a normal que a prévia devolveu (o mesmo lado, sem conferir de novo).
   */
  contourCut(args, progress) {
    const { part, preview = false } = args;
    // A prévia e o corte logo depois fazem as mesmas contas: o corte aproveita o que a prévia guardou
    const key = contourKey(args);
    let plan = !preview && contourCache?.key === key ? contourCache.plan : null;
    if (!plan) {
      dropContourCache(true);
      plan = planContour(args, progress);
    }
    const { n, capUsed, trim, info, pinPts, pinFrames, pinDepths, pinConn, joint, pieces, box } = plan;
    if (preview) {
      const meshes = [];
      if (plan.trimMan && trim > 1e-3) meshes.push({ ...fromManifold(plan.trimMan), role: 'trim' });
      if (pinPts.length) {
        const r = pinConn.diameter / 2;
        const o = { style: pinConn.style, snap: pinConn.kind === 'snap', pinR: r };
        const solids = pinPts.map((p, i) => {
          const d = pinDepths[i];
          if (pinConn.kind === 'dowel') {
            return track(M.Manifold.union([halfAlong(pinFrames[i], p, pinConn.shape, r, d.pos, 1, 0, o),
              halfAlong(pinFrames[i], p, pinConn.shape, r, d.neg, -1, 0, o)]));
          }
          // Preso / pressão: como em applyConnectors, preso no lado raso e entrando no fundo
          const sgn = d.pos > d.neg ? 1 : -1, L = Math.min(pinConn.length / 2, Math.max(d.pos, d.neg));
          return halfAlong(pinFrames[i], p, pinConn.shape, r, L, sgn, 0.4, { ...o, tip: L });
        });
        meshes.push({ ...fromManifold(solids.length > 1 ? track(M.Manifold.union(solids)) : solids[0]), role: 'joint' });
      }
      if (joint) meshes.push({ ...fromManifold(joint.maleUp), role: 'joint' });
      // Guarda (fora da limpeza do fim da operação) o que o corte vai usar
      const edit = plan.ctx ? editorData(plan.ctx, pinPts.map((p, i) => autoSpec(p, pinDepths[i], pinConn)), plan.pos, plan.neg, plan.faceTris) : null;
      const apart = edit ? null : { up: fromManifold(plan.pos), down: fromManifold(joint ? track(M.Manifold.union([plan.neg, joint.male])) : plan.neg), normal: n };
      const objs = keepObjs([plan.pos, plan.neg, ...(joint ? [joint.male, joint.slot] : []), plan.ctx?.whole, plan.ctx?.local, plan.ctx?.cs]).filter((o) => !traceCache?.objs.has(o));
      plan.faceTris = null;
      plan.trimMan = null;
      contourCache = { key, plan, objs, ctx: plan.ctx };
      return { preview: { meshes, trim, cap: capUsed, joint: info, pieces, cutVolume: plan.vCut, edit, apart }, normal: n };
    }
    try {
      let { pos, neg } = plan;
      const pins = [];
      if (args.pins && plan.ctx) {
        // Pinos editados na prévia: cada um com as próprias medidas, no lugar dos automáticos
        progress?.(0.7, 'pondo os pinos de encaixe');
        const list = args.pins.map((q) => ({ ...normPin(q), ...onCap(plan.ctx.surf, q.p) }));
        ({ pos, neg } = applyPinSpecs(pos, neg, list, pins));
      } else if (pinPts.length) {
        progress?.(0.7, 'pondo os pinos de encaixe');
        ({ pos, neg } = applyConnectors(pos, neg, pinFrames, pinPts, pinPts.map(() => pinConn.diameter / 2), pinConn, pins, pinDepths));
      }
      if (joint) {
        progress?.(0.7, 'fazendo a cauda de andorinha');
        neg = track(M.Manifold.union([neg, joint.male]));
        pos = track(pos.subtract(joint.slot));
      }
      progress?.(0.85, 'guardando a pintura');
      const outCut = fromManifold(pos), outRest = fromManifold(neg);
      const pc = paintOrFilament(outCut, part), pr = paintOrFilament(outRest, part);
      return {
        parts: [
          { ...outCut, ...pc, suffix: 'recorte' },
          { ...outRest, ...pr, suffix: 'resto' },
          ...pinParts(pins, box),
        ],
        pins: args.pins ? args.pins.length : pinPts.length,
        pieces,
        normal: n,
        cap: capUsed,
        trim,
        joint: args.pins ? { kind: info.kind, placed: args.pins.length, warn: null } : { ...info, placed: joint ? 1 : info.placed },
        slide: joint ? joint.slide : null,
        // Onde ficaram os pinos (como no corte por plano), para avisar se um corte novo atravessar um deles
        pinSites: [],
      };
    } finally {
      dropContourCache();
    }
  },

  /**
   * Corte por curva: `points` (3D, no plano da tela) e `normal` = direção do olhar. A curva vale
   * através da peça inteira nessa direção. Aberta: separa o lado esquerdo do direito (pontas
   * prolongadas em linha reta); fechada: recorta o que está dentro dela.
   */
  curvecut({ part, points, normal, closed = false }) {
    const man = toManifold(part);
    const fr = basis(norm(normal));
    const local = track(man.transform(toFrameMatrix(fr)));
    const b = local.boundingBox();
    const center = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2];
    const radius = Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1]) / 2 + 1;
    const pts2 = points.map((p) => [dot(p, fr.u), dot(p, fr.v)]);
    const poly = curveRegion(pts2, closed, center, radius);
    if (!poly) throw new Error('A curva precisa de pelo menos 2 pontos (3 se for fechada).');
    const cs = track(new M.CrossSection([poly]));
    const prism = track(track(cs.extrude(b.max[2] - b.min[2] + 2)).translate([0, 0, b.min[2] - 1]));
    const cutter = track(prism.transform(frameMatrix(fr)));
    const inside = track(man.intersect(cutter));
    const outside = track(man.subtract(cutter));
    if (inside.isEmpty() || outside.isEmpty() || inside.volume() < 1e-6 || outside.volume() < 1e-6) {
      throw new Error('A curva não divide a peça: desenhe atravessando a peça (as pontas são prolongadas em linha reta) ou feche a curva em volta da parte que quer recortar.');
    }
    const inPoly = (x, y, z) => pointInPolys(dot([x, y, z], fr.u), dot([x, y, z], fr.v), [poly]);
    return {
      parts: [
        { ...fromManifold(inside), paint: filterPaint(part.paint, inPoly), suffix: 'A' },
        { ...fromManifold(outside), paint: filterPaint(part.paint, (x, y, z) => !inPoly(x, y, z)), suffix: 'B' },
      ],
      volumes: [inside.volume(), outside.volume()],
    };
  },

  /**
   * Texto ou forma aplicados na superfície da peça, no ponto clicado (`point`, `normal` para fora,
   * `right` = direção da direita na tela). `mode`: 'add' (alto relevo / sólido, unido à peça),
   * 'hole' (baixo relevo / furo) ou 'separate' (peça nova encostada na superfície, para outra cor).
   * `tool`: { kind: 'text' | 'box' | 'cyl' | 'cone' | 'sphere', text, size, width, depth, height }.
   */
  stamp({ part, tool, mode = 'add', point, normal, right }) {
    const man = toManifold(part);
    const fr = surfaceFrame(normal, right);
    const h = Math.max(0.1, tool.height || 1);
    // Ferramenta no sistema local: z = 0 na superfície, +z para fora
    let solid;
    if (tool.kind === 'sphere') {
      solid = toolSolid(tool, 0); // esfera centrada no ponto: meio dentro, meio fora
    } else if (mode === 'hole') {
      // De h mm para dentro até 0,5 mm para fora; no cone, a boca larga fica na superfície
      solid = track(track(toolSolid(tool, h + 0.5).mirror([0, 0, 1])).translate([0, 0, 0.5]));
    } else {
      // Enterra um pouco na peça para não ficar solto em superfície curva
      const sink = Math.min(Math.max(h, 1), 2);
      solid = track(toolSolid(tool, h + sink).translate([0, 0, -sink]));
    }
    const placed = track(solid.transform(frameMatrix(fr, point)));
    if (mode === 'separate') {
      const piece = track(placed.subtract(man));
      if (piece.isEmpty() || piece.volume() < 1e-6) throw new Error('A forma não sai da peça: aumente a altura.');
      return { parts: [{ ...fromManifold(piece), paint: null, suffix: tool.kind === 'text' ? `texto ${tool.text}` : 'forma' }] };
    }
    const result = track(mode === 'hole' ? man.subtract(placed) : man.add(placed));
    if (result.isEmpty()) throw new Error('O furo removeu a peça inteira.');
    const before = man.volume(), after = result.volume();
    if (Math.abs(after - before) < 1e-6) throw new Error(mode === 'hole' ? 'O furo não encostou na peça.' : 'A forma não mudou a peça.');
    const out = fromManifold(result);
    return { parts: [{ ...out, paint: keepPaint(out, part), suffix: null }], volumeChange: after - before };
  },

  /**
   * Arredonda (esfera) ou chanfra (octaedro: 45° nas arestas retas) as bordas externas com raio `r`:
   * "abertura" morfológica = encolhe pela ferramenta e volta a crescer (soma de Minkowski).
   */
  roundEdges({ part, radius = 1, kind = 'round', segments }, progress) {
    const man = toManifold(part);
    // A soma de Minkowski custa ~6 ms por triângulo da peça (esfera de 8 lados): limite para não travar
    if (man.numTri() > MAX_ROUND_TRIS) {
      throw new Error(`Peça com ${man.numTri().toLocaleString('pt-BR')} triângulos: arredondar aceita até ${MAX_ROUND_TRIS.toLocaleString('pt-BR')}. Use "Simplificar" no painel Malha antes.`);
    }
    segments ||= man.numTri() <= 300 ? 16 : 8;
    const r = Math.max(0.05, radius);
    const toolShape = kind === 'chamfer'
      ? track(M.Manifold.hull([[r, 0, 0], [-r, 0, 0], [0, r, 0], [0, -r, 0], [0, 0, r], [0, 0, -r]]))
      : track(M.Manifold.sphere(r, segments));
    progress(0.1, 'Encolhendo');
    const inner = track(man.minkowskiDifference(toolShape));
    if (inner.isEmpty()) throw new Error(`Raio grande demais: a peça some ao encolher ${r} mm.`);
    progress(0.5, 'Crescendo de volta');
    const opened = track(inner.minkowskiSum(toolShape));
    const out = fromManifold(opened);
    return { parts: [{ ...out, paint: keepPaint(out, part), suffix: null }], before: man.volume(), after: opened.volume() };
  },

  /**
   * Esboço desenhado na tela (`points` 3D num plano de frente para a câmera; `normal` aponta para
   * quem olha, `right` = direita da tela). `kind` 'extrude': sobe `height` mm na direção de quem
   * olha (ou para os dois lados), com torção (graus) e escala do topo; 'revolve': gira o perfil em
   * torno da linha vertical da tela que passa pelo ponto mais à esquerda. `mode`: 'new', 'add', 'cut'.
   */
  sketch({ points, normal, right, kind = 'extrude', height = 10, twist = 0, scaleTop = 1, both = false, angle = 360, mode = 'new', part = null }) {
    const fr = surfaceFrame(normal, right);
    const o = points[0];
    let poly = points.map((p) => { const d = [p[0] - o[0], p[1] - o[1], p[2] - o[2]]; return [dot(d, fr.u), dot(d, fr.v)]; });
    poly = dedupe2(poly);
    if (poly.length < 3) throw new Error('O esboço precisa de pelo menos 3 pontos.');
    if (area2(poly) < 0) poly.reverse();
    let solid, matrix;
    if (kind === 'revolve') {
      const minX = Math.min(...poly.map((q) => q[0]));
      const prof = poly.map(([x, y]) => [x - minX, y]);
      const cs = track(new M.CrossSection([prof]));
      const deg = Math.max(1, Math.min(360, angle));
      solid = track(cs.revolve(Math.max(24, Math.round(96 * deg / 360)), deg));
      // Eixos da peça girada: X = raio (direita da tela), Z = eixo (vertical da tela), Y = −normal
      const a = [o[0] + fr.u[0] * minX, o[1] + fr.u[1] * minX, o[2] + fr.u[2] * minX];
      const ny = fr.n.map((v) => -v);
      matrix = [fr.u[0], fr.u[1], fr.u[2], 0, ny[0], ny[1], ny[2], 0, fr.v[0], fr.v[1], fr.v[2], 0, a[0], a[1], a[2], 1];
    } else {
      const cs = track(new M.CrossSection([poly]));
      const h = Math.max(0.1, height);
      const s = Math.max(0, scaleTop);
      const divs = twist ? Math.ceil(Math.abs(twist) / 5) : 0;
      solid = track(cs.extrude(h, divs, twist, [s, s], !!both));
      matrix = frameMatrix(fr, o);
    }
    if (solid.isEmpty()) throw new Error('O esboço não gerou sólido (confira se ele não se cruza).');
    const placed = track(solid.transform(matrix));
    if (mode === 'new' || !part) return { parts: [{ ...fromManifold(placed), paint: null, suffix: kind === 'revolve' ? 'giro' : 'extrusão' }], volume: placed.volume() };
    const man = toManifold(part);
    const result = track(mode === 'cut' ? man.subtract(placed) : man.add(placed));
    if (result.isEmpty()) throw new Error('O corte removeu a peça inteira.');
    if (Math.abs(result.volume() - man.volume()) < 1e-6) throw new Error(mode === 'cut' ? 'O esboço não encostou na peça.' : 'O esboço ficou dentro da peça.');
    const out = fromManifold(result);
    return { parts: [{ ...out, paint: keepPaint(out, part), suffix: null }], volume: result.volume() - man.volume() };
  },

  /**
   * Reconstrói a peça por voxels: marca o que está dentro numa grade de `voxel` mm, suaviza
   * (`smooth` passadas de média 3×3×3) e refaz a superfície (levelSet). Fecha furos e frestas,
   * junta pedaços que se cruzam e arredonda cantos. A cor de cada triângulo novo vem do triângulo
   * pintado mais perto.
   */
  voxelize({ part, voxel = 1, smooth = 1 }, progress) {
    const P = part.positions, I = part.indices;
    const b = bbox(P);
    const s = Math.max(0.05, voxel);
    const pad = s * (2 + smooth);
    // Amostras no centro de cada voxel: uma face alinhada à grade cai exatamente na fronteira
    const min = b.min.map((v) => v - pad + s / 2);
    const dims = b.size.map((v) => Math.ceil((v + 2 * pad) / s) + 1);
    const [nx, ny, nz] = dims;
    if (nx * ny * nz > MAX_VOXELS) {
      const sug = Math.cbrt(((b.size[0] + 2 * pad) * (b.size[1] + 2 * pad) * (b.size[2] + 2 * pad)) / MAX_VOXELS);
      throw new Error(`Voxel pequeno demais para esta peça (${(nx * ny * nz / 1e6).toFixed(0)} milhões de voxels). Use pelo menos ${sug.toFixed(2).replace('.', ',')} mm.`);
    }
    progress(0.05, 'Marcando o que está dentro');
    // Cruzamentos de cada coluna (x, y) com a superfície, ao longo de Z
    const cols = new Array(nx * ny);
    const jitter = s * 1e-4 * Math.SQRT2; // evita acertar exatamente arestas e vértices
    for (let t = 0; t < I.length / 3; t++) {
      const a = I[t * 3] * 3, bb = I[t * 3 + 1] * 3, c = I[t * 3 + 2] * 3;
      const ax = P[a], ay = P[a + 1], bx = P[bb], by = P[bb + 1], cx = P[c], cy = P[c + 1];
      const det = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
      if (Math.abs(det) < 1e-14) continue;
      const i0 = Math.max(0, Math.ceil((Math.min(ax, bx, cx) - min[0] - jitter) / s));
      const i1 = Math.min(nx - 1, Math.floor((Math.max(ax, bx, cx) - min[0] - jitter) / s));
      const j0 = Math.max(0, Math.ceil((Math.min(ay, by, cy) - min[1] - jitter * 0.7) / s));
      const j1 = Math.min(ny - 1, Math.floor((Math.max(ay, by, cy) - min[1] - jitter * 0.7) / s));
      for (let i = i0; i <= i1; i++) {
        const x = min[0] + i * s + jitter;
        for (let j = j0; j <= j1; j++) {
          const y = min[1] + j * s + jitter * 0.7;
          const v = ((x - ax) * (cy - ay) - (cx - ax) * (y - ay)) / det;
          const w = ((bx - ax) * (y - ay) - (x - ax) * (by - ay)) / det;
          if (v < 0 || w < 0 || v + w > 1) continue;
          const z = P[a + 2] + v * (P[bb + 2] - P[a + 2]) + w * (P[c + 2] - P[a + 2]);
          (cols[i * ny + j] ||= []).push(z);
        }
      }
    }
    const F = new Float32Array(nx * ny * nz).fill(-1);
    const at = (i, j, k) => (i * ny + j) * nz + k;
    for (let i = 0; i < nx; i++) {
      for (let j = 0; j < ny; j++) {
        const zs = cols[i * ny + j];
        if (!zs || zs.length < 2) continue;
        zs.sort((p, q) => p - q);
        for (let q = 0; q + 1 < zs.length; q += 2) {
          const k0 = Math.max(0, Math.ceil((zs[q] - min[2]) / s)), k1 = Math.min(nz - 1, Math.floor((zs[q + 1] - min[2]) / s));
          for (let k = k0; k <= k1; k++) F[at(i, j, k)] = 1;
        }
      }
    }
    // Média 3×3×3 (separável), `smooth` vezes
    const tmp = new Float32Array(F.length);
    const blur = (src, dst, stride, n, count) => {
      for (let base = 0; base < src.length; base++) {
        const idx = Math.floor(base / stride) % n;
        const l = idx > 0 ? src[base - stride] : src[base];
        const r = idx < n - 1 ? src[base + stride] : src[base];
        dst[base] = (l + src[base] + r) / 3;
      }
    };
    for (let p = 0; p < smooth; p++) {
      progress(0.2 + 0.2 * (p / Math.max(1, smooth)), 'Suavizando');
      blur(F, tmp, ny * nz, nx); blur(tmp, F, nz, ny); blur(F, tmp, 1, nz); F.set(tmp);
    }
    progress(0.45, 'Refazendo a superfície');
    const sdf = ([x, y, z]) => {
      const fx = (x - min[0]) / s, fy = (y - min[1]) / s, fz = (z - min[2]) / s;
      const i = Math.min(nx - 2, Math.max(0, Math.floor(fx))), j = Math.min(ny - 2, Math.max(0, Math.floor(fy))), k = Math.min(nz - 2, Math.max(0, Math.floor(fz)));
      const u = Math.min(1, Math.max(0, fx - i)), v = Math.min(1, Math.max(0, fy - j)), w = Math.min(1, Math.max(0, fz - k));
      const c = (di, dj, dk) => F[at(i + di, j + dj, k + dk)];
      const x00 = c(0, 0, 0) * (1 - u) + c(1, 0, 0) * u, x10 = c(0, 1, 0) * (1 - u) + c(1, 1, 0) * u;
      const x01 = c(0, 0, 1) * (1 - u) + c(1, 0, 1) * u, x11 = c(0, 1, 1) * (1 - u) + c(1, 1, 1) * u;
      return ((x00 * (1 - v) + x10 * v) * (1 - w) + (x01 * (1 - v) + x11 * v) * w) * s;
    };
    const max = min.map((v, k) => v + (dims[k] - 1) * s);
    const man = track(M.Manifold.levelSet(sdf, { min, max }, s, 0));
    if (man.isEmpty()) throw new Error('A reconstrução ficou vazia: use um voxel menor.');
    progress(0.85, 'Passando as cores');
    const out = fromManifold(man);
    return { parts: [{ ...out, paint: transferPaint(out, part, s), suffix: null }], tris: out.indices.length / 3, volume: man.volume() };
  },

  /** Suaviza a fronteira entre cores da pintura (ver PaintEditor.smoothBoundary). */
  smoothPaint({ paint, radius = 1 }) {
    const ed = new PaintEditor(paint);
    const changed = ed.smoothBoundary(radius);
    return { paint: changed ? ed.toPaint() : null, changed, tris: ed.n };
  },

  /** Seção do corte (para mostrar na tela e clicar nela): uma lâmina fina no plano, e a área. */
  section({ part, normal, offset }) {
    const man = toManifold(part);
    const fr = basis(norm(normal));
    const local = track(man.transform(toFrameMatrix(fr)));
    const cs = track(local.slice(offset));
    if (cs.isEmpty()) return { positions: new Float32Array(0), indices: new Uint32Array(0), area: 0 };
    const slab = track(track(track(cs.extrude(0.02)).translate([0, 0, offset - 0.01])).transform(frameMatrix(fr)));
    return { ...fromManifold(slab), area: cs.area() };
  },

  /** Remove pedaços soltos com volume menor que `minVolume` mm³ (sujeira, suportes esquecidos). */
  cleanup({ part, minVolume = 1 }) {
    const man = toManifold(part);
    const pieces = man.decompose().map(track);
    const keep = pieces.filter((p) => p.volume() >= minVolume);
    if (!keep.length) throw new Error('Todos os pedaços são menores que o limite: nada sobraria.');
    const out = keep.length === pieces.length ? man : track(M.Manifold.union(keep));
    return { ...fromManifold(out), paint: part.paint, removed: pieces.length - keep.length, kept: keep.length };
  },

  /**
   * Simplifica a malha para ~`keepPercent`% dos triângulos, sem abrir furos (manifold.simplify).
   * Procura a tolerância por busca binária em escala logarítmica.
   */
  simplify({ part, keepPercent = 50 }, progress) {
    const man = toManifold(part);
    const before = man.numTri();
    const target = Math.max(4, Math.round(before * keepPercent / 100));
    const bb = man.boundingBox();
    const diag = Math.hypot(bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], bb.max[2] - bb.min[2]);
    // Busca da tolerância: interpolação em escala log-log (nº de triângulos cai ~ como potência
    // da tolerância), com intervalo [lo, hi] garantido. Costuma acertar em 4 a 6 tentativas.
    let lo = { t: Math.log(diag * 1e-5), n: before };
    let hi = null;
    let best = null, bestTol = 0;
    let t = Math.log(diag * 2e-3);
    for (let i = 0; i < 8; i++) {
      const tol = Math.exp(t);
      const s = track(man.simplify(tol));
      const n = s.numTri();
      progress((i + 1) / 8, `Simplificando (${n} triângulos)`);
      if (n > target) lo = { t, n }; else { hi = { t, n }; best = s; bestTol = tol; }
      if (best && best.numTri() >= target * 0.95) break;
      if (!hi) { t += Math.log(4); continue; }
      const a = Math.log(Math.max(lo.n, 4)), b = Math.log(Math.max(hi.n, 4));
      const k = Math.abs(a - b) < 1e-9 ? 0.5 : (a - Math.log(target)) / (a - b);
      t = lo.t + (hi.t - lo.t) * Math.min(0.9, Math.max(0.1, k));
    }
    if (!best) { bestTol = Math.exp(t); best = track(man.simplify(bestTol)); }
    return { ...fromManifold(best), paint: part.paint, before, after: best.numTri(), tolerance: bestTol };
  },

  /**
   * Melhor face para apoiar na mesa. As candidatas são as faces do fecho convexo (a "casca" da peça: onde ela
   * fica parada); cada uma é medida pelo apoio de verdade (contato, altura, área que pede suporte, ver layflat.js).
   * Devolve a normal da melhor (apontando para fora), a área dela no fecho e as `options` (até 6), da melhor à pior.
   */
  layflat({ part }) {
    const man = toManifold(part);
    const hull = track(man.hull());
    const mesh = hull.getMesh();
    const P = mesh.vertProperties, T = mesh.triVerts, np = mesh.numProp;
    const groups = new Map();
    for (let t = 0; t < T.length; t += 3) {
      const a = T[t] * np, b = T[t + 1] * np, c = T[t + 2] * np;
      const e1 = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]];
      const e2 = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
      const n = cross(e1, e2);
      const area = Math.hypot(n[0], n[1], n[2]) / 2;
      if (area < 1e-9) continue;
      const u = norm(n);
      const d = dot(u, [P[a], P[a + 1], P[a + 2]]);
      const key = `${u.map((x) => Math.round(x * 200)).join()},${Math.round(d * 5)}`;
      const g = groups.get(key) || { n: [0, 0, 0], area: 0 };
      g.n = g.n.map((x, i) => x + u[i] * area);
      g.area += area;
      groups.set(key, g);
    }
    const cands = [...groups.values()].sort((a, b) => b.area - a.area).slice(0, 24)
      .map((g) => ({ normal: norm(g.n), area: g.area }));
    const ranked = rankFaces(part.positions, part.indices, cands);
    return { normal: ranked[0].normal, area: ranked[0].hull, options: ranked.slice(0, 6) };
  },

  /**
   * Peça de teste de folga: uma barra com um furo para cada folga (de `from` até `to`, passo `step`),
   * com o valor gravado ao lado, e um pino solto para testar em cada furo.
   */
  testpiece({ shape = 'cyl', diameter = 5, length = 12, from = 0.1, to = 0.3, step = 0.05 }) {
    const tols = [];
    for (let t = from; t <= to + 1e-9 && tols.length < 10; t += step) tols.push(Math.round(t * 1000) / 1000);
    if (!tols.length) throw new Error('Intervalo de folgas vazio: confira "de", "até" e "passo".');
    const r = diameter / 2;
    const depth = length / 2;
    const maxR = circumR(shape, r + tols[tols.length - 1]);
    const label = 3.5;
    const pitch = Math.max(2 * maxR + 4, 12);
    const W = pitch * tols.length + 4;
    const D = 2 * maxR + 4 + label + 3;
    const H = depth + 2;
    const fr = { u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1] };
    let block = track(M.Manifold.cube([W, D, H], false));
    tols.forEach((t, i) => {
      const x = 2 + pitch * (i + 0.5);
      const y = D - 2 - maxR;
      // Furo apontando para baixo a partir do topo (para a pirâmide entrar de ponta)
      let hole = halfConnector(holeShape(shape), r + t, depth + t * 2);
      hole = track(hole.mirror([0, 0, 1]));
      hole = track(hole.translate([x, y, H + 0.01]));
      block = track(block.subtract(hole));
      const tc = textContours(FONT, t.toFixed(2), label);
      const polys = tc.polys.map((p) => p.map(([px, py]) => [px + x, py + 1.5 + label / 2]));
      block = track(block.subtract(textSolid(fr, polys, H - 0.6, H + 0.1)));
    });
    const pinLen = shapeOf(shape).taper ? depth : depth + 3;
    const pin = track(halfConnector(shape, r, pinLen, true).translate([W + 4 + maxR, maxR, 0]));
    return {
      parts: [
        { ...fromManifold(block), paint: null, suffix: 'barra' },
        { ...fromManifold(pin), paint: null, pin: true, suffix: 'pino' },
      ],
      tolerances: tols,
    };
  },

  /**
   * Corta a peça em blocos que cabem na mesa. Os pinos são postos por divisa (par de blocos vizinhos). `pins` = fichas
   * editadas na prévia `plan` (op fitplan), uma lista por divisa, no lugar dos automáticos.
   */
  fit({ part, bed, margin, allowRotate, conn, joint = 1, pins = null, plan: id = null }, progress) {
    const cached = id && contourCache?.color?.id === id ? contourCache.color.plan : null;
    const plan = cached || planBlocks(part, { bed, margin, allowRotate, conn: pins ? null : conn }, progress);
    if (plan.pieces.length === 1) return { parts: [], counts: plan.counts };
    if (pins && pins.length !== plan.joints.length) throw new Error('A prévia dos cortes se perdeu: volte e abra a prévia de novo.');
    const out = pinBlocks(plan, pins || plan.joints.map((j) => j.specs), { labels: conn?.labels, joint, progress });
    const res = {
      parts: [...out.solids.map((m, i) => ({ ...fromManifold(m), paint: plan.pieces[i].paint, suffix: String(i + 1) })), ...pinParts(out.pins, plan.sceneBox)],
      counts: plan.counts, pins: out.count, joints: out.labeled, labelMissed: out.labelMissed, pinSites: out.sites,
      cutsWithoutPins: conn?.enabled && !pins ? plan.joints.filter((j) => !j.specs.length).length : 0,
    };
    if (cached) dropContourCache();
    return res;
  },

  /**
   * Prévia dos encaixes do Ajustar (mesmas opções do `fit`): os blocos sem pinos e as divisas, no formato do `colorplan`.
   * `jointCheck` e `pinCheck` conferem; o corte é o `fit` com `plan` e `pins`.
   */
  fitplan({ part, bed, margin, allowRotate, conn }, progress) {
    dropContourCache();
    const plan = planBlocks(part, { bed, margin, allowRotate, conn }, progress);
    if (plan.pieces.length === 1) return { counts: plan.counts, pieces: [], joints: [] };
    const out = {
      plan: ++planCount, counts: plan.counts, pieces: plan.pieces.map((p) => fromManifold(p.solid)),
      joints: plan.joints.map((j) => {
        const face = [];
        capSection(plan.pieces[j.up].solid, planeSurf(j.fr, j.offset), face);
        return { up: j.up, down: j.down, axis: j.axis, normal: j.fr.n, fr: j.fr, area: j.area, face: new Float32Array(face), specs: j.specs };
      }),
    };
    contourCache = { key: null, plan: null, color: { id: out.plan, plan }, objs: keepObjs([plan.model, ...plan.pieces.map((p) => p.solid), ...plan.joints.map((j) => j.section)]) };
    return out;
  },

  /**
   * Divide por cor. `gap` = folga (mm) entre cada peça de cor e o que fica em volta dela;
   * `conn` (opcional, conn.enabled) = pino fixo saindo do fundo de cada peça de cor plana para dentro do corpo.
   * `region` = só aquela mancha (índices da pintura). `contact` (0 a 100) = % da área de cada mancha, no meio,
   * que encosta no corpo sem folga (o resto, nas bordas, fica com o vão); só vale com `gap` > 0.
   * `pins` = fichas editadas na prévia `plan` (op colorplan), uma lista por divisa, no lugar dos pinos automáticos.
   */
  colorsplit({ part, depth, minColorArea, region, gap = 0, conn = null, contact = 0, method = 'casca', blocks = false, pins = null, plan = null }, progress) {
    const paint = part.paint;
    if (!paint) throw new Error('Esta peça não tem cores para dividir.');
    if (method === 'producao' || blocks) return splitForPrint(part, { depth, gap, conn, minColorArea, blocks, region: region?.length ? region : null, pins, plan }, progress);
    if (region?.length) return splitRegion(part, depth, region, gap, conn, contact);
    const areas = paintAreas(paint);
    // Manchas de cor desprezíveis (ex.: triângulos que ficaram sem pintar) não viram peça:
    // são absorvidas pelo corpo. Limite: 1 mm² ou 0,1% da área total, o que for maior.
    const total = [...areas.values()].reduce((s, a) => s + a, 0);
    const minArea = Math.max(minColorArea ?? 1, total * 0.001);
    const ignored = [...areas.entries()].filter(([, a]) => a < minArea).map(([fil, area]) => ({ fil, area }));
    const kept = [...areas.entries()].filter(([, a]) => a >= minArea);
    if (kept.length < 2) {
      throw new Error(ignored.length
        ? `A peça tem uma cor só (há só manchas de outra cor menores que ${minArea.toFixed(1)} mm², que foram ignoradas).`
        : 'A peça tem uma cor só.');
    }
    const model = toManifold(part);
    // O filamento com maior área vira o "corpo"; os outros viram cascas com a profundidade escolhida.
    const order = kept.sort((a, b) => b[1] - a[1]).map(([f]) => f);
    const base = order[0];
    // (as cores ignoradas não entram aqui: ficam no corpo)
    const groups = order.slice(1).map((f) => {
      const idx = [];
      for (let i = 0; i < paint.fil.length; i++) if (paint.fil[i] === f) idx.push(i);
      return { f, idx };
    });
    const r = shellSplit(model, paint, groups, depth, gap, conn, progress, contact);
    const results = r.pieces.map(({ f, solid }) => ({ ...fromManifold(solid), filament: f, paint: null, suffix: `cor ${f}` }));
    if (!r.body.isEmpty()) results.unshift({ ...fromManifold(r.body), filament: base, paint: null, suffix: `cor ${base}` });
    return { parts: results, ignored, pins: r.pins, notFlat: r.notFlat };
  },

  /**
   * Propor partes por vinco (src/geo/segment.js). A análise da peça fica guardada (segCache): mudar a
   * quantidade, travar ou subdividir só refaz a divisão. `locked` = listas de bacias travadas;
   * `split` = lista de bacias para dividir em duas (Subdividir). `faceBasin` diz a bacia de cada triângulo.
   */
  segment({ part, k = 0, locked = [], split = null }, progress) {
    const key = contourKey({ part });
    const t0 = Date.now();
    let analysis = 0;
    if (segCache?.key !== key) {
      progress(0.1, 'Procurando os sulcos');
      segCache = { key, seg: buildSegmenter(part.positions, part.indices), cache: new Map() };
      analysis = Date.now() - t0;
    }
    const { seg, cache } = segCache;
    progress(0.5, 'Escolhendo os cortes');
    const base = { faceBasin: seg.faceBasin.slice(), area: Array.from(seg.area), totalArea: seg.totalArea };
    if (split) {
      const r = bisect(seg, split);
      return { ...base, split: r ? [r.a, r.b] : null, cost: r?.cost ?? null, ms: { analysis, total: Date.now() - t0 } };
    }
    const r = propose(seg, { k, locked, cache });
    return { ...base, parts: r.parts.map((x) => x.nodes), locked: r.parts.map((x) => x.locked), costs: r.costs, ms: { analysis, total: Date.now() - t0 } };
  },

  /**
   * Seguir sulco no contorno (segment.js snapToGroove): puxa o traço fechado para o sulco mais perto, até `tol` mm.
   * As contas das arestas ficam guardadas por peça (mudar a tolerância só refaz o caminho).
   */
  snapTrace({ part, trace, normals, tol = 4 }, progress) {
    const t0 = Date.now();
    const key = contourKey({ part });
    let analysis = 0;
    if (edgeCache?.key !== key) {
      progress(0.1, 'olhando os vincos da peça');
      edgeCache = { key, ve: valleyEdges(part.positions, part.indices) };
      analysis = Date.now() - t0;
    }
    progress(0.6, 'procurando o caminho pelo sulco');
    const r = snapToGroove(part.positions, part.indices, trace, { tol, normals, edges: edgeCache.ve });
    return { ...(r || { failed: true }), ms: { analysis, total: Date.now() - t0 } };
  },

  /**
   * Une as peças numa só e guarda a cor de cada uma como pintura (o inverso de dividir por cor).
   * O manifold diz de qual peça veio cada triângulo (runOriginalID). Devolve também o filamento
   * de maior área, que vira a cor principal.
   */
  union({ parts }) {
    const mans = parts.map((p) => track(toManifold(p).asOriginal()));
    const ids = mans.map((m) => m.originalID());
    let u = track(M.Manifold.union(mans));
    // Faces que coincidiam entre as peças às vezes sobram como folhas soltas de volume zero: descarta
    const comps = u.decompose().map(track);
    let pieces = comps.length;
    if (comps.length > 1) {
      const total = Math.abs(u.volume());
      const keep = comps.filter((c) => Math.abs(c.volume()) > Math.max(1e-3, total * 1e-9));
      if (keep.length && keep.length < comps.length) u = keep.length === 1 ? keep[0] : track(M.Manifold.union(keep));
      pieces = keep.length || comps.length;
    }
    const mesh = u.getMesh();
    const out = fromManifold(u);
    const owner = new Int32Array(out.indices.length / 3).fill(-1);
    const runIndex = mesh.runIndex || [], runOrig = mesh.runOriginalID || [];
    for (let r = 0; r < runOrig.length; r++) {
      const pi = ids.indexOf(runOrig[r]);
      for (let t = runIndex[r] / 3; t < runIndex[r + 1] / 3; t++) owner[t] = pi;
    }
    const paint = unionPaint(out.positions, out.indices, owner, parts);
    let filament = parts[0].filament || 1;
    if (paint) {
      let best = -1;
      for (const [f, a] of paintAreas(paint)) if (a > best) { best = a; filament = f; }
    }
    return { ...out, paint, filament, pieces, volume: u.volume() };
  },

  decompose({ part }) {
    const man = toManifold(part);
    const comps = man.decompose().map(track);
    if (comps.length < 2) return [];
    return comps.map((c, i) => {
      const bb = c.boundingBox();
      const inBox = (x, y, z) => x >= bb.min[0] - 1e-3 && x <= bb.max[0] + 1e-3 && y >= bb.min[1] - 1e-3
        && y <= bb.max[1] + 1e-3 && z >= bb.min[2] - 1e-3 && z <= bb.max[2] + 1e-3;
      return { ...fromManifold(c), paint: filterPaint(part.paint, inBox), suffix: String(i + 1) };
    });
  },

  /**
   * Fechar malha: solda, vira faces, tira arestas ruins e tampa buracos, com soldas cada vez mais largas; se a peça
   * inteira não fecha, tenta pedaço por pedaço e deixa de fora os que não têm espessura (só se forem pouco da peça).
   * Só diz `ok` se o resultado é mesmo um sólido fechado do mesmo tamanho; senão devolve o que sobrou de defeito.
   */
  repair({ part }) {
    const flat = toFlat(part), size = bbox(part.positions).size;
    const base = weld(flat);
    const before = meshHealth(base.positions, base.indices);
    let best = before;
    const close = (mesh) => {
      const o = orientFaces(mesh);
      const f = repairTopology(o.mesh, 20);
      const h = meshHealth(f.mesh.positions, f.mesh.indices);
      const bad = (x) => x.openEdges + x.nonManifoldEdges + x.flippedEdges;
      if (h.triangles && bad(h) < bad(best)) best = h;
      try {
        const m = f.mesh;
        const mm = new M.Mesh({ numProp: 3, vertProperties: m.positions, triVerts: m.indices });
        mm.merge();
        let man = track(new M.Manifold(mm));
        if (!hasVolume(man)) return null;
        if (man.volume() < 0) man = turnOut(man);
        // Chapa solta "fecha" com duas faces coladas, sem volume: não é sólido, sai da peça (e o texto conta)
        const box = man.boundingBox(), total = man.surfaceArea();
        const all = man.decompose().map(track), solid = all.filter(hasVolume);
        const flats = all.length - solid.length;
        if (flats) {
          man = track(M.Manifold.compose(solid));
          // O que sairia é boa parte da peça (terreno aberto com um cubinho solto): isso não é consertar
          if (man.surfaceArea() < total * 0.85) return null;
        }
        return { man, box, removed: f.removed, filled: f.filled, flipped: o.flipped, flats };
      } catch { return null; }
    };
    const done = (r, extra = {}) => ({
      ok: true, ...fromManifold(r.man), paint: part.paint, before, volume: r.man.volume(), dropped: r.flats,
      removed: r.removed, filled: r.filled, flipped: r.flipped, ...extra,
    });
    for (const tol of [1e-3, 0.01, 0.05]) {
      const r = close(weld(flat, tol));
      if (!r) continue;
      const b = r.box;
      if (size.every((s, k) => b.max[k] - b.min[k] >= s * 0.98 - 0.1)) return done(r);
    }
    const shells = splitShells(weld(flat, 1e-3));
    if (shells.length > 1 && shells.length <= 500) {
      const area = (m) => {
        let s = 0;
        const P = m.positions, I = m.indices;
        for (let t = 0; t < I.length; t += 3) {
          const p = [0, 1, 2].map((k) => P.subarray(I[t + k] * 3, I[t + k] * 3 + 3));
          s += Math.hypot(...cross([0, 1, 2].map((k) => p[1][k] - p[0][k]), [0, 1, 2].map((k) => p[2][k] - p[0][k]))) / 2;
        }
        return s;
      };
      const good = [];
      let lost = 0, total = 0;
      for (const m of shells) {
        const a = area(m), r = close(m);
        total += a;
        if (r) good.push(r); else lost += a;
      }
      if (good.length && lost <= total * 0.1) {
        const sum = (k) => good.reduce((s, r) => s + r[k], 0);
        const man = good.length > 1 ? track(M.Manifold.union(good.map((r) => r.man))) : good[0].man;
        return done({ man, removed: sum('removed'), filled: sum('filled'), flipped: sum('flipped') }, { dropped: shells.length - good.length + sum('flats') });
      }
    }
    return { ok: false, before, after: best };
  },

  example() {
    // Peça de teste: base comprida (não cabe numa mesa de 180 mm) com uma esfera em cima.
    const body = track(M.Manifold.cube([200, 70, 30], true)).translate([0, 0, 15]);
    track(body);
    const ball = track(track(M.Manifold.sphere(28, 48)).translate([40, 0, 38]));
    const tower = track(track(M.Manifold.cylinder(50, 14, 10, 40)).translate([-55, 0, 25]));
    const all = track(M.Manifold.union([body, ball, tower]));
    const mesh = fromManifold(all);
    // Pintura: topo da esfera em laranja (2), torre em azul (3), resto branco (1)
    const flat = toFlat(mesh);
    const fil = new Uint8Array(flat.length / 9).fill(1);
    for (let i = 0; i < fil.length; i++) {
      const o = i * 9;
      const cx = (flat[o] + flat[o + 3] + flat[o + 6]) / 3;
      const cz = (flat[o + 2] + flat[o + 5] + flat[o + 8]) / 3;
      if (cz > 45 && cx > 0) fil[i] = 2;
      else if (cz > 30.5 && cx < -30) fil[i] = 3;
    }
    return { ...mesh, paint: { tris: flat, fil }, bbox: bbox(mesh.positions) };
  },
};

/**
 * Um prisma (fecho convexo) por triângulo de pintura: de 0,05 mm para fora até `depth` para dentro.
 * A união dos prismas, intersectada com o modelo, é a "casca" daquela cor.
 */
function prismHulls(paint, indices, depth, grow = 0) {
  const eps = 0.05;
  const t = paint.tris;
  const hulls = [];
  for (const i of indices) {
    const o = i * 9;
    const a = [t[o], t[o + 1], t[o + 2]];
    const b = [t[o + 3], t[o + 4], t[o + 5]];
    const c = [t[o + 6], t[o + 7], t[o + 8]];
    const cr = cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
    if (Math.hypot(...cr) < 1e-9) continue;
    const n = norm(cr);
    let ring = [a, b, c];
    if (grow > 0) {
      // Alarga no plano do triângulo: cada aresta sai `grow` mm para fora (cantos chanfrados)
      const sub = (p, q) => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
      const e = [norm(cross(sub(b, a), n)), norm(cross(sub(c, b), n)), norm(cross(sub(a, c), n))];
      const mv = (p, d) => [p[0] + d[0] * grow, p[1] + d[1] * grow, p[2] + d[2] * grow];
      ring = [mv(a, e[0]), mv(b, e[0]), mv(b, e[1]), mv(c, e[1]), mv(c, e[2]), mv(a, e[2])];
    }
    const down = depth + grow;
    const out = (p) => [p[0] + n[0] * eps, p[1] + n[1] * eps, p[2] + n[2] * eps];
    const inn = (p) => [p[0] - n[0] * down, p[1] - n[1] * down, p[2] - n[2] * down];
    const h = track(M.Manifold.hull([...ring.map(out), ...ring.map(inn)]));
    if (!h.isEmpty()) hulls.push(h);
  }
  return hulls;
}

/**
 * Núcleo do dividir por cor. `groups` = [{ f, idx }] (índices da pintura de cada cor, na ordem).
 * Cada peça de cor = modelo ∩ prismas da cor − o que as cores anteriores já tomaram. Com folga, o que
 * cada cor "toma" (do corpo e das cores seguintes) são os prismas alargados: sobra um vão uniforme.
 * Devolve { pieces: [{ f, solid }], body, pins, notFlat }.
 */
function shellSplit(model, paint, groups, depth, gap, conn, progress = () => {}, contact = 0) {
  let claimed = null;
  const pieces = [];
  groups.forEach(({ f, idx }, k) => {
    progress((k + 1) / (groups.length + 1), `Cor ${k + 1} de ${groups.length + 1}`);
    const hulls = prismHulls(paint, idx, depth);
    if (!hulls.length) return;
    const shell = batchUnion(hulls);
    let takes = gap > 0 ? batchUnion(prismHulls(paint, idx, depth, gap)) : shell;
    // Área de contato: um "miolo" redondo no meio da mancha fica sem folga (só a casca justa)
    if (gap > 0 && contact > 0) {
      const core = contactCore(paint, idx, depth + gap, Math.min(100, contact) / 100);
      if (core) takes = track(M.Manifold.union(shell, track(takes.subtract(core))));
    }
    let solid = track(model.intersect(shell));
    if (claimed) solid = track(solid.subtract(claimed));
    claimed = claimed ? track(M.Manifold.union(claimed, takes)) : takes;
    solid = dropSlivers(solid);
    if (!solid.isEmpty()) pieces.push({ f, idx, solid });
  });
  let body = claimed ? dropSlivers(track(model.subtract(claimed))) : model;
  let pins = 0, notFlat = 0;
  if (conn?.enabled && !body.isEmpty()) {
    for (const pc of pieces) {
      let r = colorPins(pc, body, paint, depth, gap, conn);
      // Mancha curva: pinos onde a superfície é quase plana no tamanho do pino, na normal local
      if (r.notFlat) r = curvedPins(pc, body, paint, depth, gap, conn);
      if (!r.count) { notFlat++; continue; }
      pc.solid = r.piece;
      body = r.body;
      pins += r.count;
    }
  }
  return { pieces, body, pins, notFlat };
}

/** Tira pedaços soltos de volume ~zero (lascas que sobram nas emendas das booleanas). */
function dropSlivers(m) {
  if (m.isEmpty()) return m;
  const comps = m.decompose().map(track);
  if (comps.length < 2) return m;
  const total = Math.abs(m.volume());
  const keep = comps.filter((c) => Math.abs(c.volume()) > Math.max(1e-3, total * 1e-9));
  if (!keep.length || keep.length === comps.length) return m;
  return keep.length === 1 ? keep[0] : track(M.Manifold.union(keep));
}

/**
 * Miolo de contato de uma mancha: cilindro (com pontas redondas) ao longo da normal média, centrado no ponto da
 * mancha mais perto do seu centro, com raio escolhido para cobrir a fração `frac` da área (por amostras
 * espalhadas nos triângulos, então não depende de como a mancha foi triangulada). Cobre a altura da mancha ao longo
 * da normal, de 1 mm para fora até `down` abaixo do ponto mais fundo.
 */
function contactCore(paint, idx, down, frac) {
  const t = paint.tris;
  let A = 0, cx = 0, cy = 0, cz = 0, nx = 0, ny = 0, nz = 0;
  for (const i of idx) {
    const o = i * 9;
    const cr = cross([t[o + 3] - t[o], t[o + 4] - t[o + 1], t[o + 5] - t[o + 2]], [t[o + 6] - t[o], t[o + 7] - t[o + 1], t[o + 8] - t[o + 2]]);
    const a = Math.hypot(...cr) / 2;
    A += a; nx += cr[0]; ny += cr[1]; nz += cr[2];
    cx += a * (t[o] + t[o + 3] + t[o + 6]) / 3; cy += a * (t[o + 1] + t[o + 4] + t[o + 7]) / 3; cz += a * (t[o + 2] + t[o + 5] + t[o + 8]) / 3;
  }
  if (A < 1e-9) return null;
  const n = norm([nx, ny, nz]);
  // Amostras: grade baricêntrica k × k em cada triângulo, ~4000 no total
  const cell = A / 4000;
  const pts = [], w = [];
  for (const i of idx) {
    const o = i * 9;
    const P = [0, 3, 6].map((k) => [t[o + k], t[o + k + 1], t[o + k + 2]]);
    const cr = cross([P[1][0] - P[0][0], P[1][1] - P[0][1], P[1][2] - P[0][2]], [P[2][0] - P[0][0], P[2][1] - P[0][1], P[2][2] - P[0][2]]);
    const a = Math.hypot(...cr) / 2;
    if (a < 1e-12) continue;
    const k = Math.min(60, Math.max(1, Math.ceil(Math.sqrt(a / cell))));
    // Subtriângulos da grade: k² no total, cada um representado pelo seu centro
    for (let r = 0; r < k; r++) for (let s = 0; s < k - r; s++) {
      for (const up of (s < k - r - 1 ? [0, 1] : [0])) {
        const b = up ? [(r + 2 / 3) / k, (s + 2 / 3) / k] : [(r + 1 / 3) / k, (s + 1 / 3) / k];
        const l0 = 1 - b[0] - b[1];
        pts.push([0, 1, 2].map((d) => l0 * P[0][d] + b[0] * P[1][d] + b[1] * P[2][d]));
        w.push(a / (k * k));
      }
    }
  }
  const g = [cx / A, cy / A, cz / A];
  let c = pts[0], best = Infinity;
  for (const p of pts) { const d = (p[0] - g[0]) ** 2 + (p[1] - g[1]) ** 2 + (p[2] - g[2]) ** 2; if (d < best) { best = d; c = p; } }
  // Distância medida no plano da mancha (perpendicular à normal média), igual ao raio do cilindro
  const dist = pts.map((p, i) => {
    const d = [p[0] - c[0], p[1] - c[1], p[2] - c[2]];
    const h = dot(d, n);
    return [Math.hypot(d[0] - h * n[0], d[1] - h * n[1], d[2] - h * n[2]), w[i]];
  }).sort((a, b) => a[0] - b[0]);
  let acc = 0, rho = dist[dist.length - 1][0] + 1e-3;
  if (frac < 1) for (const [d, wi] of dist) { acc += wi; if (acc >= frac * A) { rho = d; break; } }
  if (rho < 1e-3) return null;
  // Raio do polígono de 64 lados com a mesma área do círculo
  const R = rho * Math.sqrt((2 * Math.PI) / (64 * Math.sin((2 * Math.PI) / 64)));
  // Altura ao longo da normal: cobre toda a mancha (numa calota, a borda fica bem abaixo do centro) mais a profundidade
  let hMin = 0, hMax = 0;
  for (const p of pts) {
    const h = (p[0] - c[0]) * n[0] + (p[1] - c[1]) * n[1] + (p[2] - c[2]) * n[2];
    if (h < hMin) hMin = h;
    if (h > hMax) hMax = h;
  }
  const fr = basis(n);
  const len = hMax - hMin + down + 2;
  const base = track(M.Manifold.cylinder(len, R, R, 64, false));
  const cyl = track(base.translate([0, 0, hMin - down - 1]));
  return track(cyl.transform(frameMatrix(fr, c)));
}

/**
 * Pinos entre uma peça de cor e o corpo, em manchas planas (todas as normais a menos de 10° da média);
 * as curvas vão para `curvedPins`.
 * O pino fica preso no fundo da peça de cor (perpendicular à mancha) e entra no corpo, que ganha um furo
 * com a folga dos conectores. Cada posição é conferida: o furo (mais 1 mm de parede) fica inteiro no corpo.
 */
function colorPins(pc, body, paint, depth, gap, conn) {
  const t = paint.tris;
  let nx = 0, ny = 0, nz = 0;
  const normals = [];
  for (const i of pc.idx) {
    const o = i * 9;
    const cr = cross([t[o + 3] - t[o], t[o + 4] - t[o + 1], t[o + 5] - t[o + 2]], [t[o + 6] - t[o], t[o + 7] - t[o + 1], t[o + 8] - t[o + 2]]);
    const a = Math.hypot(...cr);
    if (a < 1e-9) continue;
    nx += cr[0]; ny += cr[1]; nz += cr[2]; // soma ponderada pela área
    normals.push([cr[0] / a, cr[1] / a, cr[2] / a]);
  }
  const n = norm([nx, ny, nz]);
  const cos10 = Math.cos((10 * Math.PI) / 180);
  if (!normals.length || normals.some((m) => dot(m, n) < cos10)) return { notFlat: true };
  // Plano da superfície: maior n·x entre os vértices da mancha (a mancha está na pele do modelo)
  let top = -Infinity;
  for (const i of pc.idx) for (let k = 0; k < 3; k++) top = Math.max(top, dot([t[i * 9 + k * 3], t[i * 9 + k * 3 + 1], t[i * 9 + k * 3 + 2]], n));
  const fr = basis(n);
  const shape = conn.shape || 'cyl';
  const r = conn.diameter / 2, tol = conn.tolerance;
  const len = conn.length / 2;
  const R = circumR(shape, r + tol);
  const skin = Math.min(conn.wall, 1);
  const bottom = top - depth;
  const to3D = ([x, y], off) => [0, 1, 2].map((k) => fr.u[k] * x + fr.v[k] * y + fr.n[k] * off);
  const islands = sectionIslands(pc.solid, fr, top - depth / 2, R + conn.wall);
  let piece = pc.solid;
  let count = 0;
  const done = [];
  for (const isl of islands) {
    const want = conn.perArea > 0 ? Math.min(9, Math.max(1, Math.round(isl.sectionArea / (conn.perArea * 100)))) : (isl.bigEnough ? 2 : 1);
    const cands = isl.cands.slice().sort((a, b) => ((a[0] - isl.cx) ** 2 + (a[1] - isl.cy) ** 2) - ((b[0] - isl.cx) ** 2 + (b[1] - isl.cy) ** 2));
    const minSep = want > 1 ? Math.max(Math.max(isl.w, isl.h) * 0.45, conn.diameter * 2.5) : 0;
    let placed = 0, attempts = 0;
    for (const c of cands) {
      if (placed >= want || attempts >= 30 + want * 10) break;
      if (done.some((d) => Math.hypot(d[0] - c[0], d[1] - c[1]) < Math.max(minSep, 2 * (R + skin) + conn.wall))) continue;
      attempts++;
      // O furo (a partir do fundo do vão) tem de ficar inteiro dentro do corpo
      const testLen = len + tol * 2 + skin;
      const test = cylinderAlong(fr, to3D(c, bottom - gap - 0.01 - testLen / 2), R + skin, testLen);
      if (track(test.intersect(body)).volume() < test.volume() * 0.985) continue;
      const p = to3D(c, bottom);
      piece = track(piece.add(halfAlong(fr, p, shape, r, len, -1, Math.min(0.4, depth / 2))));
      body = track(body.subtract(halfAlong(fr, p, holeShape(shape), r + tol, len + tol * 2, -1, 0.1)));
      done.push(c);
      placed++;
      count++;
    }
  }
  return { piece, body, count };
}

/**
 * Pinos numa mancha curva: cada candidato é o centro de um triângulo da mancha; a normal local é a média (por área)
 * dos triângulos a menos de (raio do furo + parede) dele, e todos esses têm de estar a menos de 20° dela (senão a
 * superfície curva demais ali). O pino sai do fundo da peça de cor (profundidade abaixo do ponto) ao longo da normal
 * local, com a mesma conferência 3D do furo das manchas planas. Os candidatos mais perto do centro vêm primeiro.
 */
function curvedPins(pc, body, paint, depth, gap, conn) {
  const t = paint.tris;
  const tri = [];
  let A = 0;
  const g = [0, 0, 0];
  for (const i of pc.idx) {
    const o = i * 9;
    const cr = cross([t[o + 3] - t[o], t[o + 4] - t[o + 1], t[o + 5] - t[o + 2]], [t[o + 6] - t[o], t[o + 7] - t[o + 1], t[o + 8] - t[o + 2]]);
    const a = Math.hypot(...cr) / 2;
    if (a < 1e-9) continue;
    const c = [(t[o] + t[o + 3] + t[o + 6]) / 3, (t[o + 1] + t[o + 4] + t[o + 7]) / 3, (t[o + 2] + t[o + 5] + t[o + 8]) / 3];
    tri.push({ c, n: [cr[0] / (2 * a), cr[1] / (2 * a), cr[2] / (2 * a)], a, o });
    A += a;
    for (let k = 0; k < 3; k++) g[k] += a * c[k];
  }
  if (!tri.length) return { piece: pc.solid, body, count: 0 };
  for (let k = 0; k < 3; k++) g[k] /= A;
  const shape = conn.shape || 'cyl';
  const r = conn.diameter / 2, tol = conn.tolerance;
  const len = conn.length / 2;
  const R = circumR(shape, r + tol);
  const skin = Math.min(conn.wall, 1);
  const reach = R + conn.wall;
  const cos20 = Math.cos((20 * Math.PI) / 180);
  const d2 = (p, q) => (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2;
  // Tamanho da mancha (maior distância ao centro) decide 1 ou 2 pinos, como nas ilhas planas
  let ext = 0;
  for (const x of tri) ext = Math.max(ext, Math.sqrt(d2(x.c, g)));
  const want = conn.perArea > 0 ? Math.min(9, Math.max(1, Math.round(A / (conn.perArea * 100)))) : (A > 900 && ext > 20 ? 2 : 1);
  const minSep = want > 1 ? Math.max(ext * 0.9, conn.diameter * 2.5) : 0;
  const order = tri.slice().sort((p, q) => d2(p.c, g) - d2(q.c, g));
  let piece = pc.solid;
  let count = 0, attempts = 0;
  const done = [];
  for (const cand of order) {
    if (count >= want || attempts >= 30 + want * 10) break;
    if (done.some((d) => Math.sqrt(d2(d, cand.c)) < Math.max(minSep, 2 * (R + skin) + conn.wall))) continue;
    // Normal local e conferência de curvatura no raio do furo
    const near = tri.filter((x) => d2(x.c, cand.c) <= reach * reach);
    let n = [0, 0, 0];
    for (const x of near) for (let k = 0; k < 3; k++) n[k] += x.n[k] * x.a;
    n = norm(n);
    if (near.some((x) => dot(x.n, n) < cos20)) continue;
    // Flecha: quanto a superfície desce abaixo do plano tangente dentro do raio (superfície convexa). O furo e o
    // pino começam essa medida mais fundo, para a borda do furo não sair da casca e o pino ficar preso na peça.
    let sag = 0;
    for (const x of near) for (let k = 0; k < 9; k += 3) {
      sag = Math.max(sag, (cand.c[0] - t[x.o + k]) * n[0] + (cand.c[1] - t[x.o + k + 1]) * n[1] + (cand.c[2] - t[x.o + k + 2]) * n[2]);
    }
    if (sag > depth / 2) continue;
    attempts++;
    const fr = basis(n);
    const at = (off) => [cand.c[0] + n[0] * off, cand.c[1] + n[1] * off, cand.c[2] + n[2] * off];
    const testLen = len + tol * 2 + skin;
    const test = cylinderAlong(fr, at(-depth - sag - gap - 0.01 - testLen / 2), R + skin, testLen);
    if (track(test.intersect(body)).volume() < test.volume() * 0.985) continue;
    const p = at(-depth - sag);
    piece = track(piece.add(halfAlong(fr, p, shape, r, len, -1, Math.min(0.4, depth / 2) + sag)));
    body = track(body.subtract(halfAlong(fr, p, holeShape(shape), r + tol, len + tol * 2, -1, 0.1 + sag)));
    done.push(cand.c);
    count++;
  }
  return { piece, body, count };
}

/**
 * Dividir por cor só numa região (índices de triângulos da pintura, todos da mesma cor):
 * devolve o resto da peça (com a pintura das outras regiões, para dividir depois) e a peça da região.
 */
function splitRegion(part, depth, region, gap = 0, conn = null, contact = 0) {
  const paint = part.paint;
  const f = paint.fil[region[0]];
  const model = toManifold(part);
  const r = shellSplit(model, paint, [{ f, idx: Array.from(region) }], depth, gap, conn, () => {}, contact);
  if (!r.pieces.length) throw new Error('A região escolhida não forma uma peça (pintura fora da superfície?).');
  const solid = r.pieces[0].solid;
  const rest = r.body;
  const drop = new Uint8Array(paint.fil.length);
  for (const i of region) drop[i] = 1;
  const keepIdx = [];
  for (let i = 0; i < paint.fil.length; i++) if (!drop[i]) keepIdx.push(i);
  let restPaint = null;
  if (keepIdx.length) {
    const tris = new Float32Array(keepIdx.length * 9);
    const fil = new Uint8Array(keepIdx.length);
    keepIdx.forEach((i, k) => { tris.set(paint.tris.subarray(i * 9, i * 9 + 9), k * 9); fil[k] = paint.fil[i]; });
    restPaint = { tris, fil };
  }
  const parts = [];
  if (!rest.isEmpty()) parts.push({ ...fromManifold(rest), paint: restPaint, suffix: 'resto' });
  parts.push({ ...fromManifold(solid), filament: f, paint: null, suffix: `região cor ${f}` });
  return { parts, ignored: [], pins: r.pins, notFlat: r.notFlat };
}

function batchUnion(list) {
  let level = list;
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 256) {
      next.push(track(M.Manifold.union(level.slice(i, i + 256))));
    }
    level = next;
  }
  return level[0];
}

// --- Dividir por cor para produção ---------------------------------------------------

const MAX_GRID = 1.8e6; // nós da grade de separação de cada mancha

/**
 * Cada mancha de cor vira uma peça que dá para imprimir e montar. Mancha que olha para um lado só vira um embutido
 * com a profundidade escolhida; mancha que dá a volta na peça vira um bloco inteiro (uma casca em volta de um miolo não
 * teria como ser montada). As paredes entre as peças saem perpendiculares à superfície e lisas.
 * As peças são tiradas do modelo uma a uma: embutidos dentro de embutidos, embutidos, blocos do menor para o maior; o
 * que sobra é o corpo. Com folga, cada retirada leva `gap` mm a mais do que a peça.
 * Aqui saem as peças ainda sem pinos e as divisas (`joints`: peça de cima, a de baixo (-1 = corpo), direção de montagem e as fichas
 * dos pinos automáticos); `pinPieces` põe os pinos. `edit` = para a prévia: guarda também a face de cada divisa e o corpo.
 */
function planPieces(part, { depth, gap = 0, conn, minColorArea = 1, region = null, blocks: allBlocks = false }, progress, edit = false) {
  progress(0.02, 'Lendo as manchas de cor');
  const tris = part.paint.tris;
  let fil = part.paint.fil;
  if (region) { fil = new Uint8Array(fil.length); for (const i of region) fil[i] = 1; }
  const { label, patches, absorbed, corners } = findPatches({ tris, fil }, region ? 0 : minColorArea);
  if (patches.length < 2) throw new Error('A peça tem uma cor só.');
  let base = 0;
  patches.forEach((p, i) => { if (p.area > patches[base].area) base = i; });
  const steps = [];
  patches.forEach((p, i) => {
    p.box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
    p.inlay = !allBlocks && p.blocked < 0.05; // blocks: Propor partes (tudo bloco inteiro)
    let best = -1;
    for (const [j, w] of p.near) if (patches[j].area > p.area && (best < 0 || w > p.near.get(best))) best = j;
    p.host = best < 0 ? base : best;
    if (region ? i === label[region[0]] : i !== base) steps.push(i);
  });
  const chosen = new Set(steps);
  for (let i = 0; i < label.length; i++) {
    const b = patches[label[i]].box;
    for (let k = 0; k < 9; k++) { const v = tris[i * 9 + k], d = k % 3; if (v < b.min[d]) b.min[d] = v; if (v > b.max[d]) b.max[d] = v; }
  }
  const level = (i) => (patches[i].inlay && chosen.has(i) ? 1 + level(patches[i].host) : 0);
  for (const i of steps) patches[i].level = level(i);
  steps.sort((a, b) => patches[b].level - patches[a].level || patches[a].area - patches[b].area);
  // Blocos: primeiro os das pontas (com uma vizinha só). Assim pompom, gorro e aba saem nessa ordem e cada divisa é um
  // contorno único, que pode virar uma face plana
  const blocks = steps.filter((i) => !patches[i].inlay);
  steps.length -= blocks.length;
  const left = new Set([...blocks, base]);
  while (left.size > 1) {
    let pick = -1, pd = 0;
    for (const i of left) {
      if (i === base) continue;
      let d = 0;
      for (const j of patches[i].near.keys()) if (left.has(j)) d++;
      if (pick < 0 || d < pd || (d === pd && patches[i].area < patches[pick].area)) { pick = i; pd = d; }
    }
    left.delete(pick);
    steps.push(pick);
  }

  const cur = label.slice();
  const done = new Set();
  const model = toManifold(part);
  const sceneBox = model.boundingBox();
  const pieces = [], joints = [], notes = { tight: 0, noPin: 0 };
  const bores = [];
  // Cada peça sai do que sobrou das anteriores, e o que sobra no fim é o corpo. (Tirar do original e descontar as já
  // retiradas refazia a união delas a cada peça: com 8 partes era metade do tempo.)
  let rest = model;
  // Embutidos do mesmo nível não se tocam: saem do modelo juntos. Blocos saem um a um.
  const groups = [];
  for (const id of steps) {
    const g = groups[groups.length - 1];
    if (g && patches[id].inlay && patches[g[0]].inlay && patches[g[0]].level === patches[id].level) g.push(id);
    else groups.push([id]);
  }
  const P = part.positions, I = part.indices;
  const paintIndex = triIndex(label.length, (i, v, k) => tris[i * 9 + v * 3 + k]);
  const meshIndex = triIndex(I.length / 3, (i, v, k) => P[I[i * 3 + v] * 3 + k]);
  const around = (b) => {
    const w = { min: b.min.map((v) => v - 3), max: b.max.map((v) => v + 3) };
    return { mesh: part, near: paintIndex.query(w), columns: meshIndex.query(w, true) };
  };
  let s = 0;
  for (const group of groups) {
    const items = [];
    for (const id of group) {
      const p = patches[id];
      progress(0.05 + 0.8 * (s++ / steps.length), `Peça ${s} de ${steps.length}`);
      const d = p.inlay ? (p.level > 1 ? Math.max(0.6, depth * 0.6 ** (p.level - 1)) : depth) : null;
      const mine = new Uint8Array(label.length);
      for (let i = 0; i < mine.length; i++) if (cur[i] === id || (!p.inlay && done.has(cur[i]))) mine[i] = 1;
      // O bloco pode ir, por dentro do modelo, além da caixa da mancha: uma grade grossa acha o tamanho certo
      const boxOf = (pad) => ({
        min: p.box.min.map((v, k) => Math.max(sceneBox.min[k] - 2, v - pad)),
        max: p.box.max.map((v, k) => Math.min(sceneBox.max[k] + 2, v + pad)),
      });
      const stepOf = (b, nodes) => Math.cbrt(((b.max[0] - b.min[0]) * (b.max[1] - b.min[1]) * (b.max[2] - b.min[2])) / nodes);
      let pad = p.inlay ? d + gap + 1.5 : conn?.enabled ? Math.max(4, conn.length / 2 + 3) : 4;
      for (let round = 0; !p.inlay && round < 6; round++, pad *= 1.7) {
        const b = boxOf(pad);
        const c = separationField(tris, mine, b, Math.max(0.6, stepOf(b, 2e5)), around(b));
        if (!touchesBorder(c, c.inside)) break;
      }
      const box = boxOf(pad + (p.inlay ? 0 : 1));
      const step = p.inlay ? Math.min(d / 4, 0.35, Math.max(0.2, Math.sqrt(p.area) / 170)) : 0.35;
      const field = separationField(tris, mine, box, Math.max(step, stepOf(box, p.inlay ? 1.5e6 : MAX_GRID)), {
        ...around(box), shift: s, depth: d, owned: p.inlay ? null : (t) => !done.has(cur[t]), loops: p.inlay ? null : borderLoops(tris, corners, mine),
      });
      const it = { id, p, field, cut: toManifold(isoMesh(field, 0)) };
      it.take = gap > 0 ? toManifold(isoMesh(field, -gap)) : it.cut;
      items.push(it);
    }
    const one = items.length === 1;
    const got = track(rest.intersect(one ? items[0].cut : track(M.Manifold.union(items.map((x) => x.cut)))));
    got.numTri();
    const left = track(rest.subtract(one ? items[0].take : track(M.Manifold.union(items.map((x) => x.take)))));
    left.numTri(); // faz a conta agora, para poder liberar o que entrou nela
    if (rest !== model) free(rest);
    rest = left;
    for (const { id, p, field, cut, take } of items) {
      const solid = dropCrumbs(one ? got : track(got.intersect(cut)));
      solid.numTri();
      free(cut);
      free(take);
      // Embutido passa a valer como parte de quem o recebe; bloco retirado não disputa mais espaço com ninguém
      if (p.inlay) { for (let i = 0; i < cur.length; i++) if (cur[i] === id) cur[i] = p.host; } else done.add(id);
      if (!solid.isEmpty()) pieces.push({ fil: region ? part.paint.fil[region[0]] : p.fil, solid, field, inlay: p.inlay });
    }
  }

  // De qual peça é cada ponto: a primeira retirada que o contém; o que sobra é o corpo (-1)
  progress(0.86, 'Colocando os pinos');
  const owner = (x) => {
    let within = false;
    for (let i = 0; i < pieces.length; i++) {
      const { F, min, dims, h, inside } = pieces[i].field;
      const a = Math.round((x[0] - min[0]) / h), b = Math.round((x[1] - min[1]) / h), c = Math.round((x[2] - min[2]) / h);
      if (a < 1 || b < 1 || c < 1 || a > dims[0] - 2 || b > dims[1] - 2 || c > dims[2] - 2) continue;
      const n = (a * dims[1] + b) * dims[2] + c;
      if (!inside[n]) return null;
      within = true;
      if (F[n] > 0) return i;
    }
    return within ? -1 : null;
  };
  const busy = (x) => bores.some((b) => {
    const w = x.map((v, k) => v - b.p[k]), e = Math.max(-b.half, Math.min(b.half, dot(w, b.n)));
    return Math.hypot(...w.map((v, k) => v - b.n[k] * e)) < b.r + 1;
  });
  pieces.forEach((it, i) => {
    const faces = interfaces(it.field, (x, n, step) => {
      if (owner(x.map((v, k) => v + n[k] * step)) !== i) return null;
      const o = owner(x.map((v, k) => v - n[k] * step));
      return o === i ? null : o;
    });
    const shown = edit && !it.inlay ? jointFaces(it, (x) => owner(x), i) : null;
    for (const f of faces) {
      if (f.area < 2) continue;
      if (f.blocked > 0.1) notes.tight++;
      if (it.inlay || pieces[f.partner]?.inlay || f.area < 12) continue;
      const pts = new Float32Array(f.pts.length * 3);
      f.pts.forEach((q, k) => pts.set(q.p, k * 3));
      const j = { up: i, down: f.partner, dir: f.dir, area: f.area, pts, specs: [], face: shown?.get(f.partner) || null };
      if (conn?.enabled) {
        const r = piecePins(f, conn, (q, R, half) => holeFits(owner, busy, i, f.partner, q, f.dir, R, half));
        j.specs = r.specs;
        bores.push(...r.bores);
        if (!r.specs.length) notes.noPin++;
      }
      if (!edit || j.face) joints.push(j);
    }
  });
  for (const p of pieces) p.field = null; // as grades ocupam muito e não servem mais
  const plan = { pieces, joints, model, sceneBox, body: rest, gap, absorbed, notes, baseFil: region ? part.filament : patches[base].fil };
  if (edit) plan.body = dropCrumbs(rest);
  return plan;
}

// --- Ajustar à impressora: blocos em grade -------------------------------------------

/**
 * Corta a peça nos planos da grade, sem pinos, e acha as divisas: cada par de blocos vizinhos que se encosta tem a própria
 * face e os próprios pinos. (Antes os pinos eram postos na face inteira e o corte seguinte podia passar no meio deles.)
 */
function planBlocks(part, { bed, margin, allowRotate, conn }, progress) {
  const model = toManifold(part);
  const b = model.boundingBox();
  const size = [0, 1, 2].map((k) => b.max[k] - b.min[k]);
  const usable = bed.map((v) => Math.max(v - margin * 2, 1));
  const count = (u) => size.map((s, i) => Math.max(1, Math.ceil((s - 1e-6) / u[i])));
  let n = count(usable);
  if (allowRotate) {
    const nr = count([usable[1], usable[0], usable[2]]);
    if (nr[0] * nr[1] * nr[2] < n[0] * n[1] * n[2]) n = nr;
  }
  const planes = n.map((c, axis) => Array.from({ length: c - 1 }, (_, k) => b.min[axis] + (size[axis] * (k + 1)) / c));
  const plan = { grid: true, model, sceneBox: b, counts: n, planes, pieces: [{ solid: model, paint: part.paint, cell: [0, 0, 0] }], joints: [] };
  if (n[0] * n[1] * n[2] === 1) return plan;
  const total = planes.reduce((s, p) => s + p.length, 0);
  let done = 0;
  planes.forEach((list, axis) => list.forEach((at, k) => {
    const normal = [0, 0, 0], next = [];
    normal[axis] = 1;
    for (const pc of plan.pieces) {
      const pb = pc.solid.boundingBox();
      if (pb.max[axis] <= at + 1e-4) { next.push(pc); continue; }
      const cell = pc.cell.slice();
      cell[axis] = k + 1;
      if (pb.min[axis] >= at - 1e-4) { next.push({ ...pc, cell }); continue; }
      const [pos, neg] = pc.solid.splitByPlane(normal, at).map(track);
      if (!pos.isEmpty()) next.push({ solid: pos, paint: filterPaint(pc.paint, sideFilter(normal, at, true)), cell });
      if (!neg.isEmpty()) next.push({ solid: neg, paint: filterPaint(pc.paint, sideFilter(normal, at, false)), cell: pc.cell });
      if (pc.solid !== model) free(pc.solid); // o bloco inteiro não serve mais: só as duas metades
    }
    plan.pieces = next;
    progress((0.4 * ++done) / total, `Corte ${done} de ${total}`);
  }));
  // Ordena as peças por posição (Z, Y, X) para numerar de forma previsível
  plan.pieces = plan.pieces.map((pc) => ({ pc, c: pc.solid.boundingBox().min }))
    .sort((p, q) => (p.c[2] - q.c[2]) || (p.c[1] - q.c[1]) || (p.c[0] - q.c[0])).map(({ pc }) => pc);

  const index = new Map(plan.pieces.map((pc, i) => [pc.cell.join(), i]));
  const bores = plan.pieces.map(() => []); // furos já postos em cada bloco: o pino de outra divisa não pode bater neles
  const pairs = [];
  planes.forEach((list, axis) => list.forEach((offset, k) => plan.pieces.forEach((pc, up) => {
    if (pc.cell[axis] !== k + 1) return;
    const cell = pc.cell.slice();
    cell[axis] = k;
    const down = index.get(cell.join());
    if (down !== undefined) pairs.push({ up, down, axis, k, offset });
  })));
  pairs.forEach((j, i) => {
    progress(0.4 + (0.5 * i) / pairs.length, `Encaixe ${i + 1} de ${pairs.length}`);
    const normal = [0, 0, 0];
    normal[j.axis] = 1;
    j.fr = basis(normal);
    let pair = pairSolid(plan, j);
    const turned = pair.transform(toFrameMatrix(j.fr));
    j.section = track(turned.slice(j.offset));
    free(turned);
    j.area = j.section.area();
    j.specs = [];
    if (j.area >= 2) {
      plan.joints.push(j);
      if (conn?.enabled) {
        const kind = conn.kind || (conn.mode === 'fixed' ? 'plug' : 'dowel');
        const c = { ...conn, kind, shape: conn.shape || 'cyl' };
        const holes = [...bores[j.up], ...bores[j.down]];
        if (holes.length) { const clean = pair; pair = cutNear(pair, holes); if (pair !== clean) free(clean); }
        const depths = [];
        let pts = connectorPoints(pair, j.fr, j.offset, c, j.section);
        if (pts.length) pts.forEach(() => depths.push({ pos: c.length / 2, neg: c.length / 2 }));
        else pts = connectorPoints(pair, j.fr, j.offset, c, j.section, planeSurf(j.fr, j.offset), [], depths); // parede fina: entra menos num lado
        j.specs = pts.map((p, q) => autoSpec(p, depths[q], c));
        for (const q of j.specs) for (const side of holeSides(q)) bores[side === 'up' ? j.up : j.down].push(specHole(q, j.fr, side, q[side]));
      }
    }
    free(pair);
  });
  return plan;
}

/** Os dois blocos de uma divisa como uma peça só (sem a face entre eles). */
function pairSolid(plan, j) {
  const a = plan.pieces[j.down].cell, lo = [], hi = [];
  for (let k = 0; k < 3; k++) {
    const p = plan.planes[k];
    lo[k] = a[k] ? p[a[k] - 1] : plan.sceneBox.min[k] - 1;
    const end = a[k] + (k === j.axis ? 1 : 0);
    hi[k] = end < p.length ? p[end] : plan.sceneBox.max[k] + 1;
  }
  const box = track(track(M.Manifold.cube([0, 1, 2].map((k) => hi[k] - lo[k]), false)).translate(lo));
  return track(plan.model.intersect(box));
}

/** Põe os pinos (`lists` = fichas por divisa) e, com `labels`, o número de cada junta nas duas faces. */
function pinBlocks(plan, lists, { labels, joint, progress }) {
  const solids = plan.pieces.map((p) => p.solid), pins = [], sites = [];
  let count = 0, labeled = 0, labelMissed = 0;
  lists.forEach((list, i) => {
    const j = plan.joints[i], fr = j.fr;
    progress(0.9 + (0.1 * i) / lists.length, `Juntando os pinos ${i + 1} de ${lists.length}`);
    const specs = list.map((c) => {
      const q = normPin(c), k = dot(q.p, fr.n) - j.offset;
      return { ...q, p: q.p.map((v, a) => v - fr.n[a] * k), fr };
    });
    let { pos, neg } = applyPinSpecs(solids[j.up], solids[j.down], specs, pins);
    count += specs.length;
    sites.push(...specs.map((q) => specSite(q, fr.n)));
    if (labels) {
      const st = { pos, neg };
      if (engraveJoint(st, null, fr, j.offset, String(joint + labeled), specs.map((q) => q.p), Math.max(0, ...specs.map(specR)), j.section)) labeled++;
      else labelMissed++;
      ({ pos, neg } = st);
    }
    solids[j.up] = pos;
    solids[j.down] = neg;
  });
  return { solids, pins, sites, count, labeled, labelMissed };
}

/** Tira de `m` só o que chega perto dele (o custo da booleana é o tamanho do que entra). */
function cutNear(m, list) {
  const a = m.boundingBox();
  const hit = list.filter((t) => { const b = t.boundingBox(); return [0, 1, 2].every((k) => b.min[k] < a.max[k] && b.max[k] > a.min[k]); });
  return hit.length ? track(m.subtract(hit.length === 1 ? hit[0] : track(M.Manifold.union(hit)))) : m;
}

/** Triângulos da peça `it` que encostam em cada vizinha: Map(vizinha → Float32Array), virados para a própria peça. */
function jointFaces(it, owner, self) {
  const { positions: P, indices: I } = fromManifold(it.solid), h = it.field.h * 1.6;
  const by = new Map();
  for (let t = 0; t < I.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => P.subarray(I[t + k] * 3, I[t + k] * 3 + 3));
    const nr = cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
    if (!(Math.hypot(...nr) > 1e-9)) continue;
    const n = norm(nr), m = [0, 1, 2].map((k) => (a[k] + b[k] + c[k]) / 3);
    if (owner(m.map((v, k) => v - n[k] * h)) !== self) continue;
    const o = owner(m.map((v, k) => v + n[k] * h));
    if (o === null || o === self) continue;
    if (!by.has(o)) by.set(o, []);
    by.get(o).push(...a, ...c, ...b);
  }
  return new Map([...by].map(([k, v]) => [k, new Float32Array(v)]));
}

/** Quanto a base do pino precisa entrar na peça (e o furo passar da face) para não sobrar vão numa divisa curva, com a folga. */
function jointBack(j, gap, q) {
  const R2 = specR(q) ** 2, d = j.dir;
  let far = 0;
  for (let i = 0; i < j.pts.length; i += 3) {
    const w = [j.pts[i] - q.p[0], j.pts[i + 1] - q.p[1], j.pts[i + 2] - q.p[2]], e = dot(w, d);
    if (Math.abs(e) > 8 || w[0] * w[0] + w[1] * w[1] + w[2] * w[2] - e * e > R2) continue;
    far = Math.max(far, Math.abs(e));
  }
  return far + gap + 0.4;
}

/** O que a conferência de cada pino usa numa divisa da prévia do Dividir cor (montado na primeira vez que ela abre). */
function jointCtx(k) {
  const plan = contourCache?.color?.plan, j = plan?.joints[k];
  if (!j) return null;
  if (j.ctx) return j.ctx;
  if (plan.grid) { // Ajustar à impressora: divisa plana entre dois blocos
    const whole = pairSolid(plan, j), surf = planeSurf(j.fr, j.offset), margin = 26;
    const local = localAround(whole, j.section, surf, margin);
    j.ctx = { whole, local, margin, cs: j.section, surf };
    contourCache.objs.push(...keepObjs([whole, local]));
    return j.ctx;
  }
  const fr = basis(j.dir), F = j.face;
  const flat = new Float32Array(F.length);
  const polys = [], lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < F.length; i += 3) {
    const p = [F[i], F[i + 1], F[i + 2]];
    flat[i] = dot(p, fr.u); flat[i + 1] = dot(p, fr.v); flat[i + 2] = dot(p, fr.n);
    for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], p[a]); hi[a] = Math.max(hi[a], p[a]); }
  }
  for (let i = 0; i < flat.length; i += 9) {
    const area = (flat[i + 3] - flat[i]) * (flat[i + 7] - flat[i + 1]) - (flat[i + 4] - flat[i + 1]) * (flat[i + 6] - flat[i]);
    if (area > 1e-9) polys.push([[flat[i], flat[i + 1]], [flat[i + 3], flat[i + 4]], [flat[i + 6], flat[i + 7]]]);
  }
  // Fecha as frestas entre triângulos e devolve a beirada que ficou de fora na escolha deles
  const cs = track(track(track(new M.CrossSection(polys, 'Positive')).offset(0.6, 'Miter')).offset(-0.4, 'Miter'));
  /** Ponto da face na vertical de `p`, o mais perto dele. */
  const snap = (p) => {
    const x = dot(p, fr.u), y = dot(p, fr.v), z = dot(p, fr.n);
    let best = null;
    for (let i = 0; i < flat.length; i += 9) {
      const ax = flat[i], ay = flat[i + 1], bx = flat[i + 3], by = flat[i + 4], cx = flat[i + 6], cy = flat[i + 7];
      const D = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (Math.abs(D) < 1e-9) continue;
      const s = ((x - ax) * (cy - ay) - (y - ay) * (cx - ax)) / D, t = ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / D;
      if (s < -1e-4 || t < -1e-4 || s + t > 1.0001) continue;
      const w = flat[i + 2] + s * (flat[i + 5] - flat[i + 2]) + t * (flat[i + 8] - flat[i + 2]);
      if (best === null || Math.abs(w - z) < Math.abs(best - z)) best = w;
    }
    return best === null ? [...p] : p.map((v, a) => v + fr.n[a] * (best - z));
  };
  // Material das duas peças em volta da divisa, com a folga entre elas preenchida: o modelo menos as outras peças
  const box = (m) => track(track(M.Manifold.cube([0, 1, 2].map((a) => hi[a] - lo[a] + 2 * m), false)).translate(lo.map((v) => v - m)));
  const others = plan.pieces.filter((_, i) => i !== j.up && i !== j.down).map((p) => p.solid);
  if (j.down >= 0 && !plan.body.isEmpty()) others.push(plan.body);
  const whole = cutNear(track(plan.model.intersect(box(64))), others);
  const margin = 26, local = track(whole.intersect(box(margin)));
  const part = (i) => (i < 0 ? plan.body : plan.pieces[i].solid);
  j.ctx = { whole, local, margin, cs, surf: { fr, snap }, sides: { up: part(j.up), down: part(j.down) }, back: (q) => jointBack(j, plan.gap, q) };
  contourCache.objs.push(...keepObjs([whole, local, cs]));
  return j.ctx;
}

/** Põe os pinos nas peças: `lists` = fichas por divisa (as editadas na prévia ou as automáticas). */
function pinPieces(plan, lists, progress) {
  const solids = plan.pieces.map((p) => p.solid), pins = [];
  const holes = [], adds = []; // do corpo: numa booleana só, no fim
  let count = 0;
  lists.forEach((list, k) => {
    const j = plan.joints[k], fr = basis(j.dir);
    for (const s of list) {
      const q = normPin(s), f = pinFrame(fr, q.angle), back = jointBack(j, plan.gap, q);
      const cut = (i, m) => { if (i < 0) holes.push(m); else solids[i] = track(solids[i].subtract(m)); };
      const add = (i, m) => { if (i < 0) adds.push(m); else solids[i] = track(solids[i].add(m)); };
      count++;
      if (q.kind === 'dowel') {
        const hole = track(M.Manifold.union([specHole(q, f, 'up', q.up), specHole(q, f, 'down', q.down)]));
        cut(j.up, hole);
        cut(j.down, hole);
        pins.push(halfConnector(q.shape, q.size / 2, q.up + q.down, { loose: true, style: q.style, len2: q.len2 }));
      } else {
        const [from, into, side] = q.male === 'up' ? [j.up, j.down, 'down'] : [j.down, j.up, 'up'];
        add(from, specBody(q, f, q.p, back));
        cut(into, specHole(q, f, side, q[side], q.tol, 2 * q.tol, back));
      }
    }
  });
  progress(0.9, 'Recortando o corpo');
  let body = cutNear(plan.body, holes);
  if (adds.length) body = track(M.Manifold.union([body, ...adds]));
  return {
    pieces: plan.pieces.map((p, i) => ({ ...p, solid: solids[i] })), body: dropCrumbs(body), baseFil: plan.baseFil,
    pins: pinParts(pins, plan.sceneBox), pinCount: count, absorbed: plan.absorbed, notes: plan.notes,
  };
}

/** Separa os pedaços soltos e joga fora farelos (menos de 0,2 mm³ ou película mais fina que 0,05 mm). */
function solidPieces(m) {
  if (m.isEmpty()) return [];
  const comps = m.decompose().map(track);
  return comps.filter((c) => { const v = c.volume(); return v > 0.2 && (2 * v) / c.surfaceArea() > 0.05; });
}
function dropCrumbs(m) {
  if (m.isEmpty()) return m;
  const comps = m.decompose().map(track);
  if (comps.length < 2) return m;
  const keep = comps.filter((c) => { const v = c.volume(); return v > 0.2 && (2 * v) / c.surfaceArea() > 0.05; });
  if (keep.length === comps.length || !keep.length) return m;
  return keep.length === 1 ? keep[0] : track(M.Manifold.union(keep));
}

/**
 * Pinos na divisa entre dois blocos, todos paralelos à direção de montagem. Procura do ponto mais fundo para fora e,
 * se o pino escolhido não couber, tenta mais finos (até 2,5 mm). Devolve as fichas (ver pins.js). `fits(centro, raio, meio comprimento)` confere em 3D se
 * o furo com a parede fica dentro do material das duas peças.
 */
function piecePins(f, conn, fits) {
  const shape = conn.shape || 'cyl', tol = conn.tolerance;
  const kind = conn.kind === 'snap' ? 'snap' : conn.mode === 'fixed' || conn.kind === 'plug' || shape === 'pyr' ? 'plug' : 'dowel';
  const skin = Math.min(conn.wall, 1);
  const out = { specs: [], bores: [] };
  const cands = f.pts.filter((q) => dot(q.n, f.dir) > 0.75).slice(0, 4000);
  if (!cands.length || cands[0].c < circumR(shape, 1.25 + tol) + skin) return out;
  for (const k of [1, 0.8, 0.6, 0.4]) {
    const dia = Math.max(2.5, conn.diameter * k), half = Math.max(3, (conn.length / 2) * k);
    const R = circumR(shape, dia / 2 + tol);
    const spots = [];
    let tries = 0;
    for (const q of cands) {
      if (q.c < R + skin || tries >= 4000 || spots.length >= (f.area > 250 ? 2 : 1)) break;
      if (spots.some((s) => Math.hypot(...[0, 1, 2].map((i) => s[i] - q.p[i])) < Math.max(dia * 2.5, Math.sqrt(f.area) * 0.4))) continue;
      tries++;
      if (!fits(q.p, R + skin, half + tol * 2 + skin)) continue;
      spots.push(q.p);
    }
    if (!spots.length) { if (dia <= 2.5) break; continue; }
    for (const p of spots) {
      out.specs.push(autoSpec(p, { pos: half, neg: half }, { ...conn, kind, shape, diameter: dia, length: 2 * half }));
      out.bores.push({ p, n: f.dir, r: R, half: half + tol * 2 });
    }
    break;
  }
  return out;
}

/** Resultado do método de produção no formato do colorsplit. */
function splitForPrint(part, opts, progress) {
  // A prévia dos encaixes já fez as peças: aqui só entram os pinos. Sem ela (o worker reiniciou), refaz as contas
  const ready0 = opts.plan && contourCache?.color?.id === opts.plan ? contourCache.color.plan : null;
  const plan = ready0 || planPieces(part, opts, progress, !!opts.pins);
  if (opts.pins && opts.pins.length !== plan.joints.length) throw new Error('A prévia da divisão se perdeu: volte e abra a prévia de novo.');
  const r = pinPieces(plan, opts.pins || plan.joints.map((j) => j.specs), progress);
  if (opts.pins) r.notes = { ...r.notes, noPin: 0 }; // tirar um pino foi escolha do usuário
  const list = [];
  let small = 0;
  const add = (man, fil, extra = {}) => {
    for (const c of solidPieces(man)) {
      const b = c.boundingBox();
      const s = [0, 1, 2].map((k) => b.max[k] - b.min[k]).sort((x, y) => x - y);
      if (s[1] < 2.5 || s[0] < 0.6) small++;
      list.push({ ...fromManifold(c), filament: fil, paint: null, ...extra });
    }
  };
  if (opts.region) {
    if (!r.pieces.length) throw new Error('A região escolhida não forma uma peça (pintura fora da superfície?).');
    const drop = new Uint8Array(part.paint.fil.length);
    for (const i of opts.region) drop[i] = 1;
    const keep = [];
    for (let i = 0; i < drop.length; i++) if (!drop[i]) keep.push(i);
    const paint = { tris: new Float32Array(keep.length * 9), fil: new Uint8Array(keep.length) };
    keep.forEach((i, k) => { paint.tris.set(part.paint.tris.subarray(i * 9, i * 9 + 9), k * 9); paint.fil[k] = part.paint.fil[i]; });
    const parts = [{ ...fromManifold(r.body), paint, suffix: 'resto' }];
    add(r.pieces[0].solid, r.pieces[0].fil, { suffix: `região cor ${r.pieces[0].fil}` });
    parts.push(...list, ...r.pins);
    if (ready0) dropContourCache();
    return { parts, ignored: [], pins: r.pinCount, notFlat: r.notes.noPin, small, tight: r.notes.tight };
  }
  add(r.body, r.baseFil);
  for (const p of r.pieces) add(p.solid, p.fil);
  const total = new Map(), seen = new Map();
  for (const x of list) total.set(x.filament, (total.get(x.filament) || 0) + 1);
  for (const x of list) {
    const k = (seen.get(x.filament) || 0) + 1;
    seen.set(x.filament, k);
    x.suffix = `${opts.blocks ? 'parte' : 'cor'} ${x.filament}${total.get(x.filament) > 1 ? `-${k}` : ''}`;
  }
  if (ready0) dropContourCache();
  return { parts: [...list, ...r.pins], ignored: new Array(r.absorbed).fill({}), pins: r.pinCount, notFlat: r.notes.noPin, small, tight: r.notes.tight };
}
