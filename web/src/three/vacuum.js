import * as THREE from 'three';
import { at, box, cyl, mat } from './kit.js';

const DECK_FRONT = 0.218;
const DOCK_BACK = -0.286;
const WHEEL_X = 0.116;
const WHEEL_Z = -0.018;
const WHEEL_RADIUS = 0.020;

// A single molded shell with an open-bottom bay. Extrusion runs from the back towards +Z.
function dockShell(material) {
  const halfWidth = 0.195;
  const halfMouth = 0.178;
  const roof = 0.146;
  const top = 0.560;
  const bevel = 0.004;
  const shape = new THREE.Shape();
  shape.moveTo(-halfWidth, bevel);
  shape.lineTo(-halfWidth, top - 0.015);
  shape.quadraticCurveTo(-halfWidth, top, -halfWidth + 0.015, top);
  shape.lineTo(halfWidth - 0.015, top);
  shape.quadraticCurveTo(halfWidth, top, halfWidth, top - 0.015);
  shape.lineTo(halfWidth, bevel);
  shape.lineTo(halfMouth, bevel);
  shape.lineTo(halfMouth, roof - 0.010);
  shape.quadraticCurveTo(halfMouth, roof, halfMouth - 0.010, roof);
  shape.lineTo(-halfMouth + 0.010, roof);
  shape.quadraticCurveTo(-halfMouth, roof, -halfMouth, roof - 0.010);
  shape.lineTo(-halfMouth, bevel);
  shape.closePath();
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: 0.334, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 2, curveSegments: 5,
  });
  return at(new THREE.Mesh(geometry, material), 0, 0, DOCK_BACK + bevel);
}

// Thin sloping apron. The wells let the docked drive wheels sit at the same Y as on the floor.
function dockDeck(material) {
  const shape = new THREE.Shape();
  const front = -DECK_FRONT; // the shape's +Y maps to -Z
  const back = -DOCK_BACK;
  shape.moveTo(-0.191, 0.026);
  shape.lineTo(-0.191, front + 0.020);
  shape.quadraticCurveTo(-0.191, front, -0.171, front);
  shape.lineTo(0.171, front);
  shape.quadraticCurveTo(0.191, front, 0.191, front + 0.020);
  shape.lineTo(0.191, 0.026);
  shape.lineTo(0.190, back);
  shape.lineTo(-0.190, back);
  shape.closePath();

  for (const x of [-WHEEL_X, WHEEL_X]) {
    const well = new THREE.Path();
    const y = -WHEEL_Z;
    well.moveTo(x - 0.020, y - 0.036);
    well.lineTo(x + 0.020, y - 0.036);
    well.lineTo(x + 0.020, y + 0.036);
    well.lineTo(x - 0.020, y + 0.036);
    well.closePath();
    shape.holes.push(well);
  }

  const geometry = new THREE.ExtrudeGeometry(shape, { depth: 0.009, bevelEnabled: false, curveSegments: 6 });
  geometry.rotateX(-Math.PI / 2);
  const p = geometry.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    const slope = (p.getZ(i) - DOCK_BACK) / (DECK_FRONT - DOCK_BACK);
    p.setY(i, p.getY(i) * (1 - 0.78 * slope));
  }
  geometry.computeVertexNormals();
  return new THREE.Mesh(geometry, material);
}

function turned(profile, material, segments) {
  const points = profile.map(([radius, y]) => new THREE.Vector2(radius, y));
  return new THREE.Mesh(new THREE.LatheGeometry(points, segments), material);
}

function vacuumMotion(robot) {
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.192, 0.205, 40),
    new THREE.MeshBasicMaterial({ color: '#42dfbd', transparent: true, opacity: 0.6, depthWrite: false }));
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.012;
  ring.visible = false;
  ring.userData.noBatch = true;
  robot.add(ring);
  const reduced = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
  const pos = robot.position;
  let fromX = 0, fromZ = 0, toX = 0, toZ = 0;
  let fromYaw = 0, toYaw = 0;
  let elapsed = 0, duration = 0, phase = 0;

  function drawRing() {
    const t = reduced?.matches ? 0 : phase;
    ring.scale.setScalar(1 + t * 0.55);
    ring.material.opacity = 0.6 * (1 - t);
  }

  return {
    set(offset, rotation, { cleaning = false, docked = false, offline = false } = {}) {
      const visible = robot.visible;
      robot.visible = offset !== null && !offline;
      // An offline robot has no trusted location; show the alert at its fixed dock.
      const parent = offline ? robot.parent : robot;
      const ringVisible = offline || (robot.visible && cleaning);
      if (ring.parent !== parent) {
        parent.add(ring);
        ring.position.y = 0.012 + (offline ? pos.y : 0);
        ring.material.color.set(offline ? '#ff4d59' : '#42dfbd');
        phase = 0;
      } else if (ring.visible !== ringVisible) phase = 0;
      ring.visible = ringVisible;
      if (ring.visible) drawRing();
      if (!robot.visible) { duration = 0; return; }
      // Convert the plan offset into the dock's local axes.
      const [x, z] = offset, c = Math.cos(rotation), s = Math.sin(rotation);
      const nx = x * c - z * s, nz = z * c + x * s;
      if (!visible || docked) {
        fromYaw = toYaw = robot.rotation.y = 0;
      } else if (nx !== toX || nz !== toZ) {
        const dx = nx - pos.x, dz = nz - pos.z;
        fromYaw = robot.rotation.y;
        // Ignore small coordinate jitter; the model's nose points along local +Z.
        if (Math.hypot(dx, dz) >= 0.03) {
          const delta = Math.atan2(dx, dz) - fromYaw;
          toYaw = fromYaw + Math.atan2(Math.sin(delta), Math.cos(delta));
        }
      }
      if (!visible || docked || reduced?.matches) {
        pos.x = toX = nx;
        pos.z = toZ = nz;
        robot.rotation.y = toYaw;
        duration = 0;
      } else if (nx !== toX || nz !== toZ) {
        fromX = pos.x; fromZ = pos.z;
        toX = nx; toZ = nz;
        elapsed = 0;
        // Smoothstep peaks at 1.5× average speed. Don't cap duration on long hops.
        duration = Math.max(1.2, 1.5 * Math.hypot(toX - fromX, toZ - fromZ) / 0.2);
      }
    },
    update(dt, onFloor) {
      let changed = false;
      if (duration > 0) {
        elapsed += dt;
        const t = !onFloor || reduced?.matches ? 1 : Math.min(1, elapsed / duration);
        const k = t * t * (3 - 2 * t);
        pos.x = t === 1 ? toX : fromX + (toX - fromX) * k;
        pos.z = t === 1 ? toZ : fromZ + (toZ - fromZ) * k;
        const turn = !onFloor || reduced?.matches ? 1 : Math.min(1, elapsed / 0.3);
        robot.rotation.y = fromYaw + (toYaw - fromYaw) * turn * turn * (3 - 2 * turn);
        if (t === 1) duration = 0;
        changed = true;
      }
      if (onFloor && ring.visible && phase !== 0 && reduced?.matches) {
        phase = 0;
        drawRing();
        changed = true;
      } else if (onFloor && ring.visible && !reduced?.matches) {
        phase = (phase + dt / 1.25) % 1;
        drawRing();
        changed = true;
      }
      return onFloor && changed;
    },
  };
}

