// Utilitários de malha sem dependências (usados na página e no worker).
//
// Malha:   { positions: Float32Array (x,y,z...), indices: Uint32Array (a,b,c...) }
// Pintura: { tris: Float32Array (9 números por triângulo), fil: Uint8Array (filamento 1..N) }
//          É uma cópia colorida da superfície, independente da topologia da malha.

/** Junta vértices repetidos (ex.: STL) usando uma grade de tolerância. */
export function weld(flatPositions, tol = 1e-4) {
  const map = new Map();
  const out = [];
  const tris = flatPositions.length / 9;
  const indices = [];
  const inv = 1 / tol;
  for (let i = 0; i < flatPositions.length; i += 3) {
    const x = flatPositions[i], y = flatPositions[i + 1], z = flatPositions[i + 2];
    const key = `${Math.round(x * inv)}_${Math.round(y * inv)}_${Math.round(z * inv)}`;
    let idx = map.get(key);
    if (idx === undefined) {
      idx = out.length / 3;
      out.push(x, y, z);
      map.set(key, idx);
    }
    indices.push(idx);
  }
  return cleanTriangles({ positions: new Float32Array(out), indices: new Uint32Array(indices) }, tris);
}

/** Remove triângulos degenerados (vértices repetidos) e triângulos duplicados. */
export function cleanTriangles(mesh) {
  const { indices } = mesh;
  const seen = new Set();
  const keep = [];
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t], b = indices[t + 1], c = indices[t + 2];
    if (a === b || b === c || a === c) continue;
    const s = [a, b, c].sort((p, q) => p - q).join('_');
    if (seen.has(s)) continue;
    seen.add(s);
    keep.push(a, b, c);
  }
  return { positions: mesh.positions, indices: new Uint32Array(keep) };
}

/**
 * Conserta defeitos pequenos de topologia, comuns em modelos baixados (ex.: MakerWorld):
 * arestas usadas por 1, 3 ou mais triângulos, ou com orientação trocada.
 * Remove os triângulos em volta dessas arestas e fecha os buracos resultantes.
 * Devolve { mesh, removed, filled, ok } (ok = nenhuma aresta defeituosa restante).
 */
