// Procedural drapery model for the `curtain` fixture: continuous ripple-fold cloth panels
// with subtle drape/AO shading, a matte metallic curtain rod with finials and wall brackets,
// and instanced grommet rings that glide along the rod without distorting as the panels open.
// Supports an optional `sheer: true` inner-track translucent veil that pairs with an outer
// blackout/cloth curtain at the same wall position without Z-fighting or clipping.
import * as THREE from 'three';
import { cyl, mat, at } from './kit.js';

// Fixtures sit on the wall's centre line (z = 0) facing into the room (+z); exterior walls
// extend 0.10 m into the room.
// - Sheer (inner track): z = 0.142, max fold extent [0.114, 0.170] (clears wall face 0.10)
// - Main  (outer track): z = 0.235, max fold extent [0.174, 0.296] (clears sheer track 0.170)
const WALL_FACE_Z = 0.1;
const ROD_Z_MAIN = 0.235;
const ROD_Z_SHEER = 0.142;
const CLOTH_THICK = 0.007;

function buildPanelGeometry(dir, width, bottom, drop, waves, { sheer = false } = {}) {
  const segX = waves * 12;
  const segY = 14;
  const halfT = sheer ? 0 : CLOTH_THICK / 2;
  const ampTop = sheer ? 0.016 : 0.03;
  const ampGrow = sheer ? 0.006 : 0.012;
  const hemDrop = sheer ? 0.003 : 0.005;

  const positions = [];
  const colors = [];
  const indices = [];

  const sample = (i, j) => {
    const u = i / segX;
    const v = j / segY;
    // Always sweep x from left (-x) to right (+x) so triangle winding stays consistent
    // for both left (dir = -1, x in [0, width]) and right (dir = 1, x in [-width, 0]) panels.
    const x = dir < 0 ? u * width : (u - 1) * width;
    const t = dir < 0 ? u : 1 - u; // 0 at outer anchored edge, 1 at centre meeting edge
    const theta = t * waves * Math.PI * 2;
    const wave = (Math.cos(theta) - 0.1 * Math.cos(3 * theta)) / 1.1;
    // Pleats stay tidy under the rod and relax slightly toward the floor.
    const amp = ampTop + ampGrow * Math.pow(1 - v, 1.3);
    const z = wave * amp;
    const y = bottom + v * drop - (1 - v) * hemDrop * (1 - wave) * 0.5;
    const aoTop = 1 - (sheer ? 0.05 : 0.1) * Math.pow(v, 5);
    const aoBot = (sheer ? 0.97 : 0.95) + (sheer ? 0.03 : 0.05) * Math.min(1, v * 5);
    return { x, y, z, wave, aoTop, aoBot };
  };

  const pushVert = (x, y, z, shade) => {
    const idx = positions.length / 3;
    positions.push(x, y, z);
    colors.push(shade, shade, shade);
    return idx;
  };

  const cols = segX + 1;
  const rows = segY + 1;
  const grid = Array.from({ length: rows }, (_, j) =>
    Array.from({ length: cols }, (_, i) => sample(i, j)));

  // Sheer uses a single DoubleSide surface to avoid double-layered alpha sorting artefacts.
  // Opaque cloth uses separate front (+z), back (-z), and thin edge strips so smooth drapery
  // normals never bleed across the thin edges.
  const frontBase = positions.length / 3;
  const aoSpan = sheer ? 0.05 : 0.1;
  const aoMid = 1 - aoSpan;
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const p = grid[j][i];
      const shade = (aoMid + aoSpan * p.wave) * p.aoTop * p.aoBot;
      pushVert(p.x, p.y, p.z + halfT, shade);
    }
  }
  for (let j = 0; j < segY; j++) {
    for (let i = 0; i < segX; i++) {
      const a = frontBase + j * cols + i;
      const b = a + 1;
      const c = a + cols + 1;
      const d = a + cols;
      indices.push(a, b, c, a, c, d);
    }
  }

  if (!sheer) {
    const backBase = positions.length / 3;
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const p = grid[j][i];
        const shade = (aoMid - aoSpan * p.wave) * p.aoTop * p.aoBot;
        pushVert(p.x, p.y, p.z - halfT, shade);
      }
    }
    for (let j = 0; j < segY; j++) {
      for (let i = 0; i < segX; i++) {
        const a = backBase + j * cols + i;
        const b = a + 1;
        const c = a + cols + 1;
        const d = a + cols;
        indices.push(a, c, b, a, d, c);
      }
    }

    const addStrip = (pts, flip) => {
      const base = positions.length / 3;
      for (const p of pts) {
        const shade = 0.92 * p.aoTop * p.aoBot;
        pushVert(p.x, p.y, p.z + halfT, shade);
        pushVert(p.x, p.y, p.z - halfT, shade);
      }
      for (let i = 0; i < pts.length - 1; i++) {
        const f0 = base + i * 2;
        const b0 = f0 + 1;
        const f1 = f0 + 2;
        const b1 = f0 + 3;
        if (flip) indices.push(f0, b1, b0, f0, f1, b1);
        else indices.push(f0, b0, b1, f0, b1, f1);
      }
    };

    // Bottom (-y), top (+y), left (-x), right (+x) edges.
    addStrip(grid[0], false);
    addStrip(grid[segY], true);
    addStrip(grid.map((row) => row[0]), true);
    addStrip(grid.map((row) => row[segX]), false);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

