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
  strokeWidth?: number;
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

// Fast deterministic PRNG for real-time optical noise & rain particles (UI-only, zero sim impact)
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Maps physical surface temperature (ambient ~18°C to flare ~340°C) or optical albedo
 * into calibrated sensor RGB for each military imaging channel.
 */
function sampleRadiometricColor(
  palette: FlirPalette,
  tempC: number,
  albedo: number,
  ambientC: number,
  shade: number,
  transmittance: number,
  timeOfDay: TimeOfDay,
  rgbHint?: [number, number, number]
): [number, number, number] {
  // Normalized thermal excess above ambient (0 = cold sky/ambient, 1 = blazing hot motor/exhaust)
  const deltaT = Math.max(0, tempC - ambientC);
  // Non-linear AGC radiometric compression so both warm LiPo (40-60°C) and hot motors (85°C+) read cleanly
  const thermalNorm = Math.min(1, Math.pow(deltaT / 78, 0.72));
  // Attenuate signal toward atmospheric background by Beer-Lambert transmittance
  const atten = Math.max(0.18, Math.min(1, transmittance));

  if (palette === 'whot') {
    const bg = 24;
    const raw = 38 + thermalNorm * 217 * (0.78 + shade * 0.22);
    const v = Math.round(bg + (raw - bg) * atten);
    return [v, Math.min(255, v + 3), Math.min(255, v + 6)];
  }

  if (palette === 'bhot') {
    const bg = 188;
    const raw = 172 - thermalNorm * 164 * (0.8 + shade * 0.2);
    const v = Math.round(bg + (raw - bg) * atten);
    return [Math.max(8, v - 2), Math.max(8, v), Math.max(10, v + 4)];
  }

  if (palette === 'iron') {
    // True FLIR Ironbow LUT: deep indigo (0) -> violet (0.25) -> crimson (0.5) -> amber/gold (0.78) -> white-hot (1.0)
    const t = Math.max(0, Math.min(1, thermalNorm * atten + 0.08 * (1 - atten)));
    let r = 0;
    let g = 0;
    let b = 0;
    if (t < 0.25) {
      const k = t / 0.25;
      r = 16 + k * 76;
      g = 12 + k * 14;
      b = 58 + k * 82;
    } else if (t < 0.52) {
      const k = (t - 0.25) / 0.27;
      r = 92 + k * 124;
      g = 26 + k * 34;
      b = 140 - k * 66;
    } else if (t < 0.8) {
      const k = (t - 0.52) / 0.28;
      r = 216 + k * 38;
      g = 60 + k * 136;
      b = 74 - k * 56;
    } else {
      const k = (t - 0.8) / 0.2;
      r = 254;
      g = 196 + k * 59;
      b = 18 + k * 234;
    }
    return [Math.round(r), Math.round(g), Math.round(b)];
  }

  if (palette === 'nvg') {
    // Gen-3 P43 Phosphor Green Image Intensifier (amplifies optical albedo + subtle IR glint)
    const bgG = 28;
    const signal = Math.min(1, albedo * 0.62 + thermalNorm * 0.48) * (0.65 + shade * 0.35);
    const g = Math.round(bgG + signal * 222 * atten);
    const r = Math.round(g * (signal > 0.78 ? 0.65 : 0.26));
    const b = Math.round(g * (signal > 0.78 ? 0.55 : 0.22));
    return [r, g, b];
  }

  // Daylight / Dusk EO-TV Optical Channel (realistic atmospheric veiling glare + directional sun shading)
  const skyR = timeOfDay === 'night' ? 10 : timeOfDay === 'dusk' ? 42 : 128;
  const skyG = timeOfDay === 'night' ? 12 : timeOfDay === 'dusk' ? 48 : 142;
  const skyB = timeOfDay === 'night' ? 16 : timeOfDay === 'dusk' ? 62 : 158;
  const lightGain = timeOfDay === 'night' ? 0.16 : timeOfDay === 'dusk' ? 0.72 : 1.0;

  const baseR = rgbHint ? rgbHint[0] : Math.round(albedo * 225);
  const baseG = rgbHint ? rgbHint[1] : Math.round(albedo * 228);
  const baseB = rgbHint ? rgbHint[2] : Math.round(albedo * 232);

  const lit = (0.34 + 0.66 * shade) * lightGain;
  const r = Math.round(skyR * (1 - atten) + baseR * lit * atten);
  const g = Math.round(skyG * (1 - atten) + baseG * lit * atten);
  const b = Math.round(skyB * (1 - atten) + baseB * lit * atten);
  return [r, g, b];
}

function rotatePoint3D(p: Vec3, yaw: number, pitch: number, roll: number): Vec3 {
  // Roll (around Z / nose axis)
  const cr = Math.cos(roll);
  const sr = Math.sin(roll);
  const x1 = p.x * cr - p.y * sr;
  const y1 = p.x * sr + p.y * cr;
  const z1 = p.z;

  // Pitch (around X axis)
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const y2 = y1 * cp - z1 * sp;
  const z2 = y1 * sp + z1 * cp;
  const x2 = x1;

  // Yaw (around Y / vertical axis)
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const x3 = x2 * cy + z2 * sy;
  const z3 = -x2 * sy + z2 * cy;
  const y3 = y2;

  return { x: x3, y: y3, z: z3 };
}

/**
 * Constructs physically grounded 3D airframe geometry with real per-component
 * surface temperatures (°C) and visual albedos.
 * Coordinate convention in model space:
 *   +Z = forward nose, +Y = up, +X = right wing/arm
 */
