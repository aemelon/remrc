/**
 * Re：幻律杯 (MIRAGE RHYTHM CUP) — Phigros × Arcaea Fragment Archive Story View
 * Features:
 *  - Pure sky/starry PV scenery backgrounds (R1→R5) with escalating Canvas Glitch Engine
 *  - Original seamless-loop BGM ("Fragmented Horizon") with equalizer HUD & gentle collapse modulation
 *  - 100% Server-Side F12-proof Puzzle Gate Decryption Terminal & Sequential Gating
 *  - Rich fragment reader supporting **bold**, ||click-to-reveal redaction||, ~~glitch text~~, > log quotes
 */

const ROUND_THEMES = {
  1: {
    round: 1,
    code: 'R1',
    name: '晴海基准',
    sceneLabel: 'PHASE 01 // AZURE HORIZON',
    stability: 94,
    glitch: 0.08,
    bg: './assets/story/bg-r1.jpg',
    accent: '#38bdf8',
    accent2: '#2dd4bf',
    tint: 'rgba(10, 26, 48, 0.56)',
    statusText: '观测基准正常 · 微弱杂波',
  },
  2: {
    round: 2,
    code: 'R2',
    name: '星灯漂移',
    sceneLabel: 'PHASE 02 // LANTERN DRIFT',
    stability: 71,
    glitch: 0.32,
    bg: './assets/story/bg-r2.jpg',
    accent: '#60a5fa',
    accent2: '#a78bfa',
    tint: 'rgba(9, 16, 38, 0.62)',
    statusText: '信号相位漂移 · 出现色散',
  },
  3: {
    round: 3,
    code: 'R3',
    name: '倒悬撕裂',
    sceneLabel: 'PHASE 03 // INVERTED DUSK',
    stability: 42,
    glitch: 0.64,
    bg: './assets/story/bg-r3.jpg',
    accent: '#f59e0b',
    accent2: '#e879f9',
    tint: 'rgba(22, 12, 34, 0.66)',
    statusText: '空间边界撕裂 · 重度失真',
  },
  4: {
    round: 4,
    code: 'R4',
    name: '星云坍缩',
    sceneLabel: 'PHASE 04 // NEBULA COLLAPSE',
    stability: 13,
    glitch: 0.92,
    bg: './assets/story/bg-r4.jpg',
    accent: '#fb7185',
    accent2: '#c084fc',
    tint: 'rgba(24, 6, 28, 0.72)',
    statusText: '世界稳定度临界 · 崩坏告警',
  },
  5: {
    round: 5,
    code: 'R5',
    name: '绝密封存',
    sceneLabel: 'PHASE ?? // SINGULARITY',
    stability: 0,
    glitch: 1.0,
    bg: './assets/story/bg-r5.jpg',
    accent: '#f43f5e',
    accent2: '#38bdf8',
    tint: 'rgba(10, 4, 20, 0.78)',
    statusText: '奇点静默 · 信号封存',
  },
};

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

// ---------------------------------------------------------------------------
// Escalating World-Collapse Canvas Glitch Engine (Fixed Backdrop)
// ---------------------------------------------------------------------------
const backdropEngine = {
  mounted: false,
  rafId: 0,
  canvas: null,
  ctx: null,
  layerEl: null,
  imgCache: new Map(),
  currentBgUrl: '',
  currentImg: null,
  targetGlitch: 0.08,
  currentGlitch: 0.08,
  reducedMotion: false,
  userSoftGlitch: false,
  lastFrameMs: 0,
  burstUntil: 0,
  burstStrength: 0,
  onResize: null,
};

function loadBgImage(url) {
  if (backdropEngine.imgCache.has(url)) {
    return backdropEngine.imgCache.get(url);
  }
  const img = new Image();
  img.decoding = 'async';
  img.src = url;
  backdropEngine.imgCache.set(url, img);
  return img;
}

function drawCoverImage(ctx, img, w, h, offsetX = 0, offsetY = 0, scale = 1.03) {
  if (!img || !img.complete || !img.naturalWidth) return;
  const iw = img.naturalWidth;
  const ih = img.naturalHeight;
  const baseScale = Math.max(w / iw, h / ih) * scale;
  const dw = iw * baseScale;
  const dh = ih * baseScale;
  const dx = (w - dw) * 0.5 + offsetX;
  const dy = (h - dh) * 0.5 + offsetY;
  ctx.drawImage(img, dx, dy, dw, dh);
}

