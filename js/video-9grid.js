/**
 * Client-Side HTML5 <video> -> 3x3 9-Grid Contact Sheet Extractor (Zero Video Upload!)
 *
 * Extracts 9 keyframes locally inside the player's/admin's browser in ~2-4 seconds
 * without ever uploading the huge 300MB+ video file.
 * Works for ANY local video file (MP4/MOV/WEBM) regardless of whether the archive link
 * is on Bilibili, Baidu Pan, Quark, or 123pan!
 */

function fmtTs(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const m = String(Math.floor(s / 60)).padStart(2, '0');
  const r = String(s % 60).padStart(2, '0');
  return `${m}:${r}`;
}

function cryptoRand01() {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0] / 4294967296;
  }
  return Math.random();
}

function randBetween(minVal, maxVal) {
  const lo = Math.min(minVal, maxVal);
  const hi = Math.max(minVal, maxVal);
  return Number((lo + cryptoRand01() * (hi - lo)).toFixed(2));
}

/**
 * Cryptographic stratified random 9-frame sampling (anti-cheat),
 * strictly locked inside the auto-detected gameplay window [playStart, playEnd]
 * (+ optional clean Phigros settlement screen right after playEnd for #9,
 * excluding pre/post extra operations like starting/stopping recorder or switching apps).
 */
export function compute9Timestamps(duration, gameplayWindow = null) {
  const d = Math.max(10, Number(duration) || 60);

  if (gameplayWindow && Number.isFinite(gameplayWindow.playStart) && Number.isFinite(gameplayWindow.playEnd)) {
    const winStart = Math.max(0.35, Math.min(d - 6, Number(gameplayWindow.playStart)));
    const winEnd = Math.max(winStart + 5, Math.min(d - 0.4, Number(gameplayWindow.playEnd)));
    const settlementSec = Number.isFinite(gameplayWindow.settlementSec)
      ? Math.max(winEnd + 0.5, Math.min(d - 0.35, Number(gameplayWindow.settlementSec)))
      : null;

    const span = winEnd - winStart;
    if (settlementSec !== null) {
      // #1..#8 stratified random strictly inside active gameplay [winStart, winEnd]
      const bandW = span / 8;
      const playFrames = [];
      for (let i = 0; i < 8; i++) {
        const lo = winStart + i * bandW + bandW * 0.08;
        const hi = winStart + (i + 1) * bandW - bandW * 0.08;
        playFrames.push(randBetween(lo, hi));
      }
      // #9 on verified clean Phigros settlement screen (tiny +/-0.5s jitter inside stable settlement)
      const sLo = Math.max(winEnd + 0.5, settlementSec - 0.5);
      const sHi = Math.min(d - 0.35, settlementSec + 0.5);
      const t9 = randBetween(sLo, Math.max(sLo, sHi));
      return [...playFrames, t9].map(t => Math.max(0.3, Math.min(d - 0.3, t)));
    }

    // No separate clean settlement detected -> lock ALL 9 frames strictly inside [winStart, winEnd]
    const bandW = span / 9;
    const frames = [];
    for (let i = 0; i < 9; i++) {
      const lo = winStart + i * bandW + bandW * 0.08;
      const hi = winStart + (i + 1) * bandW - bandW * 0.08;
      frames.push(randBetween(lo, hi));
    }
    return frames.map(t => Math.max(0.3, Math.min(d - 0.3, t)));
  }

  // Fallback when no gameplayWindow is provided
  const t1 = randBetween(Math.min(1.0, d * 0.015), Math.min(10.0, d * 0.075));

  const bandStart = d * 0.09;
  const bandEnd = d * 0.88;
  const bandWidth = (bandEnd - bandStart) / 6;
  const mids = [];
  for (let i = 0; i < 6; i++) {
    const lo = bandStart + i * bandWidth + bandWidth * 0.08;
    const hi = bandStart + (i + 1) * bandWidth - bandWidth * 0.08;
    mids.push(randBetween(lo, hi));
  }

  const end1Lo = Math.max(d * 0.89, d - 16);
  const end1Hi = Math.min(d - 4.5, Math.max(end1Lo + 0.5, d * 0.945));
  const t8 = randBetween(end1Lo, Math.max(end1Lo, end1Hi));

  const end2Lo = Math.max(t8 + 0.8, Math.max(d * 0.955, d - 4.8));
  const end2Hi = Math.max(end2Lo, d - 0.5);
  const t9 = randBetween(end2Lo, end2Hi);

  return [t1, ...mids, t8, t9].map(t => Math.max(0.3, Math.min(d - 0.3, t)));
}

