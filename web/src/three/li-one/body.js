import * as THREE from 'three';
import {
  CAR_SPECS,
  beltlineYAtZ,
  bodyHalfWidthAtZ,
  buildGridGeometry,
  clamp,
  flankProfileFactor,
  hoodCenterYAtZ,
  sideBottomYAtZ,
} from './specs.js';

function generateBodyZSamples() {
  const zSet = new Set();
  const addRange = (a, b, steps) => {
    for (let i = 0; i <= steps; i++) {
      zSet.add(Number((a + ((b - a) * i) / steps).toFixed(4)));
    }
  };

  addRange(CAR_SPECS.rearZ, -1.92, 18);
  addRange(-1.92, -0.96, 36);
  addRange(-0.96, 1.02, 24);
  addRange(1.02, 1.98, 36);
  addRange(1.98, CAR_SPECS.frontZ, 18);

  return Array.from(zSet).sort((a, b) => a - b);
}

/**
 * Exact longitudinal nose Z protrusion for front fascia & hood front edge so they weld seamlessly
 */
function frontNoseBulge(tx) {
  return Math.pow(Math.max(0, 1 - Math.pow(Math.abs(tx), 2.35)), 0.56) * 0.145;
}

/**
 * Exact longitudinal tail Z protrusion for rear fascia so it welds seamlessly to side flanks
 */
function rearTailBulge(tx) {
  return -Math.pow(Math.max(0, 1 - Math.pow(Math.abs(tx), 2.35)), 0.56) * 0.12;
}

/**
 * Builds sculpted left (+1) or right (-1) body flank with circular wheel-arch cutouts
 */
function buildSideFlank(side, materials) {
  const group = new THREE.Group();
  const zSamples = generateBodyZSamples();
  const vSteps = 20;
  const grid = [];

  for (let i = 0; i < zSamples.length; i++) {
    const z = zSamples[i];
    const yBottom = sideBottomYAtZ(z);
    const yTop = beltlineYAtZ(z);
    const baseW = bodyHalfWidthAtZ(z);
    const row = [];

    for (let j = 0; j <= vSteps; j++) {
      const t = j / vSteps;
      const y = yBottom + (yTop - yBottom) * t;
      const vFull = clamp((y - CAR_SPECS.rockerY) / (yTop - CAR_SPECS.rockerY), 0, 1);
      const x = side * baseW * flankProfileFactor(vFull, z);
      row.push(new THREE.Vector3(x, y, z));
    }
    grid.push(row);
  }

  const flankMesh = new THREE.Mesh(buildGridGeometry(grid, side > 0), materials.paint);
  flankMesh.castShadow = true;
  flankMesh.receiveShadow = true;
  group.add(flankMesh);

  // Horizontal upper beltline shoulder return inward into cabin
  const shoulderGrid = [];
  for (let i = 0; i < zSamples.length; i++) {
    const z = zSamples[i];
    const yTop = beltlineYAtZ(z);
    const xOuter = side * bodyHalfWidthAtZ(z) * flankProfileFactor(1, z);
    const xInner = side * (Math.abs(xOuter) - 0.09);
    shoulderGrid.push([
      new THREE.Vector3(xOuter, yTop, z),
      new THREE.Vector3(xInner, yTop + 0.012, z),
    ]);
  }
  const shoulderMesh = new THREE.Mesh(
    buildGridGeometry(shoulderGrid, side > 0),
    materials.paint
  );
  shoulderMesh.castShadow = true;
  shoulderMesh.receiveShadow = true;
  group.add(shoulderMesh);

  // Satin-black lower rocker cladding strip between wheel arches
  const rockerGrid = [];
  for (let i = 0; i <= 24; i++) {
    const z = -1.01 + (1.07 - -1.01) * (i / 24);
    const baseW = bodyHalfWidthAtZ(z);
    const row = [];
    for (let j = 0; j <= 4; j++) {
      const f = j / 4;
      const y = CAR_SPECS.rockerY - 0.008 + f * 0.084;
      const vFull = clamp((y - CAR_SPECS.rockerY) / (beltlineYAtZ(z) - CAR_SPECS.rockerY), 0, 1);
      const bulge = Math.sin(f * Math.PI) * 0.013;
      const x = side * (baseW * flankProfileFactor(vFull, z) + bulge);
      row.push(new THREE.Vector3(x, y, z));
    }
    rockerGrid.push(row);
  }
  const rockerClad = new THREE.Mesh(
    buildGridGeometry(rockerGrid, side > 0),
    materials.matteBlack
  );
  rockerClad.castShadow = true;
  rockerClad.receiveShadow = true;
  group.add(rockerClad);

  // Sleek sculpted wheel-arch flare moldings (front & rear)
  [CAR_SPECS.frontAxleZ, CAR_SPECS.rearAxleZ].forEach((axleZ) => {
    const archGrid = [];
    const segs = 34;
    const rInner = CAR_SPECS.archRadius - 0.004;
    const rOuter = CAR_SPECS.archRadius + 0.042;
    for (let i = 0; i <= segs; i++) {
      const a = -0.16 + ((Math.PI + 0.32) * i) / segs;
      const z = axleZ - Math.cos(a) * rInner;
      const yIn = CAR_SPECS.wheelY + Math.sin(a) * rInner;
      if (yIn < CAR_SPECS.rockerY - 0.025) continue;

      const zOut = axleZ - Math.cos(a) * rOuter;
      const yOut = CAR_SPECS.wheelY + Math.sin(a) * rOuter;

      const baseW = bodyHalfWidthAtZ(z);
      const vIn = clamp((yIn - CAR_SPECS.rockerY) / (beltlineYAtZ(z) - CAR_SPECS.rockerY), 0, 1);
      const vOut = clamp(
        (yOut - CAR_SPECS.rockerY) / (beltlineYAtZ(zOut) - CAR_SPECS.rockerY),
        0,
        1
      );

      const xIn = side * (baseW * flankProfileFactor(vIn, z) - 0.042);
      const xLip = side * (baseW * flankProfileFactor(vIn, z) + 0.015);
      const xOut = side * (bodyHalfWidthAtZ(zOut) * flankProfileFactor(vOut, zOut) + 0.004);

      archGrid.push([
        new THREE.Vector3(xIn, yIn, z),
        new THREE.Vector3(xLip, yIn + 0.004, z),
        new THREE.Vector3(xOut, yOut, zOut),
      ]);
    }
    const archFlare = new THREE.Mesh(
      buildGridGeometry(archGrid, side > 0),
      materials.matteBlack
    );
    archFlare.castShadow = true;
    archFlare.receiveShadow = true;
    group.add(archFlare);
  });

  // Subtle recessed door panel seam lines
  const drawSeam = (pts) => {
    const curve = new THREE.CatmullRomCurve3(pts);
    group.add(
      new THREE.Mesh(new THREE.TubeGeometry(curve, 18, 0.0026, 6, false), materials.darkCavity)
    );
  };

  const flankPt = (z, y) => {
    const yTop = beltlineYAtZ(z);
    const vFull = clamp((y - CAR_SPECS.rockerY) / (yTop - CAR_SPECS.rockerY), 0, 1);
    const x = side * (bodyHalfWidthAtZ(z) * flankProfileFactor(vFull, z) + 0.0016);
    return new THREE.Vector3(x, y, z);
  };

  drawSeam([
    flankPt(1.03, 1.07),
    flankPt(1.00, 0.84),
    flankPt(0.98, 0.56),
    flankPt(0.98, 0.30),
  ]);
  drawSeam([
    flankPt(-0.04, 1.10),
    flankPt(-0.04, 0.82),
    flankPt(-0.04, 0.54),
    flankPt(-0.04, 0.30),
  ]);
  drawSeam([
    flankPt(-1.12, 1.12),
    flankPt(-1.15, 0.94),
    flankPt(-1.07, 0.72),
    flankPt(-0.98, 0.50),
  ]);

  return group;
}