function ensureStoryBackdrop() {
  if (backdropEngine.mounted && backdropEngine.layerEl && document.body.contains(backdropEngine.layerEl)) {
    return;
  }
  document.getElementById('storyStageLayer')?.remove();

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
  backdropEngine.layerEl = layer;
  backdropEngine.canvas = canvas;
  backdropEngine.ctx = ctx;
  backdropEngine.mounted = true;
  backdropEngine.reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches || false;

  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const w = Math.max(320, window.innerWidth);
    const h = Math.max(320, window.innerHeight);
    canvas.width = Math.round(w * dpr * 0.72);
    canvas.height = Math.round(h * dpr * 0.72);
  };
  resize();
  backdropEngine.onResize = resize;
  window.addEventListener('resize', resize);

  // Preload all 5 sky/starry backgrounds gently in background
  Object.values(ROUND_THEMES).forEach(t => loadBgImage(t.bg));

  const renderFrame = (now) => {
    if (!backdropEngine.mounted) return;
    backdropEngine.rafId = requestAnimationFrame(renderFrame);
    if (document.hidden) return;
    if (now - backdropEngine.lastFrameMs < 33) return; // ~30fps smooth & battery-friendly
    backdropEngine.lastFrameMs = now;

    const { ctx: c, canvas: cv, currentImg } = backdropEngine;
    const w = cv.width;
    const h = cv.height;

    // Smoothly approach target glitch intensity
    backdropEngine.currentGlitch += (backdropEngine.targetGlitch - backdropEngine.currentGlitch) * 0.08;
    const rawG = backdropEngine.currentGlitch;
    const motionFactor = (backdropEngine.reducedMotion || backdropEngine.userSoftGlitch) ? 0.28 : 1.0;
    const g = rawG * motionFactor;

    // Trigger periodic collapse bursts scaled strongly by glitch intensity
    if (now > backdropEngine.burstUntil) {
      const burstChance = 0.004 + g * g * 0.09;
      if (Math.random() < burstChance) {
        backdropEngine.burstUntil = now + 90 + Math.random() * (140 + g * 280);
        backdropEngine.burstStrength = 0.45 + Math.random() * 0.75;
      } else {
        backdropEngine.burstStrength *= 0.82;
      }
    }
    const burst = now <= backdropEngine.burstUntil ? backdropEngine.burstStrength : backdropEngine.burstStrength * 0.4;
    const activeG = Math.min(1.25, g + burst * g * 0.85);

    // Base dark cosmos fill
    c.globalCompositeOperation = 'source-over';
    c.globalAlpha = 1;
    c.fillStyle = '#060a16';
    c.fillRect(0, 0, w, h);

    if (currentImg && currentImg.complete && currentImg.naturalWidth) {
      // Gentle cinematic breathing drift + micro-tremor at high collapse
      const t = now * 0.00035;
      const swayX = Math.sin(t) * 10 + (activeG > 0.5 ? (Math.random() - 0.5) * activeG * 6 : 0);
      const swayY = Math.cos(t * 0.8) * 7 + (activeG > 0.65 ? (Math.random() - 0.5) * activeG * 4 : 0);
      const zoom = 1.04 + Math.sin(t * 0.5) * 0.015;

      drawCoverImage(c, currentImg, w, h, swayX, swayY, zoom);

      // Progressive atmospheric darkening & color shift as world collapses
      const darkAlpha = 0.30 + rawG * 0.34;
      const grad = c.createLinearGradient(0, 0, 0, h);
      if (rawG < 0.45) {
        grad.addColorStop(0, `rgba(6, 16, 36, ${darkAlpha * 0.85})`);
        grad.addColorStop(1, `rgba(5, 11, 26, ${darkAlpha + 0.16})`);
      } else {
        grad.addColorStop(0, `rgba(18, 6, 28, ${darkAlpha * 0.85})`);
        grad.addColorStop(1, `rgba(8, 4, 18, ${darkAlpha + 0.22})`);
      }
      c.fillStyle = grad;
      c.fillRect(0, 0, w, h);

      // 1) Horizontal slice tearing (escalates dramatically from R1 -> R5)
      const sliceCount = rawG < 0.15
        ? (Math.random() < 0.08 ? 1 : 0)
        : Math.floor(1 + activeG * 10 + burst * 8);

      for (let i = 0; i < sliceCount; i++) {
        if (Math.random() > 0.22 + activeG * 0.65) continue;
        const sy = Math.floor(Math.random() * h);
        const sh = Math.max(2, Math.floor((2 + Math.random() * (6 + activeG * 34))));
        const maxShift = (4 + activeG * activeG * 62) * (Math.random() < 0.35 ? 1.5 : 0.7);
        const shiftX = Math.round((Math.random() - 0.5) * 2 * maxShift);
        if (Math.abs(shiftX) < 1) continue;
        c.drawImage(cv, 0, sy, w, sh, shiftX, sy, w, sh);

        // Subtle chromatic edge on torn slices at R2+
        if (rawG >= 0.25 && Math.random() < 0.35 + activeG * 0.45) {
          c.globalCompositeOperation = 'screen';
          c.fillStyle = Math.random() < 0.5
            ? `rgba(56, 189, 248, ${(0.06 + activeG * 0.16).toFixed(3)})`
            : `rgba(244, 63, 94, ${(0.06 + activeG * 0.18).toFixed(3)})`;
          c.fillRect(Math.max(0, shiftX), sy, w * (0.25 + Math.random() * 0.75), Math.max(1, sh * 0.45));
          c.globalCompositeOperation = 'source-over';
        }
      }

      // 2) Chromatic aberration ghost overlays (R2 -> R5)
      if (activeG > 0.22 && (burst > 0.25 || Math.random() < activeG * 0.42)) {
        const split = (2 + activeG * 14) * (0.5 + burst);
        c.save();
        c.globalCompositeOperation = 'lighter';
        c.globalAlpha = Math.min(0.24, 0.04 + activeG * 0.14);
        drawCoverImage(c, currentImg, w, h, swayX + split, swayY, zoom);
        c.fillStyle = `rgba(244, 63, 94, ${Math.min(0.14, activeG * 0.11)})`;
        c.fillRect(0, 0, w, h);
        c.restore();
      }

      // 3) Corrupted digital blocks & static noise bands (R3 -> R5)
      if (rawG >= 0.45) {
        const blockCount = Math.floor((rawG - 0.35) * 16 * (0.6 + burst));
        for (let b = 0; b < blockCount; b++) {
          if (Math.random() > 0.55) continue;
          const bx = Math.random() * w;
          const by = Math.random() * h;
          const bw = 18 + Math.random() * (90 + activeG * 160);
          const bh = 1.5 + Math.random() * (4 + activeG * 10);
          const palette = [
            `rgba(56, 189, 248, ${(0.07 + activeG * 0.15).toFixed(3)})`,
            `rgba(244, 63, 94, ${(0.08 + activeG * 0.18).toFixed(3)})`,
            `rgba(192, 132, 252, ${(0.07 + activeG * 0.16).toFixed(3)})`,
            `rgba(255, 255, 255, ${(0.05 + activeG * 0.10).toFixed(3)})`,
          ];
          c.fillStyle = palette[Math.floor(Math.random() * palette.length)];
          c.fillRect(bx, by, bw, bh);
        }
      }

      // 4) Severe R4/R5 fractured flash pulse
      if (rawG >= 0.82 && burst > 0.62 && Math.random() < 0.25) {
        c.fillStyle = `rgba(244, 63, 94, ${(0.05 + Math.random() * 0.08).toFixed(3)})`;
        c.fillRect(0, 0, w, h);
      }
    }
  };

  backdropEngine.rafId = requestAnimationFrame(renderFrame);
}

