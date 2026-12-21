// Proposta de partes por vinco (sulcos), para dividir um modelo de uma cor só.
// Sem dependências: roda no worker e nos testes.
//
// 1. Cada aresta da malha ganha uma "curvatura de vale" (ângulo entre as faces / distância entre os
//    centros, só quando a dobra é para dentro). Sulco = vale forte; superfície lisa ou quina para fora = 0.
// 2. Bacias: as faces são inundadas do mais liso para o mais fundo (divisor de águas). As bordas das
//    bacias caem nos fundos dos sulcos. Bacias pequenas são absorvidas pela vizinha com a borda mais
//    rasa, até sobrar um número que dá para calcular (≤ MAX_NODES).
// 3. Bisseção espectral no grafo das bacias: o peso de cada borda é o comprimento dela, mas quase zero
//    onde a borda é sulco. O 2º autovetor (Laplaciano com a área das bacias) separa a parte em duas pelo
//    corte mais "natural", inclusive quando o sulco some num trecho (o corte fecha pelo caminho mais curto).
//    Custo do corte = peso do corte / comprimento do corte: 0 = todo no sulco; 1 = corte no liso.
//
// A página guarda só bacia → parte; juntar é unir listas; subdividir é bissectar uma parte.

const MAX_NODES = 1600;
const ANGLE = (25 * Math.PI) / 180; // dobra para dentro que já conta como sulco

