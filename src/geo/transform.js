/**
 * Transformações de peças (escala, giro, deitar na face, organizar na mesa).
 * Funções puras: recebem dados de peça ({ positions, indices, paint }) e devolvem dados novos.
 * Matrizes 4×4 coluna-maior (mesma convenção de transformPoints).
 */
import { bbox, transformPoints, translatePoints, isMirror, flipIndices, flipTris } from './mesh.js';

export const identity = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
export const scaleMatrix = (sx, sy, sz) => [sx, 0, 0, 0, 0, sy, 0, 0, 0, 0, sz, 0, 0, 0, 0, 1];

/** Giro de `deg` graus em torno do eixo 0 (X), 1 (Y) ou 2 (Z). */
export function rotationMatrix(axis, deg) {
  const a = (deg * Math.PI) / 180;
  const c = Math.round(Math.cos(a) * 1e12) / 1e12, s = Math.round(Math.sin(a) * 1e12) / 1e12;
  if (axis === 0) return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1];
  if (axis === 1) return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1];
  return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

/** Giro que leva o vetor unitário `n` para baixo (0, 0, -1). Fórmula de Rodrigues. */
export function alignDownMatrix(n) {
  const l = Math.hypot(n[0], n[1], n[2]) || 1;
  const a = [n[0] / l, n[1] / l, n[2] / l];
  const b = [0, 0, -1];
  const v = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const c = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  if (c > 1 - 1e-9) return identity();
  if (c < -1 + 1e-9) return rotationMatrix(0, 180); // já aponta para cima: vira de ponta-cabeça
  const k = 1 / (1 + c);
  // R = I + [v]x + [v]x² · k  (linha-maior abaixo, convertida para coluna-maior)
  const r = [
    1 - k * (v[1] * v[1] + v[2] * v[2]), -v[2] + k * v[0] * v[1], v[1] + k * v[0] * v[2],
    v[2] + k * v[0] * v[1], 1 - k * (v[0] * v[0] + v[2] * v[2]), -v[0] + k * v[1] * v[2],
    -v[1] + k * v[0] * v[2], v[0] + k * v[1] * v[2], 1 - k * (v[0] * v[0] + v[1] * v[1]),
  ];
  return [r[0], r[3], r[6], 0, r[1], r[4], r[7], 0, r[2], r[5], r[8], 0, 0, 0, 0, 1];
}

/**
 * Aplica a matriz em torno do centro da peça e devolve a peça apoiada na mesa (Z mínimo = 0)
 * no mesmo lugar em X/Y. Pintura acompanha; espelhamento inverte a ordem dos triângulos.
 */
export function applyAroundCenter(part, m) {
  const b = bbox(part.positions);
  const cx = (b.min[0] + b.max[0]) / 2, cy = (b.min[1] + b.max[1]) / 2, cz = (b.min[2] + b.max[2]) / 2;
  const tx = (arr) => translatePoints(transformPoints(translatePoints(arr, -cx, -cy, -cz), m), cx, cy, cz);
  let positions = tx(part.positions);
  let indices = part.indices;
  let paint = part.paint ? { tris: tx(part.paint.tris), fil: part.paint.fil } : null;
  if (isMirror(m)) {
    indices = flipIndices(indices);
    if (paint) paint = { tris: flipTris(paint.tris), fil: paint.fil };
  }
  const nb = bbox(positions);
  const dz = -nb.min[2];
  positions = translatePoints(positions, 0, 0, dz);
  if (paint) paint = { tris: translatePoints(paint.tris, 0, 0, dz), fil: paint.fil };
  return { positions, indices, paint };
}

/**
 * Gira um conjunto de peças juntas (matriz de giro `m`, sem espelho) em torno do ponto `c` e desce o conjunto
 * inteiro até a mesa (Z mínimo do conjunto = 0): peças montadas entre si continuam montadas.
 * Devolve os dados novos ({ positions, indices, paint }) na mesma ordem.
 */
export function rotateGroup(parts, m, c) {
  const tx = (arr) => translatePoints(transformPoints(translatePoints(arr, -c[0], -c[1], -c[2]), m), c[0], c[1], c[2]);
  const out = parts.map((p) => ({
    positions: tx(p.positions), indices: p.indices,
    paint: p.paint ? { tris: tx(p.paint.tris), fil: p.paint.fil } : null,
  }));
  let zmin = Infinity;
  for (const o of out) zmin = Math.min(zmin, bbox(o.positions).min[2]);
  return out.map((o) => movePart(o, 0, 0, -zmin));
}

/** Move a peça (pintura junto). */
export function movePart(part, dx, dy, dz) {
  return {
    positions: translatePoints(part.positions, dx, dy, dz),
    indices: part.indices,
    paint: part.paint ? { tris: translatePoints(part.paint.tris, dx, dy, dz), fil: part.paint.fil } : null,
  };
}

/**
 * Grade de encaixe: quanto mover (`d`) para o ponto `min` (canto da seleção) andar `d` e cair num múltiplo de `step`.
 * step <= 0 = sem grade.
 */
export function snapDelta(min, d, step) {
  if (!(step > 0)) return d;
  return Math.round((min + d) / step) * step - min;
}

