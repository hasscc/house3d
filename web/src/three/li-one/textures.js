import * as THREE from 'three';

// Neutral display plate; do not carry a real plate number over from the reference.
export function createLicensePlateTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 160;
  const ctx = canvas.getContext('2d');

  // Outer rounded white border
  ctx.fillStyle = '#d8e3da';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // NEV white-to-green vertical gradient
  const grad = ctx.createLinearGradient(0, 8, 0, canvas.height - 8);
  grad.addColorStop(0.0, '#f4fbf5');
  grad.addColorStop(0.28, '#c8f0cc');
  grad.addColorStop(0.62, '#62d96e');
  grad.addColorStop(1.0, '#3ac954');

  ctx.fillStyle = grad;
  roundRect(ctx, 6, 6, canvas.width - 12, canvas.height - 12, 12);
  ctx.fill();

  // Inner subtle black frame
  ctx.strokeStyle = 'rgba(20, 32, 24, 0.72)';
  ctx.lineWidth = 4;
  roundRect(ctx, 13, 13, canvas.width - 26, canvas.height - 26, 8);
  ctx.stroke();

  // Mounting bolts
  ctx.fillStyle = 'rgba(25, 35, 28, 0.45)';
  [120, 392].forEach((bx) => {
    ctx.beginPath();
    ctx.arc(bx, 28, 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(bx, canvas.height - 28, 4.5, 0, Math.PI * 2);
    ctx.fill();
  });

  // Plate text
  ctx.fillStyle = '#111514';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  ctx.font = '700 82px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('LI ONE', 256, 85);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/**
 * Hexagonal black honeycomb front grille texture + bump map
 */
export function createHoneycombGrilleTextures() {
  const size = 512;
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = size;
  colorCanvas.height = size;
  const cCtx = colorCanvas.getContext('2d');

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = size;
  bumpCanvas.height = size;
  const bCtx = bumpCanvas.getContext('2d');

  // Deep dark recessed background
  cCtx.fillStyle = '#060709';
  cCtx.fillRect(0, 0, size, size);

  bCtx.fillStyle = '#0a0a0a';
  bCtx.fillRect(0, 0, size, size);

  const hexR = 16.5;
  const dx = hexR * 1.732;
  const dy = hexR * 1.5;

  for (let row = -1; row < size / dy + 2; row++) {
    for (let col = -1; col < size / dx + 2; col++) {
      const cx = col * dx + (row % 2 === 0 ? 0 : dx * 0.5);
      const cy = row * dy;

      drawHex(cCtx, cx, cy, hexR * 0.92);
      cCtx.strokeStyle = '#333842';
      cCtx.lineWidth = 4.6;
      cCtx.stroke();

      // Inner dark shadow lip
      drawHex(cCtx, cx, cy, hexR * 0.80);
      cCtx.strokeStyle = '#0f1116';
      cCtx.lineWidth = 2.2;
      cCtx.stroke();

      drawHex(bCtx, cx, cy, hexR * 0.92);
      bCtx.strokeStyle = '#ffffff';
      bCtx.lineWidth = 5.0;
      bCtx.stroke();
    }
  }

  const map = new THREE.CanvasTexture(colorCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(2.8, 1.35);
  map.anisotropy = 8;

  const bumpMap = new THREE.CanvasTexture(bumpCanvas);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(2.8, 1.35);
  bumpMap.anisotropy = 8;

  return { map, bumpMap };
}

/**
 * Li Auto ONE 4-screen cockpit dashboard texture
 */
export function createDashboardScreenTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 220;
  const ctx = canvas.getContext('2d');

  // Glass bezel dark background
  ctx.fillStyle = '#090c12';
  ctx.fillRect(0, 0, 1024, 220);

  // Subtle ambient screen glow gradient
  const drawPanel = (x, y, w, h, accent) => {
    const g = ctx.createLinearGradient(x, y, x, y + h);
    g.addColorStop(0, '#141e2e');
    g.addColorStop(1, '#0c121c');
    ctx.fillStyle = g;
    roundRect(ctx, x, y, w, h, 8);
    ctx.fill();
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.5;
    roundRect(ctx, x, y, w, h, 8);
    ctx.stroke();
  };

  // Left: Instrument cluster (driver side is +X -> on texture, check UV orientation)
  drawPanel(18, 22, 290, 176, 'rgba(90, 170, 255, 0.35)');
  ctx.fillStyle = '#8ecbff';
  ctx.font = '600 44px sans-serif';
  ctx.fillText('0', 148, 118);
  ctx.fillStyle = '#4ade80';
  ctx.font = '500 18px sans-serif';
  ctx.fillText('86%  CHARGING', 40, 168);
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(82, 102, 34, Math.PI * 0.75, Math.PI * 2.1);
  ctx.stroke();

  // Center: Wide infotainment / map screen
  drawPanel(328, 22, 370, 176, 'rgba(110, 185, 255, 0.38)');
  // Stylized nav map roads
  ctx.strokeStyle = 'rgba(72, 180, 255, 0.45)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(350, 170);
  ctx.quadraticCurveTo(470, 115, 670, 58);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.lineWidth = 1.5;
  for (let i = 0; i < 5; i++) {
    ctx.beginPath();
    ctx.moveTo(345 + i * 74, 34);
    ctx.lineTo(395 + i * 60, 188);
    ctx.stroke();
  }
  ctx.fillStyle = '#e2e8f0';
  ctx.font = '500 20px sans-serif';
  ctx.fillText('22°C   Li OS', 352, 56);

  // Right: Passenger entertainment screen (clearly visible from right-side window in Image 2!)
  drawPanel(718, 22, 288, 176, 'rgba(100, 175, 255, 0.32)');
  ctx.fillStyle = 'rgba(130, 195, 255, 0.22)';
  roundRect(ctx, 738, 44, 112, 68, 6);
  ctx.fill();
  roundRect(ctx, 864, 44, 122, 68, 6);
  ctx.fill();
  roundRect(ctx, 738, 124, 248, 52, 6);
  ctx.fill();
  ctx.fillStyle = '#cbd5e1';
  ctx.font = '500 18px sans-serif';
  ctx.fillText('MEDIA  ·  MUSIC', 754, 156);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Tire tread bump texture
 */
export function createTireTreadTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#707070';
  ctx.fillRect(0, 0, 256, 256);

  // Circumferential grooves
  ctx.fillStyle = '#1a1a1a';
  [52, 102, 154, 204].forEach((x) => {
    ctx.fillRect(x - 6, 0, 12, 256);
  });

  // Diagonal tread blocks
  ctx.strokeStyle = '#252525';
  ctx.lineWidth = 4;
  for (let y = -32; y < 288; y += 22) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(128, y + 14);
    ctx.lineTo(256, y);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1, 14);
  return tex;
}

