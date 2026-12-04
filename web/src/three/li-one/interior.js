import * as THREE from 'three';

/**
 * Creates a rounded pillowy box using ExtrudeGeometry with smooth bevels
 */
function createRoundedBoxGeo(w, h, d, radius = 0.045, bevel = 0.032) {
  const hw = w * 0.5 - bevel;
  const hh = h * 0.5 - bevel;
  const r = Math.min(radius, hw * 0.8, hh * 0.8);

  const shape = new THREE.Shape();
  shape.moveTo(-hw + r, -hh);
  shape.lineTo(hw - r, -hh);
  shape.quadraticCurveTo(hw, -hh, hw, -hh + r);
  shape.lineTo(hw, hh - r);
  shape.quadraticCurveTo(hw, hh, hw - r, hh);
  shape.lineTo(-hw + r, hh);
  shape.quadraticCurveTo(-hw, hh, -hw, hh - r);
  shape.lineTo(-hw, -hh + r);
  shape.quadraticCurveTo(-hw, -hh, -hw + r, -hh);

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(0.01, d - bevel * 2),
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 4,
    curveSegments: 8,
  });
  geo.center();
  return geo;
}

/**
 * Builds a plush sculpted saddle-brown leather SUV seat with organic rounded bolsters & headrest
 */
function buildLeatherSeat(materials, scale = 1.0) {
  const seat = new THREE.Group();

  // Plush rounded bottom seat cushion
  const cushion = new THREE.Mesh(
    createRoundedBoxGeo(0.52, 0.14, 0.52, 0.08, 0.045),
    materials.leatherBrown
  );
  cushion.position.set(0, 0.06, 0.04);
  seat.add(cushion);

  // Sculpted side thigh bolsters
  [-0.22, 0.22].forEach((bx) => {
    const bolster = new THREE.Mesh(
      createRoundedBoxGeo(0.11, 0.14, 0.48, 0.04, 0.032),
      materials.leatherBrownDark
    );
    bolster.position.set(bx, 0.095, 0.04);
    seat.add(bolster);
  });

  // Reclined organic backrest
  const backGroup = new THREE.Group();
  backGroup.position.set(0, 0.12, -0.17);
  backGroup.rotation.x = -0.23;

  // Lower lumbar + upper torso plush backrest cushion
  const backMain = new THREE.Mesh(
    createRoundedBoxGeo(0.47, 0.60, 0.15, 0.10, 0.048),
    materials.leatherBrown
  );
  backMain.position.set(0, 0.31, 0);
  backGroup.add(backMain);

  // Subtle horizontal quilted stitching crease across backrest
  const stitch = new THREE.Mesh(
    new THREE.BoxGeometry(0.36, 0.010, 0.155),
    materials.leatherBrownDark
  );
  stitch.position.set(0, 0.36, 0.004);
  backGroup.add(stitch);

  // Sculpted side torso wings
  [-0.215, 0.215].forEach((bx) => {
    const wing = new THREE.Mesh(
      createRoundedBoxGeo(0.11, 0.50, 0.14, 0.04, 0.036),
      materials.leatherBrownDark
    );
    wing.position.set(bx, 0.28, 0.025);
    backGroup.add(wing);
  });

  // Headrest twin chrome posts
  [-0.065, 0.065].forEach((px) => {
    const post = new THREE.Mesh(
      new THREE.CylinderGeometry(0.007, 0.007, 0.10, 8),
      materials.chrome
    );
    post.position.set(px, 0.64, 0);
    backGroup.add(post);
  });

  // Plush curved luxury ergonomic headrest pillow (prominently visible in Image 1!)
  const headrest = new THREE.Mesh(
    createRoundedBoxGeo(0.285, 0.195, 0.125, 0.075, 0.048),
    materials.leatherBrown
  );
  headrest.position.set(0, 0.76, 0.02);
  headrest.rotation.x = 0.10;
  backGroup.add(headrest);

  seat.add(backGroup);
  seat.scale.setScalar(scale);
  return seat;
}