export function repairTopology(mesh, maxRounds = 6) {
  let tris = Array.from(mesh.indices);
  let removed = 0, filled = 0;
  const ekey = (u, v) => (u < v ? u * 4294967296 + v : v * 4294967296 + u);
  for (let round = 0; round < maxRounds; round++) {
    // 1. Contagem de uso e orientação de cada aresta
    const edges = new Map();
    for (let t = 0; t < tris.length; t += 3) {
      for (let k = 0; k < 3; k++) {
        const u = tris[t + k], v = tris[t + ((k + 1) % 3)];
        const key = ekey(u, v);
        const e = edges.get(key) || { n: 0, dir: 0 };
        e.n++;
        e.dir += u < v ? 1 : -1;
        edges.set(key, e);
      }
    }
    const bad = (e) => e.n > 2 || (e.n === 2 && e.dir !== 0);
    let anyBad = false, anyOpen = false;
    for (const e of edges.values()) {
      if (bad(e)) anyBad = true;
      else if (e.n === 1) anyOpen = true;
    }
    if (!anyBad && !anyOpen) return { mesh: { positions: mesh.positions, indices: new Uint32Array(tris) }, removed, filled, ok: true };

    // 2. Remove triângulos que tocam arestas ruins
    if (anyBad) {
      const keep = [];
      for (let t = 0; t < tris.length; t += 3) {
        const a = tris[t], b = tris[t + 1], c = tris[t + 2];
        if (bad(edges.get(ekey(a, b))) || bad(edges.get(ekey(b, c))) || bad(edges.get(ekey(c, a)))) { removed++; continue; }
        keep.push(a, b, c);
      }
      tris = keep;
      continue; // recalcula as arestas antes de fechar buracos
    }

    // 3. Fecha buracos: liga as arestas de borda em laços e preenche em leque
    const next = new Map(); // vértice -> [vértices seguintes] na borda (sentido do preenchimento)
    for (let t = 0; t < tris.length; t += 3) {
      for (let k = 0; k < 3; k++) {
        const u = tris[t + k], v = tris[t + ((k + 1) % 3)];
        if (edges.get(ekey(u, v)).n !== 1) continue;
        // O triângulo usa u→v; o preenchimento precisa de v→u
        if (!next.has(v)) next.set(v, []);
        next.get(v).push(u);
      }
    }
    // Preenche em leque a partir de um vértice cujas diagonais ainda não existam na malha
    // (diagonal repetida = aresta usada 3 vezes = malha inválida de novo).
    const added = new Set();
    const fan = (loop) => {
      const n = loop.length;
      if (n < 3) return;
      let rot = 0;
      for (let r = 0; r < n; r++) {
        const c = loop[r];
        let clash = false;
        for (let i = 2; i <= n - 2 && !clash; i++) {
          const k = ekey(c, loop[(r + i) % n]);
          if (edges.has(k) || added.has(k)) clash = true;
        }
        if (!clash) { rot = r; break; }
      }
      const L = loop.slice(rot).concat(loop.slice(0, rot));
      for (let i = 2; i <= n - 2; i++) added.add(ekey(L[0], L[i]));
      for (let i = 1; i < n - 1; i++) { tris.push(L[0], L[i], L[i + 1]); filled++; }
    };
    for (const start of [...next.keys()]) {
      while (next.get(start)?.length) {
        // Caminha pela borda; se um vértice se repetir (borda "beliscada"), fecha o laço simples
        // formado entre as duas passagens e continua, para cada buraco ser preenchido sem cruzar a si mesmo.
        const loop = [start];
        const where = new Map([[start, 0]]);
        let cur = next.get(start).pop();
        let guard = 0;
        while (guard++ < 1000000) {
          if (where.has(cur)) {
            const k = where.get(cur);
            const sub = loop.splice(k);
            sub.forEach((v) => where.delete(v));
            fan(sub);
            if (cur === start && k === 0) break;
            loop.push(cur);
            where.set(cur, loop.length - 1);
          } else {
            loop.push(cur);
            where.set(cur, loop.length - 1);
          }
          const list = next.get(cur);
          if (!list?.length) break;
          cur = list.pop();
        }
      }
    }
  }
  return { mesh: { positions: mesh.positions, indices: new Uint32Array(tris) }, removed, filled, ok: false };
}

/**
 * Diagnóstico da malha para o relatório: arestas abertas (usadas por 1 triângulo), quantos buracos elas formam e a
 * medida do maior (mm), arestas com 3 ou mais faces e arestas entre faces viradas para lados opostos.
 * Ordena as arestas num array só (com milhões de triângulos, um Map por aresta estoura a memória).
 */
export function meshHealth(positions, indices) {
  const nv = positions.length / 3, n = indices.length;
  const keys = new Float64Array(n);
  for (let t = 0; t < n; t += 3) {
    for (let k = 0; k < 3; k++) {
      const a = indices[t + k], b = indices[t + ((k + 1) % 3)];
      keys[t + k] = a < b ? (a * nv + b) * 2 : (b * nv + a) * 2 + 1;
    }
  }
  keys.sort();
  let openEdges = 0, nonManifoldEdges = 0, flippedEdges = 0;
  const parent = new Map();
  const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  for (let i = 0; i < n;) {
    const e = Math.floor(keys[i] / 2);
    let j = i, back = 0;
    while (j < n && Math.floor(keys[j] / 2) === e) { back += keys[j] % 2; j++; }
    const uses = j - i;
    if (uses === 1) {
      openEdges++;
      const b = e % nv, a = (e - b) / nv;
      for (const v of [a, b]) if (!parent.has(v)) parent.set(v, v);
      parent.set(find(a), find(b));
    } else if (uses > 2) nonManifoldEdges++;
    else if (back !== 1) flippedEdges++;
    i = j;
  }
  const boxes = new Map();
  for (const v of parent.keys()) {
    const r = find(v);
    let b = boxes.get(r);
    if (!b) boxes.set(r, (b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]));
    for (let k = 0; k < 3; k++) { const x = positions[v * 3 + k]; b[k] = Math.min(b[k], x); b[k + 3] = Math.max(b[k + 3], x); }
  }
  let maxHole = 0;
  for (const b of boxes.values()) maxHole = Math.max(maxHole, Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]));
  return {
    triangles: n / 3, openEdges, holes: boxes.size, maxHole, nonManifoldEdges, flippedEdges,
    closed: n > 0 && !openEdges && !nonManifoldEdges && !flippedEdges,
  };
}

