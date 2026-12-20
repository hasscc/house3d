import * as THREE from 'three';
import { at, box, mat } from './kit.js';

import { createBody } from './li-one/body.js';
import { createGreenhouse } from './li-one/greenhouse.js';
import { createInterior } from './li-one/interior.js';
import { createWheels } from './li-one/wheels.js';
import { createCarMaterials } from './li-one/materials.js';
import { beltlineYAtZ, bodyHalfWidthAtZ, clamp, flankProfileFactor, CAR_SPECS } from './li-one/specs.js';
import { buildStylizedCar } from './car-models.js';

// Default Li ONE charge port & wallbox coordinates (metres, +Z forward).
const liPortZ = -1.52;
const liPortY = 0.905;
const { rockerY } = CAR_SPECS;
const liPortV = clamp((liPortY - rockerY) / (beltlineYAtZ(liPortZ) - rockerY), 0, 1);
const liPortX = -bodyHalfWidthAtZ(liPortZ) * flankProfileFactor(liPortV, liPortZ);
const LI_PORT = [liPortX, liPortY, liPortZ];
const LI_POST = [-1.48, -1.96];

function curve(points) {
  return new THREE.CatmullRomCurve3(points.map(([x, y, z]) => new THREE.Vector3(x, y, z)));
}

function tubing(path, radius, material, segments = 24) {
  return new THREE.Mesh(new THREE.TubeGeometry(path, segments, radius, 8, false), material);
}

function createCharging({ paint, glossBlack: trim, tireSidewall: rubber }, port = LI_PORT, postPos = LI_POST) {
  const root = new THREE.Group();
  root.name = 'EV charging';
  const [x, z] = postPos;
  const [px, py, pz] = port;
  const base = at(box(0.36, 0.075, 0.29, trim, { r: 0.03 }), x, 0, z);
  const post = at(box(0.14, 0.87, 0.15, trim, { r: 0.04 }), x, 0.06, z);
  const caseWhite = mat('#dfe5e8', { rough: 0.45 });
  const head = at(box(0.24, 0.36, 0.33, caseWhite, { r: 0.06 }), x, 0.79, z);
  const face = at(box(0.044, 0.24, 0.226, trim, { r: 0.02 }), x + 0.117, 0.85, z);
  const jack = at(box(0.081, 0.075, 0.087, rubber, { r: 0.023 }), x + 0.074, 0.754, z);
  const socket = at(box(0.028, 0.136, 0.16, trim, { r: 0.012 }), px, py - 0.068, pz);
  const door = new THREE.Group();
  door.position.set(px - 0.018, py, pz + 0.079);
  door.add(at(box(0.011, 0.132, 0.158, paint, { r: 0.005 }), 0, -0.066, -0.079));
  const plug = at(box(0.142, 0.096, 0.099, trim, { r: 0.03 }), px - 0.072, py - 0.048, pz);
  const collar = at(box(0.037, 0.073, 0.076, caseWhite, { r: 0.014 }), px - 0.126, py - 0.037, pz);
  const path = curve([
    [x + 0.08, 0.77, z], [x + 0.07, 0.47, z - 0.025],
    [x + 0.02, 0.19, z + 0.10], [x + 0.08, 0.14, z + 0.28],
    [px - 0.24, 0.46, pz - 0.035], [px - 0.14, py - 0.045, pz],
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
  root.add(base, post, head, face, jack, socket, door, cable, plug, collar, marker);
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
      door.rotation.y = plugged ? 1.42 : 0;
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

function buildLiOne(cfg) {
  const m = createCarMaterials(cfg.color);
  return {
    parts: [createBody(m), createGreenhouse(m), createWheels(m).group, createInterior(m)],
    materials: m,
    halos: [m.drlHalo, m.headlightFlare, m.taillightHalo, m.taillightFlare],
    port: LI_PORT,
    post: LI_POST,
    hit: [2.22, 1.8, CAR_SPECS.length, 0.9],
  };
}

export function createCar(cfg) {
  const style = cfg.model || 'su7';
  const built = style === 'li-one' ? buildLiOne(cfg) : (buildStylizedCar(style, cfg) || buildStylizedCar('su7', cfg));
  const { parts, materials: m, port, post, hit, halos = [] } = built;
  for (const part of parts) part.traverse((o) => {
    // Like other fixtures, do not add shadow passes for every small detail.
    o.castShadow = o.receiveShadow = false;
    if (o.material?.transparent) o.userData.noBatch = true;
  });
  const charging = createCharging(m, port, post);
  const setCharging = charging.set;
  const emitters = [m.drlGlow, m.projectorGlow, m.taillightRed, m.dashboardScreen].filter(Boolean);
  for (const material of emitters) material.userData.live = true;
  charging.set = (connected, active, powered) => {
    setCharging(connected, active);
    if (m.drlGlow) {
      m.drlGlow.color.set(powered ? '#ffffff' : '#3a404a');
      m.drlGlow.emissiveIntensity = powered ? 3.8 : 0;
    }
    if (m.projectorGlow) {
      m.projectorGlow.color.set(powered ? '#ffffff' : '#262b33');
      m.projectorGlow.emissiveIntensity = powered ? 5.2 : 0;
    }
    if (m.taillightRed) {
      m.taillightRed.color.set(powered ? '#ff222a' : '#4a1015');
      m.taillightRed.emissiveIntensity = powered ? 3.2 : 0;
    }
    if (m.dashboardScreen) m.dashboardScreen.emissiveIntensity = powered ? 0.85 : 0;
    for (const halo of halos) halo.visible = powered;
  };
  charging.set(false, false, false);
  return { parts, glow: [], lights: [], hit, charging };
}
