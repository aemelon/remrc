/**
 * Re：幻律杯 (MIRAGE RHYTHM CUP) — Fullscreen Immersive Crystalline Lattice Story Map
 * Inspired by Phigros Chapter 8 / Arcaea / Cytus II:
 *  - Fullscreen 100vw × 100vh game-engine canvas (zero industrial web cards or header chrome)
 *  - Continuous horizontal gliding across Chapter 1 (R1) → Chapter 2 (R2) → Chapter 3 (R3) → Chapter 4 (R4) → Chapter ?? (R5)
 *  - Real-time sky crossfade + equilateral triangular tessellation lattice + smoothly escalating Glitch Engine
 *  - Skewed Parallelogram Chapter Anchors + Luminous Hexagonal Sequential Archive & Puzzle Nodes + Glowing Circuit Lines
 *  - Floating circular minimal Music toggle button + Bottom skewed trapezoid Chapter Dock
 *  - 100% Server-Side F12-proof Puzzle Decryption & Sequential Gating
 */

const ROUND_THEMES = {
  1: {
    round: 1,
    code: 'R1',
    chapterNo: '01',
    chapterLabel: 'CHAPTER 1',
    name: '晴海基准',
    sceneLabel: 'CHAPTER 01 // AZURE HORIZON',
    stability: 94,
    glitch: 0.05,
    bg: './assets/story/bg-r1.jpg',
    accent: '#7dd3fc',
    accent2: '#5eead4',
    statusText: '观测基准层',
  },
  2: {
    round: 2,
    code: 'R2',
    chapterNo: '02',
    chapterLabel: 'CHAPTER 2',
    name: '星灯漂移',
    sceneLabel: 'CHAPTER 02 // LANTERN DRIFT',
    stability: 71,
    glitch: 0.30,
    bg: './assets/story/bg-r2.jpg',
    accent: '#93c5fd',
    accent2: '#c4b5fd',
    statusText: '相位漂移层',
  },
  3: {
    round: 3,
    code: 'R3',
    chapterNo: '03',
    chapterLabel: 'CHAPTER 3',
    name: '倒悬撕裂',
    sceneLabel: 'CHAPTER 03 // INVERTED DUSK',
    stability: 42,
    glitch: 0.64,
    bg: './assets/story/bg-r3.jpg',
    accent: '#fbbf24',
    accent2: '#f472b6',
    statusText: '边界撕裂层',
  },
  4: {
    round: 4,
    code: 'R4',
    chapterNo: '04',
    chapterLabel: 'CHAPTER 4',
    name: '星云坍缩',
    sceneLabel: 'CHAPTER 04 // NEBULA COLLAPSE',
    stability: 13,
    glitch: 0.93,
    bg: './assets/story/bg-r4.jpg',
    accent: '#fb7185',
    accent2: '#c084fc',
    statusText: '坍缩临界层',
  },
  5: {
    round: 5,
    code: 'R5',
    chapterNo: '??',
    chapterLabel: 'CHAPTER ??',
    name: '绝密封存',
    sceneLabel: 'CHAPTER ?? // SINGULARITY',
    stability: 0,
    glitch: 1.0,
    bg: './assets/story/bg-r5.jpg',
    accent: '#f43f5e',
    accent2: '#7dd3fc',
    statusText: '奇点静默层',
  },
};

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
// Continuous Dual-Layer Sky Crossfade + Triangular Lattice + Escalating Glitch Canvas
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
  scrollX: 0,
  glitchOverride: null,    // Optional chapter-specific override while reading
  reducedMotion: false,
  lastFrameMs: 0,
  burstUntil: 0,
  burstStrength: 0,
  onResize: null,
  shimmerSeeds: [],
};

function preloadStageImages() {
  if (stageEngine.images.length) return;
  stageEngine.images = ORDERED_THEMES.map(t => {
    const img = new Image();
    img.decoding = 'async';
    img.src = t.bg;
    return img;
  });
  // Pre-seed deterministic shimmer triangles for crystalline glass reflections
  stageEngine.shimmerSeeds = [];
  for (let i = 0; i < 42; i++) {
    stageEngine.shimmerSeeds.push({
      col: (i * 7 + 3) % 34,
      row: (i * 5 + 1) % 14,
      up: i % 2 === 0,
      phase: i * 1.13,
      speed: 0.45 + (i % 7) * 0.14,
      bright: i % 5 === 0 ? 0.16 : 0.08,
    });
  }
}

