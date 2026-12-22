// Wall-mounted AC unit with an animated airflow made of additive streaks.
import * as THREE from 'three';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { box, mat, at, cyl, shadows } from './kit.js';
import { CABINET_AC_RADIUS } from '../config.js';

export const MODE_COLORS = {
  cool: '#5db2ff',
  heat: '#ff8c3a',
  dry: '#62e0cf',
  fan: '#cfdcff',
  auto: '#9bd28a',
};

const FAN_SPEED = new Map([
  ['auto', 0.42], ['low', 0.26], ['quiet', 0.26], ['circulate', 0.26],
  ['medium', 0.42], ['mid', 0.42], ['middle', 0.42], ['high', 0.62], ['on', 0.62],
  ['turbo', 0.9], ['top', 0.9], ['highest', 0.9], ['strong', 0.9],
]);
const SWING_ANGLE = { l1: 12, l2: 24, l3: 38, l4: 52, l5: 66, off: 38 };
const CABINET_SWING = { l1: -26, l2: -13, l3: 0, l4: 13, l5: 26, off: 0 };
const WALL_ROT = { north: 0, south: Math.PI, west: Math.PI / 2, east: -Math.PI / 2 };

const STREAKS = 72;
const REACH = 2.5;
const CABINET_REACH = 2.1;
const FLOOR_CLEARANCE = 0.02; // streaks skim just above the floor, never under it

