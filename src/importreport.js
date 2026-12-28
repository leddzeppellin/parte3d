// Relatório da importação em linguagem simples (sem dependências: só textos; a tela é montada em main.js).
const n0 = (v) => v.toLocaleString('pt-BR');
const mm = (v) => `${v.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mm`;
const pl = (n, one, many) => `${n0(n)} ${n === 1 ? one : many}`;

/**
 * Situação de uma peça que entrou. `v` = resposta da op `validate` com `report`.
 * Devolve { state: 'ok' | 'fixed' | 'bad', verdict, did (o que o app consertou), warn }.
 */
export function judge(v, size = null) {
  if (v.failed) {
    return {
      state: 'bad',
      verdict: v.failed === 'flat'
        ? 'Fechada: não. É uma superfície sem espessura, não um sólido: não dá para imprimir nem cortar assim.'
        : 'Fechada: não. Dá para ver e mover, mas cortes, divisão e encaixes podem falhar.',
      did: [], warn: '',
    };
  }
  const h = v.before, r = v.repair, did = [];
  if (v.insideOut) did.push('a peça estava do avesso (todas as faces para dentro): virei para fora');
  if (r?.flipped) did.push(`${pl(r.flipped, 'face ao contrário virada', 'faces ao contrário viradas')}`);
  if (r?.removed) did.push(`${pl(r.removed, 'face defeituosa refeita', 'faces defeituosas refeitas')}`);
  if (r?.filled && h.holes) did.push(`${pl(h.holes, 'buraco tampado', 'buracos tampados')}`);
  if (!did.length && h && !h.closed) did.push('frestas mínimas soldadas');
  // Tampa reta num buraco grande muda a peça: não pode passar como conserto sem importância
  const big = size ? Math.max(...size) : 0;
  const warn = r?.filled && h.maxHole > big * 0.1 && h.maxHole > 2
    ? `O maior buraco tinha ${mm(h.maxHole)} e ganhou uma tampa reta: confira se era para ser fechado ali.` : '';
  return {
    state: did.length ? 'fixed' : 'ok',
    verdict: did.length ? 'Fechada: sim, depois do conserto.' : 'Fechada: sim. Pronta para cortar e imprimir.',
    did, warn,
  };
}

/** Linhas de números de uma peça: [rótulo, valor, explicação, tem problema?]. `h` = meshHealth. */
export function healthLines(h) {
  return [
    ['Faces', n0(h.triangles), 'Triângulos que formam a superfície da peça', false],
    ['Buracos', h.openEdges ? `${n0(h.holes)} (${pl(h.openEdges, 'aresta aberta', 'arestas abertas')}, o maior com ${mm(h.maxHole)})` : 'nenhum',
      'Lugares onde falta superfície: o fatiador não sabe o que é dentro e o que é fora', h.openEdges > 0],
    ['Arestas com 3 ou mais faces', h.nonManifoldEdges ? n0(h.nonManifoldEdges) : 'nenhuma',
      'Superfícies grudadas ou repetidas no mesmo lugar (não-manifold)', h.nonManifoldEdges > 0],
    ['Faces ao contrário', h.flippedEdges ? `sim (${pl(h.flippedEdges, 'aresta', 'arestas')} entre faces opostas)` : 'nenhuma',
      'Faces viradas para dentro no meio de faces viradas para fora', h.flippedEdges > 0],
  ];
}

/** Uma linha para o alto do relatório e a barra de status. */
export function reportSummary(rows) {
  const bad = rows.filter((r) => r.state === 'bad').length, fixed = rows.filter((r) => r.state === 'fixed').length;
  if (bad) return `${pl(bad, 'peça não é fechada', 'peças não são fechadas')}${fixed ? ` e ${pl(fixed, 'foi consertada', 'foram consertadas')}` : ''}`;
  if (fixed) return `Tudo fechado; ${pl(fixed, 'peça consertada', 'peças consertadas')} ao abrir`;
  return rows.length === 1 ? 'Malha fechada, sem defeitos' : `As ${n0(rows.length)} peças são fechadas, sem defeitos`;
}

/** Resultado do Fechar malha (op `repair`), sem prometer o que não aconteceu. */
export function closeText(r, size = null) {
  const h = r.before;
  if (r.ok) {
    if (h.closed && !r.removed && !r.filled) return 'A malha já estava fechada: nada mudou no formato.';
    const did = [];
    if (h.holes) did.push(pl(h.holes, 'buraco tampado', 'buracos tampados'));
    if (r.flipped) did.push(pl(r.flipped, 'face virada', 'faces viradas'));
    if (r.removed) did.push(pl(r.removed, 'face defeituosa refeita', 'faces defeituosas refeitas'));
    const big = size ? Math.max(...size) : 0;
    return `Malha fechada${did.length ? `: ${did.join(', ')}` : ''}.`
      + (r.dropped ? ` ${pl(r.dropped, 'pedaço sem espessura não fechava e saiu da peça', 'pedaços sem espessura não fechavam e saíram da peça')}.` : '')
      + (h.maxHole > big * 0.1 && h.maxHole > 2 ? ` O maior buraco tinha ${mm(h.maxHole)} e ganhou uma tampa reta: confira na tela.` : '')
      + ' Ctrl+Z desfaz.';
  }
  const a = r.after, left = [];
  if (a.openEdges) left.push(pl(a.openEdges, 'aresta aberta', 'arestas abertas'));
  if (a.nonManifoldEdges) left.push(pl(a.nonManifoldEdges, 'aresta com 3 ou mais faces', 'arestas com 3 ou mais faces'));
  if (a.flippedEdges) left.push(pl(a.flippedEdges, 'aresta entre faces opostas', 'arestas entre faces opostas'));
  return `Não consegui fechar esta malha${left.length ? ` (na melhor tentativa ainda sobraram ${left.join(', ')})` : ' (o resultado não tinha volume)'}. A peça ficou como estava. `
    + 'Tente "Reconstruir peças selecionadas" no painel Esboço (refaz a superfície e perde detalhe fino) ou conserte no programa em que ela foi modelada.';
}
