// Corte por contorno: contas do traço desenhado SOBRE a superfície da peça (sem three.js nem manifold, para
// poder testar). O corte em si fica no worker (OPS.contourCut): o traço fechado vira uma coluna (o polígono do
// traço no plano médio dele, para o lado da protuberância) com o fundo numa "membrana" que passa pelo próprio
// traço (`membrane`), e a peça é dividida por booleana. Assim o corte atravessa a parede inteira, também em peças
// ocas (casca), sem "vazar" pela face interna, e a tampa segue a curva da base em vez de apará-la num plano.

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

/**
 * Traz de volta para a superfície o que a suavização (e a reta entre dois pontos espaçados) fez passar por dentro da
 * peça. Sem isso, numa parede reta em curva o contorno fica menor que ela e sobra uma película em volta do recorte.
 * `near(p, alcance)` = { p, inside } do ponto da superfície mais próximo (null se não há). O que está fora da peça ou a
 * menos de `tol` fica como está; um trecho só ganha pontos novos onde afunda mais que isso.
 */
export function hugSurface(pts, near, tol) {
  const n = pts.length;
  const len = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const lift = (p, reach) => {
    const q = near(p, reach);
    if (!q || !q.inside) return null;
    const d = len(p, q.p);
    return d > tol && d <= reach ? q.p : null;
  };
  const base = pts.map((p, i) => lift(p, Math.max(len(p, pts[(i + 1) % n]), len(p, pts[(i + n - 1) % n]))) || p);
  const out = [];
  const between = (a, b, depth) => {
    const l = len(a, b);
    if (depth > 5 || l < 4 * tol) return;
    const m = lift(a.map((v, k) => (v + b[k]) / 2), l * 0.3); // mais fundo que isso não é a curva da parede: é outra coisa
    if (!m) return;
    between(a, m, depth + 1);
    out.push(m);
    between(m, b, depth + 1);
  };
  base.forEach((p, i) => { out.push(p); between(p, base[(i + 1) % n], 0); });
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
  return closableTrace(points) !== null;
}

/**
 * O traço pronto para fechar, ou null se ainda está aberto. Quem passa do ponto inicial (dá "um pouco mais que
 * uma volta") também fecha: as pontas que sobram além do encontro saem. O fim precisa voltar perto do começo
 * (no máximo 15% do comprimento, e pelo menos 1,5 mm); a volta que sobra precisa ter mais da metade do traço.
 */
export function closableTrace(points) {
  if (!points || points.length < 8) return null;
  const { length, gap } = traceGap(points);
  if (length <= 3) return null;
  const tol = Math.max(1.5, length * 0.15);
  const n = points.length;
  // Comprimento acumulado, para medir a volta que sobra entre os dois pontos do encontro
  const acc = new Float64Array(n);
  for (let i = 1; i < n; i++) acc[i] = acc[i - 1] + Math.hypot(...[0, 1, 2].map((k) => points[i][k] - points[i - 1][k]));
  const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  let bi = 0, bj = n - 1, bd = gap;
  // Encontro mais justo: começo nos primeiros 30% do traço, fim nos últimos 45% (passos para traços longos)
  const stride = Math.max(1, Math.floor(n / 600));
  for (let i = 0; i < n && acc[i] <= length * 0.3; i += stride) {
    for (let j = n - 1; j > i && acc[j] >= length * 0.55; j -= stride) {
      if (acc[j] - acc[i] < length * 0.5) break;
      const dd = d(points[i], points[j]);
      if (dd < bd - 1e-9) { bd = dd; bi = i; bj = j; }
    }
  }
  if (bd > tol) return null;
  const out = points.slice(bi, bj + 1);
  return out.length >= 8 && acc[bj] - acc[bi] > 3 ? out : null;
}

/**
 * Altura da "membrana" que fecha o traço: dados o polígono do traço no plano (`poly`, [[x, y]]) e a altura de
 * cada ponto (`h`), devolve f(x, y) com a altura de uma superfície lisa que passa pelo traço (coordenadas de
 * valor médio, como uma película de sabão esticada no aro). Fora do polígono vale a altura do ponto mais perto
 * da borda. É a tampa do corte por contorno: segue a curva desenhada, sem aparar a base.
 */
export function membrane(poly, h) {
  const f = membranes(poly, [h]), out = [0];
  return (x, y) => { f(x, y, out); return out[0]; };
}

