// Stylized procedural car models (Xiaomi SU7, MPV, Mini EV) built from smooth extruded side
// profiles and signature lighting details. Coordinate convention matches li-one/: +Z forward,
// Y = 0 ground, centred on X = 0 and Z = 0.
import * as THREE from 'three';
import { at, box, cyl, mat } from './kit.js';
import { CAR_STYLES } from '../config.js';

export { CAR_STYLES };

function createMaterials(colorHex) {
  const paint = new THREE.MeshStandardMaterial({ color: colorHex, roughness: 0.24, metalness: 0.45 });
  const roofWhite = new THREE.MeshStandardMaterial({ color: '#f3f5f8', roughness: 0.28, metalness: 0.15 });
  const glossBlack = new THREE.MeshStandardMaterial({ color: '#171a20', roughness: 0.28, metalness: 0.25 });
  const glass = new THREE.MeshStandardMaterial({ color: '#141a24', roughness: 0.08, metalness: 0.35 });
  const chrome = new THREE.MeshStandardMaterial({ color: '#d4dae4', roughness: 0.18, metalness: 0.88 });
  const tireSidewall = new THREE.MeshStandardMaterial({ color: '#1e2128', roughness: 0.88, metalness: 0.04 });
  const alloy = new THREE.MeshStandardMaterial({ color: '#aeb5c2', roughness: 0.28, metalness: 0.82 });
  const brakeDisc = new THREE.MeshStandardMaterial({ color: '#78808d', roughness: 0.42, metalness: 0.78 });
  const drlGlow = new THREE.MeshStandardMaterial({
    color: '#3a404a', roughness: 0.2, emissive: new THREE.Color('#eef6ff'), emissiveIntensity: 0,
  });
  const projectorGlow = new THREE.MeshStandardMaterial({
    color: '#262b33', roughness: 0.15, emissive: new THREE.Color('#ffffff'), emissiveIntensity: 0,
  });
  const taillightRed = new THREE.MeshStandardMaterial({
    color: '#4a1015', roughness: 0.2, emissive: new THREE.Color('#ff222a'), emissiveIntensity: 0,
  });
  const dashboardScreen = new THREE.MeshStandardMaterial({
    color: '#1b2636', roughness: 0.25, emissive: new THREE.Color('#66b8ff'), emissiveIntensity: 0,
  });
  const glassTinted = new THREE.MeshStandardMaterial({
    color: '#0e141e', roughness: 0.06, metalness: 0.35, transparent: true, opacity: 0.72,
  });
  const interior = new THREE.MeshStandardMaterial({ color: '#272b33', roughness: 0.85, metalness: 0.05 });
  const seatLight = new THREE.MeshStandardMaterial({ color: '#b7b3ac', roughness: 0.82, metalness: 0.02 });
  return {
    paint, roofWhite, glossBlack, glass, glassTinted, chrome, tireSidewall, alloy, brakeDisc,
    drlGlow, projectorGlow, taillightRed, dashboardScreen, interior, seatLight,
  };
}

// Loft a smooth closed shell from cross-sections [{ z, yBot, yTop, wBot, wTop, arch }]
// so fastback cabins taper inward toward the roof (tumblehome) like a real coupe.
function loftCabin(sections, material) {
  const ringPts = (s) => {
    const hwB = s.wBot / 2, hwT = s.wTop / 2, ym = (s.yBot + s.yTop) / 2;
    const arch = s.arch ?? 0.025;
    return [
      [-hwB, s.yBot, s.z],
      [-hwB * 0.96 - hwT * 0.04, ym, s.z],
      [-hwT, s.yTop, s.z],
      [0, s.yTop + arch, s.z],
      [hwT, s.yTop, s.z],
      [hwB * 0.96 + hwT * 0.04, ym, s.z],
      [hwB, s.yBot, s.z],
    ];
  };
  const rings = sections.map(ringPts);
  const cols = rings[0].length;
  const pos = [];
  const idx = [];
  for (const r of rings) for (const p of r) pos.push(p[0], p[1], p[2]);
  for (let i = 0; i < rings.length - 1; i++) {
    for (let j = 0; j < cols - 1; j++) {
      const a = i * cols + j;
      const b = a + 1;
      const c = (i + 1) * cols + j + 1;
      const d = (i + 1) * cols + j;
      idx.push(a, c, b, a, d, c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return new THREE.Mesh(geo, material);
}

// Extrude a 2D side silhouette (points in [z, y]) along X, centred at x = 0.
function extrudeProfile(points, width, material, { bevel = 0.06, segments = 3 } = {}) {
  const shape = new THREE.Shape();
  shape.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i++) {
    const p = points[i];
    if (p.length === 4) shape.quadraticCurveTo(p[0], p[1], p[2], p[3]);
    else shape.lineTo(p[0], p[1]);
  }
  shape.closePath();
  const depth = Math.max(0.05, width - bevel * 2);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: segments,
    curveSegments: 16,
  });
  // ExtrudeGeometry builds in XY and extrudes along +Z. Map shape X -> +Z, shape Y -> +Y,
  // and extrude depth -> X centred around 0.
  geo.translate(0, 0, -depth / 2);
  geo.rotateY(-Math.PI / 2);
  return new THREE.Mesh(geo, material);
}

