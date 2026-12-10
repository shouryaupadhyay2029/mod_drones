// Realistic multi-object tactical airspace simulation with full 360-degree randomization
// and upgraded 3D maneuvering flight physics (evasive weave, J-hook flank, recon orbit, decoy feint).
import { DEG_TO_RAD, dCos, dSin } from '../core/dmath.js';
import { Rng } from '../core/rng.js';
import { vec3, Vec3 } from '../core/vec.js';
import { createEnvironment, Environment } from '../model/environment.js';
import { ScenarioSpawnSchedule } from './dawnIntrusion.js';

export const DENSE_AIR_PICTURE_ENV: Environment = createEnvironment({
  timeOfDay: 'dusk',
  weather: 'clear',
  visibilityKm: 10,
  ewLevel: 'light',
  terrainKind: 'rural',
});

function randRange(rng: Rng, min: number, max: number): number {
  return min + rng.next() * (max - min);
}

function randInt(rng: Rng, min: number, max: number): number {
  return min + Math.floor(rng.next() * (max - min + 1));
}

function polarPos(bearingDegVal: number, rangeM: number, altM: number): Vec3 {
  const rad = (((bearingDegVal % 360) + 360) % 360) * DEG_TO_RAD;
  return vec3(rangeM * dSin(rad), rangeM * dCos(rad), altM);
}

/**
 * Generates N well-separated bearings across the full 360° compass, rotated by a random
 * global offset and shuffled via Fisher-Yates so every seed produces a fresh tactical picture.
 */
function buildRandomizedBearings(rng: Rng, count: number): number[] {
  const baseOffset = rng.next() * 360;
  const sectorSize = 360 / count;
  const bearings: number[] = [];

  for (let i = 0; i < count; i++) {
    const jitter = (rng.next() - 0.5) * (sectorSize * 0.72);
    bearings.push((baseOffset + i * sectorSize + jitter + 360) % 360);
  }

  // Deterministic Fisher-Yates shuffle
  for (let i = bearings.length - 1; i > 0; i--) {
    const j = Math.floor(rng.next() * (i + 1));
    const tmp = bearings[i]!;
    bearings[i] = bearings[j]!;
    bearings[j] = tmp;
  }

  return bearings;
}

/**
 * Builds a rotated tangential civilian transit corridor at any 360° orientation around the base.
 */
function buildRotatedCorridor(
  rng: Rng,
  corridorAngleDeg: number,
  standoffM: number,
  halfLenM: number,
  altM: number
): { start: Vec3; end: Vec3 } {
  const rad = corridorAngleDeg * DEG_TO_RAD;
  // Midpoint at standoff distance along corridorAngleDeg
  const midX = standoffM * dSin(rad);
  const midY = standoffM * dCos(rad);
  // Perpendicular tangent vector (randomly CW or CCW)
  const dir = rng.next() < 0.5 ? 1 : -1;
  const tanX = dir * dCos(rad);
  const tanY = -dir * dSin(rad);

  return {
    start: vec3(midX - tanX * halfLenM, midY - tanY * halfLenM, altM),
    end: vec3(midX + tanX * halfLenM, midY + tanY * halfLenM, altM),
  };
}

/**
 * Builds an off-axis dogleg waypoint for deceptive J-hook flanking attacks.
 */
function buildFlankWaypoint(
  rng: Rng,
  approachBearingDeg: number,
  flankRangeM: number,
  altM: number
): Vec3 {
  const flankSide = rng.next() < 0.5 ? 1 : -1;
  const offsetDeg = flankSide * randRange(rng, 36, 62);
  return polarPos(approachBearingDeg + offsetDeg, flankRangeM, altM);
}

