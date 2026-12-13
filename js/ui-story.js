/**
 * Re：幻律杯 (MIRAGE RHYTHM CUP) — Vertical Fullscreen Immersive Lattice Story Constellation
 * Features:
 *  - Vertical progression: Chapter 1 (R1) → Chapter 2 (R2) → Chapter 3 (R3) → Chapter 4 (R4) → Chapter ?? (R5)
 *  - True 2D finger/mouse drag panning with smooth kinetic inertia (touch-action: none, zero pull-to-refresh fights)
 *  - Real-time sky crossfade + 2D-parallax equilateral triangular tessellation lattice + smoothly escalating Glitch Engine
 *  - Skewed Parallelogram Chapter Anchors + Luminous Hexagonal Archive & Puzzle Gate Nodes
 *  - Small circular floating Music toggle button (118 BPM sci-fi tension OST) + Skewed Trapezoid Bottom Chapter Dock
 *  - 100% Server-Side F12-proof Puzzle Verification & Sequential Gating
 */

const ROUND_THEMES = {
  1: {
    round: 1,
    chapterNo: '01',
    chapterLabel: 'CHAPTER 1',
    name: '风暴前夜',
    stability: 93,
    glitch: 0.07,
    bg: './assets/story/bg-r1.jpg',
    accent: '#7dd3fc',
    accent2: '#5eead4',
  },
  2: {
    round: 2,
    chapterNo: '02',
    chapterLabel: 'CHAPTER 2',
    name: '大熄灯',
    stability: 60,
    glitch: 0.42,
    bg: './assets/story/bg-r2.jpg',
    accent: '#93c5fd',
    accent2: '#c4b5fd',
  },
  3: {
    round: 3,
    chapterNo: '03',
    chapterLabel: 'CHAPTER 3',
    name: '新十九世纪',
    stability: 45,
    glitch: 0.58,
    bg: './assets/story/bg-r3.jpg',
    accent: '#fbbf24',
    accent2: '#f472b6',
  },
  4: {
    round: 4,
    chapterNo: '04',
    chapterLabel: 'CHAPTER 4',
    name: '第一次巅峰',
    stability: 17,
    glitch: 0.88,
    bg: './assets/story/bg-r4.jpg',
    accent: '#fb7185',
    accent2: '#c084fc',
  },
  5: {
    round: 5,
    chapterNo: '05',
    chapterLabel: 'CHAPTER 5',
    name: '平淡的秋冬...？',
    stability: 77,
    glitch: 0.24,
    bg: './assets/story/bg-r5.jpg',
    accent: '#a5b4fc',
    accent2: '#7dd3fc',
  },
};

// Sealed overload cap above Chapter 5 (reserved for Chapter 6+ climax)
const CAP_THEME = {
  chapterLabel: 'CHAPTER ??',
  name: '信息过载',
};
const MAX_PROGRESS = 5; // 0 = C1 … 4 = C5, 4 → 5 = long calm stretch then sudden overload cap

const ORDERED_THEMES = [ROUND_THEMES[1], ROUND_THEMES[2], ROUND_THEMES[3], ROUND_THEMES[4], ROUND_THEMES[5]];

