import React, { useEffect, useRef } from 'react';

export interface MicroDopplerStripProps {
  airframe: string;
  active: boolean;
  quality: number;
  isExpanded?: boolean;
}

interface SignatureProfile {
  peakHz: number;
  label: string;
  mode: 'fpv' | 'quad' | 'piston' | 'avian' | 'decoy' | 'noise';
}

function getSignatureProfile(airframe: string, active: boolean): SignatureProfile {
  if (!active) {
    return { peakHz: 0, label: 'NOISE FLOOR', mode: 'noise' };
  }
  switch (airframe) {
    case 'fpv_kamikaze':
    case 'fpv_fiber':
      return { peakHz: 278, label: 'HI-RPM 4-BLADE', mode: 'fpv' };
    case 'commercial_quad':
    case 'multirotor':
      return { peakHz: 132, label: 'MID-RPM ROTOR', mode: 'quad' };
    case 'fixed_wing_recon':
    case 'fixed_wing':
      return { peakHz: 84, label: 'PISTON / PROP', mode: 'piston' };
    case 'bird':
      return { peakHz: 4.4, label: 'BIO WINGBEAT', mode: 'avian' };
    case 'decoy_drone':
      return { peakHz: 108, label: 'SINGLE-DUCT', mode: 'decoy' };
    default:
      return { peakHz: 0, label: 'UNCOHERENT', mode: 'noise' };
  }
}

/**
 * Real-time micro-Doppler / optical-blade-modulation CRT oscilloscope strip.
 * Gives trainees authentic sensor-fusion ID cues (high-RPM FPV chop vs slow avian wingbeat
 * vs steady civilian quad hum vs 2-stroke fixed-wing pulse) without leaking ground-truth text.
 */
export function MicroDopplerStrip({
  airframe,
  active,
  quality,
  isExpanded = false,
}: MicroDopplerStripProps): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const propsRef = useRef({ airframe, active, quality, isExpanded });
  propsRef.current = { airframe, active, quality, isExpanded };

  const profile = getSignatureProfile(airframe, active);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(120, Math.floor(rect.width * dpr));
      const h = Math.max(24, Math.floor(rect.height * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
    };
    resize();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    ro?.observe(canvas);

    const render = (now: number) => {
      const { airframe: af, active: isAct, quality: qual } = propsRef.current;
      const prof = getSignatureProfile(af, isAct);
      const W = canvas.width;
      const H = canvas.height;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const midY = H * 0.52;
      const t = now * 0.001;

      // Dark phosphor oscilloscope background
      ctx.fillStyle = '#070b0e';
      ctx.fillRect(0, 0, W, H);

      // Subtle CRT graticule grid
      ctx.strokeStyle = 'rgba(94, 234, 212, 0.1)';
      ctx.lineWidth = Math.max(0.7, 0.75 * dpr);
      ctx.beginPath();
      ctx.moveTo(0, midY);
      ctx.lineTo(W, midY);
      for (let gx = W / 8; gx < W; gx += W / 8) {
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, H);
      }
      ctx.stroke();

      // Synthesize physically grounded micro-Doppler modulation waveform
      const snr = isAct ? Math.max(0.32, Math.min(1, 0.35 + qual * 0.65)) : 0.1;
      const amp = H * 0.36 * snr;
      const samples = Math.min(220, Math.max(96, Math.floor(W / 2)));

      ctx.beginPath();
      for (let i = 0; i <= samples; i++) {
        const u = i / samples;
        const x = u * W;
        const phase = u * 16 - t * 6.5;

        // Deterministic fast noise floor
        const n =
          (Math.sin(i * 19.3 + t * 47.1) * 0.5 + Math.cos(i * 37.7 - t * 61.3) * 0.5) *
          (isAct ? 0.14 : 0.22);

        let sig = 0;
        if (prof.mode === 'fpv') {
          // High-RPM 4-motor aggressive blade-pass harmonics + jitter
          sig =
            Math.sin(phase * 14.5) * 0.52 +
            Math.sin(phase * 29.2 + 0.9) * 0.34 +
            Math.cos(phase * 43.1) * 0.22;
        } else if (prof.mode === 'quad') {
          // Clean smooth mid-RPM stabilized hover harmonics
          sig = Math.sin(phase * 6.8) * 0.62 + Math.sin(phase * 13.6 + 0.4) * 0.24;
        } else if (prof.mode === 'piston') {
          // Rhythmic 2-stroke IC cylinder firing impulse + propeller carrier
          const pulse = Math.pow(Math.max(0, Math.sin(phase * 3.1)), 4);
          sig = (pulse * 1.4 - 0.35) * 0.72 + Math.sin(phase * 9.3) * 0.24;
        } else if (prof.mode === 'avian') {
          // Unmistakable slow organic 4.5Hz wingbeat bursts separated by glide troughs
          const flapEnv = Math.pow(Math.max(0, Math.sin(phase * 0.95)), 2.4);
          sig = flapEnv * Math.sin(phase * 2.4) * 1.05;
        } else if (prof.mode === 'decoy') {
          // Flat high-frequency turbine/duct buzz
          sig = Math.sin(phase * 10.5) * 0.48 + Math.sin(phase * 21.0) * 0.18;
        }

        const y = midY - (sig + n) * amp;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }

      const traceColor =
        prof.mode === 'fpv'
          ? '#f97316'
          : prof.mode === 'avian'
          ? '#38bdf8'
          : prof.mode === 'piston'
          ? '#f59e0b'
          : '#34d399';
      ctx.strokeStyle = isAct ? traceColor : 'rgba(148, 163, 184, 0.45)';
      ctx.lineWidth = Math.max(1.1, 1.35 * dpr);
      ctx.shadowColor = isAct ? traceColor : 'transparent';
      ctx.shadowBlur = isAct ? 4 * dpr : 0;
      ctx.stroke();
      ctx.shadowBlur = 0;

      rafId = window.requestAnimationFrame(render);
    };

    rafId = window.requestAnimationFrame(render);
    return () => {
      window.cancelAnimationFrame(rafId);
      ro?.disconnect();
    };
  }, []);

  return (
    <div
      className="flir-microdoppler-strip"
      style={{
        height: isExpanded ? '34px' : '28px',
      }}
      title="Micro-Doppler blade/wingbeat modulation signature (sensor-fusion ID aid)"
    >
      <canvas
        ref={canvasRef}
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', display: 'block' }}
      />
      <div className="flir-microdoppler-hud">
        <span>μ-DOPPLER</span>
        <strong>
          {active && profile.peakHz > 0
            ? `${profile.peakHz.toFixed(profile.peakHz < 10 ? 1 : 0)} Hz · ${profile.label}`
            : 'STBY // NOISE FLOOR'}
        </strong>
      </div>
    </div>
  );
}
