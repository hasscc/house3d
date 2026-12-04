import * as THREE from 'three';
import { CAR_SPECS } from './specs.js';

/**
 * Builds a single high-detail 20-inch matte-black Li Auto ONE wheel + tire + brake rotor
 * Local coordinates: axle along X, outer face toward +X (flipped via rotation.y for -X side)
 */
function buildSingleWheel(materials) {
  const wheel = new THREE.Group();
  const rOuter = CAR_SPECS.tireRadius; // 0.385
  const rRim = CAR_SPECS.rimRadius;    // 0.258
  const halfW = CAR_SPECS.tireWidth * 0.5; // 0.131

  // 1. Contoured Tire via LatheGeometry (axis Y -> rotated to X)
  const profile = [
    new THREE.Vector2(rRim - 0.005, -halfW * 0.82),
    new THREE.Vector2(rRim + 0.015, -halfW * 0.94),
    new THREE.Vector2(rRim + 0.068, -halfW),
    new THREE.Vector2(rOuter - 0.025, -halfW * 0.96),
    new THREE.Vector2(rOuter - 0.004, -halfW * 0.82),
    new THREE.Vector2(rOuter, -halfW * 0.52),
    new THREE.Vector2(rOuter, halfW * 0.52),
    new THREE.Vector2(rOuter - 0.004, halfW * 0.82),
    new THREE.Vector2(rOuter - 0.025, halfW * 0.96),
    new THREE.Vector2(rRim + 0.068, halfW),
    new THREE.Vector2(rRim + 0.015, halfW * 0.94),
    new THREE.Vector2(rRim - 0.005, halfW * 0.82),
  ];
  const tireGeo = new THREE.LatheGeometry(profile, 44);
  tireGeo.rotateZ(-Math.PI / 2); // align rotation axis to X
  const tireMesh = new THREE.Mesh(tireGeo, materials.tireRubber);
  tireMesh.castShadow = true;
  tireMesh.receiveShadow = true;
  wheel.add(tireMesh);

  // Subtle rim bead lip ring
  const lipGeo = new THREE.TorusGeometry(rRim, 0.012, 12, 44);
  lipGeo.rotateY(Math.PI / 2);
  const outerLip = new THREE.Mesh(lipGeo, materials.alloyBlack);
  outerLip.position.x = halfW * 0.82;
  wheel.add(outerLip);

  // Inner alloy rim barrel
  const barrelGeo = new THREE.CylinderGeometry(rRim - 0.008, rRim - 0.016, halfW * 1.64, 36, 1, true);
  barrelGeo.rotateZ(Math.PI / 2);
  const barrel = new THREE.Mesh(barrelGeo, materials.alloyBlack);
  wheel.add(barrel);

  // Dark inner wheel backing plate
  const backDisc = new THREE.Mesh(
    new THREE.CircleGeometry(rRim - 0.018, 28),
    materials.darkCavity
  );
  backDisc.rotation.y = Math.PI / 2;
  backDisc.position.x = -halfW * 0.48;
  wheel.add(backDisc);

  // 2. Sculpted 10-Spoke (5 Split-V / Y-Spoke pairs) Matte-Black Alloy Face (matches Images 1 & 2!)
  const numPairs = 5;
  for (let i = 0; i < numPairs; i++) {
    const baseAngle = (i / numPairs) * Math.PI * 2;
    [-1, 1].forEach((dir) => {
      const spokeGroup = new THREE.Group();
      // Tapered sculpted spoke blade with slight concave dish toward center hub
      const spokeLen = rRim - 0.055;
      const spokeShape = new THREE.Shape();
      spokeShape.moveTo(-0.014, 0.052);
      spokeShape.lineTo(0.014, 0.052);
      spokeShape.lineTo(0.021, 0.052 + spokeLen);
      spokeShape.lineTo(-0.012, 0.052 + spokeLen);
      spokeShape.closePath();

      const spokeGeo = new THREE.ExtrudeGeometry(spokeShape, {
        depth: 0.022,
        bevelEnabled: true,
        bevelThickness: 0.005,
        bevelSize: 0.004,
        bevelSegments: 2,
      });
      spokeGeo.rotateY(Math.PI / 2);
      const spoke = new THREE.Mesh(spokeGeo, materials.alloyBlack);
      // Slight radial twist & outward dish from hub to outer rim lip
      spoke.rotation.x = dir * 0.17;
      spoke.rotation.z = -0.14;
      spoke.position.x = halfW * 0.60;
      spoke.castShadow = true;

      spokeGroup.add(spoke);
      spokeGroup.rotation.x = baseAngle + dir * 0.14;
      wheel.add(spokeGroup);
    });
  }

  // Center Hub Cap + 5 recessed lug nuts
  const hubGeo = new THREE.CylinderGeometry(0.068, 0.078, 0.036, 24);
  hubGeo.rotateZ(Math.PI / 2);
  const hub = new THREE.Mesh(hubGeo, materials.alloyBlack);
  hub.position.x = halfW * 0.56;
  wheel.add(hub);

  const centerCapGeo = new THREE.CylinderGeometry(0.032, 0.034, 0.014, 20);
  centerCapGeo.rotateZ(Math.PI / 2);
  const centerCap = new THREE.Mesh(centerCapGeo, materials.glossBlack);
  centerCap.position.x = halfW * 0.72;
  wheel.add(centerCap);

  // Tiny silver accent bar on wheel center cap
  const capAccent = new THREE.Mesh(
    new THREE.BoxGeometry(0.004, 0.008, 0.022),
    materials.chrome
  );
  capAccent.position.x = halfW * 0.78;
  wheel.add(capAccent);

  // 5 Lug bolts
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + 0.31;
    const lug = new THREE.Mesh(
      new THREE.CylinderGeometry(0.007, 0.007, 0.018, 8),
      materials.brushedSilver
    );
    lug.rotation.z = Math.PI / 2;
    lug.position.set(halfW * 0.65, Math.cos(a) * 0.048, Math.sin(a) * 0.048);
    wheel.add(lug);
  }

  // 3. Ventilated Metallic Brake Rotor Disc & Brake Caliper behind spokes
  const rotorGeo = new THREE.CylinderGeometry(0.185, 0.185, 0.016, 32);
  rotorGeo.rotateZ(Math.PI / 2);
  const rotor = new THREE.Mesh(rotorGeo, materials.brakeDisc);
  rotor.position.x = halfW * 0.24;
  wheel.add(rotor);

  const caliper = new THREE.Mesh(
    new THREE.BoxGeometry(0.056, 0.13, 0.072),
    materials.brakeCaliper
  );
  caliper.position.set(halfW * 0.28, 0.04, -0.135);
  caliper.rotation.x = 0.28;
  wheel.add(caliper);

  return wheel;
}

