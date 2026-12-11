import React, { useEffect, useState } from 'react';
import { TimeOfDay, TraineeEoView, TraineeTrack } from '../../sim/index.js';
import { FlirOpticsCanvas, FlirPalette, ZoomLevel } from './FlirOpticsCanvas.js';
import { MicroDopplerStrip } from './MicroDopplerStrip.js';
import { SigintFeedCanvas } from './SigintFeedCanvas.js';
import './tactical-console.css';

export type { FlirPalette, ZoomLevel };
export type SensorChannelMode = FlirPalette | 'sigint';

export interface EoPanelProps {
  eo: TraineeEoView;
  selectedTrackId: number | null;
  track?: TraineeTrack | null;
  timeOfDay?: TimeOfDay;
  weather?: string;
  activeEffector?: 'gun' | 'jammer' | null;
  onZoomChange?: (zoom: ZoomLevel) => void;
  onLock: (trackId: number) => void;
  onRelease: () => void;
  onToggleChannel: () => void;
}

const SENSOR_MODES: Array<{ id: SensorChannelMode; label: string; title: string }> = [
  { id: 'tv', label: 'TV', title: 'Electro-Optical Daylight TV' },
  { id: 'whot', label: 'WHOT', title: 'LWIR White-Hot Thermal' },
  { id: 'bhot', label: 'BHOT', title: 'LWIR Black-Hot Thermal' },
  { id: 'iron', label: 'IRON', title: 'Radiometric Ironbow Thermal LUT' },
  { id: 'nvg', label: 'NVG', title: 'Gen-3 P43 Phosphor Night Vision' },
  { id: 'sigint', label: 'SIGINT', title: '5.8 GHz / 1.3 GHz Enemy FPV Video Downlink Interceptor' },
];

const ZOOM_STEPS: Array<{ val: ZoomLevel; fov: string; fovDeg: string; label: string }> = [
  { val: 1.0, fov: 'WFOV', fovDeg: '18.4°', label: '1X' },
  { val: 2.5, fov: 'MFOV', fovDeg: '7.4°', label: '2.5X' },
  { val: 5.0, fov: 'NFOV', fovDeg: '3.7°', label: '5X' },
  { val: 8.0, fov: 'DFOV', fovDeg: '2.3°', label: '8X' },
];

function computeRadiometricSpotTempC(
  airframe: string,
  rangeM: number,
  timeOfDay: TimeOfDay,
  weather: string
): { spotC: number; bgC: number } {
  const bgC = timeOfDay === 'night' ? 13.4 : timeOfDay === 'dusk' ? 17.8 : 23.6;
  const peakMap: Record<string, number> = {
    decoy_drone: 318.0,
    fixed_wing_recon: 164.5,
    fixed_wing: 164.5,
    fpv_kamikaze: 94.8,
    fpv_fiber: 91.2,
    commercial_quad: 54.6,
    multirotor: 54.6,
    bird: 38.9,
    clutter: 21.4,
  };
  const intrinsic = peakMap[airframe] ?? 52.0;
  const beta = weather === 'fog' ? 0.00028 : weather === 'rain' ? 0.00032 : weather === 'haze' ? 0.00014 : 0.000065;
  const trans = Math.exp(-beta * Math.max(150, rangeM));
  const spotC = bgC + (intrinsic - bgC) * Math.max(0.28, trans);
  return { spotC, bgC };
}

export function inferThreatAirframe(
  track?: TraineeTrack | null,
  eoHint?: string
): string {
  if (!track) {
    if (eoHint && eoHint !== 'object') {
      if (eoHint === 'multirotor') return 'commercial_quad';
      if (eoHint === 'fixed_wing') return 'fixed_wing_recon';
      return eoHint;
    }
    return 'commercial_quad';
  }

  const speed = track.speedMps ?? 0;
  const alt = track.altitudeM ?? 0;
  const rcs = track.rcsBucket;
  const rfSig = track.rfSignature;
  const rfStat = track.rfStatus;
  const isTerminal = track.terminal_lock === true;
  const closingRate = track.closingRateMps ?? 0;

  const bearingToAsset = (track.bearingDeg + 180) % 360;
  let headingError =
    track.courseDeg !== undefined ? Math.abs(track.courseDeg - bearingToAsset) : 180;
  if (headingError > 180) headingError = 360 - headingError;

  if (track.quality < 0.25 && (!track.velocityValid || speed < 5)) {
    return 'clutter';
  }

  if (rcs === 'tiny') {
    return 'bird';
  }

  if (rcs === 'medium') {
    if (alt >= 135 || rfSig === 'long_range_link') {
      return 'fixed_wing_recon';
    }
    return 'decoy_drone';
  }

  if (isTerminal) {
    return 'fpv_fiber';
  }
  if (rfSig === 'wideband_video') {
    return 'fpv_kamikaze';
  }
  if (rfSig === 'telemetry_link') {
    return 'commercial_quad';
  }
  if (rfSig === 'long_range_link') {
    return 'fixed_wing_recon';
  }

  if (
    speed >= 19 ||
    closingRate <= -14 ||
    (track.velocityValid && headingError <= 35 && closingRate <= -5) ||
    (!track.velocityValid && alt <= 72)
  ) {
    if (rfStat === 'silent') {
      return 'fpv_fiber';
    }
    return 'fpv_kamikaze';
  }

  if (eoHint === 'fpv_fiber' || eoHint === 'fpv_kamikaze' || eoHint === 'commercial_quad') {
    return eoHint;
  }

  return 'commercial_quad';
}

