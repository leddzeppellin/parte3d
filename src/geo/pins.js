// Encaixes editados um a um antes do corte (sem dependências; roda na página e no worker).
//
// Um pino ("ficha") guarda as próprias medidas, em mm:
//   { p: [x, y, z] na face do corte, kind: 'dowel' | 'plug' | 'snap', shape: 'cyl' | 'sq' | 'hex' | 'tri' | 'd',
//     style: 'prism' | 'frustum' | 'chamfer', size (diâmetro ou largura entre faces), len2 (comprimento do retângulo;
//     0 = igual à largura), up / down (quanto entra na peça de cada lado), tol (folga), angle (giro em graus),
//     male: 'up' | 'down' (peça em que o pino preso nasce) }
// `up` é a peça do lado para onde a normal do corte aponta (o recorte, no contorno; a peça A, no corte por plano).

const clampNum = (v, lo, hi, d) => { const x = +v; return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d; };

export const PIN_LIMITS = { size: [1, 50], len2: [0, 80], depth: [1, 60], tol: [0, 1] };

/** Ficha completa e dentro dos limites, sem combinação impossível (cônico solto, pressão quadrada...). */
export function normPin(s) {
  const kind = ['dowel', 'plug', 'snap'].includes(s.kind) ? s.kind : 'dowel';
  const shape = kind === 'snap' ? 'cyl' : ['cyl', 'sq', 'hex', 'tri', 'd'].includes(s.shape) ? s.shape : 'cyl';
  let style = ['prism', 'frustum', 'chamfer'].includes(s.style) ? s.style : 'prism';
  // Cônico só preso (solto não imprime em pé); no de pressão a fenda e o ressalto mandam
  if (kind === 'snap' || (kind === 'dowel' && style === 'frustum')) style = 'prism';
  const size = clampNum(s.size, ...PIN_LIMITS.size, 5);
  const l2 = clampNum(s.len2, ...PIN_LIMITS.len2, 0);
  return {
    p: [...s.p], kind, shape, style, size,
    len2: shape === 'sq' && l2 >= 1 ? l2 : 0,
    up: clampNum(s.up, ...PIN_LIMITS.depth, 6), down: clampNum(s.down, ...PIN_LIMITS.depth, 6),
    tol: clampNum(s.tol, ...PIN_LIMITS.tol, 0.15),
    angle: ((clampNum(s.angle, -3600, 3600, 0) + 180) % 360 + 360) % 360 - 180,
    male: s.male === 'down' ? 'down' : 'up',
  };
}

/** Lados em que o pino abre furo: o solto nos dois; o preso só na peça em que ele entra. */
export const holeSides = (s) => (s.kind === 'dowel' ? ['up', 'down'] : [s.male === 'up' ? 'down' : 'up']);

/** Copia as medidas de um pino para outro (o lugar continua o dele). */
export const copyPinSettings = (from, to) => normPin({ ...from, p: to.p });

/** Ajusta o fundo de cada lado ao que cabe (`room` = { up, down }, mm). null se algum lado não tem nem 1 mm. */
export function fitPinDepth(s, room) {
  if (!room) return null;
  const out = { ...s };
  for (const side of holeSides(s)) {
    if (!(room[side] >= 1)) return null;
    out[side] = Math.min(s[side], room[side]);
  }
  return out;
}

const n1 = (v) => v.toLocaleString('pt-BR', { maximumFractionDigits: 1 });

/** Gravidade da conferência: 'bad' (fura parede, sai da face, bate noutro pino), 'warn' (parede fina) ou 'ok'. */
export const pinLevel = (issues) => (!issues?.length ? 'ok' : issues.some((i) => i.type !== 'thin') ? 'bad' : 'warn');

/** Texto simples do que há de errado com um pino. `names` = { up, down } (nome das duas peças); `room` do worker. */
export function pinIssueText(issues, names, room = null, foreign = [], own = Infinity) {
  const cabe = (side) => (room ? (room[side] >= 1 ? ` Ali cabem até ${n1(room[side])} mm.` : ' Ali não cabe pino: mude de lugar ou diminua.') : '');
  return (issues || []).map((i) => ({
    face: 'Passa da borda da face do corte: puxe para dentro ou diminua.',
    through: `Fura a parede (${names[i.side]}).${cabe(i.side)}`,
    thin: `Parede fina em volta do furo, menos de 1 mm (${names[i.side]}).${cabe(i.side)}`,
    side: `O furo passa para a outra peça, porque a divisa é curva ali (${names[i.side]}): puxe para o meio da face ou encurte.`,
    near: i.other >= own ? `Encosta num pino da divisa ${foreign[i.other - own]?.joint ?? ''}: afaste os dois.` : `Encosta no pino ${(i.other ?? 0) + 1}: afaste os dois.`,
  }[i.type] || '')).filter(Boolean).join(' ');
}
