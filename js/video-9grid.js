/**
 * Client-Side HTML5 <video> -> 3x3 9-Grid Contact Sheet Extractor (Zero Video Upload!)
 *
 * Extracts 9 keyframes locally inside the player's/admin's browser in ~3-5 seconds
 * without ever uploading the huge 300MB+ video file:
 *   - #1 ~ #8: Cryptographic stratified random frames strictly inside active gameplay
 *              (auto-trimming pre/post extra operations like starting/stopping recorder).
 *   - #9:      Automatically detected & FIXED Phigros settlement screen frame (结算画面),
 *              waits for score count-up animation to settle and cuts off before app-switch
 *              or Control Center swipes — working for both 实拍手元 and 设备内录屏元.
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
 * Compare two grayscale micro-frames of equal pixel length.
 * Uses `quietFrac` (fraction of pixels with |Δluma| <= 12) so real handcam videos
 * where hands lift off or shift near the edges still score as stable on settlement screens.
 */
export function diffLumaFrames(lumaA, meanA, lumaB, meanB) {
  const n = Math.min(lumaA.length, lumaB.length);
  if (n <= 0) {
    return { meanDiff: 99, quietFrac: 0, activeFrac: 1, globalShift: 99 };
  }
  let diffSum = 0;
  let quietCnt = 0;
  let activeCnt = 0;
  for (let i = 0; i < n; i++) {
    const df = Math.abs(lumaA[i] - lumaB[i]);
    diffSum += df;
    if (df <= 12) quietCnt++;
    if (df >= 16) activeCnt++;
  }
  return {
    meanDiff: diffSum / n,
    quietFrac: quietCnt / n,
    activeFrac: activeCnt / n,
    globalShift: Math.abs(meanA - meanB)
  };
}

/**
 * Pure multi-signal Phigros Settlement Screen Detector over chronological tail samples.
 * Each sample: { t, luma, meanLuma, lumaStd, edgeEnergy, sharpEdgeFrac }
 *
 * Strategy:
 * 1. Reject dark fades, whiteout flashes, and featureless/occluded frames.
 * 2. Compute neighbor stability (`quietFrac` + `meanDiff` + `globalShift`) so both
 *    pixel-exact screen recordings AND slightly shaky/hand-lifting handcams pass cleanly.
 * 3. Group adjacent scene-consistent stable frames into chronological plateaus.
 *    The FIRST sustained plateau after `playEnd` is the Phigros settlement screen;
 *    any later plateau after a sharp scene cut (Control Center / Home / app switch) is ignored.
 * 4. Inside the winning settlement plateau, pick the peak settled frame (after Phigros's
 *    score count-up / Course Mode 3-song card fly-in finishes, and safely before exit tap).
 */
/**
 * Pure binary header inspector for MP4 / QuickTime (.mov) containers.
 * Detects iOS HDR (Dolby Vision Profile 8.4 `dvh1`/`dvhe`/`dvcC`/`dvvC`,
 * HLG `colr/nclx` transfer=18, HDR10/PQ transfer=16, `mdcv`/`clli`) and HEVC (`hvc1`/`hev1`)
 * in <2ms using only the file's leading & trailing metadata slices (never copies video payload).
 */
export function inspectVideoBytesMeta(headBytes, tailBytes = null, fileName = '', mimeType = '') {
  const chunks = [headBytes, tailBytes].filter(b => b && b.length >= 8);

  const hasFourCC = (cc) => {
    const c0 = cc.charCodeAt(0), c1 = cc.charCodeAt(1), c2 = cc.charCodeAt(2), c3 = cc.charCodeAt(3);
    for (const buf of chunks) {
      for (let i = 0; i <= buf.length - 4; i++) {
        if (buf[i] === c0 && buf[i + 1] === c1 && buf[i + 2] === c2 && buf[i + 3] === c3) {
          return true;
        }
      }
    }
    return false;
  };

  // Detect ISO/QuickTime `colr` + `nclx` / `nclc` color parameters:
  // [c o l r][n c l x][primaries:u16][transfer:u16][matrix:u16]
  let hdrTransfer = null;
  let bt2020 = false;
  for (const buf of chunks) {
    for (let i = 0; i <= buf.length - 14; i++) {
      if (
        buf[i] === 0x63 && buf[i + 1] === 0x6f && buf[i + 2] === 0x6c && buf[i + 3] === 0x72 && // 'colr'
        buf[i + 4] === 0x6e && buf[i + 5] === 0x63 && buf[i + 6] === 0x6c &&
        (buf[i + 7] === 0x78 || buf[i + 7] === 0x63) // 'nclx' or 'nclc'
      ) {
        const primaries = (buf[i + 8] << 8) | buf[i + 9];
        const transfer = (buf[i + 10] << 8) | buf[i + 11];
        if (primaries === 9) bt2020 = true; // BT.2020
        if (transfer === 18) hdrTransfer = 'hlg'; // ARIB STD-B67 (iOS HDR / Dolby Vision 8.4)
        else if (transfer === 16) hdrTransfer = 'pq'; // SMPTE ST 2084 (HDR10)
      }
    }
  }

  const lowerName = String(fileName || '').toLowerCase();
  const lowerMime = String(mimeType || '').toLowerCase();
  const isQuickTime = lowerName.endsWith('.mov') || lowerMime.includes('quicktime') || hasFourCC('qt  ');
  const hasDvh1 = hasFourCC('dvh1') || hasFourCC('dvhe');
  const isDolbyVision = hasDvh1 || hasFourCC('dvcC') || hasFourCC('dvvC') || hasFourCC('dvwC');
  const isHevc = hasFourCC('hvc1') || hasFourCC('hev1') || hasDvh1;
  const hasHdrMetaBox = hasFourCC('mdcv') || hasFourCC('clli');
  const isHdr = Boolean(isDolbyVision || hdrTransfer || hasHdrMetaBox || bt2020);

  let hdrLabel = '';
  if (isDolbyVision && hdrTransfer === 'hlg') hdrLabel = 'iOS HDR (Dolby Vision / HLG)';
  else if (isDolbyVision) hdrLabel = 'iOS HDR (Dolby Vision)';
  else if (hdrTransfer === 'hlg') hdrLabel = 'iOS HDR (HLG)';
  else if (hdrTransfer === 'pq') hdrLabel = 'HDR10 (PQ)';
  else if (isHdr) hdrLabel = 'HDR (BT.2020)';

  return {
    isQuickTime,
    isHevc,
    isDolbyVision,
    hasDvh1,
    hdrTransfer,
    bt2020,
    isHdr,
    hdrLabel
  };
}

