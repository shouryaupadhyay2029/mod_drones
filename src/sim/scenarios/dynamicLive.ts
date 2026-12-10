// Dynamically 360°-randomized live variants of Dawn Intrusion, Ridge Runner, and City Edge Night.
// Every seed generates fresh compass bearings, rotated terrain ridges, rotated civilian corridors,
// randomized spawn timings, and non-linear curved 3D flight paths (evasive weave, J-hook flank, curved arc).
import { DEG_TO_RAD, dCos, dSin } from '../core/dmath.js';
import { Rng } from '../core/rng.js';
import { vec3, Vec3 } from '../core/vec.js';
import { createEnvironment, Environment } from '../model/environment.js';
import { TerrainFeature } from '../model/terrain.js';
import { ThreatClassId } from '../model/threats.js';
import { CITY_EDGE_NIGHT_ENV } from './cityEdgeNight.js';
import { ScenarioSpawnSchedule } from './dawnIntrusion.js';
import { RIDGE_RUNNER_ENV } from './ridgeRunner.js';

export type DynamicLiveBaseId = 'dawn_intrusion' | 'ridge_runner' | 'city_edge_night';

export interface DynamicLiveScenarioBuild {
  environment: Environment;
  terrainFeatures: TerrainFeature[];
  spawns: ScenarioSpawnSchedule[];
}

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

function buildRandomizedBearings(rng: Rng, count: number): number[] {
  const baseOffset = rng.next() * 360;
  const sectorSize = 360 / count;
  const bearings: number[] = [];

  for (let i = 0; i < count; i++) {
    const jitter = (rng.next() - 0.5) * (sectorSize * 0.78);
    bearings.push((baseOffset + i * sectorSize + jitter + 360) % 360);
  }

  for (let i = bearings.length - 1; i > 0; i--) {
    const j = Math.floor(rng.next() * (i + 1));
    const tmp = bearings[i]!;
    bearings[i] = bearings[j]!;
    bearings[j] = tmp;
  }

  return bearings;
}

function buildRotatedCorridor(
  rng: Rng,
  angleDeg: number,
  standoffM: number,
  halfLenM: number,
  altM: number
): { start: Vec3; end: Vec3 } {
  const rad = angleDeg * DEG_TO_RAD;
  const midX = standoffM * dSin(rad);
  const midY = standoffM * dCos(rad);
  const dir = rng.next() < 0.5 ? 1 : -1;
  const tanX = dir * dCos(rad);
  const tanY = -dir * dSin(rad);

  return {
    start: vec3(midX - tanX * halfLenM, midY - tanY * halfLenM, altM),
    end: vec3(midX + tanX * halfLenM, midY + tanY * halfLenM, altM),
  };
}

/**
 * Builds a unique non-linear hostile ingress schedule (randomly choosing between
 * serpentine evasive weave, off-axis J-hook flank, or 2-waypoint curved/pop-up arc).
 */
