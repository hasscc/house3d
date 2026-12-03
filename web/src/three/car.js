import * as THREE from 'three';
import { at, box, mat } from './kit.js';

// Metres, with +z forward. The socket is behind the rear axle on the +x side.
const AXLE = 1.43;
const WHEEL_R = 0.36;
const ARCH_R = 0.42;
const PORT = [0.969, 0.75, -1.87];
const POST = [1.74, -2.16];

// Join closed cross-sections in order from rear to front. Each section is wound
// counterclockwise as seen from the front. Keep the normals continuous along the loft.
function shell(sections, profile, material, trim) {
  const xyz = [], surface = [], accent = [];
  const sides = profile(...sections[0]).length;
  for (let i = 0; i < sections.length; i++) {
    const [z, ...dims] = sections[i];
    const ring = profile(z, ...dims);
    for (const [x, y] of ring) xyz.push(x, y, z);
    if (i === 0) continue;
    const a = (i - 1) * sides, b = i * sides;
    for (let j = 0; j < sides; j++) {
      const k = (j + 1) % sides;
      (trim?.(i, j) ? accent : surface).push(a + j, a + k, b + j, a + k, b + k, b + j);
    }
  }
  const last = xyz.length / 3 - sides;
  for (let j = 1; j < sides - 1; j++) surface.push(0, j + 1, j, last, last + j, last + j + 1);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3));
  geo.setIndex(surface.concat(accent));
  geo.computeVertexNormals();
  if (accent.length) {
    geo.addGroup(0, surface.length, 0);
    geo.addGroup(surface.length, accent.length, 1);
  }
  return new THREE.Mesh(geo, material);
}

function shellProfile(z, w, top) {
  const d = Math.abs(Math.abs(z) - AXLE);
  const lip = d <= ARCH_R ? 0.36 + Math.sqrt(ARCH_R ** 2 - d ** 2)
    : Math.max(0.22, 0.36 - (d - ARCH_R) * 3.5);
  return [
    [-w * 0.79, 0.22], [w * 0.79, 0.22],
    [w * 0.92, lip], [w, Math.max(top - 0.13, lip + 0.04)],
    [w * 0.94, top - 0.029], [w * 0.73, top], [0, top + 0.025],
    [-w * 0.73, top], [-w * 0.94, top - 0.029],
    [-w, Math.max(top - 0.13, lip + 0.04)], [-w * 0.92, lip],
  ];
}

function coachwork(paint, glass, trim) {
  // Dense stations around each wheel arch, sparse across the broad door and hood surfaces.
  const stations = [[-2.4, 0.82, 1.02], [-2.34, 0.91, 1.08], [-2.21, 0.95, 1.1]];
  for (const axle of [-AXLE, AXLE]) {
    if (axle > 0) stations.push([0, 0.98, 1.08]);
    for (const d of [-0.47, -0.42, -0.38, -0.30, -0.18, 0, 0.18, 0.30, 0.38, 0.42, 0.47]) {
      const z = axle + d;
      stations.push([z, 0.98 - 0.018 * (d / 0.47) ** 2, axle < 0 ? 1.09 : 1.08 - d * 0.10]);
    }
  }
  stations.push([2.13, 0.96, 1.015], [2.31, 0.92, 0.98], [2.4, 0.84, 0.93]);
  const body = shell(stations, shellProfile, paint);
  // Tall, almost level roof, upright rear hatch and a long three-row window line.
  const canopy = shell([
    [-2.30, 0.81, 1.065, 1.12], [-2.13, 0.86, 1.08, 1.60],
    [-1.87, 0.865, 1.075, 1.76], [-0.9, 0.87, 1.07, 1.79],
    [-0.5, 0.87, 1.06, 1.79], [-0.44, 0.87, 1.06, 1.79],
    [0.38, 0.85, 1.055, 1.77], [0.65, 0.84, 1.05, 1.70],
    [1.22, 0.83, 1.045, 1.18], [1.4, 0.82, 1.04, 1.10],
  ], (_z, w, base, top) => {
    const h = top - base;
    return [
      [-w, base], [w, base], [w * 0.986, base + h * 0.31],
      [w * 0.88, base + h * 0.89], [w * 0.76, top - h * 0.018],
      [0, top], [-w * 0.76, top - h * 0.018], [-w * 0.88, base + h * 0.89],
      [-w * 0.986, base + h * 0.31],
    ];
  }, [glass, trim], (i, j) => (i >= 2 && i <= 8 && (j === 4 || j === 5)) || (i === 5 && j !== 0));
  return [body, canopy];
}

