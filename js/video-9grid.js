/**
 * Client-Side HTML5 <video> -> Dynamic Multi-Node HD Contact Sheet Extractor (Zero Video Upload!)
 *
 * Extracts >= 12 dynamic keyframes (12–24 frames, 4-column HD sheet) locally inside the browser
 * without ever uploading or persisting the 300MB+ video file:
 *   - 曲目启动页面 (loading):    Auto-detected & timestamped (composer/charter/illustrator/Lv/tips)
 *   - 曲中任意 (play):          Cryptographic stratified random gameplay frames (excluding pauses)
 *   - 暂停 (pause, if any):     Dynamically detected mid-song pauses (extra frames added automatically)
 *                               + mid-song restart detection (禁止曲中重开)
 *   - 结算画面 (settlement):    Auto-detected & timestamped (exact popup start + sharpest settled frame)
 *
 * For R3 / R4 (Normal Mode continuous 3-song recordings):
 *   - Automatically segments up to 3 consecutive songs in one recording
 *   - Computes inter-song gap = nextSong.loadingStartSec - prevSong.settlementStartSec (limit <= 90s)
 *   - Preserves full iOS HDR (.mov / Dolby Vision Profile 8.4 / HLG / HDR10 PQ) zero-copy decoding
 *     and automatic HDR->SDR canvas tone-mapping.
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

function medianOf(arr, fallback = 0) {
  const nums = arr.filter(x => Number.isFinite(x)).sort((a, b) => a - b);
  if (!nums.length) return fallback;
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
}

/**
 * Compare two grayscale micro-frames of equal pixel length.
 * Uses `quietFrac` (fraction of pixels with |Δluma| <= 12) so real handcam videos
 * where hands lift off or shift near the edges still score as stable on static screens.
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
        if (primaries === 9) bt2020 = true;
        if (transfer === 18) hdrTransfer = 'hlg';
        else if (transfer === 16) hdrTransfer = 'pq';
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
 */
export function patchDolbyVisionFourCC(bytes) {
  if (!bytes || bytes.length < 4) return { bytes, patched: false };
  const out = new Uint8Array(bytes);
  let patched = false;
  for (let i = 0; i <= out.length - 4; i++) {
    if (out[i] === 0x64 && out[i + 1] === 0x76 && out[i + 2] === 0x68 && out[i + 3] === 0x31) {
      out[i] = 0x68; out[i + 1] = 0x76; out[i + 2] = 0x63; out[i + 3] = 0x31;
      patched = true;
    } else if (out[i] === 0x64 && out[i + 1] === 0x76 && out[i + 2] === 0x68 && out[i + 3] === 0x65) {
      out[i] = 0x68; out[i + 1] = 0x65; out[i + 2] = 0x76; out[i + 3] = 0x31;
      patched = true;
    }
  }
  return { bytes: out, patched };
}