export function setStoryBackdropState(round, glitchOverride = null) {
  ensureStoryBackdrop();
  document.body.classList.add('story-mode-active');
  const theme = getRoundTheme(round);
  const g = (glitchOverride !== null && glitchOverride !== undefined && Number.isFinite(Number(glitchOverride)))
    ? Math.max(0, Math.min(1, Number(glitchOverride) / 100))
    : theme.glitch;

  backdropEngine.targetGlitch = g;
  if (backdropEngine.currentBgUrl !== theme.bg) {
    backdropEngine.currentBgUrl = theme.bg;
    backdropEngine.currentImg = loadBgImage(theme.bg);
  }
  if (backdropEngine.layerEl) {
    backdropEngine.layerEl.style.setProperty('--story-glitch', String(g));
    backdropEngine.layerEl.style.setProperty('--story-accent', theme.accent);
    backdropEngine.layerEl.style.setProperty('--story-accent2', theme.accent2);
  }
}

// ---------------------------------------------------------------------------
// Original BGM Audio Controller (Phigros/Arcaea Seamless Loop)
// ---------------------------------------------------------------------------
const bgmController = {
  audio: null,
  ctx: null,
  filterNode: null,
  gainNode: null,
  playing: false,
  volume: 0.58,
  loaded: false,
};

