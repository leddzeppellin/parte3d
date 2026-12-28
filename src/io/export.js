// Exportação: STL binário (soltos em .zip) e 3MF com todas as peças distribuídas na mesa.
import { zipSync, strToU8 } from 'fflate';
import { bbox } from '../geo/mesh.js';
import { plateCenter, plateIndexAt } from '../geo/transform.js';
import { paintStrings } from './painttree.js';

export function download(name, data, mime) {
  const blob = data instanceof Blob ? data : new Blob([data], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

const safe = (s) => s.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'peca';

/** STL binário com a peça apoiada em Z=0. */
export function toSTL(part) {
  const { positions: p, indices: ix } = part;
  const b = bbox(p);
  const nTri = ix.length / 3;
  const buf = new ArrayBuffer(84 + nTri * 50);
  const dv = new DataView(buf);
  const header = 'Parte3D';
  for (let i = 0; i < header.length; i++) dv.setUint8(i, header.charCodeAt(i));
  dv.setUint32(80, nTri, true);
  let o = 84;
  for (let t = 0; t < nTri; t++) {
    const v = [0, 1, 2].map((k) => {
      const i = ix[t * 3 + k] * 3;
      return [p[i] - b.min[0], p[i + 1] - b.min[1], p[i + 2] - b.min[2]];
    });
    const u = [v[1][0] - v[0][0], v[1][1] - v[0][1], v[1][2] - v[0][2]];
    const w = [v[2][0] - v[0][0], v[2][1] - v[0][1], v[2][2] - v[0][2]];
    let n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const len = Math.hypot(...n) || 1;
    n = n.map((x) => x / len);
    for (const x of n) { dv.setFloat32(o, x, true); o += 4; }
    for (const vv of v) for (const x of vv) { dv.setFloat32(o, x, true); o += 4; }
    dv.setUint16(o, 0, true); o += 2;
  }
  return new Uint8Array(buf);
}

export function exportSTLZip(parts, baseName) {
  const files = {};
  const used = new Set();
  parts.forEach((part, i) => {
    let n = `${String(i + 1).padStart(2, '0')}_${safe(part.name)}.stl`;
    while (used.has(n)) n = n.replace(/\.stl$/, '_.stl');
    used.add(n);
    files[n] = toSTL(part);
  });
  download(`${safe(baseName)}_pecas.zip`, zipSync(files, { level: 6 }), 'application/zip');
}

/**
 * Distribui as peças em mesas (algoritmo de prateleiras). Peças que não cabem
 * na mesa vão para uma mesa própria. Mesas extras ficam lado a lado em X.
 */
export function layoutOnBeds(parts, bed, gap = 5) {
  const items = parts.map((part, i) => {
    const b = bbox(part.positions);
    return { i, b, w: b.size[0], d: b.size[1] };
  }).sort((a, c) => c.d - a.d);
  const placements = new Array(parts.length);
  let plate = 0, x = gap, y = gap, rowH = 0;
  const plateOffset = (k) => k * (bed[0] + 40);
  for (const it of items) {
    if (x + it.w + gap > bed[0] && x > gap) { x = gap; y += rowH + gap; rowH = 0; }
    if (y + it.d + gap > bed[1] && y > gap) { plate++; x = gap; y = gap; rowH = 0; }
    placements[it.i] = {
      dx: plateOffset(plate) + x - it.b.min[0],
      dy: y - it.b.min[1],
      dz: -it.b.min[2],
      plate,
    };
    x += it.w + gap;
    rowH = Math.max(rowH, it.d);
  }
  return { placements, plates: plate + 1 };
}

export function export3MF(parts, filaments, bed, baseName) {
  const { bytes, plates } = build3MF(parts, filaments, bed, baseName);
  download(`${safe(baseName)}_pecas.3mf`, bytes, 'model/3mf');
  return plates;
}

/** Monta o 3MF em memória (separado do download para poder testar). */
export function build3MF(parts, filaments, bed, baseName) {
  const { placements, plates } = layoutOnBeds(parts, bed);
  const colors = filaments.map((f) => f.color.toUpperCase() + 'FF');
  let objects = '';
  let items = '';
  parts.forEach((part, k) => {
    const id = k + 2; // id 1 = basematerials
    const { positions: p, indices: ix } = part;
    const pl = placements[k];
    let verts = '';
    for (let i = 0; i < p.length; i += 3) {
      verts += `<vertex x="${fmt(p[i])}" y="${fmt(p[i + 1])}" z="${fmt(p[i + 2])}"/>`;
    }
    let tris = '';
    for (let i = 0; i < ix.length; i += 3) tris += `<triangle v1="${ix[i]}" v2="${ix[i + 1]}" v3="${ix[i + 2]}"/>`;
    const pindex = Math.min(Math.max(0, (part.filament || 1) - 1), colors.length - 1);
    objects += `<object id="${id}" name="${xml(part.name)}" type="model" pid="1" pindex="${pindex}"><mesh><vertices>${verts}</vertices><triangles>${tris}</triangles></mesh></object>\n`;
    items += `<item objectid="${id}" transform="1 0 0 0 1 0 0 0 1 ${fmt(pl.dx)} ${fmt(pl.dy)} ${fmt(pl.dz)}" printable="1"/>\n`;
  });
  const bases = colors.map((c, i) => `<base name="Filamento ${i + 1}" displaycolor="${c}"/>`).join('');
  const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="pt-BR" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
<metadata name="Application">Parte3D</metadata>
<metadata name="Title">${xml(baseName)}</metadata>
<resources>
<basematerials id="1">${bases}</basematerials>
${objects}</resources>
<build>
${items}</build>
</model>`;
  const files = {
    '[Content_Types].xml': strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>`),
    '_rels/.rels': strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`),
    '3D/3dmodel.model': strToU8(model),
  };
  return { bytes: zipSync(files, { level: 1 }), plates }; // nível 1: 2,5× mais rápido, arquivo ~12% maior
}

// --- 3MF no formato do Bambu Studio / OrcaSlicer ----------------------------------

/**
 * Mesa de cada peça. Se as peças já estão dentro das mesas da cena (grade de plateCenter, como deixam
 * "Organizar", "Dividir por cor" e o arrastar), mantém essas mesas e posições; senão distribui de novo (layoutOnBeds) na área útil (mesa menos a margem).
 * Devolve [{ plate, dx, dy, dz }] com o deslocamento até as coordenadas da mesa (origem no canto).
 */
export function platePlacements(parts, bed, margin = 0) {
  const tol = 1e-3;
  const boxes = parts.map((p) => bbox(p.positions));
  const scene = boxes.map((b) => {
    const k = plateIndexAt((b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, bed);
    if (k < 0) return null;
    const [cx, cy] = plateCenter(k, bed);
    const x0 = cx - bed[0] / 2, y0 = cy - bed[1] / 2;
    const fits = b.min[0] >= x0 - tol && b.max[0] <= x0 + bed[0] + tol
      && b.min[1] >= y0 - tol && b.max[1] <= y0 + bed[1] + tol;
    return fits ? { plate: k, dx: -x0, dy: -y0, dz: -b.min[2] } : null;
  });
  if (scene.every(Boolean)) {
    // Peças da mesma mesa descem juntas (pela mais baixa), para não desmontar um conjunto montado
    const floor = new Map();
    scene.forEach((s, i) => floor.set(s.plate, Math.min(floor.get(s.plate) ?? Infinity, boxes[i].min[2])));
    // Mesas vazias no meio são removidas (renumera na ordem)
    const used = [...new Set(scene.map((s) => s.plate))].sort((a, b) => a - b);
    return {
      placements: scene.map((s) => ({ ...s, dz: -floor.get(s.plate), plate: used.indexOf(s.plate) })),
      plates: used.length,
      kept: true,
    };
  }
  const usable = bed.map((v) => Math.max(v - margin * 2, 1));
  const { placements, plates } = layoutOnBeds(parts, usable);
  return {
    placements: placements.map((p) => ({ plate: p.plate, dx: p.dx - p.plate * (usable[0] + 40) + margin, dy: p.dy + margin, dz: p.dz })),
    plates,
    kept: false,
  };
}

/** Origem (canto) da mesa `i` no Bambu/Orca: grade com ceil(√n) colunas, 20% de vão. */
export function bambuPlateOrigin(i, n, bed) {
  const cols = Math.max(1, Math.ceil(Math.sqrt(n) - 1e-9));
  return [(i % cols) * bed[0] * 1.2, -Math.floor(i / cols) * bed[1] * 1.2];
}

/**
 * 3MF de projeto do Bambu Studio / OrcaSlicer: cada peça vira um objeto (malha em
 * 3D/Objects/), com o filamento em Metadata/model_settings.config, a mesa de cada uma e as cores
 * em Metadata/project_settings.config. A pintura vai em `paint_color` por triângulo.
 */
export function buildBambu3MF(parts, filaments, bed, baseName, margin = 0, profile = {}) {
  const { placements, plates, kept } = platePlacements(parts, bed, margin);
  const files = {};
  let objects = '', items = '', rels = '', objCfg = '';
  const plateItems = Array.from({ length: plates }, () => []);
  let painted = 0;
  parts.forEach((part, k) => {
    // O id da malha precisa ser único no projeto inteiro (como o Bambu Studio grava): com id 1 em todos os
    // arquivos de malha, o Bambu Studio 2.9 troca as malhas entre as peças ao abrir
    const objId = k + 1, meshId = objId;
    const path = `3D/Objects/object_${objId}.model`;
    const { positions: p, indices: ix } = part;
    const fil = Math.min(Math.max(1, part.filament || 1), Math.max(1, filaments.length));
    const b = bbox(p);
    // Malha local: centrada em X/Y, apoiada em Z = 0 (como o Bambu grava)
    const cx = (b.min[0] + b.max[0]) / 2, cy = (b.min[1] + b.max[1]) / 2, cz = b.min[2];
    const pl = placements[k];
    const [ox, oy] = bambuPlateOrigin(pl.plate, plates, bed);
    const tx = cx + pl.dx + ox, ty = cy + pl.dy + oy, tz = cz + pl.dz;
    const strings = part.paint ? paintStrings(p, ix, part.paint, fil) : null;
    const verts = [];
    for (let i = 0; i < p.length; i += 3) verts.push(`<vertex x="${fmt(p[i] - cx)}" y="${fmt(p[i + 1] - cy)}" z="${fmt(p[i + 2] - cz)}"/>`);
    const tris = [];
    for (let i = 0, t = 0; i < ix.length; i += 3, t++) {
      const s = strings?.[t];
      if (s) painted++;
      tris.push(`<triangle v1="${ix[i]}" v2="${ix[i + 1]}" v3="${ix[i + 2]}"${s ? ` paint_color="${s}"` : ''}/>`);
    }
    files[path] = strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" requiredextensions="p">
 <metadata name="BambuStudio:3mfVersion">1</metadata>
 <resources>
  <object id="${meshId}" p:UUID="${uuid(objId, 1)}" type="model">
   <mesh>
    <vertices>
${verts.join('\n')}
    </vertices>
    <triangles>
${tris.join('\n')}
    </triangles>
   </mesh>
  </object>
 </resources>
 <build/>
</model>`);
    const topId = parts.length + objId; // ids dos objetos principais depois dos das malhas
    objects += `  <object id="${topId}" p:UUID="${uuid(objId, 0)}" type="model">
   <components>
    <component p:path="/${path}" objectid="${meshId}" p:UUID="${uuid(objId, 2)}" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>
   </components>
  </object>\n`;
    items += `  <item objectid="${topId}" p:UUID="${uuid(objId, 3)}" transform="1 0 0 0 1 0 0 0 1 ${fmt(tx)} ${fmt(ty)} ${fmt(tz)}" printable="1"/>\n`;
    rels += ` <Relationship Target="/${path}" Id="rel-${objId}" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>\n`;
    const name = xml(part.name);
    objCfg += `  <object id="${topId}">
    <metadata key="name" value="${name}"/>
    <metadata key="extruder" value="${fil}"/>
    <part id="${meshId}" subtype="normal_part">
      <metadata key="name" value="${name}"/>
      <metadata key="matrix" value="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"/>
      <metadata key="extruder" value="${fil}"/>
    </part>
  </object>\n`;
    plateItems[pl.plate].push(topId);
  });
  let identify = 100;
  const platesCfg = plateItems.map((ids, i) => `  <plate>
    <metadata key="plater_id" value="${i + 1}"/>
    <metadata key="plater_name" value=""/>
    <metadata key="locked" value="false"/>
${ids.map((id) => `    <model_instance>
      <metadata key="object_id" value="${id}"/>
      <metadata key="instance_id" value="0"/>
      <metadata key="identify_id" value="${identify++}"/>
    </model_instance>`).join('\n')}
  </plate>`).join('\n');

  files['3D/3dmodel.model'] = strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" requiredextensions="p">
 <metadata name="Application">${BAMBU_APP}</metadata>
 <metadata name="BambuStudio:3mfVersion">1</metadata>
 <metadata name="Title">${xml(baseName)}</metadata>
 <resources>