async function inspectVideoFileHeader(file) {
  const HEAD_MAX = 393216;
  const TAIL_MAX = 1048576;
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
 */
function normalizeHdrTileIfNeeded(ctx, x0, y0, w, h, isHdr) {
  if (!isHdr || w < 16 || h < 16) return false;
  try {
    const img = ctx.getImageData(x0, y0, w, h);
    const data = img.data;
    const hist = new Uint32Array(256);
    let total = 0;
    let clippedWhite = 0;
    const stride = 4;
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

    const lut = new Uint8Array(256);
    if (isOverexposed) {
      const gamma = p50 >= 185 ? 1.32 : 1.18;
      for (let v = 0; v < 256; v++) {
        const x = v / 255;
        lut[v] = Math.max(0, Math.min(255, Math.round(Math.pow(x, gamma) * 255)));
      }
    } else {
      const lo = Math.max(0, p05 - 8);
      const hi = Math.min(255, Math.max(lo + 48, p95 + 14));
      const invSpan = 1 / (hi - lo);
      for (let v = 0; v < 256; v++) {
        const t = Math.max(0, Math.min(1, (v - lo) * invSpan));
        lut[v] = Math.max(0, Math.min(255, Math.round(Math.pow(t, 0.94) * 255)));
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

/**
 * Enrich chronological micro-frame samples with neighbor stability and group into same-scene plateaus.
 */
function buildStaticPlateaus(samples, options = {}) {
  const n = samples.length;
  const isHdr = Boolean(options?.isHdr);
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

    const isWhiteout = f.meanLuma > (isHdr ? 248 : 238) && f.edgeEnergy < (isHdr ? 5.0 : 7.0) && f.lumaStd < (isHdr ? 10 : 14);
    const isBlackout = f.meanLuma < (isHdr ? 7 : 10) || f.lumaStd < (isHdr ? 7 : 10);
    f.isVisualOk = !isBlackout && !isWhiteout && f.edgeEnergy >= (isHdr ? 2.0 : 2.5);

    f.isStable = (
      f.isVisualOk &&
      (f.localQuiet >= 0.64 || f.bestNeighborDiff <= 6.8) &&
      f.bestNeighborShift <= 16
    );
  }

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

  return { enriched, plateaus };
}

/**
 * Pure multi-signal Phigros Settlement Screen Detector over chronological post-play samples.
 * Returns both `settlementStartSec` (first moment settlement popped up — used for 90s gap check)
 * and `settlementSec` (peak settled frame — sharpest digits for AI Vision & human review).
 */
export function scoreSettlementTail(samples, playEnd, duration, options = {}) {
  const d = Math.max(4, Number(duration) || 60);
  if (!Array.isArray(samples) || samples.length === 0) {
    const fb = Number(Math.max(0.3, Math.min(d - 0.3, playEnd + 2.0)).toFixed(2));
    return {
      settlementSec: fb,
      settlementStartSec: fb,
      fallbacks: [fb],
      detected: false,
      confidence: 'low',
      plateauRange: null
    };
  }

  const { enriched, plateaus } = buildStaticPlateaus(samples, options);

  const scoreFrameInPlateau = (f, idxInP, totalInP) => {
    const pos = totalInP > 1 ? idxInP / (totalInP - 1) : 0.5;
    let progressBonus = 10 - Math.abs(pos - 0.60) * 14;
    if (totalInP >= 3 && idxInP === 0) progressBonus -= 6;
    if (totalInP >= 3 && idxInP === totalInP - 1) progressBonus -= 5;

    const stabilityScore = f.interiorQuiet * 30 + f.localQuiet * 10 - Math.min(f.interiorDiff, 35) * 1.1;
    const clarityScore = Math.min(f.edgeEnergy, 26) * 1.15 + Math.min(f.sharpEdgeFrac, 0.35) * 48 + Math.min(f.lumaStd, 75) * 0.16;
    let lumaPenalty = 0;
    if (f.meanLuma < 18) lumaPenalty += (18 - f.meanLuma) * 0.9;
    if (f.meanLuma > 218) lumaPenalty += (f.meanLuma - 218) * 0.7;

    return stabilityScore + clarityScore + progressBonus - lumaPenalty;
  };

  const earlyPlateaus = plateaus.filter(p => p.frames[0].t <= playEnd + 22.0);
  const pool = earlyPlateaus.length ? earlyPlateaus : plateaus;
  const sustained = pool.filter(p => p.frames.length >= 2);

  let chosenPlateau = null;
  let confidence = 'low';

  if (sustained.length > 0) {
    const richSustained = sustained.filter(p => {
      const avgEdge = p.frames.reduce((s, f) => s + f.edgeEnergy, 0) / p.frames.length;
      const avgStd = p.frames.reduce((s, f) => s + f.lumaStd, 0) / p.frames.length;
      return avgEdge >= 3.0 && avgStd >= 13.0;
    });
    chosenPlateau = (richSustained[0] || sustained[0]);
    confidence = 'high';
  } else if (pool.length > 0) {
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
    const pStart = Number(chosenPlateau.frames[0].t.toFixed(2));
    const pEnd = Number(chosenPlateau.frames[chosenPlateau.frames.length - 1].t.toFixed(2));
    return {
      settlementSec: Number(best.t.toFixed(2)),
      settlementStartSec: pStart,
      fallbacks,
      detected: true,
      confidence,
      plateauRange: [pStart, pEnd]
    };
  }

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
  const ts = Number(best.t.toFixed(2));
  return {
    settlementSec: ts,
    settlementStartSec: ts,
    fallbacks: ranked.slice(0, 4).map(x => Number(x.f.t.toFixed(2))),
    detected: false,
    confidence: 'low',
    plateauRange: null
  };
}

/**
 * Pure Phigros Song Loading / Intro Screen Detector over chronological pre-play samples.
 * Phigros's loading screen displays composer, charter, illustrator, difficulty level, jacket art,
 * and a bottom tips bar for ~2–6 seconds right before notes start falling.
 *
 * Strategy: pick the LAST sustained rich static plateau immediately preceding `playStart`
 * (ignoring earlier song-select menu screens), returning both:
 *   - `loadingStartSec`: exact moment the loading screen appeared (for <=90s inter-song gap check)
 *   - `loadingFrameSec`: sharpest interior frame of the loading screen (for contact sheet tile)
 */
export function scoreLoadingIntro(samples, playStart, options = {}) {
  const ps = Math.max(0.2, Number(playStart) || 2.0);
  if (!Array.isArray(samples) || samples.length === 0) {
    const fb = Number(Math.max(0.15, ps - 2.0).toFixed(2));
    return {
      loadingStartSec: fb,
      loadingFrameSec: fb,
      fallbacks: [fb],
      detected: false,
      confidence: 'low',
      plateauRange: null
    };
  }

  const { enriched, plateaus } = buildStaticPlateaus(samples, options);

  // Only consider plateaus ending close to playStart (the loading screen immediately precedes gameplay)
  const nearPlateaus = plateaus.filter(p => {
    const pEnd = p.frames[p.frames.length - 1].t;
    return pEnd <= ps + 1.5 && pEnd >= ps - 9.5;
  });
  const pool = nearPlateaus.length ? nearPlateaus : plateaus.filter(p => p.frames[0].t <= ps + 0.8);
  const sustained = pool.filter(p => p.frames.length >= 2);

  let chosen = null;
  let confidence = 'low';

  if (sustained.length > 0) {
    // Pick the LAST rich sustained plateau right before gameplay (skips earlier song-select menu)
    const rich = sustained.filter(p => {
      const avgEdge = p.frames.reduce((s, f) => s + f.edgeEnergy, 0) / p.frames.length;
      const avgStd = p.frames.reduce((s, f) => s + f.lumaStd, 0) / p.frames.length;
      return avgEdge >= 2.8 && avgStd >= 12.0;
    });
    const list = rich.length ? rich : sustained;
    chosen = list[list.length - 1];
    confidence = 'high';
  } else if (pool.length > 0) {
    // Brief loading screen (1 static sample right before playStart)
    chosen = pool[pool.length - 1];
    confidence = 'medium';
  }

  if (chosen) {
    const scored = chosen.frames
      .map((f, idx) => {
        const pos = chosen.frames.length > 1 ? idx / (chosen.frames.length - 1) : 0.5;
        const centerBonus = 8 - Math.abs(pos - 0.5) * 10;
        const clarity = Math.min(f.edgeEnergy, 26) * 1.2 + Math.min(f.sharpEdgeFrac, 0.35) * 48 + f.localQuiet * 20;
        return { f, score: clarity + centerBonus };
      })
      .sort((a, b) => b.score - a.score);
    const best = scored[0].f;
    const pStart = Number(chosen.frames[0].t.toFixed(2));
    const pEnd = Number(chosen.frames[chosen.frames.length - 1].t.toFixed(2));
    return {
      loadingStartSec: pStart,
      loadingFrameSec: Number(best.t.toFixed(2)),
      fallbacks: scored.slice(0, 4).map(x => Number(x.f.t.toFixed(2))),
      detected: true,
      confidence,
      plateauRange: [pStart, pEnd]
    };
  }

  // Fallback: pick clearest visual frame in [playStart - 6.0 .. playStart - 0.3]
  const preFrames = enriched.filter(f => f.t <= ps + 0.2 && f.t >= Math.max(0.08, ps - 6.5));
  const visual = (preFrames.length ? preFrames : enriched).filter(f => f.isVisualOk);
  const candidates = visual.length ? visual : (preFrames.length ? preFrames : enriched);
  const ranked = candidates
    .map(f => ({
      f,
      score: Math.min(f.edgeEnergy, 24) * 1.2 + f.localQuiet * 18 - Math.abs((ps - 2.2) - f.t) * 1.1
    }))
    .sort((a, b) => b.score - a.score);

  const best = ranked[0].f;
  const ts = Number(best.t.toFixed(2));
  return {
    loadingStartSec: ts,
    loadingFrameSec: ts,
    fallbacks: ranked.slice(0, 4).map(x => Number(x.f.t.toFixed(2))),
    detected: false,
    confidence: 'low',
    plateauRange: null
  };
}

/**
 * Segment coarse chronological video probes into 1..3 song runs and identify mid-song pauses.
 *
 * - R1 / R2 (Course Mode, round <= 2) or videos < 150s: merges into 1 unified gameplay block
 *   while still recording any significant dimmed mid-song pauses.
 * - R3 / R4 (Normal Mode continuous 3-song recording, round >= 3, duration >= 150s):
 *   separates consecutive songs cleanly while merging mid-song pauses back into their owning song
 *   (and filtering out brief song-select menu browsing motion between songs).
 */
export function segmentTimelineRuns(probes, duration, options = {}) {
  const d = Math.max(4, Number(duration) || 60);
  const round = Number(options.round || 3);
  const expectMultiSong = round >= 3 && d >= 150;

  if (!Array.isArray(probes) || probes.length === 0) {
    return {
      songs: [{
        startSec: Number(Math.min(2.0, d * 0.04).toFixed(2)),
        endSec: Number(Math.max(3.0, d * 0.88).toFixed(2)),
        pauses: []
      }]
    };
  }

  // Extract contiguous active gameplay runs
  const rawRuns = [];
  let cur = null;
  for (let i = 0; i < probes.length; i++) {
    const p = probes[i];
    if (p.isPlay) {
      if (!cur) {
        cur = { startIdx: i, endIdx: i, startSec: p.t, endSec: p.t, pauses: [] };
        rawRuns.push(cur);
      } else {
        cur.endIdx = i;
        cur.endSec = p.t;
      }
    } else {
      cur = null;
    }
  }

  if (!rawRuns.length) {
    return {
      songs: [{
        startSec: Number(Math.min(2.5, d * 0.04).toFixed(2)),
        endSec: Number(Math.max(4.0, d * 0.88).toFixed(2)),
        pauses: []
      }]
    };
  }

  const playLumas = probes.filter(p => p.isPlay).map(p => p.meanLuma);
  const medianPlayLuma = medianOf(playLumas, 65);

  function analyzeGap(runA, runB) {
    const gapFrames = probes.slice(runA.endIdx + 1, runB.startIdx);
    const gapDur = Math.max(0, runB.startSec - runA.endSec);
    const staticFrames = gapFrames.filter(f => f.isStatic);
    const dimmedStatic = staticFrames.filter(f => f.meanLuma <= Math.max(12, medianPlayLuma * 0.78));

    // Check if all static frames inside the gap belong to one single static scene (characteristic of Pause)
    // vs multiple distinct scenes (Settlement -> Menu -> Loading characteristic of inter-song transition)
    let sceneCuts = 0;
    for (let i = 0; i < staticFrames.length - 1; i++) {
      const cmp = diffLumaFrames(
        staticFrames[i].luma, staticFrames[i].meanLuma,
        staticFrames[i + 1].luma, staticFrames[i + 1].meanLuma
      );
      if (cmp.meanDiff > 24 && cmp.quietFrac < 0.55) sceneCuts++;
    }
    const singleStaticScene = staticFrames.length >= 1 && sceneCuts === 0;
    const isPauseLike = staticFrames.length >= 1 && (dimmedStatic.length >= 1 || (singleStaticScene && gapDur <= 42));

    const midSec = staticFrames.length
      ? staticFrames[Math.floor(staticFrames.length / 2)].t
      : (runA.endSec + runB.startSec) / 2;
    return {
      gapDur,
      gapFrames,
      staticFrames,
      dimmedCount: dimmedStatic.length,
      sceneCuts,
      singleStaticScene,
      isPauseLike,
      pauseObj: {
        startSec: Number((staticFrames[0]?.t ?? runA.endSec).toFixed(2)),
        endSec: Number((staticFrames[staticFrames.length - 1]?.t ?? runB.startSec).toFixed(2)),
        midSec: Number(midSec.toFixed(2)),
        durationSec: Number(gapDur.toFixed(1)),
        dimmed: dimmedStatic.length > 0
      }
    };
  }

  // Step 1: Course Mode (R1/R2) or short video -> single block + collect notable mid-song pauses
  if (!expectMultiSong) {
    // Discard tiny menu blips (< 10s) separated by > 18s from the main block
    const mainRuns = rawRuns.filter(r => (r.endSec - r.startSec) >= 8 || rawRuns.length === 1);
    const chosen = mainRuns.length ? mainRuns : rawRuns;
    const merged = {
      startIdx: chosen[0].startIdx,
      endIdx: chosen[chosen.length - 1].endIdx,
      startSec: chosen[0].startSec,
      endSec: chosen[chosen.length - 1].endSec,
      pauses: []
    };
    for (let i = 0; i < chosen.length - 1; i++) {
      const g = analyzeGap(chosen[i], chosen[i + 1]);
      // In Course Mode, short 2-5s course transitions between songs aren't pauses; record genuine pauses
      // (either dimmed pause overlay or static freeze >= 6s).
      if (g.staticFrames.length > 0 && (g.dimmedCount > 0 || g.gapDur >= 6.5)) {
        merged.pauses.push(g.pauseObj);
      }
    }
    return {
      songs: [{
        startSec: Number(merged.startSec.toFixed(2)),
        endSec: Number(merged.endSec.toFixed(2)),
        pauses: merged.pauses
      }]
    };
  }

  // Step 2: R3 / R4 Continuous Multi-Song Mode
  // First pass: merge micro-glitches (<= 6s non-static gaps) or unambiguous mid-song pauses
  const runs = rawRuns.map(r => ({ ...r, pauses: [] }));
  let i = 0;
  while (i < runs.length - 1) {
    const a = runs[i];
    const b = runs[i + 1];
    const durA = Math.max(0, a.endSec - a.startSec);
    const durB = Math.max(0, b.endSec - b.startSec);
    const g = analyzeGap(a, b);
    const combinedPlay = durA + durB;

    const isTinyIntraGap = g.gapDur <= 7.5 && g.sceneCuts === 0;
    // Clear mid-song pause: one side is shorter than a full song (< 55s), total still <= 215s,
    // and gap looks like a single pause (not Settlement + Menu + Loading)
    const isMidSongPause = (
      (durA < 56 || durB < 56) &&
      combinedPlay <= 215 &&
      g.gapDur <= 75 &&
      (g.isPauseLike || (g.staticFrames.length === 0 && g.gapDur <= 12))
    );
    // Even if both parts >= 56s (e.g., pause dead-center of a 140s song), merge if gap is clearly a single dimmed pause
    const isCenterDimmedPause = (
      combinedPlay <= 195 &&
      g.singleStaticScene &&
      g.dimmedCount > 0 &&
      g.gapDur <= 38
    );

    if (isTinyIntraGap || isMidSongPause || isCenterDimmedPause) {
      // Only record as a pause candidate if genuinely frozen static frames exist (skip brief slow chart sections)
      if (g.staticFrames.length > 0 && (g.dimmedCount > 0 || g.gapDur >= 2.8)) {
        a.pauses.push(g.pauseObj);
      }
      a.pauses.push(...b.pauses);
      a.endIdx = b.endIdx;
      a.endSec = b.endSec;
      runs.splice(i + 1, 1);
    } else {
      i++;
    }
  }

  // Drop isolated menu-browsing blips (< 32s) when full song runs (>= 48s) exist
  const fullRuns = runs.filter(r => (r.endSec - r.startSec) >= 48);
  let selected = fullRuns.length > 0
    ? runs.filter(r => (r.endSec - r.startSec) >= 34)
    : runs.slice().sort((x, y) => (y.endSec - y.startSec) - (x.endSec - x.startSec)).slice(0, 1);

  // If still > 3 runs in a 3-song continuous recording, merge the most pause-like adjacent pair
  // (e.g., a long pause inside one of the 3 songs that wasn't dimmed)
  while (selected.length > 3) {
    let bestMergeIdx = -1;
    let bestScore = -1e9;
    for (let k = 0; k < selected.length - 1; k++) {
      const a = selected[k];
      const b = selected[k + 1];
      const combinedPlay = (a.endSec - a.startSec) + (b.endSec - b.startSec);
      const g = analyzeGap(a, b);
      // Prefer merging pairs whose combined length matches 1 song (~90-195s) and have single-scene / dimmed pause
      const score =
        (combinedPlay <= 205 ? 50 : -Math.max(0, combinedPlay - 205)) +
        (g.dimmedCount > 0 ? 30 : 0) +
        (g.singleStaticScene ? 20 : 0) -
        g.sceneCuts * 25 -
        g.gapDur * 0.4;
      if (score > bestScore) {
        bestScore = score;
        bestMergeIdx = k;
      }
    }
    if (bestMergeIdx === -1) break;
    const a = selected[bestMergeIdx];
    const b = selected[bestMergeIdx + 1];
    const g = analyzeGap(a, b);
    if (g.staticFrames.length > 0 && (g.dimmedCount > 0 || g.gapDur >= 2.8)) {
      a.pauses.push(g.pauseObj);
    }
    a.pauses.push(...b.pauses);
    a.endIdx = b.endIdx;
    a.endSec = b.endSec;
    selected.splice(bestMergeIdx + 1, 1);
  }

  // If R3/R4 continuous 3-song video still merged 2 or 3 songs into an oversized run (>= 250s,
  // since NO Phigros chart is >= 250s), split at the strongest background/jacket change + calm valley!
  while (expectMultiSong && selected.length < 3) {
    let bigIdx = -1;
    let bigSpan = 0;
    for (let k = 0; k < selected.length; k++) {
      const sp = selected[k].endSec - selected[k].startSec;
      if (sp >= 250 && sp > bigSpan) {
        bigSpan = sp;
        bigIdx = k;
      }
    }
    if (bigIdx === -1) break;
    const run = selected[bigIdx];
    const parts = (bigSpan >= 435 && selected.length === 1) ? 3 : 2;
    const targetFrac = 1 / parts;
    let bestM = -1;
    let bestScore = -1e9;
    for (let m = run.startIdx + 1; m < run.endIdx; m++) {
      const pm = probes[m];
      if (!pm) continue;
      if (pm.t < run.startSec + 78 || pm.t > run.endSec - 78) continue;
      const beforeP = probes[Math.max(run.startIdx, m - 4)];
      const afterP = probes[Math.min(run.endIdx, m + 4)];
      let sceneScore = 0;
      if (beforeP && afterP && beforeP.luma && afterP.luma) {
        const scmp = diffLumaFrames(beforeP.luma, beforeP.meanLuma, afterP.luma, afterP.meanLuma);
        sceneScore = Math.min(scmp.meanDiff, 55) * 1.35 + (1 - scmp.quietFrac) * 26;
      }
      const valleyScore =
        (pm.quietFrac || 0) * 32 -
        Math.min(pm.motion || 0, 42) * 0.65 +
        (pm.meanLuma < 18 || pm.meanLuma > 220 ? 22 : 0) +
        (pm.isStatic || !pm.isPlay ? 16 : 0);
      const frac = (pm.t - run.startSec) / Math.max(1, bigSpan);
      const posScore = -Math.abs(frac - targetFrac) * 42;
      const totalScore = sceneScore + valleyScore + posScore;
      if (totalScore > bestScore) {
        bestScore = totalScore;
        bestM = m;
      }
    }
    if (bestM === -1) break;
    const leftEndIdx = Math.max(run.startIdx, bestM - 1);
    const rightStartIdx = Math.min(run.endIdx, bestM + 1);
    const splitT = probes[bestM].t;
    const leftRun = {
      startIdx: run.startIdx,
      endIdx: leftEndIdx,
      startSec: run.startSec,
      endSec: probes[leftEndIdx].t,
      pauses: (run.pauses || []).filter(p => p.midSec < splitT - 4)
    };
    const rightRun = {
      startIdx: rightStartIdx,
      endIdx: run.endIdx,
      startSec: probes[rightStartIdx].t,
      endSec: run.endSec,
      pauses: (run.pauses || []).filter(p => p.midSec > splitT + 4)
    };
    selected.splice(bigIdx, 1, leftRun, rightRun);
  }

  return {
    songs: selected.map(r => ({
      startSec: Number(r.startSec.toFixed(2)),
      endSec: Number(r.endSec.toFixed(2)),
      pauses: r.pauses
    }))
  };
}

/**
 * Plan dynamic >= 12-frame (up to 24-frame) multi-node capture slots across all detected songs.
 * Every song ALWAYS gets:
 *   - 1 `loading` frame (曲目启动页面)
 *   - stratified random `play` frames strictly outside pause intervals (曲中任意)
 *   - ALL detected `pause` frames dynamically added (extra frame for long pauses >= 12s)
 *   - 1 `settlement` frame (结算画面)
 * Total slots is guaranteed >= 12 and <= 24, strictly sorted chronologically.
 */
export function planMultiNodeFrames(songs, duration, options = {}) {
  const d = Math.max(4, Number(duration) || 60);
  const k = Math.max(1, songs.length);
  const minTotal = Math.max(12, Number(options.minFrames || 12));
  const maxTotal = Math.min(24, Math.max(minTotal, Number(options.maxFrames || 24)));

  // Collect mandatory anchor frames (loading + pauses + settlement) first
  const anchorsPerSong = songs.map((song, idx) => {
    const songIndex = idx + 1;
    const list = [];
    list.push({
      songIndex,
      nodeType: 'loading',
      t: song.loadingFrameSec,
      fallbacks: song.loadingFallbacks || [],
      detected: Boolean(song.loadingDetected)
    });

    const pauses = Array.isArray(song.pauses) ? song.pauses : [];
    const maxPausesForSong = k >= 3 ? 2 : 4;
    for (const p of pauses.slice(0, maxPausesForSong)) {
      list.push({
        songIndex,
        nodeType: 'pause',
        t: p.frameSec ?? p.midSec,
        fallbacks: p.fallbacks || [p.startSec, p.endSec].filter(Number.isFinite),
        suspectedRestart: false,
        pauseDurationSec: p.durationSec
      });
      // Always pair a verified pause with a post-pause recovery frame (~3.2s after pause ends)
      // so AI Vision & human judges can verify directly whether the player resumed vs restarted after the 3 pause buttons!
      if (Number.isFinite(p.postResumeSec) && p.postResumeSec > (p.frameSec ?? p.midSec) + 1.0 && p.postResumeSec < (song.settlementFrameSec || d) - 1.0) {
        list.push({
          songIndex,
          nodeType: 'post_pause',
          t: Number(p.postResumeSec.toFixed(2)),
          fallbacks: [p.postResumeSec + 1.0, p.postResumeSec - 0.8].filter(Number.isFinite),
          suspectedRestart: false
        });
      }
    }

    list.push({
      songIndex,
      nodeType: 'settlement',
      t: song.settlementFrameSec,
      fallbacks: song.settlementFallbacks || [],
      detected: Boolean(song.settlementDetected)
    });
    return list;
  });

  const anchorCount = anchorsPerSong.reduce((s, a) => s + a.length, 0);
  // Desired gameplay frames per song: 3 per song for 3 songs (15 total w/o pauses),
  // 4 per song for 2 songs (12 total), 10 for 1 song / Course Mode (12 total).
  const basePlayPerSong = k >= 3 ? 3 : (k === 2 ? 4 : 10);
  let targetPlayTotal = Math.max(minTotal - anchorCount, basePlayPerSong * k);
  targetPlayTotal = Math.max(k * 2, Math.min(maxTotal - anchorCount, targetPlayTotal));

  // If pauses pushed anchorCount very high, still guarantee >= 2 play frames per song within maxTotal
  if (anchorCount + k * 2 > maxTotal) {
    // Trim extra duplicate pause frames first if needed
    for (const arr of anchorsPerSong) {
      let seenPause = 0;
      for (let idx = arr.length - 1; idx >= 0; idx--) {
        if (arr[idx].nodeType === 'pause') {
          seenPause++;
          if (seenPause > 2) arr.splice(idx, 1);
        }
      }
    }
  }

  const finalAnchorCount = anchorsPerSong.reduce((s, a) => s + a.length, 0);
  const availPlaySlots = Math.max(k * 2, Math.min(maxTotal - finalAnchorCount, Math.max(minTotal - finalAnchorCount, targetPlayTotal)));

  // Distribute play frames proportional to each song's active duration
  const playDurs = songs.map(s => Math.max(5, (s.playEndSec || d * 0.85) - (s.playStartSec || 1)));
  const totalDur = playDurs.reduce((a, b) => a + b, 0) || 1;
  const playCounts = songs.map((_, i) => Math.max(2, Math.floor((availPlaySlots * playDurs[i]) / totalDur)));
  let assigned = playCounts.reduce((a, b) => a + b, 0);
  let cursor = 0;
  while (assigned < availPlaySlots) {
    playCounts[cursor % k]++;
    assigned++;
    cursor++;
  }
  while (assigned > availPlaySlots) {
    const idx = playCounts.findIndex(c => c > 2);
    if (idx === -1) break;
    playCounts[idx]--;
    assigned--;
  }

  const allSlots = [];
  for (let i = 0; i < k; i++) {
    const song = songs[i];
    const songIndex = i + 1;
    const anchors = anchorsPerSong[i];
    const loadingSlot = anchors.find(a => a.nodeType === 'loading');
    const settlementSlot = anchors.find(a => a.nodeType === 'settlement');
    const pauseSlots = anchors.filter(a => a.nodeType === 'pause' || a.nodeType === 'post_pause');

    // Compute clean active play sub-intervals excluding pauses
    const winStart = Math.max(0.25, Math.min((song.settlementFrameSec || d - 1) - 2.0, song.playStartSec));
    const winEnd = Math.max(winStart + 1.5, Math.min((song.settlementFrameSec || d - 0.5) - 0.8, song.playEndSec));
    const pauses = (song.pauses || [])
      .filter(p => Number.isFinite(p.startSec) && Number.isFinite(p.endSec))
      .sort((a, b) => a.startSec - b.startSec);

    const activeSpans = [];
    let curStart = winStart;
    for (const p of pauses) {
      if (p.startSec - 1.0 > curStart + 1.2) {
        activeSpans.push([curStart, Math.min(winEnd, p.startSec - 1.0)]);
      }
      curStart = Math.max(curStart, p.endSec + 1.2);
    }
    if (winEnd > curStart + 1.2) {
      activeSpans.push([curStart, winEnd]);
    }
    if (!activeSpans.length) activeSpans.push([winStart, winEnd]);

    const totalActiveLen = activeSpans.reduce((s, sp) => s + (sp[1] - sp[0]), 0) || 1;
    const count = playCounts[i];
    const playSlots = [];
    for (let j = 0; j < count; j++) {
      // Stratified band across total active play duration
      const bandLo = (totalActiveLen * (j + 0.12)) / count;
      const bandHi = (totalActiveLen * (j + 0.88)) / count;
      const pickPos = randBetween(bandLo, bandHi);
      let acc = 0;
      let tPick = winStart + (winEnd - winStart) * ((j + 0.5) / count);
      for (const [spA, spB] of activeSpans) {
        const len = spB - spA;
        if (pickPos <= acc + len) {
          tPick = spA + (pickPos - acc);
          break;
        }
        acc += len;
      }
      playSlots.push({
        songIndex,
        nodeType: 'play',
        t: Number(Math.max(0.2, Math.min(d - 0.2, tPick)).toFixed(2)),
        fallbacks: []
      });
    }

    const combinedSongSlots = [
      loadingSlot,
      ...[...playSlots, ...pauseSlots].sort((a, b) => a.t - b.t),
      settlementSlot
    ].filter(Boolean);
    allSlots.push(...combinedSongSlots);
  }

  return allSlots;
}

/**
 * Backwards-compatible legacy helper returning 9 timestamps (#1..#8 random gameplay + #9 fixed settlement).
 */
export function compute9Timestamps(duration, gameplayWindow = null) {
  const d = Math.max(4, Number(duration) || 60);
  if (gameplayWindow && Number.isFinite(gameplayWindow.playStart) && Number.isFinite(gameplayWindow.playEnd)) {
    const rawSettlement = Number.isFinite(gameplayWindow.settlementSec)
      ? Math.max(0.4, Math.min(d - 0.15, Number(gameplayWindow.settlementSec)))
      : Math.max(0.4, d - 0.8);
    const winStart = Math.max(0.3, Math.min(rawSettlement - 2.5, Number(gameplayWindow.playStart)));
    const maxPlayEnd = Math.max(winStart + 1.6, rawSettlement - 0.8);
    const winEnd = Math.max(winStart + 1.6, Math.min(maxPlayEnd, Number(gameplayWindow.playEnd)));
    const span = Math.max(1.2, winEnd - winStart);
    const bandW = span / 8;
    const playFrames = [];
    for (let i = 0; i < 8; i++) {
      playFrames.push(randBetween(winStart + i * bandW + bandW * 0.08, winStart + (i + 1) * bandW - bandW * 0.08));
    }
    const t9 = Number(Math.max(0.3, Math.min(d - 0.15, rawSettlement)).toFixed(2));
    return [...playFrames.map(t => Number(Math.max(0.25, Math.min(d - 0.25, t)).toFixed(2))), t9];
  }
  const playStart = Math.min(1.5, d * 0.02);
  const playEnd = Math.max(playStart + 2.0, d * 0.90);
  const bandW = (playEnd - playStart) / 8;
  const playFrames = [];
  for (let i = 0; i < 8; i++) {
    playFrames.push(randBetween(playStart + i * bandW + bandW * 0.08, playStart + (i + 1) * bandW - bandW * 0.08));
  }
  const t9 = Number(Math.max(playEnd + 0.3, d - Math.min(2.0, d * 0.05)).toFixed(2));
  return [...playFrames, t9].map(t => Number(Math.max(0.25, Math.min(d - 0.15, t)).toFixed(2)));
}

function seekVideo(video, targetSec) {
  return new Promise((resolve, reject) => {
    const clamped = Math.max(0, Math.min(targetSec, Math.max(0.05, (video.duration || targetSec) - 0.08)));
    if (video.readyState >= 2 && Math.abs((video.currentTime || 0) - clamped) < 0.03) {
      resolve();
      return;
    }
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onErr);
    };
    const timer = setTimeout(() => {
      if (!settled) { settled = true; cleanup(); resolve(); }
    }, 5500);
    const onSeeked = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    const onErr = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('视频解码失败，请确认格式为常见 MP4/MOV'));
    };
    video.addEventListener('seeked', onSeeked, { once: true });
    video.addEventListener('error', onErr, { once: true });
    try {
      video.currentTime = clamped;
    } catch (err) {
      settled = true;
      cleanup();
      reject(err);
    }
  });
}

