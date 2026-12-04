import * as THREE from 'three';

export const CAR_SPECS = {
  length: 5.02,
  frontZ: 2.48,
  rearZ: -2.46,
  halfWidth: 0.985,
  frontAxleZ: 1.50,
  rearAxleZ: -1.435,
  wheelY: 0.392,
  wheelTrackHalf: 0.852,
  tireRadius: 0.392,
  tireWidth: 0.272,
  rimRadius: 0.264,
  archRadius: 0.442,
  rockerY: 0.238,
};

export function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * C2-smooth longitudinal half-width of the lower body at coordinate z.
 * Produces muscular haunches over the wheel arches and smooth rounded front/rear corners.
 */
export function bodyHalfWidthAtZ(z) {
  const maxW = CAR_SPECS.halfWidth;

  // Muscular fender swell over front and rear axles
  const frontSwell = 0.018 * Math.exp(-Math.pow((z - CAR_SPECS.frontAxleZ) / 0.45, 2));
  const rearSwell = 0.022 * Math.exp(-Math.pow((z - CAR_SPECS.rearAxleZ) / 0.50, 2));

  // Smooth rounded front corner taper
  const tf = smoothstep(1.62, CAR_SPECS.frontZ, z);
  const frontTaper = 0.13 * Math.pow(tf, 1.85) + 0.145 * Math.pow(tf, 4.2);

  // Smooth rounded rear corner taper
  const tr = smoothstep(-1.58, CAR_SPECS.rearZ, z);
  const rearTaper = 0.115 * Math.pow(tr, 1.85) + 0.135 * Math.pow(tr, 4.2);

  return (maxW + frontSwell + rearSwell) * (1 - frontTaper - rearTaper);
}

/**
 * Beltline (base of side windows / upper fender shoulder) height at z
 */
export function beltlineYAtZ(z) {
  if (z >= 1.02) {
    // Graceful downward sweep over front fender brow into headlight corner (Image 1!)
    const t = clamp((z - 1.02) / (CAR_SPECS.frontZ - 1.02), 0, 1);
    return 1.068 - 0.092 * t - 0.098 * Math.pow(t, 2.5);
  }
  // Gentle upward beltline rake toward rear tailgate
  const t = clamp((1.02 - z) / (1.02 - CAR_SPECS.rearZ), 0, 1);
  return 1.068 + 0.072 * t;
}

/**
 * Centerline hood height for z in [1.02, frontZ]
 */
export function hoodCenterYAtZ(z) {
  const t = clamp((z - 1.02) / (CAR_SPECS.frontZ - 1.02), 0, 1);
  return 1.095 - 0.096 * t - 0.105 * Math.pow(t, 2.75);
}

/**
 * Sleek flagship SUV roofline along z in [-2.02, 0.34]
 */
export function roofYAtZ(z) {
  if (z > 0.34) return 1.638;
  if (z < -2.02) return 1.608;
  const u = (0.34 - z) / (0.34 - -2.02);
  // Subtle athletic dome peaking near B-pillar (u ~ 0.30) and tapering cleanly rearward
  const arch = Math.sin(Math.pow(u, 0.85) * Math.PI) * 0.048;
  const base = 1.638 * (1 - u) + 1.608 * u;
  return base + arch;
}

/**
 * Roof side-rail half-width at z in [-2.02, 0.34]
 */
export function roofHalfWidthAtZ(z) {
  const u = clamp((0.34 - z) / (0.34 - -2.02), 0, 1);
  return 0.69 + Math.sin(u * Math.PI) * 0.042 - 0.028 * u;
}

/**
 * Bottom height of the side body panel at z, with clean SUV approach/departure angles
 * and circular wheel-arch cutouts.
 */
export function sideBottomYAtZ(z) {
  let y = CAR_SPECS.rockerY;

  // Front bumper chin sweep
  const tf = smoothstep(1.88, CAR_SPECS.frontZ, z);
  y += 0.048 * tf * tf;

  // Rear bumper departure sweep (matches Image 2!)
  const tr = smoothstep(-1.82, CAR_SPECS.rearZ, z);
  y += 0.125 * Math.pow(tr, 1.5);

  // Front wheel arch circular cutout
  const df = Math.abs(z - CAR_SPECS.frontAxleZ);
  if (df < CAR_SPECS.archRadius) {
    const archY = CAR_SPECS.wheelY + Math.sqrt(Math.max(0, CAR_SPECS.archRadius ** 2 - df ** 2));
    y = Math.max(y, archY);
  }

  // Rear wheel arch circular cutout
  const dr = Math.abs(z - CAR_SPECS.rearAxleZ);
  if (dr < CAR_SPECS.archRadius) {
    const archY = CAR_SPECS.wheelY + Math.sqrt(Math.max(0, CAR_SPECS.archRadius ** 2 - dr ** 2));
    y = Math.max(y, archY);
  }

  return y;
}

/**
 * Lateral sculpting profile of the car flank as a function of normalized height v in [0, 1]
 */
export function flankProfileFactor(v, z) {
  const rockerTuck = -0.062 * Math.pow(1 - v, 2.35);
  const doorSculpt = 0.022 * Math.sin(v * Math.PI);

  // Crisp rising lower-door scallop between front and rear wheels
  const betweenAxles = smoothstep(-1.02, -0.70, z) * (1 - smoothstep(0.82, 1.12, z));
  const lowerCrease = -0.022 * betweenAxles * Math.exp(-Math.pow((v - 0.24) / 0.13, 2));

  // Signature crisp horizontal shoulder reflection line just beneath the beltline
  const shoulderRidge = 0.018 * Math.exp(-Math.pow((v - 0.79) / 0.08, 2));
  const upperTumblehome = -0.078 * Math.pow(Math.max(0, (v - 0.75) / 0.25), 1.6);

  return 1.0 + rockerTuck + doorSculpt + lowerCrease + shoulderRidge + upperTumblehome;
}

/**
 * Builds an indexed BufferGeometry from a 2D grid of Vector3 points: grid[i][j]
 */
export function buildGridGeometry(grid, flipWinding = false) {
  const rows = grid.length;
  const cols = grid[0].length;
  const positions = new Float32Array(rows * cols * 3);
  const uvs = new Float32Array(rows * cols * 2);

  let pIdx = 0;
  let uvIdx = 0;
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) {
      const p = grid[i][j];
      positions[pIdx++] = p.x;
      positions[pIdx++] = p.y;
      positions[pIdx++] = p.z;
      uvs[uvIdx++] = j / (cols - 1);
      uvs[uvIdx++] = i / (rows - 1);
    }
  }

  const indices = [];
  for (let i = 0; i < rows - 1; i++) {
    for (let j = 0; j < cols - 1; j++) {
      const a = i * cols + j;
      const b = (i + 1) * cols + j;
      const c = (i + 1) * cols + (j + 1);
      const d = i * cols + (j + 1);
      if (flipWinding) {
        indices.push(a, c, b);
        indices.push(a, d, c);
      } else {
        indices.push(a, b, c);
        indices.push(a, c, d);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}
