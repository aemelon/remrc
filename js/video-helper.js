/**
 * Handcam Video Link Parser & In-Page Viewer Modal
 * Supports:
 * - Bilibili BV号 (e.g. BV1xx411c7mD), full bilibili.com URLs, mobile URLs, b23.tv short links
 * - Cloud Drives: 123云盘, 夸克网盘, 百度网盘, 阿里云盘 (auto-extracts 提取码/密码 from pasted share text!)
 * - Direct .mp4 / .webm / .mov video links
 */

import { extractVideo9GridInBrowser } from './video-9grid.js?v=20261206h';

const PROVIDER_META = {
  bilibili: { label: 'B站视频', cls: 'vp-bili', canEmbed: true },
  '123pan': { label: '123云盘', cls: 'vp-cloud', canEmbed: false },
  quark: { label: '夸克网盘', cls: 'vp-cloud', canEmbed: false },
  baidu: { label: '百度网盘', cls: 'vp-cloud', canEmbed: false },
  alipan: { label: '阿里云盘', cls: 'vp-cloud', canEmbed: false },
  direct: { label: '直链视频', cls: 'vp-direct', canEmbed: true },
  other: { label: '外部链接', cls: 'vp-cloud', canEmbed: false }
};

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

  let code = String(explicitCode || '').trim();
  if (!code) {
    const codeMatch = raw.match(/(?:提取码|访问码|密码|码)\s*[:：]?\s*([a-zA-Z0-9]{4,8})/);
    if (codeMatch) code = codeMatch[1];
  }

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
      raw
    };
  }

  // Extract first http(s) URL
  const urlMatch = raw.match(/https?:\/\/[^\s"'<>]+/i);
  const url = urlMatch ? urlMatch[0] : (raw.startsWith('www.') ? `https://${raw}` : '');
  if (!url) return null;

  const lower = url.toLowerCase();
  let provider = 'other';
  if (lower.includes('b23.tv') || lower.includes('bilibili.com')) provider = 'bilibili';
  else if (lower.includes('123pan.com') || lower.includes('123684.com') || lower.includes('123865.com') || lower.includes('123912.com')) provider = '123pan';
  else if (lower.includes('quark.cn')) provider = 'quark';
  else if (lower.includes('pan.baidu.com')) provider = 'baidu';
  else if (lower.includes('alipan.com') || lower.includes('aliyundrive.com')) provider = 'alipan';
  else if (/\.(mp4|mov|webm)(\?|$)/i.test(lower)) provider = 'direct';

  const meta = PROVIDER_META[provider] || PROVIDER_META.other;
  return {
    provider,
    providerLabel: meta.label,
    bvid: null,
    url,
    embedUrl: provider === 'direct' ? url : null,
    code: code || null,
    canEmbed: provider === 'direct',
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
export function openHandcamModal(submission, { playerName = '', teamName = '', siblingItems = null, isAdmin = false, onAdminSetStatus = null, onAdminGradeWithSheet = null } = {}) {
  const existing = document.getElementById('handcamModalBackdrop');
  if (existing) existing.remove();

  const parsed = submission.handcamUrl
    ? {
        provider: submission.handcamProvider || 'other',
        providerLabel: (PROVIDER_META[submission.handcamProvider] || PROVIDER_META.other).label,
        bvid: submission.handcamBvid || null,
        url: submission.handcamUrl,
        embedUrl: submission.handcamBvid
          ? `https://player.bilibili.com/player.html?bvid=${encodeURIComponent(submission.handcamBvid)}&page=1&high_quality=1&danmaku=0`
          : (submission.handcamProvider === 'direct' ? submission.handcamUrl : null),
        code: submission.handcamCode || null
      }
    : parseHandcamLink(submission.handcamRaw, submission.handcamCode);

  let videoBlockHtml = `<div class="empty-state">该记录未附带手元视频链接。</div>`;
  if (parsed) {
    if (parsed.bvid && parsed.embedUrl) {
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
      : (report?.recording_type === 'handcam' ? '实拍手元' : 'Phigros 游玩录像');
    const checks = report ? [
      [`有效 ${recLabel}`, report.is_valid_gameplay ?? report.is_real_handcam],
      ['全程画面/环境一致', report.env_consistent],
      ['结尾结算与提交分数吻合', report.result_matches_submission],
      ['无明显剪辑拼接', report.suspected_edit === false]
    ] : [];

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
        ${report?.detailed_findings ? `<div class="air-detail">${esc(report.detailed_findings)}</div>` : ''}
        ${submission.contactSheetUrl ? `
          <div class="sheet-preview">
            <div class="sub" style="margin-bottom:6px">AI 抽帧 3×3 九宫格审阅图（点击查看大图）：</div>
            <a href="${esc(submission.contactSheetUrl)}" target="_blank" rel="noopener noreferrer">
              <img src="${esc(submission.contactSheetUrl)}" alt="手元/屏元九宫格审阅图">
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
        ${submission.screenshotUrl ? `
          <div class="sheet-preview" style="margin-top:14px">
            <div class="sub" style="margin-bottom:6px">选手上传的原成绩截图：</div>
            <a href="${esc(submission.screenshotUrl)}" target="_blank" rel="noopener noreferrer">
              <img src="${esc(submission.screenshotUrl)}" alt="成绩截图">
            </a>
          </div>` : ''}
      </div>
      ${isAdmin && onAdminSetStatus ? `
        <div class="modal-foot">
          <span class="sub">管理员快捷裁决（同步作用于本录像 ${batchIds.length} 曲）：</span>
          <button class="btn-primary small" data-set-status="verified">✓ 全部核验通过</button>
          <button class="btn-secondary small" data-set-status="pending">重置为待 AI 核验</button>
          ${onAdminGradeWithSheet ? `
            <label class="btn-secondary small file-btn" id="lblAdminLocalGrade">
              ⚡ 选本地视频 3 秒自动 AI 批阅
              <input type="file" id="adminLocalVideoInput" accept="video/*" hidden>
            </label>` : ''}
          <button class="btn-danger small" data-set-status="rejected">✕ 全部驳回</button>
        </div>` : ''}
    </div>
  `;

  document.body.appendChild(backdrop);

  const close = () => backdrop.remove();
  backdrop.querySelector('#btnCloseHandcamModal')?.addEventListener('click', close);
  backdrop.addEventListener('click', e => { if (e.target === backdrop) close(); });

  backdrop.querySelector('#btnCopyExtractCode')?.addEventListener('click', () => {
    if (parsed?.code) navigator.clipboard?.writeText(parsed.code);
  });
  backdrop.querySelector('#btnCopyVideoUrl')?.addEventListener('click', () => {
    if (parsed?.url) navigator.clipboard?.writeText(parsed.url);
  });

  backdrop.querySelectorAll('[data-set-status]').forEach(btn => {
    btn.addEventListener('click', async () => {
      await onAdminSetStatus(batchIds.length ? batchIds : [submission.id], btn.dataset.setStatus);
      close();
    });
  });

  backdrop.querySelector('#adminLocalVideoInput')?.addEventListener('change', async e => {
    const vFile = e.target.files?.[0];
    if (!vFile || !onAdminGradeWithSheet) return;
    const lbl = backdrop.querySelector('#lblAdminLocalGrade');
    try {
      if (lbl) lbl.textContent = '正在本地抽 9 帧…';
      const res = await extractVideo9GridInBrowser(vFile, msg => { if (lbl) lbl.textContent = msg; });
      if (lbl) lbl.textContent = '正在调用 AI 核验…';
      await onAdminGradeWithSheet(submission.id, res.base64, res.durationSeconds);
      close();
    } catch (err) {
      alert(err.message || '本地视频批阅失败');
      if (lbl) lbl.textContent = '⚡ 选本地视频 3 秒自动 AI 批阅';
    }
  });
}
