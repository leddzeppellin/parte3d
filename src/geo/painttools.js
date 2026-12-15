// Ferramentas de pintura sobre a camada `paint` (sem dependências; roda na página).
//
// A pintura é uma "pele" de triângulos soltos ({ tris, fil }), independente da malha. O editor
// trabalha sobre arrays que crescem, para a pincelada ser rápida: ao final, `toPaint()` devolve
// uma cópia compacta para guardar na peça (que é imutável).
//
// Para o pincel ter precisão, os triângulos grandes que cruzam a borda da esfera são subdivididos
// em 4 (pontos médios das arestas), como o TriangleSelector do Bambu/Prusa, até ficarem menores
// que uma fração do raio. Isso cria "junções em T" na pele, o que não tem problema: a pele só
// serve para colorir (a malha sólida continua a mesma).

/** Pintura inicial de uma malha sem cor: cada triângulo da malha com o filamento da peça. */
export function paintFromMesh(positions, indices, fil) {
  const n = indices.length / 3;
  const tris = new Float32Array(n * 9);
  for (let i = 0; i < indices.length; i++) {
    const v = indices[i] * 3;
    tris[i * 3] = positions[v];
    tris[i * 3 + 1] = positions[v + 1];
    tris[i * 3 + 2] = positions[v + 2];
  }
  return { tris, fil: new Uint8Array(n).fill(fil) };
}

/** Ponto mais próximo de p no triângulo (a, b, c). Devolve a distância ao quadrado. (Ericson, RTCD 5.1.5) */
export function closestDist2(px, py, pz, t, o) {
  const ax = t[o], ay = t[o + 1], az = t[o + 2];
  const bx = t[o + 3], by = t[o + 4], bz = t[o + 5];
  const cx = t[o + 6], cy = t[o + 7], cz = t[o + 8];
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d = (qx, qy, qz) => (px - qx) ** 2 + (py - qy) ** 2 + (pz - qz) ** 2;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return d(ax, ay, az);
  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return d(bx, by, bz);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return d(ax + v * abx, ay + v * aby, az + v * abz);
  }
  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return d(cx, cy, cz);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return d(ax + w * acx, ay + w * acy, az + w * acz);
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    return d(bx + w * (cx - bx), by + w * (cy - by), bz + w * (cz - bz));
  }
  const denom = 1 / (va + vb + vc);
  const v = vb * denom, w = vc * denom;
  return d(ax + abx * v + acx * w, ay + aby * v + acy * w, az + abz * v + acz * w);
}

const MAX_TRIS = 4_000_000; // limite de segurança para a subdivisão

export class PaintEditor {
  constructor(paint) {
    this.n = paint.fil.length;
    this.tris = new Float32Array(Math.max(1024, this.n * 2) * 9);
    this.tris.set(paint.tris.subarray(0, this.n * 9));
    this.fil = new Uint8Array(this.tris.length / 9);
    this.fil.set(paint.fil.subarray(0, this.n));
    this.version = 0; // muda a cada subdivisão (a vizinhança precisa ser refeita)
    this.adj = null;
    // Subdivisões feitas pelo pincel: { parent: 9 números, kids: [4 índices] }, na ordem em que aconteceram
    this.splits = [];
    // Triângulos mudados desde a última vez que a tela foi atualizada (ver takeDirty)
    this.dirty = [];
  }

  /** Devolve e zera a lista de triângulos mudados (para a tela atualizar só o que mudou). */
  takeDirty() {
    const d = this.dirty;
    this.dirty = [];
    return d;
  }

  /** Cópia compacta para guardar na peça. */
  toPaint() {
    return { tris: this.tris.slice(0, this.n * 9), fil: this.fil.slice(0, this.n) };
  }

  grow(extra) {
    if ((this.n + extra) * 9 <= this.tris.length) return;
    const cap = Math.max((this.n + extra) * 2, 1024);
    const t = new Float32Array(cap * 9);
    t.set(this.tris.subarray(0, this.n * 9));
    const f = new Uint8Array(cap);
    f.set(this.fil.subarray(0, this.n));
    this.tris = t;
    this.fil = f;
  }

  /** Acrescenta um triângulo e devolve o índice. */
  push(a, b, c, fil) {
    this.grow(1);
    const o = this.n * 9;
    this.tris.set(a, o);
    this.tris.set(b, o + 3);
    this.tris.set(c, o + 6);
    this.fil[this.n] = fil;
    return this.n++;
  }