function lathe(points) {
  return new THREE.LatheGeometry(points.map(([r, y]) => new THREE.Vector2(r, y)), 28);
}

function wheels(rubber, alloy, trim) {
  const tyre = lathe([
    [0.235, -0.10], [0.305, -0.10], [0.34, -0.084], [WHEEL_R, -0.058],
    [WHEEL_R, 0.063], [0.346, 0.093], [0.318, 0.114], [0.27, 0.119],
    [0.235, 0.109], [0.235, -0.10],
  ]);
  const rim = lathe([[0.221, 0.102], [0.27, 0.113], [0.267, 0.126], [0.248, 0.123], [0.221, 0.109]]);
  // Five broad, swept aero spokes, with a dark round hub behind them.
  const xyz = [];
  for (let i = 0; i < 5; i++) {
    const a = i * 2 * Math.PI / 5, c = Math.cos(a), s = Math.sin(a);
    const blade = [[0.031, -0.028], [0.065, 0.046], [0.196, 0.116], [0.239, 0.033]];
    for (const j of [0, 1, 2, 0, 2, 3]) {
      const [x, z] = blade[j];
      xyz.push(x * c - z * s, 0.133, x * s + z * c);
    }
  }
  const spokes = new THREE.BufferGeometry();
  spokes.setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3));
  spokes.computeVertexNormals();
  const face = lathe([[0, 0.095], [0.224, 0.095], [0.224, 0.106], [0.071, 0.106], [0.064, 0.136], [0, 0.136]]);
  const parts = [];
  for (const x of [-1, 1]) for (const z of [-AXLE, AXLE]) {
    for (const [geo, material] of [[tyre, rubber], [rim, alloy], [spokes, alloy], [face, trim]]) {
      const mesh = at(new THREE.Mesh(geo, material), x * 0.814, WHEEL_R, z);
      mesh.rotation.z = -x * Math.PI / 2;
      parts.push(mesh);
    }
  }
  return parts;
}

function curve(points) {
  return new THREE.CatmullRomCurve3(points.map(([x, y, z]) => new THREE.Vector3(x, y, z)));
}

function tubing(path, radius, material, segments = 24) {
  return new THREE.Mesh(new THREE.TubeGeometry(path, segments, radius, 8, false), material);
}

function createCharging(trim, rubber) {
  const root = new THREE.Group();
  root.name = 'EV charging';
  const [x, z] = POST;
  const [px, py, pz] = PORT;
  const base = at(box(0.36, 0.075, 0.29, trim, { r: 0.03 }), x, 0, z);
  const post = at(box(0.14, 0.87, 0.15, trim, { r: 0.04 }), x, 0.06, z);
  const caseWhite = mat('#dfe5e8', { rough: 0.45 });
  const head = at(box(0.24, 0.36, 0.33, caseWhite, { r: 0.06 }), x, 0.79, z);
  const face = at(box(0.044, 0.24, 0.226, trim, { r: 0.02 }), x - 0.117, 0.85, z);
  const jack = at(box(0.081, 0.075, 0.087, rubber, { r: 0.023 }), x - 0.074, 0.754, z);
  const plug = at(box(0.142, 0.096, 0.099, trim, { r: 0.03 }), px + 0.072, py - 0.048, pz);
  const collar = at(box(0.037, 0.073, 0.076, caseWhite, { r: 0.014 }), px + 0.126, py - 0.037, pz);
  const path = curve([
    [x - 0.08, 0.77, z], [x - 0.075, 0.49, z - 0.034], [x + 0.005, 0.19, z + 0.09],
    [x - 0.14, 0.105, z + 0.36], [x - 0.45, 0.16, z + 0.54],
    [px + 0.26, 0.47, pz + 0.14], [px + 0.14, py - 0.045, pz],
  ]);
  const cable = tubing(path, 0.024, rubber, 32);
  cable.name = 'Charge cable';
  const count = 5, steps = 64;
  const samples = path.getSpacedPoints(steps);
  const marker = new THREE.InstancedMesh(
    new THREE.SphereGeometry(0.044, 8, 6), new THREE.MeshBasicMaterial({ color: '#57ff9e' }), count,
  );
  marker.name = 'Charging current';
  marker.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  // The dots stay near the cable; don't rebuild the instance bounds each frame.
  cable.geometry.computeBoundingBox();
  marker.boundingSphere = cable.geometry.boundingBox.clone().expandByScalar(0.08).getBoundingSphere(new THREE.Sphere());
  const matrix = new THREE.Matrix4();
  const motion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
  const speed = 0.9 / path.getLength(); // metres per second, converted to normalized cable distance
  let phase = 0, dirty = false;
  root.add(base, post, head, face, jack, cable, plug, collar, marker);
  // World batching must leave these separate so set() can change their visibility.
  root.traverse((object) => { object.userData.noBatch = true; });
  cable.visible = plug.visible = collar.visible = marker.visible = false;

  function placeDots() {
    for (let i = 0; i < count; i++) {
      const u = (phase + (i + 0.5) / count) % 1;
      const pos = u * steps;
      const k = Math.floor(pos), t = pos - k;
      const a = samples[k], b = samples[k + 1];
      const scale = Math.min(1, 20 * u, 20 * (1 - u));
      matrix.makeScale(scale, scale, scale);
      matrix.setPosition(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t + 0.025 * scale, a.z + (b.z - a.z) * t);
      marker.setMatrixAt(i, matrix);
    }
    marker.instanceMatrix.needsUpdate = true;
  }

  return {
    root,
    set(connected, charging) {
      const plugged = Boolean(connected);
      const active = plugged && Boolean(charging);
      if (plugged !== cable.visible || active !== marker.visible) dirty = true;
      if (active && !marker.visible) { phase = 0; placeDots(); }
      cable.visible = plug.visible = collar.visible = plugged;
      marker.visible = active;
    },
    update(dt) {
      const changed = dirty;
      dirty = false;
      if (!marker.visible || motion?.matches || dt <= 0) return changed;
      phase = (phase + dt * speed) % 1;
      placeDots();
      return true;
    },
  };
}

