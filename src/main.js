// Interface: liga os botões da tela ao estado, ao visualizador e ao worker de geometria.
import { Viewer } from './viewer.js';
import { PRINTERS, loadPrinterChoice, savePrinterChoice } from './printers.js';
import { state, commit, touch, undo, redo, canUndo, canRedo, onChange, makePart, ensureFilaments, selectedParts, PALETTE, pickWithGroup, groupParts } from './state.js';
import { loadFile, memoryHint, explainImportError } from './io/load.js';
import { export3MF, exportBambu3MF, exportSTLZip } from './io/export.js';
import { run, geom, cancelAll } from './geo/client.js';
import { pinLevel, pinIssueText } from './geo/pins.js';
import { createJointEditor } from './jointeditor.js';
import { createSceneKeeper } from './scenekeeper.js';
import { judge, healthLines, reportSummary, closeText } from './importreport.js';
import { isClosedTrace, isTraceSlip, traceGap } from './geo/contour.js';
import { bbox, translatePoints, transformPoints, meshReport, meshHealth, flipTris, meshVolume, weightOf, maxFilament } from './geo/mesh.js';
import { measureFace, weakSupport } from './geo/layflat.js';
import { scaleMatrix, rotationMatrix, alignDownMatrix, applyAroundCenter, rotateGroup, plateIndexAt, movePart, arrangeOnBed, arrangeByFilament, platesUsed, snapDelta, plateCenter, plateOf } from './geo/transform.js';
import { PaintEditor, paintFromMesh } from './geo/painttools.js';
import { smoothPath } from './geo/curvecut.js';
import { rigidFit, planarPatch, faceMatch } from './geo/assemble.js';
import { pinsCrossed, faceCamera, splitDirections, planeFrom, handlePoints, tiltPlaneNormal, tiltFromHit, mmAfterShift } from './geo/cutplane.js';

export const VERSION = '0.23.2';

const $ = (id) => document.getElementById(id);
const viewer = new Viewer($('viewer'));
$('app-version').textContent = 'v' + VERSION;

// App instalável e offline: o service worker (sw.js) guarda o app e as bibliotecas depois da primeira visita
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js').catch((e) => console.warn('Service worker não registrado:', e));
}
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  $('btn-install').hidden = false;
});
$('btn-install').addEventListener('click', async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null;
  $('btn-install').hidden = true;
});
window.addEventListener('appinstalled', () => { $('btn-install').hidden = true; });

// --- Status e "ocupado" -----------------------------------------------------------

function status(msg, isError = false) {
  const el = $('status');
  el.textContent = msg;
  el.classList.toggle('error', isError);
}

/** "1 peça" / "3 peças": plural de verdade nas mensagens (nada de "peça(s)"). */
/** Opções de face da última peça deitada: { id (peça como está agora), orig (peça antes), options, cur }. */
let layPick = null;
const pl = (n, one, many) => `${n.toLocaleString('pt-BR')} ${n === 1 ? one : many}`;
/** Concordância simples do verbo/adjetivo: pv(1, 'ficou', 'ficaram'). */
const pv = (n, one, many) => (n === 1 ? one : many);

// --- Pergunta com escolhas (no lugar do confirm do navegador) ----------------------

/**
 * Mostra o diálogo da marca e espera a escolha. `buttons`: [{ value, label, kind: 'primary'|'ghost'|'quiet' }].
 * Esc ou fechar devolve null (= cancelar).
 */
function ask({ title, text, buttons }) {
  const dlg = $('ask');
  $('ask-title').textContent = title;
  $('ask-text').textContent = text;
  const box = $('ask-buttons');
  box.innerHTML = '';
  for (const b of buttons) {
    const el = document.createElement('button');
    el.value = b.value;
    el.className = b.kind || 'ghost';
    el.textContent = b.label;
    box.appendChild(el);
  }
  dlg.returnValue = '';
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => resolve(dlg.returnValue || null), { once: true });
    dlg.showModal();
    box.querySelector('.primary')?.focus();
  });
}

async function busy(text, fn, { cancel = false } = {}) {
  $('busy').hidden = false;
  // Cancelar (operações longas que só trocam a cena no fim): encerra o worker; nada muda
  $('busy-cancel').hidden = !cancel;
  $('busy-text').textContent = text;
  // Enquanto processa, o painel não responde (no celular o aguarde cobre só a vista: dava para tocar Dividir duas vezes)
  const side = document.querySelector('.sidebar');
  const wasInert = side.inert;
  side.inert = true;
  $('busy-bar').style.width = '0%';
  const t0 = Date.now();
  const wait = $('busy-wait');
  wait.textContent = '';
  const tick = setInterval(() => {
    const sec = Math.round((Date.now() - t0) / 1000);
    if (sec < 15) return;
    wait.textContent = sec < 90
      ? `Ainda trabalhando (${sec} s). Modelos grandes demoram; a tela não travou.`
      : `Ainda trabalhando (${Math.floor(sec / 60)} min ${sec % 60} s). Se passar de alguns minutos sem mudar, provavelmente faltou memória: recarregue a página e tente um arquivo menor ou feche outras abas.`;
  }, 1000);
  const onProgress = (v, t) => {
    $('busy-bar').style.width = `${Math.round(v * 100)}%`;
    if (t) $('busy-text').textContent = `${text} (${t})`;
  };
  try {
    return await fn(onProgress);
  } catch (err) {
    if (err?.cancelled) { status('Cancelado: nada mudou.'); return undefined; }
    console.error(err);
    status(err.message || String(err), true);
    return undefined;
  } finally {
    clearInterval(tick);
    $('busy-cancel').hidden = true;
    side.inert = wasInert;
    $('busy').hidden = true;
  }
}

$('busy-cancel').addEventListener('click', () => cancelAll());

// --- Painéis recolhíveis --------------------------------------------------------

document.querySelectorAll('.panel h2').forEach((h) => {
  h.addEventListener('click', () => h.parentElement.toggleAttribute('data-open'));
});

// --- Ferramentas: grade de blocos, um painel de cada vez ----------------------------------

// Ícones próprios (traço de 24×24, cor do texto)
const TOOL_ICONS = {
  fit: '<rect x="3" y="3" width="18" height="13" rx="1.5"/><path d="M12 3v13" stroke-dasharray="2 2"/><path d="M2 20h20"/>',
  cut: '<path d="M4 17 15 6l3 3L7 20H4z"/><path d="M13 8l3 3"/><path d="M14 20h6"/>',
  pins: '<ellipse cx="12" cy="6" rx="4" ry="1.8"/><path d="M8 6v11c0 1 1.8 1.8 4 1.8s4-.8 4-1.8V6"/><path d="M3 12h3M18 12h3"/>',
  paint: '<path d="M14 4l6 6-7 7-6-6z"/><path d="M7 11l-3 3c-1 1-1 3 0 4s3 1 4 0l3-3"/>',
  colors: '<circle cx="9" cy="9" r="5"/><circle cx="15" cy="9" r="5"/><circle cx="12" cy="15" r="5"/>',
  size: '<path d="M4 10V4h6M20 14v6h-6M4 4l7 7M20 20l-7-7"/>',
  assemble: '<rect x="2.5" y="7" width="8" height="10" rx="1"/><rect x="13.5" y="7" width="8" height="10" rx="1"/><path d="M10.5 12h3"/>',
  stamp: '<path d="M5 7V5h14v2M12 5v14M9 19h6"/>',
  sketch: '<path d="M3 21l1.5-5L16 4.5 19.5 8 8 19.5z"/><path d="M14 6.5 17.5 10"/>',
  mesh: '<path d="M12 3 21 20H3z"/><path d="M7.5 11.5h9M12 20 7.5 11.5M12 20l4.5-8.5"/>',
  filaments: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="2.5"/><path d="M12 3.5v6M5 17l4-3M19 17l-4-3"/>',
  contour: '<path d="M7 20c-2-3-1-7 2-9s4-6 3-8"/><ellipse cx="12" cy="15" rx="7" ry="3" stroke-dasharray="2.5 2"/><path d="M12 3c2 2 3 5 2 8"/>',
  export: '<path d="M12 3v11M7.5 9.5 12 14l4.5-4.5"/><path d="M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/>',
};
// Ordem dos blocos: o caminho principal (Dividir cor → Exportar) primeiro, depois do uso mais comum para o menos comum.
// As secundárias ficam atrás de "Mais" (continuam lá, só não disputam a atenção de quem chega).
const TOOL_ORDER = ['colors', 'export', 'fit', 'cut', 'contour', 'pins', 'paint', 'filaments', 'size', 'assemble'];
const TOOL_MAIN = new Set(['colors', 'export']);
const TOOL_MORE = ['stamp', 'sketch', 'mesh'];
let toolsMore = false;
const toolPanels = new Map([...document.querySelectorAll('.panel.tool[data-panel]')].map((p) => [p.dataset.panel, p]));

/** Mostra só o painel da ferramenta `id` (aberto); `null` fecha a ferramenta aberta. */
function openTool(id) {
  if (contour && id !== 'contour') stopContour('Contorno cancelado.');
  if (planEdit && id !== 'cut') closePlanEdit('Prévia do corte fechada: nada foi cortado.');
  if (colorEdit && id !== (colorEdit.kind === 'fit' ? 'fit' : 'colors')) closeColorEdit('Prévia da divisão fechada: nada foi cortado.');
  if (proposal && id !== 'colors') clearProposal('Proposta de partes descartada: nada foi cortado.');
  for (const [k, p] of toolPanels) {
    const want = k === id;
    // Abrir/fechar pelo título, para os efeitos de cada painel (pré-visualização do corte, modo pintura...) rodarem
    if (p.hasAttribute('data-open') !== want) p.querySelector('h2').click();
    p.hidden = !want;
  }
  renderToolGrid();
  const open = toolPanels.get(id);
  mountConnEditor(open);
  // Rola só a lista lateral (scrollIntoView rolaria a página e esconderia a barra de cima)
  if (open && NARROW.matches) requestAnimationFrame(() => {
    const side = open.closest('.sidebar');
    side.scrollTo({ top: side.scrollTop + open.getBoundingClientRect().top - side.getBoundingClientRect().top - 4, behavior: 'smooth' });
  });
}
const NARROW = window.matchMedia('(max-width: 760px)');