/** Prepara a malha (uma vez por peça). Devolve o que as outras funções usam. */
export function buildSegmenter(P, I) {
  const nF = I.length / 3;
  const N = new Float64Array(nF * 3), C = new Float64Array(nF * 3), A = new Float64Array(nF);
  for (let f = 0; f < nF; f++) {
    const a = I[f * 3] * 3, b = I[f * 3 + 1] * 3, c = I[f * 3 + 2] * 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    A[f] = l / 2;
    if (l > 0) { nx /= l; ny /= l; nz /= l; }
    N[f * 3] = nx; N[f * 3 + 1] = ny; N[f * 3 + 2] = nz;
    C[f * 3] = (P[a] + P[b] + P[c]) / 3; C[f * 3 + 1] = (P[a + 1] + P[b + 1] + P[c + 1]) / 3; C[f * 3 + 2] = (P[a + 2] + P[b + 2] + P[c + 2]) / 3;
  }
  // Arestas internas (pares de faces). Aresta com 3+ faces: liga só as duas primeiras.
  const nV = P.length / 3;
  const first = new Map();
  const ef = [], eg = [], eL = [], eK = [], eA = [];
  for (let f = 0; f < nF; f++) {
    for (let k = 0; k < 3; k++) {
      const p = I[f * 3 + k], q = I[f * 3 + (k + 1) % 3];
      const key = p < q ? p * nV + q : q * nV + p;
      const g = first.get(key);
      if (g === undefined) { first.set(key, f); continue; }
      if (g < 0) continue;
      first.set(key, -1);
      const len = Math.hypot(P[p * 3] - P[q * 3], P[p * 3 + 1] - P[q * 3 + 1], P[p * 3 + 2] - P[q * 3 + 2]);
      const dx = C[f * 3] - C[g * 3], dy = C[f * 3 + 1] - C[g * 3 + 1], dz = C[f * 3 + 2] - C[g * 3 + 2];
      const d = Math.hypot(dx, dy, dz) || 1e-9;
      const cos = Math.max(-1, Math.min(1, N[f * 3] * N[g * 3] + N[f * 3 + 1] * N[g * 3 + 1] + N[f * 3 + 2] * N[g * 3 + 2]));
      // Vale: o centro de cada face fica acima do plano da outra
      const s = dx * (N[g * 3] - N[f * 3]) + dy * (N[g * 3 + 1] - N[f * 3 + 1]) + dz * (N[g * 3 + 2] - N[f * 3 + 2]);
      ef.push(g); eg.push(f); eL.push(len);
      const ang = Math.acos(cos);
      eK.push(s > 0 ? ang / d : 0);
      eA.push(s > 0 ? ang : 0);
    }
  }
  const nE = ef.length;
  // Faces vizinhas (lista compacta)
  const deg = new Int32Array(nF + 1);
  for (let e = 0; e < nE; e++) { deg[ef[e] + 1]++; deg[eg[e] + 1]++; }
  for (let f = 0; f < nF; f++) deg[f + 1] += deg[f];
  const adjE = new Int32Array(deg[nF]);
  const fill = deg.slice(0, nF);
  for (let e = 0; e < nE; e++) { adjE[fill[ef[e]]++] = e; adjE[fill[eg[e]]++] = e; }
  const other = (e, f) => (ef[e] === f ? eg[e] : ef[e]);

  // Escala dos sulcos: curvatura típica das arestas de vale (mediana ponderada pelo comprimento)
  const vals = [];
  // (só dobras de mais de 1°: as quase planas, com sinal de vale por arredondamento, puxariam a escala para zero)
  for (let e = 0; e < nE; e++) if (eA[e] > 0.0175) vals.push([eK[e], eL[e]]);
  vals.sort((x, y) => x[0] - y[0]);
  let tot = 0; for (const v of vals) tot += v[1];
  let acc = 0, median = 0, p90 = 0;
  for (const v of vals) { acc += v[1]; if (!median && acc >= tot * 0.5) median = v[0]; if (!p90 && acc >= tot * 0.9) { p90 = v[0]; break; } }
  const sigma = Math.max(p90, 1e-6);

  // Peso da borda: some no sulco. Curvatura alta (vale fundo para o tamanho dos triângulos) ou dobra
  // fechada para dentro (ângulo grande, mesmo em malha grossa, onde a curvatura engana)
  const weightOf = (e) => eL[e] * Math.exp(-eK[e] / sigma - (eA[e] / ANGLE) ** 2);
  // Campo de vale por face (0 = liso, 1 = sulco), suavizado 2 vezes
  let field = new Float64Array(nF);
  const wsum = new Float64Array(nF);
  for (let e = 0; e < nE; e++) {
    const k = eL[e] - weightOf(e);
    field[ef[e]] += k; field[eg[e]] += k; wsum[ef[e]] += eL[e]; wsum[eg[e]] += eL[e];
  }
  for (let f = 0; f < nF; f++) field[f] = wsum[f] ? field[f] / wsum[f] : 0;
  for (let it = 0; it < 2; it++) {
    const nx = new Float64Array(nF);
    for (let f = 0; f < nF; f++) {
      let s = field[f] * 2, w = 2;
      for (let j = deg[f]; j < deg[f + 1]; j++) { s += field[other(adjE[j], f)]; w++; }
      nx[f] = s / w;
    }
    field = nx;
  }

  // Divisor de águas: do mais liso para o mais fundo; cada face fica com a bacia da vizinha mais funda já inundada
  const order = Array.from({ length: nF }, (_, i) => i).sort((a, b) => field[a] - field[b]);
  const basin = new Int32Array(nF).fill(-1);
  let nB = 0;
  // Nunca atravessa um sulco: vizinha do outro lado de uma aresta de vale não conta (a face abre bacia nova,
  // que a fusão junta depois com o lado certo)
  for (const f of order) {
    let best = -1, bv = Infinity;
    for (let j = deg[f]; j < deg[f + 1]; j++) {
      const e = adjE[j], g = other(e, f);
      if (basin[g] < 0) continue;
      const v = 1 - weightOf(e) / eL[e];
      if (v > 0.5) continue;
      const c = Math.max(field[g], v);
      if (c < bv) { bv = c; best = basin[g]; }
    }
    basin[f] = best >= 0 ? best : nB++;
  }
  // Bacias que não tocam nenhuma já inundada no mesmo nível (platô) também ficam; a fusão resolve

  // Grafo de bacias: área e, por par, comprimento (L), curvatura·comprimento (K) e peso (W)
  const area = new Float64Array(nB);
  for (let f = 0; f < nF; f++) area[basin[f]] += A[f];
  const nb = Array.from({ length: nB }, () => new Map());
  for (let e = 0; e < nE; e++) {
    const a = basin[ef[e]], b = basin[eg[e]];
    if (a === b) continue;
    addLink(nb, a, b, eL[e], eK[e] * eL[e], weightOf(e));
  }
  const totalArea = area.reduce((s, v) => s + v, 0);
  const parent = Int32Array.from({ length: nB }, (_, i) => i);
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  // Fusão: a menor bacia vai para a vizinha de borda mais rasa, até todas terem área mínima e caberem no limite
  const minArea = totalArea / 4000;
  let alive = nB;
  const heap = new MinHeap();
  for (let b = 0; b < nB; b++) heap.push(area[b], b);
  while (heap.size) {
    const [ar, b] = heap.pop();
    if (find(b) !== b || ar !== area[b]) continue;
    if (ar >= minArea && alive <= MAX_NODES) break;
    let best = -1, bc = Infinity;
    for (const [o, l] of nb[b]) {
      const c = -l.W / l.L - 0.001 * l.L; // borda mais rasa (menos sulco); empate: a mais longa
      if (c < bc) { bc = c; best = o; }
    }
    if (best < 0) continue; // ilha sozinha (pedaço solto)
    mergeInto(nb, area, parent, b, best);
    alive--;
    heap.push(area[best], best);
  }
  // Renumera
  const id = new Int32Array(nB).fill(-1);
  let n = 0;
  for (let b = 0; b < nB; b++) if (find(b) === b) id[b] = n++;
  const faceBasin = new Int32Array(nF);
  for (let f = 0; f < nF; f++) faceBasin[f] = id[find(basin[f])];
  const nodeArea = new Float64Array(n);
  const links = Array.from({ length: n }, () => new Map());
  for (let b = 0; b < nB; b++) {
    if (find(b) !== b) continue;
    nodeArea[id[b]] = area[b];
    for (const [o, l] of nb[b]) links[id[b]].set(id[find(o)], l);
  }
  return { nF, faceBasin, n, area: nodeArea, links, sigma, median, totalArea, faceArea: A };
}

