// Dividir por cor para produção: manchas de cor e as superfícies que separam uma peça da outra.
// Funções puras (sem manifold): o worker usa o resultado para cortar o modelo.

/** Direções espalhadas na esfera (espiral de Fibonacci). */
const DIRS = (() => {
  const out = [];
  const n = 400, g = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const z = 1 - (2 * i + 1) / n, r = Math.sqrt(1 - z * z);
    out.push([r * Math.cos(g * i), r * Math.sin(g * i), z]);
  }
  return out;
})();

/** Numera os vértices iguais (tolerância de 0,0001 mm) da sopa de triângulos. Devolve um id por canto. */
export function cornerIds(tris) {
  const n = tris.length / 3;
  const ids = new Int32Array(n);
  let size = 1;
  while (size < n * 2) size *= 2;
  const table = new Int32Array(size).fill(-1);
  const q = new Int32Array(tris.length);
  for (let i = 0; i < tris.length; i++) q[i] = Math.round(tris[i] * 1e4);
  let count = 0;
  const first = [];
  for (let i = 0; i < n; i++) {
    const x = q[i * 3], y = q[i * 3 + 1], z = q[i * 3 + 2];
    let h = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791));
    h = (h ^ (h >>> 15)) & (size - 1);
    for (;;) {
      const s = table[h];
      if (s < 0) { table[h] = i; ids[i] = count++; first.push(i); break; }
      if (q[s * 3] === x && q[s * 3 + 1] === y && q[s * 3 + 2] === z) { ids[i] = ids[s]; break; }
      h = (h + 1) & (size - 1);
    }
  }
  // Vértice numa posição (aceita 0,0001 mm de arredondamento), ou -1
  const look = (x, y, z) => {
    let h = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791));
    h = (h ^ (h >>> 15)) & (size - 1);
    for (;;) {
      const s = table[h];
      if (s < 0) return -1;
      if (q[s * 3] === x && q[s * 3 + 1] === y && q[s * 3 + 2] === z) return ids[s];
      h = (h + 1) & (size - 1);
    }
  };
  const find = (p) => {
    const r = p.map((v) => Math.round(v * 1e4));
    let id = look(r[0], r[1], r[2]);
    for (let a = -1; a <= 1 && id < 0; a++) for (let b = -1; b <= 1 && id < 0; b++) for (let c = -1; c <= 1 && id < 0; c++) id = look(r[0] + a, r[1] + b, r[2] + c);
    return id;
  };
  return { ids, count, find };
}

/**
 * Manchas da pintura: conjuntos conectados de triângulos da mesma cor. Manchas menores que `minArea` são
 * absorvidas pela vizinha com mais contato. Devolve { label (por triângulo), patches: [{ fil, area, ... }] }.
 * Cada mancha traz `dir` (a direção por onde uma peça embutida sairia) e `blocked` (fração da área que não olha para
 * essa direção: perto de 0 = dá para embutir por cima; alto = a mancha dá a volta na peça).
 */
