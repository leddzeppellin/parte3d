/**
 * Critério para apoiar a peça na mesa. Para cada face candidata (normal que vai virar para baixo), mede:
 *  - contato: área da peça que encosta de verdade na mesa (triângulos quase horizontais, virados para baixo,
 *    na altura da mesa). Uma tigela de boca para baixo só toca na borda: contato pequeno, mesmo com a base grande;
 *  - base: área da face do fecho convexo (a "pegada" que dá estabilidade: as pernas de uma mesa);
 *  - altura final da peça;
 *  - suporte: área (vista de cima) que fica no ar virada para baixo, mais inclinada que 45°, e pede suporte.
 * Sem manifold: serve na página (face clicada) e no worker (melhor face).
 */

const CONTACT_TOL = 0.2; // mm acima da mesa que ainda conta como apoio
const CONTACT_COS = Math.cos((10 * Math.PI) / 180); // face até 10° da horizontal
const OVERHANG_COS = Math.cos((45 * Math.PI) / 180); // mais inclinada que 45° pede suporte

/** Normais unitárias e áreas dos triângulos (calcula uma vez e reaproveita para várias faces). */
export function triangleData(P, I) {
  const nT = I.length / 3;
  const N = new Float32Array(nT * 3), A = new Float32Array(nT);
  for (let t = 0; t < nT; t++) {
    const a = I[3 * t] * 3, b = I[3 * t + 1] * 3, c = I[3 * t + 2] * 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    A[t] = l / 2;
    if (l > 0) { N[3 * t] = nx / l; N[3 * t + 1] = ny / l; N[3 * t + 2] = nz / l; }
  }
  return { N, A };
}

/**
 * Mede uma face candidata: `n` = normal (para fora) que vai apontar para baixo; `hull` = área da face do fecho
 * convexo (0 se não souber). Devolve { normal, contact, hull, height, overhang } em mm² e mm.
 */
export function measureFace(P, I, n, hull = 0, tri = triangleData(P, I)) {
  const l = Math.hypot(n[0], n[1], n[2]) || 1;
  const nx = n[0] / l, ny = n[1] / l, nz = n[2] / l;
  const nV = P.length / 3;
  // Altura de cada vértice acima da mesa: a mesa fica no maior valor de v·n
  const h = new Float32Array(nV);
  let hmax = -Infinity, hmin = Infinity;
  for (let v = 0; v < nV; v++) {
    const d = P[3 * v] * nx + P[3 * v + 1] * ny + P[3 * v + 2] * nz;
    h[v] = d;
    if (d > hmax) hmax = d;
    if (d < hmin) hmin = d;
  }
  const { N, A } = tri;
  let contact = 0, overhang = 0;
  for (let t = 0; t < A.length; t++) {
    const c = N[3 * t] * nx + N[3 * t + 1] * ny + N[3 * t + 2] * nz; // 1 = virada para baixo
    if (c <= OVERHANG_COS) continue;
    const ia = I[3 * t], ib = I[3 * t + 1], ic = I[3 * t + 2];
    const za = hmax - h[ia], zb = hmax - h[ib], zc = hmax - h[ic];
    if (c >= CONTACT_COS && za <= CONTACT_TOL && zb <= CONTACT_TOL && zc <= CONTACT_TOL) contact += A[t] * c;
    else if ((za + zb + zc) / 3 > CONTACT_TOL) overhang += A[t] * c;
  }
  return { normal: [nx, ny, nz], contact, hull, height: hmax - hmin, overhang };
}

/** Nota da face: muito contato e pouca área de suporte; a base larga ajuda um pouco (estabilidade). */
export const faceScore = (f) => f.contact + 0.2 * f.hull - 0.6 * f.overhang;

/** Pouco apoio: menos de 30% da base encosta na mesa, ou menos de 0,5 cm² (peça côncava, ponta, esfera). */
export const weakSupport = (f) => f.contact < 50 || (f.hull > 0 && f.contact < 0.3 * f.hull);

/**
 * Ordena as faces candidatas ([{ normal, area }] do fecho convexo) pelo critério e devolve as medidas,
 * da melhor para a pior. Empate (até 1% da nota): fica a mais baixa.
 */
export function rankFaces(P, I, candidates) {
  const tri = triangleData(P, I);
  const out = candidates.map((c) => {
    const f = measureFace(P, I, c.normal, c.area, tri);
    return { ...f, score: faceScore(f) };
  });
  const top = Math.max(1, ...out.map((f) => Math.abs(f.score)));
  out.sort((a, b) => (Math.abs(b.score - a.score) > 0.01 * top ? b.score - a.score : a.height - b.height));
  return out;
}