function addLink(nb, a, b, L, K, W) {
  let l = nb[a].get(b);
  if (!l) { l = { L: 0, K: 0, W: 0 }; nb[a].set(b, l); nb[b].set(a, l); }
  l.L += L; l.K += K; l.W += W;
}

function mergeInto(nb, area, parent, b, into) {
  parent[b] = into;
  area[into] += area[b];
  for (const [o, l] of nb[b]) {
    nb[o].delete(b);
    if (o === into) { nb[into].delete(b); continue; }
    addLink(nb, into, o, l.L, l.K, l.W);
  }
  nb[b].clear();
}

class MinHeap {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.k.length; }
  push(key, val) {
    const k = this.k, v = this.v;
    let i = k.length;
    k.push(key); v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p]; v[i] = v[p]; i = p;
    }
    k[i] = key; v[i] = val;
  }
  pop() {
    const k = this.k, v = this.v;
    const top = [k[0], v[0]];
    const lk = k.pop(), lv = v.pop();
    if (k.length) {
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i, mk = lk;
        if (l < k.length && k[l] < mk) { m = l; mk = k[l]; }
        if (r < k.length && k[r] < mk) { m = r; }
        if (m === i) break;
        k[i] = k[m]; v[i] = v[m]; i = m;
      }
      k[i] = lk; v[i] = lv;
    }
    return top;
  }
}

/** Partes conexas de uma lista de bacias (pelo grafo). */
export function components(seg, nodes) {
  const inSet = new Set(nodes);
  const seen = new Set();
  const out = [];
  for (const s of nodes) {
    if (seen.has(s)) continue;
    const comp = [s];
    seen.add(s);
    for (let i = 0; i < comp.length; i++) {
      for (const o of seg.links[comp[i]].keys()) if (inSet.has(o) && !seen.has(o)) { seen.add(o); comp.push(o); }
    }
    out.push(comp);
  }
  return out;
}

const areaOf = (seg, list) => list.reduce((s, b) => s + seg.area[b], 0);