export function getRoundTheme(round) {
  return ROUND_THEMES[Number(round)] || ROUND_THEMES[1];
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

// ---------------------------------------------------------------------------
// Continuous Dual-Layer Sky Crossfade + 2D-Parallax Triangular Lattice + Glitch Canvas
// ---------------------------------------------------------------------------
const stageEngine = {
  mounted: false,
  rafId: 0,
  canvas: null,
  ctx: null,
  layerEl: null,
  images: [],
  scrollProgress: 0,       // Continuous 0.0 (Ch.1) -> 4.0 (Ch.??)
  smoothProgress: 0,
  panX: 0,
  panY: 0,
  glitchOverride: null,
  reducedMotion: false,
  lastFrameMs: 0,
  burstUntil: 0,
  burstStrength: 0,
  onResize: null,
  shimmerSeeds: [],
  bolts: [],
  flashUntil: 0,
  flashStrength: 0,
};

// Active 2D camera controller cleanup hook so switching views never leaks listeners
let activeCameraCleanup = null;
let savedProgress = 0;

function preloadStageImages() {
  if (stageEngine.images.length) return;
  stageEngine.images = ORDERED_THEMES.map(t => {
    const img = new Image();
    img.decoding = 'async';
    img.src = t.bg;
    return img;
  });
  stageEngine.shimmerSeeds = [];
  for (let i = 0; i < 42; i++) {
    stageEngine.shimmerSeeds.push({
      col: (i * 7 + 3) % 30,
      row: (i * 5 + 1) % 22,
      up: i % 2 === 0,
      phase: i * 1.17,
      speed: 0.55 + (i % 7) * 0.16,
      bright: i % 5 === 0 ? 0.16 : 0.08,
    });
  }
}

function drawCoverImage(ctx, img, w, h, ox = 0, oy = 0, scale = 1.08) {
  if (!img || !img.complete || !img.naturalWidth) return;
  const iw = img.naturalWidth;
  const ih = img.naturalHeight;
  const s = Math.max(w / iw, h / ih) * scale;
  const dw = iw * s;
  const dh = ih * s;
  ctx.drawImage(img, (w - dw) * 0.5 + ox, (h - dh) * 0.5 + oy, dw, dh);
}

function drawTriangularLattice(ctx, w, h, panX, panY, nowSec, glitch) {
  const side = Math.max(44, Math.min(68, Math.round(Math.min(w, h) / 11)));
  const triH = side * 0.8660254;
  const shiftX = -(((panX * 0.28) % side + side) % side);
  const shiftY = -(((panY * 0.28) % (triH * 2) + triH * 2) % (triH * 2));
  const cols = Math.ceil(w / side) + 4;
  const rows = Math.ceil(h / triH) + 5;

  ctx.save();
  const lineAlpha = 0.13 + glitch * 0.08;
  ctx.strokeStyle = glitch > 0.65
    ? `rgba(218, 198, 255, ${lineAlpha.toFixed(3)})`
    : `rgba(190, 232, 255, ${lineAlpha.toFixed(3)})`;
  ctx.lineWidth = 0.85;
  ctx.beginPath();

  // Horizontal lines
  for (let r = -2; r <= rows; r++) {
    const y = shiftY + r * triH;
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
  }
  // 60° and 120° diagonal lattice lines
  const spanY = (rows + 4) * triH;
  const dxDiag = spanY / 1.7320508;
  const topY = shiftY - 2 * triH;
  for (let c = -rows - 4; c <= cols + rows + 4; c++) {
    const x0 = shiftX + c * side;
    ctx.moveTo(x0, topY);
    ctx.lineTo(x0 + dxDiag, topY + spanY);
    ctx.moveTo(x0, topY);
    ctx.lineTo(x0 - dxDiag, topY + spanY);
  }
  ctx.stroke();

  // Softly shimmering crystalline triangle facets
  for (let i = 0; i < stageEngine.shimmerSeeds.length; i++) {
    const s = stageEngine.shimmerSeeds[i];
    const pulse = 0.5 + 0.5 * Math.sin(nowSec * s.speed + s.phase);
    const alpha = s.bright * pulse * (0.6 + glitch * 0.72);
    if (alpha < 0.015) continue;

    const rIdx = ((s.row - Math.floor((panY * 0.28) / triH)) % (rows + 2) + (rows + 2)) % (rows + 2) - 1;
    const cIdx = ((s.col - Math.floor((panX * 0.28) / side)) % (cols + 2) + (cols + 2)) % (cols + 2) - 1;
    const rowParity = ((rIdx % 2) + 2) % 2;
    const x = shiftX + cIdx * side + rowParity * (side * 0.5);
    const y = shiftY + rIdx * triH;

    const corrupted = glitch > 0.52 && (i % 6 === 0) && pulse > 0.68;
    ctx.fillStyle = corrupted
      ? `rgba(244, 63, 94, ${(alpha * 1.45).toFixed(3)})`
      : `rgba(210, 240, 255, ${alpha.toFixed(3)})`;

    ctx.beginPath();
    if (s.up) {
      ctx.moveTo(x, y + triH);
      ctx.lineTo(x + side * 0.5, y);
      ctx.lineTo(x + side, y + triH);
    } else {
      ctx.moveTo(x, y);
      ctx.lineTo(x + side, y);
      ctx.lineTo(x + side * 0.5, y + triH);
    }
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

function getContinuousGlitch(p) {
  if (stageEngine.glitchOverride !== null && stageEngine.glitchOverride !== undefined) {
    return clamp(Number(stageEngine.glitchOverride) / 100, 0, 1);
  }
  const pp = clamp(p, 0, MAX_PROGRESS);
  if (pp > 4) {
    // Stay eerily calm through the long stretch above Chapter 5, then suddenly spike into Overload!
    const calmBase = ORDERED_THEMES[4].glitch;
    if (pp < 4.62) {
      return lerp(calmBase, calmBase + 0.04, (pp - 4) / 0.62);
    }
    const t = clamp((pp - 4.62) / 0.38, 0, 1);
    return lerp(calmBase + 0.04, 1.0, Math.pow(t, 0.55));
  }
  const idx0 = clamp(Math.floor(pp), 0, ORDERED_THEMES.length - 1);
  const idx1 = clamp(idx0 + 1, 0, ORDERED_THEMES.length - 1);
  const frac = clamp(pp - idx0, 0, 1);
  return lerp(ORDERED_THEMES[idx0].glitch, ORDERED_THEMES[idx1].glitch, frac);
}

function getCapIntensity(p) {
  if (p <= 4.62) return 0;
  return Math.pow(clamp((p - 4.62) / 0.38, 0, 1), 0.72);
}

// Procedural branching lightning bolt (screen-space, canvas pixels)
function spawnBolt(w, h, cap) {
  const x0 = w * (0.12 + Math.random() * 0.76);
  const y0 = -10;
  const len = h * (0.35 + Math.random() * (0.35 + cap * 0.3));
  const segs = 14 + Math.floor(Math.random() * 10);
  const pts = [[x0, y0]];
  let x = x0;
  let y = y0;
  const drift = (Math.random() - 0.5) * w * 0.25;
  for (let i = 1; i <= segs; i++) {
    y = y0 + (len * i) / segs;
    x += (Math.random() - 0.5) * w * 0.06 + drift / segs;
    pts.push([x, y]);
  }
  const branches = [];
  const branchCount = 1 + Math.floor(Math.random() * (2 + cap * 3));
  for (let b = 0; b < branchCount; b++) {
    const from = pts[2 + Math.floor(Math.random() * (pts.length - 4))];
    const bp = [[from[0], from[1]]];
    let bx = from[0];
    let by = from[1];
    const dir = Math.random() < 0.5 ? -1 : 1;
    const bSegs = 4 + Math.floor(Math.random() * 6);
    for (let i = 0; i < bSegs; i++) {
      bx += dir * (6 + Math.random() * w * 0.035);
      by += 6 + Math.random() * h * 0.035;
      bp.push([bx, by]);
    }
    branches.push(bp);
  }
  return {
    pts,
    branches,
    born: performance.now(),
    life: 130 + Math.random() * 220,
    hue: Math.random() < 0.6 ? 'cyan' : (Math.random() < 0.5 ? 'violet' : 'crimson'),
  };
}

function strokePath(ctx, pts) {
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.stroke();
}

function drawLightning(ctx, w, h, cap, now) {
  if (cap <= 0.01) {
    stageEngine.bolts.length = 0;
    return;
  }
  // Spawn probability scales sharply with cap intensity
  if (stageEngine.bolts.length < 4 && Math.random() < 0.02 + cap * cap * 0.16) {
    stageEngine.bolts.push(spawnBolt(w, h, cap));
    stageEngine.flashUntil = now + 70 + Math.random() * 90;
    stageEngine.flashStrength = 0.10 + cap * 0.26;
  }

  // Overload aura glowing from the top of the stage
  const aura = ctx.createLinearGradient(0, 0, 0, h * 0.75);
  aura.addColorStop(0, `rgba(190, 120, 255, ${(0.20 * cap).toFixed(3)})`);
  aura.addColorStop(0.35, `rgba(244, 63, 94, ${(0.10 * cap).toFixed(3)})`);
  aura.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.globalCompositeOperation = 'lighter';
  ctx.fillStyle = aura;
  ctx.fillRect(0, 0, w, h);

  const colors = {
    cyan: ['rgba(125, 211, 252, ALPHA)', '#f0fbff'],
    violet: ['rgba(192, 132, 252, ALPHA)', '#faf5ff'],
    crimson: ['rgba(244, 63, 94, ALPHA)', '#fff1f2'],
  };
  stageEngine.bolts = stageEngine.bolts.filter(b => now - b.born < b.life);
  for (const b of stageEngine.bolts) {
    const t = (now - b.born) / b.life;
    const flicker = (Math.random() < 0.25 ? 0.35 : 1) * (1 - t);
    const [glow, core] = colors[b.hue];
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = glow.replace('ALPHA', (0.22 * flicker).toFixed(3));
    ctx.lineWidth = 14;
    strokePath(ctx, b.pts);
    ctx.strokeStyle = glow.replace('ALPHA', (0.55 * flicker).toFixed(3));
    ctx.lineWidth = 5;
    strokePath(ctx, b.pts);
    ctx.strokeStyle = core;
    ctx.globalAlpha = Math.min(1, 0.95 * flicker + 0.05);
    ctx.lineWidth = 1.8;
    strokePath(ctx, b.pts);
    ctx.lineWidth = 1.1;
    for (const br of b.branches) strokePath(ctx, br);
    ctx.globalAlpha = 1;
  }

  if (now < stageEngine.flashUntil) {
    ctx.fillStyle = `rgba(225, 235, 255, ${stageEngine.flashStrength.toFixed(3)})`;
    ctx.fillRect(0, 0, w, h);
  }
  ctx.globalCompositeOperation = 'source-over';
}

function ensureStageCanvas() {
  if (stageEngine.mounted && stageEngine.layerEl && document.body.contains(stageEngine.layerEl)) {
    return;
  }
  document.getElementById('storyStageLayer')?.remove();
  preloadStageImages();

  const layer = document.createElement('div');
  layer.id = 'storyStageLayer';
  layer.className = 'story-stage-layer';
  layer.setAttribute('aria-hidden', 'true');
  layer.innerHTML = `
    <canvas class="story-glitch-canvas" id="storyGlitchCanvas"></canvas>
    <div class="story-stage-vignette"></div>
    <div class="story-stage-scanlines"></div>
  `;
  document.body.prepend(layer);

  const canvas = layer.querySelector('#storyGlitchCanvas');
  const ctx = canvas.getContext('2d', { alpha: false });
  stageEngine.layerEl = layer;
  stageEngine.canvas = canvas;
  stageEngine.ctx = ctx;
  stageEngine.mounted = true;
  stageEngine.reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches || false;

  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const w = Math.max(320, window.innerWidth);
    const h = Math.max(320, window.innerHeight);
    canvas.width = Math.round(w * dpr * 0.78);
    canvas.height = Math.round(h * dpr * 0.78);
  };
  resize();
  stageEngine.onResize = resize;
  window.addEventListener('resize', resize);

  const renderLoop = (now) => {
    if (!stageEngine.mounted) return;
    stageEngine.rafId = requestAnimationFrame(renderLoop);
    if (document.hidden) return;
    if (now - stageEngine.lastFrameMs < 30) return;
    stageEngine.lastFrameMs = now;

    const c = stageEngine.ctx;
    const cv = stageEngine.canvas;
    const w = cv.width;
    const h = cv.height;
    const nowSec = now * 0.001;

    stageEngine.smoothProgress += (stageEngine.scrollProgress - stageEngine.smoothProgress) * 0.14;
    const pFull = clamp(stageEngine.smoothProgress, 0, MAX_PROGRESS);
    const p = clamp(pFull, 0, ORDERED_THEMES.length - 1);
    const cap = stageEngine.reducedMotion ? getCapIntensity(pFull) * 0.4 : getCapIntensity(pFull);
    const rawG = getContinuousGlitch(pFull);
    const g = stageEngine.reducedMotion ? rawG * 0.30 : rawG;

    if (now > stageEngine.burstUntil) {
      const chance = 0.003 + g * g * 0.105;
      if (Math.random() < chance) {
        stageEngine.burstUntil = now + 80 + Math.random() * (140 + g * 280);
        stageEngine.burstStrength = 0.45 + Math.random() * 0.85;
      } else {
        stageEngine.burstStrength *= 0.82;
      }
    }
    const burst = now <= stageEngine.burstUntil ? stageEngine.burstStrength : stageEngine.burstStrength * 0.35;
    const activeG = Math.min(1.3 + cap * 0.6, g + burst * g * 0.90 + cap * 0.45);

    c.globalCompositeOperation = 'source-over';
    c.globalAlpha = 1;
    c.fillStyle = '#040812';
    c.fillRect(0, 0, w, h);

    // Smooth vertical crossfade between PV Sky/Starry backgrounds
    const idx0 = clamp(Math.floor(p), 0, stageEngine.images.length - 1);
    const idx1 = clamp(idx0 + 1, 0, stageEngine.images.length - 1);
    const frac = clamp(p - idx0, 0, 1);

    const swayX = Math.sin(nowSec * 0.28) * 8 - (stageEngine.panX * 0.05) + (activeG > 0.55 ? (Math.random() - 0.5) * activeG * 8 : 0);
    const swayY = Math.cos(nowSec * 0.22) * 6 - (p * 12) + (activeG > 0.68 ? (Math.random() - 0.5) * activeG * 5 : 0);
    const zoom = 1.09 + Math.sin(nowSec * 0.18) * 0.015;

    const img0 = stageEngine.images[idx0];
    const img1 = stageEngine.images[idx1];
    if (img0) drawCoverImage(c, img0, w, h, swayX, swayY, zoom);
    if (img1 && idx1 !== idx0 && frac > 0.005) {
      c.save();
      c.globalAlpha = frac;
      drawCoverImage(c, img1, w, h, swayX, swayY, zoom);
      c.restore();
    }

    // Sci-fi cool-cyan to crimson-violet cinema veil
    const grad = c.createLinearGradient(0, 0, 0, h);
    if (p < 1.6) {
      const a = 0.46 + rawG * 0.18;
      grad.addColorStop(0, `rgba(4, 14, 28, ${(a * 0.92).toFixed(3)})`);
      grad.addColorStop(0.5, `rgba(6, 18, 34, ${(a * 0.70).toFixed(3)})`);
      grad.addColorStop(1, `rgba(3, 9, 20, ${(a + 0.16).toFixed(3)})`);
    } else {
      const a = 0.52 + rawG * 0.22;
      grad.addColorStop(0, `rgba(14, 6, 26, ${(a * 0.92).toFixed(3)})`);
      grad.addColorStop(0.5, `rgba(10, 7, 22, ${(a * 0.74).toFixed(3)})`);
      grad.addColorStop(1, `rgba(6, 3, 14, ${(a + 0.18).toFixed(3)})`);
    }
    c.fillStyle = grad;
    c.fillRect(0, 0, w, h);

    // 2D-Parallax Equilateral Triangular Lattice
    drawTriangularLattice(c, w, h, stageEngine.panX, stageEngine.panY, nowSec, rawG);

    // Escalating Glitch Slices
    const sliceCount = rawG < 0.12
      ? (Math.random() < 0.06 ? 1 : 0)
      : Math.floor(1 + activeG * 12 + burst * 9);

    for (let i = 0; i < sliceCount; i++) {
      if (Math.random() > 0.20 + activeG * 0.68) continue;
      const sy = Math.floor(Math.random() * h);
      const sh = Math.max(2, Math.floor(2 + Math.random() * (6 + activeG * 38)));
      const maxShift = (4 + activeG * activeG * 72) * (Math.random() < 0.35 ? 1.55 : 0.7);
      const shiftX = Math.round((Math.random() - 0.5) * 2 * maxShift);
      if (Math.abs(shiftX) < 1) continue;
      c.drawImage(cv, 0, sy, w, sh, shiftX, sy, w, sh);

      if (rawG >= 0.22 && Math.random() < 0.35 + activeG * 0.45) {
        c.globalCompositeOperation = 'screen';
        c.fillStyle = Math.random() < 0.5
          ? `rgba(125, 211, 252, ${(0.06 + activeG * 0.15).toFixed(3)})`
          : `rgba(244, 63, 94, ${(0.06 + activeG * 0.18).toFixed(3)})`;
        c.fillRect(Math.max(0, shiftX), sy, w * (0.22 + Math.random() * 0.72), Math.max(1, sh * 0.4));
        c.globalCompositeOperation = 'source-over';
      }
    }

    // Chromatic aberration ghost split (Ch.2 -> Ch.4)
    if (activeG > 0.22 && (burst > 0.22 || Math.random() < activeG * 0.44)) {
      const split = (2.5 + activeG * 16) * (0.5 + burst);
      c.save();
      c.globalCompositeOperation = 'lighter';
      c.globalAlpha = Math.min(0.24, 0.04 + activeG * 0.14);
      const mainImg = frac > 0.5 ? img1 : img0;
      if (mainImg) drawCoverImage(c, mainImg, w, h, swayX + split, swayY, zoom);
      c.fillStyle = `rgba(244, 63, 94, ${Math.min(0.14, activeG * 0.12)})`;
      c.fillRect(0, 0, w, h);
      c.restore();
    }

    // Corrupted noise bars (Ch.3 -> Ch.4+)
    if (rawG >= 0.48) {
      const bars = Math.floor((rawG - 0.38) * 18 * (0.6 + burst));
      for (let b = 0; b < bars; b++) {
        if (Math.random() > 0.52) continue;
        const bx = Math.random() * w;
        const by = Math.random() * h;
        const bw = 20 + Math.random() * (100 + activeG * 180);
        const bh = 1.5 + Math.random() * (4 + activeG * 9);
        const cols = [
          `rgba(125, 211, 252, ${(0.07 + activeG * 0.14).toFixed(3)})`,
          `rgba(244, 63, 94, ${(0.09 + activeG * 0.18).toFixed(3)})`,
          `rgba(192, 132, 252, ${(0.07 + activeG * 0.15).toFixed(3)})`,
        ];
        c.fillStyle = cols[Math.floor(Math.random() * cols.length)];
        c.fillRect(bx, by, bw, bh);
      }
    }

    if (stageEngine.layerEl) {
      stageEngine.layerEl.style.setProperty('--story-glitch', rawG.toFixed(3));
    }

    // Overload cap: violent lightning above Chapter 5 (reserved climax zone)
    drawLightning(c, w, h, cap, now);

    // Sync real-time audio glitch DSP with visual glitch intensity
    bgmController.updateGlitch(rawG, burst, cap, now);
  };

  stageEngine.rafId = requestAnimationFrame(renderLoop);
}

// ---------------------------------------------------------------------------
// Dynamic Glitch-Synced BGM Controller (118 BPM Sci-Fi Tension + Web Audio Glitch DSP)
// Audio distortion, radio bandpass, digital dropouts, micro-detune & static arcs
// scale in real time with the visual glitch intensity (C4 summer peak -> C5 calm -> Overload Cap!)
// ---------------------------------------------------------------------------
function makeBitcrushCurve(steps = 10) {
  const n = 2048;
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / n - 1;
    const crushed = Math.round(x * steps) / steps;
    curve[i] = Math.tanh(crushed * 2.4);
  }
  return curve;
}

const bgmController = {
  audio: null,
  playing: false,
  volume: 0.64,
  ctx: null,
  dryGain: null,
  wetGain: null,
  stutterGain: null,
  bandpass: null,
  noiseGain: null,
  dspReady: false,
  stutterUntil: 0,
  crackleUntil: 0,
  lastRateJitter: 0,

  initDsp(audio) {
    if (this.dspReady || !audio) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      const src = ctx.createMediaElementSource(audio);

      const dryGain = ctx.createGain();
      dryGain.gain.value = 1.0;

      const bandpass = ctx.createBiquadFilter();
      bandpass.type = 'bandpass';
      bandpass.frequency.value = 1400;
      bandpass.Q.value = 1.6;

      const shaper = ctx.createWaveShaper();
      shaper.curve = makeBitcrushCurve(9);
      shaper.oversample = '2x';

      const wetGain = ctx.createGain();
      wetGain.gain.value = 0.0;

      const stutterGain = ctx.createGain();
      stutterGain.gain.value = 1.0;

      // Dry path
      src.connect(dryGain);
      dryGain.connect(stutterGain);

      // Glitch/Wet path (bandpass interference + digital bitcrush)
      src.connect(bandpass);
      bandpass.connect(shaper);
      shaper.connect(wetGain);
      wetGain.connect(stutterGain);

      stutterGain.connect(ctx.destination);

      // Electric static / arc crackle bus (triggered by high glitch & lightning strikes)
      const bufLen = ctx.sampleRate * 2;
      const noiseBuf = ctx.createBuffer(1, bufLen, ctx.sampleRate);
      const chData = noiseBuf.getChannelData(0);
      for (let i = 0; i < bufLen; i++) {
        chData[i] = (Math.random() * 2 - 1) * (Math.random() < 0.14 ? 1.0 : 0.25);
      }
      const noiseSrc = ctx.createBufferSource();
      noiseSrc.buffer = noiseBuf;
      noiseSrc.loop = true;

      const noiseFilter = ctx.createBiquadFilter();
      noiseFilter.type = 'highpass';
      noiseFilter.frequency.value = 2100;

      const noiseGain = ctx.createGain();
      noiseGain.gain.value = 0;

      noiseSrc.connect(noiseFilter);
      noiseFilter.connect(noiseGain);
      noiseGain.connect(ctx.destination);
      noiseSrc.start();

      this.ctx = ctx;
      this.dryGain = dryGain;
      this.wetGain = wetGain;
      this.stutterGain = stutterGain;
      this.bandpass = bandpass;
      this.noiseGain = noiseGain;
      this.dspReady = true;
    } catch {
      // Fallback gracefully to direct HTMLAudioElement playback
    }
  },

  updateGlitch(rawG, burst, cap, now) {
    if (!this.playing || !this.audio) return;
    if (!this.dspReady || !this.ctx || this.ctx.state !== 'running') return;

    const g = clamp(rawG, 0, 1);
    const t = this.ctx.currentTime;

    // 1. Continuous wet/dry bitcrush & radio-interference mix following visual glitch
    const wetTarget = g < 0.12
      ? 0
      : clamp(Math.pow((g - 0.12) / 0.88, 1.45) * 0.68 + burst * g * 0.22 + cap * 0.30, 0, 0.96);
    const dryTarget = clamp(1.0 - wetTarget * 0.48, 0.42, 1.0);
    this.wetGain.gain.setTargetAtTime(wetTarget, t, 0.045);
    this.dryGain.gain.setTargetAtTime(dryTarget, t, 0.045);

    // 2. Bandpass frequency & resonance drift
    const bpFreq = 1100 + g * 1250 + Math.sin(now * 0.0045) * (180 + g * 580) + (burst > 0.35 ? 600 : 0);
    this.bandpass.frequency.setTargetAtTime(clamp(bpFreq, 550, 3800), t, 0.05);
    this.bandpass.Q.setTargetAtTime(1.2 + g * 4.2 + cap * 2.5, t, 0.06);

    // 3. Digital dropout / signal-tear stutter gate on high glitch & overload cap
    if (now > this.stutterUntil && g > 0.34) {
      const chance = (g - 0.32) * (g - 0.32) * 0.14 + cap * 0.16 + (burst > 0.55 ? 0.08 : 0);
      if (Math.random() < chance) {
        this.stutterUntil = now + 32 + Math.random() * (46 + cap * 58);
      }
    }
    const isStutter = now < this.stutterUntil;
    this.stutterGain.gain.setTargetAtTime(isStutter ? (0.08 + Math.random() * 0.14) : 1.0, t, 0.008);

    // 4. Electric static / arc crackle synced with glitch bursts & cap lightning
    const lightningFlash = now < stageEngine.flashUntil;
    if (now > this.crackleUntil && (lightningFlash || (g > 0.55 && burst > 0.48 && Math.random() < 0.18))) {
      this.crackleUntil = now + 45 + Math.random() * (65 + cap * 85);
    }
    const noiseLevel = now < this.crackleUntil
      ? clamp(0.03 + g * 0.07 + cap * 0.14 + (lightningFlash ? 0.08 : 0), 0, 0.28)
      : (cap > 0.15 ? cap * 0.028 : 0);
    this.noiseGain.gain.setTargetAtTime(noiseLevel, t, 0.015);

    // 5. Subtle tape/clock playbackRate wobble during violent glitch bursts
    if (now - this.lastRateJitter > 70) {
      this.lastRateJitter = now;
      if ((g > 0.48 && burst > 0.38) || cap > 0.35) {
        const amt = (g * 0.025 + cap * 0.045) * (Math.random() < 0.5 ? -1 : 1);
        this.audio.playbackRate = clamp(1.0 + amt, 0.90, 1.10);
      } else if (Math.abs(this.audio.playbackRate - 1.0) > 0.002) {
        this.audio.playbackRate = 1.0;
      }
    }
  },
};

