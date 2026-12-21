import * as THREE from 'three';

// house3d: 3D outdoor weather effects & lighting modulation driven by a Home Assistant weather.* entity.
// Particles (rain, snow, hail, wind) stay strictly outside the building footprint AND out of the
// camera's foreground sightline in front of the house, so even from low side views precipitation
// never appears inside rooms. Lightning strikes downward around the house perimeter with a real
// 3D fractal ribbon bolt (core + glow) and soft cloud-bank illumination.

const PRESETS = {
  sunny: {
    sunScale: 1, beamScale: 1, fillScale: 1, skyScale: 1, glassScale: 1, sunDisc: 1,
    skyTint: null, skyMix: 0,
  },
  'clear-night': {
    sunScale: 1, beamScale: 1, fillScale: 1, skyScale: 1, glassScale: 1, sunDisc: 0,
    skyTint: null, skyMix: 0, stars: true,
  },
  partlycloudy: {
    sunScale: 0.72, beamScale: 0.75, fillScale: 0.9, skyScale: 0.95, glassScale: 0.85, sunDisc: 0.55,
    skyTint: '#a9bad2', skyMix: 0.28, clouds: { count: 6, color: '#cdd8e8', opacity: 0.18, speed: 0.2 },
  },
  cloudy: {
    sunScale: 0.25, beamScale: 0.35, fillScale: 0.72, skyScale: 0.82, glassScale: 0.55, sunDisc: 0,
    skyTint: '#8d9db5', skyMix: 0.58, clouds: { count: 8, color: '#96a6bc', opacity: 0.22, speed: 0.26 },
  },
  fog: {
    sunScale: 0.3, beamScale: 0.38, fillScale: 0.85, skyScale: 0.9, glassScale: 0.58, sunDisc: 0.2,
    skyTint: '#b4bec8', skyMix: 0.55,
    fog: { color: '#1b2230', density: 0.008 },
    mist: { count: 9, color: '#b4c2d4', opacity: 0.16, speed: 0.14 },
  },
  rainy: {
    sunScale: 0.16, beamScale: 0.25, fillScale: 0.65, skyScale: 0.74, glassScale: 0.45, sunDisc: 0,
    skyTint: '#6e819c', skyMix: 0.7,
    clouds: { count: 7, color: '#6b7b94', opacity: 0.22, speed: 0.32 },
    rain: { count: 140, speed: 11.5, len: 0.5, opacity: 0.36 },
  },
  pouring: {
    sunScale: 0.1, beamScale: 0.18, fillScale: 0.54, skyScale: 0.64, glassScale: 0.38, sunDisc: 0,
    skyTint: '#556782', skyMix: 0.8,
    clouds: { count: 8, color: '#55657d', opacity: 0.26, speed: 0.44 },
    rain: { count: 220, speed: 15.5, len: 0.65, opacity: 0.44 },
  },
  lightning: {
    sunScale: 0.14, beamScale: 0.22, fillScale: 0.58, skyScale: 0.66, glassScale: 0.4, sunDisc: 0,
    skyTint: '#596880', skyMix: 0.78,
    clouds: { count: 8, color: '#526178', opacity: 0.26, speed: 0.36 },
    lightning: true,
  },
  'lightning-rainy': {
    sunScale: 0.1, beamScale: 0.18, fillScale: 0.52, skyScale: 0.62, glassScale: 0.36, sunDisc: 0,
    skyTint: '#4d5d76', skyMix: 0.82,
    clouds: { count: 8, color: '#4d5c73', opacity: 0.28, speed: 0.42 },
    rain: { count: 185, speed: 14.5, len: 0.6, opacity: 0.4 },
    lightning: true,
  },
  snowy: {
    sunScale: 0.28, beamScale: 0.38, fillScale: 0.82, skyScale: 0.9, glassScale: 0.62, sunDisc: 0,
    skyTint: '#c2d0e2', skyMix: 0.62,
    clouds: { count: 7, color: '#bccad9', opacity: 0.2, speed: 0.18 },
    snow: { count: 260, speed: 1.55, size: 0.13, opacity: 0.75 },
  },
  'snowy-rainy': {
    sunScale: 0.18, beamScale: 0.28, fillScale: 0.7, skyScale: 0.78, glassScale: 0.5, sunDisc: 0,
    skyTint: '#8da0b8', skyMix: 0.68,
    clouds: { count: 7, color: '#8496ad', opacity: 0.22, speed: 0.26 },
    rain: { count: 100, speed: 10.5, len: 0.45, opacity: 0.3 },
    snow: { count: 130, speed: 2.1, size: 0.11, opacity: 0.68 },
  },
  hail: {
    sunScale: 0.16, beamScale: 0.24, fillScale: 0.62, skyScale: 0.7, glassScale: 0.45, sunDisc: 0,
    skyTint: '#6e8099', skyMix: 0.72,
    clouds: { count: 7, color: '#65758d', opacity: 0.24, speed: 0.36 },
    hail: { count: 220, speed: 13.5, size: 0.085, opacity: 0.82 },
  },
  windy: {
    sunScale: 0.86, beamScale: 0.88, fillScale: 0.94, skyScale: 0.96, glassScale: 0.9, sunDisc: 0.85,
    skyTint: '#b3c6de', skyMix: 0.18,
    wind: { count: 16, speed: 8.2, len: 5.2, opacity: 0.18, motes: 22 },
  },
  'windy-variant': {
    sunScale: 0.52, beamScale: 0.58, fillScale: 0.82, skyScale: 0.88, glassScale: 0.72, sunDisc: 0.3,
    skyTint: '#94a6be', skyMix: 0.48,
    clouds: { count: 7, color: '#9eaec2', opacity: 0.2, speed: 0.52 },
    wind: { count: 20, speed: 9.5, len: 5.8, opacity: 0.22, motes: 26 },
  },
};