/**
 * Vira as faces que estão ao contrário das vizinhas (espalha o sentido pelas arestas de 2 faces; em cada pedaço vale o
 * sentido da maioria). Devolve { mesh, flipped } (flipped = quantas faces virou).
 */
export function orientFaces(mesh) {
  const { indices } = mesh, nt = indices.length / 3;
  const edges = new Map(); // aresta → até 2 usos: triângulo * 2 + sentido; null = 3 ou mais faces
  for (let t = 0; t < nt; t++) {
    for (let k = 0; k < 3; k++) {
      const a = indices[t * 3 + k], b = indices[t * 3 + ((k + 1) % 3)];
      const key = a < b ? a * 4294967296 + b : b * 4294967296 + a;
      const e = edges.get(key), use = t * 2 + (a < b ? 0 : 1);
      if (e === undefined) edges.set(key, [use]);
      else if (e && e.length < 2) e.push(use);
      else edges.set(key, null);
    }
  }
  const near = Array.from({ length: nt }, () => []);
  for (const e of edges.values()) {
    if (e?.length !== 2) continue;
    const [p, q] = e, t = p >> 1, u = q >> 1, clash = (p & 1) === (q & 1) ? 1 : 0;
    if (t === u) continue;
    near[t].push(u * 2 + clash);
    near[u].push(t * 2 + clash);
  }
  const flip = new Int8Array(nt).fill(-1);
  let flipped = 0;
  for (let s = 0; s < nt; s++) {
    if (flip[s] >= 0) continue;
    flip[s] = 0;
    const group = [s];
    let ones = 0;
    for (let i = 0; i < group.length; i++) {
      for (const link of near[group[i]]) {
        const u = link >> 1;
        if (flip[u] >= 0) continue;
        flip[u] = flip[group[i]] ^ (link & 1);
        ones += flip[u];
        group.push(u);
      }
    }
    if (ones * 2 > group.length) { for (const t of group) flip[t] ^= 1; ones = group.length - ones; }
    flipped += ones;
  }
  const out = indices.slice();
  for (let t = 0; t < nt; t++) if (flip[t]) { out[t * 3 + 1] = indices[t * 3 + 2]; out[t * 3 + 2] = indices[t * 3 + 1]; }
  return { mesh: { positions: mesh.positions, indices: out }, flipped };
}

/** Separa a malha nos pedaços ligados por vértices: lista de { positions, indices }. */
export function splitShells(mesh) {
  const nv = mesh.positions.length / 3, I = mesh.indices;
  const parent = new Int32Array(nv).map((_, i) => i);
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  for (let t = 0; t < I.length; t += 3) { parent[find(I[t])] = find(I[t + 1]); parent[find(I[t + 1])] = find(I[t + 2]); }
  const groups = new Map();
  for (let t = 0; t < I.length; t += 3) {
    const r = find(I[t]);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(I[t], I[t + 1], I[t + 2]);
  }
  return [...groups.values()].map((list) => {
    const map = new Map(), pos = [];
    const indices = new Uint32Array(list.map((v) => {
      if (!map.has(v)) { map.set(v, map.size); pos.push(mesh.positions[v * 3], mesh.positions[v * 3 + 1], mesh.positions[v * 3 + 2]); }
      return map.get(v);
    }));
    return { positions: new Float32Array(pos), indices };
  });
}

/** Expande a malha indexada para uma lista plana de triângulos (9 números cada). */
export function toFlat(mesh) {
  const { positions: p, indices: ix } = mesh;
  const out = new Float32Array(ix.length * 3);
  for (let i = 0; i < ix.length; i++) {
    out[i * 3] = p[ix[i] * 3];
    out[i * 3 + 1] = p[ix[i] * 3 + 1];
    out[i * 3 + 2] = p[ix[i] * 3 + 2];
  }
  return out;
}