function makeWheel(radius, width, m, { spokes = 5, caliperColor = null, cap = false } = {}) {
  const g = new THREE.Group();
  const tire = cyl(radius, radius, width, m.tireSidewall, 28);
  tire.geometry.translate(0, -width / 2, 0);
  tire.rotation.z = Math.PI / 2;
  g.add(tire);

  const rimR = radius * 0.68;
  const rim = cyl(rimR, rimR, width + 0.008, m.glossBlack, 24);
  rim.geometry.translate(0, -(width + 0.008) / 2, 0);
  rim.rotation.z = Math.PI / 2;
  g.add(rim);

  const disc = cyl(rimR * 0.82, rimR * 0.82, width + 0.012, m.brakeDisc, 20);
  disc.geometry.translate(0, -(width + 0.012) / 2, 0);
  disc.rotation.z = Math.PI / 2;
  g.add(disc);

  for (const side of [-1, 1]) {
    const xOut = side * (width / 2 + 0.008);
    if (cap) {
      const cover = cyl(rimR * 0.94, rimR * 0.94, 0.012, m.roofWhite, 22);
      cover.geometry.translate(0, -0.006, 0);
      cover.rotation.z = Math.PI / 2;
      g.add(at(cover, xOut, 0, 0));
      const ring = new THREE.Mesh(new THREE.TorusGeometry(rimR * 0.62, 0.012, 8, 20), m.alloy);
      ring.rotation.y = Math.PI / 2;
      g.add(at(ring, xOut + side * 0.006, 0, 0));
    } else {
      const lip = new THREE.Mesh(new THREE.TorusGeometry(rimR * 0.94, 0.013, 8, 24), m.alloy);
      lip.rotation.y = Math.PI / 2;
      g.add(at(lip, xOut, 0, 0));
      for (let i = 0; i < spokes; i++) {
        const a = (i * Math.PI * 2) / spokes;
        const spoke = box(0.014, rimR * 0.9, 0.032, m.alloy, { r: 0.005 });
        spoke.geometry.translate(0, -rimR * 0.45, 0);
        spoke.position.set(xOut, Math.cos(a) * rimR * 0.44, Math.sin(a) * rimR * 0.44);
        spoke.rotation.x = a;
        g.add(spoke);
      }
      if (caliperColor) {
        const cal = box(0.022, rimR * 0.44, rimR * 0.26, mat(caliperColor, { rough: 0.35, metal: 0.25 }), { r: 0.008 });
        g.add(at(cal, xOut - side * 0.014, -rimR * 0.14, rimR * 0.45));
      }
    }
    const hub = cyl(radius * 0.16, radius * 0.16, 0.016, m.chrome, 14);
    hub.geometry.translate(0, -0.008, 0);
    hub.rotation.z = Math.PI / 2;
    g.add(at(hub, xOut + side * 0.004, 0, 0));
  }
  return g;
}

function addWheelSet(root, { track, zFront, zRear, radius, width }, m, opts) {
  for (const z of [zFront, zRear]) {
    for (const sx of [-1, 1]) {
      const w = makeWheel(radius, width, m, opts);
      at(w, sx * track, radius, z);
      root.add(w);
    }
  }
}

function addMirrors(root, { x, y, z, colorMat, stemMat }) {
  for (const sx of [-1, 1]) {
    root.add(at(box(0.09, 0.035, 0.055, stemMat, { r: 0.01 }), sx * (x - 0.03), y - 0.01, z));
    root.add(at(box(0.15, 0.085, 0.12, colorMat, { r: 0.03 }), sx * (x + 0.05), y, z - 0.02));
  }
}

/* ---------- 1. Xiaomi SU7: refined low-slung fastback EV coupe ---------- */

