/**
 * Handcam Video Link Parser & In-Page Viewer Modal
 * Supports:
 * - Bilibili BV号 (e.g. BV1xx411c7mD), full bilibili.com URLs, mobile URLs, b23.tv short links
 * - Cloud Drives: 123云盘, 夸克网盘, 百度网盘, 阿里云盘 (auto-extracts 提取码/密码 from pasted share text!)
 * - Direct .mp4 / .webm / .mov video links
 */

import { extractVideo9GridInBrowser } from './video-9grid.js?v=20270101a';

function fmtTsMinSec(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const m = String(Math.floor(s / 60)).padStart(2, '0');
  const r = String(s % 60).padStart(2, '0');
  return `${m}:${r}`;
}

const PROVIDER_META = {
  local_9grid: { label: '本地视频直抽核验', cls: 'vp-direct', canEmbed: false, cloudAuto: true },
  admin_manual: { label: '管理员手动录入', cls: 'vp-direct', canEmbed: false, cloudAuto: true },
  bilibili: { label: 'B站视频', cls: 'vp-bili', canEmbed: true, cloudAuto: true },
  '123pan': { label: '123云盘', cls: 'vp-cloud', canEmbed: false, cloudAuto: false },
  quark: { label: '夸克网盘', cls: 'vp-cloud', canEmbed: false, cloudAuto: false },
  xunlei: { label: '迅雷云盘', cls: 'vp-cloud', canEmbed: false, cloudAuto: false },
  baidu: { label: '百度网盘', cls: 'vp-cloud', canEmbed: false, cloudAuto: false },
  alipan: { label: '阿里云盘', cls: 'vp-cloud', canEmbed: false, cloudAuto: false },
  uc: { label: 'UC网盘', cls: 'vp-cloud', canEmbed: false, cloudAuto: false },
  cloud189: { label: '天翼云盘', cls: 'vp-cloud', canEmbed: false, cloudAuto: false },
  lanzou: { label: '蓝奏云', cls: 'vp-cloud', canEmbed: false, cloudAuto: false },
  weiyun: { label: '腾讯微云', cls: 'vp-cloud', canEmbed: false, cloudAuto: false },
  pikpak: { label: 'PikPak', cls: 'vp-cloud', canEmbed: false, cloudAuto: false },
  gdrive: { label: 'Google Drive', cls: 'vp-cloud', canEmbed: false, cloudAuto: true },
  onedrive: { label: 'OneDrive', cls: 'vp-cloud', canEmbed: false, cloudAuto: false },
  youtube: { label: 'YouTube', cls: 'vp-cloud', canEmbed: false, cloudAuto: true },
  direct: { label: '直链视频', cls: 'vp-direct', canEmbed: true, cloudAuto: true },
  other: { label: '网盘 / 外部链接', cls: 'vp-cloud', canEmbed: false, cloudAuto: false }
};

export function isCloudDriveProvider(provider) {
  const meta = PROVIDER_META[provider];
  return meta ? !meta.cloudAuto : true;
}

