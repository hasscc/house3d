import * as THREE from 'three';
import {
  beltlineYAtZ,
  bodyHalfWidthAtZ,
  buildGridGeometry,
  clamp,
  flankProfileFactor,
  roofHalfWidthAtZ,
  roofYAtZ,
} from './specs.js';

/**
 * Exact point on the cabin tumblehome surface at (side, z, t)
 * where t = 0 is beltline and t = 1 is roof rail line
 */
function cabinSurfacePoint(side, z, t) {
  const yBot = beltlineYAtZ(z);
  const xBot = bodyHalfWidthAtZ(z) * flankProfileFactor(1.0, z) - 0.014;

  const zRoofClamped = clamp(z, -2.02, 0.34);
  const yTop = roofYAtZ(zRoofClamped) - 0.024;
  const xTop = roofHalfWidthAtZ(zRoofClamped);

  const curveOut = Math.sin(t * Math.PI) * 0.038;
  const x = side * (xBot * (1 - t) + xTop * t + curveOut);
  const y = yBot * (1 - t) + yTop * t;
  return new THREE.Vector3(x, y, z);
}

/**
 * Builds sculpted roof panel, panoramic sunroof, flush aerodynamic silver roof rails,
 * integrated rear spoiler with gloss-black side aero fins, and shark-fin antenna.
 */