function buildSU7(cfg) {
  const spec = CAR_STYLES.su7;
  const m = createMaterials(cfg.color || spec.defaultColor);
  const root = new THREE.Group();

  // Main sculptural lower body (low diving nose, sleek waist, ducktail rear)
  const lower = extrudeProfile([
    [-2.43, 0.24], [-2.47, 0.44], [-2.41, 0.88], [-1.76, 0.95],
    [1.12, 0.90], [1.96, 0.79], [2.42, 0.61], [2.49, 0.36], [2.38, 0.18],
    [-2.29, 0.19],
  ], 1.84, m.paint, { bevel: 0.08, segments: 4 });
  root.add(lower);

  // Wide muscular front & rear haunches (widebody shoulders over the wheel arches)
  for (const sx of [-1, 1]) {
    const rearHaunch = extrudeProfile([
      [-2.32, 0.36], [-2.22, 0.82], [-1.62, 0.93], [-0.94, 0.88], [-0.88, 0.34],
    ], 0.24, m.paint, { bevel: 0.055, segments: 3 });
    at(rearHaunch, sx * 0.85, 0, 0);
    root.add(rearHaunch);

    const frontHaunch = extrudeProfile([
      [0.98, 0.34], [1.14, 0.86], [1.68, 0.83], [2.24, 0.64], [2.28, 0.30],
    ], 0.21, m.paint, { bevel: 0.05, segments: 3 });
    at(frontHaunch, sx * 0.84, 0, 0);
    root.add(frontHaunch);

    // Sculpted hood power-dome creases
    const crease = at(box(0.14, 0.032, 1.12, m.paint, { r: 0.014 }), sx * 0.50, 0.825, 1.58);
    crease.rotation.x = 0.11;
    crease.rotation.y = -sx * 0.07;
    root.add(crease);

    // Dark wheel-well liners behind each wheel
    for (const wz of [1.50, -1.50]) {
      const liner = cyl(0.39, 0.39, 0.26, m.glossBlack, 20);
      liner.geometry.translate(0, -0.13, 0);
      liner.rotation.z = Math.PI / 2;
      root.add(at(liner, sx * 0.78, 0.36, wz));
    }

    // Semi-flush door handles (front & rear doors)
    for (const hz of [0.24, -0.58]) {
      root.add(at(box(0.022, 0.04, 0.16, m.glossBlack, { r: 0.01 }), sx * 0.922, 0.79, hz));
      root.add(at(box(0.024, 0.022, 0.13, m.paint, { r: 0.008 }), sx * 0.93, 0.798, hz));
    }

    // Front fender aero vent gill & side-view ADAS camera pod
    root.add(at(box(0.026, 0.18, 0.07, m.glossBlack, { r: 0.012 }), sx * 0.94, 0.56, 1.06));
    root.add(at(box(0.04, 0.045, 0.09, m.glossBlack, { r: 0.015 }), sx * 0.945, 0.74, 1.04));

    // Side window chrome/dark beltline trim
    root.add(at(box(0.016, 0.016, 2.38, m.glossBlack, { r: 0.005 }), sx * 0.84, 0.91, -0.22));
  }

  // Tapered fastback panoramic glass greenhouse (tumblehome inward toward the roof)
  const cabin = loftCabin([
    { z: -1.86, yBot: 0.92, yTop: 0.96, wBot: 1.50, wTop: 1.32, arch: 0.01 },
    { z: -1.32, yBot: 0.93, yTop: 1.24, wBot: 1.62, wTop: 1.26, arch: 0.025 },
    { z: -0.68, yBot: 0.92, yTop: 1.40, wBot: 1.66, wTop: 1.24, arch: 0.032 },
    { z: -0.10, yBot: 0.91, yTop: 1.43, wBot: 1.66, wTop: 1.24, arch: 0.034 },
    { z: 0.48, yBot: 0.90, yTop: 1.32, wBot: 1.64, wTop: 1.24, arch: 0.026 },
    { z: 1.20, yBot: 0.88, yTop: 0.92, wBot: 1.54, wTop: 1.38, arch: 0.01 },
  ], m.glassTinted);
  root.add(cabin);

  // Sleek painted A-B-C roof arch rails framing the panoramic glass roof
  for (const sx of [-1, 1]) {
    const rail = extrudeProfile([
      [-1.78, 0.95], [-1.18, 1.29], [-0.46, 1.445], [0.22, 1.425], [0.60, 1.27], [1.14, 0.91],
      [1.05, 0.90], [0.54, 1.23], [0.18, 1.385], [-0.46, 1.40], [-1.14, 1.25], [-1.68, 0.94],
    ], 0.09, m.paint, { bevel: 0.018, segments: 2 });
    at(rail, sx * 0.64, 0, 0);
    root.add(rail);
  }

  // Signature roof-mounted pebble LiDAR sensor pod above windshield
  root.add(at(box(0.24, 0.055, 0.28, m.glossBlack, { r: 0.024 }), 0, 1.375, 0.44));
  root.add(at(box(0.18, 0.028, 0.04, m.glass, { r: 0.01 }), 0, 1.385, 0.57));

  // Visible minimalist interior through the panoramic glass (dash, 16.1" screen, sport seats)
  root.add(at(box(1.36, 0.24, 0.42, m.interior, { r: 0.04 }), 0, 0.66, 0.66));
  root.add(at(box(0.32, 0.19, 0.025, m.dashboardScreen, { r: 0.01 }), 0, 0.84, 0.56));
  const wheel = new THREE.Mesh(new THREE.TorusGeometry(0.145, 0.018, 8, 20), m.interior);
  wheel.rotation.x = 0.35;
  root.add(at(wheel, -0.36, 0.86, 0.48));
  for (const sx of [-1, 1]) {
    const seatBack = at(box(0.42, 0.58, 0.12, m.seatLight, { r: 0.05 }), sx * 0.36, 0.56, -0.14);
    seatBack.rotation.x = -0.22;
    root.add(seatBack);
    root.add(at(box(0.42, 0.12, 0.46, m.seatLight, { r: 0.04 }), sx * 0.36, 0.48, 0.08));
  }
  const rearBench = at(box(1.24, 0.46, 0.14, m.seatLight, { r: 0.05 }), 0, 0.58, -0.96);
  rearBench.rotation.x = -0.2;
  root.add(rearBench);

  // Sport aero kit: front carbon splitter, side skirts, 5-fin rear diffuser
  root.add(at(box(1.90, 0.075, 4.78, m.glossBlack, { r: 0.028 }), 0, 0.135, 0.02));
  root.add(at(box(1.86, 0.045, 0.22, m.glossBlack, { r: 0.018 }), 0, 0.16, 2.40));
  root.add(at(box(1.58, 0.17, 0.12, m.glossBlack, { r: 0.03 }), 0, 0.18, -2.42));
  for (let i = -2; i <= 2; i++) {
    root.add(at(box(0.024, 0.14, 0.15, m.glossBlack, { r: 0.006 }), i * 0.26, 0.175, -2.44));
  }

  // Active electric rear wing on twin struts
  root.add(at(box(1.44, 0.032, 0.19, m.paint, { r: 0.012 }), 0, 0.99, -2.29));
  root.add(at(box(1.44, 0.016, 0.14, m.glossBlack, { r: 0.006 }), 0, 0.975, -2.30));
  for (const sx of [-1, 1]) {
    root.add(at(box(0.04, 0.07, 0.09, m.glossBlack, { r: 0.008 }), sx * 0.46, 0.93, -2.26));
  }

  // Front silver emblem badge + lower active trapezoid grille + side aero air curtains
  root.add(at(box(0.095, 0.016, 0.095, m.chrome, { r: 0.02 }), 0, 0.70, 2.26));
  root.add(at(box(1.16, 0.17, 0.08, m.glossBlack, { r: 0.03 }), 0, 0.24, 2.46));
  for (const sx of [-1, 1]) {
    const airCurtain = at(box(0.24, 0.24, 0.08, m.glossBlack, { r: 0.035 }), sx * 0.78, 0.34, 2.38);
    airCurtain.rotation.y = -sx * 0.28;
    root.add(airCurtain);

    // Signature teardrop "mi" headlights: gloss housing + centre DRL bar + 4 matrix projectors
    const housing = at(box(0.44, 0.17, 0.38, m.glossBlack, { r: 0.065 }), sx * 0.66, 0.62, 2.24);
    housing.rotation.y = -sx * 0.26;
    housing.rotation.x = 0.14;
    root.add(housing);

    const drl = at(box(0.40, 0.026, 0.06, m.drlGlow, { r: 0.01 }), sx * 0.67, 0.695, 2.41);
    drl.rotation.y = -sx * 0.26;
    root.add(drl);

    for (const dy of [0.032, -0.032]) {
      for (const dx of [-0.08, 0.08]) {
        const lens = at(box(0.09, 0.034, 0.045, m.projectorGlow, { r: 0.014 }), sx * 0.66 + dx, 0.695 + dy, 2.405);
        lens.rotation.y = -sx * 0.26;
        root.add(lens);
      }
    }
  }

  // Signature Saturn-ring wrap-around taillight (upper & lower halo bars + upturned side hooks)
  root.add(at(box(1.68, 0.14, 0.075, m.glossBlack, { r: 0.035 }), 0, 0.74, -2.44));
  root.add(at(box(1.60, 0.038, 0.045, m.taillightRed, { r: 0.016 }), 0, 0.79, -2.47));
  root.add(at(box(1.48, 0.024, 0.04, m.taillightRed, { r: 0.01 }), 0, 0.72, -2.47));
  for (const sx of [-1, 1]) {
    root.add(at(box(0.048, 0.10, 0.22, m.taillightRed, { r: 0.016 }), sx * 0.83, 0.745, -2.37));
  }
  // Rear chrome wordmark strip & license recess
  root.add(at(box(0.38, 0.018, 0.02, m.chrome, { r: 0.005 }), 0, 0.84, -2.45));
  root.add(at(box(0.50, 0.14, 0.04, m.glossBlack, { r: 0.015 }), 0, 0.44, -2.46));

  // Aerodynamic frameless side mirrors with turn-signal strip
  addMirrors(root, { x: 0.90, y: 0.96, z: 0.74, colorMat: m.paint, stemMat: m.glossBlack });
  for (const sx of [-1, 1]) {
    root.add(at(box(0.11, 0.014, 0.02, m.drlGlow, { r: 0.005 }), sx * 0.96, 1.00, 0.785));
  }

  // 20-inch twin-spoke sport wheels with yellow performance calipers
  addWheelSet(root, { track: 0.855, zFront: 1.50, zRear: -1.50, radius: 0.355, width: 0.255 }, m, {
    spokes: 5, caliperColor: '#f2c12e',
  });

  return {
    parts: [root],
    materials: m,
    port: [-0.96, 0.78, -1.62],
    post: [-1.48, -2.02],
    hit: [2.16, 1.55, spec.length, 0.75],
  };
}

