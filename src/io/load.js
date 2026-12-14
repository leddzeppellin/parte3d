// Abre arquivos STL, OBJ e 3MF e devolve peças no formato interno.
//
// Resultado: { parts: [{ name, positions, indices, filament, paint }], colors: ['#rrggbb', ...] | null }
// `colors[i]` é a cor do filamento i+1 informada pelo arquivo (quando existir).
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { weld } from '../geo/mesh.js';
import { load3MF } from './threemf.js';

export async function loadFile(file) {
  const ext = file.name.split('.').pop().toLowerCase();
  const base = file.name.replace(/\.[^.]+$/, '');
  if (ext === 'stl') return loadSTL(await file.arrayBuffer(), base);
  if (ext === 'obj') return loadOBJ(await file.text(), base);
  if (ext === '3mf') return load3MF(await file.arrayBuffer(), base);
  throw new Error(`Formato não suportado: .${ext}`);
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