export function findPatches(paint, minArea = 1) {
  const t = paint.tris, n = t.length / 9;
  const { ids, count, find } = cornerIds(t);
  // Lista de triângulos por vértice
  const start = new Int32Array(count + 1);
  for (let i = 0; i < ids.length; i++) start[ids[i] + 1]++;
  for (let i = 0; i < count; i++) start[i + 1] += start[i];
  const fill = start.slice(), list = new Int32Array(ids.length);
  for (let i = 0; i < ids.length; i++) list[fill[ids[i]]++] = (i / 3) | 0;

  const area = new Float64Array(n), nor = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const o = i * 9;
    const ux = t[o + 3] - t[o], uy = t[o + 4] - t[o + 1], uz = t[o + 5] - t[o + 2];
    const vx = t[o + 6] - t[o], vy = t[o + 7] - t[o + 1], vz = t[o + 8] - t[o + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    const l = Math.hypot(x, y, z);
    area[i] = l / 2;
    if (l > 0) { nor[i * 3] = x / l; nor[i * 3 + 1] = y / l; nor[i * 3 + 2] = z / l; }
  }

  // Junções em T da subdivisão da pintura: vértice de um triângulo no meio da aresta de outro. Só arestas sem par.
  const links = [];
  const pairs = new Map();
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) {
    const a = ids[i * 3 + k], b = ids[i * 3 + ((k + 1) % 3)], key = Math.min(a, b) * count + Math.max(a, b);
    if (pairs.has(key)) pairs.delete(key); else pairs.set(key, i * 3 + k);
  }
  const split = (i, p, q, deep) => {
    const m = p.map((v, k) => (v + q[k]) / 2), v = find(m);
    if (v < 0) return;
    links.push([i, v]);
    if (deep < 8) { split(i, p, m, deep + 1); split(i, m, q, deep + 1); }
  };
  for (const e of pairs.values()) {
    const i = (e / 3) | 0, k = e % 3, at = (c) => [t[i * 9 + c * 3], t[i * 9 + c * 3 + 1], t[i * 9 + c * 3 + 2]];
    split(i, at(k), at((k + 1) % 3), 0);
  }
  pairs.clear();

  const flood = (fil) => {
    const label = new Int32Array(n).fill(-1);
    const patches = [];
    const stack = new Int32Array(n);
    for (let s = 0; s < n; s++) {
      if (label[s] >= 0) continue;
      const id = patches.length, f = fil[s];
      let top = 0, a = 0, c = 0;
      stack[top++] = s; label[s] = id;
      while (top) {
        const i = stack[--top];
        a += area[i]; c++;
        for (let k = 0; k < 3; k++) {
          const v = ids[i * 3 + k];
          for (let q = start[v]; q < start[v + 1]; q++) {
            const j = list[q];
            if (label[j] < 0 && fil[j] === f) { label[j] = id; stack[top++] = j; }
          }
        }
      }
      patches.push({ fil: f, area: a, tris: c });
    }
    // Junta as manchas da mesma cor que se encostam numa junção em T
    const up = patches.map((_, i) => i);
    const root = (i) => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
    for (const [i, v] of links) for (let q = start[v]; q < start[v + 1]; q++) if (fil[list[q]] === fil[i]) up[root(label[list[q]])] = root(label[i]);
    const ren = new Map(), joined = [];
    patches.forEach((p, i) => {
      const r = root(i);
      if (!ren.has(r)) { ren.set(r, joined.length); joined.push({ fil: p.fil, area: 0, tris: 0 }); }
      const g = joined[ren.get(r)];
      g.area += p.area; g.tris += p.tris;
    });
    if (joined.length < patches.length) for (let i = 0; i < n; i++) label[i] = ren.get(root(label[i]));
    return { label, patches: joined };
  };

  // Absorve manchas pequenas, da menor para a maior, na vizinha com mais cantos em comum
  let fil = paint.fil.slice();
  let { label, patches } = flood(fil);
  let absorbed = 0;
  for (let round = 0; round < 4; round++) {
    const small = patches.map((p, i) => i).filter((i) => patches[i].area < minArea);
    if (!small.length || small.length === patches.length) break;
    const votes = new Map(small.map((i) => [i, new Map()]));
    for (let i = 0; i < n; i++) {
      const v = votes.get(label[i]);
      if (!v) continue;
      for (let k = 0; k < 3; k++) {
        const c = ids[i * 3 + k];
        for (let q = start[c]; q < start[c + 1]; q++) {
          const l = label[list[q]];
          if (l !== label[i]) v.set(l, (v.get(l) || 0) + (votes.has(l) ? 0.001 : 1));
        }
      }
    }
    const to = new Map();
    for (const [i, v] of votes) {
      let best = -1, bw = 0;
      for (const [l, w] of v) if (w > bw) { bw = w; best = l; }
      if (best >= 0) to.set(i, patches[best].fil);
    }
    if (!to.size) break;
    absorbed += to.size;
    for (let i = 0; i < n; i++) { const f = to.get(label[i]); if (f !== undefined) fil[i] = f; }
    ({ label, patches } = flood(fil));
  }

  // Vizinhança entre manchas (cantos em comum) e histograma das normais de cada uma
  for (const p of patches) { p.near = new Map(); p.hist = new Float64Array(DIRS.length); }
  for (let i = 0; i < n; i++) {
    const p = patches[label[i]];
    for (let k = 0; k < 3; k++) {
      const c = ids[i * 3 + k];
      for (let q = start[c]; q < start[c + 1]; q++) {
        const l = label[list[q]];
        if (l !== label[i]) p.near.set(l, (p.near.get(l) || 0) + 1);
      }
    }
  }
  const cache = new Map();
  const bin = (x, y, z) => {
    const key = (Math.round(x * 20) + 20) * 1681 + (Math.round(y * 20) + 20) * 41 + Math.round(z * 20) + 20;
    let b = cache.get(key);
    if (b === undefined) {
      let bd = -2;
      for (let d = 0; d < DIRS.length; d++) {
        const c = DIRS[d][0] * x + DIRS[d][1] * y + DIRS[d][2] * z;
        if (c > bd) { bd = c; b = d; }
      }
      cache.set(key, b);
    }
    return b;
  };
  for (let i = 0; i < n; i++) if (area[i] > 0) patches[label[i]].hist[bin(nor[i * 3], nor[i * 3 + 1], nor[i * 3 + 2])] += area[i];
  for (const p of patches) {
    let best = Infinity, bestDir = DIRS[0], bestLift = -Infinity;
    for (const v of DIRS) {
      let bad = 0, lift = 0;
      for (let d = 0; d < DIRS.length; d++) {
        const a = p.hist[d];
        if (!a) continue;
        const c = DIRS[d][0] * v[0] + DIRS[d][1] * v[1] + DIRS[d][2] * v[2];
        lift += a * c;
        if (c < 0.1) bad += a;
      }
      if (bad < best - p.area * 1e-6 || (bad <= best + p.area * 1e-6 && lift > bestLift)) { best = bad; bestDir = v; bestLift = lift; }
    }
    p.blocked = p.area ? best / p.area : 0;
    p.dir = bestDir;
    delete p.hist;
  }
  return { label, patches, fil, absorbed, corners: { ids, start, list, count } };
}

// --- Superfícies de separação --------------------------------------------------------

// Ponto mais próximo no triângulo (Ericson, RTCD 5.1.5), sem alocar: resultado em CP.
const CP = new Float64Array(3);
const ZERO = [0, 0, 0];
function closestPoint(px, py, pz, t, o) {
  const ax = t[o], ay = t[o + 1], az = t[o + 2];
  const abx = t[o + 3] - ax, aby = t[o + 4] - ay, abz = t[o + 5] - az;
  const acx = t[o + 6] - ax, acy = t[o + 7] - ay, acz = t[o + 8] - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  let v = 0, w = 0;
  if (!(d1 <= 0 && d2 <= 0)) {
    const bpx = apx - abx, bpy = apy - aby, bpz = apz - abz;
    const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
    const cpx = apx - acx, cpy = apy - acy, cpz = apz - acz;
    const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
    const vc = d1 * d4 - d3 * d2, vb = d5 * d2 - d1 * d6, va = d3 * d6 - d5 * d4;
    if (d3 >= 0 && d4 <= d3) v = 1;
    else if (vc <= 0 && d1 >= 0 && d3 <= 0) v = d1 / (d1 - d3);
    else if (d6 >= 0 && d5 <= d6) w = 1;
    else if (vb <= 0 && d2 >= 0 && d6 <= 0) w = d2 / (d2 - d6);
    else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { w = (d4 - d3) / ((d4 - d3) + (d5 - d6)); v = 1 - w; }
    else { const s = va + vb + vc; if (s > 0) { v = vb / s; w = vc / s; } }
  }
  CP[0] = ax + abx * v + acx * w; CP[1] = ay + aby * v + acy * w; CP[2] = az + abz * v + acz * w;
  return (px - CP[0]) ** 2 + (py - CP[1]) ** 2 + (pz - CP[2]) ** 2;
}

/** Ponto do triângulo `tris[o..o+8]` mais próximo de `p`: { p, d2 }. */
export function nearestOnTri(p, tris, o) {
  const d2 = closestPoint(p[0], p[1], p[2], tris, o);
  return { p: [CP[0], CP[1], CP[2]], d2 };
}

/**
 * Índice dos triângulos por região (células de `cell` mm pelo centro; os grandes ficam numa lista à parte).
 * `query(box, colunas)` devolve os que podem tocar a caixa; com `colunas`, ignora a altura.
 */
