import { Rng } from '../core/rng.js';
import { createEnvironment, Environment } from '../model/environment.js';
import { TerrainFeature } from '../model/terrain.js';
import { buildCityEdgeNightSpawns, CITY_EDGE_NIGHT_ENV } from './cityEdgeNight.js';
import { buildDawnIntrusionSpawns, ScenarioSpawnSchedule } from './dawnIntrusion.js';
import { buildDenseAirPictureSpawns, DENSE_AIR_PICTURE_ENV } from './denseAirPicture.js';
import {
  buildRidgeRunnerSpawns,
  RIDGE_RUNNER_ENV,
  RIDGE_RUNNER_FEATURES,
} from './ridgeRunner.js';

export * from './cityEdgeNight.js';
export * from './dawnIntrusion.js';
export * from './denseAirPicture.js';
export * from './dynamicLive.js';
export * from './generator.js';
export * from './capacity.js';
export * from './ridgeRunner.js';
export * from './sandbox.js';
export * from './swarm.js';

export interface ScenarioDef {
  id: string;
  title: string;
  description: string;
  environment: Environment;
  terrainFeatures?: TerrainFeature[];
  durationLimitTicks: number; // 4800 default
  buildSpawns: (scenarioRng: Rng) => ScenarioSpawnSchedule[];
}

export const SCENARIOS: Record<string, ScenarioDef> = {
  dawn_intrusion: {
    id: 'dawn_intrusion',
    title: 'Dawn Intrusion',
    description:
      'Single hostile FPV ingress with civilian quadcopter and avian clutter in rural conditions.',
    environment: createEnvironment({
      timeOfDay: 'dusk',
      weather: 'clear',
      visibilityKm: 10,
      ewLevel: 'none',
      terrainKind: 'rural',
    }),
    durationLimitTicks: 4800,
    buildSpawns: buildDawnIntrusionSpawns,
  },
  ridge_runner: {
    id: 'ridge_runner',
    title: 'Ridge Runner',
    description:
      'Dual hostile FPV ingress utilizing terrain ridge masking in hilly fog conditions with light EW.',
    environment: RIDGE_RUNNER_ENV,
    terrainFeatures: RIDGE_RUNNER_FEATURES,
    durationLimitTicks: 4800,
    buildSpawns: buildRidgeRunnerSpawns,
  },
  city_edge_night: {
    id: 'city_edge_night',
    title: 'City Edge Night',
    description:
      'Dual hostile FPV ingress in dense urban clutter with rain and light EW.',
    environment: CITY_EDGE_NIGHT_ENV,
    durationLimitTicks: 4800,
    buildSpawns: buildCityEdgeNightSpawns,
  },
  dense_air_picture: {
    id: 'dense_air_picture',
    title: 'Multi-Threat Tactical Airspace',
    description:
      'High-density realistic operational airspace with 13 simultaneous air objects: multi-axis FPV kamikaze strikes, fixed-wing recon UAV, fiber-optic drones, civilian quadcopters, and avian clutter.',
    environment: DENSE_AIR_PICTURE_ENV,
    durationLimitTicks: 4800,
    buildSpawns: buildDenseAirPictureSpawns,
  },
};