function renderToolGrid() {
  const grid = $('tool-grid');
  let open = null;
  for (const [k, p] of toolPanels) if (!p.hidden) open = k;
  if (!grid.childElementCount) {
    for (const k of [...TOOL_ORDER, 'more', ...TOOL_MORE]) {
      if (k === 'more') {
        const m = document.createElement('button');
        m.type = 'button';
        m.className = 'tool-tile more';
        m.id = 'tool-more';
        m.title = 'Mostra ou esconde as ferramentas secundárias: ' + TOOL_MORE.map((t) => toolPanels.get(t)?.dataset.label).join(', ');
        m.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/></svg><span>Mais</span>';
        m.addEventListener('click', () => { toolsMore = !toolsMore; renderToolGrid(); });
        grid.appendChild(m);
        continue;
      }
      const p = toolPanels.get(k);
      if (!p) continue;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tool-tile' + (TOOL_MAIN.has(k) ? ' main' : '') + (TOOL_MORE.includes(k) ? ' secondary' : '');
      b.dataset.panel = k;
      b.title = p.querySelector('h2').textContent;
      b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${TOOL_ICONS[k] || ''}</svg><span>${p.dataset.label}</span>`;
      b.addEventListener('click', () => {
        openTool(b.classList.contains('on') ? null : k);
        // Grade no alto da barra: o painel escolhido aparece logo abaixo dela
        if (b.classList.contains('on')) $('sidebar').scrollTop = $('tools-panel').offsetTop - $('sidebar').offsetTop - 8;
      });
      grid.appendChild(b);
    }
  }
  // Ferramenta secundária aberta (ex.: pelo atalho) deixa o grupo "Mais" à mostra
  if (TOOL_MORE.includes(open)) toolsMore = true;
  for (const b of grid.children) {
    if (b.id === 'tool-more') {
      b.setAttribute('aria-expanded', toolsMore);
      b.querySelector('span').textContent = toolsMore ? 'Menos' : 'Mais';
      continue;
    }
    b.classList.toggle('on', b.dataset.panel === open);
    b.setAttribute('aria-pressed', b.dataset.panel === open);
    if (b.classList.contains('secondary')) b.hidden = !toolsMore;
  }
  $('tool-hint').hidden = !!open;
  renderFlow();
}

// --- Caminho principal e boas-vindas ------------------------------------------------

/** Passos 1 a 4 no alto da barra: o 1 fica marcado quando há peça; o passo aberto fica aceso. */
function renderFlow() {
  const open = [...toolPanels].find(([, p]) => !p.hidden)?.[0];
  const printerOpen = $('printer-panel').hasAttribute('data-open');
  const has = state.parts.length > 0;
  for (const b of document.querySelectorAll('#flow button')) {
    const k = b.dataset.step;
    b.classList.toggle('done', k === 'open' && has);
    b.classList.toggle('on', k === 'open' ? !has : k === 'printer' ? printerOpen && !open : k === open);
  }
}

function flowStep(k) {
  if (k === 'open') { $('file-input').click(); return; }
  if (k === 'printer') {
    const p = $('printer-panel');
    if (!p.hasAttribute('data-open')) p.querySelector('h2').click();
    $('sidebar').scrollTop = p.offsetTop - $('sidebar').offsetTop - 8;
    renderFlow();
    return;
  }
  if ([...toolPanels].find(([, p]) => !p.hidden)?.[0] !== k) openTool(k);
  $('sidebar').scrollTop = $('tools-panel').offsetTop - $('sidebar').offsetTop - 8;
}
for (const b of document.querySelectorAll('#flow button')) b.addEventListener('click', () => flowStep(b.dataset.step));
$('printer-panel').querySelector('h2').addEventListener('click', () => setTimeout(renderFlow));

// Tela estreita: o painel pode sair para a vista 3D ocupar a tela toda (fica guardado no navegador)
function setPanelOff(off) {
  document.body.classList.toggle('panel-off', off);
  $('btn-panel').setAttribute('aria-expanded', !off);
  $('btn-panel-lbl').textContent = off ? 'Painel' : 'Só 3D';
  localStorage.setItem('parte3d.panelOff', off ? '1' : '');
}
$('btn-panel').addEventListener('click', () => setPanelOff(!document.body.classList.contains('panel-off')));
setPanelOff(localStorage.getItem('parte3d.panelOff') === '1');

/**
 * Cena vazia: na primeira visita, o cartão de boas-vindas; depois de já ter tido peças (excluiu tudo, desfez), a
 * tela vazia pequena, embaixo, sem cobrir o visor. Os dois somem assim que uma peça entra.
 */
let hadParts = false;
function renderWelcome() {
  const empty = !state.parts.length;
  if (!empty) hadParts = true;
  $('welcome').hidden = !empty || hadParts;
  $('empty').hidden = !empty || !hadParts;
  renderFlow();
}
$('welcome-example').addEventListener('click', () => $('btn-example').click());
$('welcome-open').addEventListener('click', () => $('file-input').click());
$('empty-example').addEventListener('click', () => $('btn-example').click());
$('empty-open').addEventListener('click', () => $('file-input').click());

// Fechar o painel pelo título também tira a ferramenta da tela
for (const p of toolPanels.values()) {
  p.querySelector('h2').addEventListener('click', () => {
    if (!p.hasAttribute('data-open') && !p.hidden) { p.hidden = true; renderToolGrid(); }
  });
}
renderToolGrid();

// --- Impressora ---------------------------------------------------------------

const printer = loadPrinterChoice();
const sel = $('printer-select');
let lastGroup = null;
let optgroup = null;
PRINTERS.forEach((p, i) => {
  if (p.group !== lastGroup) {
    optgroup = document.createElement('optgroup');
    optgroup.label = p.group;
    sel.appendChild(optgroup);
    lastGroup = p.group;
  }
  const o = document.createElement('option');
  o.value = i;
  o.textContent = `${p.name} (${p.bed.join('×')})`;
  optgroup.appendChild(o);
});
const idx = PRINTERS.findIndex((p) => p.name === printer.name);
sel.value = idx >= 0 ? idx : PRINTERS.length - 1;

function showPrinter() {
  $('printer-name').textContent = `${printer.name.replace(/\s*\(.*\)$/, '')} · ${printer.bed.slice(0, 2).join('×')}`;
  $('bed-x').value = printer.bed[0];
  $('bed-y').value = printer.bed[1];
  $('bed-z').value = printer.bed[2];
  $('bed-margin').value = printer.margin ?? 5;
  viewer.setBed(printer.bed);
  renderParts();
  renderPlates();
}
sel.addEventListener('change', () => {
  const p = PRINTERS[+sel.value];
  printer.name = p.name;
  printer.bed = p.bed.slice();
  savePrinterChoice(printer);
  showPrinter();
});
['bed-x', 'bed-y', 'bed-z', 'bed-margin'].forEach((id) => {
  $(id).addEventListener('change', () => {
    printer.bed = [+$('bed-x').value || 220, +$('bed-y').value || 220, +$('bed-z').value || 250];
    printer.margin = Math.max(0, +$('bed-margin').value || 0);
    const custom = PRINTERS.findIndex((p) => p.custom);
    const match = PRINTERS.findIndex((p) => p.name === printer.name && p.bed.join() === printer.bed.join());
    if (match < 0) { printer.name = PRINTERS[custom].name; sel.value = custom; }
    savePrinterChoice(printer);
    $('printer-name').textContent = `${printer.name.replace(/\s*\(.*\)$/, '')} · ${printer.bed.slice(0, 2).join('×')}`;
    viewer.setBed(printer.bed);
    renderParts();
    renderPlates();
  });
});

// --- Abrir arquivos ---------------------------------------------------------------

/** Coloca o conjunto de peças centralizado na mesa e apoiado em Z=0. */
function placeOnBed(parts) {
  let min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const p of parts) {
    const b = bbox(p.positions);
    for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], b.min[k]); max[k] = Math.max(max[k], b.max[k]); }
  }
  const dx = -(min[0] + max[0]) / 2, dy = -(min[1] + max[1]) / 2, dz = -min[2];
  return parts.map((p) => ({
    ...p,
    positions: translatePoints(p.positions, dx, dy, dz),
    paint: p.paint ? { tris: translatePoints(p.paint.tris, dx, dy, dz), fil: p.paint.fil } : null,
  }));
}

/**
 * Projeto com várias mesas (Bambu/Orca): cada mesa do arquivo vai para a mesa de mesmo número na cena,
 * centrada nela e apoiada em Z=0 (as peças de uma mesa mantêm a posição entre si).
 */
function placeOnPlates(parts) {
  const byPlate = new Map();
  for (const p of parts) {
    const k = Math.max(1, p.plate || 1);
    if (!byPlate.has(k)) byPlate.set(k, []);
    byPlate.get(k).push(p);
  }
  if (byPlate.size < 2) return placeOnBed(parts);
  const out = new Map();
  for (const [k, list] of byPlate) {
    const [cx, cy] = plateCenter(k - 1, printer.bed);
    placeOnBed(list).forEach((p, i) => out.set(list[i], {
      ...p,
      positions: translatePoints(p.positions, cx, cy, 0),
      paint: p.paint ? { tris: translatePoints(p.paint.tris, cx, cy, 0), fil: p.paint.fil } : null,
    }));
  }
  return parts.map((p) => out.get(p));
}

/**
 * Cena com peças: pergunta se o que vai entrar (`what`: nome do arquivo, "o exemplo"…) substitui a cena ou entra junto.
 * Devolve 'replace' (também quando a cena está vazia), 'add' ou null (cancelou: nada muda).
 */
async function askSceneMode(what) {
  if (!state.parts.length) return 'replace';
  const mode = await ask({
    title: 'Já tem peças na cena',
    text: `O que faço com ${what}?\n`
      + 'Substituir troca a cena inteira (o que você dividiu ou cortou sai). Adicionar põe junto, sem mudar a cor das peças que já estão aqui.',
    buttons: [
      { value: 'quiet', label: 'Cancelar', kind: 'quiet' },
      { value: 'add', label: 'Adicionar à cena', kind: 'ghost' },
      { value: 'replace', label: 'Substituir', kind: 'primary' },
    ],
  });
  return mode === 'add' || mode === 'replace' ? mode : null;
}

/**
 * Adicionar à cena: os filamentos da cena ficam como estão; as cores das peças novas reaproveitam um filamento de
 * mesma cor ou entram no fim da lista (as peças novas são renumeradas). Nenhuma peça antiga muda de cor.
 * `filaments` = cores das peças novas; `hasColors` = o arquivo traz cores (senão F1, F2… viram os da cena).
 */
function mergeFilaments(parts, filaments, maxFil, hasColors) {
  const merged = state.filaments.map((f) => ({ ...f }));
  const map = [0];
  const added = [];
  for (let i = 0; i < maxFil; i++) {
    const f = filaments[i] || { color: PALETTE[i % PALETTE.length], auto: true };
    let k = hasColors ? merged.findIndex((m) => m.color.toLowerCase() === f.color.toLowerCase()) : i < merged.length ? i : -1;
    if (k < 0) { merged.push({ ...f }); k = merged.length - 1; added.push(k + 1); }
    map.push(k + 1);
  }
  for (const p of parts) {
    p.filament = map[p.filament] || p.filament;
    if (p.paint) p.paint = { ...p.paint, fil: p.paint.fil.map((v) => map[v] || v) };
  }
  const usedNew = [...new Set(map.slice(1))].map((n) => `F${n}`).join(', ');
  const filNote = !hasColors
    ? ` O arquivo não traz cores: as peças novas usam ${pv(new Set(map.slice(1)).size, 'o filamento', 'os filamentos')} ${usedNew}; nenhuma peça que já estava mudou de cor.`
    : added.length
    ? ` Cores novas em ${pl(added.length, 'filamento novo', 'filamentos novos')} (${added.map((n) => `F${n}`).join(', ')}); as peças que já estavam não mudaram de cor.`
    : ' As cores novas usam os filamentos que já existiam; nenhuma peça mudou de cor.';
  return { filaments: merged, filNote };
}

// Importação: a cena atual só é trocada depois que o arquivo novo foi lido e validado. Qualquer falha mostra a causa
// provável e o que tentar (aviso na vista 3D, que aparece mesmo em janela estreita) e deixa a cena como estava.
async function openFiles(files) {
  // Cena ocupada: pergunta uma vez (vale para todos os arquivos soltos juntos) se substitui ou adiciona
  if (!files.length) return;
  let mode = await askSceneMode(files.length === 1 ? files[0].name : `os ${files.length} arquivos`);
  if (!mode) { status('Importação cancelada: a cena continua como estava.'); return; }
  for (const [fileNo, file] of files.entries()) {
    if (fileNo > 0) mode = 'add'; // vários arquivos de uma vez: o segundo em diante entra junto
    let failed = null;
    let t0 = 0;
    const hint = memoryHint(file);
    if (hint) {
      // Aviso antes de começar, com escolha: depois de começar não dá para interromper a leitura
      const go = await ask({
        title: 'Arquivo grande',
        text: hint,
        buttons: [{ value: 'quiet', label: 'Cancelar', kind: 'quiet' }, { value: 'go', label: 'Abrir mesmo assim', kind: 'primary' }],
      });
      if (go !== 'go') { status(`${file.name} não foi aberto. A cena continua como estava.`); continue; }
    }
    await busy(`Abrindo ${file.name}`, async () => {
      if (hint) $('busy-text').textContent = `Abrindo ${file.name} (arquivo grande, pode levar mais de 1 minuto)`;
      await new Promise((r) => setTimeout(r, 30)); // deixa a tela mostrar o aviso antes do trabalho pesado
      t0 = performance.now();
      try {
        const loaded = await loadFile(file);
        // Projeto com várias mesas (Bambu/Orca): mostra a mesa de origem no nome da peça
        const plates = new Set(loaded.parts.map((p) => p.plate).filter(Boolean));
        if (plates.size > 1) loaded.parts.forEach((p) => { if (p.plate) p.name = `Mesa ${p.plate} · ${p.name}`; });
        const maxFil = maxFilament(loaded.parts);
        let filaments = ensureFilaments(maxFil);
        if (loaded.colors) {
          // Usa exatamente as cores do arquivo (e completa com a paleta se alguma peça usar um filamento além delas)
          filaments = loaded.colors.map((color) => ({ color }));
          while (filaments.length < maxFil) filaments.push({ color: PALETTE[filaments.length % PALETTE.length], auto: true });
        }
        // Adicionar: os filamentos da cena ficam como estão; as cores do arquivo novo reaproveitam um filamento de
        // mesma cor ou entram no fim da lista (as peças novas são renumeradas). Nenhuma peça antiga muda de cor.
        let filNote = '';
        if (mode === 'add' && state.parts.length) ({ filaments, filNote } = mergeFilaments(loaded.parts, filaments, maxFil, !!loaded.colors));
        // Valida cada peça no worker (malha fechada), consertando defeitos pequenos automaticamente
        // (antes de ir para as mesas: as peças negativas do slicer estão no mesmo lugar que a peça)
        const checked = [];
        const rows = []; // relatório: uma linha por peça
        let carved = 0;
        const painted = loaded.parts.some((p) => p.paint);
        if (painted && !hint && loaded.parts.reduce((s, p) => s + p.indices.length / 3, 0) > 500000) {
          notice(`${file.name} tem muita pintura multicor: conferir as peças pode levar um tempo e precisa de bastante memória.`, 'warn');
        }
        let k = 0;
        for (const { negatives, ...p } of loaded.parts) {
          $('busy-bar').style.width = `${Math.round((k++ / loaded.parts.length) * 100)}%`;
          try {
            const v = await run('validate', { mesh: { positions: p.positions, indices: p.indices }, negatives, report: true });
            const j = judge(v, bbox(p.positions).size);
            rows.push({ ...j, name: p.name, health: v.before });
            // Malha que não fecha entra como veio (o relatório diz e oferece o Fechar malha)
            if (v.failed) { checked.push(p); continue; }
            if (v.insideOut && p.paint) p.paint = { ...p.paint, tris: flipTris(p.paint.tris) };
            checked.push({ ...p, ...v.mesh });
            if (v.carved) carved++;
          } catch (err) {
            // Worker caiu (memória): não adianta seguir, e a cena atual não pode ser trocada por peças sem conferir
            if (err.fatal) { failed = err; return; }
            rows.push({ ...judge({ failed: 'open' }), name: p.name, health: meshHealth(p.positions, p.indices) });
            checked.push(p);
          }
        }
        const parts = placeOnPlates(checked).map(makePart);
        parts.forEach((p, i) => { rows[i].id = p.id; });
        const keep = mode === 'add' ? state.parts : [];
        if (!keep.length) keeper.backup(); // Substituir: a cena de antes fica guardada como "anterior"
        state.selected.clear();
        commit({ parts: [...keep, ...parts], filaments, name: keep.length ? state.name : file.name.replace(/\.[^.]+$/, '') || loaded.parts[0]?.name });
        if (plates.size > 1) { activePlate = -1; renderPlates(); viewer.frameAllPlates(); } else viewer.frame(state.parts);
        const tris = parts.reduce((s, p) => s + p.indices.length / 3, 0);
        const missing = (loaded.copies || []).filter((c) => c.imported < c.count);
        const copyNote = missing.length ? missing.map((c) => `A placa tinha ${c.count} cópias${missing.length > 1 || c.name ? ` de ${friendlyBase(c.name, 1)}` : ''}: ${pv(c.imported, 'entrou', 'entraram')} ${c.imported}, ${pv(c.count - c.imported, 'ficou', 'ficaram')} ${c.count - c.imported} de fora.`).join(' ')
          + ' Motivo: as cópias de uma placa são a mesma peça repetida, e o app traz uma para você dividir e cortar uma vez só. Use Duplicar se precisar de mais.' : '';
        const secs = fmtSecs(t0);
        importReport = { file: file.name, secs, rows };
        renderImportReport();
        const bad = rows.filter((r) => r.state === 'bad');
        const badNote = bad.length ? `${file.name}: ${reportSummary(rows)} (${bad.slice(0, 3).map((r) => r.name).join(', ')}${bad.length > 3 ? '…' : ''}). Cortes podem falhar. Veja o relatório no painel Arquivo e use "Fechar malha".` : '';
        // Tampa reta num buraco grande muda a peça: avisa na vista, não só no relatório
        const caps = rows.filter((r) => r.warn);
        const capNote = caps.length ? `${caps.slice(0, 3).map((r) => r.name).join(', ')}${caps.length > 3 ? '…' : ''}: havia um buraco grande e o app pôs uma tampa reta. Confira se era para fechar ali (detalhes no painel Arquivo).` : '';
        if (badNote || capNote || copyNote) notice([badNote, capNote, copyNote].filter(Boolean).join(' '), 'warn');
        else hideNotice();
        status(badNote
          || `${file.name}: ${pl(parts.length, 'peça', 'peças')}, ${tris.toLocaleString('pt-BR')} triângulos, em ${secs}. ${reportSummary(rows)}.`
            + (carved ? ` ${pl(carved, 'peça', 'peças')} com texto ou furo gravado pelo slicer (peça negativa) já ${pv(carved, 'recortada', 'recortadas')}.` : '')
            + (rows.some((r) => r.state === 'fixed') ? ' O que foi consertado está no painel Arquivo.' : '')
            + (copyNote ? ` ${copyNote}` : '')
            + ((loaded.copies || []).length && !copyNote ? ` Cópias importadas: ${loaded.copies.map((c) => `${c.count}× ${friendlyBase(c.name, 1)}`).join(', ')}.` : '')
            + filNote,
        bad.length > 0);
      } catch (err) {
        failed = err; // qualquer erro antes do commit: a cena atual continua como estava
      }
    });
    if (failed) {
      console.error(failed);
      const { text } = explainImportError(failed, file);
      notice(text, 'error');
      status(text, true);
    }
  }
}

// --- Relatório da importação ---------------------------------------------------------
let importReport = null; // { file, secs, rows: [{ name, id, state, verdict, did, warn, health }] }

/** Bloco de uma peça no relatório (números, o que foi feito e, se não fecha, os botões). */
function reportRow(r, open) {
  const box = document.createElement('details');
  box.open = open;
  const head = document.createElement('summary');
  head.textContent = `${{ ok: '✔', fixed: '🔧', bad: '✖' }[r.state]} ${r.name}`;
  const verdict = document.createElement('p');
  verdict.className = r.state === 'bad' ? 'bad-text' : '';
  verdict.textContent = r.verdict;
  const dl = document.createElement('dl');
  for (const [label, value, why, wrong] of healthLines(r.health)) {
    const dt = document.createElement('dt'), dd = document.createElement('dd');
    dt.textContent = label;
    dt.title = why;
    dd.textContent = value;
    if (wrong && r.state === 'bad') dd.className = 'bad-text';
    dl.append(dt, dd);
  }
  box.append(head, verdict, dl);
  if (r.did.length) {
    const p = document.createElement('p');
    p.textContent = `Os números são do arquivo. O app consertou: ${r.did.join('; ')}.`;
    box.append(p);
  }
  if (r.warn) { const p = document.createElement('p'); p.className = 'bad-text'; p.textContent = r.warn; box.append(p); }
  // Botões só enquanto a peça ainda é a que foi conferida (as peças são trocadas a cada operação)
  const part = state.parts.find((p) => p.id === r.id);
  if (r.state === 'bad' && part) {
    const row = document.createElement('div');
    row.className = 'pair';
    const fix = document.createElement('button');
    fix.className = 'primary';
    fix.textContent = 'Fechar malha';
    fix.dataset.fix = r.id;
    fix.addEventListener('click', () => repairPart(part));
    const see = document.createElement('button');
    see.className = 'ghost';
    see.textContent = 'Ver os buracos';
    see.disabled = !r.health.openEdges;
    see.addEventListener('click', () => {
      state.selected.clear();
      state.selected.add(part.id);
      touch();
      viewer.showEdges(meshReport(part.positions, part.indices).openSegments);
      viewer.frame([part]);
      status(`Em vermelho na tela: as bordas dos buracos de ${r.name}.`);
    });
    row.append(fix, see);
    box.append(row);
  }
  return box;
}

// Peças com defeito que ainda estão na cena como vieram: só refaz o relatório quando isso muda
let lastReportKey = '';
const reportKey = () => (importReport?.rows || []).filter((r) => r.state === 'bad' && state.parts.some((p) => p.id === r.id)).map((r) => r.id).join();

function renderImportReport() {
  lastReportKey = reportKey();
  const el = $('import-report');
  el.hidden = !importReport;
  el.textContent = '';
  if (!importReport) return;
  const { file, secs, rows } = importReport;
  el.classList.toggle('bad', rows.some((r) => r.state === 'bad'));
  const head = document.createElement('div');
  head.className = 'ir-head';
  const text = document.createElement('p');
  const b = document.createElement('b');
  b.textContent = file;
  text.append(b, ` (${pl(rows.length, 'peça', 'peças')}, conferido em ${secs}): ${reportSummary(rows)}.`);
  const close = document.createElement('button');
  close.className = 'ghost';
  close.textContent = '×';
  close.title = 'Fechar o relatório';
  close.setAttribute('aria-label', 'Fechar o relatório');
  close.addEventListener('click', () => { importReport = null; renderImportReport(); });
  head.append(text, close);
  el.append(head);
  // Primeiro as que têm problema; as perfeitas, muitas, só na contagem
  const rank = (r) => (r.state === 'bad' ? 0 : r.warn ? 1 : r.state === 'fixed' ? 2 : 3);
  const sorted = rows.slice().sort((p, q) => rank(p) - rank(q));
  const alert = rows.filter((r) => rank(r) < 2).length;
  const shown = sorted.slice(0, Math.max(12, alert));
  for (const r of shown) el.append(reportRow(r, rank(r) < 2 && alert < 4));
  if (rows.length > shown.length) {
    const p = document.createElement('p');
    const rest = sorted.slice(shown.length);
    p.textContent = `E mais ${pl(rest.length, 'peça fechada', 'peças fechadas')}${rest.some((r) => r.state === 'fixed') ? ' (algumas consertadas ao abrir)' : ''}.`;
    el.append(p);
  }
}

// --- Aviso na vista 3D (erros de importação, memória, cópias) ---------------------
function notice(text, kind = 'info') {
  const el = $('notice');
  el.className = `notice ${kind}`;
  $('notice-text').textContent = text;
  el.hidden = false;
}
function hideNotice() { $('notice').hidden = true; }
$('notice-close').addEventListener('click', hideNotice);

$('file-input').addEventListener('change', (e) => { openFiles([...e.target.files]); e.target.value = ''; });
const dz = $('dropzone');
['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('drag'); }));
['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, () => dz.classList.remove('drag')));
dz.addEventListener('drop', (e) => { e.preventDefault(); openFiles([...e.dataTransfer.files]); });
document.body.addEventListener('dragover', (e) => e.preventDefault());
document.body.addEventListener('drop', (e) => { e.preventDefault(); if (e.target !== dz) openFiles([...e.dataTransfer.files]); });

$('btn-example').addEventListener('click', async () => {
  // Cena com trabalho: o exemplo não pode apagar a divisão sem perguntar
  const mode = await askSceneMode('o modelo de exemplo');
  if (!mode) { status('Exemplo cancelado: a cena continua como estava.'); return; }
  busy('Gerando exemplo', async () => {
    const ex = await run('example');
    const colors = [{ color: '#f2f2f2' }, { color: '#f28c28' }, { color: '#2f6fde' }];
    let [part] = placeOnBed([{ ...ex, name: 'Exemplo', filament: 1 }]);
    let filaments = colors, filNote = '';
    if (mode === 'add') {
      // Ao lado do que já está na mesa, com as cores encaixadas nos filamentos da cena
      const others = state.parts.filter((p) => !p.hidden);
      if (others.length) {
        const right = Math.max(...others.map((p) => bbox(p.positions).max[0]));
        const dx = right - bbox(part.positions).min[0] + 10;
        part = { ...part, positions: translatePoints(part.positions, dx, 0, 0), paint: part.paint ? { ...part.paint, tris: translatePoints(part.paint.tris, dx, 0, 0) } : null };
      }
      ({ filaments, filNote } = mergeFilaments([part], colors, maxFilament([part]), true));
    }
    const keep = mode === 'add' ? state.parts : [];
    if (!keep.length) {
      keeper.backup();
      hideNotice(); // o aviso era da cena que saiu
      importReport = null;
      renderImportReport();
    }
    state.selected.clear();
    commit({ parts: [...keep, makePart(part)], filaments, name: keep.length ? state.name : 'exemplo' });
    viewer.frame(state.parts);
    status(mode === 'add'
      ? 'Exemplo adicionado à cena.' + filNote
      : 'Exemplo carregado: 200 mm de comprimento e 3 cores. Teste "Ajustar à impressora" e "Dividir por cor".');
  });
});

// --- Lista de peças ---------------------------------------------------------------

/** Área útil da mesa (mesa menos a margem dos dois lados). */
const usableBed = () => printer.bed.map((v) => Math.max(0, v - (printer.margin ?? 5) * 2));
const bedText = () => `${usableBed().map((v) => fmtMm(v)).join(' × ')} mm (mesa menos a margem)`;
const fmtMm = (v) => v.toLocaleString('pt-BR', { maximumFractionDigits: 1 });
const sizeText = (s) => `${s.map(fmtMm).join(' × ')} mm`;

/**
 * Cabe na mesa (com margem)? 'ok' = do jeito que está (girando 90° em Z, se precisar); 'turn' = só virando de lado
 * (outra face para baixo) ou na diagonal da mesa; 'no' = em nenhuma posição (aí só cortando em blocos ou diminuindo).
 * A caixa da peça é a medida: uma peça redonda pode caber um pouco melhor do que isso.
 */
function fitOf(size) {
  const [bx, by, bz] = usableBed();
  const e = 1e-6;
  const square = (s) => s[2] <= bz + e && ((s[0] <= bx + e && s[1] <= by + e) || (s[0] <= by + e && s[1] <= bx + e));
  // Girada em Z por um ângulo qualquer (de 1 em 1°): peça comprida e fina cabe na diagonal
  const diagonal = (s) => {
    if (s[2] > bz + e) return false;
    for (let g = 1; g < 90; g++) {
      const c = Math.cos((g * Math.PI) / 180), n = Math.sin((g * Math.PI) / 180);
      if (s[0] * c + s[1] * n <= bx + e && s[0] * n + s[1] * c <= by + e) return true;
    }
    return false;
  };
  if (square(size)) return 'ok';
  const [a, b, c] = size;
  const sides = [size, [a, c, b], [b, c, a]];
  return sides.slice(1).some(square) || sides.some(diagonal) ? 'turn' : 'no';
}
const fits = (part) => fitOf(bbox(part.positions).size) === 'ok';
const nameOf = (p) => displayName(p, state.parts.indexOf(p) + 1);

/** Aviso das peças que não cabem na mesa (vazio se todas cabem). */
function fitWarning(parts) {
  const no = [], turn = [];
  for (const p of parts) {
    const f = fitOf(bbox(p.positions).size);
    if (f === 'no') no.push(p); else if (f === 'turn') turn.push(p);
  }
  const names = (list) => list.slice(0, 3).map((p) => `${nameOf(p)} (${sizeText(bbox(p.positions).size)})`).join(', ') + (list.length > 3 ? ` e mais ${list.length - 3}` : '');
  let t = '';
  if (no.length) t += ` Maior que a mesa ${bedText()} em qualquer posição: ${names(no)}. Use "Ajustar à impressora" (corta em blocos) ou diminua a escala.`;
  if (turn.length) t += ` Não cabe assim, só virando de lado ou na diagonal da mesa: ${names(turn)}. Use "Deitar na face clicada", os botões ↻ ou o Girar.`;
  return t;
}

// Volume de cada peça (as peças são imutáveis: calcula uma vez por objeto)
const volumes = new WeakMap();
const volumeOf = (p) => {
  if (!volumes.has(p)) volumes.set(p, Math.abs(meshVolume(p.positions, p.indices)));
  return volumes.get(p);
};
const density = () => +$('material').value || 1.24;
const fmtG = (g) => g.toLocaleString('pt-BR', { maximumFractionDigits: g < 10 ? 1 : 0 });
const fmtCm3 = (mm3) => (mm3 / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 });

// --- Nomes legíveis na lista (o nome interno, usado na exportação, não muda) --------------
const GLOSSARIO = {
  torus: 'Argola', donut: 'Argola', ring: 'Argola', cube: 'Cubo', box: 'Caixa', cylinder: 'Cilindro', sphere: 'Esfera',
  cone: 'Cone', disc: 'Disco', disk: 'Disco', plane: 'Placa', snowman: 'Boneco de neve', star: 'Estrela', heart: 'Coração',
  lid: 'Tampa', cap: 'Tampa', hat: 'Chapéu', tree: 'Árvore', 'christmas tree': 'Árvore de Natal', base: 'Base', body: 'Corpo',
  head: 'Cabeça', container: 'Pote', vase: 'Vaso', cup: 'Copo', bowl: 'Tigela', keychain: 'Chaveiro',
};
const EXT = /\.(stl|3mf|obj|step|stp|amf|ply)(?=\.|$)/gi;
/** Nome amigável do arquivo/objeto de origem; `k` = número da peça, para o nome neutro "Peça k". */
function friendlyBase(raw, k) {
  const s = String(raw || '').replace(EXT, '').replace(/^mesa \d+ · /i, '')
    .replace(/^(generic|shape|mesh|object|objeto|part|solid)[-_ ]+/i, '')
    .replace(/\b(3d|model|modelo|print|printable|stl|final|v\d+)\b/gi, ' ')
    .replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  const g = GLOSSARIO[s.toLowerCase()];
  if (g) return g;
  // Sem nome que preste (vazio, só números, código, comprido demais): nome neutro e curto
  if (!s || /^[\d\s.]+$/.test(s) || /^[0-9a-f]{8,}/i.test(s) || s.length > 30) return `Peça ${k}`;
  return s[0].toUpperCase() + s.slice(1);
}
/** "snowman 3d model.stl.cor 3-2" → "Boneco de neve — cor 3 (2)"; "Generic-Torus" → "Argola". */
function displayName(part, k) {
  const plain = part.name.replace(EXT, '');
  const [base, ...rest] = plain.split('.');
  const tail = rest.map((t) => t.trim().replace(/^(cor \d+)-(\d+)$/, '$1 ($2)')).filter(Boolean);
  return friendlyBase(base, k) + (tail.length ? ` — ${tail.join(', ')}` : '');
}

/** "4 itens selecionados (3 peças + 1 pino)"; sem pino: "3 peças selecionadas". */
function itemsText(list, selected) {
  const pins = list.filter(isLoosePin).length, pieces = list.length - pins;
  const sel = (one, many) => (selected ? ` ${pv(list.length, one, many)}` : '');
  if (!pins) return pl(pieces, 'peça', 'peças') + sel('selecionada', 'selecionadas');
  if (!pieces) return pl(pins, 'pino', 'pinos') + sel('selecionado', 'selecionados');
  return `${pl(list.length, 'item', 'itens')}${sel('selecionado', 'selecionados')} (${pl(pieces, 'peça', 'peças')} + ${pl(pins, 'pino', 'pinos')})`;
}

/** Pino solto (de corte ou da divisão por cor): pela marca ou, em peças antigas, pelo nome "….pino N". */
const isLoosePin = (p) => p.pin || / pino \d+$|\.pino \d+$/.test(p.name);
/** Nome da peça de origem: "Exemplo.cor 1" e "Exemplo.pino 1" vêm de "Exemplo". */
const baseOf = (p) => p.name.replace(/\.[^.]*$/, '');

/** Pinos soltos visíveis e não selecionados que pertencem às peças selecionadas (mesma peça de origem). */
function pinsLeftOut(sel) {
  const bases = new Set(sel.filter((p) => !isLoosePin(p)).map(baseOf));
  const ids = new Set(sel.map((p) => p.id));
  return state.parts.filter((p) => !ids.has(p.id) && !p.hidden && isLoosePin(p) && bases.has(baseOf(p)));
}

/** Linha de resumo: volume e peso (maciço) das selecionadas, ou de todas as visíveis. */
function renderTotals() {
  const sel = state.parts.filter((p) => state.selected.has(p.id));
  const list = sel.length ? sel : state.parts.filter((p) => !p.hidden);
  if (!list.length) { $('part-totals').textContent = ''; return; }
  const v = list.reduce((s, p) => s + volumeOf(p), 0);
  const mat = $('material').selectedOptions[0]?.textContent.split(' ')[0] || '';
  const out = sel.length ? pinsLeftOut(sel).length : 0;
  $('part-totals').textContent = itemsText(list, sel.length > 0)
    + `: ${fmtCm3(v)} cm³ · ${fmtG(weightOf(v, density()))} g de ${mat} (maciço)`
    + (out ? `. Fora da seleção: ${pl(out, 'pino destas peças', 'pinos destas peças')}.` : '');
}

function renderParts() {
  renderTotals();
  renderWelcome();
  const ul = $('part-list');
  ul.innerHTML = '';
  if (!state.parts.length) {
    ul.innerHTML = '<li class="empty">Nenhuma peça ainda.</li>';
  }
  state.parts.forEach((part, k) => {
    const li = document.createElement('li');
    li.classList.toggle('selected', state.selected.has(part.id));
    const s = bbox(part.positions).size.map((v) => v.toFixed(0)).join('×');
    const vol = volumeOf(part);
    const g = fmtG(weightOf(vol, density()));
    const ok = fits(part);
    const colors = part.paint ? [...new Set(part.paint.fil)] : [part.filament];
    const swatch = colors.length > 1
      ? `linear-gradient(135deg, ${colors.map((f) => state.filaments[f - 1]?.color || '#ccc').join(',')})`
      : state.filaments[part.filament - 1]?.color || '#ccc';
    const filTag = colors.length > 1 ? colors.map((f) => `F${f}`).join('+') : `F${part.filament}`;
    li.innerHTML = `
      <span class="swatch" style="background:${swatch}" title="Cor do filamento ${filTag} (painel Filamentos)"></span>
      <span class="name" title="${escapeHtml(part.name)} · ${s} mm · ${fmtCm3(vol)} cm³ · ${g} g (maciço)"><span class="num">${k + 1}</span>${part.group != null ? `<span class="grp" title="Grupo ${part.group}">G${part.group}</span>` : ''}${escapeHtml(displayName(part, k + 1))}<span class="fil" title="Filamento">${filTag}</span> <small style="color:var(--muted)">${s} · ${g} g</small></span>
      <span class="fit ${ok ? 'ok' : 'bad'}" title="${ok ? 'Cabe na mesa' : fitOf(bbox(part.positions).size) === 'turn' ? 'Não cabe assim; cabe virando de lado ou na diagonal' : 'Maior que a mesa em qualquer posição'}">${ok ? '✔' : '✖'}</span>
      <span><button class="eye" data-act="repair" title="Fechar malha (tampar buracos e acertar as faces)">⚕</button><button class="eye" data-act="eye" title="Mostrar/ocultar">${part.hidden ? '◌' : '●'}</button></span>`;
    li.addEventListener('click', (e) => {
      const act = e.target.dataset.act;
      if (act === 'eye') { part.hidden = !part.hidden; touch(); return; }
      if (act === 'repair') { repairPart(part); return; }
      pick(part.id, e.ctrlKey || e.metaKey || e.shiftKey);
    });
    ul.appendChild(li);
  });
}

const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function pick(id, additive) {
  // Peças de um grupo são selecionadas juntas
  const next = pickWithGroup(state.parts, state.selected, id, additive);
  state.selected.clear();
  next.forEach((x) => state.selected.add(x));
  touch();
}
viewer.onPick(pick);

$('btn-select-all').addEventListener('click', () => {
  const all = state.selected.size === state.parts.length;
  state.selected.clear();
  if (!all) state.parts.forEach((p) => state.selected.add(p.id));
  touch();
});

$('btn-delete').addEventListener('click', () => {
  if (!state.selected.size) return status('Selecione as peças que quer excluir.', true);
  commit({ parts: state.parts.filter((p) => !state.selected.has(p.id)) });
});

$('explode').addEventListener('input', (e) => viewer.setExplode((+e.target.value / 100) * 1.5));
// Material (densidade) para o peso das peças; fica guardado no navegador
$('material').value = localStorage.getItem('parte3d.material') || '1.24';
if (!$('material').value) $('material').value = '1.24';
$('material').addEventListener('change', () => {
  localStorage.setItem('parte3d.material', $('material').value);
  renderParts();
});

// Grade de encaixe e arrastar peças selecionadas na mesa
const snapStep = () => +$('snap').value || 0;
$('snap').value = localStorage.getItem('parte3d.snap') ?? '0';
viewer.setGridStep(snapStep());
$('snap').addEventListener('change', () => {
  localStorage.setItem('parte3d.snap', $('snap').value);
  viewer.setGridStep(snapStep());
});
let moveBox = null; // caixa das peças sendo arrastadas
const mm1 = (v) => v.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
viewer.onPartDrag((phase, d) => {
  if (phase === 'can') {
    if (!state.selected.has(d)) return null;
    const parts = selectedParts();
    let min = [Infinity, Infinity];
    for (const p of parts) {
      const b = bbox(p.positions);
      min = [Math.min(min[0], b.min[0]), Math.min(min[1], b.min[1])];
    }
    moveBox = min;
    return parts.map((p) => p.id);
  }
  const step = d.alt ? 0 : snapStep();
  const dx = snapDelta(moveBox[0], d.dx, step), dy = snapDelta(moveBox[1], d.dy, step);
  // Sobre a aba de uma mesa: soltar ali manda a seleção para essa mesa
  const tabK = plateTabAt(d.clientX, d.clientY);
  document.querySelectorAll('.plate-tab.drop').forEach((t) => t.classList.toggle('drop', +t.dataset.plate === tabK && phase === 'move'));
  if (tabK != null && phase === 'end') { sendToPlate(tabK); return null; }
  if (tabK != null && phase === 'move') { status(`Solte para mandar ${pl(state.selected.size, 'a peça', 'as peças')} para a mesa ${tabK + 1}.`); return [dx, dy]; }
  if (phase === 'move') {
    status(`Movendo: ${mm1(dx)} × ${mm1(dy)} mm` + (step ? ` (grade de ${step} mm; Alt solta)` : ''));
    return [dx, dy];
  }
  if (Math.abs(d.dx) < 1e-6 && Math.abs(d.dy) < 1e-6) return null;
  const map = new Map(selectedParts().map((p) => [p.id, makePart({ ...p, ...movePart(p, d.dx, d.dy, 0) })]));
  for (const [oldId, np] of map) if (state.selected.delete(oldId)) state.selected.add(np.id);
  commit({ parts: state.parts.map((p) => map.get(p.id) || p) });
  status(`Peças movidas ${mm1(d.dx)} × ${mm1(d.dy)} mm.`);
  return null;
});

// --- Mexer nas peças na tela (Mover / Girar / Deitar na face), como nos fatiadores ---------------

let gizmo = 'move';
/** Algum modo de clicar/traçar na peça está ligado (aí os anéis de giro saem da frente). */
const busyMode = () => !!contour || !!planEdit || !!colorEdit || $('paint-on').checked || $('region-on').checked || !!curve?.drawing;

function setGizmo(mode) {
  if (gizmo === 'lay' && mode !== 'lay') viewer.onSurfaceClick(null);
  gizmo = mode;
  document.querySelectorAll('#gizmo-bar [data-gizmo]').forEach((b) => b.classList.toggle('on', b.dataset.gizmo === mode));
  if (mode === 'lay') {
    if (busyMode()) { status('Termine o traço/pintura antes (Esc).', true); return setGizmo('move'); }
    viewer.onSurfaceClick((hit) => {
      const part = state.parts.find((p) => p.id === hit.partId);
      if (!part || !hit.normal) return;
      state.selected.clear();
      state.selected.add(part.id);
      const f = measureFace(part.positions, part.indices, hit.normal);
      const [np] = transformSelected((p) => applyAroundCenter(p, alignDownMatrix(hit.normal)));
      status(`Peça apoiada na face clicada: ${faceText(f)}.${weakText(f)}${fitWarning([np])} Ctrl+Z desfaz; clique em outra face ou M para mover.`);
    });
    status('Deitar na face: clique numa face da peça; ela vira para baixo e apoia na mesa.');
  } else if (mode === 'rotate') {
    status(selectedParts().length ? 'Girar: arraste um anel (vermelho X, verde Y, azul Z). Shift: de 15 em 15°; Alt: livre; o painel Tamanho tem o ajuste fino.' : 'Girar: selecione uma peça para aparecerem os anéis.');
  }
  updateGizmo();
}

/** Centro e raio dos anéis (a seleção inteira gira junta). */
function rotPivot() {
  const b = selectionBox();
  if (!b) return null;
  return { center: b.min.map((v, k) => (v + b.max[k]) / 2), radius: Math.max(8, Math.hypot(...b.size) * 0.55) };
}

function updateGizmo() {
  const g = gizmo === 'rotate' && !busyMode() ? rotPivot() : null;
  viewer.setRotateGizmo(g);
}

document.querySelectorAll('#gizmo-bar [data-gizmo]').forEach((b) => b.addEventListener('click', () => setGizmo(b.dataset.gizmo)));
$('gizmo-arrange').addEventListener('click', () => $('btn-arrange').click());

/** Gira as peças selecionadas, juntas, `deg` graus no eixo `axis`, em torno do centro delas; o conjunto desce até a mesa. */
function rotateSelection(axis, deg) {
  const parts = needSelection();
  if (!parts || !deg) return;
  const piv = rotPivot();
  const news = rotateGroup(parts, rotationMatrix(axis, deg), piv.center);
  const map = new Map(parts.map((p, i) => [p.id, makePart({ ...p, ...news[i] })]));
  state.selected.clear();
  for (const np of map.values()) state.selected.add(np.id);
  commit({ parts: state.parts.map((p) => map.get(p.id) || p) });
  status(`Girado ${deg.toLocaleString('pt-BR')}° em ${'XYZ'[axis]}. Ctrl+Z desfaz.`);
}

let rotDrag = null;
viewer.onRotateDrag((phase, d) => {
  if (phase === 'start') {
    const piv = rotPivot();
    rotDrag = piv && { ids: selectedParts().map((p) => p.id), center: piv.center, deg: 0 };
    return;
  }
  if (!rotDrag) return;
  if (phase === 'move') {
    const step = d.alt ? 0.1 : d.shift ? 15 : 1;
    const deg = +(Math.round(d.deg / step) * step).toFixed(1);
    rotDrag.deg = deg;
    viewer.previewRotate(rotDrag.ids, d.axis, deg, rotDrag.center);
    status(`Girando ${deg.toLocaleString('pt-BR')}° em ${'XYZ'[d.axis]}` + (d.shift ? ' (de 15 em 15°)' : d.alt ? ' (livre)' : ' (de 1 em 1°; Shift: 15°, Alt: livre)'));
    return;
  }
  const { deg } = rotDrag;
  rotDrag = null;
  viewer.previewRotate([]);
  if (Math.abs(deg) >= 0.05) rotateSelection(d.axis, deg);
  else updateGizmo();
});

// Ajuste fino no painel: eixo escolhido + passos ou ângulo digitado
let rotAxis = 2;
document.querySelectorAll('#rot-axis button').forEach((btn) => btn.addEventListener('click', () => {
  document.querySelectorAll('#rot-axis button').forEach((x) => x.classList.toggle('active', x === btn));
  rotAxis = +btn.dataset.axis;
}));
document.querySelectorAll('#rot-steps button').forEach((btn) => btn.addEventListener('click', () => rotateSelection(rotAxis, +btn.dataset.step)));
$('btn-rot').addEventListener('click', () => {
  const deg = +$('rot-deg').value;
  if (!deg) return status('Digite o ângulo (graus; negativo gira para o outro lado).', true);
  rotateSelection(rotAxis, deg);
});
$('btn-layface').addEventListener('click', () => setGizmo('lay'));

// --- Posição na mesa e mandar para outra mesa ---

/** Mesa da seleção (pelo centro) e o centro em mm a partir do canto da frente à esquerda dessa mesa. */
function selectionPlace() {
  const b = selectionBox();
  if (!b) return null;
  const c = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2];
  const k = Math.max(0, plateIndexAt(c[0], c[1], printer.bed));
  const pc = plateCenter(k, printer.bed);
  return { k, c, x: c[0] - pc[0] + printer.bed[0] / 2, y: c[1] - pc[1] + printer.bed[1] / 2 };
}

/** Move a seleção para a mesa `k` (no mesmo lugar dela na mesa atual) ou para (x, y) da mesa `k`. */
function moveSelectionTo(k, x = null, y = null) {
  const at = selectionPlace();
  if (!at) return status('Selecione uma peça.', true);
  const pc = plateCenter(k, printer.bed);
  const tx = x ?? at.x, ty = y ?? at.y;
  const dx = pc[0] - printer.bed[0] / 2 + tx - at.c[0], dy = pc[1] - printer.bed[1] / 2 + ty - at.c[1];
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return status('A seleção já está aí.');
  const map = new Map(selectedParts().map((p) => [p.id, makePart({ ...p, ...movePart(p, dx, dy, 0) })]));
  for (const [oldId, np] of map) if (state.selected.delete(oldId)) state.selected.add(np.id);
  const extra = k + 1 > plateCount() ? { extraPlates: k + 1 } : {};
  commit({ parts: state.parts.map((p) => map.get(p.id) || p), ...extra });
  return true;
}

function sendToPlate(k) {
  const from = selectionPlace()?.k;
  if (moveSelectionTo(k)) {
    if (activePlate >= 0) { activePlate = k; renderPlates(); viewer.framePlate(k); }
    status(`${state.selected.size === 1 ? 'Peça mandada' : `${state.selected.size} peças mandadas`} da mesa ${from + 1} para a mesa ${k + 1}. Ctrl+Z desfaz.`);
  }
}

/** Número da mesa cuja aba (embaixo da vista) está no ponto da tela, ou null. */
function plateTabAt(x, y) {
  if (x == null) return null;
  const el = document.elementFromPoint(x, y)?.closest?.('.plate-tab[data-plate]');
  return el ? +el.dataset.plate : null;
}

$('btn-pos').addEventListener('click', () => {
  const k = +$('pos-plate').value;
  const x = $('pos-x').value === '' ? null : +$('pos-x').value, y = $('pos-y').value === '' ? null : +$('pos-y').value;
  const from = selectionPlace()?.k;
  if (moveSelectionTo(k, x, y)) status(k === from ? 'Seleção movida.' : `Seleção movida para a mesa ${k + 1}.`);
});

/** Atualiza posição e mesa no painel (chamado a cada mudança). */
function showSelectionPlace() {
  const at = selectionPlace();
  const n = plateCount();
  const sel = $('pos-plate');
  const opts = Array.from({ length: n + 1 }, (_, k) => `<option value="${k}">${k < n ? k + 1 : 'Nova'}</option>`).join('');
  if (sel.innerHTML !== opts) sel.innerHTML = opts;
  for (const id of ['pos-x', 'pos-y', 'pos-plate', 'btn-pos']) $(id).disabled = !at;
  if (!at) { $('pos-x').value = ''; $('pos-y').value = ''; return; }
  if (document.activeElement !== $('pos-x')) $('pos-x').value = at.x.toFixed(1);
  if (document.activeElement !== $('pos-y')) $('pos-y').value = at.y.toFixed(1);
  if (document.activeElement !== sel) sel.value = String(at.k);
}

// Números das peças na tela (a escolha fica guardada no navegador)
$('show-labels').checked = localStorage.getItem('parte3d.labels') !== '0';
viewer.setLabels($('show-labels').checked);
$('show-labels').addEventListener('change', (e) => {
  localStorage.setItem('parte3d.labels', e.target.checked ? '1' : '0');
  viewer.setLabels(e.target.checked);
});

/** Troca as peças `olds` pelas `news`, na mesma posição da lista. */
/**
 * Animação do corte: as peças novas (menos pinos soltos) se afastam da posição da original e voltam.
 * `normal` = corte por plano (afasta ao longo dela); sem normal, cada uma vai na direção do seu centro.
 */
function animateSplit(original, news, normal = null) {
  if (!$('cut-anim').checked || news.length < 2) return;
  const ob = bbox(original.positions);
  const origin = ob.min.map((v, k) => (v + ob.max[k]) / 2);
  const parts = news.filter((p) => !p.name.includes('pino'));
  const centers = parts.map((p) => { const b = bbox(p.positions); return b.min.map((v, k) => (v + b.max[k]) / 2); });
  const dist = Math.min(40, Math.max(5, Math.hypot(...ob.size) * 0.12));
  const dirs = splitDirections(centers, origin, normal);
  viewer.animateApart(parts.map((p, i) => [p.id, dirs[i].map((v) => v * dist)]), 1000);
}

function replaceParts(olds, news, extra = {}) {
  const oldIds = new Set(olds.map((p) => p.id));
  const out = [];
  let inserted = false;
  for (const p of state.parts) {
    if (oldIds.has(p.id)) {
      if (!inserted) { out.push(...news); inserted = true; }
    } else out.push(p);
  }
  state.selected.clear();
  news.filter((p) => !p.name.includes('pino')).forEach((p) => state.selected.add(p.id));
  commit({ parts: out, ...extra });
}

function needSelection(min = 1) {
  const parts = selectedParts();
  if (parts.length < min) {
    status(min > 1 ? `Selecione pelo menos ${min} peças (Ctrl+clique).` : 'Selecione uma peça (clique nela ou na lista).', true);
    return null;
  }
  return parts;
}

/** Une as peças numa só; a cor de cada uma vira pintura (o inverso de dividir por cor). */
function unionParts(parts, name) {
  busy('Unindo peças', async () => {
    const r = await run('union', { parts: parts.map((p) => ({ ...geom(p), filament: p.filament })) });
    const colors = r.paint ? new Set(r.paint.fil).size : 1;
    replaceParts(parts, [makePart({ ...r, name })]);
    status(`${parts.length} peças unidas` + (colors > 1 ? `, com ${colors} cores guardadas como pintura (dá para dividir por cor de novo ou exportar pintado).` : '.'));
  });
}

// Grupos: o mesmo objeto de peça é trocado por uma cópia com o grupo (a malha não muda)
$('btn-group').addEventListener('click', () => {
  const parts = needSelection(2);
  if (!parts) return;
  const parts2 = groupParts(state.parts, parts.map((p) => p.id));
  commit({ parts: parts2 });
  status(`Grupo ${parts2.find((p) => p.id === parts[0].id).group} criado com ${parts.length} peças: clicar numa seleciona todas e elas se movem juntas.`);
});
$('btn-ungroup').addEventListener('click', () => {
  const parts = selectedParts().filter((p) => p.group != null);
  if (!parts.length) return status('Nenhuma peça selecionada está em grupo.', true);
  commit({ parts: groupParts(state.parts, parts.map((p) => p.id), false) });
  status(`${pl(parts.length, 'peça', 'peças')} fora do grupo.`);
});

$('btn-union').addEventListener('click', () => {
  const parts = needSelection(2);
  if (parts) unionParts(parts, parts[0].name);
});

$('btn-join-colors').addEventListener('click', () => {
  const sel = selectedParts();
  const parts = sel.length >= 2 ? sel : state.parts.filter((p) => !p.hidden);
  if (parts.length < 2) return status('Precisa de pelo menos 2 peças para juntar.', true);
  // Nome comum: tira o sufixo de cor ("Exemplo.cor 2" -> "Exemplo")
  const base = parts[0].name.replace(/(\.(cor \d+|região cor \d+|resto))+$/, '');
  unionParts(parts, base || parts[0].name);
});

$('btn-decompose').addEventListener('click', () => {
  const parts = needSelection();
  if (!parts) return;
  busy('Separando partes soltas', async () => {
    const news = [];
    for (const part of parts) {
      const r = await run('decompose', { part: geom(part) });
      if (!r.length) { news.push(part); continue; }
      news.push(...r.map((x) => makePart({ ...x, name: `${part.name}.${x.suffix}`, filament: part.filament })));
    }
    replaceParts(parts, news);
    status(`Resultado: ${pl(news.length, 'peça', 'peças')}.`);
  });
});

/** Fechar malha: troca a peça só se ela ficou mesmo fechada; senão diz o que sobrou e não muda nada. */
function repairPart(part) {
  return busy('Fechando a malha', async () => {
    const t0 = performance.now();
    const r = await run('repair', { part: geom(part) });
    const text = `${nameOf(part)}: ${closeText(r, bbox(part.positions).size)}`;
    const row = importReport?.rows.find((x) => x.id === part.id);
    if (r.ok) {
      const np = makePart({ ...part, positions: r.positions, indices: r.indices, paint: r.paint, home: null, pins: null });
      replaceParts([part], [np]);
      if (row) { Object.assign(row, { id: np.id, state: 'fixed', verdict: closeText(r).replace(/ Ctrl\+Z desfaz\.$/, ''), did: [], health: meshHealth(np.positions, np.indices) }); renderImportReport(); }
      hideNotice();
    } else notice(text, 'error');
    status(`${text}${r.ok ? ` (${fmtSecs(t0)})` : ''}`, !r.ok);
  });
}
$('btn-close-mesh').addEventListener('click', () => {
  const parts = selectedParts();
  if (parts.length !== 1) return status('Selecione uma peça (só uma) para fechar a malha.', true);
  repairPart(parts[0]);
});

// --- Tamanho e posição --------------------------------------------------------------

/** Troca as peças selecionadas por versões transformadas, mantendo nome, cor e seleção. */
function transformSelected(fn, label) {
  const parts = needSelection();
  if (!parts) return null;
  const map = new Map();
  for (const p of parts) {
    const data = fn(p);
    map.set(p.id, makePart({ ...p, ...data, name: p.name, filament: p.filament }));
  }
  state.selected.clear();
  for (const np of map.values()) state.selected.add(np.id);
  commit({ parts: state.parts.map((p) => map.get(p.id) || p) });
  if (label) status(label);
  return [...map.values()];
}

/** Medidas do conjunto selecionado (caixa envolvente). */
function selectionBox() {
  const parts = selectedParts();
  if (!parts.length) return null;
  let min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const p of parts) {
    const b = bbox(p.positions);
    for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], b.min[k]); max[k] = Math.max(max[k], b.max[k]); }
  }
  return { min, max, size: max.map((v, k) => v - min[k]) };
}

function showSelectionSize(keepPreview = false) {
  const b = selectionBox();
  ['size-x', 'size-y', 'size-z'].forEach((id, k) => {
    if (document.activeElement !== $(id)) $(id).value = b ? b.size[k].toFixed(1) : '';
  });
  if (document.activeElement !== $('size-target')) {
    $('size-target').value = b ? ($('size-by').value === 'z' ? b.size[2] : Math.max(...b.size)).toFixed(1) : '';
  }
  if (!keepPreview) $('size-preview').hidden = true;
  renderLayReport();
}

// Manter proporção: mudar uma medida ajusta as outras e a porcentagem
['size-x', 'size-y', 'size-z'].forEach((id, k) => $(id).addEventListener('input', () => {
  const b = selectionBox();
  if (!b || !(+$(id).value > 0)) return;
  const f = +$(id).value / b.size[k];
  $('size-pct').value = +(f * 100).toFixed(2);
  if ($('size-lock').checked) ['size-x', 'size-y', 'size-z'].forEach((o, j) => { if (j !== k) $(o).value = (b.size[j] * f).toFixed(1); });
  showScalePreview(['size-x', 'size-y', 'size-z'].map((o, j) => (+$(o).value > 0 ? +$(o).value / b.size[j] : 1)));
}));
$('size-pct').addEventListener('input', () => {
  const b = selectionBox();
  if (!b) return;
  const f = (+$('size-pct').value || 100) / 100;
  ['size-x', 'size-y', 'size-z'].forEach((o, j) => { $(o).value = (b.size[j] * f).toFixed(1); });
  showScalePreview([f, f, f]);
});

/** Fator (igual nos 3 eixos) para a altura ou o maior lado da seleção ficar com o valor pedido. */
function targetFactor() {
  const b = selectionBox();
  const want = +$('size-target').value;
  if (!b || !(want > 0)) return null;
  const cur = $('size-by').value === 'z' ? b.size[2] : Math.max(...b.size);
  return cur > 0 ? want / cur : null;
}
['size-target', 'size-by'].forEach((id) => $(id).addEventListener('input', () => {
  if (id === 'size-by') {
    const b = selectionBox();
    if (b) $('size-target').value = ($('size-by').value === 'z' ? b.size[2] : Math.max(...b.size)).toFixed(1);
  }
  const f = targetFactor();
  showScalePreview(f ? [f, f, f] : null);
}));

/** Antes/depois da escala (X × Y × Z) e aviso se o resultado passar da mesa. */
function showScalePreview(f) {
  const el = $('size-preview');
  const b = selectionBox();
  if (!b || !f || f.every((v) => Math.abs(v - 1) < 1e-6)) { el.hidden = true; return; }
  const after = b.size.map((v, k) => v * f[k]);
  const fit = fitOf(after);
  el.hidden = false;
  el.classList.toggle('warn', fit !== 'ok');
  el.textContent = `Antes ${sizeText(b.size)} → depois ${sizeText(after)}.`
    + (fit === 'no' ? ` Passa da mesa ${bedText()} em qualquer posição.` : fit === 'turn' ? ` Não cabe assim na mesa ${bedText()}; só virando de lado ou na diagonal.` : '');
}

/** Escala a seleção (fatores X, Y, Z) em torno do centro do conjunto, mantendo a base na mesa. */
function scaleSelection(f) {
  const b = selectionBox();
  if (!b) return status('Selecione uma peça.', true);
  if (f.every((v) => Math.abs(v - 1) < 1e-6)) return status('O tamanho já é esse.');
  const m = scaleMatrix(...f);
  // Escala em torno do centro do conjunto: as peças continuam montadas entre si
  const c = b.min.map((v, k) => (v + b.max[k]) / 2);
  const news = transformSelected((p) => {
    const moved = movePart(p, -c[0], -c[1], -c[2]);
    const scaled = { ...moved, positions: transformPoints(moved.positions, m), paint: moved.paint ? { tris: transformPoints(moved.paint.tris, m), fil: moved.paint.fil } : null };
    // Mantém a base onde estava (normalmente na mesa, Z = 0)
    const bottom = b.min[2] - (b.min[2] - c[2]) * f[2];
    // Peça com outro tamanho não volta mais para o lugar de montagem antigo
    return { ...movePart(scaled, c[0], c[1], bottom), home: null };
  });
  const nb = selectionBox();
  status(`Escala aplicada: ${f.map((v) => (v * 100).toLocaleString('pt-BR', { maximumFractionDigits: 2 }) + '%').join(' × ')}. `
    + `Antes ${sizeText(b.size)}, agora ${sizeText(nb.size)}.` + fitWarning(news));
  $('size-pct').value = 100;
  $('size-preview').hidden = true;
}

$('btn-size').addEventListener('click', () => {
  const b = selectionBox();
  if (!b) return status('Selecione uma peça.', true);
  scaleSelection(['size-x', 'size-y', 'size-z'].map((id, k) => (+$(id).value > 0 ? +$(id).value / b.size[k] : 1)));
});
$('btn-size-target').addEventListener('click', () => {
  if (!selectionBox()) return status('Selecione uma peça.', true);
  const f = targetFactor();
  if (!f) return status('Digite a medida em mm.', true);
  scaleSelection([f, f, f]);
});

document.querySelectorAll('[data-rot]').forEach((btn) => btn.addEventListener('click', () => {
  const axis = +btn.dataset.rot;
  transformSelected((p) => applyAroundCenter(p, rotationMatrix(axis, 90)), `Girado 90° em ${'XYZ'[axis]}.`);
}));

// --- Deitar na melhor face, com o critério à vista -----------------------------------------
const cm2 = (mm2) => (mm2 / 100).toLocaleString('pt-BR', { maximumFractionDigits: mm2 < 1000 ? 1 : 0 });
/** Critério de uma face: contato com a mesa, altura final e área que pede suporte. */
const faceText = (f) => `contato ${cm2(f.contact)} cm², altura ${fmtMm(f.height)} mm, suporte ${cm2(f.overhang)} cm²`;
const weakText = (f) => (weakSupport(f)
  ? ` Pouco apoio: só ${cm2(f.contact)} cm² tocam a mesa${f.hull ? ` (a base ocupa ${cm2(f.hull)} cm²)` : ''}; use borda (brim) ou suporte, ou escolha outra face.`
  : '');

function renderLayReport() {
  const box = $('lay-report');
  const sel = selectedParts();
  if (!layPick || sel.length !== 1 || sel[0].id !== layPick.id) { layPick = null; box.hidden = true; return; }
  box.hidden = false;
  box.innerHTML = '<p class="hint">Outras faces para apoiar (clique para trocar):</p>' + layPick.options.map((f, i) =>
    `<button type="button" class="lay-opt${i === layPick.cur ? ' on' : ''}" data-i="${i}">${i + 1}. ${faceText(f)}`
    + `${weakSupport(f) ? ' <b class="warn">pouco apoio</b>' : ''}</button>`).join('');
}
$('lay-report').addEventListener('click', (e) => {
  const i = e.target.closest('[data-i]')?.dataset.i;
  if (i != null && layPick) applyLayOption(+i);
});

/** Apoia a peça (a do layPick) na opção `i`, sempre a partir da peça de antes de deitar. */
function applyLayOption(i, extra = '') {
  const cur = state.parts.find((p) => p.id === layPick.id) || layPick.orig;
  const f = layPick.options[i];
  const np = makePart({ ...cur, ...applyAroundCenter(layPick.orig, alignDownMatrix(f.normal)), name: cur.name, filament: cur.filament });
  layPick = { ...layPick, id: np.id, cur: i };
  state.selected.clear();
  state.selected.add(np.id);
  commit({ parts: state.parts.map((p) => (p.id === cur.id ? np : p)) });
  status(`${i === 0 ? 'Deitada na melhor face' : `Deitada na face ${i + 1}`}${extra}: ${faceText(f)}.${weakText(f)}${fitWarning([np])}`
    + (layPick.options.length > 1 ? ' As outras faces estão no painel Tamanho.' : '') + ' Ctrl+Z desfaz.');
}

$('btn-layflat').addEventListener('click', () => {
  const parts = needSelection();
  if (!parts) return;
  busy('Procurando a melhor face', async () => {
    const t0 = performance.now();
    const res = new Map();
    for (const p of parts) res.set(p.id, await run('layflat', { part: geom(p) }));
    const t = (performance.now() - t0) / 1000;
    const secs = t < 0.1 ? ' em menos de 0,1 s' : ` em ${t.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} s`;
    if (parts.length === 1) {
      layPick = { id: parts[0].id, orig: parts[0], options: res.get(parts[0].id).options, cur: 0 };
      applyLayOption(0, secs);
      return;
    }
    layPick = null;
    const news = transformSelected((p) => applyAroundCenter(p, alignDownMatrix(res.get(p.id).normal)));
    const weak = news.filter((p, k) => weakSupport(res.get(parts[k].id).options[0]));
    status(`${pl(parts.length, 'peça deitada', 'peças deitadas')} na melhor face${secs} (mais contato com a mesa, menos suporte).`
      + (weak.length ? ` Pouco apoio (côncava ou com ponta): ${weak.slice(0, 4).map(nameOf).join(', ')}${weak.length > 4 ? '…' : ''}; use borda (brim) ou suporte.` : '')
      + fitWarning(news) + ' Selecione uma peça só para ver as outras faces.');
  });
});

$('btn-copy').addEventListener('click', () => {
  const parts = needSelection();
  if (!parts) return;
  const n = Math.min(200, Math.max(1, Math.round(+$('copy-count').value || 1)));
  addCopies(parts, n);
  status(`${pl(n, 'cópia criada', 'cópias criadas')} e ${pv(n, 'organizada', 'organizadas')} na mesa.`);
});

$('btn-fill').addEventListener('click', () => {
  const parts = needSelection();
  if (!parts) return;
  // Aumenta o número de cópias enquanto tudo couber em uma mesa
  const gap = Math.max(0, +$('arrange-gap').value || 5);
  let n = 0;
  for (let k = 1; k <= 300; k++) {
    const list = [];
    for (let i = 0; i <= k; i++) list.push(...parts);
    if (arrangeOnBed(list, printer.bed, gap, true, targetPlate(), printer.margin ?? 5).plates > 1) break;
    n = k;
  }
  if (!n) return status('Não cabe nenhuma cópia a mais nesta mesa.', true);
  addCopies(parts, n);
  status(`Mesa cheia: ${pl(n, 'cópia', 'cópias')} a mais (${pl((n + 1) * parts.length, 'peça', 'peças')} no total).`);
});

function addCopies(parts, n) {
  const copies = [];
  for (let i = 1; i <= n; i++) {
    for (const p of parts) copies.push(makePart({ ...p, name: `${p.name} (${i + 1})` }));
  }
  const group = [...parts, ...copies];
  const { parts: placed, plates } = arrangeOnBed(group, printer.bed, Math.max(0, +$('arrange-gap').value || 5), true, targetPlate(), printer.margin ?? 5);
  const byId = new Map(group.map((p, i) => [p.id, makePart({ ...p, ...placed[i] })]));
  const kept = state.parts.map((p) => byId.get(p.id) || p);
  const added = copies.map((c) => byId.get(c.id));
  state.selected.clear();
  [...byId.values()].forEach((p) => state.selected.add(p.id));
  commit({ parts: [...kept, ...added] });
  viewer.frame(selectedParts());
  return plates;
}

$('btn-arrange').addEventListener('click', () => {
  const parts = selectedParts().length ? selectedParts() : state.parts.filter((p) => !p.hidden);
  if (!parts.length) return status('Nenhuma peça para organizar.', true);
  const first = targetPlate();
  const { parts: placed, plates } = arrangeOnBed(parts, printer.bed, Math.max(0, +$('arrange-gap').value || 5), true, first, printer.margin ?? 5);
  const byId = new Map(parts.map((p, i) => [p.id, makePart({ ...p, ...placed[i] })]));
  state.selected.clear();
  [...byId.values()].forEach((p) => state.selected.add(p.id));
  commit({ parts: state.parts.map((p) => byId.get(p.id) || p) });
  viewer.frame(selectedParts());
  status((plates > 1
    ? `Organizado nas mesas ${first + 1} a ${first + plates} (use as abas embaixo da vista para ver cada uma).`
    : `Organizado na mesa ${first + 1}.`)
    + ` Margem da borda ${fmtMm(printer.margin ?? 5)} mm, espaço entre peças ${fmtMm(Math.max(0, +$('arrange-gap').value || 5))} mm.`
    + fitWarning(selectedParts()));
});

// --- Malha: verificar, limpar, simplificar ----------------------------------------------

$('btn-check').addEventListener('click', () => {
  const parts = selectedParts();
  if (parts.length !== 1) return status('Selecione uma peça para verificar.', true);
  const part = parts[0], r = meshReport(part.positions, part.indices);
  const h = meshHealth(part.positions, part.indices);
  const box = $('check-report');
  box.textContent = '';
  box.classList.toggle('bad', !h.closed);
  box.append(reportRow({
    name: nameOf(part), id: null, state: h.closed ? 'ok' : 'bad', health: h, did: [],
    verdict: h.closed ? 'Fechada: sim. Pronta para cortar e imprimir.' : 'Fechada: não. Use "Fechar malha" aqui embaixo.',
    warn: [r.zeroArea ? `${pl(r.zeroArea, 'face', 'faces')} sem área.` : '', r.pieces > 1 ? `${r.pieces} pedaços soltos na mesma peça.` : ''].filter(Boolean).join(' '),
  }, true));
  box.hidden = false;
  viewer.showEdges(r.openSegments);
  status(h.closed ? 'Malha fechada, sem defeitos.' : 'Malha com defeitos: veja o relatório no painel.', !h.closed);
});

$('btn-clean').addEventListener('click', () => {
  const parts = needSelection();
  if (!parts) return;
  busy('Removendo pedaços pequenos', async () => {
    const minVolume = Math.max(0, +$('clean-min').value || 0);
    let removed = 0;
    const news = [];
    for (const p of parts) {
      const r = await run('cleanup', { part: geom(p), minVolume });
      removed += r.removed;
      news.push(r.removed ? makePart({ ...p, ...r, name: p.name, filament: p.filament }) : p);
    }
    if (!removed) return status(`Nenhum pedaço menor que ${minVolume} mm³.`);
    replaceParts(parts, news);
    status(`${pl(removed, 'pedaço pequeno removido', 'pedaços pequenos removidos')}.`);
  });
});

$('btn-simplify').addEventListener('click', () => {
  const parts = needSelection();
  if (!parts) return;
  busy('Simplificando', async (onProgress) => {
    const keepPercent = Math.min(99, Math.max(1, +$('simplify-pct').value || 50));
    let before = 0, after = 0;
    const news = [];
    for (const p of parts) {
      const r = await run('simplify', { part: geom(p), keepPercent }, onProgress);
      before += r.before; after += r.after;
      news.push(makePart({ ...p, ...r, name: p.name, filament: p.filament }));
    }
    replaceParts(parts, news);
    status(`Simplificado: ${before.toLocaleString('pt-BR')} → ${after.toLocaleString('pt-BR')} triângulos (${Math.round(after / before * 100)}%).`);
  });
});

// --- Corte manual -----------------------------------------------------------------

let cutAxis = 2;
let cutT = 0.5; // posição do plano entre o mínimo e o máximo da peça no eixo (0 a 1, sem arredondar)
const cutTilt = () => [+$('cut-tilt-a').value, +$('cut-tilt-b').value];
const cutInfo = () => {
  const parts = selectedParts();
  if (!parts.length) return null;
  const b = bbox(parts[0].positions);
  const mm = b.min[cutAxis] + (b.max[cutAxis] - b.min[cutAxis]) * cutT;
  return { ...planeFrom(b, cutAxis, mm, ...cutTilt()), part: parts[0], box: b };
};

/** Põe o plano em `mm` no eixo escolhido (limitado à peça) e atualiza o controle deslizante. */
function setCutMm(mm, box) {
  if (snapStep() > 0) mm = Math.round(mm / snapStep()) * snapStep();
  const t = (mm - box.min[cutAxis]) / (box.max[cutAxis] - box.min[cutAxis] || 1);
  cutT = Math.min(1, Math.max(0, t));
  $('cut-pos').value = Math.round(cutT * 1000);
}

function cutHandles(info) {
  const [ta, tb] = cutTilt();
  const hp = handlePoints(info, cutAxis, ta, tb);
  return [
    { kind: 'move', pos: hp.move, dir: info.normal, color: 0xf28c28 },
    { kind: 'a', pos: hp.a, plane: tiltPlaneNormal(cutAxis, 'a'), color: 0x4aa3ff },
    { kind: 'b', pos: hp.b, plane: tiltPlaneNormal(cutAxis, 'b'), color: 0x52d273 },
  ];
}

function updateCutPreview() {
  const info = cutInfo();
  if (info) $('cut-mm').value = info.mm.toFixed(1);
  const show = info && $('cut-preview').checked && $('cut-preview').closest('.panel').hasAttribute('data-open');
  const crossed = info ? crossedPins(info.part, info.normal, info.offset) : 0;
  $('cut-warn').hidden = !crossed;
  $('cut-warn').textContent = crossed ? `Atenção: este plano atravessa ${pl(crossed, 'pino', 'pinos')} de um corte anterior. Mova ou incline o plano.` : '';
  if (planEdit) {
    // Mexer no plano ou trocar de peça descarta a prévia dos encaixes; mudar as opções refaz
    if (!info || placeKey(info) !== planEdit.place || !state.parts.includes(planEdit.part)) {
      closePlanEdit('O corte mudou de lugar: abra "Ver e editar os encaixes" de novo.');
      return;
    }
    const now = JSON.stringify(connSettings());
    if (now !== planEdit.conn) { planEdit.conn = now; openPlanEdit(); return; }
  }
  viewer.setCutPlane(show && !planEdit ? info : null);
  viewer.setCutHandles(show && !planEdit ? cutHandles(info) : null, info ? Math.max(30, info.size / 1.3) : 0);
  $('btn-cut-pins').textContent = planEdit ? 'Voltar ao plano' : 'Ver e editar os encaixes';
  $('btn-cut-pins').disabled = !info;
  renderModeBar();
}

// Alças na tela: a seta empurra o plano, as bolinhas inclinam (A em azul, B em verde)
let dragStart = null;
viewer.onHandleDrag((kind, phase, d) => {
  const info = cutInfo();
  if (!info) return;
  if (phase === 'start') dragStart = info;
  if (phase === 'end') { dragStart = null; updateCutPreview(); return; }
  if (kind === 'move') {
    if (phase === 'move') setCutMm(mmAfterShift(dragStart, cutAxis, d.shift), info.box);
  } else {
    const deg = tiltFromHit(cutAxis, kind, info.point, d.hit);
    if (deg != null) $(kind === 'a' ? 'cut-tilt-a' : 'cut-tilt-b').value = Math.round(deg);
  }
  updateCutPreview();
});

// --- Encaixes editados na prévia do corte (por plano e por contorno) ---
let planEdit = null; // prévia do corte por plano aberta: { part, place (plano), conn (opções), info }
const joints = createJointEditor({
  viewer, status,
  onChange() {
    showJointWarn(null); // o aviso da prévia automática não vale mais: cada pino tem o dele
    if (contour?.preview) contour.preview.noJoint = contourConn().kind !== 'none' && !joints.items.length;
    renderColorJoints();
    renderModeBar();
  },
});
const placeKey = (info) => `${info.part.id}|${info.normal.map((v) => v.toFixed(5))}|${info.offset.toFixed(4)}`;
const partColor = (p) => state.filaments[(p.filament || 1) - 1]?.color;

/** Abre a prévia do corte por plano, com os pinos na face, para mexer em cada um antes de cortar. */
function openPlanEdit() {
  const info = cutInfo();
  if (!info) return status('Selecione uma peça para ver os encaixes.', true);
  if (contour) stopContour();
  const conn = connSettings();
  const redo = joints.edited;
  busy('Preparando a prévia do corte', async () => {
    const t0 = performance.now();
    const r = await run('cutPlan', { part: geom(info.part), normal: info.normal, offset: info.offset, conn });
    if (!state.parts.includes(info.part)) return;
    planEdit = { part: info.part, place: placeKey(info), conn: JSON.stringify(conn), info };
    joints.open({
      partId: info.part.id, edit: r.edit, names: { up: 'na peça A', down: 'na peça B' }, color: partColor(info.part),
      slot: document.querySelector('.joint-slot[data-slot="cut"]'),
      base: { ...conn, kind: conn.enabled ? conn.kind : 'dowel', size: conn.diameter, tol: conn.tolerance, up: conn.length / 2, down: conn.length / 2 },
    });
    updateCutPreview();
    updateGizmo();
    const n = r.edit.pins.length;
    status(`${redo ? 'As opções mudaram: os pinos voltaram ao automático. ' : ''}Prévia em ${fmtSecs(t0)}: ${n ? `${pl(n, 'pino', 'pinos')} na face do corte. Arraste para mover; no painel, mude só o escolhido` : conn.enabled ? 'nenhum pino coube sozinho; use "+ Pôr pino" e diminua até caber' : 'sem pinos ainda; use "+ Pôr pino" e clique na face'}. "Cortar" confirma.`, conn.enabled && !n);
  });
}

function closePlanEdit(msg) {
  if (!planEdit) return;
  planEdit = null;
  joints.close();
  updateCutPreview();
  updateGizmo();
  if (msg) status(msg);
}
$('btn-cut-pins').addEventListener('click', () => (planEdit ? closePlanEdit('De volta ao plano: os encaixes editados foram descartados.') : openPlanEdit()));

/** Pinos com problema grave: pergunta antes de cortar. Devolve true se é para seguir. */
async function confirmJoints() {
  await joints.settle();
  return confirmProblems(joints.problems());
}

async function confirmProblems(bad) {
  if (!bad.length) return true;
  const go = await ask({
    title: bad.length === 1 ? 'Um encaixe tem problema' : `${bad.length} encaixes têm problema`,
    text: `${bad.join(' ')} Cortar assim mesmo?`,
    buttons: [{ value: 'back', label: 'Voltar e arrumar', kind: 'primary' }, { value: 'cut', label: 'Cortar assim mesmo', kind: 'ghost' }],
  });
  return go === 'cut';
}
const fmtSecs = (t0) => `${((performance.now() - t0) / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} s`;

document.querySelectorAll('#cut-axis button').forEach((btn) => btn.addEventListener('click', () => {
  document.querySelectorAll('#cut-axis button').forEach((x) => x.classList.toggle('active', x === btn));
  cutAxis = +btn.dataset.axis;
  updateCutPreview();
}));
$('cut-pos').addEventListener('input', () => { cutT = +$('cut-pos').value / 1000; updateCutPreview(); });
['cut-tilt-a', 'cut-tilt-b', 'cut-preview'].forEach((id) => $(id).addEventListener('input', updateCutPreview));
$('cut-mm').addEventListener('change', () => {
  const info = cutInfo();
  if (!info) return;
  setCutMm(+$('cut-mm').value, info.box);
  updateCutPreview();
});
document.querySelectorAll('.panel h2').forEach((h) => h.addEventListener('click', updateCutPreview));

// --- Editor de conectores (como o do Orca): tipo, formato, estilo e medidas, num quadro só ---------
// O mesmo quadro aparece no Corte, no Ajustar e no Pinos (vai para o painel aberto); a escolha fica guardada.
const connUI = { kind: 'none', shape: 'cyl', style: 'prism' };
try {
  const saved = JSON.parse(localStorage.getItem('parte3d.conn') || '{}');
  for (const k of ['kind', 'shape', 'style']) if (saved[k]) connUI[k] = saved[k];
  for (const id of ['conn-diam', 'conn-depth', 'conn-tol']) if (saved[id] != null) $(id).value = saved[id];
} catch { /* preferências estragadas: fica o padrão */ }
function saveConn() {
  localStorage.setItem('parte3d.conn', JSON.stringify({ ...connUI, ...Object.fromEntries(['conn-diam', 'conn-depth', 'conn-tol'].map((id) => [id, $(id).value])) }));
}

const CONN_HINTS = {
  none: 'Sem conectores: as faces do corte saem lisas, para colar.',
  plug: 'Preso: o pino sai de uma peça e entra num furo da outra. Imprime junto, sem peça solta.',
  dowel: 'Solto: furo nas duas peças e um pino separado (sai na frente do modelo). O formato do furo acompanha o do pino.',
  snap: 'Pressão: pino preso com fenda e ressalto; entra apertando e trava sozinho. Use folga 0,15 a 0,2 mm e PLA ou PETG.',
};

function syncConnEditor() {
  const { kind } = connUI;
  const on = (sel, attr, val) => document.querySelectorAll(sel).forEach((b) => b.classList.toggle('active', b.dataset[attr] === val));
  on('#conn-kind button', 'kind', kind);
  on('#conn-shape-seg button', 'shape', kind === 'snap' ? 'cyl' : connUI.shape);
  const c = connSettings();
  on('#conn-style button', 'style', c.style);
  $('conn-detail').hidden = kind === 'none';
  document.querySelectorAll('#conn-shape-seg button').forEach((b) => { b.disabled = kind === 'snap' && b.dataset.shape !== 'cyl'; });
  document.querySelectorAll('#conn-style button').forEach((b) => {
    b.disabled = kind === 'snap' ? b.dataset.style !== 'prism' : kind === 'dowel' && b.dataset.style === 'frustum';
  });
  const inCut = !!$('conn-editor').closest('[data-slot="cut"], [data-slot="fit"]');
  const pick = inCut ? ' O app põe sozinho; para mexer em cada um antes de cortar, "Ver e editar os encaixes".' : '';
  $('conn-hint').textContent = CONN_HINTS[kind] + pick;
}

for (const [sel, key] of [['#conn-kind', 'kind'], ['#conn-shape-seg', 'shape'], ['#conn-style', 'style']]) {
  document.querySelectorAll(`${sel} button`).forEach((b) => b.addEventListener('click', () => {
    connUI[key] = b.dataset[key];
    saveConn();
    syncConnEditor();
    updateCutPreview();
  }));
}
for (const id of ['conn-diam', 'conn-depth', 'conn-tol']) $(id).addEventListener('change', () => { saveConn(); updateCutPreview(); });
/** Leva o quadro de conectores para o painel aberto (Corte, Ajustar ou Pinos). */
function mountConnEditor(panel) {
  const slot = panel?.querySelector('.conn-slot');
  if (slot && !slot.contains($('conn-editor'))) slot.appendChild($('conn-editor'));
  if (slot) syncConnEditor();
}
syncConnEditor();

// Ajuste pronto (justo/padrão/folgado) preenche a folga; mexer na folga volta para "personalizado"
$('conn-fit').addEventListener('change', () => { if ($('conn-fit').value) { $('conn-tol').value = $('conn-fit').value; saveConn(); } });
$('conn-tol').addEventListener('input', () => {
  const v = (+$('conn-tol').value).toFixed(2);
  $('conn-fit').value = [...$('conn-fit').options].some((o) => o.value && (+o.value).toFixed(2) === v) ? String(+v) : '';
});

$('btn-testpiece').addEventListener('click', () => busy('Criando peça de teste', async () => {
  const c = connSettings();
  const r = await run('testpiece', {
    shape: c.shape, diameter: c.diameter, length: c.length,
    from: Math.max(0, +$('tp-from').value || 0), to: Math.max(0, +$('tp-to').value || 0), step: Math.max(0.01, +$('tp-step').value || 0.05),
  });
  const name = `Teste de folga ${({ cyl: 'cilindro', dowel: 'cavilha', sq: 'quadrado', hex: 'hexágono', tri: 'triângulo', pyr: 'pirâmide' })[c.shape]} ${c.diameter} mm`;
  const parts = placeOnBed(r.parts.map((x) => ({ ...x, name: `${name}.${x.suffix}`, filament: 1 }))).map(makePart);
  state.selected.clear();
  parts.forEach((p) => state.selected.add(p.id));
  commit({ parts: [...state.parts, ...parts] });
  frameSelection();
  status(`Peça de teste criada: folgas ${r.tolerances.map((t) => t.toFixed(2)).join(', ')} mm.`);
}));

function connSettings() {
  const { kind } = connUI;
  // Cônico só preso (solto não imprime em pé); pressão é sempre cilíndrico e reto (a fenda e o ressalto são dele)
  const style = kind === 'snap' || (kind === 'dowel' && connUI.style === 'frustum') ? 'prism' : connUI.style;
  return {
    enabled: kind !== 'none',
    kind,
    mode: kind === 'plug' || kind === 'snap' ? 'fixed' : 'separate',
    shape: kind === 'snap' ? 'cyl' : connUI.shape,
    style,
    diameter: Math.max(1, +$('conn-diam').value || 5),
    length: Math.max(2, 2 * (+$('conn-depth').value || 6)),
    tolerance: Math.max(0, +$('conn-tol').value || 0),
    wall: Math.max(0.5, +$('conn-wall').value || 2),
    perArea: Math.max(0, +$('conn-area').value || 0),
    labels: $('conn-labels').checked,
  };
}

const toPart = (x, base, sites = []) => {
  const home = x.pin ? null : homeFor(base, x.positions);
  return makePart({
    ...x,
    name: `${base.name}.${x.suffix}`,
    filament: x.filament ?? base.filament,
    home,
    pins: home ? sitesNear([...(base.pins || []), ...sitesToHome(base, sites)], home) : null,
  });
};

/** Pinos novos (na posição atual de `base`) levados para o lugar de montagem, como `home`. */
function sitesToHome(base, sites) {
  if (!sites?.length) return [];
  if (!base.home) return sites;
  const m = rigidFit(base.positions, base.home);
  return m ? moveSites(sites, m) : [];
}

/** Aplica um movimento rígido (matriz 4×4) aos pinos: centro e eixo. */
function moveSites(sites, m) {
  return sites.map((s) => {
    const q = transformPoints(new Float32Array([...s.p, s.p[0] + s.n[0], s.p[1] + s.n[1], s.p[2] + s.n[2]]), m);
    return { ...s, p: [q[0], q[1], q[2]], n: [q[3] - q[0], q[4] - q[1], q[5] - q[2]] };
  });
}

/** Só os pinos que encostam na caixa da peça (posições `pos`). */
function sitesNear(sites, pos) {
  const b = bbox(pos);
  return sites.filter((s) => s.p.every((v, k) => v >= b.min[k] - s.half - s.r && v <= b.max[k] + s.half + s.r));
}

/** Quantos pinos de cortes anteriores da peça o plano atravessa (0 se a peça não sabe onde estão). */
function crossedPins(part, normal, offset) {
  if (!part?.pins?.length || !part.home) return 0;
  const m = rigidFit(part.home, part.positions);
  return m ? pinsCrossed(moveSites(part.pins, m), normal, offset) : 0;
}

/**
 * Posição de montagem de uma peça nova feita a partir de `base`: se a base já saiu do lugar de
 * montagem (foi deitada, organizada...), leva as posições novas para lá pelo mesmo movimento.
 */
function homeFor(base, positions) {
  if (!base.home) return positions;
  const m = rigidFit(base.positions, base.home);
  return m ? transformPoints(positions, m) : null;
}

$('btn-cut').addEventListener('click', async () => {
  const info = cutInfo();
  if (!info) return status('Selecione uma peça para cortar.', true);
  if (planEdit) {
    const keep = planEdit;
    if (!await confirmJoints() || planEdit !== keep) return;
  }
  busy('Cortando', async () => {
    const t0 = performance.now();
    const conn = connSettings();
    // Pinos da prévia (com as medidas de cada um) valem no lugar dos automáticos
    const summary = planEdit ? joints.summary() : null;
    if (planEdit) { conn.pins = joints.pins(); conn.enabled = conn.pins.length > 0; }
    const r = await run('cut', { part: geom(info.part), normal: info.normal, offset: info.offset, conn, joint: state.nextJoint });
    planEdit = null;
    joints.close();
    const crossed = crossedPins(info.part, info.normal, info.offset);
    const cutParts = r.parts.map((x) => toPart(x, info.part, r.pinSites));
    replaceParts([info.part], cutParts, { nextJoint: state.nextJoint + r.joints });
    animateSplit(info.part, cutParts, info.normal);
    const notes = [];
    const kindName = { plug: 'preso', dowel: 'solto', snap: 'de pressão' }[conn.kind] || '';
    if (conn.enabled) notes.push(r.pins ? `${pl(r.pins, 'conector', 'conectores')} ${summary ? `(${summary})` : kindName}` : 'nenhum conector coube nesta seção (parede fina ou curva): tente um tamanho menor ou outro ponto de corte');
    if (r.joints) notes.push(`junta nº ${state.nextJoint - 1} gravada nas duas faces`);
    if (r.labelMissed) notes.push('sem espaço para gravar o número');
    if (crossed) notes.push(`atenção: o corte atravessou ${pl(crossed, 'pino', 'pinos')} de um corte anterior`);
    status(`Corte feito em ${fmtSecs(t0)}: ${pl(r.parts.length, 'peça', 'peças')}` + (notes.length ? `; ${notes.join('; ')}.` : '.'), conn.enabled && !r.pins);
    updateCutPreview();
  });
});

// --- Corte por curva desenhada ----------------------------------------------------

// { partId, dir (direção do olhar), center, size, pts (3D no plano da tela), closed, drawing }
let curve = null;
let contour = null; // corte por contorno em andamento: { part, strokes: [[{ p, n }]], hot, away, ignore, step }
let regionPick = null; // região a separar (Dividir cor, região clicada): { part, region: Uint32Array, fil }
let curveDown = null; // posição na tela do último ponto posto ao arrastar

const curvePts = () => (curve && $(curve.purpose === 'sketch' ? 'sketch-smooth' : 'curve-smooth').checked && curve.pts.length > 2
  ? smoothPath(curve.pts, curve.closed, 3)
  : curve?.pts || []);

/** Barra de ações na vista para os modos de clicar: região a separar e curva sendo desenhada. */
function renderModeBar() {
  const bar = $('mode-bar');
  if (curve?.drawing) {
    bar.dataset.mode = 'curve';
    $('mode-text').textContent = `${pl(curve.pts.length, 'ponto', 'pontos')}`;
    $('mode-undo').textContent = 'Apagar ponto';
    $('mode-ok').textContent = 'Terminar';
    $('mode-ok').disabled = curve.pts.length < (curve.purpose === 'sketch' ? 3 : 2);
    $('mode-undo').hidden = false;
    $('mode-undo').disabled = !curve.pts.length;
    $('mode-cancel').textContent = 'Cancelar';
    bar.hidden = false;
  } else if (contour) {
    bar.dataset.mode = 'contour';
    const all = contourPoints();
    const needsPreview = $('contour-cap').value === 'flat' || $('contour-joint').value !== 'none';
    if (contour.preview) {
      $('mode-text').textContent = 'Prévia do corte';
      $('mode-ok').textContent = contour.preview.noJoint ? 'Cortar sem encaixe' : 'Cortar';
      $('mode-ok').disabled = !contour.preview.ready;
      $('mode-undo').textContent = 'Voltar ao traço';
      $('mode-undo').disabled = false;
    } else {
      $('mode-text').textContent = contour.strokes.length ? pl(contour.strokes.length, 'trecho', 'trechos') : 'Trace sobre a peça';
      $('mode-ok').textContent = needsPreview ? 'Fechar e ver prévia' : 'Fechar e cortar';
      $('mode-ok').disabled = !isClosedTrace(all.map((q) => q.p));
      $('mode-undo').textContent = 'Desfazer trecho';
      $('mode-undo').disabled = !contour.strokes.length;
    }
    $('mode-undo').hidden = false;
    $('mode-cancel').textContent = 'Cancelar';
    bar.hidden = false;
  } else if (planEdit) {
    bar.dataset.mode = 'plan';
    $('mode-text').textContent = 'Prévia do corte';
    $('mode-ok').textContent = joints.items.length ? 'Cortar' : 'Cortar sem encaixe';
    $('mode-ok').disabled = false;
    $('mode-undo').hidden = true;
    $('mode-cancel').textContent = 'Voltar ao plano';
    bar.hidden = false;
  } else if (colorEdit) {
    bar.dataset.mode = 'colorpins';
    $('mode-text').textContent = colorEdit.kind === 'fit' ? 'Prévia dos cortes' : 'Prévia da divisão';
    $('mode-ok').textContent = colorEdit.kind === 'fit' ? 'Cortar' : 'Dividir';
    $('mode-ok').disabled = false;
    $('mode-undo').hidden = true;
    $('mode-cancel').textContent = 'Voltar';
    bar.hidden = false;
  } else if ($('region-on').checked) {
    bar.dataset.mode = 'region';
    $('mode-text').textContent = regionPick ? 'Região escolhida' : 'Toque numa mancha de cor';
    $('mode-ok').textContent = 'Separar região';
    $('mode-ok').disabled = !regionPick;
    $('mode-undo').hidden = true;
    $('mode-cancel').textContent = 'Sair';
    bar.hidden = false;
  } else bar.hidden = true;
}
$('mode-ok').addEventListener('click', () => {
  const mode = $('mode-bar').dataset.mode;
  if (mode === 'curve') stopCurveDrawing(true);
  else if (mode === 'contour') finishContour();
  else if (mode === 'plan') $('btn-cut').click();
  else if (mode === 'colorpins') applyColorEdit();
  else confirmRegion();
});
$('mode-undo').addEventListener('click', () => {
  if (contour) { undoContourStroke(); return; }
  if (curve?.drawing) { curve.pts.pop(); showCurve(); }
});
$('mode-cancel').addEventListener('click', () => {
  if (colorEdit) { closeColorEdit(COLOR_BACK); return; }
  if (planEdit) { closePlanEdit('De volta ao plano: os encaixes editados foram descartados.'); return; }
  if ($('mode-bar').dataset.mode === 'curve') { stopCurveDrawing(false); status('Curva cancelada.'); return; }
  if (contour) { stopContour('Contorno cancelado: a peça não mudou.'); return; }
  $('region-on').checked = false;
  updatePaintMode();
  status('Escolha de região encerrada.');
});

function showCurve() {
  renderModeBar();
  $('btn-curve-cut').disabled = true;
  $('btn-sketch-make').disabled = true;
  if (!curve?.pts.length) { viewer.setCurve(null); return; }
  const pts = curvePts();
  if (curve.purpose === 'sketch') {
    // Esboço: sempre fechado, sem parede de corte
    viewer.setCurve({ points: pts, closed: !curve.drawing, showDots: curve.drawing });
    $('btn-sketch-make').disabled = curve.drawing || curve.pts.length < 3;
    return;
  }
  // Pontas prolongadas (só para mostrar): o worker prolonga até sair da peça
  const ends = [];
  if (!curve.closed && pts.length > 1) {
    const ext = (a, b) => {
      const d = a.map((v, k) => v - b[k]);
      const l = Math.hypot(...d) || 1;
      return [a, a.map((v, k) => v + (d[k] / l) * curve.size)];
    };
    ends.push(ext(pts[0], pts[1]), ext(pts.at(-1), pts.at(-2)));
  }
  viewer.setCurve({ points: pts, closed: curve.closed, ends, dir: curve.dir, depth: curve.size * 0.6, showDots: curve.drawing });
  $('btn-curve-cut').disabled = curve.drawing || curve.pts.length < 2;
}

function stopCurveDrawing(keep) {
  viewer.setDrawHandler(null);
  queueMicrotask(renderModeBar);
  $('btn-curve-draw').classList.remove('active');
  $('btn-sketch-draw').classList.remove('active');
  if (!curve) return;
  curve.drawing = false;
  if (!keep || curve.pts.length < (curve.purpose === 'sketch' ? 3 : 2)) { curve = null; showCurve(); return; }
  if (curve.purpose === 'sketch') {
    curve.closed = true;
    const g = Math.hypot(...curve.pts[0].map((v, k) => v - curve.pts.at(-1)[k]));
    if (curve.pts.length > 3 && g < curve.size * 0.03) curve.pts.pop();
    showCurve();
    status('Esboço pronto (fechado): escolha extrudar ou girar e clique em "Criar".');
    return;
  }
  // Termina perto do começo (3% do tamanho da peça): curva fechada
  const gap = Math.hypot(...curve.pts[0].map((v, k) => v - curve.pts.at(-1)[k]));
  curve.closed = curve.pts.length > 3 && gap < curve.size * 0.03;
  if (curve.closed) curve.pts.pop();
  showCurve();
  status(curve.closed
    ? 'Curva fechada: "Cortar pela curva" recorta o que está dentro dela.'
    : 'Curva pronta: confira a parede azul e clique em "Cortar pela curva".');
}

function addCurvePoint(e) {
  const p = viewer.rayPlane(e, curve.dir, curve.center);
  if (!p) return;
  const last = curve.pts.at(-1);
  if (last && Math.hypot(...p.map((v, k) => v - last[k])) < curve.size * 0.004) return;
  curve.pts.push(p);
  curveDown = [e.clientX, e.clientY];
  showCurve();
}

$('btn-curve-draw').addEventListener('click', () => startCurve('cut'));
$('btn-sketch-draw').addEventListener('click', () => {
  if (curve?.drawing || !$('sketch-face').checked) return startCurve('sketch');
  // Esboço numa face: primeiro clique escolhe a face; a câmera vira de frente para ela e o desenho fica no plano dela
  $('btn-sketch-draw').classList.add('active');
  viewer.onSurfaceClick((hit) => {
    viewer.onSurfaceClick(null);
    $('btn-sketch-draw').classList.remove('active');
    const part = state.parts.find((p) => p.id === hit.partId);
    if (!part || !hit.normal) return status('Não deu para ler a face: tente de novo.', true);
    state.selected.clear();
    state.selected.add(part.id);
    touch();
    const b = bbox(part.positions);
    const dist = Math.max(60, Math.max(...b.size) * 1.6);
    const cam = faceCamera(hit.point, hit.normal, dist);
    viewer.lookFrom(cam.position, cam.target);
    startCurve('sketch', { center: hit.point, normal: hit.normal });
  });
  status('Clique na face da peça onde quer desenhar o esboço.');
});

/** Começa a desenhar: `purpose` 'cut' (corte por curva) ou 'sketch' (esboço para extrudar/girar). */
function startCurve(purpose, face = null) {
  if (curve?.drawing) return stopCurveDrawing(true);
  const parts = selectedParts();
  if (purpose === 'cut' && !parts.length) return status('Selecione a peça que quer cortar.', true);
  if ($('paint-on').checked || $('region-on').checked) {
    $('paint-on').checked = false;
    $('region-on').checked = false;
    updatePaintMode();
  }
  if ($('stamp-on').checked || $('face-on').checked) {
    $('stamp-on').checked = false;
    $('face-on').checked = false;
    updateFaceMode();
  }
  let center, size;
  if (face) {
    // Plano da face clicada (a câmera já está de frente para ela)
    const b = bbox(parts[0].positions);
    center = face.center;
    size = Math.max(...b.size);
  } else if (parts.length) {
    const b = bbox(parts[0].positions);
    center = [0, 1, 2].map((k) => (b.min[k] + b.max[k]) / 2);
    size = Math.max(...b.size);
  } else {
    // Sem peça: o plano passa pelo ponto para onde a câmera olha
    center = viewer.controls.target.toArray();
    size = Math.max(20, viewer.camera.position.distanceTo(viewer.controls.target) * 0.5);
  }
  curve = {
    purpose,
    partId: parts[0]?.id ?? null,
    dir: face ? face.normal.map((v) => -v) : viewer.viewDir(),
    right: viewer.viewRight(),
    face: !!face,
    center,
    size,
    pts: [],
    closed: false,
    drawing: true,
  };
  $(purpose === 'sketch' ? 'btn-sketch-draw' : 'btn-curve-draw').classList.add('active');
  viewer.setDrawHandler((phase, e) => {
    if (!curve) return;
    if (phase === 'down') addCurvePoint(e);
    else if (phase === 'move') {
      // Arrastando: um ponto a cada 6 px
      if (curveDown && Math.hypot(e.clientX - curveDown[0], e.clientY - curveDown[1]) >= 6) addCurvePoint(e);
    } else if (phase === 'up') curveDown = null;
    else if (phase === 'end') stopCurveDrawing(true);
  });
  showCurve();
  status('Desenhando: clique para pôr pontos ou arraste. Duplo clique ou Enter termina; Backspace apaga o último ponto; Esc cancela.');
}

window.addEventListener('keydown', (e) => {
  if (!curve?.drawing || e.target.matches?.('input, select, textarea')) return;
  if (e.key === 'Enter') { e.preventDefault(); stopCurveDrawing(true); }
  else if (e.key === 'Escape') { e.preventDefault(); stopCurveDrawing(false); status('Curva cancelada.'); }
  else if (e.key === 'Backspace') { e.preventDefault(); curve.pts.pop(); showCurve(); }
}, true);

$('curve-smooth').addEventListener('input', showCurve);
$('sketch-smooth').addEventListener('input', showCurve);

$('btn-curve-cut').addEventListener('click', () => {
  const part = state.parts.find((p) => p.id === curve?.partId);
  if (!curve || curve.purpose !== 'cut' || curve.pts.length < 2) return status('Desenhe a curva primeiro.', true);
  if (!part) return status('A peça da curva não existe mais: desenhe de novo.', true);
  busy('Cortando pela curva', async () => {
    const r = await run('curvecut', { part: geom(part), points: curvePts(), normal: curve.dir, closed: curve.closed });
    const news = r.parts.map((x) => toPart(x, part));
    curve = null;
    showCurve();
    replaceParts([part], news);
    animateSplit(part, news);
    status(`Corte pela curva: 2 peças (${r.volumes.map((v) => (v / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })).join(' e ')} cm³).`);
  });
});

// --- Texto, formas e bordas ---------------------------------------------------------

let stampKind = 'text';

function stampTool() {
  return {
    kind: stampKind,
    text: $('stamp-text').value,
    size: +$('stamp-w').value || 10,
    width: +$('stamp-w').value || 10,
    depth: +$('stamp-d').value || 10,
    height: +$('stamp-h').value || 1,
  };
}

function updateStampForm() {
  $('stamp-text-row').hidden = stampKind !== 'text';
  $('stamp-d-row').style.visibility = stampKind === 'box' ? '' : 'hidden';
  $('stamp-h-row').style.visibility = stampKind === 'sphere' ? 'hidden' : '';
  $('stamp-w-label').textContent = { text: 'Letra (mm)', box: 'Largura', cyl: 'Diâmetro', cone: 'Diâmetro', sphere: 'Diâmetro' }[stampKind];
}

function updateStampMode() {
  const on = $('stamp-on').checked && $('stamp-panel').hasAttribute('data-open');
  if (on && ($('paint-on').checked || $('region-on').checked)) {
    $('paint-on').checked = false;
    $('region-on').checked = false;
    updatePaintMode();
  }
  viewer.onSurfaceClick(on ? applyStamp : null);
}

function applyStamp(hit) {
  const part = state.parts.find((p) => p.id === hit.partId);
  if (!part || !hit.normal) return;
  const tool = stampTool();
  const mode = $('stamp-mode').value;
  busy(tool.kind === 'text' ? 'Aplicando o texto' : 'Aplicando a forma', async () => {
    const r = await run('stamp', {
      part: { ...geom(part), filament: part.filament }, tool, mode,
      point: hit.point, normal: hit.normal, right: viewer.viewRight(),
    });
    const x = r.parts[0];
    if (mode === 'separate') {
      // Peça nova na cor seguinte à da peça clicada
      const fil = (part.filament % Math.max(state.filaments.length, 2)) + 1;
      const np = makePart({ ...x, name: `${part.name}.${x.suffix}`, filament: fil, home: homeFor(part, x.positions) });
      state.selected.clear();
      state.selected.add(np.id);
      commit({ parts: [...state.parts, np], filaments: ensureFilaments(fil) });
      status(`Peça separada criada (filamento ${fil}). Para um modelo só pintado, use "Juntar peças num modelo pintado".`);
      return;
    }
    const np = makePart({ ...part, ...x, name: part.name, filament: part.filament, home: homeFor(part, x.positions) });
    replaceParts([part], [np]);
    const what = tool.kind === 'text' ? `Texto "${tool.text.trim()}"` : 'Forma';
    status(`${what} aplicado${tool.kind === 'text' ? '' : 'a'}: volume ${r.volumeChange > 0 ? '+' : ''}${(r.volumeChange / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 2 })} cm³.`);
  });
}

document.querySelectorAll('#stamp-kind button').forEach((btn) => btn.addEventListener('click', () => {
  document.querySelectorAll('#stamp-kind button').forEach((x) => x.classList.toggle('active', x === btn));
  stampKind = btn.dataset.kind;
  updateStampForm();
}));
$('stamp-on').addEventListener('input', updateStampMode);
$('stamp-panel').querySelector('h2').addEventListener('click', updateStampMode);
updateStampForm();

$('btn-edges').addEventListener('click', () => {
  const parts = needSelection();
  if (!parts) return;
  const radius = Math.max(0.1, +$('edge-r').value || 1);
  const kind = $('edge-kind').value;
  const tris = parts.reduce((n, p) => n + p.indices.length / 3, 0);
  const secs = Math.round(tris * (kind === 'chamfer' ? 0.003 : 0.006));
  const label = (kind === 'chamfer' ? 'Chanfrando bordas' : 'Arredondando bordas') + (secs > 3 ? ` (pode levar uns ${secs} s)` : '');
  busy(label, async (onProgress) => {
    const news = [];
    let removed = 0;
    for (const p of parts) {
      const r = await run('roundEdges', { part: { ...geom(p), filament: p.filament }, radius, kind }, onProgress);
      removed += r.before - r.after;
      news.push(makePart({ ...p, ...r.parts[0], name: p.name, filament: p.filament, home: homeFor(p, r.parts[0].positions) }));
    }
    replaceParts(parts, news);
    status(`${kind === 'chamfer' ? 'Chanfro' : 'Arredondamento'} de ${radius.toLocaleString('pt-BR')} mm em ${pl(parts.length, 'peça', 'peças')}: ${(removed / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 2 })} cm³ a menos.`);
  });
});

// --- Montar e soldar ----------------------------------------------------------------


/** Peças de volta ao lugar de montagem. Devolve { parts (novas ou iguais), moved, missing }. */
function assembled(parts) {
  let moved = 0, missing = 0;
  const out = parts.map((p) => {
    if (!p.home) { if (!isLoosePin(p)) missing++; return p; }
    const m = rigidFit(p.positions, p.home);
    if (!m) { missing++; return p; }
    const at = movePart(p, 0, 0, 0);
    let still = true;
    for (let i = 0; i < p.home.length && still; i++) if (Math.abs(p.home[i] - p.positions[i]) > 1e-4) still = false;
    if (still) return p;
    moved++;
    return makePart({
      ...p,
      positions: p.home,
      paint: at.paint ? { tris: transformPoints(at.paint.tris, m), fil: at.paint.fil } : null,
    });
  });
  return { parts: out, moved, missing };
}

const assembleTargets = () => {
  const sel = selectedParts();
  return sel.length ? sel : state.parts.filter((p) => !p.hidden);
};

$('btn-assemble').addEventListener('click', () => {
  const parts = assembleTargets();
  if (!parts.length) return status('Nenhuma peça.', true);
  const r = assembled(parts);
  if (!r.moved) {
    return status(r.missing ? 'Estas peças não têm posição de montagem guardada (só peças cortadas ou divididas no app têm).' : 'As peças já estão montadas.', !!r.missing);
  }
  const map = new Map(parts.map((p, i) => [p.id, r.parts[i]]));
  state.selected.clear();
  r.parts.forEach((p) => state.selected.add(p.id));
  commit({ parts: state.parts.map((p) => map.get(p.id) || p) });
  frameSelection();
  status(`${pl(r.moved, 'peça montada', 'peças montadas')} de volta.` + (r.missing ? ` ${pl(r.missing, 'peça sem posição guardada ficou', 'peças sem posição guardada ficaram')} onde ${pv(r.missing, 'estava', 'estavam')}.` : ''));
});

// Encostar faces: 1º clique = face da peça parada; 2º = face da peça que se move
let faceFixed = null; // { partId, patch }

function updateFaceMode() {
  const on = $('face-on').checked && $('assemble-panel').hasAttribute('data-open');
  if (on) {
    if ($('stamp-on').checked) $('stamp-on').checked = false;
    if ($('paint-on').checked || $('region-on').checked) {
      $('paint-on').checked = false;
      $('region-on').checked = false;
      updatePaintMode();
    }
  }
  faceFixed = null;
  viewer.showEdges(null);
  viewer.onSurfaceClick(on ? onFaceClick : null);
  if (!on) updateStampMode();
}

function onFaceClick(hit) {
  const part = state.parts.find((p) => p.id === hit.partId);
  if (!part || hit.tri == null) return;
  const patch = planarPatch(part.positions, part.indices, hit.tri);
  if (!patch) return status('Não achei uma face plana aí.', true);
  if (!faceFixed || faceFixed.partId === part.id) {
    faceFixed = { partId: part.id, patch };
    viewer.showEdges(patch.edges);
    status(`Face de ${part.name} escolhida (${patch.area.toFixed(0)} mm²). Agora clique na face da peça que vai encostar nela.`);
    return;
  }
  const fixed = state.parts.find((p) => p.id === faceFixed.partId);
  if (!fixed) { faceFixed = null; return status('A peça parada mudou; clique de novo.', true); }
  const { matrix, mismatch } = faceMatch(faceFixed.patch, patch);
  const np = makePart({
    ...part,
    positions: transformPoints(part.positions, matrix),
    paint: part.paint ? { tris: transformPoints(part.paint.tris, matrix), fil: part.paint.fil } : null,
  });
  faceFixed = null;
  viewer.showEdges(null);
  state.selected.clear();
  state.selected.add(fixed.id);
  state.selected.add(np.id);
  commit({ parts: state.parts.map((p) => (p.id === part.id ? np : p)) });
  status(`${part.name} encostada em ${fixed.name}.` + (mismatch > 1 ? ` Os contornos diferem em média ${mismatch.toFixed(1)} mm: confira se eram as faces certas.` : ''));
}

$('face-on').addEventListener('input', updateFaceMode);
$('assemble-panel').querySelector('h2').addEventListener('click', updateFaceMode);
$('stamp-on').addEventListener('input', () => { if ($('stamp-on').checked && $('face-on').checked) { $('face-on').checked = false; updateFaceMode(); } });

$('btn-weld').addEventListener('click', () => {
  const sel = selectedParts();
  const all = (sel.length >= 2 ? sel : state.parts.filter((p) => !p.hidden)).filter((p) => !isLoosePin(p));
  if (all.length < 2) return status('Precisa de pelo menos 2 peças para soldar.', true);
  const r = assembled(all);
  // Monta antes (no estado, para o desfazer voltar tudo de uma vez junto com a solda)
  const base = all[0].name.replace(/(\.(A|B|cor \d+|região cor \d+|resto))+$/, '') || all[0].name;
  busy('Soldando as peças', async () => {
    const u = await run('union', { parts: r.parts.map((p) => ({ ...geom(p), filament: p.filament })) });
    const colors = u.paint ? new Set(u.paint.fil).size : 1;
    const welded = makePart({ ...u, name: base });
    replaceParts(all, [welded]);
    const pieces = u.pieces || 1;
    status(`${all.length} peças soldadas num modelo` + (colors > 1 ? ` com ${colors} cores (pintura)` : '')
      + (r.moved ? `, ${r.moved} ${pv(r.moved, 'montada', 'montadas')} antes` : '')
      + (pieces > 1 ? `. Atenção: o modelo ficou com ${pieces} partes soltas (peças que não se encostam).` : '.'), pieces > 1);
  });
});

// --- Esboço e reconstrução por voxels -----------------------------------------------

let sketchKind = 'extrude';
document.querySelectorAll('#sketch-kind button').forEach((btn) => btn.addEventListener('click', () => {
  document.querySelectorAll('#sketch-kind button').forEach((x) => x.classList.toggle('active', x === btn));
  sketchKind = btn.dataset.kind;
  document.querySelectorAll('[data-sk]').forEach((el) => { el.hidden = el.dataset.sk !== sketchKind; });
}));
document.querySelectorAll('[data-sk]').forEach((el) => { el.hidden = el.dataset.sk !== sketchKind; });

$('btn-sketch-make').addEventListener('click', () => {
  if (!curve || curve.purpose !== 'sketch' || curve.pts.length < 3) return status('Desenhe o esboço primeiro.', true);
  const mode = $('sk-mode').value;
  const part = mode === 'new' ? null : (state.parts.find((p) => p.id === curve.partId) || selectedParts()[0]);
  if (mode !== 'new' && !part) return status('Selecione a peça antes de desenhar o esboço (para somar ou tirar).', true);
  const sk = curve;
  busy(sketchKind === 'revolve' ? 'Girando o esboço' : 'Extrudando o esboço', async () => {
    const r = await run('sketch', {
      // Numa face, "tirar" extruda para dentro da peça (bolsão); o resto sai da face para fora
      points: curvePts(), normal: sk.face && mode === 'cut' ? sk.dir : sk.dir.map((v) => -v), right: sk.right, kind: sketchKind,
      height: +$('sk-height').value || 10, twist: +$('sk-twist').value || 0,
      scaleTop: Math.max(0, +$('sk-top').value) / 100, both: $('sk-both').checked,
      angle: +$('sk-angle').value || 360, mode, part: part ? { ...geom(part), filament: part.filament } : null,
    });
    curve = null;
    showCurve();
    const x = r.parts[0];
    const cm3 = (v) => (v / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 2 });
    if (!part) {
      const np = makePart({ ...x, name: `Esboço ${state.parts.filter((p) => p.name.startsWith('Esboço')).length + 1} (${x.suffix})`, filament: 1 });
      state.selected.clear();
      state.selected.add(np.id);
      commit({ parts: [...state.parts, np] });
      return status(`Peça criada pelo esboço: ${cm3(r.volume)} cm³.`);
    }
    replaceParts([part], [makePart({ ...part, ...x, name: part.name, filament: part.filament, home: homeFor(part, x.positions) })]);
    status(`Esboço ${mode === 'cut' ? 'tirado da' : 'somado à'} peça: ${r.volume > 0 ? '+' : ''}${cm3(r.volume)} cm³.`);
  });
});

$('btn-voxel').addEventListener('click', () => {
  const parts = needSelection();
  if (!parts) return;
  const voxel = Math.max(0.05, +$('vox-size').value || 1);
  const smooth = Math.max(0, Math.min(5, Math.round(+$('vox-smooth').value || 0)));
  busy('Reconstruindo por voxels', async (onProgress) => {
    const news = [];
    let tris = 0;
    for (const p of parts) {
      const r = await run('voxelize', { part: { ...geom(p), filament: p.filament }, voxel, smooth }, onProgress);
      tris += r.tris;
      news.push(makePart({ ...p, ...r.parts[0], name: p.name, filament: p.filament, home: homeFor(p, r.parts[0].positions) }));
    }
    replaceParts(parts, news);
    status(`Reconstruído com voxel de ${voxel.toLocaleString('pt-BR')} mm: ${tris.toLocaleString('pt-BR')} triângulos.`);
  });
});

$('btn-smooth-paint').addEventListener('click', () => {
  const parts = needSelection();
  if (!parts) return;
  const r = Math.max(0.1, +$('smooth-r').value || 1);
  busy('Suavizando a fronteira entre cores', async () => {
    const map = new Map();
    let changed = 0;
    for (const p of parts) {
      if (!p.paint) continue;
      // No worker: em pele grande leva alguns segundos e não pode travar a tela
      const res = await run('smoothPaint', { paint: p.paint, radius: r });
      if (!res.changed) continue;
      changed += res.changed;
      map.set(p.id, makePart({ ...p, paint: res.paint }));
    }
    if (!changed) return status('Nada para suavizar (peças sem pintura ou fronteiras já lisas nesse raio).');
    for (const [oldId, np] of map) if (state.selected.delete(oldId)) state.selected.add(np.id);
    commit({ parts: state.parts.map((p) => map.get(p.id) || p) });
    status(`Fronteira entre cores suavizada (raio ${r.toLocaleString('pt-BR')} mm): ${changed.toLocaleString('pt-BR')} triângulos mudaram de cor.`);
  });
});

// --- Ajustar à impressora ---------------------------------------------------------

const fitOptions = () => ({ bed: printer.bed.slice(), margin: printer.margin ?? 5, allowRotate: $('fit-rotate').checked, conn: connSettings() });

$('btn-fit').addEventListener('click', () => (colorEdit ? applyColorEdit() : fitSelected()));

/** Corta as peças selecionadas em blocos. `edit` = os pinos editados na prévia (ver colorEdit). */
function fitSelected(edit = null) {
  const parts = edit ? [edit.part] : needSelection();
  if (!parts) return;
  busy('Ajustando à impressora', async (onProgress) => {
    const news = [];
    let changed = 0, noPins = 0, noLabel = 0, pins = 0;
    let joint = state.nextJoint;
    for (const part of parts) {
      const r = await run('fit', { part: geom(part), ...fitOptions(), joint, ...edit?.sent }, onProgress);
      if (!r.parts.length) { news.push(part); continue; }
      changed++;
      noPins += r.cutsWithoutPins || 0;
      pins += r.pins || 0;
      noLabel += r.labelMissed || 0;
      joint += r.joints || 0;
      news.push(...r.parts.map((x) => toPart(x, part, r.pinSites)));
    }
    if (!changed) return status('As peças selecionadas já cabem na mesa.');
    const first = state.nextJoint;
    replaceParts(parts, news, { nextJoint: joint });
    status(`Pronto: ${pl(news.length, 'peça', 'peças')}. Use "Vista explodida" para conferir os cortes.`
      + (edit ? (pins ? ` ${pl(pins, 'pino', 'pinos')} entre os blocos (${edit.summary}), como na prévia.` : ' Sem pinos, como na prévia: os blocos vão colados.') : '')
      + (joint > first ? ` Juntas ${first} a ${joint - 1} gravadas nas faces.` : '')
      + (noLabel ? ` Em ${pl(noLabel, 'divisa', 'divisas')} não coube o número.` : '')
      + (noPins ? ` Atenção: em ${pl(noPins, 'divisa', 'divisas')} nenhum pino coube (parede fina ou curva).` : ''), noPins > 0);
  });
}

// --- Dividir por cor --------------------------------------------------------------

$('btn-colorsplit').addEventListener('click', () => (colorEdit ? applyColorEdit() : splitSelected()));

/** Divide as peças selecionadas. `edit` = os pinos editados na prévia (ver colorEdit). */
function splitSelected(edit = null) {
  const parts = edit ? [edit.part] : needSelection();
  if (!parts) return;
  const painted = parts.filter((p) => p.paint);
  if (!painted.length) return status('As peças selecionadas não têm pintura. Pinte no slicer e salve o projeto 3MF.', true);
  busy('Dividindo por cor', async (onProgress) => {
    let news = [];
    const made = new Set();
    let ignored = 0, pins = 0, notFlat = 0, pieces = 0, small = 0, tight = 0;
    for (const part of parts) {
      if (!part.paint) { news.push(part); continue; }
      const r = await run('colorsplit', { part: geom(part), ...colorSplitOptions(), ...edit?.sent }, onProgress);
      const ps = r.parts.map((x) => toPart(x, part));
      ps.forEach((p) => made.add(p.id));
      news.push(...ps);
      ignored += r.ignored.length;
      pieces += r.parts.filter((x) => !x.pin).length;
      small += r.small || 0;
      tight += r.tight || 0;
      pins += r.pins || 0;
      notFlat += r.notFlat || 0;
    }
    const lay = await layoutSplit(news.filter((p) => made.has(p.id)), parts);
    news = news.map((p) => lay.map.get(p.id) || p);
    replaceParts(parts, news);
    // Os pinos gerados entram na seleção, para o contador e a exportação das selecionadas mostrarem tudo
    for (const p of news) if (isLoosePin(p)) state.selected.add(p.id);
    touch();
    status(`Dividido em ${pl(pieces, 'peça', 'peças')}.`
      + (ignored ? ` ${pl(ignored, 'mancha de cor muito pequena foi absorvida', 'manchas de cor muito pequenas foram absorvidas')} pelo corpo.` : '')
      + pinNote(pins, notFlat, edit) + makeNote({ small, tight }) + lay.note);
    if (lay.map.size) viewer.frame(news);
  });
}

// --- Dividir cor e Ajustar à impressora: ver e editar os encaixes antes --------------
// O worker faz as peças sem pinos (op colorplan ou fitplan) e diz as divisas: onde duas peças se encostam. Cada divisa abre no mesmo
// editor do corte, uma por vez; as mudanças das outras ficam guardadas. O corte usa as peças já feitas.

// { kind: 'color' | 'region' | 'propose' | 'fit', part, pick (região), r (resposta do worker), k (divisa aberta), saved: [estado do
//   editor, por divisa], opts (opções, para refazer se mudarem) }
let colorEdit = null;
const COLOR_BACK = 'De volta: os encaixes editados foram descartados e nada foi cortado.';
/** Opções que mudam a prévia (o número gravado nas juntas não muda). */
const colorOptsKey = (kind) => JSON.stringify(kind === 'fit' ? { ...fitOptions(), conn: { ...connSettings(), labels: false } } : colorSplitOptions());

function openColorEdit(kind) {
  let part, extra = {}, pick = null;
  if (kind === 'propose') {
    if (!proposal) return;
    part = proposal.part;
    const paint = proposalPaint();
    if (!paint) return;
    extra = { part: { ...geom(part), paint }, method: 'producao', blocks: true };
  } else if (kind === 'fit') {
    const parts = needSelection();
    if (!parts) return;
    if (parts.length > 1) return status('Escolha uma peça só para ver os encaixes (as outras podem ser ajustadas depois).', true);
    part = parts[0];
  } else {
    if ($('color-method').value !== 'producao') return status('Os encaixes um a um valem no método "Peças para montar": troque o método ou divida direto.', true);
    if (regionPick || kind === 'region') {
      kind = 'region';
      pick = regionPick || colorEdit?.pick;
      part = pick.part;
      extra = { region: pick.region };
    } else {
      const parts = needSelection();
      if (!parts) return;
      if (parts.length > 1) return status('Escolha uma peça só para ver os encaixes (as outras podem ser divididas depois).', true);
      part = parts[0];
      if (!part.paint) return status('A peça selecionada não tem pintura. Pinte no slicer ou use "Propor partes".', true);
    }
    extra.part = geom(part);
  }
  const redo = colorEdit?.saved.some((q) => q?.edited) || joints.edited;
  closeColorEdit();
  if (contour) stopContour();
  const fit = kind === 'fit';
  busy(fit ? 'Preparando a prévia dos cortes' : 'Preparando a prévia da divisão', async (onProgress) => {
    const t0 = performance.now();
    const sent = fit ? { part: geom(part), ...fitOptions() } : { ...colorSplitOptions(), ...extra }, conn0 = sent.conn.enabled;
    const r = await run(fit ? 'fitplan' : 'colorplan', sent, onProgress);
    if (!state.parts.includes(part)) return;
    if (fit && !r.pieces.length) return status('A peça selecionada já cabe na mesa: não há o que cortar.');
    if (fit && !r.joints.length) return status('Os blocos não se encostam: não há onde pôr pino. Use o botão de ajustar.', true);
    if (!r.joints.length) return status('Nesta divisão nenhuma divisa leva pino (só embutidos ou divisas pequenas demais): use o botão de dividir.', true);
    // A peça da prévia fica sendo a única selecionada (é dela que se trata)
    if (state.selected.size !== 1 || !state.selected.has(part.id)) { state.selected.clear(); state.selected.add(part.id); touch(); }
    if (kind === 'region') clearRegion();
    $('region-on').checked = false;
    if ($('prop-pick').checked) $('prop-pick').click();
    updatePaintMode();
    colorEdit = { kind, part, pick, r, k: 0, saved: r.joints.map(() => null), opts: colorOptsKey(kind) };
    updateGizmo();
    await showColorJoint(0);
    const n = r.joints.reduce((s, j) => s + j.specs.length, 0);
    const bare = conn0 ? r.joints.flatMap((j, i) => (j.specs.length ? [] : [i + 1])) : [];
    const miss = bare.length ? ` ${pl(bare.length, 'divisa ficou', 'divisas ficaram')} sem pino automático (${bare.join(', ')}): tente "+ Pôr pino" nela${bare.length > 1 ? 's' : ''}.` : '';
    status(`${redo ? 'As opções mudaram: os pinos voltaram ao automático. ' : ''}Prévia em ${fmtSecs(t0)}: ${pl(r.joints.length, 'divisa', 'divisas')} com ${n ? pl(n, 'pino', 'pinos') : 'nenhum pino'}. Escolha a divisa no painel, arraste o pino ou mude só o escolhido.${miss} "${fit ? 'Cortar' : 'Dividir'}" confirma.`);
  }, { cancel: true });
}

const pieceName = (i) => {
  const { r, kind } = colorEdit;
  if (kind === 'fit') return `bloco ${i + 1}`;
  const f = i < 0 ? r.baseFil : r.pieces[i].fil;
  if (kind === 'propose') return `parte ${f}`;
  if (i < 0) return kind === 'region' ? 'resto' : `corpo (cor ${f})`;
  return kind === 'region' ? 'região' : `cor ${f}`;
};
const inPiece = (i) => { const n = pieceName(i); return `${/^(resto|corpo|bloco)/.test(n) ? 'no' : 'na'} ${n}`; };
const pieceColor = (i) => {
  const { r, kind, part } = colorEdit;
  if (kind === 'fit') return partColor(part);
  const f = i < 0 ? r.baseFil : r.pieces[i].fil;
  return kind === 'propose' ? propColor(f - 1) : state.filaments[f - 1]?.color || partColor(part);
};
const pieceMesh = (i) => (i < 0 ? colorEdit.r.body : colorEdit.r.pieces[i]);
/** Pinos de uma divisa agora: os da tela, os guardados ou os automáticos. */
const jointSpecs = (k) => (k === colorEdit.k && joints.editing ? joints.pins() : colorEdit.saved[k]?.items.map((q) => q.spec) || colorEdit.r.joints[k].specs);
/** Pinos das outras divisas (com o sistema de cada um): um furo não pode bater no outro por dentro da peça. */
const foreignPins = (k) => colorEdit.r.joints.flatMap((j, i) => (i === k ? [] : jointSpecs(i).map((q) => ({ ...q, fr: j.fr, joint: i + 1 }))));

/** De que lado fica o outro bloco, no Ajustar: ajuda a achar a divisa na tela. */
const jointSide = (j) => ['lado a lado', 'frente e trás', 'em cima e embaixo'][j.axis];

/** Abre a divisa `k` no editor, guardando a que estava aberta. */
async function showColorJoint(k) {
  const E = colorEdit;
  if (joints.active) { await joints.settle(); if (colorEdit !== E) return; E.saved[E.k] = joints.close() || E.saved[E.k]; }
  E.k = k;
  const j = E.r.joints[k], foreign = foreignPins(k);
  const resume = E.saved[k];
  const checked = resume ? null : await run('jointCheck', { joint: k, pins: j.specs, foreign });
  if (colorEdit !== E || E.k !== k) return;
  const conn = connSettings();
  $(E.kind === 'fit' ? 'btn-fit' : 'btn-colorsplit').before($('color-joints')); // o quadro vai para o painel da ferramenta
  $('color-joints').hidden = false; // antes de abrir: o editor rola a lista lateral até ele
  joints.open({
    partId: E.part.id, joint: k, frame: j.fr, foreign, resume,
    edit: { pins: checked?.pins || [], face: j.face, up: pieceMesh(j.up), down: pieceMesh(j.down), normal: j.normal },
    names: { up: inPiece(j.up), down: inPiece(j.down) }, color: pieceColor(j.up), colorDown: pieceColor(j.down),
    slot: document.querySelector('.joint-slot[data-slot="colors"]'),
    base: { ...conn, kind: conn.enabled ? conn.kind : 'dowel', size: conn.diameter, tol: conn.tolerance, up: conn.length / 2, down: conn.length / 2 },
  });
  renderColorJoints();
  renderModeBar();
}

function renderColorJoints() {
  const E = colorEdit;
  $('color-joints').hidden = !E;
  $('btn-color-pins').hidden = E?.kind === 'propose'; // o do Propor partes faz esse papel
  $('btn-color-pins').textContent = E ? 'Voltar sem dividir' : 'Ver e editar os encaixes';
  $('prop-pins').textContent = E?.kind === 'propose' ? 'Voltar sem cortar' : 'Ver e editar os encaixes';
  $('btn-colorsplit').textContent = E ? 'Dividir com estes encaixes' : 'Dividir peças selecionadas';
  $('btn-fit-pins').textContent = E?.kind === 'fit' ? 'Voltar sem cortar' : 'Ver e editar os encaixes';
  $('btn-fit').textContent = E?.kind === 'fit' ? 'Cortar com estes encaixes' : 'Ajustar peças selecionadas';
  if (!E) return;
  const pick = $('cj-pick');
  pick.textContent = '';
  E.r.joints.forEach((j, i) => {
    const o = document.createElement('option'), n = jointSpecs(i).length;
    o.value = i;
    const count = n ? pl(n, 'pino', 'pinos') : 'sem pino';
    o.textContent = E.kind === 'fit' // curto: a lista é estreita
      ? `${i + 1}/${E.r.joints.length}: blocos ${j.up + 1} e ${j.down + 1}, ${count}, ${jointSide(j)}`
      : `${i + 1} de ${E.r.joints.length}: ${pieceName(j.up)} com ${pieceName(j.down)} (${count})`;
    pick.append(o);
  });
  pick.value = E.k;
  $('cj-prev').disabled = $('cj-next').disabled = E.r.joints.length < 2;
}

function closeColorEdit(msg) {
  if (!colorEdit) return;
  colorEdit = null;
  joints.close();
  renderColorJoints();
  updateGizmo();
  renderModeBar();
  if (msg) status(msg);
}

/** Confere todas as divisas mexidas (e os pinos entre elas) e divide com os pinos da prévia. */
async function applyColorEdit() {
  const E = colorEdit;
  if (!E) return;
  await joints.settle();
  if (colorEdit !== E) return;
  const pins = E.r.joints.map((_, i) => jointSpecs(i));
  const bad = await busy('Conferindo os encaixes', async () => {
    const list = [];
    if (!joints.edited && !E.saved.some((q) => q?.edited)) return list; // só os automáticos, já conferidos
    for (let k = 0; k < pins.length; k++) {
      // No Ajustar podem ser dezenas de divisas: só as mexidas (cada uma já confere contra os pinos das outras)
      if (E.kind === 'fit' && !(k === E.k ? joints.edited : E.saved[k]?.edited)) continue;
      const j = E.r.joints[k], foreign = foreignPins(k), names = { up: inPiece(j.up), down: inPiece(j.down) };
      const { pins: got } = await run('jointCheck', { joint: k, pins: pins[k], foreign, full: false });
      got.forEach((q, i) => { if (pinLevel(q.issues) === 'bad') list.push(`Divisa ${k + 1}, pino ${i + 1}: ${pinIssueText(q.issues, names, null, foreign, pins[k].length)}`); });
    }
    return list;
  });
  if (!bad || colorEdit !== E || !await confirmProblems(bad) || colorEdit !== E) return;
  const count = {};
  for (const q of pins.flat()) count[q.kind] = (count[q.kind] || 0) + 1;
  const names = { dowel: ['solto', 'soltos'], plug: ['preso', 'presos'], snap: ['de pressão', 'de pressão'] };
  const edit = { part: E.part, pick: E.pick, sent: { plan: E.r.plan, pins }, summary: Object.entries(count).map(([k, c]) => `${c} ${names[k][c > 1 ? 1 : 0]}`).join(' + ') };
  closeColorEdit();
  if (E.kind === 'fit') fitSelected(edit);
  else if (E.kind === 'propose') applyProposal(edit);
  else if (E.kind === 'region') {
    $('region-on').checked = true; // segue escolhendo regiões, como sem a prévia
    updatePaintMode();
    confirmRegion(edit);
  }
  else splitSelected(edit);
}

$('btn-color-pins').addEventListener('click', () => (colorEdit ? closeColorEdit(COLOR_BACK) : openColorEdit('color')));
$('btn-fit-pins').addEventListener('click', () => (colorEdit ? closeColorEdit(COLOR_BACK) : openColorEdit('fit')));
$('prop-pins').addEventListener('click', () => (colorEdit?.kind === 'propose' ? closeColorEdit(COLOR_BACK) : openColorEdit('propose')));
const stepJoint = (d) => { const n = colorEdit?.r.joints.length; if (n) showColorJoint((colorEdit.k + d + n) % n).catch((e) => status(e.message, true)); };
$('cj-prev').addEventListener('click', () => stepJoint(-1));
$('cj-next').addEventListener('click', () => stepJoint(1));
$('cj-pick').addEventListener('change', () => { if (colorEdit) showColorJoint(+$('cj-pick').value).catch((e) => status(e.message, true)); });
// Mudar uma opção da divisão refaz a prévia (as divisas podem ser outras)
for (const id of ['color-method', 'color-depth', 'color-gap', 'color-min', 'color-pins']) $(id).addEventListener('change', () => {
  if (!colorEdit || colorEdit.kind === 'fit' || colorOptsKey() === colorEdit.opts) return;
  if (colorEdit.kind !== 'propose' && $('color-method').value !== 'producao') closeColorEdit('O método casca fina não tem prévia dos encaixes: a prévia foi fechada.');
  else openColorEdit(colorEdit.kind);
});
// No Ajustar: o quadro de conectores, girar na mesa e a impressora (ouvidos aqui, depois de cada um guardar o valor)
const refreshFitEdit = () => { if (colorEdit?.kind === 'fit' && colorOptsKey('fit') !== colorEdit.opts) openColorEdit('fit'); };
for (const id of ['conn-editor', 'fit-rotate', 'printer-select', 'bed-x', 'bed-y', 'bed-z', 'bed-margin']) $(id).addEventListener('change', refreshFitEdit);
$('conn-editor').addEventListener('click', refreshFitEdit);

// --- Propor partes (modelo de uma cor) --------------------------------------------
// O worker acha os sulcos e divide a peça em "bacias"; aqui cada parte é uma lista de bacias.
// Nada é cortado até "Cortar nas partes", que usa o motor do Dividir cor (todas as partes como bloco inteiro).

const PROP_COLORS = ['#e6194b', '#3cb44b', '#4363d8', '#f58231', '#911eb4', '#42d4f4', '#f032e6', '#bfef45',
  '#469990', '#9a6324', '#800000', '#808000', '#000075', '#fabed4', '#ffd8b1', '#aaffc3', '#dcbeff', '#a9a9a9'];
let proposal = null; // { part, faceBasin, area, totalArea, parts: [{ nodes, locked }], chosen: Set, costs, ms }

function clearProposal(msg) {
  if (!proposal) return;
  closeColorEdit();
  viewer.setFaceColors(proposal.part.id, null);
  proposal = null;
  $('prop-pick').checked = false;
  viewer.onSurfaceClick(null);
  $('propose-tools').hidden = true;
  $('btn-propose').hidden = false;
  if (msg) status(msg);
}

const propColor = (i) => PROP_COLORS[i % PROP_COLORS.length];
const propArea = (nodes) => nodes.reduce((s, b) => s + proposal.area[b], 0);

/** Parte de cada bacia (índice em proposal.parts). */
function basinOwner() {
  const own = new Int32Array(proposal.area.length);
  proposal.parts.forEach((p, i) => p.nodes.forEach((b) => { own[b] = i; }));
  return own;
}

function renderProposal() {
  if (colorEdit) closeColorEdit(); // as partes mudaram: as divisas também
  const pr = proposal;
  const own = basinOwner();
  const table = pr.parts.map((_, i) => {
    const v = parseInt(propColor(i).slice(1), 16);
    let c = [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
    // Com partes escolhidas, as outras ficam apagadas (cinza), para ver bem o que vai ser juntado/subdividido
    if (pr.chosen.size && !pr.chosen.has(i)) c = c.map((x) => x * 0.25 + 0.45);
    return c;
  });
  const fb = pr.faceBasin;
  const colors = new Float32Array(fb.length * 3);
  for (let f = 0; f < fb.length; f++) colors.set(table[own[fb[f]]], f * 3);
  viewer.setFaceColors(pr.part.id, colors);
  $('prop-count').textContent = pr.parts.length;
  const list = $('prop-list');
  list.innerHTML = '';
  pr.parts.forEach((p, i) => {
    const li = document.createElement('li');
    li.classList.toggle('selected', pr.chosen.has(i));
    const sw = document.createElement('span');
    sw.className = 'swatch';
    sw.style.background = propColor(i);
    const name = document.createElement('span');
    name.textContent = `Parte ${i + 1}${p.locked ? ' 🔒' : ''}`;
    const pct = document.createElement('span');
    pct.className = 'pct';
    pct.textContent = `${Math.max(0.1, (propArea(p.nodes) / pr.totalArea) * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}% da pele`;
    li.append(sw, name, pct);
    li.title = 'Clique para escolher (juntar, subdividir ou travar)';
    li.addEventListener('click', () => toggleChosen(i));
    list.appendChild(li);
  });
  const n = pr.chosen.size;
  $('prop-join').disabled = n < 2;
  $('prop-split').disabled = n !== 1;
  $('prop-lock').disabled = !n;
  const allLocked = n && [...pr.chosen].every((i) => pr.parts[i].locked);
  $('prop-lock').textContent = allLocked ? 'Destravar' : 'Travar';
  $('prop-minus').disabled = pr.parts.length < 2;
  const sec = (ms) => (ms / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 });
  const groove = pr.costs?.length ? ` Cortes no sulco: ${pr.costs.map((c) => `${Math.round((1 - c) * 100)}%`).join(', ')}.` : '';
  $('prop-info').textContent = `Análise dos sulcos: ${sec(pr.ms.analysis)} s; último cálculo: ${sec(pr.ms.total)} s.${groove}`
    + (pr.parts.length < 2 ? ' Não achei sulco que separe partes: use + para forçar um corte.' : '')
    + ' Partes juntadas ou subdivididas ficam travadas (🔒).';
}

function toggleChosen(i) {
  if (proposal.chosen.has(i)) proposal.chosen.delete(i); else proposal.chosen.add(i);
  renderProposal();
}

/** Pede ao worker uma proposta (k = 0: automática) mantendo as partes travadas. */
function recompute(k, text) {
  const pr = proposal;
  const before = pr.parts.length;
  return busy(text, async (onProgress) => {
    const locked = pr.parts.filter((p) => p.locked).map((p) => p.nodes);
    const r = await run('segment', { part: geom(pr.part), k, locked }, onProgress);
    if (proposal !== pr) return;
    pr.parts = r.parts.map((nodes, i) => ({ nodes, locked: r.locked[i] }));
    pr.costs = r.costs;
    pr.ms = { analysis: r.ms.analysis || pr.ms.analysis, total: r.ms.total };
    pr.chosen.clear();
    renderProposal();
    if (k && pr.parts.length === before) status(k > before ? 'Não há mais onde cortar (as partes que sobraram estão travadas ou pequenas demais).' : 'Não dá para tirar mais partes: as que sobraram estão travadas ou não se tocam. Use “Juntar escolhidas” ou destrave alguma.', true);
    else status(`Proposta com ${pl(pr.parts.length, 'parte', 'partes')}.`);
  });
}

$('btn-propose').addEventListener('click', () => {
  const parts = needSelection();
  if (!parts) return;
  if (parts.length > 1) return status('Escolha uma peça só para propor partes.', true);
  const part = parts[0];
  if (part.paint && new Set(part.paint.fil).size > 1) return status('Esta peça já tem cores: use “Dividir peças selecionadas”. Propor partes é para modelo de uma cor só.', true);
  busy('Propondo partes', async (onProgress) => {
    const r = await run('segment', { part: geom(part), k: 0 }, onProgress);
    clearProposal();
    proposal = {
      part, faceBasin: r.faceBasin, area: r.area, totalArea: r.totalArea, costs: r.costs, ms: r.ms, chosen: new Set(),
      parts: r.parts.map((nodes, i) => ({ nodes, locked: r.locked[i] })),
    };
    $('propose-tools').hidden = false;
    $('btn-propose').hidden = true;
    renderProposal();
    status(`Proposta com ${pl(proposal.parts.length, 'parte', 'partes')} (análise em ${(r.ms.total / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} s). Confira as cores; nada foi cortado.`);
  });
});

$('prop-minus').addEventListener('click', () => proposal && recompute(Math.max(1, proposal.parts.length - 1), 'Recalculando'));
$('prop-plus').addEventListener('click', () => proposal && recompute(proposal.parts.length + 1, 'Recalculando'));

$('prop-join').addEventListener('click', () => {
  const pr = proposal;
  if (!pr || pr.chosen.size < 2) return;
  const idx = [...pr.chosen].sort((a, b) => a - b);
  const merged = { nodes: idx.flatMap((i) => pr.parts[i].nodes), locked: true };
  pr.parts = pr.parts.filter((_, i) => !pr.chosen.has(i));
  pr.parts.splice(idx[0], 0, merged);
  pr.costs = null;
  pr.chosen.clear();
  renderProposal();
  status(`${idx.length} partes juntadas (travada). Agora são ${pl(pr.parts.length, 'parte', 'partes')}.`);
});

$('prop-split').addEventListener('click', () => {
  const pr = proposal;
  if (!pr || pr.chosen.size !== 1) return;
  const i = [...pr.chosen][0];
  busy('Subdividindo', async (onProgress) => {
    const r = await run('segment', { part: geom(pr.part), split: pr.parts[i].nodes }, onProgress);
    if (proposal !== pr) return;
    if (!r.split) return status('Esta parte não tem onde ser dividida (pequena demais).', true);
    pr.parts.splice(i, 1, { nodes: r.split[0], locked: true }, { nodes: r.split[1], locked: true });
    pr.costs = null;
    pr.chosen.clear();
    renderProposal();
    status(`Parte ${i + 1} subdividida em duas (travadas); ${Math.round((1 - r.cost) * 100)}% do corte está no sulco.`);
  });
});

$('prop-lock').addEventListener('click', () => {
  const pr = proposal;
  if (!pr || !pr.chosen.size) return;
  const lock = ![...pr.chosen].every((i) => pr.parts[i].locked);
  for (const i of pr.chosen) pr.parts[i].locked = lock;
  const n = pr.chosen.size;
  pr.chosen.clear();
  renderProposal();
  status(lock ? `${pl(n, 'parte travada', 'partes travadas')}: não mudam com − ou +.` : `${pl(n, 'parte destravada', 'partes destravadas')}.`);
});

$('prop-pick').addEventListener('change', () => {
  $('prop-pick').blur();
  if (!proposal) { $('prop-pick').checked = false; return; }
  viewer.onSurfaceClick($('prop-pick').checked ? (hit) => {
    if (!proposal || hit.partId !== proposal.part.id || hit.tri == null) return;
    toggleChosen(basinOwner()[proposal.faceBasin[hit.tri]]);
  } : null);
});

$('prop-cancel').addEventListener('click', () => clearProposal('Proposta descartada: nada foi cortado.'));

/** A proposta como pintura provisória: cada parte com um "filamento" 1..N. null (com aviso) se não dá para cortar. */
function proposalPaint() {
  const pr = proposal;
  if (pr.parts.length < 2) { status('A proposta tem uma parte só: use + ou Subdividir antes de cortar.', true); return null; }
  if (pr.parts.length > 250) { status('Partes demais (máximo 250).', true); return null; }
  const own = basinOwner();
  const paint = paintFromMesh(pr.part.positions, pr.part.indices, 1);
  for (let f = 0; f < paint.fil.length; f++) paint.fil[f] = own[pr.faceBasin[f]] + 1;
  return paint;
}

$('prop-apply').addEventListener('click', () => (colorEdit ? applyColorEdit() : applyProposal()));

function applyProposal(edit = null) {
  if (!proposal) return;
  const { part } = proposal;
  // Depois do corte todas as partes voltam ao filamento da peça
  const paint = proposalPaint();
  if (!paint) return;
  busy('Cortando nas partes', async (onProgress) => {
    const t0 = Date.now();
    const r = await run('colorsplit', { part: { ...geom(part), paint }, ...colorSplitOptions(), method: 'producao', blocks: true, ...edit?.sent }, onProgress);
    const made = r.parts.map((x) => toPart({ ...x, filament: part.filament }, part));
    clearProposal();
    const lay = await layoutSplit(made, [part]);
    const news = made.map((p) => lay.map.get(p.id) || p);
    replaceParts([part], news);
    for (const p of news) if (isLoosePin(p)) state.selected.add(p.id);
    touch();
    const pieces = r.parts.filter((x) => !x.pin).length;
    status(`Cortado em ${pl(pieces, 'peça', 'peças')} em ${((Date.now() - t0) / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} s.`
      + pinNote(r.pins || 0, r.notFlat || 0, edit) + makeNote({ small: r.small || 0, tight: r.tight || 0 }) + lay.note
      + ' Ctrl+Z desfaz.');
    if (lay.map.size) viewer.frame(news);
  });
}

// --- Pintar -----------------------------------------------------------------------

let paintTool = 'brush';
let paintFil = 2;
let stroke = null; // pincelada em andamento: { part, editor, last, changed, split }

const brushRadius = () => Math.max(0.1, +$('paint-size').value || 4) / 2;
const paintColorFor = (part) => ($('paint-erase').checked ? part.filament : paintFil);
const newEditor = (part) => new PaintEditor(part.paint || paintFromMesh(part.positions, part.indices, part.filament));
// O editor da última pincelada continua valendo para a peça que ela gerou (evita copiar tudo de novo)
let live = null; // { partId, editor }
const editorFor = (part) => (live?.partId === part.id ? live.editor : newEditor(part));

function renderPaintColors() {
  const box = $('paint-colors');
  if (paintFil > state.filaments.length) paintFil = state.filaments.length;
  box.innerHTML = '';
  state.filaments.forEach((f, i) => {
    const b = document.createElement('button');
    b.style.background = f.color;
    b.title = `Filamento ${i + 1}`;
    b.textContent = i + 1;
    b.style.color = contrast(f.color);
    b.classList.toggle('active', paintFil === i + 1);
    b.addEventListener('click', () => { paintFil = i + 1; $('paint-erase').checked = false; renderPaintColors(); });
    box.appendChild(b);
  });
}

/** Preto ou branco, o que for mais legível sobre a cor. */
function contrast(hex) {
  const v = parseInt(hex.slice(1), 16);
  const l = 0.299 * ((v >> 16) & 255) + 0.587 * ((v >> 8) & 255) + 0.114 * (v & 255);
  return l > 140 ? '#111' : '#fff';
}

const PAINT_HINTS = {
  brush: 'Arraste sobre a peça para pintar; arraste fora dela para girar a vista. Atalhos: [ e ] mudam o tamanho. Cada pincelada pode ser desfeita (Ctrl+Z).',
  fill: 'Clique numa face: a cor se espalha pelas faces vizinhas até encontrar uma quina mais fechada que o ângulo.',
  height: 'Clique na peça para pegar o Z inicial (Shift+clique: Z final), ou digite. "Pintar" aplica nas peças selecionadas.',
};

function updatePaintMode() {
  const on = $('paint-on').checked;
  // O mouse sobre a peça serve a um modo por vez: pintar ou escolher região para dividir
  if ((on || $('region-on').checked) && contour) stopContour();
  const handler = on ? onPaint : $('region-on').checked ? onRegion : contour ? onContour : null;
  viewer.setPaintMode(handler, on && paintTool === 'brush' ? brushRadius() : 0);
  if (!$('region-on').checked) clearRegion();
  document.querySelectorAll('#paint-panel [data-for]').forEach((el) => { el.hidden = el.dataset.for !== paintTool; });
  document.querySelectorAll('#paint-tool button').forEach((b) => b.classList.toggle('active', b.dataset.tool === paintTool));
  $('paint-hint').textContent = PAINT_HINTS[paintTool];
  renderModeBar();
}

document.querySelectorAll('#paint-tool button').forEach((b) => b.addEventListener('click', () => {
  paintTool = b.dataset.tool;
  updatePaintMode();
}));
$('paint-on').addEventListener('change', () => {
  if ($('paint-on').checked) $('region-on').checked = false;
  $('paint-on').blur();
  updatePaintMode();
});
$('region-on').addEventListener('change', () => {
  if ($('region-on').checked) $('paint-on').checked = false;
  $('region-on').blur(); // senão o Espaço marcaria/desmarcaria a caixa em vez de confirmar
  updatePaintMode();
  if ($('region-on').checked) status('Toque numa mancha de cor da peça; depois, "Separar região" (ou Espaço) confirma.');
});
$('paint-size').addEventListener('input', () => viewer.setBrushRadius(brushRadius()));
// Fechar o painel desliga o pincel (para não pintar sem querer)
$('paint-panel').querySelector('h2').addEventListener('click', () => {
  if (!$('paint-panel').hasAttribute('data-open') && $('paint-on').checked) { $('paint-on').checked = false; updatePaintMode(); }
});

function onPaint(phase, hit, e) {
  if (phase === 'end') { finishStroke(); return; }
  if (phase === 'start') {
    const part = state.parts.find((p) => p.id === hit.partId);
    if (!part) return;
    if (paintTool === 'height') {
      $(e.shiftKey ? 'paint-z2' : 'paint-z1').value = hit.point[2].toFixed(1);
      return;
    }
    stroke = { part, editor: editorFor(part), last: null, changed: 0, split: false };
    if (paintTool === 'fill') {
      const seed = stroke.editor.nearest(hit.point);
      stroke.changed += stroke.editor.fillByAngle(seed, +$('paint-angle').value || 0, paintColorFor(part));
      if (stroke.changed) showStroke();
      return;
    }
  }
  if (!stroke || paintTool !== 'brush' || hit.partId !== stroke.part.id) return;
  brushTo(hit.point);
}

/** Pinta do último ponto até `p`, com amostras a cada meio raio (o traço não fica falhado). */
function brushTo(p) {
  const r = brushRadius();
  const fil = paintColorFor(stroke.part);
  const from = stroke.last || p;
  const dist = Math.hypot(p[0] - from[0], p[1] - from[1], p[2] - from[2]);
  const steps = Math.max(1, Math.ceil(dist / (r / 2)));
  let split = false;
  for (let s = stroke.last ? 1 : 0; s <= steps; s++) {
    const k = s / steps;
    const q = [from[0] + (p[0] - from[0]) * k, from[1] + (p[1] - from[1]) * k, from[2] + (p[2] - from[2]) * k];
    const res = stroke.editor.brush(q, r, fil);
    stroke.changed += res.changed;
    split ||= res.split;
  }
  stroke.last = p;
  stroke.split ||= split;
  if (split || stroke.changed) showStroke();
}

function showStroke(s = stroke, full = false) {
  viewer.updatePaint(s.part.id, s.editor, state.filaments, full);
}

function finishStroke() {
  const s = stroke;
  stroke = null;
  if (!s || (!s.changed && !s.split)) return;
  // Reagrupa o miolo do traço (menos triângulos) e redesenha a pele já reagrupada
  if (s.editor.coarsen()) showStroke(s, true);
  const np = makePart({ ...s.part, paint: s.editor.toPaint() });
  viewer.adoptEntry(s.part.id, np.id);
  live = { partId: np.id, editor: s.editor };
  if (state.selected.delete(s.part.id)) state.selected.add(np.id);
  commit({ parts: state.parts.map((p) => (p === s.part ? np : p)) });
  status(s.changed ? `Pintado: ${pl(s.changed, 'triângulo da pele mudou', 'triângulos da pele mudaram')} de cor (pele com ${s.editor.n.toLocaleString('pt-BR')}).` : 'Nada mudou de cor.');
}

$('btn-paint-height').addEventListener('click', () => {
  const parts = needSelection();
  if (!parts) return;
  const z1 = +$('paint-z1').value, z2 = +$('paint-z2').value;
  let changed = 0;
  const map = new Map();
  for (const p of parts) {
    const ed = newEditor(p);
    const c = ed.heightRange(z1, z2, paintColorFor(p));
    if (!c) continue;
    changed += c;
    map.set(p.id, makePart({ ...p, paint: ed.toPaint() }));
  }
  if (!changed) return status(`Nada para pintar entre Z ${z1} e ${z2} mm.`);
  for (const [oldId, np] of map) if (state.selected.delete(oldId)) state.selected.add(np.id);
  commit({ parts: state.parts.map((p) => map.get(p.id) || p) });
  status(`Faixa de Z ${Math.min(z1, z2)} a ${Math.max(z1, z2)} mm pintada.`);
});

/** Opções do dividir por cor: profundidade, folga do encaixe e pinos (medidas do painel Conectores). */
function colorSplitOptions() {
  return {
    depth: Math.max(0.2, +$('color-depth').value || 1.5),
    gap: Math.max(0, +$('color-gap').value || 0),
    contact: Math.max(0, Math.min(100, +$('color-contact').value || 0)),
    method: $('color-method').value,
    minColorArea: Math.max(0, +$('color-min').value || 0),
    conn: { ...connSettings(), enabled: $('color-pins').checked },
  };
}

/**
 * Depois de dividir: deita cada peça nova na melhor face e organiza uma mesa por cor, nas mesas
 * à direita das que as outras peças já ocupam. `replaced` são as peças que vão sair da cena;
 * `stay` são peças novas que ficam onde estão (contam como ocupando a mesa); `again` são peças
 * já deitadas antes, reorganizadas junto (para dividir a mesa da cor com as novas).
 * Com "dividir no lugar" marcado, não mexe em nada. Devolve { map: id → peça nova, note }.
 */
async function layoutSplit(parts, replaced, stay = [], again = []) {
  const map = new Map();
  if ($('color-inplace').checked || !parts.length) return { map, note: '' };
  const flat = [];
  for (const p of parts) {
    const { normal } = await run('layflat', { part: geom(p) });
    flat.push({ ...applyAroundCenter(p, alignDownMatrix(normal)), filament: p.filament });
  }
  flat.push(...again);
  const all = [...parts, ...again];
  const gone = new Set([...replaced, ...again].map((p) => p.id));
  const others = [...state.parts.filter((p) => !gone.has(p.id) && !p.hidden), ...stay];
  const first = platesUsed(others, printer.bed);
  const r = arrangeByFilament(flat, printer.bed, Math.max(0, +$('arrange-gap').value || 5), first, printer.margin ?? 5);
  all.forEach((p, i) => map.set(p.id, makePart({ ...p, ...r.parts[i], name: p.name, filament: p.filament })));
  const list = r.byFilament.map((g) => `F${g.filament}${g.plates > 1 ? ` (${g.plates})` : ''}`).join(', ');
  return { map, note: ` Peças deitadas e organizadas em ${pl(r.plates, 'mesa', 'mesas')} por cor: ${list}.` };
}

// Criar pinos de encaixe: lembrado entre sessões (padrão marcado, como sempre foi)
$('color-pins').checked = localStorage.getItem('parte3d.colorPins') !== '0';
$('color-pins').addEventListener('change', (e) => localStorage.setItem('parte3d.colorPins', e.target.checked ? '1' : '0'));

$('color-method').addEventListener('change', () => { $('color-contact-row').hidden = $('color-method').value !== 'casca'; });

/** Avisos de produção: peças pequenas demais e encaixes que travam. */
function makeNote({ small = 0, tight = 0 }) {
  return (small ? ` Atenção: ${pl(small, 'peça', 'peças')} com menos de 2,5 mm, ${pv(small, 'difícil', 'difíceis')} de imprimir e colar; aumente "Ignorar manchas menores que" ou pinte à mão.` : '')
    + (tight ? ` ${pl(tight, 'encaixe tem partes que podem', 'encaixes têm partes que podem')} travar ao montar: confira e aumente a folga se precisar.` : '');
}

function pinNote(pins, notFlat, edit = null) {
  if (edit) return pins ? ` ${pl(pins, 'pino', 'pinos')} entre as peças${edit.summary ? ` (${edit.summary})` : ''}, como na prévia.` : ' Sem pinos de encaixe, como na prévia: as peças vão coladas.';
  if (!$('color-pins').checked) return ' Sem pinos de encaixe (opção desmarcada): as peças vão coladas.';
  return ` ${pins ? pl(pins, 'pino', 'pinos') : 'Nenhum pino'} entre as peças.` + (notFlat ? ` ${pl(notFlat, 'junção ficou', 'junções ficaram')} sem lugar para pino (curva ou fina demais).` : '');
}

// --- Corte por contorno -------------------------------------------------------------
// Traço sobre a superfície (raio na peça a cada movimento), em trechos: soltar pausa, o próximo trecho continua
// de onde parou. Girar a vista sem perder o traço: arrastar fora da peça, botão direito ou Espaço segurado.
// Perto do começo o ponto inicial acende; soltar ali fecha e corta (no worker, ver OPS.contourCut).

const contourPoints = () => (contour ? contour.strokes.flat() : []);

// Opções do contorno (tampa e encaixe): só do contorno, guardadas à parte do Dividir cor
const CONTOUR_KEYS = { cap: 'contour-cap', joint: 'contour-joint', count: 'contour-pin-count', diam: 'contour-pin-diam',
  len: 'contour-pin-len', shape: 'contour-pin-shape', style: 'contour-pin-style', dtW: 'contour-dt-w', dtD: 'contour-dt-d', dtA: 'contour-dt-a', tol: 'contour-tol',
  snap: 'contour-snap', snapTol: 'contour-snap-tol' };
const SNAP_IDS = ['contour-snap', 'contour-snap-tol'];
// Caixa de marcar guarda `checked`; o resto, `value`
const optGet = (id) => ($(id).type === 'checkbox' ? $(id).checked : $(id).value);
const optSet = (id, v) => { if ($(id).type === 'checkbox') $(id).checked = !!v; else $(id).value = v; };
try {
  const saved = JSON.parse(localStorage.getItem('parte3d.contour') || '{}');
  // Formato "cavilha" (v0.14) virou estilo chanfrado num círculo
  if (saved.shape === 'dowel') { saved.shape = 'cyl'; saved.style = 'chamfer'; }
  for (const [k, id] of Object.entries(CONTOUR_KEYS)) if (saved[k] != null) optSet(id, saved[k]);
} catch { /* preferências estragadas: fica o padrão */ }

function contourConn() {
  const num = (id, d) => { const v = +$(id).value; return Number.isFinite(v) ? v : d; };
  return {
    // Preso e pressão são pinos também (o worker põe e confere igual); `pinKind` diz qual
    kind: ['plug', 'snap'].includes($('contour-joint').value) ? 'pins' : $('contour-joint').value,
    pinKind: { pins: 'dowel', plug: 'plug', snap: 'snap' }[$('contour-joint').value] || 'dowel',
    shape: $('contour-joint').value === 'snap' ? 'cyl' : $('contour-pin-shape').value,
    style: $('contour-joint').value === 'snap' || ($('contour-joint').value === 'pins' && $('contour-pin-style').value === 'frustum') ? 'prism' : $('contour-pin-style').value,
    count: Math.max(0, Math.round(num('contour-pin-count', 0))),
    diameter: Math.max(1, num('contour-pin-diam', 5)),
    length: Math.max(2, num('contour-pin-len', 12)),
    dtWidth: num('contour-dt-w', 8), dtDepth: num('contour-dt-d', 4), dtAngle: num('contour-dt-a', 15),
    tolerance: Math.max(0, num('contour-tol', 0.15)),
  };
}

function syncContourOptions() {
  const kind = $('contour-joint').value;
  const pin = ['pins', 'plug', 'snap'].includes(kind);
  $('contour-pin-opts').hidden = !pin;
  $('contour-shape-row').hidden = !pin || kind === 'snap';
  $('contour-style-row').hidden = !pin || kind === 'snap';
  $('contour-dt-opts').hidden = kind !== 'dovetail';
  $('contour-joint-hint').textContent = {
    none: 'Sem encaixe: as faces do corte saem lisas, para colar.',
    pins: 'Pinos soltos (saem ao lado do modelo), perpendiculares à tampa (também na curva), com furo nas duas peças. Quantos = 0: automático pela área do corte. Se um lado é fino (a placa embaixo de um chifre), o pino entra pouco nele e mais no outro.',

    plug: 'Pino preso numa peça, entrando num furo da outra, perpendicular à tampa. Imprime junto, sem peça solta. Quantos = 0: automático.',
    snap: 'Pino de pressão: preso numa peça, com fenda e ressalto; entra apertando e trava. Quantos = 0: automático.',
    dovetail: 'Trilho no resto e canaleta no recorte: o recorte entra deslizando e não sai puxando. Precisa de tampa reta na direção de deslizar (a prévia mostra o aparo).',
  }[kind] || '';
}
syncContourOptions();
let replanTimer = 0;
for (const id of Object.values(CONTOUR_KEYS)) {
  $(id).addEventListener('change', () => {
    const o = {};
    for (const [k, i] of Object.entries(CONTOUR_KEYS)) o[k] = optGet(i);
    localStorage.setItem('parte3d.contour', JSON.stringify(o));
    syncContourOptions();
    showJointWarn(null);
    if (contour && SNAP_IDS.includes(id)) contour.snap = null;
    // Com a prévia aberta, refaz a prévia com as opções novas
    if (contour?.preview) { clearTimeout(replanTimer); replanTimer = setTimeout(() => { if (contour?.preview) { contour.preview = null; finishContour({ noCut: true }); } }, 250); }
  });
}

/** Aviso do encaixe fica no painel (a barra de status muda na próxima ação e o aviso se perdia). */
function showJointWarn(text) {
  const el = $('contour-joint-warn');
  el.hidden = !text;
  el.textContent = text || '';
}

function showContour() {
  const pts = contourPoints();
  if (!contour?.preview) { viewer.setContourPreview(null); joints.close(); }
  const sn = contour?.snap?.used ? contour.snap : null;
  viewer.setTrace(!pts.length ? null : sn
    ? { partId: contour.part.id, points: sn.points, normals: sn.normals, snapped: true, raw: { points: pts.map((q) => q.p), normals: pts.map((q) => q.n) } }
    : { partId: contour.part.id, points: pts.map((q) => q.p), normals: pts.map((q) => q.n), hot: contour.hot });
  renderModeBar();
}

/** O traço que vale para o corte: o puxado para o sulco, se houver, ou o traçado. */
function contourTrace() {
  const sn = contour?.snap?.used ? contour.snap : null;
  return sn ? sn.points.map((p, i) => ({ p, n: sn.normals[i] })) : contourPoints();
}

function stopContour(msg) {
  if (!contour) return;
  contour = null;
  viewer.setTrace(null);
  viewer.setContourPreview(null);
  joints.close();
  updatePaintMode();
  renderModeBar();
  $('btn-contour').classList.remove('active');
  $('btn-contour').textContent = 'Traçar contorno';
  if (msg) status(msg);
}

function undoContourStroke() {
  if (contour?.preview) { backToTrace(); return; }
  if (!contour?.strokes.length) return;
  contour.snap = null;
  contour.strokes.pop();
  contour.hot = false;
  showContour();
  status(contour.strokes.length ? 'Último trecho desfeito.' : 'Traço apagado. Trace sobre a peça.');
}

/** Sai da prévia e volta ao traço (para desfazer trechos ou continuar traçando). */
function backToTrace() {
  if (!contour?.preview) return;
  contour.preview = null;
  contour.snap = null;
  viewer.setContourPreview(null);
  showContour();
  status('De volta ao traço: desfaça trechos ou continue; ao fechar, a prévia aparece de novo.');
}

/** O traço chegou perto do começo (na tela e de verdade, não só alinhado atrás dele)? */
function nearStart(e) {
  const pts = contourPoints();
  if (pts.length < 8) return false;
  const s = viewer.screenOf(contour.part.id, pts[0].p);
  if (!s) return false;
  const d = Math.hypot(e.clientX - s[0], e.clientY - s[1]);
  if (d > 48) contour.away = true;
  return contour.away && d < 26 && isClosedTrace(pts.map((q) => q.p));
}

function onContour(phase, hit, e) {
  if (!contour) return;
  if (contour.preview) {
    if (phase === 'start') status('A prévia está aberta: "Cortar" confirma; "Voltar ao traço" para mudar o traço.');
    return;
  }
  if (phase === 'start') {
    contour.ignore = hit.partId !== contour.part.id;
    if (contour.ignore) { status('O contorno é numa peça só: trace sobre a peça escolhida (ou cancele e escolha outra).', true); return; }
    const prev = contourPoints();
    contour.snap = null;
    contour.strokes.push([{ p: hit.point, n: hit.normal || [0, 0, 0] }]);
    contour.slips = 0;
    contour.farStart = 0;
    if (prev.length) {
      // Retomar longe do fim do trecho anterior liga os dois por uma reta por dentro da peça: avisa
      const last = prev[prev.length - 1].p;
      const gap = Math.hypot(hit.point[0] - last[0], hit.point[1] - last[1], hit.point[2] - last[2]);
      const { length } = traceGap(prev.map((q) => q.p));
      if (gap > Math.max(3, length * 0.05)) contour.farStart = gap;
    }
  } else if (phase === 'move') {
    if (contour.ignore || hit.partId !== contour.part.id) return;
    const stroke = contour.strokes[contour.strokes.length - 1];
    const last = stroke[stroke.length - 1].p;
    const jump = Math.hypot(hit.point[0] - last[0], hit.point[1] - last[1], hit.point[2] - last[2]);
    if (jump < contour.step) return;
    if (e && jump > 3 * contour.step && contour.slips < 6) {
      // Na borda da silhueta o raio passa raspando e acerta outra parte da peça lá atrás: o ponto 3D salta
      // muito mais do que o mouse andou. Ignora esse ponto (se o salto se repetir várias vezes, era de propósito).
      const ppu = viewer.pixelsPerUnit(contour.part.id, last);
      const s = viewer.screenOf(contour.part.id, last);
      if (s && isTraceSlip(jump, ppu, Math.hypot(e.clientX - s[0], e.clientY - s[1]))) { contour.slips++; return; }
    }
    contour.slips = 0;
    stroke.push({ p: hit.point, n: hit.normal || [0, 0, 0] });
  } else {
    if (contour.ignore) { contour.ignore = false; return; }
    if (contour.hot) { finishContour(); return; }
    const { length } = traceGap(contourPoints().map((q) => q.p));
    if (contour.farStart) {
      status(`Este trecho começou a ${contour.farStart.toLocaleString('pt-BR', { maximumFractionDigits: 0 })} mm do fim do anterior: a ligação entre eles passa reta, por dentro da peça. Se não foi de propósito, "Desfazer trecho" e recomece no ponto branco (o fim do traço).`, true);
      showContour();
      return;
    }
    status(`Traço de ${length.toLocaleString('pt-BR', { maximumFractionDigits: 0 })} mm. Gire a vista (arraste fora da peça ou segure Espaço) e continue do ponto branco (o fim do traço); perto do começo, solte para fechar.`);
  }
  if (e && phase !== 'end') contour.hot = nearStart(e);
  showContour();
}

$('btn-contour').addEventListener('click', () => {
  if (contour) { stopContour('Contorno cancelado: a peça não mudou.'); return; }
  const sel = selectedParts().filter((p) => !isLoosePin(p));
  if (sel.length !== 1) return status('Selecione uma peça (só uma) para traçar o contorno nela.', true);
  showJointWarn(null);
  $('paint-on').checked = false;
  $('region-on').checked = false;
  const b = bbox(sel[0].positions).size;
  contour = { part: sel[0], strokes: [], hot: false, away: false, ignore: false, slips: 0, step: Math.max(0.05, Math.hypot(...b) / 2000) };
  $('btn-contour').classList.add('active');
  $('btn-contour').textContent = 'Parar de traçar';
  updatePaintMode();
  showContour();
  status('Arraste sobre a peça para traçar em volta da parte que quer separar. Para girar sem perder o traço: arraste fora da peça, botão direito ou Espaço.');
});

/** Texto da prévia (e do fim do corte) sobre a tampa e o encaixe. */
const SHAPE_NAMES = { d: 'em D', cyl: 'cilíndrico', dowel: 'cavilha', sq: 'quadrado', hex: 'hexagonal', tri: 'triangular' };
const SHAPE_PLURAL = { d: 'em D', cyl: 'cilíndricos', dowel: 'cavilha', sq: 'quadrados', hex: 'hexagonais', tri: 'triangulares' };

/** Texto do aviso fixo do encaixe (ou null): não coube, coube menos, ou entra raso num lado. */
function jointWarnText(r, conn) {
  const j = (r.preview || r).joint || {};
  const tag = r.preview ? 'Prévia' : 'Último corte';
  if (j.warn) return `${tag}: ${j.warn}.`;
  if (conn.kind === 'pins' && j.shallow) {
    return `${tag}: ${shallowText(j.shallow)}.`;
  }
  return null;
}
const shallowText = (s) => `${s.side} é fino ali: o pino entra só ${s.depth.toLocaleString('pt-BR')} mm nele e o resto no outro lado (pino de ${s.length.toLocaleString('pt-BR')} mm). Serve para alinhar; passe cola no furo raso`;

function contourNotes(r, conn) {
  const pv = r.preview || r;
  const notes = [];
  const trim = pv.trim || 0;
  if (pv.cap === 'flat') {
    notes.push(trim > 50 ? `tampa plana: o plano apara ${fmtCm3(trim)} cm³ da base (em vermelho)` : 'tampa plana: o plano quase não apara nada');
  } else if (pv.cap === 'ruled') {
    notes.push(trim > 50 ? `a cauda pede tampa reta na direção de deslizar: apara ${fmtCm3(trim)} cm³ da base (em vermelho)` : 'tampa reta na direção de deslizar, quase sem aparo');
  } else notes.push('tampa seguindo a curva do traço');
  const j = pv.joint || {};
  if (conn.summary != null) notes.push(r.pins ? `${pl(r.pins, 'pino', 'pinos')} de encaixe (${conn.summary}), como na prévia` : 'sem encaixe: faces lisas, para colar');
  else if (conn.kind === 'pins' && (r.preview ? j.placed : r.pins)) {
    const k = r.preview ? j.placed : r.pins;
    const kindTxt = { dowel: r.preview ? 'soltos' : 'soltos, na frente do modelo', plug: 'presos numa peça', snap: 'de pressão, presos numa peça' }[conn.pinKind] || '';
    notes.push(`${pl(k, 'pino', 'pinos')} ${(k > 1 ? SHAPE_PLURAL : SHAPE_NAMES)[j.shape || conn.shape] || ''} de encaixe (${kindTxt}${r.preview ? ', em amarelo' : ''}), folga ${conn.tolerance.toLocaleString('pt-BR')} mm`);
    if (j.shallow) notes.push(`atenção: ${shallowText(j.shallow)}`);
  }
  if (conn.kind === 'dovetail' && !j.warn) {
    notes.push(`cauda de andorinha${r.preview ? ' (trilho em amarelo)' : ''}: o recorte entra deslizando, folga ${conn.tolerance.toLocaleString('pt-BR')} mm`);
  }
  if (conn.kind === 'none') notes.push('sem encaixe: faces lisas, para colar');
  if (j.warn) notes.push(`atenção: ${j.warn}`);
  if (pv.pieces > 1) notes.push(`atenção: o recorte ${r.preview ? 'vai sair' : 'saiu'} em ${pv.pieces} partes soltas; confira se o traço deu a volta certa`);
  return notes;
}

/** Fecha o traço: sulco, prévia ou corte. `noCut`: veio de mudar uma opção com a prévia aberta (nunca corta sozinho). */
async function finishContour({ noCut = false } = {}) {
  if (!contour) return;
  const pts = contourPoints();
  if (!isClosedTrace(pts.map((q) => q.p))) {
    contour.hot = false;
    showContour();
    return status('O contorno ainda está aberto: continue até voltar perto do começo (o ponto inicial acende).', true);
  }
  const part = contour.part;
  if (!state.parts.includes(part)) { stopContour(); return status('A peça mudou enquanto você traçava; trace de novo.', true); }
  // Seguir o sulco: antes de tudo, puxa o traço para o vinco mais perto (a prévia mostra o traço novo)
  if ($('contour-snap').checked && !contour.snap) { snapContour(part, pts, noCut); return; }
  const use = contourTrace();
  const conn = contourConn();
  const cap = $('contour-cap').value;
  // Tampa plana ou encaixe: primeiro a prévia (o aparo e onde os encaixes nascem), depois "Cortar"
  if ((cap === 'flat' || conn.kind !== 'none') && !contour.preview?.ready) { previewContour(part, use, conn, cap); return; }
  // Com o Seguir o sulco (achando ou não): a prévia é o traço; "Cortar" confirma
  if ((contour.snap || noCut) && !contour.preview?.ready) {
    contour.preview = { ready: true, normal: null, noJoint: false };
    showContour();
    status(contour.snap?.used ? `${contour.snap.text}Confira o traço verde (o seu ficou apagado): "Cortar" confirma, ou "Voltar ao traço".`
      : `${contour.snap?.text || ''}Pronto para cortar pelo seu traço: "Cortar" confirma, ou "Voltar ao traço".`);
    return;
  }
  let pins = null;
  if (joints.editing) {
    const keep = contour;
    if (!await confirmJoints() || contour !== keep || !keep.preview) return;
    // Sem mexer em nada, o corte é o automático de sempre
    if (joints.edited) { pins = joints.pins(); conn.summary = joints.summary(); }
  }
  cutContour(part, use, conn, cap, contour.preview?.normal || null, pins);
}

/** Seguir o sulco (worker: OPS.snapTrace). Sem sulco perto, fica o traço como foi feito, com aviso. */
async function snapContour(part, pts, noCut = false) {
  const keep = contour;
  keep.hot = false;
  const tol = Math.min(30, Math.max(0.5, +$('contour-snap-tol').value || 4));
  const n1 = (v) => v.toLocaleString('pt-BR', { maximumFractionDigits: 1 });
  const r = await busy('Procurando o sulco perto do traço', (onProgress) =>
    run('snapTrace', { part: geom(part), trace: pts.map((q) => q.p), normals: pts.map((q) => q.n), tol }, onProgress), { cancel: true });
  if (contour !== keep) return;
  if (!r) { showContour(); return; }
  const secs = n1(r.ms.total / 1000);
  const pct = Math.round((r.groove || 0) * 100);
  if (r.failed) {
    keep.snap = { used: false, text: `Seguir o sulco: a faixa de ${n1(tol)} mm em volta do traço não dá a volta na peça (triângulos grandes ou traço saindo da peça); ficou o seu traço. ` };
  } else if (pct < 25) {
    keep.snap = { used: false, text: `Seguir o sulco: não há vinco a até ${n1(tol)} mm do traço (só ${pct}% do caminho achou sulco); ficou o seu traço. Aumente a distância se o sulco estiver mais longe. ` };
  } else {
    keep.snap = { used: true, points: r.points, normals: r.normals,
      text: `Traço puxado para o sulco em ${secs} s: ${pct}% dele no vinco, ${n1(r.meanDev)} mm do seu em média (até ${n1(r.maxDev)} mm). ` };
  }
  finishContour({ noCut });
}

function previewContour(part, pts, conn, cap) {
  const keep = contour;
  keep.hot = false;
  const trace = pts.map((q) => q.p), normals = pts.map((q) => q.n);
  const redo = joints.edited;
  busy('Preparando a prévia do corte', async (onProgress) => {
    const t0 = performance.now();
    let r;
    try {
      r = await run('contourCut', { part: geom(part), trace, normals, conn, cap, preview: true }, onProgress);
    } catch (err) {
      if (contour === keep) { keep.preview = null; showContour(); }
      throw err;
    }
    if (contour !== keep) return;
    const j = r.preview.joint || {};
    // O encaixe escolhido não coube: o botão diz que o corte sai sem ele (nada de encaixe quebrado em silêncio)
    keep.preview = { ready: true, normal: r.normal, noJoint: conn.kind !== 'none' && !!j.warn && !j.placed };
    // Pinos: cada um é um objeto que dá para mexer (a cauda e o aparo continuam só para ver)
    const edit = r.preview.edit;
    viewer.setContourPreview(part.id, edit ? r.preview.meshes.filter((m) => m.role !== 'joint') : r.preview.meshes);
    joints.open({
      partId: part.id, edit: edit || r.preview.apart, names: { up: 'no recorte', down: 'no resto' }, color: partColor(part),
      slot: document.querySelector('.joint-slot[data-slot="contour"]'),
      base: { kind: conn.pinKind, shape: conn.shape, style: conn.style, size: conn.diameter, tol: conn.tolerance, up: conn.length / 2, down: conn.length / 2 },
    });
    showContour();
    const notes = contourNotes(r, conn);
    showJointWarn(jointWarnText(r, conn));
    status(`${keep.snap?.text || ''}Prévia em ${fmtSecs(t0)}: ${notes.join('; ')}. ${redo ? 'As opções mudaram: os pinos voltaram ao automático. ' : ''}${edit ? 'Arraste um pino para mover, ou mude as medidas dele no painel. ' : ''}"Cortar" confirma; "Voltar ao traço" desfaz.`,
      !!(r.preview.joint?.warn || r.preview.pieces > 1));
  }, { cancel: true });
}

function cutContour(part, pts, conn, cap, normal, pins = null) {
  const trace = pts.map((q) => q.p), normals = pts.map((q) => q.n);
  // Durante o corte o traço some da barra (não dá para mexer); se falhar, volta para desfazer um trecho e tentar de novo
  const keep = contour;
  contour = null;
  viewer.setContourPreview(null);
  joints.close();
  updatePaintMode();
  renderModeBar();
  busy('Cortando pelo contorno', async (onProgress) => {
    const t0 = performance.now();
    const { summary, ...sent } = conn;
    let r;
    try {
      r = await run('contourCut', { part: geom(part), trace, normals, conn: sent, cap, normal, pins }, onProgress);
    } catch (err) {
      if (state.parts.includes(part)) { contour = { ...keep, hot: false, preview: null }; updatePaintMode(); showContour(); }
      throw err;
    }
    viewer.setTrace(null);
    $('btn-contour').classList.remove('active');
    $('btn-contour').textContent = 'Traçar contorno';
    const news = r.parts.map((x) => toPart(x, part, r.pinSites));
    replaceParts([part], news);
    for (const p of news) if (isLoosePin(p)) state.selected.add(p.id);
    touch();
    const cut = news.find((p) => p.name.endsWith('.recorte'));
    const notes = contourNotes(r, conn);
    showJointWarn(jointWarnText(r, conn));
    status(`${keep.snap && !keep.snap.used ? keep.snap.text : ''}Cortado pelo contorno em ${fmtSecs(t0)}: recorte de ${fmtCm3(volumeOf(cut))} cm³ e o resto da peça, as duas fechadas; ${notes.join('; ')}. Ctrl+Z desfaz.`,
      !!(r.joint?.warn || r.pieces > 1));
  }, { cancel: true });
}

// --- Dividir por cor: só a região clicada ------------------------------------------


function clearRegion() {
  if (!regionPick) return;
  regionPick = null;
  $('btn-color-pins').disabled = !selectedParts().length;
  viewer.showEdges(null);
  renderModeBar();
}

function onRegion(phase, hit) {
  if (phase !== 'start') return;
  const part = state.parts.find((p) => p.id === hit.partId);
  if (!part) return;
  if (!part.paint) return status('Esta peça não tem pintura. Pinte no painel "Pintar" ou no slicer.', true);
  const ed = editorFor(part);
  const region = ed.regionOf(ed.nearest(hit.point));
  if (!region.length) return;
  const fil = ed.fil[region[0]];
  let area = 0;
  for (const i of region) area += ed.area(i);
  if (region.length === ed.n) {
    clearRegion();
    return status('A peça inteira tem essa cor: não há região para separar.', true);
  }
  regionPick = { part, region, fil };
  $('btn-color-pins').disabled = false; // vale para a região, mesmo sem peça selecionada
  viewer.showEdges(ed.outline(region));
  renderModeBar();
  status(`Região escolhida: ${area.toFixed(1)} mm² na cor ${fil} (${region.length.toLocaleString('pt-BR')} triângulos). "Separar região" (ou Espaço) confirma; outro toque troca a região.`);
}

function confirmRegion(edit = null) {
  const pick = edit ? edit.pick : regionPick;
  if (!pick) return;
  if (!state.parts.includes(pick.part)) { clearRegion(); return status('A peça mudou; clique na região de novo.', true); }
  clearRegion();
  busy('Separando a região', async () => {
    const r = await run('colorsplit', { part: geom(pick.part), ...colorSplitOptions(), region: pick.region, ...edit?.sent });
    let news = r.parts.map((x) => toPart(x, pick.part));
    // O resto continua no lugar (ainda vai ser clicado); só a região separada é deitada e organizada
    const rest = news.filter((p) => p.name.endsWith('.resto'));
    // Regiões separadas antes voltam a ser organizadas junto, para dividir a mesa da sua cor
    const again = state.parts.filter((p) => p !== pick.part && !p.hidden && p.name.includes('.região cor '));
    const lay = await layoutSplit(news.filter((p) => !rest.includes(p)), [pick.part], rest, again);
    news = [...news, ...(lay.map.size ? again : [])].map((p) => lay.map.get(p.id) || p);
    replaceParts(lay.map.size ? [pick.part, ...again] : [pick.part], news);
    status(`Região separada: ${pl(r.parts.filter((x) => !x.pin).length, 'peça', 'peças')}.` + pinNote(r.pins, r.notFlat, edit) + makeNote(r) + lay.note + ' Toque em outra região para continuar ("Sair" ou Esc encerra).');
  });
}

// --- Filamentos -------------------------------------------------------------------

function renderFilaments() {
  const ul = $('filament-list');
  ul.innerHTML = '';
  state.filaments.forEach((f, i) => {
    const li = document.createElement('li');
    const sel = selectedParts();
    const active = sel.length > 0 && sel.every((p) => !p.paint && p.filament === i + 1);
    li.innerHTML = `<input type="color" value="${f.color}" title="Trocar a cor do filamento ${i + 1} (muda todas as peças que usam ele)">`
      + `<button type="button" class="use ghost${active ? ' active' : ''}" title="Usar o filamento ${i + 1} nas peças selecionadas">Filamento ${i + 1}</button>`
      + `<button type="button" class="del" title="Remover">×</button>`;
    li.querySelector('.use').addEventListener('click', () => useFilament(i + 1));
    li.querySelector('input').addEventListener('change', (e) => {
      const fil = state.filaments.map((x) => ({ ...x }));
      fil[i].color = e.target.value;
      commit({ filaments: fil });
    });
    const del = li.querySelector('.del');
    const inUse = state.parts.some((p) => p.filament === i + 1 || (p.paint && p.paint.fil.includes(i + 1)));
    del.disabled = inUse || i < state.filaments.length - 1;
    del.title = inUse ? 'Em uso' : 'Remover';
    del.addEventListener('click', () => commit({ filaments: state.filaments.slice(0, -1) }));
    ul.appendChild(li);
  });
}
/** Peças selecionadas passam a usar o filamento `n` (as pintadas mantêm a pintura: a cor delas muda no Pintar). */
function useFilament(n) {
  const sel = selectedParts();
  if (!sel.length) return status('Selecione uma peça (clique nela na tela ou na lista) e depois clique no filamento que ela deve usar.', true);
  const plain = sel.filter((p) => !p.paint);
  if (!plain.length) return status('As peças selecionadas são pintadas com várias cores: troque as cores no painel Pintar ou divida por cor antes.', true);
  const map = new Map(plain.map((p) => [p.id, { ...makePart({ ...p, filament: n }), hidden: p.hidden }]));
  const ids = new Set(state.selected);
  state.selected.clear();
  for (const id of ids) state.selected.add(map.get(id)?.id ?? id);
  commit({ parts: state.parts.map((p) => map.get(p.id) || p) });
  const skipped = sel.length - plain.length;
  status(`${pl(plain.length, 'peça agora usa', 'peças agora usam')} o filamento F${n}.`
    + (skipped ? ` ${pl(skipped, 'peça pintada ficou', 'peças pintadas ficaram')} como ${pv(skipped, 'estava', 'estavam')} (cores no painel Pintar).` : ''));
}
$('btn-add-filament').addEventListener('click', () => {
  commit({ filaments: [...state.filaments, { color: PALETTE[state.filaments.length % PALETTE.length] }] });
});

// --- Exportar ---------------------------------------------------------------------

/**
 * Peças que vão no arquivo. "Só as selecionadas" leva junto os pinos soltos das peças escolhidas (senão o pino
 * ficaria de fora sem ninguém perceber); `extraPins` diz quantos entraram assim.
 */
function exportList() {
  let list, extraPins = 0;
  if ($('export-only-selected').checked) {
    const sel = state.parts.filter((p) => state.selected.has(p.id));
    const pins = pinsLeftOut(sel);
    extraPins = pins.length;
    list = [...sel, ...pins];
  } else list = state.parts.filter((p) => !p.hidden);
  return Object.assign(list, { extraPins });
}
const pinsNote = (list) => (list.extraPins ? ` Inclui ${pl(list.extraPins, 'pino', 'pinos')} das peças selecionadas, que não ${pv(list.extraPins, 'estava selecionado', 'estavam selecionados')}.` : '');

/** Linha no painel Exportar dizendo o que vai no arquivo; também liga/desliga os botões. */
function renderExportCount() {
  const list = exportList();
  const pins = list.filter(isLoosePin).length;
  const only = $('export-only-selected').checked;
  const hidden = only ? 0 : state.parts.filter((p) => p.hidden).length;
  $('export-count').textContent = !state.parts.length ? 'Abra um arquivo ou o exemplo para exportar.'
    : !list.length ? 'Nenhuma peça selecionada: selecione na lista ou desmarque "Só as peças selecionadas".'
    : `Vai no arquivo: ${pl(list.length - pins, 'peça', 'peças')}` + (pins ? ` + ${pl(pins, 'pino', 'pinos')}` : '')
      + (list.extraPins ? ` (${pl(list.extraPins, 'pino entra', 'pinos entram')} junto com as peças selecionadas)` : '')
      + (hidden ? `; ${pl(hidden, 'peça escondida fica', 'peças escondidas ficam')} de fora` : '') + '.';
  for (const id of ['btn-export-3mf', 'btn-export-stl']) {
    $(id).disabled = !list.length;
    $(id).title = !state.parts.length ? 'Abra um arquivo primeiro' : !list.length ? 'Nenhuma peça para exportar' : '';
  }
}
$('export-only-selected').addEventListener('change', renderExportCount);
$('btn-export-3mf').addEventListener('click', () => {
  const list = exportList();
  if (!list.length) return;
  if ($('export-format').value === 'bambu') {
    return busy('Gravando o 3MF', async () => {
      await new Promise((r) => setTimeout(r, 30)); // deixa a tela mostrar o aviso antes do trabalho pesado
      const mat = $('material');
      const r = exportBambu3MF(list, state.filaments, printer.bed, state.name, printer.margin ?? 5, {
        printer: printer.name, material: mat.selectedOptions[0]?.textContent.split(' ')[0] || 'PLA', density: density(),
      });
      status(`3MF do Bambu/Orca gerado com ${pl(list.length, 'peça', 'peças')} em ${pl(r.plates, 'mesa', 'mesas')}`
        + (r.kept ? ' (as mesas da cena)' : ' (distribuídas de novo: havia peça fora das mesas)')
        + (r.painted ? `; ${pl(r.painted, 'triângulo', 'triângulos')} com pintura.` : '.') + pinsNote(list));
    });
  }
  const plates = export3MF(list, state.filaments, printer.bed.map((v) => v - (printer.margin ?? 5) * 2), state.name);
  status(`3MF gerado com ${pl(list.length, 'peça', 'peças')}${plates > 1 ? `, distribuídas em ${plates} mesas lado a lado` : ''}.` + pinsNote(list));
});
$('btn-export-stl').addEventListener('click', () => {
  const list = exportList();
  if (!list.length) return status('Nada para exportar.', true);
  exportSTLZip(list, state.name);
  status(`${pl(list.length, 'STL compactado', 'STLs compactados')} em .zip.` + pinsNote(list));
});

// --- Desfazer / refazer ---------------------------------------------------------

function frameSelection() {
  const sel = state.parts.filter((p) => state.selected.has(p.id) && !p.hidden);
  viewer.frame(sel.length ? sel : state.parts.filter((p) => !p.hidden));
}
$('btn-frame').addEventListener('click', frameSelection);
/** Desfazer/refazer avisam na barra de status (a mensagem da operação anterior não vale mais). */
function historyStep(back) {
  // Prévia dos encaixes aberta: Desfazer é o dos encaixes (nunca joga a prévia fora sem querer)
  if (joints.editing) {
    if (!back || !joints.undo()) status(back ? 'Nada para desfazer nos encaixes. Para sair da prévia, use o botão de voltar na vista.' : 'Refazer não vale nos encaixes da prévia.');
    return;
  }
  // Traçando o contorno: Desfazer tira o último trecho (o corte em si entra no desfazer normal depois)
  if (back && contour) { undoContourStroke(); return; }
  if (!(back ? undo() : redo())) return;
  hideNotice();
  const n = state.parts.length;
  const more = back ? (canUndo() ? ' Ctrl+Z desfaz mais' : ' Nada mais para desfazer') : (canRedo() ? ' Ctrl+Y refaz mais' : ' Nada mais para refazer');
  const other = back ? (canRedo() ? '; Ctrl+Y refaz.' : '.') : (canUndo() ? '; Ctrl+Z desfaz.' : '.');
  status(`${back ? 'Desfeito' : 'Refeito'}: a cena tem ${n ? pl(n, 'peça', 'peças') : 'nenhuma peça'}.` + more + other);
}
$('btn-undo').addEventListener('click', () => historyStep(true));
$('btn-redo').addEventListener('click', () => historyStep(false));
window.addEventListener('keydown', (e) => {
  if (regionPick && !colorEdit && e.key === ' ' && !e.target.matches('input[type=number], input[type=text], select, textarea')) {
    e.preventDefault();
    confirmRegion();
    return;
  }
  if (e.target.matches('input, select, textarea')) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); historyStep(true); }
  else if (mod && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) { e.preventDefault(); historyStep(false); }
  else if (e.key === 'Delete' && joints.editing) joints.removeSelected();
  else if (e.key === 'Delete') $('btn-delete').click();
  else if (e.key === 'Escape' && colorEdit) closeColorEdit(COLOR_BACK);
  else if (e.key === 'Escape' && planEdit) closePlanEdit('De volta ao plano: os encaixes editados foram descartados.');
  else if (e.key === 'Escape' && contour) stopContour('Contorno cancelado: a peça não mudou.');
  else if (e.key === 'Escape' && ($('paint-on').checked || $('region-on').checked)) {
    $('paint-on').checked = false;
    $('region-on').checked = false;
    updatePaintMode();
  }
  else if ((e.key === '[' || e.key === ']') && $('paint-on').checked) {
    const v = +$('paint-size').value || 4;
    $('paint-size').value = Math.max(0.2, +(e.key === ']' ? v * 1.25 : v / 1.25).toFixed(1));
    viewer.setBrushRadius(brushRadius());
  }
  else if (!mod && e.key.toLowerCase() === 'f') frameSelection();
  else if (!mod && !busyMode() && e.key.toLowerCase() === 'm') setGizmo('move');
  else if (!mod && !busyMode() && e.key.toLowerCase() === 'r') setGizmo('rotate');
  else if (!mod && !busyMode() && e.key.toLowerCase() === 'd') setGizmo('lay');
  else if (!mod && !busyMode() && e.key.toLowerCase() === 'a') $('btn-arrange').click();
  else if (e.key === 'Escape' && gizmo !== 'move') setGizmo('move');
  else if (!mod && !busyMode() && e.key.startsWith('Arrow') && state.selected.size) {
    // Setas: empurra a seleção 1 mm (Shift: 10 mm) na mesa
    e.preventDefault();
    const s = e.shiftKey ? 10 : 1;
    const [dx, dy] = { ArrowLeft: [-s, 0], ArrowRight: [s, 0], ArrowUp: [0, s], ArrowDown: [0, -s] }[e.key];
    const map = new Map(selectedParts().map((p) => [p.id, makePart({ ...p, ...movePart(p, dx, dy, 0) })]));
    for (const [oldId, np] of map) if (state.selected.delete(oldId)) state.selected.add(np.id);
    commit({ parts: state.parts.map((p) => map.get(p.id) || p) });
    status(`Seleção empurrada ${dx || dy} mm em ${dx ? 'X' : 'Y'}.`);
  }
});

// --- Mesas: abas embaixo da vista ---------------------------------------------------

let activePlate = -1; // mesa escolhida nas abas (-1 = todas)

/** Mesa onde "Organizar" e as cópias começam: a da aba escolhida (ou a 1). */
const targetPlate = () => Math.max(0, activePlate);

function plateCount() {
  // Mesas com peças ou criadas com "+" (state.extraPlates, que entra no desfazer)
  return Math.max(1, platesUsed(state.parts.filter((p) => !p.hidden), printer.bed), state.extraPlates);
}

function renderPlates() {
  const n = plateCount();
  if (activePlate >= n) activePlate = -1;
  viewer.setPlates(n, activePlate);
  const count = new Array(n).fill(0);
  for (const p of state.parts) {
    if (p.hidden) continue;
    const k = plateOf(p, printer.bed);
    if (k >= 0 && k < n) count[k]++;
  }
  const nav = $('plate-tabs');
  nav.textContent = '';
  const tab = (label, title, on, fn, cls = '') => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `plate-tab ${cls}${on ? ' on' : ''}`;
    b.innerHTML = label;
    b.title = title;
    b.addEventListener('click', fn);
    nav.appendChild(b);
    return b;
  };
  tab(n > 1 ? `Todas <span class="n">${n}</span>` : 'Todas', 'Ver todas as mesas', activePlate < 0, () => { activePlate = -1; renderPlates(); viewer.frameAllPlates(); });
  for (let k = 0; k < n; k++) {
    const last = k === n - 1 && k > 0 && !count[k];
    const b = tab(`<span class="pn">${k + 1}</span><span class="n">${count[k]}</span>`,
      `Ver só a mesa ${k + 1} (${pl(count[k], 'peça', 'peças')}). "Organizar" e as cópias vão para a mesa escolhida. Duplo clique seleciona as peças dela.`,
      activePlate === k, () => { activePlate = k; renderPlates(); viewer.framePlate(k); });
    b.dataset.plate = k;
    b.addEventListener('dblclick', () => {
      state.selected.clear();
      state.parts.forEach((p) => { if (!p.hidden && plateOf(p, printer.bed) === k) state.selected.add(p.id); });
      touch();
    });
    if (last) {
      const x = document.createElement('span');
      x.className = 'x';
      x.textContent = '×';
      x.title = 'Remover esta mesa vazia';
      x.addEventListener('click', (e) => {
        e.stopPropagation();
        if (activePlate >= k) activePlate = k - 1;
        commit({ extraPlates: k });
        status(`Mesa ${k + 1} removida (Ctrl+Z desfaz).`);
        if (activePlate >= 0) viewer.framePlate(activePlate); else viewer.frameAllPlates();
      });
      b.appendChild(x);
    }
  }
  tab('+', 'Nova mesa vazia (ou solte uma peça aqui para mandá-la para uma mesa nova)', false, () => {
    activePlate = n;
    commit({ extraPlates: n + 1 });
    status(`Mesa ${n + 1} criada (Ctrl+Z desfaz).`);
    viewer.framePlate(n);
  }, 'add');
}

// --- Atualização geral ------------------------------------------------------------

let lastSelKey = '';

/** Legenda na vista 3D: as cores na tela são as dos filamentos (e avisa quando vêm da paleta, não do arquivo). */
function renderLegend() {
  const el = $('fil-legend');
  const used = new Set();
  for (const p of state.parts) {
    if (p.hidden) continue;
    used.add(p.filament);
    if (p.paint) for (const f of new Set(p.paint.fil)) used.add(f);
  }
  if (!used.size) { el.hidden = true; return; }
  const list = [...used].sort((a, b) => a - b);
  const auto = list.filter((f) => state.filaments[f - 1]?.auto);
  el.innerHTML = `<span class="lg-title">Cores = filamentos:</span>`
    + list.map((f) => `<span><span class="sw" style="background:${state.filaments[f - 1]?.color || '#ccc'}"></span>F${f}</span>`).join('')
    + (auto.length ? `<span class="lg-note">${auto.map((f) => `F${f}`).join(', ')}: ${pv(auto.length, 'cor', 'cores')} da paleta do Parte3D, não do arquivo.</span>` : '');
  el.title = 'As peças aparecem com a cor do filamento de cada uma. Clique para mudar as cores no painel Filamentos.';
  el.hidden = false;
}
$('fil-legend').addEventListener('click', () => openTool('filaments'));

onChange(() => {
  // A peça da proposta saiu da cena (desfazer, excluir, outra operação): a proposta não vale mais
  if (proposal && !state.parts.includes(proposal.part)) clearProposal('A peça mudou: proposta de partes descartada.');
  // Idem para a peça do contorno com a prévia aberta
  if (contour?.preview && !state.parts.includes(contour.part)) stopContour('A peça mudou: contorno descartado.');
  viewer.setParts(state.parts, state.filaments, state.selected);
  renderPlates();
  renderParts();
  renderFilaments();
  renderPaintColors();
  updateCutPreview();
  showSelectionSize();
  showSelectionPlace();
  updateGizmo();
  viewer.showEdges(null);
  $('check-report').hidden = true;
  if (reportKey() !== lastReportKey) renderImportReport(); // os botões somem se a peça mudou
  $('btn-undo').disabled = !canUndo();
  $('btn-redo').disabled = !canRedo();
  // Botões que não fazem sentido sem peça (ou sem seleção) ficam desligados, com o motivo na dica
  const none = !state.parts.length;
  $('btn-select-all').disabled = none;
  $('btn-select-all').title = none ? 'Nenhuma peça na cena' : '';
  $('btn-select-all').textContent = !none && state.selected.size === state.parts.length ? 'Tirar seleção' : 'Selecionar todas';
  $('btn-delete').disabled = !state.selected.size;
  $('btn-delete').title = none ? 'Nenhuma peça na cena' : !state.selected.size ? 'Selecione as peças que quer excluir' : 'Exclui as peças selecionadas (Delete)';
  renderExportCount();
  const info = state.parts.filter((p) => state.selected.has(p.id));
  $('overlay-info').textContent = info.length === 1
    ? `${displayName(info[0], state.parts.indexOf(info[0]) + 1)}\n${bbox(info[0].positions).size.map((v) => v.toFixed(1)).join(' × ')} mm`
    : info.length > 1 ? itemsText(info, true) : '';
  // Dividir cor só com seleção; o erro antigo ("selecione uma peça") sai assim que a seleção muda
  // Trocar de peça (ou ela mudar) fecha a prévia da divisão: as divisas eram daquela peça
  if (colorEdit && (!state.parts.includes(colorEdit.part) || info.length !== 1 || info[0] !== colorEdit.part)) closeColorEdit('A peça ou a seleção mudou: abra "Ver e editar os encaixes" de novo.');
  $('btn-color-pins').disabled = !info.length && !regionPick;
  $('btn-fit-pins').disabled = !info.length;
  $('btn-colorsplit').disabled = !info.length;
  $('btn-colorsplit').title = info.length ? '' : 'Selecione uma peça (clique nela ou na lista)';
  $('colorsplit-hint').hidden = info.length > 0 || !state.parts.length;
  const selKey = [...state.selected].join();
  if (selKey !== lastSelKey && $('status').classList.contains('error')) {
    status(info.length ? `${itemsText(info, true)}.` : 'Pronto.');
  }
  lastSelKey = selKey;
  renderLegend();
});

// --- Cena guardada no navegador -------------------------------------------------------
// A página de testes abre o app no mesmo endereço (?teste=...): ela não pode encostar na cena guardada de verdade.
const query = new URLSearchParams(location.search);
const keeper = createSceneKeeper({
  dbName: query.has('teste') ? (query.has('guardar') ? `parte3d-teste-${query.get('guardar')}` : null) : 'parte3d',
  onState: renderSaveState,
});
const when = (at) => {
  const d = new Date(at), h = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? `hoje às ${h}` : `${d.toLocaleDateString('pt-BR')} às ${h}`;
};
const fmtMB = (b) => (b < 1048576 ? 'menos de 1 MB' : `${Math.round(b / 1048576).toLocaleString('pt-BR')} MB`);

function renderSaveState(k) {
  $('keep-scene').checked = k.on;
  $('keep-scene').disabled = k.mode === 'other';
  const full = k.error?.name === 'QuotaExceededError';
  const text = !k.on ? 'A cena some ao fechar a aba.' : {
    off: '',
    other: 'Outra aba do Parte3D está guardando a cena dela: a desta aba não é guardada.',
    saving: 'Guardando…',
    saved: `Cena guardada ${when(k.at)} (${fmtMB(k.bytes)}).`,
    empty: 'Nada para guardar ainda.',
    error: full ? 'Não coube no espaço do navegador: esta cena NÃO está guardada. Exporte o 3MF para não perder o trabalho.'
      : `Não consegui guardar nem ler a cena neste navegador (${k.error?.message || 'erro desconhecido'}). Exporte o 3MF para não perder o trabalho.`,
  }[k.mode];
  const noCopy = k.on && k.backupError ? ' A cópia da cena anterior não coube no navegador: Ctrl+Z ainda volta, mas só até fechar a aba.' : '';
  $('save-state').textContent = text + noCopy;
  $('save-state').classList.toggle('warn', k.on && (k.mode === 'error' || k.mode === 'other' || !!noCopy));
  $('prev-scene').hidden = !k.backup;
  if (k.backup) $('prev-text').textContent = `Cena anterior guardada: ${friendlyBase(k.backup.name, 1)}, ${pl(k.backup.count, 'peça', 'peças')}, ${when(k.backup.at)}.`;
}

$('keep-scene').addEventListener('change', async (e) => {
  const on = e.target.checked;
  if (!on && keeper.info.backup) {
    const go = await ask({
      title: 'Parar de guardar a cena',
      text: 'A cena guardada e a cena anterior serão apagadas deste navegador e não dá para recuperar. A cena aberta agora continua na tela.',
      buttons: [{ value: 'quiet', label: 'Cancelar', kind: 'quiet' }, { value: 'go', label: 'Parar e apagar', kind: 'primary' }],
    });
    if (go !== 'go') { e.target.checked = true; return; }
  }
  await keeper.setOn(on);
  status(on ? 'A cena passa a ser guardada neste navegador.' : 'A cena não é mais guardada, e o que estava guardado foi apagado.');
});

$('btn-prev-open').addEventListener('click', () => busy('Abrindo a cena anterior', async () => {
  openTool(null);
  const s = await keeper.swapBackup();
  if (!s) return;
  importReport = null;
  renderImportReport();
  viewer.frame(state.parts);
  status(`Cena anterior de volta: ${pl(s.parts.length, 'peça', 'peças')}.${keeper.info.backup ? ' A que estava aberta ficou guardada no lugar dela.' : ''}`);
}));
$('btn-prev-drop').addEventListener('click', async () => {
  const go = await ask({
    title: 'Apagar a cena anterior',
    text: `${$('prev-text').textContent} Apagar de vez? Não dá para recuperar.`,
    buttons: [{ value: 'quiet', label: 'Cancelar', kind: 'quiet' }, { value: 'go', label: 'Apagar', kind: 'primary' }],
  });
  if (go !== 'go') return;
  await keeper.forgetBackup();
  status('Cena anterior apagada deste navegador.');
});

$('btn-reset').addEventListener('click', async () => {
  const has = state.parts.length > 0, saves = keeper.on && !['off', 'other', 'error'].includes(keeper.info.mode);
  const go = await ask({
    title: 'Resetar tudo',
    text: `${has ? `A cena tem ${pl(state.parts.length, 'peça', 'peças')} e vai ficar vazia. ${saves ? 'Uma cópia fica guardada em "Cena anterior", no painel Arquivo.' : 'Ela NÃO está sendo guardada: exporte antes se quiser ficar com ela.'}` : 'A cena já está vazia.'}\n`
      + 'Resetar tudo também volta impressora, pinos, contorno e as outras opções ao padrão e recarrega a página.',
    buttons: [{ value: 'quiet', label: 'Cancelar', kind: 'quiet' }, ...(has ? [{ value: 'scene', label: 'Só a cena', kind: 'ghost' }] : []), { value: 'all', label: 'Resetar tudo', kind: 'primary' }],
  });
  if (go !== 'scene' && go !== 'all') return;
  await busy('Resetando', async () => {
    openTool(null);
    // Sem cópia guardada não apaga nada calado
    if (has && saves && !await keeper.backup()) throw new Error('Não consegui guardar a cópia da cena, então nada foi apagado. Exporte o 3MF e tente de novo.');
    importReport = null;
    renderImportReport();
    hideNotice();
    state.selected.clear();
    if (has) commit({ parts: [], name: 'modelo', filaments: PALETTE.slice(0, 4).map((color) => ({ color, auto: true })), nextJoint: 1, extraPlates: 0 });
    await keeper.flush();
    if (go === 'all') {
      if (!query.has('teste')) for (const k of Object.keys(localStorage)) if (k.startsWith('parte3d.')) localStorage.removeItem(k);
      location.reload();
      return;
    }
    status(`Cena vazia.${saves ? ' A anterior está guardada no painel Arquivo;' : ''} Ctrl+Z desfaz.`);
  });
});

// Acesso pelo console do navegador, para depuração e testes manuais
window.__parte3d = { state, viewer, printer, run };
// Contorno em andamento (para testar o fluxo sem desenhar o traço com o mouse)
Object.defineProperty(window.__parte3d, 'contour', { get: () => contour });
window.__parte3d.joints = joints;
window.__parte3d.keeper = keeper;

updatePaintMode();
showPrinter();
touch();
viewer.frame();

// Cena guardada da última vez: abre sozinha (com aviso, e perguntando antes se da outra vez a aba caiu no meio)
keeper.start({
  beforeLoad: (k) => status(`Abrindo a cena guardada (${pl(k.count, 'peça', 'peças')})…`),
  askCrashed: (k, prev) => ask({
    title: 'A cena guardada não terminou de abrir',
    text: `Da última vez a página fechou enquanto abria "${k.name}" (${pl(k.count, 'peça', 'peças')}, ${fmtMB(k.bytes)}), talvez por falta de memória. Tento abrir de novo?\n`
      + `Se começar vazio, ela fica em "Cena anterior", no painel Arquivo${prev ? `, no lugar de "${prev.name}"` : ''}.`,
    buttons: [{ value: 'quiet', label: 'Começar vazio', kind: 'ghost' }, { value: 'open', label: 'Tentar abrir', kind: 'primary' }],
  }),
}).then((k) => {
  if (!k) return;
  if (k.error) { status('Não consegui abrir a cena guardada neste navegador. Abra o arquivo de novo; a próxima cena toma o lugar dela.', true); return; }
  viewer.frame(state.parts);
  status(`Cena guardada ${when(k.at)} aberta de novo: ${pl(k.count, 'peça', 'peças')}. Para começar do zero, "Resetar tudo" no painel Arquivo.`);
});