/** Várias membranas no mesmo polígono (os pesos, que são o caro, valem para todas): f(x, y, saída) preenche uma altura por lista. */
function membranes(poly, lists) {
  const n = poly.length, m = lists.length;
  const X = Float64Array.from(poly, (p) => p[0]), Y = Float64Array.from(poly, (p) => p[1]);
  const r = new Float64Array(n), dx = new Float64Array(n), dy = new Float64Array(n), tanHalf = new Float64Array(n);
  const sh = new Float64Array(m);
  const all = (out, f) => { for (let q = 0; q < m; q++) out[q] = f(lists[q]); };
  return (x, y, out) => {
    // Dentro ou fora do polígono (regra par-ímpar)
    let inside = false;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      if ((Y[i] > y) !== (Y[j] > y) && x < ((X[j] - X[i]) * (y - Y[i])) / (Y[j] - Y[i]) + X[i]) inside = !inside;
    }
    if (!inside) {
      let best = Infinity, bi = 0, bt = 0;
      for (let i = 0; i < n; i++) {
        const k = i + 1 < n ? i + 1 : 0, ex = X[k] - X[i], ey = Y[k] - Y[i];
        const L2 = ex * ex + ey * ey;
        const t = L2 > 0 ? Math.max(0, Math.min(1, ((x - X[i]) * ex + (y - Y[i]) * ey) / L2)) : 0;
        const px = X[i] + t * ex - x, py = Y[i] + t * ey - y, dd = px * px + py * py;
        if (dd < best) { best = dd; bi = i; bt = t; }
      }
      all(out, (h) => h[bi] + bt * (h[(bi + 1) % n] - h[bi]));
      return;
    }
    for (let i = 0; i < n; i++) {
      dx[i] = X[i] - x; dy[i] = Y[i] - y;
      r[i] = Math.sqrt(dx[i] * dx[i] + dy[i] * dy[i]);
      if (r[i] < 1e-9) { all(out, (h) => h[i]); return; }
    }
    // tan(α/2) do ângulo entre os raios para os pontos i e i+1
    for (let i = 0; i < n; i++) {
      const k = i + 1 < n ? i + 1 : 0;
      const cr = dx[i] * dy[k] - dy[i] * dx[k], dt = dx[i] * dx[k] + dy[i] * dy[k];
      const den = r[i] * r[k] + dt;
      tanHalf[i] = Math.abs(den) < 1e-12 ? 0 : cr / den;
    }
    let sw = 0;
    sh.fill(0);
    for (let i = 0; i < n; i++) {
      const w = (tanHalf[i ? i - 1 : n - 1] + tanHalf[i]) / r[i];
      sw += w;
      for (let q = 0; q < m; q++) sh[q] += w * lists[q][i];
    }
    for (let q = 0; q < m; q++) out[q] = Math.abs(sw) > 1e-12 ? sh[q] / sw : lists[q][0];
  };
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

/**
 * Quádrica h = a + b·x + c·y + d·x² + e·xy + f·y² (x, y = u, v centrados e em escala) pelos pontos [u, v, h], por
 * mínimos quadrados. Devolve f(u, v), ou null se os pontos não bastam (poucos ou alinhados).
 */
export function fitQuadric(samples) {
  const n = samples.length;
  if (n < 12) return null;
  let cu = 0, cv = 0;
  for (const s of samples) { cu += s[0] / n; cv += s[1] / n; }
  let sc = 0;
  for (const s of samples) sc += ((s[0] - cu) ** 2 + (s[1] - cv) ** 2) / n;
  sc = Math.sqrt(sc) || 1;
  const A = Array.from({ length: 6 }, () => new Float64Array(7));
  for (const s of samples) {
    const x = (s[0] - cu) / sc, y = (s[1] - cv) / sc;
    const r = [1, x, y, x * x, x * y, y * y];
    for (let i = 0; i < 6; i++) { for (let j = 0; j < 6; j++) A[i][j] += r[i] * r[j]; A[i][6] += r[i] * s[2]; }
  }
  // Eliminação de Gauss com pivô
  for (let c = 0; c < 6; c++) {
    let p = c;
    for (let r = c + 1; r < 6; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (Math.abs(A[p][c]) < 1e-9 * n) return null;
    [A[c], A[p]] = [A[p], A[c]];
    for (let r = 0; r < 6; r++) {
      if (r === c) continue;
      const k = A[r][c] / A[c][c];
      for (let j = c; j < 7; j++) A[r][j] -= k * A[c][j];
    }
  }
  const k = A.map((row, i) => row[6] / row[i]);
  return (u, v) => {
    const x = (u - cu) / sc, y = (v - cv) / sc;
    return k[0] + k[1] * x + k[2] * y + k[3] * x * x + k[4] * x * y + k[5] * y * y;
  };
}

/**
 * Tampa que continua a superfície em volta do traço (a base de um chifre numa placa abaulada): a membrana pelo traço
 * mais o "bojo" da quádrica ajustada no traço e em `around` (pontos [u, v, h] da superfície logo fora do traço).
 * Só o traço não diz quanto a placa é abaulada (num círculo, u² + v² é constante): sem o bojo, a membrana afunda na
 * placa e o recorte leva uma lente dela. O bojo é limitado a ±`maxSag`; sem pontos em volta, fica só a membrana.
 */
export function capContinuation(poly, hs, around, maxSag) {
  if (!around || around.length < 12) return membrane(poly, hs);
  const q = fitQuadric([...poly.map((p, i) => [p[0], p[1], hs[i]]), ...around]);
  if (!q) return membrane(poly, hs);
  // [membrana pelo traço, a parte da quádrica que o traço já diz]
  const both = membranes(poly, [hs, poly.map((p) => q(p[0], p[1]))]), out = [0, 0];
  return (u, v) => { both(u, v, out); return out[0] + Math.max(-maxSag, Math.min(maxSag, q(u, v) - out[1])); };
}