const NEUTRAL = PRESETS.sunny;

function makeSoftDotTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(32, 32, 2, 32, 32, 28);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.45, 'rgba(255,255,255,0.72)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// Organic wispy cloud texture with generous padding so edges fade cleanly to zero (never clipped).
function makeCloudTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const g = c.getContext('2d');
  let s = 1337;
  const rand = () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; };

  for (let i = 0; i < 22; i++) {
    const t = i / 21;
    const cx = 66 + t * 124 + (rand() - 0.5) * 26;
    const arch = Math.sin(t * Math.PI);
    const cy = 142 - arch * 28 + (rand() - 0.5) * 22;
    const r = 24 + arch * 26 + rand() * 18;
    const alpha = 0.12 + arch * 0.14 + rand() * 0.08;
    const grad = g.createRadialGradient(cx, cy, r * 0.05, cx, cy, r);
    grad.addColorStop(0, `rgba(255,255,255,${alpha.toFixed(3)})`);
    grad.addColorStop(0.5, `rgba(238,244,252,${(alpha * 0.45).toFixed(3)})`);
    grad.addColorStop(1, 'rgba(225,235,248,0)');
    g.fillStyle = grad;
    g.beginPath();
    g.arc(cx, cy, r, 0, Math.PI * 2);
    g.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// Strictly circular radial glow inside a square 256x256 canvas — zero hard edges.
function makeSheetGlowTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(128, 128, 2, 128, 128, 112);
  grad.addColorStop(0, 'rgba(245,250,255,0.85)');
  grad.addColorStop(0.22, 'rgba(185,218,255,0.45)');
  grad.addColorStop(0.55, 'rgba(130,175,245,0.12)');
  grad.addColorStop(0.88, 'rgba(110,150,230,0)');
  grad.addColorStop(1, 'rgba(110,150,230,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 256, 256);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// Midpoint-displacement 3D fractal polyline between two 3D points.
function fractalChain(a, b, depth, jitter) {
  let pts = [a.clone(), b.clone()];
  let spread = jitter;
  for (let d = 0; d < depth; d++) {
    const next = [pts[0]];
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i], p1 = pts[i + 1];
      const mid = new THREE.Vector3(
        (p0.x + p1.x) * 0.5 + (Math.random() - 0.5) * spread,
        (p0.y + p1.y) * 0.5 + (Math.random() - 0.5) * spread * 0.25,
        (p0.z + p1.z) * 0.5 + (Math.random() - 0.5) * spread,
      );
      next.push(mid, p1);
    }
    pts = next;
    spread *= 0.55;
  }
  return pts;
}

// Writes two crossed quads (12 vertices = 4 triangles) per segment into a pre-allocated position buffer.
// Segments are ordered top-to-bottom so geo.setDrawRange(0, n) animates a smooth downward strike.
function writeCrossRibbon(positions, segIdx, p0, p1, w0, w1) {
  const dx = p1.x - p0.x, dy = p1.y - p0.y, dz = p1.z - p0.z;
  const len = Math.hypot(dx, dy, dz) || 1;
  // Two orthogonal perpendiculars to the segment direction
  const tx = dx / len, ty = dy / len, tz = dz / len;
  // u = normalize(t x (0,0,1)) or (1,0,0) if nearly parallel
  let ux = -ty, uy = tx, uz = 0;
  let ul = Math.hypot(ux, uy, uz);
  if (ul < 0.01) { ux = 0; uy = -tz; uz = ty; ul = Math.hypot(ux, uy, uz) || 1; }
  ux /= ul; uy /= ul; uz /= ul;
  // v = t x u
  const vx = ty * uz - tz * uy;
  const vy = tz * ux - tx * uz;
  const vz = tx * uy - ty * ux;

  let off = segIdx * 12 * 3;
  const pushTri = (ax, ay, az, bx, by, bz, cx, cy, cz) => {
    positions[off++] = ax; positions[off++] = ay; positions[off++] = az;
    positions[off++] = bx; positions[off++] = by; positions[off++] = bz;
    positions[off++] = cx; positions[off++] = cy; positions[off++] = cz;
  };
  const pushQuad = (px, py, pz) => {
    const a0x = p0.x - px * w0, a0y = p0.y - py * w0, a0z = p0.z - pz * w0;
    const b0x = p0.x + px * w0, b0y = p0.y + py * w0, b0z = p0.z + pz * w0;
    const a1x = p1.x - px * w1, a1y = p1.y - py * w1, a1z = p1.z - pz * w1;
    const b1x = p1.x + px * w1, b1y = p1.y + py * w1, b1z = p1.z + pz * w1;
    pushTri(a0x, a0y, a0z, b0x, b0y, b0z, b1x, b1y, b1z);
    pushTri(a0x, a0y, a0z, b1x, b1y, b1z, a1x, a1y, a1z);
  };
  pushQuad(ux, uy, uz);
  pushQuad(vx, vy, vz);
}

const noopRaycast = () => {};

/**
 * Creates the 3D outdoor weather controller for a world.
 * Call `setWeather(data)` when HA weather changes, `setLevel(level)` on floor switches,
 * `update(dt, camera)` inside the render loop, and `dispose()` on teardown.
 */
