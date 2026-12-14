// Exportação: STL binário (soltos em .zip) e 3MF com todas as peças distribuídas na mesa.
import { zipSync, strToU8 } from 'fflate';
import { bbox } from '../geo/mesh.js';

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
  return { bytes: zipSync(files, { level: 6 }), plates };
}

const fmt = (n) => (Math.round(n * 10000) / 10000).toString();
const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