/**
 * Builds sculpted front hood (bonnet) welded directly to flank shoulders & front nose brow
 */
function buildHood(materials) {
  const group = new THREE.Group();
  const zSteps = 28;
  const xSteps = 28;
  const grid = [];

  for (let i = 0; i <= zSteps; i++) {
    const tz = i / zSteps;
    const zBase = 1.02 + (CAR_SPECS.frontZ - 1.02) * tz;
    const halfW = bodyHalfWidthAtZ(zBase) * flankProfileFactor(1.0, zBase);
    const edgeY = beltlineYAtZ(zBase);
    const centerY = hoodCenterYAtZ(zBase);
    const row = [];

    for (let j = 0; j <= xSteps; j++) {
      const tx = (j / xSteps) * 2 - 1;
      const x = tx * halfW;
      const absTx = Math.abs(tx);

      const dome = Math.cos(absTx * Math.PI * 0.5);
      const ridge =
        0.013 *
        Math.exp(-Math.pow((absTx - 0.60) / 0.14, 2)) *
        Math.sin(tz * Math.PI);

      const noseEdgeLift = (1 - tx * tx) * 0.022;
      const rawY = edgeY + (centerY - edgeY) * Math.pow(dome, 0.72) + ridge;
      const blendEnd = Math.pow(tz, 5.5);
      const y = rawY * (1 - blendEnd) + (edgeY + noseEdgeLift) * blendEnd;

      const z = zBase + frontNoseBulge(tx) * Math.pow(tz, 2.1);
      row.push(new THREE.Vector3(x, y, z));
    }
    grid.push(row);
  }

  const hoodMesh = new THREE.Mesh(buildGridGeometry(grid, false), materials.paint);
  hoodMesh.castShadow = true;
  hoodMesh.receiveShadow = true;
  group.add(hoodMesh);

  // Dark matte windshield cowl recessed cleanly behind hood
  const cowl = new THREE.Mesh(
    new THREE.BoxGeometry(1.66, 0.055, 0.16),
    materials.matteBlack
  );
  cowl.position.set(0, 1.052, 0.99);
  cowl.rotation.x = 0.18;
  group.add(cowl);

  return group;
}