/** Volume da malha fechada (mm³), pela soma dos tetraedros com a origem (sinal pela orientação dos triângulos). */
export function meshVolume(positions, indices) {
  let v = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3;
    const ax = positions[a], ay = positions[a + 1], az = positions[a + 2];
    const bx = positions[b], by = positions[b + 1], bz = positions[b + 2];
    const cx = positions[c], cy = positions[c + 1], cz = positions[c + 2];
    v += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  }
  return v / 6;
}

/** Peso (g) de `mm3` de material maciço com densidade `density` (g/cm³). */
export const weightOf = (mm3, density) => (mm3 / 1000) * density;

export function bbox(positions) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = positions[i + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  }
  return { min, max, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] };
}

/** Aplica uma matriz 4x4 (coluna-maior, como no three.js) a uma lista plana de pontos. */
export function transformPoints(arr, m) {
  const out = new Float32Array(arr.length);
  for (let i = 0; i < arr.length; i += 3) {
    const x = arr[i], y = arr[i + 1], z = arr[i + 2];
    out[i] = m[0] * x + m[4] * y + m[8] * z + m[12];
    out[i + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
    out[i + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
  }
  return out;
}

export function translatePoints(arr, dx, dy, dz) {
  const out = new Float32Array(arr.length);
  for (let i = 0; i < arr.length; i += 3) {
    out[i] = arr[i] + dx;
    out[i + 1] = arr[i + 1] + dy;
    out[i + 2] = arr[i + 2] + dz;
  }
  return out;
}

/** Determinante negativo = espelhamento; nesse caso a ordem dos triângulos precisa inverter. */
export function isMirror(m) {
  const det = m[0] * (m[5] * m[10] - m[9] * m[6])
    - m[4] * (m[1] * m[10] - m[9] * m[2])
    + m[8] * (m[1] * m[6] - m[5] * m[2]);
  return det < 0;
}

export function flipIndices(indices) {
  const out = new Uint32Array(indices.length);
  for (let i = 0; i < indices.length; i += 3) {
    out[i] = indices[i];
    out[i + 1] = indices[i + 2];
    out[i + 2] = indices[i + 1];
  }
  return out;
}

export function flipTris(tris) {
  const out = new Float32Array(tris.length);
  for (let i = 0; i < tris.length; i += 9) {
    out.set(tris.subarray(i, i + 3), i);
    out.set(tris.subarray(i + 6, i + 9), i + 3);
    out.set(tris.subarray(i + 3, i + 6), i + 6);
  }
  return out;
}

/** Junta várias pinturas em uma. */
export function concatPaint(list) {
  const valid = list.filter(Boolean);
  if (!valid.length) return null;
  const n = valid.reduce((s, p) => s + p.fil.length, 0);
  const tris = new Float32Array(n * 9);
  const fil = new Uint8Array(n);
  let o = 0;
  for (const p of valid) {
    tris.set(p.tris, o * 9);
    fil.set(p.fil, o);
    o += p.fil.length;
  }
  return { tris, fil };
}

/** Filtra os triângulos de pintura por uma função do centroide. */
export function filterPaint(paint, keep) {
  if (!paint) return null;
  const idx = [];
  const t = paint.tris;
  for (let i = 0; i < paint.fil.length; i++) {
    const o = i * 9;
    const cx = (t[o] + t[o + 3] + t[o + 6]) / 3;
    const cy = (t[o + 1] + t[o + 4] + t[o + 7]) / 3;
    const cz = (t[o + 2] + t[o + 5] + t[o + 8]) / 3;
    if (keep(cx, cy, cz)) idx.push(i);
  }
  if (!idx.length) return null;
  const tris = new Float32Array(idx.length * 9);
  const fil = new Uint8Array(idx.length);
  idx.forEach((i, k) => {
    tris.set(t.subarray(i * 9, i * 9 + 9), k * 9);
    fil[k] = paint.fil[i];
  });
  return { tris, fil };
}

/** Lista de filamentos presentes na pintura, com a área de cada um. */
export function paintAreas(paint) {
  const areas = new Map();
  if (!paint) return areas;
  const t = paint.tris;
  for (let i = 0; i < paint.fil.length; i++) {
    const o = i * 9;
    const ux = t[o + 3] - t[o], uy = t[o + 4] - t[o + 1], uz = t[o + 5] - t[o + 2];
    const vx = t[o + 6] - t[o], vy = t[o + 7] - t[o + 1], vz = t[o + 8] - t[o + 2];
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    const a = Math.sqrt(cx * cx + cy * cy + cz * cz) / 2;
    areas.set(paint.fil[i], (areas.get(paint.fil[i]) || 0) + a);
  }
  return areas;
}

/**
 * Diagnóstico da malha (sem alterar nada): triângulos, bordas abertas (furos), arestas usadas por
 * mais de 2 triângulos, faces invertidas (vizinhas com orientação oposta), faces de área zero e
 * número de pedaços soltos. `openSegments` traz as bordas abertas (até 20 mil) para desenhar.
 */
export function meshReport(positions, indices) {
  const nv = positions.length / 3;
  const ekey = (a, b) => (a < b ? a * 4294967296 + b : b * 4294967296 + a);
  const edges = new Map(); // chave -> [usos, soma das direções]
  let zeroArea = 0;
  const parent = new Int32Array(nv).map((_, i) => i);
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  const unite = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[a] = b; };
  for (let t = 0; t < indices.length; t += 3) {
    const v = [indices[t], indices[t + 1], indices[t + 2]];
    const p = v.map((i) => [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]]);
    const e1 = [p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2]];
    const e2 = [p[2][0] - p[0][0], p[2][1] - p[0][1], p[2][2] - p[0][2]];
    const cx = e1[1] * e2[2] - e1[2] * e2[1], cy = e1[2] * e2[0] - e1[0] * e2[2], cz = e1[0] * e2[1] - e1[1] * e2[0];
    if (Math.hypot(cx, cy, cz) < 1e-10) zeroArea++;
    for (let k = 0; k < 3; k++) {
      const a = v[k], b = v[(k + 1) % 3];
      const key = ekey(a, b);
      const e = edges.get(key) || [0, 0];
      e[0]++; e[1] += a < b ? 1 : -1;
      edges.set(key, e);
      unite(a, b);
    }
  }
  let open = 0, nonManifold = 0, flipped = 0;
  const seg = [];
  for (const [key, [n, dir]] of edges) {
    if (n === 1) {
      open++;
      if (seg.length < 120000) {
        const a = Math.floor(key / 4294967296), b = key % 4294967296;
        seg.push(positions[a * 3], positions[a * 3 + 1], positions[a * 3 + 2], positions[b * 3], positions[b * 3 + 1], positions[b * 3 + 2]);
      }
    } else if (n > 2) nonManifold++;
    else if (dir !== 0) flipped++;
  }
  const used = new Set();
  for (let i = 0; i < indices.length; i++) used.add(find(indices[i]));
  return {
    triangles: indices.length / 3,
    vertices: nv,
    openEdges: open,
    nonManifoldEdges: nonManifold,
    flippedEdges: flipped,
    zeroArea,
    pieces: used.size,
    openSegments: new Float32Array(seg),
  };
}

