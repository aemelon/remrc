/**
 * Automatic Studio-Grade Phigros Round Chart Pool Poster Generator (1920x1200 Canvas)
 *
 * Recreates the official Re：幻律杯 dark-glass 3x3 song card poster automatically whenever
 * the organizer saves/updates any round's song pool (R1–R4):
 * - Loads real official Phigros song jackets via CORS-enabled Phigros_Resource mirrors
 * - Bottom-right card tag strictly displays ONLY difficulty ("IN" / "AT" / "HD" / "EZ")
 * - Card 09 dynamically renders self-pick difficulty constraints (min only / max only / range / none)
 */

import { ROUND_DEFS, getSelfPickConstraint } from './rules.js?v=20261226c';
import { matchPhigrosChart } from './charts-db.js?v=20261219c';

const DIFF_STYLES = {
  AT: { bgA: '#2f3246', bgB: '#1c1e2e', border: 'rgba(196, 181, 253, 0.55)', text: '#f5f3ff', tagBg: 'rgba(139, 92, 246, 0.28)', tagText: '#ddd6fe' },
  IN: { bgA: '#f43f5e', bgB: '#be123c', border: 'rgba(251, 113, 133, 0.55)', text: '#ffffff', tagBg: 'rgba(244, 63, 94, 0.24)', tagText: '#fecdd3' },
  HD: { bgA: '#0284c7', bgB: '#0369a1', border: 'rgba(56, 189, 248, 0.55)', text: '#ffffff', tagBg: 'rgba(56, 189, 248, 0.24)', tagText: '#bae6fd' },
  EZ: { bgA: '#059669', bgB: '#047857', border: 'rgba(52, 211, 153, 0.55)', text: '#ffffff', tagBg: 'rgba(16, 185, 129, 0.24)', tagText: '#a7f3d0' }
};

const CUSTOM_JACKET_OVERRIDES = [
  {
    match: /靈|Phira#60491/i,
    url: './assets/jackets/milthm-ling.jpg',
    composer: 'MYTK'
  }
];

function findCustomJacketOverride(songName) {
  const s = String(songName || '').trim();
  if (!s) return null;
  return CUSTOM_JACKET_OVERRIDES.find(o => o.match.test(s)) || null;
}

function getJacketCandidateUrls(songId, branch = 'illustrationLowRes') {
  if (!songId) return [];
  const file = encodeURIComponent(`${songId}.png`);
  return [
    `https://raw.githubusercontent.com/7aGiven/Phigros_Resource/${branch}/${file}`,
    `https://cdn.jsdelivr.net/gh/7aGiven/Phigros_Resource@${branch}/${file}`,
    `https://ghfast.top/https://raw.githubusercontent.com/7aGiven/Phigros_Resource/${branch}/${file}`
  ];
}

function loadCorsImage(url, timeoutMs = 6500) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    let done = false;
    const timer = setTimeout(() => {
      if (!done) { done = true; reject(new Error('timeout')); }
    }, timeoutMs);
    img.onload = () => {
      if (!done) { done = true; clearTimeout(timer); resolve(img); }
    };
    img.onerror = () => {
      if (!done) { done = true; clearTimeout(timer); reject(new Error('load failed')); }
    };
    img.src = url;
  });
}

async function fetchJacketWithFallback(songId, branch = 'illustrationLowRes') {
  const urls = getJacketCandidateUrls(songId, branch);
  for (const u of urls) {
    try {
      return await loadCorsImage(u);
    } catch (_) {
      continue;
    }
  }
  return null;
}