function waitForMicroFrame(video) {
  return new Promise(resolve => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    const cap = setTimeout(finish, 60);
    if (typeof video?.requestVideoFrameCallback === 'function') {
      try {
        video.requestVideoFrameCallback(() => {
          clearTimeout(cap);
          finish();
        });
        return;
      } catch (_) {}
    }
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        clearTimeout(cap);
        finish();
      });
    } else {
      setTimeout(() => { clearTimeout(cap); finish(); }, 20);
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
 * Zero-Compute Local Multi-Node Timeline Analyzer (96x54 micro-canvas).
 * Runs 100% locally in browser:
 *  1. Coarse sweep across entire video + targeted +0.45s motion confirmation on calm/dimmed candidates
 *  2. Segments 1..3 song runs (with mid-song pauses preserved)
 *  3. Fine-scans each song's Loading/Intro screen (曲目启动页面), Settlement screen (结算画面),
 *     and any Mid-Song Pauses (暂停 + suspected restart detection)
 *  4. Computes exact inter-song gaps: nextSong.loadingStartSec - prevSong.settlementStartSec (<= 90s)
 */
async function analyzeVideoTimeline(video, duration, onProgress = null, headerMeta = null, options = {}) {
  const d = Number(duration || 0);
  const round = Number(options.round || 3);
  const roundMode = round <= 2 ? 'course' : 'normal';
  const isHdr = Boolean(headerMeta?.isHdr);
  const hdrTag = isHdr ? ` [${headerMeta.hdrLabel || 'iOS HDR'} 自动适配]` : '';

  const MW = 96;
  const MH = 54;
  const mCanvas = document.createElement('canvas');
  mCanvas.width = MW;
  mCanvas.height = MH;
  const mCtx = mCanvas.getContext('2d', { willReadFrequently: true, colorSpace: 'srgb' }) || mCanvas.getContext('2d', { willReadFrequently: true });

  const cx0 = 8, cx1 = 88, cy0 = 6, cy1 = 48;
  const cw = cx1 - cx0;
  const ch = cy1 - cy0;
  const nPix = cw * ch;

  const needsAppleFrameWait = Boolean(
    isHdr
    || headerMeta?.isQuickTime
    || headerMeta?.isHevc
    || /iPad|iPhone|iPod|Macintosh|Safari/i.test(typeof navigator !== 'undefined' ? (navigator.userAgent || '') : '')
  );

  async function sampleSingle(t) {
    const clampedT = Math.max(0.08, Math.min(d - 0.12, t));
    await seekVideo(video, clampedT);
    if (needsAppleFrameWait) {
      await waitForMicroFrame(video);
    }
    mCtx.drawImage(video, 0, 0, MW, MH);
    let rgba = mCtx.getImageData(cx0, cy0, cw, ch).data;
    if (needsAppleFrameWait) {
      let quickSum = 0;
      for (let i = 0; i < rgba.length; i += 64) {
        quickSum += rgba[i] + rgba[i + 1] + rgba[i + 2];
      }
      if (quickSum < 120) {
        await waitForDecodedFrame(video);
        mCtx.drawImage(video, 0, 0, MW, MH);
        rgba = mCtx.getImageData(cx0, cy0, cw, ch).data;
      }
    }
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
      t: Number(clampedT.toFixed(2)),
      luma,
      meanLuma,
      lumaStd: Math.sqrt(variance),
      edgeEnergy: edgeSum / Math.max(1, edgeCnt),
      sharpEdgeFrac: sharpCnt / Math.max(1, edgeCnt)
    };
  }

  async function probePair(t) {
    const t0 = Math.max(0.10, Math.min(d - 0.55, t));
    const t1 = Math.min(d - 0.10, t0 + 0.45);
    const f0 = await sampleSingle(t0);
    const f1 = await sampleSingle(t1);
    const cmp = diffLumaFrames(f0.luma, f0.meanLuma, f1.luma, f1.meanLuma);
    return {
      ...f0,
      motion: cmp.meanDiff,
      quietFrac: cmp.quietFrac,
      activeFrac: cmp.activeFrac,
      globalShift: cmp.globalShift
    };
  }

  function buildRangeTimes(startSec, endSec, stepSec, maxCount = 13) {
    const lo = Math.max(0.08, startSec);
    const hi = Math.min(d - 0.12, endSec);
    if (hi - lo < 0.4) return [Number(lo.toFixed(2))];
    const cnt = Math.max(3, Math.min(maxCount, Math.round((hi - lo) / stepSec) + 1));
    const out = [];
    for (let i = 0; i < cnt; i++) {
      out.push(Number((lo + (hi - lo) * (i / Math.max(1, cnt - 1))).toFixed(2)));
    }
    return out;
  }

  // Short clip (< 22s) fast path
  if (!Number.isFinite(d) || d < 22) {
    if (onProgress) onProgress('正在本地自动识别启动页面与结算画面…');
    const ps = Math.max(0.4, d * 0.12);
    const roughEnd = Math.max(ps + 2.5, d * 0.72);
    const loadSamples = [];
    for (const t of buildRangeTimes(0.1, Math.min(d - 1.5, ps + 1.0), 0.7, 7)) {
      loadSamples.push(await sampleSingle(t));
    }
    const loadRes = scoreLoadingIntro(loadSamples, ps, { isHdr });

    const tailSamples = [];
    for (const t of buildRangeTimes(Math.max(ps + 1.0, roughEnd), d - 0.15, 0.75, 10)) {
      tailSamples.push(await sampleSingle(t));
    }
    const settleRes = scoreSettlementTail(tailSamples, roughEnd, d, { isHdr });
    const pe = Math.max(ps + 1.6, Math.min(roughEnd, settleRes.settlementSec - 0.8));

    const song = {
      index: 1,
      loadingStartSec: loadRes.loadingStartSec,
      loadingFrameSec: loadRes.loadingFrameSec,
      loadingDetected: loadRes.detected,
      loadingFallbacks: loadRes.fallbacks,
      playStartSec: Number(ps.toFixed(2)),
      playEndSec: Number(pe.toFixed(2)),
      settlementStartSec: settleRes.settlementStartSec,
      settlementFrameSec: settleRes.settlementSec,
      settlementDetected: settleRes.detected,
      settlementConfidence: settleRes.confidence,
      settlementFallbacks: settleRes.fallbacks,
      pauses: [],
      suspectedRestart: false
    };
    const summaryText = `已识别 1 曲（启动 ${fmtTs(song.loadingStartSec)} → 结算 ${fmtTs(song.settlementStartSec)}）${hdrTag}`;
    return {
      songs: [song],
      gaps: [],
      pauseCount: 0,
      maxGapSec: null,
      allGapsWithin90s: true,
      suspectedRestart: false,
      round,
      roundMode,
      isHdr,
      hdrLabel: headerMeta?.hdrLabel || '',
      summaryText
    };
  }

  // Pass 1: Sequential coarse sweep across entire video
  if (onProgress) {
    onProgress(isHdr
      ? `已识别 ${headerMeta.hdrLabel || 'iOS HDR'}，正在全片扫描启动页/打歌/暂停/结算节点…`
      : '正在本地零算力扫描全片时间轴（启动页 / 打歌 / 暂停 / 结算）…');
  }

  const targetCoarseCount = (round >= 3 && d >= 180)
    ? Math.max(60, Math.min(148, Math.round(d / 3.8)))
    : Math.max(36, Math.min(88, Math.round(d / (d >= 300 ? 4.4 : 2.8))));
  const coarseSamples = [];
  for (let i = 0; i < targetCoarseCount; i++) {
    const t = 0.4 + ((d - 0.8) * i) / Math.max(1, targetCoarseCount - 1);
    coarseSamples.push(await sampleSingle(t));
  }

  // Compute consecutive coarse diffs
  const coarseDiffs = new Array(coarseSamples.length).fill(0);
  for (let i = 0; i < coarseSamples.length; i++) {
    let minD = 99;
    let maxQ = 0;
    if (i > 0) {
      const c = diffLumaFrames(
        coarseSamples[i - 1].luma, coarseSamples[i - 1].meanLuma,
        coarseSamples[i].luma, coarseSamples[i].meanLuma
      );
      minD = Math.min(minD, c.meanDiff);
      maxQ = Math.max(maxQ, c.quietFrac);
    }
    if (i < coarseSamples.length - 1) {
      const c = diffLumaFrames(
        coarseSamples[i].luma, coarseSamples[i].meanLuma,
        coarseSamples[i + 1].luma, coarseSamples[i + 1].meanLuma
      );
      minD = Math.min(minD, c.meanDiff);
      maxQ = Math.max(maxQ, c.quietFrac);
    }
    coarseDiffs[i] = { minD, maxQ };
  }

  const medianLumaAll = medianOf(coarseSamples.map(s => s.meanLuma), 60);
  const brightEdgePlayDiffs = coarseSamples
    .map((s, idx) => ({ s, diff: coarseDiffs[idx].minD }))
    .filter(x => x.diff >= 14 && x.s.edgeEnergy >= 2.2)
    .map(x => x.diff);
  const refMotion = Math.max(8.0, medianOf(brightEdgePlayDiffs, 16));
  const motionFloor = Math.max(2.8, Math.min(7.5, refMotion * 0.24));

  // Targeted +0.55s micro-pair verification ONLY on genuinely calm / dimmed indices
  const confirmIndices = new Set();
  for (let i = 0; i < coarseSamples.length; i++) {
    const s = coarseSamples[i];
    const cd = coarseDiffs[i];
    const looksCalm = cd.minD <= 10.5 || cd.maxQ >= 0.78;
    const looksDimmed = s.meanLuma < medianLumaAll * 0.68 && s.meanLuma >= 6;
    if (looksCalm || looksDimmed) confirmIndices.add(i);
  }
  const confirmArr = [...confirmIndices];
  const selectedConfirm = confirmArr.length > 26
    ? Array.from({ length: 26 }, (_, k) => confirmArr[Math.floor((k * confirmArr.length) / 26)])
    : confirmArr;

  const pairMap = new Map();
  for (const idx of selectedConfirm) {
    const base = coarseSamples[idx];
    const fNext = await sampleSingle(Math.min(d - 0.1, base.t + 0.55));
    const cmp = diffLumaFrames(base.luma, base.meanLuma, fNext.luma, fNext.meanLuma);
    pairMap.set(idx, cmp);
  }

  const probes = coarseSamples.map((s, idx) => {
    const pair = pairMap.get(idx);
    const cd = coarseDiffs[idx];
    const motion = pair ? pair.meanDiff : cd.minD;
    const quietFrac = pair ? pair.quietFrac : cd.maxQ;
    const activeFrac = pair ? pair.activeFrac : (cd.minD >= 11 ? 0.16 : 0.01);
    const globalShift = pair ? pair.globalShift : 0;

    const isWhiteout = s.meanLuma > (isHdr ? 246 : 234) && s.edgeEnergy < 7.0;
    const isBlackout = s.meanLuma < (isHdr ? 6 : 8.5);
    // Strict static criteria: prevents calm/sparse Phigros gameplay (where background is static)
    // from being misclassified as a pause!
    const isStatic = !isBlackout && !isWhiteout && (
      pair
        ? (quietFrac >= 0.86 && motion <= 3.8 && activeFrac <= 0.025 && globalShift <= 10)
        : (cd.minD <= 5.5 && cd.maxQ >= 0.86)
    );
    const isPlay = !isBlackout && !isWhiteout && !isStatic &&
      s.edgeEnergy >= (isHdr ? 1.5 : 1.8) &&
      (motion >= motionFloor || activeFrac >= 0.028) &&
      motion <= 84 &&
      globalShift <= 50;

    return {
      ...s,
      motion,
      quietFrac,
      activeFrac,
      globalShift,
      isStatic,
      isPlay
    };
  });

  // Helper: inspect central horizontal band of a 80x42 micro-crop for Phigros's 3-button pause overlay
  // (3 bright icon clusters horizontally centered across left/center/right thirds over a dimmed veil)
  function checkThreeButtonPauseHint(frame, refLuma) {
    const luma = frame.luma;
    const w = cw;
    const h = ch;
    const bandStats = (x0Frac, x1Frac, y0Frac, y1Frac) => {
      const x0 = Math.floor(w * x0Frac), x1 = Math.max(x0 + 1, Math.floor(w * x1Frac));
      const y0 = Math.floor(h * y0Frac), y1 = Math.max(y0 + 1, Math.floor(h * y1Frac));
      let sum = 0, maxV = 0, brightCnt = 0, cnt = 0;
      for (let y = y0; y < y1; y++) {
        const off = y * w;
        for (let x = x0; x < x1; x++) {
          const v = luma[off + x];
          sum += v;
          if (v > maxV) maxV = v;
          if (v >= 145) brightCnt++;
          cnt++;
        }
      }
      return { mean: sum / Math.max(1, cnt), maxV, brightFrac: brightCnt / Math.max(1, cnt) };
    };
    const topBand = bandStats(0.15, 0.85, 0.12, 0.30);
    const botBand = bandStats(0.15, 0.85, 0.70, 0.88);
    const veilMean = (topBand.mean + botBand.mean) * 0.5;
    const leftBtn = bandStats(0.20, 0.39, 0.38, 0.62);
    const midBtn = bandStats(0.41, 0.59, 0.38, 0.62);
    const rightBtn = bandStats(0.61, 0.80, 0.38, 0.62);
    // Each pause icon stands out brighter than the darkened blur backdrop
    const peakThresh = Math.max(veilMean + 28, 72);
    const hits = [leftBtn, midBtn, rightBtn].filter(b => b.maxV >= peakThresh && b.brightFrac <= 0.45).length;
    const isDimmedOverlay = frame.meanLuma <= Math.max(68, refLuma * 0.86) && veilMean <= 110;
    return { hits, isDimmedOverlay, looksLikePauseUi: hits >= 2 && isDimmedOverlay };
  }

  const segmented = segmentTimelineRuns(probes, d, { round, isHdr });
  const rawSongs = segmented.songs;
  const k = rawSongs.length;

  // Pass 2: Fine-scan Loading/Intro, Settlement, and Pauses for each detected song
  const songs = [];
  let prevSettlementBound = 0.08;

  for (let idx = 0; idx < k; idx++) {
    const seg = rawSongs[idx];
    const nextSegStart = idx < k - 1 ? rawSongs[idx + 1].startSec : d;
    if (onProgress) {
      onProgress(`正在精确定位第 ${idx + 1}/${k} 曲的启动页、暂停与结算时间点…`);
    }

    // Refine playStart boundary slightly via binary probe if coarse step was wide
    const coarseStep = d / Math.max(1, targetCoarseCount - 1);
    let refinedStart = seg.startSec;
    if (coarseStep > 2.2) {
      let lo = Math.max(prevSettlementBound + 0.5, seg.startSec - coarseStep);
      let hi = seg.startSec;
      for (let step = 0; step < 2 && hi - lo > 1.3; step++) {
        const mid = (lo + hi) / 2;
        const p = await probePair(mid);
        const playMid = p.meanLuma >= (isHdr ? 6 : 8.5) && p.motion >= motionFloor && p.activeFrac >= 0.022;
        if (playMid) hi = mid;
        else lo = mid;
      }
      refinedStart = hi;
    }

    // Refine playEnd boundary via binary probe
    let refinedEnd = seg.endSec;
    if (coarseStep > 2.2) {
      let lo = seg.endSec;
      let hi = Math.min(nextSegStart - 0.5, d - 0.3, seg.endSec + coarseStep);
      for (let step = 0; step < 2 && hi - lo > 1.3; step++) {
        const mid = (lo + hi) / 2;
        const p = await probePair(mid);
        const playMid = p.meanLuma >= (isHdr ? 6 : 8.5) && p.motion >= motionFloor && p.activeFrac >= 0.022;
        if (playMid) lo = mid;
        else hi = mid;
      }
      refinedEnd = lo;
    }

    // 2a. Fine-scan Loading / Intro screen immediately before refinedStart
    const loadScanLo = Math.max(prevSettlementBound + 0.4, refinedStart - 11.5);
    const loadScanHi = Math.min(d - 0.2, refinedStart + 0.8);
    const loadTimes = buildRangeTimes(loadScanLo, loadScanHi, 0.9, 12);
    const loadSamples = [];
    for (const t of loadTimes) loadSamples.push(await sampleSingle(t));
    const loadRes = scoreLoadingIntro(loadSamples, refinedStart, { isHdr });

    // 2b. Fine-scan Settlement screen immediately after refinedEnd
    // On the last song, ALWAYS reach back into the last 28s so fade-to-black or camera lift-off
    // at the very end of the video never hides the real static settlement screen!
    const settleScanLo = idx === k - 1
      ? Math.max(refinedStart + 45.0, Math.min(refinedEnd - 3.0, d - 28.0))
      : Math.max(refinedStart + 45.0, refinedEnd - 4.0);
    const maxSettleHi = idx < k - 1
      ? Math.min(nextSegStart - 1.5, refinedEnd + 28.0, d - 0.15)
      : Math.min(Math.max(refinedEnd + 32.0, d - 0.15), d - 0.15);
    const settleScanHi = Math.max(settleScanLo + 1.2, maxSettleHi);

    const settleRawTimes = [];
    const goldenEnd = Math.min(settleScanHi, settleScanLo + 16.0);
    settleRawTimes.push(...buildRangeTimes(settleScanLo, goldenEnd, 1.15, 14));
    if (settleScanHi > goldenEnd + 1.5) {
      settleRawTimes.push(...buildRangeTimes(goldenEnd + 1.2, settleScanHi, 2.2, 8));
    }
    if (idx === k - 1 && d - 0.8 > settleScanLo) settleRawTimes.push(Number((d - 0.8).toFixed(2)));
    settleRawTimes.sort((a, b) => a - b);
    const settleTimes = [];
    for (const t of settleRawTimes) {
      if (!settleTimes.length || t - settleTimes[settleTimes.length - 1] >= 0.45) settleTimes.push(t);
    }
    const settleSamples = [];
    for (const t of settleTimes) settleSamples.push(await sampleSingle(t));
    const settleRes = scoreSettlementTail(settleSamples, refinedEnd, d, { isHdr });

    // 2c. Strict verification of candidate pauses inside this song:
    //   - Must be genuinely frozen across ~1.25s (rejects ALL slow/calm Phigros chart sections!)
    //   - Must show either the 3-button dimmed pause UI signature OR a >=3.2s dead-frozen halt
    //   - Merge nearby pauses within 6s so one pause never double-counts
    //   - NEVER falsely flag Phigros's 3-2-1 resume countdown as a restart; instead pair each
    //     verified pause with a post-pause recovery frame (~3.2s after pause ends) so AI Vision
    //     strictly judges: (1) 3 pause buttons appeared AND (2) song restarted afterwards.
    const mergedRawPauses = [];
    for (const p of (seg.pauses || []).slice().sort((a, b) => a.startSec - b.startSec)) {
      const prev = mergedRawPauses[mergedRawPauses.length - 1];
      if (prev && p.startSec - prev.endSec <= 6.0) {
        prev.endSec = Math.max(prev.endSec, p.endSec);
        prev.midSec = Number(((prev.startSec + prev.endSec) / 2).toFixed(2));
        prev.durationSec = Number(Math.max(prev.durationSec, prev.endSec - prev.startSec).toFixed(1));
        prev.dimmed = prev.dimmed || p.dimmed;
      } else {
        mergedRawPauses.push({ ...p });
      }
    }

    const songPlayLumas = probes
      .filter(pr => pr.isPlay && pr.t >= refinedStart && pr.t <= refinedEnd)
      .map(pr => pr.meanLuma);
    const songRefLuma = medianOf(songPlayLumas, medianLumaAll);

    const refinedPauses = [];
    for (const p of mergedRawPauses.slice(0, 4)) {
      const pA = await sampleSingle(Math.max(refinedStart + 0.5, p.midSec - 0.55));
      const pB = await sampleSingle(p.midSec);
      const pC = await sampleSingle(Math.min(refinedEnd - 0.5, p.midSec + 0.65));
      const cmpAB = diffLumaFrames(pA.luma, pA.meanLuma, pB.luma, pB.meanLuma);
      const cmpBC = diffLumaFrames(pB.luma, pB.meanLuma, pC.luma, pC.meanLuma);
      const cmpAC = diffLumaFrames(pA.luma, pA.meanLuma, pC.luma, pC.meanLuma);

      const isTrulyFrozen = (
        cmpAB.quietFrac >= 0.88 && cmpAB.meanDiff <= 4.2 && cmpAB.activeFrac <= 0.022 && cmpAB.globalShift <= 9 &&
        cmpBC.quietFrac >= 0.88 && cmpBC.meanDiff <= 4.2 && cmpBC.activeFrac <= 0.022 && cmpBC.globalShift <= 9 &&
        cmpAC.quietFrac >= 0.86 && cmpAC.meanDiff <= 4.8
      );
      if (!isTrulyFrozen) continue;

      const btnCheck = checkThreeButtonPauseHint(pB, songRefLuma);
      const isLongDeadFreeze = Number(p.durationSec || 0) >= 3.2 && cmpAC.quietFrac >= 0.93 && cmpAC.meanDiff <= 2.4;
      if (!btnCheck.looksLikePauseUi && !isLongDeadFreeze) continue;

      const postResumeSec = Number(Math.min(refinedEnd - 0.6, (p.endSec || p.midSec) + 3.2).toFixed(2));
      refinedPauses.push({
        startSec: p.startSec,
        endSec: p.endSec,
        midSec: p.midSec,
        frameSec: Number(pB.t.toFixed(2)),
        postResumeSec,
        durationSec: p.durationSec,
        dimmed: Boolean(p.dimmed || btnCheck.isDimmedOverlay),
        pauseButtonsHint: btnCheck.looksLikePauseUi,
        suspectedRestart: false,
        fallbacks: [p.midSec, p.startSec, p.endSec].filter(Number.isFinite)
      });
    }
    const songSuspectedRestart = false;

    const playStartFinal = Math.max(0.25, Math.min(settleRes.settlementSec - 2.0, refinedStart));
    const playEndFinal = Math.max(playStartFinal + 1.8, Math.min(settleRes.settlementSec - 0.8, refinedEnd));

    songs.push({
      index: idx + 1,
      loadingStartSec: loadRes.loadingStartSec,
      loadingFrameSec: loadRes.loadingFrameSec,
      loadingDetected: loadRes.detected,
      loadingConfidence: loadRes.confidence,
      loadingFallbacks: loadRes.fallbacks,
      playStartSec: Number(playStartFinal.toFixed(2)),
      playEndSec: Number(playEndFinal.toFixed(2)),
      settlementStartSec: settleRes.settlementStartSec,
      settlementFrameSec: settleRes.settlementSec,
      settlementDetected: settleRes.detected,
      settlementConfidence: settleRes.confidence,
      settlementFallbacks: settleRes.fallbacks,
      pauses: refinedPauses,
      suspectedRestart: songSuspectedRestart
    });

    prevSettlementBound = Math.max(prevSettlementBound, settleRes.settlementSec + 0.5);
  }

  // Compute exact inter-song gaps: nextSong.loadingStartSec - prevSong.settlementStartSec
  const gaps = [];
  for (let i = 0; i < songs.length - 1; i++) {
    const prev = songs[i];
    const next = songs[i + 1];
    const gapSec = Number(Math.max(0, next.loadingStartSec - prev.settlementStartSec).toFixed(1));
    gaps.push({
      fromSong: prev.index,
      toSong: next.index,
      settlementStartSec: prev.settlementStartSec,
      nextLoadingStartSec: next.loadingStartSec,
      gapSec,
      limitSec: 90,
      ok: gapSec <= 90
    });
  }

  const pauseCount = songs.reduce((s, x) => s + (x.pauses?.length || 0), 0);
  const maxGapSec = gaps.length ? Math.max(...gaps.map(g => g.gapSec)) : null;
  const allGapsWithin90s = gaps.every(g => g.ok);
  const suspectedRestart = songs.some(s => s.suspectedRestart);

  // Build crisp human-readable summary string
  const songParts = songs.map(s => `曲${s.index}(${fmtTs(s.loadingStartSec)}→${fmtTs(s.settlementStartSec)})`);
  const gapParts = gaps.map(g => `曲${g.fromSong}→曲${g.toSong} ${g.gapSec}s${g.ok ? '✓' : '⚠超90s'}`);
  const summaryBits = [
    `已定位 ${songs.length} 曲：${songParts.join(' · ')}`
  ];
  if (gapParts.length) summaryBits.push(`曲间间隔 ${gapParts.join(' / ')}`);
  if (pauseCount > 0) summaryBits.push(`已加截 ${pauseCount} 处暂停帧`);
  if (suspectedRestart) summaryBits.push('⚠ 检出疑似曲中重开');

  return {
    songs,
    gaps,
    pauseCount,
    maxGapSec,
    allGapsWithin90s,
    suspectedRestart,
    round,
    roundMode,
    isHdr,
    hdrLabel: headerMeta?.hdrLabel || '',
    summaryText: `${summaryBits.join(' ｜ ')}${hdrTag}`
  };
}