/** Posições das linhas da grade dentro de [-half, half], múltiplos de `step` a partir do centro. */
export function gridLines(half, step) {
  const out = [];
  const n = Math.floor(half / step + 1e-9);
  for (let k = -n; k <= n; k++) out.push(k * step);
  return out;
}

// --- Mesas da cena -----------------------------------------------------------------------
// As mesas ficam numa grade de PLATE_COLS colunas, com PLATE_GAP mm entre elas: a mesa 0 é centrada na
// origem, a 1 à direita dela, a 2 embaixo da 0 (Y negativo), e assim por diante. Toda conta de "em que
// mesa está" passa por aqui (organizar, dividir por cor, exportar e o desenho da vista).
export const PLATE_COLS = 2;
export const PLATE_GAP = 20;

/** Centro [x, y] da mesa `k` (0, 1, 2...) na cena. */
export function plateCenter(k, bed) {
  return [(k % PLATE_COLS) * (bed[0] + PLATE_GAP), -Math.floor(k / PLATE_COLS) * (bed[1] + PLATE_GAP)];
}

/** Número da mesa cuja área (com metade do vão em volta) contém o ponto (x, y), ou -1 se fica fora da grade. */
export function plateIndexAt(x, y, bed) {
  const c = Math.round(x / (bed[0] + PLATE_GAP));
  const r = Math.round(-y / (bed[1] + PLATE_GAP));
  if (c < 0 || c >= PLATE_COLS || r < 0) return -1;
  return r * PLATE_COLS + c;
}

/** Mesa em que a peça está (pelo centro da caixa), ou -1. */
export function plateOf(part, bed) {
  const b = bbox(part.positions);
  return plateIndexAt((b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, bed);
}

/**
 * Organiza peças em fileiras na mesa `firstPlate` (a 0 é centrada na origem). Peças que não cabem vão
 * para as mesas seguintes da grade (plateCenter). Gira 90° em Z as peças mais compridas em Y, para as fileiras
 * ficarem baixas e caber mais por mesa. `gap` = espaço entre peças; `margin` = distância da borda da mesa.
 * Devolve { parts: [dados novos], plates }.
 */
export function arrangeOnBed(parts, bed, gap = 5, allowRotate = true, firstPlate = 0, margin = gap) {
  const prepared = parts.map((p) => {
    let data = p;
    let b = bbox(p.positions);
    if (allowRotate && b.size[1] > b.size[0] * 1.05 && b.size[1] <= bed[0]) {
      data = applyAroundCenter(p, rotationMatrix(2, 90));
      b = bbox(data.positions);
    }
    return { data, b };
  });
  const order = prepared.map((_, i) => i).sort((i, j) => prepared[j].b.size[1] - prepared[i].b.size[1]);
  const out = new Array(parts.length);
  let plate = 0, x = margin, y = margin, rowH = 0;
  for (const i of order) {
    const { data, b } = prepared[i];
    const w = b.size[0], d = b.size[1];
    if (x + w + margin > bed[0] && x > margin) { x = margin; y += rowH + gap; rowH = 0; }
    if (y + d + margin > bed[1] && y > margin) { plate++; x = margin; y = margin; rowH = 0; }
    const [cx, cy] = plateCenter(firstPlate + plate, bed);
    out[i] = movePart(data, cx + x - bed[0] / 2 - b.min[0], cy + y - bed[1] / 2 - b.min[1], -b.min[2]);
    x += w + gap;
    rowH = Math.max(rowH, d);
  }
  return { parts: out, plates: plate + 1 };
}

/**
 * Quantas mesas as peças já ocupam (a maior mesa com peça + 1; peça fora da grade conta como mesa 0).
 * Serve para colocar peças novas nas mesas seguintes, sem cair em cima das que já existem.
 */
export function platesUsed(parts, bed) {
  let n = 0;
  for (const p of parts) n = Math.max(n, Math.max(0, plateOf(p, bed)) + 1);
  return n;
}

/**
 * Organiza as peças com uma mesa (ou mais, se não couber) para cada filamento, em ordem de
 * filamento, a partir da mesa `firstPlate`. Cada peça precisa de `filament`.
 * Devolve { parts: [dados novos, na mesma ordem], plates, byFilament: [{ filament, plates }] }.
 */
export function arrangeByFilament(parts, bed, gap = 5, firstPlate = 0, margin = gap) {
  const groups = new Map();
  parts.forEach((p, i) => {
    const f = p.filament ?? 1;
    if (!groups.has(f)) groups.set(f, []);
    groups.get(f).push(i);
  });
  const out = new Array(parts.length);
  const byFilament = [];
  let plate = firstPlate;
  for (const f of [...groups.keys()].sort((a, b) => a - b)) {
    const idx = groups.get(f);
    const r = arrangeOnBed(idx.map((i) => parts[i]), bed, gap, true, plate, margin);
    idx.forEach((i, k) => { out[i] = r.parts[k]; });
    byFilament.push({ filament: f, plates: r.plates });
    plate += r.plates;
  }
  return { parts: out, plates: plate - firstPlate, byFilament };
}