function drawCoverImage(ctx, img, w, h, ox = 0, oy = 0, scale = 1.05) {
  if (!img || !img.complete || !img.naturalWidth) return;
  const iw = img.naturalWidth;
  const ih = img.naturalHeight;
  const s = Math.max(w / iw, h / ih) * scale;
  const dw = iw * s;
  const dh = ih * s;
  ctx.drawImage(img, (w - dw) * 0.5 + ox, (h - dh) * 0.5 + oy, dw, dh);
}

function drawTriangularLattice(ctx, w, h, scrollX, nowSec, glitch) {
  // Equilateral triangular tessellation matching the reference screenshot!
  const side = Math.max(46, Math.min(72, Math.round(w / 20)));
  const triH = side * 0.8660254;
  const shiftX = -((scrollX * 0.24) % side);
  const cols = Math.ceil(w / side) + 3;
  const rows = Math.ceil(h / triH) + 2;

  ctx.save();
  // Soft luminous lattice grid lines
  const lineAlpha = 0.13 + glitch * 0.07;
  ctx.strokeStyle = glitch > 0.65
    ? `rgba(218, 198, 255, ${lineAlpha.toFixed(3)})`
    : `rgba(195, 232, 255, ${lineAlpha.toFixed(3)})`;
  ctx.lineWidth = 0.85;
  ctx.beginPath();

  // Horizontal lattice lines
  for (let r = 0; r <= rows; r++) {
    const y = r * triH;
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
  }
  // 60-degree & 120-degree diagonals
  const spanY = rows * triH;
  const dxDiag = spanY / 1.7320508;
  for (let c = -rows - 2; c <= cols + rows + 2; c++) {
    const x0 = shiftX + c * side;
    ctx.moveTo(x0, 0);
    ctx.lineTo(x0 + dxDiag, spanY);
    ctx.moveTo(x0, 0);
    ctx.lineTo(x0 - dxDiag, spanY);
  }
  ctx.stroke();

  // Shimmering translucent crystalline triangle facets (like the reference image!)
  for (let i = 0; i < stageEngine.shimmerSeeds.length; i++) {
    const s = stageEngine.shimmerSeeds[i];
    const pulse = 0.5 + 0.5 * Math.sin(nowSec * s.speed + s.phase);
    const alpha = s.bright * pulse * (0.6 + glitch * 0.7);
    if (alpha < 0.015) continue;

    const r = s.row % rows;
    const baseCol = (s.col - Math.floor((scrollX * 0.24) / side)) % (cols + 2);
    const cIdx = baseCol < -1 ? baseCol + cols + 2 : baseCol;
    const rowOffset = (r % 2) * (side * 0.5);
    const x = shiftX + cIdx * side + rowOffset;
    const y = r * triH;

    // Occasional crimson/cyan corrupted glass shard when glitch is high
    const corrupted = glitch > 0.52 && (i % 6 === 0) && pulse > 0.7;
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
  const idx0 = clamp(Math.floor(p), 0, ORDERED_THEMES.length - 1);
  const idx1 = clamp(idx0 + 1, 0, ORDERED_THEMES.length - 1);
  const frac = clamp(p - idx0, 0, 1);
  return lerp(ORDERED_THEMES[idx0].glitch, ORDERED_THEMES[idx1].glitch, frac);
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
    if (now - stageEngine.lastFrameMs < 30) return; // ~33fps crisp & battery friendly
    stageEngine.lastFrameMs = now;

    const c = stageEngine.ctx;
    const cv = stageEngine.canvas;
    const w = cv.width;
    const h = cv.height;
    const nowSec = now * 0.001;

    stageEngine.smoothProgress += (stageEngine.scrollProgress - stageEngine.smoothProgress) * 0.14;
    const p = clamp(stageEngine.smoothProgress, 0, ORDERED_THEMES.length - 1);
    const rawG = getContinuousGlitch(p);
    const g = stageEngine.reducedMotion ? rawG * 0.30 : rawG;

    // Trigger organic glitch surges proportional to collapse depth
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
    const activeG = Math.min(1.3, g + burst * g * 0.90);

    // 1. Deep dark base
    c.globalCompositeOperation = 'source-over';
    c.globalAlpha = 1;
    c.fillStyle = '#040812';
    c.fillRect(0, 0, w, h);

    // 2. Continuous crossfade between adjacent PV Sky/Starry backgrounds!
    const idx0 = clamp(Math.floor(p), 0, stageEngine.images.length - 1);
    const idx1 = clamp(idx0 + 1, 0, stageEngine.images.length - 1);
    const frac = clamp(p - idx0, 0, 1);

    const swayX = Math.sin(nowSec * 0.28) * 10 - (p * 18) + (activeG > 0.55 ? (Math.random() - 0.5) * activeG * 8 : 0);
    const swayY = Math.cos(nowSec * 0.22) * 6 + (activeG > 0.68 ? (Math.random() - 0.5) * activeG * 5 : 0);
    const zoom = 1.07 + Math.sin(nowSec * 0.18) * 0.015;

    const img0 = stageEngine.images[idx0];
    const img1 = stageEngine.images[idx1];
    if (img0) drawCoverImage(c, img0, w, h, swayX, swayY, zoom);
    if (img1 && idx1 !== idx0 && frac > 0.005) {
      c.save();
      c.globalAlpha = frac;
      drawCoverImage(c, img1, w, h, swayX, swayY, zoom);
      c.restore();
    }

    // 3. Atmospheric moody cinema grade (cool cyan-slate on Ch.1-2 -> deep abyssal crimson-violet on Ch.3-4)
    const grad = c.createLinearGradient(0, 0, 0, h);
    if (p < 1.6) {
      const a = 0.48 + rawG * 0.18;
      grad.addColorStop(0, `rgba(4, 14, 28, ${(a * 0.92).toFixed(3)})`);
      grad.addColorStop(0.5, `rgba(6, 18, 34, ${(a * 0.72).toFixed(3)})`);
      grad.addColorStop(1, `rgba(3, 9, 20, ${(a + 0.16).toFixed(3)})`);
    } else {
      const a = 0.54 + rawG * 0.22;
      grad.addColorStop(0, `rgba(14, 6, 26, ${(a * 0.92).toFixed(3)})`);
      grad.addColorStop(0.5, `rgba(10, 7, 22, ${(a * 0.76).toFixed(3)})`);
      grad.addColorStop(1, `rgba(6, 3, 14, ${(a + 0.18).toFixed(3)})`);
    }
    c.fillStyle = grad;
    c.fillRect(0, 0, w, h);

    // 4. Equilateral Triangular Tessellation Lattice (matching reference image!)
    drawTriangularLattice(c, w, h, stageEngine.scrollX, nowSec, rawG);

    // 5. Escalating Glitch Slices (tears sky + lattice simultaneously!)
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

    // 6. Chromatic aberration ghost split (Chapter 2 -> 4)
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

    // 7. Corrupted noise bars & abyssal crimson static flash (Chapter 3 -> 4+)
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
    updateBgmTension(rawG);
  };

  stageEngine.rafId = requestAnimationFrame(renderLoop);
}