function ensureBgmAudio() {
  if (bgmController.audio) return bgmController.audio;
  const audio = new Audio('./assets/story/mirage_archive_bgm.mp3?v=20261213a');
  audio.loop = true;
  audio.preload = 'metadata';
  audio.volume = bgmController.volume;
  audio.addEventListener('play', () => {
    bgmController.playing = true;
    syncBgmUi();
  });
  audio.addEventListener('pause', () => {
    bgmController.playing = false;
    syncBgmUi();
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
    filter.frequency.value = 18000;
    filter.Q.value = 0.7;
    const gain = ctx.createGain();
    gain.gain.value = 1.0;
    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    bgmController.ctx = ctx;
    bgmController.filterNode = filter;
    bgmController.gainNode = gain;
  } catch (_) {
    // Graceful fallback: plain HTMLAudioElement playback still works!
  }
}

function updateBgmAtmosphere(glitchVal) {
  if (!bgmController.filterNode || !bgmController.ctx) return;
  const g = Math.max(0, Math.min(1, Number(glitchVal || 0)));
  // Gently warm/darken high frequencies as world collapses (18kHz on R1 -> 4.6kHz on R5)
  const targetHz = 18000 - g * g * 12800;
  try {
    bgmController.filterNode.frequency.setTargetAtTime(targetHz, bgmController.ctx.currentTime, 0.4);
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
  updateBgmAtmosphere(backdropEngine.targetGlitch);
  return true;
}

function setBgmVolume(val) {
  const v = Math.max(0, Math.min(1, Number(val)));
  bgmController.volume = v;
  if (bgmController.audio) bgmController.audio.volume = v;
}

function syncBgmUi() {
  document.querySelectorAll('[data-bgm-toggle]').forEach(btn => {
    btn.classList.toggle('playing', bgmController.playing);
    const lbl = btn.querySelector('.bgm-btn-label');
    if (lbl) lbl.textContent = bgmController.playing ? '暂停配乐' : '播放配乐';
  });
  document.querySelectorAll('.bgm-eq').forEach(eq => {
    eq.classList.toggle('active', bgmController.playing);
  });
}

export function stopStoryMode() {
  document.body.classList.remove('story-mode-active');
  if (backdropEngine.rafId) {
    cancelAnimationFrame(backdropEngine.rafId);
    backdropEngine.rafId = 0;
  }
  if (backdropEngine.onResize) {
    window.removeEventListener('resize', backdropEngine.onResize);
    backdropEngine.onResize = null;
  }
  if (backdropEngine.layerEl) {
    backdropEngine.layerEl.remove();
    backdropEngine.layerEl = null;
  }
  backdropEngine.mounted = false;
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
    // ~~glitch text~~
    s = s.replace(/~~([^~]+)~~/g, (_, txt) => `<span class="story-glitch-word" data-text="${txt}">${txt}</span>`);
    // ||redacted click-to-reveal||
    s = s.replace(/\|\|([^|]+)\|\|/g, (_, txt) => `<span class="story-redact" role="button" tabindex="0" title="点击刮开涂黑内容">${txt}</span>`);
    // **bold**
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
// Server-Side Puzzle Decryption Terminal Modal
// ---------------------------------------------------------------------------
function openPuzzleTerminalModal(chapter, { onUnlock, onUnlockedSuccess }) {
  document.getElementById('storyPuzzleModal')?.remove();
  const theme = getRoundTheme(chapter.round);
  const backdrop = document.createElement('div');
  backdrop.id = 'storyPuzzleModal';
  backdrop.className = 'modal-backdrop story-modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal-dialog story-terminal-dialog" role="dialog" aria-modal="true" style="--st-accent:${theme.accent};--st-accent2:${theme.accent2}">
      <div class="st-top-bar">
        <div class="st-status-pill mono">
          <span class="st-dot"></span>
          <span>ENCRYPTED NODE // SERVER-SIDE VERIFICATION</span>
        </div>
        <button class="btn-icon st-close-btn" id="btnClosePuzzle" aria-label="关闭">✕</button>
      </div>

      <div class="st-body">
        <div class="st-code-row mono">
          <span class="st-chip">R${chapter.round}</span>
          <span class="st-code">${esc(chapter.code)}</span>
          <span class="st-shield">🛡 防 F12 服务端校验</span>
        </div>
        <h3 class="st-title">${esc(chapter.title)}</h3>
        ${chapter.subtitle ? `<div class="st-sub">${esc(chapter.subtitle)}</div>` : ''}

        <div class="st-prompt-box">
          <div class="st-prompt-k mono">&gt; DECRYPTION PROMPT</div>
          <div class="st-prompt-v">${formatStoryContent(chapter.puzzlePrompt || '请输入正确密钥以解密本档案并解锁后续剧情。')}</div>
        </div>

        ${chapter.puzzleHint ? `
          <div class="st-hint-wrap">
            <button type="button" class="st-hint-toggle" id="btnToggleHint">💡 展开线索提示</button>
            <div class="st-hint-box" id="stHintBox" style="display:none">${esc(chapter.puzzleHint)}</div>
          </div>
        ` : ''}

        <form id="storyPuzzleForm" class="st-form" autocomplete="off">
          <label class="st-input-wrap">
            <span class="mono st-prompt-arrow">&gt;_</span>
            <input type="text" id="stAnswerInput" placeholder="输入解密密钥后回车…" autocomplete="off" spellcheck="false" required autofocus>
          </label>
          <div class="st-feedback" id="stFeedback" style="display:none"></div>
          <div class="st-actions">
            <button type="button" class="btn-ghost" id="btnCancelPuzzle">稍后再解</button>
            <button type="submit" class="st-submit-btn" id="btnSubmitPuzzle">🔓 提交服务端验证</button>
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
      hintBtn.textContent = open ? '💡 收起线索提示' : '💡 展开线索提示';
    });
  }

  const form = backdrop.querySelector('#storyPuzzleForm');
  const input = backdrop.querySelector('#stAnswerInput');
  const fb = backdrop.querySelector('#stFeedback');
  const submitBtn = backdrop.querySelector('#btnSubmitPuzzle');
  const dialog = backdrop.querySelector('.story-terminal-dialog');

  setTimeout(() => input?.focus(), 60);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const ans = input.value.trim();
    if (!ans) return;
    fb.style.display = 'none';
    submitBtn.disabled = true;
    submitBtn.textContent = '⏳ 正在向服务端校验密钥…';

    try {
      const res = await onUnlock(chapter.id, ans);
      fb.className = 'st-feedback success mono';
      fb.textContent = '✓ ACCESS GRANTED // 密钥校验通过，正在解码档案并释放后续权限…';
      fb.style.display = 'block';
      dialog.classList.add('unlocked-flash');
      setTimeout(() => {
        close();
        onUnlockedSuccess(res, chapter.id);
      }, 650);
    } catch (err) {
      fb.className = 'st-feedback error mono';
      fb.textContent = `✕ ACCESS DENIED // ${err.message || '密钥验证失败'}`;
      fb.style.display = 'block';
      dialog.classList.remove('shake-err');
      void dialog.offsetWidth;
      dialog.classList.add('shake-err');
      submitBtn.disabled = false;
      submitBtn.textContent = '🔓 提交服务端验证';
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
// Main Story Archive Renderer
// ---------------------------------------------------------------------------
export function renderStoryArchive(root, storyState, session, handlers) {
  const { loading, error, data, selectedRound, activeChapterId } = storyState;
  const chapters = data?.chapters || [];
  const currentRound = Number(selectedRound || 1);
  const activeChapter = activeChapterId ? chapters.find(c => c.id === activeChapterId && !c.locked) : null;

  // Determine effective round & glitch level (chapter glitchOverride takes precedence while reading!)
  const effectiveRound = activeChapter ? activeChapter.round : currentRound;
  const theme = getRoundTheme(effectiveRound);
  const effectiveGlitch = (activeChapter && activeChapter.glitchOverride !== null && activeChapter.glitchOverride !== undefined)
    ? activeChapter.glitchOverride / 100
    : theme.glitch;

  setStoryBackdropState(effectiveRound, activeChapter?.glitchOverride ?? null);
  updateBgmAtmosphere(effectiveGlitch);

  const stabilityPct = Math.max(0, Math.min(100, Math.round((1 - effectiveGlitch * 0.94) * 100)));
  const roundCounts = {};
  for (let r = 1; r <= 5; r++) {
    const rList = chapters.filter(c => c.round === r);
    roundCounts[r] = {
      total: rList.length,
      unlocked: rList.filter(c => !c.locked).length,
      hasActivePuzzle: rList.some(c => c.locked && c.lockReason === 'puzzle'),
    };
  }

  const visibleChapters = currentRound === 0
    ? chapters
    : chapters.filter(c => c.round === currentRound);

  const isAdmin = session?.user?.role === 'admin';
  const nextGate = data?.nextGate || null;

  root.innerHTML = `
    <div class="story-shell" style="--st-accent:${theme.accent};--st-accent2:${theme.accent2};--st-glitch:${effectiveGlitch}">
      <!-- Atmospheric Archive Header + BGM Player + Stability Telemetry -->
      <section class="story-hero-card">
        <div class="story-hero-left">
          <div class="story-kicker mono">
            <span class="story-kicker-dot"></span>
            <span>MIRAGE FRAGMENT ARCHIVE · ${esc(theme.sceneLabel)}</span>
          </div>
          <h2 class="story-main-title" data-text="幻律残章 · 观测档案库">
            幻律残章 <span class="story-title-sep">/</span> <small>观测档案库</small>
          </h2>
          <p class="story-hero-desc">
            沿 R1 → R4 赛程推进时间线，世界稳定度随轮次递增而持续崩坏。密码关卡采用服务端加密校验，输入正确密钥方可继续解码后续碎片。
          </p>
          <div class="story-telemetry-strip mono">
            <div class="st-meter">
              <span class="st-meter-k">世界稳定度</span>
              <div class="st-meter-track">
                <div class="st-meter-fill ${stabilityPct <= 25 ? 'crit' : (stabilityPct <= 55 ? 'warn' : '')}" style="width:${stabilityPct}%"></div>
              </div>
              <strong class="st-meter-v">${stabilityPct}%</strong>
            </div>
            <span class="st-meta-chip">故障强度 ${Math.round(effectiveGlitch * 100)}%</span>
            <span class="st-meta-chip">已解码 ${data?.unlockedCount ?? 0} / ${data?.totalCount ?? 0}</span>
            ${(data?.totalPuzzleGates || 0) > 0 ? `<span class="st-meta-chip">解谜关卡 ${data?.solvedPuzzleGates ?? 0} / ${data?.totalPuzzleGates ?? 0}</span>` : ''}
          </div>
        </div>

        <div class="story-hero-right">
          <!-- Original Phigros/Arcaea-inspired BGM Player -->
          <div class="story-bgm-box">
            <div class="bgm-top">
              <div class="bgm-eq ${bgmController.playing ? 'active' : ''}" aria-hidden="true">
                <i></i><i></i><i></i><i></i><i></i>
              </div>
              <div class="bgm-info">
                <div class="bgm-title">Fragmented Horizon · 幻律残章</div>
                <div class="bgm-sub mono">ORIGINAL ARCHIVE OST · 76 BPM · SEAMLESS LOOP</div>
              </div>
            </div>
            <div class="bgm-controls">
              <button type="button" class="bgm-play-btn ${bgmController.playing ? 'playing' : ''}" data-bgm-toggle>
                <span class="bgm-btn-ic">${bgmController.playing ? '❚❚' : '▶'}</span>
                <span class="bgm-btn-label">${bgmController.playing ? '暂停配乐' : '播放配乐'}</span>
              </button>
              <label class="bgm-vol-wrap" title="配乐音量">
                <span>🔊</span>
                <input type="range" id="storyBgmVol" min="0" max="100" value="${Math.round(bgmController.volume * 100)}">
              </label>
            </div>
          </div>

          <div class="story-util-row">
            <button type="button" class="story-chip-btn" id="btnToggleSoftGlitch">
              ⚡ 崩坏动效：${backdropEngine.userSoftGlitch ? '舒缓' : '标准'}
            </button>
            ${isAdmin ? `<button type="button" class="story-chip-btn accent" id="btnGoAdminStory">✎ 管理剧情与密码关卡</button>` : ''}
          </div>
        </div>
      </section>

      <!-- Timeline Progression Bar (R1 -> R2 -> R3 -> R4 -> R5) -->
      <nav class="story-timeline" aria-label="剧情时间线">
        ${[1, 2, 3, 4, 5].map(r => {
          const t = getRoundTheme(r);
          const cnt = roundCounts[r] || { total: 0, unlocked: 0, hasActivePuzzle: false };
          const active = currentRound === r;
          return `
            <button type="button" class="st-round-node ${active ? 'active' : ''} ${cnt.hasActivePuzzle ? 'has-gate' : ''}" data-story-round="${r}" style="--node-accent:${t.accent}">
              <div class="srn-top mono">
                <span class="srn-code">${t.code}</span>
                <span class="srn-stab">${t.stability}%</span>
              </div>
              <div class="srn-name">${t.name}</div>
              <div class="srn-sub mono">
                ${cnt.hasActivePuzzle ? '🔐 含未解关卡' : (r === 5 && cnt.unlocked === 0 ? '🔒 绝密封存' : `碎片 ${cnt.unlocked}/${cnt.total}`)}
              </div>
              <div class="srn-glitch-bar"><span style="width:${Math.round(t.glitch * 100)}%"></span></div>
            </button>
          `;
        }).join('')}
      </nav>

      ${nextGate ? `
        <div class="story-gate-banner">
          <div class="sgb-left">
            <span class="sgb-badge mono">🔐 ACTIVE GATE</span>
            <div>
              <strong>当前主线推进被密钥关卡阻塞：R${nextGate.round} · ${esc(nextGate.code)}《${esc(nextGate.title)}》</strong>
              <div class="sgb-sub">解开此服务端密码关卡后，其下方所有后续时间线档案将自动释放。</div>
            </div>
          </div>
          <button type="button" class="st-submit-btn small" data-open-puzzle="${esc(nextGate.id)}">立即前往解密 →</button>
        </div>
      ` : ''}

      ${loading && !data ? `
        <div class="story-glass-empty mono">正在从服务端加密档案库同步剧情碎片…</div>
      ` : error ? `
        <div class="story-glass-empty error">
          <div>⚠ 档案库同步失败：${esc(error)}</div>
          <button type="button" class="story-chip-btn" id="btnRetryStory" style="margin-top:10px">重试连接</button>
        </div>
      ` : activeChapter ? renderFragmentReader(activeChapter, chapters, theme) : renderFragmentGrid(visibleChapters, chapters, currentRound, theme)}
    </div>
  `;

  // Bind BGM controls
  root.querySelector('[data-bgm-toggle]')?.addEventListener('click', async () => {
    try {
      await toggleBgmPlayback();
    } catch (err) {
      handlers.onToast?.(`音频播放受浏览器限制，请再次点击播放：${err.message}`, 'info');
    }
  });
  root.querySelector('#storyBgmVol')?.addEventListener('input', e => {
    setBgmVolume(Number(e.target.value) / 100);
  });

  // Toggle soft glitch mode
  root.querySelector('#btnToggleSoftGlitch')?.addEventListener('click', () => {
    backdropEngine.userSoftGlitch = !backdropEngine.userSoftGlitch;
    renderStoryArchive(root, storyState, session, handlers);
  });

  // Jump to Admin Story CMS
  root.querySelector('#btnGoAdminStory')?.addEventListener('click', () => {
    handlers.onOpenAdminStory?.();
  });

  // Retry fetch
  root.querySelector('#btnRetryStory')?.addEventListener('click', () => {
    handlers.onReloadStory?.();
  });

  // Switch round timeline
  root.querySelectorAll('[data-story-round]').forEach(btn => {
    btn.addEventListener('click', () => {
      handlers.onSelectStoryRound?.(Number(btn.dataset.storyRound));
    });
  });

  // Open active puzzle gate directly from banner or card
  root.querySelectorAll('[data-open-puzzle]').forEach(btn => {
    btn.addEventListener('click', () => {
      const ch = chapters.find(c => c.id === btn.dataset.openPuzzle);
      if (!ch) return;
      openPuzzleTerminalModal(ch, {
        onUnlock: handlers.onUnlockChapter,
        onUnlockedSuccess: (freshData, unlockedId) => {
          handlers.onStoryUnlocked?.(freshData, unlockedId);
        },
      });
    });
  });

  // Open unlocked fragment reader
  root.querySelectorAll('[data-open-chapter]').forEach(btn => {
    btn.addEventListener('click', () => {
      handlers.onOpenChapter?.(btn.dataset.openChapter);
    });
  });

  // Back to fragment grid
  root.querySelector('#btnBackToGrid')?.addEventListener('click', () => {
    handlers.onOpenChapter?.(null);
  });

  // Interactive click-to-reveal redacted text bars
  root.querySelectorAll('.story-redact').forEach(el => {
    const reveal = () => el.classList.toggle('revealed');
    el.addEventListener('click', reveal);
    el.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); reveal(); }
    });
  });

  // Lightbox for CG images
  root.querySelectorAll('[data-cg-zoom]').forEach(btn => {
    btn.addEventListener('click', () => {
      openCgLightbox(btn.dataset.cgZoom, btn.dataset.cgCaption || '');
    });
  });
}