/**
 * Divide uma parte (lista de bacias) em duas pelo corte mais natural.
 * Devolve { a, b, cost } (cost de 0 a 1: fração do corte fora de sulco) ou null se não dá.
 */
export function bisect(seg, nodes, minFrac = 0.004) {
  if (nodes.length < 2) return null;
  const comps = components(seg, nodes);
  if (comps.length > 1) {
    // Partes soltas: separa a maior do resto (corte de custo zero)
    comps.sort((x, y) => areaOf(seg, y) - areaOf(seg, x));
    return { a: comps[0], b: comps.slice(1).flat(), cost: 0, loose: true };
  }
  const n = nodes.length;
  const idx = new Map(nodes.map((b, i) => [b, i]));
  const m = new Float64Array(n), d = new Float64Array(n);
  const rows = nodes.map((b, i) => {
    m[i] = Math.max(seg.area[b], 1e-9);
    const r = [];
    for (const [o, l] of seg.links[b]) {
      const j = idx.get(o);
      if (j === undefined) continue;
      const w = Math.max(l.W, 1e-9 * l.L);
      r.push(j, w);
      d[i] += w;
    }
    return r;
  });
  const sm = Float64Array.from(m, Math.sqrt);
  // A = M^-1/2 (D - W) M^-1/2; queremos o menor autovetor não trivial. Usa B = cI - A (maiores de B).
  let c = 0;
  for (let i = 0; i < n; i++) c = Math.max(c, (2 * d[i]) / m[i]);
  const z0 = Float64Array.from(sm);
  normalize(z0);
  const mulB = (x, y) => {
    for (let i = 0; i < n; i++) {
      const r = rows[i];
      let s = d[i] * x[i] / sm[i];
      for (let k = 0; k < r.length; k += 2) s -= r[k + 1] * x[r[k]] / sm[r[k]];
      y[i] = c * x[i] - s / sm[i];
    }
  };
  // Vários autovetores: num modelo simétrico o 2º só separa as metades; o corte natural pode estar no 3º ou 4º
  const vecs = lanczosTop(mulB, n, z0, Math.min(n - 1, 240), 4);
  if (!vecs) return null;
  const total = m.reduce((s, v) => s + v, 0);
  let best = null;
  for (const vec of vecs) {
    const x = vec.map((v, i) => v / sm[i]);
    for (const dir of [1, -1]) {
      const ord = Array.from({ length: n }, (_, i) => i).sort((p, q) => dir * (x[p] - x[q]));
      const side = new Uint8Array(n);
      let cutW = 0, aIn = 0, bt = -1, bs = Infinity;
      for (let t = 0; t < n - 1; t++) {
        const i = ord[t];
        side[i] = 1;
        aIn += m[i];
        const r = rows[i];
        for (let k = 0; k < r.length; k += 2) cutW += side[r[k]] ? -r[k + 1] : r[k + 1];
        const small = Math.min(aIn, total - aIn);
        if (small < total * minFrac) continue;
        const score = cutW / Math.sqrt(small);
        if (score < bs) { bs = score; bt = t; }
      }
      if (bt < 0) continue;
      const inA = new Uint8Array(n);
      for (let t = 0; t <= bt; t++) inA[ord[t]] = 1;
      let a = nodes.filter((_, i) => inA[i]), b = nodes.filter((_, i) => !inA[i]);
      // Cada lado fica com um pedaço só: os pedacinhos soltos voltam para o outro lado
      [a, b] = tidy(seg, a, b);
      [b, a] = tidy(seg, b, a);
      if (!a.length || !b.length) continue;
      const small = Math.min(areaOf(seg, a), areaOf(seg, b));
      const cost = cutCost(seg, a, b);
      const score = cutWeight(seg, a, b) / Math.sqrt(small);
      if (!best || score < best.score) best = { a, b, cost, score };
    }
  }
  return best;
}

function tidy(seg, a, b) {
  const comps = components(seg, a);
  if (comps.length < 2) return [a, b];
  comps.sort((x, y) => areaOf(seg, y) - areaOf(seg, x));
  return [comps[0], b.concat(comps.slice(1).flat())];
}