export function triIndex(count, corner, cell = 4) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  const c = new Float32Array(count * 3), big = [], isBig = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < 3; k++) {
      const a = corner(i, 0, k), b = corner(i, 1, k), d = corner(i, 2, k), mn = Math.min(a, b, d), mx = Math.max(a, b, d);
      if (mx - mn > cell) isBig[i] = 1;
      c[i * 3 + k] = (mn + mx) / 2;
      if (mn < lo[k]) lo[k] = mn;
      if (mx > hi[k]) hi[k] = mx;
    }
    if (isBig[i]) big.push(i);
  }
  const dim = [0, 1, 2].map((k) => Math.floor((hi[k] - lo[k]) / cell) + 1);
  const id = (i) => (Math.floor((c[i * 3] - lo[0]) / cell) * dim[1] + Math.floor((c[i * 3 + 1] - lo[1]) / cell)) * dim[2] + Math.floor((c[i * 3 + 2] - lo[2]) / cell);
  const start = new Int32Array(dim[0] * dim[1] * dim[2] + 1);
  for (let i = 0; i < count; i++) if (!isBig[i]) start[id(i) + 1]++;
  for (let i = 1; i < start.length; i++) start[i] += start[i - 1];
  const fill = start.slice(), list = new Int32Array(count - big.length);
  for (let i = 0; i < count; i++) if (!isBig[i]) list[fill[id(i)]++] = i;
  return {
    query(box, columns = false) {
      const a = [0, 1, 2].map((k) => Math.max(0, Math.floor((box.min[k] - lo[k]) / cell) - 1)), b = [0, 1, 2].map((k) => Math.min(dim[k] - 1, Math.floor((box.max[k] - lo[k]) / cell) + 1));
      if (columns) { a[2] = 0; b[2] = dim[2] - 1; }
      const out = big.slice();
      if (a[2] > b[2]) return out;
      for (let i = a[0]; i <= b[0]; i++) for (let j = a[1]; j <= b[1]; j++) {
        const r = (i * dim[1] + j) * dim[2];
        for (let q = start[r + a[2]]; q < start[r + b[2] + 1]; q++) out.push(list[q]);
      }
      return out;
    },
  };
}

/** Normal média de cada triângulo com os vizinhos do mesmo lado (células de `cell` mm), só para os que estão na caixa. */
function sideNormals(tris, mine, box, cell, near) {
  const listed = new Uint8Array(mine.length);
  const cells = [new Map(), new Map()];
  const cellOf = (o, k) => Math.floor((tris[o + k] + tris[o + 3 + k] + tris[o + 6 + k]) / 3 / cell);
  const key = (i, j, k) => (i + 4096) * 67108864 + (j + 4096) * 8192 + k + 4096;
  for (const i of near) {
    const o = i * 9;
    let off = false;
    for (let k = 0; k < 3; k++) {
      const a = Math.min(tris[o + k], tris[o + 3 + k], tris[o + 6 + k]), b = Math.max(tris[o + k], tris[o + 3 + k], tris[o + 6 + k]);
      if (b < box.min[k] - cell || a > box.max[k] + cell) off = true;
    }
    if (off) continue;
    listed[i] = 1;
    const ux = tris[o + 3] - tris[o], uy = tris[o + 4] - tris[o + 1], uz = tris[o + 5] - tris[o + 2], vx = tris[o + 6] - tris[o], vy = tris[o + 7] - tris[o + 1], vz = tris[o + 8] - tris[o + 2];
    const m = cells[mine[i] ? 1 : 0], id = key(cellOf(o, 0), cellOf(o, 1), cellOf(o, 2));
    let c = m.get(id);
    if (!c) m.set(id, (c = [0, 0, 0]));
    c[0] += uy * vz - uz * vy; c[1] += uz * vx - ux * vz; c[2] += ux * vy - uy * vx;
  }
  const sums = [new Map(), new Map()];
  // A média é feita só quando alguém pergunta (poucos pontos precisam dela)
  const get = (i) => {
    if (!(i >= 0) || !listed[i]) return undefined;
    const o = i * 9, s = mine[i] ? 1 : 0, ci = cellOf(o, 0), cj = cellOf(o, 1), ck = cellOf(o, 2), id = key(ci, cj, ck);
    let r = sums[s].get(id);
    if (!r) {
      r = [0, 0, 0];
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
        const q = cells[s].get(key(ci + a, cj + b, ck + c));
        if (q) { r[0] += q[0]; r[1] += q[1]; r[2] += q[2]; }
      }
      const l = Math.hypot(r[0], r[1], r[2]) || 1;
      r = [r[0] / l, r[1] / l, r[2] / l];
      sums[s].set(id, r);
    }
    return r;
  };
  return { get };
}

/**
 * Campo de separação de um conjunto de triângulos (mine[i] = 1) contra o resto da superfície, numa grade:
 * F > 0 onde o ponto pertence ao conjunto (o ponto da superfície mais próximo é dele), F < 0 no resto, em mm até a
 * superfície de separação. Essa superfície sai perpendicular à pele na divisa das cores e é lisa por dentro.
 * Com `depth`, o conjunto só vai até essa profundidade (embutido).
 * A conta só é feita dentro do modelo (`mesh`) e numa película de ~2 passos em volta; o resto da grade fica fora.
 */
