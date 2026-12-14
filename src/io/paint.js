// Decodifica a pintura multicor gravada pelos slicers no 3MF.
//
// Bambu Studio, OrcaSlicer (e forks: Creality Print, Orca-Flashforge) gravam o
// atributo `paint_color` em cada <triangle>; o PrusaSlicer grava
// `slic3rpe:mmu_segmentation`. Os dois usam o mesmo formato (TriangleSelector):
// uma string hexadecimal que descreve uma árvore de subdivisão do triângulo.
//
// Formato (detalhes em docs/FORMATO-3MF.md):
// - A string é lida do ÚLTIMO caractere para o primeiro; cada caractere é um
//   "nibble" de 4 bits com o valor do próprio dígito hexadecimal.
// - bits 0-1 do nibble = número de lados divididos (0 = folha).
// - Folha: bits 2-3 = estado (0..2). Se bits 2-3 == 3, o próximo nibble é
//   (estado - 3); se esse nibble for 0b1110, os dois seguintes formam (estado - 17).
// - Nó dividido: bits 2-3 = "lado especial"; os filhos vêm em ordem INVERSA.
// - Estado 0 = sem pintura (usa o filamento da peça); estado N = filamento N.

const mid = (p, q) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2];

/** Divide um triângulo em filhos, na mesma ordem do TriangleSelector::perform_split. */
export function splitChildren(t, sides, special) {
  const s = special % 3;
  const v = [t[s], t[(s + 1) % 3], t[(s + 2) % 3]];
  if (sides === 1) {
    const m = mid(v[2], v[1]);
    return [[v[0], v[1], m], [m, v[2], v[0]]];
  }
  if (sides === 2) {
    const m01 = mid(v[1], v[0]);
    const m02 = mid(v[0], v[2]);
    return [[v[0], m01, m02], [m01, v[1], m02], [v[1], v[2], m02]];
  }
  // 3 lados: special sempre 0
  const m01 = mid(v[1], v[0]);
  const m12 = mid(v[2], v[1]);
  const m20 = mid(v[0], v[2]);
  return [[v[0], m01, m20], [m01, v[1], m12], [m12, v[2], m20], [m01, m12, m20]];
}

/**
 * Decodifica `hex` para o triângulo (a, b, c) e chama emit(p0, p1, p2, estado)
 * para cada subtriângulo folha.
 */
export function decodePaint(hex, a, b, c, emit) {
  let pos = hex.length - 1;
  const next = () => {
    if (pos < 0) throw new Error('pintura truncada');
    const n = parseInt(hex[pos--], 16);
    if (Number.isNaN(n)) throw new Error('pintura inválida');
    return n;
  };
  const leafState = (code) => {
    if ((code & 0b1100) !== 0b1100) return code >> 2;
    const n2 = next();
    if (n2 !== 0b1110) return n2 + 3;
    const lo = next();
    const hi = next();
    return (lo | (hi << 4)) + 17;
  };
  const node = (t) => {
    const code = next();
    const sides = code & 0b11;
    if (sides === 0) {
      emit(t[0], t[1], t[2], leafState(code));
      return;
    }
    const children = splitChildren(t, sides, code >> 2);
    for (let i = children.length - 1; i >= 0; i--) node(children[i]);
  };
  node([a, b, c]);
}

/**
 * Codifica uma árvore no mesmo formato (usado nos testes e, no futuro, para
 * exportar 3MF já pintado). Árvore: { state } ou { sides, special, children }.
 */
export function encodePaint(tree) {
  const bits = [];
  const push2 = (v) => { bits.push(v & 1, (v >> 1) & 1); };
  const walk = (n) => {
    if (n.children) {
      push2(n.sides);
      push2(n.special);
      for (let i = n.children.length - 1; i >= 0; i--) walk(n.children[i]);
      return;
    }
    push2(0);
    const s = n.state;
    if (s < 3) { push2(s); return; }
    bits.push(1, 1);
    if (s <= 16) {
      const e = s - 3;
      for (let i = 0; i < 4; i++) bits.push((e >> i) & 1);
    } else {
      bits.push(0, 1, 1, 1);
      const e = s - 17;
      for (let i = 0; i < 8; i++) bits.push((e >> i) & 1);
    }
  };
  walk(tree);
  let out = '';
  for (let i = 0; i < bits.length; i += 4) {
    const v = bits[i] | (bits[i + 1] << 1) | (bits[i + 2] << 2) | (bits[i + 3] << 3);
    out = v.toString(16).toUpperCase() + out;
  }
  return out;
}