/**
 * Patch Dolby Vision sample entry FourCCs (`dvh1`->`hvc1`, `dvhe`->`hev1`) in a metadata slice.
 * iOS Dolby Vision Profile 8.4 base layer is 100% standard 10-bit HLG HEVC, so renaming the
 * 4-byte sample entry lets Chromium/Edge decode the base HLG stream natively with zero transcoding.
 */
export function patchDolbyVisionFourCC(bytes) {
  if (!bytes || bytes.length < 4) return { bytes, patched: false };
  const out = new Uint8Array(bytes);
  let patched = false;
  for (let i = 0; i <= out.length - 4; i++) {
    // 'dvh1' -> 'hvc1'
    if (out[i] === 0x64 && out[i + 1] === 0x76 && out[i + 2] === 0x68 && out[i + 3] === 0x31) {
      out[i] = 0x68; out[i + 1] = 0x76; out[i + 2] = 0x63; out[i + 3] = 0x31;
      patched = true;
    } else if (out[i] === 0x64 && out[i + 1] === 0x76 && out[i + 2] === 0x68 && out[i + 3] === 0x65) {
      // 'dvhe' -> 'hev1'
      out[i] = 0x68; out[i + 1] = 0x65; out[i + 2] = 0x76; out[i + 3] = 0x31;
      patched = true;
    }
  }
  return { bytes: out, patched };
}

async function inspectVideoFileHeader(file) {
  const HEAD_MAX = 262144; // 256 KB
  const TAIL_MAX = 524288; // 512 KB (iOS .mov often stores moov at EOF)
  try {
    const size = Number(file?.size || 0);
    const headLen = Math.min(size, HEAD_MAX);
    const headBytes = headLen > 0 ? new Uint8Array(await file.slice(0, headLen).arrayBuffer()) : null;
    const tailStart = Math.max(headLen, size - TAIL_MAX);
    const tailBytes = tailStart < size ? new Uint8Array(await file.slice(tailStart, size).arrayBuffer()) : null;
    const meta = inspectVideoBytesMeta(headBytes, tailBytes, file?.name, file?.type);
    return { ...meta, headBytes, tailBytes, headLen, tailStart, fileSize: size };
  } catch (_) {
    const lowerName = String(file?.name || '').toLowerCase();
    const lowerMime = String(file?.type || '').toLowerCase();
    return {
      isQuickTime: lowerName.endsWith('.mov') || lowerMime.includes('quicktime'),
      isHevc: false,
      isDolbyVision: false,
      hasDvh1: false,
      hdrTransfer: null,
      bt2020: false,
      isHdr: false,
      hdrLabel: '',
      headBytes: null,
      tailBytes: null,
      headLen: 0,
      tailStart: 0,
      fileSize: Number(file?.size || 0)
    };
  }
}

/**
 * Automatic HDR-to-SDR exposure & contrast normalization for canvas tiles.
 * - If the browser already tone-mapped iOS HDR cleanly to SDR, leaves pixels untouched.
 * - If HDR mapped to blown-out/overexposed highlights OR washed-out/milky gray on SDR canvas,
 *   applies fast gentle highlight rolloff / black-point & contrast restoration so Phigros score
 *   digits and gameplay notes stay sharp for AI Vision & human review.
 */
function normalizeHdrTileIfNeeded(ctx, x0, y0, w, h, isHdr) {
  if (!isHdr || w < 16 || h < 16) return false;
  try {
    const img = ctx.getImageData(x0, y0, w, h);
    const data = img.data;
    const hist = new Uint32Array(256);
    let total = 0;
    let clippedWhite = 0;
    const stride = 4; // sample every 4th pixel for fast stats (~22k samples)
    for (let i = 0; i < data.length; i += 4 * stride) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const lum = (r * 77 + g * 150 + b * 29) >> 8;
      hist[lum]++;
      if (r >= 248 && g >= 248 && b >= 248) clippedWhite++;
      total++;
    }
    if (total < 64) return false;

    const pct = (q) => {
      const target = total * q;
      let acc = 0;
      for (let v = 0; v < 256; v++) {
        acc += hist[v];
        if (acc >= target) return v;
      }
      return 255;
    };
    const p05 = pct(0.05);
    const p50 = pct(0.50);
    const p95 = pct(0.95);
    const clipFrac = clippedWhite / total;

    const isOverexposed = (p50 >= 158 && p95 >= 242) || clipFrac >= 0.16;
    const isWashedOut = !isOverexposed && p05 >= 26 && p95 <= 216 && (p95 - p05) <= 170;
    if (!isOverexposed && !isWashedOut) return false;

    // Build 256-entry LUT for near-zero-cost per-pixel tone mapping
    const lut = new Uint8Array(256);
    if (isOverexposed) {
      // Gentle filmic shoulder + gamma compression to recover bright HDR highlights
      const gamma = p50 >= 185 ? 1.32 : 1.18;
      for (let v = 0; v < 256; v++) {
        const x = v / 255;
        const rolled = Math.pow(x, gamma);
        lut[v] = Math.max(0, Math.min(255, Math.round(rolled * 255)));
      }
    } else {
      // HLG/PQ washed-out gray recovery: anchor black point & gently stretch contrast
      const lo = Math.max(0, p05 - 8);
      const hi = Math.min(255, Math.max(lo + 48, p95 + 14));
      const invSpan = 1 / (hi - lo);
      for (let v = 0; v < 256; v++) {
        const t = Math.max(0, Math.min(1, (v - lo) * invSpan));
        const curved = Math.pow(t, 0.94);
        lut[v] = Math.max(0, Math.min(255, Math.round(curved * 255)));
      }
    }

    const satBoost = isWashedOut ? 1.16 : 1.08;
    for (let i = 0; i < data.length; i += 4) {
      const r = lut[data[i]];
      const g = lut[data[i + 1]];
      const b = lut[data[i + 2]];
      const l = (r * 77 + g * 150 + b * 29) >> 8;
      data[i] = Math.max(0, Math.min(255, Math.round(l + (r - l) * satBoost)));
      data[i + 1] = Math.max(0, Math.min(255, Math.round(l + (g - l) * satBoost)));
      data[i + 2] = Math.max(0, Math.min(255, Math.round(l + (b - l) * satBoost)));
    }
    ctx.putImageData(img, x0, y0);
    return true;
  } catch (_) {
    return false;
  }
}

