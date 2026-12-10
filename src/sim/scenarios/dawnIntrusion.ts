import { DEG_TO_RAD, dCos, dSin } from '../core/dmath.js';
import { Rng } from '../core/rng.js';
import { bearingDeg, vec3, Vec3 } from '../core/vec.js';
import { Actor, createActor } from '../model/actors.js';
import { ThreatClassId } from '../model/threats.js';

export interface ScenarioSpawnSchedule {
  tick: number;
  classId: ThreatClassId;
  pos: Vec3;
  behaviourType:
    | 'wander'
    | 'transit'
    | 'ingress_direct'
    | 'ingress_evasive'
    | 'ingress_flank'
    | 'ingress_curved_arc'
    | 'orbit_recon'
    | 'decoy_feint';
  speed: number;
  transitWaypointB?: Vec3;
  departTick?: number;
  groupId?: number | string;
  role?: 'striker' | 'decoy';
  // Optional advanced flight physics parameters (used by upgraded behaviors)
  wanderHeadingDeg?: number;
  weaveAmplitudeDeg?: number;
  weaveFreqRadPerSec?: number;
  weavePhaseRad?: number;
  diveAltM?: number;
  maxTurnRateDegPerSec?: number;
  flankWaypoint?: Vec3;
  arcWaypoints?: Vec3[];
  popupAltM?: number;
  orbitRadiusM?: number;
  orbitDirection?: 1 | -1;
  breakawayRangeM?: number;
  breakawayDir?: 1 | -1;
}

export function buildDawnIntrusionSpawns(scenarioRng: Rng): ScenarioSpawnSchedule[] {
  // 1. Bird: t ~ 10s (200 ticks +- 5s), bearing ~ 40 deg +- 15 deg, range ~ 1.8 km (+- 200m)
  const birdTick = Math.max(50, 200 + Math.floor((scenarioRng.next() - 0.5) * 200));
  const birdBearingDeg = 40 + (scenarioRng.next() - 0.5) * 30;
  const birdRangeM = 1800 + (scenarioRng.next() - 0.5) * 400;
  const birdRad = birdBearingDeg * DEG_TO_RAD;
  const birdPos = vec3(birdRangeM * dSin(birdRad), birdRangeM * dCos(birdRad), 80);

  // 2. Commercial Quad: t ~ 20s (400 ticks +- 5s), transit passing ~ 1.2 km from asset
  const quadTick = Math.max(birdTick + 40, 400 + Math.floor((scenarioRng.next() - 0.5) * 200));
  const quadStandoffY = 1200 + (scenarioRng.next() - 0.5) * 200;
  const quadStartPos = vec3(-1100, quadStandoffY, 90);
  const quadEndPos = vec3(1100, quadStandoffY, 90);

  // 3. FPV Kamikaze: t ~ 45s (900 ticks +- 5s), bearing ~ 280 deg +- 15 deg, range 4 km, alt ~ 60m
  const fpvTick = Math.max(quadTick + 40, 900 + Math.floor((scenarioRng.next() - 0.5) * 200));
  const fpvBearingDeg = 280 + (scenarioRng.next() - 0.5) * 30;
  const fpvRangeM = 4000;
  const fpvRad = fpvBearingDeg * DEG_TO_RAD;
  const fpvPos = vec3(fpvRangeM * dSin(fpvRad), fpvRangeM * dCos(fpvRad), 60);

  // Bird depart time: seeded between t=120s and t=150s (2400 to 3000 ticks)
  const birdDepartTick = 2400 + Math.floor(scenarioRng.next() * 600);

  return [
    {
      tick: birdTick,
      classId: 'bird',
      pos: birdPos,
      behaviourType: 'wander',
      speed: 9,
      departTick: birdDepartTick,
    },
    {
      tick: quadTick,
      classId: 'commercial_quad',
      pos: quadStartPos,
      behaviourType: 'transit',
      speed: 12,
      transitWaypointB: quadEndPos,
    },
    {
      tick: fpvTick,
      classId: 'fpv_kamikaze',
      pos: fpvPos,
      behaviourType: 'ingress_direct',
      speed: 30,
    },
  ];
}

