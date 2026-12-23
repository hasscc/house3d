import * as THREE from 'three';
import { box, cyl, mat, at } from './kit.js';

// house3d: stylized indoor/universal pan-tilt smart camera fixture.
// Faces +z (turned by `rot` in the plan); rests on furniture tops by default or mounts at `y`.

export function createCamera(cfg) {
  const y = cfg.y ?? 0.9;
  const body = mat('#eaecef', { rough: 0.42, metal: 0.08 });
  const baseMat = mat('#d6dae2', { rough: 0.5, metal: 0.12 });
  const dark = mat('#1d2129', { rough: 0.35, metal: 0.25 });
  const lensRing = mat('#11141a', { rough: 0.22, metal: 0.5 });
  const glass = new THREE.MeshStandardMaterial({
    color: '#0e1929', roughness: 0.08, metalness: 0.85,
  });
  const ledMat = new THREE.MeshStandardMaterial({
    color: '#465468', roughness: 0.35, emissive: '#000000', emissiveIntensity: 1.4,
  });

  // Circular base + neck
  const base = at(cyl(0.044, 0.048, 0.016, baseMat, 24), 0, y, 0);
  const neck = at(cyl(0.032, 0.038, 0.022, body, 20), 0, y + 0.016, 0);

  // Compact dome / cylindrical pan-tilt head
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.046, 24, 18), body);
  head.position.set(0, y + 0.078, 0);
  head.scale.set(0.96, 1.08, 0.96);

  // Side gimbal yoke arms cradling the head
  const armL = at(box(0.01, 0.056, 0.022, baseMat, { r: 0.004 }), -0.044, y + 0.024, 0);
  const armR = at(box(0.01, 0.056, 0.022, baseMat, { r: 0.004 }), 0.044, y + 0.024, 0);

  // Front dark face recess + lens barrel + reflective glass (facing +z)
  const face = new THREE.Mesh(new THREE.CylinderGeometry(0.029, 0.029, 0.012, 24), dark);
  face.rotation.x = Math.PI / 2;
  face.position.set(0, y + 0.082, 0.038);

  const ring = new THREE.Mesh(new THREE.CylinderGeometry(0.019, 0.021, 0.014, 24), lensRing);
  ring.rotation.x = Math.PI / 2;
  ring.position.set(0, y + 0.082, 0.044);

  const lens = new THREE.Mesh(new THREE.SphereGeometry(0.014, 18, 12), glass);
  lens.scale.set(1, 1, 0.38);
  lens.position.set(0, y + 0.082, 0.049);

  // Small status LED above the lens (glows softly when camera is on/online)
  const led = new THREE.Mesh(new THREE.SphereGeometry(0.0055, 12, 8), ledMat);
  led.position.set(0, y + 0.104, 0.042);

  return {
    parts: [base, neck, head, armL, armR, face, ring, lens],
    glow: [led],
    lights: [],
    hit: [0.36, 0.36, 0.36, y + 0.08],
  };
}
