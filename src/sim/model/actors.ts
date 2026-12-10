import { DEG_TO_RAD, dCos, dSin } from '../core/dmath.js';
import { Rng } from '../core/rng.js';
import { bearingDeg, vDist2D, Vec3, vec3, vNormalize, vScale } from '../core/vec.js';
import { THREAT_LIBRARY, ThreatClassId } from './threats.js';

export type ActorState = 'active' | 'neutralized' | 'left_area' | 'impacted';

export type ActorBehaviour =
  | { type: 'ingress_direct'; targetPos?: Vec3 }
  | {
      type: 'ingress_evasive';
      targetPos?: Vec3;
      headingDeg: number;
      weaveAmplitudeDeg: number;
      weaveFreqRadPerSec: number;
      weavePhaseRad: number;
      cruiseAltM: number;
      diveAltM: number;
      maxTurnRateDegPerSec: number;
      elapsedSec: number;
      gustDeg: number;
      lastGustTick: number;
    }
  | {
      type: 'ingress_flank';
      flankWaypoint: Vec3;
      targetPos?: Vec3;
      phase: 'flank' | 'commit';
      headingDeg: number;
      weaveAmplitudeDeg: number;
      weavePhaseRad: number;
      cruiseAltM: number;
      diveAltM: number;
      maxTurnRateDegPerSec: number;
      elapsedSec: number;
    }
  | {
      type: 'ingress_curved_arc';
      waypoints: Vec3[];
      waypointIndex: number;
      targetPos?: Vec3;
      headingDeg: number;
      weaveAmplitudeDeg: number;
      weavePhaseRad: number;
      cruiseAltM: number;
      popupAltM: number;
      diveAltM: number;
      maxTurnRateDegPerSec: number;
      elapsedSec: number;
    }
  | {
      type: 'orbit_recon';
      orbitRadiusM: number;
      orbitAltM: number;
      direction: 1 | -1; // 1 = CW, -1 = CCW
      headingDeg: number;
      maxTurnRateDegPerSec: number;
      elapsedSec: number;
    }
  | {
      type: 'decoy_feint';
      breakawayRangeM: number;
      breakawayDir: 1 | -1;
      phase: 'approach' | 'breakaway';
      headingDeg: number;
      breakawayHeadingDeg?: number;
      cruiseAltM: number;
      maxTurnRateDegPerSec: number;
      elapsedSec: number;
    }
  | { type: 'transit'; waypointA: Vec3; waypointB: Vec3 }
  | { type: 'wander'; headingDeg: number; pitchDeg: number; speed: number; lastHeadingChangeTick: number }
  | { type: 'depart'; headingDeg?: number }
  | { type: 'neutralized' };

export interface Actor {
  id: number;
  classId: ThreatClassId;
  pos: Vec3;
  vel: Vec3;
  state: ActorState;
  behaviour: ActorBehaviour;
  speed: number;
  departTick?: number;
  neutralizedTick?: number;
  neutralizedDistanceToAsset?: number;
  groupId?: number | string;
  role?: 'striker' | 'decoy';
  terminal_lock?: boolean;
}

function wrapAngleDeltaDeg(targetDeg: number, currentDeg: number): number {
  let delta = ((targetDeg - currentDeg + 540) % 360) - 180;
  if (delta < -180) delta += 360;
  return delta;
}

function steerHeadingDeg(currentDeg: number, targetDeg: number, maxTurnDeg: number): number {
  const delta = wrapAngleDeltaDeg(targetDeg, currentDeg);
  const clamped = Math.max(-maxTurnDeg, Math.min(maxTurnDeg, delta));
  return (currentDeg + clamped + 360) % 360;
}