/* ---------- 2. MPV: upright executive family van ---------- */

function buildMPV(cfg) {
  const spec = CAR_STYLES.mpv;
  const m = createMaterials(cfg.color || spec.defaultColor);
  const root = new THREE.Group();

  // Tall boxy lower body with short hood
  const lower = extrudeProfile([
    [-2.52, 0.24], [-2.54, 1.06], [1.46, 1.08], [2.26, 0.98],
    [2.54, 0.84], [2.56, 0.32], [2.46, 0.20], [-2.42, 0.20],
  ], 1.92, m.paint, { bevel: 0.065 });
  root.add(lower);

  // Full-length blacked-out privacy glass greenhouse (floating roof effect)
  const cabin = extrudeProfile([
    [-2.46, 1.02], [-2.36, 1.78], [1.04, 1.80], [1.64, 1.02],
  ], 1.76, m.glass, { bevel: 0.045 });
  root.add(cabin);

  // Floating painted roof cap + rear roof spoiler
  const roof = extrudeProfile([
    [-2.46, 1.76], [-2.36, 1.86], [1.02, 1.87], [1.14, 1.77],
  ], 1.66, m.paint, { bevel: 0.035 });
  root.add(roof);

  // Side lower trim & sliding-door track groove
  root.add(at(box(1.94, 0.09, 4.94, m.glossBlack, { r: 0.025 }), 0, 0.16, 0));
  for (const sx of [-1, 1]) {
    root.add(at(box(0.016, 0.024, 1.38, m.glossBlack, { r: 0.006 }), sx * 0.96, 1.02, -1.62));
    root.add(at(box(0.018, 0.022, 3.65, m.chrome, { r: 0.006 }), sx * 0.96, 1.06, -0.35));
  }

  // Prominent vertical executive grille with chrome slats
  root.add(at(box(1.42, 0.56, 0.08, m.glossBlack, { r: 0.03 }), 0, 0.30, 2.53));
  for (let i = -3; i <= 3; i++) {
    root.add(at(box(0.032, 0.50, 0.035, m.chrome, { r: 0.01 }), i * 0.18, 0.33, 2.57));
  }

  // Full-width upper DRL bar + stacked headlights
  root.add(at(box(1.76, 0.045, 0.05, m.drlGlow, { r: 0.018 }), 0, 0.92, 2.55));
  for (const sx of [-1, 1]) {
    root.add(at(box(0.24, 0.16, 0.06, m.glossBlack, { r: 0.025 }), sx * 0.78, 0.66, 2.53));
    root.add(at(box(0.16, 0.11, 0.04, m.projectorGlow, { r: 0.02 }), sx * 0.78, 0.685, 2.56));
  }

  // Straight full-width taillight bar
  root.add(at(box(1.80, 0.12, 0.06, m.glossBlack, { r: 0.025 }), 0, 0.98, -2.53));
  root.add(at(box(1.74, 0.06, 0.04, m.taillightRed, { r: 0.018 }), 0, 1.01, -2.56));

  addMirrors(root, { x: 0.95, y: 1.12, z: 1.24, colorMat: m.paint, stemMat: m.glossBlack });
  addWheelSet(root, { track: 0.87, zFront: 1.56, zRear: -1.56, radius: 0.35, width: 0.24 }, m, {
    spokes: 7,
  });

  return {
    parts: [root],
    materials: m,
    port: [-0.96, 0.86, -1.68],
    post: [-1.48, -2.08],
    hit: [2.2, 1.92, spec.length, 0.95],
  };
}