export class ACUnit {
  constructor(cfg) {
    this.cfg = cfg;
    this.id = cfg.id;

    this.group = new THREE.Group();
    this.group.position.set(cfg.pos[0], cfg.y, cfg.pos[1]);
    this.group.rotation.y = WALL_ROT[cfg.wall];

    const body = new THREE.Group();
    body.position.z = 0.1 + 0.105; // sit on the inner face of the wall
    const shell = mat('#f3f4f6', { rough: 0.35 });
    this.led = new THREE.MeshStandardMaterial({ color: '#30343c', emissive: '#000000', roughness: 0.4 });
    this.flap = box(0.8, 0.012, 0.075, mat('#e3e5e9', { rough: 0.35 }), { r: 0.004 });
    this.flapPivot = new THREE.Group();
    this.flapPivot.position.set(0, -0.145, 0.03);
    this.flap.position.set(0, -0.006, 0.0375);
    this.flapPivot.add(this.flap);
    body.add(
      at(box(0.94, 0.29, 0.21, shell, { r: 0.05 }), 0, -0.145, 0),
      at(box(0.82, 0.03, 0.09, mat('#17191d', { rough: 0.6 }), { r: 0.006 }), 0, -0.16, 0.055),
      at(box(0.9, 0.004, 0.006, mat('#c9ccd2'), { r: 0 }), 0, 0.02, 0.105),
      at(box(0.085, 0.022, 0.006, this.led, { r: 0.003 }), 0.34, -0.06, 0.105),
      this.flapPivot,
    );
    body.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    this.group.add(body);
    this.body = body;
    // house3d: tags for the render batcher: hover scales the body, the flap swings, the LED follows the mode
    body.userData.anim = true;
    this.flapPivot.userData.anim = true;
    this.led.userData.live = true;

    // Soft coloured wash so the mode reads on the wall and floor.
    this.wash = new THREE.PointLight(0xffffff, 0, 3.4, 2);
    this.wash.position.set(0, -0.5, 0.75);
    this.group.add(this.wash);

    // Fat lines (screen-space width) so the streaks stay readable over lit walls.
    const geo = new LineSegmentsGeometry();
    geo.setPositions(new Float32Array(STREAKS * 6));
    geo.setColors(new Float32Array(STREAKS * 6));
    this.flowPos = geo.attributes.instanceStart.data;
    this.flowCol = geo.attributes.instanceColorStart.data;
    this.flowPos.setUsage(THREE.DynamicDrawUsage);
    this.flowCol.setUsage(THREE.DynamicDrawUsage);
    this.flow = new LineSegments2(geo, new LineMaterial({
      linewidth: 2.4, vertexColors: true, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, toneMapped: false,
    }));
    this.flow.frustumCulled = false;
    this.flow.position.z = 0.1 + 0.15;
    this.flow.position.y = -0.17;
    // The floor in the flow's own frame: a unit mounted low (a heater at knee height) would
    // otherwise blow its air straight through it.
    this.floorY = FLOOR_CLEARANCE - (cfg.y + this.flow.position.y);
    this.flow.visible = false;
    this.flow.userData.anim = true; // house3d: shown while running, its geometry rewritten every frame
    this.group.add(this.flow);

    this.seeds = Array.from({ length: STREAKS }, (_, i) => ({
      phase: (i * 0.618034) % 1,
      u: ((i * 0.381966) % 1) * 2 - 1,
      speed: 0.8 + ((i * 0.7548) % 1) * 0.5,
      wobble: (i * 2.399) % (Math.PI * 2),
    }));

    this.hit = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.6, 0.6), new THREE.MeshBasicMaterial());
    this.hit.position.set(0, -0.15, 0.25);
    this.hit.visible = false;
    this.hit.userData = { kind: 'ac', id: cfg.id };
    this.group.add(this.hit);

    this.power = 0;
    this.goal = 0;
    this.color = new THREE.Color(MODE_COLORS.cool);
    this.goalColor = this.color.clone();
    this.speed = FAN_SPEED.get('auto');
    this.swing = 'swing';
    this.angle = 38;
    this.clock = 0;
    this.hover = 0;
    this.hoverGoal = 0;
  }

  anchor(out) {
    return out.set(0, 0.12, 0.2).applyMatrix4(this.group.matrixWorld);
  }

  apply(state, { instant = false } = {}) {
    this.goal = state.on && !state.idle ? 1 : 0;
    this.goalColor.set(MODE_COLORS[state.mode] || MODE_COLORS.cool);
    this.speed = FAN_SPEED.get(state.fan?.toLowerCase()) ?? FAN_SPEED.get('auto');
    if (state.sleep) this.speed *= 0.6;
    this.swing = state.swing;
    if (instant) { this.power = this.goal; this.color.copy(this.goalColor); }
  }

  update(dt) {
    this.power += (this.goal - this.power) * (1 - Math.exp(-dt * 3.5));
    if (Math.abs(this.goal - this.power) < 0.002) this.power = this.goal;
    this.color.lerp(this.goalColor, 1 - Math.exp(-dt * 5));
    this.hover += (this.hoverGoal - this.hover) * (1 - Math.exp(-dt * 14));
    this.clock += dt;

    const target = ['swing', 'on', 'vertical', 'both'].includes(this.swing)
      ? 38 + Math.sin(this.clock * 0.9) * 26
      : SWING_ANGLE[this.swing] ?? 38;
    this.angle += (target - this.angle) * (1 - Math.exp(-dt * 4));

    this.flapPivot.rotation.x = THREE.MathUtils.degToRad(this.angle * 0.9 + 10) * this.power;
    this.led.emissive.copy(this.color);
    this.led.emissiveIntensity = this.power * 3;
    this.wash.color.copy(this.color);
    this.wash.intensity = this.power * 1.4;
    this.body.scale.setScalar(1 + this.hover * 0.06);

    const running = this.power > 0.004;
    this.flow.visible = running;
    if (running) this.writeFlow();
    return running || Math.abs(this.hoverGoal - this.hover) > 0.004 || this.goal !== this.power;
  }

  writeFlow() {
    const pos = this.flowPos;
    const col = this.flowCol;
    const a = THREE.MathUtils.degToRad(this.angle);
    const sin = Math.sin(a);
    const cos = Math.cos(a);
    const { r, g, b } = this.color;

    const sample = (seed, t, out, o) => {
      const d = REACH * t;
      const spread = 0.36 + 0.5 * t;
      const sway = Math.sin(this.clock * 1.6 + seed.wobble + t * 5) * 0.035 * t;
      const y = -sin * d - 0.35 * t * t;
      // Air that reaches the floor spreads out along it instead of going on down.
      const under = Math.max(0, this.floorY - y);
      out[o] = seed.u * (spread + under * 0.5) + sway;
      out[o + 1] = y + under;
      out[o + 2] = cos * d + under * 0.6;
    };

    for (let i = 0; i < STREAKS; i++) {
      const seed = this.seeds[i];
      const t = (seed.phase + this.clock * this.speed * seed.speed) % 1;
      const tail = Math.max(0, t - 0.085);
      sample(seed, t, pos.array, i * 6);
      sample(seed, tail, pos.array, i * 6 + 3);
      const fade = Math.pow(Math.sin(Math.PI * t), 0.7) * this.power * 1.25;
      col.array[i * 6] = r * fade; col.array[i * 6 + 1] = g * fade; col.array[i * 6 + 2] = b * fade;
      col.array[i * 6 + 3] = r * fade * 0.1; col.array[i * 6 + 4] = g * fade * 0.1; col.array[i * 6 + 5] = b * fade * 0.1;
    }
    pos.needsUpdate = true;
    col.needsUpdate = true;
  }
}