/**
 * Leva a pintura de peças para a malha da união delas (o inverso de dividir por cor).
 * `owner[t]` = índice da peça de onde veio o triângulo t da malha nova (ou -1).
 * Peça sem pintura: o triângulo inteiro leva o filamento dela. Peça pintada: ficam os triângulos
 * da pintura dela cujo centro cai sobre um triângulo da malha nova vindo dela (somem os que ficaram
 * escondidos dentro da união). Devolve { tris, fil } ou null se tudo tem uma cor só (com `uniform`, só se não
 * sobrou pintura nenhuma).
 */
export function unionPaint(positions, indices, owner, parts, uniform = false) {
  const nTri = indices.length / 3;
  const tris = [], fil = [];
  const P = positions;
  const byPart = parts.map(() => []);
  for (let t = 0; t < nTri; t++) if (owner[t] >= 0) byPart[owner[t]].push(t);
  const pushTri = (t, f) => {
    for (let k = 0; k < 3; k++) { const i = indices[t * 3 + k] * 3; tris.push(P[i], P[i + 1], P[i + 2]); }
    fil.push(f);
  };
  parts.forEach((part, pi) => {
    const own = byPart[pi];
    if (!part.paint) { for (const t of own) pushTri(t, part.filament || 1); return; }
    if (!own.length) return;
    // Grade dos triângulos novos desta peça, para achar onde cai o centro de cada triângulo pintado
    const tb = own.map((t) => {
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let k = 0; k < 3; k++) for (let a = 0; a < 3; a++) {
        const x = P[indices[t * 3 + k] * 3 + a];
        lo[a] = Math.min(lo[a], x); hi[a] = Math.max(hi[a], x);
      }
      return { lo, hi };
    });
    let ext = 0;
    for (const b of tb) ext += Math.max(b.hi[0] - b.lo[0], b.hi[1] - b.lo[1], b.hi[2] - b.lo[2]);
    const cell = Math.max((ext / tb.length) * 2, 1e-3);
    // Chave numérica da célula (texto era o mais lento com milhões de triângulos); ±2^16 células por eixo
    const key = (i, j, k) => ((i + 65536) * 131072 + (j + 65536)) * 131072 + (k + 65536);
    const grid = new Map();
    tb.forEach((b, n) => {
      for (let i = Math.floor(b.lo[0] / cell); i <= Math.floor(b.hi[0] / cell); i++)
        for (let j = Math.floor(b.lo[1] / cell); j <= Math.floor(b.hi[1] / cell); j++)
          for (let k = Math.floor(b.lo[2] / cell); k <= Math.floor(b.hi[2] / cell); k++) {
            const h = key(i, j, k);
            if (!grid.has(h)) grid.set(h, []);
            grid.get(h).push(n);
          }
    });
    const S = part.paint.tris;
    for (let s = 0; s < part.paint.fil.length; s++) {
      const o = s * 9;
      const c = [(S[o] + S[o + 3] + S[o + 6]) / 3, (S[o + 1] + S[o + 4] + S[o + 7]) / 3, (S[o + 2] + S[o + 5] + S[o + 8]) / 3];
      const list = grid.get(key(Math.floor(c[0] / cell), Math.floor(c[1] / cell), Math.floor(c[2] / cell)));
      if (!list) continue;
      if (list.some((n) => onTriangle(P, indices, own[n], c))) {
        for (let k = 0; k < 9; k++) tris.push(S[o + k]);
        fil.push(part.paint.fil[s]);
      }
    }
  });
  const distinct = new Set(fil);
  // `uniform`: devolve também a pintura de uma cor só (quem chama quer saber que cor sobrou)
  if (distinct.size < (uniform ? 1 : 2)) return null;
  return { tris: new Float32Array(tris), fil: Uint8Array.from(fil) };
}