/**
 * Builds all 4 wheels + dark wheel-well inner liners
 */
export function createWheels(materials) {
  const group = new THREE.Group();
  group.name = 'wheels';

  const wheelMeshes = [];
  const positions = [
    { x: CAR_SPECS.wheelTrackHalf, z: CAR_SPECS.frontAxleZ, side: 1, name: 'wheelFL' },
    { x: -CAR_SPECS.wheelTrackHalf, z: CAR_SPECS.frontAxleZ, side: -1, name: 'wheelFR' },
    { x: CAR_SPECS.wheelTrackHalf, z: CAR_SPECS.rearAxleZ, side: 1, name: 'wheelRL' },
    { x: -CAR_SPECS.wheelTrackHalf, z: CAR_SPECS.rearAxleZ, side: -1, name: 'wheelRR' },
  ];

  positions.forEach(({ x, z, side, name }) => {
    const w = buildSingleWheel(materials);
    w.name = name;
    w.position.set(x, CAR_SPECS.wheelY, z);
    if (side < 0) {
      w.rotation.y = Math.PI;
    }
    group.add(w);
    wheelMeshes.push(w);

    // Dark recessed wheel-well liner arch tucked flush inside the fender cavity
    const linerGeo = new THREE.CylinderGeometry(
      CAR_SPECS.archRadius - 0.002,
      CAR_SPECS.archRadius - 0.002,
      0.34,
      24,
      1,
      true,
      0,
      Math.PI
    );
    linerGeo.rotateZ(Math.PI / 2);
    const linerMat = materials.darkCavity.clone();
    linerMat.side = THREE.DoubleSide;
    const liner = new THREE.Mesh(linerGeo, linerMat);
    liner.position.set(side * (CAR_SPECS.wheelTrackHalf - 0.075), CAR_SPECS.wheelY, z);
    group.add(liner);

    // Wheel-well inner upper bulkhead closing only the upper arch cavity (never hangs below rocker/tire!)
    const bhRadius = CAR_SPECS.archRadius - 0.024;
    const bhShape = new THREE.Shape();
    const minYRel = CAR_SPECS.rockerY - CAR_SPECS.wheelY + 0.02; // safely above bottom of rocker sill
    const startAngle = Math.asin(Math.max(-0.95, Math.min(0.95, minYRel / bhRadius)));
    const endAngle = Math.PI - startAngle;
    bhShape.absarc(0, 0, bhRadius, startAngle, endAngle, false);
    bhShape.closePath();

    const bulkhead = new THREE.Mesh(
      new THREE.ShapeGeometry(bhShape, 24),
      materials.darkCavity
    );
    bulkhead.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
    bulkhead.position.set(side * (CAR_SPECS.wheelTrackHalf - 0.16), CAR_SPECS.wheelY, z);
    group.add(bulkhead);
  });

  return { group, wheelMeshes };
}
