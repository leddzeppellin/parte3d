// Visualizador 3D (three.js). Eixo Z para cima, como nas impressoras.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { bbox } from './geo/mesh.js';

export class Viewer {
  constructor(container) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.setClearColor(0x1b1e24);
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
    this.explode = 0;
    this.sceneCenter = new THREE.Vector3();
    this.pickHandler = null;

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
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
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

  /** Desenha a mesa e o volume de impressão, centrados na origem. */
  setBed([x, y, z]) {
    this.bed = [x, y, z];
    this.bedGroup.clear();
    const plate = new THREE.Mesh(
      new THREE.PlaneGeometry(x, y),
      new THREE.MeshStandardMaterial({ color: 0x2a2e37, roughness: 0.95 }),
    );
    plate.position.z = -0.05;
    this.bedGroup.add(plate);
    const grid = new THREE.GridHelper(Math.max(x, y), Math.round(Math.max(x, y) / 10), 0x4a5060, 0x343945);
    grid.rotation.x = Math.PI / 2;
    grid.scale.set(x / Math.max(x, y), 1, y / Math.max(x, y));
    this.bedGroup.add(grid);
    const box = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(x, y, z)),
      new THREE.LineBasicMaterial({ color: 0x5b6475, transparent: true, opacity: 0.55 }),
    );
    box.position.z = z / 2;
    this.bedGroup.add(box);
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
    return { group, base, overlay, center, paintKey: null };
  }

  /** Sincroniza a cena com a lista de peças. */
  setParts(parts, filaments, selected) {
    const ids = new Set(parts.map((p) => p.id));
    for (const [id, entry] of this.cache) {
      if (!ids.has(id)) {
        this.partGroup.remove(entry.group);
        entry.group.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
        this.cache.delete(id);
      }
    }
    const colorOf = (f) => new THREE.Color(filaments[(f || 1) - 1]?.color || '#cccccc');
    const paintKey = filaments.map((f) => f.color).join();
    for (const part of parts) {
      let entry = this.cache.get(part.id);
      if (!entry) {
        entry = this.buildPart(part);
        this.cache.set(part.id, entry);
        this.partGroup.add(entry.group);
      }
      entry.group.visible = !part.hidden;
      const sel = selected.has(part.id);
      entry.base.material.color.copy(colorOf(part.filament));
      entry.base.material.emissive.set(sel ? 0x6a3500 : 0x000000);
      if (entry.overlay) {
        entry.overlay.material.emissive.set(sel ? 0x6a3500 : 0x000000);
        if (entry.paintKey !== paintKey) {
          const col = entry.overlay.geometry.getAttribute('color');
          part.paint.fil.forEach((f, i) => {
            const c = colorOf(f);
            for (let k = 0; k < 3; k++) col.setXYZ(i * 3 + k, c.r, c.g, c.b);
          });
          col.needsUpdate = true;
          entry.paintKey = paintKey;
        }
      }
    }
    // Centro do conjunto, usado na vista explodida
    const all = parts.filter((p) => !p.hidden).map((p) => this.cache.get(p.id).center);
    this.sceneCenter.set(0, 0, 0);
    if (all.length) {
      all.forEach((c) => this.sceneCenter.add(c));
      this.sceneCenter.divideScalar(all.length);
    }
    this.applyExplode();
  }

  setExplode(k) {
    this.explode = k;
    this.applyExplode();
  }

  applyExplode() {
    for (const entry of this.cache.values()) {
      entry.group.position.copy(entry.center).sub(this.sceneCenter).multiplyScalar(this.explode);
    }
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
    const center = new THREE.Vector3((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
    const radius = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2], 50);
    this.controls.target.copy(center);
    this.camera.position.copy(center).add(new THREE.Vector3(0.75, -1.25, 0.9).multiplyScalar(radius * 1.1));
    this.camera.updateProjectionMatrix();
  }

  onPick(fn) { this.pickHandler = fn; }

  setupPicking() {
    const ray = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    let down = null;
    const el = this.renderer.domElement;
    el.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
    el.addEventListener('pointerup', (e) => {
      if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) return;
      const r = el.getBoundingClientRect();
      ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, this.camera);
      const hits = ray.intersectObjects(this.partGroup.children, true).filter((h) => h.object.visible && h.object.parent.visible);
      this.pickHandler?.(hits[0]?.object.userData.partId ?? null, e.ctrlKey || e.metaKey || e.shiftKey);
    });
  }
}