export function EoPanel({
  eo,
  selectedTrackId,
  track,
  timeOfDay = 'dusk',
  weather = 'clear',
  activeEffector = null,
  onZoomChange,
  onLock,
  onRelease,
  onToggleChannel,
}: EoPanelProps): React.JSX.Element {
  const [selectedMode, setSelectedMode] = useState<SensorChannelMode>(() =>
    eo.channel === 'ir' ? 'whot' : 'tv'
  );
  const [prevEoChannel, setPrevEoChannel] = useState(eo.channel);
  const [zoom, setZoomState] = useState<ZoomLevel>(1.0);
  const [isPipOpen, setIsPipOpen] = useState<boolean>(false);
  const [nucCount, setNucCount] = useState<number>(0);
  const [laserActive, setLaserActive] = useState<boolean>(false);

  const setZoom = (nextZoom: ZoomLevel) => {
    setZoomState(nextZoom);
    onZoomChange?.(nextZoom);
  };

  // Sync external hotkey [T] channel toggles cleanly without blocking instant local switching while paused
  if (eo.channel !== prevEoChannel) {
    setPrevEoChannel(eo.channel);
    if (eo.channel === 'tv' && selectedMode !== 'tv' && selectedMode !== 'sigint') {
      setSelectedMode('tv');
    } else if (eo.channel === 'ir' && selectedMode === 'tv') {
      setSelectedMode('whot');
    }
  }

  const isLocked = eo.state === 'locked';
  const isSlewing = eo.state === 'slewing';
  const isTracking = isLocked || selectedTrackId !== null;
  const isNight = timeOfDay === 'night';
  const isSigint = selectedMode === 'sigint';
  const activePalette: FlirPalette = isSigint ? 'whot' : selectedMode;
  const isTv = !isSigint && activePalette === 'tv';
  const isNightTv = isTv && isNight;
  const hasAnalogDownlink = Boolean(
    track &&
      track.state !== 'dropped' &&
      track.rfStatus !== 'silent' &&
      (track.rfSignature === 'wideband_video' || track.rfSignature === 'long_range_link')
  );

  useEffect(() => {
    if (!isPipOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsPipOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isPipOpen]);

  const selectSensorMode = (mode: SensorChannelMode) => {
    const wasTv = selectedMode === 'tv';
    const nextIsTv = mode === 'tv';
    setSelectedMode(mode);
    if (mode !== 'tv' && mode !== 'sigint') {
      setNucCount((c) => c + 1);
    }
    // Keep simulation worker EO channel synced when switching between TV and thermal IR
    if (mode !== 'sigint' && wasTv !== nextIsTv && (eo.channel === 'tv') !== nextIsTv) {
      onToggleChannel();
    }
  };

  const triggerNuc = () => {
    setNucCount((c) => c + 1);
  };

  // Telemetry & physical HUD derivations
  const rangeM = track?.rangeM ?? (isLocked ? 1240 : 0);
  const altM = track?.altitudeM ?? (isLocked ? 75 : 0);
  const brgDeg = track?.bearingDeg ?? (isLocked ? 48 : 0);
  const speedMps = track?.speedMps ?? (isLocked ? 32 : 0);
  const closingRate = track?.closingRateMps ?? (isLocked ? -28 : 0);
  const courseDeg = track?.courseDeg;
  const effectiveRange = Math.max(160, rangeM || 1400);
  const elevDeg = (Math.atan2(Math.max(5, (altM || 75) - 15), effectiveRange) * 180) / Math.PI;
  const opticalRangeM = effectiveRange / zoom;
  const effectiveHint: string = inferThreatAirframe(track, eo.hint);

  const fovMeta = ZOOM_STEPS.find((z) => z.val === zoom) ?? ZOOM_STEPS[0]!;
  const { spotC, bgC } = computeRadiometricSpotTempC(effectiveHint, effectiveRange, timeOfDay, weather);
  const isClosingIn = closingRate < -2;
  const ttiSeconds =
    isClosingIn && Math.abs(closingRate) > 1
      ? Math.max(1, Math.round(effectiveRange / Math.abs(closingRate)))
      : null;
  const approachProgress = Math.max(0, Math.min(1, 1 - effectiveRange / 4000));

  // Calibrated HUD ink & reticle colors per military imaging channel
  const isLightThermal = activePalette === 'bhot';
  const hudInk = isLightThermal
    ? '#11161c'
    : activePalette === 'nvg'
    ? '#5ef5a8'
    : activePalette === 'iron'
    ? '#fde68a'
    : activePalette === 'tv'
    ? isNightTv
      ? '#64748b'
      : '#e2e8f0'
    : '#5eead4';
  const reticleInk = isLightThermal
    ? 'rgba(17, 22, 28, 0.72)'
    : activePalette === 'nvg'
    ? 'rgba(94, 245, 168, 0.65)'
    : activePalette === 'iron'
    ? 'rgba(253, 230, 138, 0.65)'
    : activePalette === 'tv'
    ? 'rgba(226, 232, 240, 0.58)'
    : 'rgba(94, 234, 212, 0.6)';
  const subtleInk = isLightThermal ? 'rgba(17, 22, 28, 0.65)' : 'rgba(241, 245, 249, 0.72)';

  // Dynamic MTS-B / Wescam MX-15 Military Targeting Pod HUD SVG Overlay
  const renderTargetingHud = (width: number, height: number, isExpanded = false) => {
    const cx = width / 2;
    const cy = height / 2;
    const fs = isExpanded ? 1.28 : 1;

    // Stadiametric tracking gate scales cleanly to frame the full 3D airframe projection
    const angularScale = Math.max(0.28, Math.min(2.8, (1180 / effectiveRange) * Math.pow(zoom, 0.88)));
    const gateW = Math.max(46, Math.min(width * 0.68, 92 * angularScale * (isExpanded ? 1.55 : 0.92)));
    const gateH = Math.max(36, Math.min(height * 0.66, 72 * angularScale * (isExpanded ? 1.55 : 0.92)));

    // Scrolling azimuth compass tape ticks (-40 deg to +40 deg around current bearing)
    const centerDeg = Math.round(brgDeg);
    const baseTickDeg = Math.floor(centerDeg / 10) * 10;
    const compassTicks: Array<{ deg: number; x: number; major: boolean }> = [];
    const pxPerDeg = isExpanded ? 4.4 : 2.3;
    for (let d = baseTickDeg - 40; d <= baseTickDeg + 40; d += 10) {
      const norm = ((d % 360) + 360) % 360;
      const offsetDeg = d - brgDeg;
      const tx = cx + offsetDeg * pxPerDeg;
      if (tx >= cx - width * 0.34 && tx <= cx + width * 0.34) {
        compassTicks.push({ deg: norm, x: tx, major: norm % 30 === 0 });
      }
    }

    // Relative target aspect arrow angle & NATO tactical aspect geometry (HOT / FLANK / BEAM / COLD)
    const bearingToBase = (brgDeg + 180) % 360;
    const aspectAngleDeg =
      courseDeg !== undefined ? ((courseDeg - bearingToBase + 540) % 360) - 180 : 0;
    const absAspect = Math.abs(aspectAngleDeg);
    const aspectLabel =
      courseDeg === undefined
        ? ''
        : absAspect <= 28
        ? 'HOT'
        : absAspect <= 68
        ? 'FLANK'
        : absAspect <= 118
        ? 'BEAM'
        : 'COLD';
    const slantRangeM = rangeM > 0 ? Math.round(Math.hypot(rangeM, Math.max(0, altM - 15))) : 0;

    // Next-FOV framing brackets (visible when zoom < 8x so operator sees exact zoom crop area)
    const showFovBox = zoom < 8.0 && !isNightTv;
    const fovBoxW = width * 0.42;
    const fovBoxH = height * 0.42;

    const opticalBanner = isSlewing
      ? `GIMBAL SLEWING // AZM ${Math.round(brgDeg).toString().padStart(3, '0')}°`
      : zoom === 1.0 && opticalRangeM > 1250
      ? 'DIFFRACTION LIMIT // ZOOM [2.5X-8X] TO RESOLVE'
      : eo.level === 'identify'
      ? 'JOHNSON ID CRITERIA MET // CLASSIFY [1-7]'
      : 'OPTICAL TRACK ACTIVE // VISUAL ID REQUIRED';

    const tempBarGradId = isExpanded ? 'pip-temp-lut' : 'main-temp-lut';

    return (
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className={effectiveHint === 'bird' ? 'flir-hud-svg flir-wing-flap' : 'flir-hud-svg'}
        style={{
          width: '100%',
          height: '100%',
          position: 'absolute',
          inset: 0,
          zIndex: 6,
          pointerEvents: 'none',
        }}
      >
        <defs>
          <linearGradient id={tempBarGradId} x1="0%" y1="100%" x2="0%" y2="0%">
            {activePalette === 'iron' ? (
              <>
                <stop offset="0%" stopColor="#100c3a" />
                <stop offset="30%" stopColor="#6c1c8e" />
                <stop offset="60%" stopColor="#d83c4a" />
                <stop offset="85%" stopColor="#feaa12" />
                <stop offset="100%" stopColor="#ffffff" />
              </>
            ) : activePalette === 'bhot' ? (
              <>
                <stop offset="0%" stopColor="#dce2e8" />
                <stop offset="100%" stopColor="#12161c" />
              </>
            ) : (
              <>
                <stop offset="0%" stopColor="#11161d" />
                <stop offset="100%" stopColor="#ffffff" />
              </>
            )}
          </linearGradient>
        </defs>

        {/* 1. Continuous Scrolling Azimuth Compass Tape (Top Center) */}
        <g stroke={reticleInk} strokeWidth="0.9">
          <line x1={cx - width * 0.34} y1={13 * fs} x2={cx + width * 0.34} y2={13 * fs} opacity="0.55" />
          {compassTicks.map((t) => (
            <g key={t.deg}>
              <line
                x1={t.x}
                y1={13 * fs}
                x2={t.x}
                y2={(t.major ? 7 : 10) * fs}
                strokeWidth={t.major ? 1.2 : 0.8}
              />
              {t.major && isExpanded && (
                <text
                  x={t.x}
                  y={22 * fs}
                  fill={subtleInk}
                  fontSize={7.2 * fs}
                  fontFamily="ui-monospace, monospace"
                  textAnchor="middle"
                  stroke="none"
                >
                  {t.deg.toString().padStart(3, '0')}
                </text>
              )}
            </g>
          ))}
          {/* Center Azimuth Caret & Box */}
          <polygon
            points={`${cx},${13 * fs} ${cx - 3.5 * fs},${18 * fs} ${cx + 3.5 * fs},${18 * fs}`}
            fill={hudInk}
            stroke="none"
          />
          <rect
            x={cx - 17 * fs}
            y={18.5 * fs}
            width={34 * fs}
            height={10.5 * fs}
            rx={2}
            fill={isLightThermal ? 'rgba(220,226,232,0.75)' : 'rgba(8,12,16,0.72)'}
            stroke={reticleInk}
            strokeWidth="0.7"
          />
          <text
            x={cx}
            y={26.2 * fs}
            fill={hudInk}
            fontSize={7.2 * fs}
            fontFamily="ui-monospace, monospace"
            textAnchor="middle"
            fontWeight="bold"
            stroke="none"
          >
            {`${Math.round(brgDeg).toString().padStart(3, '0')}°`}
          </text>
        </g>

        {/* 2. Left Gimbal Elevation Scale */}
        <g stroke={reticleInk} strokeWidth="0.85" opacity="0.72">
          <line x1={14 * fs} y1={cy - 28 * fs} x2={14 * fs} y2={cy + 28 * fs} />
          <line x1={14 * fs} y1={cy - 24 * fs} x2={20 * fs} y2={cy - 24 * fs} />
          <line x1={14 * fs} y1={cy} x2={22 * fs} y2={cy} stroke={hudInk} strokeWidth="1.2" />
          <line x1={14 * fs} y1={cy + 24 * fs} x2={20 * fs} y2={cy + 24 * fs} />
          <text
            x={25 * fs}
            y={cy + 2.5 * fs}
            fill={hudInk}
            fontSize={6.5 * fs}
            fontFamily="ui-monospace, monospace"
            stroke="none"
            fontWeight="bold"
          >
            EL+{elevDeg.toFixed(0)}°
          </text>
        </g>

        {/* 3. Right-Edge Radiometric Thermal Scale Bar & Live Spot-Meter (IR Modes Only) */}
        {(activePalette === 'whot' || activePalette === 'bhot' || activePalette === 'iron') && (
          <g opacity="0.88">
            <rect
              x={width - 14 * fs}
              y={cy - 26 * fs}
              width={4.5 * fs}
              height={52 * fs}
              fill={`url(#${tempBarGradId})`}
              stroke={reticleInk}
              strokeWidth="0.6"
            />
            <text
              x={width - 16 * fs}
              y={cy - 21 * fs}
              fill={hudInk}
              fontSize={5.8 * fs}
              fontFamily="ui-monospace, monospace"
              fontWeight="bold"
              textAnchor="end"
            >
              {isTracking ? `+${spotC.toFixed(1)}°C` : '+120°C'}
            </text>
            <text
              x={width - 16 * fs}
              y={cy + 26 * fs}
              fill={subtleInk}
              fontSize={5.8 * fs}
              fontFamily="ui-monospace, monospace"
              textAnchor="end"
            >
              {`+${bgC.toFixed(0)}°C`}
            </text>
          </g>
        )}

        {/* 4. Nested Next-Zoom FOV Framing Corners (Authentic Wescam/MTS-B cue) */}
        {showFovBox && (
          <g stroke={reticleInk} strokeWidth="0.8" fill="none" opacity="0.4">
            <path d={`M ${cx - fovBoxW / 2} ${cy - fovBoxH / 2 + 8} L ${cx - fovBoxW / 2} ${cy - fovBoxH / 2} L ${cx - fovBoxW / 2 + 10} ${cy - fovBoxH / 2}`} />
            <path d={`M ${cx + fovBoxW / 2 - 10} ${cy - fovBoxH / 2} L ${cx + fovBoxW / 2} ${cy - fovBoxH / 2} L ${cx + fovBoxW / 2} ${cy - fovBoxH / 2 + 8}`} />
            <path d={`M ${cx - fovBoxW / 2} ${cy + fovBoxH / 2 - 8} L ${cx - fovBoxW / 2} ${cy + fovBoxH / 2} L ${cx - fovBoxW / 2 + 10} ${cy + fovBoxH / 2}`} />
            <path d={`M ${cx + fovBoxW / 2 - 10} ${cy + fovBoxH / 2} L ${cx + fovBoxW / 2} ${cy + fovBoxH / 2} L ${cx + fovBoxW / 2} ${cy + fovBoxH / 2 - 8}`} />
          </g>
        )}

        {/* 5. Center Precision Bore-Sight Crosshairs */}
        <g stroke={reticleInk} strokeWidth="0.9">
          <line x1={cx} y1={cy - 22 * fs} x2={cx} y2={cy - 8 * fs} />
          <line x1={cx} y1={cy + 8 * fs} x2={cx} y2={cy + 22 * fs} />
          <line x1={cx - 26 * fs} y1={cy} x2={cx - 9 * fs} y2={cy} />
          <line x1={cx + 9 * fs} y1={cy} x2={cx + 26 * fs} y2={cy} />
          <circle cx={cx} cy={cy} r={1.3 * fs} fill={hudInk} stroke="none" />
        </g>

        {/* 6. Dynamic Auto-Tracking Gate & Aspect Vector */}
        {isTracking && !isNightTv && (
          <g
            stroke={isLocked ? hudInk : '#f59e0b'}
            strokeWidth={isLocked ? 1.25 : 1.0}
            fill="none"
          >
            <path d={`M ${cx - gateW / 2} ${cy - gateH / 2 + 7 * fs} L ${cx - gateW / 2} ${cy - gateH / 2} L ${cx - gateW / 2 + 7 * fs} ${cy - gateH / 2}`} />
            <path d={`M ${cx + gateW / 2 - 7 * fs} ${cy - gateH / 2} L ${cx + gateW / 2} ${cy - gateH / 2} L ${cx + gateW / 2} ${cy - gateH / 2 + 7 * fs}`} />
            <path d={`M ${cx - gateW / 2} ${cy + gateH / 2 - 7 * fs} L ${cx - gateW / 2} ${cy + gateH / 2} L ${cx - gateW / 2 + 7 * fs} ${cy + gateH / 2}`} />
            <path d={`M ${cx + gateW / 2 - 7 * fs} ${cy + gateH / 2} L ${cx + gateW / 2} ${cy + gateH / 2} L ${cx + gateW / 2} ${cy + gateH / 2 - 7 * fs}`} />

            <text
              x={cx - gateW / 2}
              y={cy - gateH / 2 - 4 * fs}
              fill={isLocked ? hudInk : '#f59e0b'}
              fontSize={6.6 * fs}
              fontFamily="ui-monospace, monospace"
              fontWeight="bold"
              stroke="none"
            >
              {isLocked ? `TRK-LOCK [T${eo.lockedTrackId ?? selectedTrackId}]` : `CUE [T${selectedTrackId}]`}
            </text>

            {/* Target Aspect Heading Mini-Arrow on Top-Right of Gate */}
            {courseDeg !== undefined && (
              <g transform={`translate(${cx + gateW / 2 + 8 * fs}, ${cy - gateH / 2 + 2 * fs}) rotate(${aspectAngleDeg})`}>
                <line x1="0" y1={5 * fs} x2="0" y2={-5 * fs} stroke={hudInk} strokeWidth="1.2" />
                <polygon points={`0,${-6 * fs} ${-2.5 * fs},${-2 * fs} ${2.5 * fs},${-2 * fs}`} fill={hudInk} stroke="none" />
              </g>
            )}

            <text
              x={cx}
              y={Math.min(height - 30 * fs, cy + gateH / 2 + 10 * fs)}
              fill={zoom === 1.0 && opticalRangeM > 1250 ? '#f59e0b' : hudInk}
              fontSize={6.2 * fs}
              fontFamily="ui-monospace, monospace"
              textAnchor="middle"
              fontWeight="bold"
              stroke="none"
            >
              {opticalBanner}
            </text>
          </g>
        )}

        {/* 7. Night TV Low-Light Warning */}
        {isNightTv && (
          <g>
            <rect
              x={cx - 108 * fs}
              y={cy - 12 * fs}
              width={216 * fs}
              height={22 * fs}
              rx={3}
              fill="rgba(5,8,12,0.84)"
              stroke="rgba(239,68,68,0.5)"
              strokeWidth="0.8"
            />
            <text
              x={cx}
              y={cy + 3 * fs}
              fill="#f87171"
              fontSize={7.8 * fs}
              textAnchor="middle"
              fontFamily="ui-monospace, monospace"
              fontWeight="bold"
            >
              NO LUX // SWITCH TO FLIR IR [T]
            </text>
          </g>
        )}

        {/* 8. Corner Military Pod Telemetry Readouts */}
        {/* Top-Left: Sensor, LRF & Laser Designator Status */}
        <text x={10 * fs} y={18 * fs} fill={hudInk} fontSize={7.2 * fs} fontFamily="ui-monospace, monospace" fontWeight="bold">
          EO-IR // {activePalette.toUpperCase()} {fovMeta.fov}
        </text>
        <text x={10 * fs} y={27 * fs} fill={laserActive ? '#ef4444' : subtleInk} fontSize={6.3 * fs} fontFamily="ui-monospace, monospace" fontWeight={laserActive ? 'bold' : 'normal'}>
          {eo.state.toUpperCase()} · {laserActive ? 'LSR 1688 FIRING' : isLocked ? 'LRF ACTIVE' : 'STBY'}
        </text>
        {activeEffector && (
          <text
            x={10 * fs}
            y={36 * fs}
            fill={activeEffector === 'gun' ? '#ef4444' : '#f59e0b'}
            fontSize={6.3 * fs}
            fontFamily="ui-monospace, monospace"
            fontWeight="bold"
          >
            {activeEffector === 'gun' ? '● CIWS 30MM ENGAGING' : '● EW JAMMER ACTIVE'}
          </text>
        )}

        {/* Top-Right: Zoom, Angular FOV & Atmosphere */}
        <text x={width - 10 * fs} y={18 * fs} fill={hudInk} fontSize={7.2 * fs} fontFamily="ui-monospace, monospace" textAnchor="end" fontWeight="bold">
          {`MAG ${zoom.toFixed(1)}X · FOV ${fovMeta.fovDeg}`}
        </text>
        <text x={width - 10 * fs} y={27 * fs} fill={subtleInk} fontSize={6.3 * fs} fontFamily="ui-monospace, monospace" textAnchor="end">
          {weather.toUpperCase()} · {timeOfDay.toUpperCase()}
        </text>

        {/* Bottom Telemetry Readouts with subtle legibility backing (crisp over both bright sky & dark ground) */}
        <g
          style={{
            paintOrder: 'stroke',
            stroke: isLightThermal ? 'rgba(205, 214, 222, 0.82)' : 'rgba(6, 10, 14, 0.85)',
            strokeWidth: isExpanded ? '3px' : '2.2px',
            strokeLinejoin: 'round',
          }}
        >
          {/* Bottom-Center: Approach Corridor & TTI */}
          {isTracking && !isNightTv && (
            <g>
              <text
                x={cx}
                y={height - 17 * fs}
                fill={isClosingIn && ttiSeconds !== null && ttiSeconds < 45 ? '#ef4444' : hudInk}
                fontSize={6.4 * fs}
                fontFamily="ui-monospace, monospace"
                textAnchor="middle"
                fontWeight="bold"
              >
                {ttiSeconds !== null ? `INBOUND // TTI ${ttiSeconds}s` : 'ORBIT / TRANSIT'}
              </text>
              <line
                x1={cx - 42 * fs}
                y1={height - 9.5 * fs}
                x2={cx + 42 * fs}
                y2={height - 9.5 * fs}
                stroke={reticleInk}
                strokeWidth="1.1"
                opacity="0.65"
              />
              <rect x={cx - 45 * fs} y={height - 12 * fs} width={3.5 * fs} height={5 * fs} fill="#38bdf8" stroke="none" />
              <circle
                cx={cx + 42 * fs - approachProgress * 84 * fs}
                cy={height - 9.5 * fs}
                r={2.6 * fs}
                fill={isClosingIn ? '#ef4444' : hudInk}
                stroke="none"
              />
            </g>
          )}

          {/* Bottom-Left: Range, Slant Range & Altitude */}
          <text x={10 * fs} y={height - 18 * fs} fill={isLightThermal ? '#11161c' : subtleInk} fontSize={6.8 * fs} fontFamily="ui-monospace, monospace" fontWeight="600">
            ALT {altM > 0 ? `${Math.round(altM)}m` : '--'}{aspectLabel ? ` · ${aspectLabel}` : ''}
          </text>
          <text x={10 * fs} y={height - 9 * fs} fill={hudInk} fontSize={7.2 * fs} fontFamily="ui-monospace, monospace" fontWeight="bold">
            {laserActive && slantRangeM > 0
              ? `SR ${slantRangeM}m · GR ${Math.round(rangeM)}m`
              : `LRF ${rangeM > 0 ? `${Math.round(rangeM)}m` : '--'}`}
          </text>

          {/* Bottom-Right: Speed & Closing Rate */}
          <text x={width - 10 * fs} y={height - 18 * fs} fill={isLightThermal ? '#11161c' : subtleInk} fontSize={6.8 * fs} fontFamily="ui-monospace, monospace" textAnchor="end" fontWeight="600">
            SPD {speedMps > 0 ? `${Math.round(speedMps)}m/s` : '--'}
          </text>
          <text
            x={width - 10 * fs}
            y={height - 9 * fs}
            fill={closingRate < -20 ? '#dc2626' : hudInk}
            fontSize={7.2 * fs}
            fontFamily="ui-monospace, monospace"
            textAnchor="end"
            fontWeight="bold"
          >
            {closingRate < 0 ? `V-CLS ${Math.round(Math.abs(closingRate))}m/s` : `V-SEP +${Math.round(closingRate)}m/s`}
          </text>
        </g>
      </svg>
    );
  };

  return (
    <div className="mil-panel">
      {/* Panel Header */}
      <div className="mil-header">
        <div className="mil-header-left">
          <span
            className={`mil-led ${
              isLocked ? 'mil-led-green' : isSlewing ? 'mil-led-amber' : 'mil-led'
            }`}
            style={{ backgroundColor: !isLocked && !isSlewing ? '#8c8275' : undefined }}
          />
          <span className="mil-kicker">
            // {isSigint ? 'SIGINT 5.8G RX' : !isTv ? 'FLIR THERMAL IR' : 'DAYLIGHT TV'}
          </span>
          <span className="mil-title">EO/IR TARGETING POD</span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
          <button
            type="button"
            id="btn-flir-laser"
            onClick={() => setLaserActive((v) => !v)}
            title="Toggle 1064nm Laser Target Designator & Slant Rangefinder (PRF 1688)"
            className={`mil-rocker-btn ${laserActive ? 'flir-lsr-armed' : ''}`}
            style={{ padding: '2px 6px', fontSize: '8.5px', fontFamily: 'monospace', fontWeight: 800, borderRadius: '4px' }}
          >
            LSR
          </button>
          <button
            type="button"
            id="btn-flir-nuc"
            onClick={triggerNuc}
            title="Non-Uniformity Correction (Thermal Shutter Recalibration)"
            className="mil-rocker-btn"
            style={{ padding: '2px 6px', fontSize: '8.5px', fontFamily: 'monospace', fontWeight: 800, borderRadius: '4px' }}
          >
            NUC
          </button>
          <button
            type="button"
            id="btn-flir-pip"
            onClick={() => setIsPipOpen(true)}
            title="Expand HD Targeting Monitor"
            className="mil-rocker-btn"
            style={{
              padding: '2px 6px',
              fontSize: '11px',
              borderRadius: '4px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            ⤢
          </button>
        </div>
      </div>

      {/* Tactile 5-Mode Sensor Selector + 4-Step Optical Zoom Strip */}
      <div className="flir-control-strip">
        <div className="flir-mode-group" role="group" aria-label="Sensor imaging mode">
          {SENSOR_MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => selectSensorMode(m.id)}
              title={m.title}
              className={`flir-chip-btn ${
                selectedMode === m.id
                  ? m.id === 'sigint'
                    ? 'is-sigint-active'
                    : 'is-active'
                  : m.id === 'sigint' && hasAnalogDownlink
                  ? 'has-sigint-carrier'
                  : ''
              }`}
            >
              {m.label}
              {m.id === 'sigint' && hasAnalogDownlink && <span className="flir-sigint-dot" />}
            </button>
          ))}
        </div>
        <div className="flir-zoom-group" role="group" aria-label="Optical zoom">
          {ZOOM_STEPS.map((z) => (
            <button
              key={z.val}
              type="button"
              onClick={() => setZoom(z.val)}
              title={`${z.fov} (${z.val.toFixed(1)}X)`}
              className={`flir-chip-btn flir-zoom-chip ${zoom === z.val ? 'is-zoom-active' : ''}`}
            >
              {z.label}
            </button>
          ))}
        </div>
      </div>

      {/* Main Optical / SIGINT Viewport (60fps 3D Radiometric EO/IR or Live 5.8GHz FPV Intercept) */}
      <div className="flir-viewport flir-bezel" style={{ height: '164px' }}>
        {isSigint ? (
          <SigintFeedCanvas
            eo={eo}
            track={track}
            airframe={effectiveHint}
            timeOfDay={timeOfDay}
            weather={weather}
            activeEffector={activeEffector}
          />
        ) : (
          <>
            <FlirOpticsCanvas
              eo={eo}
              track={track}
              airframe={effectiveHint}
              palette={activePalette}
              zoom={zoom}
              timeOfDay={timeOfDay}
              weather={weather}
              nucTriggerCount={nucCount}
              laserActive={laserActive}
              activeEffector={activeEffector}
            />
            {renderTargetingHud(340, 164)}
          </>
        )}
      </div>

      {/* Live Micro-Doppler Blade/Wingbeat Modulation CRT Oscilloscope Strip */}
      <MicroDopplerStrip
        airframe={effectiveHint}
        active={isTracking}
        quality={track?.quality ?? eo.quality}
      />

      {/* Target Lock Action */}
      <div style={{ display: 'flex', width: '100%', gap: '6px', marginTop: '6px' }}>
        {eo.lockedTrackId !== undefined ? (
          <button
            type="button"
            id="btn-eo-release"
            onClick={onRelease}
            className="mil-btn-tactile"
            style={{
              width: '100%',
              background: 'linear-gradient(180deg, #2a1f1d 0%, #1c1514 100%)',
              color: '#f87171',
              borderColor: 'rgba(239, 68, 68, 0.4)',
              padding: '7px 10px',
              fontSize: '10.5px',
            }}
          >
            <span>RELEASE LOCK</span>
            <kbd className="mil-keycap" style={{ background: '#381e1e', color: '#fca5a5', borderColor: '#ef4444' }}>E</kbd>
            <span style={{ color: '#94a3b8', fontSize: '9px' }}>(T{eo.lockedTrackId})</span>
          </button>
        ) : selectedTrackId !== null ? (
          <button
            type="button"
            id="btn-eo-lock"
            onClick={() => onLock(selectedTrackId)}
            className="mil-btn-tactile mil-btn-ack"
            style={{
              width: '100%',
              borderColor: 'rgba(56, 189, 248, 0.4)',
              color: '#38bdf8',
              padding: '7px 10px',
              fontSize: '10.5px',
            }}
          >
            <span>LOCK OPTICAL TARGET</span>
            <kbd className="mil-keycap" style={{ borderColor: '#38bdf8', color: '#38bdf8' }}>E</kbd>
            <span style={{ color: '#94a3b8', fontSize: '9px' }}>(T{selectedTrackId})</span>
          </button>
        ) : (
          <button
            type="button"
            disabled
            className="mil-btn-tactile"
            style={{
              width: '100%',
              padding: '8px 12px',
              fontSize: '10.5px',
              fontWeight: 700,
              color: '#58544e',
              backgroundColor: '#f7f3eb',
              border: '1px solid rgba(45, 40, 35, 0.16)',
              borderRadius: '6px',
            }}
          >
            SELECT A TRACK TO LOCK [E]
          </button>
        )}
      </div>

      {/* Resolution Quality Bar & Hint Readout */}
      <div className="mil-cue-card" style={{ marginTop: '6px', padding: '6px 8px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '9px' }}>
          <span className="mil-cue-label">OPTICAL RESOLUTION:</span>
          <span
            style={{
              fontWeight: 800,
              color:
                eo.level === 'identify'
                  ? '#15803d'
                  : eo.level === 'recognize'
                  ? '#0284c7'
                  : eo.level === 'detect'
                  ? '#b45309'
                  : '#58544e',
            }}
          >
            {eo.level.toUpperCase()}
          </span>
        </div>

        <div
          style={{
            width: '100%',
            height: '4px',
            backgroundColor: 'rgba(45, 40, 35, 0.12)',
            borderRadius: '2px',
            overflow: 'hidden',
            margin: '4px 0',
          }}
        >
          <div
            style={{
              height: '100%',
              borderRadius: '2px',
              width: `${Math.round(Math.max(0.15, eo.quality) * 100)}%`,
              backgroundColor:
                eo.level === 'identify'
                  ? '#16a34a'
                  : eo.level === 'recognize'
                  ? '#0284c7'
                  : eo.level === 'detect'
                  ? '#d97706'
                  : '#64748b',
              transition: 'width 0.2s ease',
            }}
          />
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '9px' }}>
          <span className="mil-cue-label">SENSOR HINT:</span>
          <span style={{ color: '#181716', fontWeight: 800 }}>
            {isLocked && eo.hint && eo.hint !== 'object'
              ? eo.hint.replace(/_/g, ' ').toUpperCase()
              : isLocked
              ? 'UNRESOLVED BLOB'
              : 'LOCK [E] TO ANALYZE'}
          </span>
        </div>
      </div>

      {/* Expanded HD Targeting Pod Monitor Modal */}
      {isPipOpen && (
        <div
          className="flir-pip-overlay"
          onClick={(e) => {
            if (e.target === e.currentTarget) setIsPipOpen(false);
          }}
        >
          <div className="flir-pip-dialog">
            <div className="flir-pip-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', whiteSpace: 'nowrap' }}>
                <span className="mil-led mil-led-green" />
                <span style={{ color: '#f7f3eb', fontWeight: 800, fontSize: '11.5px', letterSpacing: '0.07em' }}>
                  VAJRA // MTS-B EO/IR POD
                </span>
                <span
                  style={{
                    fontSize: '8.5px',
                    padding: '2px 5px',
                    borderRadius: '4px',
                    background: 'rgba(239, 68, 68, 0.2)',
                    color: '#fca5a5',
                    border: '1px solid rgba(239, 68, 68, 0.45)',
                    fontWeight: 800,
                  }}
                >
                  REC ● LIVE
                </span>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '5px', flexWrap: 'nowrap' }}>
                <div className="flir-mode-group">
                  {SENSOR_MODES.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => selectSensorMode(m.id)}
                      className={`flir-chip-btn ${
                        selectedMode === m.id
                          ? m.id === 'sigint'
                            ? 'is-sigint-active'
                            : 'is-active'
                          : m.id === 'sigint' && hasAnalogDownlink
                          ? 'has-sigint-carrier'
                          : ''
                      }`}
                      style={{ padding: '4px 7px', fontSize: '9px' }}
                    >
                      {m.label}
                      {m.id === 'sigint' && hasAnalogDownlink && <span className="flir-sigint-dot" />}
                    </button>
                  ))}
                </div>
                <div className="flir-zoom-group">
                  {ZOOM_STEPS.map((z) => (
                    <button
                      key={z.val}
                      type="button"
                      onClick={() => setZoom(z.val)}
                      className={`flir-chip-btn flir-zoom-chip ${zoom === z.val ? 'is-zoom-active' : ''}`}
                      style={{ padding: '4px 7px', fontSize: '9px' }}
                    >
                      {z.label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => setLaserActive((v) => !v)}
                  className={`flir-chip-btn ${laserActive ? 'flir-lsr-chip-on' : ''}`}
                  style={{ padding: '5px 7px', fontSize: '9px', border: '1px solid rgba(255,255,255,0.16)' }}
                  title="Toggle 1064nm Laser Designator (PRF 1688)"
                >
                  LSR
                </button>
                <button
                  type="button"
                  onClick={triggerNuc}
                  className="flir-chip-btn"
                  style={{ padding: '5px 7px', fontSize: '9px', border: '1px solid rgba(255,255,255,0.16)' }}
                >
                  NUC
                </button>
                <button
                  type="button"
                  onClick={() => setIsPipOpen(false)}
                  className="flir-pip-close"
                  style={{ width: '28px', height: '28px', fontSize: '14px' }}
                  title="Close Targeting Monitor (Esc)"
                >
                  ✕
                </button>
              </div>
            </div>

            <div
              className="flir-viewport flir-bezel"
              style={{
                height: '452px',
                borderRadius: 0,
                border: 'none',
              }}
            >
              {isSigint ? (
                <SigintFeedCanvas
                  eo={eo}
                  track={track}
                  airframe={effectiveHint}
                  timeOfDay={timeOfDay}
                  weather={weather}
                  activeEffector={activeEffector}
                  isExpanded
                />
              ) : (
                <>
                  <FlirOpticsCanvas
                    eo={eo}
                    track={track}
                    airframe={effectiveHint}
                    palette={activePalette}
                    zoom={zoom}
                    timeOfDay={timeOfDay}
                    weather={weather}
                    nucTriggerCount={nucCount}
                    laserActive={laserActive}
                    activeEffector={activeEffector}
                    isExpanded
                  />
                  {renderTargetingHud(820, 452, true)}
                </>
              )}
            </div>
            <div style={{ padding: '0 8px 8px 8px', background: '#0d1217', borderRadius: '0 0 11px 11px' }}>
              <MicroDopplerStrip
                airframe={effectiveHint}
                active={isTracking}
                quality={track?.quality ?? eo.quality}
                isExpanded
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
