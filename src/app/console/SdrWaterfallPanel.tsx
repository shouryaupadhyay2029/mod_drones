import React, { useEffect, useRef, useState } from 'react';
import { TraineeTrack, TraineeView } from '../../sim/index.js';
import './tactical-console.css';

export type EwBandId = '915m' | '1300m' | '2400m' | '5800m';
export type EwJamMode = 'spot' | 'barrage';

export interface SdrWaterfallPanelProps {
  view: TraineeView | null;
  selectedTrack: TraineeTrack | null;
  activeJammer: boolean;
  onEngageJammer?: (trackId: number) => void;
}

interface BandDef {
  id: EwBandId;
  label: string;
  freqLabel: string;
  roleLabel: string;
  xStart: number; // normalized [0..1]
  xEnd: number;
  xCenter: number;
}

const EW_BANDS: BandDef[] = [
  { id: '915m', label: '915M', freqLabel: '915 MHz', roleLabel: 'ELRS/C2 FHSS', xStart: 0.02, xEnd: 0.24, xCenter: 0.13 },
  { id: '1300m', label: '1.3G', freqLabel: '1.3 GHz', roleLabel: 'L-BAND ISR', xStart: 0.27, xEnd: 0.48, xCenter: 0.375 },
  { id: '2400m', label: '2.4G', freqLabel: '2.4 GHz', roleLabel: 'CIV OFDM', xStart: 0.52, xEnd: 0.73, xCenter: 0.625 },
  { id: '5800m', label: '5.8G', freqLabel: '5.8 GHz', roleLabel: 'FPV VTX', xStart: 0.76, xEnd: 0.98, xCenter: 0.87 },
];

// Precomputed 256-entry Military SDR Spectrogram LUT (Deep Navy -> Cobalt -> Cyan -> Gold -> Crimson -> White)
const SDR_LUT = new Uint8Array(256 * 3);
(() => {
  const stops: Array<[number, number, number, number]> = [
    [0.0, 5, 9, 20],
    [0.18, 9, 26, 68],
    [0.36, 12, 86, 122],
    [0.54, 24, 184, 166],
    [0.72, 242, 208, 46],
    [0.86, 244, 102, 28],
    [0.95, 239, 44, 58],
    [1.0, 255, 252, 240],
  ];
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    for (let k = 0; k < stops.length - 1; k++) {
      const a = stops[k]!;
      const b = stops[k + 1]!;
      if (t >= a[0] && t <= b[0]) {
        const f = (t - a[0]) / Math.max(0.0001, b[0] - a[0]);
        SDR_LUT[i * 3] = Math.round(a[1] + (b[1] - a[1]) * f);
        SDR_LUT[i * 3 + 1] = Math.round(a[2] + (b[2] - a[2]) * f);
        SDR_LUT[i * 3 + 2] = Math.round(a[3] + (b[3] - a[3]) * f);
        break;
      }
    }
  }
})();

function getTrackPrimaryBand(track: TraineeTrack): EwBandId | null {
  if (track.state === 'dropped' || track.rfStatus === 'silent') return null;
  if (track.rfSignature === 'wideband_video') return '5800m';
  if (track.rfSignature === 'long_range_link') return '1300m';
  if (track.rfSignature === 'telemetry_link') return '2400m';
  if (track.rfStatus === 'emitting' || track.rfStatus === 'ambiguous') {
    if ((track.speedMps ?? 0) >= 20) return '5800m';
    if ((track.altitudeM ?? 0) >= 150) return '1300m';
    return '2400m';
  }
  return null;
}

interface WaterfallCanvasProps {
  view: TraineeView | null;
  selectedTrack: TraineeTrack | null;
  jamMode: EwJamMode;
  targetBand: EwBandId;
  activeJammer: boolean;
  isExpanded?: boolean;
  onSelectBand: (band: EwBandId) => void;
}

