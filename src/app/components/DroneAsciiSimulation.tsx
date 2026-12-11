/* global requestAnimationFrame, cancelAnimationFrame */
import React, { useEffect, useRef } from 'react';

export interface DroneAsciiSimulationProps {
  className?: string;
  style?: React.CSSProperties;
  color?: string;
  backgroundColor?: string;
  fontSize?: number;
  autoRotate?: boolean;
  rotationSpeed?: number;
  enableMouseRotate?: boolean;
}

type PointKind =
  | 'body'
  | 'arm'
  | 'shroud'
  | 'motor'
  | 'propeller'
  | 'prop_blur'
  | 'camera'
  | 'lens'
  | 'antenna'
  | 'nav_port'
  | 'nav_stbd';

interface Point3D {
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  kind: PointKind;
}

interface AssembledPoint3D extends Point3D {
  scatterX: number;
  scatterY: number;
  scatterZ: number;
  startProgress: number;
  endProgress: number;
}

// Calibrated 13-step aerospace ASCII density ramp (delicate specular glints -> deep solid shadow)
const ASCII_RAMP = ' ·.:-=+*#%@▓█';

// All 24 permutations of 4 items for 100% crossing-free 1-to-1 corner matching
const PERMUTATIONS_4 = [
  [0, 1, 2, 3], [0, 1, 3, 2], [0, 2, 1, 3], [0, 2, 3, 1], [0, 3, 1, 2], [0, 3, 2, 1],
  [1, 0, 2, 3], [1, 0, 3, 2], [1, 2, 0, 3], [1, 2, 3, 0], [1, 3, 0, 2], [1, 3, 2, 0],
  [2, 0, 1, 3], [2, 0, 3, 1], [2, 1, 0, 3], [2, 1, 3, 0], [2, 3, 0, 1], [2, 3, 1, 0],
  [3, 0, 1, 2], [3, 0, 2, 1], [3, 1, 0, 2], [3, 1, 2, 0], [3, 2, 0, 1], [3, 2, 1, 0],
];

function matchRotorsToCorners(
  rotors: Array<{ screenX: number; screenY: number }>,
  cols: number,
  rows: number,
) {
  const corners = [
    { x: 0, y: 0 },
    { x: cols, y: 0 },
    { x: 0, y: rows },
    { x: cols, y: rows },
  ];

  let bestPerm = PERMUTATIONS_4[0]!;
  let bestCost = Infinity;

  for (let p = 0; p < PERMUTATIONS_4.length; p++) {
    const perm = PERMUTATIONS_4[p]!;
    let cost = 0;
    for (let i = 0; i < 4; i++) {
      const r = rotors[perm[i]!]!;
      const c = corners[i]!;
      const dx = r.screenX - c.x;
      const dy = r.screenY - c.y;
      cost += dx * dx + dy * dy;
    }
    if (cost < bestCost) {
      bestCost = cost;
      bestPerm = perm;
    }
  }

  return {
    tlPt: rotors[bestPerm[0]!]!,
    trPt: rotors[bestPerm[1]!]!,
    blPt: rotors[bestPerm[2]!]!,
    brPt: rotors[bestPerm[3]!]!,
  };
}