// house3d: a wall thermostat (a small screen, e.g. a Sensi) instead of a wall-mounted AC.
// Same interface as ACUnit; the screen shows the target, the mode colour and the room temperature.
export class ThermostatUnit {
  constructor(cfg) {
    this.cfg = cfg;
    this.id = cfg.id;
    this.group = new THREE.Group();
    this.group.position.set(cfg.pos[0], cfg.y, cfg.pos[1]);
    this.group.rotation.y = WALL_ROT[cfg.wall];

    this.canvas = document.createElement('canvas');
    this.canvas.width = 128; this.canvas.height = 160;
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    const body = new THREE.Group();
    body.position.z = 0.11; // on the wall's face
    this.led = new THREE.MeshStandardMaterial({ color: '#30343c', emissive: '#000000', roughness: 0.4 });
    body.add(
      // box() stands on its y; the screen plane is centred on its y: the shell spans -0.07..0.07
      at(box(0.11, 0.14, 0.022, mat('#f1f2f4', { rough: 0.4 }), { r: 0.012 }), 0, -0.07, 0),
      at(new THREE.Mesh(new THREE.PlaneGeometry(0.084, 0.105), new THREE.MeshBasicMaterial({ map: this.tex, toneMapped: false })), 0, 0.008, 0.0125),
      at(box(0.06, 0.004, 0.004, this.led, { r: 0.001 }), 0, -0.06, 0.012),
    );
    this.group.add(body);
    this.body = body;
    // house3d: tags for the render batcher: hover scales the body; the LED and the screen (a canvas
    // texture redrawn on every change) are live materials
    body.userData.anim = true;
    this.led.userData.live = true;
    body.traverse((o) => { if (o.material?.map === this.tex) o.material.userData.live = true; });
    this.wash = new THREE.PointLight(0xffffff, 0, 1.2, 2);
    this.wash.position.set(0, 0, 0.3);
    this.group.add(this.wash);

    this.hit = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.45, 0.4), new THREE.MeshBasicMaterial());
    this.hit.position.set(0, 0, 0.2);
    this.hit.visible = false;
    this.hit.userData = { kind: 'ac', id: cfg.id };
    this.group.add(this.hit);

    this.power = 0; this.goal = 0;
    this.color = new THREE.Color(MODE_COLORS.heat);
    this.hover = 0; this.hoverGoal = 0;
    this.shown = null;
    this.draw({ on: false, target: 22, mode: 'heat' });
  }

  anchor(out) { return out.set(0, 0.1, 0.15).applyMatrix4(this.group.matrixWorld); }

  draw(s) {
    const key = `${s.on}|${s.idle}|${s.mode}|${Math.round(s.target ?? 0)}|${s.roomTemp == null ? '' : Math.round(s.roomTemp)}`;
    if (key === this.shown) return;
    this.shown = key;
    const g = this.canvas.getContext('2d');
    const col = `#${new THREE.Color(MODE_COLORS[s.mode] || MODE_COLORS.heat).getHexString()}`;
    g.fillStyle = '#0d1016'; g.fillRect(0, 0, 128, 160);
    g.textAlign = 'center';
    g.fillStyle = s.on ? '#ffffff' : '#8c93a1';
    g.font = 'bold 64px system-ui, sans-serif';
    g.fillText(s.on ? `${Math.round(s.target)}°` : 'OFF', 64, 86);
    g.font = '22px system-ui, sans-serif';
    g.fillStyle = s.on ? col : '#5d6472';
    g.fillText(s.on ? (s.idle ? `${s.mode} · idle` : s.mode) : '', 64, 118);
    if (s.roomTemp != null) { g.fillStyle = '#8c93a1'; g.fillText(`room ${Math.round(s.roomTemp)}°`, 64, 146); }
    this.tex.needsUpdate = true;
  }

  apply(state, { instant = false } = {}) {
    this.goal = state.on && !state.idle ? 1 : 0;
    this.color.set(MODE_COLORS[state.mode] || MODE_COLORS.heat);
    this.draw(state);
    if (instant) this.power = this.goal;
  }

  update(dt) {
    this.power += (this.goal - this.power) * (1 - Math.exp(-dt * 3.5));
    if (Math.abs(this.goal - this.power) < 0.002) this.power = this.goal;
    this.hover += (this.hoverGoal - this.hover) * (1 - Math.exp(-dt * 14));
    this.led.emissive.copy(this.color);
    this.led.emissiveIntensity = this.power * 3;
    this.wash.color.copy(this.color);
    this.wash.intensity = this.power * 0.25;
    this.body.scale.setScalar(1.6 * (1 + this.hover * 0.25)); // drawn larger than life so it reads in the overview
    return Math.abs(this.hoverGoal - this.hover) > 0.004 || this.goal !== this.power;
  }
}