export function separationField(tris, mine, box, h, { mesh, depth = null, loops = null, near, columns, owned = null, shift = 0 }) {
  // `shift` desloca a grade: duas peças com a mesma grade teriam faces coincidentes, que travam as booleanas
  const min = [0, 1, 2].map((k) => (Math.floor(box.min[k] / h) + ((0.382 + shift * (0.137 + 0.061 * k)) % 1)) * h);
  const dims = [0, 1, 2].map((k) => Math.ceil((box.max[k] - min[k]) / h) + 2);
  const [nx, ny, nz] = dims;
  const N = nx * ny * nz, sx = ny * nz, sy = nz;
  // Para cada nó e cada lado (0 = resto, 1 = conjunto): ponto da superfície mais próximo e distância²
  const Q = [new Float32Array(N * 3), new Float32Array(N * 3)];
  const D = [new Float32Array(N).fill(1e12), new Float32Array(N).fill(1e12)];
  const T1 = new Int32Array(N).fill(-1);
  const T = new Int32Array(N).fill(-1); // triângulo do resto mais próximo (diz com qual peça a divisa encosta)
  const reach = 1.8 * h, reach2 = reach * reach;
  const SLACK = 1e-4; // folga (mm²) do descarte rápido, bem acima do arredondamento
  let X0 = 0, X1 = 0, Y0 = 0, Y1 = 0, Z0 = 0, Z1 = 0; // caixa do triângulo inteiro (o splat pode estar num pedaço dele)
  const splat = (o, s, ax, ay, az, bx, by, bz, cx, cy, cz) => {
    // Triângulo grande: visita os nós por pedaços (a caixa de um triângulo comprido teria nós demais)
    const l = Math.max((ax - bx) ** 2 + (ay - by) ** 2 + (az - bz) ** 2, (bx - cx) ** 2 + (by - cy) ** 2 + (bz - cz) ** 2, (cx - ax) ** 2 + (cy - ay) ** 2 + (cz - az) ** 2);
    const x0 = Math.min(ax, bx, cx), x1 = Math.max(ax, bx, cx), y0 = Math.min(ay, by, cy), y1 = Math.max(ay, by, cy), z0 = Math.min(az, bz, cz), z1 = Math.max(az, bz, cz);
    const i0 = Math.max(0, Math.ceil((x0 - reach - min[0]) / h)), i1 = Math.min(nx - 1, Math.floor((x1 + reach - min[0]) / h));
    const j0 = Math.max(0, Math.ceil((y0 - reach - min[1]) / h)), j1 = Math.min(ny - 1, Math.floor((y1 + reach - min[1]) / h));
    const k0 = Math.max(0, Math.ceil((z0 - reach - min[2]) / h)), k1 = Math.min(nz - 1, Math.floor((z1 + reach - min[2]) / h));
    if (i0 > i1 || j0 > j1 || k0 > k1) return;
    if (l > 64 * h * h) {
      const px = (ax + bx) / 2, py = (ay + by) / 2, pz = (az + bz) / 2, qx = (bx + cx) / 2, qy = (by + cy) / 2, qz = (bz + cz) / 2, rx = (cx + ax) / 2, ry = (cy + ay) / 2, rz = (cz + az) / 2;
      splat(o, s, ax, ay, az, px, py, pz, rx, ry, rz); splat(o, s, px, py, pz, bx, by, bz, qx, qy, qz);
      splat(o, s, rx, ry, rz, qx, qy, qz, cx, cy, cz); splat(o, s, px, py, pz, qx, qy, qz, rx, ry, rz);
      return;
    }
    const q = Q[s], d = D[s], tn = s ? T1 : T;
    for (let i = i0; i <= i1; i++) {
      const x = min[0] + i * h, ex = x < X0 ? X0 - x : x > X1 ? x - X1 : 0;
      for (let j = j0; j <= j1; j++) {
        const y = min[1] + j * h, ey = y < Y0 ? Y0 - y : y > Y1 ? y - Y1 : 0, exy = ex * ex + ey * ey - SLACK;
        if (exy > reach2) continue;
        let a = i * sx + j * sy + k0;
        for (let k = k0; k <= k1; k++, a++) {
          // A caixa do triângulo já está mais longe do que o melhor até agora: não precisa da conta completa
          const z = min[2] + k * h, ez = z < Z0 ? Z0 - z : z > Z1 ? z - Z1 : 0, far = exy + ez * ez;
          if (far > reach2 || far > d[a]) continue;
          const e = closestPoint(x, y, z, tris, o);
          if (e < d[a] && e <= reach2) { d[a] = e; q[a * 3] = CP[0]; q[a * 3 + 1] = CP[1]; q[a * 3 + 2] = CP[2]; tn[a] = o / 9; }
        }
      }
    }
  };
  for (const i of near) {
    const o = i * 9;
    X0 = Math.min(tris[o], tris[o + 3], tris[o + 6]); X1 = Math.max(tris[o], tris[o + 3], tris[o + 6]);
    Y0 = Math.min(tris[o + 1], tris[o + 4], tris[o + 7]); Y1 = Math.max(tris[o + 1], tris[o + 4], tris[o + 7]);
    Z0 = Math.min(tris[o + 2], tris[o + 5], tris[o + 8]); Z1 = Math.max(tris[o + 2], tris[o + 5], tris[o + 8]);
    splat(o, mine[i] ? 1 : 0, tris[o], tris[o + 1], tris[o + 2], tris[o + 3], tris[o + 4], tris[o + 5], tris[o + 6], tris[o + 7], tris[o + 8]);
  }
  // Nós que interessam: dentro do modelo ou encostados na superfície (menos a borda da grade)
  const inside = insideNodes(mesh.positions, mesh.indices, { min, dims, h }, columns);
  // (costumam ser 10 a 30% da grade: a lista deles, em ordem, evita percorrer o resto)
  const use = new Uint8Array(N);
  let count = 0;
  for (let i = 1; i < nx - 1; i++) for (let j = 1; j < ny - 1; j++) for (let k = 1, a = i * sx + j * sy + 1; k < nz - 1; k++, a++) {
    if (inside[a] || D[0][a] < 1e11 || D[1][a] < 1e11) { use[a] = 1; count++; }
  }
  const L = new Int32Array(count), LI = new Uint16Array(count), LJ = new Uint16Array(count);
  for (let i = 1, n = 0; i < nx - 1; i++) for (let j = 1; j < ny - 1; j++) for (let k = 1, a = i * sx + j * sy + 1; k < nz - 1; k++, a++) {
    if (use[a]) { L[n] = a; LI[n] = i; LJ[n++] = j; }
  }
  // Espalha o ponto mais próximo pela grade (varreduras de ida e volta com os 26 vizinhos)
  const nb = [];
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
    if (i < 0 || (i === 0 && (j < 0 || (j === 0 && k < 0)))) nb.push(i * sx + j * sy + k);
  }
  for (let s = 0; s < 2; s++) {
    const q = Q[s], d = D[s], t = s ? T1 : T;
    for (let pass = 0; pass < 2; pass++) {
      const g = pass % 2 ? -1 : 1;
      const off = Int32Array.from(nb, (m) => g * m);
      for (let u = 0; u < count; u++) {
        const n = g > 0 ? u : count - 1 - u, a = L[n], i = LI[n], j = LJ[n];
        const x = min[0] + i * h, y = min[1] + j * h, z = min[2] + (a - i * sx - j * sy) * h;
        let best = d[a], from = -1;
        for (let e = 0; e < 13; e++) {
          const b = a + off[e];
          if (d[b] > 1e11) continue;
          const vx = q[b * 3] - x, vy = q[b * 3 + 1] - y, vz = q[b * 3 + 2] - z, c = vx * vx + vy * vy + vz * vz;
          if (c < best - 1e-9) { best = c; from = b; }
        }
        if (from >= 0) { d[a] = best; q[a * 3] = q[from * 3]; q[a * 3 + 1] = q[from * 3 + 1]; q[a * 3 + 2] = q[from * 3 + 2]; t[a] = t[from]; }
      }
    }
  }
  const nrm = sideNormals(tris, mine, box, Math.max(1, 3 * h), near);
  // Distância de cada nó ao plano mediador dos dois pontos mais próximos
  // Divisa numa quina para dentro (ex.: pescoço): tudo que fica atrás da quina está à mesma distância dos dois lados.
  // Ali quem decide é a bissetriz do ângulo, pelas normais das duas faces.
  const G = new Float32Array(N).fill(NaN);
  const [q0, q1] = Q, [d0, d1] = D;
  for (let u = 0; u < count; u++) {
    const a = L[u];
    if (d1[a] > 1e11) { G[a] = -1e3; continue; }
    if (d0[a] > 1e11) { G[a] = 1e3; continue; }
    const l = Math.hypot(q0[a * 3] - q1[a * 3], q0[a * 3 + 1] - q1[a * 3 + 1], q0[a * 3 + 2] - q1[a * 3 + 2]);
    let g = ((d0[a] - d1[a]) * l) / (2 * (l * l + 0.01 * h * h));
    const dist = Math.sqrt(Math.min(d0[a], d1[a]));
    const tie = 1 - l / (0.4 * dist + 1e-9);
    if (tie > 0) {
      const m0 = nrm.get(T[a]) || ZERO, m1 = nrm.get(T1[a]) || ZERO, i = LI[u], j = LJ[u], k = a - i * sx - j * sy;
      const x = min[0] + i * h - (q0[a * 3] + q1[a * 3]) / 2, y = min[1] + j * h - (q0[a * 3 + 1] + q1[a * 3 + 1]) / 2, z = min[2] + k * h - (q0[a * 3 + 2] + q1[a * 3 + 2]) / 2;
      g += Math.min(1, 2 * tie) * (x * (m0[0] - m1[0]) + y * (m0[1] - m1[1]) + z * (m0[2] - m1[2]));
    }
    G[a] = g;
  }
  if (loops) for (const loop of loops) flatten(G, loop, { min, dims, h, use, inside, d0, d1 });
  const strides = [sx, -sx, sy, -sy, 1, -1];
  blur(G, L, strides, 3 * h, 4);
  if (depth === null) { relax(G, { h, L, inside, d0, d1, strides }); blur(G, L, strides, 3 * h, 3); }
  if (owned) islands(G, { h, inside, use, d0, d1, T, T1, owned, strides: [sx, -sx, sy, -sy, 1, -1] });
  // Normaliza pela inclinação, para valer como distância em mm (a folga usa isso)
  const F = new Float32Array(N).fill(-1);
  for (let u = 0; u < count; u++) {
    const a = L[u];
    let f = G[a];
    if (Math.abs(f) < 4 * h) {
      // Derivada com os vizinhos que existem (perto da película falta um dos lados)
      const slope = (s) => { const p = G[a + s], q = G[a - s]; return p === p && q === q ? (p - q) / 2 : p === p ? p - f0 : q === q ? f0 - q : 0; };
      const f0 = f;
      const gx = slope(sx), gy = slope(sy), gz = slope(1);
      f /= Math.min(1.2, Math.max(0.2, Math.hypot(gx, gy, gz) / h));
    }
    if (depth !== null) f = Math.min(f, depth - Math.sqrt(d1[a]));
    F[a] = f;
  }
  // Distância até a pele, para saber quanto material há em volta de cada ponto
  const clear = new Float32Array(N);
  for (let a = 0; a < N; a++) clear[a] = Math.sqrt(Math.min(d0[a], d1[a]));
  return { F, min, dims, h, clear, inside };
}

