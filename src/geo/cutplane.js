// Contas do plano de corte manual (sem three.js, para poder testar).
//
// O plano é descrito como no painel: eixo base (0 = X, 1 = Y, 2 = Z), posição em mm nesse eixo
// (passando pelo centro da peça nos outros dois) e duas inclinações em graus. A normal é
// e_eixo + tan(A)·e_o1 + tan(B)·e_o2, com o1 e o2 os outros dois eixos em ordem cíclica.

export const otherAxes = (axis) => [(axis + 1) % 3, (axis + 2) % 3];

/** Plano a partir da caixa da peça ({min, max}), eixo, posição em mm e inclinações em graus. */
export function planeFrom(box, axis, mm, tiltA = 0, tiltB = 0) {
  const [o1, o2] = otherAxes(axis);
  const n = [0, 0, 0];
  n[axis] = 1;
  n[o1] = Math.tan((tiltA * Math.PI) / 180);
  n[o2] = Math.tan((tiltB * Math.PI) / 180);
  const len = Math.hypot(n[0], n[1], n[2]);
  const normal = n.map((v) => v / len);
  const center = [0, 1, 2].map((k) => (box.min[k] + box.max[k]) / 2);
  const point = center.slice();
  point[axis] = mm;
  const offset = dot(normal, point);
  const size = Math.max(...[0, 1, 2].map((k) => box.max[k] - box.min[k])) * 1.3;
  return { normal, offset, center, point, size, mm };
}

/**
 * Direções dentro do plano que acompanham cada inclinação: mexer na alça A gira o plano em
 * torno de e_o2 (muda só A); a alça B, em torno de e_o1. Valem para quaisquer A e B.
 */
export function tiltDirs(axis, tiltA, tiltB) {
  const [o1, o2] = otherAxes(axis);
  const a = [0, 0, 0], b = [0, 0, 0];
  a[o1] = 1; a[axis] = -Math.tan((tiltA * Math.PI) / 180);
  b[o2] = 1; b[axis] = -Math.tan((tiltB * Math.PI) / 180);
  return { a: unit(a), b: unit(b) };
}

/** Posições das alças: seta no ponto do plano, bolinhas na borda na direção de cada inclinação. */
export function handlePoints(plane, axis, tiltA, tiltB) {
  const d = tiltDirs(axis, tiltA, tiltB);
  const r = plane.size * 0.42;
  const at = (dir) => plane.point.map((v, k) => v + dir[k] * r);
  return { move: plane.point.slice(), a: at(d.a), b: at(d.b) };
}

/**
 * Inclinação (graus) que faz o plano passar pelo ponto `hit`, girando em torno do ponto do plano.
 * `which` = 'a' ou 'b'. O ponto é o que o mouse acertou no plano vertical da alça.
 */
export function tiltFromHit(axis, which, point, hit, limit = 60) {
  const [o1, o2] = otherAxes(axis);
  const side = which === 'a' ? o1 : o2;
  const d = hit.map((v, k) => v - point[k]);
  if (Math.abs(d[side]) < 1e-9) return null;
  // Direção da alça = e_side − tan(t)·e_eixo
  const deg = (Math.atan(-d[axis] / d[side]) * 180) / Math.PI;
  return Math.max(-limit, Math.min(limit, deg));
}

/** Normal do plano vertical onde a alça `which` se move (o eixo em torno do qual ela gira). */
export function tiltPlaneNormal(axis, which) {
  const [o1, o2] = otherAxes(axis);
  const n = [0, 0, 0];
  n[which === 'a' ? o2 : o1] = 1;
  return n;
}

/** Nova posição em mm depois de empurrar o plano `s` mm ao longo da normal. */
export const mmAfterShift = (plane, axis, s) => plane.mm + s / plane.normal[axis];

/** Projeta o ponto p no plano n·x = offset. */
export function projectToPlane(p, normal, offset) {
  const k = dot(normal, p) - offset;
  return [p[0] - normal[0] * k, p[1] - normal[1] * k, p[2] - normal[2] * k];
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return a.map((v) => v / l); };

/**
 * Animação do corte: para onde cada peça nova se afasta. Com `normal` (corte por plano), cada peça vai para o lado do
 * plano em que está o seu centro (±normal); sem normal (curva), na direção centro da peça − centro da original.
 * Peças sem direção clara (centro em cima do plano ou da origem) ficam paradas ([0, 0, 0]).
 */
export function splitDirections(centers, origin, normal = null) {
  return centers.map((c) => {
    const d = [c[0] - origin[0], c[1] - origin[1], c[2] - origin[2]];
    if (normal) {
      const l = Math.hypot(...normal) || 1;
      const s = (d[0] * normal[0] + d[1] * normal[1] + d[2] * normal[2]) / l;
      return Math.abs(s) < 1e-6 ? [0, 0, 0] : normal.map((v) => (Math.sign(s) * v) / l);
    }
    const l = Math.hypot(...d);
    return l < 1e-6 ? [0, 0, 0] : d.map((v) => v / l);
  });
}

/**
 * Câmera de frente para uma face: olha para `point` de `dist` mm ao longo da `normal` (para fora). Numa face virada
 * para cima ou para baixo, desloca a câmera um fio em -Y para o "para cima" da tela (Z) não ficar indefinido.
 */
export function faceCamera(point, normal, dist) {
  const l = Math.hypot(...normal) || 1;
  const n = normal.map((v) => v / l);
  const position = point.map((v, k) => v + n[k] * dist);
  if (Math.abs(n[2]) > 0.999) position[1] -= dist * 1e-3;
  return { position, target: point.slice() };
}

/**
 * Quantos pinos de cortes anteriores o plano (n·x = offset) atravessa. Cada pino (`sites`) é um cilindro com centro
 * `p`, eixo `n`, raio `r` e meio comprimento `half`: atravessa se o cilindro tem pontos dos dois lados do plano.
 */
export function pinsCrossed(sites, normal, offset, eps = 0.05) {
  const l = Math.hypot(...normal) || 1;
  const n = normal.map((v) => v / l);
  const off = offset / l;
  let count = 0;
  for (const s of sites || []) {
    const ls = Math.hypot(...s.n) || 1;
    const a = s.n.map((v) => v / ls);
    const dc = n[0] * s.p[0] + n[1] * s.p[1] + n[2] * s.p[2] - off;
    const along = Math.abs(n[0] * a[0] + n[1] * a[1] + n[2] * a[2]);
    const reach = along * s.half + Math.sqrt(Math.max(0, 1 - along * along)) * s.r;
    if (dc - reach < -eps && dc + reach > eps) count++;
  }
  return count;
}