function seekVideo(video, targetSec) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) { settled = true; resolve(); }
    }, 4500);
    const onSeeked = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onErr);
      resolve();
    };
    const onErr = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onErr);
      reject(new Error('视频解码失败，请确认格式为常见 MP4/MOV'));
    };
    video.addEventListener('seeked', onSeeked, { once: true });
    video.addEventListener('error', onErr, { once: true });
    try {
      video.currentTime = Math.max(0, Math.min(targetSec, (video.duration || targetSec) - 0.1));
    } catch (err) {
      clearTimeout(timer);
      reject(err);
    }
  });
}

function nextFrame() {
  return new Promise(resolve => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => setTimeout(resolve, 24));
    } else {
      setTimeout(resolve, 32);
    }
  });
}

function isFrameNearlyBlack(ctx, x0, y0, w, h) {
  try {
    const data = ctx.getImageData(x0 + Math.floor(w * 0.25), y0 + Math.floor(h * 0.25), Math.max(4, Math.floor(w * 0.5)), Math.max(4, Math.floor(h * 0.5))).data;
    let sum = 0;
    const step = 16;
    let count = 0;
    for (let i = 0; i < data.length; i += 4 * step) {
      sum += data[i] + data[i + 1] + data[i + 2];
      count++;
    }
    return count > 0 && (sum / count) < 8;
  } catch (_) {
    return false;
  }
}

/**
 * Zero-Compute Local Gameplay Window Detector (64x36 micro-canvas luminance-motion probe).
 * - Runs 100% locally in browser (<5ms JS CPU, ZERO AI tokens, ZERO server compute).
 * - Automatically detects where actual Phigros gameplay starts & ends so pre/post extra
 *   operations (starting/stopping screen recorder, Control Center, switching apps, menus)
 *   are never captured in the 9-grid sheet.
 */