export function buildDynamicHostileSchedule(
  rng: Rng,
  params: {
    tick: number;
    classId: ThreatClassId;
    bearingDeg: number;
    rangeM: number;
    altM: number;
    speed: number;
  }
): ScenarioSpawnSchedule {
  const { tick, classId, bearingDeg, rangeM, altM, speed } = params;
  const roll = rng.next();

  if (roll < 0.34) {
    // Serpentine evasive weave with wind gusts and terminal dive
    return {
      tick,
      classId,
      pos: polarPos(bearingDeg, rangeM, altM),
      behaviourType: 'ingress_evasive',
      speed,
      weaveAmplitudeDeg: randRange(rng, 18, 34),
      weaveFreqRadPerSec: randRange(rng, 0.34, 0.68),
      weavePhaseRad: randRange(rng, 0, Math.PI * 2),
      diveAltM: randRange(rng, 12, 22),
      maxTurnRateDegPerSec: randRange(rng, 36, 50),
      role: 'striker',
    };
  }

  if (roll < 0.67) {
    // Deceptive off-axis J-hook flanking approach
    const flankSide = rng.next() < 0.5 ? 1 : -1;
    const flankOffset = flankSide * randRange(rng, 38, 68);
    const flankRange = randRange(rng, 1250, 1950);
    return {
      tick,
      classId,
      pos: polarPos(bearingDeg, rangeM, altM),
      behaviourType: 'ingress_flank',
      speed,
      flankWaypoint: polarPos(bearingDeg + flankOffset, flankRange, altM),
      weaveAmplitudeDeg: randRange(rng, 10, 18),
      weavePhaseRad: randRange(rng, 0, Math.PI * 2),
      diveAltM: randRange(rng, 12, 22),
      maxTurnRateDegPerSec: randRange(rng, 40, 54),
      role: 'striker',
    };
  }

  // Sweeping 2-waypoint curved arc with altitude pop-up or terrain-hugging dip
  const arcDir = rng.next() < 0.5 ? 1 : -1;
  const wp1Angle = bearingDeg + arcDir * randRange(rng, 26, 48);
  const wp2Angle = bearingDeg + arcDir * randRange(rng, 58, 92);
  const wp1Range = Math.max(1850, rangeM * randRange(rng, 0.58, 0.72));
  const wp2Range = randRange(rng, 1150, 1650);
  const popupAlt = Math.max(28, altM + (rng.next() < 0.5 ? randRange(rng, 24, 58) : -randRange(rng, 15, 28)));

  return {
    tick,
    classId,
    pos: polarPos(bearingDeg, rangeM, altM),
    behaviourType: 'ingress_curved_arc',
    speed,
    arcWaypoints: [
      polarPos(wp1Angle, wp1Range, altM),
      polarPos(wp2Angle, wp2Range, popupAlt),
    ],
    popupAltM: popupAlt,
    weaveAmplitudeDeg: randRange(rng, 9, 16),
    weavePhaseRad: randRange(rng, 0, Math.PI * 2),
    diveAltM: randRange(rng, 12, 22),
    maxTurnRateDegPerSec: randRange(rng, 42, 56),
    role: 'striker',
  };
}