export function createWeather(scene, config, { lowPower = false } = {}) {
  const group = new THREE.Group();
  group.name = 'weather';
  scene.add(group);

  const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const dotTex = makeSoftDotTexture();
  const cloudTex = makeCloudTexture();
  const sheetGlowTex = makeSheetGlowTexture();

  let level = config.levels[0];
  let houseKeepout = { x0: -2, x1: 2, z0: -2, z1: 2, cx: 0, cz: 0, halfR: 3 };
  let outerBounds = { minX: -5, maxX: 5, minZ: -5, maxZ: 5, cx: 0, cz: 0, span: 10, pad: 4 };
  let camDirX = 0.6;
  let camDirZ = 0.8;
  let stateData = null;
  let preset = null;
  let flashIntensity = 0;
  let nextLightning = 1.4;
  let flashPhase = 0;
  let flashTotal = 1.05;
  let strikeDur = 0.18;
  let activeCloudIdx = -1;

  // Active particle / mesh layers
  let rainLayer = null;
  let snowLayer = null;
  let hailLayer = null;
  let windLayer = null;
  let cloudLayer = null;
  let mistLayer = null;
  let starLayer = null;
  let stormLayer = null;
  let activeFog = null;

  function refreshFootprint(lvl) {
    level = lvl;
    const b = lvl.bounds || config.bounds;
    const span = Math.max(b.maxX - b.minX, b.maxZ - b.minZ, 6);
    const pad = Math.max(4.5, span * 0.42);
    const cx = (b.minX + b.maxX) / 2;
    const cz = (b.minZ + b.maxZ) / 2;
    outerBounds = {
      minX: b.minX - pad,
      maxX: b.maxX + pad,
      minZ: b.minZ - pad,
      maxZ: b.maxZ + pad,
      cx,
      cz,
      span,
      pad,
    };
    const indoor = config.roomParts.filter((r) => !r.outdoor && r.level === lvl.id);
    const x0 = indoor.length ? Math.min(...indoor.map((r) => r.x)) : b.minX;
    const x1 = indoor.length ? Math.max(...indoor.map((r) => r.x + r.w)) : b.maxX;
    const z0 = indoor.length ? Math.min(...indoor.map((r) => r.z)) : b.minZ;
    const z1 = indoor.length ? Math.max(...indoor.map((r) => r.z + r.d)) : b.maxZ;
    const MARGIN = 1.25;
    houseKeepout = {
      x0: x0 - MARGIN,
      x1: x1 + MARGIN,
      z0: z0 - MARGIN,
      z1: z1 + MARGIN,
      cx: (x0 + x1) / 2,
      cz: (z0 + z1) / 2,
      halfR: Math.hypot((x1 - x0) / 2, (z1 - z0) / 2) + MARGIN * 0.6,
    };
  }

  function updateCameraDir(camera) {
    if (!camera) return;
    const dx = camera.position.x - houseKeepout.cx;
    const dz = camera.position.z - houseKeepout.cz;
    const len = Math.hypot(dx, dz);
    if (len > 0.01) {
      camDirX = dx / len;
      camDirZ = dz / len;
    }
  }

  function isBlocked(x, z) {
    if (x >= houseKeepout.x0 && x <= houseKeepout.x1 && z >= houseKeepout.z0 && z <= houseKeepout.z1) {
      return true;
    }
    const rx = x - houseKeepout.cx;
    const rz = z - houseKeepout.cz;
    const alongCam = rx * camDirX + rz * camDirZ;
    if (alongCam > 0) {
      const perp = Math.abs(rx * -camDirZ + rz * camDirX);
      if (perp < houseKeepout.halfR * 0.92) return true;
    }
    return false;
  }

  function sampleOutdoorXZ() {
    const { minX, maxX, minZ, maxZ } = outerBounds;
    const w = maxX - minX;
    const d = maxZ - minZ;
    for (let tries = 0; tries < 28; tries++) {
      const x = minX + Math.random() * w;
      const z = minZ + Math.random() * d;
      if (!isBlocked(x, z)) return [x, z];
    }
    const backAngle = Math.atan2(-camDirZ, -camDirX) + (Math.random() - 0.5) * 2.2;
    const r = houseKeepout.halfR + 1.5 + Math.random() * Math.max(2, outerBounds.pad * 0.7);
    return [houseKeepout.cx + Math.cos(backAngle) * r, houseKeepout.cz + Math.sin(backAngle) * r];
  }

  function clearLayers() {
    const disposeObj = (o) => {
      if (!o) return;
      group.remove(o);
      o.traverse?.((c) => {
        if (c.geometry) c.geometry.dispose();
        if (c.material) {
          if (Array.isArray(c.material)) c.material.forEach((m) => m.dispose());
          else c.material.dispose();
        }
      });
    };
    disposeObj(rainLayer?.obj); rainLayer = null;
    disposeObj(snowLayer?.obj); snowLayer = null;
    disposeObj(hailLayer?.obj); hailLayer = null;
    disposeObj(windLayer?.obj); windLayer = null;
    disposeObj(cloudLayer?.obj); cloudLayer = null;
    disposeObj(mistLayer?.obj); mistLayer = null;
    disposeObj(starLayer?.obj); starLayer = null;
    disposeObj(stormLayer?.obj); stormLayer = null;
    if (activeFog) {
      if (scene.fog === activeFog) scene.fog = null;
      activeFog = null;
    }
    flashIntensity = 0;
    flashPhase = 0;
    activeCloudIdx = -1;
  }

  function windVector() {
    const speed = stateData?.windSpeed;
    const factor = Number.isFinite(speed) ? Math.min(2.2, Math.max(0.4, speed / 18)) : 1;
    const bearing = Number.isFinite(stateData?.windBearing)
      ? ((stateData.windBearing + (config.north || 0)) * Math.PI) / 180
      : Math.PI * 0.2;
    return { dx: Math.sin(bearing) * factor, dz: -Math.cos(bearing) * factor, factor };
  }

  function buildRain(cfg) {
    const count = Math.max(40, Math.round(cfg.count * (lowPower ? 0.5 : 1)));
    const positions = new Float32Array(count * 2 * 3);
    const colors = new Float32Array(count * 2 * 3);
    const speeds = new Float32Array(count);
    const yMin = level.elevation - 0.1;
    const yMax = level.elevation + level.wallHeight + 5.8;
    const wv = windVector();
    const slantX = wv.dx * 0.22;
    const slantZ = wv.dz * 0.22;

    for (let i = 0; i < count; i++) {
      const [x, z] = sampleOutdoorXZ();
      const y = yMin + Math.random() * (yMax - yMin);
      const len = cfg.len * (0.75 + Math.random() * 0.5);
      speeds[i] = cfg.speed * (0.85 + Math.random() * 0.3);
      const idx = i * 6;
      positions[idx] = x;
      positions[idx + 1] = y;
      positions[idx + 2] = z;
      positions[idx + 3] = x + slantX * len;
      positions[idx + 4] = y + len;
      positions[idx + 5] = z + slantZ * len;
      colors[idx] = 0.72; colors[idx + 1] = 0.84; colors[idx + 2] = 0.98;
      colors[idx + 3] = 0.42; colors[idx + 4] = 0.55; colors[idx + 5] = 0.72;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const mat = new THREE.LineBasicMaterial({
      vertexColors: true, transparent: true, opacity: cfg.opacity, depthWrite: false,
    });
    const obj = new THREE.LineSegments(geo, mat);
    obj.raycast = noopRaycast;
    obj.frustumCulled = false;
    group.add(obj);
    rainLayer = { obj, positions, speeds, count, len: cfg.len, yMin, yMax, slantX, slantZ };
  }

  function buildPoints(cfg, { sway = true, color = 0xeef5ff } = {}) {
    const count = Math.max(30, Math.round(cfg.count * (lowPower ? 0.5 : 1)));
    const positions = new Float32Array(count * 3);
    const speeds = new Float32Array(count);
    const phases = new Float32Array(count);
    const yMin = level.elevation - 0.05;
    const yMax = level.elevation + level.wallHeight + 5.5;

    for (let i = 0; i < count; i++) {
      const [x, z] = sampleOutdoorXZ();
      positions[i * 3] = x;
      positions[i * 3 + 1] = yMin + Math.random() * (yMax - yMin);
      positions[i * 3 + 2] = z;
      speeds[i] = cfg.speed * (0.75 + Math.random() * 0.5);
      phases[i] = Math.random() * Math.PI * 2;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({
      color, map: dotTex, size: cfg.size, sizeAttenuation: true,
      transparent: true, opacity: cfg.opacity, depthWrite: false,
    });
    const obj = new THREE.Points(geo, mat);
    obj.raycast = noopRaycast;
    obj.frustumCulled = false;
    group.add(obj);
    return { obj, positions, speeds, phases, count, yMin, yMax, sway };
  }

  function buildWind(cfg) {
    const SEGS = 12;
    const count = Math.max(10, Math.round(cfg.count * (lowPower ? 0.55 : 1)));
    const positions = new Float32Array(count * SEGS * 2 * 3);
    const colors = new Float32Array(count * SEGS * 2 * 3);
    const wv = windVector();
    const mag = Math.hypot(wv.dx, wv.dz) || 1;
    const dirX = wv.dx / mag;
    const dirZ = wv.dz / mag;
    const perpX = -dirZ;
    const perpZ = dirX;
    const yMin = level.elevation + 0.45;
    const yMax = level.elevation + level.wallHeight + 2.5;

    const resetRibbon = (r, stagger = false) => {
      const [x, z] = sampleOutdoorXZ();
      r.x = x;
      r.z = z;
      r.y = yMin + Math.random() * (yMax - yMin);
      r.len = cfg.len * (0.75 + Math.random() * 0.55);
      r.speed = cfg.speed * (0.8 + Math.random() * 0.45) * Math.max(0.75, wv.factor);
      // Gentle, steady aerodynamic arc (no wriggling)
      r.arcY = (0.06 + Math.random() * 0.14) * (Math.random() < 0.5 ? 1 : -1);
      r.arcS = (0.1 + Math.random() * 0.22) * (Math.random() < 0.5 ? 1 : -1);
      r.life = 1.2 + Math.random() * 1.1;
      r.age = stagger ? Math.random() * r.life : 0;
    };

    const ribbons = [];
    for (let i = 0; i < count; i++) {
      const r = {};
      resetRibbon(r, true);
      ribbons.push(r);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const mat = new THREE.LineBasicMaterial({
      vertexColors: true, transparent: true, opacity: cfg.opacity,
      depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const lines = new THREE.LineSegments(geo, mat);
    lines.raycast = noopRaycast;
    lines.frustumCulled = false;

    // Subtle wind-borne motes drifting through the outdoor perimeter
    const moteCount = Math.max(16, Math.round((cfg.motes || 36) * (lowPower ? 0.5 : 1)));
    const motePos = new Float32Array(moteCount * 3);
    const moteSpeeds = new Float32Array(moteCount);
    const motePhases = new Float32Array(moteCount);
    for (let i = 0; i < moteCount; i++) {
      const [x, z] = sampleOutdoorXZ();
      motePos[i * 3] = x;
      motePos[i * 3 + 1] = yMin + Math.random() * (yMax - yMin);
      motePos[i * 3 + 2] = z;
      moteSpeeds[i] = cfg.speed * (0.7 + Math.random() * 0.6) * Math.max(0.75, wv.factor);
      motePhases[i] = Math.random() * Math.PI * 2;
    }
    const moteGeo = new THREE.BufferGeometry();
    moteGeo.setAttribute('position', new THREE.BufferAttribute(motePos, 3));
    const moteMat = new THREE.PointsMaterial({
      color: 0xc8ddf5, map: dotTex, size: 0.06, sizeAttenuation: true,
      transparent: true, opacity: 0.18, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const motes = new THREE.Points(moteGeo, moteMat);
    motes.raycast = noopRaycast;
    motes.frustumCulled = false;

    const windGroup = new THREE.Group();
    windGroup.add(lines, motes);
    group.add(windGroup);
    windLayer = {
      obj: windGroup, lines, positions, colors, ribbons, SEGS, resetRibbon,
      motes, motePos, moteSpeeds, motePhases, moteCount,
      dirX, dirZ, perpX, perpZ, yMin, yMax,
    };
  }

  function buildClouds(cfg) {
    const count = Math.max(4, Math.round(cfg.count * (lowPower ? 0.6 : 1)));
    const cloudGroup = new THREE.Group();
    const items = [];
    const { minX, maxX, minZ, maxZ, cx, cz, span } = outerBounds;
    const ringMin = span * 0.52;
    const ringMax = span * 0.92;
    const yBase = level.elevation + level.wallHeight + 3.4;

    for (let i = 0; i < count; i++) {
      const baseColor = new THREE.Color(cfg.color);
      const baseOpacity = cfg.opacity * (0.7 + Math.random() * 0.45);
      const mat = new THREE.SpriteMaterial({
        map: cloudTex,
        color: baseColor.clone(),
        transparent: true,
        opacity: baseOpacity,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.raycast = noopRaycast;
      const angle = (i / count) * Math.PI * 2 + (Math.random() - 0.5) * 0.5;
      const radius = ringMin + Math.random() * (ringMax - ringMin);
      const x = cx + Math.cos(angle) * radius;
      const z = cz + Math.sin(angle) * radius;
      const y = yBase + Math.random() * 1.8;
      const scaleW = span * (0.36 + Math.random() * 0.22);
      sprite.position.set(x, y, z);
      sprite.scale.set(scaleW, scaleW * 0.72, 1);
      cloudGroup.add(sprite);
      items.push({
        sprite,
        baseColor,
        baseOpacity,
        speed: cfg.speed * (0.7 + Math.random() * 0.6),
        minX: minX - scaleW * 0.5,
        maxX: maxX + scaleW * 0.5,
        minZ,
        maxZ,
      });
    }
    group.add(cloudGroup);
    cloudLayer = { obj: cloudGroup, items };
  }

  function buildMist(cfg) {
    const count = Math.max(5, Math.round(cfg.count * (lowPower ? 0.6 : 1)));
    const mistGroup = new THREE.Group();
    const items = [];
    const { minX, maxX, minZ, maxZ, cx, cz, span } = outerBounds;
    const ringMin = span * 0.58;
    const ringMax = span * 0.94;
    const yBase = level.elevation + 0.9;

    for (let i = 0; i < count; i++) {
      const mat = new THREE.SpriteMaterial({
        map: cloudTex,
        color: cfg.color,
        transparent: true,
        opacity: cfg.opacity * (0.7 + Math.random() * 0.45),
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.raycast = noopRaycast;
      const angle = (i / count) * Math.PI * 2 + (Math.random() - 0.5) * 0.4;
      const radius = ringMin + Math.random() * (ringMax - ringMin);
      const scaleW = span * (0.38 + Math.random() * 0.18);
      sprite.position.set(cx + Math.cos(angle) * radius, yBase + Math.random() * 1.1, cz + Math.sin(angle) * radius);
      sprite.scale.set(scaleW, scaleW * 0.52, 1);
      mistGroup.add(sprite);
      items.push({
        sprite,
        angle,
        radius,
        speed: cfg.speed * (0.6 + Math.random() * 0.7) / Math.max(radius, 1),
        minX, maxX, minZ, maxZ,
      });
    }
    group.add(mistGroup);
    mistLayer = { obj: mistGroup, items };
  }

  // Real 3D fractal ribbon lightning (core + outer halo) + circular cloud-top & impact glows.
  // Strikes downward around the house perimeter (never inside rooms, no rectangular sprite edges).
  function buildStorm() {
    const MAX_SEGS = 64; // 32 trunk + up to 32 branch segments
    const corePos = new Float32Array(MAX_SEGS * 12 * 3);
    const haloPos = new Float32Array(MAX_SEGS * 12 * 3);

    const coreGeo = new THREE.BufferGeometry();
    coreGeo.setAttribute('position', new THREE.BufferAttribute(corePos, 3));
    coreGeo.setDrawRange(0, 0);

    const haloGeo = new THREE.BufferGeometry();
    haloGeo.setAttribute('position', new THREE.BufferAttribute(haloPos, 3));
    haloGeo.setDrawRange(0, 0);

    const coreMat = new THREE.MeshBasicMaterial({
      color: 0xffffff, transparent: true, opacity: 0, side: THREE.DoubleSide,
      depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
    });
    const haloMat = new THREE.MeshBasicMaterial({
      color: 0x7eb8ff, transparent: true, opacity: 0, side: THREE.DoubleSide,
      depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
    });

    const coreMesh = new THREE.Mesh(coreGeo, coreMat);
    const haloMesh = new THREE.Mesh(haloGeo, haloMat);
    coreMesh.raycast = noopRaycast;
    haloMesh.raycast = noopRaycast;
    coreMesh.frustumCulled = false;
    haloMesh.frustumCulled = false;

    const topGlowMat = new THREE.SpriteMaterial({
      map: sheetGlowTex, color: 0xcce4ff, transparent: true, opacity: 0,
      depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
    });
    const topGlow = new THREE.Sprite(topGlowMat);
    topGlow.raycast = noopRaycast;

    const hitGlowMat = new THREE.SpriteMaterial({
      map: sheetGlowTex, color: 0x9ecaff, transparent: true, opacity: 0,
      depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
    });
    const hitGlow = new THREE.Sprite(hitGlowMat);
    hitGlow.raycast = noopRaycast;

    const stormGroup = new THREE.Group();
    stormGroup.add(topGlow, hitGlow, haloMesh, coreMesh);
    group.add(stormGroup);
    stormLayer = {
      obj: stormGroup,
      coreGeo, corePos, coreMat,
      haloGeo, haloPos, haloMat,
      topGlow, topGlowMat,
      hitGlow, hitGlowMat,
      segCount: 0,
    };
  }

  function triggerStormStrike() {
    if (!stormLayer) return;
    const { coreGeo, corePos, haloGeo, haloPos, topGlow, hitGlow } = stormLayer;
    const { span } = outerBounds;

    // Pick a strike point around the house perimeter (left/right/back relative to camera, never indoors).
    const backAngle = Math.atan2(-camDirZ, -camDirX) + (Math.random() - 0.5) * 2.4;
    const r = houseKeepout.halfR + 1.4 + Math.random() * Math.max(2.0, span * 0.16);
    const bx = houseKeepout.cx + Math.cos(backAngle) * r;
    const bz = houseKeepout.cz + Math.sin(backAngle) * r;

    const yTop = level.elevation + level.wallHeight + 4.8 + Math.random() * 1.0;
    const yBot = level.elevation + 0.08;
    const topPt = new THREE.Vector3(bx + (Math.random() - 0.5) * 1.6, yTop, bz + (Math.random() - 0.5) * 1.6);
    const botPt = new THREE.Vector3(bx, yBot, bz);

    // 4 subdivisions -> 16 crisp trunk segments, plus 3 secondary branches
    const trunk = fractalChain(topPt, botPt, 4, 1.35);
    const segs = [];
    for (let i = 0; i < trunk.length - 1; i++) {
      const t0 = i / (trunk.length - 1);
      const t1 = (i + 1) / (trunk.length - 1);
      segs.push({
        p0: trunk[i], p1: trunk[i + 1],
        w0: 0.058 * (1 - t0 * 0.52),
        w1: 0.058 * (1 - t1 * 0.52),
        orderY: (trunk[i].y + trunk[i + 1].y) * 0.5,
      });
    }

    // Add 3 natural downward branches from upper/mid trunk
    const branchStarts = [3, 6, 9];
    for (const bi of branchStarts) {
      if (bi >= trunk.length - 2 || Math.random() > 0.85) continue;
      const start = trunk[bi];
      const ang = Math.random() * Math.PI * 2;
      const reach = 1.1 + Math.random() * 1.4;
      const drop = 1.3 + Math.random() * 1.6;
      const end = new THREE.Vector3(
        start.x + Math.cos(ang) * reach,
        Math.max(yBot + 0.3, start.y - drop),
        start.z + Math.sin(ang) * reach,
      );
      const chain = fractalChain(start, end, 2, 0.55);
      for (let j = 0; j < chain.length - 1; j++) {
        const u0 = j / (chain.length - 1);
        const u1 = (j + 1) / (chain.length - 1);
        segs.push({
          p0: chain[j], p1: chain[j + 1],
          w0: 0.032 * (1 - u0 * 0.78),
          w1: 0.032 * (1 - u1 * 0.78),
          orderY: (chain[j].y + chain[j + 1].y) * 0.5,
        });
      }
    }

    // Sort all segments top-to-bottom so setDrawRange smoothly animates the bolt striking downward
    segs.sort((a, b) => b.orderY - a.orderY);
    const count = Math.min(segs.length, 64);
    for (let i = 0; i < count; i++) {
      const s = segs[i];
      writeCrossRibbon(corePos, i, s.p0, s.p1, s.w0, s.w1);
      writeCrossRibbon(haloPos, i, s.p0, s.p1, s.w0 * 3.8, s.w1 * 3.8);
    }
    stormLayer.segCount = count;
    coreGeo.attributes.position.needsUpdate = true;
    haloGeo.attributes.position.needsUpdate = true;
    coreGeo.setDrawRange(0, 0);
    haloGeo.setDrawRange(0, 0);

    // Circular cloud flash at top origin + subtle impact glow at bottom
    const topScale = span * (0.42 + Math.random() * 0.14);
    topGlow.position.copy(topPt);
    topGlow.scale.set(topScale, topScale, 1);

    const hitScale = span * 0.24;
    hitGlow.position.set(bx, yBot + 0.35, bz);
    hitGlow.scale.set(hitScale, hitScale, 1);

    // Illuminate the nearest cloud from inside
    activeCloudIdx = -1;
    if (cloudLayer && cloudLayer.items.length) {
      let bestD = Infinity;
      for (let i = 0; i < cloudLayer.items.length; i++) {
        const p = cloudLayer.items[i].sprite.position;
        const d = Math.hypot(p.x - topPt.x, p.z - topPt.z);
        if (d < bestD) { bestD = d; activeCloudIdx = i; }
      }
    }
  }

  function buildStars() {
    const count = lowPower ? 40 : 80;
    const positions = new Float32Array(count * 3);
    const { cx, cz, span } = outerBounds;
    const yBase = level.elevation + level.wallHeight + 4.5;
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = span * (0.65 + Math.random() * 0.9);
      positions[i * 3] = cx + Math.cos(a) * r;
      positions[i * 3 + 1] = yBase + Math.random() * 6.5;
      positions[i * 3 + 2] = cz + Math.sin(a) * r;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({
      color: 0xdce8ff, map: dotTex, size: 0.16, sizeAttenuation: true,
      transparent: true, opacity: 0.55, depthWrite: false,
    });
    const obj = new THREE.Points(geo, mat);
    obj.raycast = noopRaycast;
    obj.frustumCulled = false;
    group.add(obj);
    starLayer = { obj };
  }

  function rebuild() {
    clearLayers();
    if (!preset) return;
    if (preset.fog) {
      activeFog = new THREE.FogExp2(preset.fog.color, preset.fog.density);
      scene.fog = activeFog;
    }
    if (preset.clouds) buildClouds(preset.clouds);
    if (preset.mist) buildMist(preset.mist);
    if (preset.rain) buildRain(preset.rain);
    if (preset.snow) snowLayer = buildPoints(preset.snow, { sway: true, color: 0xf2f7ff });
    if (preset.hail) hailLayer = buildPoints(preset.hail, { sway: false, color: 0xe6f0ff });
    if (preset.wind) buildWind(preset.wind);
    if (preset.stars) buildStars();
    if (preset.lightning) buildStorm();
    nextLightning = 1.0 + Math.random() * 1.4;
  }

  refreshFootprint(level);

  let elapsed = 0;
  const flashCloudColor = new THREE.Color('#dbeaff');

  return {
    setWeather(data) {
      stateData = data && typeof data.state === 'string' ? data : null;
      preset = stateData ? (PRESETS[stateData.state] || null) : null;
      rebuild();
    },

    setLevel(lvl) {
      if (!lvl) return;
      refreshFootprint(lvl);
      if (preset) rebuild();
    },

    lighting() {
      const p = preset || NEUTRAL;
      return { ...p, flash: flashIntensity };
    },

    update(dt, camera = null) {
      if (!preset) return false;
      updateCameraDir(camera);
      const animated = Boolean(rainLayer || snowLayer || hailLayer || windLayer || cloudLayer || mistLayer || preset.lightning);
      if (!animated) return false;
      if (reducedMotion()) {
        flashIntensity = 0;
        if (stormLayer) {
          stormLayer.coreMat.opacity = 0;
          stormLayer.haloMat.opacity = 0;
          stormLayer.topGlowMat.opacity = 0;
          stormLayer.hitGlowMat.opacity = 0;
        }
        return false;
      }

      elapsed += dt;

      if (rainLayer) {
        const { obj, positions, speeds, count, len, yMin, yMax, slantX, slantZ } = rainLayer;
        for (let i = 0; i < count; i++) {
          const idx = i * 6;
          const step = speeds[i] * dt;
          let x = positions[idx] - slantX * step;
          let y = positions[idx + 1] - step;
          let z = positions[idx + 2] - slantZ * step;
          if (y < yMin || isBlocked(x, z)) {
            [x, z] = sampleOutdoorXZ();
            y = yMax - Math.random() * 1.4;
          }
          positions[idx] = x;
          positions[idx + 1] = y;
          positions[idx + 2] = z;
          positions[idx + 3] = x + slantX * len;
          positions[idx + 4] = y + len;
          positions[idx + 5] = z + slantZ * len;
        }
        obj.geometry.attributes.position.needsUpdate = true;
      }

      for (const layer of [snowLayer, hailLayer]) {
        if (!layer) continue;
        const { obj, positions, speeds, phases, count, yMin, yMax, sway } = layer;
        for (let i = 0; i < count; i++) {
          const idx = i * 3;
          let x = positions[idx];
          let y = positions[idx + 1] - speeds[i] * dt;
          let z = positions[idx + 2];
          if (sway) {
            x += Math.sin(elapsed * 1.4 + phases[i]) * 0.28 * dt;
            z += Math.cos(elapsed * 1.1 + phases[i]) * 0.22 * dt;
          }
          if (y < yMin || isBlocked(x, z)) {
            [x, z] = sampleOutdoorXZ();
            y = yMax - Math.random() * 0.8;
          }
          positions[idx] = x;
          positions[idx + 1] = y;
          positions[idx + 2] = z;
        }
        obj.geometry.attributes.position.needsUpdate = true;
      }

      if (windLayer) {
        const {
          lines, positions, colors, ribbons, SEGS, resetRibbon,
          motes, motePos, moteSpeeds, motePhases, moteCount,
          dirX, dirZ, perpX, perpZ, yMin, yMax,
        } = windLayer;
        const { minX, maxX, minZ, maxZ } = outerBounds;
        const gust = 0.85 + 0.25 * Math.sin(elapsed * 0.9);

        for (let i = 0; i < ribbons.length; i++) {
          const r = ribbons[i];
          r.age += dt;
          const step = r.speed * gust * dt;
          r.x += dirX * step;
          r.z += dirZ * step;

          if (r.age >= r.life || r.x < minX || r.x > maxX || r.z < minZ || r.z > maxZ) {
            resetRibbon(r, false);
          }

          const lifeFade = Math.sin((r.age / r.life) * Math.PI);
          const baseOff = i * SEGS * 6;
          for (let s = 0; s < SEGS; s++) {
            const u0 = s / SEGS;
            const u1 = (s + 1) / SEGS;
            const sample = (u) => {
              const along = -u * r.len;
              const arch = Math.sin(u * Math.PI);
              const px = r.x + dirX * along + perpX * (arch * r.arcS);
              const py = r.y + arch * r.arcY;
              const pz = r.z + dirZ * along + perpZ * (arch * r.arcS);
              const fade = isBlocked(px, pz) ? 0 : arch * arch * lifeFade;
              return [px, py, pz, fade];
            };
            const [x0, y0, z0, f0] = sample(u0);
            const [x1, y1, z1, f1] = sample(u1);
            const idx = baseOff + s * 6;
            positions[idx] = x0; positions[idx + 1] = y0; positions[idx + 2] = z0;
            positions[idx + 3] = x1; positions[idx + 4] = y1; positions[idx + 5] = z1;
            // Subtle cool-white airflow tint; additive black (0,0,0) = completely invisible at ends & blocked zones
            colors[idx] = 0.65 * f0; colors[idx + 1] = 0.78 * f0; colors[idx + 2] = 0.92 * f0;
            colors[idx + 3] = 0.65 * f1; colors[idx + 4] = 0.78 * f1; colors[idx + 5] = 0.92 * f1;
          }
        }
        lines.geometry.attributes.position.needsUpdate = true;
        lines.geometry.attributes.color.needsUpdate = true;

        for (let i = 0; i < moteCount; i++) {
          const idx = i * 3;
          const step = moteSpeeds[i] * gust * dt;
          let x = motePos[idx] + dirX * step;
          let y = motePos[idx + 1] + Math.sin(elapsed * 0.9 + motePhases[i]) * 0.08 * dt;
          let z = motePos[idx + 2] + dirZ * step;
          if (x < minX || x > maxX || z < minZ || z > maxZ || isBlocked(x, z)) {
            [x, z] = sampleOutdoorXZ();
            y = yMin + Math.random() * (yMax - yMin);
          }
          motePos[idx] = x;
          motePos[idx + 1] = y;
          motePos[idx + 2] = z;
        }
        motes.geometry.attributes.position.needsUpdate = true;
      }

      if (cloudLayer) {
        for (const c of cloudLayer.items) {
          c.sprite.position.x += c.speed * dt;
          if (c.sprite.position.x > c.maxX) {
            c.sprite.position.x = c.minX;
            c.sprite.position.z = c.minZ + Math.random() * (c.maxZ - c.minZ);
          }
        }
      }

      if (mistLayer) {
        const { cx, cz } = outerBounds;
        for (const m of mistLayer.items) {
          m.angle += m.speed * dt;
          m.sprite.position.x = cx + Math.cos(m.angle) * m.radius;
          m.sprite.position.z = cz + Math.sin(m.angle) * m.radius;
        }
      }

      if (preset.lightning) {
        nextLightning -= dt;
        if (nextLightning <= 0) {
          flashTotal = 1.05 + Math.random() * 0.4;
          strikeDur = 0.18;
          flashPhase = flashTotal;
          triggerStormStrike();
          nextLightning = 3.2 + Math.random() * 4.2;
        }
        if (flashPhase > 0) {
          flashPhase = Math.max(0, flashPhase - dt);
          const age = flashTotal - flashPhase;
          const t = age / flashTotal; // 0 -> 1

          // Downward strike progression during the first `strikeDur` seconds
          const strikeProg = Math.min(1, age / strikeDur);
          const drawnVerts = Math.max(12, Math.ceil(strikeProg * stormLayer.segCount) * 12);
          stormLayer.coreGeo.setDrawRange(0, drawnVerts);
          stormLayer.haloGeo.setDrawRange(0, drawnVerts);

          // Envelope: crisp downward strike -> impact flash -> brief dip -> second pulse -> soft fade
          let env = 0;
          if (t < 0.16) env = 0.45 + (t / 0.16) * 0.55;
          else if (t < 0.34) env = 1 - ((t - 0.16) / 0.18) * 0.55;
          else if (t < 0.5) env = 0.45 + ((t - 0.34) / 0.16) * 0.45;
          else env = 0.9 * Math.pow(1 - (t - 0.5) / 0.5, 2.0);

          flashIntensity = env * 0.48;
          stormLayer.coreMat.opacity = Math.min(1, env * 1.1);
          stormLayer.haloMat.opacity = Math.min(0.45, env * 0.42);
          stormLayer.topGlowMat.opacity = Math.min(0.7, env * 0.65);
          stormLayer.hitGlowMat.opacity = strikeProg >= 0.85 ? Math.min(0.65, env * 0.6) : 0;

          if (cloudLayer && activeCloudIdx >= 0) {
            const c = cloudLayer.items[activeCloudIdx];
            c.sprite.material.color.copy(c.baseColor).lerp(flashCloudColor, env * 0.85);
            c.sprite.material.opacity = Math.min(0.6, c.baseOpacity + env * 0.28);
          }
        } else {
          flashIntensity = 0;
          if (stormLayer) {
            stormLayer.coreMat.opacity = 0;
            stormLayer.haloMat.opacity = 0;
            stormLayer.topGlowMat.opacity = 0;
            stormLayer.hitGlowMat.opacity = 0;
            stormLayer.coreGeo.setDrawRange(0, 0);
            stormLayer.haloGeo.setDrawRange(0, 0);
          }
          if (cloudLayer && activeCloudIdx >= 0) {
            const c = cloudLayer.items[activeCloudIdx];
            c.sprite.material.color.copy(c.baseColor);
            c.sprite.material.opacity = c.baseOpacity;
            activeCloudIdx = -1;
          }
        }
      } else {
        flashIntensity = 0;
      }

      return true;
    },

    dispose() {
      clearLayers();
      dotTex.dispose();
      cloudTex.dispose();
      sheetGlowTex.dispose();
      scene.remove(group);
    },
  };
}
