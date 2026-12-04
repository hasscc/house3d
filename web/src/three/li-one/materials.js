import * as THREE from 'three';
import {
  createDashboardScreenTexture,
  createHoneycombGrilleTextures,
  createLicensePlateTexture,
  createLightGlowTexture,
  createTireTreadTexture,
} from './textures.js';

export function createCarMaterials(color) {
  const plateTex = createLicensePlateTexture();
  const honeycomb = createHoneycombGrilleTextures();
  const dashScreenTex = createDashboardScreenTexture();
  const tireBump = createTireTreadTexture();
  const headlightFlareTex = createLightGlowTexture(
    'rgba(255, 255, 255, 1.0)',
    'rgba(185, 224, 255, 0.72)'
  );
  const taillightFlareTex = createLightGlowTexture(
    'rgba(255, 95, 95, 0.95)',
    'rgba(235, 24, 34, 0.55)'
  );

  // Main car body paint: Deep Obsidian Black metallic clearcoat
  const paint = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(color ?? '#303540'),
    metalness: 0.30,
    roughness: 0.26,
    clearcoat: 1.0,
    clearcoatRoughness: 0.08,
    envMapIntensity: 1.25,
  });

  // Gloss black trim (B/C/D pillars, lower accent bars, mirror base)
  const glossBlack = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#0c0d10'),
    metalness: 0.25,
    roughness: 0.14,
    clearcoat: 0.9,
    clearcoatRoughness: 0.08,
    envMapIntensity: 1.3,
  });

  // Matte / satin black plastic (wheel arch cladding, lower valance, wipers, door seals)
  const matteBlack = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#16181c'),
    metalness: 0.12,
    roughness: 0.72,
    envMapIntensity: 0.85,
  });

  // Deep dark recessed interior/underbody backing
  const darkCavity = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#090a0d'),
    metalness: 0.05,
    roughness: 0.92,
  });

  // Bright silver / chrome trim (window surround, badges, grille accent)
  const chrome = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#d9e0e8'),
    metalness: 0.92,
    roughness: 0.16,
    clearcoat: 0.4,
    envMapIntensity: 1.4,
  });

  // Brushed satin aluminum (roof rails)
  const brushedSilver = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#c5ced8'),
    metalness: 0.84,
    roughness: 0.28,
    envMapIntensity: 1.25,
  });

  // Front honeycomb grille mesh
  const honeycombGrille = new THREE.MeshStandardMaterial({
    map: honeycomb.map,
    bumpMap: honeycomb.bumpMap,
    bumpScale: 0.025,
    metalness: 0.35,
    roughness: 0.42,
    envMapIntensity: 1.0,
  });

  // Front Windshield glass (dark smoked automotive tint while keeping brown seats visible)
  const glassWindshield = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#05070c'),
    transparent: true,
    opacity: 0.72,
    roughness: 0.06,
    metalness: 0.08,
    reflectivity: 0.85,
    clearcoat: 0.85,
    clearcoatRoughness: 0.06,
    envMapIntensity: 0.85,
    depthWrite: false,
  });

  // Driver & Front Passenger side windows (darker smoked tint, matching reference Image 1 & 2)
  const glassFrontSide = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#04060a'),
    transparent: true,
    opacity: 0.80,
    roughness: 0.06,
    metalness: 0.10,
    clearcoat: 0.90,
    clearcoatRoughness: 0.05,
    envMapIntensity: 1.05,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  // Rear doors, rear quarter & tailgate dark privacy glass (DoubleSide blocks white background pass-through!)
  const glassPrivacy = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#040609'),
    transparent: true,
    opacity: 0.95,
    roughness: 0.04,
    metalness: 0.16,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    envMapIntensity: 1.9,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  // Panoramic sunroof glass
  const glassSunroof = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#07090d'),
    metalness: 0.18,
    roughness: 0.05,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    envMapIntensity: 1.9,
  });

  // Smoked headlight & taillight outer lens
  const smokedLens = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#101319'),
    transparent: true,
    opacity: 0.36,
    roughness: 0.06,
    metalness: 0.12,
    clearcoat: 1.0,
    envMapIntensity: 1.5,
    depthWrite: false,
  });

  // Front Star Ring DRL LED strip (vivid pure-white LED)
  const drlGlow = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#ffffff'),
    emissive: new THREE.Color('#eef7ff'),
    emissiveIntensity: 3.6,
    roughness: 0.12,
    metalness: 0.02,
    toneMapped: false,
  });

  // Soft additive halo around Star Ring DRL
  const drlHalo = new THREE.MeshBasicMaterial({
    color: new THREE.Color('#cbe8ff'),
    transparent: true,
    opacity: 0.42,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });

  // Bright LED matrix front headlight projector optics
  const projectorGlow = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#ffffff'),
    emissive: new THREE.Color('#dceeff'),
    emissiveIntensity: 4.8,
    roughness: 0.08,
    metalness: 0.05,
    toneMapped: false,
  });

  // Additive radial lens flare sprite material for bright front headlights
  const headlightFlare = new THREE.SpriteMaterial({
    map: headlightFlareTex,
    color: new THREE.Color('#e6f4ff'),
    transparent: true,
    opacity: 0.92,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });

  // Rear full-width LED taillight bar (bright vivid ruby red)
  const taillightRed = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#ff222a'),
    emissive: new THREE.Color('#ff1c24'),
    emissiveIntensity: 3.2,
    roughness: 0.15,
    metalness: 0.05,
    toneMapped: false,
  });

  // Soft additive red halo around rear taillight bar
  const taillightHalo = new THREE.MeshBasicMaterial({
    color: new THREE.Color('#ff2830'),
    transparent: true,
    opacity: 0.34,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });

  // Additive red glow sprite for rear taillight outer corners
  const taillightFlare = new THREE.SpriteMaterial({
    map: taillightFlareTex,
    color: new THREE.Color('#ff2a32'),
    transparent: true,
    opacity: 0.58,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });

  // Lower rear bumper red reflector
  const rearReflector = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#8f181d'),
    emissive: new THREE.Color('#5a0a0e'),
    emissiveIntensity: 0.45,
    roughness: 0.22,
    metalness: 0.25,
  });

  // License plate material
  const licensePlate = new THREE.MeshStandardMaterial({
    map: plateTex,
    roughness: 0.36,
    metalness: 0.12,
    envMapIntensity: 0.8,
  });

  // Warm saddle-brown / tan leather seats (signature Li ONE brown interior!)
  const leatherBrown = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#804f30'),
    roughness: 0.64,
    metalness: 0.02,
    envMapIntensity: 0.65,
  });

  const leatherBrownDark = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#633b22'),
    roughness: 0.68,
    metalness: 0.02,
    envMapIntensity: 0.55,
  });

  // Dark charcoal dashboard & carpet
  const dashboardDark = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#1a1c21'),
    roughness: 0.76,
    metalness: 0.05,
  });

  // Illuminated 4-screen cockpit display
  const dashboardScreen = new THREE.MeshStandardMaterial({
    map: dashScreenTex,
    emissiveMap: dashScreenTex,
    emissive: new THREE.Color('#8bc4ff'),
    emissiveIntensity: 0.85,
    roughness: 0.18,
    metalness: 0.1,
  });

  // Tires
  const tireRubber = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#17191d'),
    bumpMap: tireBump,
    bumpScale: 0.014,
    roughness: 0.84,
    metalness: 0.04,
    envMapIntensity: 0.6,
  });

  const tireSidewall = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#191b20'),
    roughness: 0.78,
    metalness: 0.05,
    envMapIntensity: 0.7,
  });

  // 20-inch satin/matte black alloy wheel spokes
  const alloyBlack = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#0c0d10'),
    metalness: 0.45,
    roughness: 0.30,
    clearcoat: 0.35,
    clearcoatRoughness: 0.24,
    envMapIntensity: 1.05,
  });

  // Brake rotor steel
  const brakeDisc = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#6e747d'),
    metalness: 0.82,
    roughness: 0.38,
  });

  // Brake caliper
  const brakeCaliper = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#343942'),
    metalness: 0.65,
    roughness: 0.4,
  });

  return {
    paint,
    glossBlack,
    matteBlack,
    darkCavity,
    chrome,
    brushedSilver,
    honeycombGrille,
    glassWindshield,
    glassFrontSide,
    glassPrivacy,
    glassSunroof,
    smokedLens,
    drlGlow,
    drlHalo,
    projectorGlow,
    headlightFlare,
    taillightRed,
    taillightHalo,
    taillightFlare,
    rearReflector,
    licensePlate,
    leatherBrown,
    leatherBrownDark,
    dashboardDark,
    dashboardScreen,
    tireRubber,
    tireSidewall,
    alloyBlack,
    brakeDisc,
    brakeCaliper,
  };
}
