// Guarda a cena sozinho depois de cada mudança e a traz de volta ao abrir o app.
import { state, onChange, makePart, commit, touch } from './state.js';
import { createSceneStore } from './io/scenestore.js';

const snapshot = () => ({
  name: state.name, nextJoint: state.nextJoint, extraPlates: state.extraPlates,
  filaments: state.filaments.map((f) => ({ ...f })), parts: state.parts.slice(),
});
// Seleção não conta: só o que é guardado
const signature = () => [state.name, state.nextJoint, state.extraPlates, state.filaments.map((f) => f.color).join(),
  state.parts.map((p) => `${p.id}:${p.name}:${p.filament}:${p.group}:${p.hidden ? 1 : 0}`).join('|')].join('\n');

/**
 * `dbName` null = não guarda nada (página de testes). `onState(info)` recebe { mode, at, bytes, error, backup }, com
 * mode: 'off' | 'other' (outra aba guarda) | 'saving' | 'saved' | 'empty' | 'error'.
 */
export function createSceneKeeper({ dbName, onState }) {
  const store = dbName ? createSceneStore(dbName) : null;
  const FLAG = `${dbName}.restoring`; // ligado enquanto a cena abre: se a aba cair no meio, não tenta de novo sozinha
  const PREF = `${dbName}.keepScene`;
  const info = { mode: store ? 'empty' : 'off', at: 0, bytes: 0, error: null, backup: null, backupError: null };
  let on = !!store && localStorage.getItem(PREF) !== '0';
  let owner = false; // esta aba é a que guarda (duas abas escrevendo na mesma gaveta se atropelariam)
  let ready = false; // só guarda depois de decidir o que fazer com a cena guardada
  let saved = null; // assinatura do que está guardado
  let timer = 0;
  let chain = Promise.resolve();

  const tell = (patch = {}) => { Object.assign(info, patch); onState({ ...info, on }); };
  const queue = (fn) => { const p = chain.then(fn); chain = p.catch(() => {}); return p; };

  async function takeTurn() {
    if (!navigator.locks) { owner = true; return true; }
    const hold = (opts) => new Promise((res) => {
      navigator.locks.request(`${dbName}-cena`, opts, () => { owner = true; res(true); return new Promise(() => {}); }).catch(() => res(false));
    });
    // Ao recarregar, a página antiga leva um instante para soltar a vez
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 800);
    const got = await hold({ signal: ac.signal });
    clearTimeout(t);
    // Outra aba está com a vez: quando ela fechar, esta passa a guardar. Olha a cada 5 s em vez de entrar na fila:
    // assim a outra aba, se só recarregar, volta a tempo e continua com a cena dela.
    if (!got) {
      const poll = setInterval(() => navigator.locks.request(`${dbName}-cena`, { ifAvailable: true }, async (lock) => {
        if (!lock) return undefined;
        clearInterval(poll);
        owner = true;
        saved = null;
        try {
          await store.move('current', 'backup'); // a cena da aba que fechou não se perde
          await refreshBackup();
          tell({ mode: 'empty' });
        } catch (err) { console.error(err); tell({ mode: 'error', error: err }); }
        ready = true;
        changed();
        return new Promise(() => {});
      }).catch(() => {}), 5000);
    }
    return got;
  }

  function changed() {
    if (!store || !on || !owner || !ready || signature() === saved) return;
    clearTimeout(timer);
    timer = setTimeout(flush, 1000);
    if (info.mode !== 'saving') tell({ mode: 'saving' });
  }

  /** Guarda já (sem esperar o intervalo). */
  function flush() {
    clearTimeout(timer);
    timer = 0;
    if (!store || !on || !owner || !ready) return Promise.resolve();
    return queue(async () => {
      const sig = signature(), scene = snapshot();
      if (sig === saved) { if (info.mode === 'saving') tell({ mode: scene.parts.length ? 'saved' : 'empty' }); return; }
      try {
        const r = await store.save('current', scene);
        saved = sig;
        tell({ mode: scene.parts.length ? 'saved' : 'empty', error: null, ...r });
      } catch (err) {
        console.error(err);
        tell({ mode: 'error', error: err });
      }
      if (signature() !== saved && info.mode !== 'error') changed();
    });
  }

  const refreshBackup = async () => { tell({ backup: await store.info('backup') }); };
  const apply = (scene) => {
    const parts = scene.parts.map((d) => {
      const p = makePart(d);
      p.hidden = !!d.hidden;
      store.adopt(p, d.key);
      return p;
    });
    return { parts, name: scene.name, filaments: scene.filaments, nextJoint: scene.nextJoint || 1, extraPlates: scene.extraPlates || 0 };
  };

  onChange(changed);
  document.addEventListener('visibilitychange', () => { if (document.hidden && timer) flush(); });
  // Fechar de propósito enquanto a cena abre não é queda
  window.addEventListener('pagehide', () => { if (timer) flush(); if (store) localStorage.removeItem(FLAG); });
  // Ainda guardando: o navegador pergunta antes de fechar, em vez de perder a mudança
  window.addEventListener('beforeunload', (e) => { if (info.mode === 'saving') { flush(); e.preventDefault(); } });

  return {
    /**
     * Ao abrir o app. Se da última vez a cena não terminou de abrir, `askCrashed(info, backup)` pergunta: 'open' tenta de
     * novo; outra resposta começa vazio e a deixa como cena anterior. Devolve { count, at, name } da cena aberta,
     * { error } se não deu para ler, ou null.
     */
    async start({ askCrashed, beforeLoad }) {
      if (!store) { tell(); return null; }
      let out = null;
      try {
        await takeTurn();
        if (!owner) { tell({ mode: 'other' }); return null; }
        await refreshBackup();
        const cur = on ? await store.info('current') : null;
        if (cur?.count) {
          let go = 'open';
          if (localStorage.getItem(FLAG)) go = await askCrashed(cur, info.backup);
          if (go === 'open') {
            localStorage.setItem(FLAG, '1');
            beforeLoad?.(cur);
            const scene = await store.load('current');
            if (!state.parts.length) {
              Object.assign(state, apply(scene));
              saved = signature();
              touch();
              out = cur;
              tell({ mode: 'saved', at: cur.at, bytes: cur.bytes });
            } else {
              // Já abriram um arquivo enquanto isso: a cena guardada não passa por cima, vira a anterior
              await store.move('current', 'backup');
              await refreshBackup();
            }
            // Só desliga depois de a vista desenhar: é aí que falta memória
            setTimeout(() => localStorage.removeItem(FLAG), 1500);
          } else {
            localStorage.removeItem(FLAG);
            await store.move('current', 'backup');
            await refreshBackup();
          }
        }
      } catch (err) {
        console.error(err);
        localStorage.removeItem(FLAG);
        saved = signature(); // não grava uma cena vazia por cima do que não deu para ler
        tell({ mode: 'error', error: err });
        out = { error: err };
      } finally {
        if (owner) { ready = true; changed(); }
      }
      return out;
    },

    /** Guarda a cena de agora como "anterior" (antes de Substituir ou Resetar). */
    async backup(scene = snapshot()) {
      if (!store || !on || !owner || !scene.parts.length) return false;
      return queue(async () => {
        try {
          await store.save('backup', scene);
          tell({ backupError: null });
          await refreshBackup();
          return true;
        } catch (err) { console.error(err); tell({ backupError: err }); return false; }
      });
    },

    /** Troca a cena de agora pela anterior (e vice-versa). Entra no desfazer. */
    async swapBackup() {
      // Guarda a de agora em dia e só então troca as gavetas, de uma vez: nenhuma das duas se perde no meio
      await this.flush();
      if (info.mode === 'error') throw new Error('Não consegui guardar a cena de agora, então nada foi trocado. Exporte o 3MF e tente de novo.');
      const scene = await queue(() => store.load('backup'));
      if (!scene) return null;
      await queue(() => store.swap());
      const next = apply(scene);
      state.selected.clear();
      commit(next);
      await refreshBackup();
      return next;
    },

    async forgetBackup() { await queue(() => store.remove('backup')); await refreshBackup(); },

    /** Liga ou desliga; desligar apaga o que está guardado. */
    async setOn(v) {
      on = v;
      localStorage.setItem(PREF, v ? '1' : '0');
      clearTimeout(timer);
      timer = 0;
      saved = null;
      if (!v && store && owner) { await queue(() => store.remove('current', 'backup')); info.backup = null; }
      tell({ mode: owner || !store ? 'empty' : 'other', error: null });
      changed();
    },
    flush,
    get on() { return on; },
    get info() { return { ...info }; },
  };
}
