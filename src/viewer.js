// Visualizador 3D (three.js). Eixo Z para cima, como nas impressoras.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { computeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';
import { bbox } from './geo/mesh.js';
import { gridLines, plateCenter } from './geo/transform.js';

// Brilho da peça selecionada: cinza neutro (clareia sem mudar o tom; o laranja antigo deixava o azul lilás)
const SEL_GLOW = 0x2a2a2a;

// Raio acelerado (BVH): acertar a peça com o mouse fica rápido mesmo com milhões de triângulos
THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

export class Viewer {
  constructor(container) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.setClearColor(0x0f3d3e); // Pantanal (marca CapiMaker)
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.5, 20000);
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(250, -350, 260);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x3a3f4a, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(200, -300, 500);
    this.scene.add(sun);
    const back = new THREE.DirectionalLight(0xffffff, 0.5);
    back.position.set(-300, 300, 200);
    this.scene.add(back);
    // Luz presa à câmera: garante que faces de corte viradas "para trás" não fiquem pretas
    const head = new THREE.DirectionalLight(0xffffff, 0.9);
    head.position.set(0, 0, 1);
    this.camera.add(head);
    this.scene.add(this.camera);

    this.bedGroup = new THREE.Group();
    this.scene.add(this.bedGroup);
    this.partGroup = new THREE.Group();
    this.scene.add(this.partGroup);

    this.cache = new Map(); // id da peça -> { group, base, overlay, center }
    // Espaço segurado: no modo de traçar/pintar, arrastar sobre a peça gira a vista (sem perder o traço)
    this.spaceDown = false;
    const typing = (e) => e.target?.matches?.('input, select, textarea');
    window.addEventListener('keydown', (e) => {
      if (e.code !== 'Space' || typing(e) || !this.paintHandler) return;
      e.preventDefault();
      if (!this.spaceDown) { this.spaceDown = true; this.renderer.domElement.style.cursor = 'grab'; }
    });
    window.addEventListener('keyup', (e) => {
      if (e.code !== 'Space') return;
      this.spaceDown = false;
      if (this.paintHandler) this.renderer.domElement.style.cursor = 'crosshair';
    });
    window.addEventListener('blur', () => { this.spaceDown = false; });
    this.explode = 0;
    this.sceneCenter = new THREE.Vector3();
    this.pickHandler = null;
    this.partDragFn = null; // arrastar peças selecionadas na mesa
    this.dragIds = new Set();
    this.dragOffset = new THREE.Vector3();
    // Giro com os anéis (prévia: as peças `rotIds` giram `rotQ` em torno de `rotPivot`, só na tela)
    this.rotIds = new Set();
    this.rotQ = new THREE.Quaternion();
    this.rotPivot = new THREE.Vector3();
    this.rotGroup = new THREE.Group();
    this.rotGroup.visible = false;
    this.scene.add(this.rotGroup);
    this.rotateFn = null;
    this.gridStep = 10;
    this.plateCount = 1; // mesas desenhadas (grade de plateCenter)
    this.activePlate = -1; // mesa em destaque (-1 = todas)
    this.anim = null; // animação do corte: { start, ms, offsets: Map(id -> Vector3) }
    // Números das peças (etiquetas HTML por cima da tela, iguais aos da lista)
    this.labelLayer = document.createElement('div');
    this.labelLayer.className = 'part-labels';
    container.appendChild(this.labelLayer);
    this.showLabels = true;

    this.planeMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ color: 0xf28c28, transparent: true, opacity: 0.28, side: THREE.DoubleSide, depthWrite: false }),
    );
    const edge = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.PlaneGeometry(1, 1)),
      new THREE.LineBasicMaterial({ color: 0xf28c28 }),
    );
    this.planeMesh.add(edge);
    this.planeMesh.visible = false;
    this.scene.add(this.planeMesh);

    this.setupPicking();
    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    const loop = () => {
      if (this.disposed) return;
      this.controls.update();
      if (this.anim) this.applyExplode();
      this.renderer.render(this.scene, this.camera);
      this.updateLabels();
      requestAnimationFrame(loop);
    };
    loop();
  }

  resize() {
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /**
   * Desenha as mesas (grade de plateCenter: a mesa 0 centrada na origem), cada uma com seu número e a grade de
   * encaixe. A mesa ativa fica mais clara e com o volume de impressão; sem mesa ativa, todas mostram o volume.
   */
  setBed([x, y, z]) {
    this.bed = [x, y, z];
    this.bedGroup.traverse((o) => { o.geometry?.dispose(); o.material?.map?.dispose(); o.material?.dispose(); });
    this.bedGroup.clear();
    const step = this.gridStep > 0 ? this.gridStep : 10;
    // Linhas da grade (iguais em toda mesa; cada mesa usa uma cópia deslocada)
    const pos = [];
    const strong = [];
    for (const gx of gridLines(x / 2, step)) (Math.abs(gx) < 1e-9 ? strong : pos).push(gx, -y / 2, 0, gx, y / 2, 0);
    for (const gy of gridLines(y / 2, step)) (Math.abs(gy) < 1e-9 ? strong : pos).push(-x / 2, gy, 0, x / 2, gy, 0);
    const lines = [[pos, 0x2c5d5d], [strong, 0x3f7674]].map(([arr, color]) => {
      const lg = new THREE.BufferGeometry();
      lg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(arr), 3));
      return [lg, new THREE.LineBasicMaterial({ color })];
    });
    const plateGeo = new THREE.PlaneGeometry(x, y);
    const boxGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(x, y, z));
    const n = Math.max(1, this.plateCount);
    const many = n > 1;
    for (let k = 0; k < n; k++) {
      const [cx, cy] = plateCenter(k, this.bed);
      const active = this.activePlate === k;
      const g = new THREE.Group();
      g.position.set(cx, cy, 0);
      const plate = new THREE.Mesh(plateGeo, new THREE.MeshStandardMaterial({ color: active ? 0x2a5354 : 0x214849, roughness: 0.95 }));
      plate.position.z = -0.05;
      plate.userData.plate = k;
      g.add(plate);
      for (const [lg, mat] of lines) g.add(new THREE.LineSegments(lg, mat));
      if (active || this.activePlate < 0) {
        const box = new THREE.LineSegments(boxGeo, new THREE.LineBasicMaterial({
          color: active ? 0x2ec4b6 : 0x5d8f8c, transparent: true, opacity: active ? 0.7 : 0.55,
        }));
        box.position.z = z / 2;
        g.add(box);
      }
      if (many) g.add(this.plateNumber(k + 1, x, y, active));
      this.bedGroup.add(g);
    }
  }

  /** Número grande deitado no canto de trás à direita da mesa (o último a receber peças ao organizar). */
  plateNumber(num, x, y, active) {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const ctx = c.getContext('2d');
    ctx.fillStyle = active ? 'rgba(242,140,40,0.95)' : 'rgba(255,255,255,0.5)';
    ctx.font = 'bold 104px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(num), 64, 70);
    const tex = new THREE.CanvasTexture(c);
    const size = Math.min(x, y) * 0.3;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
    m.position.set(x / 2 - size * 0.6, y / 2 - size * 0.6, 0.02);
    m.userData.plateNumber = num;
    return m;
  }

  /** Quantas mesas desenhar e qual destacar (-1 = nenhuma: vista de todas). */
  setPlates(count, active = -1) {
    if (count === this.plateCount && active === this.activePlate) return;
    this.plateCount = Math.max(1, count);
    this.activePlate = active;
    if (this.bed) this.setBed(this.bed);
  }

  /** Enquadra a mesa `k` inteira. */
  framePlate(k) {
    const [cx, cy] = plateCenter(k, this.bed);
    const [x, y, z] = this.bed;
    this.frameBox([cx - x / 2, cy - y / 2, 0], [cx + x / 2, cy + y / 2, z * 0.4]);
  }

  /** Enquadra todas as mesas desenhadas. */
  frameAllPlates() {
    const min = [Infinity, Infinity, 0], max = [-Infinity, -Infinity, this.bed[2] * 0.4];
    for (let k = 0; k < this.plateCount; k++) {
      const [cx, cy] = plateCenter(k, this.bed);
      min[0] = Math.min(min[0], cx - this.bed[0] / 2); max[0] = Math.max(max[0], cx + this.bed[0] / 2);
      min[1] = Math.min(min[1], cy - this.bed[1] / 2); max[1] = Math.max(max[1], cy + this.bed[1] / 2);
    }
    // Quase de cima (como uma planta), para ver todas as mesas e seus números de uma vez
    this.frameBox(min, max, [0, -0.55, 1], 0.95);
  }

  buildPart(part) {
    const group = new THREE.Group();
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(part.positions, 3));
    geo.setIndex(new THREE.BufferAttribute(part.indices, 1));
    const flat = geo.toNonIndexed();
    flat.computeVertexNormals();
    geo.dispose();
    const base = new THREE.Mesh(flat, new THREE.MeshStandardMaterial({ roughness: 0.6, metalness: 0.05 }));
    base.userData.partId = part.id;
    group.add(base);

    let overlay = null;
    if (part.paint) {
      const pg = new THREE.BufferGeometry();
      pg.setAttribute('position', new THREE.BufferAttribute(part.paint.tris, 3));
      pg.setAttribute('color', new THREE.BufferAttribute(new Float32Array(part.paint.tris.length), 3));
      pg.computeVertexNormals();
      overlay = new THREE.Mesh(pg, new THREE.MeshStandardMaterial({
        vertexColors: true, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
      }));
      overlay.userData.partId = part.id;
      group.add(overlay);
    }
    const b = bbox(part.positions);
    const center = new THREE.Vector3((b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2);
    // Ponto da etiqueta: centro em X/Y, no topo da peça
    const top = new THREE.Vector3(center.x, center.y, b.max[2]);
    const label = document.createElement('span');
    label.className = 'part-label';
    label.addEventListener('click', (e) => { e.stopPropagation(); this.pickHandler?.(part.id, e.ctrlKey || e.metaKey || e.shiftKey); });
    this.labelLayer.appendChild(label);
    return { group, base, overlay, center, top, label, paintKey: null };
  }

  /** Sincroniza a cena com a lista de peças. */
  setParts(parts, filaments, selected) {
    const ids = new Set(parts.map((p) => p.id));
    for (const [id, entry] of this.cache) {
      if (!ids.has(id)) {
        this.partGroup.remove(entry.group);
        entry.label.remove();
        entry.group.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
        this.cache.delete(id);
      }
    }
    const colorOf = (f) => new THREE.Color(filaments[(f || 1) - 1]?.color || '#cccccc');
    const paintKey = filaments.map((f) => f.color).join();
    parts.forEach((part, k) => {
      let entry = this.cache.get(part.id);
      if (!entry) {
        entry = this.buildPart(part);
        this.cache.set(part.id, entry);
        this.partGroup.add(entry.group);
      }
      entry.group.visible = !part.hidden;
      const sel = selected.has(part.id);
      entry.label.textContent = String(k + 1);
      entry.label.title = part.name;
      entry.label.classList.toggle('sel', sel);
      // Com cores por face (prévia do Propor partes) a cor do material fica branca, para não tingir
      if (entry.faceColors) entry.base.material.color.set(0xffffff);
      else entry.base.material.color.copy(colorOf(part.filament));
      entry.base.material.emissive.set(sel ? SEL_GLOW : 0x000000);
      if (entry.overlay && part.paint) {
        entry.overlay.material.emissive.set(sel ? SEL_GLOW : 0x000000);
        if (entry.paintKey !== paintKey) {
          const col = entry.overlay.geometry.getAttribute('color');
          const a = col.array;
          const table = filaments.map((_, i) => colorOf(i + 1));
          const grey = new THREE.Color('#cccccc');
          const fil = part.paint.fil;
          for (let i = 0; i < fil.length; i++) {
            const c = table[fil[i] - 1] || grey;
            for (let k = 0; k < 9; k += 3) { a[i * 9 + k] = c.r; a[i * 9 + k + 1] = c.g; a[i * 9 + k + 2] = c.b; }
          }
          col.clearUpdateRanges();
          col.needsUpdate = true;
          entry.paintKey = paintKey;
        }
      }
    });
    // Centro do conjunto, usado na vista explodida
    const all = parts.filter((p) => !p.hidden).map((p) => this.cache.get(p.id).center);
    this.sceneCenter.set(0, 0, 0);
    if (all.length) {
      all.forEach((c) => this.sceneCenter.add(c));
      this.sceneCenter.divideScalar(all.length);
    }
    this.applyExplode();
  }

  /** Para o desenho e solta a tela (usado nos testes). */
  dispose() {
    this.disposed = true;
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.labelLayer.remove();
  }

  /** Liga/desliga os números das peças na tela. */
  setLabels(on) {
    this.showLabels = on;
    this.labelLayer.hidden = !on;
    this.updateLabels();
  }

  /** Põe cada número sobre o topo da sua peça (projeção na tela; some se estiver atrás da câmera). */
  updateLabels() {
    if (!this.showLabels) return;
    const w = this.container.clientWidth, h = this.container.clientHeight;
    this.camera.updateMatrixWorld();
    const v = new THREE.Vector3();
    for (const entry of this.cache.values()) {
      const el = entry.label;
      v.copy(entry.top).add(entry.group.position).project(this.camera);
      const show = entry.group.visible && v.z < 1 && Math.abs(v.x) <= 1.05 && Math.abs(v.y) <= 1.05;
      el.hidden = !show;
      if (!show) continue;
      el.style.transform = `translate(${((v.x + 1) / 2) * w}px, ${((1 - v.y) / 2) * h}px) translate(-50%, -100%)`;
    }
  }

  setExplode(k) {
    this.explode = k;
    this.applyExplode();
  }

  applyExplode() {
    for (const [id, entry] of this.cache) {
      entry.group.position.copy(entry.center).sub(this.sceneCenter).multiplyScalar(this.explode);
      if (this.dragIds.has(id)) entry.group.position.add(this.dragOffset);
      if (this.rotIds.has(id)) {
        // Gira em torno do pivô: posição = pivô − q·pivô (a malha está em coordenadas do mundo)
        entry.group.quaternion.copy(this.rotQ);
        entry.group.position.add(this.rotPivot.clone().sub(this.rotPivot.clone().applyQuaternion(this.rotQ)));
      } else entry.group.quaternion.identity();
    }
    if (this.anim) {
      // Sai e volta: seno de 0 a π (no meio do tempo, as peças estão no ponto mais afastado)
      const t = (performance.now() - this.anim.start) / this.anim.ms;
      const k = t >= 1 ? 0 : Math.sin(Math.PI * Math.max(0, t));
      for (const [id, off] of this.anim.offsets) this.cache.get(id)?.group.position.addScaledVector(off, k);
      if (t >= 1) this.anim = null;
    }
  }

  /** Animação do corte: cada peça `id` se afasta `off` (mm, xyz) e volta, em `ms` milissegundos. */
  animateApart(offsets, ms = 1000) {
    this.anim = { start: performance.now(), ms, offsets: new Map([...offsets].map(([id, v]) => [id, new THREE.Vector3(...v)])) };
  }

  /** Passo da grade desenhada na mesa (mm; 0 = 10 mm, sem encaixe). */
  setGridStep(step) {
    this.gridStep = step;
    if (this.bed) this.setBed(this.bed);
  }

  /**
   * Arrastar peças na mesa: `fn('can', partId)` diz quais ids arrastar (vazio = não arrasta, a câmera gira);
   * `fn('move', {dx, dy, alt})` devolve o deslocamento [dx, dy] já com a grade; `fn('end', {dx, dy, alt})` aplica.
   */
  onPartDrag(fn) { this.partDragFn = fn; }

  /** Mostra as peças `ids` deslocadas (só na tela, durante o arraste). */
  previewDrag(ids, dx, dy) {
    this.dragIds = new Set(ids);
    this.dragOffset.set(dx, dy, 0);
    this.applyExplode();
  }

  // --- Anéis de giro (como a ferramenta Girar dos fatiadores) -----------------------

  /**
   * Mostra os três anéis de giro em volta de `g.center` (raio `g.radius`, mm): X vermelho, Y verde, Z azul,
   * com marcas a cada 15°. null esconde.
   */
  setRotateGizmo(g) {
    this.rotGroup.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
    this.rotGroup.clear();
    this.rotGroup.visible = !!g;
    this.rotGizmo = g || null;
    if (!g) return;
    this.rotGroup.position.set(...g.center);
    const R = g.radius;
    const colors = [0xe5484d, 0x52d273, 0x4aa3ff];
    for (let axis = 0; axis < 3; axis++) {
      const ring = new THREE.Group();
      ring.userData.axis = axis;
      const mat = new THREE.MeshBasicMaterial({ color: colors[axis], depthTest: false, transparent: true, opacity: 0.85 });
      ring.add(new THREE.Mesh(new THREE.TorusGeometry(R, R * 0.018, 8, 160), mat));
      // Marcas a cada 15° (as de 90° maiores), para ver o passo do Shift
      const ticks = [];
      for (let k = 0; k < 24; k++) {
        const t = (k / 24) * 2 * Math.PI, L = k % 6 ? R * 0.05 : R * 0.1;
        ticks.push(Math.cos(t) * R, Math.sin(t) * R, 0, Math.cos(t) * (R + L), Math.sin(t) * (R + L), 0);
      }
      const tg = new THREE.BufferGeometry();
      tg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(ticks), 3));
      ring.add(new THREE.LineSegments(tg, new THREE.LineBasicMaterial({ color: colors[axis], depthTest: false, transparent: true, opacity: 0.85 })));
      // Anel invisível mais grosso: fácil de pegar com o mouse (e com o dedo)
      const pick = new THREE.Mesh(new THREE.TorusGeometry(R, R * 0.11, 6, 80), new THREE.MeshBasicMaterial({ visible: false }));
      pick.userData.pick = true;
      ring.add(pick);
      if (axis === 0) ring.rotation.y = Math.PI / 2;
      if (axis === 1) ring.rotation.x = Math.PI / 2;
      ring.traverse((o) => { o.renderOrder = 21; });
      this.rotGroup.add(ring);
    }
  }

  /** `fn(fase, dados)`: 'start' { axis } | 'move' { axis, deg, shift, alt } | 'end' { axis }. */
  onRotateDrag(fn) { this.rotateFn = fn; }

  /** Prévia do giro: peças `ids` giradas `deg` graus no eixo `axis` (0, 1, 2) em torno de `pivot`. Lista vazia apaga. */
  previewRotate(ids, axis = 2, deg = 0, pivot = [0, 0, 0]) {
    this.rotIds = new Set(ids);
    const a = new THREE.Vector3(axis === 0 ? 1 : 0, axis === 1 ? 1 : 0, axis === 2 ? 1 : 0);
    this.rotQ.setFromAxisAngle(a, (deg * Math.PI) / 180);
    this.rotPivot.set(...pivot);
    this.applyExplode();
    // O anel do eixo que gira acompanha (os outros dois somem, para ver a peça)
    for (const ring of this.rotGroup.children) ring.visible = !ids.length || ring.userData.axis === axis;
  }

  /** Eixo do anel debaixo do mouse (0, 1, 2) ou null. */
  ringAt(e) {
    if (!this.rotGroup.visible || !this.rotGroup.children.length) return null;
    const picks = [];
    this.rotGroup.traverse((o) => { if (o.userData.pick && o.parent.visible) picks.push(o); });
    const hit = this.rayFrom(e).intersectObjects(picks, false)[0];
    return hit ? hit.object.parent.userData.axis : null;
  }

  /** Vetor do centro dos anéis até o ponto do mouse no plano do anel `axis` (null se olhando de lado). */
  ringVec(e, axis) {
    const n = [0, 0, 0];
    n[axis] = 1;
    const ray = this.rayFrom(e).ray;
    if (Math.abs(ray.direction.getComponent(axis)) < 0.08) {
      // Anel visto de lado: usa o plano da tela que passa pelo centro
      const c = this.rotGroup.position;
      const dir = this.camera.getWorldDirection(new THREE.Vector3());
      const p = this.rayPlane(e, dir.toArray(), c.toArray());
      if (!p) return null;
      const v = new THREE.Vector3(...p).sub(c);
      v.setComponent(axis, 0);
      return v.lengthSq() > 1e-6 ? v : null;
    }
    const p = this.rayPlane(e, n, this.rotGroup.position.toArray());
    return p ? new THREE.Vector3(...p).sub(this.rotGroup.position) : null;
  }

  /** Mostra o plano de corte: normal, deslocamento (n·x = offset), centro e tamanho de referência. */
  setCutPlane(info) {
    if (!info) { this.planeMesh.visible = false; return; }
    const n = new THREE.Vector3(...info.normal).normalize();
    const c = new THREE.Vector3(...info.center);
    const p = c.clone().addScaledVector(n, info.offset - n.dot(c));
    this.planeMesh.position.copy(p);
    this.planeMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
    this.planeMesh.scale.set(info.size, info.size, 1);
    this.planeMesh.visible = true;
  }

  /** Destaca segmentos (pares de pontos xyz) em vermelho, por cima de tudo. null apaga. */
  showEdges(segments) {
    if (this.edgeLines) {
      this.scene.remove(this.edgeLines);
      this.edgeLines.geometry.dispose();
      this.edgeLines = null;
    }
    if (!segments?.length) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(segments, 3));
    const m = new THREE.LineBasicMaterial({ color: 0xff3030, depthTest: false });
    this.edgeLines = new THREE.LineSegments(g, m);
    this.edgeLines.renderOrder = 10;
    this.scene.add(this.edgeLines);
  }

  /** Enquadra a câmera no conjunto de peças (ou na mesa). */
  frame(parts) {
    let min = [-this.bed[0] / 2, -this.bed[1] / 2, 0];
    let max = [this.bed[0] / 2, this.bed[1] / 2, this.bed[2] * 0.4];
    if (parts?.length) {
      min = [Infinity, Infinity, Infinity];
      max = [-Infinity, -Infinity, -Infinity];
      for (const p of parts) {
        const b = bbox(p.positions);
        for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], b.min[k]); max[k] = Math.max(max[k], b.max[k]); }
      }
    }
    this.frameBox(min, max);
  }

  /** Enquadra a caixa min..max; `dir` é a direção da câmera a partir do centro, `dist` multiplica a distância. */
  frameBox(min, max, dir = [0.75, -1.25, 0.9], dist = 1.1) {
    const center = new THREE.Vector3((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
    const radius = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2], 50);
    this.controls.target.copy(center);
    // Distância pelo menor ângulo de visão (vista mais alta que larga: a largura é que limita)
    const aspect = this.camera.aspect || 1;
    const half = Math.atan(Math.tan((this.camera.fov * Math.PI) / 360) * Math.min(1, aspect));
    const d = (radius * dist * 0.62) / Math.tan(half) * (aspect < 1 ? 1.25 : 1);
    this.camera.position.copy(center).add(new THREE.Vector3(...dir).normalize().multiplyScalar(d));
    this.camera.updateProjectionMatrix();
  }

  onPick(fn) { this.pickHandler = fn; }

  /**
   * Modo pintura. `handler(fase, hit, evento)` recebe fase 'start' | 'move' | 'end' e
   * hit = { partId, point: [x,y,z] no sistema da peça } (null no 'end').
   * Com o modo ligado, arrastar sobre uma peça pinta; arrastar fora dela gira a câmera.
   */
  setPaintMode(handler, cursorRadius = 0) {
    this.paintHandler = handler;
    this.paintRadius = cursorRadius;
    if (!handler && this.brushCursor) this.brushCursor.visible = false;
    this.renderer.domElement.style.cursor = handler ? 'crosshair' : '';
  }

  /** Posição na tela (clientX, clientY) de um ponto no sistema da peça; null se a peça não está na cena. */
  screenOf(partId, p) {
    const entry = this.cache.get(partId);
    if (!entry) return null;
    this.camera.updateMatrixWorld(); // a vista pode ter girado depois do último quadro
    const v = entry.group.localToWorld(new THREE.Vector3(p[0], p[1], p[2])).project(this.camera);
    const r = this.renderer.domElement.getBoundingClientRect();
    return [r.left + (v.x + 1) / 2 * r.width, r.top + (1 - v.y) / 2 * r.height];
  }

  /** Quantos pixels da tela mede 1 mm da peça em `p`, de frente para a câmera (para achar saltos do traço). */
  pixelsPerUnit(partId, p) {
    const entry = this.cache.get(partId);
    if (!entry) return 0;
    this.camera.updateMatrixWorld();
    const w = entry.group.localToWorld(new THREE.Vector3(p[0], p[1], p[2]));
    const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0).normalize();
    const a = w.clone().project(this.camera), b = w.add(right).project(this.camera);
    const r = this.renderer.domElement.getBoundingClientRect();
    return Math.hypot((b.x - a.x) / 2 * r.width, (b.y - a.y) / 2 * r.height);
  }

  /**
   * Traço do corte por contorno sobre a peça: `points` no sistema da peça, `normals` para afastar a linha um
   * pouco da superfície, `hot` = o ponto inicial acende (soltar ali fecha). `snapped` = traço puxado para o sulco
   * (verde, sem pontas), com o traçado original em `raw` ({ points, normals }) apagado por baixo. null apaga.
   */
  setTrace(t) {
    if (this.traceGroup) {
      this.traceGroup.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
      this.traceGroup.parent?.remove(this.traceGroup);
      this.traceGroup = null;
    }
    const entry = t?.points?.length ? this.cache.get(t.partId) : null;
    if (!entry) return;
    const off = t.offset ?? 0.15;
    const flat = new Float32Array(t.points.length * 3);
    t.points.forEach((p, i) => {
      const n = t.normals?.[i] || [0, 0, 0];
      for (let k = 0; k < 3; k++) flat[i * 3 + k] = p[k] + n[k] * off;
    });
    const g = new THREE.Group();
    const geo = () => { const b = new THREE.BufferGeometry(); b.setAttribute('position', new THREE.BufferAttribute(flat, 3)); return b; };
    const FIL = t.snapped ? 0x2ec27e : 0xff7a1a; // Filamento (marca CapiMaker); verde = puxado para o sulco
    // Linha e pontos grossos onde se vê; a parte escondida atrás da peça aparece apagada
    const line = new THREE.Line(geo(), new THREE.LineBasicMaterial({ color: FIL }));
    const dots = new THREE.Points(geo(), new THREE.PointsMaterial({ color: FIL, size: 4, sizeAttenuation: false }));
    const ghost = new THREE.Line(geo(), new THREE.LineBasicMaterial({ color: FIL, transparent: true, opacity: 0.3, depthTest: false }));
    ghost.renderOrder = 20;
    g.add(line, dots, ghost);
    if (t.snapped) {
      // O que foi traçado, apagado, para comparar
      if (t.raw?.points?.length > 1) {
        const rf = new Float32Array(t.raw.points.length * 3 + 3);
        t.raw.points.forEach((p, i) => {
          const n = t.raw.normals?.[i] || [0, 0, 0];
          for (let k = 0; k < 3; k++) rf[i * 3 + k] = p[k] + n[k] * off;
        });
        rf.set(rf.subarray(0, 3), rf.length - 3);
        const rb = new THREE.BufferGeometry();
        rb.setAttribute('position', new THREE.BufferAttribute(rf, 3));
        g.add(new THREE.Line(rb, new THREE.LineBasicMaterial({ color: 0xff7a1a, transparent: true, opacity: 0.45 })));
      }
      // Fecha a volta verde
      const cf = new Float32Array(6);
      cf.set(flat.subarray(flat.length - 3), 0); cf.set(flat.subarray(0, 3), 3);
      const cb = new THREE.BufferGeometry();
      cb.setAttribute('position', new THREE.BufferAttribute(cf, 3));
      g.add(new THREE.Line(cb, new THREE.LineBasicMaterial({ color: FIL })));
      entry.group.add(g);
      this.traceGroup = g;
      return;
    }
    // Ponto inicial: acende (amarelo Sol, maior) quando o traço chega perto dele
    const start = new THREE.BufferGeometry();
    start.setAttribute('position', new THREE.BufferAttribute(flat.slice(0, 3), 3));
    const mark = new THREE.Points(start, new THREE.PointsMaterial({ color: t.hot ? 0xffd23f : FIL, size: t.hot ? 18 : 10, sizeAttenuation: false, depthTest: false }));
    mark.renderOrder = 22;
    g.add(mark);
    // Fim do traço (branco): é dali que o próximo trecho continua
    if (t.points.length > 1 && !t.hot) {
      const end = new THREE.BufferGeometry();
      end.setAttribute('position', new THREE.BufferAttribute(flat.slice(flat.length - 3), 3));
      const em = new THREE.Points(end, new THREE.PointsMaterial({ color: 0xffffff, size: 9, sizeAttenuation: false, depthTest: false }));
      em.renderOrder = 23;
      g.add(em);
    }
    entry.group.add(g);
    this.traceGroup = g;
  }

  /**
   * Prévia do corte por contorno sobre a peça: `meshes` = [{ positions, indices, role }], role 'trim' (o que a tampa
   * plana apara, vermelho) ou 'joint' (pinos ou trilho da cauda, amarelo Sol). Aparece através da peça. null apaga.
   */
  setContourPreview(partId, meshes) {
    if (this.previewGroup) {
      this.previewGroup.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
      this.previewGroup.parent?.remove(this.previewGroup);
      this.previewGroup = null;
    }
    const entry = meshes?.length ? this.cache.get(partId) : null;
    if (!entry) return;
    const g = new THREE.Group();
    for (const m of meshes) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
      geo.setIndex(new THREE.BufferAttribute(m.indices, 1));
      geo.computeVertexNormals();
      const trim = m.role === 'trim';
      const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
        color: trim ? 0xff3b3b : 0xffd23f, transparent: true, opacity: trim ? 0.6 : 0.85, depthTest: false, roughness: 0.6,
      }));
      mesh.renderOrder = trim ? 18 : 19;
      g.add(mesh);
    }
    entry.group.add(g);
    this.previewGroup = g;
  }

  setBrushRadius(r) {
    this.paintRadius = r;
    if (this.brushCursor) this.brushCursor.scale.setScalar(Math.max(r, 0.01));
  }

  /** Raio a partir de um evento do mouse: { partId, point (local da peça), world }. */
  hitAt(e) {
    this.rayFrom(e);
    // Só a malha base: a pele colorida coincide com ela e tem mais triângulos
    const bases = [...this.cache.values()].filter((x) => x.group.visible).map((x) => x.base);
    // A árvore de cada peça é montada na primeira vez que o mouse passa (depois fica guardada)
    for (const b of bases) if (!b.geometry.boundsTree) b.geometry.computeBoundsTree();
    this._ray.firstHitOnly = true;
    const hit = this._ray.intersectObjects(bases, false)[0];
    if (!hit) return null;
    const entry = this.cache.get(hit.object.userData.partId);
    const local = entry.group.worldToLocal(hit.point.clone());
    const n = hit.face?.normal;
    return { partId: hit.object.userData.partId, point: [local.x, local.y, local.z], world: hit.point, normal: n ? [n.x, n.y, n.z] : null, tri: hit.faceIndex };
  }

  showBrush(world) {
    if (!this.brushCursor) {
      this.brushCursor = new THREE.Mesh(
        new THREE.SphereGeometry(1, 24, 16),
        new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.22, depthWrite: false }),
      );
      this.brushCursor.add(new THREE.LineSegments(
        new THREE.WireframeGeometry(new THREE.SphereGeometry(1, 12, 8)),
        new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.35 }),
      ));
      this.brushCursor.renderOrder = 5;
      this.scene.add(this.brushCursor);
    }
    this.brushCursor.visible = !!world && this.paintRadius > 0;
    if (world) {
      this.brushCursor.position.copy(world);
      this.brushCursor.scale.setScalar(Math.max(this.paintRadius, 0.01));
    }
  }

  /**
   * Mostra a pele que está sendo pintada (`editor` = PaintEditor), sem refazer a peça.
   * A pele na tela usa o próprio array do editor como posições; a cada chamada só os triângulos
   * mudados (editor.takeDirty()) são recalculados e enviados para a placa de vídeo.
   */
  updatePaint(partId, editor, filaments, forceFull = false) {
    const entry = this.cache.get(partId);
    if (!entry) return;
    const dirty = editor.takeDirty();
    const colors = filaments.map((f) => new THREE.Color(f.color || '#cccccc'));
    const grey = new THREE.Color('#cccccc');
    const g = entry.overlay?.geometry;
    const pos = g?.getAttribute('position');
    // Primeira vez (ou o editor trocou de array ao crescer): monta a pele inteira
    const full = forceFull || !pos || pos.array !== editor.tris;
    let geo = g;
    if (full) {
      geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(editor.tris, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(editor.tris.length), 3));
      geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(editor.tris.length), 3));
      if (entry.overlay) {
        entry.overlay.geometry.dispose();
        entry.overlay.geometry = geo;
      } else {
        entry.overlay = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
          vertexColors: true, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
        }));
        entry.overlay.userData.partId = partId;
        entry.group.add(entry.overlay);
      }
    }
    const t = editor.tris, fil = editor.fil;
    const nor = geo.getAttribute('normal'), col = geo.getAttribute('color');
    const na = nor.array, ca = col.array;
    const write = (i) => {
      const o = i * 9;
      const ux = t[o + 3] - t[o], uy = t[o + 4] - t[o + 1], uz = t[o + 5] - t[o + 2];
      const vx = t[o + 6] - t[o], vy = t[o + 7] - t[o + 1], vz = t[o + 8] - t[o + 2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, ny, nz) || 1;
      nx /= l; ny /= l; nz /= l;
      const c = colors[fil[i] - 1] || grey;
      for (let k = 0; k < 9; k += 3) {
        na[o + k] = nx; na[o + k + 1] = ny; na[o + k + 2] = nz;
        ca[o + k] = c.r; ca[o + k + 1] = c.g; ca[o + k + 2] = c.b;
      }
    };
    const attrs = [geo.getAttribute('position'), nor, col];
    if (full) {
      for (let i = 0; i < editor.n; i++) write(i);
      attrs.forEach((a) => { a.clearUpdateRanges(); a.needsUpdate = true; });
      geo.computeBoundingSphere();
    } else if (dirty.length) {
      for (const i of dirty) write(i);
      // Envia só os trechos que mudaram (triângulos vizinhos na lista viram um trecho só)
      const sorted = Uint32Array.from(dirty).sort();
      const runs = [];
      let lo = sorted[0], hi = sorted[0];
      for (const i of sorted) {
        if (i - hi > 256) { runs.push([lo, hi]); lo = i; }
        hi = i;
      }
      runs.push([lo, hi]);
      attrs.forEach((a) => {
        a.clearUpdateRanges();
        for (const [l, h] of runs) a.addUpdateRange(l * 9, (h - l + 1) * 9);
        a.needsUpdate = true;
      });
    }
    geo.setDrawRange(0, editor.n * 3);
    // As cores já estão certas: setParts não precisa repintar
    entry.paintKey = filaments.map((f) => f.color).join();
  }

  /**
   * A peça `oldId` foi trocada por `newId` com a mesma malha (ex.: depois de pintar): reaproveita
   * o que já está desenhado, em vez de montar tudo de novo.
   */
  adoptEntry(oldId, newId) {
    const entry = this.cache.get(oldId);
    if (!entry) return;
    this.cache.delete(oldId);
    entry.base.userData.partId = newId;
    if (entry.overlay) entry.overlay.userData.partId = newId;
    this.cache.set(newId, entry);
  }

  /** Raio do mouse a partir de um evento (o mesmo objeto é reaproveitado). */
  rayFrom(e) {
    this.camera.updateMatrixWorld();
    const r = this.renderer.domElement.getBoundingClientRect();
    this._ndc ||= new THREE.Vector2();
    this._ray ||= new THREE.Raycaster();
    this._ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this._ray.setFromCamera(this._ndc, this.camera);
    this._ray.firstHitOnly = false;
    return this._ray;
  }

  // --- Alças do plano de corte --------------------------------------------------

  /**
   * Desenha alças arrastáveis. Cada item: { kind, pos: [x,y,z], color, dir } (seta dupla: arrasta
   * ao longo de `dir`) ou { kind, pos, color, plane } (bolinha: arrasta no plano de normal `plane`
   * que passa por `pos`). `size` = tamanho de referência em mm. Lista vazia ou null esconde.
   */
  setCutHandles(list, size = 100) {
    if (!this.handleGroup) {
      this.handleGroup = new THREE.Group();
      this.scene.add(this.handleGroup);
    }
    for (const c of [...this.handleGroup.children]) {
      c.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
      this.handleGroup.remove(c);
    }
    if (!list?.length) return;
    const L = size * 0.3;
    const up = new THREE.Vector3(0, 1, 0);
    const mat = (color) => new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: true, opacity: 0.95 });
    const hidden = () => new THREE.MeshBasicMaterial({ visible: false });
    for (const h of list) {
      const g = new THREE.Group();
      g.position.set(...h.pos);
      g.userData.handle = h;
      if (h.dir) {
        g.quaternion.setFromUnitVectors(up, new THREE.Vector3(...h.dir).normalize());
        g.add(new THREE.Mesh(new THREE.CylinderGeometry(L * 0.03, L * 0.03, L, 12), mat(h.color)));
        for (const sgn of [1, -1]) {
          const cone = new THREE.Mesh(new THREE.ConeGeometry(L * 0.1, L * 0.22, 20), mat(h.color));
          cone.position.y = sgn * L * 0.55;
          if (sgn < 0) cone.rotation.z = Math.PI;
          g.add(cone);
        }
        g.add(new THREE.Mesh(new THREE.CylinderGeometry(L * 0.12, L * 0.12, L * 1.3, 8), hidden()));
      } else {
        g.add(new THREE.Mesh(new THREE.SphereGeometry(L * 0.08, 20, 14), mat(h.color)));
        g.add(new THREE.Mesh(new THREE.SphereGeometry(L * 0.16, 8, 6), hidden()));
      }
      g.traverse((o) => { o.renderOrder = 20; });
      this.handleGroup.add(g);
    }
  }

  /** `fn(kind, fase, dados)`: fase 'start' | 'move' | 'end'; dados = { shift } (seta) ou { hit } (bolinha). */
  onHandleDrag(fn) { this.handleDragFn = fn; }

  handleAt(e) {
    if (!this.handleGroup?.children.length) return null;
    const hit = this.rayFrom(e).intersectObjects(this.handleGroup.children, true)[0];
    let o = hit?.object;
    while (o && !o.userData.handle) o = o.parent;
    return o?.userData.handle || null;
  }

  /** Valor do arrasto: deslocamento ao longo da seta, ou ponto no plano da bolinha. */
  dragValue(h, e) {
    const ray = this.rayFrom(e).ray;
    const p = new THREE.Vector3(...h.pos);
    if (h.dir) {
      // Parâmetro do ponto da reta (p, u) mais perto do raio do mouse
      const u = new THREE.Vector3(...h.dir).normalize();
      const w0 = ray.origin.clone().sub(p);
      const b = ray.direction.dot(u), d = ray.direction.dot(w0), ee = u.dot(w0);
      const den = 1 - b * b;
      if (den < 1e-6) return null; // olhando de frente para a seta
      return { shift: (ee - b * d) / den };
    }
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(new THREE.Vector3(...h.plane).normalize(), p);
    const out = new THREE.Vector3();
    return ray.intersectPlane(plane, out) ? { hit: [out.x, out.y, out.z] } : null;
  }

  // --- Encaixes do corte, editados na prévia ----------------------------------------

  /**
   * Abre a edição dos encaixes sobre a peça: `face` = triângulos da face do corte (Float32Array, sistema da peça),
   * `up` / `down` = as duas peças já separadas (para a vista separada), `normal` = para onde `up` se afasta,
   * `color` = cor das peças (`colorDown`: a de baixo, se for outra). null fecha. `face` pode faltar (só a vista separada).
   */
  setJoints(j) {
    if (this.joint) {
      this.joint.group.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
      this.joint.group.parent?.remove(this.joint.group);
      if (this.joint.entry.base) this.jointHide(false);
      this.joint = null;
      this.renderer.domElement.style.cursor = this.paintHandler ? 'crosshair' : '';
    }
    const entry = j ? this.cache.get(j.partId) : null;
    if (!entry) return;
    const group = new THREE.Group();
    const n = new THREE.Vector3(...j.normal).normalize();
    const solid = (m, color) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
      g.setIndex(new THREE.BufferAttribute(m.indices, 1));
      const flat = g.toNonIndexed();
      flat.computeVertexNormals();
      g.dispose();
      const mesh = new THREE.Mesh(flat, new THREE.MeshStandardMaterial({ color: color || '#cccccc', roughness: 0.6, metalness: 0.05 }));
      mesh.visible = false;
      group.add(mesh);
      return mesh;
    };
    const up = solid(j.up, j.color), down = solid(j.down, j.colorDown || j.color);
    let face = null;
    if (j.face?.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(j.face, 3));
      face = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0xffd34d, transparent: true, opacity: 0.4, depthTest: false, side: THREE.DoubleSide }));
      face.renderOrder = 8;
      group.add(face);
    }
    const pins = new THREE.Group();
    const gizmo = new THREE.Group();
    group.add(pins, gizmo);
    entry.group.add(group);
    this.joint = { entry, group, up, down, face, pins, gizmo, n, dist: 0, list: [] };
  }

  /** Esconde a peça inteira (na vista separada aparecem as duas partes no lugar dela). */
  jointHide(on) {
    const { base, overlay } = this.joint.entry;
    base.visible = !on;
    if (overlay) overlay.visible = !on && !this.joint.entry.faceColors;
  }

  /** Vista separada: afasta a peça de cima `dist` mm da face (0 = montada, como a peça inteira). */
  setJointApart(dist) {
    const J = this.joint;
    if (!J) return;
    J.dist = dist;
    J.up.visible = J.down.visible = dist > 0;
    J.up.position.copy(J.n).multiplyScalar(dist);
    this.jointHide(dist > 0);
    if (this.traceGroup) this.traceGroup.visible = !dist;
    this.setJointPins(J.list);
  }

  /**
   * Desenha os pinos: [{ mesh (no sistema do pino, z = normal da face), p, fr: { u, v, n }, angle (graus), level:
   * 'ok' | 'warn' | 'bad', selected, lift (acompanha a peça de cima na vista separada), size, turn (mostra o anel) }].
   */
  setJointPins(list) {
    const J = this.joint;
    if (!J) return;
    J.list = list;
    while (J.pins.children.length > list.length) {
      const m = J.pins.children[J.pins.children.length - 1];
      m.geometry.dispose(); m.material.dispose(); J.pins.remove(m);
    }
    const place = (o, q) => {
      const a = ((q.angle || 0) * Math.PI) / 180;
      const [u, v, n] = [q.fr.u, q.fr.v, q.fr.n].map((x) => new THREE.Vector3(...x));
      const u2 = u.clone().multiplyScalar(Math.cos(a)).addScaledVector(v, Math.sin(a));
      const v2 = v.clone().multiplyScalar(Math.cos(a)).addScaledVector(u, -Math.sin(a));
      o.matrixAutoUpdate = false;
      const at = new THREE.Vector3(...q.p);
      if (q.lift && J.dist) at.addScaledVector(J.n, J.dist);
      o.matrix.makeBasis(u2, v2, n).setPosition(at);
      o.matrixWorldNeedsUpdate = true;
    };
    list.forEach((q, i) => {
      let m = J.pins.children[i];
      if (!m) {
        m = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial({ transparent: true, depthTest: false, roughness: 0.55 }));
        m.renderOrder = 19;
        J.pins.add(m);
      }
      if (m.userData.src !== q.mesh) {
        m.geometry.dispose();
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(q.mesh.positions, 3));
        g.setIndex(new THREE.BufferAttribute(q.mesh.indices, 1));
        const flat = g.toNonIndexed();
        flat.computeVertexNormals();
        g.dispose();
        m.geometry = flat;
        m.userData.src = q.mesh;
      }
      m.userData.pin = i;
      m.material.color.set({ ok: 0xffd23f, warn: 0xff7a1a, bad: 0xff3b3b }[q.level] || 0xffd23f);
      m.material.emissive.set(q.selected ? 0x1f5f58 : 0x000000);
      m.material.opacity = q.selected ? 0.95 : 0.6;
      place(m, q);
    });
    // Alça do escolhido: cruz (arrastar na face) e anel com bolinha (girar)
    for (const c of [...J.gizmo.children]) { c.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); }); J.gizmo.remove(c); }
    const k = list.findIndex((q) => q.selected);
    if (k < 0) return;
    const q = list[k], R = q.size * 0.75 + 3, w = Math.max(0.15, R * 0.03);
    const mat = (color) => new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: true, opacity: 0.95 });
    const g = new THREE.Group();
    const add = (geo, color, x, y, rz = 0) => { const m = new THREE.Mesh(geo, mat(color)); m.position.set(x, y, 0); m.rotation.z = rz; g.add(m); return m; };
    for (let s = 0; s < 4; s++) {
      const a = (s * Math.PI) / 2;
      add(new THREE.ConeGeometry(R * 0.11, R * 0.24, 12), 0xffffff, Math.cos(a) * R * 1.0, Math.sin(a) * R * 1.0, a - Math.PI / 2);
    }
    add(new THREE.CircleGeometry(R * 1.1, 32), 0xffffff, 0, 0).userData.move = k;
    g.children[g.children.length - 1].material.opacity = 0.08;
    g.children[g.children.length - 1].material.side = THREE.DoubleSide;
    if (q.turn) {
      add(new THREE.TorusGeometry(R * 1.45, w, 8, 72), 0x2ec4b6, 0, 0);
      add(new THREE.SphereGeometry(R * 0.16, 16, 12), 0x2ec4b6, R * 1.45, 0);
      const pick = add(new THREE.SphereGeometry(R * 0.32, 8, 6), 0x2ec4b6, R * 1.45, 0);
      pick.material.visible = false;
      pick.userData.turn = k;
    }
    g.traverse((o) => { o.renderOrder = 22; });
    place(g, q);
    J.gizmo.add(g);
  }

  /**
   * Eventos da edição: `fn(tipo, dados)` com 'select' { i }, 'drag' { i, p, n } (vários), 'turn' { i, angle }, 'drop'
   * { i }, 'add' { p, n }, 'remove' { i }, 'wheel' { i, sign }, 'none' (clique fora). `adding` = clique na face põe pino.
   */
  onJoint(fn) { this.jointFn = fn; }
  setJointAdding(on) { if (this.joint) { this.joint.adding = on; this.renderer.domElement.style.cursor = on ? 'copy' : ''; } }

  /** O que está debaixo do mouse: { turn } (bolinha do anel), { pin } ou { face, p, n }. */
  jointHit(e) {
    const J = this.joint;
    if (!J) return null;
    const ray = this.rayFrom(e);
    const giz = [];
    J.gizmo.traverse((o) => { if (o.userData.turn != null || o.userData.move != null) giz.push(o); });
    const gh = ray.intersectObjects(giz, false);
    const turn = gh.find((h) => h.object.userData.turn != null);
    if (turn) return { turn: turn.object.userData.turn };
    const pin = ray.intersectObjects(J.pins.children, false)[0];
    if (pin) return { pin: pin.object.userData.pin };
    if (gh.length && !J.adding) return { pin: gh[0].object.userData.move };
    const f = this.jointFaceAt(ray);
    return f ? { face: true, ...f } : null;
  }

  /** Ponto da face do corte no raio (sistema da peça) e a normal ali, para o lado da peça de cima. */
  jointFaceAt(ray) {
    const J = this.joint;
    if (!J.face) return null;
    if (!J.face.geometry.boundsTree) J.face.geometry.computeBoundsTree();
    const h = ray.intersectObject(J.face, false)[0];
    if (!h) return null;
    const p = J.entry.group.worldToLocal(h.point.clone());
    const n = h.face.normal.clone();
    if (n.dot(J.n) < 0) n.negate();
    return { p: p.toArray(), n: n.toArray() };
  }

  /** Posição na tela da base do pino `i` (junto da face; na vista separada, ela fica na peça de baixo). */
  jointScreen(i) { return this.screenOf(this.joint.entry.base.userData.partId, this.joint.list[i].p); }

  /** Ângulo (graus) do mouse em volta do pino `i`, na face. */
  jointAngle(e, i) {
    const J = this.joint, q = J.list[i];
    const c = new THREE.Vector3(...q.p);
    if (q.lift && J.dist) c.addScaledVector(J.n, J.dist);
    const w = J.entry.group.localToWorld(c);
    const p = this.rayPlane(e, q.fr.n, w.toArray());
    if (!p) return null;
    const d = new THREE.Vector3(...p).sub(w);
    return (Math.atan2(d.dot(new THREE.Vector3(...q.fr.v)), d.dot(new THREE.Vector3(...q.fr.u))) * 180) / Math.PI;
  }

  // --- Corte por curva -------------------------------------------------------------

  /** Direção da direita da tela no mundo (unitária). */
  viewRight() {
    const e = this.camera.matrixWorld.elements;
    const l = Math.hypot(e[0], e[1], e[2]) || 1;
    return [e[0] / l, e[1] / l, e[2] / l];
  }

  /**
   * Pinta cada triângulo da peça com uma cor (prévia do Propor partes), sem mudar a peça.
   * `colors` = Float32Array com r,g,b (0 a 1) por triângulo, na ordem de part.indices; null volta ao normal.
   */
  setFaceColors(partId, colors) {
    const entry = this.cache.get(partId);
    if (!entry) return;
    const geo = entry.base.geometry, mat = entry.base.material;
    if (!colors) {
      if (!entry.faceColors) return;
      geo.deleteAttribute('color');
      mat.vertexColors = false;
      entry.faceColors = false;
      if (entry.overlay) entry.overlay.visible = true;
      mat.needsUpdate = true;
      return;
    }
    const n = geo.getAttribute('position').count / 3;
    let attr = geo.getAttribute('color');
    if (!attr || attr.count !== n * 3) { attr = new THREE.BufferAttribute(new Float32Array(n * 9), 3); geo.setAttribute('color', attr); }
    const a = attr.array;
    for (let f = 0; f < n; f++) {
      for (let v = 0; v < 3; v++) { a[f * 9 + v * 3] = colors[f * 3]; a[f * 9 + v * 3 + 1] = colors[f * 3 + 1]; a[f * 9 + v * 3 + 2] = colors[f * 3 + 2]; }
    }
    attr.needsUpdate = true;
    if (!entry.faceColors) { mat.vertexColors = true; mat.needsUpdate = true; }
    mat.color.set(0xffffff);
    entry.faceColors = true;
    if (entry.overlay) entry.overlay.visible = false;
  }

  /** Clique na superfície de uma peça: `fn(hit)` no lugar de selecionar. null desliga. */
  onSurfaceClick(fn) {
    this.surfaceClick = fn;
    this.renderer.domElement.style.cursor = fn ? 'copy' : '';
  }

  /** Põe a câmera em `position` olhando para `target` (e já atualiza as matrizes, para viewDir/viewRight). */
  lookFrom(position, target) {
    this.controls.target.set(...target);
    this.camera.position.set(...position);
    this.controls.update();
    this.camera.updateMatrixWorld();
  }

  /** Direção em que a câmera olha (unitária). */
  viewDir() {
    const d = new THREE.Vector3();
    this.camera.getWorldDirection(d);
    return [d.x, d.y, d.z];
  }

  /** Ponto onde o raio do mouse acerta o plano (normal, ponto); null se paralelo. */
  rayPlane(e, normal, point) {
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(new THREE.Vector3(...normal).normalize(), new THREE.Vector3(...point));
    const out = new THREE.Vector3();
    return this.rayFrom(e).ray.intersectPlane(plane, out) ? [out.x, out.y, out.z] : null;
  }

  /**
   * Modo de desenho: com o botão esquerdo, `fn(fase, evento)` recebe 'down' | 'move' | 'up' e,
   * no duplo clique, 'end' (a câmera não gira com o botão esquerdo). null desliga.
   */
  setDrawHandler(fn) {
    this.drawHandler = fn;
    this.renderer.domElement.style.cursor = fn ? 'crosshair' : '';
  }

  /**
   * Mostra a curva de corte: linha (por cima de tudo) e a "parede" que ela corta, de `depth` mm
   * para cada lado ao longo de `dir`. `ends` = pontas prolongadas (tracejadas). null apaga.
   */
  setCurve(c) {
    if (this.curveGroup) {
      this.curveGroup.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
      this.scene.remove(this.curveGroup);
      this.curveGroup = null;
    }
    if (!c?.points?.length) return;
    const g = new THREE.Group();
    const pts = c.points.map((p) => new THREE.Vector3(...p));
    if (c.closed && pts.length > 2) pts.push(pts[0].clone());
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts),
      new THREE.LineBasicMaterial({ color: 0x35d0ff, depthTest: false }));
    line.renderOrder = 21;
    g.add(line);
    const dots = new THREE.Points(new THREE.BufferGeometry().setFromPoints(c.points.map((p) => new THREE.Vector3(...p))),
      new THREE.PointsMaterial({ color: 0x35d0ff, size: 6, sizeAttenuation: false, depthTest: false }));
    dots.renderOrder = 21;
    if (c.showDots) g.add(dots);
    for (const [a, b] of c.ends || []) {
      const dash = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(...a), new THREE.Vector3(...b)]),
        new THREE.LineDashedMaterial({ color: 0x35d0ff, dashSize: 3, gapSize: 3, depthTest: false }));
      dash.computeLineDistances();
      dash.renderOrder = 21;
      g.add(dash);
    }
    if (c.dir && c.depth && pts.length > 1) {
      // Parede: cada trecho da curva vira um retângulo ao longo da direção do olhar
      const all = [...(c.ends?.[0] ? [new THREE.Vector3(...c.ends[0][1])] : []), ...pts, ...(c.ends?.[1] ? [new THREE.Vector3(...c.ends[1][1])] : [])];
      const d = new THREE.Vector3(...c.dir).normalize().multiplyScalar(c.depth);
      const pos = [];
      for (let i = 0; i + 1 < all.length; i++) {
        const a0 = all[i].clone().sub(d), a1 = all[i].clone().add(d), b0 = all[i + 1].clone().sub(d), b1 = all[i + 1].clone().add(d);
        pos.push(...a0.toArray(), ...b0.toArray(), ...b1.toArray(), ...a0.toArray(), ...b1.toArray(), ...a1.toArray());
      }
      const wg = new THREE.BufferGeometry();
      wg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
      const wall = new THREE.Mesh(wg, new THREE.MeshBasicMaterial({
        color: 0x35d0ff, transparent: true, opacity: 0.18, side: THREE.DoubleSide, depthWrite: false,
      }));
      wall.renderOrder = 7;
      g.add(wall);
    }
    this.curveGroup = g;
    this.scene.add(g);
  }

  setupPicking() {
    let down = null;
    let painting = false;
    let dragging = null; // alça sendo arrastada
    let moving = null; // peças sendo arrastadas na mesa
    let drawing = false; // curva sendo desenhada
    let rotating = null; // anel de giro sendo arrastado
    let jointDrag = null; // pino da prévia sendo arrastado ou girado
    let raf = 0;
    const el = this.renderer.domElement;
    el.addEventListener('pointerdown', (e) => {
      down = [e.clientX, e.clientY];
      if (this.joint) {
        // Prévia do corte aberta: arrastar um pino move, a bolinha gira, botão direito tira; fora deles, gira a vista
        const h = this.jointFn ? this.jointHit(e) : null;
        const i = h?.turn ?? h?.pin;
        if (i == null || (e.button !== 0 && (e.button !== 2 || h.turn != null))) return;
        this.controls.enabled = false;
        el.setPointerCapture(e.pointerId);
        jointDrag = { i, turn: h.turn != null, right: e.button === 2, moved: false };
        if (jointDrag.right) return;
        el.style.cursor = 'grabbing';
        // Guarda a distância entre o mouse e a base do pino, para ele não pular ao começar a arrastar
        const s = this.jointScreen(i);
        jointDrag.off = s ? [s[0] - e.clientX, s[1] - e.clientY] : [0, 0];
        if (this.joint.list[i].lift && this.joint.dist) jointDrag.off = [0, 0];
        return;
      }
      if (e.button !== 0) return;
      const ringAxis = this.rotateFn && !this.drawHandler && !this.paintHandler ? this.ringAt(e) : null;
      if (ringAxis != null) {
        const v0 = this.ringVec(e, ringAxis);
        if (v0) {
          rotating = { axis: ringAxis, prev: v0, total: 0 };
          this.controls.enabled = false;
          el.setPointerCapture(e.pointerId);
          el.style.cursor = 'grabbing';
          this.rotateFn('start', { axis: ringAxis });
          return;
        }
      }
      const h = this.handleDragFn && !this.drawHandler && this.handleAt(e);
      if (h) {
        const v0 = this.dragValue(h, e);
        if (v0) {
          dragging = { h, v0 };
          this.controls.enabled = false;
          el.setPointerCapture(e.pointerId);
          el.style.cursor = 'grabbing';
          this.handleDragFn(h.kind, 'start', h.dir ? { shift: 0 } : v0);
          return;
        }
      }
      if (this.partDragFn && !this.drawHandler && !this.paintHandler && !this.surfaceClick) {
        const hit = this.hitAt(e);
        const ids = hit ? this.partDragFn('can', hit.partId) : null;
        if (ids?.length) {
          // Arrasta num plano horizontal na altura do ponto clicado
          const z = hit.world.z;
          const p0 = this.rayPlane(e, [0, 0, 1], [0, 0, z]);
          if (p0) {
            moving = { ids, z, p0, moved: false, last: [0, 0] };
            this.controls.enabled = false;
            el.setPointerCapture(e.pointerId);
            return;
          }
        }
      }
      if (this.drawHandler) {
        // Desenha a curva em vez de girar a câmera
        drawing = true;
        this.controls.enabled = false;
        el.setPointerCapture(e.pointerId);
        this.drawHandler('down', e);
        return;
      }
      if (!this.paintHandler || this.spaceDown) return; // com Espaço segurado, gira a vista
      const hit = this.hitAt(e);
      if (!hit) return;
      // Pinta em vez de girar a câmera
      painting = true;
      this.controls.enabled = false;
      el.setPointerCapture(e.pointerId);
      this.paintHandler('start', hit, e);
    });
    el.addEventListener('pointermove', (e) => {
      if (jointDrag) {
        if (jointDrag.right || !this.joint) return;
        if (!jointDrag.moved && Math.hypot(e.clientX - down[0], e.clientY - down[1]) <= 3) return;
        jointDrag.moved = true;
        if (jointDrag.turn) {
          const angle = this.jointAngle(e, jointDrag.i);
          if (angle != null) this.jointFn('turn', { i: jointDrag.i, angle: e.shiftKey ? Math.round(angle / 15) * 15 : angle });
          return;
        }
        const f = this.jointFaceAt(this.rayFrom({ clientX: e.clientX + jointDrag.off[0], clientY: e.clientY + jointDrag.off[1] }));
        if (f) this.jointFn('drag', { i: jointDrag.i, ...f });
        return;
      }
      if (rotating) {
        const v = this.ringVec(e, rotating.axis);
        if (!v) return;
        // Soma os pedacinhos de ângulo (passa de 180° sem pular)
        const a = new THREE.Vector3(rotating.axis === 0 ? 1 : 0, rotating.axis === 1 ? 1 : 0, rotating.axis === 2 ? 1 : 0);
        const p = rotating.prev;
        rotating.total += Math.atan2(a.dot(p.clone().cross(v)), p.dot(v));
        rotating.prev = v;
        this.rotateFn?.('move', { axis: rotating.axis, deg: (rotating.total * 180) / Math.PI, shift: e.shiftKey, alt: e.altKey });
        return;
      }
      if (dragging) {
        const v = this.dragValue(dragging.h, e);
        if (v) this.handleDragFn?.(dragging.h.kind, 'move', dragging.h.dir ? { shift: v.shift - dragging.v0.shift } : v);
        return;
      }
      if (moving) {
        if (!moving.moved && Math.hypot(e.clientX - down[0], e.clientY - down[1]) <= 4) return;
        const p = this.rayPlane(e, [0, 0, 1], [0, 0, moving.z]);
        if (!p) return;
        moving.moved = true;
        el.style.cursor = 'grabbing';
        const d = this.partDragFn('move', { dx: p[0] - moving.p0[0], dy: p[1] - moving.p0[1], alt: e.altKey, clientX: e.clientX, clientY: e.clientY });
        if (d) { moving.last = d; this.previewDrag(moving.ids, d[0], d[1]); }
        return;
      }
      if (drawing) { this.drawHandler?.('move', e); return; }
      if (painting) {
        // Durante a pincelada, cada movimento conta (o traço não pode falhar)
        const hit = this.hitAt(e);
        this.showBrush(hit?.world || null);
        if (hit) this.paintHandler('move', hit, e);
        return;
      }
      // Cursor (pincel ou mãozinha sobre as alças): no máximo uma vez por quadro
      if (raf || e.buttons) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (this.joint) {
          const h = this.jointFn ? this.jointHit(e) : null;
          el.style.cursor = h?.turn != null || h?.pin != null ? 'grab' : h?.face && this.joint.adding ? 'copy' : '';
        } else if (this.paintHandler) this.showBrush(this.hitAt(e)?.world || null);
        else if (this.rotGroup.visible && !this.drawHandler && !this.surfaceClick) {
          const ax = this.ringAt(e);
          for (const ring of this.rotGroup.children) ring.children[0].material.opacity = ring.userData.axis === ax ? 1 : 0.7;
          el.style.cursor = ax != null ? 'grab' : '';
        } else if (!this.drawHandler && !this.surfaceClick && this.handleGroup?.children.length) el.style.cursor = this.handleAt(e) ? 'grab' : '';
      });
    });
    el.addEventListener('pointerleave', () => { if (!painting) this.showBrush(null); });
    el.addEventListener('pointerup', (e) => {
      if (jointDrag) {
        const m = jointDrag;
        jointDrag = null;
        this.controls.enabled = true;
        el.style.cursor = '';
        down = null;
        if (!this.joint) return;
        if (m.right) this.jointFn('remove', { i: m.i });
        else this.jointFn(m.moved ? 'drop' : 'select', { i: m.i });
        return;
      }
      if (this.joint) {
        // Clique sem arrastar: põe pino na face (com "Pôr pino" ligado) ou tira a escolha; a seleção de peças não muda
        const click = down && e.button === 0 && Math.hypot(e.clientX - down[0], e.clientY - down[1]) <= 4;
        down = null;
        if (!click || !this.jointFn) return;
        const h = this.jointHit(e);
        if (h?.face && this.joint.adding) this.jointFn('add', { p: h.p, n: h.n });
        else this.jointFn('none', {});
        return;
      }
      if (rotating) {
        const { axis } = rotating;
        rotating = null;
        this.controls.enabled = true;
        down = null;
        el.style.cursor = '';
        this.rotateFn?.('end', { axis });
        return;
      }
      if (dragging) {
        const { h } = dragging;
        dragging = null;
        this.controls.enabled = true;
        down = null;
        el.style.cursor = this.paintHandler ? 'crosshair' : '';
        this.handleDragFn?.(h.kind, 'end', null);
        return;
      }
      if (painting) {
        painting = false;
        this.controls.enabled = true;
        down = null;
        this.paintHandler?.('end', null, e);
        return;
      }
      if (moving) {
        const m = moving;
        moving = null;
        this.controls.enabled = true;
        el.style.cursor = '';
        if (m.moved) {
          down = null;
          this.previewDrag([], 0, 0);
          this.partDragFn('end', { dx: m.last[0], dy: m.last[1], clientX: e.clientX, clientY: e.clientY });
          return;
        }
        // Não mexeu: é um clique normal (segue para a seleção)
      }
      if (drawing) {
        drawing = false;
        this.controls.enabled = true;
        down = null;
        this.drawHandler?.('up', e);
        return;
      }
      if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) return;
      if (this.paintHandler) return; // no modo pintura, clicar não muda a seleção
      const hit = this.hitAt(e);
      if (this.surfaceClick && e.button === 0 && hit) { this.surfaceClick(hit); return; }
      this.pickHandler?.(hit?.partId ?? null, e.ctrlKey || e.metaKey || e.shiftKey);
    });
    // Na prévia, o botão direito tira o pino (sem abrir o menu do navegador)
    el.addEventListener('contextmenu', (e) => { if (this.joint) e.preventDefault(); });
    el.addEventListener('pointercancel', () => { if (jointDrag) { jointDrag = null; this.controls.enabled = true; } });
    el.addEventListener('dblclick', (e) => { if (this.drawHandler) this.drawHandler('end', e); });
    // Roda sobre o pino escolhido muda a largura dele (em vez de aproximar a câmera)
    el.addEventListener('wheel', (e) => {
      if (!this.joint || !this.jointFn) return;
      const i = this.jointHit(e)?.pin;
      if (i == null || !this.joint.list[i]?.selected) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      this.jointFn('wheel', { i, sign: e.deltaY < 0 ? 1 : -1 });
    }, { capture: true, passive: false });
  }
}