export function extractShareCode(text) {
  const raw = String(text || '').trim();
  if (!raw) return '';
  // 1. URL query parameter (?pwd=5jdq, &code=abcd, ?passcode=1234)
  const qm = raw.match(/[?&](?:pwd|code|passcode|password|extract_code)=([a-zA-Z0-9]{4,10})/i);
  if (qm) return qm[1];
  // 2. Chinese share text ("提取码: 5jdq", "访问码：abcd", "密码 1234")
  const cm = raw.match(/(?:提取码|访问码|密码|口令|提取|码)\s*[:：=]?\s*([a-zA-Z0-9]{4,10})/);
  if (cm) return cm[1];
  return '';
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Parse raw user input (BV number, Bilibili link, or full cloud drive share text with 提取码).
 */
export function parseHandcamLink(rawInput, explicitCode = '') {
  const raw = String(rawInput || '').trim();
  if (!raw) return null;

  if (/^local-9grid:\/\//i.test(raw)) {
    return {
      provider: 'local_9grid',
      providerLabel: PROVIDER_META.local_9grid.label,
      bvid: null,
      url: raw,
      embedUrl: null,
      code: null,
      canEmbed: false,
      needsLocalSheet: false,
      raw
    };
  }
  if (/^admin-manual:\/\//i.test(raw)) {
    return {
      provider: 'admin_manual',
      providerLabel: PROVIDER_META.admin_manual.label,
      bvid: null,
      url: raw,
      embedUrl: null,
      code: null,
      canEmbed: false,
      needsLocalSheet: false,
      raw
    };
  }

  const code = String(explicitCode || '').trim() || extractShareCode(raw);

  // Match BV number anywhere in string
  const bvMatch = raw.match(/\b(BV[0-9A-Za-z]{10})\b/);
  if (bvMatch) {
    const bvid = bvMatch[1];
    return {
      provider: 'bilibili',
      providerLabel: PROVIDER_META.bilibili.label,
      bvid,
      url: `https://www.bilibili.com/video/${bvid}`,
      embedUrl: `https://player.bilibili.com/player.html?bvid=${encodeURIComponent(bvid)}&page=1&high_quality=1&danmaku=0`,
      code: null,
      canEmbed: true,
      needsLocalSheet: false,
      raw
    };
  }

  // Extract first http(s) URL (also support bare pan.* / b23.tv / www.* links without protocol)
  const urlMatch = raw.match(/https?:\/\/[^\s"'<>]+/i);
  let url = urlMatch ? urlMatch[0] : '';
  if (!url) {
    const bareMatch = raw.match(/\b((?:www\.|pan\.|share\.|drive\.|b23\.tv\/|1drv\.ms\/)[a-zA-Z0-9._~:/?#[\]@!$&'()*+,;=%-]+)/i);
    if (bareMatch) url = `https://${bareMatch[1]}`;
  }
  if (!url) return null;
  // Strip trailing Chinese punctuation accidentally copied with share text
  url = url.replace(/[，。；！？、）】》]+$/, '');

  const lower = url.toLowerCase();
  let provider = 'other';
  if (lower.includes('b23.tv') || lower.includes('bilibili.com')) provider = 'bilibili';
  else if (lower.includes('123pan.com') || lower.includes('123pan.cn') || lower.includes('123684.com') || lower.includes('123684.cn') || lower.includes('123865.com') || lower.includes('123865.cn') || lower.includes('123912.com') || lower.includes('123912.cn')) provider = '123pan';
  else if (lower.includes('quark.cn')) provider = 'quark';
  else if (lower.includes('xunlei.com')) provider = 'xunlei';
  else if (lower.includes('pan.baidu.com') || lower.includes('yun.baidu.com')) provider = 'baidu';
  else if (lower.includes('alipan.com') || lower.includes('aliyundrive.com')) provider = 'alipan';
  else if (lower.includes('drive.uc.cn') || lower.includes('fast.uc.cn')) provider = 'uc';
  else if (lower.includes('cloud.189.cn')) provider = 'cloud189';
  else if (/lanzou[a-z0-9]*\.com|lanzn\.com|ilanzou\.com/.test(lower)) provider = 'lanzou';
  else if (lower.includes('weiyun.com')) provider = 'weiyun';
  else if (lower.includes('mypikpak.com') || lower.includes('pikpak')) provider = 'pikpak';
  else if (lower.includes('drive.google.com')) provider = 'gdrive';
  else if (lower.includes('1drv.ms') || lower.includes('onedrive.live.com')) provider = 'onedrive';
  else if (lower.includes('youtube.com') || lower.includes('youtu.be')) provider = 'youtube';
  else if (/\.(mp4|mov|webm|mkv|m4v)(\?|$)/i.test(lower)) provider = 'direct';

  const meta = PROVIDER_META[provider] || PROVIDER_META.other;
  return {
    provider,
    providerLabel: meta.label,
    bvid: null,
    url,
    embedUrl: provider === 'direct' ? url : null,
    code: code || null,
    canEmbed: provider === 'direct',
    needsLocalSheet: !meta.cloudAuto,
    raw
  };
}

export function getHandcamStatusBadge(status, riskScore = null) {
  const rs = Number.isFinite(Number(riskScore)) ? ` · 风险${riskScore}` : '';
  switch (status) {
    case 'verified':
      return `<span class="hc-badge hc-verified">✓ 人工核验通过</span>`;
    case 'ai_pass':
      return `<span class="hc-badge hc-pass">✓ AI 核验通过${rs}</span>`;
    case 'ai_review':
      return `<span class="hc-badge hc-review">⚠ AI 建议复核${rs}</span>`;
    case 'ai_flag':
      return `<span class="hc-badge hc-flag">✕ AI 标红预警${rs}</span>`;
    case 'rejected':
      return `<span class="hc-badge hc-flag">✕ 已驳回</span>`;
    default:
      return `<span class="hc-badge hc-pending">⏳ 待 AI 核验录像</span>`;
  }
}

/**
 * Open an interactive modal showing:
 * 1. Embedded Bilibili / Direct MP4 player OR Cloud Drive card with 1-click copy 提取码
 * 2. Uploaded Phigros score screenshot (if any)
 * 3. AI 9-Grid Contact Sheet & full JSON audit breakdown (if graded)
 * 4. Admin 1-click Approve / Reject controls (if current user is admin)
 */
export function openHandcamModal(submission, { playerName = '', teamName = '', siblingItems = null, isAdmin = false, isOwner = false, onAdminSetStatus = null, onGradeWithSheet = null } = {}) {
  const existing = document.getElementById('handcamModalBackdrop');
  if (existing) existing.remove();

  const fallbackParsed = parseHandcamLink(submission.handcamUrl || submission.handcamRaw, submission.handcamCode);
  const parsed = submission.handcamUrl
    ? {
        provider: submission.handcamProvider || fallbackParsed?.provider || 'other',
        providerLabel: (PROVIDER_META[submission.handcamProvider || fallbackParsed?.provider] || PROVIDER_META.other).label,
        bvid: submission.handcamBvid || fallbackParsed?.bvid || null,
        url: submission.handcamUrl,
        embedUrl: (submission.handcamBvid || fallbackParsed?.bvid)
          ? `https://player.bilibili.com/player.html?bvid=${encodeURIComponent(submission.handcamBvid || fallbackParsed?.bvid)}&page=1&high_quality=1&danmaku=0`
          : ((submission.handcamProvider || fallbackParsed?.provider) === 'direct' ? submission.handcamUrl : null),
        code: submission.handcamCode || fallbackParsed?.code || extractShareCode(submission.handcamUrl) || extractShareCode(submission.handcamRaw) || null
      }
    : fallbackParsed;

  let videoBlockHtml = `<div class="empty-state">该记录未附带录像信息。</div>`;
  if (parsed) {
    if (parsed.provider === 'local_9grid' || /^local-9grid:\/\//i.test(parsed.url || '')) {
      videoBlockHtml = `
        <div class="cloud-drive-card">
          <div class="cdc-top">
            <span class="pill-cyan">🎬 本地视频直抽多节点核验图</span>
            <span class="sub">原视频未上传云端、未保存在浏览器，仅保留下方多节点高清审阅图（启动页 / 游玩 / 暂停 / 结算）供 AI 与人工核验</span>
          </div>
        </div>`;
    } else if (parsed.provider === 'admin_manual' || /^admin-manual:\/\//i.test(parsed.url || '')) {
      videoBlockHtml = `
        <div class="cloud-drive-card">
          <div class="cdc-top">
            <span class="pill-cyan">✍️ 管理员后台手动录入</span>
            <span class="sub">${esc(submission.handcamRaw || '由主办方管理员在赛事管理台直接录入并确认')}</span>
          </div>
        </div>`;
    } else if (parsed.bvid && parsed.embedUrl) {
      videoBlockHtml = `
        <div class="video-player-wrap">
          <iframe
            src="${esc(parsed.embedUrl)}"
            scrolling="no"
            frameborder="0"
            allowfullscreen="true"
            sandbox="allow-top-navigation allow-same-origin allow-forms allow-scripts allow-popups"
            referrerpolicy="no-referrer">
          </iframe>
        </div>
        <div class="video-meta-row">
          <span class="tag tag-web">B站 · ${esc(parsed.bvid)}</span>
          <a class="btn-secondary small" href="${esc(parsed.url)}" target="_blank" rel="noopener noreferrer">在 B 站原页打开 ↗</a>
          <span class="sub">提示：B 站投稿需设为「公开」，「仅自己可见」他人及 AI 均无法访问</span>
        </div>`;
    } else if (parsed.provider === 'direct' && parsed.embedUrl) {
      videoBlockHtml = `
        <div class="video-player-wrap">
          <video controls preload="metadata" src="${esc(parsed.embedUrl)}"></video>
        </div>
        <div class="video-meta-row">
          <span class="tag tag-web">直链视频</span>
          <a class="btn-secondary small" href="${esc(parsed.url)}" target="_blank" rel="noopener noreferrer">新窗口打开原视频 ↗</a>
        </div>`;
    } else {
      videoBlockHtml = `
        <div class="cloud-drive-card">
          <div class="cdc-top">
            <span class="pill-cyan">${esc(parsed.providerLabel)}</span>
            ${parsed.code ? `<span class="cdc-code">提取码：<strong class="mono">${esc(parsed.code)}</strong> <button class="btn-ghost small" id="btnCopyExtractCode">复制提取码</button></span>` : ''}
          </div>
          <div class="cdc-url mono">${esc(parsed.url)}</div>
          <div class="btn-row">
            <a class="btn-primary small" href="${esc(parsed.url)}" target="_blank" rel="noopener noreferrer">前往 ${esc(parsed.providerLabel)} 查看原手元 ↗</a>
            <button class="btn-ghost small" id="btnCopyVideoUrl">复制链接</button>
          </div>
          <p class="sub" style="margin-top:10px">云盘链接因跨域限制无法嵌入网页播放；点击上方按钮即可直达云盘观看，或由本地 AI 批阅脚本生成下方「九宫格抽帧图」直接在站内审阅。</p>
        </div>`;
    }
  }

  const report = submission.aiReport || null;
  let aiReportHtml = `
    <div class="ai-report-box empty">
      <strong>AI 录像批阅状态：</strong>${getHandcamStatusBadge(submission.handcamStatus, submission.aiRiskScore)}
      <p class="sub">尚未收到 AI 批阅引擎的九宫格评分报告。</p>
    </div>`;

  if (report || submission.contactSheetUrl) {
    const recLabel = report?.recording_type === 'screen_recording'
      ? '屏元录屏'
      : (report?.recording_type === 'admin_manual'
        ? '管理员手录'
        : (report?.recording_type === 'handcam' ? '实拍手元' : 'Phigros 游玩录像'));
    const tl = report?.timeline_report || null;
    const isR34 = Number(submission.round || 0) >= 3;
    const gapsOkVal = typeof report?.inter_song_gaps_ok === 'boolean'
      ? report.inter_song_gaps_ok
      : (tl && Array.isArray(tl.gaps) && tl.gaps.length ? Boolean(tl.allGapsWithin90s) : null);
    const noRestartVal = typeof report?.suspected_restart === 'boolean'
      ? !report.suspected_restart
      : null;
    const effectivePauseCount = Number.isFinite(Number(report?.verified_pause_count))
      ? Number(report.verified_pause_count)
      : Number(tl?.pauseCount || 0);
    const checks = report ? [
      [`有效 ${recLabel}`, report.is_valid_gameplay ?? report.is_real_handcam ?? null],
      ['全程画面/环境一致', report.env_consistent ?? null],
      ['结算与提交分数吻合', report.result_matches_submission ?? null],
      ['无明显剪辑拼接', typeof report.suspected_edit === 'boolean' ? !report.suspected_edit : null],
      ...(isR34 || gapsOkVal !== null ? [['曲间间隔 ≤ 90秒', gapsOkVal]] : []),
      ...(isR34 || noRestartVal !== null ? [['无曲中重开', noRestartVal]] : [])
    ] : [];

    const timelineHtml = (tl && Array.isArray(tl.songs) && tl.songs.length) ? `
      <div class="timeline-audit-card" style="margin-top:10px">
        <div class="sub" style="margin-bottom:6px;font-weight:600">
          ⏱ 多节点时间轴核算（共 ${Number(tl.frameCount || 12)} 帧${tl.isHdr ? ` · ${esc(tl.hdrLabel || 'HDR')}` : ''}）
        </div>
        <div class="tl-row">
          ${tl.songs.map(s => `
            <span class="tl-node-pill">
              <strong>曲${s.index}</strong>
              <span class="tl-k-load">启动 ${fmtTsMinSec(s.loadingStartSec)}</span>
              →
              <span class="tl-k-settle">结算 ${fmtTsMinSec(s.settlementStartSec)}</span>
              ${(s.pauses?.length || 0) > 0 ? `<span class="tl-k-pause">⏸×${s.pauses.length}</span>` : ''}
            </span>`).join('')}
        </div>
        ${((tl.gaps && tl.gaps.length) || effectivePauseCount > 0 || report?.suspected_restart === true) ? `
          <div class="tl-row" style="margin-top:6px">
            ${(tl.gaps || []).map(g => `
              <span class="tl-gap-pill ${g.ok ? 'tl-gap-ok' : 'tl-gap-bad'}">
                曲${g.fromSong}→曲${g.toSong} 间隔 <strong>${Number(g.gapSec).toFixed(1)}s</strong> ${g.ok ? '✓ ≤90s' : '✕ 超90s'}
              </span>`).join('')}
            ${effectivePauseCount > 0 ? `<span class="tl-gap-pill tl-gap-warn">⏸ 曲中暂停 ${effectivePauseCount} 处（规则允许）</span>` : ''}
            ${report?.suspected_restart === true ? `<span class="tl-gap-pill tl-gap-bad">✕ AI 确认三按钮暂停后曲中重开</span>` : ''}
          </div>` : ''}
      </div>` : '';

    aiReportHtml = `
      <div class="ai-report-box">
        <div class="air-head">
          <div>
            <strong>AI 录像批阅报告</strong>
            ${getHandcamStatusBadge(submission.handcamStatus, submission.aiRiskScore)}
          </div>
          ${submission.aiRiskScore !== null && submission.aiRiskScore !== undefined
            ? `<span class="mono">风险分：<strong>${submission.aiRiskScore}</strong> / 100</span>` : ''}
        </div>
        ${report?.reason ? `<div class="air-summary">${esc(report.reason)}</div>` : ''}
        ${checks.length ? `
          <div class="air-checks">
            ${checks.map(([label, val]) => {
              const icon = val === true ? '✓' : (val === false ? '✕' : '—');
              const cls = val === true ? 'ck-ok' : (val === false ? 'ck-bad' : 'ck-na');
              return `<div class="air-check ${cls}"><span>${icon}</span> ${esc(label)}</div>`;
            }).join('')}
          </div>` : ''}
        ${timelineHtml}
        ${report?.detailed_findings ? `<div class="air-detail">${esc(report.detailed_findings)}</div>` : ''}
        ${submission.contactSheetUrl ? `
          <div class="sheet-preview">
            <div class="sub" style="margin-bottom:6px">AI 多节点高清审阅图（启动页 / 曲中 / 暂停 / 结算，点击查看大图）：</div>
            <a href="${esc(submission.contactSheetUrl)}" target="_blank" rel="noopener noreferrer">
              <img src="${esc(submission.contactSheetUrl)}" alt="手元/屏元多节点审阅图">
            </a>
          </div>` : ''}
      </div>`;
  }

  const batchItems = Array.isArray(siblingItems) && siblingItems.length ? siblingItems : [submission];
  const batchIds = batchItems.map(x => x.id).filter(Boolean);
  const songsLine = batchItems.map(x =>
    `${esc(x.song)} (${esc(x.difficulty)} ${Number(x.constant).toFixed(1)} · ACC ${(Number(x.acc || 0) * 100).toFixed(2)}% · rks ${Number(x.singleRks || 0).toFixed(4)})`
  ).join(' / ');

  const backdrop = document.createElement('div');
  backdrop.id = 'handcamModalBackdrop';
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal-dialog modal-lg" role="dialog" aria-modal="true">
      <div class="modal-head">
        <div>
          <h3>手元/屏元录像与 AI 核验详情（共 ${batchItems.length} 曲）</h3>
          <div class="sub">
            R${submission.round} · ${esc(playerName || submission.playerId)}（${esc(teamName || submission.teamId)}）<br>
            ${songsLine}
          </div>
        </div>
        <button class="btn-icon" id="btnCloseHandcamModal" title="关闭">✕</button>
      </div>
      <div class="modal-body">
        ${videoBlockHtml}
        ${aiReportHtml}
        ${(() => {
          const seenUrls = new Set();
          const shotEntries = [];
          for (const item of batchItems) {
            const u = item?.screenshotUrl;
            if (!u || seenUrls.has(u)) continue;
            seenUrls.add(u);
            shotEntries.push({
              url: u,
              label: `${item.song || '曲目'} (${item.difficulty || ''} ${(Number(item.acc || 0) * 100).toFixed(2)}%)`
            });
          }
          if (!shotEntries.length && submission.screenshotUrl) {
            shotEntries.push({ url: submission.screenshotUrl, label: submission.song || '成绩截图' });
          }
          if (!shotEntries.length) return '';
          if (shotEntries.length === 1) {
            return `
              <div class="sheet-preview" style="margin-top:14px">
                <div class="sub" style="margin-bottom:6px">选手上传的原成绩截图：</div>
                <a href="${esc(shotEntries[0].url)}" target="_blank" rel="noopener noreferrer">
                  <img src="${esc(shotEntries[0].url)}" alt="成绩截图">
                </a>
              </div>`;
          }
          return `
            <div class="sheet-preview" style="margin-top:14px">
              <div class="sub" style="margin-bottom:6px">选手上传的 ${shotEntries.length} 张单曲成绩截图（点击查看大图）：</div>
              <div class="shot-gallery-grid">
                ${shotEntries.map((s, idx) => `
                  <a class="shot-gallery-card" href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">
                    <img src="${esc(s.url)}" alt="第 ${idx + 1} 首成绩截图">
                    <div class="shot-gallery-cap">#${idx + 1} · ${esc(s.label)}</div>
                  </a>`).join('')}
              </div>
            </div>`;
        })()}
      </div>
      ${(isAdmin || isOwner) ? `
        <div class="modal-foot">
          ${isAdmin && onAdminSetStatus ? `
            <span class="sub">管理员裁决（同步本录像 ${batchIds.length} 曲）：</span>
            <button class="btn-primary small" data-set-status="verified">✓ 全部核验通过</button>
            <button class="btn-secondary small" data-set-status="pending">重置为待 AI 核验</button>
            <button class="btn-danger small" data-set-status="rejected">✕ 全部驳回</button>` : ''}
          ${onGradeWithSheet ? `
            <label class="btn-primary small file-btn" id="lblAdminLocalGrade">
              ⚡ 选本地视频 3 秒自动 AI 核验（免传原视频）
              <input type="file" id="adminLocalVideoInput" accept="video/*,video/mp4,video/quicktime,.mov,.mp4,.m4v" hidden>
            </label>` : ''}
        </div>` : ''}
    </div>
  `;

  document.body.appendChild(backdrop);

  const close = () => backdrop.remove();
  backdrop.querySelector('#btnCloseHandcamModal')?.addEventListener('click', close);
  backdrop.addEventListener('click', e => { if (e.target === backdrop) close(); });

  backdrop.querySelector('#btnCopyExtractCode')?.addEventListener('click', e => {
    if (parsed?.code) {
      navigator.clipboard?.writeText(parsed.code);
      e.currentTarget.textContent = '✓ 已复制';
    }
  });
  backdrop.querySelector('#btnCopyVideoUrl')?.addEventListener('click', e => {
    if (parsed?.url) {
      navigator.clipboard?.writeText(parsed.url);
      e.currentTarget.textContent = '✓ 已复制';
    }
  });

  backdrop.querySelectorAll('[data-set-status]').forEach(btn => {
    btn.addEventListener('click', async () => {
      await onAdminSetStatus(batchIds.length ? batchIds : [submission.id], btn.dataset.setStatus);
      close();
    });
  });

  backdrop.querySelector('#adminLocalVideoInput')?.addEventListener('change', async e => {
    const vFile = e.target.files?.[0];
    if (!vFile || !onGradeWithSheet) return;
    const lbl = backdrop.querySelector('#lblAdminLocalGrade');
    try {
      if (lbl) lbl.textContent = '正在本地抽取多节点审阅图（≥12 帧）…';
      const res = await extractVideo9GridInBrowser(vFile, msg => { if (lbl) lbl.textContent = msg; }, { round: Number(submission.round || 3) });
      if (lbl) lbl.textContent = '正在调用 AI 核验…';
      await onGradeWithSheet(submission.id, res.base64, res.durationSeconds, res.timelineReport || null);
      close();
    } catch (err) {
      alert(err.message || '本地视频批阅失败');
      if (lbl) lbl.textContent = '⚡ 选本地视频自动 AI 核验（≥12 帧，免传原视频）';
    }
  });
}
