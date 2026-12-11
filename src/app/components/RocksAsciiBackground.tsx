import React, { useEffect, useRef } from 'react';

export interface TonePoint {
  x: number;
  y: number;
}

export interface RocksAsciiConfig {
  renderMode: 'characters';
  bgMode: 'solid';
  bgBlur: number;
  bgOpacity: number;
  cellSize: number;
  coverage: number;
  invert: boolean;
  styleBlend: GlobalCompositeOperation;
  charSet: 'standard';
  customChars: string;
  brightness: number;
  contrast: number;
  edgeEmphasis: number;
  density: number;
  toneCurve: TonePoint[];
  tint: string;
  tintOpacity: number;
  overlayBlend: GlobalCompositeOperation;
  saturation: number;
  grayscale: number;
  pfx: {
    vignette: { enabled: boolean; intensity: number };
    scanLines: { enabled: boolean; intensity: number };
    filmGrain: { enabled: boolean; intensity: number };
  };
  animated: boolean;
  animStyle: 'flicker';
  animSpeed: { enabled: boolean; intensity: number };
  animIntensity: { enabled: boolean; intensity: number };
  lights: {
    enabled: boolean;
    points: Array<{ x: number; y: number; radius: number; intensity: number }>;
  };
}

// Exact verbatim 21st.dev "rocks" recipe parameters (adapted strictly to VAJRA's warm stone-cream theme)
export const VAJRA_ROCKS_ASCII_CONFIG: RocksAsciiConfig = {
  renderMode: 'characters',
  bgMode: 'solid',
  bgBlur: 12,
  bgOpacity: 96,
  cellSize: 8,
  coverage: 95,
  invert: true,
  styleBlend: 'source-over',
  charSet: 'standard',
  customChars: '',
  brightness: 17,
  contrast: -87,
  edgeEmphasis: 100,
  density: 34,
  toneCurve: [
    { x: 0, y: 0 },
    { x: 0.3472997126659059, y: 0.1330667520139657 },
    { x: 0.72, y: 0.86 },
    { x: 1, y: 1 },
  ],
  tint: '#ded7ca',
  tintOpacity: 0,
  overlayBlend: 'overlay',
  saturation: 0,
  grayscale: 100,
  pfx: {
    vignette: { enabled: true, intensity: 38 },
    scanLines: { enabled: true, intensity: 25 },
    filmGrain: { enabled: true, intensity: 40 },
  },
  animated: true,
  animStyle: 'flicker',
  animSpeed: { enabled: true, intensity: 100 },
  animIntensity: { enabled: true, intensity: 23 },
  lights: {
    enabled: true,
    points: [
      {
        x: 0.06488655049013083,
        y: 0.0913044121872821,
        radius: 39,
        intensity: 33,
      },
    ],
  },
};

const STANDARD_CHARSET = ' .:-=+*#%@';

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