/** O ponto c está sobre o triângulo t (no plano, até 1 µm, e dentro dele)? */
function onTriangle(P, ix, t, c) {
  const a = ix[t * 3] * 3, b = ix[t * 3 + 1] * 3, d = ix[t * 3 + 2] * 3;
  const u = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]];
  const v = [P[d] - P[a], P[d + 1] - P[a + 1], P[d + 2] - P[a + 2]];
  const w = [c[0] - P[a], c[1] - P[a + 1], c[2] - P[a + 2]];
  const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const nl = Math.hypot(n[0], n[1], n[2]);
  if (nl < 1e-12) return false;
  if (Math.abs(n[0] * w[0] + n[1] * w[1] + n[2] * w[2]) / nl > 1e-3) return false;
  // Coordenadas baricêntricas
  const uu = u[0] * u[0] + u[1] * u[1] + u[2] * u[2], vv = v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
  const uv = u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const wu = w[0] * u[0] + w[1] * u[1] + w[2] * u[2], wv = w[0] * v[0] + w[1] * v[1] + w[2] * v[2];
  const den = uu * vv - uv * uv;
  const s = (vv * wu - uv * wv) / den, r = (uu * wv - uv * wu) / den;
  const e = -1e-6;
  return s >= e && r >= e && s + r <= 1 - e;
}

/**
 * Maior número de filamento usado pelas peças (cor da peça e pintura). Percorre em laço: passar a
 * pintura inteira para Math.max(...) estoura a pilha em modelos com centenas de milhares de
 * triângulos pintados ("Maximum call stack size exceeded").
 */
export function maxFilament(parts) {
  let max = 1;
  for (const p of parts) {
    if (p.filament > max) max = p.filament;
    const fil = p.paint?.fil;
    if (fil) for (let i = 0; i < fil.length; i++) if (fil[i] > max) max = fil[i];
  }
  return max;
}
