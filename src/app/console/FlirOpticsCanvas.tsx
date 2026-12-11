import React, { useEffect, useRef } from 'react';
import { TimeOfDay, TraineeEoView, TraineeTrack } from '../../sim/index.js';

export type FlirPalette = 'whot' | 'bhot' | 'iron' | 'nvg' | 'tv';
export type ZoomLevel = 1.0 | 2.5 | 5.0 | 8.0;

export interface FlirOpticsCanvasProps {
  eo: TraineeEoView;
  track?: TraineeTrack | null;
  airframe: string;
  palette: FlirPalette;
  zoom: ZoomLevel;
  timeOfDay: TimeOfDay;
  weather: string;
  nucTriggerCount: number;
  laserActive?: boolean;
  activeEffector?: 'gun' | 'jammer' | null;
  isExpanded?: boolean;
}

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

interface PrimSegment {
  kind: 'line';
  a: Vec3;
  b: Vec3;
  width: number;
  tempC: number;
  albedo: number;
  rgb?: [number, number, number];
  glow?: number;
}

interface PrimPoly {
  kind: 'poly';
  pts: Vec3[];
  tempC: number;
  albedo: number;
  rgb?: [number, number, number];
  glow?: number;
}

interface PrimSphere {
  kind: 'sphere';
  c: Vec3;
  r: number;
  tempC: number;
  albedo: number;
  rgb?: [number, number, number];
  glow?: number;
  softPlume?: boolean;
}

interface PrimRotor {
  kind: 'rotor';
  c: Vec3;
  r: number;
  spinPhase: number;
  tempC: number;
  albedo: number;
}

type Primitive3D = PrimSegment | PrimPoly | PrimSphere | PrimRotor;

// Fast deterministic PRNG for real-time optical textures & sensor noise (UI-only, zero sim impact)
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// =============================================================================
// 1. PRECOMPUTED TILEABLE 2D fBm TEXTURE ATLAS & 256-ENTRY RADIOMETRIC LUTS
// =============================================================================
const NOISE_SIZE = 128;
const FBM_FIELD = new Float32Array(NOISE_SIZE * NOISE_SIZE);

(() => {
  const rng = mulberry32(918273);
  const base = new Float32Array(NOISE_SIZE * NOISE_SIZE);
  for (let i = 0; i < base.length; i++) base[i] = rng();

  const sampleBilinear = (u: number, v: number): number => {
    const x = ((u % NOISE_SIZE) + NOISE_SIZE) % NOISE_SIZE;
    const y = ((v % NOISE_SIZE) + NOISE_SIZE) % NOISE_SIZE;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const x1 = (x0 + 1) % NOISE_SIZE;
    const y1 = (y0 + 1) % NOISE_SIZE;
    const fx = x - x0;
    const fy = y - y0;
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const v00 = base[y0 * NOISE_SIZE + x0]!;
    const v10 = base[y0 * NOISE_SIZE + x1]!;
    const v01 = base[y1 * NOISE_SIZE + x0]!;
    const v11 = base[y1 * NOISE_SIZE + x1]!;
    const a = v00 + (v10 - v00) * sx;
    const b = v01 + (v11 - v01) * sx;
    return a + (b - a) * sy;
  };

  for (let y = 0; y < NOISE_SIZE; y++) {
    for (let x = 0; x < NOISE_SIZE; x++) {
      let val = 0;
      let amp = 0.52;
      let freq = 0.0625;
      let norm = 0;
      for (let oct = 0; oct < 4; oct++) {
        val += sampleBilinear(x * freq * 16, y * freq * 16) * amp;
        norm += amp;
        amp *= 0.5;
        freq *= 2;
      }
      FBM_FIELD[y * NOISE_SIZE + x] = val / norm;
    }
  }
})();

function sampleFbm(x: number, y: number): number {
  const fx = ((x % NOISE_SIZE) + NOISE_SIZE) % NOISE_SIZE;
  const fy = ((y % NOISE_SIZE) + NOISE_SIZE) % NOISE_SIZE;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = (x0 + 1) & (NOISE_SIZE - 1);
  const y1 = (y0 + 1) & (NOISE_SIZE - 1);
  const tx = fx - x0;
  const ty = fy - y0;
  const r0 = y0 * NOISE_SIZE;
  const r1 = y1 * NOISE_SIZE;
  const a = FBM_FIELD[r0 + x0]! + (FBM_FIELD[r0 + x1]! - FBM_FIELD[r0 + x0]!) * tx;
  const b = FBM_FIELD[r1 + x0]! + (FBM_FIELD[r1 + x1]! - FBM_FIELD[r1 + x0]!) * tx;
  return a + (b - a) * ty;
}

// Precomputed 256-entry RGB Look-Up Tables (768 bytes each) for authentic per-pixel military imaging
const LUT_WHOT = new Uint8Array(256 * 3);
const LUT_BHOT = new Uint8Array(256 * 3);
const LUT_IRON = new Uint8Array(256 * 3);
const LUT_NVG = new Uint8Array(256 * 3);

(() => {
  // Exact FLIR Ironbow scientific thermal control stops
  const ironStops: Array<[number, number, number, number]> = [
    [0.0, 4, 3, 18],
    [0.16, 28, 10, 74],
    [0.34, 94, 18, 118],
    [0.52, 168, 38, 92],
    [0.68, 224, 90, 32],
    [0.84, 250, 184, 34],
    [0.94, 255, 240, 140],
    [1.0, 255, 255, 255],
  ];

  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    // Calibrated military AGC S-curve contrast shaping
    const s = Math.min(1, Math.max(0, t < 0.5 ? 2 * t * t * 0.48 + t * 0.52 : 1 - 2 * (1 - t) * (1 - t) * 0.45 - (1 - t) * 0.1));
    const agc = Math.min(1, Math.max(0, Math.pow(t, 0.94) * 0.65 + s * 0.35));

    // WHOT: high-contrast cooled LWIR monochrome with subtle slate-cyan optical phosphor tint
    const wv = Math.round(7 + agc * 246);
    LUT_WHOT[i * 3] = Math.max(0, wv - 4);
    LUT_WHOT[i * 3 + 1] = wv;
    LUT_WHOT[i * 3 + 2] = Math.min(255, wv + 5);

    // BHOT: authentic MQ-9 Reaper / Apache TADS polarity inversion (hot = deep obsidian, cold sky = warm pewter)
    const bv = Math.round(216 - Math.pow(t, 0.88) * 209);
    LUT_BHOT[i * 3] = Math.max(4, bv - 3);
    LUT_BHOT[i * 3 + 1] = Math.max(5, bv);
    LUT_BHOT[i * 3 + 2] = Math.min(230, bv + 5);

    // IRON: interpolate FLIR Ironbow stops
    let r = 0;
    let g = 0;
    let b = 0;
    for (let k = 0; k < ironStops.length - 1; k++) {
      const a = ironStops[k]!;
      const c = ironStops[k + 1]!;
      if (t >= a[0] && t <= c[0]) {
        const f = (t - a[0]) / Math.max(0.0001, c[0] - a[0]);
        r = a[1] + (c[1] - a[1]) * f;
        g = a[2] + (c[2] - a[2]) * f;
        b = a[3] + (c[3] - a[3]) * f;
        break;
      }
    }
    LUT_IRON[i * 3] = Math.round(r);
    LUT_IRON[i * 3 + 1] = Math.round(g);
    LUT_IRON[i * 3 + 2] = Math.round(b);

    // NVG: Gen-3 P43 Green Phosphor intensifier curve (deep emerald shadows -> luminous mint-white highlights)
    const nvgG = Math.round(6 + Math.pow(t, 0.82) * 248);
    const nvgR = Math.round(nvgG * (t > 0.72 ? 0.32 + (t - 0.72) * 1.9 : 0.16));
    const nvgB = Math.round(nvgG * (t > 0.76 ? 0.28 + (t - 0.76) * 1.6 : 0.18));
    LUT_NVG[i * 3] = Math.min(255, nvgR);
    LUT_NVG[i * 3 + 1] = Math.min(255, nvgG);
    LUT_NVG[i * 3 + 2] = Math.min(255, nvgB);
  }
})();

// =============================================================================
// 2. RADIOMETRIC TEMPERATURE-TO-INTENSITY & 3D AIRFRAME GEOMETRY
// =============================================================================
function tempToRadiance255(tempC: number, ambientC: number, shade: number, transmittance: number): number {
  const deltaT = Math.max(-6, tempC - ambientC);
  // Crisp military AGC dynamic range: cold airframe ~72, warm biological/LiPo ~155-205, hot motors/exhaust ~235-255
  const baseSignal =
    deltaT <= 0
      ? Math.max(24, 62 + deltaT * 3)
      : 68 + Math.min(1, Math.pow(deltaT / 72, 0.58)) * 187;
  const shaded = baseSignal * (0.78 + shade * 0.22);
  const bgSky = 22;
  return Math.max(12, Math.min(255, Math.round(bgSky + (shaded - bgSky) * Math.max(0.32, transmittance))));
}