export function spawnScheduledActor(
  schedule: ScenarioSpawnSchedule,
  nextActorId: number
): Actor {
  let actor: Actor;
  if (schedule.behaviourType === 'ingress_direct') {
    actor = createActor(
      nextActorId,
      schedule.classId,
      schedule.pos,
      { type: 'ingress_direct', targetPos: vec3(0, 0, schedule.pos.z) },
      schedule.speed
    );
  } else if (schedule.behaviourType === 'ingress_evasive') {
    const initialHeading = bearingDeg(schedule.pos, vec3(0, 0, schedule.pos.z));
    actor = createActor(
      nextActorId,
      schedule.classId,
      schedule.pos,
      {
        type: 'ingress_evasive',
        targetPos: vec3(0, 0, schedule.diveAltM ?? 14),
        headingDeg: initialHeading,
        weaveAmplitudeDeg: schedule.weaveAmplitudeDeg ?? 22,
        weaveFreqRadPerSec: schedule.weaveFreqRadPerSec ?? 0.45,
        weavePhaseRad: schedule.weavePhaseRad ?? 0,
        cruiseAltM: schedule.pos.z,
        diveAltM: schedule.diveAltM ?? 14,
        maxTurnRateDegPerSec: schedule.maxTurnRateDegPerSec ?? 38,
        elapsedSec: 0,
        gustDeg: 0,
        lastGustTick: schedule.tick,
      },
      schedule.speed
    );
  } else if (schedule.behaviourType === 'ingress_flank') {
    const flankWp = schedule.flankWaypoint ?? vec3(-schedule.pos.y * 0.35, schedule.pos.x * 0.35, schedule.pos.z);
    const initialHeading = bearingDeg(schedule.pos, flankWp);
    actor = createActor(
      nextActorId,
      schedule.classId,
      schedule.pos,
      {
        type: 'ingress_flank',
        flankWaypoint: flankWp,
        targetPos: vec3(0, 0, schedule.diveAltM ?? 14),
        phase: 'flank',
        headingDeg: initialHeading,
        weaveAmplitudeDeg: schedule.weaveAmplitudeDeg ?? 14,
        weavePhaseRad: schedule.weavePhaseRad ?? 0,
        cruiseAltM: schedule.pos.z,
        diveAltM: schedule.diveAltM ?? 14,
        maxTurnRateDegPerSec: schedule.maxTurnRateDegPerSec ?? 44,
        elapsedSec: 0,
      },
      schedule.speed
    );
  } else if (schedule.behaviourType === 'ingress_curved_arc') {
    const waypoints = schedule.arcWaypoints ?? [
      vec3(-schedule.pos.y * 0.4, schedule.pos.x * 0.4, schedule.pos.z),
    ];
    const firstTarget = waypoints[0] ?? vec3(0, 0, schedule.pos.z);
    const initialHeading = bearingDeg(schedule.pos, firstTarget);
    actor = createActor(
      nextActorId,
      schedule.classId,
      schedule.pos,
      {
        type: 'ingress_curved_arc',
        waypoints,
        waypointIndex: 0,
        targetPos: vec3(0, 0, schedule.diveAltM ?? 14),
        headingDeg: initialHeading,
        weaveAmplitudeDeg: schedule.weaveAmplitudeDeg ?? 12,
        weavePhaseRad: schedule.weavePhaseRad ?? 0,
        cruiseAltM: schedule.pos.z,
        popupAltM: schedule.popupAltM ?? Math.max(30, schedule.pos.z + 25),
        diveAltM: schedule.diveAltM ?? 14,
        maxTurnRateDegPerSec: schedule.maxTurnRateDegPerSec ?? 46,
        elapsedSec: 0,
      },
      schedule.speed
    );
  } else if (schedule.behaviourType === 'orbit_recon') {
    const initialHeading = bearingDeg(schedule.pos, vec3(0, 0, schedule.pos.z));
    actor = createActor(
      nextActorId,
      schedule.classId,
      schedule.pos,
      {
        type: 'orbit_recon',
        orbitRadiusM: schedule.orbitRadiusM ?? 1950,
        orbitAltM: schedule.pos.z,
        direction: schedule.orbitDirection ?? 1,
        headingDeg: initialHeading,
        maxTurnRateDegPerSec: schedule.maxTurnRateDegPerSec ?? 22,
        elapsedSec: 0,
      },
      schedule.speed
    );
  } else if (schedule.behaviourType === 'decoy_feint') {
    const initialHeading = bearingDeg(schedule.pos, vec3(0, 0, schedule.pos.z));
    actor = createActor(
      nextActorId,
      schedule.classId,
      schedule.pos,
      {
        type: 'decoy_feint',
        breakawayRangeM: schedule.breakawayRangeM ?? 1300,
        breakawayDir: schedule.breakawayDir ?? 1,
        phase: 'approach',
        headingDeg: initialHeading,
        cruiseAltM: schedule.pos.z,
        maxTurnRateDegPerSec: schedule.maxTurnRateDegPerSec ?? 36,
        elapsedSec: 0,
      },
      schedule.speed
    );
  } else if (schedule.behaviourType === 'transit') {
    actor = createActor(
      nextActorId,
      schedule.classId,
      schedule.pos,
      {
        type: 'transit',
        waypointA: schedule.pos,
        waypointB: schedule.transitWaypointB ?? vec3(1100, 1200, 90),
      },
      schedule.speed
    );
  } else {
    actor = createActor(
      nextActorId,
      schedule.classId,
      schedule.pos,
      {
        type: 'wander',
        headingDeg: schedule.wanderHeadingDeg ?? 220,
        pitchDeg: 0,
        speed: schedule.speed,
        lastHeadingChangeTick: schedule.tick,
      },
      schedule.speed
    );
  }

  if (schedule.departTick !== undefined) {
    actor.departTick = schedule.departTick;
  }
  if (schedule.groupId !== undefined) {
    actor.groupId = schedule.groupId;
  }
  if (schedule.role !== undefined) {
    actor.role = schedule.role;
  }

  return actor;
}