export function scoreSettlementTail(samples, playEnd, duration, options = {}) {
  const d = Math.max(4, Number(duration) || 60);
  if (!Array.isArray(samples) || samples.length === 0) {
    const fb = Number(Math.max(0.3, Math.min(d - 0.3, d - 1.0)).toFixed(2));
    return {
      settlementSec: fb,
      fallbacks: [fb],
      detected: false,
      confidence: 'low',
      plateauRange: null
    };
  }

  const n = samples.length;
  const enriched = samples.map(s => ({
    ...s,
    prevDiff: 99,
    prevQuiet: 0,
    prevShift: 99,
    nextDiff: 99,
    nextQuiet: 0,
    nextShift: 99
  }));

  for (let i = 0; i < n - 1; i++) {
    const cmp = diffLumaFrames(
      enriched[i].luma, enriched[i].meanLuma,
      enriched[i + 1].luma, enriched[i + 1].meanLuma
    );
    enriched[i].nextDiff = cmp.meanDiff;
    enriched[i].nextQuiet = cmp.quietFrac;
    enriched[i].nextShift = cmp.globalShift;
    enriched[i + 1].prevDiff = cmp.meanDiff;
    enriched[i + 1].prevQuiet = cmp.quietFrac;
    enriched[i + 1].prevShift = cmp.globalShift;
  }

  for (let i = 0; i < n; i++) {
    const f = enriched[i];
    const hasPrev = i > 0;
    const hasNext = i < n - 1;
    f.localQuiet = hasPrev && hasNext
      ? Math.max(f.prevQuiet, f.nextQuiet)
      : (hasPrev ? f.prevQuiet : (hasNext ? f.nextQuiet : 0));
    f.interiorQuiet = hasPrev && hasNext
      ? Math.min(f.prevQuiet, f.nextQuiet)
      : f.localQuiet;
    f.bestNeighborDiff = hasPrev && hasNext
      ? Math.min(f.prevDiff, f.nextDiff)
      : (hasPrev ? f.prevDiff : (hasNext ? f.nextDiff : 99));
    f.interiorDiff = hasPrev && hasNext
      ? Math.max(f.prevDiff, f.nextDiff)
      : f.bestNeighborDiff;
    f.bestNeighborShift = hasPrev && hasNext
      ? Math.min(f.prevShift, f.nextShift)
      : (hasPrev ? f.prevShift : (hasNext ? f.nextShift : 99));

    const isHdr = Boolean(options?.isHdr);
    const isWhiteout = f.meanLuma > (isHdr ? 248 : 238) && f.edgeEnergy < (isHdr ? 5.0 : 7.0) && f.lumaStd < (isHdr ? 10 : 14);
    const isBlackout = f.meanLuma < (isHdr ? 7 : 10) || f.lumaStd < (isHdr ? 7 : 10);
    f.isVisualOk = !isBlackout && !isWhiteout && f.edgeEnergy >= (isHdr ? 2.1 : 2.6);

    // Handcam-friendly stability: either >=65% of pixels barely moved OR average diff <= 6.5
    f.isStable = (
      f.isVisualOk &&
      (f.localQuiet >= 0.65 || f.bestNeighborDiff <= 6.5) &&
      f.bestNeighborShift <= 15
    );
  }

  // Group consecutive stable frames belonging to the same visual scene into chronological plateaus
  const plateaus = [];
  let cur = null;
  for (let i = 0; i < n; i++) {
    const f = enriched[i];
    if (!f.isStable) {
      cur = null;
      continue;
    }
    const sameSceneAsPrev = (
      cur !== null &&
      i === cur.lastIdx + 1 &&
      f.prevDiff <= 22 &&
      f.prevQuiet >= 0.56 &&
      f.prevShift <= 20
    );
    if (sameSceneAsPrev) {
      cur.frames.push(f);
      cur.lastIdx = i;
    } else {
      cur = { frames: [f], startIdx: i, lastIdx: i };
      plateaus.push(cur);
    }
  }

  const scoreFrameInPlateau = (f, idxInP, totalInP) => {
    const pos = totalInP > 1 ? idxInP / (totalInP - 1) : 0.5;
    // Wait for Phigros score count-up / Course Mode 3-song card fly-in to settle (~40%-75% into plateau),
    // while keeping a safety margin before any trailing tap / stop-recording movement.
    let progressBonus = 10 - Math.abs(pos - 0.62) * 14;
    if (totalInP >= 3 && idxInP === 0) progressBonus -= 6;
    if (totalInP >= 3 && idxInP === totalInP - 1) progressBonus -= 5;

    const stabilityScore = f.interiorQuiet * 30 + f.localQuiet * 10 - Math.min(f.interiorDiff, 35) * 1.1;
    const clarityScore = Math.min(f.edgeEnergy, 26) * 1.15 + Math.min(f.sharpEdgeFrac, 0.35) * 48 + Math.min(f.lumaStd, 75) * 0.16;
    let lumaPenalty = 0;
    if (f.meanLuma < 18) lumaPenalty += (18 - f.meanLuma) * 0.9;
    if (f.meanLuma > 218) lumaPenalty += (f.meanLuma - 218) * 0.7;

    return stabilityScore + clarityScore + progressBonus - lumaPenalty;
  };

  // Prefer the EARLIEST sustained plateau right after playEnd (ignores post-settlement app switch / Control Center).
  // Skip a tiny 1-frame pre-splash if a sustained >=2-frame settlement plateau follows closely after it.
  const earlyPlateaus = plateaus.filter(p => p.frames[0].t <= playEnd + 22.0);
  const pool = earlyPlateaus.length ? earlyPlateaus : plateaus;
  const sustained = pool.filter(p => p.frames.length >= 2);

  let chosenPlateau = null;
  let confidence = 'low';

  if (sustained.length > 0) {
    // Among sustained plateaus starting soon after playEnd, pick the first rich UI plateau
    const richSustained = sustained.filter(p => {
      const avgEdge = p.frames.reduce((s, f) => s + f.edgeEnergy, 0) / p.frames.length;
      const avgStd = p.frames.reduce((s, f) => s + f.lumaStd, 0) / p.frames.length;
      return avgEdge >= 3.2 && avgStd >= 13.5;
    });
    chosenPlateau = (richSustained[0] || sustained[0]);
    confidence = 'high';
  } else if (pool.length > 0) {
    // Only single-frame stable candidates (e.g. player stopped recording ~1.5-2.5s after settlement appeared)
    chosenPlateau = pool
      .slice()
      .sort((a, b) => {
        const fa = a.frames[0];
        const fb = b.frames[0];
        const sa = fa.localQuiet * 30 + Math.min(fa.edgeEnergy, 24) * 1.1 + fa.sharpEdgeFrac * 40 - Math.max(0, fa.t - (playEnd + 8)) * 0.5;
        const sb = fb.localQuiet * 30 + Math.min(fb.edgeEnergy, 24) * 1.1 + fb.sharpEdgeFrac * 40 - Math.max(0, fb.t - (playEnd + 8)) * 0.5;
        return sb - sa;
      })[0];
    confidence = 'medium';
  }

  if (chosenPlateau) {
    const scored = chosenPlateau.frames
      .map((f, idx) => ({ f, score: scoreFrameInPlateau(f, idx, chosenPlateau.frames.length) }))
      .sort((a, b) => b.score - a.score);
    const best = scored[0].f;
    const fallbacks = scored.slice(0, 4).map(x => Number(x.f.t.toFixed(2)));
    return {
      settlementSec: Number(best.t.toFixed(2)),
      fallbacks,
      detected: true,
      confidence,
      plateauRange: [
        Number(chosenPlateau.frames[0].t.toFixed(2)),
        Number(chosenPlateau.frames[chosenPlateau.frames.length - 1].t.toFixed(2))
      ]
    };
  }

  // Fallback: no clear static plateau (e.g., player cut recording mid-animation or very shaky end).
  // STILL lock #9 to the clearest, calmest non-black tail frame rather than dropping settlement!
  const visualPool = enriched.filter(f => f.isVisualOk);
  const candidates = visualPool.length ? visualPool : enriched;
  const ranked = candidates
    .map(f => {
      const calm = f.localQuiet * 22 - Math.min(f.bestNeighborDiff, 40) * 0.7;
      const clarity = Math.min(f.edgeEnergy, 24) * 1.2 + Math.min(f.sharpEdgeFrac, 0.35) * 45 + Math.min(f.lumaStd, 70) * 0.15;
      const afterPlayBonus = f.t >= playEnd + 1.5 ? 6 : 0;
      return { f, score: calm + clarity + afterPlayBonus };
    })
    .sort((a, b) => b.score - a.score);

  const best = ranked[0].f;
  return {
    settlementSec: Number(best.t.toFixed(2)),
    fallbacks: ranked.slice(0, 4).map(x => Number(x.f.t.toFixed(2))),
    detected: false,
    confidence: 'low',
    plateauRange: null
  };
}