export function createActor(
  id: number,
  classId: ThreatClassId,
  pos: Vec3,
  behaviour: ActorBehaviour,
  speed?: number
): Actor {
  const threatClass = THREAT_LIBRARY[classId];
  const chosenSpeed = speed ?? (threatClass.speedRangeMps[0] + threatClass.speedRangeMps[1]) / 2;

  let initialVel = vec3(0, 0, 0);
  if (behaviour.type === 'ingress_direct') {
    const targetPos = behaviour.targetPos ?? vec3(0, 0, pos.z);
    const toAsset = vec3(targetPos.x - pos.x, targetPos.y - pos.y, targetPos.z - pos.z);
    initialVel = vScale(vNormalize(toAsset), chosenSpeed);
  } else if (
    behaviour.type === 'ingress_evasive' ||
    behaviour.type === 'ingress_flank' ||
    behaviour.type === 'ingress_curved_arc' ||
    behaviour.type === 'orbit_recon' ||
    behaviour.type === 'decoy_feint'
  ) {
    const hRad = behaviour.headingDeg * DEG_TO_RAD;
    initialVel = {
      x: chosenSpeed * dSin(hRad),
      y: chosenSpeed * dCos(hRad),
      z: 0,
    };
  } else if (behaviour.type === 'transit') {
    const toB = {
      x: behaviour.waypointB.x - behaviour.waypointA.x,
      y: behaviour.waypointB.y - behaviour.waypointA.y,
      z: behaviour.waypointB.z - behaviour.waypointA.z,
    };
    initialVel = vScale(vNormalize(toB), chosenSpeed);
  } else if (behaviour.type === 'wander') {
    const hRad = behaviour.headingDeg * DEG_TO_RAD;
    const pRad = behaviour.pitchDeg * DEG_TO_RAD;
    initialVel = {
      x: chosenSpeed * dSin(hRad) * dCos(pRad),
      y: chosenSpeed * dCos(hRad) * dCos(pRad),
      z: chosenSpeed * dSin(pRad),
    };
  } else if (behaviour.type === 'depart') {
    const distFromOrigin = vDist2D(pos, vec3(0, 0, 0));
    const outDir =
      distFromOrigin > 0 ? vNormalize(vec3(pos.x, pos.y, 0)) : vec3(0, 1, 0);
    initialVel = vScale(outDir, chosenSpeed);
  }

  return {
    id,
    classId,
    pos: { ...pos },
    vel: initialVel,
    state: 'active',
    behaviour,
    speed: chosenSpeed,
    terminal_lock: false,
  };
}