function SdrWaterfallCanvas({
  view,
  selectedTrack,
  jamMode,
  targetBand,
  activeJammer,
  isExpanded = false,
  onSelectBand,
}: WaterfallCanvasProps): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const propsRef = useRef({ view, selectedTrack, jamMode, targetBand, activeJammer, isExpanded });
  propsRef.current = { view, selectedTrack, jamMode, targetBand, activeJammer, isExpanded };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Offscreen scrolling spectrogram pixel buffer (width = frequency bins, height = time history rows)
    const wfW = isExpanded ? 360 : 240;
    const wfH = isExpanded ? 190 : 88;
    const wfCanvas = document.createElement('canvas');
    wfCanvas.width = wfW;
    wfCanvas.height = wfH;
    const wfCtx = wfCanvas.getContext('2d');
    if (!wfCtx) return;

    const wfImg = wfCtx.createImageData(wfW, wfH);
    const wfData = wfImg.data;
    // Initialize waterfall history with realistic quiet RF thermal noise floor
    let seed = 133791;
    for (let i = 0; i < wfW * wfH; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const nv = Math.min(24, (seed >>> 27) & 0x1f);
      const lIdx = nv * 3;
      wfData[i * 4] = SDR_LUT[lIdx]!;
      wfData[i * 4 + 1] = SDR_LUT[lIdx + 1]!;
      wfData[i * 4 + 2] = SDR_LUT[lIdx + 2]!;
      wfData[i * 4 + 3] = 255;
    }
    wfCtx.putImageData(wfImg, 0, 0);

    const spectrum = new Float32Array(wfW);
    const peakHold = new Float32Array(wfW);
    let rafId = 0;
    let lastScroll = 0;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(120, Math.floor(rect.width * dpr));
      const h = Math.max(70, Math.floor(rect.height * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
    };
    resize();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    ro?.observe(canvas);

    const render = (now: number) => {
      const {
        view: curView,
        selectedTrack: curSel,
        jamMode: curJamMode,
        targetBand: curBand,
        activeJammer: isJamming,
        isExpanded: curExp,
      } = propsRef.current;

      const t = now * 0.001;
      const W = canvas.width;
      const H = canvas.height;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      // 1. Compute live RF Power Spectral Density across all 4 bands (0..1 normalized, -105 dBm .. -35 dBm)
      for (let x = 0; x < wfW; x++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        const floorNoise = 0.055 + (((seed >>> 24) & 0xff) / 255) * 0.065;
        // Subtle ambient ISM Wi-Fi background ripples around 2.4 GHz
        const u = x / wfW;
        const ismRipple =
          u > 0.53 && u < 0.72 ? 0.03 * Math.max(0, Math.sin(u * 90 + t * 2.2)) : 0;
        spectrum[x] = floorNoise + ismRipple;
      }

      const tracks = curView?.tracks ?? [];
      const activeMarkers: Array<{ u: number; label: string; isSelected: boolean; isHostileHint: boolean }> = [];

      for (let i = 0; i < tracks.length; i++) {
        const trk = tracks[i];
        if (!trk || trk.state === 'dropped' || trk.rfStatus === 'silent') continue;

        const bandId = getTrackPrimaryBand(trk);
        if (!bandId) continue;

        // Inverse-square received power scaling (-90 dBm at 4km -> -44 dBm at 400m)
        const pwr = Math.max(0.24, Math.min(0.92, 1.0 - trk.rangeM / 5200));
        const isSel = curSel?.trackId === trk.trackId;
        const trackSeed = trk.trackId * 17.3;

        if (bandId === '5800m') {
          // Hostile RF FPV: Roaring 5.8 GHz Analog Video FM Carrier + 915 MHz FHSS Control Uplink!
          const hopOffset58 = isJamming ? Math.sin(t * 22 + trackSeed) * 0.075 : Math.sin(trackSeed) * 0.055;
          const center58 = 0.87 + hopOffset58;
          const sigma58 = 0.017;
          for (let x = Math.floor((center58 - 0.06) * wfW); x < Math.min(wfW, Math.ceil((center58 + 0.06) * wfW)); x++) {
            if (x < 0) continue;
            const d = (x / wfW - center58) / sigma58;
            // Analog video carrier + chroma subcarrier shoulders
            const shape = Math.exp(-0.5 * d * d) + 0.25 * Math.exp(-0.5 * Math.pow(Math.abs(d) - 1.5, 2));
            spectrum[x] = Math.min(1, spectrum[x]! + pwr * 0.78 * shape);
          }

          // Paired 915 MHz ELRS/Crossfire FHSS hopping control spikes (rapid discrete channel jumps!)
          const hopSlot = Math.floor(t * (isJamming ? 14 : 6.5) + trk.trackId * 3) % 9;
          const center915 = 0.045 + (hopSlot / 8) * 0.17;
          const sigma915 = 0.0055;
          for (let x = Math.floor((center915 - 0.02) * wfW); x < Math.min(wfW, Math.ceil((center915 + 0.02) * wfW)); x++) {
            if (x < 0) continue;
            const d = (x / wfW - center915) / sigma915;
            spectrum[x] = Math.min(1, spectrum[x]! + pwr * 0.68 * Math.exp(-0.5 * d * d));
          }

          if (isSel) {
            activeMarkers.push({ u: center58, label: `T${trk.trackId} 5.8G`, isSelected: true, isHostileHint: true });
            activeMarkers.push({ u: center915, label: `FHSS`, isSelected: true, isHostileHint: true });
          }
        } else if (bandId === '1300m') {
          // Fixed-Wing Recon UAV: Steady 1.3 GHz L-Band Long-Range C2 + Belly Telemetry
          const center13 = 0.375 + Math.sin(trackSeed) * 0.05;
          const sigma13 = 0.011;
          for (let x = Math.floor((center13 - 0.04) * wfW); x < Math.min(wfW, Math.ceil((center13 + 0.04) * wfW)); x++) {
            if (x < 0) continue;
            const d = (x / wfW - center13) / sigma13;
            spectrum[x] = Math.min(1, spectrum[x]! + pwr * 0.74 * Math.exp(-0.5 * d * d));
          }
          if (isSel) {
            activeMarkers.push({ u: center13, label: `T${trk.trackId} 1.3G`, isSelected: true, isHostileHint: true });
          }
        } else if (bandId === '2400m') {
          // Commercial Quadcopter: Clean Flat-Top 20MHz Digital OFDM Brick on 2.4 GHz!
          const center24 = 0.625 + Math.sin(trackSeed) * 0.045;
          const halfW = 0.028;
          for (let x = Math.floor((center24 - halfW - 0.01) * wfW); x < Math.min(wfW, Math.ceil((center24 + halfW + 0.01) * wfW)); x++) {
            if (x < 0) continue;
            const dist = Math.abs(x / wfW - center24);
            const flatTop = dist < halfW ? 1.0 : Math.exp(-Math.pow((dist - halfW) / 0.005, 2));
            const subcarriers = 0.88 + 0.12 * Math.sin(x * 1.9 + t * 18);
            spectrum[x] = Math.min(1, spectrum[x]! + pwr * 0.64 * flatTop * subcarriers);
          }
          if (isSel) {
            activeMarkers.push({ u: center24, label: `T${trk.trackId} OFDM`, isSelected: true, isHostileHint: false });
          }
        }
      }

      // Inject Active EW Jamming Power directly into the live RF spectrum & waterfall!
      const selBandDef = EW_BANDS.find((b) => b.id === curBand) ?? EW_BANDS[3]!;
      if (isJamming) {
        const jStart = curJamMode === 'barrage' ? 0.01 : selBandDef.xStart;
        const jEnd = curJamMode === 'barrage' ? 0.99 : selBandDef.xEnd;
        const startIdx = Math.floor(jStart * wfW);
        const endIdx = Math.min(wfW - 1, Math.ceil(jEnd * wfW));
        for (let x = startIdx; x <= endIdx; x++) {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          const awgn = 0.72 + (((seed >>> 24) & 0xff) / 255) * 0.28;
          spectrum[x] = Math.min(1, Math.max(spectrum[x]!, awgn));
        }
      }

      // Smooth peak-hold decay
      for (let x = 0; x < wfW; x++) {
        const v = spectrum[x]!;
        peakHold[x] = v > peakHold[x]! ? v : Math.max(v, peakHold[x]! - 0.006);
      }

      // 2. Scroll waterfall buffer downward by 1 row at ~32 rows/sec and stamp new RF power row at top!
      if (now - lastScroll >= 30) {
        lastScroll = now;
        const rowBytes = wfW * 4;
        // Shift all rows down by 1 cleanly using TypedArray copyWithin (ultra-fast zero-alloc!)
        wfData.copyWithin(rowBytes, 0, wfData.length - rowBytes);
        for (let x = 0; x < wfW; x++) {
          const val = Math.max(0, Math.min(255, Math.round(spectrum[x]! * 255)));
          const lIdx = val * 3;
          wfData[x * 4] = SDR_LUT[lIdx]!;
          wfData[x * 4 + 1] = SDR_LUT[lIdx + 1]!;
          wfData[x * 4 + 2] = SDR_LUT[lIdx + 2]!;
          wfData[x * 4 + 3] = 255;
        }
        wfCtx.putImageData(wfImg, 0, 0);
      }

      // =========================================================================
      // 3. COMPOSITE FFT SPECTRUM TRACE (TOP 32%) + SCROLLING WATERFALL (BOTTOM 68%)
      // =========================================================================
      const fftH = Math.round(H * 0.34);
      const wfTop = fftH;
      const wfDrawH = H - wfTop;

      // Top FFT Analyzer background
      ctx.fillStyle = '#060a12';
      ctx.fillRect(0, 0, W, fftH);

      // Subtle dBm gridlines
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.12)';
      ctx.lineWidth = Math.max(0.7, 0.75 * dpr);
      for (let g = 1; g <= 2; g++) {
        const gy = (fftH / 3) * g;
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(W, gy);
        ctx.stroke();
      }

      // Blit scrolling waterfall spectrogram
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(wfCanvas, 0, wfTop, W, wfDrawH);

      // Band separator hairlines + labels across both FFT and waterfall
      ctx.save();
      for (const b of EW_BANDS) {
        const bx1 = b.xStart * W;
        const bx2 = b.xEnd * W;
        const isNotched = curJamMode === 'barrage' || curBand === b.id;

        if (isNotched) {
          ctx.fillStyle = isJamming
            ? 'rgba(239, 68, 68, 0.22)'
            : curJamMode === 'barrage'
            ? 'rgba(245, 158, 11, 0.09)'
            : 'rgba(245, 158, 11, 0.14)';
          ctx.fillRect(bx1, 0, bx2 - bx1, H);
          ctx.strokeStyle = isJamming ? 'rgba(248, 113, 113, 0.72)' : 'rgba(251, 191, 36, 0.5)';
          ctx.lineWidth = Math.max(1, 1 * dpr);
          ctx.setLineDash([3 * dpr, 3 * dpr]);
          ctx.strokeRect(bx1 + 0.5, 0.5, bx2 - bx1 - 1, H - 1);
          ctx.setLineDash([]);
        }

        // Band label along the FFT/Waterfall divider
        ctx.font = `700 ${Math.round((curExp ? 9.5 : 7.5) * dpr)}px ui-monospace, monospace`;
        ctx.textAlign = 'center';
        ctx.fillStyle = isNotched ? (isJamming ? '#fca5a5' : '#fcd34d') : 'rgba(148, 163, 184, 0.75)';
        ctx.fillText(b.freqLabel, b.xCenter * W, wfTop + (curExp ? 12 : 9.5) * dpr);
      }
      ctx.restore();

      // Peak-hold subtle envelope trace
      ctx.beginPath();
      for (let x = 0; x < wfW; x++) {
        const sx = (x / (wfW - 1)) * W;
        const sy = fftH - 2 * dpr - peakHold[x]! * (fftH - 6 * dpr);
        if (x === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.strokeStyle = 'rgba(250, 204, 21, 0.42)';
      ctx.lineWidth = Math.max(0.8, 0.85 * dpr);
      ctx.stroke();

      // Live filled FFT spectrum trace
      ctx.beginPath();
      ctx.moveTo(0, fftH);
      for (let x = 0; x < wfW; x++) {
        const sx = (x / (wfW - 1)) * W;
        const sy = fftH - 2 * dpr - spectrum[x]! * (fftH - 6 * dpr);
        ctx.lineTo(sx, sy);
      }
      ctx.lineTo(W, fftH);
      ctx.closePath();
      const fftGrad = ctx.createLinearGradient(0, 0, 0, fftH);
      fftGrad.addColorStop(0, isJamming ? 'rgba(239, 68, 68, 0.55)' : 'rgba(56, 189, 248, 0.45)');
      fftGrad.addColorStop(1, 'rgba(14, 165, 233, 0.04)');
      ctx.fillStyle = fftGrad;
      ctx.fill();

      ctx.beginPath();
      for (let x = 0; x < wfW; x++) {
        const sx = (x / (wfW - 1)) * W;
        const sy = fftH - 2 * dpr - spectrum[x]! * (fftH - 6 * dpr);
        if (x === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.strokeStyle = isJamming ? '#fb7185' : '#38bdf8';
      ctx.lineWidth = Math.max(1.1, 1.25 * dpr);
      ctx.stroke();

      // Divider line between FFT & Waterfall
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.32)';
      ctx.lineWidth = Math.max(0.8, 0.85 * dpr);
      ctx.beginPath();
      ctx.moveTo(0, wfTop);
      ctx.lineTo(W, wfTop);
      ctx.stroke();

      // Draw crisp callout markers on the selected track's live RF peaks
      for (const mk of activeMarkers) {
        const mx = mk.u * W;
        ctx.save();
        ctx.strokeStyle = mk.isHostileHint ? '#f97316' : '#38bdf8';
        ctx.lineWidth = Math.max(1, 1 * dpr);
        ctx.beginPath();
        ctx.moveTo(mx, 2 * dpr);
        ctx.lineTo(mx, fftH);
        ctx.stroke();

        ctx.font = `800 ${Math.round((curExp ? 8.5 : 7) * dpr)}px ui-monospace, monospace`;
        const tw = ctx.measureText(mk.label).width;
        const bx = Math.max(2, Math.min(W - tw - 8 * dpr, mx - tw * 0.5 - 3 * dpr));
        ctx.fillStyle = 'rgba(6, 10, 18, 0.88)';
        ctx.fillRect(bx, 2 * dpr, tw + 6 * dpr, (curExp ? 12 : 10) * dpr);
        ctx.fillStyle = mk.isHostileHint ? '#fdba74' : '#7dd3fc';
        ctx.textAlign = 'left';
        ctx.fillText(mk.label, bx + 3 * dpr, (curExp ? 10.5 : 9) * dpr);
        ctx.restore();
      }

      // If selected track is RF-silent (Fiber-Optic FPV / Bird / Silent Decoy), stamp quiet-spectrum notice!
      if (curSel && curSel.rfStatus === 'silent') {
        const txt = `T${curSel.trackId}: RF-SILENT (-102 dBm) // WIRE OR BIO`;
        ctx.font = `800 ${Math.round((curExp ? 9.5 : 7.2) * dpr)}px ui-monospace, monospace`;
        const tw = ctx.measureText(txt).width;
        const bx = (W - tw) * 0.5 - 5 * dpr;
        const by = H - (curExp ? 20 : 15) * dpr;
        ctx.fillStyle = 'rgba(6, 10, 18, 0.86)';
        ctx.fillRect(bx, by, tw + 10 * dpr, (curExp ? 14 : 11) * dpr);
        ctx.strokeStyle = 'rgba(245, 158, 11, 0.65)';
        ctx.lineWidth = 0.8 * dpr;
        ctx.strokeRect(bx, by, tw + 10 * dpr, (curExp ? 14 : 11) * dpr);
        ctx.fillStyle = '#fcd34d';
        ctx.textAlign = 'center';
        ctx.fillText(txt, W * 0.5, by + (curExp ? 10 : 8) * dpr);
      }

      rafId = window.requestAnimationFrame(render);
    };

    rafId = window.requestAnimationFrame(render);
    return () => {
      window.cancelAnimationFrame(rafId);
      ro?.disconnect();
    };
  }, [isExpanded]);

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const u = (e.clientX - rect.left) / Math.max(1, rect.width);
    const clicked = EW_BANDS.reduce((best, b) =>
      Math.abs(u - b.xCenter) < Math.abs(u - best.xCenter) ? b : best
    );
    onSelectBand(clicked.id);
  };

  return (
    <canvas
      ref={canvasRef}
      onClick={handleCanvasClick}
      aria-label="Live SDR RF spectrum waterfall spectrogram"
      title="Click any frequency band to snap precision EW jamming notch"
      style={{
        position: 'absolute',
        inset: 0,
        width: '100%',
        height: '100%',
        display: 'block',
        cursor: 'crosshair',
      }}
    />
  );
}