function createLiEmblem(materials, scale = 1.0) {
  const emblem = new THREE.Group();
  const h = 0.022 * scale;
  const d = 0.005 * scale;

  const lVert = new THREE.Mesh(new THREE.BoxGeometry(0.006 * scale, h, d), materials.chrome);
  lVert.position.set(-0.015 * scale, 0, 0);
  const lHoriz = new THREE.Mesh(
    new THREE.BoxGeometry(0.022 * scale, 0.0055 * scale, d),
    materials.chrome
  );
  lHoriz.position.set(-0.007 * scale, -h * 0.38, 0);

  const iStem = new THREE.Mesh(
    new THREE.BoxGeometry(0.006 * scale, h * 0.68, d),
    materials.chrome
  );
  iStem.position.set(0.013 * scale, -h * 0.16, 0);
  const iDot = new THREE.Mesh(
    new THREE.BoxGeometry(0.0065 * scale, 0.0055 * scale, d),
    materials.chrome
  );
  iDot.position.set(0.013 * scale, h * 0.36, 0);

  emblem.add(lVert, lHoriz, iStem, iDot);
  return emblem;
}

function createOneBadge(materials) {
  const badge = new THREE.Group();
  const mat = materials.chrome;
  const h = 0.018;
  const t = 0.0032;
  const d = 0.0035;

  const oRing = new THREE.Mesh(new THREE.TorusGeometry(0.0085, 0.0018, 6, 16), mat);
  oRing.position.set(-0.026, 0, 0);
  badge.add(oRing);

  const nL = new THREE.Mesh(new THREE.BoxGeometry(t, h, d), mat);
  nL.position.set(-0.008, 0, 0);
  const nR = new THREE.Mesh(new THREE.BoxGeometry(t, h, d), mat);
  nR.position.set(0.005, 0, 0);
  const nDiag = new THREE.Mesh(new THREE.BoxGeometry(t * 0.9, h * 1.15, d), mat);
  nDiag.position.set(-0.0015, 0, 0);
  nDiag.rotation.z = 0.56;
  badge.add(nL, nR, nDiag);

  const eV = new THREE.Mesh(new THREE.BoxGeometry(t, h, d), mat);
  eV.position.set(0.018, 0, 0);
  [-0.0075, 0, 0.0075].forEach((yy) => {
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.013, t * 0.85, d), mat);
    bar.position.set(0.023, yy, 0);
    badge.add(bar);
  });
  badge.add(eV);

  return badge;
}

/**
 * Builds sculpted front fascia: rounded-corner honeycomb grille, sleek Star Ring DRL,
 * dark smoked wide headlights, sculpted lower bumper & C-shaped corner air curtains, NEV plate
 */