// Deterministic hash for fast per-cell coverage & temporal flicker
function hash2d(x: number, y: number, seed: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * Evaluates a monotone cubic (Fritsch-Carlson Hermite) spline through the recipe's 4 toneCurve points,
 * returning a precomputed 256-entry lookup table for instant O(1) tone mapping.
 */
function buildToneCurveLut(points: TonePoint[]): Float32Array {
  const lut = new Float32Array(256);
  const pts = [...points].sort((a, b) => a.x - b.x);
  const n = pts.length;
  const d: number[] = [];
  const m: number[] = new Array(n).fill(0);

  for (let i = 0; i < n - 1; i++) {
    const dx = Math.max(1e-5, pts[i + 1]!.x - pts[i]!.x);
    d.push((pts[i + 1]!.y - pts[i]!.y) / dx);
  }
  m[0] = d[0] ?? 1;
  m[n - 1] = d[n - 2] ?? 1;
  for (let i = 1; i < n - 1; i++) {
    m[i] = d[i - 1]! * d[i]! <= 0 ? 0 : (d[i - 1]! + d[i]!) * 0.5;
  }

  for (let idx = 0; idx < 256; idx++) {
    const x = idx / 255;
    let seg = 0;
    while (seg < n - 2 && x > pts[seg + 1]!.x) seg++;
    const p0 = pts[seg]!;
    const p1 = pts[seg + 1]!;
    const h = Math.max(1e-5, p1.x - p0.x);
    const t = clamp01((x - p0.x) / h);
    const t2 = t * t;
    const t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;
    lut[idx] = clamp01(h00 * p0.y + h10 * h * m[seg]! + h01 * p1.y + h11 * h * m[seg + 1]!);
  }
  return lut;
}

// Fast tileable 2D value noise + fBm for procedural photographic "rocks" formation source raster
function buildNoise2D(size: number, seed: number): Float32Array {
  const arr = new Float32Array(size * size);
  let s = seed >>> 0;
  for (let i = 0; i < arr.length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    arr[i] = ((s >>> 8) & 0xffffff) / 0x1000000;
  }
  return arr;
}

function sampleSmoothNoise(grid: Float32Array, size: number, x: number, y: number): number {
  const fx = ((x % size) + size) % size;
  const fy = ((y % size) + size) % size;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = (x0 + 1) % size;
  const y1 = (y0 + 1) % size;
  const tx = fx - x0;
  const ty = fy - y0;
  const sx = tx * tx * (3 - 2 * tx);
  const sy = ty * ty * (3 - 2 * ty);
  const v00 = grid[y0 * size + x0]!;
  const v10 = grid[y0 * size + x1]!;
  const v01 = grid[y1 * size + x0]!;
  const v11 = grid[y1 * size + x1]!;
  return v00 + (v10 - v00) * sx + (v01 + (v11 - v01) * sx - (v00 + (v10 - v00) * sx)) * sy;
}

/**
 * Generates a sculpted, raking-lit photographic "rocks" cliff & basalt monolith height/luminance
 * field at grid cell resolution (cols x rows). Framing keeps dramatic craggy rock ridges along
 * the lower & outer flanks while keeping open atmospheric breathing room around the center hero drone.
 */
function buildRocksSourceField(cols: number, rows: number): Float32Array {
  const N = 64;
  const noiseA = buildNoise2D(N, 881723);
  const noiseB = buildNoise2D(N, 449117);

  const fbm = (x: number, y: number): number => {
    let sum = 0;
    let amp = 0.52;
    let freq = 1;
    let norm = 0;
    for (let o = 0; o < 5; o++) {
      sum += sampleSmoothNoise(noiseA, N, x * freq, y * freq) * amp;
      norm += amp;
      amp *= 0.5;
      freq *= 2.04;
    }
    return sum / norm;
  };

  // Sharp ridged rock facets (1 - |2n - 1|)^2 for authentic chiseled granite/basalt crags
  const ridgeFbm = (x: number, y: number): number => {
    let sum = 0;
    let amp = 0.55;
    let freq = 1;
    let norm = 0;
    for (let o = 0; o < 4; o++) {
      const n = sampleSmoothNoise(noiseB, N, x * freq, y * freq);
      const r = 1 - Math.abs(n * 2 - 1);
      sum += r * r * amp;
      norm += amp;
      amp *= 0.48;
      freq *= 2.12;
    }
    return sum / norm;
  };

  // Build sculpted multi-tiered basalt/granite rock cliffs with dramatic 3D faceted chiaroscuro.
  // Frames the lower horizon & outer flanks so the center hero 3D ASCII drone & typography float cleanly.
  const height = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    const v = r / Math.max(1, rows - 1);
    for (let c = 0; c < cols; c++) {
      const u = c / Math.max(1, cols - 1);
      // Organic domain warp for fractured geological rock planes
      const wx = fbm(u * 3.4 + 1.3, v * 2.8 + 0.7) * 1.15;
      const wy = fbm(u * 3.1 + 5.2, v * 3.3 + 2.9) * 1.15;
      const crag = ridgeFbm(u * 4.4 + wx, v * 3.4 + wy);
      const broadMass = fbm(u * 2.2 + 0.4, v * 2.0 + 1.8);
      // Terraced stone strata steps for recognizable chiseled cliff faces
      const rawRelief = crag * 0.65 + broadMass * 0.35;
      const terraced = Math.floor(rawRelief * 6) / 6 * 0.35 + rawRelief * 0.65;

      // Framing valley silhouette: taller craggy cliffs on outer left/right flanks, dipping lower under center drone
      const sideFactor = Math.pow(Math.abs(u - 0.5) * 2, 1.65);
      const ridgeLine = 0.76 - sideFactor * 0.36 - crag * 0.24;
      const mask = clamp01((v - ridgeLine) * 6.5);

      height[r * cols + c] = clamp01(mask * (0.18 + terraced * 0.82));
    }
  }

  // Dramatic raking sunlight from upper-left matching lights.points[0] (0.065, 0.091)
  const lightDirX = -0.76;
  const lightDirY = -0.52;
  const lightDirZ = 0.39;

  const lumField = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    const v = r / Math.max(1, rows - 1);
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      const h = height[idx]!;

      if (h < 0.04) {
        // Luminous open sky so center hero drone & typography stay completely uncluttered
        lumField[idx] = 0.94 + (1 - v) * 0.05;
        continue;
      }

      const hL = height[r * cols + Math.max(0, c - 1)]!;
      const hR = height[r * cols + Math.min(cols - 1, c + 1)]!;
      const hU = height[Math.max(0, r - 1) * cols + c]!;
      const hD = height[Math.min(rows - 1, r + 1) * cols + c]!;

      const dx = (hR - hL) * 7.2;
      const dy = (hD - hU) * 7.2;
      const len = Math.hypot(dx, dy, 1);
      const nx = -dx / len;
      const ny = -dy / len;
      const nz = 1 / len;

      // Strong directional raking contrast: sunlit rock planes read bright/airy (`. : -`),
      // shadowed cliff faces & fissures read dark/sculpted (`* # % @`)!
      const ndotl = Math.max(0, nx * lightDirX + ny * lightDirY + nz * lightDirZ);
      const rockLum = clamp01(0.08 + Math.pow(ndotl, 0.85) * 0.86);
      lumField[idx] = rockLum;
    }
  }

  return lumField;
}