// ---------------------------------------------------------------------------
// Minimal Circular-Button BGM Controller ("Abyssal Threshold" Seamless Loop)
// ---------------------------------------------------------------------------
const bgmController = {
  audio: null,
  ctx: null,
  filterNode: null,
  playing: false,
  volume: 0.68,
};

function ensureBgmAudio() {
  if (bgmController.audio) return bgmController.audio;
  const audio = new Audio('./assets/story/mirage_archive_bgm.mp3?v=20261213b');
  audio.loop = true;
  audio.preload = 'auto';
  audio.volume = bgmController.volume;
  audio.addEventListener('play', () => {
    bgmController.playing = true;
    syncMusicOrbUi();
  });
  audio.addEventListener('pause', () => {
    bgmController.playing = false;
    syncMusicOrbUi();
  });
  bgmController.audio = audio;
  return audio;
}

function attachWebAudioFilter(audio) {
  if (bgmController.ctx) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const src = ctx.createMediaElementSource(audio);
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 6500;
    filter.Q.value = 0.8;
    src.connect(filter);
    filter.connect(ctx.destination);
    bgmController.ctx = ctx;
    bgmController.filterNode = filter;
  } catch (_) {}
}

function updateBgmTension(glitchVal) {
  if (!bgmController.filterNode || !bgmController.ctx) return;
  const g = clamp(Number(glitchVal || 0), 0, 1);
  // Subtle oppressive acoustic darkening as glitch deepens
  const hz = 6800 - g * g * 3900;
  try {
    bgmController.filterNode.frequency.setTargetAtTime(hz, bgmController.ctx.currentTime, 0.35);
  } catch (_) {}
}

