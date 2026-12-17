// Estado da aplicação + histórico (desfazer/refazer).
// As peças são imutáveis: cada operação cria peças novas, então o histórico
// guarda só referências (barato em memória).

export const PALETTE = [
  '#f2f2f2', '#f28c28', '#2f6fde', '#d93b3b', '#3fb950', '#2b2b2b', '#f5d90a', '#9b59b6',
  '#00a6a6', '#ff6fb5', '#8b5a2b', '#9aa1b1', '#7bd88f', '#ffb15e', '#5ac8fa', '#c0392b',
];

let nextId = 1;

export function makePart(data) {
  return {
    id: nextId++,
    name: data.name || 'Peça',
    positions: data.positions,
    indices: data.indices,
    filament: data.filament || 1,
    paint: data.paint || null,
    // Posições dos vértices no lugar de montagem (ver src/geo/assemble.js); some se a malha mudar
    home: data.home && data.positions && data.home.length === data.positions.length ? data.home : null,
    // Pinos de cortes anteriores, no lugar de montagem (como `home`): para avisar se um corte novo os atravessa
    pins: data.pins?.length && data.home && data.positions && data.home.length === data.positions.length ? data.pins : null,
    // Grupo (número): peças do mesmo grupo são selecionadas e movidas juntas
    group: data.group ?? null,
    // Pino solto gerado por corte ou divisão por cor (vai junto na exportação das peças dele)
    pin: !!data.pin,
    hidden: false,
  };
}

export const state = {
  name: 'modelo',
  parts: [],
  filaments: PALETTE.slice(0, 4).map((color) => ({ color, auto: true })),
  selected: new Set(),
  // Próximo número de junta gravado nas faces de corte (1, 2, 3...)
  nextJoint: 1,
  // Mesas vazias criadas com "+" (quantas mesas mostrar, no mínimo): entra no desfazer
  extraPlates: 0,
};

const past = [];
const future = [];
const listeners = new Set();

export const onChange = (fn) => listeners.add(fn);
const emit = () => listeners.forEach((fn) => fn(state));

const snapshot = () => ({
  parts: state.parts, filaments: state.filaments.map((f) => ({ ...f })), name: state.name, nextJoint: state.nextJoint,
  extraPlates: state.extraPlates,
});

/** Aplica uma mudança registrando no histórico. */
export function commit(change) {
  past.push(snapshot());
  if (past.length > 50) past.shift();
  future.length = 0;
  Object.assign(state, change);
  const ids = new Set(state.parts.map((p) => p.id));
  for (const id of [...state.selected]) if (!ids.has(id)) state.selected.delete(id);
  emit();
}

/** Mudança sem histórico (seleção, visibilidade). */
export function touch() { emit(); }

export function undo() {
  if (!past.length) return false;
  future.push(snapshot());
  Object.assign(state, past.pop());
  emit();
  return true;
}

export function redo() {
  if (!future.length) return false;
  past.push(snapshot());
  Object.assign(state, future.pop());
  emit();
  return true;
}

export const canUndo = () => past.length > 0;
export const canRedo = () => future.length > 0;

/** Garante que existam filamentos até o número n. */
export function ensureFilaments(n) {
  const fil = state.filaments.slice();
  while (fil.length < n) fil.push({ color: PALETTE[fil.length % PALETTE.length], auto: true });
  return fil;
}

/** Ids das peças do mesmo grupo de `id` (ou só ele, se não tiver grupo). */
export function groupIds(parts, id) {
  const p = parts.find((x) => x.id === id);
  if (!p || p.group == null) return [id];
  return parts.filter((x) => x.group === p.group).map((x) => x.id);
}

/**
 * Seleção depois de clicar na peça `id` (null = no vazio), levando o grupo junto. Sem `additive`: seleciona só o
 * grupo (clicar de novo no que já é a seleção inteira desmarca); com `additive`: liga/desliga o grupo.
 */
export function pickWithGroup(parts, selected, id, additive) {
  const out = new Set(selected);
  if (id == null) { if (!additive) out.clear(); return out; }
  const ids = groupIds(parts, id);
  if (additive) {
    const on = !ids.every((x) => out.has(x));
    for (const x of ids) if (on) out.add(x); else out.delete(x);
    return out;
  }
  const only = out.size === ids.length && ids.every((x) => out.has(x));
  out.clear();
  if (!only) ids.forEach((x) => out.add(x));
  return out;
}

/** Peças com `ids` num grupo novo (número seguinte ao maior em uso); devolve a lista nova de peças. */
export function groupParts(parts, ids, on = true) {
  const set = new Set(ids);
  const g = on ? Math.max(0, ...parts.map((p) => p.group || 0)) + 1 : null;
  return parts.map((p) => (set.has(p.id) ? { ...p, group: g } : p));
}

export function selectedParts() {
  const sel = state.parts.filter((p) => state.selected.has(p.id));
  if (sel.length) return sel;
  const visible = state.parts.filter((p) => !p.hidden);
  return visible.length === 1 ? visible : [];
}
