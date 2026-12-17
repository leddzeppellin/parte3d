// Abre arquivos STL, OBJ e 3MF e devolve peças no formato interno.
//
// Resultado: { parts: [{ name, positions, indices, filament, paint }], colors: ['#rrggbb', ...] | null }
// `colors[i]` é a cor do filamento i+1 informada pelo arquivo (quando existir).
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { weld } from '../geo/mesh.js';
import { load3MF } from './threemf.js';

export async function loadFile(file) {
  const ext = file.name.includes('.') ? file.name.split('.').pop().toLowerCase() : '';
  const base = file.name.replace(/\.[^.]+$/, '');
  let r;
  if (ext === 'stl') r = loadSTL(await file.arrayBuffer(), base);
  else if (ext === 'obj') r = loadOBJ(await file.text(), base);
  else if (ext === '3mf') r = load3MF(await file.arrayBuffer(), base);
  else {
    const err = new Error(`Formato não suportado: ${ext ? '.' + ext : 'arquivo sem extensão'}`);
    err.kind = 'format';
    throw err;
  }
  if (!r.parts.length || r.parts.every((p) => !p.indices?.length)) throw new Error('Nenhuma geometria encontrada no arquivo.');
  return r;
}

const MB = 1024 * 1024;
/** Arquivo a partir do qual vale avisar que abrir precisa de bastante memória. */
export const BIG_FILE = 15 * MB;
const fmtMB = (bytes) => `${(bytes / MB).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB`;

/** Aviso (sem bloquear) antes de abrir um arquivo grande; null se o arquivo é pequeno. */
export function memoryHint(file) {
  if (!file?.size || file.size <= BIG_FILE) return null;
  return `${file.name} tem ${fmtMB(file.size)}: abrir pode levar mais de 1 minuto e precisa de bastante memória. `
    + 'Se estiver no celular ou com muitas abas abertas, prefira um computador.';
}

/**
 * Explica uma falha ao abrir arquivo: causa provável e o que tentar. Devolve { kind, text }, com kind
 * 'format' (não é STL/3MF/OBJ), 'memory' (faltou memória), 'corrupt' (arquivo estragado) ou 'other'.
 */
export function explainImportError(err, file = {}) {
  const msg = String(err?.message || err || 'erro desconhecido');
  const name = file.name || 'o arquivo';
  const size = file.size ? ` (${fmtMB(file.size)})` : '';
  const kept = ' A cena que estava aberta não foi alterada.';
  if (err?.kind === 'format' || /^Formato não suportado/.test(msg)) {
    return { kind: 'format', text: `${name}: formato não suportado. O Parte3D abre arquivos STL, 3MF e OBJ.${kept}` };
  }
  if (err?.fatal || err instanceof RangeError
    || /memory|memória|Aborted|allocation|Invalid array length|Invalid typed array length|call stack|Out of/i.test(msg)) {
    return {
      kind: 'memory',
      text: `Faltou memória para abrir ${name}${size}. Arquivos grandes ou com pintura multicor precisam de bastante memória: `
        + `feche outras abas e tente de novo, de preferência num computador (no celular costuma não caber).${kept}`,
    };
  }
  if (/zip|invalid|unexpected|EOF|end of|corrupt|parse|XML|Nenhuma geometria|malformed|compression|block type/i.test(msg)) {
    return {
      kind: 'corrupt',
      text: `Não consegui ler ${name}: o arquivo parece corrompido, incompleto ou sem malha. Baixe de novo ou salve outra vez no slicer. `
        + `(Detalhe: ${msg})${kept}`,
    };
  }
  return { kind: 'other', text: `Não consegui abrir ${name}: ${msg}.${kept}` };
}

function loadSTL(buffer, name) {
  const geo = new STLLoader().parse(buffer);
  const flat = geo.getAttribute('position').array;
  const mesh = weld(flat);
  return { parts: [{ name, ...mesh, filament: 1, paint: null }], colors: null };
}

function loadOBJ(text, name) {
  const group = new OBJLoader().parse(text);
  const parts = [];
  const matIds = new Map(); // nome do material -> filamento
  const matColor = (mat) => (mat && mat.color ? '#' + mat.color.getHexString() : null);
  const colors = [];
  const filamentFor = (mat) => {
    const key = mat?.name || '(padrão)';
    if (!matIds.has(key)) {
      matIds.set(key, matIds.size + 1);
      colors.push(matColor(mat));
    }
    return matIds.get(key);
  };

  group.traverse((obj) => {
    if (!obj.isMesh) return;
    obj.updateMatrixWorld(true);
    const geo = obj.geometry.clone().applyMatrix4(obj.matrixWorld);
    const flat = geo.getAttribute('position').array;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    const triFil = new Uint8Array(flat.length / 9).fill(filamentFor(mats[0]));
    if (geo.groups.length > 1) {
      for (const g of geo.groups) {
        const f = filamentFor(mats[g.materialIndex] || mats[0]);
        triFil.fill(f, g.start / 3, (g.start + g.count) / 3);
      }
    }
    const distinct = new Set(triFil);
    const mesh = weld(flat);
    parts.push({
      name: obj.name || name,
      ...mesh,
      filament: triFil[0] || 1,
      paint: distinct.size > 1 ? { tris: new Float32Array(flat), fil: triFil } : null,
    });
  });
  // Materiais sem .mtl vêm brancos: nesse caso deixamos a paleta padrão decidir.
  const useful = colors.length > 1 && new Set(colors).size > 1;
  return { parts, colors: useful ? colors : null };
}