function buildFrontFascia(materials) {
  const group = new THREE.Group();
  const zCorner = CAR_SPECS.frontZ;
  const uSteps = 30;
  const vSteps = 20;
  const frontGrid = [];

  const yBottomCorner = sideBottomYAtZ(zCorner);
  const yTopCorner = beltlineYAtZ(zCorner);

  const frontVerticalSculpt = (tv, centerMask) => {
    // Athletic SUV front profile: soft lower chin tuck, crisp mid-bumper lip around y=0.38,
    // gentle proud grille nose, smooth brow slope into hood
    const chinTuck = tv < 0.14 ? -0.026 * Math.pow(1 - tv / 0.14, 1.8) : 0;
    const lowerLip = 0.020 * Math.exp(-Math.pow((tv - 0.18) / 0.10, 2));
    const upperCrown = 0.024 * Math.sin(tv * Math.PI);
    return centerMask * (chinTuck + lowerLip + upperCrown);
  };

  for (let i = 0; i <= vSteps; i++) {
    const tv = i / vSteps;
    const row = [];
    for (let j = 0; j <= uSteps; j++) {
      const tx = (j / uSteps) * 2 - 1;
      const yTop = yTopCorner + (1 - tx * tx) * 0.022;
      const y = yBottomCorner + (yTop - yBottomCorner) * tv;
      const vFull = clamp((y - CAR_SPECS.rockerY) / (yTopCorner - CAR_SPECS.rockerY), 0, 1);

      const cornerW = bodyHalfWidthAtZ(zCorner) * flankProfileFactor(vFull, zCorner);
      const x = tx * cornerW;

      const centerMask = Math.max(0, 1 - tx * tx);
      const z = zCorner + frontNoseBulge(tx) + frontVerticalSculpt(tv, centerMask);
      row.push(new THREE.Vector3(x, y, z));
    }
    frontGrid.push(row);
  }

  const bumperMesh = new THREE.Mesh(buildGridGeometry(frontGrid, true), materials.paint);
  bumperMesh.castShadow = true;
  bumperMesh.receiveShadow = true;
  group.add(bumperMesh);

  const frontSurfaceZ = (x, y, extra = 0) => {
    const tv = clamp((y - yBottomCorner) / (yTopCorner - yBottomCorner), 0, 1);
    const vFull = clamp((y - CAR_SPECS.rockerY) / (yTopCorner - CAR_SPECS.rockerY), 0, 1);
    const maxW = bodyHalfWidthAtZ(zCorner) * flankProfileFactor(vFull, zCorner);
    const tx = clamp(x / maxW, -1, 1);
    const centerMask = Math.max(0, 1 - tx * tx);
    return zCorner + frontNoseBulge(tx) + frontVerticalSculpt(tv, centerMask) + extra;
  };

  // Rounded-corner Li Auto ONE Black Honeycomb Front Grille (matching Image 1!)
  const grilleHalfWAtV = (tv) => {
    // Broad rounded trapezoid with smoothly chamfered corners
    const base = 0.43 + 0.095 * Math.pow(tv, 0.55);
    const topRound = tv > 0.88 ? 0.045 * Math.pow((tv - 0.88) / 0.12, 2.0) : 0;
    const botRound = tv < 0.14 ? 0.055 * Math.pow((0.14 - tv) / 0.14, 2.0) : 0;
    return base - topRound - botRound;
  };

  const grilleGrid = [];
  const gCols = 24;
  const gRows = 14;
  for (let i = 0; i <= gRows; i++) {
    const tv = i / gRows;
    const y = 0.485 + tv * 0.345;
    const halfW = grilleHalfWAtV(tv);
    const row = [];
    for (let j = 0; j <= gCols; j++) {
      const tx = (j / gCols) * 2 - 1;
      const x = tx * halfW;
      const z = frontSurfaceZ(x, y, 0.008);
      row.push(new THREE.Vector3(x, y, z));
    }
    grilleGrid.push(row);
  }
  group.add(new THREE.Mesh(buildGridGeometry(grilleGrid, true), materials.honeycombGrille));

  // Smooth rounded-corner gloss-black grille surround bezel
  const gFramePts = [];
  for (let i = 0; i <= 14; i++) {
    const x = -0.48 + (0.96 * i) / 14;
    gFramePts.push(new THREE.Vector3(x, 0.83, frontSurfaceZ(x, 0.83, 0.011)));
  }
  for (let i = 0; i <= 10; i++) {
    const tv = 1 - i / 10;
    const y = 0.485 + tv * 0.345;
    const x = grilleHalfWAtV(tv);
    gFramePts.push(new THREE.Vector3(x, y, frontSurfaceZ(x, y, 0.011)));
  }
  for (let i = 0; i <= 12; i++) {
    const x = 0.375 - (0.75 * i) / 12;
    gFramePts.push(new THREE.Vector3(x, 0.485, frontSurfaceZ(x, 0.485, 0.011)));
  }
  for (let i = 0; i <= 10; i++) {
    const tv = i / 10;
    const y = 0.485 + tv * 0.345;
    const x = -grilleHalfWAtV(tv);
    gFramePts.push(new THREE.Vector3(x, y, frontSurfaceZ(x, y, 0.011)));
  }
  group.add(
    new THREE.Mesh(
      new THREE.TubeGeometry(new THREE.CatmullRomCurve3(gFramePts, true), 72, 0.012, 8, true),
      materials.glossBlack
    )
  );

  // Signature Star Ring Front LED DRL Bar (星环大灯) wrapping smoothly around rounded front brow!
  const drlPts = [];
  const drlSteps = 56;
  const frontCornerX = bodyHalfWidthAtZ(zCorner) * flankProfileFactor(0.95, zCorner);
  for (let i = 0; i <= drlSteps; i++) {
    const tx = (i / drlSteps) * 2 - 1;
    const absTx = Math.abs(tx);
    let x, y, z;
    if (absTx <= 0.72) {
      const u = tx / 0.72;
      x = u * (frontCornerX - 0.008);
      y = 0.875 - Math.pow(Math.abs(u), 2.2) * 0.020;
      z = frontSurfaceZ(x, y, 0.013);
    } else {
      const k = (absTx - 0.72) / 0.28;
      const s = Math.sign(tx);
      const zSweep = zCorner - k * 0.36;
      y = 0.855 + k * 0.052;
      const vFull = clamp(
        (y - CAR_SPECS.rockerY) / (beltlineYAtZ(zSweep) - CAR_SPECS.rockerY),
        0,
        1
      );
      const flankX = bodyHalfWidthAtZ(zSweep) * flankProfileFactor(vFull, zSweep) + 0.012;
      x = s * flankX;
      z = zSweep + (1 - k) * 0.012;
    }
    drlPts.push(new THREE.Vector3(x, y, z));
  }
  const drlCurve = new THREE.CatmullRomCurve3(drlPts);
  const drlTube = new THREE.Mesh(
    new THREE.TubeGeometry(drlCurve, 76, 0.0095, 10, false),
    materials.drlGlow
  );
  drlTube.name = 'frontDRL';
  group.add(drlTube);

  // Soft additive luminous halo wrapping the Star Ring DRL
  const drlHaloTube = new THREE.Mesh(
    new THREE.TubeGeometry(drlCurve, 76, 0.020, 10, false),
    materials.drlHalo
  );
  drlHaloTube.name = 'frontDRLHalo';
  drlHaloTube.renderOrder = 4;
  group.add(drlHaloTube);

  // Thin crisp brushed-chrome horizontal trim bar directly beneath the Star Ring across grille top
  const chromeBarPts = [];
  for (let i = 0; i <= 26; i++) {
    const tx = (i / 26) * 2 - 1;
    const x = tx * 0.56;
    const y = 0.856 - Math.pow(Math.abs(tx), 2.2) * 0.008;
    chromeBarPts.push(new THREE.Vector3(x, y, frontSurfaceZ(x, y, 0.012)));
  }
  group.add(
    new THREE.Mesh(
      new THREE.TubeGeometry(new THREE.CatmullRomCurve3(chromeBarPts), 32, 0.0048, 8, false),
      materials.chrome
    )
  );

  // Sleek Smoked Horizontal Headlight Clusters directly under outer Star Ring wings (Image 1!)
  [-1, 1].forEach((side) => {
    const hlGroup = new THREE.Group();
    const hlGrid = [];
    for (let r = 0; r <= 6; r++) {
      const tr = r / 6;
      const row = [];
      for (let c = 0; c <= 14; c++) {
        const tc = c / 14;
        // Sleek tapered cat-eye profile: deeper near grille, narrowing gracefully onto fender
        const heightHere = 0.072 * (1 - 0.55 * Math.pow(tc, 1.4));
        const yTop = 0.855 + tc * 0.038;
        const y = yTop - heightHere * (1 - tr);

        let x, z;
        if (tc <= 0.52) {
          const u = tc / 0.52;
          x = side * (0.505 + u * (frontCornerX - 0.505));
          z = frontSurfaceZ(x, y, 0.010);
        } else {
          const k = (tc - 0.52) / 0.48;
          const zSweep = zCorner - k * 0.30;
          const vFull = clamp(
            (y - CAR_SPECS.rockerY) / (beltlineYAtZ(zSweep) - CAR_SPECS.rockerY),
            0,
            1
          );
          const flankX = bodyHalfWidthAtZ(zSweep) * flankProfileFactor(vFull, zSweep) + 0.011;
          x = side * flankX;
          z = zSweep + (1 - k) * 0.010;
        }
        row.push(new THREE.Vector3(x, y, z));
      }
      hlGrid.push(row);
    }

    // Dark recessed smoked headlight bowl
    hlGroup.add(new THREE.Mesh(buildGridGeometry(hlGrid, side < 0), materials.darkCavity));

    // Bright internal LED Matrix Headlight Projectors (3 crisp rectangular LED lenses per side)
    const projFractions = [0.14, 0.30, 0.45];
    projFractions.forEach((tc, idx) => {
      const u = tc / 0.52;
      const x = side * (0.505 + u * (frontCornerX - 0.505));
      const y = 0.823 + tc * 0.033;
      const z = frontSurfaceZ(x, y, 0.013);

      const projW = idx === 1 ? 0.068 : 0.056;
      const projH = idx === 1 ? 0.028 : 0.024;
      const proj = new THREE.Mesh(
        new THREE.BoxGeometry(projW, projH, 0.014),
        materials.projectorGlow
      );
      proj.position.set(x, y, z);
      proj.rotation.y = side * (0.14 + u * 0.34);
      proj.rotation.z = side * 0.08;
      proj.name = 'frontHeadlightProjector';
      proj.renderOrder = 3;
      hlGroup.add(proj);
    });

    // Bright continuous LED optical bar inside headlight housing
    const optPts = [];
    for (let c = 0; c <= 12; c++) {
      const tc = 0.06 + (0.76 * c) / 12;
      const y = 0.823 + tc * 0.036;
      if (tc <= 0.52) {
        const u = tc / 0.52;
        const x = side * (0.505 + u * (frontCornerX - 0.505));
        optPts.push(new THREE.Vector3(x, y, frontSurfaceZ(x, y, 0.0145)));
      } else {
        const k = (tc - 0.52) / 0.48;
        const zSweep = zCorner - k * 0.30;
        const vFull = clamp(
          (y - CAR_SPECS.rockerY) / (beltlineYAtZ(zSweep) - CAR_SPECS.rockerY),
          0,
          1
        );
        const flankX = bodyHalfWidthAtZ(zSweep) * flankProfileFactor(vFull, zSweep) + 0.014;
        optPts.push(new THREE.Vector3(side * flankX, y, zSweep + (1 - k) * 0.013));
      }
    }
    const optBar = new THREE.Mesh(
      new THREE.TubeGeometry(new THREE.CatmullRomCurve3(optPts), 24, 0.0068, 8, false),
      materials.projectorGlow
    );
    optBar.name = 'frontHeadlightBar';
    optBar.renderOrder = 3;
    hlGroup.add(optBar);

    // Glossy smoked outer polycarbonate lens
    const hlLens = new THREE.Mesh(buildGridGeometry(hlGrid, side < 0), materials.smokedLens);
    hlLens.position.z = 0.006;
    hlLens.position.x = side * 0.004;
    hlLens.renderOrder = 4;
    hlGroup.add(hlLens);

    // Luminous additive headlight flare sprites so front headlights shine vividly when ON
    const flareSpecs = [
      { tc: 0.28, sx: 0.62, sy: 0.34, zOff: 0.032 },
      { tc: 0.13, sx: 0.44, sy: 0.24, zOff: 0.030 },
      { tc: 0.46, sx: 0.40, sy: 0.22, zOff: 0.028 },
    ];
    flareSpecs.forEach(({ tc, sx, sy, zOff }) => {
      const u = tc / 0.52;
      const fx = side * (0.505 + u * (frontCornerX - 0.505));
      const fy = 0.828 + tc * 0.033;
      const fz = frontSurfaceZ(fx, fy, zOff);
      const flare = new THREE.Sprite(materials.headlightFlare);
      flare.position.set(fx + side * 0.01, fy, fz);
      flare.scale.set(sx, sy, 1);
      flare.renderOrder = 6;
      flare.name = 'frontHeadlightFlare';
      hlGroup.add(flare);
    });

    group.add(hlGroup);
  });

  // Sculpted Lower Front Bumper Corner Air Curtains & Horizontal Gloss-Dark Accent Fins (Image 1!)
  [-1, 1].forEach((side) => {
    // Vertical sculpted recessed intake pocket
    const pocketGrid = [];
    for (let r = 0; r <= 6; r++) {
      const tr = r / 6;
      const y = 0.41 + tr * 0.25;
      const row = [];
      for (let c = 0; c <= 6; c++) {
        const tc = c / 6;
        const x = side * (0.54 + tc * 0.16);
        const z = frontSurfaceZ(x, y, 0.006);
        row.push(new THREE.Vector3(x, y, z));
      }
      pocketGrid.push(row);
    }
    group.add(new THREE.Mesh(buildGridGeometry(pocketGrid, side < 0), materials.darkCavity));

    // L-shaped gloss-black sculpted corner bumper bezel wrapping outer & bottom edge of intake
    const lTrimPts = [
      new THREE.Vector3(side * 0.70, 0.65, frontSurfaceZ(side * 0.70, 0.65, 0.011)),
      new THREE.Vector3(side * 0.70, 0.46, frontSurfaceZ(side * 0.70, 0.46, 0.013)),
      new THREE.Vector3(side * 0.62, 0.415, frontSurfaceZ(side * 0.62, 0.415, 0.014)),
      new THREE.Vector3(side * 0.47, 0.415, frontSurfaceZ(side * 0.47, 0.415, 0.012)),
    ];
    group.add(
      new THREE.Mesh(
        new THREE.TubeGeometry(new THREE.CatmullRomCurve3(lTrimPts), 24, 0.010, 8, false),
        materials.glossBlack
      )
    );
  });

  // Full-width sculpted lower front bumper horizontal air dam & gloss chin lip
  const lowerSlotPts = [];
  const chinLipPts = [];
  for (let i = 0; i <= 24; i++) {
    const tx = (i / 24) * 2 - 1;
    const x = tx * 0.69;
    lowerSlotPts.push(new THREE.Vector3(x, 0.342, frontSurfaceZ(x, 0.342, 0.008)));
    chinLipPts.push(new THREE.Vector3(x, 0.292, frontSurfaceZ(x, 0.292, 0.014)));
  }
  group.add(
    new THREE.Mesh(
      new THREE.TubeGeometry(new THREE.CatmullRomCurve3(lowerSlotPts), 32, 0.022, 8, false),
      materials.darkCavity
    )
  );
  group.add(
    new THREE.Mesh(
      new THREE.TubeGeometry(new THREE.CatmullRomCurve3(chinLipPts), 32, 0.014, 8, false),
      materials.matteBlack
    )
  );

  // Front green display plate.
  const frontPlateGroup = new THREE.Group();
  const plateFrame = new THREE.Mesh(
    new THREE.BoxGeometry(0.452, 0.146, 0.014),
    materials.matteBlack
  );
  const plateFace = new THREE.Mesh(
    new THREE.PlaneGeometry(0.44, 0.136),
    materials.licensePlate
  );
  plateFace.position.z = 0.008;
  frontPlateGroup.add(plateFrame, plateFace);
  frontPlateGroup.position.set(0, 0.405, frontSurfaceZ(0, 0.405, 0.014));
  frontPlateGroup.rotation.x = 0.04;
  group.add(frontPlateGroup);

  // Front Silver "Li" Hood Emblem positioned dynamically right on the curved hood nose
  const badgeZ = 2.34;
  const badgeY = hoodCenterYAtZ(badgeZ) + 0.012;
  const frontBadge = createLiEmblem(materials, 1.65);
  frontBadge.position.set(0, badgeY, badgeZ + frontNoseBulge(0) * 0.72);
  frontBadge.rotation.x = -Math.PI * 0.41;
  group.add(frontBadge);

  return group;
}

