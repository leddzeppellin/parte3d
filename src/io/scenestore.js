// Cena guardada no próprio navegador (IndexedDB): nada sai do computador.
//
// Duas gavetas: 'current' (a cena de agora) e 'backup' (a de antes de Substituir ou Resetar). As malhas ficam à parte,
// uma por peça: as peças são imutáveis, então guardar de novo só escreve as que mudaram. Tudo numa transação só: se a
// aba fechar no meio, fica a cena anterior inteira.
const FIELDS = ['name', 'filament', 'group', 'pin', 'hidden'];
const wait = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });

/** Tamanho da peça na memória (bytes). `home` igual às posições não conta duas vezes. */
export function partBytes(p) {
  const arrays = new Set([p.positions, p.indices, p.home, p.paint?.tris, p.paint?.fil].filter(Boolean));
  let s = 0;
  for (const a of arrays) s += a.byteLength ?? a.length * 8; // `fil` pode ser lista comum
  return s;
}

export function createSceneStore(dbName = 'parte3d') {
  const keys = new WeakMap(); // peça → chave da malha guardada
  let opening = null;

  function open() {
    opening ||= new Promise((res, rej) => {
      const req = indexedDB.open(dbName, 1);
      req.onupgradeneeded = () => { req.result.createObjectStore('scenes'); req.result.createObjectStore('meshes'); };
      req.onsuccess = () => {
        const db = req.result;
        // Outra aba (ou o teste) quer apagar ou atualizar o banco: solta e reabre quando precisar
        db.onversionchange = () => { db.close(); opening = null; };
        res(db);
      };
      req.onerror = () => rej(req.error);
      req.onblocked = () => rej(new Error('O armazenamento do navegador está ocupado por outra aba.'));
    }).catch((err) => { opening = null; throw err; });
    return opening;
  }

  /** Roda `fn(scenes, meshes)` numa transação de escrita e apaga no fim as malhas que nenhuma gaveta usa. */
  async function write(fn) {
    const db = await open();
    const tx = db.transaction(['scenes', 'meshes'], 'readwrite');
    const end = new Promise((res, rej) => { tx.oncomplete = res; tx.onabort = () => rej(tx.error || new Error('gravação interrompida')); });
    end.catch(() => {}); // tratado no await de baixo
    try {
      const scenes = tx.objectStore('scenes'), meshes = tx.objectStore('meshes');
      await fn(scenes, meshes);
      const used = new Set((await wait(scenes.getAll())).flatMap((s) => s.parts.map((p) => p.key)));
      for (const k of await wait(meshes.getAllKeys())) if (!used.has(k)) meshes.delete(k);
    } catch (err) {
      try { tx.abort(); } catch { /* já encerrada */ }
      throw tx.error || err;
    }
    await end;
  }

  return {
    /** Guarda `scene` ({ name, filaments, nextJoint, extraPlates, parts }) na gaveta `slot`. Devolve { bytes, at }. */
    async save(slot, scene) {
      const at = Date.now();
      const parts = scene.parts.map((p) => {
        if (!keys.has(p)) keys.set(p, crypto.randomUUID?.() || `${at}-${Math.random()}`);
        return { key: keys.get(p), ...Object.fromEntries(FIELDS.map((k) => [k, p[k]])) };
      });
      const bytes = scene.parts.reduce((s, p) => s + partBytes(p), 0);
      const { name, nextJoint, extraPlates } = scene;
      const meta = { v: 1, at, bytes, name, nextJoint, extraPlates, filaments: scene.filaments.map((f) => ({ ...f })), parts };
      await write(async (scenes, meshes) => {
        const have = new Set(await wait(meshes.getAllKeys()));
        for (const p of scene.parts) {
          const k = keys.get(p);
          if (!have.has(k)) meshes.put({ positions: p.positions, indices: p.indices, paint: p.paint, home: p.home, pins: p.pins }, k);
        }
        scenes.put(meta, slot);
      });
      return { bytes, at };
    },

    /** Lê a gaveta: { ...cena, parts: [dados para makePart] } ou null. Peça faltando = erro (nunca meia cena calada). */
    async load(slot) {
      const db = await open();
      const tx = db.transaction(['scenes', 'meshes']);
      const meta = await wait(tx.objectStore('scenes').get(slot));
      if (!meta) return null;
      const list = await Promise.all(meta.parts.map((p) => wait(tx.objectStore('meshes').get(p.key))));
      if (list.some((m) => !m?.positions?.length || !m.indices?.length)) throw new Error('a cena guardada está incompleta');
      return { ...meta, parts: meta.parts.map((p, i) => ({ ...p, ...list[i] })) };
    },

    /** Peça que acabou de ser lida: guardar de novo não precisa escrever a malha outra vez. */
    adopt(part, key) { keys.set(part, key); },

    /** Resumo da gaveta sem ler as malhas: { at, bytes, name, count } ou null. */
    async info(slot) {
      const db = await open();
      const m = await wait(db.transaction('scenes').objectStore('scenes').get(slot));
      return m ? { at: m.at, bytes: m.bytes, name: m.name, count: m.parts.length } : null;
    },

    /** Passa o conteúdo de uma gaveta para outra (o que estava no destino sai). Gaveta vazia não muda nada. */
    async move(from, to) {
      await write(async (scenes) => {
        const m = await wait(scenes.get(from));
        if (!m) return;
        scenes.delete(from);
        if (m.parts.length) scenes.put(m, to);
      });
    },

    /** Troca a cena de agora pela anterior. */
    async swap() {
      await write(async (scenes) => {
        const cur = await wait(scenes.get('current')), old = await wait(scenes.get('backup'));
        if (!old) return;
        scenes.put(old, 'current');
        if (cur?.parts.length) scenes.put(cur, 'backup'); else scenes.delete('backup');
      });
    },

    async remove(...slots) { await write(async (scenes) => { for (const s of slots) scenes.delete(s); }); },

    /** Fecha a conexão (testes). */
    async close() { const db = await opening; db?.close(); opening = null; },
  };
}