function buildRoofAssembly(materials) {
  const group = new THREE.Group();

  // 1. Main arched body-colored roof shell (z from 0.34 to -2.02)
  const zSteps = 28;
  const xSteps = 22;
  const roofGrid = [];
  for (let i = 0; i <= zSteps; i++) {
    const tz = i / zSteps;
    const z = 0.34 + (-2.02 - 0.34) * tz;
    const halfW = roofHalfWidthAtZ(z);
    const baseY = roofYAtZ(z);
    const row = [];
    for (let j = 0; j <= xSteps; j++) {
      const tx = (j / xSteps) * 2 - 1;
      const x = tx * halfW;
      const crown = (1 - tx * tx) * 0.042;
      row.push(new THREE.Vector3(x, baseY + crown, z));
    }
    roofGrid.push(row);
  }
  const roofMesh = new THREE.Mesh(buildGridGeometry(roofGrid, false), materials.paint);
  roofMesh.castShadow = true;
  roofMesh.receiveShadow = true;
  group.add(roofMesh);

  // 2. Large Panoramic Sunroof glass panel inset smoothly on roof
  const sunGrid = [];
  for (let i = 0; i <= 18; i++) {
    const tz = i / 18;
    const z = 0.16 + (-1.22 - 0.16) * tz;
    const halfW = roofHalfWidthAtZ(z) * 0.77;
    const baseY = roofYAtZ(z);
    const row = [];
    for (let j = 0; j <= 16; j++) {
      const tx = (j / 16) * 2 - 1;
      const x = tx * halfW;
      const xNorm = x / roofHalfWidthAtZ(z);
      const crown = (1 - xNorm * xNorm) * 0.042 + 0.005;
      row.push(new THREE.Vector3(x, baseY + crown, z));
    }
    sunGrid.push(row);
  }
  const sunroofMesh = new THREE.Mesh(buildGridGeometry(sunGrid, false), materials.glassSunroof);
  group.add(sunroofMesh);

  // Subtle dark perimeter seal around panoramic sunroof
  const sealPts = [];
  const addSunEdge = (z0, x0, z1, x1, steps) => {
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const z = z0 + (z1 - z0) * t;
      const w = roofHalfWidthAtZ(z);
      const x = (x0 + (x1 - x0) * t) * w;
      const xNorm = x / w;
      const y = roofYAtZ(z) + (1 - xNorm * xNorm) * 0.042 + 0.006;
      sealPts.push(new THREE.Vector3(x, y, z));
    }
  };
  addSunEdge(0.16, -0.78, 0.16, 0.78, 10);
  addSunEdge(0.16, 0.78, -1.22, 0.78, 12);
  addSunEdge(-1.22, 0.78, -1.22, -0.78, 10);
  addSunEdge(-1.22, -0.78, 0.16, -0.78, 12);
  const sunroofSeal = new THREE.Mesh(
    new THREE.TubeGeometry(new THREE.CatmullRomCurve3(sealPts, true), 64, 0.008, 6, true),
    materials.matteBlack
  );
  group.add(sunroofSeal);

  // 3. Flush Aerodynamic Brushed-Silver Roof Rails (sculpted ribbon profile matching Image 1 & 2!)
  [-1, 1].forEach((side) => {
    const railGrid = [];
    const rSteps = 32;
    for (let i = 0; i <= rSteps; i++) {
      const t = i / rSteps;
      const z = 0.28 + (-1.94 - 0.28) * t;
      const wBase = roofHalfWidthAtZ(clamp(z, -2.02, 0.34)) - 0.022;
      const yRoof = roofYAtZ(clamp(z, -2.02, 0.34)) + 0.004;
      // Smooth aerodynamic ramp up at front & down at rear so rail blends flush into roof
      const endFade = Math.sin(Math.pow(t, 0.9) * Math.PI);
      const h = 0.004 + 0.024 * Math.pow(endFade, 0.55);

      railGrid.push([
        new THREE.Vector3(side * (wBase + 0.016), yRoof - 0.004, z),
        new THREE.Vector3(side * (wBase + 0.010), yRoof + h, z),
        new THREE.Vector3(side * (wBase - 0.020), yRoof + h + 0.003, z),
        new THREE.Vector3(side * (wBase - 0.028), yRoof - 0.002, z),
      ]);
    }
    const railMesh = new THREE.Mesh(
      buildGridGeometry(railGrid, side < 0),
      materials.brushedSilver
    );
    railMesh.castShadow = true;
    group.add(railMesh);
  });

  // 4. Seamless Integrated Rear Roof Spoiler + Gloss-Black Side Aero Winglets (Image 2!)
  const spStartY = roofYAtZ(-1.94);
  const spGrid = [];
  for (let i = 0; i <= 6; i++) {
    const tz = i / 6;
    const z = -1.94 + (-2.17 - -1.94) * tz;
    const halfW = roofHalfWidthAtZ(-1.96) - tz * 0.032;
    const baseY = spStartY - tz * 0.034;
    const row = [];
    for (let j = 0; j <= 16; j++) {
      const tx = (j / 16) * 2 - 1;
      const x = tx * halfW;
      const crown = (1 - tx * tx) * (0.040 - tz * 0.016);
      row.push(new THREE.Vector3(x, baseY + crown, z));
    }
    spGrid.push(row);
  }
  const spoilerTop = new THREE.Mesh(buildGridGeometry(spGrid, false), materials.paint);
  spoilerTop.castShadow = true;
  group.add(spoilerTop);

  // Contoured underside closing the spoiler cleanly into rear glass header
  const spUnderGrid = [];
  for (let i = 0; i <= 4; i++) {
    const tz = i / 4;
    const z = -1.96 + (-2.17 - -1.96) * tz;
    const halfW = roofHalfWidthAtZ(-1.96) - 0.008 - tz * 0.028;
    const baseY = spStartY - 0.042 + tz * 0.006;
    const row = [];
    for (let j = 0; j <= 16; j++) {
      const tx = (j / 16) * 2 - 1;
      const x = tx * halfW;
      const crown = (1 - tx * tx) * 0.024;
      row.push(new THREE.Vector3(x, baseY + crown, z));
    }
    spUnderGrid.push(row);
  }
  group.add(new THREE.Mesh(buildGridGeometry(spUnderGrid, true), materials.glossBlack));

  // Smooth trailing lip
  const spBackPts = [];
  for (let j = 0; j <= 16; j++) {
    const tx = (j / 16) * 2 - 1;
    const x = tx * (roofHalfWidthAtZ(-1.96) - 0.034);
    spBackPts.push(new THREE.Vector3(x, spStartY - 0.035 + (1 - tx * tx) * 0.024, -2.17));
  }
  group.add(
    new THREE.Mesh(
      new THREE.TubeGeometry(new THREE.CatmullRomCurve3(spBackPts), 24, 0.0085, 8, false),
      materials.paint
    )
  );

  // Gloss-black side aero winglets flanking left & right edges of rear glass
  [-1, 1].forEach((side) => {
    const finGrid = [];
    for (let i = 0; i <= 6; i++) {
      const t = i / 6;
      const y = spStartY - 0.02 - t * 0.28;
      const zOuter = -2.15 - t * 0.14;
      const zInner = -2.04 - t * 0.14;
      const x = side * (0.64 + t * 0.06);
      finGrid.push([
        new THREE.Vector3(x, y, zOuter),
        new THREE.Vector3(x, y, zInner),
      ]);
    }
    group.add(new THREE.Mesh(buildGridGeometry(finGrid, side < 0), materials.glossBlack));
  });

  // Slim high-mount 3rd brake light tucked under spoiler (with opaque front backing)
  const chmslBacking = new THREE.Mesh(
    new THREE.BoxGeometry(0.38, 0.014, 0.008),
    materials.darkCavity
  );
  chmslBacking.position.set(0, spStartY - 0.020, -2.160);
  group.add(chmslBacking);

  const chmsl = new THREE.Mesh(
    new THREE.BoxGeometry(0.36, 0.009, 0.008),
    materials.taillightRed
  );
  chmsl.name = 'rearBrakeHigh';
  chmsl.position.set(0, spStartY - 0.020, -2.169);
  group.add(chmsl);

  // 5. Aerodynamic Shark-Fin Antenna at rear center of roof
  const finShape = new THREE.Shape();
  finShape.moveTo(0, 0);
  finShape.quadraticCurveTo(0.08, 0.052, 0.15, 0.064);
  finShape.lineTo(0.172, 0.058);
  finShape.quadraticCurveTo(0.165, 0.022, 0.178, 0);
  finShape.closePath();

  const finGeo = new THREE.ExtrudeGeometry(finShape, {
    depth: 0.022,
    bevelEnabled: true,
    bevelThickness: 0.007,
    bevelSize: 0.005,
    bevelSegments: 3,
  });
  finGeo.center();
  const sharkFin = new THREE.Mesh(finGeo, materials.paint);
  sharkFin.rotation.y = -Math.PI / 2;
  sharkFin.position.set(0, roofYAtZ(-1.60) + 0.064, -1.60);
  sharkFin.castShadow = true;
  group.add(sharkFin);

  return group;
}

