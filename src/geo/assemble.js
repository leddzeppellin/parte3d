// Montar peças: voltar à posição de montagem e encostar duas faces planas (funções puras).
//
// Posição de montagem: cada peça criada por corte/divisão guarda `home` = as posições dos vértices
// no lugar em que foi criada (mesma ordem). Mover, girar, deitar e organizar só aplicam movimentos
// rígidos aos vértices, então dá para achar o movimento de volta comparando os vértices atuais com
// os de `home` (ver `rigidFit`).

/** Matriz 4×4 (coluna-maior) do movimento rígido que leva os pontos `from` aos `to`; null se não for rígido. */
export function rigidFit(from, to) {
  const n = from.length / 3;
  if (n < 3 || to.length !== from.length) return null;
  const P = (a, i) => [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]];
  // Três vértices bem espalhados: o primeiro, o mais longe dele e o mais longe da reta entre os dois
  const i0 = 0;
  let i1 = 0, best = -1;
  for (let i = 0; i < n; i++) { const d = dist2(P(from, i), P(from, i0)); if (d > best) { best = d; i1 = i; } }
  const a = P(from, i0), b = P(from, i1);
  const ab = sub(b, a);
  let i2 = 0; best = -1;
  for (let i = 0; i < n; i++) { const c = cross(ab, sub(P(from, i), a)); const d = dot(c, c); if (d > best) { best = d; i2 = i; } }
  if (best < 1e-12) return null;
  const F = frame(a, b, P(from, i2));
  const G = frame(P(to, i0), P(to, i1), P(to, i2));
  if (!F || !G) return null;
  // R = G · Fᵀ ; t = to0 − R · from0
  const R = [0, 1, 2].map((r) => [0, 1, 2].map((c) => G[0][r] * F[0][c] + G[1][r] * F[1][c] + G[2][r] * F[2][c]));
  const t = sub(P(to, i0), mulR(R, a));
  const m = [R[0][0], R[1][0], R[2][0], 0, R[0][1], R[1][1], R[2][1], 0, R[0][2], R[1][2], R[2][2], 0, t[0], t[1], t[2], 1];
  // Confere em alguns vértices: se não bate, a peça mudou de forma (não é só movimento)
  const size = Math.sqrt(dist2(a, b)) || 1;
  const step = Math.max(1, Math.floor(n / 64));
  for (let i = 0; i < n; i += step) {
    if (Math.sqrt(dist2(apply(m, P(from, i)), P(to, i))) > 1e-3 * size + 1e-3) return null;
  }
  return m;
}

/**
 * Face plana clicada: o triângulo `tri` e os vizinhos no mesmo plano (normais a menos de ~1°).
 * Devolve { normal, centroid, area, points (vértices da face), edges (segmentos da borda, xyz) }.
 */
export function planarPatch(positions, indices, tri) {
  const nTri = indices.length / 3;
  const V = (i) => [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]];
  const triN = (t) => cross(sub(V(indices[t * 3 + 1]), V(indices[t * 3])), sub(V(indices[t * 3 + 2]), V(indices[t * 3])));
  const n0raw = triN(tri);
  const n0 = unit(n0raw);
  if (!n0) return null;
  const d0 = dot(n0, V(indices[tri * 3]));
  // Arestas -> triângulos (vértices compartilhados, como nas malhas do manifold)
  const edgeMap = new Map();
  const ek = (a, b) => (a < b ? a * 8388608 + b : b * 8388608 + a);
  for (let t = 0; t < nTri; t++) {
    for (let k = 0; k < 3; k++) {
      const key = ek(indices[t * 3 + k], indices[t * 3 + (k + 1) % 3]);
      const l = edgeMap.get(key);
      if (l) l.push(t); else edgeMap.set(key, [t]);
    }
  }
  let ext = 0;
  for (let k = 0; k < 3; k++) ext = Math.max(ext, Math.sqrt(dist2(V(indices[tri * 3 + k]), V(indices[tri * 3 + (k + 1) % 3]))));
  const inPatch = new Uint8Array(nTri);
  const queue = [tri];
  inPatch[tri] = 1;
  const tris = [];
  let tol = 1e-3;
  while (queue.length) {
    const t = queue.pop();
    tris.push(t);
    for (let k = 0; k < 3; k++) {
      const key = ek(indices[t * 3 + k], indices[t * 3 + (k + 1) % 3]);
      for (const u of edgeMap.get(key)) {
        if (inPatch[u]) continue;
        const nu = unit(triN(u));
        if (!nu || dot(nu, n0) < 0.99985) continue;
        let ok = true;
        for (let j = 0; j < 3 && ok; j++) if (Math.abs(dot(n0, V(indices[u * 3 + j])) - d0) > tol + ext * 1e-5) ok = false;
        if (!ok) continue;
        inPatch[u] = 1;
        queue.push(u);
      }
    }
  }
  let area = 0;
  const c = [0, 0, 0];
  const pts = new Map();
  const edges = [];
  for (const t of tris) {
    const a = V(indices[t * 3]), b = V(indices[t * 3 + 1]), d = V(indices[t * 3 + 2]);
    const ar = Math.hypot(...cross(sub(b, a), sub(d, a))) / 2;
    area += ar;
    for (let k = 0; k < 3; k++) c[k] += ar * (a[k] + b[k] + d[k]) / 3;
    for (let j = 0; j < 3; j++) {
      const vi = indices[t * 3 + j];
      if (!pts.has(vi)) pts.set(vi, V(vi));
      // Borda: aresta com só um triângulo da face
      const vj = indices[t * 3 + (j + 1) % 3];
      const others = edgeMap.get(ek(vi, vj));
      if (others.filter((u) => inPatch[u]).length === 1) edges.push(...V(vi), ...V(vj));
    }
  }
  if (!area) return null;
  return { normal: n0, centroid: c.map((v) => v / area), area, tris: tris.length, points: [...pts.values()], edges: new Float32Array(edges) };
}

