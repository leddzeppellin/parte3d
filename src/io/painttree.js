// Converte a "pele" de pintura do app (paint.tris, solta da malha) em strings `paint_color`
// por triângulo da malha, no formato TriangleSelector (ver docs/FORMATO-3MF.md).
//
// Para cada triângulo da malha: acha os triângulos pintados que se sobrepõem a ele (mesmo plano,
// projeções com área em comum). Se todos têm a mesma cor, é uma folha; senão divide em 4 (3 lados,
// pontos médios) e repete. A pintura feita no app e a lida dos slicers usam essa mesma divisão,
// então o resultado é exato; nos outros casos (malha refeita por corte ou divisão) a divisão para
// quando o pedaço fica menor que os triângulos pintados, e a folha leva a cor do centro.
import { encodePaint, splitChildren } from './paint.js';

const MAX_DEPTH = 10;

/**
 * Devolve um array (um item por triângulo da malha) com a string de pintura, ou '' quando o
 * triângulo inteiro é do filamento `baseFil` (estado 0). Estados ≠ 0 são o número do filamento.
 */
export function paintStrings(positions, indices, paint, baseFil) {
  const nTri = indices.length / 3;
  const out = new Array(nTri).fill('');
  if (!paint || !paint.fil.length) return out;
  const grid = buildGrid(paint.tris);
  const P = paint.tris;
  const vert = (i) => [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]];
  for (let t = 0; t < nTri; t++) {
    const tri = [vert(indices[t * 3]), vert(indices[t * 3 + 1]), vert(indices[t * 3 + 2])];
    const n = normalOf(tri);
    if (!n) continue;
    const size = maxEdge(tri);
    const eps = 1e-3 + size * 1e-5;
    // Eixos de projeção: descarta o eixo dominante da normal
    const ax = Math.abs(n[0]) > Math.abs(n[1]) ? (Math.abs(n[0]) > Math.abs(n[2]) ? 0 : 2) : (Math.abs(n[1]) > Math.abs(n[2]) ? 1 : 2);
    const u = (ax + 1) % 3, v = (ax + 2) % 3;
    const d = n[0] * tri[0][0] + n[1] * tri[0][1] + n[2] * tri[0][2];
    // Candidatos: no mesmo plano e com a mesma orientação
    // Atalho: se nenhum triângulo pintado por perto tem outra cor, o triângulo é do corpo
    const near = grid.query(tri, eps);
    let other = false;
    for (let q = 0; q < near.length && !other; q++) if (paint.fil[near[q]] !== baseFil) other = true;
    if (!other) continue;
    const cands = [];
    for (const k of near) {
      const o = k * 9;
      let ok = true;
      for (let j = 0; j < 3 && ok; j++) {
        const dist = n[0] * P[o + j * 3] + n[1] * P[o + j * 3 + 1] + n[2] * P[o + j * 3 + 2] - d;
        if (Math.abs(dist) > eps) ok = false;
      }
      if (!ok) continue;
      const pt = [[P[o], P[o + 1], P[o + 2]], [P[o + 3], P[o + 4], P[o + 5]], [P[o + 6], P[o + 7], P[o + 8]]];
      const pn = normalOf(pt);
      if (!pn || pn[0] * n[0] + pn[1] * n[1] + pn[2] * n[2] < 0.5) continue;
      cands.push({ s: stateOf(paint.fil[k], baseFil), p2: pt.map((p) => [p[u], p[v]]), e: minEdge(pt) });
    }
    if (!cands.length) continue;
    const tree = node(tri, cands, 0, u, v);
    if (tree.children || tree.state !== 0) out[t] = encodePaint(tree);
  }
  return out;
}

const stateOf = (fil, base) => (fil === base ? 0 : fil);

function node(tri, cands, depth, u, v) {
  const t2 = tri.map((p) => [p[u], p[v]]);
  const eps = maxEdge(tri) * 1e-6;
  const hit = cands.filter((c) => overlap2(t2, c.p2, eps));
  if (!hit.length) return { state: 0 };
  const s0 = hit[0].s;
  if (hit.every((c) => c.s === s0)) return { state: s0 };
  const smallest = Math.min(...hit.map((c) => c.e));
  if (depth >= MAX_DEPTH || maxEdge(tri) < smallest * 0.6) {
    // Folha pela cor do centro (ou da maior parte dos candidatos)
    const c = [(t2[0][0] + t2[1][0] + t2[2][0]) / 3, (t2[0][1] + t2[1][1] + t2[2][1]) / 3];
    const inside = hit.find((h) => contains2(h.p2, c));
    return { state: inside ? inside.s : s0 };
  }
  return { sides: 3, special: 0, children: splitChildren(tri, 3, 0).map((ch) => node(ch, hit, depth + 1, u, v)) };
}