/**
 * Builds sculpted rear tailgate, full-width LED taillight bar, bumper shelf & flush lower valance
 */
function buildRearFascia(materials) {
  const group = new THREE.Group();
  const zCorner = CAR_SPECS.rearZ;
  const uSteps = 30;
  const vSteps = 20;
  const rearGrid = [];

  const yBottomCorner = sideBottomYAtZ(zCorner);
  const yTopCorner = beltlineYAtZ(zCorner);

  const rearVerticalSculpt = (tv, centerMask) => {
    // Defined horizontal bumper step/shelf around tv=0.28, recessed plate pocket around tv=0.56,
    // sculpted taillight ledge around tv=0.84, gentle slope into rear glass at tv=1.0
    const lowerTuck = tv < 0.16 ? 0.032 * Math.pow(1 - tv / 0.16, 1.8) : 0;
    const bumperShelf = -0.038 * Math.exp(-Math.pow((tv - 0.28) / 0.14, 2));
    const plateRecess = 0.026 * Math.exp(-Math.pow((tv - 0.56) / 0.13, 2));
    const lightLedge = -0.026 * Math.exp(-Math.pow((tv - 0.84) / 0.085, 2));
    const topTaper = 0.052 * Math.pow(Math.max(0, (tv - 0.83) / 0.17), 1.4);
    return centerMask * (lowerTuck + bumperShelf + plateRecess + lightLedge + topTaper);
  };

  for (let i = 0; i <= vSteps; i++) {
    const tv = i / vSteps;
    const row = [];
    for (let j = 0; j <= uSteps; j++) {
      const tx = (j / uSteps) * 2 - 1;
      const yTop = yTopCorner + (1 - tx * tx) * 0.012;
      const y = yBottomCorner + (yTop - yBottomCorner) * tv;
      const vFull = clamp((y - CAR_SPECS.rockerY) / (yTopCorner - CAR_SPECS.rockerY), 0, 1);

      const cornerW = bodyHalfWidthAtZ(zCorner) * flankProfileFactor(vFull, zCorner);
      const x = tx * cornerW;

      const centerMask = Math.max(0, 1 - tx * tx);
      const z = zCorner + rearTailBulge(tx) + rearVerticalSculpt(tv, centerMask);
      row.push(new THREE.Vector3(x, y, z));
    }
    rearGrid.push(row);
  }

  const rearMesh = new THREE.Mesh(buildGridGeometry(rearGrid, false), materials.paint);
  rearMesh.castShadow = true;
  rearMesh.receiveShadow = true;
  group.add(rearMesh);

  const rearSurfaceZ = (x, y, extra = 0) => {
    const tv = clamp((y - yBottomCorner) / (yTopCorner - yBottomCorner), 0, 1);
    const vFull = clamp((y - CAR_SPECS.rockerY) / (yTopCorner - CAR_SPECS.rockerY), 0, 1);
    const maxW = bodyHalfWidthAtZ(zCorner) * flankProfileFactor(vFull, zCorner);
    const tx = clamp(x / maxW, -1, 1);
    const centerMask = Math.max(0, 1 - tx * tx);
    return zCorner + rearTailBulge(tx) + rearVerticalSculpt(tv, centerMask) - extra;
  };

  // Full-width Smoked Taillight Housing & Glowing Red LED Bar wrapping smoothly onto rear fenders!
  const housingPts = [];
  const ledPts = [];
  const chromeTopPts = [];
  const steps = 58;
  const rearCornerX = bodyHalfWidthAtZ(zCorner) * flankProfileFactor(0.86, zCorner);
  for (let i = 0; i <= steps; i++) {
    const tx = (i / steps) * 2 - 1;
    const absTx = Math.abs(tx);
    let x, y, z;
    if (absTx <= 0.72) {
      const u = tx / 0.72;
      x = u * (rearCornerX - 0.008);
      y = 1.018;
      z = rearSurfaceZ(x, y, 0.011);
    } else {
      const k = (absTx - 0.72) / 0.28;
      const s = Math.sign(tx);
      const zSweep = zCorner + k * 0.36;
      y = 1.018 + k * 0.030;
      const vFull = clamp(
        (y - CAR_SPECS.rockerY) / (beltlineYAtZ(zSweep) - CAR_SPECS.rockerY),
        0,
        1
      );
      const flankX = bodyHalfWidthAtZ(zSweep) * flankProfileFactor(vFull, zSweep) + 0.013;
      x = s * flankX;
      z = zSweep - (1 - k) * 0.011;
    }
    housingPts.push(new THREE.Vector3(x, y, z));
    ledPts.push(
      new THREE.Vector3(
        x + Math.sign(x) * (absTx > 0.70 ? 0.004 : 0),
        y + 0.006,
        z - (absTx <= 0.72 ? 0.008 : 0.002)
      )
    );
    chromeTopPts.push(
      new THREE.Vector3(
        x + Math.sign(x) * (absTx > 0.70 ? 0.003 : 0),
        y + 0.025,
        z - (absTx <= 0.72 ? 0.004 : 0.001)
      )
    );
  }

  // Dark smoked taillight band tapering gracefully to sharp arrow tips at side ends
  const tlStripGrid = [];
  for (let r = 0; r <= 4; r++) {
    const tr = r / 4;
    const row = [];
    for (let i = 0; i <= steps; i++) {
      const p = housingPts[i];
      const absTx = Math.abs((i / steps) * 2 - 1);
      const endTaper = absTx > 0.82 ? 1 - 0.72 * ((absTx - 0.82) / 0.18) : 1.0;
      const dy = (tr - 0.5) * 0.072 * endTaper;
      const dz = -Math.sin(tr * Math.PI) * 0.010;
      row.push(new THREE.Vector3(p.x, p.y + dy, p.z + dz));
    }
    tlStripGrid.push(row);
  }
  group.add(new THREE.Mesh(buildGridGeometry(tlStripGrid, false), materials.glossBlack));

  // Continuous glowing red full-width LED light blade
  const rearLedCurve = new THREE.CatmullRomCurve3(ledPts);
  const rearLedBar = new THREE.Mesh(
    new THREE.TubeGeometry(rearLedCurve, 76, 0.0085, 10, false),
    materials.taillightRed
  );
  rearLedBar.name = 'rearTaillight';
  group.add(rearLedBar);

  // Soft additive red luminous halo wrapping the full-width rear taillight bar
  const rearHaloBar = new THREE.Mesh(
    new THREE.TubeGeometry(rearLedCurve, 76, 0.0175, 10, false),
    materials.taillightHalo
  );
  rearHaloBar.name = 'rearTaillightHalo';
  rearHaloBar.renderOrder = 4;
  group.add(rearHaloBar);

  // Secondary lower LED signature bars & corner glow flares at outer left & right corners
  [-1, 1].forEach((side) => {
    const outerPts = [];
    for (let i = 0; i <= 16; i++) {
      const t = i / 16;
      let x, y, z;
      if (t <= 0.52) {
        const u = t / 0.52;
        x = side * (0.43 + u * (rearCornerX - 0.435));
        y = 0.994;
        z = rearSurfaceZ(x, y, 0.016);
      } else {
        const k = (t - 0.52) / 0.48;
        const zSweep = zCorner + k * 0.28;
        y = 0.994 + k * 0.024;
        const vFull = clamp(
          (y - CAR_SPECS.rockerY) / (beltlineYAtZ(zSweep) - CAR_SPECS.rockerY),
          0,
          1
        );
        const flankX = bodyHalfWidthAtZ(zSweep) * flankProfileFactor(vFull, zSweep) + 0.016;
        x = side * flankX;
        z = zSweep - (1 - k) * 0.015;
      }
      outerPts.push(new THREE.Vector3(x, y, z));
    }
    const lowerLed = new THREE.Mesh(
      new THREE.TubeGeometry(new THREE.CatmullRomCurve3(outerPts), 24, 0.0052, 8, false),
      materials.taillightRed
    );
    lowerLed.name = 'rearTaillightSub';
    group.add(lowerLed);

    // Subtle red glow flare at outer rear taillight corner
    const cornerX = side * (rearCornerX - 0.14);
    const cornerY = 1.012;
    const cornerZ = rearSurfaceZ(cornerX, cornerY, 0.028);
    const rearFlare = new THREE.Sprite(materials.taillightFlare);
    rearFlare.position.set(cornerX, cornerY, cornerZ);
    rearFlare.scale.set(0.46, 0.22, 1);
    rearFlare.renderOrder = 6;
    rearFlare.name = 'rearTaillightFlare';
    group.add(rearFlare);
  });

  // Thin crisp chrome accent strip along top of taillight bar
  group.add(
    new THREE.Mesh(
      new THREE.TubeGeometry(new THREE.CatmullRomCurve3(chromeTopPts), 52, 0.0038, 8, false),
      materials.chrome
    )
  );

  // Rear Silver "Li" Emblem centered above taillight bar
  const rearBadge = createLiEmblem(materials, 1.35);
  rearBadge.position.set(0, 1.092, rearSurfaceZ(0, 1.092, 0.008));
  rearBadge.rotation.y = Math.PI;
  group.add(rearBadge);

  // Rear green display plate.
  const rearPlateGroup = new THREE.Group();
  const rFrame = new THREE.Mesh(
    new THREE.BoxGeometry(0.452, 0.146, 0.014),
    materials.matteBlack
  );
  const rFace = new THREE.Mesh(
    new THREE.PlaneGeometry(0.44, 0.136),
    materials.licensePlate
  );
  rFace.position.z = 0.008;
  rearPlateGroup.add(rFrame, rFace);
  rearPlateGroup.position.set(0, 0.785, rearSurfaceZ(0, 0.785, 0.012));
  rearPlateGroup.rotation.y = Math.PI;
  rearPlateGroup.rotation.x = -0.05;
  group.add(rearPlateGroup);

  // Silver "ONE" badge on the right side (-X) of the tailgate (Image 2!)
  const oneBadge = createOneBadge(materials);
  oneBadge.position.set(-0.54, 0.74, rearSurfaceZ(-0.54, 0.74, 0.008));
  oneBadge.rotation.y = Math.PI - 0.15;
  group.add(oneBadge);

  // Flush matte-black lower rear diffuser conforming EXACTLY to rearGrid bottom edge (zero hanging corner!)
  const diffGrid = [];
  for (let i = 0; i <= 6; i++) {
    const tv = i / 6;
    const y = yBottomCorner + tv * 0.135;
    const row = [];
    for (let j = 0; j <= 24; j++) {
      const tx = (j / 24) * 2 - 1;
      const vFull = clamp((y - CAR_SPECS.rockerY) / (yTopCorner - CAR_SPECS.rockerY), 0, 1);
      const maxW = bodyHalfWidthAtZ(zCorner) * flankProfileFactor(vFull, zCorner) * 0.96;
      const x = tx * maxW;
      const z = rearSurfaceZ(x, y, 0.006);
      row.push(new THREE.Vector3(x, y, z));
    }
    diffGrid.push(row);
  }
  group.add(new THREE.Mesh(buildGridGeometry(diffGrid, false), materials.matteBlack));

  // Slim red lower rear bumper reflectors on both sides (matching Image 2!)
  [-1, 1].forEach((side) => {
    const refPts = [];
    for (let i = 0; i <= 10; i++) {
      const t = i / 10;
      const x = side * (0.40 + t * 0.27);
      const y = 0.495 + t * 0.005;
      refPts.push(new THREE.Vector3(x, y, rearSurfaceZ(x, y, 0.010)));
    }
    group.add(
      new THREE.Mesh(
        new THREE.TubeGeometry(new THREE.CatmullRomCurve3(refPts), 14, 0.0068, 8, false),
        materials.rearReflector
      )
    );
  });

  return group;
}

export function createBody(materials) {
  const bodyGroup = new THREE.Group();
  bodyGroup.name = 'carBody';

  bodyGroup.add(buildSideFlank(1, materials));
  bodyGroup.add(buildSideFlank(-1, materials));
  bodyGroup.add(buildHood(materials));
  bodyGroup.add(buildFrontFascia(materials));
  bodyGroup.add(buildRearFascia(materials));

  // Solid dark underbody floor pan
  const underbody = new THREE.Mesh(
    new THREE.BoxGeometry(1.52, 0.08, 4.38),
    materials.darkCavity
  );
  underbody.position.set(0, CAR_SPECS.rockerY + 0.04, 0.01);
  bodyGroup.add(underbody);

  return bodyGroup;
}
