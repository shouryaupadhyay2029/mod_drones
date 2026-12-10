import { describe, expect, it } from 'vitest';
import {
  buildDenseAirPictureSpawns,
  createActor,
  Engine,
  Rng,
  updateActorBehaviour,
} from '../src/sim/index.js';
import { bearingDeg, vDist2D, vec3 } from '../src/sim/core/vec.js';

describe('Upgraded 3D Drone Physics & Full 360° Mission Randomization', () => {
  it('randomizes 360° drone spawn bearings across all quadrants for different seeds', () => {
    const seeds = ['rand-a1', 'rand-b2', 'rand-c3', 'rand-d4', 'rand-e5', 'rand-f6', 'rand-g7', 'rand-h8'];
    const firstFpvBearings: number[] = [];
    const quadrantsHit = new Set<number>();

    for (const seed of seeds) {
      const spawns = buildDenseAirPictureSpawns(new Rng(seed).fork('scenario'));
      expect(spawns).toHaveLength(13);

      const firstStriker = spawns.find((s) => s.role === 'striker');
      expect(firstStriker).toBeDefined();
      const b = bearingDeg(vec3(0, 0, 0), firstStriker!.pos);
      firstFpvBearings.push(Math.round(b));
      quadrantsHit.add(Math.floor(b / 90) % 4);
    }

    // Distinct bearings across seeds and multiple compass quadrants represented
    expect(new Set(firstFpvBearings).size).toBeGreaterThanOrEqual(6);
    expect(quadrantsHit.size).toBeGreaterThanOrEqual(3);
  });

  it('maintains 100% bit-exact determinism and snapshot/restore parity for upgraded dense_air_picture', () => {
    const engA = new Engine('physics-parity-99', 'dense_air_picture');
    const engB = new Engine('physics-parity-99', 'dense_air_picture');

    for (let t = 0; t < 1200; t++) {
      engA.step();
      engB.step();
    }
    expect(engA.getHash()).toBe(engB.getHash());

    const snap = engA.snapshot();
    const restored = Engine.restore(snap);
    for (let t = 0; t < 400; t++) {
      engA.step();
      restored.step();
    }
    expect(engA.getHash()).toBe(restored.getHash());
  });

  it('ingress_evasive weaves dynamically, dives in terminal phase, and impacts if unengaged', () => {
    const actor = createActor(
      1,
      'fpv_kamikaze',
      vec3(2200, 0, 90),
      {
        type: 'ingress_evasive',
        targetPos: vec3(0, 0, 14),
        headingDeg: 270,
        weaveAmplitudeDeg: 24,
        weaveFreqRadPerSec: 0.45,
        weavePhaseRad: 0.3,
        cruiseAltM: 90,
        diveAltM: 14,
        maxTurnRateDegPerSec: 42,
        elapsedSec: 0,
        gustDeg: 0,
        lastGustTick: 0,
      },
      30
    );

    const rng = new Rng('evasive-test');
    let hitAsset = false;
    let maxLateralDeviation = 0;
    let sawTerminalDive = false;

    for (let tick = 0; tick < 2400 && actor.state === 'active'; tick++) {
      updateActorBehaviour(actor, 0.05, tick, rng, () => {
        hitAsset = true;
      });
      maxLateralDeviation = Math.max(maxLateralDeviation, Math.abs(actor.pos.y));
      if (actor.terminal_lock && actor.vel.z < -1.0) {
        sawTerminalDive = true;
      }
    }

    expect(maxLateralDeviation).toBeGreaterThan(25);
    expect(sawTerminalDive).toBe(true);
    expect(hitAsset).toBe(true);
  });

  it('ingress_flank curves to off-axis dogleg waypoint before banking into target', () => {
    const actor = createActor(
      2,
      'fpv_fiber',
      vec3(0, 2600, 70),
      {
        type: 'ingress_flank',
        flankWaypoint: vec3(1300, 1200, 70),
        targetPos: vec3(0, 0, 14),
        phase: 'flank',
        headingDeg: 135,
        weaveAmplitudeDeg: 12,
        weavePhaseRad: 0,
        cruiseAltM: 70,
        diveAltM: 14,
        maxTurnRateDegPerSec: 45,
        elapsedSec: 0,
      },
      29
    );

    const rng = new Rng('flank-test');
    let hitAsset = false;
    let maxX = 0;

    for (let tick = 0; tick < 3000 && actor.state === 'active'; tick++) {
      updateActorBehaviour(actor, 0.05, tick, rng, () => {
        hitAsset = true;
      });
      maxX = Math.max(maxX, actor.pos.x);
    }

    expect(maxX).toBeGreaterThan(750);
    expect(actor.behaviour.type === 'ingress_flank' && actor.behaviour.phase).toBe('commit');
    expect(hitAsset).toBe(true);
  });

  it('orbit_recon smoothly captures a circular standoff surveillance orbit without hitting base', () => {
    const actor = createActor(
      3,
      'fixed_wing_recon',
      vec3(0, 2800, 240),
      {
        type: 'orbit_recon',
        orbitRadiusM: 1800,
        orbitAltM: 240,
        direction: 1,
        headingDeg: 180,
        maxTurnRateDegPerSec: 22,
        elapsedSec: 0,
      },
      23
    );

    const rng = new Rng('orbit-test');
    let hitAsset = false;
    let minRange = Infinity;

    for (let tick = 0; tick < 2000 && actor.state === 'active'; tick++) {
      updateActorBehaviour(actor, 0.05, tick, rng, () => {
        hitAsset = true;
      });
      minRange = Math.min(minRange, vDist2D(actor.pos, vec3(0, 0, 0)));
    }

    expect(hitAsset).toBe(false);
    expect(minRange).toBeGreaterThan(1000);
    expect(vDist2D(actor.pos, vec3(0, 0, 0))).toBeLessThan(2600);
  });

  it('decoy_feint sprints inward then breaks away tangentially without impacting asset', () => {
    const actor = createActor(
      4,
      'decoy_drone',
      vec3(3000, 0, 70),
      {
        type: 'decoy_feint',
        breakawayRangeM: 1300,
        breakawayDir: 1,
        phase: 'approach',
        headingDeg: 270,
        cruiseAltM: 70,
        maxTurnRateDegPerSec: 40,
        elapsedSec: 0,
      },
      28
    );

    const rng = new Rng('decoy-feint-test');
    let hitAsset = false;
    let minRange = Infinity;

    for (let tick = 0; tick < 3600 && actor.state === 'active'; tick++) {
      updateActorBehaviour(actor, 0.05, tick, rng, () => {
        hitAsset = true;
      });
      minRange = Math.min(minRange, vDist2D(actor.pos, vec3(0, 0, 0)));
    }

    expect(hitAsset).toBe(false);
    expect(actor.behaviour.type === 'decoy_feint' && actor.behaviour.phase).toBe('breakaway');
    expect(minRange).toBeGreaterThan(750);
    expect(minRange).toBeLessThan(1400);
  });

  it('ingress_curved_arc sweeps through curved multi-waypoints before terminal commit', () => {
    const actor = createActor(
      5,
      'fpv_kamikaze',
      vec3(0, 3200, 65),
      {
        type: 'ingress_curved_arc',
        waypoints: [vec3(1500, 1800, 65), vec3(1350, 450, 105)],
        waypointIndex: 0,
        targetPos: vec3(0, 0, 14),
        headingDeg: 135,
        weaveAmplitudeDeg: 10,
        weavePhaseRad: 0.4,
        cruiseAltM: 65,
        popupAltM: 105,
        diveAltM: 14,
        maxTurnRateDegPerSec: 48,
        elapsedSec: 0,
      },
      30
    );

    const rng = new Rng('curved-arc-test');
    let hitAsset = false;
    let maxX = 0;
    let maxZ = 0;

    for (let tick = 0; tick < 3600 && actor.state === 'active'; tick++) {
      updateActorBehaviour(actor, 0.05, tick, rng, () => {
        hitAsset = true;
      });
      maxX = Math.max(maxX, actor.pos.x);
      maxZ = Math.max(maxZ, actor.pos.z);
    }

    expect(maxX).toBeGreaterThan(950);
    expect(maxZ).toBeGreaterThan(85);
    expect(hitAsset).toBe(true);
  });

  it('randomizes 360° spawn positions and terrain across all live:* UI scenarios', () => {
    const liveIds = ['live:dawn_intrusion', 'live:ridge_runner', 'live:city_edge_night'] as const;
    for (const scId of liveIds) {
      const hashes = new Set<string>();
      for (const seed of ['alpha-1', 'beta-2', 'gamma-3', 'delta-4']) {
        const eng = new Engine(seed, scId);
        for (let t = 0; t < 400; t++) eng.step();
        hashes.add(eng.getHash());
      }
      expect(hashes.size).toBe(4);

      // Bit-exact repeatability for a given seed
      const eng1 = new Engine('repeat-check-7', scId);
      const eng2 = new Engine('repeat-check-7', scId);
      for (let t = 0; t < 400; t++) {
        eng1.step();
        eng2.step();
      }
      expect(eng1.getHash()).toBe(eng2.getHash());
    }
  });
});