function roundRectPath(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function drawCoverImage(ctx, img, x, y, w, h) {
  const scale = Math.max(w / img.width, h / img.height);
  const dw = img.width * scale;
  const dh = img.height * scale;
  const dx = x + (w - dw) / 2;
  const dy = y + (h - dh) / 2;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.drawImage(img, dx, dy, dw, dh);
  ctx.restore();
}

function drawFittedText(ctx, text, x, y, maxW, fontSize, weight = 700, family = '"Noto Sans SC", "Microsoft YaHei", sans-serif') {
  let size = fontSize;
  ctx.font = `${weight} ${size}px ${family}`;
  while (size > 16 && ctx.measureText(text).width > maxW) {
    size -= 1.5;
    ctx.font = `${weight} ${size}px ${family}`;
  }
  let out = text;
  if (ctx.measureText(out).width > maxW) {
    while (out.length > 2 && ctx.measureText(out + '…').width > maxW) {
      out = out.slice(0, -1);
    }
    out += '…';
  }
  ctx.fillText(out, x, y);
}

/**
 * Generate a 1920x1200 high-resolution Round Song Pool Poster image for a given round & pool.
 * Returns { dataUrl, pngDataUrl, width, height, sizeKB, loadedJackets }
 */
export async function generateRoundPoolPoster(roundNo, pool, onProgress = null) {
  const rn = Number(roundNo);
  const rDef = ROUND_DEFS.find(r => r.no === rn) || ROUND_DEFS[0];
  const sp = getSelfPickConstraint(pool);
  const rawCharts = Array.isArray(pool?.fixedCharts) ? pool.fixedCharts.slice(0, 8) : [];

  // Enrich every song with official songId & composer from charts.json (plus custom Phira/Milthm jackets)
  const tracks = Array.from({ length: 8 }).map((_, i) => {
    const fc = rawCharts[i];
    if (!fc || !fc.song) return null;
    const hit = matchPhigrosChart(fc.song, fc.difficulty);
    const custom = findCustomJacketOverride(fc.song);
    return {
      idx: i + 1,
      songId: fc.songId || hit?.songId || null,
      customJacketUrl: fc.jacketUrl || custom?.url || null,
      song: fc.song,
      composer: fc.composer || hit?.composer || custom?.composer || 'Phigros Official',
      difficulty: String(fc.difficulty || hit?.difficulty || 'IN').toUpperCase(),
      constant: Number(fc.constant || hit?.constant || 0)
    };
  });

  if (onProgress) onProgress(`正在拉取 ${rDef.label} 官方曲绘（0/9）…`);

  // Fetch all 8 jackets + background blurred jacket in parallel
  const bgSongId = 'Message.くるぶっこちゃん';
  let loadedCount = 0;
  const [bgImg, ...jacketImgs] = await Promise.all([
    fetchJacketWithFallback(bgSongId, 'illustrationBlur').then(img => {
      loadedCount++;
      if (onProgress) onProgress(`正在拉取 ${rDef.label} 官方曲绘（${loadedCount}/9）…`);
      return img;
    }),
    ...tracks.map(tr => {
      const loader = tr?.customJacketUrl
        ? loadCorsImage(tr.customJacketUrl).catch(() => (tr?.songId ? fetchJacketWithFallback(tr.songId, 'illustrationLowRes') : null))
        : (tr?.songId ? fetchJacketWithFallback(tr.songId, 'illustrationLowRes') : Promise.resolve(null));
      return loader.then(img => {
        loadedCount++;
        if (onProgress) onProgress(`正在拉取 ${rDef.label} 官方曲绘（${loadedCount}/9）…`);
        return img;
      });
    })
  ]);

  if (onProgress) onProgress(`正在合成 ${rDef.label} 高清曲目海报（1920×1200）…`);

  const W = 1920;
  const H = 1200;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  // 1. Atmospheric Background
  const bgGrad = ctx.createLinearGradient(0, 0, W, H);
  bgGrad.addColorStop(0, '#2a1c33');
  bgGrad.addColorStop(0.5, '#1d1527');
  bgGrad.addColorStop(1, '#261a2e');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, W, H);

  if (bgImg) {
    ctx.save();
    ctx.globalAlpha = 0.38;
    drawCoverImage(ctx, bgImg, 0, 0, W, H);
    ctx.restore();
  }

  // Deep atmospheric vignette + subtle iridescent glow
  const vig = ctx.createRadialGradient(W * 0.5, H * 0.45, 160, W * 0.5, H * 0.5, W * 0.72);
  vig.addColorStop(0, 'rgba(26, 17, 36, 0.35)');
  vig.addColorStop(1, 'rgba(13, 9, 20, 0.82)');
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, W, H);

  const glow1 = ctx.createRadialGradient(W * 0.14, H * 0.1, 10, W * 0.14, H * 0.1, 480);
  glow1.addColorStop(0, 'rgba(244, 63, 94, 0.18)');
  glow1.addColorStop(1, 'rgba(244, 63, 94, 0)');
  ctx.fillStyle = glow1;
  ctx.fillRect(0, 0, W, H);

  const glow2 = ctx.createRadialGradient(W * 0.86, H * 0.88, 10, W * 0.86, H * 0.88, 520);
  glow2.addColorStop(0, 'rgba(245, 158, 11, 0.16)');
  glow2.addColorStop(1, 'rgba(245, 158, 11, 0)');
  ctx.fillStyle = glow2;
  ctx.fillRect(0, 0, W, H);

  // 2. Top Header Glass Bar
  const padX = 48;
  const headerY = 34;
  const headerH = 114;
  const headerW = W - padX * 2;

  ctx.save();
  roundRectPath(ctx, padX, headerY, headerW, headerH, 24);
  ctx.fillStyle = 'rgba(24, 18, 33, 0.78)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.15)';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();

  // Round pill badge
  const roundBadgeX = padX + 26;
  const roundBadgeY = headerY + 20;
  roundRectPath(ctx, roundBadgeX, roundBadgeY, 108, 28, 14);
  const rbGrad = ctx.createLinearGradient(roundBadgeX, roundBadgeY, roundBadgeX + 108, roundBadgeY);
  rbGrad.addColorStop(0, '#f43f5e');
  rbGrad.addColorStop(1, '#ec4899');
  ctx.fillStyle = rbGrad;
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.font = '700 13px "JetBrains Mono", monospace';
  ctx.textBaseline = 'middle';
  ctx.fillText(`ROUND 0${rn}`, roundBadgeX + 19, roundBadgeY + 14.5);

  ctx.fillStyle = 'rgba(241, 245, 249, 0.62)';
  ctx.font = '600 14px "JetBrains Mono", monospace';
  ctx.fillText('MIRAGE RHYTHM CUP · OFFICIAL CHART POOL', roundBadgeX + 124, roundBadgeY + 14.5);

  // Right 4 KPI boxes layout (computed before subtitle so text never overlaps KPI cards)
  const kpiGap = 14;
  const kpiW = 158;
  const kpiH = 74;
  const kpiStartX = padX + headerW - 22 - (kpiW * 4 + kpiGap * 3);
  const kpiY = headerY + 20;

  // Main title + mode subtitle
  ctx.fillStyle = '#ffffff';
  ctx.font = '700 40px "Noto Serif SC", "Noto Sans SC", "Microsoft YaHei", sans-serif';
  const mainTitle = `Re：幻律杯 · ${rDef.cnTitle}曲目一览`;
  ctx.fillText(mainTitle, roundBadgeX, headerY + 78);
  const titleW = ctx.measureText(mainTitle).width;

  const shortNote = String(rDef.note || '').split(/[，,（(]/)[0].trim();
  const subText = shortNote ? `${rDef.modeCn} · ${shortNote}` : rDef.modeCn;
  const subX = roundBadgeX + titleW + 20;
  ctx.fillStyle = 'rgba(226, 232, 240, 0.72)';
  drawFittedText(ctx, subText, subX, headerY + 82, Math.max(120, kpiStartX - subX - 24), 20, 500);

  // Right 4 KPI boxes
  const validConsts = tracks.filter(Boolean).map(t => t.constant).filter(c => c > 0);
  const constRange = validConsts.length
    ? `${Math.min(...validConsts).toFixed(1)} – ${Math.max(...validConsts).toFixed(1)}`
    : '待公布';

  const kpis = [
    { k: '本轮模式', v: rDef.modeCn, accent: false },
    { k: '本轮倍率', v: `× ${rDef.multiplier}`, accent: true },
    { k: '曲目构成', v: '8 定曲 + 1 自选', accent: false },
    { k: '定数区间', v: constRange, accent: false }
  ];
  let kpiX = kpiStartX;

  for (const kp of kpis) {
    roundRectPath(ctx, kpiX, kpiY, kpiW, kpiH, 16);
    ctx.fillStyle = kp.accent ? 'rgba(244, 63, 94, 0.22)' : 'rgba(255, 255, 255, 0.06)';
    ctx.fill();
    ctx.strokeStyle = kp.accent ? 'rgba(251, 113, 133, 0.55)' : 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(226, 232, 240, 0.68)';
    ctx.font = '500 13px "Noto Sans SC", "Microsoft YaHei", sans-serif';
    ctx.fillText(kp.k, kpiX + kpiW / 2, kpiY + 24);

    ctx.fillStyle = kp.accent ? '#fde047' : '#ffffff';
    ctx.font = kp.v.length > 8 ? '700 18px "Noto Sans SC", sans-serif' : '700 22px "JetBrains Mono", "Noto Sans SC", sans-serif';
    ctx.fillText(kp.v, kpiX + kpiW / 2, kpiY + 52);
    ctx.textAlign = 'left';

    kpiX += kpiW + kpiGap;
  }

  // 3. 3x3 Track Grid (Tracks 01–08 + Card 09 Self-Pick)
  const gridTop = headerY + headerH + 24;
  const gridGapX = 24;
  const gridGapY = 22;
  const cardW = Math.floor((W - padX * 2 - gridGapX * 2) / 3);
  const cardH = 300;
  const imgH = 192;

  for (let i = 0; i < 8; i++) {
    const col = i % 3;
    const row = Math.floor(i / 3);
    const x = padX + col * (cardW + gridGapX);
    const y = gridTop + row * (cardH + gridGapY);
    const tr = tracks[i];
    const jImg = jacketImgs[i];
    const diff = tr?.difficulty || 'IN';
    const dStyle = DIFF_STYLES[diff] || DIFF_STYLES.IN;

    // Card shell
    ctx.save();
    roundRectPath(ctx, x, y, cardW, cardH, 20);
    ctx.fillStyle = 'rgba(23, 17, 32, 0.90)';
    ctx.fill();
    ctx.clip();

    // Jacket artwork area (strictly clipped to top image region — never bleeds behind song title/composer!)
    const jacketBottom = imgH + 4;
    if (jImg) {
      drawCoverImage(ctx, jImg, x, y, cardW, jacketBottom);
    } else {
      const fbGrad = ctx.createLinearGradient(x, y, x + cardW, y + jacketBottom);
      fbGrad.addColorStop(0, '#332245');
      fbGrad.addColorStop(1, '#181123');
      ctx.fillStyle = fbGrad;
      ctx.fillRect(x, y, cardW, jacketBottom);
    }

    // Solid dark glass info backdrop below jacket so white song titles always have crisp contrast
    ctx.fillStyle = '#171120';
    ctx.fillRect(x, y + jacketBottom - 2, cardW, cardH - jacketBottom + 4);

    // Smooth dark bottom fade seamlessly blending jacket into the solid info panel
    const fadeH = 82;
    const fadeTop = y + jacketBottom - fadeH;
    const fade = ctx.createLinearGradient(x, fadeTop, x, y + jacketBottom);
    fade.addColorStop(0, 'rgba(23, 17, 32, 0)');
    fade.addColorStop(0.55, 'rgba(23, 17, 32, 0.72)');
    fade.addColorStop(1, 'rgba(23, 17, 32, 1)');
    ctx.fillStyle = fade;
    ctx.fillRect(x, fadeTop, cardW, fadeH + 2);

    // Subtle top shadow for pill readability
    const topFade = ctx.createLinearGradient(x, y, x, y + 62);
    topFade.addColorStop(0, 'rgba(10, 8, 18, 0.65)');
    topFade.addColorStop(1, 'rgba(10, 8, 18, 0)');
    ctx.fillStyle = topFade;
    ctx.fillRect(x, y, cardW, 62);

    // Top-left TRACK 0X pill
    roundRectPath(ctx, x + 16, y + 14, 108, 30, 15);
    ctx.fillStyle = 'rgba(12, 10, 20, 0.72)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = 'rgba(241, 245, 249, 0.92)';
    ctx.font = '700 13px "JetBrains Mono", monospace';
    ctx.fillText(`TRACK 0${i + 1}`, x + 31, y + 29.5);

    // Top-right difficulty + constant badge (e.g. "IN 16.0" / "AT 17.5")
    const topDiffLabel = tr ? `${diff} ${tr.constant.toFixed(1)}` : '待公布';
    ctx.font = '700 15px "JetBrains Mono", "Noto Sans SC", sans-serif';
    const topPillW = Math.max(94, ctx.measureText(topDiffLabel).width + 28);
    const topPillX = x + cardW - 16 - topPillW;
    roundRectPath(ctx, topPillX, y + 14, topPillW, 30, 15);
    const pillGrad = ctx.createLinearGradient(topPillX, y + 14, topPillX + topPillW, y + 44);
    pillGrad.addColorStop(0, dStyle.bgA);
    pillGrad.addColorStop(1, dStyle.bgB);
    ctx.fillStyle = pillGrad;
    ctx.fill();
    ctx.strokeStyle = dStyle.border;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = dStyle.text;
    ctx.textAlign = 'center';
    ctx.fillText(topDiffLabel, topPillX + topPillW / 2, y + 29.5);
    ctx.textAlign = 'left';

    // Bottom info section: Song Title + Composer + Clean Difficulty-Only Tag ("IN" / "AT")
    const titleY = y + imgH + 34;
    const compY = y + imgH + 74;
    ctx.fillStyle = '#ffffff';
    drawFittedText(ctx, tr ? tr.song : '固定曲目待公布', x + 22, titleY, cardW - 44, 28, 700, '"Noto Serif SC", "Noto Sans SC", "Microsoft YaHei", sans-serif');

    // Bottom-right clean difficulty-only pill ("IN" / "AT" / "HD" / "EZ" — NO "Lv.IN · 16.0" redundancy!)
    const brTagText = tr ? diff : 'FIXED';
    ctx.font = '700 14px "JetBrains Mono", sans-serif';
    const brPillW = Math.max(54, ctx.measureText(brTagText).width + 26);
    const brPillX = x + cardW - 20 - brPillW;
    const brPillY = compY - 14;
    roundRectPath(ctx, brPillX, brPillY, brPillW, 28, 8);
    ctx.fillStyle = dStyle.tagBg;
    ctx.fill();
    ctx.strokeStyle = dStyle.border;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = dStyle.tagText;
    ctx.textAlign = 'center';
    ctx.fillText(brTagText, brPillX + brPillW / 2, brPillY + 14.5);
    ctx.textAlign = 'left';

    // Composer text
    ctx.fillStyle = 'rgba(203, 213, 225, 0.72)';
    drawFittedText(ctx, tr ? tr.composer : '待管理员写入曲池', x + 22, compY, brPillX - x - 34, 17, 500);

    ctx.restore();

    // Crisp outer card border
    roundRectPath(ctx, x, y, cardW, cardH, 20);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }

  // 4. Card 09: Team Self-Pick Card (Dynamic min / max / range / none!)
  {
    const x = padX + 2 * (cardW + gridGapX);
    const y = gridTop + 2 * (cardH + gridGapY);

    ctx.save();
    roundRectPath(ctx, x, y, cardW, cardH, 20);
    const spBg = ctx.createLinearGradient(x, y, x + cardW, y + cardH);
    spBg.addColorStop(0, 'rgba(34, 21, 46, 0.94)');
    spBg.addColorStop(1, 'rgba(46, 26, 42, 0.92)');
    ctx.fillStyle = spBg;
    ctx.fill();
    ctx.clip();

    // Subtle radial golden glow behind center diamond
    const dg = ctx.createRadialGradient(x + cardW / 2, y + 110, 10, x + cardW / 2, y + 110, 130);
    dg.addColorStop(0, 'rgba(251, 191, 36, 0.24)');
    dg.addColorStop(1, 'rgba(251, 191, 36, 0)');
    ctx.fillStyle = dg;
    ctx.fillRect(x, y, cardW, cardH);

    // Top-left TRACK 09 · FREE PICK
    roundRectPath(ctx, x + 16, y + 14, 208, 30, 15);
    ctx.fillStyle = 'rgba(12, 10, 20, 0.65)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.35)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = 'rgba(254, 243, 199, 0.92)';
    ctx.font = '700 13px "JetBrains Mono", monospace';
    ctx.fillText('TRACK 09 · FREE PICK', x + 32, y + 29.5);

    // Top-right self-pick pill
    ctx.font = '700 14px "JetBrains Mono", "Noto Sans SC", sans-serif';
    const spPillW = Math.max(114, ctx.measureText(sp.pillLabel).width + 28);
    const spPillX = x + cardW - 16 - spPillW;
    roundRectPath(ctx, spPillX, y + 14, spPillW, 30, 15);
    const spGrad = ctx.createLinearGradient(spPillX, y + 14, spPillX + spPillW, y + 44);
    spGrad.addColorStop(0, '#f43f5e');
    spGrad.addColorStop(1, '#f59e0b');
    ctx.fillStyle = spGrad;
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.fillText(sp.pillLabel, spPillX + spPillW / 2, y + 29.5);
    ctx.textAlign = 'left';

    // Center glowing diamond emblem
    const cx = x + cardW / 2;
    const cy = y + 114;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(Math.PI / 4);
    roundRectPath(ctx, -46, -46, 92, 92, 14);
    ctx.fillStyle = 'rgba(30, 19, 40, 0.85)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.72)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();

    ctx.textAlign = 'center';
    ctx.fillStyle = '#fef3c7';
    ctx.font = sp.badgeLabel.length > 6
      ? '700 19px "JetBrains Mono", sans-serif'
      : (sp.badgeLabel.length >= 5 ? '700 22px "JetBrains Mono", sans-serif' : '700 26px "JetBrains Mono", sans-serif');
    ctx.fillText(sp.badgeLabel, cx, cy + 1);
    ctx.textAlign = 'left';

    // Bottom section of Card 09
    const titleY = y + imgH + 34;
    const compY = y + imgH + 74;
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 28px "Noto Serif SC", "Noto Sans SC", "Microsoft YaHei", sans-serif';
    ctx.fillText('队内自选曲目', x + 22, titleY);

    // Inline gold constraint pill next to title
    const t09W = ctx.measureText('队内自选曲目').width;
    ctx.font = '700 14px "JetBrains Mono", "Noto Sans SC", sans-serif';
    const cPillW = ctx.measureText(sp.fullLabel).width + 24;
    roundRectPath(ctx, x + 22 + t09W + 12, titleY - 14, cPillW, 28, 14);
    ctx.fillStyle = 'rgba(245, 158, 11, 0.22)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.55)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#fde68a';
    ctx.fillText(sp.fullLabel, x + 22 + t09W + 24, titleY + 0.5);

    ctx.fillStyle = 'rgba(226, 232, 240, 0.74)';
    ctx.font = '500 16px "Noto Sans SC", "Microsoft YaHei", sans-serif';
    ctx.fillText('组内讨论 · 不可与上述 8 曲及本人前轮自选重复', x + 22, compY);

    // Bottom-right "任意难度" pill
    roundRectPath(ctx, x + cardW - 108, compY - 14, 88, 28, 8);
    ctx.fillStyle = 'rgba(245, 158, 11, 0.22)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.45)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#fde68a';
    ctx.font = '700 13px "Noto Sans SC", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('任意难度', x + cardW - 64, compY + 0.5);
    ctx.textAlign = 'left';

    ctx.restore();

    roundRectPath(ctx, x, y, cardW, cardH, 20);
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.48)';
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }

  // 5. Bottom Footer Glass Bar
  const footY = gridTop + cardH * 3 + gridGapY * 2 + 18;
  const footH = 44;
  roundRectPath(ctx, padX, footY, headerW, footH, 14);
  ctx.fillStyle = 'rgba(22, 16, 30, 0.76)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.lineWidth = 1;
  ctx.stroke();

  const ruleText = `规则提示：每队 3 名选手各完成 3 曲（${rDef.mode === 'course' ? '课题模式三首连续录像，顺序自定' : '普通模式三首连续录像，顺序自定，结算至下曲启动≤90s，可暂停禁重开'}），全队 9 曲互不重复 · 本轮得分 = 9 曲单曲 RKS 之和 × ${rDef.multiplier}`;
  ctx.fillStyle = 'rgba(226, 232, 240, 0.80)';
  ctx.font = '500 15px "Noto Sans SC", "Microsoft YaHei", sans-serif';
  ctx.fillText(ruleText, padX + 20, footY + 22.5);

  ctx.textAlign = 'right';
  ctx.fillStyle = 'rgba(254, 240, 138, 0.86)';
  ctx.font = '600 15px "JetBrains Mono", "Noto Sans SC", sans-serif';
  ctx.fillText(`UTC+8 · ${rDef.timeRangeText}`, padX + headerW - 20, footY + 22.5);
  ctx.textAlign = 'left';

  // High-resolution JPEG (~450-700KB, crisp 1920x1200) for fast web/Supabase announcement loading, plus PNG option for local download
  const dataUrl = canvas.toDataURL('image/jpeg', 0.91);
  const sizeKB = Math.round(((dataUrl.length - 23) * 0.75) / 1024);
  const loadedJackets = jacketImgs.filter(Boolean).length;

  return {
    dataUrl,
    canvas,
    width: W,
    height: H,
    sizeKB,
    loadedJackets
  };
}