/**
 * Builds curved front windshield & sloped rear tailgate glass + wipers + clean seals
 */
function buildFrontAndRearGlass(materials) {
  const group = new THREE.Group();

  // Front Windshield (z from 1.04 up to 0.34)
  const wsGrid = [];
  for (let i = 0; i <= 16; i++) {
    const tv = i / 16;
    const zBase = 1.04 + (0.34 - 1.04) * tv;
    const yBase = 1.066 + (roofYAtZ(0.34) - 1.066) * tv;
    const wBot = bodyHalfWidthAtZ(1.04) * flankProfileFactor(1.0, 1.04) - 0.014;
    const wTop = roofHalfWidthAtZ(0.34) + 0.006;
    const halfW = wBot * (1 - tv) + wTop * tv + Math.sin(tv * Math.PI) * 0.028;
    const row = [];
    for (let j = 0; j <= 20; j++) {
      const tx = (j / 20) * 2 - 1;
      const x = tx * halfW;
      const zCurve = (1 - tx * tx) * (0.072 - tv * 0.018);
      const yCurve = (1 - tx * tx) * (0.022 + tv * 0.018);
      row.push(new THREE.Vector3(x, yBase + yCurve, zBase + zCurve));
    }
    wsGrid.push(row);
  }
  const windshield = new THREE.Mesh(buildGridGeometry(wsGrid, true), materials.glassWindshield);
  windshield.renderOrder = 2;
  group.add(windshield);

  // Subtle dark windshield header trim bar sealing top of windshield cleanly to roof
  const headerPts = [];
  for (let j = 0; j <= 16; j++) {
    const tx = (j / 16) * 2 - 1;
    const x = tx * roofHalfWidthAtZ(0.34);
    headerPts.push(
      new THREE.Vector3(
        x,
        roofYAtZ(0.34) + (1 - tx * tx) * 0.040,
        0.34 + (1 - tx * tx) * 0.052
      )
    );
  }
  group.add(
    new THREE.Mesh(
      new THREE.TubeGeometry(new THREE.CatmullRomCurve3(headerPts), 24, 0.012, 8, false),
      materials.glossBlack
    )
  );

  // Front Windshield Wipers resting low along cowl
  [
    { x0: 0.52, x1: -0.02, z0: 1.06, z1: 1.10 },
    { x0: 0.02, x1: -0.58, z0: 1.07, z1: 1.05 },
  ].forEach(({ x0, x1, z0, z1 }) => {
    const wCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(x0, 1.076, z0),
      new THREE.Vector3((x0 + x1) * 0.5, 1.088, (z0 + z1) * 0.5 + 0.012),
      new THREE.Vector3(x1, 1.086, z1),
    ]);
    group.add(
      new THREE.Mesh(
        new THREE.TubeGeometry(wCurve, 12, 0.0065, 6, false),
        materials.matteBlack
      )
    );
  });

  // Rear Tailgate Privacy Glass tucked cleanly behind D-pillars and under spoiler
  const rgGrid = [];
  for (let i = 0; i <= 14; i++) {
    const tv = i / 14;
    const zBase = -2.37 + (-1.99 - -2.37) * tv;
    const yBase = 1.132 + (roofYAtZ(-1.98) + 0.006 - 1.132) * tv;
    const wBot = 0.78;
    const wTop = 0.675;
    const halfW = wBot * (1 - tv) + wTop * tv;
    const row = [];
    for (let j = 0; j <= 18; j++) {
      const tx = (j / 18) * 2 - 1;
      const x = tx * halfW;
      const zCurve = -(1 - tx * tx) * 0.062;
      const yCurve = (1 - tx * tx) * 0.020;
      row.push(new THREE.Vector3(x, yBase + yCurve, zBase + zCurve));
    }
    rgGrid.push(row);
  }
  const rearGlass = new THREE.Mesh(buildGridGeometry(rgGrid, false), materials.glassPrivacy);
  rearGlass.renderOrder = 2;
  group.add(rearGlass);

  // Flush tailgate upper seal deck (welded cleanly to rear fascia top edge — zero gap, zero overhang)
  const deckGrid = [];
  for (let i = 0; i <= 4; i++) {
    const t = i / 4;
    const zBase = -2.452 + (-2.33 - -2.452) * t;
    const yBase = 1.132 + t * 0.014;
    const halfW = 0.785 - t * 0.015;
    const row = [];
    for (let j = 0; j <= 18; j++) {
      const tx = (j / 18) * 2 - 1;
      const x = tx * halfW;
      const zCurve = -(1 - tx * tx) * (0.068 - t * 0.012);
      const yCurve = (1 - tx * tx) * 0.015;
      row.push(new THREE.Vector3(x, yBase + yCurve, zBase + zCurve));
    }
    deckGrid.push(row);
  }
  const tailgateDeck = new THREE.Mesh(buildGridGeometry(deckGrid, false), materials.paint);
  tailgateDeck.castShadow = true;
  tailgateDeck.receiveShadow = true;
  group.add(tailgateDeck);

  // Rear Wiper mounted cleanly at base of rear glass (Image 2!)
  const rwPivot = new THREE.Mesh(
    new THREE.CylinderGeometry(0.014, 0.017, 0.022, 12),
    materials.matteBlack
  );
  rwPivot.rotation.x = Math.PI * 0.44;
  rwPivot.position.set(0.02, 1.164, -2.422);
  group.add(rwPivot);

  const rwBlade = new THREE.Mesh(
    new THREE.BoxGeometry(0.35, 0.011, 0.013),
    materials.matteBlack
  );
  rwBlade.position.set(0.17, 1.182, -2.414);
  rwBlade.rotation.z = 0.09;
  rwBlade.rotation.y = 0.08;
  group.add(rwBlade);

  return group;
}