export function SdrWaterfallPanel({
  view,
  selectedTrack,
  activeJammer,
  onEngageJammer,
}: SdrWaterfallPanelProps): React.JSX.Element {
  const [jamMode, setJamMode] = useState<EwJamMode>('spot');
  const [targetBand, setTargetBand] = useState<EwBandId>('5800m');
  const [isExpanded, setIsExpanded] = useState<boolean>(false);

  // Auto-snap spot notch when selecting a newly emitting track (operator can still override manually!)
  const prevTrackIdRef = useRef<number | null>(null);
  useEffect(() => {
    if (!selectedTrack || selectedTrack.trackId === prevTrackIdRef.current) return;
    prevTrackIdRef.current = selectedTrack.trackId;
    const band = getTrackPrimaryBand(selectedTrack);
    if (band) setTargetBand(band);
  }, [selectedTrack]);

  useEffect(() => {
    if (!isExpanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsExpanded(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isExpanded]);

  const tracks = view?.tracks ?? [];
  const emittingCount = tracks.filter((t) => t.state !== 'dropped' && t.rfStatus !== 'silent').length;
  // Detect nearby 2.4 GHz commercial telemetry link for real-world EW collateral-ROE warning!
  const hasNearbyCivilian24G = tracks.some(
    (t) =>
      t.state !== 'dropped' &&
      t.rangeM <= 2200 &&
      (t.rfSignature === 'telemetry_link' || t.assessedClass === 'commercial_quad')
  );
  const roeCollateralRisk = hasNearbyCivilian24G && (jamMode === 'barrage' || targetBand === '2400m');
  const canFireJam = Boolean(
    selectedTrack &&
      selectedTrack.state !== 'dropped' &&
      selectedTrack.rangeM <= 1500 &&
      !selectedTrack.terminal_lock &&
      onEngageJammer
  );

  return (
    <div className="mil-panel">
      {/* Header */}
      <div className="mil-header">
        <div className="mil-header-left">
          <span
            className={`mil-led ${
              activeJammer ? 'mil-led-red' : emittingCount > 0 ? 'mil-led-green' : 'mil-led'
            }`}
          />
          <span className="mil-kicker">// SDR ESM WATERFALL</span>
          <span className="mil-title">RF SPECTRUM &amp; EW</span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
          <button
            type="button"
            id="btn-sdr-expand"
            onClick={() => setIsExpanded(true)}
            title="Expand HD SDR Spectrum Analyzer"
            className="mil-rocker-btn"
            style={{ padding: '2px 6px', fontSize: '11px', borderRadius: '4px' }}
          >
            ⤢
          </button>
        </div>
      </div>

      {/* Mode Toggle (SPOT vs BARRAGE) + Clickable Band Notch Strip */}
      <div className="flir-control-strip" style={{ marginBottom: '5px' }}>
        <div className="flir-mode-group" role="group" aria-label="EW jamming mode">
          <button
            type="button"
            onClick={() => setJamMode('spot')}
            className={`flir-chip-btn ${jamMode === 'spot' ? 'is-zoom-active' : ''}`}
            title="Precision Surgical Spot Jam (Zero collateral interference on adjacent bands)"
          >
            SPOT
          </button>
          <button
            type="button"
            onClick={() => setJamMode('barrage')}
            className={`flir-chip-btn ${jamMode === 'barrage' ? 'is-active' : ''}`}
            title="Wideband Full-Spectrum Barrage Jam (Covers all bands, risks 2.4GHz civilian collateral)"
          >
            BARRAGE
          </button>
        </div>

        <div className="flir-zoom-group" role="group" aria-label="Target RF band">
          {EW_BANDS.map((b) => (
            <button
              key={b.id}
              type="button"
              onClick={() => {
                setJamMode('spot');
                setTargetBand(b.id);
              }}
              title={`${b.freqLabel} (${b.roleLabel})`}
              className={`flir-chip-btn ${
                jamMode === 'barrage' || targetBand === b.id ? 'sdr-band-active' : ''
              }`}
            >
              {b.label}
            </button>
          ))}
        </div>
      </div>

      {/* Live 60fps FFT + Scrolling Waterfall Canvas */}
      <div className="flir-viewport flir-bezel" style={{ height: '112px' }}>
        <SdrWaterfallCanvas
          view={view}
          selectedTrack={selectedTrack}
          jamMode={jamMode}
          targetBand={targetBand}
          activeJammer={activeJammer}
          onSelectBand={(b) => {
            setJamMode('spot');
            setTargetBand(b);
          }}
        />
      </div>

      {/* Practical EW Footer: Collateral ROE Advisory + Quick Surgical Jam Trigger */}
      <div className="sdr-footer-row">
        <span className={roeCollateralRisk ? 'sdr-roe-warn' : 'sdr-status-text'}>
          {activeJammer
            ? jamMode === 'barrage'
              ? 'TX BARRAGE // 915M–5.8G FULL BAND'
              : `TX SPOT NOTCH // ${EW_BANDS.find((b) => b.id === targetBand)?.freqLabel}`
            : roeCollateralRisk
            ? '⚠ ROE: 2.4G CIV LINK IN JAM BEAM'
            : `EMITTERS: ${emittingCount} · NOTCH: ${
                jamMode === 'barrage' ? 'ALL' : EW_BANDS.find((b) => b.id === targetBand)?.freqLabel
              }`}
        </span>
        {canFireJam && selectedTrack && (
          <button
            type="button"
            onClick={() => onEngageJammer?.(selectedTrack.trackId)}
            className="sdr-quick-jam-btn"
            title="Transmit directional EW jamming on selected track [J]"
          >
            TX JAM [J]
          </button>
        )}
      </div>

      {/* Expanded HD SDR Spectrum Analyzer Modal */}
      {isExpanded && (
        <div
          className="flir-pip-overlay"
          onClick={(e) => {
            if (e.target === e.currentTarget) setIsExpanded(false);
          }}
        >
          <div className="flir-pip-dialog">
            <div className="flir-pip-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span className={`mil-led ${activeJammer ? 'mil-led-red' : 'mil-led-green'}`} />
                <span style={{ color: '#f7f3eb', fontWeight: 800, fontSize: '11.5px', letterSpacing: '0.07em' }}>
                  VAJRA // WIDEBAND SDR ESM ANALYZER (900 MHz – 6.0 GHz)
                </span>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <div className="flir-mode-group">
                  <button
                    type="button"
                    onClick={() => setJamMode('spot')}
                    className={`flir-chip-btn ${jamMode === 'spot' ? 'is-zoom-active' : ''}`}
                    style={{ padding: '4px 8px', fontSize: '9px' }}
                  >
                    SPOT NOTCH
                  </button>
                  <button
                    type="button"
                    onClick={() => setJamMode('barrage')}
                    className={`flir-chip-btn ${jamMode === 'barrage' ? 'is-active' : ''}`}
                    style={{ padding: '4px 8px', fontSize: '9px' }}
                  >
                    BARRAGE
                  </button>
                </div>
                <div className="flir-zoom-group">
                  {EW_BANDS.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => {
                        setJamMode('spot');
                        setTargetBand(b.id);
                      }}
                      className={`flir-chip-btn ${
                        jamMode === 'barrage' || targetBand === b.id ? 'sdr-band-active' : ''
                      }`}
                      style={{ padding: '4px 7px', fontSize: '9px' }}
                    >
                      {b.label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => setIsExpanded(false)}
                  className="flir-pip-close"
                  style={{ width: '28px', height: '28px', fontSize: '14px' }}
                  title="Close SDR Analyzer (Esc)"
                >
                  ✕
                </button>
              </div>
            </div>

            <div className="flir-viewport flir-bezel" style={{ height: '380px', borderRadius: 0, border: 'none' }}>
              <SdrWaterfallCanvas
                view={view}
                selectedTrack={selectedTrack}
                jamMode={jamMode}
                targetBand={targetBand}
                activeJammer={activeJammer}
                isExpanded
                onSelectBand={(b) => {
                  setJamMode('spot');
                  setTargetBand(b);
                }}
              />
            </div>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '8px 14px',
                background: '#0d1217',
                borderTop: '1px solid rgba(255,255,255,0.08)',
                borderRadius: '0 0 11px 11px',
                fontFamily: 'ui-monospace, monospace',
                fontSize: '10px',
                color: '#94a3b8',
              }}
            >
              <span>915 MHz: ELRS/Crossfire FHSS · 1.3 GHz: L-Band ISR · 2.4 GHz: Civilian OFDM · 5.8 GHz: FPV Analog VTX</span>
              <span style={{ color: roeCollateralRisk ? '#fbbf24' : '#34d399', fontWeight: 700 }}>
                {roeCollateralRisk ? '⚠ 2.4 GHz COLLATERAL RISK' : 'DECONFLICTED'}
              </span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