function ensureBgmAudio() {
  if (bgmController.audio) return bgmController.audio;
  const audio = new Audio('./assets/story/mirage_archive_bgm.mp3?v=20261213h');
  audio.crossOrigin = 'anonymous';
  audio.loop = true;
  audio.preload = 'auto';
  audio.volume = bgmController.volume;
  audio.addEventListener('play', () => {
    bgmController.playing = true;
    syncMusicOrbUi();
  });
  audio.addEventListener('pause', () => {
    bgmController.playing = false;
    audio.playbackRate = 1.0;
    syncMusicOrbUi();
  });
  bgmController.audio = audio;
  return audio;
}

async function toggleBgmPlayback() {
  const audio = ensureBgmAudio();
  if (bgmController.playing) {
    audio.pause();
    return false;
  }
  bgmController.initDsp(audio);
  if (bgmController.ctx && bgmController.ctx.state === 'suspended') {
    await bgmController.ctx.resume().catch(() => {});
  }
  await audio.play();
  return true;
}

function syncMusicOrbUi() {
  const btn = document.getElementById('storyMusicOrb');
  if (!btn) return;
  btn.classList.toggle('is-playing', bgmController.playing);
  btn.setAttribute('aria-pressed', bgmController.playing ? 'true' : 'false');
  btn.title = bgmController.playing ? '暂停背景配乐' : '开启背景配乐';
}

export function stopStoryMode() {
  document.body.classList.remove('story-mode-active', 'story-immersive-fullscreen');
  if (activeCameraCleanup) {
    activeCameraCleanup();
    activeCameraCleanup = null;
  }
  if (stageEngine.rafId) {
    cancelAnimationFrame(stageEngine.rafId);
    stageEngine.rafId = 0;
  }
  if (stageEngine.onResize) {
    window.removeEventListener('resize', stageEngine.onResize);
    stageEngine.onResize = null;
  }
  if (stageEngine.layerEl) {
    stageEngine.layerEl.remove();
    stageEngine.layerEl = null;
  }
  stageEngine.mounted = false;
  stageEngine.glitchOverride = null;
  if (bgmController.audio && !bgmController.audio.paused) {
    bgmController.audio.pause();
  }
}