/* ---------- 3. Mini EV: cute compact city box ---------- */

function buildMiniEV(cfg) {
  const spec = CAR_STYLES.mini;
  const m = createMaterials(cfg.color || spec.defaultColor);
  const root = new THREE.Group();

  // Friendly rounded compact lower body
  const lower = extrudeProfile([
    [-1.46, 0.22], [-1.50, 0.90], [0.92, 0.92], [1.38, 0.84],
    [1.52, 0.64], [1.50, 0.24], [1.40, 0.18], [-1.38, 0.18],
  ], 1.48, m.paint, { bevel: 0.07 });
  root.add(lower);

  // Upright cute greenhouse
  const cabin = extrudeProfile([
    [-1.40, 0.86], [-1.30, 1.52], [0.58, 1.54], [1.02, 0.86],
  ], 1.36, m.glass, { bevel: 0.045 });
  root.add(cabin);

  // Contrast white floating roof
  const roof = extrudeProfile([
    [-1.36, 1.50], [-1.28, 1.61], [0.56, 1.61], [0.68, 1.50],
  ], 1.32, m.roofWhite, { bevel: 0.04 });
  root.add(roof);

  // Lower black bumper trim
  root.add(at(box(1.50, 0.08, 2.94, m.glossBlack, { r: 0.03 }), 0, 0.14, 0));

  // Cute front face: gloss black visor + round headlights with glowing DRL rings
  root.add(at(box(1.26, 0.22, 0.06, m.glossBlack, { r: 0.06 }), 0, 0.66, 1.49));
  for (const sx of [-1, 1]) {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.085, 0.018, 10, 22), m.drlGlow);
    at(ring, sx * 0.48, 0.77, 1.525);
    root.add(ring);
    const bulb = cyl(0.056, 0.056, 0.03, m.projectorGlow, 18);
    bulb.rotation.x = Math.PI / 2;
    at(bulb, sx * 0.48, 0.77, 1.505);
    root.add(bulb);
  }
  // Cute smiling lower bumper slot
  root.add(at(box(0.68, 0.10, 0.06, m.glossBlack, { r: 0.04 }), 0, 0.30, 1.50));

  // Compact rounded-square taillights
  root.add(at(box(1.22, 0.20, 0.05, m.glossBlack, { r: 0.05 }), 0, 0.68, -1.48));
  for (const sx of [-1, 1]) {
    root.add(at(box(0.22, 0.16, 0.045, m.taillightRed, { r: 0.045 }), sx * 0.46, 0.70, -1.50));
  }

  addMirrors(root, { x: 0.72, y: 0.96, z: 0.64, colorMat: m.roofWhite, stemMat: m.glossBlack });
  addWheelSet(root, { track: 0.67, zFront: 1.01, zRear: -1.01, radius: 0.265, width: 0.17 }, m, {
    cap: true,
  });

  return {
    parts: [root],
    materials: m,
    port: [-0.74, 0.72, -0.96],
    post: [-1.24, -1.28],
    hit: [1.74, 1.66, spec.length, 0.82],
  };
}

export function buildStylizedCar(style, cfg) {
  if (style === 'su7') return buildSU7(cfg);
  if (style === 'mpv') return buildMPV(cfg);
  if (style === 'mini') return buildMiniEV(cfg);
  return null;
}
