// Worker de geometria: todas as operações pesadas (cortes, booleanas, divisão
// por cor) rodam aqui, fora da tela, usando a biblioteca manifold-3d (WASM).
// Observação: import maps não valem dentro de workers, por isso as URLs completas.
import Module from 'https://cdn.jsdelivr.net/npm/manifold-3d@4.0.0/manifold.js';
import { filterPaint, concatPaint, paintAreas, weld, toFlat, bbox } from './mesh.js';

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

function toManifold(mesh) {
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
    const repaired = weld(toFlat(mesh), 1e-3);
    try {
      return attempt(repaired);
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
 */
function connectorPoints(man, fr, offset, conn) {
  const local = track(man.transform(toFrameMatrix(fr)));
  const section = track(local.slice(offset));
  const r = conn.diameter / 2 + conn.tolerance;
  const inset = track(section.offset(-(r + conn.wall), 'Round'));
  if (inset.isEmpty()) return [];
  const pts = [];
  for (const island of inset.decompose()) {
    track(island);
    const polys = island.toPolygons();
    const bb = island.bounds();
    const area = island.area();
    const w = bb.max[0] - bb.min[0];
    const h = bb.max[1] - bb.min[1];
    const step = Math.max(Math.min(w, h) / 12, 0.5);
    const cands = [];
    for (let x = bb.min[0]; x <= bb.max[0]; x += step) {
      for (let y = bb.min[1]; y <= bb.max[1]; y += step) {
        if (pointInPolys(x, y, polys)) cands.push([x, y]);
      }
    }
    if (!cands.length) {
      if (polys[0]?.length) cands.push(polys[0][0]);
      else continue;
    }
    const cx = (bb.min[0] + bb.max[0]) / 2;
    const cy = (bb.min[1] + bb.max[1]) / 2;
    const bigEnough = area > Math.pow(conn.diameter * 6, 2) && Math.max(w, h) > conn.diameter * 8;
    let chosen;
    if (bigEnough && cands.length > 1) {
      // Dois pinos o mais longe possível um do outro (evita giro da peça)
      let best = -1;
      const sample = cands.length > 400 ? cands.filter((_, i) => i % Math.ceil(cands.length / 400) === 0) : cands;
      for (let i = 0; i < sample.length; i++) {
        for (let j = i + 1; j < sample.length; j++) {
          const d = (sample[i][0] - sample[j][0]) ** 2 + (sample[i][1] - sample[j][1]) ** 2;
          if (d > best) { best = d; chosen = [sample[i], sample[j]]; }
        }
      }
      // Puxa os dois um pouco para dentro (25%) para não ficarem colados na parede
      const mx = (chosen[0][0] + chosen[1][0]) / 2, my = (chosen[0][1] + chosen[1][1]) / 2;
      chosen = chosen.map(([x, y]) => {
        const nx = x + (mx - x) * 0.25, ny = y + (my - y) * 0.25;
        return pointInPolys(nx, ny, polys) ? [nx, ny] : [x, y];
      });
    } else {
      cands.sort((a, b) => ((a[0] - cx) ** 2 + (a[1] - cy) ** 2) - ((b[0] - cx) ** 2 + (b[1] - cy) ** 2));
      chosen = [cands[0]];
    }
    for (const [x, y] of chosen) {
      pts.push([
        fr.u[0] * x + fr.v[0] * y + fr.n[0] * offset,
        fr.u[1] * x + fr.v[1] * y + fr.n[1] * offset,
        fr.u[2] * x + fr.v[2] * y + fr.n[2] * offset,
      ]);
    }
  }
  return pts;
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
  if (conn?.enabled && !pos.isEmpty() && !neg.isEmpty()) {
    const fr = basis(n);
    const pts = connectorPoints(man, fr, offset, conn);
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
  return { pos, neg, pins };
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
    const man = toManifold(mesh);
    return { mesh: fromManifold(man), volume: man.volume(), tris: man.numTri() };
  },

  cut({ part, normal, offset, conn }) {
    const man = toManifold(part);
    const n = norm(normal);
    const { pos, neg, pins } = splitPlane(man, n, offset, conn);
    const out = [];
    if (!pos.isEmpty()) out.push({ ...fromManifold(pos), paint: filterPaint(part.paint, sideFilter(n, offset, true)), suffix: 'A' });
    if (!neg.isEmpty()) out.push({ ...fromManifold(neg), paint: filterPaint(part.paint, sideFilter(n, offset, false)), suffix: 'B' });
    out.push(...pinParts(pins, man.boundingBox()));
    if (out.filter((o) => !o.pin).length < 2) throw new Error('O plano de corte não atravessa a peça.');
    return out;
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
    return { parts, counts: n };
  },

  colorsplit({ part, depth }, progress) {
    const paint = part.paint;
    if (!paint) throw new Error('Esta peça não tem cores para dividir.');
    const areas = paintAreas(paint);
    if (areas.size < 2) throw new Error('A peça tem uma cor só.');
    const model = toManifold(part);
    // O filamento com maior área vira o "corpo"; os outros viram cascas com a profundidade escolhida.
    const order = [...areas.entries()].sort((a, b) => b[1] - a[1]).map(([f]) => f);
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
      if (!solid.isEmpty()) results.push({ ...fromManifold(solid), filament: f, paint: null, suffix: `cor ${f}` });
    }
    const body = claimed ? track(model.subtract(claimed)) : model;
    if (!body.isEmpty()) results.unshift({ ...fromManifold(body), filament: base, paint: null, suffix: `cor ${base}` });
    return results;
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
    const repaired = weld(toFlat(part), 0.01);
    const man = toManifold(repaired);
    return { ...fromManifold(man), paint: part.paint };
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