/**
 * Movimento rígido (matriz 4×4) que encosta a face `moving` na face `fixed`: normais opostas,
 * centros juntos e o giro em torno da normal que faz os contornos baterem melhor.
 */
export function faceMatch(fixed, moving) {
  const nA = fixed.normal, nB = moving.normal;
  const R1 = rotationBetween(nB, nA.map((v) => -v));
  // Sistema no plano da face fixa
  const helper = Math.abs(nA[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = unit(cross(helper, nA)), v = cross(nA, u);
  const to2 = (p, c) => { const d = sub(p, c); return [dot(d, u), dot(d, v)]; };
  const A2 = sample(fixed.points, 200).map((p) => to2(p, fixed.centroid));
  const B2 = sample(moving.points, 200).map((p) => to2(mulR(R1, sub(p, moving.centroid)), [0, 0, 0]));
  const score = (th) => {
    const cs = Math.cos(th), sn = Math.sin(th);
    const Bt = B2.map(([x, y]) => [x * cs - y * sn, x * sn + y * cs]);
    return meanNearest(Bt, A2) + meanNearest(A2, Bt);
  };
  let bestTh = 0, best = Infinity;
  for (let k = 0; k < 72; k++) { const th = (k * Math.PI) / 36; const s = score(th); if (s < best) { best = s; bestTh = th; } }
  for (let step = Math.PI / 72; step > 1e-4; step /= 2) {
    for (const th of [bestTh - step, bestTh + step]) { const s = score(th); if (s < best) { best = s; bestTh = th; } }
  }
  // Giro de bestTh em torno de nA (no sentido de u para v)
  const R2 = axisAngle(nA, bestTh);
  const R = mul3(R2, R1);
  const t = sub(fixed.centroid, mulR(R, moving.centroid));
  return {
    matrix: [R[0][0], R[1][0], R[2][0], 0, R[0][1], R[1][1], R[2][1], 0, R[0][2], R[1][2], R[2][2], 0, t[0], t[1], t[2], 1],
    mismatch: best / 2,
  };
}

// --- Álgebra -------------------------------------------------------------------------

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dist2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
const unit = (a) => { const l = Math.hypot(a[0], a[1], a[2]); return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : null; };
const mulR = (R, p) => [0, 1, 2].map((r) => R[r][0] * p[0] + R[r][1] * p[1] + R[r][2] * p[2]);
const mul3 = (A, B) => [0, 1, 2].map((r) => [0, 1, 2].map((c) => A[r][0] * B[0][c] + A[r][1] * B[1][c] + A[r][2] * B[2][c]));
export const apply = (m, p) => [
  m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
  m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
  m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
];

/** Base ortonormal (linhas) a partir de três pontos. */
function frame(a, b, c) {
  const e1 = unit(sub(b, a));
  const e3 = e1 && unit(cross(e1, sub(c, a)));
  if (!e1 || !e3) return null;
  return [e1, cross(e3, e1), e3];
}

/** Rotação (Rodrigues) de ângulo th em torno do eixo unitário k. */
function axisAngle(k, th) {
  const c = Math.cos(th), s = Math.sin(th), C = 1 - c;
  const [x, y, z] = k;
  return [
    [c + x * x * C, x * y * C - z * s, x * z * C + y * s],
    [y * x * C + z * s, c + y * y * C, y * z * C - x * s],
    [z * x * C - y * s, z * y * C + x * s, c + z * z * C],
  ];
}

/** Rotação que leva o vetor unitário a ao b. */
function rotationBetween(a, b) {
  const c = dot(a, b);
  if (c > 1 - 1e-12) return [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  if (c < -1 + 1e-12) {
    // Meia volta em torno de qualquer eixo perpendicular a a
    const p = unit(cross(a, Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
    return axisAngle(p, Math.PI);
  }
  return axisAngle(unit(cross(a, b)), Math.acos(Math.max(-1, Math.min(1, c))));
}

function sample(list, max) {
  if (list.length <= max) return list;
  const step = list.length / max;
  return Array.from({ length: max }, (_, i) => list[Math.floor(i * step)]);
}

function meanNearest(P, Q) {
  let s = 0;
  for (const p of P) {
    let m = Infinity;
    for (const q of Q) { const d = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2; if (d < m) m = d; }
    s += Math.sqrt(m);
  }
  return s / P.length;
}
