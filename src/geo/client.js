// Ponte com o worker de geometria: cada chamada vira uma Promise.
//
// Se o worker cair (falta de memória, "Aborted()" do WASM), as chamadas pendentes falham com um erro marcado
// `fatal` e o worker é recriado: a próxima operação funciona sem precisar recarregar a página.
const pending = new Map();
let seq = 0;
let worker = null;

/** Erros depois dos quais o WASM do worker não é mais confiável. */
const FATAL = /Aborted|out of memory|memory access out of bounds|allocation failed|Array buffer allocation|Invalid array length/i;

function start() {
  if (worker) return;
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => {
    const { id, ok, result, error, progress } = e.data;
    const p = pending.get(id);
    if (!p) return;
    if (progress) { p.onProgress?.(progress.value, progress.text); return; }
    pending.delete(id);
    if (ok) { p.resolve(result); return; }
    const err = new Error(error);
    if (FATAL.test(error || '')) {
      err.fatal = true;
      p.reject(err);
      restart(err.message, true);
      return;
    }
    p.reject(err);
  };
  worker.onerror = (e) => {
    e.preventDefault?.();
    const reason = e.message || 'erro ao carregar a biblioteca de geometria';
    restart(reason, FATAL.test(reason));
  };
  worker.onmessageerror = () => restart('mensagem grande demais para o worker', true);
}

/** Encerra o worker atual, falha tudo o que estava pendente e começa outro. */
function restart(reason, fatal = true) {
  for (const p of pending.values()) {
    const err = new Error(fatal ? `O processamento parou (${reason}). Provável falta de memória.` : `Falha no worker: ${reason}`);
    err.fatal = fatal;
    p.reject(err);
  }
  pending.clear();
  try { worker?.terminate(); } catch { /* já encerrado */ }
  // Se o worker nem carrega (ex.: sem internet na primeira visita), não reinicia em laço
  const now = Date.now();
  const wait = now - lastRestart < 3000 ? 3000 : 0;
  lastRestart = now;
  worker = null;
  setTimeout(start, wait);
}
let lastRestart = 0;

start();

/**
 * Cancela o que o worker está fazendo: as chamadas pendentes falham com um erro marcado `cancelled` (não é falta de
 * memória) e um worker novo começa. Nada da cena muda, porque as operações só trocam peças depois de terminar.
 */
export function cancelAll() {
  for (const p of pending.values()) {
    const err = new Error('Cancelado.');
    err.cancelled = true;
    p.reject(err);
  }
  pending.clear();
  try { worker?.terminate(); } catch { /* já encerrado */ }
  worker = null;
  start();
}

/** Só os campos de geometria de uma peça (o resto não precisa ir para o worker). */
export const geom = (part) => ({ positions: part.positions, indices: part.indices, paint: part.paint });

export function run(op, payload = {}, onProgress) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, onProgress });
    try {
      if (!worker) start();
      worker.postMessage({ id, op, payload });
    } catch (err) {
      pending.delete(id);
      if (err instanceof RangeError || /memory|allocation/i.test(err?.message)) err.fatal = true;
      reject(err);
    }
  });
}