/**
 * Cryptographic stratified random 8-frame gameplay sampling (#1..#8)
 * + 1 automatically identified & FIXED settlement frame (#9).
 *
 * #9 NEVER applies destructive random jitter and NEVER gets dropped back into gameplay.
 */
export function compute9Timestamps(duration, gameplayWindow = null) {
  const d = Math.max(4, Number(duration) || 60);

  if (gameplayWindow && Number.isFinite(gameplayWindow.playStart) && Number.isFinite(gameplayWindow.playEnd)) {
    const rawSettlement = Number.isFinite(gameplayWindow.settlementSec)
      ? Math.max(0.4, Math.min(d - 0.15, Number(gameplayWindow.settlementSec)))
      : Math.max(0.4, d - 0.8);

    const winStart = Math.max(0.3, Math.min(rawSettlement - 2.5, Number(gameplayWindow.playStart)));
    // Keep #1..#8 strictly BEFORE the fixed #9 settlement frame so #8 never duplicates #9
    const maxPlayEnd = Math.max(winStart + 1.6, rawSettlement - 0.8);
    const winEnd = Math.max(winStart + 1.6, Math.min(maxPlayEnd, Number(gameplayWindow.playEnd)));

    const span = Math.max(1.2, winEnd - winStart);
    const bandW = span / 8;
    const playFrames = [];
    for (let i = 0; i < 8; i++) {
      const lo = winStart + i * bandW + bandW * 0.08;
      const hi = winStart + (i + 1) * bandW - bandW * 0.08;
      playFrames.push(randBetween(lo, hi));
    }

    // #9 is strictly FIXED on the verified settlement timestamp (zero jitter!)
    const t9 = Number(Math.max(0.3, Math.min(d - 0.15, rawSettlement)).toFixed(2));
    return [...playFrames.map(t => Number(Math.max(0.25, Math.min(d - 0.25, t)).toFixed(2))), t9];
  }

  // Fallback when no gameplayWindow is provided: #1..#8 stratified random gameplay, #9 fixed near end
  const playStart = Math.min(1.5, d * 0.02);
  const playEnd = Math.max(playStart + 2.0, d * 0.90);
  const bandW = (playEnd - playStart) / 8;
  const playFrames = [];
  for (let i = 0; i < 8; i++) {
    const lo = playStart + i * bandW + bandW * 0.08;
    const hi = playStart + (i + 1) * bandW - bandW * 0.08;
    playFrames.push(randBetween(lo, hi));
  }
  const t9 = Number(Math.max(playEnd + 0.3, d - Math.min(2.0, d * 0.05)).toFixed(2));
  return [...playFrames, t9].map(t => Number(Math.max(0.25, Math.min(d - 0.15, t)).toFixed(2)));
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
      video.currentTime = Math.max(0, Math.min(targetSec, Math.max(0.05, (video.duration || targetSec) - 0.08)));
    } catch (err) {
      clearTimeout(timer);
      reject(err);
    }
  });
}