/**
 * Malha fechada da região F > iso (marching tetrahedra, 6 tetraedros por cubo com diagonais que casam entre
 * cubos vizinhos, então o resultado é sempre uma variedade). A borda da grade conta como fora.
 */
export function isoMesh({ F, min, dims, h }, iso = 0) {
  const [nx, ny, nz] = dims, sx = ny * nz, sy = nz;
  const N = nx * ny * nz;
  // 1 = nó dentro (a borda da grade fica fora). A conta é em 64 bits, como nas interpolações
  const inn = new Uint8Array(N);
  for (let i = 1; i < nx - 1; i++) for (let j = 1; j < ny - 1; j++) for (let k = 1, a = i * sx + j * sy + 1; k < nz - 1; k++, a++) if (F[a] - iso > 0) inn[a] = 1;
  const val = (i, j, k) => { const v = i === 0 || j === 0 || k === 0 || i === nx - 1 || j === ny - 1 || k === nz - 1 ? -h : F[i * sx + j * sy + k] - iso; return v === 0 ? -1e-6 : v; };
  let pos = new Float32Array(1 << 16), idx = new Uint32Array(1 << 17), np = 0, ni = 0;
  // Vértice em cada aresta (nó × direção); só duas fatias da grade por vez: a do cubo e a seguinte
  let here = new Int32Array(sx * 8).fill(-1), ahead = new Int32Array(sx * 8).fill(-1);
  // Cantos do cubo em ordem binária (x = 4, y = 2, z = 1); cada tetraedro segue um caminho 0 → 7
  const TETS = [[0, 4, 6, 7], [0, 6, 2, 7], [0, 2, 3, 7], [0, 3, 1, 7], [0, 1, 5, 7], [0, 5, 4, 7]];
  // Para cada tetraedro e cada combinação de cantos dentro/fora, as faces já na orientação certa
  const CASES = TETS.map((T) => Array.from({ length: 16 }, (_, m) => {
    const inn = [], out = [];
    for (let e = 0; e < 4; e++) (m & (1 << e) ? inn : out).push(e);
    if (!inn.length || !out.length) return [];
    const order = [...inn, ...out];
    let odd = false;
    for (let a = 0; a < 4; a++) for (let b = a + 1; b < 4; b++) if (order[a] > order[b]) odd = !odd;
    const t = order.map((e) => T[e]);
    const P = inn.length === 1 ? [[0, 1], [0, 2], [0, 3]] : inn.length === 3 ? [[0, 3], [1, 3], [2, 3]] : [[0, 2], [0, 3], [1, 3], [0, 2], [1, 3], [1, 2]];
    const list = P.map(([a, b]) => [t[a], t[b]]);
    if (odd) for (let q = 0; q < list.length; q += 3) [list[q + 1], list[q + 2]] = [list[q + 2], list[q + 1]];
    return list.flat();
  }));
  const v = new Float64Array(8);
  let ci = 0, cj = 0, ck = 0;
  const point = (a, b) => {
    if (a > b) { const t = a; a = b; b = t; }
    const ai = ci + (a >> 2), aj = cj + ((a >> 1) & 1), ak = ck + (a & 1);
    const slab = a >> 2 ? ahead : here, key = (aj * sy + ak) * 8 + (b ^ a);
    let id = slab[key];
    if (id < 0) {
      const t = Math.min(0.98, Math.max(0.02, v[a] / (v[a] - v[b])));
      const e = b ^ a;
      id = np / 3;
      if (np + 3 > pos.length) { const p = new Float32Array(pos.length * 2); p.set(pos); pos = p; }
      pos[np++] = min[0] + (ai + (e >> 2) * t) * h; pos[np++] = min[1] + (aj + ((e >> 1) & 1) * t) * h; pos[np++] = min[2] + (ak + (e & 1) * t) * h;
      slab[key] = id;
    }
    return id;
  };
  for (ci = 0; ci < nx - 1; ci++) {
    for (cj = 0; cj < ny - 1; cj++) {
      const n0 = ci * sx + cj * sy, n1 = n0 + sy, n2 = n0 + sx, n3 = n2 + sy;
      let c = inn[n0] + inn[n1] + inn[n2] + inn[n3];
      for (ck = 0; ck < nz - 1; ck++) {
        const next = inn[n0 + ck + 1] + inn[n1 + ck + 1] + inn[n2 + ck + 1] + inn[n3 + ck + 1], sum = c + next;
        c = next;
        if (sum === 0 || sum === 8) continue;
        for (let e = 0; e < 8; e++) v[e] = val(ci + (e >> 2), cj + ((e >> 1) & 1), ck + (e & 1));
        for (let q = 0; q < 6; q++) {
          const T = TETS[q];
          const list = CASES[q][(v[T[0]] > 0) | ((v[T[1]] > 0) << 1) | ((v[T[2]] > 0) << 2) | ((v[T[3]] > 0) << 3)];
          if (ni + list.length > idx.length) { const p = new Uint32Array(idx.length * 2); p.set(idx); idx = p; }
          for (let e = 0; e < list.length; e += 2) idx[ni++] = point(list[e], list[e + 1]);
        }
      }
    }
    const old = here;
    here = ahead;
    ahead = old.fill(-1);
  }
  return { positions: pos.slice(0, np), indices: idx.slice(0, ni) };
}

