// Corte por contorno: contas do traço desenhado SOBRE a superfície da peça (sem three.js nem manifold, para
// poder testar). O corte em si fica no worker (OPS.contourCut): o traço fechado vira uma coluna (o polígono do
// traço no plano médio dele, do ponto mais baixo do traço para o lado da protuberância) e a peça é dividida por
// booleana. Assim o corte atravessa a parede inteira, também em peças ocas (casca), sem "vazar" pela face interna.

/**
 * Suaviza o traço fechado (média móvel de `w` pontos para cada lado, sem afastar a linha de onde foi desenhada) e
 * tira pontos mais perto que `step` um do outro. Devolve uma lista de [x, y, z].
 */
export function smoothTrace(points, w = 2, step = 0.3) {
  const n = points.length;
  if (n < 3) return points.map((p) => p.slice());
  const sm = points.map((_, i) => {
    const s = [0, 0, 0];
    for (let k = -w; k <= w; k++) { const q = points[(i + k + n) % n]; s[0] += q[0]; s[1] += q[1]; s[2] += q[2]; }
    return s.map((v) => v / (2 * w + 1));
  });
  const out = [];
  for (const p of sm) {
    const q = out[out.length - 1];
    if (!q || Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) >= step) out.push(p);
  }
  return out;
}

/** Comprimento do traço aberto e distância entre o fim e o começo. */
export function traceGap(points) {
  let len = 0;
  for (let i = 1; i < points.length; i++) len += Math.hypot(...[0, 1, 2].map((k) => points[i][k] - points[i - 1][k]));
  const a = points[0], b = points[points.length - 1];
  return { length: len, gap: a && b ? Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) : 0 };
}

/**
 * O traço fecha? O fim precisa voltar perto do começo: no máximo 15% do comprimento (e pelo menos 3 voltas
 * de 1 mm de traço). Um traço aberto ligado por uma reta cortaria onde ninguém desenhou.
 */
export function isClosedTrace(points) {
  const { length, gap } = traceGap(points);
  return points.length >= 8 && length > 3 && gap <= Math.max(1.5, length * 0.15);
}

/** Normal de Newell do traço fechado: visto de +n, o traço gira no sentido anti-horário. */
export function traceNormal(points) {
  const n = [0, 0, 0];
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    n[0] += (a[1] - b[1]) * (a[2] + b[2]);
    n[1] += (a[2] - b[2]) * (a[0] + b[0]);
    n[2] += (a[0] - b[0]) * (a[1] + b[1]);
  }
  const l = Math.hypot(n[0], n[1], n[2]);
  return l > 1e-9 ? n.map((v) => v / l) : null;
}

/**
 * O ponto novo do traço "escorregou" pela borda da silhueta? Ali o raio passa raspando e acerta outra parte
 * da peça lá atrás, e o ponto 3D salta muito mais do que o mouse andou na tela. `jump` em mm, `pxPerMm` na
 * profundidade do último ponto, `screenMove` em pixels desde o último ponto. Paredes vistas bem de lado
 * (até ~75°) ainda passam.
 */
export function isTraceSlip(jump, pxPerMm, screenMove) {
  if (!(pxPerMm > 0)) return false;
  return jump * pxPerMm > 4 * screenMove + 12;
}