function waitForDecodedFrame(video) {
  return new Promise(resolve => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    const fallbackTimer = setTimeout(finish, 95);
    const afterReady = () => {
      if (typeof video?.requestVideoFrameCallback === 'function') {
        try {
          video.requestVideoFrameCallback(() => {
            clearTimeout(fallbackTimer);
            finish();
          });
          return;
        } catch (_) {}
      }
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => setTimeout(() => {
          clearTimeout(fallbackTimer);
          finish();
        }, 28));
      } else {
        setTimeout(() => { clearTimeout(fallbackTimer); finish(); }, 36);
      }
    };
    if (video && video.readyState < 2) {
      const onCanPlay = () => {
        video.removeEventListener('canplay', onCanPlay);
        afterReady();
      };
      video.addEventListener('canplay', onCanPlay, { once: true });
      setTimeout(afterReady, 50);
    } else {
      afterReady();
    }
  });
}

function isFrameNearlyBlack(ctx, x0, y0, w, h) {
  try {
    const data = ctx.getImageData(
      x0 + Math.floor(w * 0.2),
      y0 + Math.floor(h * 0.2),
      Math.max(4, Math.floor(w * 0.6)),
      Math.max(4, Math.floor(h * 0.6))
    ).data;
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
 * Zero-Compute Local Gameplay Window & Settlement Screen Detector (96x54 micro-canvas).
 * - Runs 100% locally in browser (ZERO AI tokens, ZERO server compute).
 * - Detects active gameplay window [playStart, playEnd] to exclude pre/post recorder/app ops.
 * - Runs a dedicated dense sequential tail scan after playEnd to automatically identify
 *   and lock #9 onto the clearest settled Phigros settlement screen frame.
 */
async function detectGameplayWindow(video, duration, onProgress = null, headerMeta = null) {
  const d = Number(duration || 0);
  const isHdr = Boolean(headerMeta?.isHdr);
  const hdrTag = isHdr ? ` [${headerMeta.hdrLabel || 'iOS HDR'} 自动适配]` : '';
  const MW = 96;
  const MH = 54;
  const mCanvas = document.createElement('canvas');
  mCanvas.width = MW;
  mCanvas.height = MH;
  const mCtx = mCanvas.getContext('2d', { willReadFrequently: true, colorSpace: 'srgb' }) || mCanvas.getContext('2d', { willReadFrequently: true });

  // Central playfield crop (ignores phone status bar / notch / edge bezels)
  const cx0 = 8, cx1 = 88, cy0 = 6, cy1 = 48;
  const cw = cx1 - cx0;
  const ch = cy1 - cy0;
  const nPix = cw * ch;

  async function sampleSingle(t) {
    const clampedT = Math.max(0.08, Math.min(d - 0.12, t));
    await seekVideo(video, clampedT);
    mCtx.drawImage(video, 0, 0, MW, MH);
    const rgba = mCtx.getImageData(cx0, cy0, cw, ch).data;
    const luma = new Uint8Array(nPix);
    let sum = 0;
    let sumSq = 0;
    let edgeSum = 0;
    let edgeCnt = 0;
    let sharpCnt = 0;

    for (let y = 0; y < ch; y++) {
      const rowOff = y * cw;
      for (let x = 0; x < cw; x++) {
        const idx = rowOff + x;
        const p = idx * 4;
        const lum = (rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8;
        luma[idx] = lum;
        sum += lum;
        sumSq += lum * lum;
        if (x > 0 && y > 0) {
          const g = (Math.abs(lum - luma[idx - 1]) + Math.abs(lum - luma[idx - cw])) * 0.5;
          edgeSum += g;
          edgeCnt++;
          if (g >= 26) sharpCnt++;
        }
      }
    }
    const meanLuma = sum / nPix;
    const variance = Math.max(0, sumSq / nPix - meanLuma * meanLuma);
    return {
      t: clampedT,
      luma,
      meanLuma,
      lumaStd: Math.sqrt(variance),
      edgeEnergy: edgeSum / Math.max(1, edgeCnt),
      sharpEdgeFrac: sharpCnt / Math.max(1, edgeCnt)
    };
  }

  async function probePair(t) {
    const t0 = Math.max(0.12, Math.min(d - 0.6, t));
    const t1 = Math.min(d - 0.12, t0 + 0.45);
    const f0 = await sampleSingle(t0);
    const f1 = await sampleSingle(t1);
    const cmp = diffLumaFrames(f0.luma, f0.meanLuma, f1.luma, f1.meanLuma);
    return {
      t: t0,
      meanLuma: f0.meanLuma,
      lumaStd: f0.lumaStd,
      edgeEnergy: f0.edgeEnergy,
      sharpEdgeFrac: f0.sharpEdgeFrac,
      motion: cmp.meanDiff,
      quietFrac: cmp.quietFrac,
      activeFrac: cmp.activeFrac,
      globalShift: cmp.globalShift
    };
  }

  function buildSettlementScanTimes(playEndTs, playStartTs) {
    let scanStart = Math.max(playStartTs + 2.0, playEndTs + 0.6);
    let scanEnd = Math.min(d - 0.15, playEndTs + 36.0);
    if (scanEnd - scanStart < 1.2) {
      scanStart = Math.max(0.4, Math.min(d - 1.5, d - Math.min(8.0, d * 0.42)));
      scanEnd = Math.max(scanStart + 0.5, d - 0.15);
    }

    const raw = [];
    // Phase 1: dense sampling in the golden 0.6s..13s post-gameplay zone (captures short & course-mode settlements)
    const goldenEnd = Math.min(scanEnd, scanStart + 12.5);
    const goldenSpan = Math.max(0.4, goldenEnd - scanStart);
    const goldenCount = Math.max(4, Math.min(11, Math.round(goldenSpan / 1.15) + 1));
    for (let i = 0; i < goldenCount; i++) {
      raw.push(scanStart + goldenSpan * (i / Math.max(1, goldenCount - 1)));
    }
    // Phase 2: extended tail coverage (if player stayed on settlement or delayed transition)
    if (scanEnd > goldenEnd + 1.5) {
      const extSpan = scanEnd - goldenEnd;
      const extCount = Math.max(2, Math.min(5, Math.round(extSpan / 4.0)));
      for (let i = 1; i <= extCount; i++) {
        raw.push(goldenEnd + extSpan * (i / extCount));
      }
    }
    // Always cover the very last seconds in case the player cut right after settlement appeared
    if (d - 1.2 >= scanStart && d - 1.2 <= scanEnd) raw.push(d - 1.2);
    if (d - 0.35 >= scanStart && d - 0.35 <= scanEnd) raw.push(d - 0.35);

    raw.sort((a, b) => a - b);
    const deduped = [];
    for (const t of raw) {
      if (!deduped.length || t - deduped[deduped.length - 1] >= 0.45) {
        deduped.push(Number(t.toFixed(2)));
      }
    }
    return deduped;
  }

  // Short clips (< 18s): still scan tail to automatically fix #9 onto settlement!
  if (!Number.isFinite(d) || d < 18) {
    if (onProgress) onProgress('正在本地自动识别结尾结算画面…');
    const ps = Math.max(0.35, d * 0.04);
    const roughEnd = Math.max(ps + 2.0, d * 0.68);
    const tailTimes = buildSettlementScanTimes(roughEnd, ps);
    const tailSamples = [];
    for (const t of tailTimes) tailSamples.push(await sampleSingle(t));
    const settle = scoreSettlementTail(tailSamples, roughEnd, d, { isHdr });
    const pe = Math.max(ps + 1.6, Math.min(roughEnd, settle.settlementSec - 0.8));
    const settleHint = settle.detected
      ? `并已固定截取 #9 结算画面（${fmtTs(settle.settlementSec)}）`
      : `并已截取结尾帧 #9（${fmtTs(settle.settlementSec)}）`;
    return {
      playStart: Number(ps.toFixed(2)),
      playEnd: Number(pe.toFixed(2)),
      settlementSec: settle.settlementSec,
      settlementFallbacks: settle.fallbacks,
      settlementDetected: settle.detected,
      settlementConfidence: settle.confidence,
      isHdr,
      hdrLabel: headerMeta?.hdrLabel || '',
      trimmedStartSec: 0,
      trimmedEndSec: 0,
      summaryText: `已锁定打歌范围 ${fmtTs(ps)} ~ ${fmtTs(pe)}，${settleHint}${hdrTag}`
    };
  }

  if (onProgress) onProgress(isHdr ? `已识别 ${headerMeta.hdrLabel || 'iOS HDR'} 格式，正在本地识别打歌区间与结算画面…` : '正在本地零算力识别打歌区间与结尾结算画面…');

  // 1. Calibrate baseline gameplay motion from mid-video (guaranteed inside gameplay)
  const midA = await probePair(d * 0.35);
  const midB = await probePair(d * 0.65);
  const refMotion = Math.max(midA.motion, midB.motion, 5.0);
  const motionFloor = Math.max(2.6, Math.min(8.0, refMotion * 0.25));

  const isGameplay = p => (
    p.meanLuma >= (isHdr ? 7 : 9) &&
    p.edgeEnergy >= (isHdr ? 1.7 : 2.0) &&
    !(p.meanLuma > (isHdr ? 245 : 232) && p.edgeEnergy < 7.0) &&
    p.motion >= motionFloor &&
    p.activeFrac >= 0.022 &&
    p.motion <= 76 &&
    p.globalShift <= 48
  );

  // 2. Scan start edge [0.5s .. min(60s, 28% duration)] to skip pre-game ops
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
      if (
        i === startProbes.length - 1 ||
        isGameplay(startProbes[i + 1]) ||
        (startProbes[i + 1].meanLuma >= 9 && startProbes[i + 1].motion >= motionFloor * 0.65)
      ) {
        firstPlayIdx = i;
        break;
      }
    }
  }

  let playStart = Math.min(3.0, d * 0.03);
  if (firstPlayIdx === 0) {
    playStart = Math.max(0.6, startProbes[0].t);
  } else if (firstPlayIdx > 0) {
    const loT = startProbes[firstPlayIdx - 1].t;
    const hiT = startProbes[firstPlayIdx].t;
    const midP = await probePair((loT + hiT) / 2);
    playStart = (isGameplay(midP) ? midP.t : hiT) + 0.8;
  } else {
    playStart = Math.min(startScanMax, d * 0.18);
  }

  // 3. Scan end edge [d - min(75s, 35% duration) .. d - 0.65s] with 10 probes + 2-step binary refinement
  const endScanSpan = Math.min(75, d * 0.35);
  let endScanMin = Math.max(playStart + 8, d - endScanSpan);
  const endScanMax = Math.max(endScanMin + 1, d - 0.65);
  const endCount = 10;
  let endProbes = [];
  for (let i = 0; i < endCount; i++) {
    const t = endScanMin + (endScanMax - endScanMin) * (i / (endCount - 1));
    endProbes.push(await probePair(t));
  }

  const findLastGameplayIdx = probes => {
    for (let i = probes.length - 1; i >= 1; i--) {
      if (isGameplay(probes[i]) && isGameplay(probes[i - 1])) return i;
    }
    for (let i = probes.length - 1; i >= 0; i--) {
      if (isGameplay(probes[i])) return i;
    }
    return -1;
  };

  let lastPlayIdx = findLastGameplayIdx(endProbes);

  // Long static-tail rescue: if entire last 35% was static (e.g. forgot to stop recording for 60s+),
  // probe backwards into the middle of the video to locate where gameplay actually ended!
  if (lastPlayIdx === -1 && endScanMin > playStart + 14) {
    const deepMin = Math.max(playStart + 6, d * 0.25);
    const deepProbes = [];
    for (let i = 0; i < 6; i++) {
      const t = deepMin + (endScanMin - deepMin) * (i / 5);
      deepProbes.push(await probePair(t));
    }
    endProbes = [...deepProbes, ...endProbes];
    lastPlayIdx = findLastGameplayIdx(endProbes);
  }

  let playEnd = Math.max(playStart + 6, d - 4.0);
  if (lastPlayIdx !== -1) {
    let loT = endProbes[lastPlayIdx].t;
    let hiT = lastPlayIdx < endProbes.length - 1 ? endProbes[lastPlayIdx + 1].t : (d - 0.35);
    // 2 binary refinement steps -> pins playEnd within ~1.0-1.5s
    for (let step = 0; step < 2 && (hiT - loT) > 1.6; step++) {
      const midT = (loT + hiT) / 2;
      const midP = await probePair(midT);
      if (isGameplay(midP)) loT = midT;
      else hiT = midT;
    }
    playEnd = loT;
  } else {
    playEnd = Math.max(playStart + 6, endScanMin);
  }

  // Short-tail safety: if gameplay went almost right to the end of the file, check if the final ~1.2s settled
  if (d - playEnd < 2.2) {
    const tailTip = await probePair(Math.max(playStart + 3, d - 1.1));
    if (tailTip.motion < motionFloor * 0.78 || tailTip.quietFrac >= 0.72) {
      playEnd = Math.max(playStart + 5, d - 3.2);
    }
  }

  // 4. Dedicated dense sequential settlement scan after playEnd!
  if (onProgress) onProgress('正在精准定位并锁定 Phigros 结尾结算画面…');
  const tailTimes = buildSettlementScanTimes(playEnd, playStart);
  const tailSamples = [];
  for (const t of tailTimes) {
    tailSamples.push(await sampleSingle(t));
  }
  const settle = scoreSettlementTail(tailSamples, playEnd, d, { isHdr });

  // Ensure sane bounds: playEnd strictly before settlementSec
  playStart = Math.max(0.5, Math.min(d - 6, playStart));
  playEnd = Math.max(playStart + 4, Math.min(settle.settlementSec - 0.8, playEnd));

  const trimmedStartSec = Math.max(0, Math.round(playStart));
  const trimmedEndSec = Math.max(0, Math.round(d - settle.settlementSec));

  const trimParts = [];
  if (trimmedStartSec >= 3) trimParts.push(`片头 ${trimmedStartSec}s`);
  if (trimmedEndSec >= 3) trimParts.push(`片尾 ${trimmedEndSec}s`);
  const trimNote = trimParts.length ? `，已自动剔除${trimParts.join(' / ')}额外操作` : '';
  const settleNote = settle.detected
    ? `已自动锁定 #9 结算画面（${fmtTs(settle.settlementSec)}）`
    : `未检出长停留静态结算，已取结尾最佳帧 #9（${fmtTs(settle.settlementSec)}）`;
  const summaryText = `打歌区间 ${fmtTs(playStart)} ~ ${fmtTs(playEnd)} · ${settleNote}${trimNote}${hdrTag}`;

  return {
    playStart: Number(playStart.toFixed(2)),
    playEnd: Number(playEnd.toFixed(2)),
    settlementSec: settle.settlementSec,
    settlementFallbacks: settle.fallbacks,
    settlementDetected: settle.detected,
    settlementConfidence: settle.confidence,
    plateauRange: settle.plateauRange,
    isHdr,
    hdrLabel: headerMeta?.hdrLabel || '',
    trimmedStartSec,
    trimmedEndSec,
    summaryText
  };
}

/**
 * Extract 9 keyframes from a local video File and stitch into a 2400x1350 3x3 HD JPEG contact sheet.
 * - #1..#8: randomized gameplay frames inside auto-detected gameplay window
 * - #9:     fixed, automatically identified Phigros settlement screen frame
 * Supports iOS HDR (.mov / Dolby Vision Profile 8.4 / HLG 10-bit HEVC / HDR10 PQ) with
 * zero-copy container compatibility fallback + automatic HDR->SDR canvas tone-mapping.
 * Returns { dataUrl, base64, settlementPreviewDataUrl, durationSeconds, width, height, sizeKB, gameplayWindow }
 */
export async function extractVideo9GridInBrowser(file, onProgress = null) {
  const headerMeta = await inspectVideoFileHeader(file);
  const createdUrls = [];
  const video = document.createElement('video');
  video.muted = true;
  video.defaultMuted = true;
  video.playsInline = true;
  video.setAttribute('muted', '');
  video.setAttribute('playsinline', '');
  video.setAttribute('webkit-playsinline', '');
  video.preload = 'auto';

  const tryLoadBlob = (blobObj) => new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blobObj);
    createdUrls.push(url);
    video.src = url;
    const to = setTimeout(() => reject(new Error('TIMEOUT')), 18000);
    const cleanup = () => {
      clearTimeout(to);
      video.onloadeddata = null;
      video.onloadedmetadata = null;
      video.onerror = null;
    };
    const done = () => {
      if (video.readyState >= 2 || video.videoWidth > 0) {
        cleanup();
        resolve();
      }
    };
    video.onloadeddata = done;
    video.onloadedmetadata = () => {
      if (video.readyState >= 2) done();
      else setTimeout(done, 350);
    };
    video.onerror = () => { cleanup(); reject(new Error('DECODE_ERROR')); };
    video.load();
  });

  try {
    if (onProgress) {
      onProgress(headerMeta.isHdr
        ? `检测到 ${headerMeta.hdrLabel || 'iOS HDR'} 视频，正在本地解析（不上传原视频）…`
        : '正在读取本地视频信息（不上传原视频）…');
    }

    // 3-stage zero-copy compatibility loader for iOS .mov / Dolby Vision Profile 8.4 HDR:
    // Stage 1: Original File directly (native on iOS/macOS Safari & HEVC-ready browsers)
    // Stage 2: Re-wrap QuickTime .mov MIME as video/mp4 (fixes Chromium video/quicktime rejection)
    // Stage 3: Patch Dolby Vision FourCC (dvh1->hvc1 / dvhe->hev1) in metadata slice only
    //          (zero-copy mdat slice!) so Chromium/Edge decodes iOS DV 8.4 base HLG HEVC layer!
    let loaded = false;
    try {
      await tryLoadBlob(file);
      loaded = true;
    } catch (_) {}

    if (!loaded && (headerMeta.isQuickTime || headerMeta.isHdr)) {
      if (onProgress) onProgress('正在切换 MP4 容器兼容模式解析 iOS 视频…');
      try {
        await tryLoadBlob(new Blob([file], { type: 'video/mp4' }));
        loaded = true;
      } catch (_) {}
    }

    if (!loaded && headerMeta.hasDvh1 && (headerMeta.headBytes || headerMeta.tailBytes)) {
      if (onProgress) onProgress('正在启用 iOS Dolby Vision HDR 兼容层解析…');
      const pHead = patchDolbyVisionFourCC(headerMeta.headBytes);
      const pTail = patchDolbyVisionFourCC(headerMeta.tailBytes);
      if (pHead.patched || pTail.patched) {
        const parts = [];
        if (pHead.bytes) parts.push(pHead.bytes);
        if (headerMeta.tailStart > headerMeta.headLen) {
          parts.push(file.slice(headerMeta.headLen, headerMeta.tailStart));
        }
        if (pTail.bytes) parts.push(pTail.bytes);
        try {
          await tryLoadBlob(new Blob(parts, { type: 'video/mp4' }));
          loaded = true;
        } catch (_) {}
      }
    }

    if (!loaded) {
      if (headerMeta.isHdr || headerMeta.isHevc) {
        throw new Error(
          `检测到 ${headerMeta.hdrLabel || 'iOS HEVC/HDR'} 编码，当前电脑浏览器缺少 HEVC 硬件解码器。建议：① 直接在 iPhone/iPad 的 Safari 或微信内打开本页上传（原生支持 iOS HDR）；或 ② 粘贴 B 站公开链接由云端 FFmpeg 自动 HDR→SDR 核验`
        );
      }
      throw new Error('浏览器无法解码该视频编码，请确认格式为常见 MP4/MOV 后重试');
    }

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

    const gameplayWindow = await detectGameplayWindow(video, duration, onProgress, headerMeta);

    const tileW = 800;
    const tileH = 450;
    const canvas = document.createElement('canvas');
    canvas.width = tileW * 3;
    canvas.height = tileH * 3;
    const ctx = canvas.getContext('2d', { willReadFrequently: true, colorSpace: 'srgb' }) || canvas.getContext('2d', { willReadFrequently: true });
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

    let settlementPreviewDataUrl = '';
    const actualTimes = [...times];

    for (let i = 0; i < times.length; i++) {
      const isSettlementSlot = i === 8;
      if (onProgress) {
        onProgress(isSettlementSlot
          ? `正在固定截取 #9 结算画面（${fmtTs(times[i])}）…`
          : `正在本地抽取高清第 ${i + 1}/9 帧（${fmtTs(times[i])}）…`);
      }

      await seekVideo(video, times[i]);
      await waitForDecodedFrame(video);

      const col = i % 3;
      const row = Math.floor(i / 3);
      const x0 = col * tileW;
      const y0 = row * tileH;

      ctx.fillStyle = '#070c17';
      ctx.fillRect(x0, y0, tileW, tileH);
      ctx.drawImage(video, x0 + ox, y0 + oy, dw, dh);

      // Retry if mobile decoder hadn't painted or hit a dark transition fade.
      // IMPORTANT: for #9 settlement slot, ONLY retry other settlement candidates — NEVER jump back to playEnd!
      if (isFrameNearlyBlack(ctx, x0 + ox, y0 + oy, dw, dh)) {
        if (isSettlementSlot) {
          const alts = (gameplayWindow.settlementFallbacks || [])
            .filter(t => Math.abs(t - times[i]) > 0.35);
          if (!alts.length) {
            alts.push(Math.max(gameplayWindow.playEnd + 0.5, times[i] - 0.8));
            alts.push(Math.min(duration - 0.2, times[i] + 0.8));
          }
          for (const altT of alts) {
            await seekVideo(video, altT);
            await waitForDecodedFrame(video);
            ctx.fillStyle = '#070c17';
            ctx.fillRect(x0, y0, tileW, tileH);
            ctx.drawImage(video, x0 + ox, y0 + oy, dw, dh);
            actualTimes[i] = altT;
            if (!isFrameNearlyBlack(ctx, x0 + ox, y0 + oy, dw, dh)) break;
          }
        } else {
          const shiftTarget = Math.min(gameplayWindow.playEnd, times[i] + 1.2);
          await seekVideo(video, shiftTarget);
          await waitForDecodedFrame(video);
          ctx.fillStyle = '#070c17';
          ctx.fillRect(x0, y0, tileW, tileH);
          ctx.drawImage(video, x0 + ox, y0 + oy, dw, dh);
          actualTimes[i] = shiftTarget;
        }
      }

      // Normalize overexposed or washed-out iOS HDR frames onto crisp SDR sRGB
      if (headerMeta.isHdr) {
        normalizeHdrTileIfNeeded(ctx, x0 + ox, y0 + oy, dw, dh, true);
      }

      if (isSettlementSlot) {
        // Highlight #9 settlement slot unmistakably for both AI Vision and human auditors
        const okSettle = Boolean(gameplayWindow.settlementDetected);
        ctx.strokeStyle = okSettle ? 'rgba(52, 211, 153, 0.95)' : 'rgba(251, 191, 36, 0.92)';
        ctx.lineWidth = 4;
        ctx.strokeRect(x0 + 2, y0 + 2, tileW - 4, tileH - 4);

        const label = `#9 结算 ${fmtTs(actualTimes[i])}`;
        ctx.fillStyle = 'rgba(7, 12, 23, 0.88)';
        ctx.fillRect(x0 + 10, y0 + 10, 174, 30);
        ctx.fillStyle = okSettle ? '#34d399' : '#fbbf24';
        ctx.font = 'bold 16px "Noto Sans SC", "Microsoft YaHei", monospace';
        ctx.fillText(label, x0 + 18, y0 + 30);

        // Capture a local-only zoomed preview of tile #9 so the player can verify score readability at a glance
        try {
          const pCanvas = document.createElement('canvas');
          pCanvas.width = 640;
          pCanvas.height = 360;
          const pCtx = pCanvas.getContext('2d');
          pCtx.drawImage(canvas, x0, y0, tileW, tileH, 0, 0, 640, 360);
          settlementPreviewDataUrl = pCanvas.toDataURL('image/jpeg', 0.84);
        } catch (_) {}
      } else {
        // Subtle cyan border + crisp timestamp pill
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
        ctx.lineWidth = 2;
        ctx.strokeRect(x0 + 1, y0 + 1, tileW - 2, tileH - 2);

        const label = `#${i + 1} ${fmtTs(actualTimes[i])}`;
        ctx.fillStyle = 'rgba(7, 12, 23, 0.84)';
        ctx.fillRect(x0 + 10, y0 + 10, 122, 28);
        ctx.fillStyle = '#6ee7ff';
        ctx.font = 'bold 16px monospace';
        ctx.fillText(label, x0 + 18, y0 + 29);
      }
    }

    gameplayWindow.settlementSec = Number(actualTimes[8].toFixed(2));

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
      settlementPreviewDataUrl,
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
    for (const u of createdUrls) {
      try { URL.revokeObjectURL(u); } catch (_) {}
    }
  }
}
