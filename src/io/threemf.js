// Leitor de 3MF compatível com:
// - 3MF padrão (objetos, componentes, transformações, basematerials e colorgroup);
// - Extensão "production" (componentes em outros arquivos .model, usada pelo Bambu/Orca);
// - Bambu Studio / OrcaSlicer / Creality Print / Orca-Flashforge:
//     pintura `paint_color`, filamento por objeto/parte em Metadata/model_settings.config,
//     cores em Metadata/project_settings.config (filament_colour);
// - PrusaSlicer: pintura `slic3rpe:mmu_segmentation`, volumes em
//     Metadata/Slic3r_PE_model.config, cores em Metadata/Slic3r_PE.config.
// Partes do tipo modificador/negativo/bloqueador são ignoradas (não são geometria).
import { unzipSync, strFromU8 } from 'fflate';
import { decodePaint } from './paint.js';
import { transformPoints, isMirror, flipIndices, flipTris, paintAreas } from '../geo/mesh.js';

const UNIT_SCALE = { micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 };
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

export function load3MF(buffer, baseName) {
  const raw = unzipSync(new Uint8Array(buffer));
  const files = new Map();
  for (const [k, v] of Object.entries(raw)) files.set(k.replace(/^\//, '').toLowerCase(), v);
  const readText = (p) => {
    const f = files.get(p.replace(/^\//, '').toLowerCase());
    return f ? strFromU8(f) : null;
  };
  const parseXml = (txt) => new DOMParser().parseFromString(declarePrefixes(txt), 'application/xml');

  // Arquivo principal do modelo
  let mainPath = '3D/3dmodel.model';
  const rels = readText('_rels/.rels');
  if (rels) {
    const doc = parseXml(rels);
    for (const r of doc.getElementsByTagNameNS('*', 'Relationship')) {
      if ((r.getAttribute('Type') || '').endsWith('/3dmodel')) mainPath = r.getAttribute('Target');
    }
  }
  const models = new Map(); // caminho -> { doc, objects: Map(id -> elemento), resources }
  const getModel = (path) => {
    const key = path.replace(/^\//, '').toLowerCase();
    if (models.has(key)) return models.get(key);
    const txt = readText(path);
    if (!txt) throw new Error(`3MF sem o arquivo ${path}`);
    // As malhas são a maior parte do arquivo (dezenas de MB). Transformar tudo em DOM é lento,
    // então elas são recortadas do texto e lidas depois por varredura direta (parseMeshBody).
    const meshes = [];
    const light = txt.replace(/<((?:\w+:)?mesh)\b[^>]*>([\s\S]*?)<\/\1\s*>/g, (_, tag, body) => {
      meshes.push(body);
      return `<mesh data-ref="${meshes.length - 1}"/>`;
    });
    const doc = parseXml(light);
    const objects = new Map();
    for (const o of doc.getElementsByTagNameNS('*', 'object')) objects.set(o.getAttribute('id'), o);
    const m = { doc, objects, meshes, materials: readMaterials(doc) };
    models.set(key, m);
    return m;
  };
  const main = getModel(mainPath);
  const unit = main.doc.documentElement.getAttribute('unit') || 'millimeter';
  const scale = UNIT_SCALE[unit] || 1;

  // Configurações dos slicers
  const cfg = readSlicerConfig(readText, parseXml);

  // Cores do 3MF padrão viram filamentos quando o arquivo não traz cores de slicer
  const colorFil = new Map(); // '#rrggbb' -> filamento
  const colors = cfg.colors ? [...cfg.colors] : [];
  const filamentForColor = (hex) => {
    const c = normColor(hex);
    if (!c) return null;
    if (!colorFil.has(c)) {
      const existing = colors.findIndex((x) => normColor(x) === c);
      if (existing >= 0) colorFil.set(c, existing + 1);
      else { colors.push(c); colorFil.set(c, colors.length); }
    }
    return colorFil.get(c);
  };

  const parts = [];
  const build = main.doc.getElementsByTagNameNS('*', 'build')[0];
  const items = build ? [...build.getElementsByTagNameNS('*', 'item')] : [];
  let itemNo = 0;
  // Cópias: quantas vezes cada objeto aparece no <build> e quantas viraram peças (para avisar se faltou alguma)
  const copyCount = new Map();
  const copyDone = new Map();
  const copyName = new Map();
  for (const item of items) {
    const id = item.getAttribute('objectid');
    copyCount.set(id, (copyCount.get(id) || 0) + 1);
  }
  // O Bambu/Orca pode listar as cópias só nas mesas (model_instance) e gravar um <item> só no <build>: vale o maior
  for (const [id, n] of cfg.objectInstances) if (main.objects.has(id) && n > (copyCount.get(id) || 0)) copyCount.set(id, n);
  for (const item of items) {
    itemNo++;
    const topId = item.getAttribute('objectid');
    const topObj = main.objects.get(topId);
    if (!topObj) continue;
    const objName = cfg.objectName.get(topId) || topObj.getAttribute('name') || `${baseName} ${itemNo}`;
    copyName.set(topId, objName);
    let m = mul(scaleMatrix(scale), parseTransform(item.getAttribute('transform')));
    const objFil = cfg.objectExtruder.get(topId) || 1;
    // Peças negativas (texto gravado, furos do slicer): o worker as subtrai das peças normais do mesmo objeto
    const firstPart = parts.length;
    const negatives = [];

    const collect = (model, obj, matrix, partId, depth) => {
      if (depth > 16) return;
      const type = (obj.getAttribute('type') || 'model').toLowerCase();
      if (type === 'support' || type === 'other') return;
      const meshEl = firstChild(obj, 'mesh');
      if (meshEl) {
        const key = `${topId}:${partId}`;
        const subtype = cfg.partSubtype.get(key);
        if (subtype === 'negative_part') {
          for (const p of readMesh(model, obj, meshEl, matrix, 1, filamentForColor, null)) {
            negatives.push({ positions: p.positions, indices: p.indices });
          }
          return;
        }
        if (subtype && subtype !== 'normal_part') return;
        const fil = cfg.partExtruder.get(key) || objFil;
        const name = cfg.partName.get(key) || obj.getAttribute('name') || objName;
        const prusaVolumes = depth === 0 ? cfg.prusaVolumes.get(topId) : null;
        for (const p of readMesh(model, obj, meshEl, matrix, fil, filamentForColor, prusaVolumes)) {
          parts.push({ ...p, name: p.name || name, plate: cfg.objectPlate.get(topId) || null });
        }
        return;
      }
      const comps = firstChild(obj, 'components');
      if (!comps) return;
      for (const c of comps.children) {
        if (c.localName !== 'component') continue;
        const path = c.getAttributeNS('http://schemas.microsoft.com/3dmanufacturing/production/2015/06', 'path')
          || c.getAttribute('p:path');
        const target = path ? getModel(path) : model;
        const child = target.objects.get(c.getAttribute('objectid'));
        if (!child) continue;
        collect(target, child, mul(matrix, parseTransform(c.getAttribute('transform'))), c.getAttribute('objectid'), depth + 1);
      }
    };
    collect(main, topObj, m, topId, 0);
    if (negatives.length) for (let i = firstPart; i < parts.length; i++) parts[i].negatives = negatives;
    if (parts.length > firstPart) copyDone.set(topId, (copyDone.get(topId) || 0) + 1);
  }
  if (!parts.length) throw new Error('Nenhuma geometria encontrada no 3MF.');
  const copies = [...copyCount].filter(([, n]) => n > 1)
    .map(([id, count]) => ({ name: copyName.get(id) || `objeto ${id}`, count, imported: copyDone.get(id) || 0 }));
  return { parts, colors: colors.length ? colors : null, copies };
}

// ---------------------------------------------------------------------------

function readMesh(model, obj, meshEl, matrix, defaultFil, filamentForColor, prusaVolumes) {
  const raw = parseMeshBody(model.meshes[+meshEl.getAttribute('data-ref')] || '');
  const { pos, idx } = raw;
  const nTri = idx.length / 3;

  // Filamento por triângulo (antes da pintura) e strings de pintura
  const objPid = obj.getAttribute('pid');
  const objPindex = obj.getAttribute('pindex');
  const triFil = new Uint8Array(nTri).fill(defaultFil);
  const paintStr = raw.paint;
  const hasPaint = raw.hasPaint;
  if (objPid || raw.hasPid) {
    for (let t = 0; t < nTri; t++) {
      const pid = raw.pid[t] || objPid;
      if (!pid) continue;
      const pi = raw.p1[t] ?? objPindex ?? '0';
      const col = model.materials.get(pid)?.[+pi];
      const f = col ? filamentForColor(col) : null;
      if (f) triFil[t] = f;
    }
  }

  // Volumes do PrusaSlicer: um único <mesh> com faixas de triângulos por volume
  const ranges = prusaVolumes?.length ? prusaVolumes : [{ first: 0, last: nTri - 1, extruder: null, name: null, type: null }];
  const mirror = isMirror(matrix);
  const worldPos = transformPoints(pos, matrix);
  const out = [];
  for (const r of ranges) {
    if (r.type && r.type !== 'ModelPart') continue;
    const first = Math.max(0, r.first), last = Math.min(nTri - 1, r.last);
    if (last < first) continue;
    const used = new Map();
    const localPos = [];
    const localIdx = [];
    const paintTris = [];
    const paintFil = [];
    for (let t = first; t <= last; t++) {
      const base = r.extruder ?? triFil[t];
      for (let k = 0; k < 3; k++) {
        const vi = idx[t * 3 + k];
        let li = used.get(vi);
        if (li === undefined) {
          li = localPos.length / 3;
          used.set(vi, li);
          localPos.push(worldPos[vi * 3], worldPos[vi * 3 + 1], worldPos[vi * 3 + 2]);
        }
        localIdx.push(li);
      }
      const a = [pos[idx[t * 3] * 3], pos[idx[t * 3] * 3 + 1], pos[idx[t * 3] * 3 + 2]];
      const b = [pos[idx[t * 3 + 1] * 3], pos[idx[t * 3 + 1] * 3 + 1], pos[idx[t * 3 + 1] * 3 + 2]];
      const c = [pos[idx[t * 3 + 2] * 3], pos[idx[t * 3 + 2] * 3 + 1], pos[idx[t * 3 + 2] * 3 + 2]];
      if (paintStr[t]) {
        try {
          decodePaint(paintStr[t], a, b, c, (p0, p1, p2, state) => {
            paintTris.push(...p0, ...p1, ...p2);
            paintFil.push(state === 0 ? base : state);
          });
          continue;
        } catch { /* pintura inválida: usa a cor base do triângulo */ }
      }
      paintTris.push(...a, ...b, ...c);
      paintFil.push(base);
    }
    const fil = new Uint8Array(paintFil);
    const distinct = new Set(fil);
    let indices = new Uint32Array(localIdx);
    let paint = null;
    if (distinct.size > 1 || hasPaint) {
      let tris = transformPoints(new Float32Array(paintTris), matrix);
      if (mirror) tris = flipTris(tris);
      paint = distinct.size > 1 ? { tris, fil } : null;
    }
    if (mirror) indices = flipIndices(indices);
    out.push({
      name: r.name,
      positions: new Float32Array(localPos),
      indices,
      // Peça pintada: o filamento principal é o de maior área (não o padrão do objeto)
      filament: distinct.size > 1 ? dominantFilament(paint) : (fil[0] ?? r.extruder ?? defaultFil),
      paint,
    });
  }
  return out;
}

/**
 * Lê o conteúdo de um <mesh> (texto) sem DOM: vértices e triângulos com os
 * atributos que interessam (pintura e cor do 3MF padrão).
 */
export function parseMeshBody(body) {
  const pos = [];
  const reV = /<(?:\w+:)?vertex\b([^>]*)>/g;
  const rx = /(?:^|\s)x\s*=\s*"([^"]*)"/, ry = /(?:^|\s)y\s*=\s*"([^"]*)"/, rz = /(?:^|\s)z\s*=\s*"([^"]*)"/;
  const num = (attrs, re) => {
    const r = re.exec(attrs);
    return r ? parseFloat(r[1]) : 0;
  };
  let m;
  while ((m = reV.exec(body))) {
    const a = m[1];
    pos.push(num(a, rx), num(a, ry), num(a, rz));
  }
  const idx = [];
  const paint = [];
  const pid = [];
  const p1 = [];
  let hasPaint = false, hasPid = false;
  const reT = /<(?:\w+:)?triangle\b([^>]*)>/g;
  const reA = /([\w:.-]+)\s*=\s*"([^"]*)"/g;
  while ((m = reT.exec(body))) {
    const t = idx.length / 3;
    let v1 = 0, v2 = 0, v3 = 0;
    reA.lastIndex = 0;
    let a;
    while ((a = reA.exec(m[1]))) {
      switch (a[1]) {
        case 'v1': v1 = +a[2]; break;
        case 'v2': v2 = +a[2]; break;
        case 'v3': v3 = +a[2]; break;
        case 'paint_color':
        case 'slic3rpe:mmu_segmentation':
          if (a[2]) { paint[t] = a[2]; hasPaint = true; }
          break;
        case 'pid': pid[t] = a[2]; hasPid = true; break;
        case 'p1': p1[t] = a[2]; break;
        default: break;
      }
    }
    idx.push(v1, v2, v3);
  }
  return { pos: new Float32Array(pos), idx: new Uint32Array(idx), paint, pid, p1, hasPaint, hasPid };
}

function readMaterials(doc) {
  const map = new Map();
  for (const bm of doc.getElementsByTagNameNS('*', 'basematerials')) {
    map.set(bm.getAttribute('id'), [...bm.getElementsByTagNameNS('*', 'base')].map((b) => b.getAttribute('displaycolor')));
  }
  for (const cg of doc.getElementsByTagNameNS('*', 'colorgroup')) {
    map.set(cg.getAttribute('id'), [...cg.getElementsByTagNameNS('*', 'color')].map((c) => c.getAttribute('color')));
  }
  return map;
}

function readSlicerConfig(readText, parseXml) {
  const cfg = {
    colors: null,
    objectExtruder: new Map(),
    objectName: new Map(),
    objectPlate: new Map(), // Bambu/Orca: id do objeto -> número da mesa (plate)
    objectInstances: new Map(), // Bambu/Orca: id do objeto -> quantas instâncias (cópias) as mesas listam
    partExtruder: new Map(),
    partSubtype: new Map(),
    partName: new Map(),
    prusaVolumes: new Map(),
  };
  const meta = (el) => {
    const out = {};
    for (const m of el.children) {
      if (m.localName === 'metadata') out[m.getAttribute('key')] = m.getAttribute('value');
    }
    return out;
  };

  // Bambu / Orca
  const ms = readText('Metadata/model_settings.config');
  if (ms) {
    const doc = parseXml(ms);
    for (const o of doc.getElementsByTagName('object')) {
      const id = o.getAttribute('id');
      const md = meta(o);
      if (md.extruder) cfg.objectExtruder.set(id, +md.extruder);
      if (md.name) cfg.objectName.set(id, md.name);
    }
    for (const plate of doc.getElementsByTagName('plate')) {
      const pm = meta(plate);
      const num = +pm.plater_id || null;
      for (const inst of plate.getElementsByTagName('model_instance')) {
        const im = meta(inst);
        if (num && im.object_id) cfg.objectPlate.set(im.object_id, num);
        if (im.object_id) cfg.objectInstances.set(im.object_id, (cfg.objectInstances.get(im.object_id) || 0) + 1);
      }
    }
    for (const o of doc.getElementsByTagName('object')) {
      const id = o.getAttribute('id');
      for (const p of o.getElementsByTagName('part')) {
        const key = `${id}:${p.getAttribute('id')}`;
        const pm = meta(p);
        if (pm.extruder && +pm.extruder > 0) cfg.partExtruder.set(key, +pm.extruder);
        if (pm.name) cfg.partName.set(key, pm.name);
        cfg.partSubtype.set(key, p.getAttribute('subtype') || 'normal_part');
      }
    }
  }
  const ps = readText('Metadata/project_settings.config');
  if (ps) {
    try {
      const j = JSON.parse(ps);
      if (Array.isArray(j.filament_colour)) cfg.colors = j.filament_colour.map(normColor);
    } catch { /* ignora */ }
  }

  // PrusaSlicer
  const pm = readText('Metadata/Slic3r_PE_model.config');
  if (pm) {
    const doc = parseXml(pm);
    for (const o of doc.getElementsByTagName('object')) {
      const id = o.getAttribute('id');
      const om = {};
      const vols = [];
      for (const ch of o.children) {
        if (ch.localName === 'metadata' && ch.getAttribute('type') === 'object') om[ch.getAttribute('key')] = ch.getAttribute('value');
        if (ch.localName === 'volume') {
          const vm = {};
          for (const m of ch.children) if (m.localName === 'metadata') vm[m.getAttribute('key')] = m.getAttribute('value');
          vols.push({
            first: +ch.getAttribute('firstid'),
            last: +ch.getAttribute('lastid'),
            extruder: vm.extruder && +vm.extruder > 0 ? +vm.extruder : null,
            name: vm.name || null,
            type: vm.volume_type || null,
          });
        }
      }
      if (om.extruder) cfg.objectExtruder.set(id, +om.extruder);
      if (om.name) cfg.objectName.set(id, om.name);
      for (const v of vols) if (v.extruder == null && om.extruder) v.extruder = +om.extruder;
      if (vols.length) cfg.prusaVolumes.set(id, vols);
    }
  }
  const pc = readText('Metadata/Slic3r_PE.config');
  if (pc && !cfg.colors) {
    const line = (k) => pc.match(new RegExp(`^; ${k} = (.*)$`, 'm'))?.[1];
    const fc = (line('filament_colour') || '').split(';');
    const ec = (line('extruder_colour') || '').split(';');
    const n = Math.max(fc.length, ec.length);
    const cols = [];
    for (let i = 0; i < n; i++) cols.push(normColor(ec[i]) || normColor(fc[i]) || '#cccccc');
    if (cols.some((c) => c !== '#cccccc')) cfg.colors = cols;
  }
  return cfg;
}

/**
 * Declara na raiz os prefixos de namespace usados sem declaração. O Flash Studio (Orca-Flashforge) grava
 * `<slic3rpe:shape>` e `<slic3rpe:text>` no model_settings.config sem `xmlns:slic3rpe`, e o navegador então
 * recusa o XML (só lê o começo): perdia nomes, filamentos, mesas e o tipo das peças.
 */
export function declarePrefixes(txt) {
  const used = new Set();
  for (const m of txt.matchAll(/<\/?([A-Za-z_][\w.-]*):[\w.-]+|\s([A-Za-z_][\w.-]*):[\w.-]+\s*=/g)) used.add(m[1] || m[2]);
  used.delete('xml');
  used.delete('xmlns');
  const missing = [...used].filter((p) => !txt.includes(`xmlns:${p}=`));
  if (!missing.length) return txt;
  const root = txt.match(/<(?![?!])[^\s>/]+/);
  if (!root) return txt;
  const at = root.index + root[0].length;
  return txt.slice(0, at) + missing.map((p) => ` xmlns:${p}="urn:parte3d:${p}"`).join('') + txt.slice(at);
}

function normColor(c) {
  if (!c) return null;
  const m = String(c).trim().match(/^#?([0-9a-f]{6})([0-9a-f]{2})?$/i);
  return m ? '#' + m[1].toLowerCase() : null;
}

function firstChild(el, name) {
  for (const c of el.children) if (c.localName === name) return c;
  return null;
}

// Transformação 3MF "m00 m01 m02 m10 m11 m12 m20 m21 m22 m30 m31 m32" (vetor-linha)
// convertida para matriz coluna-maior (vetor-coluna), como no three.js.
function parseTransform(s) {
  if (!s) return IDENTITY.slice();
  const v = s.trim().split(/\s+/).map(Number);
  if (v.length !== 12) return IDENTITY.slice();
  return [v[0], v[1], v[2], 0, v[3], v[4], v[5], 0, v[6], v[7], v[8], 0, v[9], v[10], v[11], 1];
}

function scaleMatrix(s) {
  return [s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, 0, 0, 0, 1];
}

/** a * b (coluna-maior): aplica b primeiro, depois a. */
function mul(a, b) {
  const o = new Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
  }
  return o;
}

function dominantFilament(paint) {
  let best = 1, max = -1;
  for (const [f, a] of paintAreas(paint)) if (a > max) { max = a; best = f; }
  return best;
}