/**
 * Evaluates a smooth rounded side-window (DLO) contour in (z, t) space so the chrome trim
 * forms graceful automotive curved corners at A-pillar top, D-pillar top, and D-pillar base!
 */
function buildRoundedDloPoints(side) {
  // Control polygon corners in (z, t) coordinates:
  // P0: front lower mirror corner (0.98, 0.018)
  // P1: rear lower D-pillar corner (-1.94, 0.024)
  // P2: rear upper D-pillar corner (-1.73, 0.905)
  // P3: front upper A-pillar arch corner (0.31, 0.905)
  const pts = [];

  const pushPt = (z, t) => {
    const p = cabinSurfacePoint(side, z, t);
    p.x += side * 0.0085;
    pts.push(p);
  };

  // Bottom beltline straight-smooth run (front -> rear)
  for (let i = 0; i <= 20; i++) {
    const u = i / 20;
    const z = 0.96 + (-1.87 - 0.96) * u;
    const t = 0.016 + 0.008 * u;
    pushPt(z, t);
  }

  // Smooth rounded corner at bottom-rear D-pillar kink
  const cBR = [
    [-1.87, 0.024],
    [-1.96, 0.032],
    [-1.93, 0.135],
  ];
  for (let i = 1; i <= 6; i++) {
    const u = i / 6;
    const z = (1 - u) * (1 - u) * cBR[0][0] + 2 * (1 - u) * u * cBR[1][0] + u * u * cBR[2][0];
    const t = (1 - u) * (1 - u) * cBR[0][1] + 2 * (1 - u) * u * cBR[1][1] + u * u * cBR[2][1];
    pushPt(z, t);
  }

  // Sloped rear quarter window D-pillar edge upward
  for (let i = 1; i <= 6; i++) {
    const u = i / 6;
    const z = -1.93 + (-1.78 - -1.93) * u;
    const t = 0.135 + (0.78 - 0.135) * u;
    pushPt(z, t);
  }

  // Smooth rounded corner at top-rear D-pillar arch
  const cTR = [
    [-1.78, 0.78],
    [-1.73, 0.91],
    [-1.60, 0.915],
  ];
  for (let i = 1; i <= 6; i++) {
    const u = i / 6;
    const z = (1 - u) * (1 - u) * cTR[0][0] + 2 * (1 - u) * u * cTR[1][0] + u * u * cTR[2][0];
    const t = (1 - u) * (1 - u) * cTR[0][1] + 2 * (1 - u) * u * cTR[1][1] + u * u * cTR[2][1];
    pushPt(z, t);
  }

  // Graceful arched upper roofline window run (rear -> front)
  for (let i = 1; i <= 18; i++) {
    const u = i / 18;
    const z = -1.60 + (0.16 - -1.60) * u;
    const t = 0.915 - 0.015 * Math.pow(u, 3);
    pushPt(z, t);
  }

  // Smooth curved arch over top of front door into A-pillar (Image 1 & 2 signature!)
  const cTF = [
    [0.16, 0.90],
    [0.37, 0.89],
    [0.49, 0.73],
  ];
  for (let i = 1; i <= 8; i++) {
    const u = i / 8;
    const z = (1 - u) * (1 - u) * cTF[0][0] + 2 * (1 - u) * u * cTF[1][0] + u * u * cTF[2][0];
    const t = (1 - u) * (1 - u) * cTF[0][1] + 2 * (1 - u) * u * cTF[1][1] + u * u * cTF[2][1];
    pushPt(z, t);
  }

  // Sweeping A-pillar downward into front lower corner
  for (let i = 1; i <= 8; i++) {
    const u = i / 8;
    const z = 0.49 + (0.98 - 0.49) * u;
    const t = 0.73 + (0.03 - 0.73) * u;
    pushPt(z, t);
  }

  return pts;
}