function createMulberry32(seed: number) {
  let s = seed;
  return () => {
    s |= 0;
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function cubicEaseOut(t: number): number {
  const f = Math.max(0, Math.min(1, t)) - 1.0;
  return f * f * f + 1.0;
}

function normalize3D(x: number, y: number, z: number): [number, number, number] {
  const len = Math.sqrt(x * x + y * y + z * z);
  if (len < 1e-6) return [0, 1, 0];
  return [x / len, y / len, z / len];
}

function createAssembledModel(basePoints: Point3D[]): AssembledPoint3D[] {
  const rng = createMulberry32(0x5a18a);

  return basePoints.map((pt) => {
    let startProgress = 0.0;
    let endProgress = 0.48;

    if (pt.kind === 'arm' || pt.kind === 'shroud') {
      startProgress = 0.14;
      endProgress = 0.68;
    } else if (pt.kind === 'motor' || pt.kind === 'nav_port' || pt.kind === 'nav_stbd') {
      startProgress = 0.26;
      endProgress = 0.78;
    } else if (pt.kind === 'camera' || pt.kind === 'lens' || pt.kind === 'antenna') {
      startProgress = 0.30;
      endProgress = 0.82;
    }

    const theta = rng() * Math.PI * 2;
    const phi = (rng() - 0.5) * Math.PI * 0.72;
    const dist = 2.4 + rng() * 3.8;

    let biasX = 0;
    let biasZ = 0;
    if (Math.abs(pt.x) > 0.15 || Math.abs(pt.z) > 0.15) {
      const dir = Math.atan2(pt.z, pt.x);
      biasX = Math.cos(dir) * 1.75;
      biasZ = Math.sin(dir) * 1.75;
    }

    return {
      ...pt,
      scatterX: Math.cos(phi) * Math.cos(theta) * dist + biasX,
      scatterY: Math.sin(phi) * (dist * 0.52),
      scatterZ: Math.cos(phi) * Math.sin(theta) * dist + biasZ,
      startProgress,
      endProgress,
    };
  });
}

/**
 * High-resolution procedural stealth tactical combat quadrotor (Anduril / Skydio X10D / DRDO silhouette):
 * - Chamfered hexagonal stealth canopy & dorsal avionics spine with recessed cooling louvers
 * - Swept dihedral X-truss carbon arms with seamless thick-walled 360° aerodynamic shrouds
 * - Copper-accented brushless motor stators & top hub bolts
 * - Multi-axis underslung EO/IR gimbal turret with glowing cyan telephoto & thermal lenses
 * - Pulsing port/starboard aviation navigation strobes + rear V-dipole telemetry antennas
 * - Swept tactical landing skids with angled shock struts
 */
function generateDroneModel(): Point3D[] {
  const points: Point3D[] = [];

  const addPt = (
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    kind: PointKind = 'body',
  ) => {
    const [normX, normY, normZ] = normalize3D(nx, ny, nz);
    points.push({ x, y, z, nx: normX, ny: normY, nz: normZ, kind });
  };

  // 1. Stealth-Chamfered Hexagonal Carbon Fuselage (tapered aerodynamic prow & tail)
  for (let z = -0.68; z <= 0.66; z += 0.022) {
    // Taper width aggressively toward front sensor nose and rear exhaust tail
    const halfWidth =
      z > 0.22
        ? Math.max(0.14, 0.42 - (z - 0.22) * 0.62)
        : z < -0.24
        ? Math.max(0.16, 0.42 - (-0.24 - z) * 0.58)
        : 0.42;

    for (let x = -halfWidth; x <= halfWidth; x += 0.022) {
      const edgeNorm = Math.abs(x) / Math.max(0.08, halfWidth);
      // Faceted stealth crown slope
      const deckY = 0.095 + (1 - edgeNorm * edgeNorm) * 0.065 * (z > -0.35 && z < 0.38 ? 1 : 0.45);
      const bellyY = -0.095 + edgeNorm * 0.035;

      // Upper armored deck with longitudinal cooling louver ridges
      const isLouver =
        Math.abs(x) > 0.07 && Math.abs(x) < 0.26 && z > -0.32 && z < 0.16 && Math.abs((z + 0.5) % 0.07) < 0.022;
      addPt(x, deckY + (isLouver ? 0.024 : 0), z, x * 0.9, 1.0, z * 0.25, 'body');

      // Underside stealth hull belly
      addPt(x, bellyY, z, x * 0.7, -1.0, z * 0.2, 'body');

      // Sculpted armored side chines (faceted chine walls catch razor-sharp specular highlights!)
      if (edgeNorm > 0.84 || z > 0.61 || z < -0.63) {
        for (let y = bellyY; y <= deckY; y += 0.026) {
          addPt(x, y, z, x * 2.2, y * 0.6, z * 1.4, 'body');
        }
      }
    }
  }

  // 2. Dorsal Tactical Avionics Canopy Spine & Satellite GNSS Puck
  for (let z = -0.36; z <= 0.28; z += 0.022) {
    const w = 0.22 * (1 - Math.abs(z + 0.04) * 0.55);
    for (let x = -w; x <= w; x += 0.022) {
      const arch = Math.sqrt(Math.max(0, 1 - (x * x) / Math.max(0.005, w * w)));
      const yTop = 0.145 + arch * 0.105 * (1 - Math.max(0, z - 0.1) * 1.4);
      addPt(x, yTop, z, x * 1.4, 0.9, z * 0.5, 'body');
    }
  }
  // GNSS Satellite Receiver Dome
  for (let theta = 0; theta < Math.PI * 2; theta += 0.22) {
    for (let r = 0.02; r <= 0.09; r += 0.022) {
      addPt(r * Math.cos(theta), 0.265, -0.14 + r * Math.sin(theta), Math.cos(theta) * 0.4, 1.0, Math.sin(theta) * 0.4, 'motor');
    }
  }

  // 3. Forward Multi-Axis EO/IR Gimbal Ball Turret + Twin Optical/Thermal Lenses
  const gimbalCenter = { x: 0, y: -0.075, z: 0.72 };
  const gimbalRadius = 0.175;
  // Articulated twin-yoke gimbal mount arms
  for (const side of [-1, 1]) {
    for (let y = -0.075; y <= 0.05; y += 0.022) {
      addPt(side * 0.185, y, 0.68, side, 0.2, 0.5, 'arm');
    }
  }
  // Spherical armored gimbal shell
  for (let phi = 0.1; phi <= Math.PI - 0.1; phi += 0.13) {
    for (let theta = 0; theta < Math.PI * 2; theta += 0.16) {
      const rx = gimbalRadius * Math.sin(phi) * Math.cos(theta);
      const ry = gimbalRadius * Math.sin(phi) * Math.sin(theta);
      const rz = gimbalRadius * Math.cos(phi);
      addPt(
        gimbalCenter.x + rx,
        gimbalCenter.y + ry,
        gimbalCenter.z + rz,
        rx,
        ry,
        rz,
        'camera',
      );
    }
  }
  // Glowing Primary EO Telephoto Optical Aperture Ring & Glass Core (precision sapphire glass eye)
  for (let theta = 0; theta < Math.PI * 2; theta += 0.16) {
    for (let lr = 0.02; lr <= 0.065; lr += 0.02) {
      const lx = lr * Math.cos(theta);
      const ly = lr * Math.sin(theta);
      addPt(
        gimbalCenter.x - 0.015 + lx,
        gimbalCenter.y + ly,
        gimbalCenter.z + gimbalRadius + 0.02,
        lx * 0.5,
        ly * 0.5,
        1.0,
        'lens',
      );
    }
  }
  // Secondary LWIR Thermal Microbolometer Port
  for (let theta = 0; theta < Math.PI * 2; theta += 0.26) {
    addPt(
      gimbalCenter.x + 0.085 + 0.038 * Math.cos(theta),
      gimbalCenter.y + 0.02 + 0.038 * Math.sin(theta),
      gimbalCenter.z + gimbalRadius + 0.012,
      0.2,
      0.1,
      1.0,
      'lens',
    );
  }

  // 4. Rear Dual Swept V-Dipole Telemetry & Video Antennas
  for (const sign of [-1, 1]) {
    for (let s = 0; s <= 1.0; s += 0.055) {
      const ax = sign * (0.11 + s * 0.18);
      const ay = 0.09 + s * 0.42;
      const az = -0.58 - s * 0.18;
      addPt(ax, ay, az, sign * 0.5, 0.7, -0.5, s > 0.82 ? 'motor' : 'antenna');
    }
  }

  // 5. Four Swept Dihedral Carbon Arms, Brushless Motor Bells & High-Density Aerodynamic Ducted Shrouds
  const armAngles = [Math.PI / 4, (3 * Math.PI) / 4, (5 * Math.PI) / 4, (7 * Math.PI) / 4];
  const armLength = 1.56;
  const guardRadius = 0.62;

  armAngles.forEach((angle, armIdx) => {
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    const perpX = -sinA;
    const perpZ = cosA;

    // Tapered dihedral carbon truss arm (slight upward sweep toward motor pod!)
    for (let r = 0.28; r <= armLength; r += 0.02) {
      const t = (r - 0.28) / (armLength - 0.28);
      const yArm = 0.01 + t * 0.06;
      const halfThick = 0.055 * (1 - t * 0.35);
      addPt(r * cosA, yArm + 0.042, r * sinA, 0, 1, 0, 'arm');
      addPt(r * cosA, yArm - 0.045, r * sinA, 0, -1, 0, 'arm');
      addPt(r * cosA + perpX * halfThick, yArm, r * sinA + perpZ * halfThick, perpX, 0.15, perpZ, 'arm');
      addPt(r * cosA - perpX * halfThick, yArm, r * sinA - perpZ * halfThick, -perpX, 0.15, -perpZ, 'arm');
    }

    const mx = armLength * cosA;
    const mz = armLength * sinA;
    const mBaseY = 0.07;

    // Ribbed Brushless Motor Stator Bell (terracotta copper-coil core accent!)
    for (let my = mBaseY - 0.11; my <= mBaseY + 0.10; my += 0.024) {
      for (let theta = 0; theta < Math.PI * 2; theta += 0.22) {
        const mr = 0.145;
        const cx = mr * Math.cos(theta);
        const cz = mr * Math.sin(theta);
        addPt(mx + cx, my, mz + cz, cx * 1.6, 0.2, cz * 1.6, 'motor');
      }
    }
    // Motor Hub Top Cap & Spinner Cone
    for (let r = 0.02; r <= 0.14; r += 0.025) {
      for (let theta = 0; theta < Math.PI * 2; theta += 0.3) {
        addPt(mx + r * Math.cos(theta), mBaseY + 0.115, mz + r * Math.sin(theta), 0, 1, 0, 'motor');
      }
    }

    // Ultra-Smooth 360-Degree Aerodynamic Ducted Rotor Shroud (dense 0.026 rad step = razor-clean continuous rings!)
    for (let theta = 0; theta < Math.PI * 2; theta += 0.026) {
      const gx = Math.cos(theta);
      const gz = Math.sin(theta);
      // Upper beveled shroud intake lip
      addPt(mx + guardRadius * gx, mBaseY + 0.085, mz + guardRadius * gz, gx * 0.7, 0.72, gz * 0.7, 'shroud');
      // Outer cylindrical shroud wall (upper-mid + lower-mid for solid 3D ring thickness)
      addPt(mx + (guardRadius + 0.028) * gx, mBaseY + 0.03, mz + (guardRadius + 0.028) * gz, gx, 0.15, gz, 'shroud');
      addPt(mx + (guardRadius + 0.028) * gx, mBaseY - 0.03, mz + (guardRadius + 0.028) * gz, gx, -0.15, gz, 'shroud');
      // Lower exhaust shroud lip
      addPt(mx + guardRadius * gx, mBaseY - 0.075, mz + guardRadius * gz, gx * 0.7, -0.72, gz * 0.7, 'shroud');
    }

    // 4 Aerodynamic Radial Shroud Struts
    for (let s = 0; s < 4; s++) {
      const sa = angle + (s * Math.PI) / 2;
      const sc = Math.cos(sa);
      const ss = Math.sin(sa);
      for (let gr = 0.15; gr <= guardRadius; gr += 0.03) {
        addPt(mx + gr * sc, mBaseY - 0.04, mz + gr * ss, -ss * 0.4, 0.9, sc * 0.4, 'arm');
      }
    }

    // Aviation Navigation Strobe Pods on Front Two Ducts (Port Red / Starboard Emerald)
    if (armIdx === 0 || armIdx === 1) {
      const navKind: PointKind = armIdx === 1 ? 'nav_port' : 'nav_stbd';
      const nx = mx + (guardRadius + 0.045) * cosA;
      const nz = mz + (guardRadius + 0.045) * sinA;
      for (let dy = -0.025; dy <= 0.025; dy += 0.025) {
        addPt(nx, mBaseY + dy, nz, cosA, 0.2, sinA, navKind);
        addPt(nx + perpX * 0.025, mBaseY + dy, nz + perpZ * 0.025, cosA, 0.2, sinA, navKind);
      }
    }
  });

  // 6. Swept Tactical Landing Skids & Diagonal Carbon Struts
  for (const signX of [-1, 1]) {
    const sx = signX * 0.48;
    for (let sz = -0.62; sz <= 0.64; sz += 0.022) {
      const tipCurve = Math.abs(sz) > 0.48 ? (Math.abs(sz) - 0.48) * 0.92 : 0;
      addPt(sx, -0.31 + tipCurve, sz, signX * 0.8, -0.6, sz * 0.25, 'arm');
      addPt(sx, -0.285 + tipCurve, sz, signX * 0.8, 0.5, sz * 0.25, 'arm');
    }
    // Angled twin support struts
    for (let t = 0; t <= 1.0; t += 0.07) {
      const bx = signX * (0.31 + t * 0.17);
      const by = -0.09 - t * 0.22;
      addPt(bx, by, 0.30, signX * 0.9, 0.2, 0.3, 'arm');
      addPt(bx, by, -0.32, signX * 0.9, 0.2, -0.3, 'arm');
    }
  }

  return points;
}

export function DroneAsciiSimulation({
  className = '',
  style,
  backgroundColor = 'transparent',
  autoRotate = true,
  rotationSpeed = 0.011,
  enableMouseRotate = true,
}: DroneAsciiSimulationProps): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  const card1Ref = useRef<HTMLDivElement | null>(null);
  const card2Ref = useRef<HTMLDivElement | null>(null);
  const card3Ref = useRef<HTMLDivElement | null>(null);
  const card4Ref = useRef<HTMLDivElement | null>(null);

  const isRotating = autoRotate;

  const lineTlRef = useRef<SVGPathElement | null>(null);
  const lineTrRef = useRef<SVGPathElement | null>(null);
  const lineBlRef = useRef<SVGPathElement | null>(null);
  const lineBrRef = useRef<SVGPathElement | null>(null);

  const reticleTlRef = useRef<SVGGElement | null>(null);
  const reticleTrRef = useRef<SVGGElement | null>(null);
  const reticleBlRef = useRef<SVGGElement | null>(null);
  const reticleBrRef = useRef<SVGGElement | null>(null);

  const layoutRef = useRef({
    c1: { x: 310, y: 90 },
    c2: { x: 1100, y: 90 },
    c3: { x: 310, y: 650 },
    c4: { x: 1100, y: 650 },
    stageLeft: 0,
    stageTop: 0,
    stageWidth: 1040,
    stageHeight: 620,
  });

  const anglesRef = useRef({ yaw: 0.52, pitch: 0.58, roll: 0.0 });
  const propAngleRef = useRef(0);
  const isDraggingRef = useRef(false);
  const lastMousePosRef = useRef({ x: 0, y: 0 });
  const baseModelRef = useRef<AssembledPoint3D[]>(createAssembledModel(generateDroneModel()));
  const assemblyStartTimeRef = useRef<number | null>(null);

  const scrollerRef = useRef<HTMLElement | null>(null);
  const lastScrollTopRef = useRef<number>(0);
  const lastScrollTimeRef = useRef<number>(performance.now());
  const scrollVelRef = useRef<number>(0);
  const smoothedScrollRef = useRef<number>(0);
  const dynamicBankRef = useRef<number>(0);
  const dynamicPitchRef = useRef<number>(0);
  const wasScrolledRef = useRef<boolean>(false);

  const handleMouseDown = (e: React.MouseEvent) => {
    if (!enableMouseRotate) return;
    isDraggingRef.current = true;
    lastMousePosRef.current = { x: e.clientX, y: e.clientY };
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!isDraggingRef.current) return;
    const dx = e.clientX - lastMousePosRef.current.x;
    const dy = e.clientY - lastMousePosRef.current.y;
    lastMousePosRef.current = { x: e.clientX, y: e.clientY };

    anglesRef.current.yaw += dx * 0.01;
    anglesRef.current.pitch += dy * 0.01;
  };

  const handleMouseUp = () => {
    isDraggingRef.current = false;
  };

  const updateLayoutBounds = () => {
    if (!containerRef.current) return;
    const contW = containerRef.current.clientWidth || window.innerWidth;
    const contH = containerRef.current.clientHeight || Math.max(400, window.innerHeight - 68);

    const c1 = card1Ref.current;
    const c2 = card2Ref.current;
    const c3 = card3Ref.current;
    const c4 = card4Ref.current;
    const cvs = canvasRef.current;

    const standoff = 24;

    const c1Pos =
      c1 && c1.offsetWidth > 50
        ? { x: c1.offsetLeft + c1.offsetWidth + standoff, y: c1.offsetTop + c1.offsetHeight / 2 }
        : { x: 338, y: 86 };

    const c2Pos =
      c2 && c2.offsetWidth > 50
        ? { x: c2.offsetLeft - standoff, y: c2.offsetTop + c2.offsetHeight / 2 }
        : { x: contW - 338, y: 86 };

    const c3Pos =
      c3 && c3.offsetWidth > 50
        ? { x: c3.offsetLeft + c3.offsetWidth + standoff, y: c3.offsetTop + c3.offsetHeight / 2 }
        : { x: 338, y: contH - 86 };

    const c4Pos =
      c4 && c4.offsetWidth > 50
        ? { x: c4.offsetLeft - standoff, y: c4.offsetTop + c4.offsetHeight / 2 }
        : { x: contW - 338, y: contH - 86 };

    const isMobile = contW <= 768;
    const stageWidth =
      cvs && cvs.offsetWidth > 180 ? cvs.offsetWidth : isMobile ? Math.min(contW - 12, 390) : Math.min(contW - 120, 1080);
    const stageHeight =
      cvs && cvs.offsetHeight > 140 ? cvs.offsetHeight : isMobile ? Math.min(contH * 0.56, 400) : Math.min(contH - 60, 640);
    const stageLeft = cvs && cvs.offsetWidth > 180 ? cvs.offsetLeft : (contW - stageWidth) / 2;
    const stageTop = cvs && cvs.offsetHeight > 140 ? cvs.offsetTop : (contH - stageHeight) / 2;

    layoutRef.current = {
      c1: c1Pos,
      c2: c2Pos,
      c3: c3Pos,
      c4: c4Pos,
      stageLeft,
      stageTop,
      stageWidth,
      stageHeight,
    };

    if (svgRef.current) {
      svgRef.current.setAttribute('viewBox', `0 0 ${contW} ${contH}`);
    }
  };

  useEffect(() => {
    updateLayoutBounds();
    const handleResize = () => updateLayoutBounds();
    window.addEventListener('resize', handleResize);

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => updateLayoutBounds());
      if (containerRef.current) resizeObserver.observe(containerRef.current);
      if (canvasRef.current) resizeObserver.observe(canvasRef.current);
    }

    const timer = setTimeout(updateLayoutBounds, 120);

    if (containerRef.current) {
      scrollerRef.current = containerRef.current.closest<HTMLElement>('[data-scroll-root]');
    }

    const handleReassemble = () => {
      assemblyStartTimeRef.current = performance.now();
    };
    window.addEventListener('mod:reassemble-drone', handleReassemble);

    return () => {
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('mod:reassemble-drone', handleReassemble);
      if (resizeObserver) resizeObserver.disconnect();
      clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    let animId: number;
    const armAngles = [Math.PI / 4, (3 * Math.PI) / 4, (5 * Math.PI) / 4, (7 * Math.PI) / 4];
    const armLength = 1.56;
    const ASSEMBLY_DURATION = 1.75;

    // 3-Point Studio Lighting Rig (Key Upper-Left-Front + Soft Fill Right)
    const keyLight: [number, number, number] = normalize3D(0.46, 0.82, -0.34);
    const fillLight: [number, number, number] = normalize3D(-0.62, 0.35, -0.58);

    // Reusable typed buffers (zero per-frame GC allocation!)
    let bufCols = 0;
    let bufRows = 0;
    let zBuffer = new Float32Array(0);
    let charIdxBuf = new Uint8Array(0);
    let styleIdxBuf = new Uint8Array(0);

    const ensureBuffers = (cols: number, rows: number) => {
      if (cols === bufCols && rows === bufRows) return;
      bufCols = cols;
      bufRows = rows;
      const total = cols * rows;
      zBuffer = new Float32Array(total);
      charIdxBuf = new Uint8Array(total);
      styleIdxBuf = new Uint8Array(total);
    };

    const render = (now: number) => {
      const currentTime = typeof now === 'number' && now > 0 ? now : performance.now();
      if (assemblyStartTimeRef.current === null) {
        assemblyStartTimeRef.current = currentTime;
      }
      const elapsed = Math.max(0, (currentTime - assemblyStartTimeRef.current) / 1000);
      const globalProgress = Math.min(1.0, elapsed / ASSEMBLY_DURATION);

      if (layoutRef.current.stageWidth < 180 && canvasRef.current && canvasRef.current.offsetWidth > 180) {
        updateLayoutBounds();
      }

      // --- SCROLL-DRIVEN FLIGHT KINEMATICS & COMPANION ESCORT ---
      let scrollProgress = 0;
      let scrollDelta = 0;
      if (!scrollerRef.current) {
        scrollerRef.current = document.querySelector<HTMLElement>('[data-scroll-root]');
      }
      const primaryScroller = scrollerRef.current;
      const fallbackScroller =
        primaryScroller && primaryScroller.scrollTop === 0
          ? document.querySelector<HTMLElement>('.console-layout')
          : null;
      const activeScroller =
        fallbackScroller && fallbackScroller.scrollTop > 0 ? fallbackScroller : primaryScroller;
      if (activeScroller) {
        const sTop = activeScroller.scrollTop;
        const maxScroll = Math.max(1, activeScroller.scrollHeight - activeScroller.clientHeight);
        scrollProgress = Math.min(1.0, Math.max(0, sTop / maxScroll));

        const nowScrollTime = currentTime;
        const dt = Math.max(0.001, (nowScrollTime - lastScrollTimeRef.current) / 1000);
        const rawVel = (sTop - lastScrollTopRef.current) / dt;
        lastScrollTopRef.current = sTop;
        lastScrollTimeRef.current = nowScrollTime;

        scrollVelRef.current += (rawVel - scrollVelRef.current) * 0.14;
        scrollDelta = scrollVelRef.current;
      }

      smoothedScrollRef.current += (scrollProgress - smoothedScrollRef.current) * 0.10;
      const sP = smoothedScrollRef.current;

      if (sP <= 0.005) {
        if (wasScrolledRef.current) {
          wasScrolledRef.current = false;
          updateLayoutBounds();
        }
      } else {
        wasScrolledRef.current = true;
      }

      const escortPhase = Math.min(1.0, Math.max(0, sP / 0.05));

      if (isRotating && !isDraggingRef.current) {
        const swirlBoost = (1.0 - globalProgress) * 0.018;
        anglesRef.current.yaw += rotationSpeed + swirlBoost;
      }

      const propSpeed = 0.42 + escortPhase * 0.25 + Math.min(0.42, Math.abs(scrollDelta) * 0.001);
      propAngleRef.current += propSpeed;

      const bankAngle = Math.max(-0.45, Math.min(0.45, -scrollDelta * 0.00028));
      const climbPitch = Math.max(-0.35, Math.min(0.35, scrollDelta * 0.00018));
      dynamicBankRef.current += (bankAngle - dynamicBankRef.current) * 0.12;
      dynamicPitchRef.current += (climbPitch - dynamicPitchRef.current) * 0.12;

      const heroExit = Math.min(1.0, Math.max(0, sP / 0.02));
      const hudHeroOpacity = Math.max(0, 1.0 - heroExit);
      const hudAssemblyProgress = Math.min(1.0, Math.max(0, (globalProgress - 0.68) / 0.32));
      const activeHudOpacity = cubicEaseOut(hudAssemblyProgress) * hudHeroOpacity;
      const isHudHidden = activeHudOpacity <= 0.005;

      if (svgRef.current) {
        if (isHudHidden) {
          svgRef.current.style.visibility = 'hidden';
          svgRef.current.style.opacity = '0';
        } else {
          svgRef.current.style.visibility = 'visible';
          svgRef.current.style.opacity = activeHudOpacity.toFixed(3);
        }
        svgRef.current.style.pointerEvents = 'none';
      }

      const updateFeatureCard = (card: HTMLDivElement | null, dirX: number) => {
        if (!card) return;
        if (isHudHidden) {
          card.style.visibility = 'hidden';
          card.style.opacity = '0';
          card.style.pointerEvents = 'none';
        } else {
          card.style.visibility = 'visible';
          card.style.opacity = activeHudOpacity.toFixed(3);
          card.style.transform = `translate3d(${dirX * heroExit * 40}px, ${-heroExit * 60}px, 0)`;
          card.style.pointerEvents = 'none';
          if (heroExit > 0.001) {
            card.style.animation = 'none';
          }
        }
      };

      updateFeatureCard(card1Ref.current, -1);
      updateFeatureCard(card2Ref.current, 1);
      updateFeatureCard(card3Ref.current, -1);
      updateFeatureCard(card4Ref.current, 1);

      const footerEnter = Math.min(1.0, Math.max(0, (sP - 0.85) / 0.10));

      const contW = containerRef.current?.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 1200);
      const isMobile = contW <= 768;
      const isTinyMobile = contW <= 430;

      const section4Shift = Math.min(1.0, Math.max(0, (sP - 0.45) / 0.15));
      const targetTransX = isMobile
        ? escortPhase * (isTinyMobile ? 22 : 25)
        : escortPhase * (34 + section4Shift * 4.5);
      const targetTransY = isMobile
        ? escortPhase * (26 + sP * 4)
        : escortPhase * (29 + sP * 4);
      const droneScale = isMobile ? 1.0 - escortPhase * 0.50 : 1.0 - escortPhase * 0.64;
      const flightWobble = Math.sin(currentTime * 0.0035) * (escortPhase > 0.2 ? 5 : 3);

      const cvs = canvasRef.current;
      if (cvs) {
        cvs.style.transform = `translate3d(calc(${targetTransX}vw + 0px), calc(${targetTransY}vh + ${flightWobble}px), 0) scale(${droneScale.toFixed(3)})`;
      }

      // High-density responsive ASCII resolution (2.4x crisper than legacy 11px <pre>!)
      const cols = isTinyMobile ? 84 : isMobile ? 96 : 216;
      const rows = isTinyMobile ? 54 : isMobile ? 60 : 94;
      const cellW = isTinyMobile ? 4.4 : isMobile ? 4.8 : 5.0;
      const cellH = isTinyMobile ? 6.6 : isMobile ? 7.0 : 6.8;
      const cssW = Math.round(cols * cellW);
      const cssH = Math.round(rows * cellH);

      ensureBuffers(cols, rows);
      zBuffer.fill(-Infinity);
      charIdxBuf.fill(0);
      styleIdxBuf.fill(0);

      const scaleX = isTinyMobile ? 48 : isMobile ? 58 : 138;
      const scaleY = isTinyMobile ? 24 : isMobile ? 29 : 72;

      const escortPitchBias = escortPhase * 0.10;
      const basePitch = anglesRef.current.pitch + dynamicPitchRef.current + escortPitchBias;
      const effectivePitch = Math.max(0.15, Math.min(1.25, basePitch));
      const effectiveYaw = anglesRef.current.yaw + dynamicBankRef.current * 0.45;
      const cosY = Math.cos(effectiveYaw);
      const sinY = Math.sin(effectiveYaw);
      const cosP = Math.cos(effectivePitch);
      const sinP = Math.sin(effectivePitch);
      const distance = 4.15;

      // 1. Project the 4 rotor hubs for zero-crossing HUD leader lines & reticles
      const projectedRotors: Array<{ screenX: number; screenY: number }> = [];
      for (const angle of armAngles) {
        const mx = armLength * Math.cos(angle);
        const my = 0.08;
        const mz = armLength * Math.sin(angle);
        const x1 = mx * cosY - mz * sinY;
        const z1 = mx * sinY + mz * cosY;
        const y2 = my * cosP - z1 * sinP;
        const z2 = my * sinP + z1 * cosP;
        const invZ = 1 / Math.max(0.1, z2 + distance);
        projectedRotors.push({
          screenX: cols / 2 + x1 * invZ * scaleX,
          screenY: rows / 2 - y2 * invZ * scaleY,
        });
      }

      const { tlPt, trPt, blPt, brPt } = matchRotorsToCorners(projectedRotors, cols, rows);
      const { c1, c2, c3, c4, stageLeft, stageTop, stageWidth, stageHeight } = layoutRef.current;

      const toPx = (pt: { screenX: number; screenY: number }) => ({
        x: stageLeft + (pt.screenX / cols) * stageWidth,
        y: stageTop + (pt.screenY / rows) * stageHeight,
      });

      if (!isHudHidden) {
        const reticleAngle = (currentTime * 0.0022) % (Math.PI * 2);
        const updateReticleGroup = (
          pathEl: SVGPathElement | null,
          reticleEl: SVGGElement | null,
          cardPos: { x: number; y: number },
          rotorPt: { x: number; y: number },
          isRightSide: boolean,
        ) => {
          if (!pathEl || !reticleEl) return;
          const doglegX = cardPos.x + (isRightSide ? -44 : 44);
          pathEl.setAttribute('d', `M ${cardPos.x} ${cardPos.y} L ${doglegX} ${cardPos.y} L ${rotorPt.x} ${rotorPt.y}`);
          reticleEl.setAttribute(
            'transform',
            `translate(${rotorPt.x}, ${rotorPt.y}) rotate(${(reticleAngle * 180) / Math.PI})`,
          );
        };

        updateReticleGroup(lineTlRef.current, reticleTlRef.current, c1, toPx(tlPt), false);
        updateReticleGroup(lineTrRef.current, reticleTrRef.current, c2, toPx(trPt), true);
        updateReticleGroup(lineBlRef.current, reticleBlRef.current, c3, toPx(blPt), false);
        updateReticleGroup(lineBrRef.current, reticleBrRef.current, c4, toPx(brPt), true);
      }

      // 2. Project & Shade Static + Assembling Airframe + High-RPM Swept Motion-Blur Propellers
      const projectPoint = (
        px: number,
        py: number,
        pz: number,
        nx: number,
        ny: number,
        nz: number,
        kind: PointKind,
      ) => {
        const x1 = px * cosY - pz * sinY;
        const z1 = px * sinY + pz * cosY;
        const y2 = py * cosP - z1 * sinP;
        const z2 = py * sinP + z1 * cosP;
        const zFinal = z2 + distance;
        if (zFinal <= 0.12) return;

        const invZ = 1 / zFinal;
        const sx = Math.floor(cols / 2 + x1 * invZ * scaleX);
        const sy = Math.floor(rows / 2 - y2 * invZ * scaleY);
        if (sx < 0 || sx >= cols || sy < 0 || sy >= rows) return;

        const idx = sy * cols + sx;
        if (invZ <= zBuffer[idx]!) return;
        zBuffer[idx] = invZ;

        // World-to-camera normal transform
        const nx1 = nx * cosY - nz * sinY;
        const nz1 = nx * sinY + nz * cosY;
        const ny2 = ny * cosP - nz1 * sinP;
        const nz2 = ny * sinP + nz1 * cosP;
        const nx2 = nx1;

        // 3-Point Studio Shading: Key Lambert + Soft Fill + Sharp Blinn-Phong Specular + Grazing Fresnel Rim
        const keyDiff = Math.max(0, nx2 * keyLight[0] + ny2 * keyLight[1] + nz2 * keyLight[2]);
        const fillDiff = Math.max(0, nx2 * fillLight[0] + ny2 * fillLight[1] + nz2 * fillLight[2]);

        const hx = keyLight[0];
        const hy = keyLight[1];
        const hz = keyLight[2] - 1.0;
        const hLen = Math.sqrt(hx * hx + hy * hy + hz * hz) || 1;
        const ndotH = (nx2 * hx + ny2 * hy + nz2 * hz) / hLen;
        const specular = Math.pow(Math.max(0, ndotH), 22);
        const rim = Math.pow(1.0 - Math.abs(nz2), 2.8);
        const depthNorm = Math.max(0, Math.min(1, (z2 + 1.85) / 3.7));

        const lightFactor = 0.22 + 0.50 * keyDiff + 0.18 * fillDiff + 0.42 * specular + 0.24 * rim;
        const combined = Math.min(1, 0.62 * lightFactor + 0.38 * depthNorm);

        let rampIdx = 3 + Math.floor(combined * (ASCII_RAMP.length - 4));
        // Material palette bucket:
        // 0 = warm graphite highlight, 1 = deep charcoal carbon, 2 = pure obsidian shadow, 3 = terracotta accent (motors/hubs),
        // 4 = cyan optical lens glint, 5 = translucent prop motion blur, 6 = port red strobe, 7 = stbd green strobe
        let styleBucket = combined > 0.58 ? 2 : combined > 0.36 ? 1 : 0;

        if (kind === 'prop_blur') {
          rampIdx = Math.min(4, Math.max(1, Math.round(combined * 3.5)));
          styleBucket = 5;
        } else if (kind === 'propeller') {
          rampIdx = Math.min(ASCII_RAMP.length - 2, rampIdx + 1);
          styleBucket = 2;
        } else if (kind === 'motor') {
          rampIdx = Math.min(ASCII_RAMP.length - 1, rampIdx + 1);
          styleBucket = combined > 0.52 ? 3 : 2;
        } else if (kind === 'lens') {
          rampIdx = ASCII_RAMP.length - 2;
          styleBucket = 4;
        } else if (kind === 'camera') {
          rampIdx = Math.min(ASCII_RAMP.length - 1, rampIdx + 1);
          styleBucket = 2;
        } else if (kind === 'shroud') {
          styleBucket = combined > 0.56 ? 2 : 1;
        } else if (kind === 'nav_port') {
          rampIdx = ASCII_RAMP.length - 2;
          styleBucket = 6;
        } else if (kind === 'nav_stbd') {
          rampIdx = ASCII_RAMP.length - 2;
          styleBucket = 7;
        }

        if (globalProgress < 0.65) {
          const frag = Math.floor((0.65 - globalProgress) * 4);
          rampIdx = Math.max(1, rampIdx - frag);
        }

        charIdxBuf[idx] = Math.max(1, Math.min(ASCII_RAMP.length - 1, rampIdx));
        styleIdxBuf[idx] = styleBucket;
      };

      const basePoints = baseModelRef.current;
      if (globalProgress >= 1.0) {
        for (let i = 0; i < basePoints.length; i++) {
          const pt = basePoints[i]!;
          projectPoint(pt.x, pt.y, pt.z, pt.nx, pt.ny, pt.nz, pt.kind);
        }
      } else {
        for (let i = 0; i < basePoints.length; i++) {
          const pt = basePoints[i]!;
          let localT = 0;
          if (globalProgress >= pt.endProgress) {
            localT = 1.0;
          } else if (globalProgress > pt.startProgress) {
            localT = (globalProgress - pt.startProgress) / (pt.endProgress - pt.startProgress);
          }
          const inv = 1.0 - cubicEaseOut(localT);
          projectPoint(
            pt.x + pt.scatterX * inv,
            pt.y + pt.scatterY * inv,
            pt.z + pt.scatterZ * inv,
            pt.nx,
            pt.ny,
            pt.nz,
            pt.kind,
          );
        }
      }

      // Dynamic High-RPM Tri-Blade Propellers + Swept Translucent Motion-Blur Wake Arcs
      const propRadius = 0.52;
      const propEase = cubicEaseOut(Math.min(1.0, Math.max(0, (globalProgress - 0.45) / 0.55)));
      if (propEase > 0.02) {
        armAngles.forEach((angle, idx) => {
          const mx = armLength * Math.cos(angle);
          const mz = armLength * Math.sin(angle);
          const my = 0.145;
          const dir = idx % 2 === 0 ? 1 : -1;
          const currentPropAngle = propAngleRef.current * dir;
          const curR = propRadius * propEase;

          for (let b = 0; b < 3; b++) {
            const bladeAngle = currentPropAngle + (b * (2 * Math.PI)) / 3;
            const cosB = Math.cos(bladeAngle);
            const sinB = Math.sin(bladeAngle);
            // Crisp leading-edge carbon blade
            for (let r = 0.06; r <= curR; r += 0.024) {
              projectPoint(mx + r * cosB, my + (r / propRadius) * 0.015, mz + r * sinB, -sinB * 0.4, 0.9, cosB * 0.4, 'propeller');
            }
            // Trailing high-RPM swept motion-blur wake arcs behind each blade!
            for (let wake = 1; wake <= 3; wake++) {
              const wa = bladeAngle - dir * wake * 0.24;
              const cw = Math.cos(wa);
              const sw = Math.sin(wa);
              for (let r = 0.14; r <= curR; r += 0.052) {
                projectPoint(mx + r * cw, my, mz + r * sw, 0, 1, 0, 'prop_blur');
              }
            }
          }
        });
      }

      // 3. Draw High-DPI Multi-Tone ASCII onto Canvas2D (Razor-Sharp, Zero React Reconciliation!)
      if (cvs) {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const targetW = Math.round(cssW * dpr);
        const targetH = Math.round(cssH * dpr);
        if (cvs.width !== targetW || cvs.height !== targetH) {
          cvs.width = targetW;
          cvs.height = targetH;
          cvs.style.width = `${cssW}px`;
          cvs.style.height = `${cssH}px`;
        }
        const ctx = cvs.getContext('2d');
        if (ctx) {
          ctx.save();
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, cssW, cssH);

          // Soft 3D Ground Hover Shadow beneath the drone (gives unmistakable airborne depth over cream rocks!)
          if (footerEnter < 0.7 && globalProgress > 0.45) {
            const shAlpha = (1 - footerEnter) * Math.min(1, (globalProgress - 0.45) * 1.8) * 0.14;
            const shGrad = ctx.createRadialGradient(
              cssW * 0.5,
              cssH * 0.76,
              cssW * 0.04,
              cssW * 0.5,
              cssH * 0.76,
              cssW * 0.34,
            );
            shGrad.addColorStop(0, `rgba(30, 26, 20, ${shAlpha.toFixed(3)})`);
            shGrad.addColorStop(0.55, `rgba(30, 26, 20, ${(shAlpha * 0.42).toFixed(3)})`);
            shGrad.addColorStop(1, 'rgba(30, 26, 20, 0)');
            ctx.fillStyle = shGrad;
            ctx.beginPath();
            ctx.ellipse(cssW * 0.5, cssH * 0.76, cssW * 0.34, cssH * 0.1, 0, 0, Math.PI * 2);
            ctx.fill();
          }

          // Compute live palette (smoothly transitions to luminous tactical orange when escorting into dark footer)
          const lerpCol = (r0: number, g0: number, b0: number, r1: number, g1: number, b1: number, a = 1) => {
            const r = Math.round(r0 + footerEnter * (r1 - r0));
            const g = Math.round(g0 + footerEnter * (g1 - g0));
            const b = Math.round(b0 + footerEnter * (b1 - b0));
            return a < 1 ? `rgba(${r},${g},${b},${a.toFixed(2)})` : `rgb(${r},${g},${b})`;
          };

          const strobePulse = (Math.sin(currentTime * 0.0075) + 1) * 0.5;
          const paletteStyles = [
            lerpCol(58, 54, 48, 255, 148, 72, 0.88),      // 0: crisp backlit carbon graphite
            lerpCol(24, 22, 19, 255, 118, 36, 0.97),      // 1: deep charcoal chassis
            lerpCol(6, 6, 5, 255, 102, 20, 1.0),          // 2: pure obsidian stealth carbon
            lerpCol(194, 65, 12, 255, 198, 120, 0.98),    // 3: VAJRA terracotta motor/coil accent
            lerpCol(8, 145, 178, 56, 189, 248, 1.0),      // 4: luminous EO/IR cyan optical lens glint
            lerpCol(54, 50, 44, 255, 140, 64, 0.44),      // 5: swept aerodynamic prop blur wake
            lerpCol(220, 38, 38, 248, 113, 113, 0.45 + strobePulse * 0.55), // 6: port crimson nav strobe
            lerpCol(21, 128, 61, 52, 211, 153, 0.45 + strobePulse * 0.55),  // 7: starboard olive/green nav strobe
          ];

          // Batch glyphs by style bucket for ultra-fast GPU-accelerated Canvas2D text fill
          const fontPx = isTinyMobile ? 6.2 : isMobile ? 6.6 : 7.2;
          ctx.font = `700 ${fontPx}px "Cascadia Code", Consolas, "SF Mono", Menlo, ui-monospace, monospace`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';

          const bucketRuns: Array<Array<{ ch: string; x: number; y: number }>> = [[], [], [], [], [], [], [], []];
          for (let r = 0; r < rows; r++) {
            const py = r * cellH + cellH * 0.5;
            const rowOff = r * cols;
            for (let c = 0; c < cols; c++) {
              const ci = charIdxBuf[rowOff + c]!;
              if (ci === 0) continue;
              const sb = styleIdxBuf[rowOff + c]!;
              bucketRuns[sb]!.push({ ch: ASCII_RAMP[ci]!, x: c * cellW + cellW * 0.5, y: py });
            }
          }

          for (let b = 0; b < bucketRuns.length; b++) {
            const items = bucketRuns[b]!;
            if (items.length === 0) continue;
            ctx.fillStyle = paletteStyles[b]!;
            if (b === 4 || (footerEnter > 0.15 && b <= 3)) {
              ctx.shadowColor = b === 4 ? 'rgba(6, 182, 212, 0.55)' : `rgba(255, 107, 26, ${(0.55 * footerEnter).toFixed(2)})`;
              ctx.shadowBlur = b === 4 ? 5 : Math.round(6 * footerEnter);
            } else {
              ctx.shadowBlur = 0;
            }
            for (let i = 0; i < items.length; i++) {
              const it = items[i]!;
              ctx.fillText(it.ch, it.x, it.y);
            }
          }

          ctx.restore();
        }
      }

      animId = requestAnimationFrame(render);
    };

    animId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(animId);
  }, [isRotating, rotationSpeed]);

  return (
    <div
      ref={containerRef}
      className={`ascii-sim-wrapper ${className}`}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
      onDoubleClick={() => {
        assemblyStartTimeRef.current = performance.now();
      }}
      onWheel={(e) => {
        const scroller = scrollerRef.current || document.querySelector<HTMLElement>('[data-scroll-root]');
        if (scroller) {
          scroller.scrollTop += e.deltaY;
        }
      }}
      title="VAJRA // Double-click to re-assemble drone • Click & drag to rotate in 3D"
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        minHeight: 'calc(100vh - 68px)',
        backgroundColor: backgroundColor || 'transparent',
        borderRadius: '0',
        border: 'none',
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        userSelect: 'none',
        cursor: isDraggingRef.current ? 'grabbing' : 'grab',
        boxShadow: 'none',
        pointerEvents: 'none',
        ...style,
      }}
    >
      {/* SVG Tactical HUD Overlay with Animated Leader Lines & Targeting Reticles */}
      <svg
        ref={svgRef}
        className="hero-hud-svg"
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          pointerEvents: 'none',
          zIndex: 5,
        }}
      >
        <defs>
          <linearGradient id="lineGradLeft" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#d35623" stopOpacity="0.85" />
            <stop offset="100%" stopColor="#d35623" stopOpacity="0.4" />
          </linearGradient>
          <linearGradient id="lineGradRight" x1="100%" y1="0%" x2="0%" y2="0%">
            <stop offset="0%" stopColor="#d35623" stopOpacity="0.85" />
            <stop offset="100%" stopColor="#d35623" stopOpacity="0.4" />
          </linearGradient>
        </defs>

        <path ref={lineTlRef} className="hero-leader-line" stroke="url(#lineGradLeft)" strokeWidth="1.6" fill="none" />
        <g ref={reticleTlRef}>
          <circle r="11" fill="none" stroke="#d35623" strokeWidth="1" strokeDasharray="3 3" />
          <circle r="6" fill="none" stroke="#d35623" strokeWidth="0.8" opacity="0.7" />
          <line x1="-15" y1="0" x2="-8" y2="0" stroke="#d35623" strokeWidth="1.2" />
          <line x1="8" y1="0" x2="15" y2="0" stroke="#d35623" strokeWidth="1.2" />
          <line x1="0" y1="-15" x2="0" y2="-8" stroke="#d35623" strokeWidth="1.2" />
          <line x1="0" y1="8" x2="0" y2="15" stroke="#d35623" strokeWidth="1.2" />
          <circle r="2.5" fill="#d35623" />
        </g>

        <path ref={lineTrRef} className="hero-leader-line" stroke="url(#lineGradRight)" strokeWidth="1.6" fill="none" />
        <g ref={reticleTrRef}>
          <circle r="11" fill="none" stroke="#d35623" strokeWidth="1" strokeDasharray="3 3" />
          <circle r="6" fill="none" stroke="#d35623" strokeWidth="0.8" opacity="0.7" />
          <line x1="-15" y1="0" x2="-8" y2="0" stroke="#d35623" strokeWidth="1.2" />
          <line x1="8" y1="0" x2="15" y2="0" stroke="#d35623" strokeWidth="1.2" />
          <line x1="0" y1="-15" x2="0" y2="-8" stroke="#d35623" strokeWidth="1.2" />
          <line x1="0" y1="8" x2="0" y2="15" stroke="#d35623" strokeWidth="1.2" />
          <circle r="2.5" fill="#d35623" />
        </g>

        <path ref={lineBlRef} className="hero-leader-line" stroke="url(#lineGradLeft)" strokeWidth="1.6" fill="none" />
        <g ref={reticleBlRef}>
          <circle r="11" fill="none" stroke="#d35623" strokeWidth="1" strokeDasharray="3 3" />
          <circle r="6" fill="none" stroke="#d35623" strokeWidth="0.8" opacity="0.7" />
          <line x1="-15" y1="0" x2="-8" y2="0" stroke="#d35623" strokeWidth="1.2" />
          <line x1="8" y1="0" x2="15" y2="0" stroke="#d35623" strokeWidth="1.2" />
          <line x1="0" y1="-15" x2="0" y2="-8" stroke="#d35623" strokeWidth="1.2" />
          <line x1="0" y1="8" x2="0" y2="15" stroke="#d35623" strokeWidth="1.2" />
          <circle r="2.5" fill="#d35623" />
        </g>

        <path ref={lineBrRef} className="hero-leader-line" stroke="url(#lineGradRight)" strokeWidth="1.6" fill="none" />
        <g ref={reticleBrRef}>
          <circle r="11" fill="none" stroke="#d35623" strokeWidth="1" strokeDasharray="3 3" />
          <circle r="6" fill="none" stroke="#d35623" strokeWidth="0.8" opacity="0.7" />
          <line x1="-15" y1="0" x2="-8" y2="0" stroke="#d35623" strokeWidth="1.2" />
          <line x1="8" y1="0" x2="15" y2="0" stroke="#d35623" strokeWidth="1.2" />
          <line x1="0" y1="-15" x2="0" y2="-8" stroke="#d35623" strokeWidth="1.2" />
          <line x1="0" y1="8" x2="0" y2="15" stroke="#d35623" strokeWidth="1.2" />
          <circle r="2.5" fill="#d35623" />
        </g>
      </svg>

      {/* Feature 1: Top-Left (Radar Tracking) */}
      <div
        ref={card1Ref}
        className="hero-feature-card anim-curved-slide-left anim-delay-3"
        style={{
          position: 'absolute',
          top: '36px',
          left: '44px',
          width: '270px',
          backgroundColor: 'transparent',
          border: 'none',
          borderRadius: '0',
          padding: '4px 0',
          boxShadow: 'none',
          zIndex: 8,
          pointerEvents: 'none',
          textAlign: 'left',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '4px' }}>
          <span style={{ fontFamily: 'monospace', fontSize: '10.5px', fontWeight: 800, letterSpacing: '0.12em', color: '#d35623' }}>
            01 // RADAR TRACKING
          </span>
        </div>
        <div style={{ fontSize: '14px', fontWeight: 700, color: '#181716', marginBottom: '4px', letterSpacing: '-0.015em' }}>
          Pulse-Doppler Telemetry
        </div>
        <div style={{ fontSize: '11.5px', color: '#58544e', lineHeight: 1.45, marginBottom: '8px' }}>
          20Hz scan kinematics, micro-RCS signature classification &amp; velocity vectors.
        </div>
        <div
          style={{
            fontFamily: 'monospace',
            fontSize: '10px',
            color: '#7a746b',
            borderTop: '1px dashed rgba(45, 40, 35, 0.22)',
            paddingTop: '5px',
            display: 'flex',
            justifyContent: 'space-between',
            letterSpacing: '0.04em',
          }}
        >
          <span>ACC: ±0.3m</span>
          <span>SCAN: 50ms</span>
        </div>
      </div>

      {/* Feature 2: Top-Right (Layered Defense) */}
      <div
        ref={card2Ref}
        className="hero-feature-card anim-curved-slide-right anim-delay-4"
        style={{
          position: 'absolute',
          top: '36px',
          right: '44px',
          width: '270px',
          backgroundColor: 'transparent',
          border: 'none',
          borderRadius: '0',
          padding: '4px 0',
          boxShadow: 'none',
          zIndex: 8,
          pointerEvents: 'none',
          textAlign: 'left',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '4px' }}>
          <span style={{ fontFamily: 'monospace', fontSize: '10.5px', fontWeight: 800, letterSpacing: '0.12em', color: '#d35623' }}>
            02 // LAYERED DEFENSE
          </span>
        </div>
        <div style={{ fontSize: '14px', fontWeight: 700, color: '#181716', marginBottom: '4px', letterSpacing: '-0.015em' }}>
          Dual Hard/Soft Kill
        </div>
        <div style={{ fontSize: '11.5px', color: '#58544e', lineHeight: 1.45, marginBottom: '8px' }}>
          1,500m RF directional jamming paired with 1,000m high-rate 30mm CIWS.
        </div>
        <div
          style={{
            fontFamily: 'monospace',
            fontSize: '10px',
            color: '#7a746b',
            borderTop: '1px dashed rgba(45, 40, 35, 0.22)',
            paddingTop: '5px',
            display: 'flex',
            justifyContent: 'space-between',
            letterSpacing: '0.04em',
          }}
        >
          <span>JAM: 1,500m</span>
          <span>CIWS: 30mm</span>
        </div>
      </div>

      {/* Feature 3: Bottom-Left (Zero Leakage) */}
      <div
        ref={card3Ref}
        className="hero-feature-card anim-curved-slide-left anim-delay-5"
        style={{
          position: 'absolute',
          bottom: '36px',
          left: '44px',
          width: '270px',
          backgroundColor: 'transparent',
          border: 'none',
          borderRadius: '0',
          padding: '4px 0',
          boxShadow: 'none',
          zIndex: 8,
          pointerEvents: 'none',
          textAlign: 'left',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '4px' }}>
          <span style={{ fontFamily: 'monospace', fontSize: '10.5px', fontWeight: 800, letterSpacing: '0.12em', color: '#d35623' }}>
            03 // ZERO LEAKAGE
          </span>
        </div>
        <div style={{ fontSize: '14px', fontWeight: 700, color: '#181716', marginBottom: '4px', letterSpacing: '-0.015em' }}>
          TraineeView Isolation
        </div>
        <div style={{ fontSize: '11.5px', color: '#58544e', lineHeight: 1.45, marginBottom: '8px' }}>
          Cryptographic air-gap preventing ground truth leakage and sensor spoofing.
        </div>
        <div
          style={{
            fontFamily: 'monospace',
            fontSize: '10px',
            color: '#7a746b',
            borderTop: '1px dashed rgba(45, 40, 35, 0.22)',
            paddingTop: '5px',
            display: 'flex',
            justifyContent: 'space-between',
            letterSpacing: '0.04em',
          }}
        >
          <span>AIR-GAP: SECURE</span>
          <span>LEAKAGE: 0.0%</span>
        </div>
      </div>

      {/* Feature 4: Bottom-Right (Deterministic Core) */}
      <div
        ref={card4Ref}
        className="hero-feature-card anim-curved-slide-right anim-delay-6"
        style={{
          position: 'absolute',
          bottom: '36px',
          right: '44px',
          width: '270px',
          backgroundColor: 'transparent',
          border: 'none',
          borderRadius: '0',
          padding: '4px 0',
          boxShadow: 'none',
          zIndex: 8,
          pointerEvents: 'none',
          textAlign: 'left',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '4px' }}>
          <span style={{ fontFamily: 'monospace', fontSize: '10.5px', fontWeight: 800, letterSpacing: '0.12em', color: '#d35623' }}>
            04 // DETERMINISTIC CORE
          </span>
        </div>
        <div style={{ fontSize: '14px', fontWeight: 700, color: '#181716', marginBottom: '4px', letterSpacing: '-0.015em' }}>
          Bit-Exact Replay Engine
        </div>
        <div style={{ fontSize: '11.5px', color: '#58544e', lineHeight: 1.45, marginBottom: '8px' }}>
          PRNG-seeded physics simulation guaranteeing identical scenario reproduction.
        </div>
        <div
          style={{
            fontFamily: 'monospace',
            fontSize: '10px',
            color: '#7a746b',
            borderTop: '1px dashed rgba(45, 40, 35, 0.22)',
            paddingTop: '5px',
            display: 'flex',
            justifyContent: 'space-between',
            letterSpacing: '0.04em',
          }}
        >
          <span>SEED: DETERMINISTIC</span>
          <span>REPLAY: 100%</span>
        </div>
      </div>

      {/* High-DPI Multi-Tone 3D ASCII Drone Canvas */}
      <canvas
        ref={canvasRef}
        className="drone-ascii-pre"
        aria-label="Interactive 3D VAJRA tactical drone ASCII model"
        style={{
          display: 'block',
          margin: '0 auto',
          pointerEvents: 'none',
        }}
      />
    </div>
  );
}