function cutWeight(seg, a, b) {
  const inB = new Set(b);
  let W = 0;
  for (const x of a) for (const [o, l] of seg.links[x]) if (inB.has(o)) W += l.W;
  return W;
}

/** Fração do corte entre a e b que não está em sulco (0 = todo no sulco). */
export function cutCost(seg, a, b) {
  const inB = new Set(b);
  let W = 0, L = 0;
  for (const x of a) for (const [o, l] of seg.links[x]) if (inB.has(o)) { W += l.W; L += l.L; }
  return L ? W / L : 1;
}

function normalize(v) {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += v[i] * v[i];
  s = Math.sqrt(s) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= s;
  return v;
}

/** Maiores autovetores de B (simétrica) ortogonal a z0, por Lanczos com reortogonalização completa. */
function lanczosTop(mulB, n, z0, steps, count = 1) {
  if (steps < 1) return null;
  const Q = [];
  const alpha = [], beta = [];
  let q = new Float64Array(n);
  // Começo determinístico e sem simetria: senos
  for (let i = 0; i < n; i++) q[i] = Math.sin(i * 12.9898 + 1.3) + 0.01 * i / n;
  const orth = (v) => {
    let s = 0;
    for (let i = 0; i < n; i++) s += v[i] * z0[i];
    for (let i = 0; i < n; i++) v[i] -= s * z0[i];
    for (const u of Q) {
      let t = 0;
      for (let i = 0; i < n; i++) t += v[i] * u[i];
      for (let i = 0; i < n; i++) v[i] -= t * u[i];
    }
  };
  orth(q);
  normalize(q);
  const w = new Float64Array(n);
  for (let j = 0; j < steps; j++) {
    Q.push(q);
    mulB(q, w);
    let a = 0;
    for (let i = 0; i < n; i++) a += w[i] * q[i];
    alpha.push(a);
    const r = Float64Array.from(w);
    orth(r); orth(r);
    let b = 0;
    for (let i = 0; i < n; i++) b += r[i] * r[i];
    b = Math.sqrt(b);
    if (b < 1e-10) break;
    beta.push(b);
    q = r.map((v) => v / b);
  }
  const k = alpha.length;
  const { values, vectors } = tridiagEigen(alpha, beta.slice(0, k - 1));
  const tops = Array.from({ length: k }, (_, i) => i).sort((p, q) => values[q] - values[p]).slice(0, count);
  return tops.map((top) => {
    const out = new Float64Array(n);
    for (let j = 0; j < k; j++) {
      const c = vectors[j][top];
      const u = Q[j];
      for (let i = 0; i < n; i++) out[i] += c * u[i];
    }
    return out;
  });
}

/** Autovalores/vetores de uma matriz tridiagonal simétrica (QL implícito). vectors[linha][coluna]. */
function tridiagEigen(diag, off) {
  const n = diag.length;
  const d = diag.slice(), e = [...off, 0];
  const z = Array.from({ length: n }, (_, i) => { const r = new Float64Array(n); r[i] = 1; return r; });
  for (let l = 0; l < n; l++) {
    let iter = 0, m;
    do {
      for (m = l; m < n - 1; m++) {
        const dd = Math.abs(d[m]) + Math.abs(d[m + 1]);
        if (Math.abs(e[m]) <= 1e-14 * dd) break;
      }
      if (m !== l) {
        if (iter++ > 60) break;
        let g = (d[l + 1] - d[l]) / (2 * e[l]);
        let r = Math.hypot(g, 1);
        g = d[m] - d[l] + e[l] / (g + (g >= 0 ? Math.abs(r) : -Math.abs(r)));
        let s = 1, c = 1, p = 0, i;
        for (i = m - 1; i >= l; i--) {
          let f = s * e[i];
          const b = c * e[i];
          r = Math.hypot(f, g);
          e[i + 1] = r;
          if (r === 0) { d[i + 1] -= p; e[m] = 0; break; }
          s = f / r; c = g / r;
          g = d[i + 1] - p;
          r = (d[i] - g) * s + 2 * c * b;
          p = s * r;
          d[i + 1] = g + p;
          g = c * r - b;
          for (let k = 0; k < n; k++) {
            f = z[k][i + 1];
            z[k][i + 1] = s * z[k][i] + c * f;
            z[k][i] = c * z[k][i] - s * f;
          }
        }
        if (r === 0 && i >= l) continue;
        d[l] -= p; e[l] = g; e[m] = 0;
      }
    } while (m !== l);
  }
  return { values: d, vectors: z };
}

