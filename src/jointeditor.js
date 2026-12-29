// Edição dos encaixes na prévia do corte (contorno e plano): cada pino tem as próprias medidas, é arrastado na face
// do corte e conferido pelo worker enquanto se mexe. Nada é cortado aqui: quem chama pega `pins()` na hora de cortar.
import { run } from './geo/client.js';
import { normPin, holeSides, copyPinSettings, fitPinDepth, pinLevel, pinIssueText } from './geo/pins.js';

const $ = (id) => document.getElementById(id);
const n1 = (v) => v.toLocaleString('pt-BR', { maximumFractionDigits: 1 });
const KIND = { dowel: 'solto', plug: 'preso', snap: 'de pressão' };

export function createJointEditor({ viewer, status, onChange }) {
  let S = null; // { items: [{ id, spec, fr, mesh, issues, room }], sel (id), names, base, undo: [], edited, adding }
  let ids = 0;
  let apart = localStorage.getItem('parte3d.jointApart') === '1';

  const index = (id) => S.items.findIndex((q) => q.id === id);
  const current = () => (S && S.items[index(S.sel)]) || null;
  const others = (i) => [...S.items.map((q, k) => (k === i ? null : q.spec)), ...S.foreign];
  const issueText = (q) => pinIssueText(q.issues, S.names, q.room, S.foreign, S.items.length);
  const snapshot = () => ({ sel: S.sel, items: S.items.map((q) => ({ ...q, spec: { ...q.spec } })) });

  /** Guarda o estado para o Desfazer. Mudanças seguidas do mesmo tipo (arrastar, roda) contam como uma. */
  function remember(tag = null) {
    if (tag && S.tag === tag) return;
    S.tag = tag;
    S.undo.push(snapshot());
    if (S.undo.length > 100) S.undo.shift();
  }

  function draw() {
    if (!S) return;
    viewer.setJointPins(S.items.map((q) => ({
      mesh: q.mesh, p: q.spec.p, fr: q.fr, angle: q.spec.angle, level: pinLevel(q.issues), selected: q.id === S.sel,
      lift: q.spec.kind !== 'dowel' && q.spec.male === 'up', size: Math.max(q.spec.size, q.spec.len2),
      turn: q.spec.shape !== 'cyl',
    })));
  }

  function spread() {
    // Afasta o bastante para o maior pino aparecer inteiro entre as duas peças
    const deep = S.items.reduce((m, q) => Math.max(m, q.spec.up + q.spec.down), 12);
    viewer.setJointApart(apart ? deep * 1.6 + 6 : 0);
  }

  // --- Conferência no worker: uma por vez; se mudou de novo enquanto conferia, repete com o último estado
  let running = false;
  const queue = new Map(); // id → medir também o que cabe (full)
  function check(id, full = true) {
    queue.set(id, full || queue.get(id) || false);
    if (!running) pump();
  }
  async function pump() {
    running = true;
    try {
      while (S && queue.size) {
        const [id, full] = queue.entries().next().value;
        queue.delete(id);
        const i = index(id);
        if (i < 0) continue;
        const keep = S, item = S.items[i], sent = { ...item.spec };
        let r;
        try {
          r = await run('pinCheck', { pin: sent, others: others(i), full, joint: S.joint });
        } catch (err) {
          if (S === keep) status(err.message, true);
          continue;
        }
        if (S !== keep || index(id) < 0) continue;
        item.mesh = r.mesh;
        item.issues = r.issues;
        if (r.room) item.room = r.room;
        // Só acerta o lugar se o pino não andou enquanto isso (senão ele voltaria para trás na mão do usuário)
        if (item.spec.p.every((v, k) => v === sent.p[k])) { item.spec.p = [...r.p]; item.fr = r.fr; }
        if (item.autofit && r.room) {
          item.autofit = false;
          const fit = r.issues.length ? fitPinDepth(item.spec, r.room) : null;
          if (fit && holeSides(fit).some((s) => fit[s] !== item.spec[s])) { item.spec = normPin(fit); check(id); }
        }
        draw();
        render();
      }
    } finally {
      running = false;
      if (S && queue.size) pump();
    }
  }

  /** Confere de novo quem mudou e, por causa do "encosta no pino", os outros. */
  function checkAll(first) {
    if (first != null) check(first);
    for (const q of S.items) if (q.id !== first) check(q.id, false);
  }

  function changed(id) {
    S.edited = true;
    draw();
    render();
    onChange?.();
    if (id === undefined) checkAll(); else checkAll(id);
  }

  function patch(values, tag = null) {
    const q = current();
    if (!q) return;
    remember(tag);
    q.spec = normPin({ ...q.spec, ...values });
    changed(q.id);
  }

  // --- Painel ---------------------------------------------------------------------
  const num = (id, v) => { if (document.activeElement !== $(id)) $(id).value = +v.toFixed(2); };

  function render() {
    $('joint-editor').hidden = !S;
    if (!S) return;
    $('je-apart').checked = apart;
    $('je-edit').hidden = !!S.viewOnly;
    if (S.viewOnly) return;
    const list = $('je-list');
    list.textContent = '';
    S.items.forEach((q, i) => {
      const b = document.createElement('button');
      const level = pinLevel(q.issues);
      b.className = `je-chip ${level}${q.id === S.sel ? ' on' : ''}`;
      b.textContent = `${level === 'ok' ? '' : '⚠ '}Pino ${i + 1}`;
      b.title = level === 'ok' ? 'Cabe com parede em volta' : issueText(q);
      b.addEventListener('click', () => { S.sel = q.id; S.tag = null; draw(); render(); });
      list.append(b);
    });
    $('je-empty').hidden = !!S.items.length;
    $('je-add').classList.toggle('on', !!S.adding);
    $('je-add').textContent = S.adding ? 'Clique na face do corte' : '+ Pôr pino';
    $('je-undo').disabled = !S.undo.length;
    const q = current();
    $('je-one').hidden = !q;
    $('je-pick').hidden = !!q || !S.items.length;
    if (!q) return;
    const s = q.spec, i = index(q.id);
    $('je-title').textContent = `Pino ${i + 1} de ${S.items.length}`;
    $('je-kind').value = s.kind;
    $('je-shape').value = s.shape;
    $('je-shape').disabled = s.kind === 'snap';
    $('je-style').value = s.style;
    $('je-style').disabled = s.kind === 'snap';
    $('je-style').querySelector('[value=frustum]').disabled = s.kind !== 'plug';
    num('je-size', s.size);
    $('je-len2-row').hidden = s.shape !== 'sq';
    num('je-len2', s.len2 || s.size);
    num('je-tol', s.tol);
    $('je-angle-row').hidden = s.shape === 'cyl';
    num('je-angle', s.angle);
    const sides = holeSides(s);
    for (const side of ['up', 'down']) {
      $(`je-${side}-row`).hidden = !sides.includes(side);
      $(`je-${side}-name`).textContent = `Entra ${S.names[side]}`;
      $(`je-${side}-row`).title = q.room ? `Aqui cabem até ${n1(q.room[side])} mm deixando 1 mm de parede` : '';
      num(`je-${side}`, s[side]);
    }
    $('je-flip').hidden = s.kind === 'dowel';
    $('je-male').hidden = s.kind === 'dowel';
    $('je-male').textContent = `O pino nasce ${S.names[s.male]} e entra ${S.names[s.male === 'up' ? 'down' : 'up']}.`;
    const level = pinLevel(q.issues);
    const fit = level === 'ok' ? null : fitPinDepth(s, q.room);
    $('je-fit').hidden = !fit || !sides.some((k) => fit[k] < s[k]);
    $('je-warn').hidden = level === 'ok';
    $('je-warn').textContent = issueText(q);
    $('je-ok').hidden = level !== 'ok';
    $('je-ok').textContent = q.room ? `Cabe. Fundo máximo aqui: ${sides.map((k) => `${n1(q.room[k])} mm ${S.names[k]}`).join(', ')}.` : 'Cabe.';
    $('je-all').disabled = S.items.length < 2;
  }

  const onNum = (id, key) => $(id).addEventListener('change', () => { if ($(id).value !== '') patch({ [key]: +$(id).value }); render(); });
  onNum('je-size', 'size'); onNum('je-len2', 'len2'); onNum('je-tol', 'tol'); onNum('je-angle', 'angle'); onNum('je-up', 'up'); onNum('je-down', 'down');
  $('je-kind').addEventListener('change', () => patch({ kind: $('je-kind').value }));
  $('je-shape').addEventListener('change', () => patch({ shape: $('je-shape').value }));
  $('je-style').addEventListener('change', () => patch({ style: $('je-style').value }));
  $('je-flip').addEventListener('click', () => {
    const q = current();
    if (!q) return;
    // O comprimento acompanha o pino para o outro lado
    const from = q.spec.male, to = from === 'up' ? 'down' : 'up', L = q.spec[to];
    patch({ male: to, [from]: L });
    status(`Lado invertido: agora o pino nasce ${S.names[to]}.`);
  });
  $('je-fit').addEventListener('click', () => {
    const q = current(), fit = q && fitPinDepth(q.spec, q.room);
    if (fit) patch(fit);
  });
  $('je-all').addEventListener('click', () => {
    const q = current();
    if (!q) return;
    remember();
    for (const o of S.items) if (o !== q) o.spec = copyPinSettings(q.spec, o.spec);
    changed();
    status(`Medidas do pino ${index(q.id) + 1} copiadas para os outros ${S.items.length - 1}; cada um ficou no lugar dele.`);
  });
  $('je-remove').addEventListener('click', () => { if (S?.sel != null) remove(index(S.sel)); });
  $('je-undo').addEventListener('click', () => undo());
  $('je-add').addEventListener('click', () => {
    if (!S) return;
    S.adding = !S.adding;
    viewer.setJointAdding(S.adding);
    render();
    if (S.adding) status('Clique na face amarela do corte para pôr o pino. Dá para arrastar depois.');
  });
  $('je-apart').addEventListener('change', () => {
    apart = $('je-apart').checked;
    localStorage.setItem('parte3d.jointApart', apart ? '1' : '0');
    if (S) spread();
  });

  function remove(i) {
    if (!S?.items[i]) return;
    remember();
    const [q] = S.items.splice(i, 1);
    if (S.sel === q.id) S.sel = S.items[Math.min(i, S.items.length - 1)]?.id ?? null;
    changed();
    status(S.items.length ? 'Pino tirado. Ctrl+Z traz de volta.' : 'Sem pinos: o corte sai com as faces lisas. Ctrl+Z traz de volta.');
  }

  function undo() {
    if (!S?.undo.length) return false;
    const old = S.undo.pop();
    S.items = old.items;
    S.sel = old.sel;
    S.tag = null;
    changed();
    status('Desfeito nos encaixes.');
    return true;
  }

  // --- Mouse na vista ---------------------------------------------------------------
  viewer.onJoint((type, d) => {
    if (!S || S.viewOnly) return;
    const q = d.i != null ? S.items[d.i] : null;
    if (type === 'none') {
      if (S.sel != null) { S.sel = null; draw(); render(); }
      return;
    }
    if (type === 'remove') { remove(d.i); return; }
    if (type === 'add') {
      remember();
      const from = current()?.spec || S.base;
      const item = { id: ++ids, spec: normPin({ ...from, p: d.p }), fr: S.frameOf(d.n), mesh: S.items[0]?.mesh || EMPTY, issues: [], room: null, autofit: true };
      S.items.push(item);
      S.sel = item.id;
      S.adding = false;
      viewer.setJointAdding(false);
      changed(item.id);
      status(`Pino ${S.items.length} posto. Arraste para acertar o lugar.`);
      return;
    }
    if (!q) return;
    if (S.sel !== q.id) { S.sel = q.id; S.tag = null; draw(); render(); }
    if (type === 'select') return;
    if (type === 'wheel') { patch({ size: q.spec.size + d.sign * 0.5 }, `wheel${q.id}`); return; }
    if (type === 'drop') { S.tag = null; checkAll(q.id); return; }
    remember(`${type}${q.id}`);
    S.edited = true;
    if (type === 'drag') { q.spec.p = d.p; q.fr = S.frameOf(d.n); q.room = null; }
    if (type === 'turn') q.spec = normPin({ ...q.spec, angle: d.angle });
    draw();
    check(q.id, false); // o que cabe (mais lento) só é medido ao soltar
    if (S.tagged !== S.tag) { S.tagged = S.tag; onChange?.(); }
  });
  const EMPTY = { positions: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) };

  /** Mesma base do worker (basis): os cantos do quadrado e do D ficam onde vão sair. */
  function frameOf(n) {
    const h = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const u0 = cross(h, n), l = Math.hypot(...u0), u = u0.map((v) => v / l);
    return { u, v: cross(n, u), n };
  }

  return {
    /** Abre com o pacote `edit` do worker. `names` = nome das peças { up, down }; `base` = ficha de um pino novo; `slot` = onde o painel fica. */
    // `joint` = número da divisa (Dividir cor), com `frame` (todos os pinos paralelos) e `foreign` (pinos das outras divisas,
    // já no lugar); `resume` = o que `close()` devolveu, para voltar a uma divisa com as mudanças e o Desfazer dela.
    open({ partId, edit, names, base, slot, color, colorDown, joint = null, frame = null, foreign = [], resume = null }) {
      this.close();
      slot.append($('joint-editor'));
      viewer.setJoints({ partId, face: edit.face, up: edit.up, down: edit.down, normal: edit.normal, color, colorDown });
      const extra = { joint, foreign };
      S = resume ? { ...resume, ...extra, adding: false } : {
        ...extra,
        viewOnly: !edit.pins,
        items: (edit.pins || []).map((q) => ({ id: ++ids, spec: q.spec, fr: q.fr, mesh: q.mesh, issues: q.issues, room: q.room })),
        sel: null, names, base: normPin({ p: [0, 0, 0], ...base }), undo: [], edited: false, adding: false, tag: null, frameOf: frame ? () => frame : frameOf,
      };
      if (!resume) S.sel = S.items[0]?.id ?? null;
      draw();
      spread();
      render();
      if (resume) checkAll(); // os pinos das outras divisas podem ter mudado
      // O quadro abre no alto do painel: rola a lista lateral até ele (sem rolar a página)
      const side = slot.closest('.sidebar');
      side?.scrollTo({ top: side.scrollTop + slot.getBoundingClientRect().top - side.getBoundingClientRect().top - 8, behavior: 'smooth' });
    },
    close() {
      if (!S) return null;
      const was = S;
      S = null;
      queue.clear();
      viewer.setJoints(null);
      render();
      return was;
    },
    /** Fichas para o corte (cópias), ou null se a edição está fechada. */
    pins: () => (S && !S.viewOnly ? S.items.map((q) => ({ ...q.spec, p: [...q.spec.p] })) : null),
    /** Espera as conferências pendentes (antes de cortar). */
    async settle() { while (S && (running || queue.size)) await new Promise((r) => setTimeout(r, 20)); },
    /** Problemas graves, um texto por pino (parede furada, fora da face, um no outro). */
    problems: () => (S ? S.items.flatMap((q, i) => (pinLevel(q.issues) === 'bad' ? [`Pino ${i + 1}: ${issueText(q)}`] : [])) : []),
    summary: () => {
      if (!S) return '';
      const count = {};
      for (const q of S.items) count[KIND[q.spec.kind]] = (count[KIND[q.spec.kind]] || 0) + 1;
      return Object.entries(count).map(([k, c]) => `${c} ${c > 1 && k !== 'de pressão' ? `${k}s` : k}`).join(' + ');
    },
    undo, removeSelected: () => { if (S?.sel != null) remove(index(S.sel)); },
    get active() { return !!S; },
    /** Dá para mexer em pinos (não é só a vista separada da cauda ou da tampa lisa). */
    get editing() { return !!S && !S.viewOnly; },
    get edited() { return !!S?.edited; },
    get items() { return S?.items || []; },
    get selected() { return S ? index(S.sel) : -1; },
  };
}