export function createInterior(materials) {
  const group = new THREE.Group();
  group.name = 'interior';

  // Cabin floor tub
  const cabinFloor = new THREE.Mesh(
    new THREE.BoxGeometry(1.52, 0.08, 2.85),
    materials.dashboardDark
  );
  cabinFloor.position.set(0, 0.44, -0.35);
  group.add(cabinFloor);

  // Dark headliner ceiling inside roof (extended back to block rear spoiler light bleed)
  const headliner = new THREE.Mesh(
    new THREE.BoxGeometry(1.26, 0.045, 2.38),
    materials.darkCavity
  );
  headliner.position.set(0, 1.608, -0.86);
  group.add(headliner);

  // Center console between front seats
  const consoleBase = new THREE.Mesh(
    new THREE.BoxGeometry(0.32, 0.36, 1.15),
    materials.dashboardDark
  );
  consoleBase.position.set(0, 0.66, 0.26);
  group.add(consoleBase);

  const armrest = new THREE.Mesh(
    createRoundedBoxGeo(0.30, 0.065, 0.48, 0.025, 0.018),
    materials.leatherBrownDark
  );
  armrest.position.set(0, 0.86, 0.05);
  group.add(armrest);

  // Sculpted Dashboard across full cabin width
  const dashUpper = new THREE.Mesh(
    createRoundedBoxGeo(1.58, 0.16, 0.48, 0.04, 0.03),
    materials.dashboardDark
  );
  dashUpper.position.set(0, 1.02, 0.82);
  group.add(dashUpper);

  const dashLower = new THREE.Mesh(
    new THREE.BoxGeometry(1.56, 0.32, 0.34),
    materials.dashboardDark
  );
  dashLower.position.set(0, 0.80, 0.84);
  group.add(dashLower);

  // Signature Li Auto ONE Panoramic 3-Screen Upper Cockpit Strip (visible through right front window in Image 2!)
  const screenBezel = new THREE.Mesh(
    new THREE.BoxGeometry(1.36, 0.19, 0.03),
    materials.glossBlack
  );
  screenBezel.position.set(0, 1.015, 0.59);
  screenBezel.rotation.x = -0.14;
  group.add(screenBezel);

  const screenPlane = new THREE.Mesh(
    new THREE.PlaneGeometry(1.32, 0.165),
    materials.dashboardScreen
  );
  screenPlane.position.set(0, 1.015, 0.573);
  screenPlane.rotation.y = Math.PI;
  screenPlane.rotation.x = 0.14;
  group.add(screenPlane);

  // 4th Lower Center Climate Control Screen
  const lowerScreen = new THREE.Mesh(
    new THREE.BoxGeometry(0.28, 0.15, 0.02),
    materials.glossBlack
  );
  lowerScreen.position.set(0, 0.84, 0.64);
  lowerScreen.rotation.x = -0.58;
  group.add(lowerScreen);

  // Steering Wheel on LEFT (Driver) side: +X!
  const wheelGroup = new THREE.Group();
  const swRim = new THREE.Mesh(
    new THREE.TorusGeometry(0.185, 0.021, 14, 36),
    materials.dashboardDark
  );
  const swHub = new THREE.Mesh(
    new THREE.CylinderGeometry(0.068, 0.072, 0.048, 20),
    materials.dashboardDark
  );
  swHub.rotation.x = Math.PI / 2;
  const swSpokeH = new THREE.Mesh(
    new THREE.BoxGeometry(0.32, 0.028, 0.02),
    materials.brushedSilver
  );
  const swSpokeV = new THREE.Mesh(
    new THREE.BoxGeometry(0.036, 0.16, 0.02),
    materials.brushedSilver
  );
  swSpokeV.position.y = -0.09;
  const swCol = new THREE.Mesh(
    new THREE.CylinderGeometry(0.035, 0.042, 0.22, 12),
    materials.dashboardDark
  );
  swCol.rotation.x = Math.PI / 2;
  swCol.position.z = 0.11;

  wheelGroup.add(swRim, swHub, swSpokeH, swSpokeV, swCol);
  wheelGroup.position.set(0.41, 1.015, 0.44);
  wheelGroup.rotation.x = -0.34;
  group.add(wheelGroup);

  // Interior Rearview Mirror hanging from windshield header
  const irvStalk = new THREE.Mesh(
    new THREE.CylinderGeometry(0.008, 0.008, 0.08, 8),
    materials.matteBlack
  );
  irvStalk.position.set(0, 1.56, 0.44);
  const irvMirror = new THREE.Mesh(
    createRoundedBoxGeo(0.24, 0.062, 0.024, 0.015, 0.008),
    materials.glossBlack
  );
  irvMirror.position.set(0, 1.505, 0.44);
  group.add(irvStalk, irvMirror);

  // Row 1: Front Driver (+X) & Passenger (-X) Saddle-Brown Leather Seats
  const frontDriverSeat = buildLeatherSeat(materials, 0.98);
  frontDriverSeat.position.set(0.40, 0.50, 0.06);
  group.add(frontDriverSeat);

  const frontPassSeat = buildLeatherSeat(materials, 0.98);
  frontPassSeat.position.set(-0.40, 0.50, 0.06);
  group.add(frontPassSeat);

  // Row 2: Second-Row Captain Chairs
  const midLeftSeat = buildLeatherSeat(materials, 0.94);
  midLeftSeat.position.set(0.40, 0.52, -0.78);
  group.add(midLeftSeat);

  const midRightSeat = buildLeatherSeat(materials, 0.94);
  midRightSeat.position.set(-0.40, 0.52, -0.78);
  group.add(midRightSeat);

  // Row 3: Rear Bench Seat
  const rearBench = new THREE.Mesh(
    createRoundedBoxGeo(1.16, 0.48, 0.16, 0.06, 0.04),
    materials.leatherBrownDark
  );
  rearBench.position.set(0, 0.84, -1.68);
  rearBench.rotation.x = -0.18;
  group.add(rearBench);

  // Dark interior rear tailgate inner trim panel (safely inside tapered rear shell)
  const rearTailgateTrim = new THREE.Mesh(
    new THREE.BoxGeometry(1.44, 0.72, 0.05),
    materials.darkCavity
  );
  rearTailgateTrim.position.set(0, 0.84, -2.24);
  group.add(rearTailgateTrim);

  return group;
}