/**
 * Proposta com `k` partes (ou automática, k = 0): as partes travadas (listas de bacias) ficam como
 * estão; o resto é dividido sempre no corte mais natural. Devolve { parts: [{ nodes, locked }], costs }.
 * Automático: divide enquanto o corte é quase todo em sulco (custo < maxCost) e as partes não ficam miúdas, até 8.
 */
export function propose(seg, { k = 0, locked = [], maxCost = 0.35, minAuto = 0.03, maxParts = 8, cache = new Map() } = {}) {
  const taken = new Set(locked.flat());
  const rest = [];
  for (let b = 0; b < seg.n; b++) if (!taken.has(b)) rest.push(b);
  const parts = locked.map((nodes) => ({ nodes, locked: true }));
  const minFrac = 0.004;
  const open = rest.length ? components(seg, rest).map((nodes) => ({ nodes, locked: false })) : [];
  // Pedaços minúsculos (sobras entre travadas) não contam como parte: vão para a vizinha
  const tiny = seg.totalArea * minFrac;
  for (let i = open.length - 1; i >= 0 && open.length + parts.length > 1; i--) {
    if (areaOf(seg, open[i].nodes) >= tiny) continue;
    const nbr = neighborPart(seg, open[i].nodes, [...parts, ...open.filter((_, j) => j !== i)]);
    if (nbr) { nbr.nodes = nbr.nodes.concat(open[i].nodes); open.splice(i, 1); }
  }
  parts.push(...open);
  const keyOf = (nodes) => `${nodes.length}:${nodes.reduce((s, b) => (s * 31 + b) >>> 0, 7)}:${Math.min(...nodes)}`;
  const split = (p) => {
    const key = keyOf(p.nodes);
    if (!cache.has(key)) cache.set(key, bisect(seg, p.nodes, minFrac * seg.totalArea / Math.max(areaOf(seg, p.nodes), 1e-9)));
    return cache.get(key);
  };
  const target = k > 0 ? k : maxParts;
  const costs = [];
  while (parts.length < target) {
    let best = null, bp = null;
    for (const p of parts) {
      if (p.locked) continue;
      const s = split(p);
      if (s && (!best || s.cost < best.cost)) { best = s; bp = p; }
    }
    if (!best) break;
    // Automático: para no primeiro corte fora do sulco ou que gere parte miúda (< 3% da pele); com + dá para ir além
    if (k <= 0 && (best.cost > maxCost || Math.min(areaOf(seg, best.a), areaOf(seg, best.b)) < seg.totalArea * minAuto)) break;
    costs.push(best.cost);
    parts.splice(parts.indexOf(bp), 1, { nodes: best.a, locked: false }, { nodes: best.b, locked: false });
  }
  return { parts, costs };
}

function neighborPart(seg, nodes, parts) {
  const own = new Map();
  parts.forEach((p) => p.nodes.forEach((b) => own.set(b, p)));
  const score = new Map();
  for (const b of nodes) for (const [o, l] of seg.links[b]) {
    const p = own.get(o);
    if (p) score.set(p, (score.get(p) || 0) + l.L);
  }
  let best = null, bs = -1;
  for (const [p, s] of score) if (s > bs) { bs = s; best = p; }
  return best;
}

/** Rótulo (0..partes-1) de cada face, a partir das partes (listas de bacias). */
export function faceLabels(seg, parts) {
  const of = new Int32Array(seg.n).fill(0);
  parts.forEach((p, i) => p.nodes.forEach((b) => { of[b] = i; }));
  const out = new Int32Array(seg.nF);
  for (let f = 0; f < seg.nF; f++) out[f] = of[seg.faceBasin[f]];
  return out;
}
