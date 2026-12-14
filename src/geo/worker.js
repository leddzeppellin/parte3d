// Worker de geometria: todas as operações pesadas (cortes, booleanas, divisão
// por cor) rodam aqui, fora da tela, usando a biblioteca manifold-3d (WASM).
// Observação: import maps não valem dentro de workers, por isso as URLs completas.
import Module from 'https://cdn.jsdelivr.net/npm/manifold-3d@4.0.0/manifold.js';
import { filterPaint, concatPaint, paintAreas, weld, toFlat, bbox, repairTopology } from './mesh.js';

let M = null; // { Manifold, Mesh, CrossSection }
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
    // Terceira: conserta arestas defeituosas e fecha buracos.
    const fixed = repairTopology(welded);
    try {
      const man = attempt(fixed.mesh);
      info.repair = { welded: true, removed: fixed.removed, filled: fixed.filled };
      return man;
    } catch {
      throw err;
    }
  }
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
function connectorPoints(man, fr, offset, conn) {
  const r = conn.diameter / 2 + conn.tolerance;
  const skin = Math.min(conn.wall, 1);
  const testR = r + skin;
  const testLen = conn.length + conn.tolerance * 4 + skin * 2;
  const to3D = ([x, y]) => [
    fr.u[0] * x + fr.v[0] * y + fr.n[0] * offset,
    fr.u[1] * x + fr.v[1] * y + fr.n[1] * offset,
    fr.u[2] * x + fr.v[2] * y + fr.n[2] * offset,
  ];
  const embedded = (p) => {
    const test = cylinderAlong(fr, p, testR, testLen);
    const inside = track(test.intersect(man));
    return inside.volume() >= test.volume() * 0.985;
  };
  const pts = [];
  const all2d = [];
  for (const island of sectionIslands(man, fr, offset, r + conn.wall)) {
    const { cands, cx, cy, w, h, bigEnough } = island;
    cands.sort((a, b) => ((a[0] - cx) ** 2 + (a[1] - cy) ** 2) - ((b[0] - cx) ** 2 + (b[1] - cy) ** 2));
    const want = bigEnough ? 2 : 1;
    const minSep = bigEnough ? Math.max(Math.max(w, h) * 0.45, conn.diameter * 3) : 0;
    const accepted = [];
    let attempts = 0;
    // Distância mínima entre quaisquer dois pinos (de qualquer ilha): furos não podem se encostar
    const globalSep = 2 * testR + conn.wall;
    for (const c of cands) {
      if (attempts >= 30 || accepted.length >= want || all2d.length >= 12) break;
      if (accepted.some((a) => Math.hypot(a[0] - c[0], a[1] - c[1]) < minSep)) continue;
      if (all2d.some((a) => Math.hypot(a[0] - c[0], a[1] - c[1]) < globalSep)) continue;
      attempts++;
      if (embedded(to3D(c))) { accepted.push(c); all2d.push(c); }
    }
    pts.push(...accepted.map(to3D));
  }
  return pts;
}

/** Ilhas da seção de corte já recuadas, com pontos candidatos para pinos. */
function sectionIslands(man, fr, offset, inset) {
  const local = track(man.transform(toFrameMatrix(fr)));
  const section = track(local.slice(offset));
  const shrunk = track(section.offset(-inset, 'Round'));
  if (shrunk.isEmpty()) return [];
  const out = [];
  for (const island of shrunk.decompose()) {
    track(island);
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
      cands, w, h,
      cx: (bb.min[0] + bb.max[0]) / 2,
      cy: (bb.min[1] + bb.max[1]) / 2,
      bigEnough: area > 900 && Math.max(w, h) > 40,
    });
  }
  return out;
}

/**
 * Corta `man` no plano n·x = offset. Devolve { pos, neg, pins } em que pos fica
 * do lado para onde a normal aponta.
 */