  /** Troca o triângulo i por (a, b, c). */
  setTri(i, a, b, c) {
    const o = i * 9;
    this.tris.set(a, o);
    this.tris.set(b, o + 3);
    this.tris.set(c, o + 6);
  }

  vert(i, k) {
    const o = i * 9 + k * 3;
    return [this.tris[o], this.tris[o + 1], this.tris[o + 2]];
  }

  /** Divide o triângulo i em 4 pelos pontos médios; devolve os índices dos 4 filhos. */
  split4(i) {
    const a = this.vert(i, 0), b = this.vert(i, 1), c = this.vert(i, 2);
    const m = (p, q) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2];
    const ab = m(a, b), bc = m(b, c), ca = m(c, a);
    const f = this.fil[i];
    const parent = this.tris.slice(i * 9, i * 9 + 9);
    this.setTri(i, a, ab, ca);
    this.version++;
    const kids = [i, this.push(ab, b, bc, f), this.push(ca, bc, c, f), this.push(ab, bc, ca, f)];
    this.splits.push({ parent, kids });
    this.dirty.push(...kids);
    return kids;
  }

  /** Divide o triângulo i em 2 pelo ponto médio da maior aresta; devolve os índices dos 2. */
  split2(i) {
    let a = this.vert(i, 0), b = this.vert(i, 1), c = this.vert(i, 2);
    const d2 = (p, q) => (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2;
    // Gira os cantos (mantendo o sentido) para a maior aresta ser a-b
    const eab = d2(a, b), ebc = d2(b, c), eca = d2(c, a);
    if (ebc >= eab && ebc >= eca) [a, b, c] = [b, c, a];
    else if (eca >= eab && eca >= ebc) [a, b, c] = [c, a, b];
    const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
    this.setTri(i, a, m, c);
    this.version++;
    const k = this.push(m, b, c, this.fil[i]);
    this.dirty.push(i, k);
    return [i, k];
  }

  maxEdge2(i) {
    const t = this.tris, o = i * 9;
    const e = (p, q) => (t[o + p] - t[o + q]) ** 2 + (t[o + p + 1] - t[o + q + 1]) ** 2 + (t[o + p + 2] - t[o + q + 2]) ** 2;
    return Math.max(e(0, 3), e(3, 6), e(6, 0));
  }

  centroid(i) {
    const t = this.tris, o = i * 9;
    return [(t[o] + t[o + 3] + t[o + 6]) / 3, (t[o + 1] + t[o + 4] + t[o + 7]) / 3, (t[o + 2] + t[o + 5] + t[o + 8]) / 3];
  }

  area(i) {
    const t = this.tris, o = i * 9;
    const ux = t[o + 3] - t[o], uy = t[o + 4] - t[o + 1], uz = t[o + 5] - t[o + 2];
    const vx = t[o + 6] - t[o], vy = t[o + 7] - t[o + 1], vz = t[o + 8] - t[o + 2];
    return Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
  }

  /**
   * Pincel em esfera: pinta com `fil` os triângulos cujo centro está dentro da esfera (centro c, raio r).
   * Triângulos que cruzam a borda são subdivididos até a maior aresta ficar menor que r × `detail`.
   * Devolve { changed, split } (quantos triângulos mudaram de cor; se houve subdivisão).
   */
  brush(c, r, fil, detail = 0.2) {
    const [px, py, pz] = c;
    const r2 = r * r;
    const target2 = Math.max(r * detail, 0.02) ** 2;
    const t = () => this.tris;
    let changed = 0;
    const before = this.version;
    const stack = [];
    const n0 = this.n;
    for (let i = 0; i < n0; i++) {
      if (this.fil[i] === fil) continue;
      // Rejeição rápida pela caixa do triângulo
      const tr = t(), o = i * 9;
      if (Math.min(tr[o], tr[o + 3], tr[o + 6]) > px + r || Math.max(tr[o], tr[o + 3], tr[o + 6]) < px - r) continue;
      if (Math.min(tr[o + 1], tr[o + 4], tr[o + 7]) > py + r || Math.max(tr[o + 1], tr[o + 4], tr[o + 7]) < py - r) continue;
      if (Math.min(tr[o + 2], tr[o + 5], tr[o + 8]) > pz + r || Math.max(tr[o + 2], tr[o + 5], tr[o + 8]) < pz - r) continue;
      stack.push(i);
    }
    while (stack.length) {
      const i = stack.pop();
      const tr = t(), o = i * 9;
      if (closestDist2(px, py, pz, tr, o) > r2) continue;
      let inside = 0;
      for (let k = 0; k < 3; k++) {
        if ((tr[o + k * 3] - px) ** 2 + (tr[o + k * 3 + 1] - py) ** 2 + (tr[o + k * 3 + 2] - pz) ** 2 <= r2) inside++;
      }
      if (inside === 3) { this.fil[i] = fil; this.dirty.push(i); changed++; continue; }
      // Cruza a borda da esfera: subdivide se ainda for grande
      if (this.maxEdge2(i) > target2 && this.n + 3 < MAX_TRIS) {
        stack.push(...this.split4(i));
        continue;
      }
      const [cx, cy, cz] = this.centroid(i);
      if ((cx - px) ** 2 + (cy - py) ** 2 + (cz - pz) ** 2 <= r2) { this.fil[i] = fil; this.dirty.push(i); changed++; }
    }
    return { changed, split: this.version !== before };
  }

  /**
   * Desfaz as subdivisões cujos 4 filhos terminaram com a mesma cor (o miolo da pincelada).
   * Só a borda do traço fica fina: menos triângulos na pele, e o "dividir por cor" fica rápido.
   * Devolve quantas subdivisões foram desfeitas.
   */
  coarsen() {
    if (!this.splits.length) return 0;
    const dead = new Uint8Array(this.n);
    const blocked = new Uint8Array(this.n); // a posição guarda um triângulo que continua dividido
    let merged = 0;
    // Do mais recente para o mais antigo: os netos são resolvidos antes dos filhos
    for (let s = this.splits.length - 1; s >= 0; s--) {
      const { parent, kids } = this.splits[s];
      const f = this.fil[kids[0]];
      if (!kids.every((k) => !blocked[k] && this.fil[k] === f)) { blocked[kids[0]] = 1; continue; }
      this.tris.set(parent, kids[0] * 9);
      dead[kids[1]] = dead[kids[2]] = dead[kids[3]] = 1;
      merged++;
    }
    this.splits = [];
    if (!merged) return 0;
    let w = 0;
    for (let i = 0; i < this.n; i++) {
      if (dead[i]) continue;
      if (w !== i) {
        this.tris.copyWithin(w * 9, i * 9, i * 9 + 9);
        this.fil[w] = this.fil[i];
      }
      w++;
    }
    this.n = w;
    this.version++;
    return merged;
  }

  /**
   * Suaviza a fronteira entre cores (filtro de maioria com raio `r` mm): perto das fronteiras, os
   * triângulos são subdivididos até ~r/3 e cada um fica com a cor que cobre mais área num raio r em
   * volta (só contam faces viradas para o mesmo lado, para a cor não dobrar a quina). Tira dentes e
   * manchinhas menores que o raio. Devolve quantos triângulos mudaram de cor.
   */
  smoothBoundary(r) {
    r = Math.max(0.05, r);
    const n0 = this.n;
    // 1) Pontos da fronteira entre cores, a cada r/2. Só o que está a menos de r deles pode mudar.
    const { byVert, keys } = this.adjacency();
    // Vértice "misto": usado por triângulos de cores diferentes. A fronteira são as arestas com as
    // duas pontas mistas (não o triângulo inteiro: num leque comprido, só a ponta encosta na outra cor)
    const mixed = new Map();
    const isMixed = (key) => {
      let m = mixed.get(key);
      if (m === undefined) {
        const list = byVert.get(key);
        m = list.some((j) => this.fil[j] !== this.fil[list[0]]);
        mixed.set(key, m);
      }
      return m;
    };
    const pts = [];
    const step = r / 2;
    for (let i = 0; i < n0; i++) {
      for (let k = 0; k < 3; k++) {
        const ka = keys[i * 3 + k], kb = keys[i * 3 + (k + 1) % 3];
        if (!isMixed(ka)) continue;
        const a = this.vert(i, k);
        pts.push(a);
        if (!isMixed(kb)) continue;
        const b = this.vert(i, (k + 1) % 3);
        const m = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) / step));
        for (let q = 1; q < m; q++) pts.push([a[0] + ((b[0] - a[0]) * q) / m, a[1] + ((b[1] - a[1]) * q) / m, a[2] + ((b[2] - a[2]) * q) / m]);
      }
    }
    if (!pts.length) return 0;
    const bgrid = pointGrid(pts, r);
    const reachOf = (i) => {
      const c = this.centroid(i);
      let R = 0;
      for (let k = 0; k < 3; k++) { const v = this.vert(i, k); R = Math.max(R, Math.hypot(v[0] - c[0], v[1] - c[1], v[2] - c[2])); }
      return { c, R };
    };
    const near = (i) => { const { c, R } = reachOf(i); return bgrid.any(c, r + R + step); };
    // 2) Subdivide só o que fica perto da fronteira, até ~r/3
    const target2 = (r / 3) ** 2;
    const leaves = [];
    const stack = [];
    for (let i = 0; i < n0; i++) if (near(i)) stack.push(i);
    // Orçamento de triângulos novos: em malhas com triângulos muito finos (leques) a subdivisão
    // explodiria; passado o limite, o resto fica do tamanho em que está (suaviza menos ali)
    const budget = n0 + 600000;
    while (stack.length) {
      const i = stack.pop();
      if (this.maxEdge2(i) > target2 && this.n + 3 < Math.min(MAX_TRIS, budget)) {
        // Divide pela maior aresta (não em 4): triângulos finos e compridos (leques) ficam bem
        // formados depressa, em vez de virar milhares de lascas
        for (const k of this.split2(i)) if (near(k)) stack.push(k);
      } else leaves.push(i);
    }
    // 3) Votação pela pele já subdividida (cores lidas antes de mudar qualquer uma)
    const grid = this.centroidGrid(r);
    const area = new Float32Array(this.n), nor = new Array(this.n);
    for (let i = 0; i < this.n; i++) { area[i] = this.area(i); nor[i] = this.normal(i); }
    const old = this.fil.slice(0, this.n);
    let changed = 0;
    const votes = new Map();
    for (const i of leaves) {
      const c = this.centroid(i), ni = nor[i];
      if (!ni) continue;
      votes.clear();
      for (const k of grid.query(c, r)) {
        const nk = nor[k];
        if (!nk || ni[0] * nk[0] + ni[1] * nk[1] + ni[2] * nk[2] < 0.7) continue;
        votes.set(old[k], (votes.get(old[k]) || 0) + area[k]);
      }
      let best = old[i], bw = -1;
      for (const [f, w] of votes) if (w > bw) { bw = w; best = f; }
      if (best !== this.fil[i]) { this.fil[i] = best; this.dirty.push(i); changed++; }
    }
    this.coarsen();
    return changed;
  }

  /** Grade dos centros dos triângulos; query(c, raio) devolve os índices com centro a menos de raio. */
  centroidGrid(cell) {
    const cells = new Map();
    const cs = new Float32Array(this.n * 3);
    const key = (i, j, k) => `${i},${j},${k}`;
    for (let i = 0; i < this.n; i++) {
      const c = this.centroid(i);
      cs.set(c, i * 3);
      const h = key(Math.floor(c[0] / cell), Math.floor(c[1] / cell), Math.floor(c[2] / cell));
      let l = cells.get(h);
      if (!l) cells.set(h, (l = []));
      l.push(i);
    }
    return {
      query(c, rad) {
        const out = [];
        const r2 = rad * rad;
        const lo = c.map((v) => Math.floor((v - rad) / cell)), hi = c.map((v) => Math.floor((v + rad) / cell));
        for (let i = lo[0]; i <= hi[0]; i++) for (let j = lo[1]; j <= hi[1]; j++) for (let k = lo[2]; k <= hi[2]; k++) {
          const l = cells.get(key(i, j, k));
          if (l) for (const q of l) {
            const d = (cs[q * 3] - c[0]) ** 2 + (cs[q * 3 + 1] - c[1]) ** 2 + (cs[q * 3 + 2] - c[2]) ** 2;
            if (d <= r2) out.push(q);
          }
        }
        return out;
      },
    };
  }

  /** Índice do triângulo mais próximo do ponto (ex.: o ponto clicado na tela). */
  nearest(p) {
    let best = -1, bd = Infinity;
    for (let i = 0; i < this.n; i++) {
      const d = closestDist2(p[0], p[1], p[2], this.tris, i * 9);
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }

  normal(i) {
    const t = this.tris, o = i * 9;
    const ux = t[o + 3] - t[o], uy = t[o + 4] - t[o + 1], uz = t[o + 5] - t[o + 2];
    const vx = t[o + 6] - t[o], vy = t[o + 7] - t[o + 1], vz = t[o + 8] - t[o + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    return l > 0 ? [nx / l, ny / l, nz / l] : null;
  }

  /**
   * Vizinhança por vértice compartilhado (mesma posição). Funciona mesmo com as junções em T da
   * subdivisão, porque os filhos de um triângulo dividido mantêm os cantos dele.
   */
  adjacency() {
    if (this.adj && this.adj.version === this.version && this.adj.n === this.n) return this.adj;
    const byVert = new Map();
    const t = this.tris;
    const keys = new Array(this.n * 3);
    for (let i = 0; i < this.n; i++) {
      for (let k = 0; k < 3; k++) {
        const o = i * 9 + k * 3;
        const key = `${t[o]},${t[o + 1]},${t[o + 2]}`;
        keys[i * 3 + k] = key;
        let list = byVert.get(key);
        if (!list) byVert.set(key, (list = []));
        list.push(i);
      }
    }
    this.adj = { version: this.version, n: this.n, byVert, keys };
    return this.adj;
  }

  /**
   * Preenche a partir do triângulo `seed`, espalhando para os vizinhos enquanto o ângulo entre
   * as faces vizinhas for menor que `maxAngle` (graus). Devolve quantos triângulos mudaram.
   */
  fillByAngle(seed, maxAngle, fil) {
    if (seed < 0 || seed >= this.n) return 0;
    const { byVert, keys } = this.adjacency();
    const cosMax = Math.cos((Math.min(180, Math.max(0, maxAngle)) * Math.PI) / 180);
    const seen = new Uint8Array(this.n);
    const queue = [seed];
    seen[seed] = 1;
    let changed = 0;
    while (queue.length) {
      const i = queue.pop();
      if (this.fil[i] !== fil) { this.fil[i] = fil; this.dirty.push(i); changed++; }
      const ni = this.normal(i);
      for (let k = 0; k < 3; k++) {
        for (const j of byVert.get(keys[i * 3 + k])) {
          if (seen[j]) continue;
          const nj = this.normal(j);
          // Triângulos degenerados não bloqueiam nem propagam
          if (!ni || !nj) { seen[j] = 1; continue; }
          if (ni[0] * nj[0] + ni[1] * nj[1] + ni[2] * nj[2] >= cosMax - 1e-9) {
            seen[j] = 1;
            queue.push(j);
          }
        }
      }
    }
    return changed;
  }

  /**
   * Divide o triângulo i pelo plano z = h (se ele cruzar o plano). Devolve os índices dos pedaços.
   * Um triângulo cortado vira 3: o lado com 1 vértice dá 1 triângulo, o outro lado dá 2.
   */
  splitZ(i, h) {
    const v = [this.vert(i, 0), this.vert(i, 1), this.vert(i, 2)];
    const s = v.map((p) => p[2] - h);
    const eps = 1e-6;
    const above = s.filter((x) => x > eps).length, below = s.filter((x) => x < -eps).length;
    if (!above || !below) return [i];
    // Vértice sozinho em um lado
    let lone = 0;
    for (let k = 0; k < 3; k++) {
      const others = [s[(k + 1) % 3], s[(k + 2) % 3]];
      if ((s[k] > eps && others.every((x) => x <= eps)) || (s[k] < -eps && others.every((x) => x >= -eps))) { lone = k; break; }
    }
    const a = v[lone], b = v[(lone + 1) % 3], c = v[(lone + 2) % 3];
    const sa = s[lone], sb = s[(lone + 1) % 3], sc = s[(lone + 2) % 3];
    const cut = (p, q, sp, sq) => {
      const k = sp / (sp - sq);
      return [p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k, h];
    };
    // Se b ou c estiverem no plano, o "corte" coincide com eles e um dos pedaços fica degenerado
    const pab = Math.abs(sb) <= eps ? b : cut(a, b, sa, sb);
    const pac = Math.abs(sc) <= eps ? c : cut(a, c, sa, sc);
    const f = this.fil[i];
    this.setTri(i, a, pab, pac);
    this.version++;
    this.splits = []; // o corte por plano muda os triângulos: não dá mais para reagrupar
    const out = [i];
    if (pab !== b) out.push(this.push(pab, b, c, f));
    if (pac !== c) out.push(this.push(pab, c, pac, f));
    return out;
  }

  /** Pinta tudo entre as alturas z1 e z2 (mm), cortando os triângulos exatamente nos dois planos. */
  heightRange(z1, z2, fil) {
    const lo = Math.min(z1, z2), hi = Math.max(z1, z2);
    let changed = 0;
    const n0 = this.n;
    const pieces = [];
    for (let i = 0; i < n0; i++) {
      const o = i * 9, t = this.tris;
      const zmin = Math.min(t[o + 2], t[o + 5], t[o + 8]), zmax = Math.max(t[o + 2], t[o + 5], t[o + 8]);
      if (zmax < lo || zmin > hi) continue;
      if (zmin >= lo && zmax <= hi) { pieces.push(i); continue; }
      for (const j of this.splitZ(i, lo)) pieces.push(...this.splitZ(j, hi));
    }
    for (const i of pieces) {
      const z = this.centroid(i)[2];
      if (z >= lo && z <= hi && this.fil[i] !== fil) { this.fil[i] = fil; changed++; }
    }
    return changed;
  }

  /** Região conectada da mesma cor a partir de `seed` (vizinhos por vértice). Devolve os índices. */
  regionOf(seed) {
    if (seed < 0 || seed >= this.n) return new Uint32Array(0);
    const { byVert, keys } = this.adjacency();
    const f = this.fil[seed];
    const seen = new Uint8Array(this.n);
    const out = [];
    const queue = [seed];
    seen[seed] = 1;
    while (queue.length) {
      const i = queue.pop();
      out.push(i);
      for (let k = 0; k < 3; k++) {
        for (const j of byVert.get(keys[i * 3 + k])) {
          if (!seen[j] && this.fil[j] === f) { seen[j] = 1; queue.push(j); }
        }
      }
    }
    return Uint32Array.from(out).sort();
  }

  /** Contorno de um conjunto de triângulos (arestas usadas uma vez só), como pares de pontos. */
  outline(indices) {
    const { keys } = this.adjacency();
    const count = new Map();
    for (const i of indices) {
      for (let k = 0; k < 3; k++) {
        const a = keys[i * 3 + k], b = keys[i * 3 + ((k + 1) % 3)];
        const e = a < b ? `${a}|${b}` : `${b}|${a}`;
        const c = count.get(e);
        if (c) c.n++; else count.set(e, { n: 1, i, k });
      }
    }
    const seg = [];
    for (const { n, i, k } of count.values()) {
      if (n !== 1) continue;
      seg.push(...this.vert(i, k), ...this.vert(i, (k + 1) % 3));
    }
    return new Float32Array(seg);
  }

  /** Área por filamento (para conferir e para testes). */
  areas() {
    const m = new Map();
    for (let i = 0; i < this.n; i++) m.set(this.fil[i], (m.get(this.fil[i]) || 0) + this.area(i));
    return m;
  }
}

/** Grade de pontos; any(c, raio) diz se algum ponto está a menos de raio de c. */
function pointGrid(pts, cell) {
  const cells = new Map();
  const key = (i, j, k) => `${i},${j},${k}`;
  for (const p of pts) {
    const h = key(Math.floor(p[0] / cell), Math.floor(p[1] / cell), Math.floor(p[2] / cell));
    let l = cells.get(h);
    if (!l) cells.set(h, (l = []));
    l.push(p);
  }
  return {
    any(c, rad) {
      const r2 = rad * rad;
      const lo = c.map((v) => Math.floor((v - rad) / cell)), hi = c.map((v) => Math.floor((v + rad) / cell));
      // Raio enorme (triângulo grande): não vale varrer milhões de células; responde "sim" e deixa a subdivisão decidir
      if ((hi[0] - lo[0] + 1) * (hi[1] - lo[1] + 1) * (hi[2] - lo[2] + 1) > 4096) return true;
      for (let i = lo[0]; i <= hi[0]; i++) for (let j = lo[1]; j <= hi[1]; j++) for (let k = lo[2]; k <= hi[2]; k++) {
        const l = cells.get(key(i, j, k));
        if (l) for (const p of l) if ((p[0] - c[0]) ** 2 + (p[1] - c[1]) ** 2 + (p[2] - c[2]) ** 2 <= r2) return true;
      }
      return false;
    },
  };
}