function buildAirframeModel3D(airframe: string, timeSec: number): Primitive3D[] {
  const prims: Primitive3D[] = [];
  const spin = timeSec * 28;

  if (airframe === 'fpv_kamikaze' || airframe === 'fpv_fiber') {
    const isFiber = airframe === 'fpv_fiber';
    // Swept carbon-fiber X-frame arms (tapered dual-spar look, matte charcoal carbon)
    const armTips: Vec3[] = [
      { x: -1.12, y: 0.06, z: 0.92 },
      { x: 1.12, y: 0.06, z: 0.92 },
      { x: -1.04, y: 0.02, z: -0.9 },
      { x: 1.04, y: 0.02, z: -0.9 },
    ];
    for (const tip of armTips) {
      // Tapered carbon arm polygon (much sharper than a plain stick line)
      const perpX = -tip.z * 0.065;
      const perpZ = tip.x * 0.065;
      prims.push({
        kind: 'poly',
        pts: [
          { x: perpX * 1.4, y: 0.02, z: perpZ * 1.4 },
          { x: tip.x + perpX * 0.7, y: tip.y, z: tip.z + perpZ * 0.7 },
          { x: tip.x - perpX * 0.7, y: tip.y, z: tip.z - perpZ * 0.7 },
          { x: -perpX * 1.4, y: 0.02, z: -perpZ * 1.4 },
        ],
        tempC: 29,
        albedo: 0.22,
        rgb: [36, 40, 46],
        strokeWidth: 0.6,
      });
      // Gunmetal anodized brushless motor stator bell (dark titanium in TV; 88°C hot core in FLIR!)
      prims.push({
        kind: 'sphere',
        c: { x: tip.x, y: tip.y + 0.07, z: tip.z },
        r: 0.115,
        tempC: 92,
        albedo: 0.34,
        rgb: [64, 70, 78],
        glow: 1.15,
      });
      // Translucent high-RPM 5-inch tri-blade rotor blur disc
      prims.push({
        kind: 'rotor',
        c: { x: tip.x, y: tip.y + 0.14, z: tip.z },
        r: 0.56,
        spinPhase: spin + tip.x * 2,
        tempC: 33,
        albedo: 0.5,
      });
    }

    // Layered carbon chassis lower + upper deck with standoffs
    prims.push({
      kind: 'poly',
      pts: [
        { x: -0.26, y: -0.02, z: 0.68 },
        { x: 0.26, y: -0.02, z: 0.68 },
        { x: 0.22, y: -0.02, z: -0.76 },
        { x: -0.22, y: -0.02, z: -0.76 },
      ],
      tempC: 38,
      albedo: 0.2,
      rgb: [32, 36, 42],
    });
    // Top-mounted 6S LiPo battery brick (volumetric top + side bevel; 66°C thermal core)
    prims.push({
      kind: 'poly',
      pts: [
        { x: -0.21, y: 0.26, z: 0.34 },
        { x: 0.21, y: 0.26, z: 0.34 },
        { x: 0.21, y: 0.26, z: -0.46 },
        { x: -0.21, y: 0.26, z: -0.46 },
      ],
      tempC: 68,
      albedo: 0.3,
      rgb: [52, 58, 68],
      glow: 0.65,
    });
    prims.push({
      kind: 'poly',
      pts: [
        { x: -0.21, y: 0.26, z: 0.34 },
        { x: 0.21, y: 0.26, z: 0.34 },
        { x: 0.21, y: 0.04, z: 0.34 },
        { x: -0.21, y: 0.04, z: 0.34 },
      ],
      tempC: 62,
      albedo: 0.24,
      rgb: [42, 46, 54],
    });

    // Underslung PG-7V Shaped-Charge Warhead (military olive-drab steel cone + collar + piezo fuze)
    prims.push({
      kind: 'poly',
      pts: [
        { x: 0, y: -0.19, z: 1.46 },
        { x: 0.25, y: -0.22, z: 0.64 },
        { x: 0.14, y: -0.22, z: -0.22 },
        { x: -0.14, y: -0.22, z: -0.22 },
        { x: -0.25, y: -0.22, z: 0.64 },
      ],
      tempC: 25,
      albedo: 0.36,
      rgb: [76, 86, 66],
      strokeWidth: 0.9,
    });
    prims.push({
      kind: 'line',
      a: { x: 0, y: -0.19, z: 1.46 },
      b: { x: 0, y: -0.19, z: 1.86 },
      width: 1.8,
      tempC: 24,
      albedo: 0.68,
      rgb: [168, 158, 128],
    });
    // Forward FPV camera lens housing + VTX RF hotspot
    prims.push({
      kind: 'sphere',
      c: { x: 0, y: 0.12, z: 0.58 },
      r: 0.095,
      tempC: isFiber ? 42 : 78,
      albedo: 0.28,
      rgb: [48, 54, 62],
      glow: isFiber ? 0.28 : 0.85,
    });

    if (!isFiber) {
      // Rear VTX antenna mast (matte black coax + small stubby cap)
      prims.push({
        kind: 'line',
        a: { x: 0, y: 0.08, z: -0.72 },
        b: { x: 0, y: 0.52, z: -1.04 },
        width: 1.3,
        tempC: 30,
        albedo: 0.4,
        rgb: [68, 72, 78],
      });
      prims.push({
        kind: 'sphere',
        c: { x: 0, y: 0.54, z: -1.06 },
        r: 0.075,
        tempC: 48,
        albedo: 0.45,
        rgb: [88, 94, 102],
      });
    } else {
      // Underslung cylindrical fiber-optic spool canister + live swaying glass filament
      prims.push({
        kind: 'poly',
        pts: [
          { x: -0.22, y: -0.44, z: -0.08 },
          { x: 0.22, y: -0.44, z: -0.08 },
          { x: 0.22, y: -0.44, z: -0.88 },
          { x: -0.22, y: -0.44, z: -0.88 },
        ],
        tempC: 31,
        albedo: 0.56,
        rgb: [116, 126, 138],
      });
      let prev: Vec3 = { x: 0, y: -0.44, z: -0.88 };
      for (let s = 1; s <= 5; s++) {
        const next: Vec3 = {
          x: Math.sin(timeSec * 4.5 + s * 0.9) * 0.14 * s,
          y: -0.44 - s * 0.22 + Math.cos(timeSec * 3.8 + s) * 0.06,
          z: -0.88 - s * 0.44,
        };
        prims.push({
          kind: 'line',
          a: prev,
          b: next,
          width: 1.0,
          tempC: 22,
          albedo: 0.8,
          rgb: [196, 214, 228],
        });
        prev = next;
      }
    }
    return prims;
  }

  if (airframe === 'commercial_quad' || airframe === 'multirotor') {
    // Sleek light-gray Mavic/Matrice fuselage
    prims.push({
      kind: 'poly',
      pts: [
        { x: 0, y: 0.14, z: 0.88 },
        { x: 0.36, y: 0.1, z: 0.35 },
        { x: 0.3, y: 0.06, z: -0.78 },
        { x: -0.3, y: 0.06, z: -0.78 },
        { x: -0.36, y: 0.1, z: 0.35 },
      ],
      tempC: 36,
      albedo: 0.82,
      rgb: [204, 210, 218],
    });
    // Warm battery top deck
    prims.push({
      kind: 'sphere',
      c: { x: 0, y: 0.14, z: -0.05 },
      r: 0.28,
      tempC: 48,
      albedo: 0.72,
      rgb: [176, 182, 190],
      glow: 0.35,
    });
    // Wide symmetric landing skids (classic civilian visual cue!)
    for (const side of [-1, 1]) {
      prims.push({
        kind: 'line',
        a: { x: side * 0.28, y: 0, z: 0.25 },
        b: { x: side * 0.52, y: -0.62, z: 0.25 },
        width: 1.8,
        tempC: 21,
        albedo: 0.75,
        rgb: [180, 186, 194],
      });
      prims.push({
        kind: 'line',
        a: { x: side * 0.28, y: 0, z: -0.32 },
        b: { x: side * 0.52, y: -0.62, z: -0.32 },
        width: 1.8,
        tempC: 21,
        albedo: 0.75,
        rgb: [180, 186, 194],
      });
      prims.push({
        kind: 'line',
        a: { x: side * 0.52, y: -0.62, z: 0.58 },
        b: { x: side * 0.52, y: -0.62, z: -0.62 },
        width: 2.2,
        tempC: 20,
        albedo: 0.78,
        rgb: [190, 196, 204],
      });
    }
    // Underslung spherical camera gimbal ball
    prims.push({
      kind: 'sphere',
      c: { x: 0, y: -0.24, z: 0.58 },
      r: 0.17,
      tempC: 32,
      albedo: 0.25,
      rgb: [42, 48, 56],
    });
    // 4 outstretched folding booms + moderate-temp brushless motors + wide rotors
    const tips: Vec3[] = [
      { x: -1.35, y: 0.15, z: 0.85 },
      { x: 1.35, y: 0.15, z: 0.85 },
      { x: -1.25, y: 0.08, z: -0.82 },
      { x: 1.25, y: 0.08, z: -0.82 },
    ];
    for (const tip of tips) {
      prims.push({
        kind: 'line',
        a: { x: Math.sign(tip.x) * 0.28, y: 0.08, z: Math.sign(tip.z) * 0.3 },
        b: tip,
        width: 2.8,
        tempC: 26,
        albedo: 0.78,
        rgb: [194, 200, 208],
      });
      prims.push({
        kind: 'sphere',
        c: { x: tip.x, y: tip.y + 0.06, z: tip.z },
        r: 0.15,
        tempC: 54,
        albedo: 0.5,
        rgb: [95, 102, 112],
        glow: 0.45,
      });
      prims.push({
        kind: 'rotor',
        c: { x: tip.x, y: tip.y + 0.15, z: tip.z },
        r: 0.68,
        spinPhase: spin * 0.75 + tip.x,
        tempC: 26,
        albedo: 0.65,
      });
    }
    return prims;
  }

  if (airframe === 'fixed_wing_recon' || airframe === 'fixed_wing') {
    // High-aspect straight tapered reconnaissance wings (Orlan-10 / Supercam profile)
    prims.push({
      kind: 'poly',
      pts: [
        { x: -2.45, y: 0.14, z: 0.18 },
        { x: -2.35, y: 0.14, z: -0.18 },
        { x: 0, y: 0.08, z: -0.34 },
        { x: 2.35, y: 0.14, z: -0.18 },
        { x: 2.45, y: 0.14, z: 0.18 },
        { x: 0, y: 0.1, z: 0.36 },
      ],
      tempC: 24,
      albedo: 0.76,
      rgb: [184, 192, 198],
    });
    // Wingtip winglets
    for (const side of [-1, 1]) {
      prims.push({
        kind: 'line',
        a: { x: side * 2.42, y: 0.14, z: 0.14 },
        b: { x: side * 2.52, y: 0.46, z: -0.12 },
        width: 2.2,
        tempC: 22,
        albedo: 0.72,
      });
    }
    // Aerodynamic fuselage
    prims.push({
      kind: 'poly',
      pts: [
        { x: 0, y: 0.02, z: 1.55 },
        { x: 0.22, y: 0.04, z: 0.55 },
        { x: 0.18, y: 0.02, z: -1.35 },
        { x: 0, y: 0.04, z: -1.62 },
        { x: -0.18, y: 0.02, z: -1.35 },
        { x: -0.22, y: 0.04, z: 0.55 },
      ],
      tempC: 36,
      albedo: 0.72,
      rgb: [168, 176, 184],
    });
    // V-Tail empennage
    for (const side of [-1, 1]) {
      prims.push({
        kind: 'poly',
        pts: [
          { x: 0, y: 0.04, z: -1.25 },
          { x: side * 0.78, y: 0.48, z: -1.52 },
          { x: side * 0.68, y: 0.44, z: -1.72 },
          { x: 0, y: 0.04, z: -1.58 },
        ],
        tempC: 23,
        albedo: 0.74,
        rgb: [176, 184, 192],
      });
    }
    // Belly EO/IR Recon Gimbal Turret
    prims.push({
      kind: 'sphere',
      c: { x: 0, y: -0.24, z: 0.42 },
      r: 0.19,
      tempC: 34,
      albedo: 0.2,
      rgb: [36, 42, 50],
    });
    // Nose IC Engine Cylinder + Blazing Thermal Exhaust Plume (165°C!)
    prims.push({
      kind: 'sphere',
      c: { x: 0, y: 0.02, z: 1.32 },
      r: 0.22,
      tempC: 165,
      albedo: 0.5,
      rgb: [220, 125, 65],
      glow: 1.5,
    });
    prims.push({
      kind: 'rotor',
      c: { x: 0, y: 0.02, z: 1.62 },
      r: 0.55,
      spinPhase: spin * 1.2,
      tempC: 32,
      albedo: 0.55,
    });
    // Hot exhaust plume trail
    for (let i = 1; i <= 3; i++) {
      prims.push({
        kind: 'sphere',
        c: {
          x: Math.sin(timeSec * 9 + i) * 0.06,
          y: -0.14 + Math.cos(timeSec * 8 + i) * 0.05,
          z: 0.85 - i * 0.45,
        },
        r: 0.14 + i * 0.05,
        tempC: 115 - i * 24,
        albedo: 0.15,
        glow: 1.1 - i * 0.25,
      });
    }
    return prims;
  }

  if (airframe === 'decoy_drone') {
    // Cropped-delta foam/composite flying-wing lure
    prims.push({
      kind: 'poly',
      pts: [
        { x: 0, y: 0.04, z: 1.38 },
        { x: 1.62, y: 0.0, z: -0.62 },
        { x: 1.32, y: 0.0, z: -0.92 },
        { x: 0, y: 0.06, z: -0.52 },
        { x: -1.32, y: 0.0, z: -0.92 },
        { x: -1.62, y: 0.0, z: -0.62 },
      ],
      tempC: 27,
      albedo: 0.62,
      rgb: [152, 156, 146],
    });
    // Vertical wingtip stabilizer fins
    for (const side of [-1, 1]) {
      prims.push({
        kind: 'poly',
        pts: [
          { x: side * 1.48, y: 0.0, z: -0.45 },
          { x: side * 1.54, y: 0.46, z: -0.82 },
          { x: side * 1.48, y: 0.0, z: -0.92 },
        ],
        tempC: 24,
        albedo: 0.58,
      });
    }
    // Metallic Luneburg radar-augmenting lens bulge on center fuselage (cool metallic reflection)
    prims.push({
      kind: 'sphere',
      c: { x: 0, y: 0.18, z: 0.12 },
      r: 0.34,
      tempC: 22,
      albedo: 0.94,
      rgb: [215, 222, 232],
    });
    // Blazing Rear Pyrotechnic IR Decoy Flare (340°C extreme bloom!)
    const flarePulse = 1 + Math.sin(timeSec * 19) * 0.16;
    prims.push({
      kind: 'sphere',
      c: { x: 0, y: 0.02, z: -0.78 },
      r: 0.32 * flarePulse,
      tempC: 340,
      albedo: 1.0,
      rgb: [255, 232, 140],
      glow: 2.3,
    });
    return prims;
  }

  if (airframe === 'bird') {
    // Articulated 3D flapping raptor/waterfowl wings with realistic flap + brief glide cadence
    const cycle = timeSec * 4.6;
    const flapRaw = Math.sin(cycle);
    const wingElev = flapRaw * 0.72;
    const tipLag = Math.sin(cycle - 0.55) * 0.95;

    // Streamlined warm biological torso (39°C core)
    prims.push({
      kind: 'poly',
      pts: [
        { x: 0, y: 0.08, z: 0.92 }, // beak
        { x: 0.18, y: 0.05, z: 0.35 },
        { x: 0.22, y: 0.0, z: -0.15 },
        { x: 0.12, y: 0.0, z: -0.68 },
        { x: -0.12, y: 0.0, z: -0.68 },
        { x: -0.22, y: 0.0, z: -0.15 },
        { x: -0.18, y: 0.05, z: 0.35 },
      ],
      tempC: 39,
      albedo: 0.34,
      rgb: [94, 86, 78],
      glow: 0.28,
    });
    // Fanned tail feathers (cool)
    prims.push({
      kind: 'poly',
      pts: [
        { x: 0.1, y: 0.0, z: -0.62 },
        { x: 0.36, y: -0.04, z: -1.08 },
        { x: 0, y: -0.02, z: -0.96 },
        { x: -0.36, y: -0.04, z: -1.08 },
        { x: -0.1, y: 0.0, z: -0.62 },
      ],
      tempC: 24,
      albedo: 0.3,
      rgb: [78, 72, 66],
    });
    // Articulated left & right wings (inner humerus + swept outer primary feathers)
    for (const side of [-1, 1]) {
      const elbow: Vec3 = { x: side * 0.92, y: wingElev * 0.65, z: 0.24 };
      const tip: Vec3 = { x: side * 1.98, y: tipLag, z: -0.12 };
      const trailMid: Vec3 = { x: side * 0.85, y: wingElev * 0.45 - 0.08, z: -0.34 };
      prims.push({
        kind: 'poly',
        pts: [
          { x: side * 0.16, y: 0.04, z: 0.34 },
          elbow,
          trailMid,
          { x: side * 0.16, y: -0.02, z: -0.36 },
        ],
        tempC: 34,
        albedo: 0.36,
        rgb: [104, 96, 88],
      });
      prims.push({
        kind: 'poly',
        pts: [elbow, tip, { x: side * 1.55, y: tipLag * 0.8 - 0.05, z: -0.38 }, trailMid],
        tempC: 23,
        albedo: 0.28,
        rgb: [72, 66, 62],
      });
    }
    return prims;
  }

  // Clutter / environmental false return: turbulent drifting pockets
  for (let i = 0; i < 6; i++) {
    const a = timeSec * 1.1 + i * 1.05;
    prims.push({
      kind: 'sphere',
      c: {
        x: Math.cos(a) * 0.72,
        y: Math.sin(a * 1.3) * 0.38,
        z: Math.sin(a * 0.7) * 0.5,
      },
      r: 0.18 + (i % 3) * 0.06,
      tempC: 24 + (i % 2) * 4,
      albedo: 0.35,
      glow: 0.2,
    });
  }
  return prims;
}

