// Corte por curva desenhada: contas em 2D (sem three.js nem manifold, para poder testar).
//
// A curva é desenhada na tela e vale "através" da peça, na direção em que se está olhando.
// No plano da tela (coordenadas 2D do sistema u, v do worker), ela vira a região que separa
// a peça em dois lados:
// - curva aberta: as pontas são prolongadas em linha reta até sair da peça, e a região é o lado
//   esquerdo da curva (fechado por um arco bem longe da peça);
// - curva fechada: a própria curva é a região (recorta como um cortador de biscoito).

/** Suaviza uma linha (Chaikin): cada passo troca cada canto por dois pontos a 1/4 e 3/4. */
export function smoothPath(pts, closed = false, iterations = 3) {
  let p = pts.map((q) => q.slice());
  for (let it = 0; it < iterations && p.length > 2; it++) {
    const out = closed ? [] : [p[0]];
    const n = p.length;
    const last = closed ? n : n - 1;
    for (let i = 0; i < last; i++) {
      const a = p[i], b = p[(i + 1) % n];
      out.push(a.map((v, k) => v * 0.75 + b[k] * 0.25), a.map((v, k) => v * 0.25 + b[k] * 0.75));
    }
    if (!closed) out.push(p[n - 1]);
    p = out;
  }
  return p;
}

/** Área com sinal de um polígono 2D (positiva = anti-horário). */
export function signedArea(poly) {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) a += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
  return a / 2;
}

/** Tira pontos repetidos (mais perto que `eps`) em sequência. */
export function dedupe(pts, eps = 1e-6) {
  const out = [];
  for (const p of pts) {
    const q = out[out.length - 1];
    if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > eps) out.push(p);
  }
  return out;
}

/**
 * Região 2D (polígono anti-horário) que separa a peça. `center` e `radius` descrevem um círculo
 * que contém a peça inteira (no plano da tela). Devolve null se a curva não servir.
 */
export function curveRegion(pts2, closed, center, radius) {
  let pts = dedupe(pts2, radius * 1e-6);
  if (closed) {
    if (pts.length > 3 && Math.hypot(pts[0][0] - pts.at(-1)[0], pts[0][1] - pts.at(-1)[1]) < radius * 1e-6) pts.pop();
    if (pts.length < 3) return null;
    return signedArea(pts) < 0 ? pts.reverse() : pts;
  }
  if (pts.length < 2) return null;
  const dist = (p) => Math.hypot(p[0] - center[0], p[1] - center[1]);
  const unit = (a, b) => { const l = Math.hypot(a[0] - b[0], a[1] - b[1]); return [(a[0] - b[0]) / l, (a[1] - b[1]) / l]; };
  // Pontas prolongadas na direção do primeiro e do último trecho, até bem fora da peça
  const d0 = unit(pts[0], pts[1]);
  const d1 = unit(pts.at(-1), pts.at(-2));
  const r0 = dist(pts[0]) + radius * 2;
  const r1 = dist(pts.at(-1)) + radius * 2;
  const e0 = [pts[0][0] + d0[0] * r0, pts[0][1] + d0[1] * r0];
  const e1 = [pts.at(-1)[0] + d1[0] * r1, pts.at(-1)[1] + d1[1] * r1];
  // Fecha pelo lado esquerdo: arco anti-horário, bem longe, do ângulo da ponta final ao da inicial
  const R = Math.max(dist(e0), dist(e1)) + radius * 4;
  const a1 = Math.atan2(e1[1] - center[1], e1[0] - center[0]);
  let a0 = Math.atan2(e0[1] - center[1], e0[0] - center[0]);
  if (a0 <= a1) a0 += Math.PI * 2;
  const steps = Math.max(2, Math.ceil((a0 - a1) / (Math.PI / 18)));
  const arc = [];
  for (let i = 0; i <= steps; i++) {
    const a = a1 + ((a0 - a1) * i) / steps;
    arc.push([center[0] + Math.cos(a) * R, center[1] + Math.sin(a) * R]);
  }
  const poly = [e0, ...pts, e1, ...arc];
  // Curva que se cruza pode inverter o sentido: o manifold só preenche contornos anti-horários
  return signedArea(poly) < 0 ? poly.reverse() : poly;
}