function renderFragmentGrid(visibleChapters, allChapters, currentRound, theme) {
  if (!visibleChapters.length) {
    return `
      <div class="story-glass-empty">
        <div class="mono" style="opacity:0.7;margin-bottom:6px">${esc(theme.sceneLabel)}</div>
        <div>当前阶段（R${currentRound} · ${esc(theme.name)}）暂无已归档的碎片记录。</div>
      </div>
    `;
  }

  return `
    <section class="story-grid-section">
      <div class="story-phase-bar">
        <div>
          <span class="mono st-phase-tag">R${currentRound} · ${esc(theme.name)}</span>
          <span class="st-phase-status">${esc(theme.statusText)}</span>
        </div>
        <span class="mono st-phase-count">共 ${visibleChapters.length} 份档案碎片</span>
      </div>

      <div class="story-fragment-grid">
        ${visibleChapters.map(ch => {
          const isPuzzle = ch.locked && ch.lockReason === 'puzzle';
          const isPrereq = ch.locked && ch.lockReason === 'prerequisite';
          const isRoundLock = ch.locked && ch.lockReason === 'round';
          const isManual = ch.locked && ch.lockReason === 'manual';

          let badgeHtml = `<span class="sf-badge open">✦ 已解码</span>`;
          let cardCls = 'unlocked';
          let actionHtml = `<button type="button" class="sf-action-btn" data-open-chapter="${esc(ch.id)}">阅读档案 →</button>`;
          let teaser = '';

          if (!ch.locked) {
            if (ch.puzzleSolved) {
              badgeHtml = `<span class="sf-badge solved">🔓 密钥已通过</span>`;
            }
            const cleanSnippet = String(ch.content || '')
              .replace(/^>\s*/gm, '')
              .replace(/\*\*|~~/g, '')
              .replace(/\|\|[^|]+\|\|/g, '██████')
              .replace(/\s+/g, ' ')
              .trim();
            teaser = cleanSnippet.slice(0, 96) + (cleanSnippet.length > 96 ? '…' : '');
          } else if (isPuzzle) {
            cardCls = 'locked puzzle';
            badgeHtml = `<span class="sf-badge puzzle">🔐 密码关卡</span>`;
            teaser = ch.puzzlePrompt ? ch.puzzlePrompt.slice(0, 92) + (ch.puzzlePrompt.length > 92 ? '…' : '') : '需要输入正确的解密密钥才能继续推进后续档案。';
            actionHtml = `<button type="button" class="sf-action-btn puzzle" data-open-puzzle="${esc(ch.id)}">🔓 输入密钥解密</button>`;
          } else if (isPrereq) {
            cardCls = 'locked prereq';
            badgeHtml = `<span class="sf-badge prereq">⛔ 前置未解</span>`;
            const gate = ch.blockedBy;
            teaser = gate
              ? `此档案正文已被服务端加密封锁。请先解开前置密码关卡「R${gate.round} · ${gate.code} ${gate.title}」。`
              : '请先解开前置密码关卡后再查看。';
            actionHtml = gate
              ? `<button type="button" class="sf-action-btn ghost" data-open-puzzle="${esc(gate.id)}">前往解开 ${esc(gate.code)} →</button>`
              : `<span class="mono muted" style="font-size:12px">LOCKED</span>`;
          } else if (isRoundLock) {
            cardCls = 'locked round';
            badgeHtml = `<span class="sf-badge round">⏳ R${ch.requiredRound || ch.round} 开放</span>`;
            teaser = `该碎片将在赛程进入第 ${ch.requiredRound || ch.round} 轮（UTC+8）时自动解密。`;
            actionHtml = `<span class="mono sf-sealed-note">WAITING FOR R${ch.requiredRound || ch.round}</span>`;
          } else if (isManual) {
            cardCls = 'locked manual';
            badgeHtml = `<span class="sf-badge manual">🔒 绝密封存</span>`;
            teaser = '信号已归零。等待主办方在终章节点手动解除封存。';
            actionHtml = `<span class="mono sf-sealed-note">SIGNAL SEALED</span>`;
          }

          return `
            <article class="story-frag-card ${cardCls}">
              <div class="sf-head mono">
                <span class="sf-code">${esc(ch.code)}</span>
                ${badgeHtml}
              </div>
              <h3 class="sf-title">${esc(ch.title)}</h3>
              ${ch.subtitle ? `<div class="sf-sub">${esc(ch.subtitle)}</div>` : ''}
              <p class="sf-teaser">${esc(teaser)}</p>
              <div class="sf-foot">
                <span class="mono sf-round-pill">ROUND 0${ch.round}</span>
                ${actionHtml}
              </div>
            </article>
          `;
        }).join('')}
      </div>
    </section>
  `;
}