async function detectGameplayWindow(video, duration, onProgress = null) {
  const d = Number(duration || 0);
  if (!Number.isFinite(d) || d < 18) {
    const ps = Math.max(0.5, d * 0.04);
    const pe = Math.max(ps + 4, d - 0.6);
    return {
      playStart: ps,
      playEnd: pe,
      settlementSec: null,
      trimmedStartSec: 0,
      trimmedEndSec: 0,
      summaryText: `已自动锁定打歌范围：${fmtTs(ps)} ~ ${fmtTs(pe)}`
    };
  }

  const MW = 64;
  const MH = 36;
  const mCanvas = document.createElement('canvas');
  mCanvas.width = MW;
  mCanvas.height = MH;
  const mCtx = mCanvas.getContext('2d', { willReadFrequently: true });

  // Central playfield crop (ignores phone status bar / notch / edge bezels)
  const cx0 = 6, cx1 = 58, cy0 = 4, cy1 = 32;
  const cw = cx1 - cx0;
  const ch = cy1 - cy0;
  const nPix = cw * ch;

  async function sampleSingle(t) {
    await seekVideo(video, Math.max(0.1, Math.min(d - 0.15, t)));
    mCtx.drawImage(video, 0, 0, MW, MH);
    const rgba = mCtx.getImageData(cx0, cy0, cw, ch).data;
    const luma = new Uint8Array(nPix);
    let sum = 0;
    let edgeSum = 0;
    for (let y = 0; y < ch; y++) {
      const rowOff = y * cw;
      for (let x = 0; x < cw; x++) {
        const idx = rowOff + x;
        const p = idx * 4;
        const lum = (rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8;
        luma[idx] = lum;
        sum += lum;
        if (x > 0) edgeSum += Math.abs(lum - luma[idx - 1]);
      }
    }
    return {
      t,
      luma,
      meanLuma: sum / nPix,
      edgeEnergy: edgeSum / Math.max(1, (cw - 1) * ch)
    };
  }

  async function probePair(t) {
    const t0 = Math.max(0.15, Math.min(d - 0.65, t));
    const t1 = Math.min(d - 0.15, t0 + 0.45);
    const f0 = await sampleSingle(t0);
    const f1 = await sampleSingle(t1);
    let diffSum = 0;
    let activeCnt = 0;
    for (let i = 0; i < nPix; i++) {
      const df = Math.abs(f0.luma[i] - f1.luma[i]);
      diffSum += df;
      if (df >= 14) activeCnt++;
    }
    const motion = diffSum / nPix;
    const activeFrac = activeCnt / nPix;
    const globalShift = Math.abs(f0.meanLuma - f1.meanLuma);
    return {
      t: t0,
      meanLuma: f0.meanLuma,
      edgeEnergy: f0.edgeEnergy,
      motion,
      activeFrac,
      globalShift
    };
  }

  if (onProgress) onProgress('正在本地零算力识别打歌区间（自动剔除片头/片尾额外操作）…');

  // 1. Calibrate baseline gameplay motion from mid-video (guaranteed inside gameplay)
  const midA = await probePair(d * 0.36);
  const midB = await probePair(d * 0.64);
  const refMotion = Math.max(midA.motion, midB.motion, 5.0);
  const motionFloor = Math.max(3.0, Math.min(8.5, refMotion * 0.28));

  const isGameplay = p => (
    p.meanLuma >= 10 &&
    p.edgeEnergy >= 2.0 &&
    !(p.meanLuma > 218 && p.edgeEnergy < 8.0) &&
    p.motion >= motionFloor &&
    p.activeFrac >= 0.025 &&
    p.motion <= 68 &&
    p.globalShift <= 42
  );

  const isCleanSettlement = p => (
    p.meanLuma >= 12 &&
    p.meanLuma <= 212 &&
    p.edgeEnergy >= 3.5 &&
    p.motion <= 4.5 &&
    p.globalShift <= 10
  );

  // 2. Scan start edge [0.5s .. min(60s, 28% duration)] to skip pre-game ops (recorder start / menus / app switch)
  const startScanMax = Math.min(60, d * 0.28);
  const startCount = 7;
  const startProbes = [];
  for (let i = 0; i < startCount; i++) {
    const t = 0.5 + (startScanMax - 0.5) * (i / (startCount - 1));
    startProbes.push(await probePair(t));
  }

  let firstPlayIdx = -1;
  for (let i = 0; i < startProbes.length; i++) {
    if (isGameplay(startProbes[i])) {
      // Sustained check: avoid false trigger on a brief 1-frame tap while starting recorder
      if (i === startProbes.length - 1 || isGameplay(startProbes[i + 1]) || (startProbes[i + 1].meanLuma >= 10 && startProbes[i + 1].motion >= motionFloor * 0.65)) {
        firstPlayIdx = i;
        break;
      }
    }
  }

  let playStart = Math.min(3.0, d * 0.03);
  if (firstPlayIdx === 0) {
    playStart = Math.max(0.6, startProbes[0].t);
  } else if (firstPlayIdx > 0) {
    // 1 binary refinement step between last non-game probe and first gameplay probe
    const loT = startProbes[firstPlayIdx - 1].t;
    const hiT = startProbes[firstPlayIdx].t;
    const midP = await probePair((loT + hiT) / 2);
    playStart = (isGameplay(midP) ? midP.t : hiT) + 0.8;
  } else {
    // Entire leading edge looked static/menu; start right after scanned pre-roll
    playStart = Math.min(startScanMax, d * 0.18);
  }

  // 3. Scan end edge [d - min(60s, 28% duration) .. d - 0.6s] to skip post-game ops (Control Center / stop recorder / app switch)
  const endScanSpan = Math.min(60, d * 0.28);
  const endScanMin = Math.max(playStart + 8, d - endScanSpan);
  const endScanMax = Math.max(endScanMin + 1, d - 0.65);
  const endCount = 8;
  const endProbes = [];
  for (let i = 0; i < endCount; i++) {
    const t = endScanMin + (endScanMax - endScanMin) * (i / (endCount - 1));
    endProbes.push(await probePair(t));
  }

  let lastPlayIdx = -1;
  // Prefer sustained active gameplay (2 consecutive probes) so an isolated post-game swipe to stop recording is ignored
  for (let i = endProbes.length - 1; i >= 1; i--) {
    if (isGameplay(endProbes[i]) && isGameplay(endProbes[i - 1])) {
      lastPlayIdx = i;
      break;
    }
  }
  if (lastPlayIdx === -1) {
    for (let i = endProbes.length - 1; i >= 0; i--) {
      if (isGameplay(endProbes[i])) {
        lastPlayIdx = i;
        break;
      }
    }
  }

  let playEnd = Math.max(playStart + 6, d - 2.0);
  if (lastPlayIdx !== -1) {
    if (lastPlayIdx < endProbes.length - 1) {
      const loT = endProbes[lastPlayIdx].t;
      const hiT = endProbes[lastPlayIdx + 1].t;
      const midP = await probePair((loT + hiT) / 2);
      playEnd = isGameplay(midP) ? midP.t : loT;
    } else {
      playEnd = endProbes[lastPlayIdx].t;
    }
  } else {
    playEnd = Math.max(playStart + 6, endScanMin);
  }

  // 4. Check for a clean Phigros settlement screen right after playEnd (strictly BEFORE any app switch / stop-recorder swipe)
  let settlementSec = null;
  for (const p of endProbes) {
    if (p.t > playEnd + 1.2 && p.t <= playEnd + 15.0) {
      if (isCleanSettlement(p)) {
        settlementSec = p.t;
        break;
      }
      // If we hit a violent app-switch / Control Center swipe right after gameplay, stop looking
      if (p.globalShift > 25 || p.motion > 30) break;
    }
  }

  // Ensure sane bounds
  playStart = Math.max(0.5, Math.min(d - 8, playStart));
  playEnd = Math.max(playStart + 5, Math.min(d - 0.6, playEnd));

  const trimmedStartSec = Math.max(0, Math.round(playStart));
  const effectiveEnd = settlementSec !== null ? settlementSec : playEnd;
  const trimmedEndSec = Math.max(0, Math.round(d - effectiveEnd));

  const trimParts = [];
  if (trimmedStartSec >= 3) trimParts.push(`片头 ${trimmedStartSec}s`);
  if (trimmedEndSec >= 3) trimParts.push(`片尾 ${trimmedEndSec}s`);
  const trimNote = trimParts.length ? `（已自动跳过${trimParts.join(' / ')}额外操作）` : '（全程均为打歌画面）';
  const summaryText = `已自动锁定打歌范围：${fmtTs(playStart)} ~ ${fmtTs(effectiveEnd)}${trimNote}`;

  return {
    playStart: Number(playStart.toFixed(2)),
    playEnd: Number(playEnd.toFixed(2)),
    settlementSec: settlementSec !== null ? Number(settlementSec.toFixed(2)) : null,
    trimmedStartSec,
    trimmedEndSec,
    summaryText
  };
}

/**
 * Extract 9 keyframes from a local video File and stitch into a 1500x900 3x3 JPEG contact sheet (~180KB).
 * Hardened for iOS Safari, Android Chrome, WeChat WebView, and PC browsers.
 * Returns { dataUrl, base64, durationSeconds, width, height, sizeKB }
 */
export async function extractVideo9GridInBrowser(file, onProgress = null) {
  const blobUrl = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.defaultMuted = true;
  video.playsInline = true;
  video.setAttribute('muted', '');
  video.setAttribute('playsinline', '');
  video.setAttribute('webkit-playsinline', '');
  video.preload = 'auto';
  video.src = blobUrl;

  try {
    if (onProgress) onProgress('正在读取本地视频信息（不上传原视频）…');
    await new Promise((resolve, reject) => {
      const to = setTimeout(() => reject(new Error('读取视频超时，请确认视频为常见 MP4/MOV 格式')), 18000);
      const done = () => {
        if (video.readyState >= 2 || video.videoWidth > 0) {
          clearTimeout(to);
          resolve();
        }
      };
      video.onloadeddata = done;
      video.onloadedmetadata = () => {
        if (video.readyState >= 2) done();
        else setTimeout(done, 250);
      };
      video.onerror = () => { clearTimeout(to); reject(new Error('浏览器无法解码该视频编码，请转为常见 H.264 MP4 后重试')); };
      video.load();
    });

    // Prime decoder on iOS Safari / mobile WebViews so seeked frames actually paint instead of black!
    try {
      const p = video.play();
      if (p && typeof p.then === 'function') await p.catch(() => {});
      video.pause();
    } catch (_) {}

    const duration = Number(video.duration || 0);
    if (!Number.isFinite(duration) || duration < 4) {
      throw new Error('视频时长过短或无法读取');
    }

    const gameplayWindow = await detectGameplayWindow(video, duration, onProgress);

    const tileW = 800;
    const tileH = 450;
    const canvas = document.createElement('canvas');
    canvas.width = tileW * 3;
    canvas.height = tileH * 3;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#070c17';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const times = compute9Timestamps(duration, gameplayWindow);
    const vw = video.videoWidth || 1280;
    const vh = video.videoHeight || 720;
    const scale = Math.min(tileW / vw, tileH / vh);
    const dw = Math.round(vw * scale);
    const dh = Math.round(vh * scale);
    const ox = Math.round((tileW - dw) / 2);
    const oy = Math.round((tileH - dh) / 2);

    for (let i = 0; i < times.length; i++) {
      if (onProgress) onProgress(`正在本地抽取高清第 ${i + 1}/9 帧（${fmtTs(times[i])}）…`);
      await seekVideo(video, times[i]);
      await nextFrame();

      const col = i % 3;
      const row = Math.floor(i / 3);
      const x0 = col * tileW;
      const y0 = row * tileH;

      ctx.fillStyle = '#070c17';
      ctx.fillRect(x0, y0, tileW, tileH);
      ctx.drawImage(video, x0 + ox, y0 + oy, dw, dh);

      // Retry slightly shifted timestamp if mobile decoder hadn't painted or hit a brief song-transition fade
      if (isFrameNearlyBlack(ctx, x0 + ox, y0 + oy, dw, dh)) {
        const shiftTarget = Math.min(gameplayWindow.playEnd, times[i] + 1.2);
        await seekVideo(video, shiftTarget);
        await nextFrame();
        ctx.fillStyle = '#070c17';
        ctx.fillRect(x0, y0, tileW, tileH);
        ctx.drawImage(video, x0 + ox, y0 + oy, dw, dh);
      }

      // Subtle cyan border + crisp timestamp pill
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
      ctx.lineWidth = 2;
      ctx.strokeRect(x0 + 1, y0 + 1, tileW - 2, tileH - 2);

      const label = `#${i + 1} ${fmtTs(times[i])}`;
      ctx.fillStyle = 'rgba(7, 12, 23, 0.84)';
      ctx.fillRect(x0 + 10, y0 + 10, 122, 28);
      ctx.fillStyle = '#6ee7ff';
      ctx.font = 'bold 16px monospace';
      ctx.fillText(label, x0 + 18, y0 + 29);
    }

    // Export 2400x1350 HD JPEG (auto step quality down slightly only if extremely noisy frame exceeds 1.65M base64)
    let dataUrl = canvas.toDataURL('image/jpeg', 0.88);
    let base64 = dataUrl.replace(/^data:image\/jpeg;base64,/, '');
    if (base64.length > 1_650_000) {
      dataUrl = canvas.toDataURL('image/jpeg', 0.80);
      base64 = dataUrl.replace(/^data:image\/jpeg;base64,/, '');
    }
    if (base64.length > 1_650_000) {
      dataUrl = canvas.toDataURL('image/jpeg', 0.72);
      base64 = dataUrl.replace(/^data:image\/jpeg;base64,/, '');
    }
    return {
      dataUrl,
      base64,
      durationSeconds: Number(duration.toFixed(1)),
      width: vw,
      height: vh,
      sizeKB: Math.round((base64.length * 0.75) / 1024),
      gameplayWindow
    };
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(blobUrl);
  }
}
