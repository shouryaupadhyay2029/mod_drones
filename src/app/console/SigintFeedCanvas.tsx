import React, { useEffect, useRef } from 'react';
import { TimeOfDay, TraineeEoView, TraineeTrack } from '../../sim/index.js';

export interface SigintFeedCanvasProps {
  eo: TraineeEoView;
  track?: TraineeTrack | null;
  airframe: string;
  timeOfDay: TimeOfDay;
  weather: string;
  activeEffector?: 'gun' | 'jammer' | null;
  isExpanded?: boolean;
}

type SigintSignalKind = 'fpv_analog' | 'isr_lband' | 'digital_encrypted' | 'silent_carrier' | 'scanning';

const RACEBAND_CHANNELS = [
  'R1 5658 MHz',
  'R2 5695 MHz',
  'R3 5732 MHz',
  'R4 5769 MHz',
  'R5 5806 MHz',
  'R6 5843 MHz',
  'R7 5880 MHz',
  'R8 5917 MHz',
  'L2 1280 MHz',
];

function classifySigintMode(track: TraineeTrack | null | undefined, airframe: string): SigintSignalKind {
  if (!track) return 'scanning';
  if (track.state === 'dropped') return 'silent_carrier';
  if (track.rfStatus === 'silent') return 'silent_carrier';
  if (track.rfSignature === 'wideband_video' || airframe === 'fpv_kamikaze') {
    return 'fpv_analog';
  }
  if (track.rfSignature === 'long_range_link' || airframe === 'fixed_wing_recon' || airframe === 'fixed_wing') {
    return 'isr_lband';
  }
  if (track.rfSignature === 'telemetry_link' || airframe === 'commercial_quad' || airframe === 'multirotor') {
    return 'digital_encrypted';
  }
  return 'silent_carrier';
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Precomputed 128x128 tileable ground noise for fast perspective terrain floor casting
const GROUND_N = 128;
const GROUND_TEX = new Float32Array(GROUND_N * GROUND_N);
(() => {
  const rng = mulberry32(314159);
  const raw = new Float32Array(GROUND_N * GROUND_N);
  for (let i = 0; i < raw.length; i++) raw[i] = rng();
  const sample = (x: number, y: number) => {
    const ux = ((x % GROUND_N) + GROUND_N) % GROUND_N;
    const uy = ((y % GROUND_N) + GROUND_N) % GROUND_N;
    const x0 = Math.floor(ux);
    const y0 = Math.floor(uy);
    const x1 = (x0 + 1) & (GROUND_N - 1);
    const y1 = (y0 + 1) & (GROUND_N - 1);
    const fx = ux - x0;
    const fy = uy - y0;
    const a = raw[y0 * GROUND_N + x0]! + (raw[y0 * GROUND_N + x1]! - raw[y0 * GROUND_N + x0]!) * fx;
    const b = raw[y1 * GROUND_N + x0]! + (raw[y1 * GROUND_N + x1]! - raw[y1 * GROUND_N + x0]!) * fx;
    return a + (b - a) * fy;
  };
  for (let y = 0; y < GROUND_N; y++) {
    for (let x = 0; x < GROUND_N; x++) {
      GROUND_TEX[y * GROUND_N + x] =
        sample(x * 0.25, y * 0.25) * 0.55 +
        sample(x * 0.5, y * 0.5) * 0.3 +
        sample(x, y) * 0.15;
    }
  }
})();

function sampleGround(x: number, y: number): number {
  const ix = (((Math.floor(x) % GROUND_N) + GROUND_N) % GROUND_N) | 0;
  const iy = (((Math.floor(y) % GROUND_N) + GROUND_N) % GROUND_N) | 0;
  return GROUND_TEX[iy * GROUND_N + ix]!;
}

/**
 * Real-world 5.8 GHz / 1.3 GHz Enemy FPV Downlink Video Interceptor ("Tsukorok / SkyEye" style).
 * Renders live hijacked enemy nose-camera footage rushing toward the defended base with authentic
 * Betaflight OSD, front prop tips, warhead fuze prongs, NTSC multipath tear/static, and live
 * EW jamming snow / spiral-loss physics — derived strictly from TraineeView (zero ground-truth leak).
 */
export function SigintFeedCanvas({
  eo,
  track,
  airframe,
  timeOfDay,
  weather,
  activeEffector = null,
  isExpanded = false,
}: SigintFeedCanvasProps): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const propsRef = useRef({ eo, track, airframe, timeOfDay, weather, activeEffector, isExpanded });
  propsRef.current = { eo, track, airframe, timeOfDay, weather, activeEffector, isExpanded };

  const prevCourseRef = useRef<number | undefined>(track?.courseDeg);
  const smoothTurnRef = useRef<number>(0);
  const jamSpiralRef = useRef<number>(0);
  const flightDistRef = useRef<number>(0);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const outCtx = canvas.getContext('2d');
    if (!outCtx) return;

    // Authentic analog NTSC resolution buffer (crisp enough to read Betaflight OSD, genuinely analog feel!)
    const bufW = propsRef.current.isExpanded ? 480 : 320;
    const bufH = propsRef.current.isExpanded ? 270 : 168;

    const ntscCanvas = document.createElement('canvas');
    ntscCanvas.width = bufW;
    ntscCanvas.height = bufH;
    const nCtx = ntscCanvas.getContext('2d', { willReadFrequently: true });
    if (!nCtx) return;

    const copyBuf = new Uint8ClampedArray(bufW * bufH * 4);
    const frameImg = nCtx.createImageData(bufW, bufH);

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
      const t = now * 0.001;

      const {
        track: curTrack,
        airframe: curAirframe,
        timeOfDay: curTod,
        weather: curWeather,
        activeEffector: curEffector,
        isExpanded: curExp,
      } = propsRef.current;

      const W = bufW;
      const H = bufH;
      const cx = W * 0.5;
      const cy = H * 0.5;

      const sigKind = classifySigintMode(curTrack, curAirframe);
      const isEngaged = curTrack?.engagementStatus === 'engaged';
      const isDropped = curTrack?.state === 'dropped';
      const isJammed = curEffector === 'jammer' && (sigKind === 'fpv_analog' || sigKind === 'isr_lband');
      const isGunFire = curEffector === 'gun';

      const rangeM = Math.max(80, curTrack?.rangeM ?? 1800);
      const altM = Math.max(12, curTrack?.altitudeM ?? 65);
      const speedMps = curTrack?.speedMps ?? 28;
      const brgDeg = curTrack?.bearingDeg ?? 0;

      // Track turn rate for authentic FPV camera banking roll
      if (curTrack?.courseDeg !== undefined) {
        if (prevCourseRef.current !== undefined) {
          let diff = ((curTrack.courseDeg - prevCourseRef.current + 540) % 360) - 180;
          if (diff < -180) diff += 360;
          smoothTurnRef.current += (diff / Math.max(0.05, dt) - smoothTurnRef.current) * 0.14;
        }
        prevCourseRef.current = curTrack.courseDeg;
      } else {
        smoothTurnRef.current *= 0.9;
      }

      if (isJammed) {
        jamSpiralRef.current = Math.min(1, jamSpiralRef.current + dt * 1.45);
      } else {
        jamSpiralRef.current = Math.max(0, jamSpiralRef.current - dt * 2.2);
      }

      flightDistRef.current += speedMps * dt * 0.55;

      // Directional helical/patch SIGINT receiver link quality (clear watchable analog video out to 4km;
      // slams into heavy rolling static snow ONLY when EW Jammer engages or carrier drops!)
      const baseLinkQuality =
        sigKind === 'fpv_analog' || sigKind === 'isr_lband'
          ? Math.max(0.56, Math.min(0.98, 1.04 - rangeM / 9200))
          : 0;
      const liveSignal =
        isEngaged || isDropped
          ? 0.04
          : Math.max(0.05, baseLinkQuality * (1 - jamSpiralRef.current * 0.92));
      const rssiPct = Math.round(liveSignal * 99);
      const rssiDbm = Math.round(-98 + liveSignal * 54);

      // =========================================================================
      // MODE A: LIVE HIJACKED ANALOG VIDEO (5.8 GHz FPV NOSE-CAM OR 1.3 GHz ISR)
      // =========================================================================
      if ((sigKind === 'fpv_analog' || sigKind === 'isr_lband') && !isEngaged && !isDropped) {
        const isIsr = sigKind === 'isr_lband';
        const bearingToBase = (brgDeg + 180) % 360;
        const aspectRad =
          curTrack?.courseDeg !== undefined
            ? (((curTrack.courseDeg - bearingToBase + 540) % 360) - 180) * (Math.PI / 180)
            : 0;

        // Real camera attitude: FPV dives nose-down & banks sharply; ISR looks down from orbit
        const jamRoll = jamSpiralRef.current * (Math.sin(t * 9.5) * 1.15 + jamSpiralRef.current * 0.9);
        const jamPitch = jamSpiralRef.current * Math.cos(t * 7.2) * 0.48;
        const rollRad = isIsr
          ? Math.sin(t * 0.6) * 0.08 + jamRoll
          : Math.max(-0.55, Math.min(0.55, (smoothTurnRef.current / 32) * 0.42)) +
            Math.sin(t * 2.4) * 0.035 +
            jamRoll;
        const pitchRad = isIsr
          ? -0.42 + jamPitch
          : -0.24 - Math.min(0.28, (altM / Math.max(250, rangeM)) * 0.9) + jamPitch;

        const cosR = Math.cos(rollRad);
        const sinR = Math.sin(rollRad);

        // 1. Render real-time perspective sky + scrolling textured ground floor into frameImg
        const data = frameImg.data;
        const isNight = curTod === 'night';
        const isDusk = curTod === 'dusk';
        const scrollX = Math.sin((curTrack?.courseDeg ?? 0) * (Math.PI / 180)) * flightDistRef.current;
        const scrollY = Math.cos((curTrack?.courseDeg ?? 0) * (Math.PI / 180)) * flightDistRef.current;

        for (let py = 0; py < H; py++) {
          const ny = (py - cy) / (H * 0.5);
          for (let px = 0; px < W; px++) {
            const nx = (px - cx) / (W * 0.5);
            // Un-rotate screen ray by camera roll & pitch
            const rx = nx * cosR - ny * sinR;
            const ry = nx * sinR + ny * cosR - pitchRad * 1.15;
            const idx = (py * W + px) * 4;

            if (ry < 0) {
              // Sky above tilted horizon
              const skyT = Math.min(1, Math.max(0, 1 + ry * 1.25));
              if (isIsr) {
                const v = Math.round(28 + skyT * 46);
                data[idx] = v;
                data[idx + 1] = v + 3;
                data[idx + 2] = v + 4;
              } else if (isNight) {
                const v = Math.round(10 + skyT * 18);
                data[idx] = v;
                data[idx + 1] = v + 4;
                data[idx + 2] = v + 8;
              } else if (isDusk) {
                // Warm twilight FPV camera auto-exposure (amber horizon, slate zenith)
                data[idx] = Math.min(255, Math.round(32 + skyT * 112));
                data[idx + 1] = Math.min(255, Math.round(36 + skyT * 78));
                data[idx + 2] = Math.min(255, Math.round(52 + skyT * 48));
              } else {
                data[idx] = Math.min(255, Math.round(98 + skyT * 88));
                data[idx + 1] = Math.min(255, Math.round(122 + skyT * 76));
                data[idx + 2] = Math.min(255, Math.round(148 + skyT * 60));
              }
            } else {
              // Perspective-projected rushing ground plane!
              const dist = Math.min(18, (altM * 0.042) / Math.max(0.035, ry));
              const wx = rx * dist * 16 + scrollX * 0.65;
              const wy = dist * 22 + scrollY * 0.65;
              const gTex = sampleGround(wx, wy);
              const roadBand = Math.abs(((wx + Math.sin(wy * 0.04) * 8) % 64 + 64) % 64 - 32) < 1.8 ? 1 : 0;
              const fog = Math.min(0.82, dist / 18);

              if (isIsr) {
                // Monochrome L-band belly surveillance camera
                const base = (48 + gTex * 76 + roadBand * 24) * (1 - fog * 0.45) + 46 * fog;
                data[idx] = base;
                data[idx + 1] = base + 2;
                data[idx + 2] = base + 2;
              } else if (isNight) {
                // Low-light Starlight Caddx Ratel night FPV sensor (high-ISO noisy monochrome-cool)
                const base = (16 + gTex * 44 + roadBand * 18) * (1 - fog * 0.5) + 22 * fog;
                data[idx] = base * 0.9;
                data[idx + 1] = base;
                data[idx + 2] = base * 1.1;
              } else {
                const shade = 0.55 + gTex * 0.7;
                const rGround = (isDusk ? 46 : 74) * shade + roadBand * 30;
                const gGround = (isDusk ? 52 : 84) * shade + roadBand * 28;
                const bGround = (isDusk ? 44 : 62) * shade + roadBand * 26;
                const fogR = isDusk ? 96 : 158;
                const fogG = isDusk ? 84 : 168;
                const fogB = isDusk ? 82 : 176;
                data[idx] = Math.min(255, rGround * (1 - fog) + fogR * fog);
                data[idx + 1] = Math.min(255, gGround * (1 - fog) + fogG * fog);
                data[idx + 2] = Math.min(255, bGround * (1 - fog) + fogB * fog);
              }
            }
            data[idx + 3] = 255;
          }
        }
        nCtx.putImageData(frameImg, 0, 0);

        // 2. Project YOUR OWN DEFENDED BASE COMPOUND (VAJRA FOB) rushing toward the enemy nose-cam!
        nCtx.save();
        nCtx.translate(cx, cy);
        nCtx.rotate(-rollRad);

        // Where the base sits in the enemy camera's FOV (centered when heading straight at base!)
        const horY = pitchRad * 1.15 * (H * 0.5);
        const baseScreenX = -Math.sin(aspectRad) * W * 0.48;
        // Perspective depression angle of the base compound below the horizon
        const elevAngle = Math.atan2(altM, Math.max(80, rangeM));
        const baseScreenY = horY + Math.min(H * 0.44, elevAngle * H * 1.35 + 10);
        // True inverse-range angular size growth as the kamikaze closes in (clearly recognizable even at 3km!)
        const baseScale = Math.max(0.52, Math.min(4.2, (1650 / Math.max(140, rangeM)) * (curExp ? 1.45 : 1.0)));

        if (Math.abs(aspectRad) < Math.PI * 0.65 || isIsr) {
          const bx = isIsr ? Math.sin(t * 0.35) * W * 0.14 : baseScreenX;
          const by = isIsr ? H * 0.06 : baseScreenY;

          // Concrete perimeter compound tarmac & defensive HESCO berm
          nCtx.fillStyle = isIsr ? 'rgba(110,118,124,0.88)' : isNight ? 'rgba(42,48,56,0.9)' : 'rgba(116,112,102,0.92)';
          nCtx.beginPath();
          nCtx.moveTo(bx - 48 * baseScale, by + 6 * baseScale);
          nCtx.lineTo(bx + 48 * baseScale, by + 6 * baseScale);
          nCtx.lineTo(bx + 64 * baseScale, by + 26 * baseScale);
          nCtx.lineTo(bx - 64 * baseScale, by + 26 * baseScale);
          nCtx.closePath();
          nCtx.fill();

          // Helipad / Asset Center Cross Marking on Tarmac
          nCtx.strokeStyle = isIsr ? 'rgba(210,218,224,0.65)' : 'rgba(226,218,198,0.68)';
          nCtx.lineWidth = Math.max(1, 1.4 * baseScale);
          nCtx.strokeRect(bx - 44 * baseScale, by + 8 * baseScale, 88 * baseScale, 15 * baseScale);

          // Fortified Command Bunker & Revetment Wall
          nCtx.fillStyle = isIsr ? '#8a929a' : isNight ? '#343b45' : '#858074';
          nCtx.fillRect(bx - 26 * baseScale, by - 6 * baseScale, 32 * baseScale, 15 * baseScale);
          nCtx.fillStyle = isIsr ? '#6c747c' : isNight ? '#242a32' : '#646057';
          nCtx.fillRect(bx + 12 * baseScale, by - 1 * baseScale, 20 * baseScale, 11 * baseScale);

          // Central Pulse-Doppler Radar Tower & Spinning Dish Dome!
          nCtx.strokeStyle = isIsr ? '#dce2e8' : '#d6dae0';
          nCtx.lineWidth = Math.max(1.2, 1.8 * baseScale);
          nCtx.beginPath();
          nCtx.moveTo(bx - 8 * baseScale, by - 6 * baseScale);
          nCtx.lineTo(bx - 8 * baseScale, by - 28 * baseScale);
          nCtx.stroke();

          // Spinning radar bar & bright red aircraft obstruction beacon
          const dishW = Math.cos(t * 3.8) * 9 * baseScale;
          nCtx.strokeStyle = '#f1f5f9';
          nCtx.lineWidth = Math.max(1.3, 2.2 * baseScale);
          nCtx.beginPath();
          nCtx.moveTo(bx - 8 * baseScale - dishW, by - 28 * baseScale);
          nCtx.lineTo(bx - 8 * baseScale + dishW, by - 28 * baseScale);
          nCtx.stroke();

          if (Math.sin(t * 5.2) > -0.25) {
            nCtx.fillStyle = isIsr ? '#ffffff' : '#ff3b30';
            nCtx.beginPath();
            nCtx.arc(bx - 8 * baseScale, by - 31 * baseScale, Math.max(1.6, 2.6 * baseScale), 0, Math.PI * 2);
            nCtx.fill();
          }

          // Warm FOB perimeter floodlights in dusk/night
          if (isDusk || isNight) {
            for (const lx of [-34, 34]) {
              const lg = nCtx.createRadialGradient(
                bx + lx * baseScale,
                by + 12 * baseScale,
                0.5,
                bx + lx * baseScale,
                by + 12 * baseScale,
                Math.max(4, 11 * baseScale)
              );
              lg.addColorStop(0, 'rgba(255, 224, 152, 0.82)');
              lg.addColorStop(1, 'rgba(255, 200, 110, 0)');
              nCtx.fillStyle = lg;
              nCtx.beginPath();
              nCtx.arc(bx + lx * baseScale, by + 12 * baseScale, Math.max(4, 11 * baseScale), 0, Math.PI * 2);
              nCtx.fill();
            }
          }

          // If CIWS 30mm Gun is firing FROM the base, incandescent tracers erupt straight AT the FPV camera!
          if (isGunFire) {
            for (let tr = 0; tr < 4; tr++) {
              const p = (t * 5.4 + tr * 0.25) % 1;
              const tx = bx + 16 * baseScale + (Math.sin(tr * 3.1) * 28 - bx * 0.5) * p;
              const ty = by + 4 * baseScale - p * H * 0.65;
              nCtx.fillStyle = '#fff3b0';
              nCtx.beginPath();
              nCtx.arc(tx, ty, Math.max(1.2, (1 + p * 3.5) * (curExp ? 1.3 : 0.9)), 0, Math.PI * 2);
              nCtx.fill();
            }
          }
        }
        nCtx.restore();

        // 3. Authentic Wide-Angle FPV Airframe Foreground Silhouette (Front Prop Tips + Warhead Contact Prongs!)
        if (!isIsr) {
          // Flickering spinning front propeller blades in upper-left & upper-right camera corners
          const propAlpha = 0.22 + 0.14 * Math.abs(Math.sin(t * 48));
          nCtx.fillStyle = `rgba(14, 16, 20, ${propAlpha.toFixed(2)})`;
          nCtx.beginPath();
          nCtx.ellipse(W * 0.08, H * 0.07, W * 0.18, H * 0.045, 0.22, 0, Math.PI * 2);
          nCtx.fill();
          nCtx.beginPath();
          nCtx.ellipse(W * 0.92, H * 0.07, W * 0.18, H * 0.045, -0.22, 0, Math.PI * 2);
          nCtx.fill();

          // Dark carbon camera-cage corner standoffs
          nCtx.fillStyle = 'rgba(10, 12, 14, 0.72)';
          nCtx.fillRect(0, 0, W * 0.025, H);
          nCtx.fillRect(W * 0.975, 0, W * 0.025, H);

          // Bent copper warhead impact-fuze wire prongs subtly visible at bottom-center (real FPV strike cam detail!)
          nCtx.strokeStyle = 'rgba(26, 24, 22, 0.85)';
          nCtx.lineWidth = curExp ? 2.4 : 1.7;
          nCtx.beginPath();
          nCtx.moveTo(cx - W * 0.09, H);
          nCtx.quadraticCurveTo(cx - W * 0.04, H * 0.88, cx - W * 0.015, H * 0.84);
          nCtx.moveTo(cx + W * 0.09, H);
          nCtx.quadraticCurveTo(cx + W * 0.04, H * 0.88, cx + W * 0.015, H * 0.84);
          nCtx.stroke();
        }

        // 4. Authentic Monochrome Pixelated Betaflight / INAV OSD (Baked INTO Analog Signal Before NTSC Degradation!)
        nCtx.save();
        const osdFontSize = curExp ? 10.5 : 8;
        nCtx.font = `700 ${osdFontSize}px ui-monospace, Menlo, Consolas, monospace`;
        nCtx.fillStyle = '#f8fafc';
        nCtx.strokeStyle = 'rgba(0, 0, 0, 0.92)';
        nCtx.lineWidth = 2.2;
        nCtx.lineJoin = 'round';
        const drawOsdText = (txt: string, x: number, y: number, align: CanvasTextAlign = 'left') => {
          nCtx.textAlign = align;
          nCtx.strokeText(txt, x, y);
          nCtx.fillText(txt, x, y);
        };

        // Top OSD Row: RSSI & Armed/Failsafe Status
        drawOsdText(`RSSI ${rssiPct}%`, W * 0.05, H * 0.12, 'left');
        const armedText = isJammed
          ? 'RX LOSS // FAILSAFE'
          : curTrack?.terminal_lock
          ? 'OPTICAL LOCK'
          : isIsr
          ? 'ISR AUTOPILOT'
          : '** ARMED **';
        drawOsdText(armedText, cx, H * 0.12, 'center');
        drawOsdText(isIsr ? 'L-BAND 1280' : 'R4 5769MHz', W * 0.95, H * 0.12, 'right');

        // Betaflight Tilting Artificial Horizon Bar & Center Crosshair
        nCtx.save();
        nCtx.translate(cx, cy);
        nCtx.rotate(-rollRad);
        const hBarY = Math.max(-H * 0.28, Math.min(H * 0.28, pitchRad * H * 0.45));
        nCtx.strokeStyle = 'rgba(0,0,0,0.8)';
        nCtx.lineWidth = 3;
        nCtx.beginPath();
        nCtx.moveTo(-W * 0.14, hBarY);
        nCtx.lineTo(-W * 0.04, hBarY);
        nCtx.moveTo(W * 0.04, hBarY);
        nCtx.lineTo(W * 0.14, hBarY);
        nCtx.stroke();
        nCtx.strokeStyle = 'rgba(255,255,255,0.92)';
        nCtx.lineWidth = 1.2;
        nCtx.stroke();
        nCtx.restore();

        // Center Betaflight nose marker `- v -`
        drawOsdText('- v -', cx, cy + osdFontSize * 0.35, 'center');

        // Bottom OSD Row: 6S Battery Voltage, Current Draw, Altitude & Speed
        const volts = Math.max(19.2, 23.4 - ((t * 0.04) % 2.8)).toFixed(1);
        const amps = (24 + speedMps * 0.72 + Math.sin(t * 7) * 2.5).toFixed(1);
        const kmh = Math.round(speedMps * 3.6);
        drawOsdText(`${volts}V  ${amps}A`, W * 0.05, H * 0.92, 'left');
        drawOsdText(`ALT ${Math.round(altM)}M  ${kmh}KM/H`, W * 0.95, H * 0.92, 'right');
        nCtx.restore();
      } else {
        // =========================================================================
        // MODE B: NO ANALOG VIDEO CARRIER (ENCRYPTED DIGITAL / FIBER SILENT / SCAN)
        // =========================================================================
        nCtx.fillStyle = '#080b10';
        nCtx.fillRect(0, 0, W, H);

        if (sigKind === 'digital_encrypted') {
          // Animated 2.4 GHz / 5.8 GHz OFDM Digital Burst Spectrum Visualization (Civilian OcuSync!)
          const bins = 48;
          const barW = W / bins;
          for (let i = 0; i < bins; i++) {
            const centerDist = Math.abs(i - bins * 0.5) / (bins * 0.5);
            const inOfdm = centerDist < 0.42;
            const hNorm = inOfdm
              ? 0.38 + 0.34 * Math.abs(Math.sin(i * 1.9 + t * 14)) + 0.16 * Math.cos(i * 4.3 - t * 21)
              : 0.05 + 0.06 * Math.abs(Math.sin(i * 3.7 + t * 18));
            const bh = hNorm * H * 0.42;
            nCtx.fillStyle = inOfdm ? 'rgba(56, 189, 248, 0.34)' : 'rgba(100, 116, 139, 0.2)';
            nCtx.fillRect(i * barW, H * 0.82 - bh, barW - 1, bh);
          }
        }
      }

      // =========================================================================
      // ANALOG 5.8 GHz NTSC POST-PROCESS: STATIC SNOW, MULTIPATH TEAR & V-SYNC ROLL
      // =========================================================================
      const img = nCtx.getImageData(0, 0, W, H);
      const px = img.data;
      copyBuf.set(px);

      const isAnalogVideo = (sigKind === 'fpv_analog' || sigKind === 'isr_lband') && !isEngaged && !isDropped;
      // Calibrated real 5.8 GHz analog multipath noise: crisp watchable ~4%-14% snow when locked;
      // surges to 70%-95% white static ONLY under active EW Jamming or carrier loss!
      const staticRatio = !isAnalogVideo
        ? sigKind === 'digital_encrypted'
          ? 0.14
          : 0.78
        : isJammed
        ? Math.min(0.94, 0.35 + jamSpiralRef.current * 0.6)
        : Math.max(0.03, Math.min(0.16, (1 - liveSignal) * 0.34 + (curWeather === 'rain' ? 0.04 : 0)));

      // Vertical V-sync rolling offset when EW Jammer slams the 5.8 GHz receiver!
      const vRollOffset = isJammed ? Math.floor((t * 240 * jamSpiralRef.current) % H) : 0;
      let seed = ((Math.floor(now * 0.06) * 1664525 + 1013904223) >>> 0);

      for (let y = 0; y < H; y++) {
        const srcY = (y + vRollOffset) % H;
        // Occasional realistic 5.8 GHz analog horizontal multipath glitch sparkle lines
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        const rowRand = ((seed >>> 24) & 0xff) / 255;
        const tearProb = isAnalogVideo ? (isJammed ? 0.32 : 0.025 + staticRatio * 0.18) : 0.03;
        const isTearRow = rowRand < tearProb;
        const rowShift = isTearRow ? Math.round((rowRand - tearProb * 0.5) * (isJammed ? 52 : 22)) : 0;
        const scanMul = (y & 1) === 0 ? 1.0 : 0.92;

        for (let x = 0; x < W; x++) {
          const sx = Math.max(0, Math.min(W - 1, x + rowShift));
          const sIdx = (srcY * W + sx) * 4;
          const dIdx = (y * W + x) * 4;

          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          const snow = (seed >>> 24) & 0xff;
          const pRand = ((seed >>> 16) & 0xff) / 255;

          if (pRand < staticRatio * (isAnalogVideo && !isJammed ? 0.42 : 0.85)) {
            // Analog monochrome snow sparkle pixel
            const sv = Math.round(snow * scanMul * (sigKind === 'digital_encrypted' ? 0.45 : 0.9));
            px[dIdx] = sv;
            px[dIdx + 1] = sv;
            px[dIdx + 2] = sv;
          } else {
            // Slight NTSC Y/C horizontal chroma bleed + analog grain
            const cShift = Math.max(0, Math.min(W - 1, sx + 1));
            const r = copyBuf[(srcY * W + cShift) * 4]!;
            const g = copyBuf[sIdx + 1]!;
            const b = copyBuf[sIdx + 2]!;
            const grain = (snow - 128) * (0.09 + staticRatio * 0.22);
            const tearBoost = isTearRow ? 42 : 0;
            px[dIdx] = Math.max(0, Math.min(255, (r + grain + tearBoost) * scanMul));
            px[dIdx + 1] = Math.max(0, Math.min(255, (g + grain + tearBoost) * scanMul));
            px[dIdx + 2] = Math.max(0, Math.min(255, (b + grain + tearBoost) * scanMul));
          }
          px[dIdx + 3] = 255;
        }
      }
      nCtx.putImageData(img, 0, 0);

      // =========================================================================
      // BLIT TO DISPLAY CANVAS + CRISP SIGINT DIAGNOSTIC OVERLAY FOR NON-ANALOG
      // =========================================================================
      const outW = canvas.width;
      const outH = canvas.height;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      outCtx.imageSmoothingEnabled = true;
      outCtx.drawImage(ntscCanvas, 0, 0, outW, outH);

      // Subtle CRT vignette around receiver screen
      const vig = outCtx.createRadialGradient(
        outW * 0.5,
        outH * 0.5,
        Math.min(outW, outH) * 0.36,
        outW * 0.5,
        outH * 0.5,
        Math.max(outW, outH) * 0.68
      );
      vig.addColorStop(0, 'rgba(0,0,0,0)');
      vig.addColorStop(1, 'rgba(0,0,0,0.52)');
      outCtx.fillStyle = vig;
      outCtx.fillRect(0, 0, outW, outH);

      // Diagnostic SIGINT Receiver Banners when no unencrypted analog feed is present (or carrier dropped!)
      if (!isAnalogVideo) {
        const boxW = Math.min(outW * 0.88, (curExp ? 520 : 280) * dpr);
        const boxH = (curExp ? 86 : 58) * dpr;
        const bx = (outW - boxW) * 0.5;
        const by = (outH - boxH) * 0.5;

        outCtx.fillStyle = 'rgba(6, 10, 15, 0.86)';
        outCtx.fillRect(bx, by, boxW, boxH);
        const borderCol =
          isEngaged || isDropped
            ? 'rgba(239, 68, 68, 0.7)'
            : sigKind === 'digital_encrypted'
            ? 'rgba(56, 189, 248, 0.7)'
            : sigKind === 'silent_carrier'
            ? 'rgba(245, 158, 11, 0.75)'
            : 'rgba(148, 163, 184, 0.5)';
        outCtx.strokeStyle = borderCol;
        outCtx.lineWidth = 1.2 * dpr;
        outCtx.strokeRect(bx, by, boxW, boxH);

        const ch = RACEBAND_CHANNELS[Math.floor(t * 4.5) % RACEBAND_CHANNELS.length]!;
        let title = `SCANNING ${ch} // 5.8G RX`;
        let line2 = 'SELECT AN RF-EMITTING TRACK TO INTERCEPT DOWNLINK';
        let titleColor = '#94a3b8';

        if (isEngaged || isDropped) {
          title = 'SIGNAL LOST // 5.8 GHz CARRIER DROPPED';
          line2 = 'VTX TRANSMITTER TERMINATED — NOISE FLOOR -98 dBm';
          titleColor = '#f87171';
        } else if (sigKind === 'digital_encrypted') {
          title = '2.4 / 5.8 GHz DIGITAL OFDM // AES-256 ENCRYPTED';
          line2 = 'COMMERCIAL TELEMETRY PROTOCOL — VERIFY VISUAL / NAV STROBES';
          titleColor = '#38bdf8';
        } else if (sigKind === 'silent_carrier') {
          title = 'NO 5.8 GHz / 1.3 GHz VIDEO CARRIER DETECTED';
          line2 = 'RF-SILENT (FIBER TETHER / BIO / DECOY) — EW JAM INEFFECTIVE';
          titleColor = '#fbbf24';
        }

        outCtx.textAlign = 'center';
        outCtx.fillStyle = titleColor;
        outCtx.font = `800 ${Math.round((curExp ? 12.5 : 8.5) * dpr)}px ui-monospace, monospace`;
        outCtx.fillText(title, outW * 0.5, by + boxH * 0.42);

        outCtx.fillStyle = '#cbd5e1';
        outCtx.font = `600 ${Math.round((curExp ? 9.5 : 6.6) * dpr)}px ui-monospace, monospace`;
        outCtx.fillText(line2, outW * 0.5, by + boxH * 0.74);
      } else {
        // Subtle green/red receiver lock telemetry tag in top-center below HUD border
        const tagText = isJammed
          ? `EW BARRAGE // LINK BREAKING (${rssiDbm} dBm)`
          : `SIGINT HIJACK // ${sigKind === 'isr_lband' ? '1.3G L-BAND ISR' : '5.8G ANALOG FPV'} (${rssiDbm} dBm)`;
        outCtx.font = `700 ${Math.round((curExp ? 9.5 : 6.8) * dpr)}px ui-monospace, monospace`;
        outCtx.textAlign = 'center';
        outCtx.fillStyle = isJammed ? 'rgba(239, 68, 68, 0.85)' : 'rgba(16, 185, 129, 0.85)';
        outCtx.fillText(tagText, outW * 0.5, outH - (curExp ? 10 : 6) * dpr);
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
      aria-label="Live 5.8 GHz SIGINT FPV downlink interceptor feed"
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