export function updateActorBehaviour(
  actor: Actor,
  dt: number,
  currentTick: number,
  actorRng: Rng,
  onAssetHit: (actor: Actor) => void,
  onDecoyImpact?: (actor: Actor) => void
): void {
  if (actor.state !== 'active') {
    actor.vel = vec3(0, 0, 0);
    return;
  }

  // Terminal optical lock: hostile FPVs switch to autonomous optical targeting under 800m
  if ((actor.classId === 'fpv_kamikaze' || actor.classId === 'fpv_fiber') && actor.state === 'active') {
    const distToAsset = vDist2D(actor.pos, vec3(0, 0, 0));
    if (distToAsset < 800) {
      actor.terminal_lock = true;
    }
  }

  // At departTick the actor becomes state 'left_area' immediately (exits coverage)
  if (actor.departTick !== undefined && currentTick >= actor.departTick) {
    actor.state = 'left_area';
    actor.vel = vec3(0, 0, 0);
    return;
  }

  switch (actor.behaviour.type) {
    case 'ingress_direct': {
      const assetPos = actor.behaviour.targetPos ?? vec3(0, 0, actor.pos.z);
      const toAsset = {
        x: assetPos.x - actor.pos.x,
        y: assetPos.y - actor.pos.y,
        z: assetPos.z - actor.pos.z,
      };
      const dist2D = vDist2D(actor.pos, vec3(0, 0, 0));

      if (dist2D <= 25) {
        actor.state = 'impacted';
        actor.vel = vec3(0, 0, 0);
        if (actor.classId === 'decoy_drone' || actor.role === 'decoy') {
          onDecoyImpact?.(actor);
        } else {
          onAssetHit(actor);
        }
        return;
      }

      actor.vel = vScale(vNormalize(toAsset), actor.speed);
      actor.pos.x += actor.vel.x * dt;
      actor.pos.y += actor.vel.y * dt;
      actor.pos.z += actor.vel.z * dt;
      break;
    }

    case 'ingress_evasive': {
      const b = actor.behaviour;
      const assetPos = b.targetPos ?? vec3(0, 0, b.diveAltM);
      const dist2D = vDist2D(actor.pos, vec3(0, 0, 0));

      if (dist2D <= 25) {
        actor.state = 'impacted';
        actor.vel = vec3(0, 0, 0);
        if (actor.classId === 'decoy_drone' || actor.role === 'decoy') {
          onDecoyImpact?.(actor);
        } else {
          onAssetHit(actor);
        }
        return;
      }

      b.elapsedSec += dt;

      // Refresh deterministic wind gust perturbation every ~1.5s (30 ticks)
      if (currentTick - b.lastGustTick >= 30) {
        b.lastGustTick = currentTick;
        b.gustDeg = (actorRng.next() - 0.5) * 14;
      }

      const directBearing = bearingDeg(actor.pos, assetPos);
      // Taper weave smoothly inside 650m so terminal strike stays lethal while preserving curved trails
      const weaveScale = dist2D < 650 ? Math.max(0.08, dist2D / 650) : 1.0;
      const weaveOffset =
        dSin(b.elapsedSec * b.weaveFreqRadPerSec + b.weavePhaseRad) *
        b.weaveAmplitudeDeg *
        weaveScale;
      const desiredHeading = (directBearing + weaveOffset + b.gustDeg * weaveScale + 360) % 360;

      // Terminal high-G dive acceleration under 950m (realistic FPV terminal sprint)
      const inTerminalDive = dist2D < 950;
      const activeTurnRate = inTerminalDive ? b.maxTurnRateDegPerSec * 1.45 : b.maxTurnRateDegPerSec;
      b.headingDeg = steerHeadingDeg(b.headingDeg, desiredHeading, activeTurnRate * dt);

      const effectiveSpeed = inTerminalDive ? actor.speed * 1.18 : actor.speed;
      const desiredAlt = inTerminalDive
        ? Math.max(b.diveAltM, b.diveAltM + (dist2D / 950) * (b.cruiseAltM - b.diveAltM))
        : b.cruiseAltM + dSin(b.elapsedSec * 0.65 + b.weavePhaseRad) * 11;
      const altErr = desiredAlt - actor.pos.z;
      const maxVz = inTerminalDive ? 11.5 : 4.5;
      const vz = Math.max(-maxVz, Math.min(maxVz, altErr * 1.2));
      const horizSpeed = Math.sqrt(Math.max(4, effectiveSpeed * effectiveSpeed - vz * vz));
      const hRad = b.headingDeg * DEG_TO_RAD;

      actor.vel = {
        x: horizSpeed * dSin(hRad),
        y: horizSpeed * dCos(hRad),
        z: vz,
      };
      actor.pos.x += actor.vel.x * dt;
      actor.pos.y += actor.vel.y * dt;
      actor.pos.z = Math.max(10, actor.pos.z + actor.vel.z * dt);
      break;
    }

    case 'ingress_flank': {
      const b = actor.behaviour;
      const assetPos = b.targetPos ?? vec3(0, 0, b.diveAltM);
      const dist2D = vDist2D(actor.pos, vec3(0, 0, 0));

      if (dist2D <= 25) {
        actor.state = 'impacted';
        actor.vel = vec3(0, 0, 0);
        if (actor.classId === 'decoy_drone' || actor.role === 'decoy') {
          onDecoyImpact?.(actor);
        } else {
          onAssetHit(actor);
        }
        return;
      }

      b.elapsedSec += dt;

      // Transition from deceptive off-axis flank into hard J-hook attack commit
      if (b.phase === 'flank') {
        const distToWp = vDist2D(actor.pos, b.flankWaypoint);
        if (distToWp <= 320 || dist2D <= 1350) {
          b.phase = 'commit';
        }
      }

      const activeTarget = b.phase === 'flank' ? b.flankWaypoint : assetPos;
      const baseBearing = bearingDeg(actor.pos, activeTarget);
      const weaveScale = b.phase === 'commit' && dist2D < 600 ? Math.max(0.05, dist2D / 600) : 0.75;
      const weaveOffset = dSin(b.elapsedSec * 0.55 + b.weavePhaseRad) * b.weaveAmplitudeDeg * weaveScale;
      const desiredHeading = (baseBearing + weaveOffset + 360) % 360;

      const isTerminal = b.phase === 'commit' && dist2D < 950;
      const turnRate = b.phase === 'commit' ? b.maxTurnRateDegPerSec * 1.55 : b.maxTurnRateDegPerSec;
      b.headingDeg = steerHeadingDeg(b.headingDeg, desiredHeading, turnRate * dt);

      const effectiveSpeed = isTerminal ? actor.speed * 1.2 : actor.speed;
      const desiredAlt = isTerminal
        ? Math.max(b.diveAltM, b.diveAltM + (dist2D / 950) * (b.cruiseAltM - b.diveAltM))
        : b.cruiseAltM + dCos(b.elapsedSec * 0.5 + b.weavePhaseRad) * 9;
      const altErr = desiredAlt - actor.pos.z;
      const maxVz = isTerminal ? 12 : 4;
      const vz = Math.max(-maxVz, Math.min(maxVz, altErr * 1.15));
      const horizSpeed = Math.sqrt(Math.max(4, effectiveSpeed * effectiveSpeed - vz * vz));
      const hRad = b.headingDeg * DEG_TO_RAD;

      actor.vel = {
        x: horizSpeed * dSin(hRad),
        y: horizSpeed * dCos(hRad),
        z: vz,
      };
      actor.pos.x += actor.vel.x * dt;
      actor.pos.y += actor.vel.y * dt;
      actor.pos.z = Math.max(12, actor.pos.z + actor.vel.z * dt);
      break;
    }

    case 'ingress_curved_arc': {
      const b = actor.behaviour;
      const assetPos = b.targetPos ?? vec3(0, 0, b.diveAltM);
      const dist2D = vDist2D(actor.pos, vec3(0, 0, 0));

      if (dist2D <= 25) {
        actor.state = 'impacted';
        actor.vel = vec3(0, 0, 0);
        if (actor.classId === 'decoy_drone' || actor.role === 'decoy') {
          onDecoyImpact?.(actor);
        } else {
          onAssetHit(actor);
        }
        return;
      }

      b.elapsedSec += dt;

      // Advance smoothly through curved intermediate waypoints before terminal commit
      while (b.waypointIndex < b.waypoints.length) {
        const wp = b.waypoints[b.waypointIndex]!;
        if (vDist2D(actor.pos, wp) <= 340 || dist2D <= 1050) {
          b.waypointIndex += 1;
        } else {
          break;
        }
      }

      const inFinalLeg = b.waypointIndex >= b.waypoints.length;
      const activeTarget = inFinalLeg ? assetPos : b.waypoints[b.waypointIndex]!;
      const baseBearing = bearingDeg(actor.pos, activeTarget);
      const weaveScale = inFinalLeg && dist2D < 600 ? Math.max(0.06, dist2D / 600) : 0.65;
      const weaveOffset =
        dSin(b.elapsedSec * 0.62 + b.weavePhaseRad) * b.weaveAmplitudeDeg * weaveScale;
      const desiredHeading = (baseBearing + weaveOffset + 360) % 360;

      const isTerminal = inFinalLeg && dist2D < 950;
      const turnRate = isTerminal ? b.maxTurnRateDegPerSec * 1.55 : b.maxTurnRateDegPerSec;
      b.headingDeg = steerHeadingDeg(b.headingDeg, desiredHeading, turnRate * dt);

      const effectiveSpeed = isTerminal ? actor.speed * 1.2 : actor.speed;
      // Mid-course altitude pop-up or nap-of-the-earth contour before terminal dive
      const desiredAlt = isTerminal
        ? Math.max(b.diveAltM, b.diveAltM + (dist2D / 950) * (b.cruiseAltM - b.diveAltM))
        : b.waypointIndex === 1
          ? b.popupAltM + dSin(b.elapsedSec * 0.5 + b.weavePhaseRad) * 8
          : b.cruiseAltM + dCos(b.elapsedSec * 0.45 + b.weavePhaseRad) * 9;
      const altErr = desiredAlt - actor.pos.z;
      const maxVz = isTerminal ? 12.5 : 5.5;
      const vz = Math.max(-maxVz, Math.min(maxVz, altErr * 1.25));
      const horizSpeed = Math.sqrt(Math.max(4, effectiveSpeed * effectiveSpeed - vz * vz));
      const hRad = b.headingDeg * DEG_TO_RAD;

      actor.vel = {
        x: horizSpeed * dSin(hRad),
        y: horizSpeed * dCos(hRad),
        z: vz,
      };
      actor.pos.x += actor.vel.x * dt;
      actor.pos.y += actor.vel.y * dt;
      actor.pos.z = Math.max(12, actor.pos.z + actor.vel.z * dt);
      break;
    }

    case 'orbit_recon': {
      const b = actor.behaviour;
      b.elapsedSec += dt;
      const dist2D = vDist2D(actor.pos, vec3(0, 0, 0));

      // Tangent bearing + proportional radial correction smoothly captures a circular standoff orbit
      const bearingFromOrigin = bearingDeg(vec3(0, 0, 0), actor.pos);
      const tangentBearing = (bearingFromOrigin + b.direction * 90 + 360) % 360;
      const radialErr = dist2D - b.orbitRadiusM;
      const radialCorrectionDeg = Math.max(-68, Math.min(68, (radialErr / 600) * 52));
      const desiredHeading = (tangentBearing + b.direction * radialCorrectionDeg + 360) % 360;

      b.headingDeg = steerHeadingDeg(b.headingDeg, desiredHeading, b.maxTurnRateDegPerSec * dt);

      const desiredAlt = b.orbitAltM + dSin(b.elapsedSec * 0.28) * 14;
      const vz = Math.max(-3, Math.min(3, (desiredAlt - actor.pos.z) * 0.8));
      const horizSpeed = Math.sqrt(Math.max(4, actor.speed * actor.speed - vz * vz));
      const hRad = b.headingDeg * DEG_TO_RAD;

      actor.vel = {
        x: horizSpeed * dSin(hRad),
        y: horizSpeed * dCos(hRad),
        z: vz,
      };
      actor.pos.x += actor.vel.x * dt;
      actor.pos.y += actor.vel.y * dt;
      actor.pos.z = Math.max(80, actor.pos.z + actor.vel.z * dt);

      if (dist2D >= 8000) {
        actor.state = 'left_area';
        actor.vel = vec3(0, 0, 0);
      }
      break;
    }

    case 'decoy_feint': {
      const b = actor.behaviour;
      b.elapsedSec += dt;
      const dist2D = vDist2D(actor.pos, vec3(0, 0, 0));

      if (b.phase === 'approach' && dist2D <= b.breakawayRangeM) {
        b.phase = 'breakaway';
        const bearingFromOrigin = bearingDeg(vec3(0, 0, 0), actor.pos);
        // Peel off tangentially/outward to draw fire without hitting asset
        b.breakawayHeadingDeg = (bearingFromOrigin + b.breakawayDir * 72 + 360) % 360;
      }

      let desiredHeading: number;
      if (b.phase === 'approach') {
        const directBearing = bearingDeg(actor.pos, vec3(0, 0, b.cruiseAltM));
        const subtleWeave = dSin(b.elapsedSec * 0.7) * 9;
        desiredHeading = (directBearing + subtleWeave + 360) % 360;
      } else {
        desiredHeading =
          b.breakawayHeadingDeg ??
          ((bearingDeg(vec3(0, 0, 0), actor.pos) + b.breakawayDir * 70 + 360) % 360);
      }

      b.headingDeg = steerHeadingDeg(b.headingDeg, desiredHeading, b.maxTurnRateDegPerSec * dt);
      const desiredAlt = b.cruiseAltM + dSin(b.elapsedSec * 0.45) * 8;
      const vz = Math.max(-3.5, Math.min(3.5, (desiredAlt - actor.pos.z) * 0.9));
      const horizSpeed = Math.sqrt(Math.max(4, actor.speed * actor.speed - vz * vz));
      const hRad = b.headingDeg * DEG_TO_RAD;

      actor.vel = {
        x: horizSpeed * dSin(hRad),
        y: horizSpeed * dCos(hRad),
        z: vz,
      };
      actor.pos.x += actor.vel.x * dt;
      actor.pos.y += actor.vel.y * dt;
      actor.pos.z = Math.max(18, actor.pos.z + actor.vel.z * dt);

      if (dist2D >= 8000) {
        actor.state = 'left_area';
        actor.vel = vec3(0, 0, 0);
      }
      break;
    }

    case 'transit': {
      actor.pos.x += actor.vel.x * dt;
      actor.pos.y += actor.vel.y * dt;
      actor.pos.z += actor.vel.z * dt;

      // Leaves area at 8 km from origin or upon completing transit past waypoint B
      const distFromOrigin = vDist2D(actor.pos, vec3(0, 0, 0));
      const distFromStart = vDist2D(actor.pos, actor.behaviour.waypointA);
      const totalDist = vDist2D(actor.behaviour.waypointB, actor.behaviour.waypointA);

      if (distFromOrigin >= 8000 || (totalDist > 0 && distFromStart >= totalDist)) {
        actor.state = 'left_area';
        actor.vel = vec3(0, 0, 0);
      }
      break;
    }

    case 'wander': {
      const b = actor.behaviour;
      // Heading change drawn from actor rng each ~1s (20 ticks)
      if (currentTick - b.lastHeadingChangeTick >= 20) {
        b.lastHeadingChangeTick = currentTick;

        const distFromOrigin = vDist2D(actor.pos, vec3(0, 0, 0));
        if (distFromOrigin >= 7000) {
          // Steer back towards origin
          b.headingDeg = bearingDeg(actor.pos, vec3(0, 0, 0));
        } else {
          // Small random turn in [-30, 30] deg
          const turn = (actorRng.next() - 0.5) * 60;
          b.headingDeg = (b.headingDeg + turn + 360) % 360;
        }

        // Slight altitude adjustment [-10, 10] deg pitch
        b.pitchDeg = (actorRng.next() - 0.5) * 10;
        if (actor.pos.z < 20) b.pitchDeg = Math.abs(b.pitchDeg);
        if (actor.pos.z > 140) b.pitchDeg = -Math.abs(b.pitchDeg);

        const hRad = b.headingDeg * DEG_TO_RAD;
        const pRad = b.pitchDeg * DEG_TO_RAD;
        actor.vel = {
          x: actor.speed * dSin(hRad) * dCos(pRad),
          y: actor.speed * dCos(hRad) * dCos(pRad),
          z: actor.speed * dSin(pRad),
        };
      }

      actor.pos.x += actor.vel.x * dt;
      actor.pos.y += actor.vel.y * dt;
      actor.pos.z += actor.vel.z * dt;

      if (vDist2D(actor.pos, vec3(0, 0, 0)) >= 8000) {
        actor.state = 'left_area';
        actor.vel = vec3(0, 0, 0);
      }
      break;
    }

    case 'depart': {
      // Natural departure at class speed
      const distFromOrigin = vDist2D(actor.pos, vec3(0, 0, 0));
      if (distFromOrigin >= 8000) {
        actor.state = 'left_area';
        actor.vel = vec3(0, 0, 0);
        return;
      }

      const outDir =
        distFromOrigin > 0
          ? vNormalize(vec3(actor.pos.x, actor.pos.y, 0))
          : vec3(0, 1, 0);
      actor.vel = vScale(outDir, actor.speed);

      actor.pos.x += actor.vel.x * dt;
      actor.pos.y += actor.vel.y * dt;
      actor.pos.z += actor.vel.z * dt;

      if (vDist2D(actor.pos, vec3(0, 0, 0)) >= 8000) {
        actor.state = 'left_area';
        actor.vel = vec3(0, 0, 0);
      }
      break;
    }

    case 'neutralized': {
      actor.vel = vec3(0, 0, 0);
      break;
    }
  }
}