export function createCurtain(cfg, H) {
  const sheer = Boolean(cfg.sheer);
  const rodZ = sheer ? ROD_Z_SHEER : ROD_Z_MAIN;
  const rodR = sheer ? 0.008 : 0.013;
  const rodY = (cfg.y ?? H - 0.12) - (sheer ? 0.006 : 0);
  const length = Math.max(0.5, cfg.length ?? 1.6);
  const half = length / 2;
  const bottom = sheer ? 0.032 : 0.025;
  const topY = rodY - (sheer ? 0.015 : 0.022);
  const drop = Math.max(0.4, topY - bottom);
  const gap = 0.006;
  const panelW = Math.max(0.15, half - gap);
  const waves = Math.max(4, Math.round(half / (sheer ? 0.14 : 0.17)));

  const cloth = sheer
    ? new THREE.MeshStandardMaterial({
      color: cfg.color || '#f7f8fa',
      roughness: 0.95,
      metalness: 0,
      transparent: true,
      opacity: 0.44,
      depthWrite: false,
      side: THREE.DoubleSide,
      emissive: new THREE.Color('#e8eef5'),
      emissiveIntensity: 0.08,
      vertexColors: true,
    })
    : new THREE.MeshStandardMaterial({
      color: cfg.color || '#ded8cc',
      roughness: 0.92,
      metalness: 0.02,
      vertexColors: true,
    });

  const hardware = sheer
    ? mat('#cfd3da', { rough: 0.4, metal: 0.55 })
    : mat('#3e414a', { rough: 0.34, metal: 0.68 });
  const ringMat = sheer
    ? mat('#dde1e8', { rough: 0.35, metal: 0.6 })
    : mat('#545864', { rough: 0.28, metal: 0.78 });

  // Curtain rod with decorative end caps (finials).
  const rodLen = length + (sheer ? 0.08 : 0.16);
  const rod = cyl(rodR, rodR, rodLen, hardware, 16);
  rod.geometry.translate(0, -rodLen / 2, 0);
  rod.rotation.z = Math.PI / 2;
  at(rod, 0, rodY, rodZ);

  const finials = [];
  for (const sx of [-1, 1]) {
    if (sheer) {
      const cap = cyl(rodR * 1.25, rodR * 1.25, 0.012, hardware, 14);
      cap.geometry.translate(0, -0.006, 0);
      cap.rotation.z = Math.PI / 2;
      at(cap, sx * (rodLen / 2 + 0.004), rodY, rodZ);
      finials.push(cap);
    } else {
      const collar = cyl(rodR * 1.38, rodR * 1.38, 0.012, hardware, 16);
      collar.geometry.translate(0, -0.006, 0);
      collar.rotation.z = Math.PI / 2;
      at(collar, sx * (rodLen / 2), rodY, rodZ);

      const ball = new THREE.Mesh(new THREE.SphereGeometry(0.023, 16, 12), hardware);
      at(ball, sx * (rodLen / 2 + 0.018), rodY, rodZ);
      finials.push(collar, ball);
    }
  }

  // Wall brackets anchoring the rod to the wall (plate at exterior inner face, arm reaches
  // deeper into the wall so interior walls also anchor cleanly without floating).
  const bracketOffset = sheer ? 0.015 : 0.035;
  const bracketXs = length >= 1.8
    ? [-half - bracketOffset, 0, half + bracketOffset]
    : [-half - bracketOffset, half + bracketOffset];
  const brackets = [];
  for (const bx of bracketXs) {
    const plate = cyl(sheer ? 0.014 : 0.021, sheer ? 0.016 : 0.023, 0.009, hardware, 16);
    plate.rotation.x = Math.PI / 2;
    at(plate, bx, rodY, WALL_FACE_Z);

    const armStart = 0.04;
    const arm = cyl(sheer ? 0.0045 : 0.0065, sheer ? 0.0045 : 0.0065, rodZ - armStart, hardware, 10);
    arm.rotation.x = Math.PI / 2;
    at(arm, bx, rodY, armStart);

    const cradle = cyl(rodR + 0.0035, rodR + 0.0035, sheer ? 0.012 : 0.018, hardware, 14);
    cradle.geometry.translate(0, -(sheer ? 0.006 : 0.009), 0);
    cradle.rotation.z = Math.PI / 2;
    at(cradle, bx, rodY, rodZ);

    brackets.push(plate, arm, cradle);
  }

  // Left and right continuous ripple-fold cloth panels, anchored at their outer edges.
  const makePanel = (dir) => {
    const g = new THREE.Group();
    const mesh = new THREE.Mesh(buildPanelGeometry(dir, panelW, bottom, drop, waves, { sheer }), cloth);
    if (sheer) mesh.renderOrder = 2;
    g.add(mesh);
    g.position.set(dir * half, 0, rodZ);
    g.userData.anim = true; // its own scope in the render batcher
    return g;
  };
  const left = makePanel(-1);
  const right = makePanel(1);

  // Instanced metal rings on the rod — one per forward pleat crest, sliding without stretching.
  const ringsPerSide = waves + 1;
  const ringGeo = new THREE.TorusGeometry(sheer ? 0.013 : 0.02, sheer ? 0.0026 : 0.0038, 8, 18);
  ringGeo.rotateY(Math.PI / 2);
  const rings = new THREE.InstancedMesh(ringGeo, ringMat, ringsPerSide * 2);
  at(rings, 0, rodY - (sheer ? 0.003 : 0.004), rodZ);
  rings.frustumCulled = false;
  rings.userData.anim = true;

  const dummy = new THREE.Object3D();
  const zBoost = sheer ? 0.28 : 0.38;
  const pose = (open) => {
    const o = Math.max(0, Math.min(1, open));
    const k = 1 - 0.78 * o;           // closed: 1, open: gathered to 22%
    const zScale = 1 + zBoost * o;    // folds deepen naturally as cloth gathers
    left.scale.set(k, 1, zScale);
    right.scale.set(k, 1, zScale);

    let idx = 0;
    for (const dir of [-1, 1]) {
      for (let i = 0; i < ringsPerSide; i++) {
        const t = i / waves;
        const x = dir * half - dir * t * panelW * k;
        dummy.position.set(x, 0, 0);
        dummy.updateMatrix();
        rings.setMatrixAt(idx++, dummy.matrix);
      }
    }
    rings.instanceMatrix.needsUpdate = true;
  };
  pose(0);

  return {
    parts: [rod, ...finials, ...brackets, rings, left, right],
    glow: [],
    lights: [],
    hit: [length + 0.12, rodY - bottom + 0.06, sheer ? 0.08 : 0.14, (rodY + bottom) / 2, rodZ],
    pose,
  };
}