// Floor-standing AC: a curved white shutter rotates behind the shell to expose the vent.
class CabinetUnit {
  constructor(cfg) {
    this.cfg = cfg;
    this.group = new THREE.Group();
    this.group.position.set(cfg.pos[0], 0, cfg.pos[1]);
    this.group.rotation.y = THREE.MathUtils.degToRad(cfg.rot);
    this.motion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');

    const r = CABINET_AC_RADIUS;
    const halfVent = 0.58;
    const shell = mat('#eef0f3', { rough: 0.48 });
    const dark = mat('#232830', { rough: 0.7 });
    const arc = (profile, start, angle, material, segments) => new THREE.Mesh(
      new THREE.LatheGeometry(profile.map(([x, y]) => new THREE.Vector2(x, y)), segments, start, angle), material,
    );
    const body = new THREE.Group();
    body.add(
      cyl(r, r - 0.012, 0.045, dark),
      arc([[r - 0.01, 0.045], [r, 0.07], [r, 1.72], [r - 0.012, 1.744]], halfVent, Math.PI * 2 - halfVent * 2, shell, 32),
      arc([[r - 0.01, 0.045], [r, 0.07], [r, 0.69]], -halfVent, halfVent * 2, shell, 10),
      arc([[r, 1.47], [r, 1.72], [r - 0.012, 1.744]], -halfVent, halfVent * 2, shell, 10),
      at(cyl(r - 0.019, r - 0.012, 0.006, shell), 0, 1.744),
      arc([[r - 0.022, 0.69], [r - 0.022, 1.47]], -halfVent, halfVent * 2, dark, 10),
    );
    const grille = mat('#373e47', { rough: 0.65 });
    for (const x of [-0.055, 0, 0.055]) body.add(at(box(0.008, 0.75, 0.005, grille, { r: 0 }), x, 0.705, Math.sqrt((r - 0.022) ** 2 - x ** 2)));
    this.shutter = arc([[r - 0.005, 0.69], [r - 0.005, 1.47]], -halfVent, halfVent * 2, shell, 12);
    this.shutter.userData.anim = true;
    body.add(this.shutter, at(box(0.105, 0.055, 0.015, dark, { r: 0.005 }), 0, 1.53, r - 0.005));
    shadows(body);

    const canvas = document.createElement('canvas');
    canvas.width = 128; canvas.height = 64;
    this.screen = canvas.getContext('2d');
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    this.display = at(new THREE.Mesh(new THREE.PlaneGeometry(0.09, 0.045), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false })), 0, 1.557, r + 0.003);
    this.display.userData.anim = true;
    this.display.material.userData.live = true;
    this.display.visible = false;
    body.add(this.display);
    body.userData.anim = true;
    this.body = body;
    this.hit = at(new THREE.Mesh(new THREE.CylinderGeometry(r + 0.045, r + 0.045, 1.75, 16), new THREE.MeshBasicMaterial()), 0, 0.875);
    this.hit.visible = false;
    this.hit.userData = { kind: 'ac', id: cfg.id };
    this.group.add(body, this.hit);
    // Fat lines (screen-space width) so the airflow reads over the gray clay theme too.
    const geo = new LineSegmentsGeometry();
    geo.setPositions(new Float32Array(STREAKS * 6));
    geo.setColors(new Float32Array(STREAKS * 6));
    this.flowPos = geo.attributes.instanceStart.data;
    this.flowCol = geo.attributes.instanceColorStart.data;
    this.flowPos.setUsage(THREE.DynamicDrawUsage);
    this.flowCol.setUsage(THREE.DynamicDrawUsage);
    this.flow = new LineSegments2(geo, new LineMaterial({
      linewidth: 2.4, vertexColors: true, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, toneMapped: false,
    }));
    this.flow.frustumCulled = false;
    this.flow.visible = false;
    this.flow.userData.anim = true; // shown while blowing, its geometry rewritten every frame
    this.group.add(this.flow);
    this.seeds = Array.from({ length: STREAKS }, (_, i) => ({
      phase: (i * 0.618034) % 1,
      u: ((i * 0.381966) % 1) * 2 - 1,
      v: (i * 0.7548) % 1,
      speed: 0.8 + ((i * 0.236068) % 1) * 0.5,
      wobble: (i * 2.399) % (Math.PI * 2),
    }));
    this.open = 0;
    this.goal = 0;
    this.power = 0;
    this.color = new THREE.Color(MODE_COLORS.cool);
    this.goalColor = this.color.clone();
    this.speed = FAN_SPEED.get('auto');
    this.swing = 'swing';
    this.angle = 0;
    this.clock = 0;
    this.hover = 0;
    this.hoverGoal = 0;
    this.shown = null;
  }

  anchor(out) { return out.set(0, 1.6, CABINET_AC_RADIUS).applyMatrix4(this.group.matrixWorld); }

  apply(state, { instant = false } = {}) {
    this.goal = state.on ? 1 : 0;
    this.goalColor.set(MODE_COLORS[state.mode] || MODE_COLORS.cool);
    this.speed = FAN_SPEED.get(state.fan?.toLowerCase()) ?? FAN_SPEED.get('auto');
    if (state.sleep) this.speed *= 0.6;
    this.swing = state.swing ?? 'swing';
    const target = state.on && Number.isFinite(state.target) ? state.target : null;
    this.display.visible = target !== null;
    if (target !== null && target !== this.shown) {
      this.shown = target;
      const g = this.screen;
      g.fillStyle = '#232830'; g.fillRect(0, 0, 128, 64);
      g.fillStyle = '#eef8ff'; g.font = 'bold 48px system-ui, sans-serif';
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(`${target}°`, 64, 32, 120);
      this.display.material.map.needsUpdate = true;
    }
    if (instant || this.motion?.matches) this.setOpening(this.goal);
    if (instant) { this.power = this.goal; this.color.copy(this.goalColor); }
  }

  setOpening(open) {
    this.open = open;
    this.shutter.rotation.y = 1.23 * open;
  }

  update(dt) {
    this.power += (this.goal - this.power) * (1 - Math.exp(-dt * 3.5));
    if (Math.abs(this.goal - this.power) < 0.002) this.power = this.goal;
    this.color.lerp(this.goalColor, 1 - Math.exp(-dt * 5));
    this.clock += dt;
    const swings = ['swing', 'on', 'vertical', 'horizontal', 'both'].includes(this.swing);
    const target = swings ? Math.sin(this.clock * 1.1) * 26 : CABINET_SWING[this.swing] ?? 0;
    this.angle += (target - this.angle) * (1 - Math.exp(-dt * 4));
    if (this.open !== this.goal) {
      const open = this.open + (this.goal - this.open) * (1 - Math.exp(-dt * 7));
      this.setOpening(this.motion?.matches || Math.abs(open - this.goal) < 0.002 ? this.goal : open);
    }
    if (this.hover !== this.hoverGoal) {
      const hover = this.hover + (this.hoverGoal - this.hover) * (1 - Math.exp(-dt * 14));
      this.hover = this.motion?.matches || Math.abs(hover - this.hoverGoal) < 0.004 ? this.hoverGoal : hover;
      this.body.scale.setScalar(1 + this.hover * 0.035);
    }
    const running = this.power > 0.004;
    this.flow.visible = running;
    if (running) this.writeFlow();
    return this.open !== this.goal || Math.abs(this.hoverGoal - this.hover) > 0.004 || this.goal !== this.power || running;
  }

  writeFlow() {
    const pos = this.flowPos;
    const col = this.flowCol;
    const { r, g, b } = this.color;
    const radius = CABINET_AC_RADIUS - 0.022; // grille face
    const yaw = THREE.MathUtils.degToRad(this.angle);
    const sinYaw = Math.sin(yaw);
    const cosYaw = Math.cos(yaw);
    const ventBottom = 0.76;
    const ventHeight = 0.64;
    const sample = (seed, t, out, o) => {
      const d = CABINET_REACH * t;
      const x0 = seed.u * 0.12;
      const z0 = Math.sqrt(Math.max(0.01, radius * radius - x0 * x0)) + 0.012;
      const y0 = ventBottom + seed.v * ventHeight;
      const spread = 0.10 + 0.42 * t;
      const sway = Math.sin(this.clock * 1.6 + seed.wobble + t * 5) * 0.035 * t;
      const side = seed.u * spread + sway;
      const drop = (y0 - FLOOR_CLEARANCE) * 0.5 * Math.pow(t, 1.4);
      out[o] = x0 + sinYaw * d + side * cosYaw;
      out[o + 1] = Math.max(FLOOR_CLEARANCE, y0 - drop);
      out[o + 2] = z0 + cosYaw * d - side * sinYaw;
    };
    for (let i = 0; i < STREAKS; i++) {
      const seed = this.seeds[i];
      const t = (seed.phase + this.clock * this.speed * seed.speed) % 1;
      const tail = Math.max(0, t - 0.085);
      sample(seed, t, pos.array, i * 6);
      sample(seed, tail, pos.array, i * 6 + 3);
      const fade = Math.pow(Math.sin(Math.PI * t), 0.7) * this.power * 1.25;
      col.array[i * 6] = r * fade; col.array[i * 6 + 1] = g * fade; col.array[i * 6 + 2] = b * fade;
      col.array[i * 6 + 3] = r * fade * 0.1; col.array[i * 6 + 4] = g * fade * 0.1; col.array[i * 6 + 5] = b * fade * 0.1;
    }
    pos.needsUpdate = true;
    col.needsUpdate = true;
  }
}

export function makeClimateUnit(cfg) {
  if (cfg.type === 'cabinet') return new CabinetUnit(cfg);
  return cfg.type === 'thermostat' ? new ThermostatUnit(cfg) : new ACUnit(cfg);
}