/**
 * Builds left & right side greenhouse: pillars, side windows, rounded chrome window trim,
 * aerodynamic side mirrors & pull-style door handles.
 */
function buildSideGreenhouse(side, materials) {
  const group = new THREE.Group();

  const zFrontEdge = (t) => 1.03 + (0.34 - 1.03) * t;
  const zRearWinEdge = (t) => -1.94 + (-1.74 - -1.94) * t;
  const zRearBodyEdge = (t) => -2.37 + (-2.01 - -2.37) * t;

  // 1. Sculpted Body-Colored A-Pillar
  const aPillarGrid = [];
  for (let i = 0; i <= 14; i++) {
    const t = i / 14;
    const zOuter = zFrontEdge(t) + 0.048;
    const zInner = zFrontEdge(t) - 0.030;
    const p1 = cabinSurfacePoint(side, zOuter, t);
    const p2 = cabinSurfacePoint(side, zInner, t);
    p1.x += side * 0.008;
    p2.x += side * 0.005;
    aPillarGrid.push([p1, p2]);
  }
  const aPillar = new THREE.Mesh(buildGridGeometry(aPillarGrid, side > 0), materials.paint);
  aPillar.castShadow = true;
  group.add(aPillar);

  // 2. Sculpted Thick Luxury SUV D-Pillar wrapping cleanly into rear tailgate corner
  const dPillarGrid = [];
  for (let i = 0; i <= 14; i++) {
    const t = i / 14;
    const zA = zRearWinEdge(t) - 0.01;
    const zB = zRearBodyEdge(t);
    const row = [];
    for (let j = 0; j <= 6; j++) {
      const u = j / 6;
      const z = zA + (zB - zA) * u;
      const p = cabinSurfacePoint(side, z, t);
      const rearTaper = u * u * 0.068;
      p.x -= side * rearTaper;
      row.push(p);
    }
    dPillarGrid.push(row);
  }
  const dPillar = new THREE.Mesh(buildGridGeometry(dPillarGrid, side > 0), materials.paint);
  dPillar.castShadow = true;
  dPillar.receiveShadow = true;
  group.add(dPillar);

  // Upper painted roof cantrail strip above chrome window surround
  const cantrailGrid = [];
  for (let i = 0; i <= 22; i++) {
    const u = i / 22;
    const z = 0.34 + (-2.02 - 0.34) * u;
    const pBot = cabinSurfacePoint(side, z, 0.915);
    const pTop = new THREE.Vector3(side * roofHalfWidthAtZ(z), roofYAtZ(z) + 0.002, z);
    cantrailGrid.push([pBot, pTop]);
  }
  const cantrail = new THREE.Mesh(buildGridGeometry(cantrailGrid, side < 0), materials.paint);
  cantrail.castShadow = true;
  group.add(cantrail);

  // 3. Front Side Window Glass (lighter tint revealing brown seats & 4-screen cockpit)
  const frontWinGrid = [];
  for (let i = 0; i <= 10; i++) {
    const t = 0.015 + (0.915 - 0.015) * (i / 10);
    const zStart = zFrontEdge(t) - 0.022;
    const zEnd = -0.04;
    const row = [];
    for (let j = 0; j <= 8; j++) {
      const u = j / 8;
      const z = zStart + (zEnd - zStart) * u;
      const p = cabinSurfacePoint(side, z, t);
      p.x -= side * 0.005;
      row.push(p);
    }
    frontWinGrid.push(row);
  }
  const frontSideGlass = new THREE.Mesh(
    buildGridGeometry(frontWinGrid, side > 0),
    materials.glassFrontSide
  );
  frontSideGlass.renderOrder = 2;
  group.add(frontSideGlass);

  // 4. Rear Door & Rear Quarter Privacy Glass
  const rearWinGrid = [];
  for (let i = 0; i <= 10; i++) {
    const t = 0.015 + (0.915 - 0.015) * (i / 10);
    const zStart = -0.04;
    const zEnd = zRearWinEdge(t);
    const row = [];
    for (let j = 0; j <= 12; j++) {
      const u = j / 12;
      const z = zStart + (zEnd - zStart) * u;
      const p = cabinSurfacePoint(side, z, t);
      p.x -= side * 0.005;
      row.push(p);
    }
    rearWinGrid.push(row);
  }
  const rearSideGlass = new THREE.Mesh(
    buildGridGeometry(rearWinGrid, side > 0),
    materials.glassPrivacy
  );
  rearSideGlass.renderOrder = 2;
  group.add(rearSideGlass);

  // 5. Flush Gloss-Black B-Pillar & C-Pillar Dividers
  [
    { zCenter: -0.04, halfW: 0.048 },
    { zCenter: -1.10, halfW: 0.032 },
  ].forEach(({ zCenter, halfW }) => {
    const pGrid = [];
    for (let i = 0; i <= 10; i++) {
      const t = 0.012 + 0.908 * (i / 10);
      const p1 = cabinSurfacePoint(side, zCenter + halfW, t);
      const p2 = cabinSurfacePoint(side, zCenter - halfW, t);
      p1.x += side * 0.002;
      p2.x += side * 0.002;
      pGrid.push([p1, p2]);
    }
    group.add(new THREE.Mesh(buildGridGeometry(pGrid, side > 0), materials.glossBlack));
  });

  // 6. Signature Continuous Rounded Brushed-Chrome Window Surround Trim
  const trimPts = buildRoundedDloPoints(side);
  const trimCurve = new THREE.CatmullRomCurve3(trimPts, true, 'centripetal', 0.2);
  const chromeTrim = new THREE.Mesh(
    new THREE.TubeGeometry(trimCurve, 140, 0.0092, 8, true),
    materials.chrome
  );
  group.add(chromeTrim);

  // 7. Aerodynamic Side Mirror (sleek sculpted housing mounted on front door shoulder)
  const mirrorGroup = new THREE.Group();
  const stalk = new THREE.Mesh(
    new THREE.BoxGeometry(0.088, 0.034, 0.095),
    materials.glossBlack
  );
  stalk.position.set(side * 0.040, 0.012, -0.01);
  stalk.rotation.z = side * 0.24;
  mirrorGroup.add(stalk);

  // Sculpted upper painted mirror shell + dark lower cap
  const housingGeo = new THREE.SphereGeometry(0.082, 22, 16);
  housingGeo.scale(1.28, 0.72, 0.88);
  const housing = new THREE.Mesh(housingGeo, materials.paint);
  housing.position.set(side * 0.122, 0.052, -0.025);
  housing.rotation.y = side * -0.18;
  housing.castShadow = true;
  mirrorGroup.add(housing);

  const lowerCapGeo = new THREE.SphereGeometry(0.076, 18, 12);
  lowerCapGeo.scale(1.22, 0.44, 0.82);
  const lowerCap = new THREE.Mesh(lowerCapGeo, materials.glossBlack);
  lowerCap.position.set(side * 0.120, 0.030, -0.025);
  lowerCap.rotation.y = side * -0.18;
  mirrorGroup.add(lowerCap);

  // Thin LED turn-signal strip on outer front edge
  const turnStrip = new THREE.Mesh(
    new THREE.BoxGeometry(0.115, 0.008, 0.014),
    materials.chrome
  );
  turnStrip.position.set(side * 0.140, 0.048, 0.044);
  turnStrip.rotation.y = side * -0.25;
  mirrorGroup.add(turnStrip);

  // Reflective mirror glass facing rearward
  const mirrorGlass = new THREE.Mesh(
    new THREE.PlaneGeometry(0.145, 0.086),
    materials.chrome
  );
  mirrorGlass.position.set(side * 0.124, 0.050, -0.088);
  mirrorGlass.rotation.y = Math.PI + side * 0.20;
  mirrorGroup.add(mirrorGlass);

  const mBase = cabinSurfacePoint(side, 0.72, 0.01);
  mirrorGroup.position.set(mBase.x, mBase.y - 0.016, 0.72);
  group.add(mirrorGroup);

  // 8. Pull-Style Body-Colored Door Handles (4 total)
  [0.14, -0.82].forEach((zHandle) => {
    const yHandle = 0.945 + (zHandle < 0 ? 0.016 : 0);
    const baseW = bodyHalfWidthAtZ(zHandle);
    const vFull = clamp((yHandle - 0.238) / (beltlineYAtZ(zHandle) - 0.238), 0, 1);
    const xSurf = side * baseW * flankProfileFactor(vFull, zHandle);

    const hGroup = new THREE.Group();
    const pocket = new THREE.Mesh(
      new THREE.BoxGeometry(0.012, 0.036, 0.155),
      materials.darkCavity
    );
    pocket.position.set(xSurf - side * 0.002, yHandle, zHandle);
    hGroup.add(pocket);

    const handleCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(xSurf, yHandle, zHandle + 0.084),
      new THREE.Vector3(xSurf + side * 0.027, yHandle, zHandle + 0.046),
      new THREE.Vector3(xSurf + side * 0.027, yHandle, zHandle - 0.046),
      new THREE.Vector3(xSurf, yHandle, zHandle - 0.084),
    ]);
    const handleBar = new THREE.Mesh(
      new THREE.TubeGeometry(handleCurve, 16, 0.012, 8, false),
      materials.paint
    );
    handleBar.castShadow = true;
    hGroup.add(handleBar);

    group.add(hGroup);
  });

  return group;
}

export function createGreenhouse(materials) {
  const group = new THREE.Group();
  group.name = 'greenhouse';

  group.add(buildRoofAssembly(materials));
  group.add(buildFrontAndRearGlass(materials));
  group.add(buildSideGreenhouse(1, materials));
  group.add(buildSideGreenhouse(-1, materials));

  return group;
}