${objects} </resources>
 <build p:UUID="${uuid(0, 4)}">
${items} </build>
</model>`);
  files['3D/_rels/3dmodel.model.rels'] = strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${rels}</Relationships>`);
  files['Metadata/model_settings.config'] = strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<config>
${objCfg}${platesCfg}
</config>`);
  files['Metadata/project_settings.config'] = strToU8(JSON.stringify(projectSettings(filaments, bed, profile), null, 4));
  files['[Content_Types].xml'] = strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
 <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
 <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
 <Default Extension="config" ContentType="text/xml"/>
</Types>`);
  files['_rels/.rels'] = strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
 <Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>`);
  return { bytes: zipSync(files, { level: 1 }), plates, kept, painted };
}

export function exportBambu3MF(parts, filaments, bed, baseName, margin, profile) {
  const r = buildBambu3MF(parts, filaments, bed, baseName, margin, profile);
  download(`${safe(baseName)}_bambu.3mf`, r.bytes, 'model/3mf');
  return r;
}

// O Bambu Studio e o OrcaSlicer só leem as configurações do projeto (cores, filamento por
// objeto, mesas) quando o arquivo se identifica como gravado pelo Bambu Studio.
const BAMBU_APP = 'BambuStudio-02.00.00.00';

/**
 * Só o necessário: cores, tipo e densidade dos filamentos, o tamanho da mesa (sem ele o slicer usa uma mesa
 * padrão de 200 mm e empurra as peças) e nomes para os perfis. O slicer completa o resto com o perfil atual.
 * Sem os nomes, o Bambu Studio avisa de uma "predefinição personalizada" de nome vazio; sem a densidade, o peso
 * do fatiamento dá 0 g. Nomes de perfil de sistema (ex.: "Bambu Lab A1 mini 0.4 nozzle") tiram o aviso, mas fazem
 * o slicer trocar a mesa do arquivo pela da impressora: por isso os nomes são do Parte3D.
 * `profile`: { printer: nome da impressora no app, material: 'PLA'..., density: g/cm³ }.
 */
function projectSettings(filaments, bed, profile = {}) {
  const n = Math.max(1, filaments.length);
  const list = (v) => Array.from({ length: n }, () => v);
  const material = profile.material || 'PLA';
  const printer = profile.printer ? `Parte3D · ${profile.printer}` : 'Parte3D';
  return {
    printer_settings_id: printer,
    print_settings_id: printer,
    filament_settings_id: list(`Parte3D ${material}`),
    filament_colour: filaments.map((f) => f.color.toUpperCase()),
    filament_type: list(material),
    filament_density: list(fmt(profile.density || 1.24)),
    printable_area: ['0x0', `${fmt(bed[0])}x0`, `${fmt(bed[0])}x${fmt(bed[1])}`, `0x${fmt(bed[1])}`],
    printable_height: fmt(bed[2] || 250),
    // O Orca-Flashforge (Flash Studio) completa o que falta com extrusora relativa ligada e, sem "G92 E0"
    // na troca de camada, mostra erro ao abrir. Zerar a extrusora antes de cada camada não muda a impressão.
    before_layer_change_gcode: ';BEFORE_LAYER_CHANGE\nG92 E0',
    // Sem isto o slicer usa o padrão genérico, com 1 volta de saia a ~10 mm da peça: numa peça quase do tamanho da mesa
    // ela sai da placa ("caminho do G-code ultrapassa os limites"). Os perfis da Flashforge e da Bambu também usam 0.
    // A borda (brim) não precisa: o slicer recorta no limite da mesa.
    skirt_loops: '0',
    from: 'project',
    name: 'project_settings',
  };
}

// Mesmos sufixos de UUID que o Bambu Studio grava (objeto, malha, componente, item, build)
const UUID_SUFFIX = ['-61cb-4c03-9d28-80fed5dfa1dc', '-81cb-4c03-9d28-80fed5dfa1dc', '-b206-40ff-9872-83e8017abed1', '-b1ec-4553-aec9-835e5b724bb4', '-22b5-4d84-8835-1976022ea369'];
const uuid = (obj, kind) => {
  const hex = obj.toString(16);
  const head = kind === 1 || kind === 2 ? hex.padStart(4, '0') + '0000' : hex.padStart(8, '0');
  return head + UUID_SUFFIX[kind];
};

const fmt = (n) => (Math.round(n * 10000) / 10000).toString();
const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