// --- Geometria --------------------------------------------------------------------

function normalOf(t) {
  const a = [t[1][0] - t[0][0], t[1][1] - t[0][1], t[1][2] - t[0][2]];
  const b = [t[2][0] - t[0][0], t[2][1] - t[0][1], t[2][2] - t[0][2]];
  const c = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const l = Math.hypot(c[0], c[1], c[2]);
  return l > 1e-12 ? [c[0] / l, c[1] / l, c[2] / l] : null;
}
const edge = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
const maxEdge = (t) => Math.max(edge(t[0], t[1]), edge(t[1], t[2]), edge(t[2], t[0]));
const minEdge = (t) => Math.min(edge(t[0], t[1]), edge(t[1], t[2]), edge(t[2], t[0]));

/** Dois triângulos 2D têm área em comum (encostar na borda não conta). Eixos separadores. */
function overlap2(a, b, eps) {
  for (const t of [a, b]) {
    for (let i = 0; i < 3; i++) {
      const p = t[i], q = t[(i + 1) % 3];
      const nx = q[1] - p[1], ny = p[0] - q[0];
      const l = Math.hypot(nx, ny);
      if (l < 1e-15) continue;
      let amin = Infinity, amax = -Infinity, bmin = Infinity, bmax = -Infinity;
      for (const r of a) { const x = (r[0] * nx + r[1] * ny) / l; amin = Math.min(amin, x); amax = Math.max(amax, x); }
      for (const r of b) { const x = (r[0] * nx + r[1] * ny) / l; bmin = Math.min(bmin, x); bmax = Math.max(bmax, x); }
      if (amax <= bmin + eps || bmax <= amin + eps) return false;
    }
  }
  return true;
}

function contains2(t, c) {
  const s = (p, q) => (q[0] - p[0]) * (c[1] - p[1]) - (q[1] - p[1]) * (c[0] - p[0]);
  const d1 = s(t[0], t[1]), d2 = s(t[1], t[2]), d3 = s(t[2], t[0]);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
}

/** Grade uniforme com os triângulos pintados (por caixa envolvente). */
function buildGrid(tris) {
  const n = tris.length / 9;
  let min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity], sum = 0;
  for (let k = 0; k < n; k++) {
    let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let j = 0; j < 3; j++) for (let a = 0; a < 3; a++) {
      const x = tris[k * 9 + j * 3 + a];
      lo[a] = Math.min(lo[a], x); hi[a] = Math.max(hi[a], x);
    }
    for (let a = 0; a < 3; a++) { min[a] = Math.min(min[a], lo[a]); max[a] = Math.max(max[a], hi[a]); }
    sum += Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  }
  const diag = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) || 1;
  const cell = Math.max((sum / Math.max(n, 1)) * 2, diag / 256, 1e-3);
  const key = (i, j, k) => (i * 73856093) ^ (j * 19349663) ^ (k * 83492791);
  const cells = new Map();
  const idx = (x, a) => Math.floor((x - min[a]) / cell);
  for (let k = 0; k < n; k++) {
    let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let j = 0; j < 3; j++) for (let a = 0; a < 3; a++) {
      const x = tris[k * 9 + j * 3 + a];
      lo[a] = Math.min(lo[a], x); hi[a] = Math.max(hi[a], x);
    }
    for (let i = idx(lo[0], 0); i <= idx(hi[0], 0); i++)
      for (let j = idx(lo[1], 1); j <= idx(hi[1], 1); j++)
        for (let m = idx(lo[2], 2); m <= idx(hi[2], 2); m++) {
          const h = key(i, j, m);
          let list = cells.get(h);
          if (!list) cells.set(h, (list = []));
          list.push(k);
        }
  }
  // Sem repetição: marca cada triângulo com o número da consulta
  const stamp = new Int32Array(n).fill(-1);
  let qn = 0;
  const found = [];
  return {
    query(tri, eps) {
      const lo = [0, 1, 2].map((a) => Math.min(tri[0][a], tri[1][a], tri[2][a]) - eps);
      const hi = [0, 1, 2].map((a) => Math.max(tri[0][a], tri[1][a], tri[2][a]) + eps);
      qn++;
      found.length = 0;
      for (let i = idx(lo[0], 0); i <= idx(hi[0], 0); i++)
        for (let j = idx(lo[1], 1); j <= idx(hi[1], 1); j++)
          for (let m = idx(lo[2], 2); m <= idx(hi[2], 2); m++) {
            const list = cells.get(key(i, j, m));
            if (list) for (const k of list) if (stamp[k] !== qn) { stamp[k] = qn; found.push(k); }
          }
      return found;
    },
  };
}