/** Quais nós da grade estão dentro da malha (paridade dos cruzamentos de cada coluna em Z). */
export function insideNodes(P, I, { min, dims, h }, list) {
  const [nx, ny, nz] = dims;
  const cols = new Map();
  const jx = h * 1.7e-4, jy = h * 1.1e-4; // evita acertar exatamente arestas e vértices
  for (const e of list) {
    const t = e * 3;
    const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
    const ax = P[a], ay = P[a + 1], bx = P[b], by = P[b + 1], cx = P[c], cy = P[c + 1];
    const i0 = Math.max(0, Math.ceil((Math.min(ax, bx, cx) - min[0] - jx) / h)), i1 = Math.min(nx - 1, Math.floor((Math.max(ax, bx, cx) - min[0] - jx) / h));
    const j0 = Math.max(0, Math.ceil((Math.min(ay, by, cy) - min[1] - jy) / h)), j1 = Math.min(ny - 1, Math.floor((Math.max(ay, by, cy) - min[1] - jy) / h));
    if (i0 > i1 || j0 > j1) continue;
    const det = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    if (Math.abs(det) < 1e-14) continue;
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const x = min[0] + i * h + jx, y = min[1] + j * h + jy;
      const v = ((x - ax) * (cy - ay) - (cx - ax) * (y - ay)) / det, w = ((bx - ax) * (y - ay) - (x - ax) * (by - ay)) / det;
      if (v < 0 || w < 0 || v + w > 1) continue;
      const key = i * ny + j;
      let l = cols.get(key);
      if (!l) cols.set(key, (l = []));
      l.push(P[a + 2] + v * (P[b + 2] - P[a + 2]) + w * (P[c + 2] - P[a + 2]));
    }
  }
  const out = new Uint8Array(nx * ny * nz);
  for (const [key, zs] of cols) {
    zs.sort((p, q) => p - q);
    for (let q = 0; q + 1 < zs.length; q += 2) {
      const k0 = Math.max(0, Math.ceil((zs[q] - min[2]) / h)), k1 = Math.min(nz - 1, Math.floor((zs[q + 1] - min[2]) / h));
      if (k0 <= k1) out.fill(1, key * nz + k0, key * nz + k1 + 1);
    }
  }
  return out;
}

/** O conjunto chega, por dentro do modelo, até a borda da grade? (então a grade está pequena demais) */
export function touchesBorder({ F, dims }, inside) {
  const [nx, ny, nz] = dims;
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
    const edge = i < 2 || j < 2 || i > nx - 3 || j > ny - 3;
    for (let k = 0; k < nz; k += edge || k < 1 || k > nz - 3 ? 1 : Math.max(1, nz - 4)) {
      const a = (i * ny + j) * nz + k;
      if (inside[a] && F[a] > 0) return true;
    }
  }
  return false;
}

/**
 * Divisas da peça com cada vizinha (`partnerOf(ponto, normal, passo)` diz qual é; null = divisa que não é desta peça): direção por onde a peça sai, fração da divisa
 * que impediria isso (`blocked`) e os pontos da divisa, do mais longe da pele para o mais perto (candidatos a pino).
 */