/**
 * Soft radial light flare/halo texture for bright LED headlights & taillights
 */
export function createLightGlowTexture(innerRgba = 'rgba(255,255,255,1)', midRgba = 'rgba(210,235,255,0.55)') {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const c = size / 2;

  const grad = ctx.createRadialGradient(c, c, 2, c, c, c);
  grad.addColorStop(0.0, innerRgba);
  grad.addColorStop(0.22, midRgba);
  grad.addColorStop(0.55, midRgba.replace(/[\d.]+\)$/, '0.16)'));
  grad.addColorStop(1.0, 'rgba(0, 0, 0, 0)');

  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Subtle horizontal anamorphic headlight streak
  ctx.save();
  ctx.translate(c, c);
  ctx.scale(1.0, 0.16);
  const streak = ctx.createRadialGradient(0, 0, 2, 0, 0, c * 0.95);
  streak.addColorStop(0.0, innerRgba);
  streak.addColorStop(0.4, midRgba);
  streak.addColorStop(1.0, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = streak;
  ctx.beginPath();
  ctx.arc(0, 0, c * 0.95, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawHex(ctx, cx, cy, r) {
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 3) * i + Math.PI / 6;
    const x = cx + r * Math.cos(a);
    const y = cy + r * Math.sin(a);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}