/** Floor-standing fixture in metres. The robot's ground-level origin is its docked drive pivot. */
export function createVacuum() {
  const white = mat('#ecebea', { rough: 0.48 });
  const cover = mat('#f7f7f6', { rough: 0.41 });
  const deck = mat('#dededc');
  const trim = mat('#bcbdbd', { rough: 0.42 });
  const bay = mat('#575859');
  const rubber = mat('#2e2f30');
  const bezel = mat('#525556', { rough: 0.45 });
  const glass = mat('#252829', { rough: 0.24 });
  const optic = mat('#626d72', { rough: 0.26 });

  const parts = [
    dockShell(white),
    dockDeck(deck),
    // Recessed wall and ceiling keep the bay distinct even in diffuse room light.
    at(box(0.364, 0.146, 0.096, bay), 0, 0.009, -0.235),
    at(box(0.351, 0.008, 0.225, bay, { r: 0.003 }), 0, 0.140, -0.066),
    at(box(0.370, 0.004, 0.006, trim, { r: 0 }), 0, 0.293, 0.054),
    at(box(0.370, 0.257, 0.009, cover, { r: 0.003 }), 0, 0.297, 0.054),
    // Small, unlit status mark on the otherwise plain upper door.
    at(box(0.017, 0.004, 0.002, trim, { r: 0 }), 0, 0.463, 0.059),
  ];

  const robot = new THREE.Group();
  robot.add(
    turned([[0, 0.012], [0.143, 0.012], [0.158, 0.015], [0.167, 0.022],
      [0.170, 0.030], [0.167, 0.035], [0, 0.035]], bezel, 48),
    turned([[0, 0.031], [0.163, 0.031], [0.170, 0.036], [0.172, 0.041],
      [0.172, 0.069], [0.169, 0.078], [0.162, 0.084], [0.153, 0.086],
      [0, 0.086]], white, 48),
    // A tinted forward sensor window in the curved bumper.
    at(box(0.103, 0.032, 0.016, bezel, { r: 0.005 }), 0, 0.037, 0.165),
    at(box(0.090, 0.024, 0.006, glass), 0, 0.041, 0.172),
    at(cyl(0.007, 0.007, 0.002, optic, 16).rotateX(Math.PI / 2), -0.022, 0.053, 0.175),
    at(box(0.019, 0.009, 0.002, bezel, { r: 0 }), 0.019, 0.048, 0.175),
    // Raised lidar puck: smoked band under the rolled top cap.
    at(cyl(0.040, 0.040, 0.014, glass, 32), 0, 0.085, -0.025),
    at(turned([[0, 0], [0.039, 0], [0.043, 0.003], [0.043, 0.008],
      [0.039, 0.011], [0, 0.011]], cover, 32), 0, 0.099, -0.025),
    at(box(0.012, 0.005, 0.002, mat('#83685a'), { r: 0 }), 0, 0.091, 0.015),
    at(box(0.035, 0.002, 0.012, trim, { r: 0 }), 0, 0.085, 0.086),
    at(cyl(0.004, 0.004, 0.002, cover, 12), -0.008, 0.086, 0.086),
    at(cyl(0.004, 0.004, 0.002, cover, 12), 0.008, 0.086, 0.086),
  );
  for (const x of [-WHEEL_X, WHEEL_X]) {
    robot.add(at(cyl(WHEEL_RADIUS, WHEEL_RADIUS, 0.027, rubber, 24).rotateZ(-Math.PI / 2),
      x - 0.0135, WHEEL_RADIUS, WHEEL_Z));
  }

  return { parts, glow: [], lights: [], hit: [0.46, 0.60, 0.62, 0.30], robot, vacuum: vacuumMotion(robot) };
}