// ---------------------------------------------------------------------------
// Rich Story Text Formatter (**bold**, ||redacted||, ~~glitch~~, > quote)
// ---------------------------------------------------------------------------
export function formatStoryContent(rawText) {
  const lines = String(rawText || '').replace(/\r\n/g, '\n').split('\n');
  const htmlBlocks = [];
  let quoteBuf = [];

  const renderInline = (line) => {
    let s = esc(line);
    s = s.replace(/`([^`]+)`/g, '<code class="story-code">$1</code>');
    s = s.replace(/~~([^~]+)~~/g, (_, txt) => `<span class="story-glitch-word" data-text="${txt}">${txt}</span>`);
    s = s.replace(/\|\|([^|]+)\|\|/g, (_, txt) => `<span class="story-redact" role="button" tabindex="0" title="点击刮开涂黑内容">${txt}</span>`);
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    return s;
  };

  const flushQuotes = () => {
    if (!quoteBuf.length) return;
    htmlBlocks.push(`<blockquote class="story-log-quote">${quoteBuf.map(renderInline).join('<br>')}</blockquote>`);
    quoteBuf = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith('&gt;') || trimmed.startsWith('>')) {
      quoteBuf.push(trimmed.replace(/^>\s?/, ''));
    } else {
      flushQuotes();
      if (!trimmed) {
        htmlBlocks.push('<div class="story-spacer"></div>');
      } else if (/^---+$/.test(trimmed)) {
        htmlBlocks.push('<hr class="story-divider">');
      } else {
        htmlBlocks.push(`<p class="story-para">${renderInline(rawLine)}</p>`);
      }
    }
  }
  flushQuotes();
  return htmlBlocks.join('');
}

// ---------------------------------------------------------------------------
// Bottom-Up Geometric Constellation Layout (C1 at bottom → C5 at top → Overload Cap)
// ---------------------------------------------------------------------------
function makeBoltPoints(x0, y0, x1, y1, segs, jitter, seed) {
  let s = seed * 9301 + 49297;
  const rnd = () => {
    s = (s * 9301 + 49297) % 233280;
    return s / 233280;
  };
  const pts = [];
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const edge = i === 0 || i === segs ? 0 : 1;
    const nx = -(y1 - y0);
    const ny = x1 - x0;
    const nl = Math.hypot(nx, ny) || 1;
    const off = (rnd() - 0.5) * 2 * jitter * edge;
    pts.push(`${(x0 + (x1 - x0) * t + (nx / nl) * off).toFixed(1)},${(y0 + (y1 - y0) * t + (ny / nl) * off).toFixed(1)}`);
  }
  return pts.join(' ');
}

function buildVerticalConstellationLayout(chapters, vw, vh, chapterGates = {}) {
  const isCompact = vw < 760;
  // Horizontal panning wings wide enough for 4 parallel branches on mobile & desktop
  const STAGE_W = isCompact ? Math.max(vw + 360, 760) : Math.max(vw + 420, 1280);
  const CX = Math.round(STAGE_W * 0.5);
  const BASE_SECTOR_H = isCompact ? 480 : 540;
  const PAD_BOTTOM = Math.max(isCompact ? 200 : 250, Math.round(vh * 0.42));
  // Long eerie calm stretch above Chapter 5 before suddenly hitting the Overload Cap!
  const TOP_CAP_H = Math.max(isCompact ? 1040 : 1220, Math.round(vh * 0.5) + 740);
  const scaleX = isCompact ? 0.84 : 1.0;
  const scaleY = isCompact ? 0.94 : 1.0;

  // Dynamic per-chapter vertical height so Chapter 1's 12-clue 4-branch DAG has generous breathing room
  const sectorHeights = { 1: BASE_SECTOR_H, 2: BASE_SECTOR_H, 3: BASE_SECTOR_H, 4: BASE_SECTOR_H, 5: BASE_SECTOR_H };
  for (let r = 1; r <= 5; r++) {
    const rChs = chapters.filter(c => Number(c.round) === r);
    let maxPosY = 0;
    for (const c of rChs) {
      if (Number.isFinite(c.posY)) maxPosY = Math.max(maxPosY, Math.round(c.posY * scaleY));
    }
    if (maxPosY > 0) {
      sectorHeights[r] = Math.max(BASE_SECTOR_H, maxPosY + (isCompact ? 215 : 235));
    }
  }

  const anchorYs = {};
  anchorYs[5] = TOP_CAP_H;
  for (let r = 4; r >= 1; r--) {
    anchorYs[r] = anchorYs[r + 1] + sectorHeights[r];
  }
  const anchorY = (r) => anchorYs[r];
  const totalH = anchorYs[1] + PAD_BOTTOM;

  const anchors = [];
  const anchorMap = new Map();
  const nodes = [];
  const nodeMap = new Map();
  const edges = [];
  const spinePoints = [];
  const decoHexes = [];
  const decoParas = [];
  const decoLines = [];

  let seqNo = 0;

  for (let r = 1; r <= 5; r++) {
    const theme = getRoundTheme(r);
    const ax = CX;
    const ay = anchorY(r);
    const rChs = chapters.filter(c => Number(c.round) === r);
    const unlockedInR = rChs.filter(c => !c.locked).length;
    const readInR = rChs.filter(c => c.isRead).length;
    const hasPuzzleGate = rChs.some(c => c.locked && c.lockReason === 'puzzle');
    const gateInfo = chapterGates?.[r] || null;
    const isChapterGated = Boolean(gateInfo && !gateInfo.unlocked);
    const anchorState = isChapterGated ? 'dim' : (hasPuzzleGate ? 'gate' : (unlockedInR > 0 ? 'lit' : 'dim'));

    const anchorObj = {
      kind: 'anchor',
      id: `anchor-${r}`,
      round: r,
      x: ax,
      y: ay,
      theme,
      state: anchorState,
      isChapterGated,
      gateInfo,
      unlockedCount: unlockedInR,
      readCount: readInR,
      totalCount: rChs.length,
    };
    anchors.push(anchorObj);
    anchorMap.set(anchorObj.id, anchorObj);
    spinePoints.push({ x: ax, y: ay, lit: !isChapterGated && (unlockedInR > 0 || r === 1), gate: false });

    // Ambient decorative dark hexagons & parallelograms on left/right lattice wings
    const wing = isCompact ? 260 : 385;
    const wingFar = isCompact ? 310 : 480;
    const decoOffsets = [
      { dx: -wing, dy: 62, size: isCompact ? 36 : 46 },
      { dx: wing, dy: 46, size: isCompact ? 36 : 44 },
      { dx: -wingFar, dy: -118, size: isCompact ? 34 : 42 },
      { dx: wingFar, dy: -132, size: isCompact ? 38 : 48 },
    ];
    for (const d of decoOffsets) {
      decoHexes.push({ x: ax + d.dx, y: ay + d.dy, size: d.size });
      decoLines.push({ x1: ax, y1: ay, x2: ax + d.dx, y2: ay + d.dy });
    }
    decoParas.push({ x: ax - (isCompact ? 245 : 370), y: ay - 24, w: isCompact ? 82 : 118, h: isCompact ? 42 : 56 });
    decoParas.push({ x: ax + (isCompact ? 250 : 378), y: ay - 36, w: isCompact ? 82 : 118, h: isCompact ? 42 : 56 });

    // Compute topological depth within chapter r for automatic DAG fallback layout
    const localIds = new Set(rChs.map(c => c.id));
    const depthMap = new Map();
    const getDepth = (ch, stack = new Set()) => {
      if (depthMap.has(ch.id)) return depthMap.get(ch.id);
      if (stack.has(ch.id)) return 0;
      stack.add(ch.id);
      const parents = (ch.parentIds || []).filter(pid => localIds.has(pid));
      let d = 0;
      for (const pid of parents) {
        const pCh = rChs.find(x => x.id === pid);
        if (pCh) d = Math.max(d, getDepth(pCh, stack) + 1);
      }
      stack.delete(ch.id);
      depthMap.set(ch.id, d);
      return d;
    };
    const byDepth = new Map();
    let maxDepth = 0;
    for (const ch of rChs) {
      const d = getDepth(ch);
      maxDepth = Math.max(maxDepth, d);
      if (!byDepth.has(d)) byDepth.set(d, []);
      byDepth.get(d).push(ch);
    }

    const startOff = isCompact ? 148 : 168;
    const endOff = r < 5 ? (sectorHeights[r] - (isCompact ? 138 : 158)) : (isCompact ? 220 : 260);
    const waveX = [-0.88, 0.88, -0.78, 0.82, -0.9, 0.9];
    const ampX = isCompact ? 88 : 172;

    for (let i = 0; i < rChs.length; i++) {
      seqNo++;
      const ch = rChs[i];
      const d = depthMap.get(ch.id) || 0;
      const siblings = byDepth.get(d) || [ch];
      const sibIdx = siblings.indexOf(ch);

      let nx, ny;
      if (Number.isFinite(ch.posX) && Number.isFinite(ch.posY)) {
        nx = Math.round(clamp(CX + ch.posX * scaleX, 74, STAGE_W - 74));
        ny = Math.round(clamp(ay - Math.round(ch.posY * scaleY), 160, totalH - 90));
      } else {
        const frac = maxDepth === 0 ? 0.45 : (d / maxDepth);
        ny = Math.round(ay - lerp(startOff, endOff, frac));
        if (siblings.length > 1) {
          const span = Math.min(isCompact ? 220 : 400, (siblings.length - 1) * (isCompact ? 115 : 185));
          nx = Math.round(CX - span * 0.5 + (sibIdx / (siblings.length - 1)) * span);
        } else {
          const wx = rChs.length === 1 ? 0 : waveX[d % waveX.length];
          nx = Math.round(CX + wx * ampX);
        }
      }

      const nodeObj = {
        kind: 'chapter',
        id: ch.id,
        seqNo,
        seqLabel: String(seqNo).padStart(2, '0'),
        x: nx,
        y: ny,
        chapter: ch,
        theme,
      };
      nodes.push(nodeObj);
      nodeMap.set(ch.id, nodeObj);

      const isGate = ch.locked && ch.lockReason === 'puzzle';
      spinePoints.push({ x: nx, y: ny, lit: !ch.locked, gate: isGate });
    }
  }

  // Build directed DAG wires with true charging states:
  // 'charged'   -> pure white glowing energy beam (parent satisfied & child unlocked or puzzle-ready)
  // 'standby'   -> black conduit with faint partial trickle (parent read, waiting on sibling branch to merge)
  // 'uncharged' -> pure black unfilled conduit (locked)
  for (const n of nodes) {
    const ch = n.chapter;
    const parents = Array.isArray(ch.parentIds) && ch.parentIds.length
      ? ch.parentIds
      : [`anchor-${ch.round}`];
    for (const pid of parents) {
      const src = anchorMap.get(pid) || nodeMap.get(pid);
      if (!src) continue;
      const srcSatisfied = src.kind === 'anchor'
        ? !src.isChapterGated
        : (!src.chapter.locked && src.chapter.isRead);
      const dstUnlocked = !ch.locked;
      const dstPuzzleReady = ch.locked && ch.lockReason === 'puzzle';
      let state = 'uncharged';
      if (srcSatisfied && (dstUnlocked || dstPuzzleReady)) state = 'charged';
      else if (srcSatisfied && ch.locked && ch.lockReason === 'prerequisite') state = 'standby';

      edges.push({
        id: `${src.id}->${n.id}`,
        x1: src.x,
        y1: src.y,
        x2: n.x,
        y2: n.y,
        state,
        isPuzzleTarget: dstPuzzleReady,
      });
    }
  }

  // Cross-chapter exit conduit (e.g. Clue 12 -> Chapter 2 anchor)
  for (const n of nodes) {
    const targetCh = n.chapter.gatesChapter;
    if (Number.isFinite(targetCh)) {
      const dstAnchor = anchorMap.get(`anchor-${targetCh}`);
      if (dstAnchor) {
        const charged = !n.chapter.locked && n.chapter.isRead;
        edges.push({
          id: `${n.id}->${dstAnchor.id}`,
          x1: n.x,
          y1: n.y,
          x2: dstAnchor.x,
          y2: dstAnchor.y,
          state: charged ? 'charged' : 'uncharged',
          isPuzzleTarget: false,
        });
      }
    }
  }

  // Faint chapter backbone between anchors C2 -> C3 -> C4 -> C5 (C1 -> C2 uses Clue 12 gate conduit)
  for (let r = 2; r < 5; r++) {
    const a1 = anchorMap.get(`anchor-${r}`);
    const a2 = anchorMap.get(`anchor-${r + 1}`);
    if (a1 && a2) {
      edges.push({ id: `bb-${r}`, x1: a1.x, y1: a1.y, x2: a2.x, y2: a2.y, state: 'backbone' });
    }
  }

  // Overload cap (reserved for Chapter 6+ climax) — far above Chapter 5!
  const capY = Math.round(Math.max(210, vh * 0.38));
  const capBolts = [];
  const boltCount = isCompact ? 7 : 9;
  for (let i = 0; i < boltCount; i++) {
    const ang = (-Math.PI * 0.95) + (Math.PI * 0.9) * (i / (boltCount - 1)) + (i % 2 ? 0.06 : -0.04);
    const len = (isCompact ? 200 : 330) * (0.75 + ((i * 37) % 10) / 22);
    const x1 = CX + Math.cos(ang) * len;
    const y1 = capY + Math.sin(ang) * len * 0.85;
    capBolts.push({ points: makeBoltPoints(CX, capY, x1, y1, 9, isCompact ? 16 : 24, i + 3), delay: ((i * 0.37) % 1.9).toFixed(2) });
  }
  for (let i = 0; i < 3; i++) {
    const x1 = CX + (i - 1) * (isCompact ? 115 : 195);
    const y1 = capY + (isCompact ? 240 : 300);
    capBolts.push({ points: makeBoltPoints(CX, capY, x1, y1, 8, isCompact ? 14 : 20, i + 21), delay: (0.55 + i * 0.63).toFixed(2) });
  }
  const cap = { x: CX, y: capY, bolts: capBolts };

  return {
    stageW: STAGE_W,
    totalH,
    cx: CX,
    sectorHeights,
    topCapH: TOP_CAP_H,
    anchorYs,
    anchorY1: anchorYs[1],
    anchorY5: anchorYs[5],
    anchors,
    nodes,
    edges,
    spinePoints,
    decoHexes,
    decoParas,
    decoLines,
    cap,
  };
}

// ---------------------------------------------------------------------------
// Minimal Translucent Decryption Terminal Overlay (Server-Side Verified!)
// ---------------------------------------------------------------------------
function openPuzzleTerminalOverlay(chapter, { onUnlock, onUnlockedSuccess }) {
  document.getElementById('storyPuzzleModal')?.remove();
  const theme = getRoundTheme(chapter.round);
  const isGlitchNode = Boolean(chapter.glitchUi || chapter.id === 'ch-r1-12');
  const backdrop = document.createElement('div');
  backdrop.id = 'storyPuzzleModal';
  backdrop.className = 'story-cinema-overlay';
  backdrop.innerHTML = `
    <div class="story-geo-dialog ${isGlitchNode ? 'clue12-glitch-dialog' : ''}" role="dialog" aria-modal="true" style="--st-accent:${theme.accent};--st-accent2:${theme.accent2}">
      <div class="sgd-corner tl"></div><div class="sgd-corner tr"></div>
      <div class="sgd-corner bl"></div><div class="sgd-corner br"></div>

      <div class="sgd-top mono">
        <span><i class="sgd-pulse-dot"></i> ENCRYPTED NODE // PBKDF2-SHA512 + AES-256-GCM</span>
        <button type="button" class="sgd-close" id="btnClosePuzzle" aria-label="关闭">✕</button>
      </div>

      <div class="sgd-body">
        <div class="sgd-meta mono">
          <span>${esc(theme.chapterLabel)}</span>
          <span class="sgd-sep">/</span>
          <span class="sgd-code">${esc(chapter.code)}</span>
          <span class="sgd-shield">🛡 零明文加密校验</span>
        </div>
        <h3 class="sgd-title ${isGlitchNode ? 'glitch-title-text' : ''}" data-text="${esc(chapter.title)}">${esc(chapter.title)}</h3>

        <div class="sgd-prompt">
          ${formatStoryContent(chapter.puzzlePrompt || '请输入正确密钥以解密该节点并释放后续时间线。')}
        </div>

        ${chapter.puzzleHint ? `
          <div class="sgd-hint-wrap">
            <button type="button" class="sgd-hint-btn mono" id="btnToggleHint">◈ 展开线索提示</button>
            <div class="sgd-hint-text" id="stHintBox" style="display:none">${esc(chapter.puzzleHint)}</div>
          </div>
        ` : ''}

        <form id="storyPuzzleForm" autocomplete="off">
          <label class="sgd-input-line">
            <span class="mono sgd-caret">&gt;_</span>
            <input type="text" id="stAnswerInput" placeholder="输入密钥后回车…" autocomplete="off" spellcheck="false" required autofocus>
          </label>
          <div class="sgd-fb mono" id="stFeedback" style="display:none"></div>
          <div class="sgd-actions">
            <button type="button" class="sgd-btn-ghost" id="btnCancelPuzzle">返回星图</button>
            <button type="submit" class="sgd-btn-primary" id="btnSubmitPuzzle">解锁节点 →</button>
          </div>
        </form>
      </div>
    </div>
  `;
  document.body.appendChild(backdrop);

  const close = () => {
    backdrop.remove();
    window.removeEventListener('keydown', onEsc);
  };
  const onEsc = e => { if (e.key === 'Escape') close(); };
  window.addEventListener('keydown', onEsc);
  backdrop.querySelector('#btnClosePuzzle')?.addEventListener('click', close);
  backdrop.querySelector('#btnCancelPuzzle')?.addEventListener('click', close);
  backdrop.addEventListener('click', e => { if (e.target === backdrop) close(); });

  const hintBtn = backdrop.querySelector('#btnToggleHint');
  const hintBox = backdrop.querySelector('#stHintBox');
  if (hintBtn && hintBox) {
    hintBtn.addEventListener('click', () => {
      const open = hintBox.style.display === 'none';
      hintBox.style.display = open ? 'block' : 'none';
      hintBtn.textContent = open ? '◈ 收起线索提示' : '◈ 展开线索提示';
    });
  }

  const form = backdrop.querySelector('#storyPuzzleForm');
  const input = backdrop.querySelector('#stAnswerInput');
  const fb = backdrop.querySelector('#stFeedback');
  const submitBtn = backdrop.querySelector('#btnSubmitPuzzle');
  const dialog = backdrop.querySelector('.story-geo-dialog');
  setTimeout(() => input?.focus(), 60);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const ans = input.value.trim();
    if (!ans) return;
    fb.style.display = 'none';
    submitBtn.disabled = true;
    submitBtn.textContent = '校验中…';

    try {
      const res = await onUnlock(chapter.id, ans);
      fb.className = 'sgd-fb mono ok';
      fb.textContent = '✓ ACCESS GRANTED // 密钥通过，正在释放后续星图节点…';
      fb.style.display = 'block';
      dialog.classList.add('unlocked-flash');
      setTimeout(() => {
        close();
        onUnlockedSuccess(res, chapter.id);
      }, 600);
    } catch (err) {
      fb.className = 'sgd-fb mono err';
      fb.textContent = `✕ ACCESS DENIED // ${err.message || '密钥校验未通过'}`;
      fb.style.display = 'block';
      dialog.classList.remove('shake-err');
      void dialog.offsetWidth;
      dialog.classList.add('shake-err');
      submitBtn.disabled = false;
      submitBtn.textContent = '解锁节点 →';
      input.select();
    }
  });
}

