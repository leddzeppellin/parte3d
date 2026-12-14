// Ponte com o worker de geometria: cada chamada vira uma Promise.
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
const pending = new Map();
let seq = 0;

worker.onmessage = (e) => {
  const { id, ok, result, error, progress } = e.data;
  const p = pending.get(id);
  if (!p) return;
  if (progress) { p.onProgress?.(progress.value, progress.text); return; }
  pending.delete(id);
  if (ok) p.resolve(result);
  else p.reject(new Error(error));
};

worker.onerror = (e) => {
  for (const p of pending.values()) p.reject(new Error(`Falha no worker: ${e.message || 'erro ao carregar a biblioteca de geometria'}`));
  pending.clear();
};

/** Só os campos de geometria de uma peça (o resto não precisa ir para o worker). */
export const geom = (part) => ({ positions: part.positions, indices: part.indices, paint: part.paint });

export function run(op, payload = {}, onProgress) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, onProgress });
    worker.postMessage({ id, op, payload });
  });
}