function rotatePoint3D(p: Vec3, yaw: number, pitch: number, roll: number): Vec3 {
  const cr = Math.cos(roll);
  const sr = Math.sin(roll);
  const x1 = p.x * cr - p.y * sr;
  const y1 = p.x * sr + p.y * cr;
  const z1 = p.z;

  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const y2 = y1 * cp - z1 * sp;
  const z2 = y1 * sp + z1 * cp;
  const x2 = x1;

  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const x3 = x2 * cy + z2 * sy;
  const z3 = -x2 * sy + z2 * cy;
  const y3 = y2;

  return { x: x3, y: y3, z: z3 };
}

function buildAirframeModel3D(airframe: string, timeSec: number): Primitive3D[] {
  const prims: Primitive3D[] = [];
  const spin = timeSec * 32;

  if (airframe === 'fpv_kamikaze' || airframe === 'fpv_fiber') {
    const isFiber = airframe === 'fpv_fiber';
    const armTips: Vec3[] = [
      { x: -1.16, y: 0.06, z: 0.94 },
      { x: 1.16, y: 0.06, z: 0.94 },
      { x: -1.08, y: 0.02, z: -0.92 },
      { x: 1.08, y: 0.02, z: -0.92 },
    ];
    for (const tip of armTips) {
      const perpX = -tip.z * 0.075;
      const perpZ = tip.x * 0.075;
      // Solid tapered matte-carbon arm boom (warm near ESC/motor root via thermal conduction)
      prims.push({
        kind: 'poly',
        pts: [
          { x: perpX * 1.45, y: 0.02, z: perpZ * 1.45 },
          { x: tip.x + perpX * 0.72, y: tip.y, z: tip.z + perpZ * 0.72 },
          { x: tip.x - perpX * 0.72, y: tip.y, z: tip.z - perpZ * 0.72 },
          { x: -perpX * 1.45, y: 0.02, z: -perpZ * 1.45 },
        ],
        tempC: 34,
        albedo: 0.2,
        rgb: [36, 40, 46],
      });
      // ESC heat pad midway along arm (48°C)
      prims.push({
        kind: 'sphere',
        c: { x: tip.x * 0.56, y: tip.y + 0.04, z: tip.z * 0.56 },
        r: 0.09,
        tempC: 52,
        albedo: 0.22,
        rgb: [44, 48, 55],
        glow: 0.35,
      });
      // High-load brushless motor stator bell (94°C blazing thermal hotspot in LWIR, dark gunmetal in TV)
      prims.push({
        kind: 'sphere',
        c: { x: tip.x, y: tip.y + 0.08, z: tip.z },
        r: 0.135,
        tempC: 96,
        albedo: 0.32,
        rgb: [58, 64, 72],
        glow: 1.25,
      });
      // Motion-blurred spinning 5-inch tri-blade rotor wash disc
      prims.push({
        kind: 'rotor',
        c: { x: tip.x, y: tip.y + 0.16, z: tip.z },
        r: 0.58,
        spinPhase: spin + tip.x * 2.1,
        tempC: 31,
        albedo: 0.45,
      });
    }

    // Main carbon chassis deck + top 6S LiPo battery brick (volumetric 3D box faces)
    prims.push({
      kind: 'poly',
      pts: [
        { x: -0.28, y: -0.02, z: 0.72 },
        { x: 0.28, y: -0.02, z: 0.72 },
        { x: 0.24, y: -0.02, z: -0.78 },
        { x: -0.24, y: -0.02, z: -0.78 },
      ],
      tempC: 44,
      albedo: 0.18,
      rgb: [30, 34, 40],
    });
    // LiPo battery top & front face (69°C warm pack)
    prims.push({
      kind: 'poly',
      pts: [
        { x: -0.23, y: 0.28, z: 0.36 },
        { x: 0.23, y: 0.28, z: 0.36 },
        { x: 0.23, y: 0.28, z: -0.48 },
        { x: -0.23, y: 0.28, z: -0.48 },
      ],
      tempC: 69,
      albedo: 0.28,
      rgb: [48, 54, 62],
      glow: 0.75,
    });
    prims.push({
      kind: 'poly',
      pts: [
        { x: -0.23, y: 0.28, z: 0.36 },
        { x: 0.23, y: 0.28, z: 0.36 },
        { x: 0.23, y: 0.04, z: 0.36 },
        { x: -0.23, y: 0.04, z: 0.36 },
      ],
      tempC: 64,
      albedo: 0.24,
      rgb: [38, 43, 50],
    });

    // Underslung PG-7V / mortar warhead payload (cool olive-drab steel cone + standoff fuze rod)
    prims.push({
      kind: 'poly',
      pts: [
        { x: 0, y: -0.2, z: 1.54 },
        { x: 0.26, y: -0.24, z: 0.66 },
        { x: 0.15, y: -0.24, z: -0.24 },
        { x: -0.15, y: -0.24, z: -0.24 },
        { x: -0.26, y: -0.24, z: 0.66 },
      ],
      tempC: 24,
      albedo: 0.34,
      rgb: [74, 82, 64],
    });
    prims.push({
      kind: 'line',
      a: { x: 0, y: -0.2, z: 1.54 },
      b: { x: 0, y: -0.2, z: 1.94 },
      width: 2.0,
      tempC: 23,
      albedo: 0.62,
      rgb: [152, 144, 120],
    });

    // Nose FPV camera dome + VTX thermal transmitter hotspot
    prims.push({
      kind: 'sphere',
      c: { x: 0, y: 0.12, z: 0.6 },
      r: 0.105,
      tempC: isFiber ? 44 : 80,
      albedo: 0.26,
      rgb: [46, 52, 58],
      glow: isFiber ? 0.3 : 0.9,
    });

    if (!isFiber) {
      // Rear VTX antenna mast + circular-polarized cap
      prims.push({
        kind: 'line',
        a: { x: 0, y: 0.08, z: -0.74 },
        b: { x: 0, y: 0.56, z: -1.08 },
        width: 1.4,
        tempC: 30,
        albedo: 0.38,
        rgb: [64, 68, 74],
      });
      prims.push({
        kind: 'sphere',
        c: { x: 0, y: 0.58, z: -1.1 },
        r: 0.085,
        tempC: 52,
        albedo: 0.42,
        rgb: [82, 88, 96],
      });
    } else {
      // Underslung cylindrical fiber-optic spool canister + live wind-swaying glass tether
      prims.push({
        kind: 'poly',
        pts: [
          { x: -0.24, y: -0.46, z: -0.06 },
          { x: 0.24, y: -0.46, z: -0.06 },
          { x: 0.24, y: -0.46, z: -0.92 },
          { x: -0.24, y: -0.46, z: -0.92 },
        ],
        tempC: 30,
        albedo: 0.54,
        rgb: [112, 122, 134],
      });
      let prev: Vec3 = { x: 0, y: -0.46, z: -0.92 };
      const glintSeg = Math.floor(timeSec * 7.5) % 6 + 1;
      for (let s = 1; s <= 6; s++) {
        const next: Vec3 = {
          x: Math.sin(timeSec * 4.4 + s * 0.85) * 0.15 * s,
          y: -0.46 - s * 0.21 + Math.cos(timeSec * 3.6 + s) * 0.06,
          z: -0.92 - s * 0.44,
        };
        const isGlint = s === glintSeg;
        prims.push({
          kind: 'line',
          a: prev,
          b: next,
          width: isGlint ? 1.5 : 1.0,
          tempC: isGlint ? 34 : 24,
          albedo: isGlint ? 1.0 : 0.78,
          rgb: isGlint ? [245, 250, 255] : [192, 208, 222],
        });
        prev = next;
      }
    }
    return prims;
  }

  if (airframe === 'commercial_quad' || airframe === 'multirotor') {
    // Consumer Mavic/Matrice sculpted light-gray body
    prims.push({
      kind: 'poly',
      pts: [
        { x: 0, y: 0.15, z: 0.92 },
        { x: 0.38, y: 0.11, z: 0.38 },
        { x: 0.32, y: 0.07, z: -0.8 },
        { x: -0.32, y: 0.07, z: -0.8 },
        { x: -0.38, y: 0.11, z: 0.38 },
      ],
      tempC: 37,
      albedo: 0.8,
      rgb: [196, 202, 210],
    });
    prims.push({
      kind: 'sphere',
      c: { x: 0, y: 0.15, z: -0.05 },
      r: 0.3,
      tempC: 50,
      albedo: 0.7,
      rgb: [172, 178, 186],
      glow: 0.42,
    });
    // Wide symmetric landing skids
    for (const side of [-1, 1]) {
      prims.push({
        kind: 'line',
        a: { x: side * 0.28, y: 0, z: 0.26 },
        b: { x: side * 0.54, y: -0.64, z: 0.26 },
        width: 1.8,
        tempC: 21,
        albedo: 0.72,
        rgb: [176, 182, 190],
      });
      prims.push({
        kind: 'line',
        a: { x: side * 0.28, y: 0, z: -0.34 },
        b: { x: side * 0.54, y: -0.64, z: -0.34 },
        width: 1.8,
        tempC: 21,
        albedo: 0.72,
        rgb: [176, 182, 190],
      });
      prims.push({
        kind: 'line',
        a: { x: side * 0.54, y: -0.64, z: 0.6 },
        b: { x: side * 0.54, y: -0.64, z: -0.64 },
        width: 2.2,
        tempC: 20,
        albedo: 0.75,
        rgb: [184, 190, 198],
      });
    }
    // Underslung camera gimbal sphere
    prims.push({
      kind: 'sphere',
      c: { x: 0, y: -0.25, z: 0.6 },
      r: 0.18,
      tempC: 34,
      albedo: 0.22,
      rgb: [38, 44, 52],
    });
    const tips: Vec3[] = [
      { x: -1.38, y: 0.16, z: 0.88 },
      { x: 1.38, y: 0.16, z: 0.88 },
      { x: -1.28, y: 0.08, z: -0.84 },
      { x: 1.28, y: 0.08, z: -0.84 },
    ];
    for (const tip of tips) {
      prims.push({
        kind: 'line',
        a: { x: Math.sign(tip.x) * 0.28, y: 0.08, z: Math.sign(tip.z) * 0.3 },
        b: tip,
        width: 3.0,
        tempC: 27,
        albedo: 0.76,
        rgb: [188, 194, 202],
      });
      prims.push({
        kind: 'sphere',
        c: { x: tip.x, y: tip.y + 0.07, z: tip.z },
        r: 0.16,
        tempC: 56,
        albedo: 0.48,
        rgb: [90, 98, 108],
        glow: 0.55,
      });
      prims.push({
        kind: 'rotor',
        c: { x: tip.x, y: tip.y + 0.16, z: tip.z },
        r: 0.7,
        spinPhase: spin * 0.72 + tip.x,
        tempC: 26,
        albedo: 0.6,
      });
    }
    // Authentic FAA/DGCA civilian navigation LEDs (port red, starboard green) + pulsing white belly strobe
    const strobeOn = (timeSec * 1.15) % 1 < 0.16;
    prims.push({
      kind: 'sphere',
      c: { x: -1.36, y: 0.08, z: 0.86 },
      r: 0.075,
      tempC: 36,
      albedo: 1.0,
      rgb: [255, 52, 52],
      glow: 0.35,
    });
    prims.push({
      kind: 'sphere',
      c: { x: 1.36, y: 0.08, z: 0.86 },
      r: 0.075,
      tempC: 36,
      albedo: 1.0,
      rgb: [44, 245, 118],
      glow: 0.35,
    });
    if (strobeOn) {
      prims.push({
        kind: 'sphere',
        c: { x: 0, y: -0.18, z: -0.42 },
        r: 0.14,
        tempC: 48,
        albedo: 1.0,
        rgb: [255, 255, 255],
        glow: 0.85,
      });
    }
    return prims;
  }

  if (airframe === 'fixed_wing_recon' || airframe === 'fixed_wing') {
    // High-aspect straight recon wings (Orlan-10 / Bayraktar / Supercam silhouette)
    prims.push({
      kind: 'poly',
      pts: [
        { x: -2.55, y: 0.16, z: 0.18 },
        { x: -2.42, y: 0.16, z: -0.2 },
        { x: 0, y: 0.08, z: -0.38 },
        { x: 2.42, y: 0.16, z: -0.2 },
        { x: 2.55, y: 0.16, z: 0.18 },
        { x: 0, y: 0.11, z: 0.38 },
      ],
      tempC: 24,
      albedo: 0.74,
      rgb: [176, 184, 190],
    });
    for (const side of [-1, 1]) {
      prims.push({
        kind: 'line',
        a: { x: side * 2.5, y: 0.16, z: 0.14 },
        b: { x: side * 2.6, y: 0.48, z: -0.14 },
        width: 2.3,
        tempC: 22,
        albedo: 0.7,
        rgb: [168, 176, 182],
      });
    }
    // Fuselage boom
    prims.push({
      kind: 'poly',
      pts: [
        { x: 0, y: 0.02, z: 1.62 },
        { x: 0.24, y: 0.04, z: 0.58 },
        { x: 0.19, y: 0.02, z: -1.4 },
        { x: 0, y: 0.04, z: -1.68 },
        { x: -0.19, y: 0.02, z: -1.4 },
        { x: -0.24, y: 0.04, z: 0.58 },
      ],
      tempC: 38,
      albedo: 0.7,
      rgb: [162, 170, 178],
    });
    // V-Tail empennage
    for (const side of [-1, 1]) {
      prims.push({
        kind: 'poly',
        pts: [
          { x: 0, y: 0.04, z: -1.28 },
          { x: side * 0.82, y: 0.5, z: -1.56 },
          { x: side * 0.7, y: 0.46, z: -1.78 },
          { x: 0, y: 0.04, z: -1.62 },
        ],
        tempC: 23,
        albedo: 0.72,
        rgb: [170, 178, 186],
      });
    }
    // Belly EO/IR Recon Gimbal Turret
    prims.push({
      kind: 'sphere',
      c: { x: 0, y: -0.25, z: 0.44 },
      r: 0.2,
      tempC: 35,
      albedo: 0.18,
      rgb: [34, 40, 48],
    });
    // Blazing 2-stroke IC Engine & Manifold (168°C!)
    prims.push({
      kind: 'sphere',
      c: { x: 0, y: 0.02, z: 1.36 },
      r: 0.24,
      tempC: 168,
      albedo: 0.46,
      rgb: [130, 102, 86],
      glow: 1.65,
    });
    prims.push({
      kind: 'rotor',
      c: { x: 0, y: 0.02, z: 1.68 },
      r: 0.56,
      spinPhase: spin * 1.25,
      tempC: 32,
      albedo: 0.52,
    });
    // Volumetric trailing hot exhaust wisps (soft feathered plume, never hard solid balls)
    for (let i = 1; i <= 6; i++) {
      const drift = (timeSec * 2.2 + i * 0.65) % 1;
      const dist = i * 0.34 + drift * 0.22;
      prims.push({
        kind: 'sphere',
        c: {
          x: Math.sin(timeSec * 6.5 + i * 1.4) * 0.06 * i,
          y: -0.06 + Math.cos(timeSec * 5.8 + i) * 0.04 * i,
          z: 0.95 - dist,
        },
        r: 0.11 + i * 0.045,
        tempC: Math.max(24, 118 - i * 16),
        albedo: 0.1,
        rgb: [150, 155, 162],
        glow: Math.max(0.15, 0.9 - i * 0.14),
        softPlume: true,
      });
    }
    return prims;
  }

  if (airframe === 'decoy_drone') {
    // Cropped-delta flying-wing radar/IR lure
    prims.push({
      kind: 'poly',
      pts: [
        { x: 0, y: 0.04, z: 1.42 },
        { x: 1.68, y: 0.0, z: -0.64 },
        { x: 1.36, y: 0.0, z: -0.95 },
        { x: 0, y: 0.06, z: -0.54 },
        { x: -1.36, y: 0.0, z: -0.95 },
        { x: -1.68, y: 0.0, z: -0.64 },
      ],
      tempC: 27,
      albedo: 0.58,
      rgb: [142, 146, 138],
    });
    for (const side of [-1, 1]) {
      prims.push({
        kind: 'poly',
        pts: [
          { x: side * 1.52, y: 0.0, z: -0.46 },
          { x: side * 1.58, y: 0.48, z: -0.84 },
          { x: side * 1.52, y: 0.0, z: -0.95 },
        ],
        tempC: 24,
        albedo: 0.54,
        rgb: [130, 134, 126],
      });
    }
    // Metallic Luneburg radar-augmenting lens dome
    prims.push({
      kind: 'sphere',
      c: { x: 0, y: 0.19, z: 0.12 },
      r: 0.35,
      tempC: 22,
      albedo: 0.9,
      rgb: [204, 212, 222],
    });
    // Extreme Rear Pyrotechnic IR Decoy Flare (330°C + trailing smoke/heat plume)
    const flarePulse = 1 + Math.sin(timeSec * 21) * 0.16;
    prims.push({
      kind: 'sphere',
      c: { x: 0, y: 0.02, z: -0.8 },
      r: 0.34 * flarePulse,
      tempC: 330,
      albedo: 1.0,
      rgb: [255, 224, 130],
      glow: 2.4,
    });
    for (let i = 1; i <= 6; i++) {
      prims.push({
        kind: 'sphere',
        c: {
          x: Math.sin(timeSec * 8 + i * 1.3) * 0.08 * i,
          y: 0.02 + Math.cos(timeSec * 7 + i) * 0.05 * i,
          z: -0.95 - i * 0.38,
        },
        r: 0.16 + i * 0.06,
        tempC: Math.max(32, 210 - i * 30),
        albedo: 0.28,
        rgb: [188, 184, 176],
        glow: Math.max(0.2, 1.35 - i * 0.2),
        softPlume: true,
      });
    }
    return prims;
  }

  if (airframe === 'bird') {
    const cycle = timeSec * 4.8;
    const wingElev = Math.sin(cycle) * 0.75;
    const tipLag = Math.sin(cycle - 0.55) * 0.98;

    // Warm biological torso (39°C pectoral core)
    prims.push({
      kind: 'poly',
      pts: [
        { x: 0, y: 0.08, z: 0.96 },
        { x: 0.19, y: 0.05, z: 0.36 },
        { x: 0.23, y: 0.0, z: -0.16 },
        { x: 0.12, y: 0.0, z: -0.7 },
        { x: -0.12, y: 0.0, z: -0.7 },
        { x: -0.23, y: 0.0, z: -0.16 },
        { x: -0.19, y: 0.05, z: 0.36 },
      ],
      tempC: 40,
      albedo: 0.32,
      rgb: [88, 82, 74],
      glow: 0.35,
    });
    prims.push({
      kind: 'poly',
      pts: [
        { x: 0.1, y: 0.0, z: -0.64 },
        { x: 0.38, y: -0.04, z: -1.12 },
        { x: 0, y: -0.02, z: -0.98 },
        { x: -0.38, y: -0.04, z: -1.12 },
        { x: -0.1, y: 0.0, z: -0.64 },
      ],
      tempC: 24,
      albedo: 0.28,
      rgb: [74, 68, 62],
    });
    for (const side of [-1, 1]) {
      const elbow: Vec3 = { x: side * 0.95, y: wingElev * 0.66, z: 0.25 };
      const tip: Vec3 = { x: side * 2.05, y: tipLag, z: -0.12 };
      const trailMid: Vec3 = { x: side * 0.88, y: wingElev * 0.45 - 0.08, z: -0.35 };
      prims.push({
        kind: 'poly',
        pts: [
          { x: side * 0.16, y: 0.04, z: 0.35 },
          elbow,
          trailMid,
          { x: side * 0.16, y: -0.02, z: -0.37 },
        ],
        tempC: 34,
        albedo: 0.34,
        rgb: [98, 90, 82],
      });
      prims.push({
        kind: 'poly',
        pts: [elbow, tip, { x: side * 1.58, y: tipLag * 0.8 - 0.05, z: -0.39 }, trailMid],
        tempC: 23,
        albedo: 0.26,
        rgb: [68, 63, 58],
      });
    }
    return prims;
  }

  // Atmospheric / clutter ghost returns
  for (let i = 0; i < 6; i++) {
    const a = timeSec * 1.1 + i * 1.05;
    prims.push({
      kind: 'sphere',
      c: {
        x: Math.cos(a) * 0.72,
        y: Math.sin(a * 1.3) * 0.38,
        z: Math.sin(a * 0.7) * 0.5,
      },
      r: 0.2 + (i % 3) * 0.07,
      tempC: 24 + (i % 2) * 5,
      albedo: 0.32,
      rgb: [120, 128, 138],
      glow: 0.22,
    });
  }
  return prims;
}