export function createCar(cfg = {}) {
  const paint = mat(cfg.color ?? '#535d70', { rough: 0.32, metal: 0.22 });
  const glass = mat('#25333f', { rough: 0.2, metal: 0.24 });
  const roof = mat('#19222b', { rough: 0.29, metal: 0.15 });
  const trim = mat('#282e37', { rough: 0.54 });
  const rubber = mat('#16191e');
  const alloy = mat('#bec8d3', { rough: 0.39, metal: 0.4 });
  const front = new THREE.MeshStandardMaterial({ color: '#9baab4', roughness: 0.24, emissive: '#e5f7ff', emissiveIntensity: 0 });
  const rear = new THREE.MeshStandardMaterial({ color: '#691e29', roughness: 0.27, emissive: '#ff233e', emissiveIntensity: 0 });
  front.userData.live = rear.userData.live = true;
  const parts = [...coachwork(paint, glass, roof), ...wheels(rubber, alloy, trim)];
  parts.push(
    at(box(1.52, 0.43, 0.16, trim, { r: 0.065 }), 0, 0.35, 2.352),
    at(box(1.38, 0.18, 0.15, trim, { r: 0.046 }), 0, 0.31, -2.345),
    at(box(1.36, 0.25, 0.045, rubber, { r: 0.018 }), 0, 0.58, 2.438),
    tubing(curve([
      [-0.916, 0.90, 2.30], [-0.76, 0.90, 2.421], [-0.46, 0.90, 2.432],
      [0, 0.90, 2.432], [0.46, 0.90, 2.432], [0.76, 0.90, 2.421], [0.916, 0.90, 2.30],
    ]), 0.023, front),
    tubing(curve([
      [-0.90, 1.01, -2.31], [-0.73, 1.00, -2.405], [-0.44, 0.99, -2.426],
      [0.44, 0.99, -2.426], [0.73, 1.00, -2.405], [0.90, 1.01, -2.31],
    ]), 0.022, rear),
    at(box(0.036, 0.132, 0.133, trim, { r: 0.014 }), PORT[0] - 0.017, PORT[1] - 0.066, PORT[2]),
  );
  for (const s of [-1, 1]) {
    parts.push(
      at(box(0.21, 0.105, 0.055, front, { r: 0.015 }), s * 0.793, 0.635, 2.396),
      at(box(0.21, 0.086, 0.18, paint, { r: 0.032 }), s * 0.896, 1.17, 0.87),
      at(box(0.025, 0.025, 0.14, alloy, { r: 0.008 }), s * 0.976, 0.945, -0.45),
      at(box(0.025, 0.025, 0.14, alloy, { r: 0.008 }), s * 0.976, 0.945, 0.43),
    );
  }
  const charging = createCharging(trim, rubber);
  const setCharging = charging.set;
  charging.set = (connected, active, powered = false) => {
    setCharging(connected, active);
    front.emissiveIntensity = powered ? 2.6 : 0;
    rear.emissiveIntensity = powered ? 1.7 : 0;
  };
  return { parts, glow: [], lights: [], hit: [2.19, 1.8, 4.94, 0.9], charging };
}