export function interfaces({ F, min, dims, h, clear, inside }, partnerOf) {
  const [, ny, nz] = dims, sx = ny * nz, sy = nz;
  const by = new Map();
  for (let i = 1; i < dims[0] - 1; i++) for (let j = 1; j < ny - 1; j++) for (let k = 1; k < nz - 1; k++) {
    const a = i * sx + j * sy + k;
    if (!inside[a] || Math.abs(F[a]) > 0.6 * h) continue;
    const gx = F[a + sx] - F[a - sx], gy = F[a + sy] - F[a - sy], gz = F[a + 1] - F[a - 1];
    const l = Math.hypot(gx, gy, gz);
    if (l < 1e-6) continue;
    const p = [min[0] + i * h, min[1] + j * h, min[2] + k * h], n = [gx / l, gy / l, gz / l];
    const id = partnerOf(p, n, 1.6 * h);
    if (id === null) continue;
    let g = by.get(id);
    if (!g) by.set(id, (g = []));
    g.push({ p, n, c: clear[a] });
  }
  const out = [];
  for (const [partner, pts] of by) {
    const hist = new Map();
    const step = Math.max(1, Math.floor(pts.length / 3000));
    let total = 0;
    for (let i = 0; i < pts.length; i += step) {
      const key = pts[i].n.map((x) => Math.round(x * 8)).join();
      const e = hist.get(key);
      if (e) e.w++; else hist.set(key, { n: pts[i].n, w: 1 });
      total++;
    }
    let best = null;
    for (const v of DIRS) {
      let bad = 0, lift = 0;
      for (const { n, w } of hist.values()) {
        const c = n[0] * v[0] + n[1] * v[1] + n[2] * v[2];
        lift += w * c;
        if (c < -0.15) bad += w;
      }
      if (!best || bad < best.bad || (bad === best.bad && lift > best.lift)) best = { bad, lift, v };
    }
    pts.sort((a, b) => b.c - a.c);
    out.push({ partner, dir: best.v, blocked: best.bad / total, area: pts.length * h * h / 1.2, pts });
  }
  return out;
}

/**
 * Contornos onde o conjunto (mine[i] = 1) encosta no resto, com o plano que melhor passa por cada um. `res` é o quanto
 * o contorno foge do plano (95% dos pontos) e `ext` o raio; a normal aponta para o lado do conjunto.
 */
export function borderLoops(tris, { ids, start, list, count }, mine) {
  const kind = new Uint8Array(count); // 1 = toca o conjunto, 2 = toca o resto, 3 = divisa
  for (let c = 0; c < ids.length; c++) kind[ids[c]] |= mine[(c / 3) | 0] ? 1 : 2;
  const seen = new Uint8Array(count);
  const at = (v) => { const t = list[start[v]]; for (let k = 0; k < 3; k++) if (ids[t * 3 + k] === v) return [tris[t * 9 + k * 3], tris[t * 9 + k * 3 + 1], tris[t * 9 + k * 3 + 2]]; return null; };
  const out = [];
  for (let s = 0; s < count; s++) {
    if (kind[s] !== 3 || seen[s]) continue;
    const pts = [], toward = [0, 0, 0], queue = [s];
    seen[s] = 1;
    while (queue.length) {
      const v = queue.pop(), p = at(v);
      pts.push(p);
      for (let q = start[v]; q < start[v + 1]; q++) {
        const t = list[q];
        const g = mine[t] ? 1 : -1;
        for (let k = 0; k < 3; k++) {
          toward[k] += g * ((tris[t * 9 + k] + tris[t * 9 + 3 + k] + tris[t * 9 + 6 + k]) / 3 - p[k]);
          const w = ids[t * 3 + k];
          if (kind[w] === 3 && !seen[w]) { seen[w] = 1; queue.push(w); }
        }
      }
    }
    if (pts.length < 6) continue;
    const c = [0, 1, 2].map((k) => pts.reduce((a, p) => a + p[k], 0) / pts.length);
    // Normal do plano: a direção com menor variação, refinada a partir da melhor da esfera
    const cov = new Float64Array(9);
    for (const p of pts) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) cov[i * 3 + j] += (p[i] - c[i]) * (p[j] - c[j]);
    const spread = (v) => { let e = 0; for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) e += v[i] * v[j] * cov[i * 3 + j]; return e; };
    let n = DIRS[0], e = Infinity;
    for (const v of DIRS) { const x = spread(v); if (x < e) { e = x; n = v; } }
    for (let r = 0.08; r > 1e-4; r /= 2) for (let pass = 0; pass < 3; pass++) for (let k = 0; k < 3; k++) for (const g of [r, -r]) {
      const v = n.slice(); v[k] += g;
      const l = Math.hypot(...v), u = v.map((x) => x / l), x = spread(u);
      if (x < e) { e = x; n = u; }
    }
    if (n[0] * toward[0] + n[1] * toward[1] + n[2] * toward[2] < 0) n = n.map((x) => -x);
    const off = pts.map((p) => Math.abs((p[0] - c[0]) * n[0] + (p[1] - c[1]) * n[1] + (p[2] - c[2]) * n[2])).sort((a, b) => a - b);
    let ext = 0;
    for (const p of pts) ext = Math.max(ext, Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]));
    out.push({ c, n, res: off[Math.floor(off.length * 0.95)], ext, points: pts.length });
  }
  return out;
}

/**
 * Divisa plana: quando o contorno entre duas peças cabe num plano (um pescoço, a base de uma torre), troca a divisa
 * funda em cone por esse plano: a face fica chata, deita na mesa e recebe pino. Perto da pele a divisa continua seguindo
 * o contorno das cores. Só vale se a troca não tirar pele de nenhuma das duas peças.
 */
function flatten(G, { c, n, res, ext }, { min, dims, h, use, inside, d0, d1 }) {
  if (ext < 1.5 || res > Math.max(0.6, ext * 0.08)) return false;
  const [nx, ny, nz] = dims, sx = ny * nz, sy = nz;
  const plane = (a) => {
    const i = (a / sx) | 0, j = ((a % sx) / nz) | 0, k = a % nz;
    return (min[0] + i * h - c[0]) * n[0] + (min[1] + j * h - c[1]) * n[1] + (min[2] + k * h - c[2]) * n[2];
  };
  const wrong = (a) => inside[a] && use[a] && (G[a] > 0) !== (plane(a) > 0);
  const lip = Math.max(0.8, res * 1.5), dirs = [sx, -sx, sy, -sy, 1, -1];
  const mark = new Uint8Array(G.length);
  let changed = false;
  const lo = [0, 1, 2].map((k) => Math.max(1, Math.floor((c[k] - ext - min[k]) / h))), hi = [0, 1, 2].map((k) => Math.min(dims[k] - 2, Math.ceil((c[k] + ext - min[k]) / h)));
  for (let i = lo[0]; i <= hi[0]; i++) for (let j = lo[1]; j <= hi[1]; j++) for (let k = lo[2]; k <= hi[2]; k++) {
    const s = i * sx + j * sy + k;
    if (mark[s] || !wrong(s) || Math.abs(plane(s)) > 1.5 * h) continue;
    const comp = [s];
    mark[s] = 1;
    let bad = false;
    for (let q = 0; q < comp.length; q++) {
      const a = comp[q];
      // Pele da própria peça do lado errado do plano: trocar ali cortaria um pedaço dela
      if ((G[a] > 0 ? d1[a] : d0[a]) < (1.2 * h) ** 2 && Math.abs(plane(a)) > res + 1) bad = true;
      for (const o of dirs) { const b = a + o; if (!mark[b] && wrong(b)) { mark[b] = 1; comp.push(b); } }
    }
    if (bad) continue;
    // Alarga 3 passos, para a divisa nova ter vizinhos dos dois lados
    let ring = comp.slice();
    for (let r = 0; r < 3; r++) {
      const next = [];
      for (const a of ring) for (const o of dirs) { const b = a + o; if (!mark[b] && use[b]) { mark[b] = 1; next.push(b); comp.push(b); } }
      ring = next;
    }
    for (const a of comp) {
      const d = Math.sqrt(Math.min(d0[a], d1[a]));
      const t = Math.min(1, Math.max(0, (d - lip * 0.5) / lip)), w = t * t * (3 - 2 * t);
      G[a] = (1 - w) * G[a] + w * plane(a);
    }
    changed = true;
  }
  return changed;
}