// =============================================================================
// 3. MAIN PHOTOREALISTIC RADIOMETRIC EO/IR TARGETING POD CANVAS
// =============================================================================
export function FlirOpticsCanvas({
  eo,
  track,
  airframe,
  palette,
  zoom,
  timeOfDay,
  weather,
  nucTriggerCount,
  laserActive = false,
  activeEffector = null,
  isExpanded = false,
}: FlirOpticsCanvasProps): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const propsRef = useRef({
    eo,
    track,
    airframe,
    palette,
    zoom,
    timeOfDay,
    weather,
    laserActive,
    activeEffector,
    isExpanded,
  });
  propsRef.current = {
    eo,
    track,
    airframe,
    palette,
    zoom,
    timeOfDay,
    weather,
    laserActive,
    activeEffector,
    isExpanded,
  };

  const nucUntilRef = useRef<number>(0);
  const prevZoomRef = useRef<number>(zoom);
  const focusLagRef = useRef<number>(0);
  const smoothAzmRef = useRef<number>(track?.bearingDeg ?? 0);
  const smoothElevRef = useRef<number>(4);
  const prevCourseRef = useRef<number | undefined>(track?.courseDeg);
  const smoothTurnRateRef = useRef<number>(0);
  // Motorized gimbal PID chase lag offsets (target pulls slightly off-boresight during hard maneuvers)
  const gimbalLagXRef = useRef<number>(0);
  const gimbalLagYRef = useRef<number>(0);

  useEffect(() => {
    if (nucTriggerCount > 0) {
      nucUntilRef.current = performance.now() + 215;
    }
  }, [nucTriggerCount]);

  useEffect(() => {
    if (prevZoomRef.current !== zoom) {
      prevZoomRef.current = zoom;
      focusLagRef.current = 1.0;
    }
  }, [zoom]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const outCtx = canvas.getContext('2d');
    if (!outCtx) return;

    // Native Focal-Plane Array (FPA) offscreen sensor buffers (authentic 640-class military LWIR/EO sharpness)
    const fpaW = propsRef.current.isExpanded ? 512 : 336;
    const fpaH = propsRef.current.isExpanded ? 288 : 176;

    const sceneCanvas = document.createElement('canvas');
    sceneCanvas.width = fpaW;
    sceneCanvas.height = fpaH;
    const sCtx = sceneCanvas.getContext('2d', { willReadFrequently: true });

    const heatCanvas = document.createElement('canvas');
    heatCanvas.width = fpaW;
    heatCanvas.height = fpaH;
    const hCtx = heatCanvas.getContext('2d');

    if (!sCtx || !hCtx) return;

    // Pre-generate static microbolometer FPN column offsets, defective hot/cold pixels, and rain streaks
    const prng = mulberry32(774129);
    const fpnCols = new Float32Array(fpaW);
    for (let x = 0; x < fpaW; x++) {
      fpnCols[x] = (prng() - 0.5) * 6.5;
    }
    const deadPixels = Array.from({ length: 10 }, () => ({
      x: Math.floor(14 + prng() * (fpaW - 28)),
      y: Math.floor(14 + prng() * (fpaH - 28)),
      bias: prng() > 0.45 ? 44 : -34,
    }));
    const rainDrops = Array.from({ length: 58 }, () => ({
      x: prng(),
      y: prng(),
      speed: 0.55 + prng() * 1.15,
      len: 0.035 + prng() * 0.065,
    }));

    // Reusable background ImageData for fast volumetric fBm sky/clouds/terrain
    const bgImg = sCtx.createImageData(fpaW, fpaH);
    const bgData = bgImg.data;
    // Reusable copy buffer for chromatic aberration & mirage refraction
    const copyBuf = new Uint8ClampedArray(fpaW * fpaH * 4);

    let rafId = 0;
    let lastTime = performance.now();

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(120, Math.floor(rect.width * dpr));
      const h = Math.max(80, Math.floor(rect.height * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
    };
    resize();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    ro?.observe(canvas);

    const drawFrame = (now: number) => {
      const dt = Math.min(0.1, Math.max(0.004, (now - lastTime) / 1000));
      lastTime = now;
      const timeSec = now * 0.001;

      const {
        eo: curEo,
        track: curTrack,
        airframe: curAirframe,
        palette: curPalette,
        zoom: curZoom,
        timeOfDay: curTod,
        weather: curWeather,
        laserActive: curLaser,
        activeEffector: curEffector,
        isExpanded: curExp,
      } = propsRef.current;

      const W = fpaW;
      const H = fpaH;
      const cx = W * 0.5;
      const cy = H * 0.5;

      const isLocked = curEo.state === 'locked';
      const isSlewing = curEo.state === 'slewing';
      const hasTrack = Boolean(curTrack) || isLocked;
      const isTv = curPalette === 'tv';
      const isNightTv = isTv && curTod === 'night';
      const isIrMode = curPalette === 'whot' || curPalette === 'bhot' || curPalette === 'iron';

      const rangeM = Math.max(160, curTrack?.rangeM ?? (isLocked ? 1240 : 1850));
      const altM = curTrack?.altitudeM ?? (isLocked ? 75 : 80);
      const targetBrg = curTrack?.bearingDeg ?? 0;
      const targetElev = (Math.atan2(Math.max(5, altM - 15), rangeM) * 180) / Math.PI;

      // Smooth 2-axis motorized gimbal inertia
      let azmDiff = ((targetBrg - smoothAzmRef.current + 540) % 360) - 180;
      if (azmDiff < -180) azmDiff += 360;
      const slewRate = isSlewing ? 0.09 : 0.22;
      smoothAzmRef.current = (smoothAzmRef.current + azmDiff * slewRate + 360) % 360;
      smoothElevRef.current += (targetElev - smoothElevRef.current) * 0.16;

      // Live target turn rate & damped PID gimbal chase lag
      if (curTrack?.courseDeg !== undefined) {
        if (prevCourseRef.current !== undefined) {
          let cDiff = ((curTrack.courseDeg - prevCourseRef.current + 540) % 360) - 180;
          if (cDiff < -180) cDiff += 360;
          const instRate = cDiff / Math.max(0.05, dt);
          smoothTurnRateRef.current += (instRate - smoothTurnRateRef.current) * 0.14;
        }
        prevCourseRef.current = curTrack.courseDeg;
      } else {
        smoothTurnRateRef.current *= 0.9;
      }
      const turnRate = smoothTurnRateRef.current;

      // Gimbal servo momentarily lags behind fast weaving/banking targets, then chases back to boresight
      const desiredLagX = Math.max(-14, Math.min(14, (turnRate / 28) * 6.5 * Math.sqrt(curZoom)));
      const desiredLagY = Math.sin(timeSec * 1.65) * (1.8 + curZoom * 0.45);
      gimbalLagXRef.current += (desiredLagX - gimbalLagXRef.current) * Math.min(1, dt * 4.2);
      gimbalLagYRef.current += (desiredLagY - gimbalLagYRef.current) * Math.min(1, dt * 4.5);

      focusLagRef.current = Math.max(0, focusLagRef.current - dt * 2.4);

      // Ambient temperature & Beer-Lambert atmospheric transmittance
      const ambientC = curTod === 'night' ? 13 : curTod === 'dusk' ? 18 : 24;
      const weatherBeta =
        curWeather === 'fog'
          ? isTv ? 0.00072 : 0.00028
          : curWeather === 'rain'
          ? isTv ? 0.00046 : 0.00032
          : curWeather === 'haze'
          ? isTv ? 0.00028 : 0.00014
          : isTv ? 0.00011 : 0.000065;
      const transmittance = Math.exp(-weatherBeta * rangeM);

      // High-zoom optical gyro micro-vibration
      const jitterMag = isSlewing ? 3.2 : 0.35 + curZoom * 0.18;
      const jitterX = (Math.sin(timeSec * 18.1) * 0.6 + Math.cos(timeSec * 31.3) * 0.4) * jitterMag;
      const jitterY = (Math.cos(timeSec * 15.2) * 0.6 + Math.sin(timeSec * 25.4) * 0.4) * jitterMag;

      // =========================================================================
      // PASS 1: CONTINUOUS VOLUMETRIC fBm SKY, DRIFTING CLOUDS & THERMAL TERRAIN
      // =========================================================================
      const horizonY = Math.min(
        H * 0.84,
        Math.max(H * 0.46, cy + (smoothElevRef.current * 1.45 * (0.55 + curZoom * 0.25) + 10) + jitterY)
      );
      const panAzm = smoothAzmRef.current * (0.42 + curZoom * 0.16);
      const cloudDrift = timeSec * 1.1;

      // Precompute 2 parallax ridge height profiles across x (smooth multi-frequency terrain silhouette)
      const farRidgeY = new Float32Array(W);
      const nearRidgeY = new Float32Array(W);
      for (let x = 0; x < W; x++) {
        const u = x / W;
        const aFar = u * 3.4 + panAzm * 0.032;
        const hFar =
          Math.sin(aFar * 2.1) * 0.44 +
          Math.sin(aFar * 5.2 + 1.3) * 0.28 +
          Math.cos(aFar * 11.4 + 0.4) * 0.16 +
          sampleFbm(x * 0.35 + panAzm * 0.6, 12) * 0.35;
        farRidgeY[x] = horizonY - Math.max(0, hFar + 0.35) * (H * 0.14);

        const aNear = u * 5.0 + panAzm * 0.056 + 2.1;
        const hNear =
          Math.sin(aNear * 1.9) * 0.4 +
          Math.cos(aNear * 4.7 + 0.8) * 0.3 +
          sampleFbm(x * 0.55 + panAzm * 1.1, 48) * 0.4;
        nearRidgeY[x] = horizonY + H * 0.04 - Math.max(0, hNear + 0.25) * (H * 0.1);
      }

      // Fill continuous volumetric sky/clouds + mottled thermal terrain into bgImg
      for (let y = 0; y < H; y++) {
        const distToHorizon = Math.abs(y - horizonY);
        const hazeBand = Math.exp(-(distToHorizon * distToHorizon) / (H * H * 0.012));

        for (let x = 0; x < W; x++) {
          const idx = (y * W + x) * 4;
          if (isNightTv) {
            bgData[idx] = 4;
            bgData[idx + 1] = 6;
            bgData[idx + 2] = 9;
            bgData[idx + 3] = 255;
            continue;
          }

          const yFar = farRidgeY[x]!;
          const yNear = nearRidgeY[x]!;

          if (y < yFar) {
            // Sky with continuous drifting volumetric cloud strata
            const skyFrac = Math.max(0, Math.min(1, y / Math.max(1, horizonY)));
            const cloud = sampleFbm(
              x * (0.28 / Math.sqrt(curZoom)) + panAzm * 0.32 + cloudDrift,
              y * 0.46 + 18
            );
            const cloudWisp = Math.max(0, cloud - 0.42) * 1.65;

            if (isTv) {
              if (curTod === 'dusk') {
                // Cinematic golden-slate dusk sky with glowing amber horizon inversion
                const r = 18 + skyFrac * 42 + hazeBand * 68 + cloudWisp * (28 + hazeBand * 35);
                const g = 26 + skyFrac * 36 + hazeBand * 36 + cloudWisp * (24 + hazeBand * 16);
                const b = 42 + skyFrac * 34 + hazeBand * 12 + cloudWisp * 20;
                bgData[idx] = Math.min(255, r);
                bgData[idx + 1] = Math.min(255, g);
                bgData[idx + 2] = Math.min(255, b);
              } else {
                // Natural telephoto daylight sky with Mie horizon haze & soft clouds
                const r = 92 + skyFrac * 68 + hazeBand * 36 + cloudWisp * 46;
                const g = 118 + skyFrac * 64 + hazeBand * 32 + cloudWisp * 46;
                const b = 148 + skyFrac * 50 + hazeBand * 24 + cloudWisp * 42;
                bgData[idx] = Math.min(255, r);
                bgData[idx + 1] = Math.min(255, g);
                bgData[idx + 2] = Math.min(255, b);
              }
            } else {
              // Radiance grayscale for WHOT/BHOT/IRON/NVG (cold dark upper sky -> soft warm cloud strata & horizon)
              const rad = Math.min(
                255,
                Math.round(10 + skyFrac * 24 + hazeBand * 18 + cloudWisp * 22)
              );
              bgData[idx] = rad;
              bgData[idx + 1] = rad;
              bgData[idx + 2] = rad;
            }
          } else if (y < yNear) {
            // Far mountain range with atmospheric perspective & slope thermal mottling
            const ridgeDepth = Math.min(1, (y - yFar) / Math.max(1, H * 0.14));
            const tex = sampleFbm(x * 0.42 + panAzm * 0.65, y * 0.62);
            if (isTv) {
              const baseR = curTod === 'dusk' ? 32 : 76;
              const baseG = curTod === 'dusk' ? 37 : 86;
              const baseB = curTod === 'dusk' ? 46 : 94;
              const shade = 0.72 + tex * 0.42 - ridgeDepth * 0.14;
              bgData[idx] = Math.min(255, baseR * shade + hazeBand * 22);
              bgData[idx + 1] = Math.min(255, baseG * shade + hazeBand * 16);
              bgData[idx + 2] = Math.min(255, baseB * shade + hazeBand * 12);
            } else {
              const rad = Math.min(255, Math.round(28 + tex * 26 + hazeBand * 10 - ridgeDepth * 6));
              bgData[idx] = rad;
              bgData[idx + 1] = rad;
              bgData[idx + 2] = rad;
            }
          } else {
            // Foreground rolling terrain with perspective ground-texture & warm rock/foliage thermal patches
            const groundT = Math.max(0.02, (y - horizonY + 14) / Math.max(1, H - horizonY + 14));
            const perspScale = 0.28 / Math.max(0.14, groundT);
            const tex1 = sampleFbm(x * 0.24 * perspScale * 0.5 + panAzm * 1.15, groundT * 42);
            const tex2 = sampleFbm(x * 0.65 + panAzm * 1.4, y * 0.9);
            const mottle = tex1 * 0.68 + tex2 * 0.32;
            if (isTv) {
              const r = (curTod === 'dusk' ? 24 : 58) * (0.62 + mottle * 0.68) * (1 - groundT * 0.22);
              const g = (curTod === 'dusk' ? 28 : 66) * (0.64 + mottle * 0.68) * (1 - groundT * 0.22);
              const b = (curTod === 'dusk' ? 32 : 56) * (0.6 + mottle * 0.65) * (1 - groundT * 0.22);
              bgData[idx] = Math.min(255, r);
              bgData[idx + 1] = Math.min(255, g);
              bgData[idx + 2] = Math.min(255, b);
            } else {
              // Authentic sunlit ground thermal mottling (warm patches + cool treeline shadows)
              const rad = Math.min(
                255,
                Math.max(14, Math.round(22 + mottle * 44 + (1 - groundT) * 12))
              );
              bgData[idx] = rad;
              bgData[idx + 1] = rad;
              bgData[idx + 2] = rad;
            }
          }
          bgData[idx + 3] = 255;
        }
      }
      sCtx.putImageData(bgImg, 0, 0);

      // Clear thermal conduction heat layer
      hCtx.clearRect(0, 0, W, H);

      // =========================================================================
      // PASS 2: VOLUMETRIC 3D AIRFRAME + THERMAL CONDUCTION HEAT BUFFER
      // =========================================================================
      const isEngaged = curTrack?.engagementStatus === 'engaged';
      const isDropped = curTrack?.state === 'dropped';

      if (hasTrack && !isNightTv && !isSlewing) {
        const opticalRangeM = rangeM / curZoom;
        const angularScale = Math.max(0.24, Math.min(2.05, (1080 / rangeM) * Math.pow(curZoom, 0.82)));
        const pxPerUnit = angularScale * (curExp ? 33 : 20);

        const pointSourceWeight =
          curZoom >= 5.0
            ? 0.04
            : curZoom >= 2.5
            ? Math.max(0.06, Math.min(0.38, (opticalRangeM - 480) / 1350))
            : Math.max(0.14, Math.min(1.0, (opticalRangeM - 420) / 1100));
        const meshReveal =
          curZoom >= 5.0
            ? 1.0
            : curZoom >= 2.5
            ? Math.max(0.86, Math.min(1.0, (1950 - opticalRangeM) / 900))
            : Math.max(0.2, Math.min(1.0, (1820 - opticalRangeM) / 860));

        // Target sits at boresight + live motorized gimbal PID lag + high-zoom micro-vibration
        const targetX = cx + jitterX + gimbalLagXRef.current;
        const targetY = cy + jitterY + gimbalLagYRef.current;

        if (isEngaged || isDropped) {
          // Multi-stage kinetic kill thermal detonation & expanding white-hot shrapnel cloud
          const pulse = 0.88 + Math.sin(timeSec * 16) * 0.12;
          const blastR = Math.max(14, 24 * angularScale) * pulse;
          const drawBlast = (ctx2: CanvasRenderingContext2D, alphaMul: number) => {
            const g = ctx2.createRadialGradient(targetX, targetY, 1, targetX, targetY, blastR * 1.8);
            if (isTv) {
              g.addColorStop(0, `rgba(255,252,235,${alphaMul})`);
              g.addColorStop(0.32, `rgba(255,152,42,${0.9 * alphaMul})`);
              g.addColorStop(0.66, `rgba(110,48,28,${0.48 * alphaMul})`);
              g.addColorStop(1, 'rgba(0,0,0,0)');
            } else {
              g.addColorStop(0, `rgba(255,255,255,${alphaMul})`);
              g.addColorStop(0.42, `rgba(235,235,235,${0.78 * alphaMul})`);
              g.addColorStop(1, 'rgba(0,0,0,0)');
            }
            ctx2.fillStyle = g;
            ctx2.beginPath();
            ctx2.arc(targetX, targetY, blastR * 1.8, 0, Math.PI * 2);
            ctx2.fill();
          };
          drawBlast(sCtx, 0.96);
          if (!isTv) drawBlast(hCtx, 1.0);

          for (let i = 0; i < 14; i++) {
            const ang = (i / 14) * Math.PI * 2 + timeSec * 1.1;
            const dist = ((timeSec * 24 + i * 6.5) % 36) * (curExp ? 1.2 : 0.85);
            const sx = targetX + Math.cos(ang) * dist;
            const sy = targetY + Math.sin(ang) * dist + dist * 0.2;
            const rP = Math.max(1.0, 2.0 * (1 - dist / 40));
            sCtx.fillStyle = isTv ? '#ffdc96' : '#ffffff';
            sCtx.beginPath();
            sCtx.arc(sx, sy, rP, 0, Math.PI * 2);
            sCtx.fill();
            if (!isTv) {
              hCtx.fillStyle = 'rgba(255,255,255,0.85)';
              hCtx.beginPath();
              hCtx.arc(sx, sy, rP * 1.6, 0, Math.PI * 2);
              hCtx.fill();
            }
          }
        } else {
          // Real 3D aircraft attitude from live kinematics
          const bearingToBase = (targetBrg + 180) % 360;
          const rawAspectDeg =
            curTrack?.courseDeg !== undefined ? curTrack.courseDeg - bearingToBase : 26;
          const aspectRad = (rawAspectDeg * Math.PI) / 180;
          const closing = curTrack?.closingRateMps ?? -15;

          // RF Jammer control-disruption wobble on RF-guided aircraft (Fiber-Optic stays rock-steady!)
          const jamAffected = curEffector === 'jammer' && curAirframe !== 'fpv_fiber';
          const jamWobbleRoll = jamAffected ? Math.sin(timeSec * 19.5) * 0.42 : 0;
          const jamWobblePitch = jamAffected ? Math.cos(timeSec * 15.2) * 0.24 : 0;

          const modelYaw = aspectRad + Math.sin(timeSec * 0.85) * 0.07 + (jamAffected ? Math.sin(timeSec * 13) * 0.25 : 0);
          const basePitch =
            curAirframe === 'fpv_kamikaze' || curAirframe === 'fpv_fiber'
              ? 0.4 + (closing < -24 ? 0.16 : 0)
              : curAirframe === 'fixed_wing_recon' || curAirframe === 'decoy_drone'
              ? 0.2
              : 0.28;
          const modelPitch = basePitch + Math.min(0.32, (smoothElevRef.current * Math.PI) / 180) + jamWobblePitch;
          const modelRoll =
            Math.max(-0.62, Math.min(0.62, (turnRate / 34) * 0.5)) +
            Math.sin(timeSec * 1.7) * 0.04 +
            jamWobbleRoll;

          const prims = buildAirframeModel3D(curAirframe, timeSec);
          const camDist = 7.4;

          const project = (p: Vec3): { sx: number; sy: number; depth: number; scale: number } => {
            const r = rotatePoint3D(p, modelYaw, modelPitch, modelRoll);
            const depth = camDist - r.z;
            const persp = camDist / Math.max(1.8, depth);
            return {
              sx: targetX + r.x * pxPerUnit * persp,
              sy: targetY - r.y * pxPerUnit * persp,
              depth,
              scale: persp,
            };
          };

          const sorted = prims
            .map((prim) => {
              let avgZ = 0;
              if (prim.kind === 'line') {
                avgZ = (project(prim.a).depth + project(prim.b).depth) * 0.5;
              } else if (prim.kind === 'poly') {
                avgZ = prim.pts.reduce((acc, pt) => acc + project(pt).depth, 0) / prim.pts.length;
              } else {
                avgZ = project(prim.c).depth;
              }
              return { prim, avgZ };
            })
            .sort((a, b) => b.avgZ - a.avgZ);

          // Optical PSF diffraction softness + zoom autofocus hunting blur (NEVER crisp game vectors!)
          const mtfBlur =
            0.25 +
            (curEo.level === 'identify' ? 0.08 : curEo.level === 'recognize' ? 0.35 : 0.78) +
            (1 - transmittance) * 1.1 +
            focusLagRef.current * 2.0;

          sCtx.save();
          if (mtfBlur > 0.25) {
            sCtx.filter = `blur(${Math.min(3.4, mtfBlur).toFixed(2)}px)`;
          }
          sCtx.globalAlpha = Math.max(0.28, meshReveal);

          // Natural TV directional lighting helper
          const tvSkyR = curTod === 'dusk' ? 54 : 138;
          const tvSkyG = curTod === 'dusk' ? 58 : 152;
          const tvSkyB = curTod === 'dusk' ? 72 : 168;
          const tvGain = curTod === 'dusk' ? 0.78 : 1.02;

          const getFillStyle = (
            tempC: number,
            albedo: number,
            shade: number,
            rgbHint?: [number, number, number]
          ): string => {
            if (isTv) {
              const atten = Math.max(0.24, transmittance);
              const baseR = rgbHint ? rgbHint[0] : Math.round(albedo * 215);
              const baseG = rgbHint ? rgbHint[1] : Math.round(albedo * 218);
              const baseB = rgbHint ? rgbHint[2] : Math.round(albedo * 224);
              const lit = (0.36 + 0.64 * shade) * tvGain;
              const r = Math.round(tvSkyR * (1 - atten) + baseR * lit * atten);
              const g = Math.round(tvSkyG * (1 - atten) + baseG * lit * atten);
              const b = Math.round(tvSkyB * (1 - atten) + baseB * lit * atten);
              return `rgb(${r},${g},${b})`;
            }
            if (curPalette === 'nvg') {
              const radT = tempToRadiance255(tempC, ambientC, shade, transmittance);
              const opt = Math.round((28 + albedo * 198 * (0.45 + shade * 0.55)) * Math.max(0.3, transmittance));
              const v = Math.min(255, Math.round(opt * 0.64 + radT * 0.42));
              return `rgb(${v},${v},${v})`;
            }
            const v = tempToRadiance255(tempC, ambientC, shade, transmittance);
            return `rgb(${v},${v},${v})`;
          };

          for (const { prim } of sorted) {
            if (prim.kind === 'poly') {
              const projected = prim.pts.map(project);
              if (projected.length < 3) continue;
              const e1x = projected[1]!.sx - projected[0]!.sx;
              const e1y = projected[1]!.sy - projected[0]!.sy;
              const e2x = projected[2]!.sx - projected[0]!.sx;
              const e2y = projected[2]!.sy - projected[0]!.sy;
              const cross = e1x * e2y - e1y * e2x;
              const shade = Math.max(0.3, Math.min(1, 0.62 + Math.sign(cross) * 0.26));

              sCtx.beginPath();
              sCtx.moveTo(projected[0]!.sx, projected[0]!.sy);
              for (let i = 1; i < projected.length; i++) {
                sCtx.lineTo(projected[i]!.sx, projected[i]!.sy);
              }
              sCtx.closePath();
              // Pure volumetric shaded fill — ZERO cartoonish bright vector outlines!
              sCtx.fillStyle = getFillStyle(prim.tempC, prim.albedo, shade, prim.rgb);
              sCtx.fill();

              // Feed warm/hot polygon surfaces into the Gaussian thermal conduction buffer
              if (!isTv && prim.tempC > ambientC + 26) {
                const cxP = projected.reduce((s, p) => s + p.sx, 0) / projected.length;
                const cyP = projected.reduce((s, p) => s + p.sy, 0) / projected.length;
                const heatStrength = Math.min(1, (prim.tempC - ambientC - 22) / 95);
                const gr = Math.max(5, pxPerUnit * (0.42 + (prim.glow ?? 0.3) * 0.4));
                const gGrad = hCtx.createRadialGradient(cxP, cyP, 0.5, cxP, cyP, gr);
                gGrad.addColorStop(0, `rgba(255,255,255,${(0.75 * heatStrength).toFixed(2)})`);
                gGrad.addColorStop(1, 'rgba(255,255,255,0)');
                hCtx.fillStyle = gGrad;
                hCtx.beginPath();
                hCtx.arc(cxP, cyP, gr, 0, Math.PI * 2);
                hCtx.fill();
              }
            } else if (prim.kind === 'line') {
              const pa = project(prim.a);
              const pb = project(prim.b);
              sCtx.beginPath();
              sCtx.moveTo(pa.sx, pa.sy);
              sCtx.lineTo(pb.sx, pb.sy);
              sCtx.strokeStyle = getFillStyle(prim.tempC, prim.albedo, 0.74, prim.rgb);
              sCtx.lineWidth = Math.max(0.9, prim.width * angularScale * (curExp ? 0.7 : 0.5));
              sCtx.lineCap = 'round';
              sCtx.stroke();
            } else if (prim.kind === 'sphere') {
              const pc = project(prim.c);
              const radPx = Math.max(1.3, prim.r * pxPerUnit * pc.scale);
              if (prim.softPlume) {
                // Ultra-soft feathered translucent exhaust/smoke wisp (zero hard sphere outline!)
                const plumeR = radPx * 1.9;
                const pGrad = sCtx.createRadialGradient(pc.sx, pc.sy, 0.2, pc.sx, pc.sy, plumeR);
                const heatAlpha = Math.max(0.08, Math.min(0.42, ((prim.tempC - ambientC) / 140) * transmittance));
                if (isTv) {
                  pGrad.addColorStop(0, `rgba(175,180,186,${(heatAlpha * 0.65).toFixed(2)})`);
                  pGrad.addColorStop(1, 'rgba(175,180,186,0)');
                } else {
                  pGrad.addColorStop(0, `rgba(235,235,235,${heatAlpha.toFixed(2)})`);
                  pGrad.addColorStop(0.5, `rgba(195,195,195,${(heatAlpha * 0.4).toFixed(2)})`);
                  pGrad.addColorStop(1, 'rgba(160,160,160,0)');
                }
                sCtx.fillStyle = pGrad;
                sCtx.beginPath();
                sCtx.arc(pc.sx, pc.sy, plumeR, 0, Math.PI * 2);
                sCtx.fill();
              } else {
                // Soft shaded 3D sphere gradient (upper-left highlight -> ambient falloff)
                const fillGrad = sCtx.createRadialGradient(
                  pc.sx - radPx * 0.25,
                  pc.sy - radPx * 0.25,
                  radPx * 0.1,
                  pc.sx,
                  pc.sy,
                  radPx
                );
                fillGrad.addColorStop(0, getFillStyle(prim.tempC, prim.albedo, 1.0, prim.rgb));
                fillGrad.addColorStop(1, getFillStyle(prim.tempC - 8, prim.albedo * 0.78, 0.48, prim.rgb));
                sCtx.fillStyle = fillGrad;
                sCtx.beginPath();
                sCtx.arc(pc.sx, pc.sy, radPx, 0, Math.PI * 2);
                sCtx.fill();
              }

              // Feed hot motors, IC exhaust, and pyrotechnic flares into thermal diffusion buffer
              if ((!isTv && prim.tempC > ambientC + 20) || (isTv && prim.tempC > 220)) {
                const heatStrength = Math.min(1, (prim.tempC - ambientC - 16) / 80) * (prim.softPlume ? 0.42 : 1.0);
                const haloR = Math.max(4, radPx * (2.2 + (prim.glow ?? 0.5) * 1.35));
                const hGrad = hCtx.createRadialGradient(pc.sx, pc.sy, radPx * 0.2, pc.sx, pc.sy, haloR);
                const col = isTv ? '255,215,135' : '255,255,255';
                hGrad.addColorStop(0, `rgba(${col},${(0.88 * heatStrength * transmittance).toFixed(2)})`);
                hGrad.addColorStop(0.45, `rgba(${col},${(0.32 * heatStrength * transmittance).toFixed(2)})`);
                hGrad.addColorStop(1, `rgba(${col},0)`);
                hCtx.fillStyle = hGrad;
                hCtx.beginPath();
                hCtx.arc(pc.sx, pc.sy, haloR, 0, Math.PI * 2);
                hCtx.fill();
              }
            } else if (prim.kind === 'rotor') {
              // Subtle aerodynamic translucent motion-blurred prop disc (no hard vector wire ring!)
              const segments = 14;
              const ringPts: { sx: number; sy: number }[] = [];
              for (let k = 0; k < segments; k++) {
                const ang = (k / segments) * Math.PI * 2;
                ringPts.push(
                  project({
                    x: prim.c.x + Math.cos(ang) * prim.r,
                    y: prim.c.y,
                    z: prim.c.z + Math.sin(ang) * prim.r,
                  })
                );
              }
              sCtx.beginPath();
              sCtx.moveTo(ringPts[0]!.sx, ringPts[0]!.sy);
              for (let k = 1; k < ringPts.length; k++) sCtx.lineTo(ringPts[k]!.sx, ringPts[k]!.sy);
              sCtx.closePath();
              sCtx.fillStyle = isTv ? 'rgba(180,192,204,0.12)' : 'rgba(148,148,148,0.14)';
              sCtx.fill();

              // Soft motion-blurred strobing blade streaks
              const centerP = project(prim.c);
              for (let bl = 0; bl < 3; bl++) {
                const a = prim.spinPhase + (bl * Math.PI * 2) / 3;
                const tipP = project({
                  x: prim.c.x + Math.cos(a) * prim.r,
                  y: prim.c.y,
                  z: prim.c.z + Math.sin(a) * prim.r,
                });
                sCtx.beginPath();
                sCtx.moveTo(centerP.sx, centerP.sy);
                sCtx.lineTo(tipP.sx, tipP.sy);
                sCtx.strokeStyle = isTv ? 'rgba(195,205,214,0.22)' : 'rgba(175,175,175,0.22)';
                sCtx.lineWidth = Math.max(0.8, 1.3 * angularScale * 0.5);
                sCtx.stroke();
              }
            }
          }
          sCtx.restore();

          // Composite Gaussian-diffused thermal heat conduction & optical halation onto sensor buffer!
          sCtx.save();
          sCtx.filter = `blur(${(curExp ? 3.2 : 2.2).toFixed(1)}px)`;
          sCtx.globalCompositeOperation = 'screen';
          sCtx.globalAlpha = isTv ? 0.7 : 0.85;
          sCtx.drawImage(heatCanvas, 0, 0);
          sCtx.restore();

          // Long-range diffraction-limited point-source signature (realistic distant FLIR hot-spot!)
          if (pointSourceWeight > 0.08) {
            const beaconR = Math.max(6, 15 * Math.min(1.4, angularScale));
            const bGrad = sCtx.createRadialGradient(targetX, targetY, 0.5, targetX, targetY, beaconR);
            const col = isTv ? '220,228,236' : '255,255,255';
            bGrad.addColorStop(0, `rgba(${col},${(0.92 * pointSourceWeight * transmittance).toFixed(2)})`);
            bGrad.addColorStop(0.38, `rgba(${col},${(0.36 * pointSourceWeight * transmittance).toFixed(2)})`);
            bGrad.addColorStop(1, `rgba(${col},0)`);
            sCtx.fillStyle = bGrad;
            sCtx.beginPath();
            sCtx.arc(targetX, targetY, beaconR, 0, Math.PI * 2);
            sCtx.fill();
          }

          // Pulsed 1064nm Class-4 Laser Designator Spot Glint (brightly visible in NVG & see-spot FLIR!)
          if (curLaser && (curPalette === 'nvg' || isIrMode)) {
            const lsrPulse = 0.65 + 0.35 * Math.sin(timeSec * 42);
            const spotR = Math.max(3.5, 7.5 * lsrPulse);
            const lGrad = sCtx.createRadialGradient(targetX, targetY, 0.4, targetX, targetY, spotR * 2.1);
            lGrad.addColorStop(0, `rgba(255,255,255,${(0.95 * lsrPulse).toFixed(2)})`);
            lGrad.addColorStop(0.35, `rgba(240,255,245,${(0.45 * lsrPulse).toFixed(2)})`);
            lGrad.addColorStop(1, 'rgba(255,255,255,0)');
            sCtx.fillStyle = lGrad;
            sCtx.beginPath();
            sCtx.arc(targetX, targetY, spotR * 2.1, 0, Math.PI * 2);
            sCtx.fill();
          }

          // Live 30mm CIWS HEI-T Incandescent Tracer Stream streaking upward into target!
          if (curEffector === 'gun') {
            for (let tr = 0; tr < 4; tr++) {
              const prog = (timeSec * 4.8 + tr * 0.25) % 1;
              const startX = W * (0.42 + (tr % 2) * 0.16);
              const startY = H * 1.04;
              const xHead = startX + (targetX - startX) * prog;
              const yHead = startY + (targetY - startY) * prog;
              const tailProg = Math.max(0, prog - 0.18);
              const xTail = startX + (targetX - startX) * tailProg;
              const yTail = startY + (targetY - startY) * tailProg;

              sCtx.save();
              sCtx.strokeStyle = isTv ? 'rgba(255, 226, 130, 0.94)' : 'rgba(255, 255, 255, 0.96)';
              sCtx.lineWidth = Math.max(1.2, (1 - prog * 0.5) * 2.4);
              sCtx.lineCap = 'round';
              sCtx.beginPath();
              sCtx.moveTo(xTail, yTail);
              sCtx.lineTo(xHead, yHead);
              sCtx.stroke();
              sCtx.restore();
            }
          }
        }
      }

      // Live Directional RF Jammer EW Interference Horizontal Sync-Tear Bands
      if (curEffector === 'jammer' && !isNightTv) {
        sCtx.save();
        for (let b = 0; b < 5; b++) {
          const bandY = ((timeSec * 92 + b * 41) % 100) * 0.01 * H;
          sCtx.fillStyle = isTv ? 'rgba(245, 158, 11, 0.11)' : 'rgba(255, 255, 255, 0.12)';
          sCtx.fillRect(0, bandY, W, 1.8);
        }
        sCtx.restore();
      }

      // Weather streaks (rain) & atmospheric fog veiling directly inside sensor buffer
      if (curWeather === 'rain' && !isNightTv) {
        sCtx.strokeStyle = isTv ? 'rgba(210,224,238,0.2)' : 'rgba(180,180,180,0.18)';
        sCtx.lineWidth = 0.85;
        for (const p of rainDrops) {
          const px = ((p.x + timeSec * 0.15) % 1) * W;
          const py = ((p.y + timeSec * p.speed * 1.55) % 1) * H;
          sCtx.beginPath();
          sCtx.moveTo(px, py);
          sCtx.lineTo(px - 2.6, py + p.len * H);
          sCtx.stroke();
        }
      } else if (curWeather === 'fog' || curWeather === 'haze') {
        const fogAlpha = curWeather === 'fog' ? (isTv ? 0.34 : 0.16) : 0.11;
        sCtx.fillStyle = isTv ? `rgba(148,162,174,${fogAlpha})` : `rgba(88,88,88,${fogAlpha})`;
        sCtx.fillRect(0, 0, W, H);
      }

      if (isSlewing) {
        sCtx.fillStyle = 'rgba(255,255,255,0.08)';
        for (let s = 0; s < 14; s++) {
          const sy = ((s * 67 + Math.floor(timeSec * 120)) % 100) * 0.01 * H;
          sCtx.fillRect(0, sy, W, 1.2);
        }
      }

      // =========================================================================
      // PASS 3: PER-PIXEL SENSOR LUT, FPN, HEAT-MIRAGE, CHROMATIC ABERRATION & NOISE
      // =========================================================================
      const frame = sCtx.getImageData(0, 0, W, H);
      const px = frame.data;
      copyBuf.set(px);

      const lut =
        curPalette === 'whot'
          ? LUT_WHOT
          : curPalette === 'bhot'
          ? LUT_BHOT
          : curPalette === 'iron'
          ? LUT_IRON
          : LUT_NVG;

      let noiseSeed = ((Math.floor(now * 0.045) * 1664525 + 1013904223) >>> 0);
      const noiseAmp = isNightTv
        ? 18
        : curPalette === 'nvg'
        ? 22
        : isIrMode
        ? 11
        : 6.5;

      const invCx = 1 / cx;
      const invCy = 1 / cy;

      for (let y = 0; y < H; y++) {
        const dyNorm = (y - cy) * invCy;
        const dy2 = dyNorm * dyNorm;
        // Subtle atmospheric horizon heat-mirage sinusoidal horizontal shimmer
        const distHor = Math.abs(y - horizonY);
        const mirageShift =
          distHor < 14 && !isNightTv
            ? Math.round(Math.sin(y * 0.85 + timeSec * 11.5) * (1 - distHor / 14) * 1.4)
            : 0;
        const scanMul = (y & 1) === 0 ? 1.0 : 0.945;

        for (let x = 0; x < W; x++) {
          const sx = Math.max(0, Math.min(W - 1, x + mirageShift));
          const srcIdx = (y * W + sx) * 4;
          const dstIdx = (y * W + x) * 4;

          noiseSeed = (Math.imul(noiseSeed, 1664525) + 1013904223) >>> 0;
          const n = (((noiseSeed >>> 24) & 0xff) * (1 / 255) - 0.5) * 2 * noiseAmp;

          const dxNorm = (x - cx) * invCx;
          const r2 = dxNorm * dxNorm + dy2;

          if (isTv) {
            // Telephoto lateral chromatic aberration (subtle R/B optical shift near outer edges)
            const caShift = r2 > 0.25 ? Math.round(dxNorm * 1.15) : 0;
            const rx = Math.max(0, Math.min(W - 1, sx + caShift));
            const bx = Math.max(0, Math.min(W - 1, sx - caShift));
            const rVal = copyBuf[(y * W + rx) * 4]!;
            const gVal = copyBuf[srcIdx + 1]!;
            const bVal = copyBuf[(y * W + bx) * 4 + 2]!;

            const vig = Math.max(0.45, 1 - r2 * 0.26) * scanMul;
            px[dstIdx] = Math.max(0, Math.min(255, (rVal + n) * vig));
            px[dstIdx + 1] = Math.max(0, Math.min(255, (gVal + n) * vig));
            px[dstIdx + 2] = Math.max(0, Math.min(255, (bVal + n) * vig));
          } else {
            // Radiometric / Image Intensifier LUT mapping + FPN vertical column bias
            const baseLuma = copyBuf[srcIdx]!;
            const fpn = isIrMode ? fpnCols[x]! : 0;
            const rawLuma = Math.max(0, Math.min(255, Math.round(baseLuma + fpn + n)));
            const lIdx = rawLuma * 3;

            let r = lut[lIdx]!;
            let g = lut[lIdx + 1]!;
            let b = lut[lIdx + 2]!;

            // Authentic optical tube circular aperture mask in Gen-3 NVG vs subtle lens vignette in LWIR
            if (curPalette === 'nvg') {
              const tubeR = Math.sqrt(dxNorm * dxNorm * 1.45 + dy2);
              const tubeMask =
                tubeR < 0.76 ? 1.0 : tubeR < 1.04 ? Math.max(0.06, 1 - (tubeR - 0.76) / 0.28) : 0.05;
              const m = tubeMask * scanMul;
              r *= m;
              g *= m;
              b *= m;
            } else {
              const vig = Math.max(0.58, 1 - r2 * 0.2) * scanMul;
              r *= vig;
              g *= vig;
              b *= vig;
            }

            px[dstIdx] = r;
            px[dstIdx + 1] = g;
            px[dstIdx + 2] = b;
          }
          px[dstIdx + 3] = 255;
        }
      }

      // Inject 10 realistic microbolometer warm/dead sensor pixels in LWIR modes
      if (isIrMode) {
        for (const dp of deadPixels) {
          const i = (dp.y * W + dp.x) * 4;
          const shift = curPalette === 'bhot' ? -dp.bias : dp.bias;
          px[i] = Math.max(0, Math.min(255, px[i]! + shift));
          px[i + 1] = Math.max(0, Math.min(255, px[i + 1]! + shift));
          px[i + 2] = Math.max(0, Math.min(255, px[i + 2]! + shift));
        }
      }

      sCtx.putImageData(frame, 0, 0);

      // =========================================================================
      // PASS 4: BLIT NATIVE SENSOR BUFFER TO DISPLAY VIEWPORT + NUC SHUTTER CYCLE
      // =========================================================================
      const outW = canvas.width;
      const outH = canvas.height;
      outCtx.imageSmoothingEnabled = true;
      outCtx.imageSmoothingQuality = 'high';
      outCtx.drawImage(sceneCanvas, 0, 0, outW, outH);

      // Mechanical NUC shutter calibration flash (215ms authentic FLIR flag closure)
      if (now < nucUntilRef.current) {
        const rem = (nucUntilRef.current - now) / 215;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        outCtx.fillStyle =
          curPalette === 'bhot'
            ? `rgba(178,186,194,${(0.76 * rem).toFixed(2)})`
            : `rgba(20,24,30,${(0.84 * rem).toFixed(2)})`;
        outCtx.fillRect(0, 0, outW, outH);
        outCtx.fillStyle = curPalette === 'bhot' ? '#101418' : '#4ade80';
        outCtx.font = `700 ${Math.round(10.5 * dpr)}px ui-monospace, monospace`;
        outCtx.textAlign = 'center';
        outCtx.fillText('NUC // SHUTTER CALIBRATING', outW * 0.5, outH * 0.5 + 4 * dpr);
      }

      rafId = window.requestAnimationFrame(drawFrame);
    };

    rafId = window.requestAnimationFrame(drawFrame);
    return () => {
      window.cancelAnimationFrame(rafId);
      ro?.disconnect();
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-label={`Live 3D ${palette.toUpperCase()} optical feed`}
      style={{
        position: 'absolute',
        inset: 0,
        width: '100%',
        height: '100%',
        display: 'block',
      }}
    />
  );
}