/**
 * Builds a realistic, fully 360°-randomized high-density tactical air picture with 13 air objects:
 * - 4 FPV Kamikaze strike drones (dynamic mix of serpentine evasive weave & J-hook flankers)
 * - 2 Fiber-optic guided strike drones (jam-resistant, evasive/flanking low-altitude strikes)
 * - 1 Fixed-Wing Reconnaissance UAV (high-altitude circular standoff orbit)
 * - 2 Luneberg Decoy lures (kamikaze-speed feint approach with tangential breakaway)
 * - 2 Commercial quadcopters (arbitrary 360° civilian transit corridors, ROE-protected)
 * - 2 Avian/wildlife clutter tracks (random 360° spawn & headings)
 */
export function buildDenseAirPictureSpawns(scenarioRng: Rng): ScenarioSpawnSchedule[] {
  const bearings = buildRandomizedBearings(scenarioRng, 13);
  let bIdx = 0;
  const nextBearing = (): number => bearings[bIdx++ % bearings.length]!;

  const schedules: ScenarioSpawnSchedule[] = [];

  // 1-2. Two Avian Clutter Tracks (early randomized spawns, 360° positions & headings)
  for (let i = 0; i < 2; i++) {
    const bearing = nextBearing();
    const rangeM = randRange(scenarioRng, 1550, 2750);
    const altM = randRange(scenarioRng, 40, 125);
    const tick = i === 0 ? randInt(scenarioRng, 40, 140) : randInt(scenarioRng, 180, 380);
    schedules.push({
      tick,
      classId: 'bird',
      pos: polarPos(bearing, rangeM, altM),
      behaviourType: 'wander',
      speed: Number(randRange(scenarioRng, 7.5, 11.5).toFixed(1)),
      wanderHeadingDeg: randRange(scenarioRng, 0, 360),
      departTick: randInt(scenarioRng, 2900, 3900),
    });
  }

  // 3-4. Two Commercial Quadcopters on fully rotated 360° civilian corridors
  for (let i = 0; i < 2; i++) {
    const angle = nextBearing();
    const standoffM = randRange(scenarioRng, 1150, 2050);
    const halfLenM = randRange(scenarioRng, 1300, 1850);
    const altM = randRange(scenarioRng, 65, 135);
    const { start, end } = buildRotatedCorridor(scenarioRng, angle, standoffM, halfLenM, altM);
    const tick = i === 0 ? randInt(scenarioRng, 110, 260) : randInt(scenarioRng, 340, 560);
    schedules.push({
      tick,
      classId: 'commercial_quad',
      pos: start,
      behaviourType: 'transit',
      speed: Number(randRange(scenarioRng, 10.5, 14.5).toFixed(1)),
      transitWaypointB: end,
    });
  }

  // 5. Fixed-Wing Recon UAV: high-altitude circular standoff orbit (CW or CCW)
  const reconBearing = nextBearing();
  const reconRange = randRange(scenarioRng, 2650, 3550);
  const reconAlt = randRange(scenarioRng, 195, 315);
  schedules.push({
    tick: randInt(scenarioRng, 220, 440),
    classId: 'fixed_wing_recon',
    pos: polarPos(reconBearing, reconRange, reconAlt),
    behaviourType: 'orbit_recon',
    speed: Number(randRange(scenarioRng, 20, 25).toFixed(1)),
    orbitRadiusM: randRange(scenarioRng, 1550, 2350),
    orbitDirection: scenarioRng.next() < 0.5 ? 1 : -1,
    maxTurnRateDegPerSec: randRange(scenarioRng, 18, 26),
    departTick: randInt(scenarioRng, 3400, 4150),
  });

  // 6-7. Two Luneberg Radar Decoys: high-speed feint inward, then peel off tangentially
  for (let i = 0; i < 2; i++) {
    const bearing = nextBearing();
    const rangeM = randRange(scenarioRng, 3500, 4450);
    const altM = randRange(scenarioRng, 45, 95);
    const tick = i === 0 ? randInt(scenarioRng, 520, 820) : randInt(scenarioRng, 1100, 1480);
    schedules.push({
      tick,
      classId: 'decoy_drone',
      pos: polarPos(bearing, rangeM, altM),
      behaviourType: 'decoy_feint',
      speed: Number(randRange(scenarioRng, 25, 30).toFixed(1)),
      breakawayRangeM: randRange(scenarioRng, 1100, 1550),
      breakawayDir: scenarioRng.next() < 0.5 ? 1 : -1,
      maxTurnRateDegPerSec: randRange(scenarioRng, 32, 46),
      departTick: randInt(scenarioRng, 3600, 4200),
      role: 'decoy',
    });
  }

  // 8-13. Six Hostile Strike Drones (4 RF FPV Kamikazes + 2 Jam-Proof Fiber-Optic FPVs)
  // Randomized wave order, bearings, ranges, altitudes, speeds, and evasive vs J-hook flank tactics
  const hostileTypes: Array<'fpv_kamikaze' | 'fpv_fiber'> = [
    'fpv_kamikaze',
    'fpv_kamikaze',
    'fpv_kamikaze',
    'fpv_kamikaze',
    'fpv_fiber',
    'fpv_fiber',
  ];
  for (let i = hostileTypes.length - 1; i > 0; i--) {
    const j = Math.floor(scenarioRng.next() * (i + 1));
    const tmp = hostileTypes[i]!;
    hostileTypes[i] = hostileTypes[j]!;
    hostileTypes[j] = tmp;
  }

  // Wave spawn windows (6 staggered, jittered waves across 22s–98s so multi-axis pressure builds organically)
  const waveWindows: Array<[number, number]> = [
    [440, 620],
    [680, 900],
    [940, 1180],
    [1220, 1460],
    [1500, 1740],
    [1760, 1980],
  ];

  for (let i = 0; i < hostileTypes.length; i++) {
    const classId = hostileTypes[i]!;
    const [minTick, maxTick] = waveWindows[i]!;
    const tick = randInt(scenarioRng, minTick, maxTick);
    const bearing = nextBearing();
    const isFiber = classId === 'fpv_fiber';
    const rangeM = isFiber
      ? randRange(scenarioRng, 3350, 4150)
      : randRange(scenarioRng, 3650, 4550);
    const altM = isFiber
      ? randRange(scenarioRng, 38, 78)
      : randRange(scenarioRng, 50, 110);
    const speed = isFiber
      ? Number(randRange(scenarioRng, 25.5, 30.5).toFixed(1))
      : Number(randRange(scenarioRng, 28.5, 34.0).toFixed(1));

    // Dynamically mix serpentine evasive ingress (~60%) and curved J-hook flanking ingress (~40%)
    const useFlank = scenarioRng.next() < 0.42;

    if (useFlank) {
      const flankWp = buildFlankWaypoint(
        scenarioRng,
        bearing,
        randRange(scenarioRng, 1200, 1800),
        altM
      );
      schedules.push({
        tick,
        classId,
        pos: polarPos(bearing, rangeM, altM),
        behaviourType: 'ingress_flank',
        speed,
        flankWaypoint: flankWp,
        weaveAmplitudeDeg: randRange(scenarioRng, 10, 18),
        weavePhaseRad: randRange(scenarioRng, 0, Math.PI * 2),
        diveAltM: randRange(scenarioRng, 12, 20),
        maxTurnRateDegPerSec: randRange(scenarioRng, 38, 52),
        role: 'striker',
      });
    } else {
      schedules.push({
        tick,
        classId,
        pos: polarPos(bearing, rangeM, altM),
        behaviourType: 'ingress_evasive',
        speed,
        weaveAmplitudeDeg: randRange(scenarioRng, 16, 30),
        weaveFreqRadPerSec: randRange(scenarioRng, 0.32, 0.62),
        weavePhaseRad: randRange(scenarioRng, 0, Math.PI * 2),
        diveAltM: randRange(scenarioRng, 12, 20),
        maxTurnRateDegPerSec: randRange(scenarioRng, 34, 48),
        role: 'striker',
      });
    }
  }

  // Sort chronologically so spawn order is clean and deterministic
  schedules.sort((a, b) => a.tick - b.tick);
  return schedules;
}