function renderFragmentReader(chapter, allChapters, theme) {
  const idx = allChapters.findIndex(c => c.id === chapter.id);
  const prev = idx > 0 ? allChapters[idx - 1] : null;
  const next = idx >= 0 && idx < allChapters.length - 1 ? allChapters[idx + 1] : null;

  const renderNavBtn = (target, dirLabel) => {
    if (!target) return '<span></span>';
    if (!target.locked) {
      return `<button type="button" class="sf-action-btn" data-open-chapter="${esc(target.id)}">${dirLabel}：${esc(target.code)} ${esc(target.title)}</button>`;
    }
    if (target.lockReason === 'puzzle') {
      return `<button type="button" class="sf-action-btn puzzle" data-open-puzzle="${esc(target.id)}">🔐 ${dirLabel}（解谜关卡）：${esc(target.code)}</button>`;
    }
    if (target.lockReason === 'prerequisite' && target.blockedBy) {
      return `<button type="button" class="sf-action-btn ghost" data-open-puzzle="${esc(target.blockedBy.id)}">⛔ 需先解开 ${esc(target.blockedBy.code)}</button>`;
    }
    return `<span class="mono sf-sealed-note">${dirLabel}：已封存</span>`;
  };

  return `
    <article class="story-reader-card">
      <div class="sr-topbar">
        <button type="button" class="story-chip-btn" id="btnBackToGrid">← 返回碎片目录</button>
        <div class="mono sr-loc">R${chapter.round} · ${esc(chapter.code)} // ${esc(theme.sceneLabel)}</div>
      </div>

      <header class="sr-header">
        <div class="sr-code-line mono">
          <span>${esc(chapter.code)}</span>
          ${chapter.puzzleSolved ? `<span class="sf-badge solved">🔓 已通过服务端密钥验证</span>` : `<span class="sf-badge open">✦ 观测档案</span>`}
        </div>
        <h2 class="sr-title">${esc(chapter.title)}</h2>
        ${chapter.subtitle ? `<div class="sr-subtitle">${esc(chapter.subtitle)}</div>` : ''}
      </header>

      <div class="sr-body">
        ${formatStoryContent(chapter.content)}
      </div>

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

      <footer class="sr-footer-nav">
        ${renderNavBtn(prev, '← 上一篇')}
        ${renderNavBtn(next, '下一篇 →')}
      </footer>
    </article>
  `;
}