export function buildDynamicLiveScenario(
  baseId: DynamicLiveBaseId,
  scenarioRng: Rng
): DynamicLiveScenarioBuild {
  if (baseId === 'dawn_intrusion') {
    const env = createEnvironment({
      timeOfDay: 'dusk',
      weather: 'clear',
      visibilityKm: 10,
      ewLevel: 'none',
      terrainKind: 'rural',
    });
    const bearings = buildRandomizedBearings(scenarioRng, 3);
    const birdTick = randInt(scenarioRng, 70, 220);
    const quadTick = randInt(scenarioRng, birdTick + 80, 440);
    const fpvTick = randInt(scenarioRng, quadTick + 120, 860);

    const { start, end } = buildRotatedCorridor(
      scenarioRng,
      bearings[1]!,
      randRange(scenarioRng, 1100, 1750),
      randRange(scenarioRng, 1200, 1650),
      randRange(scenarioRng, 70, 125)
    );

    const spawns: ScenarioSpawnSchedule[] = [
      {
        tick: birdTick,
        classId: 'bird',
        pos: polarPos(bearings[0]!, randRange(scenarioRng, 1450, 2350), randRange(scenarioRng, 45, 115)),
        behaviourType: 'wander',
        speed: Number(randRange(scenarioRng, 7.5, 11).toFixed(1)),
        wanderHeadingDeg: randRange(scenarioRng, 0, 360),
        departTick: randInt(scenarioRng, 2400, 3200),
      },
      {
        tick: quadTick,
        classId: 'commercial_quad',
        pos: start,
        behaviourType: 'transit',
        speed: Number(randRange(scenarioRng, 10.5, 14.5).toFixed(1)),
        transitWaypointB: end,
      },
      buildDynamicHostileSchedule(scenarioRng, {
        tick: fpvTick,
        classId: 'fpv_kamikaze',
        bearingDeg: bearings[2]!,
        rangeM: randRange(scenarioRng, 3650, 4450),
        altM: randRange(scenarioRng, 50, 105),
        speed: Number(randRange(scenarioRng, 27.5, 33.0).toFixed(1)),
      }),
    ];

    spawns.sort((a, b) => a.tick - b.tick);
    return { environment: env, terrainFeatures: [], spawns };
  }

  if (baseId === 'ridge_runner') {
    // Rotate the masking terrain ridge itself to a fresh 360° bearing on every mission!
    const ridgeBearing = randRange(scenarioRng, 0, 360);
    const ridgeRange = randRange(scenarioRng, 2600, 3300);
    const terrainFeatures: TerrainFeature[] = [
      {
        kind: 'ridge',
        bearingDeg: ridgeBearing,
        rangeM: ridgeRange,
        lengthM: 4000,
        widthM: 400,
        heightM: 145,
      },
    ];

    // Remaining contacts get randomized separated sectors away from the ridge axis
    const otherBearings = [
      (ridgeBearing + randRange(scenarioRng, 65, 125)) % 360,
      (ridgeBearing + randRange(scenarioRng, 155, 215)) % 360,
      (ridgeBearing + randRange(scenarioRng, 245, 305)) % 360,
    ];
    for (let i = otherBearings.length - 1; i > 0; i--) {
      const j = Math.floor(scenarioRng.next() * (i + 1));
      const tmp = otherBearings[i]!;
      otherBearings[i] = otherBearings[j]!;
      otherBearings[j] = tmp;
    }

    const birdTick = randInt(scenarioRng, 80, 240);
    const fpv1Tick = randInt(scenarioRng, birdTick + 80, 440);
    const quadTick = randInt(scenarioRng, fpv1Tick + 140, 880);
    const fpv2Tick = randInt(scenarioRng, quadTick + 120, 1280);

    const { start, end } = buildRotatedCorridor(
      scenarioRng,
      otherBearings[1]!,
      randRange(scenarioRng, 1250, 1850),
      randRange(scenarioRng, 1100, 1600),
      randRange(scenarioRng, 75, 120)
    );

    const spawns: ScenarioSpawnSchedule[] = [
      {
        tick: birdTick,
        classId: 'bird',
        pos: polarPos(otherBearings[0]!, randRange(scenarioRng, 1450, 2300), randRange(scenarioRng, 55, 120)),
        behaviourType: 'wander',
        speed: Number(randRange(scenarioRng, 8, 11.5).toFixed(1)),
        wanderHeadingDeg: randRange(scenarioRng, 0, 360),
        departTick: randInt(scenarioRng, 2400, 3300),
      },
      // Ridge-masked hostile weaving low behind the dynamically placed ridge
      {
        tick: fpv1Tick,
        classId: 'fpv_kamikaze',
        pos: polarPos(
          (ridgeBearing + randRange(scenarioRng, -12, 12) + 360) % 360,
          randRange(scenarioRng, 4900, 5600),
          randRange(scenarioRng, 58, 78)
        ),
        behaviourType: 'ingress_evasive',
        speed: Number(randRange(scenarioRng, 28, 32.5).toFixed(1)),
        weaveAmplitudeDeg: randRange(scenarioRng, 14, 24),
        weaveFreqRadPerSec: randRange(scenarioRng, 0.32, 0.54),
        weavePhaseRad: randRange(scenarioRng, 0, Math.PI * 2),
        diveAltM: randRange(scenarioRng, 14, 22),
        maxTurnRateDegPerSec: randRange(scenarioRng, 36, 48),
        role: 'striker',
      },
      {
        tick: quadTick,
        classId: 'commercial_quad',
        pos: start,
        behaviourType: 'transit',
        speed: Number(randRange(scenarioRng, 11, 15).toFixed(1)),
        transitWaypointB: end,
      },
      // Second high-altitude hostile executing curved arc or flank maneuver
      buildDynamicHostileSchedule(scenarioRng, {
        tick: fpv2Tick,
        classId: scenarioRng.next() < 0.35 ? 'fpv_fiber' : 'fpv_kamikaze',
        bearingDeg: otherBearings[2]!,
        rangeM: randRange(scenarioRng, 3650, 4400),
        altM: randRange(scenarioRng, 120, 195),
        speed: Number(randRange(scenarioRng, 26.5, 31.5).toFixed(1)),
      }),
    ];

    spawns.sort((a, b) => a.tick - b.tick);
    return { environment: RIDGE_RUNNER_ENV, terrainFeatures, spawns };
  }

  // live:city_edge_night — 360° randomized urban night intrusion with non-linear strike paths
  const bearings = buildRandomizedBearings(scenarioRng, 6);
  const bird1Tick = randInt(scenarioRng, 70, 210);
  const fpv1Tick = randInt(scenarioRng, bird1Tick + 90, 500);
  const quadTick = randInt(scenarioRng, fpv1Tick + 100, 820);
  const reconTick = randInt(scenarioRng, 300, 720);
  const bird2Tick = randInt(scenarioRng, quadTick + 120, 1220);
  const fpv2Tick = randInt(scenarioRng, bird2Tick + 100, 1520);

  const { start, end } = buildRotatedCorridor(
    scenarioRng,
    bearings[2]!,
    randRange(scenarioRng, 1200, 1750),
    randRange(scenarioRng, 1100, 1600),
    randRange(scenarioRng, 60, 110)
  );

  const spawns: ScenarioSpawnSchedule[] = [
    {
      tick: bird1Tick,
      classId: 'bird',
      pos: polarPos(bearings[0]!, randRange(scenarioRng, 1450, 2250), randRange(scenarioRng, 45, 95)),
      behaviourType: 'wander',
      speed: Number(randRange(scenarioRng, 7.5, 10.5).toFixed(1)),
      wanderHeadingDeg: randRange(scenarioRng, 0, 360),
      departTick: randInt(scenarioRng, 2300, 3000),
    },
    buildDynamicHostileSchedule(scenarioRng, {
      tick: fpv1Tick,
      classId: 'fpv_kamikaze',
      bearingDeg: bearings[1]!,
      rangeM: randRange(scenarioRng, 3450, 4250),
      altM: randRange(scenarioRng, 42, 78),
      speed: Number(randRange(scenarioRng, 25.5, 30.5).toFixed(1)),
    }),
    {
      tick: quadTick,
      classId: 'commercial_quad',
      pos: start,
      behaviourType: 'transit',
      speed: Number(randRange(scenarioRng, 11, 15).toFixed(1)),
      transitWaypointB: end,
    },
    {
      tick: reconTick,
      classId: 'fixed_wing_recon',
      pos: polarPos(bearings[3]!, randRange(scenarioRng, 2700, 3600), randRange(scenarioRng, 210, 320)),
      behaviourType: 'orbit_recon',
      speed: Number(randRange(scenarioRng, 20, 24.5).toFixed(1)),
      orbitRadiusM: randRange(scenarioRng, 1650, 2350),
      orbitDirection: scenarioRng.next() < 0.5 ? 1 : -1,
      maxTurnRateDegPerSec: randRange(scenarioRng, 18, 25),
      departTick: randInt(scenarioRng, 3300, 4100),
    },
    {
      tick: bird2Tick,
      classId: 'bird',
      pos: polarPos(bearings[4]!, randRange(scenarioRng, 1350, 2150), randRange(scenarioRng, 40, 88)),
      behaviourType: 'wander',
      speed: Number(randRange(scenarioRng, 8, 11).toFixed(1)),
      wanderHeadingDeg: randRange(scenarioRng, 0, 360),
      departTick: randInt(scenarioRng, 2600, 3400),
    },
    buildDynamicHostileSchedule(scenarioRng, {
      tick: fpv2Tick,
      classId: scenarioRng.next() < 0.45 ? 'fpv_fiber' : 'fpv_kamikaze',
      bearingDeg: bearings[5]!,
      rangeM: randRange(scenarioRng, 3000, 3900),
      altM: randRange(scenarioRng, 48, 92),
      speed: Number(randRange(scenarioRng, 27.0, 32.0).toFixed(1)),
    }),
  ];

  spawns.sort((a, b) => a.tick - b.tick);
  return { environment: CITY_EDGE_NIGHT_ENV, terrainFeatures: [], spawns };
}