export function FlirOpticsCanvas({
  eo,
  track,
  airframe,
  palette,
  zoom,
  timeOfDay,
  weather,
  nucTriggerCount,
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
    isExpanded,
  });
  propsRef.current = { eo, track, airframe, palette, zoom, timeOfDay, weather, isExpanded };

  const nucUntilRef = useRef<number>(0);
  const prevZoomRef = useRef<number>(zoom);
  const focusLagRef = useRef<number>(0);
  const smoothAzmRef = useRef<number>(track?.bearingDeg ?? 0);
  const smoothElevRef = useRef<number>(4);
  const prevCourseRef = useRef<number | undefined>(track?.courseDeg);
  const smoothTurnRateRef = useRef<number>(0);

  useEffect(() => {
    if (nucTriggerCount > 0) {
      nucUntilRef.current = performance.now() + 210;
    }
  }, [nucTriggerCount]);

  useEffect(() => {
    if (prevZoomRef.current !== zoom) {
      prevZoomRef.current = zoom;
      // Trigger realistic motorized telephoto lens focus-hunting pulse
      focusLagRef.current = 1.0;
    }
  }, [zoom]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Pre-generate static FPN microbolometer column bias & rain/star seeds
    const prng = mulberry32(421337);
    const fpnCols = Array.from({ length: 160 }, () => (prng() - 0.5) * 14);
    const particles = Array.from({ length: 65 }, () => ({
      x: prng(),
      y: prng(),
      speed: 0.5 + prng() * 1.1,
      len: 0.03 + prng() * 0.06,
    }));

    // Offscreen low-res microbolometer noise tile for fast, authentic sensor grain
    const noiseCanvas = document.createElement('canvas');
    noiseCanvas.width = 128;
    noiseCanvas.height = 72;
    const noiseCtx = noiseCanvas.getContext('2d');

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
        isExpanded: curExp,
      } = propsRef.current;

      const W = canvas.width;
      const H = canvas.height;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const cx = W * 0.5;
      const cy = H * 0.5;

      const isLocked = curEo.state === 'locked';
      const isSlewing = curEo.state === 'slewing';
      const hasTrack = Boolean(curTrack) || isLocked;
      const isNightTv = curPalette === 'tv' && curTod === 'night';

      const rangeM = Math.max(160, curTrack?.rangeM ?? (isLocked ? 1240 : 1850));
      const altM = curTrack?.altitudeM ?? (isLocked ? 75 : 80);
      const targetBrg = curTrack?.bearingDeg ?? 0;
      const targetElev = (Math.atan2(Math.max(5, altM - 15), rangeM) * 180) / Math.PI;

      // Smooth gimbal tracking lag (realistic 2-axis motorized turret inertia)
      let azmDiff = ((targetBrg - smoothAzmRef.current + 540) % 360) - 180;
      if (azmDiff < -180) azmDiff += 360;
      const slewRate = isSlewing ? 0.09 : 0.22;
      smoothAzmRef.current = (smoothAzmRef.current + azmDiff * slewRate + 360) % 360;
      smoothElevRef.current += (targetElev - smoothElevRef.current) * 0.16;

      // Decay autofocus hunting after zoom transition
      focusLagRef.current = Math.max(0, focusLagRef.current - dt * 2.6);

      // Ambient temperature & Beer-Lambert atmospheric extinction
      const ambientC = curTod === 'night' ? 14 : curTod === 'dusk' ? 18 : 24;
      const weatherBeta =
        curWeather === 'fog'
          ? curPalette === 'tv' ? 0.00072 : 0.00028
          : curWeather === 'rain'
          ? curPalette === 'tv' ? 0.00046 : 0.00032
          : curWeather === 'haze'
          ? curPalette === 'tv' ? 0.00028 : 0.00014
          : curPalette === 'tv' ? 0.00012 : 0.00007;
      const transmittance = Math.exp(-weatherBeta * rangeM);

      // Zoom-amplified gyro stabilization micro-jitter + atmospheric scintillation
      const jitterMag = (isSlewing ? 4.5 : 0.45 + curZoom * 0.24) * dpr;
      const jitterX = (Math.sin(timeSec * 17.3) * 0.6 + Math.cos(timeSec * 29.1) * 0.4) * jitterMag;
      const jitterY = (Math.cos(timeSec * 14.7) * 0.6 + Math.sin(timeSec * 23.8) * 0.4) * jitterMag;

      // =========================================================================
      // 1. REALISTIC ATMOSPHERIC SKY & MULTI-LAYER PARALLAX TERRAIN
      // =========================================================================
      const horizonY = Math.min(
        H * 0.84,
        Math.max(H * 0.46, cy + (smoothElevRef.current * 2.6 * curZoom * 0.45 + 14) * dpr + jitterY)
      );

      const skyGrad = ctx.createLinearGradient(0, 0, 0, H);
      if (curPalette === 'whot') {
        skyGrad.addColorStop(0, '#090c10');
        skyGrad.addColorStop(0.58, '#171d24');
        skyGrad.addColorStop(1, '#262d36');
      } else if (curPalette === 'bhot') {
        skyGrad.addColorStop(0, '#c8d0d8');
        skyGrad.addColorStop(0.58, '#b4bdc6');
        skyGrad.addColorStop(1, '#98a2ac');
      } else if (curPalette === 'iron') {
        skyGrad.addColorStop(0, '#090720');
        skyGrad.addColorStop(0.56, '#1a1142');
        skyGrad.addColorStop(1, '#2f1654');
      } else if (curPalette === 'nvg') {
        skyGrad.addColorStop(0, '#030d06');
        skyGrad.addColorStop(0.6, '#0b2412');
        skyGrad.addColorStop(1, '#12381c');
      } else if (isNightTv) {
        skyGrad.addColorStop(0, '#040507');
        skyGrad.addColorStop(1, '#080b0f');
      } else if (curTod === 'dusk') {
        skyGrad.addColorStop(0, '#101824');
        skyGrad.addColorStop(0.54, '#2b3342');
        skyGrad.addColorStop(0.7, '#4c4648');
        skyGrad.addColorStop(1, '#181c22');
      } else {
        skyGrad.addColorStop(0, '#5a738c');
        skyGrad.addColorStop(0.56, '#96a8b8');
        skyGrad.addColorStop(1, '#4c544b');
      }
      ctx.fillStyle = skyGrad;
      ctx.fillRect(0, 0, W, H);

      if (!isNightTv) {
        // Soft atmospheric horizon band (inversion layer / thermal shimmer)
        const hGlow = ctx.createLinearGradient(0, horizonY - 26 * dpr, 0, horizonY + 18 * dpr);
        const hCol =
          curPalette === 'bhot'
            ? 'rgba(50,58,68,'
            : curPalette === 'iron'
            ? 'rgba(130,52,140,'
            : curPalette === 'nvg'
            ? 'rgba(52,211,153,'
            : curPalette === 'tv' && curTod === 'dusk'
            ? 'rgba(218,140,86,'
            : 'rgba(180,200,220,';
        hGlow.addColorStop(0, `${hCol}0)`);
        hGlow.addColorStop(0.55, `${hCol}0.22)`);
        hGlow.addColorStop(1, `${hCol}0)`);
        ctx.fillStyle = hGlow;
        ctx.fillRect(0, horizonY - 26 * dpr, W, 44 * dpr);

        // Two depth-layered procedural mountain ridges panning smoothly with gimbal azimuth
        const drawRidgeLayer = (
          parallax: number,
          amp: number,
          freq: number,
          fill: string,
          yOffset: number
        ) => {
          const pan = smoothAzmRef.current * parallax * (0.65 + curZoom * 0.25);
          ctx.beginPath();
          ctx.moveTo(0, H);
          const steps = 64;
          for (let i = 0; i <= steps; i++) {
            const u = i / steps;
            const x = u * W;
            const angle = u * freq + pan * 0.04;
            const ridge =
              Math.sin(angle * 2.1) * 0.45 +
              Math.sin(angle * 5.3 + 1.4) * 0.3 +
              Math.cos(angle * 11.7 + 0.5) * 0.15 +
              Math.sin(angle * 21.3) * 0.1;
            const y = horizonY + yOffset - Math.max(0, ridge + 0.55) * amp * dpr;
            ctx.lineTo(x, y);
          }
          ctx.lineTo(W, H);
          ctx.closePath();
          ctx.fillStyle = fill;
          ctx.fill();
        };

        const farRidgeColor =
          curPalette === 'bhot'
            ? 'rgba(105,114,124,0.62)'
            : curPalette === 'iron'
            ? 'rgba(58,24,84,0.72)'
            : curPalette === 'nvg'
            ? 'rgba(18,58,30,0.65)'
            : curPalette === 'tv'
            ? 'rgba(54,64,74,0.58)'
            : 'rgba(34,42,52,0.72)';

        const nearRidgeColor =
          curPalette === 'bhot'
            ? 'rgba(78,86,96,0.78)'
            : curPalette === 'iron'
            ? 'rgba(36,16,58,0.88)'
            : curPalette === 'nvg'
            ? 'rgba(10,36,18,0.84)'
            : curPalette === 'tv'
            ? 'rgba(36,44,48,0.82)'
            : 'rgba(20,26,34,0.88)';

        drawRidgeLayer(1.2, 26, 3.5, farRidgeColor, 2 * dpr);
        drawRidgeLayer(2.1, 16, 5.2, nearRidgeColor, 10 * dpr);

        // Ground thermal texture below horizon
        const groundGrad = ctx.createLinearGradient(0, horizonY, 0, H);
        groundGrad.addColorStop(
          0,
          curPalette === 'bhot'
            ? 'rgba(72,80,88,0.5)'
            : curPalette === 'iron'
            ? 'rgba(42,18,64,0.65)'
            : 'rgba(14,18,24,0.45)'
        );
        groundGrad.addColorStop(
          1,
          curPalette === 'bhot'
            ? 'rgba(52,60,68,0.75)'
            : curPalette === 'iron'
            ? 'rgba(24,10,42,0.85)'
            : 'rgba(8,11,15,0.8)'
        );
        ctx.fillStyle = groundGrad;
        ctx.fillRect(0, horizonY + 4 * dpr, W, H - horizonY);
      }

      // =========================================================================
      // 2. TRUE 3D AIRFRAME PROJECTION & RADIOMETRIC RENDERING
      // =========================================================================
      const isEngaged = curTrack?.engagementStatus === 'engaged';
      const isDropped = curTrack?.state === 'dropped';

      if (hasTrack && !isNightTv && !isSlewing) {
        // Real Johnson-criteria optical angular size: scales physically with zoom / range
        const opticalRangeM = rangeM / curZoom;
        const angularScale = Math.max(0.24, Math.min(2.9, (1180 / rangeM) * Math.pow(curZoom, 0.88)));
        const pxPerUnit = angularScale * (curExp ? 54 : 25) * dpr;

        // Progressive physical resolution transition:
        // Distant targets (>1350m optical) appear as diffraction-limited thermal/glint point-sources;
        // zooming to 2.5x / 5x / 8x or closing in resolves full 3D geometry!
        const pointSourceWeight =
          curZoom >= 5.0
            ? 0.05
            : curZoom >= 2.5
            ? Math.max(0.08, Math.min(0.42, (opticalRangeM - 450) / 1400))
            : Math.max(0.14, Math.min(1.0, (opticalRangeM - 420) / 1150));
        const meshReveal =
          curZoom >= 5.0
            ? 1.0
            : curZoom >= 2.5
            ? Math.max(0.84, Math.min(1.0, (1950 - opticalRangeM) / 900))
            : Math.max(0.16, Math.min(1.0, (1800 - opticalRangeM) / 850));

        // Subtle aerodynamic flight bob + gimbal jitter
        const targetX = cx + jitterX + Math.sin(timeSec * 2.1) * 1.6 * dpr;
        const targetY = cy + jitterY + Math.cos(timeSec * 2.7) * 1.4 * dpr;

        if (isEngaged || isDropped) {
          // Kinetic Kill / Neutralization Multi-Stage Thermal Explosion & Tumbling Shrapnel
          const pulse = 0.85 + Math.sin(timeSec * 14) * 0.15;
          const blastR = Math.max(18, 28 * angularScale) * dpr * pulse;
          const expGrad = ctx.createRadialGradient(targetX, targetY, 2, targetX, targetY, blastR * 1.7);
          expGrad.addColorStop(0, 'rgba(255,255,255,0.98)');
          expGrad.addColorStop(0.28, curPalette === 'bhot' ? 'rgba(20,24,28,0.92)' : 'rgba(255,158,44,0.9)');
          expGrad.addColorStop(0.62, curPalette === 'bhot' ? 'rgba(80,88,96,0.45)' : 'rgba(220,56,24,0.48)');
          expGrad.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.fillStyle = expGrad;
          ctx.beginPath();
          ctx.arc(targetX, targetY, blastR * 1.7, 0, Math.PI * 2);
          ctx.fill();

          // Hot shrapnel sparks radiating outward
          for (let i = 0; i < 12; i++) {
            const ang = (i / 12) * Math.PI * 2 + timeSec * 0.9;
            const dist = ((timeSec * 28 + i * 7) % 42) * dpr * (curExp ? 1.5 : 0.85);
            const sx = targetX + Math.cos(ang) * dist;
            const sy = targetY + Math.sin(ang) * dist + dist * 0.18;
            ctx.fillStyle = curPalette === 'bhot' ? '#181c22' : '#fff2c2';
            ctx.beginPath();
            ctx.arc(sx, sy, Math.max(1.2, 2.2 * dpr * (1 - dist / (45 * dpr))), 0, Math.PI * 2);
            ctx.fill();
          }
        } else {
          // Compute REAL 3D attitude from live track kinematics!
          const bearingToBase = (targetBrg + 180) % 360;
          const rawAspectDeg =
            curTrack?.courseDeg !== undefined ? curTrack.courseDeg - bearingToBase : 22;
          const aspectRad = (rawAspectDeg * Math.PI) / 180;
          const closing = curTrack?.closingRateMps ?? -15;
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

          // Yaw: 0 = flying straight toward camera, +-90 deg = broadside profile
          const modelYaw = aspectRad + Math.sin(timeSec * 0.9) * 0.08;
          // Pitch: FPV strikers pitch forward aggressively (~28 deg nose-down dive); quads hover flatter; elevation tilts view
          const basePitch =
            curAirframe === 'fpv_kamikaze' || curAirframe === 'fpv_fiber'
              ? 0.42 + (closing < -24 ? 0.16 : 0)
              : curAirframe === 'fixed_wing_recon' || curAirframe === 'decoy_drone'
              ? 0.22
              : 0.28;
          const modelPitch = basePitch + Math.min(0.32, (smoothElevRef.current * Math.PI) / 180);
          // Aerodynamic bank/roll directly driven by live turn rate!
          const modelRoll =
            Math.max(-0.62, Math.min(0.62, (turnRate / 35) * 0.48)) +
            Math.sin(timeSec * 1.8) * 0.04;

          const prims = buildAirframeModel3D(curAirframe, timeSec);
          const camDist = 7.5;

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

          // Sort primitives back-to-front (Painter's algorithm) for clean 3D occlusion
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

          // Apply optical diffraction blur + autofocus hunting blur
          const mtfBlur =
            (curEo.level === 'identify' ? 0 : curEo.level === 'recognize' ? 0.35 : 0.85) +
            (1 - transmittance) * 1.6 +
            focusLagRef.current * 2.8;

          ctx.save();
          if (mtfBlur > 0.2) {
            ctx.filter = `blur(${Math.min(4.2, mtfBlur).toFixed(2)}px)`;
          }
          ctx.globalAlpha = Math.max(0.25, meshReveal);

          for (const { prim } of sorted) {
            if (prim.kind === 'poly') {
              const projected = prim.pts.map(project);
              if (projected.length < 3) continue;
              // Compute simple directional lighting from upper-left sun/sky vector
              const e1x = projected[1]!.sx - projected[0]!.sx;
              const e1y = projected[1]!.sy - projected[0]!.sy;
              const e2x = projected[2]!.sx - projected[0]!.sx;
              const e2y = projected[2]!.sy - projected[0]!.sy;
              const cross = e1x * e2y - e1y * e2x;
              const shade = Math.max(0.32, Math.min(1, 0.62 + Math.sign(cross) * 0.24));

              const [r, g, b] = sampleRadiometricColor(
                curPalette,
                prim.tempC,
                prim.albedo,
                ambientC,
                shade,
                transmittance,
                curTod,
                prim.rgb
              );
              ctx.beginPath();
              ctx.moveTo(projected[0]!.sx, projected[0]!.sy);
              for (let i = 1; i < projected.length; i++) {
                ctx.lineTo(projected[i]!.sx, projected[i]!.sy);
              }
              ctx.closePath();
              ctx.fillStyle = `rgb(${r},${g},${b})`;
              ctx.fill();
              ctx.strokeStyle = `rgba(${Math.min(255, r + 28)},${Math.min(255, g + 28)},${Math.min(255, b + 28)},0.55)`;
              ctx.lineWidth = (prim.strokeWidth ?? 0.9) * dpr;
              ctx.stroke();

              if (prim.glow && curPalette !== 'tv') {
                const cxP = projected.reduce((s, p) => s + p.sx, 0) / projected.length;
                const cyP = projected.reduce((s, p) => s + p.sy, 0) / projected.length;
                const gr = Math.max(8, pxPerUnit * 0.45 * prim.glow);
                const gGrad = ctx.createRadialGradient(cxP, cyP, 1, cxP, cyP, gr);
                gGrad.addColorStop(0, `rgba(${r},${g},${b},0.55)`);
                gGrad.addColorStop(1, `rgba(${r},${g},${b},0)`);
                ctx.fillStyle = gGrad;
                ctx.beginPath();
                ctx.arc(cxP, cyP, gr, 0, Math.PI * 2);
                ctx.fill();
              }
            } else if (prim.kind === 'line') {
              const pa = project(prim.a);
              const pb = project(prim.b);
              const [r, g, b] = sampleRadiometricColor(
                curPalette,
                prim.tempC,
                prim.albedo,
                ambientC,
                0.76,
                transmittance,
                curTod,
                prim.rgb
              );
              ctx.beginPath();
              ctx.moveTo(pa.sx, pa.sy);
              ctx.lineTo(pb.sx, pb.sy);
              ctx.strokeStyle = `rgb(${r},${g},${b})`;
              ctx.lineWidth = Math.max(1.1, prim.width * angularScale * (curExp ? 0.95 : 0.58) * dpr);
              ctx.lineCap = 'round';
              ctx.stroke();
            } else if (prim.kind === 'sphere') {
              const pc = project(prim.c);
              const radPx = Math.max(1.6, prim.r * pxPerUnit * pc.scale);
              const [r, g, b] = sampleRadiometricColor(
                curPalette,
                prim.tempC,
                prim.albedo,
                ambientC,
                0.92,
                transmittance,
                curTod,
                prim.rgb
              );

              // Thermal optical blooming halo for hot motors, IC exhaust, and decoy flares
              if (prim.glow && (curPalette !== 'tv' || prim.tempC > 200)) {
                const haloR = radPx * (2.2 + prim.glow * 1.4);
                const hGrad = ctx.createRadialGradient(pc.sx, pc.sy, radPx * 0.25, pc.sx, pc.sy, haloR);
                hGrad.addColorStop(0, `rgba(${r},${g},${b},0.72)`);
                hGrad.addColorStop(0.45, `rgba(${r},${g},${b},0.22)`);
                hGrad.addColorStop(1, `rgba(${r},${g},${b},0)`);
                ctx.fillStyle = hGrad;
                ctx.beginPath();
                ctx.arc(pc.sx, pc.sy, haloR, 0, Math.PI * 2);
                ctx.fill();
              }

              ctx.fillStyle = `rgb(${r},${g},${b})`;
              ctx.beginPath();
              ctx.arc(pc.sx, pc.sy, radPx, 0, Math.PI * 2);
              ctx.fill();
            } else if (prim.kind === 'rotor') {
              // Project a true 3D rotor disc ring + spinning blade motion-blur streaks
              const segments = 14;
              const ringPts: { sx: number; sy: number }[] = [];
              for (let k = 0; k < segments; k++) {
                const ang = (k / segments) * Math.PI * 2;
                const pt = project({
                  x: prim.c.x + Math.cos(ang) * prim.r,
                  y: prim.c.y,
                  z: prim.c.z + Math.sin(ang) * prim.r,
                });
                ringPts.push(pt);
              }
              const [r, g, b] = sampleRadiometricColor(
                curPalette,
                prim.tempC,
                prim.albedo,
                ambientC,
                0.7,
                transmittance,
                curTod
              );
              ctx.beginPath();
              ctx.moveTo(ringPts[0]!.sx, ringPts[0]!.sy);
              for (let k = 1; k < ringPts.length; k++) {
                ctx.lineTo(ringPts[k]!.sx, ringPts[k]!.sy);
              }
              ctx.closePath();
              // Translucent aerodynamic rotor blur disc fill + crisp leading edge
              ctx.fillStyle = `rgba(${r},${g},${b},0.12)`;
              ctx.fill();
              ctx.strokeStyle = `rgba(${r},${g},${b},0.34)`;
              ctx.lineWidth = Math.max(0.8, 1.0 * dpr);
              ctx.stroke();

              // 3 spinning blade motion-blur streaks
              const centerP = project(prim.c);
              for (let bl = 0; bl < 3; bl++) {
                const a = prim.spinPhase + (bl * Math.PI * 2) / 3;
                const tipP = project({
                  x: prim.c.x + Math.cos(a) * prim.r,
                  y: prim.c.y,
                  z: prim.c.z + Math.sin(a) * prim.r,
                });
                ctx.beginPath();
                ctx.moveTo(centerP.sx, centerP.sy);
                ctx.lineTo(tipP.sx, tipP.sy);
                ctx.strokeStyle = `rgba(${r},${g},${b},0.28)`;
                ctx.lineWidth = Math.max(1.0, 1.8 * dpr);
                ctx.stroke();
              }
            }
          }
          ctx.restore();

          // Diffraction-limited distant point-source beacon (real military FLIR long-range hot spot)
          if (pointSourceWeight > 0.08) {
            const [br, bg, bb] = sampleRadiometricColor(
              curPalette,
              curAirframe === 'decoy_drone' ? 280 : curAirframe === 'bird' ? 42 : 95,
              0.9,
              ambientC,
              1.0,
              transmittance,
              curTod
            );
            const beaconR = Math.max(10, 22 * Math.min(1.4, angularScale)) * dpr;
            const bGrad = ctx.createRadialGradient(targetX, targetY, 1, targetX, targetY, beaconR);
            bGrad.addColorStop(0, `rgba(${br},${bg},${bb},${(0.95 * pointSourceWeight).toFixed(2)})`);
            bGrad.addColorStop(0.35, `rgba(${br},${bg},${bb},${(0.4 * pointSourceWeight).toFixed(2)})`);
            bGrad.addColorStop(1, `rgba(${br},${bg},${bb},0)`);
            ctx.fillStyle = bGrad;
            ctx.beginPath();
            ctx.arc(targetX, targetY, beaconR, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }

      // =========================================================================
      // 3. WEATHER EFFECTS (RAIN STREAKS / FOG VEILING / SLEW MOTION BLUR)
      // =========================================================================
      if (curWeather === 'rain' && !isNightTv) {
        ctx.strokeStyle =
          curPalette === 'bhot' ? 'rgba(40,48,56,0.22)' : 'rgba(220,235,248,0.18)';
        ctx.lineWidth = 1 * dpr;
        for (const p of particles) {
          const px = ((p.x + timeSec * 0.14) % 1) * W;
          const py = ((p.y + timeSec * p.speed * 1.55) % 1) * H;
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.lineTo(px - 4 * dpr, py + p.len * H);
          ctx.stroke();
        }
      } else if (curWeather === 'fog' || curWeather === 'haze') {
        const fogAlpha = curWeather === 'fog' ? (curPalette === 'tv' ? 0.34 : 0.14) : 0.12;
        ctx.fillStyle =
          curPalette === 'bhot'
            ? `rgba(175,184,192,${fogAlpha})`
            : curPalette === 'nvg'
            ? `rgba(22,68,36,${fogAlpha})`
            : curPalette === 'iron'
            ? `rgba(48,26,82,${fogAlpha})`
            : `rgba(140,154,168,${fogAlpha})`;
        ctx.fillRect(0, 0, W, H);
      }

      if (isSlewing) {
        // Horizontal gimbal slew motion-blur streaks
        ctx.fillStyle =
          curPalette === 'bhot' ? 'rgba(60,68,76,0.12)' : 'rgba(255,255,255,0.06)';
        for (let s = 0; s < 14; s++) {
          const sy = ((s * 67 + Math.floor(timeSec * 120)) % 100) * 0.01 * H;
          ctx.fillRect(0, sy, W, 1.5 * dpr);
        }
      }

      // =========================================================================
      // 4. REAL MICROBOLOMETER FPN, SHOT NOISE, SCANLINES & OPTICAL VIGNETTE
      // =========================================================================
      // Subtle microbolometer Fixed-Pattern vertical readout columns (IR modes)
      if (curPalette === 'whot' || curPalette === 'bhot' || curPalette === 'iron') {
        const colW = W / fpnCols.length;
        for (let i = 0; i < fpnCols.length; i += 2) {
          const bias = fpnCols[i]!;
          if (Math.abs(bias) < 2.2) continue;
          ctx.fillStyle =
            bias > 0
              ? `rgba(255,255,255,${(Math.abs(bias) * 0.0028).toFixed(4)})`
              : `rgba(0,0,0,${(Math.abs(bias) * 0.0032).toFixed(4)})`;
          ctx.fillRect(i * colW, 0, colW, H);
        }
      }

      // Real-time dynamic sensor shot noise / NVG scintillation
      if (noiseCtx) {
        const img = noiseCtx.createImageData(128, 72);
        const data = img.data;
        const grainStrength =
          isNightTv ? 42 : curPalette === 'nvg' ? 38 : curPalette === 'tv' ? 14 : 22;
        const seedTick = Math.floor(now * 0.03);
        let s = (seedTick * 1664525 + 1013904223) >>> 0;
        for (let i = 0; i < data.length; i += 4) {
          s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
          const n = (s >>> 24) & 0xff;
          data[i] = curPalette === 'nvg' ? Math.round(n * 0.3) : n;
          data[i + 1] = n;
          data[i + 2] = curPalette === 'nvg' ? Math.round(n * 0.35) : n;
          data[i + 3] = grainStrength;
        }
        noiseCtx.putImageData(img, 0, 0);
        ctx.save();
        ctx.globalCompositeOperation = 'overlay';
        ctx.drawImage(noiseCanvas, 0, 0, W, H);
        ctx.restore();
      }

      // Subtle CRT / sensor interlace scanlines
      ctx.fillStyle = 'rgba(0,0,0,0.09)';
      const scanStep = Math.max(2, Math.round(2.5 * dpr));
      for (let y = 0; y < H; y += scanStep) {
        ctx.fillRect(0, y, W, 1);
      }

      // Lens Vignette (stronger circular optical tube mask in Gen-3 NVG mode)
      const vig = ctx.createRadialGradient(
        cx,
        cy,
        Math.min(W, H) * (curPalette === 'nvg' ? 0.34 : 0.44),
        cx,
        cy,
        Math.max(W, H) * (curPalette === 'nvg' ? 0.62 : 0.72)
      );
      vig.addColorStop(0, 'rgba(0,0,0,0)');
      vig.addColorStop(1, curPalette === 'nvg' ? 'rgba(1,8,3,0.88)' : 'rgba(0,0,0,0.46)');
      ctx.fillStyle = vig;
      ctx.fillRect(0, 0, W, H);

      // NUC Mechanical Shutter Calibration Flash (authentic 210ms FLIR shutter cycle)
      if (now < nucUntilRef.current) {
        const rem = (nucUntilRef.current - now) / 210;
        ctx.fillStyle =
          curPalette === 'bhot'
            ? `rgba(175,182,190,${(0.75 * rem).toFixed(2)})`
            : `rgba(24,28,34,${(0.82 * rem).toFixed(2)})`;
        ctx.fillRect(0, 0, W, H);
        ctx.fillStyle = curPalette === 'bhot' ? '#111418' : '#4ade80';
        ctx.font = `700 ${Math.round(11 * dpr)}px ui-monospace, monospace`;
        ctx.textAlign = 'center';
        ctx.fillText('NUC // SHUTTER CALIBRATING', cx, cy + 4 * dpr);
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