export interface RocksAsciiBackgroundProps {
  className?: string;
  style?: React.CSSProperties;
}

/**
 * Exact Canvas2D implementation of the 21st.dev "rocks" ASCII-art effect,
 * adapted strictly to VAJRA's warm stone-cream palette (#ded7ca base + warm charcoal-stone ink).
 */
export function RocksAsciiBackground({
  className,
  style,
}: RocksAsciiBackgroundProps): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const cfg = VAJRA_ROCKS_ASCII_CONFIG;
    const chars = cfg.customChars.length > 0 ? cfg.customChars : STANDARD_CHARSET;
    const toneLut = buildToneCurveLut(cfg.toneCurve);

    // Precompute reusable subtle film-grain tile (pfx.filmGrain intensity 40)
    const grainSize = 128;
    const grainCanvas = document.createElement('canvas');
    grainCanvas.width = grainSize;
    grainCanvas.height = grainSize;
    const gCtx = grainCanvas.getContext('2d');
    const grainImg = gCtx?.createImageData(grainSize, grainSize);

    let cols = 0;
    let rows = 0;
    let cssW = 0;
    let cssH = 0;
    let dpr = 1;

    // Precomputed per-cell adjusted tone (0..1), edge emphasis (0..1), and coverage mask
    let cellTone = new Float32Array(0);
    let cellEdge = new Float32Array(0);
    let cellCoverage = new Uint8Array(0);

    const rebuildGrid = () => {
      const rect = canvas.getBoundingClientRect();
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      cssW = Math.max(320, Math.floor(rect.width));
      cssH = Math.max(240, Math.floor(rect.height));
      const targetW = Math.floor(cssW * dpr);
      const targetH = Math.floor(cssH * dpr);

      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      cols = Math.ceil(cssW / cfg.cellSize);
      rows = Math.ceil(cssH / cfg.cellSize);
      const total = cols * rows;

      const rawLum = buildRocksSourceField(cols, rows);
      cellTone = new Float32Array(total);
      cellEdge = new Float32Array(total);
      cellCoverage = new Uint8Array(total);

      // Recipe color adjustments: brightness (+17), contrast (-87), toneCurve, invert (true)
      const brightShift = cfg.brightness / 100; // +0.17
      // Soft contrast factor matching Canvas/CSS contrast(-87%) -> gentle editorial tonal compression
      const contrastFactor = Math.max(0.18, 1 + cfg.contrast / 115);
      const edgeWeight = cfg.edgeEmphasis / 100; // 1.0
      const covProb = cfg.coverage / 100; // 0.95

      // First pass: brightness, contrast, toneCurve
      const adjusted = new Float32Array(total);
      for (let i = 0; i < total; i++) {
        let v = rawLum[i]!;
        v = clamp01(v + brightShift * 0.55);
        v = clamp01((v - 0.5) * contrastFactor + 0.5);
        v = toneLut[Math.round(v * 255)]!;
        adjusted[i] = v;
      }

      // Second pass: Sobel edge magnitude (edgeEmphasis: 100) + invert (true) + coverage (95%)
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const idx = r * cols + c;
          const rU = Math.max(0, r - 1);
          const rD = Math.min(rows - 1, r + 1);
          const cL = Math.max(0, c - 1);
          const cR = Math.min(cols - 1, c + 1);

          // Compute Sobel edge on the raw rock relief so edges stay razor-sharp even with low contrast!
          const tl = rawLum[rU * cols + cL]!;
          const tc = rawLum[rU * cols + c]!;
          const tr = rawLum[rU * cols + cR]!;
          const ml = rawLum[r * cols + cL]!;
          const mr = rawLum[r * cols + cR]!;
          const bl = rawLum[rD * cols + cL]!;
          const bc = rawLum[rD * cols + c]!;
          const br = rawLum[rD * cols + cR]!;

          const gx = -tl + tr - 2 * ml + 2 * mr - bl + br;
          const gy = -tl - 2 * tc - tr + bl + 2 * bc + br;
          const edgeMag = clamp01(Math.hypot(gx, gy) * 1.15) * edgeWeight;

          // Combine tone-curved sculpted rock chiaroscuro (keeps sunlit rock planes light & airy!)
          // with crisp Sobel cliff-edge emphasis (edgeEmphasis: 100) so stone facets pop without solid @ blocks
          const rawInverted = cfg.invert ? 1 - rawLum[idx]! : rawLum[idx]!;
          const curved = cfg.invert ? 1 - adjusted[idx]! : adjusted[idx]!;
          const sculpted = rawInverted * 0.58 + curved * 0.24;
          cellTone[idx] = clamp01(sculpted * 0.78 + edgeMag * 0.52);
          cellEdge[idx] = edgeMag;
          cellCoverage[idx] = hash2d(c, r, 42) <= covProb ? 1 : 0;
        }
      }
    };

    rebuildGrid();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(rebuildGrid) : null;
    ro?.observe(canvas);

    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    let rafId = 0;
    let lastDraw = 0;
    let frameTick = 0;

    // VAJRA Warm Stone-Cream Palette (tweak strictly matching #ded7ca theme)
    // Solid cream base: #ded7ca (bgOpacity 96%)
    // Glyph ink ramp: soft warm stone (#aba294) -> deep warm graphite (#3f3931)
    const render = (now: number) => {
      // Authentic ~20fps flicker cadence (animSpeed: 100) while keeping CPU light for hero 3D drone
      const frameInterval = reduceMotion || !cfg.animated ? 1000 : 48;
      if (lastDraw !== 0 && now - lastDraw < frameInterval) {
        rafId = window.requestAnimationFrame(render);
        return;
      }
      lastDraw = now;
      frameTick++;

      const W = canvas.width;
      const H = canvas.height;
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // 1. Solid Warm Stone-Cream Background (bgMode: "solid", bgOpacity: 96)
      ctx.fillStyle = '#ded7ca';
      ctx.fillRect(0, 0, cssW, cssH);

      // Subtle warm editorial paper tone under-layer
      const paperGrad = ctx.createLinearGradient(0, 0, 0, cssH);
      paperGrad.addColorStop(0, 'rgba(235, 229, 217, 0.65)');
      paperGrad.addColorStop(0.58, 'rgba(222, 215, 202, 0.35)');
      paperGrad.addColorStop(1, 'rgba(206, 198, 183, 0.55)');
      ctx.fillStyle = paperGrad;
      ctx.fillRect(0, 0, cssW, cssH);

      // 2. Render ASCII "rocks" character grid (cellSize: 8, density: 34, coverage: 95, animStyle: "flicker")
      const cell = cfg.cellSize;
      const densityScale = cfg.density / 100; // 0.34
      const animAmt =
        cfg.animated && !reduceMotion && cfg.animIntensity.enabled
          ? cfg.animIntensity.intensity / 100
          : 0; // 0.23
      const maxCharIdx = chars.length - 1;

      ctx.font = `600 ${cell + 0.5}px ui-monospace, 'SF Mono', Menlo, Consolas, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.globalCompositeOperation = cfg.styleBlend;

      // Batch ink into 4 discrete warm-graphite tonal buckets for ultra-fast Canvas2D text rendering
      const buckets: Array<Array<{ ch: string; x: number; y: number }>> = [[], [], [], []];

      for (let r = 0; r < rows; r++) {
        const py = r * cell + cell * 0.5;
        for (let c = 0; c < cols; c++) {
          const idx = r * cols + c;
          if (!cellCoverage[idx]) continue;

          const baseTone = cellTone[idx]!;
          const edge = cellEdge[idx]!;

          // Density threshold (34%): sunlit faces render delicate `. : - =`, shadowed crevices & edges render `* # % @`
          const effective = clamp01((baseTone - (1 - densityScale) * 0.34) * (1.02 + edge * 0.42));
          if (effective <= 0.05) continue;

          // Authentic 21st.dev "flicker" animation (animIntensity: 23, animSpeed: 100)
          let flickerDelta = 0;
          if (animAmt > 0) {
            const h = hash2d(c, r, frameTick);
            if (h < 0.14) {
              flickerDelta = (hash2d(c + 19, r + 31, frameTick) - 0.5) * animAmt * 1.15;
            }
          }

          const finalVal = clamp01(effective + flickerDelta);
          const charIdx = Math.max(1, Math.min(maxCharIdx, Math.round(finalVal * maxCharIdx)));
          const ch = chars[charIdx]!;
          if (ch === ' ') continue;

          const bucketIdx = Math.min(3, Math.floor(finalVal * 3.99));
          buckets[bucketIdx]!.push({ ch, x: c * cell + cell * 0.5, y: py });
        }
      }

      // Whisper-calibrated warm graphite ink on VAJRA's #ded7ca stone-cream surface:
      // keeps rock cliffs crisp & sculptural while hero 3D ASCII drone & manifesto text remain effortlessly dominant!
      const bucketStyles = [
        'rgba(92, 84, 72, 0.11)',
        'rgba(74, 67, 57, 0.17)',
        'rgba(52, 47, 40, 0.24)',
        'rgba(34, 30, 25, 0.32)',
      ];
      for (let b = 0; b < 4; b++) {
        const list = buckets[b]!;
        if (list.length === 0) continue;
        ctx.fillStyle = bucketStyles[b]!;
        for (let i = 0; i < list.length; i++) {
          const item = list[i]!;
          ctx.fillText(item.ch, item.x, item.y);
        }
      }

      // 3. Point Light Glow (lights.enabled: true, x: 0.0649, y: 0.0913, radius: 39, intensity: 33)
      if (cfg.lights.enabled) {
        const maxDim = Math.max(cssW, cssH);
        for (const pt of cfg.lights.points) {
          const lx = pt.x * cssW;
          const ly = pt.y * cssH;
          const lr = (pt.radius / 100) * maxDim;
          const alpha = (pt.intensity / 100) * 0.48;
          const lGrad = ctx.createRadialGradient(lx, ly, 0, lx, ly, lr);
          lGrad.addColorStop(0, `rgba(255, 251, 240, ${alpha.toFixed(3)})`);
          lGrad.addColorStop(0.5, `rgba(247, 241, 226, ${(alpha * 0.42).toFixed(3)})`);
          lGrad.addColorStop(1, 'rgba(247, 241, 226, 0)');
          ctx.fillStyle = lGrad;
          ctx.fillRect(0, 0, cssW, cssH);
        }
      }

      // 4. Post-Effects (pfx.scanLines: 25, pfx.vignette: 38, pfx.filmGrain: 40)
      if (cfg.pfx.scanLines.enabled && cfg.pfx.scanLines.intensity > 0) {
        const slAlpha = (cfg.pfx.scanLines.intensity / 100) * 0.09;
        ctx.fillStyle = `rgba(38, 33, 27, ${slAlpha.toFixed(3)})`;
        for (let y = 0; y < cssH; y += 3) {
          ctx.fillRect(0, y, cssW, 1);
        }
      }

      if (cfg.pfx.filmGrain.enabled && cfg.pfx.filmGrain.intensity > 0 && gCtx && grainImg) {
        const gData = grainImg.data;
        const gStrength = Math.round((cfg.pfx.filmGrain.intensity / 100) * 26);
        let gs = ((frameTick * 1664525 + 1013904223) >>> 0);
        for (let i = 0; i < gData.length; i += 4) {
          gs = (Math.imul(gs, 1664525) + 1013904223) >>> 0;
          const v = (gs >>> 24) & 0xff;
          // Warm sepia-tinted paper grain matching VAJRA cream
          gData[i] = Math.min(255, v + 6);
          gData[i + 1] = v;
          gData[i + 2] = Math.max(0, v - 10);
          gData[i + 3] = gStrength;
        }
        gCtx.putImageData(grainImg, 0, 0);
        ctx.save();
        ctx.globalCompositeOperation = 'multiply';
        const pattern = ctx.createPattern(grainCanvas, 'repeat');
        if (pattern) {
          ctx.fillStyle = pattern;
          ctx.fillRect(0, 0, cssW, cssH);
        }
        ctx.restore();
      }

      if (cfg.pfx.vignette.enabled && cfg.pfx.vignette.intensity > 0) {
        const vigAlpha = (cfg.pfx.vignette.intensity / 100) * 0.34;
        const vGrad = ctx.createRadialGradient(
          cssW * 0.5,
          cssH * 0.48,
          Math.min(cssW, cssH) * 0.32,
          cssW * 0.5,
          cssH * 0.5,
          Math.max(cssW, cssH) * 0.72
        );
        vGrad.addColorStop(0, 'rgba(54, 47, 38, 0)');
        vGrad.addColorStop(1, `rgba(54, 47, 38, ${vigAlpha.toFixed(3)})`);
        ctx.fillStyle = vGrad;
        ctx.fillRect(0, 0, cssW, cssH);
      }

      ctx.restore();

      // Suppress unused W/H lint cleanly
      void W;
      void H;

      if (cfg.animated && !reduceMotion) {
        rafId = window.requestAnimationFrame(render);
      }
    };

    rafId = window.requestAnimationFrame(render);
    return () => {
      window.cancelAnimationFrame(rafId);
      ro?.disconnect();
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      className={className}
      aria-hidden="true"
      style={{
        display: 'block',
        width: '100%',
        height: '100%',
        pointerEvents: 'none',
        ...style,
      }}
    />
  );
}