function splitPlane(man, normal, offset, conn) {
  const n = norm(normal);
  let [pos, neg] = man.splitByPlane(n, offset);
  track(pos); track(neg);
  const pins = [];
  let placed = 0;
  if (conn?.enabled && !pos.isEmpty() && !neg.isEmpty()) {
    const fr = basis(n);
    const pts = connectorPoints(man, fr, offset, conn);
    placed = pts.length;
    const r = conn.diameter / 2;
    const tol = conn.tolerance;
    for (const p of pts) {
      if (conn.mode === 'fixed') {
        // Pino preso no lado positivo, entrando no negativo
        const half = conn.length / 2;
        const pin = cylinderAlong(fr, [p[0] - n[0] * (half / 2 - 0.2), p[1] - n[1] * (half / 2 - 0.2), p[2] - n[2] * (half / 2 - 0.2)], r, half + 0.4);
        pos = track(pos.add(pin));
        const depth = half + tol * 2;
        const hole = cylinderAlong(fr, [p[0] - n[0] * (depth / 2 - 0.1), p[1] - n[1] * (depth / 2 - 0.1), p[2] - n[2] * (depth / 2 - 0.1)], r + tol, depth + 0.2);
        neg = track(neg.subtract(hole));
      } else {
        const hole = cylinderAlong(fr, p, r + tol, conn.length + tol * 4);
        pos = track(pos.subtract(hole));
        neg = track(neg.subtract(hole));
        pins.push(track(M.Manifold.cylinder(conn.length, r, r, 32, false)));
      }
    }
  }
  return { pos, neg, pins, placed };
}

/** Enfileira os pinos soltos na frente do modelo (em vez de ficarem dentro dele). */
function pinParts(pins, box) {
  return pins.map((p, i) => {
    const moved = track(p.translate([box.min[0] + 6 + i * 12, box.min[1] - 12, 0]));
    return { ...fromManifold(moved), paint: null, pin: true, suffix: `pino ${i + 1}` };
  });
}

const sideFilter =(n, offset, positive) => (x, y, z) => (dot([x, y, z], n) >= offset) === positive;

// --- Operações ------------------------------------------------------------------