async function toggleBgmPlayback() {
  const audio = ensureBgmAudio();
  if (bgmController.playing) {
    audio.pause();
    return false;
  }
  attachWebAudioFilter(audio);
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
// Geometric Constellation Layout Generator (Parallelograms + Hexagons + Circuit Lines)
// ---------------------------------------------------------------------------
function buildConstellationLayout(chapters, vw) {
  const isCompact = vw < 760;
  const SECTOR_W = isCompact ? 560 : 820;
  const PAD_X = Math.max(isCompact ? 170 : 280, Math.round(vw * 0.36));
  const STAGE_H = isCompact ? 460 : 540;
  const CY = Math.round(STAGE_H * 0.50);

  const anchors = [];
  const nodes = [];
  const spinePoints = [];
  const decoHexes = [];
  const decoParas = [];
  const decoLines = [];

  let seqNo = 0;

  for (let r = 1; r <= 5; r++) {
    const theme = getRoundTheme(r);
    const ax = PAD_X + (r - 1) * SECTOR_W;
    const ay = CY;
    const rChs = chapters.filter(c => Number(c.round) === r);
    const unlockedInR = rChs.filter(c => !c.locked).length;
    const hasPuzzleGate = rChs.some(c => c.locked && c.lockReason === 'puzzle');
    const allLocked = rChs.length > 0 && unlockedInR === 0;
    const anchorState = hasPuzzleGate ? 'gate' : (unlockedInR > 0 ? 'lit' : 'dim');

    const anchor = {
      kind: 'anchor',
      round: r,
      x: ax,
      y: ay,
      theme,
      state: anchorState,
      unlockedCount: unlockedInR,
      totalCount: rChs.length,
      allLocked,
    };
    anchors.push(anchor);
    spinePoints.push({ x: ax, y: ay, lit: unlockedInR > 0 || r === 1, gate: false });

    // Ambient decorative dark hexagons & parallelograms above/below each chapter anchor (reference aesthetic!)
    const decoOffsets = [
      { dx: -95, dy: -145, size: 42 },
      { dx: 18, dy: -185, size: 50 },
      { dx: -135, dy: 138, size: 46 },
      { dx: 82, dy: 162, size: 38 },
    ];
    for (const d of decoOffsets) {
      decoHexes.push({ x: ax + d.dx, y: ay + d.dy, size: d.size });
      decoLines.push({ x1: ax, y1: ay, x2: ax + d.dx, y2: ay + d.dy });
    }
    decoParas.push({ x: ax - 150, y: ay + 150, w: 120, h: 58 });
    decoParas.push({ x: ax + 110, y: ay - 175, w: 112, h: 54 });

    // Sequential Archive / Puzzle Hexagon Nodes branching cleanly between Chapter r and Chapter r+1
    const count = rChs.length;
    const startOffset = isCompact ? 155 : 210;
    const endOffset = r < 5 ? (SECTOR_W - (isCompact ? 155 : 210)) : (isCompact ? 240 : 340);
    const wavePattern = count === 1 ? [0] : [-1, 1, -0.75, 0.85, -1, 1];
    const ampY = isCompact ? 82 : 106;

    for (let i = 0; i < count; i++) {
      seqNo++;
      const ch = rChs[i];
      const frac = count === 1 ? 0.5 : (i / (count - 1));
      const nx = Math.round(ax + lerp(startOffset, endOffset, count === 1 ? 0.45 : frac));
      const wave = wavePattern[i % wavePattern.length];
      const ny = Math.round(CY + wave * ampY);

      nodes.push({
        kind: 'chapter',
        seqNo,
        seqLabel: String(seqNo).padStart(2, '0'),
        x: nx,
        y: ny,
        above: ny <= CY,
        chapter: ch,
        theme,
      });

      const isGate = ch.locked && ch.lockReason === 'puzzle';
      spinePoints.push({ x: nx, y: ny, lit: !ch.locked, gate: isGate });
    }
  }

  const totalW = PAD_X * 2 + 4 * SECTOR_W + (isCompact ? 200 : 280);
  return { totalW, stageH: STAGE_H, padX: PAD_X, sectorW: SECTOR_W, anchors, nodes, spinePoints, decoHexes, decoParas, decoLines };
}

// ---------------------------------------------------------------------------
// Minimal Translucent Decryption Terminal Overlay (Server-Side Verified!)
// ---------------------------------------------------------------------------
function openPuzzleTerminalOverlay(chapter, { onUnlock, onUnlockedSuccess }) {
  document.getElementById('storyPuzzleModal')?.remove();
  const theme = getRoundTheme(chapter.round);
  const backdrop = document.createElement('div');
  backdrop.id = 'storyPuzzleModal';
  backdrop.className = 'story-cinema-overlay';
  backdrop.innerHTML = `
    <div class="story-geo-dialog" role="dialog" aria-modal="true" style="--st-accent:${theme.accent};--st-accent2:${theme.accent2}">
      <div class="sgd-corner tl"></div><div class="sgd-corner tr"></div>
      <div class="sgd-corner bl"></div><div class="sgd-corner br"></div>

      <div class="sgd-top mono">
        <span><i class="sgd-pulse-dot"></i> ENCRYPTED NODE // SERVER VERIFICATION</span>
        <button type="button" class="sgd-close" id="btnClosePuzzle" aria-label="关闭">✕</button>
      </div>

      <div class="sgd-body">
        <div class="sgd-meta mono">
          <span>${esc(theme.chapterLabel)} · R${chapter.round}</span>
          <span class="sgd-sep">/</span>
          <span class="sgd-code">${esc(chapter.code)}</span>
          <span class="sgd-shield">🛡 服务端防 F12 校验</span>
        </div>
        <h3 class="sgd-title">${esc(chapter.title)}</h3>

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
      }, 620);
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
// Main Fullscreen Immersive Story Constellation Renderer
// ---------------------------------------------------------------------------
let savedScrollProgress = 0;

export function renderStoryArchive(root, storyState, session, handlers) {
  const { loading, error, data, activeChapterId } = storyState;
  const chapters = data?.chapters || [];
  const activeChapter = activeChapterId ? chapters.find(c => c.id === activeChapterId && !c.locked) : null;
  const isAdmin = session?.user?.role === 'admin';

  // Enter fullscreen immersive game mode
  document.body.classList.add('story-mode-active', 'story-immersive-fullscreen');
  ensureStageCanvas();

  if (activeChapter) {
    stageEngine.glitchOverride = activeChapter.glitchOverride ?? null;
    stageEngine.scrollProgress = Math.max(0, Math.min(4, Number(activeChapter.round || 1) - 1));
  } else {
    stageEngine.glitchOverride = null;
  }

  const vw = window.innerWidth || 1280;
  const layout = buildConstellationLayout(chapters, vw);
  const initP = clamp(savedScrollProgress, 0, 4);
  const initTheme = getRoundTheme(Math.round(initP) + 1);
  const initGlitch = getContinuousGlitch(initP);
  const initStab = Math.max(0, Math.min(100, Math.round((1 - initGlitch * 0.94) * 100)));

  // Build SVG circuit lines (spine + subtle decorative triangular struts)
  const svgSegments = [];
  for (const dl of layout.decoLines) {
    svgSegments.push(`<line x1="${dl.x1}" y1="${dl.y1}" x2="${dl.x2}" y2="${dl.y2}" class="sc-line deco" />`);
  }
  for (let i = 0; i < layout.spinePoints.length - 1; i++) {
    const a = layout.spinePoints[i];
    const b = layout.spinePoints[i + 1];
    let cls = 'sc-line dim';
    if (b.gate) cls = 'sc-line gate';
    else if (a.lit && b.lit) cls = 'sc-line lit';
    svgSegments.push(`<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" class="${cls}" />`);
  }
  const svgDots = layout.spinePoints.map(pt =>
    `<circle cx="${pt.x}" cy="${pt.y}" r="${pt.lit ? 3.2 : 2.2}" class="sc-joint ${pt.lit ? 'lit' : (pt.gate ? 'gate' : 'dim')}" />`
  ).join('');

  root.innerHTML = `
    <div class="story-fullscreen-root" id="storyFsRoot">
      <!-- Top-Left: Phigros-style Skewed Glowing Return Button -->
      <div class="story-hud-tl">
        <button type="button" class="story-back-para" id="btnStoryExit" title="返回 Re：幻律杯 实时赛况">
          <span class="sbp-inner">←</span>
        </button>
      </div>

      <!-- Top-Center: Ultra-Minimal Continuous Chapter & Integrity Telemetry -->
      <div class="story-hud-tc mono" id="storyHudTelemetry">
        <div class="sht-chapter" id="shtChapterText">${esc(initTheme.chapterLabel)} · ${esc(initTheme.code)} // ${esc(initTheme.name)}</div>
        <div class="sht-bar-row">
          <span class="sht-k">STABILITY</span>
          <div class="sht-track"><div class="sht-fill" id="shtStabFill" style="width:${initStab}%"></div></div>
          <span class="sht-v" id="shtStabVal">${initStab}%</span>
        </div>
      </div>

      <!-- Top-Right: Small Circular Music Toggle Button (+ Admin Shortcut if ADMIN) -->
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

      <!-- Center: Continuous Scrollable/Draggable Geometric Constellation Track -->
      <div class="story-constellation-viewport" id="storyTrackViewport">
        ${loading && !data ? `
          <div class="story-center-status mono">SYNCHRONIZING ENCRYPTED ARCHIVE…</div>
        ` : error ? `
          <div class="story-center-status err mono">
            <div>SIGNAL LOST // ${esc(error)}</div>
            <button type="button" class="sgd-btn-ghost" id="btnRetryStory" style="margin-top:14px">重新连接</button>
          </div>
        ` : `
          <div class="story-constellation-stage" style="width:${layout.totalW}px;height:${layout.stageH}px">
            <!-- Glowing Circuit Vector Layer -->
            <svg class="story-circuit-svg" width="${layout.totalW}" height="${layout.stageH}" viewBox="0 0 ${layout.totalW} ${layout.stageH}" aria-hidden="true">
              ${svgSegments.join('')}
              ${svgDots}
            </svg>

            <!-- Ambient Decorative Dark Lattice Hexagons & Parallelograms (Reference Mood) -->
            ${layout.decoHexes.map(dh => `
              <div class="sc-deco-hex" style="left:${dh.x}px;top:${dh.y}px;width:${dh.size}px;height:${dh.size}px" aria-hidden="true"></div>
            `).join('')}
            ${layout.decoParas.map(dp => `
              <div class="sc-deco-para" style="left:${dp.x}px;top:${dp.y}px;width:${dp.w}px;height:${dp.h}px" aria-hidden="true"></div>
            `).join('')}

            <!-- Chapter Anchor Parallelograms (Chapter 1 / 2 / 3 / 4 / ??) -->
            ${layout.anchors.map(a => `
              <button type="button" class="sc-anchor-para state-${a.state}" data-jump-chapter="${a.round}" style="left:${a.x}px;top:${a.y}px;--na:${a.theme.accent};--na2:${a.theme.accent2}">
                <div class="sap-skew">
                  <div class="sap-bg" style="background-image:url('${esc(a.theme.bg)}')"></div>
                  <div class="sap-veil"></div>
                  <div class="sap-content">
                    <div class="sap-kicker mono">${esc(a.theme.chapterLabel)} · ${esc(a.theme.code)}</div>
                    <div class="sap-name">${esc(a.theme.name)}</div>
                    <div class="sap-stat mono">${a.state === 'gate' ? '◈ 含密码关卡' : (a.round === 5 && a.unlockedCount === 0 ? 'SEALED' : `${a.unlockedCount} / ${a.totalCount}`)}</div>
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

              let stateCls = 'unlocked';
              let actionAttr = `data-open-chapter="${esc(ch.id)}"`;
              let statusGlyph = n.seqLabel;
              let statusSub = ch.puzzleSolved ? '已解密' : ch.code;

              if (isPuzzle) {
                stateCls = 'puzzle-gate';
                actionAttr = `data-open-puzzle="${esc(ch.id)}"`;
                statusGlyph = '◈';
                statusSub = `${ch.code} · 密码关卡`;
              } else if (isPrereq) {
                stateCls = 'locked-prereq';
                actionAttr = ch.blockedBy ? `data-prereq-gate="${esc(ch.blockedBy.id)}" data-prereq-label="${esc(ch.blockedBy.code)} ${esc(ch.blockedBy.title)}"` : '';
                statusGlyph = '✕';
                statusSub = '前置未解';
              } else if (isRoundLock) {
                stateCls = 'locked-round';
                actionAttr = `data-locked-msg="该档案将于 Chapter ${ch.requiredRound || ch.round}（R${ch.requiredRound || ch.round}）赛程开启后自动释放"`;
                statusGlyph = '◷';
                statusSub = `R${ch.requiredRound || ch.round} 开放`;
              } else if (isManual) {
                stateCls = 'locked-manual';
                actionAttr = `data-locked-msg="终章奇点目前处于绝密封存状态，等待主办方解封"`;
                statusGlyph = '??';
                statusSub = '绝密封存';
              }

              return `
                <div class="sc-hex-wrap ${stateCls} ${n.above ? 'lbl-top' : 'lbl-bot'}" style="left:${n.x}px;top:${n.y}px;--na:${n.theme.accent}">
                  <button type="button" class="sc-hex-node ${stateCls}" ${actionAttr} aria-label="${esc(ch.code)} ${esc(ch.title)}">
                    ${isPuzzle ? '<span class="sc-hex-orbit" aria-hidden="true"></span>' : ''}
                    <span class="sc-hex-shell">
                      <span class="sc-hex-bg" style="background-image:url('${esc(n.theme.bg)}')"></span>
                      <span class="sc-hex-inner">
                        <span class="sc-hex-glyph mono">${esc(statusGlyph)}</span>
                        <span class="sc-hex-code mono">${esc(ch.code)}</span>
                      </span>
                    </span>
                  </button>
                  <div class="sc-hex-label">
                    <div class="shl-title">${esc(ch.title)}</div>
                    <div class="shl-sub mono">${esc(statusSub)}</div>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `}
      </div>

      <!-- Bottom-Center: Reference-Style Skewed Trapezoid Chapter Dock -->
      <div class="story-bottom-dock">
        <div class="sbd-trapezoid">
          ${ORDERED_THEMES.map((t, idx) => `
            <button type="button" class="sbd-ch-btn ${Math.round(initP) === idx ? 'active' : ''}" data-dock-chapter="${t.round}">
              <span class="mono">${t.round === 5 ? 'CH.??' : `CH.${t.round}`}</span>
              <small>${t.code}</small>
            </button>
          `).join('')}
        </div>
        <div class="sbd-hint mono">⇠ 滚轮 / 拖拽连续滑动推进章节 · 故障强度随深度递增 ⇢</div>
      </div>

      <!-- Translucent Cinema Reader Overlay (when a node is opened) -->
      ${activeChapter ? renderCinemaReaderOverlay(activeChapter, chapters) : ''}
    </div>
  `;

  // --- Wire Continuous Horizontal Scroll + Drag Panning + Real-Time Glitch Interpolation ---
  const viewport = root.querySelector('#storyTrackViewport');
  const chTextEl = root.querySelector('#shtChapterText');
  const stabFillEl = root.querySelector('#shtStabFill');
  const stabValEl = root.querySelector('#shtStabVal');
  const dockBtns = [...root.querySelectorAll('[data-dock-chapter]')];

  const syncFromScroll = () => {
    if (!viewport) return;
    const centerX = viewport.scrollLeft + viewport.clientWidth * 0.5;
    const p = clamp((centerX - layout.padX) / layout.sectorW, 0, 4);
    savedScrollProgress = p;
    stageEngine.scrollX = viewport.scrollLeft;
    if (!activeChapter) {
      stageEngine.scrollProgress = p;
    }

    const nearestIdx = clamp(Math.round(p), 0, 4);
    const t = ORDERED_THEMES[nearestIdx];
    const g = getContinuousGlitch(p);
    const stab = Math.max(0, Math.min(100, Math.round((1 - g * 0.94) * 100)));

    if (chTextEl) chTextEl.textContent = `${t.chapterLabel} · ${t.code} // ${t.name}`;
    if (stabFillEl) {
      stabFillEl.style.width = `${stab}%`;
      stabFillEl.className = `sht-fill ${stab <= 25 ? 'crit' : (stab <= 55 ? 'warn' : '')}`;
    }
    if (stabValEl) stabValEl.textContent = `${stab}%`;
    dockBtns.forEach((b, i) => b.classList.toggle('active', i === nearestIdx));
  };

  const scrollToChapter = (roundNo, smooth = true) => {
    if (!viewport) return;
    const idx = clamp(Number(roundNo) - 1, 0, 4);
    const targetX = layout.padX + idx * layout.sectorW - viewport.clientWidth * 0.5;
    viewport.scrollTo({ left: Math.max(0, targetX), behavior: smooth ? 'smooth' : 'auto' });
  };

  if (viewport) {
    // Restore previous scroll position cleanly
    const targetLeft = Math.max(0, layout.padX + initP * layout.sectorW - viewport.clientWidth * 0.5);
    viewport.scrollLeft = targetLeft;
    syncFromScroll();

    viewport.addEventListener('scroll', syncFromScroll, { passive: true });

    // Convert vertical mouse wheel smoothly to horizontal glide!
    viewport.addEventListener('wheel', (e) => {
      if (activeChapter || document.getElementById('storyPuzzleModal')) return;
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        viewport.scrollLeft += e.deltaY * 1.15;
      }
    }, { passive: false });

    // Click-and-drag panning with threshold so node clicks stay crisp
    let dragging = false;
    let draggedDist = 0;
    let startX = 0;
    let startLeft = 0;

    viewport.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('button')) return;
      dragging = true;
      draggedDist = 0;
      startX = e.clientX;
      startLeft = viewport.scrollLeft;
      viewport.classList.add('is-dragging');
    });
    window.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - startX;
      draggedDist = Math.max(draggedDist, Math.abs(dx));
      viewport.scrollLeft = startLeft - dx;
    });
    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      viewport.classList.remove('is-dragging');
    };
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);
  }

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
    btn.addEventListener('click', () => {
      const r = Number(btn.dataset.dockChapter || btn.dataset.jumpChapter || 1);
      scrollToChapter(r, true);
    });
  });

  // Open unlocked Archive Node
  root.querySelectorAll('[data-open-chapter]').forEach(btn => {
    btn.addEventListener('click', () => {
      handlers.onOpenChapter?.(btn.dataset.openChapter);
    });
  });

  // Open Active Server-Side Puzzle Gate
  root.querySelectorAll('[data-open-puzzle]').forEach(btn => {
    btn.addEventListener('click', () => {
      const ch = chapters.find(c => c.id === btn.dataset.openPuzzle);
      if (!ch) return;
      openPuzzleTerminalOverlay(ch, {
        onUnlock: handlers.onUnlockChapter,
        onUnlockedSuccess: (freshData, unlockedId) => {
          handlers.onStoryUnlocked?.(freshData, unlockedId);
        },
      });
    });
  });

  // Prerequisite-locked node -> inform & jump smoothly to blocking Puzzle Gate!
  root.querySelectorAll('[data-prereq-gate]').forEach(btn => {
    btn.addEventListener('click', () => {
      const gateId = btn.dataset.prereqGate;
      const gateLabel = btn.dataset.prereqLabel || '前置密码关卡';
      const gateCh = chapters.find(c => c.id === gateId);
      handlers.onToast?.(`此档案受服务端锁控，请先解开前置节点「${gateLabel}」`, 'info');
      if (gateCh) {
        scrollToChapter(gateCh.round, true);
        setTimeout(() => {
          openPuzzleTerminalOverlay(gateCh, {
            onUnlock: handlers.onUnlockChapter,
            onUnlockedSuccess: (freshData, unlockedId) => {
              handlers.onStoryUnlocked?.(freshData, unlockedId);
            },
          });
        }, 380);
      }
    });
  });

  // Round-locked / Manual-sealed node notice
  root.querySelectorAll('[data-locked-msg]').forEach(btn => {
    btn.addEventListener('click', () => {
      handlers.onToast?.(btn.dataset.lockedMsg, 'info');
    });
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
  const idx = allChapters.findIndex(c => c.id === chapter.id);
  const prev = idx > 0 ? allChapters[idx - 1] : null;
  const next = idx >= 0 && idx < allChapters.length - 1 ? allChapters[idx + 1] : null;

  const renderStepBtn = (target, label) => {
    if (!target) return '<span></span>';
    if (!target.locked) {
      return `<button type="button" class="sro-step-btn" data-open-chapter="${esc(target.id)}">${label} · ${esc(target.code)}</button>`;
    }
    if (target.lockReason === 'puzzle') {
      return `<button type="button" class="sro-step-btn gate" data-open-puzzle="${esc(target.id)}">◈ ${label}（解谜节点 ${esc(target.code)}）</button>`;
    }
    return `<span class="sro-sealed mono">${label} · SEALED</span>`;
  };

  return `
    <div class="story-cinema-overlay" id="storyReaderBackdrop">
      <article class="story-reader-sheet" style="--st-accent:${theme.accent};--st-accent2:${theme.accent2}">
        <div class="sgd-corner tl"></div><div class="sgd-corner tr"></div>
        <div class="sgd-corner bl"></div><div class="sgd-corner br"></div>

        <header class="sro-head">
          <div>
            <div class="sro-kicker mono">
              <span>${esc(theme.chapterLabel)} · ${esc(theme.code)}</span>
              <span class="sgd-sep">//</span>
              <span>${esc(chapter.code)}</span>
              ${chapter.puzzleSolved ? '<span class="sro-solved">◈ DECRYPTED</span>' : ''}
            </div>
            <h2 class="sro-title">${esc(chapter.title)}</h2>
            ${chapter.subtitle ? `<div class="sro-sub">${esc(chapter.subtitle)}</div>` : ''}
          </div>
          <button type="button" class="sgd-close" id="btnCloseReader" title="返回节点星图">✕</button>
        </header>

        <div class="sro-scroll-body">
          ${formatStoryContent(chapter.content)}

          ${Array.isArray(chapter.images) && chapter.images.length ? `
            <div class="sr-gallery">
              ${chapter.images.map(img => `
                <figure class="sr-cg-card">
                  <button type="button" class="sr-cg-btn" data-cg-zoom="${esc(img.url)}" data-cg-caption="${esc(img.caption || chapter.title)}">
                    <img src="${esc(img.url)}" alt="${esc(img.caption || chapter.title)}" loading="lazy">
                  </button>
                  ${img.caption ? `<figcaption>${esc(img.caption)}</figcaption>` : ''}
                </figure>
              `).join('')}
            </div>
          ` : ''}
        </div>

        <footer class="sro-foot">
          ${renderStepBtn(prev, '← 上一碎片')}
          ${renderStepBtn(next, '下一碎片 →')}
        </footer>
      </article>
    </div>
  `;
}