/**
 * Furo de pino na divisa, conferido por amostras: o cilindro (raio `r`, meio comprimento `half`, eixo `dir`, centro `p`)
 * tem de ficar todo dentro do material, com cada metade na peça certa. `owner(ponto)` diz de qual peça é o ponto (null =
 * fora do modelo); `busy(ponto)` avisa quando já há outro furo ali.
 */
export function holeFits(owner, busy, self, partner, p, dir, r, half, step = 0.5) {
  const ref = Math.abs(dir[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const cr = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const u0 = cr(ref, dir), l = Math.hypot(...u0), u = u0.map((x) => x / l), v = cr(dir, u);
  const steps = Math.ceil((2 * half) / step);
  for (let s = 0; s <= steps; s++) {
    const t = -half + (2 * half * s) / steps;
    for (const ring of [0, r * 0.6, r]) for (let e = 0; e < (ring ? 12 : 1); e++) {
      const a = (e * Math.PI) / 6, cu = ring * Math.cos(a), cv = ring * Math.sin(a);
      const x = p.map((c, k) => c + dir[k] * t + u[k] * cu + v[k] * cv);
      const o = owner(x);
      if (o !== self && o !== partner) return false;
      // Longe da divisa, só a peça daquele lado (senão o furo sai pela lateral da divisa)
      if (Math.abs(t) > half * 0.4 && o !== (t > 0 ? self : partner)) return false;
      if (busy(x)) return false;
    }
  }
  return true;
}

/**
 * Pedaço de um lado que ficou ilhado dentro do outro, sem pele própria (não dá para montar): troca de lado.
 * `owned(triângulo)` diz se a pele daquele triângulo ainda conta (a das peças já retiradas não conta).
 */
function islands(G, { h, inside, use, d0, d1, T, T1, owned, strides }) {
  const seen = new Uint8Array(G.length);
  const skin2 = (1.6 * h) ** 2;
  for (let s = 0; s < G.length; s++) {
    if (seen[s] || !inside[s] || !use[s]) continue;
    const side = G[s] > 0, comp = [s];
    let skin = 0;
    seen[s] = 1;
    for (let q = 0; q < comp.length; q++) {
      const a = comp[q];
      if (side ? d1[a] < skin2 && d1[a] <= d0[a] && owned(T1[a]) : d0[a] < skin2 && d0[a] <= d1[a] && owned(T[a])) skin++;
      for (const o of strides) { const b = a + o; if (!seen[b] && inside[b] && use[b] && (G[b] > 0) === side) { seen[b] = 1; comp.push(b); } }
    }
    if (skin * h * h < 1.5) for (const a of comp) G[a] = side ? -0.5 * h : 0.5 * h;
  }
}

/** Média com os vizinhos da grade, perto da divisa: tira os degraus dos triângulos e da grade. */
function blur(G, L, strides, lim, passes) {
  const [s0, s1, s2, s3, s4, s5] = strides, far = lim * 3;
  const list = L.filter((a) => Math.abs(G[a]) < lim * 1.5);
  const next = new Float32Array(list.length);
  for (let pass = 0; pass < passes; pass++) {
    for (let q = 0; q < list.length; q++) {
      const a = list[q];
      let s = 2 * G[a], w = 2, v = G[a + s0];
      // (nó fora de uso vale NaN: a comparação já o descarta)
      if (Math.abs(v) < far) { s += v; w++; }
      v = G[a + s1]; if (Math.abs(v) < far) { s += v; w++; }
      v = G[a + s2]; if (Math.abs(v) < far) { s += v; w++; }
      v = G[a + s3]; if (Math.abs(v) < far) { s += v; w++; }
      v = G[a + s4]; if (Math.abs(v) < far) { s += v; w++; }
      v = G[a + s5]; if (Math.abs(v) < far) { s += v; w++; }
      next[q] = s / w;
    }
    for (let q = 0; q < list.length; q++) G[list[q]] = next[q];
  }
}

/**
 * Alisa a divisa por dentro, mantendo-a presa no contorno das cores: difusão numa faixa em volta dela (tende à
 * superfície de menor área que passa pelo contorno). Tira ondulações de até uns 2 mm.
 */
function relax(G, { h, L, inside, d0, d1, strides }, passes = 60) {
  const lim = 4 * h, skin2 = h * h;
  const [s0, s1, s2, s3, s4, s5] = strides;
  const band = L.filter((a) => inside[a] && Math.abs(G[a]) < 2.5 * lim && Math.min(d0[a], d1[a]) > skin2);
  for (let u = 0; u < L.length; u++) { const a = L[u]; G[a] = Math.max(-lim, Math.min(lim, G[a])); }
  const next = new Float32Array(band.length);
  for (let pass = 0; pass < passes; pass++) {
    for (let q = 0; q < band.length; q++) {
      const a = band[q];
      const all = G[a] + G[a + s0] + G[a + s1] + G[a + s2] + G[a + s3] + G[a + s4] + G[a + s5];
      if (all === all) { next[q] = all / 7; continue; }
      // Falta algum vizinho (NaN): média só com os que existem
      let s = G[a], w = 1;
      for (let e = 0; e < 6; e++) { const v = G[a + strides[e]]; if (v === v) { s += v; w++; } }
      next[q] = s / w;
    }
    for (let q = 0; q < band.length; q++) G[band[q]] = next[q];
  }
}