const OPS = {
  validate({ mesh }) {
    const info = {};
    const man = toManifold(mesh, info);
    return { mesh: fromManifold(man), volume: man.volume(), tris: man.numTri(), repair: info.repair || null };
  },

  cut({ part, normal, offset, conn }) {
    const man = toManifold(part);
    const n = norm(normal);
    const { pos, neg, pins, placed } = splitPlane(man, n, offset, conn);
    const out = [];
    if (!pos.isEmpty()) out.push({ ...fromManifold(pos), paint: filterPaint(part.paint, sideFilter(n, offset, true)), suffix: 'A' });
    if (!neg.isEmpty()) out.push({ ...fromManifold(neg), paint: filterPaint(part.paint, sideFilter(n, offset, false)), suffix: 'B' });
    out.push(...pinParts(pins, man.boundingBox()));
    if (out.filter((o) => !o.pin).length < 2) throw new Error('O plano de corte não atravessa a peça.');
    return { parts: out, pins: placed };
  },

  fit({ part, bed, margin, allowRotate, conn }, progress) {
    const man = toManifold(part);
    const b = man.boundingBox();
    const size = [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
    const usable = bed.map((v) => Math.max(v - margin * 2, 1));
    const count = (u) => size.map((s, i) => Math.max(1, Math.ceil((s - 1e-6) / u[i])));
    let n = count(usable);
    if (allowRotate) {
      const nr = count([usable[1], usable[0], usable[2]]);
      if (nr[0] * nr[1] * nr[2] < n[0] * n[1] * n[2]) n = nr;
    }
    if (n[0] * n[1] * n[2] === 1) return { parts: [], counts: n };
    let pieces = [{ man, paint: part.paint }];
    const pins = [];
    let placed = 0, cutsWithoutPins = 0;
    const totalCuts = (n[0] - 1) + (n[1] - 1) + (n[2] - 1);
    let done = 0;
    for (let axis = 0; axis < 3; axis++) {
      for (let k = 1; k < n[axis]; k++) {
        const at = b.min[axis] + (size[axis] * k) / n[axis];
        const normal = [0, 0, 0];
        normal[axis] = 1;
        const next = [];
        for (const pc of pieces) {
          const pb = pc.man.boundingBox();
          if (pb.min[axis] < at - 1e-4 && pb.max[axis] > at + 1e-4) {
            const r = splitPlane(pc.man, normal, at, conn);
            if (!r.pos.isEmpty()) next.push({ man: r.pos, paint: filterPaint(pc.paint, sideFilter(normal, at, true)) });
            if (!r.neg.isEmpty()) next.push({ man: r.neg, paint: filterPaint(pc.paint, sideFilter(normal, at, false)) });
            pins.push(...r.pins);
            placed += r.placed;
            if (conn?.enabled && !r.placed) cutsWithoutPins++;
          } else next.push(pc);
        }
        pieces = next;
        progress(++done / totalCuts, `Corte ${done} de ${totalCuts}`);
      }
    }
    // Ordena as peças por posição (Z, Y, X) para numerar de forma previsível
    const withPos = pieces.map((pc) => ({ pc, c: pc.man.boundingBox().min }));
    withPos.sort((a, c) => (a.c[2] - c.c[2]) || (a.c[1] - c.c[1]) || (a.c[0] - c.c[0]));
    const parts = withPos.map(({ pc }, i) => ({ ...fromManifold(pc.man), paint: pc.paint, suffix: String(i + 1) }));
    parts.push(...pinParts(pins, b));
    return { parts, counts: n, pins: placed, cutsWithoutPins };
  },

  colorsplit({ part, depth, minColorArea }, progress) {
    const paint = part.paint;
    if (!paint) throw new Error('Esta peça não tem cores para dividir.');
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
    const others = order.slice(1);
    const eps = 0.05;
    const t = paint.tris;
    let claimed = null;
    const results = [];
    let step = 0;
    for (const f of others) {
      const hulls = [];
      for (let i = 0; i < paint.fil.length; i++) {
        if (paint.fil[i] !== f) continue;
        const o = i * 9;
        const a = [t[o], t[o + 1], t[o + 2]];
        const bb = [t[o + 3], t[o + 4], t[o + 5]];
        const c = [t[o + 6], t[o + 7], t[o + 8]];
        const cr = cross([bb[0] - a[0], bb[1] - a[1], bb[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
        if (Math.hypot(...cr) < 1e-9) continue;
        const n = norm(cr);
        const out = (p) => [p[0] + n[0] * eps, p[1] + n[1] * eps, p[2] + n[2] * eps];
        const inn = (p) => [p[0] - n[0] * depth, p[1] - n[1] * depth, p[2] - n[2] * depth];
        const h = M.Manifold.hull([out(a), out(bb), out(c), inn(a), inn(bb), inn(c)]);
        track(h);
        if (!h.isEmpty()) hulls.push(h);
      }
      step++;
      progress(step / (others.length + 1), `Cor ${step} de ${others.length + 1}`);
      if (!hulls.length) continue;
      const region = batchUnion(hulls);
      let solid = track(model.intersect(region));
      if (claimed) solid = track(solid.subtract(claimed));
      claimed = claimed ? track(M.Manifold.union(claimed, region)) : region;
      // (as cores ignoradas não entram aqui: ficam no corpo)
      if (!solid.isEmpty()) results.push({ ...fromManifold(solid), filament: f, paint: null, suffix: `cor ${f}` });
    }
    const body = claimed ? track(model.subtract(claimed)) : model;
    if (!body.isEmpty()) results.unshift({ ...fromManifold(body), filament: base, paint: null, suffix: `cor ${base}` });
    return { parts: results, ignored };
  },

  union({ parts }) {
    const mans = parts.map((p) => toManifold(p));
    const u = track(M.Manifold.union(mans));
    return { ...fromManifold(u), paint: concatPaint(parts.map((p) => p.paint)) };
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

  repair({ part }) {
    const welded = weld(toFlat(part), 0.01);
    const fixed = repairTopology(welded);
    const man = toManifold(fixed.mesh);
    return { ...fromManifold(man), paint: part.paint, removed: fixed.removed, filled: fixed.filled };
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