/**
 * Extract dynamic >= 12-frame (12–24 frames) multi-node HD JPEG contact sheet in browser memory.
 * - Captures 4 node types: 曲目启动页面 (loading), 曲中任意 (play), 暂停 (pause), 结算画面 (settlement)
 * - Records exact timestamps & checks <=90s inter-song gaps for R3/R4 continuous 3-song recordings
 * - Supports iOS HDR (.mov / Dolby Vision 8.4 / HLG / HDR10 PQ) zero-copy decoding + tone-mapping
 *
 * Returns:
 *   { dataUrl, base64, settlementPreviewDataUrl, durationSeconds, width, height, sizeKB,
 *     frameCount, gameplayWindow, timelineReport }
 */
export async function extractVideo9GridInBrowser(file, onProgress = null, options = {}) {
  const headerMeta = await inspectVideoFileHeader(file);
  const createdUrls = [];
  const video = document.createElement('video');
  video.muted = true;
  video.defaultMuted = true;
  video.playsInline = true;
  video.setAttribute('muted', '');
  video.setAttribute('playsinline', '');
  video.setAttribute('webkit-playsinline', '');
  video.setAttribute('x5-playsinline', 'true');
  video.preload = 'auto';

  // Mount video offscreen inside live DOM: required on iOS Safari / WKWebView / WeChat
  // so hardware HEVC / Dolby Vision / HLG frames decode & paint onto <canvas> instead of stalling black!
  const hostWrap = document.createElement('div');
  hostWrap.setAttribute('aria-hidden', 'true');
  hostWrap.style.cssText = 'position:fixed;left:-9999px;top:0;width:16px;height:16px;opacity:0.001;pointer-events:none;overflow:hidden;z-index:-1;';
  video.style.cssText = 'width:16px;height:16px;object-fit:contain;';
  hostWrap.appendChild(video);
  if (typeof document !== 'undefined' && document.body) {
    document.body.appendChild(hostWrap);
  }

  const primeVideoDecoder = async () => {
    try {
      video.muted = true;
      const p = video.play();
      if (p && typeof p.then === 'function') await p.catch(() => {});
      video.pause();
    } catch (_) {}
  };

  const tryLoadBlob = (blobObj) => new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blobObj);
    createdUrls.push(url);
    video.src = url;
    let finished = false;
    let metaTimer = null;
    const to = setTimeout(() => {
      if (!finished) { finished = true; cleanup(); reject(new Error('TIMEOUT')); }
    }, 30000);
    const cleanup = () => {
      clearTimeout(to);
      if (metaTimer) clearTimeout(metaTimer);
      video.onloadeddata = null;
      video.oncanplay = null;
      video.onloadedmetadata = null;
      video.onerror = null;
    };
    const verifyAndResolve = async () => {
      if (finished) return;
      if (video.videoWidth > 0 && video.videoHeight > 0 && Number.isFinite(video.duration) && video.duration > 0) {
        finished = true;
        cleanup();
        resolve();
        return;
      }
      // On iOS Safari, readyState often stays at 1 (HAVE_METADATA) until play()/pause() or seek wakes hardware decode
      await primeVideoDecoder();
      if (finished) return;
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        finished = true;
        cleanup();
        resolve();
        return;
      }
      // Nudge currentTime slightly to force first video frame dimensions on WebKit
      try {
        if (Number.isFinite(video.duration) && video.duration > 0.2) {
          video.currentTime = Math.min(0.08, video.duration * 0.01);
        }
      } catch (_) {}
      setTimeout(() => {
        if (finished) return;
        finished = true;
        cleanup();
        if (video.videoWidth > 0 && video.videoHeight > 0) {
          resolve();
        } else {
          // Audio-only decode (videoWidth === 0): reject so container/FourCC compatibility stages can run!
          reject(new Error('NO_VIDEO_TRACK'));
        }
      }, 900);
    };
    video.onloadeddata = verifyAndResolve;
    video.oncanplay = verifyAndResolve;
    video.onloadedmetadata = () => {
      if (video.readyState >= 2 && video.videoWidth > 0) {
        verifyAndResolve();
      } else {
        metaTimer = setTimeout(verifyAndResolve, 320);
      }
    };
    video.onerror = () => {
      if (!finished) { finished = true; cleanup(); reject(new Error('DECODE_ERROR')); }
    };
    video.load();
  });

  try {
    if (onProgress) {
      onProgress(headerMeta.isHdr
        ? `检测到 ${headerMeta.hdrLabel || 'iOS HDR'} 视频，正在本地解析（不上传原视频）…`
        : '正在读取本地视频信息（不上传原视频）…');
    }

    // 4-stage zero-copy compatibility loader for iOS .mov / HEVC / Dolby Vision Profile 8.4 HDR
    let loaded = false;
    const stage1Blob = (!file.type && headerMeta.isQuickTime)
      ? new Blob([file], { type: 'video/quicktime' })
      : file;
    try {
      await tryLoadBlob(stage1Blob);
      loaded = true;
    } catch (_) {}

    if (!loaded && (headerMeta.isQuickTime || headerMeta.isHdr || !file.type)) {
      if (onProgress) onProgress('正在切换 MP4 容器兼容模式解析苹果/iOS 视频…');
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
        for (const mime of ['video/mp4', 'video/quicktime']) {
          try {
            await tryLoadBlob(new Blob(parts, { type: mime }));
            loaded = true;
            break;
          } catch (_) {}
        }
      }
    }

    if (!loaded && headerMeta.isQuickTime && file.type && file.type !== 'video/quicktime') {
      try {
        await tryLoadBlob(new Blob([file], { type: 'video/quicktime' }));
        loaded = true;
      } catch (_) {}
    }

    if (!loaded) {
      if (headerMeta.isHdr || headerMeta.isHevc || headerMeta.isQuickTime) {
        throw new Error(
          `检测到苹果 ${headerMeta.hdrLabel || 'HEVC / QuickTime (.mov)'} 视频，当前浏览器缺少 HEVC 硬件解码支持。建议：① 直接在 iPhone/iPad 的 Safari 浏览器打开本页上传（原生支持苹果录像）；或 ② 用系统相册/剪映导出为「H.264 MP4」；或 ③ 粘贴 B 站/网盘链接提交`
        );
      }
      throw new Error('浏览器无法解码该视频编码，请确认格式为常见 MP4/MOV 后重试');
    }

    // Prime decoder on iOS Safari / mobile WebViews so seeked frames paint instead of black
    await primeVideoDecoder();

    const duration = Number(video.duration || 0);
    if (!Number.isFinite(duration) || duration < 4) {
      throw new Error('视频时长过短或无法读取');
    }

    const timeline = await analyzeVideoTimeline(video, duration, onProgress, headerMeta, options);
    const slots = planMultiNodeFrames(timeline.songs, duration, { minFrames: 12, maxFrames: 24 });
    const frameCount = slots.length;

    const cols = 4;
    const rows = Math.ceil(frameCount / cols);
    const tileW = 640;
    const tileH = 360;
    const headerH = 68;
    const canvas = document.createElement('canvas');
    canvas.width = tileW * cols;
    canvas.height = headerH + tileH * rows;
    const ctx = canvas.getContext('2d', { willReadFrequently: true, colorSpace: 'srgb' }) || canvas.getContext('2d', { willReadFrequently: true });

    ctx.fillStyle = '#070c17';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Draw top timeline summary banner so both Gemini Vision AI and human judges read exact timestamps & gaps
    ctx.fillStyle = '#0c1528';
    ctx.fillRect(0, 0, canvas.width, headerH);
    ctx.fillStyle = 'rgba(56, 189, 248, 0.35)';
    ctx.fillRect(0, headerH - 2, canvas.width, 2);

    const kSongs = timeline.songs.length;
    const songLine = timeline.songs.map(s =>
      `曲${s.index} 启动${fmtTs(s.loadingStartSec)}→结算${fmtTs(s.settlementStartSec)}`
    ).join('  |  ');
    const titleLine = `Re:MRC R${timeline.round} 多节点核验图 · 共 ${frameCount} 帧 · 总时长 ${fmtTs(duration)} · ${songLine}`;
    ctx.fillStyle = '#e2f1ff';
    ctx.font = 'bold 20px "Noto Sans SC", "Microsoft YaHei", monospace';
    ctx.fillText(titleLine, 22, 28);

    const gapText = timeline.gaps.length
      ? timeline.gaps.map(g => `曲${g.fromSong}→曲${g.toSong}: ${g.gapSec}s (${g.ok ? '≤90s OK' : '>90s 超时!'})`).join('  ·  ')
      : (timeline.round >= 3 ? `单段录像（检出 ${kSongs} 曲）` : '课题模式连续录制');
    const pauseText = timeline.pauseCount > 0 ? `曲中暂停: ${timeline.pauseCount}处 (已配暂停+恢复对照帧)` : '曲中暂停: 无';
    const restartText = '曲中重开: 交由AI核验(须见三按钮暂停后重开)';
    const subLine = `曲间间隔(结算弹出→下曲启动 ≤90s): ${gapText}   ｜   ${pauseText}   ｜   ${restartText}`;
    ctx.fillStyle = !timeline.allGapsWithin90s ? '#fb7185' : '#67e8f9';
    ctx.font = 'bold 17px "Noto Sans SC", "Microsoft YaHei", monospace';
    ctx.fillText(subLine, 22, 54);

    const vw = video.videoWidth || 1280;
    const vh = video.videoHeight || 720;
    const scale = Math.min(tileW / vw, tileH / vh);
    const dw = Math.round(vw * scale);
    const dh = Math.round(vh * scale);
    const ox = Math.round((tileW - dw) / 2);
    const oy = Math.round((tileH - dh) / 2);

    const NODE_STYLE = {
      loading: { border: 'rgba(167, 139, 250, 0.92)', text: '#c4b5fd', cn: '启动' },
      play: { border: 'rgba(56, 189, 248, 0.62)', text: '#6ee7ff', cn: '游玩' },
      pause: { border: 'rgba(251, 191, 36, 0.95)', text: '#fde047', cn: '暂停' },
      post_pause: { border: 'rgba(251, 146, 60, 0.92)', text: '#fdba74', cn: '暂停后' },
      settlement: { border: 'rgba(52, 211, 153, 0.96)', text: '#34d399', cn: '结算' }
    };

    const settlementTileRects = [];
    const capturedNodes = [];

    for (let i = 0; i < frameCount; i++) {
      const slot = slots[i];
      const st = NODE_STYLE[slot.nodeType] || NODE_STYLE.play;
      if (onProgress) {
        onProgress(`正在抽取高清第 ${i + 1}/${frameCount} 帧（曲${slot.songIndex}·${st.cn} ${fmtTs(slot.t)}）…`);
      }

      let actualT = slot.t;
      await seekVideo(video, actualT);
      await waitForDecodedFrame(video);

      const col = i % cols;
      const row = Math.floor(i / cols);
      const x0 = col * tileW;
      const y0 = headerH + row * tileH;

      ctx.fillStyle = '#070c17';
      ctx.fillRect(x0, y0, tileW, tileH);
      ctx.drawImage(video, x0 + ox, y0 + oy, dw, dh);

      // Retry dark/unpainted frame (first wake iOS hardware decoder with play/pause, then try node fallbacks)
      if (isFrameNearlyBlack(ctx, x0 + ox, y0 + oy, dw, dh)) {
        await primeVideoDecoder();
        await seekVideo(video, actualT);
        await waitForDecodedFrame(video);
        ctx.fillStyle = '#070c17';
        ctx.fillRect(x0, y0, tileW, tileH);
        ctx.drawImage(video, x0 + ox, y0 + oy, dw, dh);
      }
      if (isFrameNearlyBlack(ctx, x0 + ox, y0 + oy, dw, dh)) {
        const alts = (slot.fallbacks || []).filter(t => Math.abs(t - actualT) > 0.35);
        if (!alts.length) {
          if (slot.nodeType === 'play') {
            alts.push(Math.min(duration - 0.3, actualT + 1.4));
            alts.push(Math.max(0.3, actualT - 1.4));
          } else {
            alts.push(Math.min(duration - 0.2, actualT + 0.7));
            alts.push(Math.max(0.15, actualT - 0.7));
          }
        }
        for (const altT of alts) {
          await seekVideo(video, altT);
          await waitForDecodedFrame(video);
          ctx.fillStyle = '#070c17';
          ctx.fillRect(x0, y0, tileW, tileH);
          ctx.drawImage(video, x0 + ox, y0 + oy, dw, dh);
          actualT = altT;
          if (!isFrameNearlyBlack(ctx, x0 + ox, y0 + oy, dw, dh)) break;
        }
      }

      if (headerMeta.isHdr) {
        normalizeHdrTileIfNeeded(ctx, x0 + ox, y0 + oy, dw, dh, true);
      }

      const isSuspect = Boolean(slot.suspectedRestart);
      const borderCol = isSuspect
        ? 'rgba(251, 113, 133, 0.96)'
        : (slot.nodeType === 'settlement' && slot.detected === false ? 'rgba(251, 191, 36, 0.92)' : st.border);
      const textCol = isSuspect
        ? '#fb7185'
        : (slot.nodeType === 'settlement' && slot.detected === false ? '#fbbf24' : st.text);

      ctx.strokeStyle = borderCol;
      ctx.lineWidth = (slot.nodeType === 'play') ? 2 : 3.5;
      ctx.strokeRect(x0 + 1.5, y0 + 1.5, tileW - 3, tileH - 3);

      const songPrefix = kSongs > 1 ? `曲${slot.songIndex} ` : '';
      const extraTag = isSuspect ? ' 疑似重开' : (slot.nodeType === 'pause' && slot.pauseDurationSec ? ` ${Math.round(slot.pauseDurationSec)}s` : '');
      const label = `#${i + 1} ${songPrefix}${st.cn}${extraTag} ${fmtTs(actualT)}`;
      ctx.font = 'bold 15px "Noto Sans SC", "Microsoft YaHei", monospace';
      const labelW = Math.min(tileW - 24, Math.max(138, Math.round(ctx.measureText(label).width + 20)));
      ctx.fillStyle = 'rgba(7, 12, 23, 0.88)';
      ctx.fillRect(x0 + 8, y0 + 8, labelW, 28);
      ctx.fillStyle = textCol;
      ctx.fillText(label, x0 + 16, y0 + 27);

      if (slot.nodeType === 'settlement') {
        settlementTileRects.push({ x0, y0, songIndex: slot.songIndex });
      }
      capturedNodes.push({
        index: i + 1,
        songIndex: slot.songIndex,
        nodeType: slot.nodeType,
        t: Number(actualT.toFixed(2)),
        suspectedRestart: isSuspect
      });
    }

    // Build zoomed settlement preview strip (single 640x360 tile or side-by-side strip of all K settlements)
    let settlementPreviewDataUrl = '';
    if (settlementTileRects.length > 0) {
      try {
        const subW = settlementTileRects.length === 1 ? 640 : 480;
        const subH = settlementTileRects.length === 1 ? 360 : 270;
        const pCanvas = document.createElement('canvas');
        pCanvas.width = subW * settlementTileRects.length;
        pCanvas.height = subH;
        const pCtx = pCanvas.getContext('2d');
        pCtx.fillStyle = '#070c17';
        pCtx.fillRect(0, 0, pCanvas.width, pCanvas.height);
        settlementTileRects.forEach((r, idx) => {
          pCtx.drawImage(canvas, r.x0, r.y0, tileW, tileH, idx * subW, 0, subW, subH);
        });
        settlementPreviewDataUrl = pCanvas.toDataURL('image/jpeg', 0.84);
      } catch (_) {}
    }

    // Export dynamic HD JPEG with adaptive quality targeting < 2,350,000 base64 chars (~1.75 MB)
    let dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    let base64 = dataUrl.replace(/^data:image\/jpeg;base64,/, '');
    if (base64.length > 2_350_000) {
      dataUrl = canvas.toDataURL('image/jpeg', 0.77);
      base64 = dataUrl.replace(/^data:image\/jpeg;base64,/, '');
    }
    if (base64.length > 2_350_000) {
      dataUrl = canvas.toDataURL('image/jpeg', 0.68);
      base64 = dataUrl.replace(/^data:image\/jpeg;base64,/, '');
    }

    const firstSong = timeline.songs[0];
    const lastSong = timeline.songs[timeline.songs.length - 1];
    const timelineReport = {
      round: timeline.round,
      roundMode: timeline.roundMode,
      durationSeconds: Number(duration.toFixed(1)),
      frameCount,
      gridCols: cols,
      gridRows: rows,
      songs: timeline.songs.map(s => ({
        index: s.index,
        loadingStartSec: s.loadingStartSec,
        loadingFrameSec: s.loadingFrameSec,
        loadingDetected: s.loadingDetected,
        playStartSec: s.playStartSec,
        playEndSec: s.playEndSec,
        settlementStartSec: s.settlementStartSec,
        settlementFrameSec: s.settlementFrameSec,
        settlementDetected: s.settlementDetected,
        pauses: (s.pauses || []).map(p => ({
          startSec: p.startSec,
          endSec: p.endSec,
          midSec: p.midSec,
          durationSec: p.durationSec,
          dimmed: p.dimmed,
          suspectedRestart: p.suspectedRestart
        })),
        suspectedRestart: s.suspectedRestart
      })),
      gaps: timeline.gaps,
      pauseCount: timeline.pauseCount,
      maxGapSec: timeline.maxGapSec,
      allGapsWithin90s: timeline.allGapsWithin90s,
      suspectedRestart: timeline.suspectedRestart,
      nodes: capturedNodes,
      isHdr: timeline.isHdr,
      hdrLabel: timeline.hdrLabel,
      summaryText: timeline.summaryText
    };

    const gameplayWindow = {
      playStart: firstSong?.playStartSec ?? 0.5,
      playEnd: lastSong?.playEndSec ?? Math.max(1, duration - 1),
      settlementSec: lastSong?.settlementFrameSec ?? Math.max(1, duration - 0.5),
      settlementDetected: timeline.songs.every(s => s.settlementDetected),
      isHdr: timeline.isHdr,
      hdrLabel: timeline.hdrLabel,
      frameCount,
      summaryText: timeline.summaryText
    };

    return {
      dataUrl,
      base64,
      settlementPreviewDataUrl,
      durationSeconds: Number(duration.toFixed(1)),
      width: vw,
      height: vh,
      sizeKB: Math.round((base64.length * 0.75) / 1024),
      frameCount,
      gameplayWindow,
      timelineReport
    };
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
    try { hostWrap.remove(); } catch (_) {}
    for (const u of createdUrls) {
      try { URL.revokeObjectURL(u); } catch (_) {}
    }
  }
}
