/**
 * Texto em contornos 2D, para gravar números e textos nas peças.
 *
 * Usa uma fonte no formato typeface.js (o mesmo do three.js): Droid Sans Bold, licença Apache 2.0,
 * baixada do CDN na primeira vez que é usada. Não depende do three.js: lê os comandos de contorno
 * (m = mover, l = linha, q = curva quadrática, b = curva cúbica) e transforma curvas em segmentos.
 */

export const FONT_URL = 'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/fonts/droid/droid_sans_bold.typeface.json';

let fontPromise = null;
export function loadFont(url = FONT_URL) {
  if (!fontPromise) {
    fontPromise = fetch(url).then((r) => {
      if (!r.ok) throw new Error('Não consegui baixar a fonte para o texto (sem internet?).');
      return r.json();
    });
    fontPromise.catch(() => { fontPromise = null; });
  }
  return fontPromise;
}

const CURVE_STEPS = 6;

/** Contornos de um caractere, em unidades da fonte. */
function glyphContours(glyph) {
  const out = [];
  if (!glyph?.o) return out;
  const t = glyph.o.split(' ');
  let cur = null;
  let x = 0, y = 0;
  for (let i = 0; i < t.length;) {
    const c = t[i++];
    if (c === 'm') {
      x = +t[i++]; y = +t[i++];
      cur = [[x, y]];
      out.push(cur);
    } else if (c === 'l') {
      x = +t[i++]; y = +t[i++];
      cur.push([x, y]);
    } else if (c === 'q') {
      // typeface.js: ponto final primeiro, depois o de controle
      const ex = +t[i++], ey = +t[i++], cx = +t[i++], cy = +t[i++];
      for (let s = 1; s <= CURVE_STEPS; s++) {
        const k = s / CURVE_STEPS, a = 1 - k;
        cur.push([a * a * x + 2 * a * k * cx + k * k * ex, a * a * y + 2 * a * k * cy + k * k * ey]);
      }
      x = ex; y = ey;
    } else if (c === 'b') {
      const ex = +t[i++], ey = +t[i++], c1x = +t[i++], c1y = +t[i++], c2x = +t[i++], c2y = +t[i++];
      for (let s = 1; s <= CURVE_STEPS; s++) {
        const k = s / CURVE_STEPS, a = 1 - k;
        cur.push([
          a * a * a * x + 3 * a * a * k * c1x + 3 * a * k * k * c2x + k * k * k * ex,
          a * a * a * y + 3 * a * a * k * c1y + 3 * a * k * k * c2y + k * k * k * ey,
        ]);
      }
      x = ex; y = ey;
    } else if (c === 'z' || c === '') {
      // fim de contorno / espaço extra
    }
  }
  // Tira o ponto final repetido (contorno fechado) e contornos degenerados
  return out
    .map((p) => (p.length > 1 && p[0][0] === p[p.length - 1][0] && p[0][1] === p[p.length - 1][1] ? p.slice(0, -1) : p))
    .filter((p) => p.length >= 3);
}

/**
 * Contornos do texto com altura de letra `height` mm (altura de um dígito), centrado na origem.
 * Devolve { polys: [[[x, y], ...], ...], width, height }. Preencher com a regra par/ímpar.
 */
export function textContours(font, text, height) {
  // Altura do "0" na fonte, para o tamanho pedido ser a altura real dos números
  const ref = font.glyphs['0'];
  const refH = ref ? Math.max(...glyphContours(ref).flat().map((p) => p[1])) : font.resolution * 0.7;
  const scale = height / refH;
  const polys = [];
  let pen = 0;
  for (const ch of String(text)) {
    const g = font.glyphs[ch] || font.glyphs['?'];
    if (!g) continue;
    for (const c of glyphContours(g)) polys.push(c.map(([x, y]) => [(x + pen) * scale, y * scale]));
    pen += +g.ha;
  }
  if (!polys.length) return { polys, width: 0, height: 0 };
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of polys) for (const [x, y] of p) {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  return {
    polys: polys.map((p) => p.map(([x, y]) => [x - cx, y - cy])),
    width: maxX - minX,
    height: maxY - minY,
  };
}