function openCgLightbox(url, caption) {
  document.getElementById('storyCgLightbox')?.remove();
  const el = document.createElement('div');
  el.id = 'storyCgLightbox';
  el.className = 'img-lightbox-backdrop';
  el.innerHTML = `
    <div class="img-lightbox-box">
      <div class="img-lightbox-bar">
        <span>${esc(caption || '档案附图')}</span>
        <button class="btn-icon" id="btnCloseCgLb">✕</button>
      </div>
      <div class="img-lightbox-stage">
        <img src="${esc(url)}" alt="${esc(caption || '档案附图')}">
      </div>
    </div>
  `;
  document.body.appendChild(el);
  const close = () => el.remove();
  el.querySelector('#btnCloseCgLb')?.addEventListener('click', close);
  el.addEventListener('click', e => { if (e.target === el) close(); });
}

// ---------------------------------------------------------------------------
// Main Fullscreen Vertical 2D-Draggable Story Constellation Renderer
// ---------------------------------------------------------------------------
export function renderStoryArchive(root, storyState, session, handlers) {
  if (activeCameraCleanup) {
    activeCameraCleanup();
    activeCameraCleanup = null;
  }

  const { loading, error, data, activeChapterId, justLitEdges, justUnlockedIds } = storyState;
  const chapters = data?.chapters || [];
  const chapterGates = data?.chapterGates || {};
  const activeChapter = activeChapterId ? chapters.find(c => c.id === activeChapterId && !c.locked) : null;
  const isAdmin = session?.user?.role === 'admin';

  document.body.classList.add('story-mode-active', 'story-immersive-fullscreen');
  ensureStageCanvas();

  if (activeChapter) {
    stageEngine.glitchOverride = activeChapter.glitchOverride ?? null;
    stageEngine.scrollProgress = clamp(Number(activeChapter.round || 1) - 1, 0, 4);
  } else {
    stageEngine.glitchOverride = null;
  }

  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 800;
  const layout = buildVerticalConstellationLayout(chapters, vw, vh, chapterGates);
  const initP = clamp(savedProgress, 0, MAX_PROGRESS);
  const hudLabelForP = (p) => {
    if (p > 4.62) return `${CAP_THEME.chapterLabel} // ${CAP_THEME.name}`;
    const t = ORDERED_THEMES[clamp(Math.round(p), 0, 4)];
    return `${t.chapterLabel} // ${t.name}`;
  };
  const initGlitch = getContinuousGlitch(initP);
  const initStab = Math.max(0, Math.min(100, Math.round((1 - initGlitch * 0.94) * 100)));

  const svgSegments = [];
  for (const dl of layout.decoLines) {
    svgSegments.push(`<line x1="${dl.x1}" y1="${dl.y1}" x2="${dl.x2}" y2="${dl.y2}" class="sc-line deco" />`);
  }
  for (const e of layout.edges) {
    if (e.state === 'backbone') {
      svgSegments.push(`<line x1="${e.x1}" y1="${e.y1}" x2="${e.x2}" y2="${e.y2}" class="sc-line backbone" />`);
      continue;
    }
    const midY = ((e.y1 + e.y2) * 0.5).toFixed(1);
    const d = `M ${e.x1} ${e.y1} C ${e.x1} ${midY}, ${e.x2} ${midY}, ${e.x2} ${e.y2}`;
    const isFresh = Boolean(justLitEdges && justLitEdges.has(e.id));

    // Base hollow black conduit (always visible underneath — unfilled black for locked edges!)
    svgSegments.push(`<path d="${d}" class="sc-wire-shell" />`);
    svgSegments.push(`<path d="${d}" class="sc-wire-void" />`);

    if (e.state === 'charged') {
      // Unlocked / energized luminous white beam with game-style charging sweep & flowing spark!
      svgSegments.push(`<path d="${d}" pathLength="100" class="sc-wire-glow ${isFresh ? 'is-charging' : ''} ${e.isPuzzleTarget ? 'is-gate-feed' : ''}" />`);
      svgSegments.push(`<path d="${d}" pathLength="100" class="sc-wire-white ${isFresh ? 'is-charging' : ''} ${e.isPuzzleTarget ? 'is-gate-feed' : ''}" />`);
      svgSegments.push(`<path d="${d}" pathLength="100" class="sc-wire-spark ${e.isPuzzleTarget ? 'is-gate-feed' : ''}" />`);
    } else if (e.state === 'standby') {
      // One incoming branch of a merge node is read while waiting for sibling branch(es)
      svgSegments.push(`<path d="${d}" pathLength="100" class="sc-wire-standby ${isFresh ? 'is-charging' : ''}" />`);
    }
  }
  const svgDots = layout.spinePoints.map(pt =>
    `<circle cx="${pt.x}" cy="${pt.y}" r="${pt.lit ? 3.2 : 2.2}" class="sc-joint ${pt.lit ? 'lit' : (pt.gate ? 'gate' : 'dim')}" />`
  ).join('');
  // Overload conduit: Chapter 5 anchor → sealed cap core (long ascent into sudden overload)
  svgSegments.push(`<line x1="${layout.cx}" y1="${layout.anchorY5}" x2="${layout.cap.x}" y2="${layout.cap.y}" class="sc-line cap" />`);
  const capBoltsSvg = layout.cap.bolts.map(b => `
    <polyline points="${b.points}" class="scc-bolt-glow" style="animation-delay:${b.delay}s" />
    <polyline points="${b.points}" class="scc-bolt" style="animation-delay:${b.delay}s" />
  `).join('');

  root.innerHTML = `
    <div class="story-fullscreen-root" id="storyFsRoot">
      <!-- Top-Left: Skewed Glowing Return Button -->
      <div class="story-hud-tl">
        <button type="button" class="story-back-para" id="btnStoryExit" title="返回 Re：幻律杯 实时赛况">
          <span class="sbp-inner">←</span>
        </button>
      </div>

      <!-- Top-Center: Minimal Continuous Chapter & Stability Telemetry -->
      <div class="story-hud-tc mono" id="storyHudTelemetry">
        <div class="sht-chapter" id="shtChapterText">${esc(hudLabelForP(initP))}</div>
        <div class="sht-bar-row">
          <span class="sht-k">STABILITY</span>
          <div class="sht-track"><div class="sht-fill" id="shtStabFill" style="width:${initStab}%"></div></div>
          <span class="sht-v" id="shtStabVal">${initStab}%</span>
        </div>
      </div>

      <!-- Top-Right: Small Circular Music Toggle Button (+ Admin Icon) -->
      <div class="story-hud-tr">
        ${isAdmin ? `
          <button type="button" class="story-orb-btn admin-orb" id="btnGoAdminStory" title="编辑剧情档案与密码关卡">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 20h9"></path><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"></path>
            </svg>
          </button>
        ` : ''}
        <button type="button" class="story-orb-btn music-orb ${bgmController.playing ? 'is-playing' : ''}" id="storyMusicOrb" aria-pressed="${bgmController.playing ? 'true' : 'false'}" title="${bgmController.playing ? '暂停背景配乐' : '开启背景配乐'}">
          <span class="orb-ring" aria-hidden="true"></span>
          <svg class="orb-ic-on" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M9 18V5l12-2v13"></path>
            <circle cx="6" cy="18" r="3"></circle>
            <circle cx="18" cy="16" r="3"></circle>
          </svg>
          <svg class="orb-ic-off" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M9 18V5l12-2v13"></path>
            <circle cx="6" cy="18" r="3"></circle>
            <circle cx="18" cy="16" r="3"></circle>
            <line x1="3" y1="3" x2="21" y2="21"></line>
          </svg>
        </button>
      </div>

      <!-- Fullscreen 2D-Draggable Vertical Constellation Stage -->
      <div class="story-constellation-viewport vertical-pan" id="storyTrackViewport">
        ${loading && !data ? `
          <div class="story-center-status mono">SYNCHRONIZING ENCRYPTED ARCHIVE…</div>
        ` : error ? `
          <div class="story-center-status err mono">
            <div>SIGNAL LOST // ${esc(error)}</div>
            <button type="button" class="sgd-btn-ghost" id="btnRetryStory" style="margin-top:14px">重新连接</button>
          </div>
        ` : `
          <div class="story-constellation-stage" id="storyConstellationStage" style="width:${layout.stageW}px;height:${layout.totalH}px">
            <svg class="story-circuit-svg" width="${layout.stageW}" height="${layout.totalH}" viewBox="0 0 ${layout.stageW} ${layout.totalH}" aria-hidden="true">
              ${svgSegments.join('')}
              ${svgDots}
              <g class="scc-bolt-layer">${capBoltsSvg}</g>
            </svg>

            <!-- Overload Cap: sealed Chapter 6+ climax zone -->
            <div class="sc-cap-zone" style="left:${layout.cap.x}px;top:${layout.cap.y}px" data-cap-zone>
              <div class="scc-aura" aria-hidden="true"></div>
              <div class="scc-ring r1" aria-hidden="true"></div>
              <div class="scc-ring r2" aria-hidden="true"></div>
              <div class="scc-core">
                <div class="scc-skew">
                  <div class="scc-content">
                    <div class="scc-kicker mono">CHAPTER ??</div>
                    <div class="scc-title" data-text="信息过载">信息过载</div>
                    <div class="scc-sub mono">INFORMATION OVERLOAD // SEALED</div>
                  </div>
                </div>
              </div>
            </div>

            ${layout.decoHexes.map(dh => `
              <div class="sc-deco-hex" style="left:${dh.x}px;top:${dh.y}px;width:${dh.size}px;height:${dh.size}px" aria-hidden="true"></div>
            `).join('')}
            ${layout.decoParas.map(dp => `
              <div class="sc-deco-para" style="left:${dp.x}px;top:${dp.y}px;width:${dp.w}px;height:${dp.h}px" aria-hidden="true"></div>
            `).join('')}

            <!-- Chapter Anchor Parallelograms (Chapter 1 → Chapter 2 → Chapter 3 → Chapter 4 → ??) -->
            ${layout.anchors.map(a => `
              <button type="button" class="sc-anchor-para state-${a.state}" data-jump-chapter="${a.round}" style="left:${a.x}px;top:${a.y}px;--na:${a.theme.accent};--na2:${a.theme.accent2}">
                <div class="sap-skew">
                  <div class="sap-bg" style="background-image:url('${esc(a.theme.bg)}')"></div>
                  <div class="sap-veil"></div>
                  <div class="sap-content">
                    <div class="sap-kicker mono">${esc(a.theme.chapterLabel)}</div>
                    <div class="sap-name">${esc(a.theme.name)}</div>
                    <div class="sap-stat mono">${a.isChapterGated ? `🔒 需完成 ${esc(a.gateInfo?.code || 'KEY 12')}` : (a.state === 'gate' ? '◈ 含密码关卡' : (a.unlockedCount === 0 ? 'SEALED' : `${a.readCount} / ${a.totalCount} READ`))}</div>
                  </div>
                </div>
              </button>
            `).join('')}

            <!-- Sequential Archive & Puzzle Gate Hexagon Nodes -->
            ${layout.nodes.map(n => {
              const ch = n.chapter;
              const isPuzzle = ch.locked && ch.lockReason === 'puzzle';
              const isPrereq = ch.locked && ch.lockReason === 'prerequisite';
              const isRoundLock = ch.locked && ch.lockReason === 'round';
              const isManual = ch.locked && ch.lockReason === 'manual';

              const isGlitchNode = Boolean(ch.glitchUi || ch.id === 'ch-r1-12');
              const isFreshNode = Boolean(justUnlockedIds && justUnlockedIds.has(ch.id));
              let stateCls = ch.isRead ? 'unlocked is-read' : 'unlocked is-unread';
              let actionAttr = `data-open-chapter="${esc(ch.id)}"`;
              let statusGlyph = ch.isRead ? '✓' : n.seqLabel;
              let statusSub = ch.isRead ? '已读' : (ch.puzzleSolved ? '已解密 · 点击阅读' : '点击阅读');

              if (isPuzzle) {
                stateCls = 'puzzle-gate';
                actionAttr = `data-open-puzzle="${esc(ch.id)}"`;
                statusGlyph = '◈';
                statusSub = `${ch.code} · 汇合密钥`;
              } else if (isPrereq) {
                stateCls = 'locked-prereq';
                const needAct = ch.blockedBy?.needAction || 'read';
                actionAttr = ch.blockedBy
                  ? `data-prereq-gate="${esc(ch.blockedBy.id)}" data-prereq-action="${esc(needAct)}" data-prereq-label="${esc(ch.blockedBy.code)} ${esc(ch.blockedBy.title)}"`
                  : '';
                statusGlyph = '✕';
                statusSub = needAct === 'puzzle' ? '前置未解' : '需解锁前置线索';
              } else if (isManual) {
                stateCls = 'locked-manual';
                actionAttr = `data-locked-msg="${esc(n.theme.chapterLabel)} 档案尚未写入，敬请期待"`;
                statusGlyph = '??';
                statusSub = '未解密';
              }

              const extraCls = `${isGlitchNode ? 'is-clue12-glitch' : ''} ${isFreshNode ? 'is-just-unlocked' : ''}`;

              return `
                <div class="sc-hex-wrap ${stateCls} ${extraCls} lbl-bot" style="left:${n.x}px;top:${n.y}px;--na:${n.theme.accent}">
                  <button type="button" class="sc-hex-node ${stateCls} ${extraCls}" ${actionAttr} aria-label="${esc(ch.code)} ${esc(ch.title)}">
                    ${isPuzzle ? '<span class="sc-hex-orbit" aria-hidden="true"></span>' : ''}
                    ${isGlitchNode ? '<span class="sc-glitch-echo e1" aria-hidden="true"></span><span class="sc-glitch-echo e2" aria-hidden="true"></span>' : ''}
                    <span class="sc-hex-shell">
                      <span class="sc-hex-bg" style="background-image:url('${esc(n.theme.bg)}')"></span>
                      <span class="sc-hex-inner">
                        <span class="sc-hex-glyph mono">${esc(statusGlyph)}</span>
                        <span class="sc-hex-code mono">${esc(ch.code)}</span>
                      </span>
                    </span>
                  </button>
                  <div class="sc-hex-label">
                    <div class="shl-title" ${isGlitchNode ? `data-text="${esc(ch.title)}"` : ''}>${esc(ch.title)}</div>
                    <div class="shl-sub mono">${esc(statusSub)}</div>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `}
      </div>

      <!-- Bottom-Center: Skewed Trapezoid Chapter Dock -->
      <div class="story-bottom-dock">
        <div class="sbd-trapezoid">
          ${ORDERED_THEMES.map((t, idx) => `
            <button type="button" class="sbd-ch-btn ${initP <= 4.62 && Math.round(initP) === idx ? 'active' : ''}" data-dock-chapter="${t.round}">
              <span class="mono">CH.${t.round}</span>
            </button>
          `).join('')}
          <button type="button" class="sbd-ch-btn cap ${initP > 4.62 ? 'active' : ''}" data-dock-chapter="6">
            <span class="mono">CH.??</span>
          </button>
        </div>
        <div class="sbd-hint mono">⇧ 向上推进 C1 → C5 · 拖拽画面 / 滚轮移动</div>
      </div>

      <!-- Translucent Cinema Reader Overlay -->
      ${activeChapter ? renderCinemaReaderOverlay(activeChapter, chapters) : ''}
    </div>
  `;

  // -------------------------------------------------------------------------
  // Silky 60fps 2D Camera Panning + Kinetic Inertia + Touch Drag Engine
  // -------------------------------------------------------------------------
  const viewport = root.querySelector('#storyTrackViewport');
  const stageEl = root.querySelector('#storyConstellationStage');
  const chTextEl = root.querySelector('#shtChapterText');
  const stabFillEl = root.querySelector('#shtStabFill');
  const stabValEl = root.querySelector('#shtStabVal');
  const dockBtns = [...root.querySelectorAll('[data-dock-chapter]')];

  let suppressClickUntil = 0;

  const getBounds = () => {
    const curW = viewport?.clientWidth || window.innerWidth || 1280;
    const curH = viewport?.clientHeight || window.innerHeight || 800;
    const maxX = Math.max(0, layout.stageW - curW);
    const maxY = Math.max(0, layout.totalH - curH);
    const centerX = Math.max(0, layout.cx - curW * 0.5);
    return { curW, curH, minX: 0, maxX, minY: 0, maxY, centerX };
  };

  // Piecewise-linear bottom-up progress mapping across dynamic chapter heights
  const centerYForP = (p, curH) => {
    const pp = clamp(p, 0, MAX_PROGRESS);
    if (pp <= 4) {
      const idx = Math.min(3, Math.floor(pp));
      const frac = pp - idx;
      return lerp(layout.anchorYs[idx + 1], layout.anchorYs[idx + 2], frac);
    }
    const topCenter = curH * 0.5;
    return layout.anchorY5 - (pp - 4) * Math.max(1, layout.anchorY5 - topCenter);
  };
  const pForCenterY = (centerY, curH) => {
    if (centerY >= layout.anchorYs[1]) return 0;
    for (let r = 1; r <= 4; r++) {
      const yLow = layout.anchorYs[r];
      const yHigh = layout.anchorYs[r + 1];
      if (centerY <= yLow && centerY >= yHigh) {
        return (r - 1) + (yLow - centerY) / Math.max(1, yLow - yHigh);
      }
    }
    const topCenter = curH * 0.5;
    return clamp(4 + (layout.anchorY5 - centerY) / Math.max(1, layout.anchorY5 - topCenter), 4, MAX_PROGRESS);
  };

  const b0 = getBounds();
  const cam = {
    x: b0.centerX,
    y: clamp(centerYForP(initP, b0.curH) - b0.curH * 0.5, b0.minY, b0.maxY),
    vx: 0,
    vy: 0,
    targetX: null,
    targetY: null,
    dragging: false,
    pointerId: null,
    lastClientX: 0,
    lastClientY: 0,
    dragDist: 0,
    rafId: 0,
  };

  const applyCamera = () => {
    if (!stageEl) return;
    const b = getBounds();
    cam.x = clamp(cam.x, b.minX, b.maxX);
    cam.y = clamp(cam.y, b.minY, b.maxY);

    stageEl.style.transform = `translate3d(${-cam.x.toFixed(1)}px, ${-cam.y.toFixed(1)}px, 0)`;

    const centerY = cam.y + b.curH * 0.5;
    const p = pForCenterY(centerY, b.curH);
    savedProgress = p;
    stageEngine.panX = cam.x - b.centerX;
    stageEngine.panY = cam.y;
    if (!activeChapter) {
      stageEngine.scrollProgress = p;
    }

    const inCap = p > 4.62;
    const nearestIdx = inCap ? 5 : clamp(Math.round(p), 0, 4);
    const g = getContinuousGlitch(p);
    const stab = Math.max(0, Math.min(100, Math.round((1 - g * 0.94) * 100)));

    if (chTextEl) chTextEl.textContent = hudLabelForP(p);
    if (stabFillEl) {
      stabFillEl.style.width = `${stab}%`;
      stabFillEl.className = `sht-fill ${stab <= 25 ? 'crit' : (stab <= 55 ? 'warn' : '')}`;
    }
    if (stabValEl) stabValEl.textContent = `${stab}%`;
    dockBtns.forEach((btn, i) => btn.classList.toggle('active', i === nearestIdx));
  };

  const glideToChapter = (roundNo) => {
    const b = getBounds();
    const p = clamp(Number(roundNo) - 1, 0, MAX_PROGRESS);
    cam.vx = 0;
    cam.vy = 0;
    cam.targetX = b.centerX;
    cam.targetY = clamp(centerYForP(p, b.curH) - b.curH * 0.5, b.minY, b.maxY);
  };

  const tickCamera = () => {
    cam.rafId = requestAnimationFrame(tickCamera);
    if (!stageEl) return;
    let moved = false;

    if (!cam.dragging) {
      if (cam.targetX !== null || cam.targetY !== null) {
        const dx = (cam.targetX ?? cam.x) - cam.x;
        const dy = (cam.targetY ?? cam.y) - cam.y;
        cam.x += dx * 0.14;
        cam.y += dy * 0.14;
        moved = true;
        if (Math.abs(dx) < 0.6 && Math.abs(dy) < 0.6) {
          if (cam.targetX !== null) cam.x = cam.targetX;
          if (cam.targetY !== null) cam.y = cam.targetY;
          cam.targetX = null;
          cam.targetY = null;
        }
      } else if (Math.abs(cam.vx) > 0.15 || Math.abs(cam.vy) > 0.15) {
        cam.x += cam.vx;
        cam.y += cam.vy;
        cam.vx *= 0.915;
        cam.vy *= 0.915;
        moved = true;
      }
    }

    if (moved) applyCamera();
  };

  if (viewport && stageEl) {
    applyCamera();
    cam.rafId = requestAnimationFrame(tickCamera);

    const onWheel = (e) => {
      if (activeChapter || document.getElementById('storyPuzzleModal')) return;
      e.preventDefault();
      cam.targetX = null;
      cam.targetY = null;
      cam.x += e.deltaX * 0.85;
      cam.y += e.deltaY * 1.05;
      cam.vx = e.deltaX * 0.12;
      cam.vy = e.deltaY * 0.16;
      applyCamera();
    };

    const onPointerDown = (e) => {
      if (activeChapter || document.getElementById('storyPuzzleModal')) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      cam.dragging = true;
      cam.pointerId = e.pointerId;
      cam.lastClientX = e.clientX;
      cam.lastClientY = e.clientY;
      cam.dragDist = 0;
      cam.vx = 0;
      cam.vy = 0;
      cam.targetX = null;
      cam.targetY = null;
      viewport.classList.add('is-dragging');
    };

    const onPointerMove = (e) => {
      if (!cam.dragging || e.pointerId !== cam.pointerId) return;
      const dx = e.clientX - cam.lastClientX;
      const dy = e.clientY - cam.lastClientY;
      cam.lastClientX = e.clientX;
      cam.lastClientY = e.clientY;
      cam.dragDist += Math.hypot(dx, dy);

      // Move stage directly with finger/cursor!
      cam.x -= dx;
      cam.y -= dy;
      cam.vx = cam.vx * 0.45 + (-dx) * 0.55;
      cam.vy = cam.vy * 0.45 + (-dy) * 0.55;
      applyCamera();
    };

    const onPointerUp = (e) => {
      if (!cam.dragging || e.pointerId !== cam.pointerId) return;
      cam.dragging = false;
      cam.pointerId = null;
      viewport.classList.remove('is-dragging');
      if (cam.dragDist > 8) {
        suppressClickUntil = Date.now() + 260;
      }
    };

    viewport.addEventListener('wheel', onWheel, { passive: false });
    viewport.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);

    activeCameraCleanup = () => {
      if (cam.rafId) cancelAnimationFrame(cam.rafId);
      viewport.removeEventListener('wheel', onWheel);
      viewport.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    };
  }

  const guardTap = (fn) => (e) => {
    if (Date.now() < suppressClickUntil) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    fn(e);
  };

  // Top-left Exit back to Scoreboard
  root.querySelector('#btnStoryExit')?.addEventListener('click', () => {
    handlers.onExitStory?.();
  });

  // Top-right Circular Music Button
  root.querySelector('#storyMusicOrb')?.addEventListener('click', async () => {
    try {
      await toggleBgmPlayback();
    } catch (err) {
      handlers.onToast?.(`请再次点击圆形音乐按钮以启动配乐：${err.message}`, 'info');
    }
  });

  // Top-right Admin shortcut
  root.querySelector('#btnGoAdminStory')?.addEventListener('click', () => {
    handlers.onOpenAdminStory?.();
  });

  // Retry button
  root.querySelector('#btnRetryStory')?.addEventListener('click', () => {
    handlers.onReloadStory?.();
  });

  // Chapter Dock & Anchor quick-glide
  root.querySelectorAll('[data-dock-chapter], [data-jump-chapter]').forEach(btn => {
    btn.addEventListener('click', guardTap(() => {
      const r = Number(btn.dataset.dockChapter || btn.dataset.jumpChapter || 1);
      glideToChapter(r);
    }));
  });

  // Open unlocked Archive Node
  root.querySelectorAll('[data-open-chapter]').forEach(btn => {
    btn.addEventListener('click', guardTap(() => {
      handlers.onOpenChapter?.(btn.dataset.openChapter);
    }));
  });

  // Open Active Server-Side Puzzle Gate
  root.querySelectorAll('[data-open-puzzle]').forEach(btn => {
    btn.addEventListener('click', guardTap(() => {
      const ch = chapters.find(c => c.id === btn.dataset.openPuzzle);
      if (!ch) return;
      openPuzzleTerminalOverlay(ch, {
        onUnlock: handlers.onUnlockChapter,
        onUnlockedSuccess: (freshData, unlockedId) => {
          handlers.onStoryUnlocked?.(freshData, unlockedId);
        },
      });
    }));
  });

  // Prerequisite-locked node -> guide user to read unread parent OR solve blocking puzzle gate
  root.querySelectorAll('[data-prereq-gate]').forEach(btn => {
    btn.addEventListener('click', guardTap(() => {
      const gateId = btn.dataset.prereqGate;
      const needAct = btn.dataset.prereqAction || 'read';
      const gateLabel = btn.dataset.prereqLabel || '前置档案';
      const gateCh = chapters.find(c => c.id === gateId);
      if (needAct === 'puzzle') {
        handlers.onToast?.(`请先解开前置密码关卡「${gateLabel}」`, 'info');
        if (gateCh) {
          glideToChapter(gateCh.round);
          setTimeout(() => {
            openPuzzleTerminalOverlay(gateCh, {
              onUnlock: handlers.onUnlockChapter,
              onUnlockedSuccess: (freshData, unlockedId) => {
                handlers.onStoryUnlocked?.(freshData, unlockedId);
              },
            });
          }, 360);
        }
      } else {
        handlers.onToast?.(`请先阅读完前置档案「${gateLabel}」，才能继续解锁此节点`, 'info');
        if (gateCh && !gateCh.locked) {
          glideToChapter(gateCh.round);
        }
      }
    }));
  });

  // Overload cap (reserved climax zone)
  root.querySelector('[data-cap-zone]')?.addEventListener('click', guardTap(() => {
    handlers.onToast?.('信息过载 · 后续高潮篇章档案仍处于封锁状态', 'info');
  }));

  // Reader: mark current document as read (and optionally jump straight to a child node)
  root.querySelectorAll('[data-mark-read]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const cid = btn.dataset.markRead;
      const openNextId = btn.dataset.openNext || null;
      btn.disabled = true;
      await handlers.onMarkChapterRead?.(cid, { openNextId });
    });
  });

  // Round-locked / Manual-sealed node notice
  root.querySelectorAll('[data-locked-msg]').forEach(btn => {
    btn.addEventListener('click', guardTap(() => {
      handlers.onToast?.(btn.dataset.lockedMsg, 'info');
    }));
  });

  // Reader Overlay Controls
  root.querySelector('#btnCloseReader')?.addEventListener('click', () => {
    handlers.onOpenChapter?.(null);
  });
  root.querySelector('#storyReaderBackdrop')?.addEventListener('click', (e) => {
    if (e.target.id === 'storyReaderBackdrop') handlers.onOpenChapter?.(null);
  });

  // Clickable redacted spoiler text
  root.querySelectorAll('.story-redact').forEach(el => {
    const rev = () => el.classList.toggle('revealed');
    el.addEventListener('click', rev);
    el.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); rev(); }
    });
  });

  // Lightbox for CG images
  root.querySelectorAll('[data-cg-zoom]').forEach(btn => {
    btn.addEventListener('click', () => {
      openCgLightbox(btn.dataset.cgZoom, btn.dataset.cgCaption || '');
    });
  });
}

function renderCinemaReaderOverlay(chapter, allChapters) {
  const theme = getRoundTheme(chapter.round);
  const isGlitchSheet = Boolean(chapter.glitchUi || chapter.id === 'ch-r1-12');
  const directChildren = allChapters.filter(c => Array.isArray(c.parentIds) && c.parentIds.includes(chapter.id));
  const bustImg = (u) => (typeof u === 'string' && u.includes('clue-08-xuyincheng.jpg') && !u.includes('?v=')) ? `${u}?v=20261213h` : u;
  const images = (Array.isArray(chapter.images) ? chapter.images : []).map(img => ({ ...img, url: bustImg(img.url) }));
  const isHeroCg = images.length === 1;
  const isDocStack = images.length >= 2;

  return `
    <div class="story-cinema-overlay" id="storyReaderBackdrop">
      <article class="story-reader-sheet ${isGlitchSheet ? 'clue12-glitch-sheet' : ''}" style="--st-accent:${theme.accent};--st-accent2:${theme.accent2}">
        <div class="sgd-corner tl"></div><div class="sgd-corner tr"></div>
        <div class="sgd-corner bl"></div><div class="sgd-corner br"></div>
        ${isGlitchSheet ? '<div class="c12-scan-fx" aria-hidden="true"></div><div class="c12-tear-bar b1" aria-hidden="true"></div><div class="c12-tear-bar b2" aria-hidden="true"></div>' : ''}

        <header class="sro-head">
          <div>
            <div class="sro-kicker mono">
              <span>${esc(theme.chapterLabel)}</span>
              <span class="sgd-sep">//</span>
              <span>${esc(chapter.code)}</span>
              ${chapter.isRead ? '<span class="sro-solved">✓ SYNCED</span>' : '<span class="sro-solved">✦ VIEWING · AUTO-UNLOCK</span>'}
              ${chapter.puzzleSolved ? '<span class="sro-solved">◈ DECRYPTED</span>' : ''}
            </div>
            <h2 class="sro-title ${isGlitchSheet ? 'glitch-title-text' : ''}" data-text="${esc(chapter.title)}">${esc(chapter.title)}</h2>
            ${chapter.subtitle ? `<div class="sro-sub">${esc(chapter.subtitle)}</div>` : ''}
          </div>
          <button type="button" class="sgd-close" id="btnCloseReader" title="返回节点星图">✕</button>
        </header>

        <div class="sro-scroll-body">
          ${isHeroCg ? `
            <figure class="sr-hero-cg">
              <button type="button" class="sr-cg-btn" data-cg-zoom="${esc(images[0].url)}" data-cg-caption="${esc(images[0].caption || chapter.title)}">
                <img src="${esc(images[0].url)}" alt="${esc(images[0].caption || chapter.title)}">
              </button>
              ${images[0].caption ? `<figcaption>${esc(images[0].caption)} · 点击查看大图</figcaption>` : ''}
            </figure>
          ` : ''}

          ${formatStoryContent(chapter.content)}

          ${isDocStack ? `
            <div class="sr-gallery doc-stack">
              ${images.map(img => `
                <figure class="sr-cg-card doc-page-card">
                  <button type="button" class="sr-cg-btn" data-cg-zoom="${esc(img.url)}" data-cg-caption="${esc(img.caption || chapter.title)}">
                    <img src="${esc(img.url)}" alt="${esc(img.caption || chapter.title)}" loading="lazy">
                  </button>
                  ${img.caption ? `<figcaption>${esc(img.caption)} · 点击高清放大</figcaption>` : ''}
                </figure>
              `).join('')}
            </div>
          ` : ''}
        </div>

        <footer class="sro-foot">
          <span class="sro-solved mono">
            ${chapter.gatesChapter ? '✓ 已解锁第二章通道' : '✓ 查阅即自动解锁下游'}
          </span>
          <div class="sro-branch-btns">
            ${directChildren.map(child => {
              if (!child.locked) {
                return `<button type="button" class="sro-step-btn" data-open-chapter="${esc(child.id)}">${esc(child.code)} · ${esc(child.title)} ↑</button>`;
              }
              if (child.lockReason === 'puzzle') {
                return `<button type="button" class="sro-step-btn gate" data-open-puzzle="${esc(child.id)}">◈ 解谜 ${esc(child.code)} ↑</button>`;
              }
              return `<span class="sro-sealed mono">${esc(child.code)} · 需汇合前置</span>`;
            }).join('')}
          </div>
        </footer>
      </article>
    </div>
  `;
}
