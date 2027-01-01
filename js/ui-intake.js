/**
 * Player Self-Upload Portal: Score Screenshot Recognition + Handcam/Screen Recording Link
 * - Auto-selects active UTC+8 round & enforces DDL lock
 * - No anti-cheat token friction
 * - Clean "手元/屏元（推荐录制手元）" UX + 3-second local browser 9-grid instant AI audit
 */

import {
  ROUND_DEFS, computeEntryMetrics, crossVerifyScore, validateSubmissionAgainstRules,
  getScheduleStatus, getRoundWindowState, formatCountdown
} from './rules.js?v=20270101a';
import { getChartsDb, matchPhigrosChart } from './charts-db.js?v=20261219c';
import { attachSongCombobox, matchSongInput } from './song-picker.js?v=20270101a';
import { recognizePhigrosScreenshot, loadVisionConfig, fileToDataUrl, downscaleImageDataUrl } from './recognizer.js?v=20270101a';
import { parseHandcamLink, openHandcamModal } from './video-helper.js?v=20270101a';
import { extractVideo9GridInBrowser } from './video-9grid.js?v=20270101a';
import { getActiveBackendKind, recognizeViaBackend } from './backend.js?v=20270101a';

function isLikelyImageFile(f) {
  if (!f) return false;
  if (f.type && f.type.startsWith('image/')) return true;
  return /\.(png|jpe?g|webp|gif|bmp|heic|heif|avif)$/i.test(String(f.name || ''));
}

function fmtTsShort(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const m = String(Math.floor(s / 60)).padStart(2, '0');
  const r = String(s % 60).padStart(2, '0');
  return `${m}:${r}`;
}

function renderTimelineAuditCard(tl) {
  if (!tl || !Array.isArray(tl.songs) || !tl.songs.length) return '';
  const songsHtml = tl.songs.map(s => `
    <span class="tl-node-pill">
      <strong>曲${s.index}</strong>
      <span class="tl-k-load">启动 ${fmtTsShort(s.loadingStartSec)}</span>
      →
      <span class="tl-k-settle">结算 ${fmtTsShort(s.settlementStartSec)}</span>
      ${(s.pauses?.length || 0) > 0 ? `<span class="tl-k-pause">⏸×${s.pauses.length}</span>` : ''}
    </span>
  `).join('');
  const gapsHtml = (tl.gaps || []).map(g => `
    <span class="tl-gap-pill ${g.ok ? 'tl-gap-ok' : 'tl-gap-bad'}">
      曲${g.fromSong}→曲${g.toSong} 间隔 <strong>${Number(g.gapSec).toFixed(1)}s</strong> ${g.ok ? '✓ ≤90s' : '✕ 超90s'}
    </span>
  `).join('');
  return `
    <div class="timeline-audit-card">
      <div class="tl-row">${songsHtml}</div>
      ${(gapsHtml || tl.pauseCount > 0) ? `
        <div class="tl-row" style="margin-top:6px">
          ${gapsHtml}
          ${tl.pauseCount > 0 ? `<span class="tl-gap-pill tl-gap-warn">⏸ 检出 ${tl.pauseCount} 处暂停（允许，已配暂停与恢复后对照帧交 AI 核验无重开）</span>` : ''}
        </div>` : ''}
    </div>
  `;
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderIntake(container, tournament, intakeState, session, callbacks) {
  const user = session?.user || null;

  if (!user) {
    container.innerHTML = `
      <section class="card auth-gate-card">
        <div class="dz-icon">⬡</div>
        <h3>请先登录你的个人账号</h3>
        <p class="sub">参赛选手使用主办方分配的专属账号（如 <code>A1</code> ~ <code>J3</code>）上传成绩图与手元/屏元录像；非选手可注册观测员账号观赛并阅读完整剧情。</p>
        <div class="btn-row wrap" style="justify-content:center;margin-top:16px">
          <button class="btn-primary" id="btnOpenLoginFromIntake">立即登录账号</button>
          <button class="btn-secondary" id="btnOpenRegFromIntake">注册非选手账号</button>
        </div>
      </section>
    `;
    container.querySelector('#btnOpenLoginFromIntake')?.addEventListener('click', () => callbacks.onOpenLogin('login'));
    container.querySelector('#btnOpenRegFromIntake')?.addEventListener('click', () => callbacks.onOpenLogin('register'));
    return;
  }

  if (user.role === 'viewer') {
    container.innerHTML = `
      <section class="card auth-gate-card">
        <div class="dz-icon">◈</div>
        <h3>非选手账号（观测员）无法提交比赛成绩</h3>
        <p class="sub">
          当前登录：<strong>${esc(user.accountCode)} · ${esc(user.name)}</strong>。<br>
          非选手账号享有除提交成绩以外的全部功能：可浏览实时积分榜、各轮曲池与赛事公告，并可<strong>解锁与云端同步完整的「幻律档案」剧情</strong>。
        </p>
        <div class="btn-row wrap" style="justify-content:center;margin-top:18px">
          <button class="btn-primary" id="btnViewerGoStory">📖 前往阅读完整幻律档案</button>
          <button class="btn-secondary" id="btnViewerGoBoard">🏆 返回实时赛况榜</button>
          <button class="btn-ghost" id="btnViewerAccount">🛡 账号与密保设置</button>
        </div>
      </section>
    `;
    container.querySelector('#btnViewerGoStory')?.addEventListener('click', () => callbacks.onGoStory?.());
    container.querySelector('#btnViewerGoBoard')?.addEventListener('click', () => callbacks.onGoScoreboard?.());
    container.querySelector('#btnViewerAccount')?.addEventListener('click', () => callbacks.onOpenAccountMenu?.());
    return;
  }

  const backendKind = getActiveBackendKind();
  const visionCfg = loadVisionConfig();
  const engineStatus = backendKind === 'cloudflare'
    ? 'Cloudflare 安全后端 AI 识图'
    : (backendKind === 'supabase'
      ? 'Supabase 云端安全 AI 识图'
      : (visionCfg.apiKey ? `浏览器 Vision API（${esc(visionCfg.model)}）` : '本地浏览器 OCR'));

  const sched = getScheduleStatus();
  const isAdmin = user.role === 'admin';
  const teams = tournament.teams || [];
  const selectedRound = Number(intakeState.round || sched.activeRound || 1);
  const selectedRoundDef = ROUND_DEFS.find(r => r.no === selectedRound) || ROUND_DEFS[0];
  const roundWindow = getRoundWindowState(selectedRound);
  const isLockedForUser = !isAdmin && roundWindow !== 'active';

  const selectedTeamId = isAdmin ? (intakeState.teamId || teams[0]?.id || '') : user.teamId;
  const selectedTeam = teams.find(t => t.id === selectedTeamId) || teams[0];
  const players = selectedTeam?.players || [];
  const selectedPlayerId = isAdmin ? (intakeState.playerId || players[0]?.id || '') : user.id;

  const parsedHandcam = parseHandcamLink(intakeState.handcamRaw, intakeState.handcamCode);
  const rec = intakeState.recognition;

  container.innerHTML = `
    <div class="intake-grid">
      <section class="card intake-left">
        <div class="card-head">
          <div>
            <h3>上传 Phigros 成绩图 & 手元/屏元录像</h3>
            <p class="sub">当前登录：<strong>${esc(user.accountCode)} · ${esc(user.name)}</strong>${isAdmin ? '（管理员可代录）' : '（推荐录制手元，录像审核通过后计入正式成绩）'}</p>
          </div>
          <span class="pill-cyan">${engineStatus}</span>
        </div>

        <div class="ddl-bar ${sched.phase === 'active' && sched.remainingMs < 86400000 ? 'urgent' : ''}" style="margin-bottom:14px">
          <span class="ddl-badge">${roundWindow === 'active' ? `${selectedRoundDef.label} 开放提交` : (roundWindow === 'ended' ? `${selectedRoundDef.label} 已截稿` : `${selectedRoundDef.label} 未开赛`)}</span>
          <span class="ddl-label">${esc(sched.label)}：</span>
          <strong class="mono ddl-clock" data-ddl-clock>${sched.phase === 'ended' ? '已截止' : formatCountdown(sched.remainingMs)}</strong>
          <span class="ddl-range mono">UTC+8 · ${esc(selectedRoundDef.timeRangeText)}</span>
        </div>

        ${isLockedForUser ? `
          <div class="error-box">
            ${roundWindow === 'ended' ? `该轮次（${selectedRoundDef.label}）已于 ${selectedRoundDef.timeRangeText.split('~')[1].trim()} (UTC+8) 截稿锁定。` : `该轮次（${selectedRoundDef.label}）尚未到开赛时间。`}
            请切换到当前进行中的轮次（<strong>R${sched.activeRound}</strong>）提交！
          </div>` : ''}

        <div class="form-row-3">
          <label class="field">
            <span>提交轮次（按 UTC+8 自动切换）</span>
            <select id="intakeRound">
              ${ROUND_DEFS.filter(r => !r.sealed).map(r => {
                const ws = getRoundWindowState(r.no);
                const tag = ws === 'active' ? '进行中' : (ws === 'ended' ? '已截稿' : '未开始');
                return `
                  <option value="${r.no}" ${r.no === selectedRound ? 'selected' : ''}>
                    ${r.label} · ${r.modeCn}（×${r.multiplier} · ${tag}）
                  </option>`;
              }).join('')}
            </select>
          </label>
          <label class="field">
            <span>所属小组</span>
            ${isAdmin
              ? `<select id="intakeTeam">${teams.map(t => `<option value="${esc(t.id)}" ${t.id === selectedTeamId ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select>`
              : `<input type="text" readonly value="${esc(selectedTeam?.name || user.teamId)}">`}
          </label>
          <label class="field">
            <span>选手账号</span>
            ${isAdmin
              ? `<select id="intakePlayer">${players.map(p => `<option value="${esc(p.id)}" ${p.id === selectedPlayerId ? 'selected' : ''}>${esc(p.accountCode)} · ${esc(p.name)}</option>`).join('')}</select>`
              : `<input type="text" readonly value="${esc(user.accountCode)} · ${esc(user.name)}">`}
          </label>
        </div>

        <!-- Step 1: Direct Local Video Dynamic Multi-Node Sheet (>=12 frames, Zero Video Upload!) + Optional Link -->
        ${(() => {
          const hasSheet = Boolean(intakeState.contactSheetDataUrl);
          const needsSheet = Boolean(parsedHandcam && parsedHandcam.needsLocalSheet);
          const frameCnt = Number(intakeState.frameCount || intakeState.timelineReport?.frameCount || 12);
          const tlReport = intakeState.timelineReport || null;
          return `
            <div class="handcam-input-box">
              <div class="hib-head">
                <strong>① 手元/屏元录像核验（推荐录制手元 · 直接选本地视频最快）</strong>
                ${parsedHandcam ? `<button class="btn-watch-xs" id="btnPreviewHandcam">▶ 预览链接</button>` : ''}
              </div>

              ${selectedRound >= 3 ? `
                <div class="r34-rule-banner">
                  📌 <strong>R${selectedRound} 连续录制新规：</strong>三首曲目必须在同一段录像内<strong>连续打完（顺序自定）</strong>，当前曲目<strong>刚弹出结算画面 → 下一首进入曲目启动页面</strong>间隔不得超过 <strong>90 秒</strong>；<strong>允许曲中暂停</strong>，<strong>禁止曲中重开</strong>。系统将自动动态抽取 <strong>≥12 帧</strong>（启动页 / 曲中 / 暂停 / 结算）并自动核算时间差。
                </div>` : ''}

              <!-- Primary: Direct local video -> dynamic >=12-frame extraction in memory, NEVER uploads or stores the video! -->
              <div id="handcamSheetBox" class="hib-sheet-box ${hasSheet ? 'sheet-done' : 'sheet-required'}">
                <div class="hib-sheet-title">
                  ${hasSheet
                    ? `<span class="ok-tick">✓ 已动态提取 ${frameCnt} 帧多节点核验图（${intakeState.videoDurationSeconds}s · ${intakeState.sheetSizeKB}KB · 原视频已释放，未保存在浏览器/未上传），提交即自动 AI 核验！</span>`
                    : `<strong>🎬 直接选择本地手元/屏元视频（动态抽取 ≥12 帧：启动页 · 曲中 · 暂停 · 结算）</strong>`}
                </div>
                ${hasSheet && intakeState.gameplayWindowText
                  ? `<div class="sub" style="margin:4px 0 6px;color:${(tlReport && (!tlReport.allGapsWithin90s || tlReport.suspectedRestart)) || intakeState.settlementDetected === false ? 'var(--amber, #f59e0b)' : 'var(--accent-strong, #0ea5e9)'}">🎯 ${esc(intakeState.gameplayWindowText)}</div>`
                  : ''}
                ${hasSheet && tlReport ? renderTimelineAuditCard(tlReport) : ''}
                ${hasSheet && intakeState.settlementDetected === false
                  ? `<div class="sub" style="margin:4px 0 6px;color:var(--amber, #f59e0b)">⚠ 部分曲目结算帧置信度偏低，请确认下方右侧「结算帧放大预览」是否清晰拍到分数；如视频截断建议重选完整录像。</div>`
                  : ''}
                ${!hasSheet
                  ? `<div class="sub" style="margin-bottom:6px">无需上传网盘或 B 站！浏览器本地零算力扫描全片时间轴：<strong>必含曲目启动页面（曲师/谱师/画师/等级/曲绘/tips）、曲中随机帧、暂停帧（如有将自动加截）与结算画面</strong>，并自动计算 R3/R4 曲间间隔（≤90s），原视频不保存也不上传！</div>`
                  : ''}
                <div class="hib-sheet-row" style="margin-top:4px">
                  <label class="${hasSheet ? 'btn-secondary' : 'btn-primary'} small file-btn">
                    ${hasSheet ? '🔄 重新选择本地视频' : '🎬 选择本地手元/屏元视频（推荐）'}
                    <input type="file" id="handcamVideoFileInput" accept="video/*,video/mp4,video/quicktime,.mov,.mp4,.m4v" hidden>
                  </label>
                  ${hasSheet ? `<button type="button" class="btn-ghost small" id="btnClearLocalSheet">清除核验图</button>` : ''}
                  ${intakeState.sheetProgress ? `<span class="sub">${esc(intakeState.sheetProgress)}</span>` : ''}
                </div>
                ${hasSheet ? `
                  <div class="sheet-preview-pair" style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-start;margin-top:8px">
                    <div class="sheet-preview" style="margin-top:0;flex:1 1 240px">
                      <div class="sub" style="margin-bottom:4px">多节点高清审阅图（共 ${frameCnt} 帧：启动页 + 游玩 + 暂停 + 结算）</div>
                      <img src="${intakeState.contactSheetDataUrl}" alt="本地抽取的多节点高清审阅图" style="max-height:190px;width:auto">
                    </div>
                    ${intakeState.settlementPreviewDataUrl ? `
                      <div class="sheet-preview" style="margin-top:0;flex:1 1 210px">
                        <div class="sub" style="margin-bottom:4px;color:${intakeState.settlementDetected === false ? 'var(--amber, #f59e0b)' : 'var(--emerald, #10b981)'}">
                          ${intakeState.settlementDetected === false ? '⚠ 候选结算帧放大预览' : '✓ 已自动锁定结算帧放大预览'}
                        </div>
                        <img src="${intakeState.settlementPreviewDataUrl}" alt="锁定结算帧预览" style="max-height:190px;width:auto;border:1.5px solid ${intakeState.settlementDetected === false ? 'rgba(245,158,11,0.65)' : 'rgba(16,185,129,0.65)'};border-radius:8px">
                      </div>` : ''}
                  </div>` : ''}
              </div>

              <!-- Optional Archive / Bilibili Link -->
              <div class="hib-optional-link">
                <div class="sub" style="margin:10px 0 5px">
                  🔗 <strong>备选：粘贴 B 站 / 任意网盘链接（选填）</strong>${needsSheet && !hasSheet ? ' · <span style="color:var(--rose)">已填网盘链接，请顺手点上方选本地视频以便提交后自动核验</span>' : ' · 如仅填 B 站公开链接可免选本地视频'}
                </div>
                <div class="hib-row">
                  <input type="text" id="handcamRawInput" value="${esc(intakeState.handcamRaw || '')}"
                    placeholder="选填：B站(BV/b23.tv) 或 123 / 夸克 / 迅雷 / 百度 / 阿里云盘 / 任意网盘链接">
                  <input type="text" id="handcamCodeInput" class="inp-code" value="${esc(intakeState.handcamCode || parsedHandcam?.code || '')}"
                    placeholder="提取码(选填)">
                </div>
                ${parsedHandcam ? `
                  <div class="hib-status">
                    <span class="ok-tick">✓ 已附加：${esc(parsedHandcam.providerLabel)}${parsedHandcam.bvid ? ` (${esc(parsedHandcam.bvid)})` : ''}${parsedHandcam.code ? ` · 提取码 ${esc(parsedHandcam.code)}` : ''}</span>
                  </div>` : ''}
              </div>
            </div>`;
        })()}

        <!-- Step 2: Score Screenshot Dropzone (R1/R2: 1 Course Summary Image; R3/R4: up to 3 Normal Mode Images!) -->
        ${selectedRound >= 3 ? (() => {
          const slots = Array.isArray(intakeState.slotImages) && intakeState.slotImages.length === 3
            ? intakeState.slotImages
            : [null, null, null];
          const filledCount = slots.filter(Boolean).length;
          return `
            <div class="multi-shot-box ${intakeState.busy ? 'busy' : ''}" id="multiShotBox">
              <div class="msb-head">
                <div>
                  <strong>② 上传 3 张单曲成绩结算图（R${selectedRound} 普通模式 · ${filledCount}/3）</strong>
                  <div class="sub">支持一次多选 1–3 张、直接拖入，或连续按 <kbd>Ctrl + V</kbd> 自动按顺序填入第 1 / 2 / 3 曲</div>
                </div>
                <div class="msb-actions">
                  <label class="btn-secondary small file-btn">
                    📸 一次选 1–3 张图
                    <input type="file" id="multiFileInput" accept="image/*" multiple hidden>
                  </label>
                  ${filledCount > 0 ? `<button type="button" class="btn-ghost small" id="btnClearAllSlots">清空</button>` : ''}
                </div>
              </div>
              <div class="multi-shot-grid">
                ${[0, 1, 2].map(si => {
                  const slot = slots[si];
                  return `
                    <div class="shot-slot ${slot ? 'has-img' : ''} ${slot?.busy ? 'is-busy' : ''} ${slot?.error ? 'has-err' : ''}" data-slot-idx="${si}" tabindex="0">
                      <input type="file" class="slot-file-input" data-slot-input="${si}" accept="image/*" hidden>
                      <div class="shot-slot-bar">
                        <span class="shot-slot-num">曲 #${si + 1}</span>
                        ${slot ? `<button type="button" class="shot-slot-clear" data-clear-slot="${si}" title="移除此图">×</button>` : `<span class="shot-slot-hint">待上传</span>`}
                      </div>
                      ${slot?.previewUrl
                        ? `<div class="shot-slot-thumb">
                             <img src="${slot.previewUrl}" alt="第 ${si + 1} 首成绩图">
                             ${slot.busy ? `<div class="shot-slot-overlay">⏳ 识别中…</div>` : ''}
                           </div>
                           <div class="shot-slot-caption ${slot.error ? 'err' : ''}" title="${esc(slot.error || slot.songSummary || '已上传，点击可替换')}">
                             ${esc(slot.busy ? '正在 AI 识别…' : (slot.error ? `⚠ ${slot.error}` : (slot.songSummary || '✓ 已上传（点击更换）')))}
                           </div>`
                        : `<div class="shot-slot-empty">
                             <div class="shot-slot-plus">+</div>
                             <div class="shot-slot-label">上传第 ${si + 1} 首截图</div>
                             <div class="shot-slot-sub">点击 / 拖入</div>
                           </div>`}
                    </div>`;
                }).join('')}
              </div>
            </div>`;
        })() : `
          <div class="dropzone ${intakeState.busy ? 'busy' : ''}" id="dropzone" tabindex="0">
            <input type="file" id="fileInput" accept="image/*" hidden>
            ${intakeState.previewUrl
              ? `<img class="preview-img" src="${intakeState.previewUrl}" alt="待识别成绩图">`
              : `<div class="dz-placeholder">
                  <div class="dz-icon">⬡</div>
                  <div class="dz-title">② 点击上传 Phigros 成绩图、拖入文件，或按 <kbd>Ctrl + V</kbd> 粘贴</div>
                  <div class="dz-sub">自动识别课题模式（三曲总结算 / 单曲）或普通模式结算图，匹配官方 332 首定数库（已同步 v4.2.0）</div>
                 </div>`}
          </div>
        `}

        ${intakeState.progressText ? `<div class="progress-bar-msg">${esc(intakeState.progressText)}</div>` : ''}
        ${intakeState.errorText ? `<div class="error-box">${esc(intakeState.errorText)}</div>` : ''}
      </section>

      <section class="card intake-right">
        <div class="card-head">
          <div>
            <h3>③ 核对识别结果并提交上榜</h3>
            <p class="sub">提交后即刻上榜并自动触发 <strong>24h 云端 AI 核验</strong>（选本地九宫格 5 秒秒出结果，B 站公开链接约 30–60 秒自动出结果）</p>
          </div>
          <button class="btn-ghost small" id="btnManualBlank">+ 手动填分（仍需录像）</button>
        </div>

        ${rec ? renderRecognitionEditor(rec, tournament, selectedRound, selectedTeamId, selectedPlayerId, parsedHandcam, isLockedForUser, Boolean(intakeState.contactSheetBase64), Boolean(intakeState.submitting)) : `
          <div class="empty-state">
            在左侧直接 <strong>选择本地手元/屏元视频</strong>（自动提取九宫格，原视频不上传/不保存）并上传 <strong>Phigros 成绩图</strong> 后，识别结果与赛制校验会立即显示在这里。
          </div>
        `}
      </section>
    </div>
  `;

  container.querySelector('#intakeRound').addEventListener('change', e => {
    const nextRound = Number(e.target.value);
    callbacks.onUpdateIntake({ round: nextRound, _userPickedRound: true });
  });
  container.querySelector('#intakeTeam')?.addEventListener('change', e => {
    const t = teams.find(x => x.id === e.target.value);
    callbacks.onUpdateIntake({ teamId: e.target.value, playerId: t?.players?.[0]?.id || '' });
  });
  container.querySelector('#intakePlayer')?.addEventListener('change', e => {
    callbacks.onUpdateIntake({ playerId: e.target.value });
  });

  const rawInp = container.querySelector('#handcamRawInput');
  const codeInp = container.querySelector('#handcamCodeInput');
  const syncHandcamLink = () => {
    const p = parseHandcamLink(rawInp.value, codeInp.value);
    callbacks.onUpdateIntake({ handcamRaw: rawInp.value, handcamCode: codeInp.value || p?.code || '' });
  };
  rawInp.addEventListener('change', syncHandcamLink);
  rawInp.addEventListener('paste', () => setTimeout(syncHandcamLink, 30));
  codeInp.addEventListener('change', () => {
    callbacks.onUpdateIntake({ handcamCode: codeInp.value });
  });

  container.querySelector('#handcamVideoFileInput')?.addEventListener('change', async e => {
    const vFile = e.target.files?.[0];
    e.target.value = '';
    if (!vFile) return;
    try {
      callbacks.onUpdateIntake({ sheetProgress: '正在内存中读取本地视频（不保存/不上传）…', codecFallbackAllowed: false });
      const res = await extractVideo9GridInBrowser(vFile, msg => {
        callbacks.onUpdateIntake({ sheetProgress: msg });
      }, { round: selectedRound });
      callbacks.onUpdateIntake({
        contactSheetDataUrl: res.dataUrl,
        contactSheetBase64: res.base64,
        settlementPreviewDataUrl: res.settlementPreviewDataUrl || '',
        settlementDetected: res.gameplayWindow ? Boolean(res.gameplayWindow.settlementDetected) : null,
        videoDurationSeconds: res.durationSeconds,
        sheetSizeKB: res.sizeKB,
        frameCount: res.frameCount || 12,
        timelineReport: res.timelineReport || null,
        gameplayWindowText: res.gameplayWindow?.summaryText || '',
        sheetProgress: '',
        codecFallbackAllowed: false
      });
      const winMsg = res.gameplayWindow?.summaryText ? `（${res.gameplayWindow.summaryText}）` : '';
      callbacks.onToast(`已动态提取 ${res.frameCount || 12} 帧高清核验图（${res.sizeKB}KB）${winMsg}，原视频已立即释放未保存！`, 'success');
    } catch (err) {
      callbacks.onUpdateIntake({ sheetProgress: '', codecFallbackAllowed: true });
      callbacks.onToast(`${err.message || '本地抽帧失败'}（可改填 B 站链接或换用 MP4 视频）`, 'error');
    }
  });

  container.querySelector('#btnClearLocalSheet')?.addEventListener('click', () => {
    callbacks.onUpdateIntake({
      contactSheetDataUrl: '',
      contactSheetBase64: '',
      settlementPreviewDataUrl: '',
      settlementDetected: null,
      videoDurationSeconds: null,
      sheetSizeKB: 0,
      frameCount: 0,
      timelineReport: null,
      gameplayWindowText: '',
      sheetProgress: ''
    });
  });

  container.querySelector('#btnPreviewHandcam')?.addEventListener('click', () => {
    if (!parsedHandcam) return;
    openHandcamModal({
      round: selectedRound,
      song: rec?.items?.[0]?.song || '预览录像',
      difficulty: rec?.items?.[0]?.difficulty || 'IN',
      constant: rec?.items?.[0]?.constant || 16.1,
      acc: rec?.items?.[0]?.acc || 0,
      singleRks: rec?.items?.[0]?.singleRks || 0,
      handcamRaw: intakeState.handcamRaw,
      handcamProvider: parsedHandcam.provider,
      handcamBvid: parsedHandcam.bvid,
      handcamUrl: parsedHandcam.url,
      handcamCode: parsedHandcam.code,
      handcamStatus: 'pending'
    }, { playerName: user.name, teamName: selectedTeam?.name || '' });
  });

  const dz = container.querySelector('#dropzone');
  const fileInput = container.querySelector('#fileInput');
  if (dz && fileInput) {
    dz.addEventListener('click', () => fileInput.click());
    dz.addEventListener('dragover', e => { e.preventDefault(); dz.classList.add('dragover'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
    dz.addEventListener('drop', e => {
      e.preventDefault();
      dz.classList.remove('dragover');
      const file = e.dataTransfer?.files?.[0];
      if (isLikelyImageFile(file)) handleImageFile(file, tournament, intakeState, callbacks);
    });
    fileInput.addEventListener('change', e => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (file) handleImageFile(file, tournament, intakeState, callbacks);
    });
  }

  const multiBox = container.querySelector('#multiShotBox');
  if (multiBox) {
    const multiInput = multiBox.querySelector('#multiFileInput');
    multiInput?.addEventListener('change', e => {
      const files = [...(e.target.files || [])].filter(isLikelyImageFile);
      e.target.value = '';
      if (files.length) handleSlotImageFiles(files, null, tournament, intakeState, callbacks);
    });
    multiBox.querySelector('#btnClearAllSlots')?.addEventListener('click', () => {
      const nextRec = intakeState.recognition
        ? { ...intakeState.recognition, items: (intakeState.recognition.items || []).filter(it => it.slotIndex === undefined || it.slotIndex === null) }
        : null;
      callbacks.onUpdateIntake({
        slotImages: [null, null, null],
        previewUrl: '',
        imageDataUrl: '',
        recognition: nextRec && nextRec.items.length ? nextRec : null,
        errorText: '',
        progressText: ''
      });
    });
    multiBox.addEventListener('dragover', e => { e.preventDefault(); multiBox.classList.add('dragover'); });
    multiBox.addEventListener('dragleave', e => {
      if (!multiBox.contains(e.relatedTarget)) multiBox.classList.remove('dragover');
    });
    multiBox.addEventListener('drop', e => {
      e.preventDefault();
      multiBox.classList.remove('dragover');
      const files = [...(e.dataTransfer?.files || [])].filter(isLikelyImageFile);
      if (!files.length) return;
      const targetSlotEl = e.target.closest('.shot-slot');
      const targetIdx = targetSlotEl && files.length === 1 ? Number(targetSlotEl.dataset.slotIdx) : null;
      handleSlotImageFiles(files, targetIdx, tournament, intakeState, callbacks);
    });
    multiBox.querySelectorAll('.shot-slot').forEach(slotEl => {
      const si = Number(slotEl.dataset.slotIdx);
      const sInp = slotEl.querySelector('.slot-file-input');
      slotEl.addEventListener('click', e => {
        if (e.target.closest('[data-clear-slot]')) return;
        sInp?.click();
      });
      sInp?.addEventListener('change', e => {
        const files = [...(e.target.files || [])].filter(isLikelyImageFile);
        e.target.value = '';
        if (files.length) handleSlotImageFiles(files, si, tournament, intakeState, callbacks);
      });
      slotEl.querySelector('[data-clear-slot]')?.addEventListener('click', e => {
        e.stopPropagation();
        const curSlots = Array.isArray(intakeState.slotImages) && intakeState.slotImages.length === 3
          ? [...intakeState.slotImages]
          : [null, null, null];
        curSlots[si] = null;
        let nextRec = intakeState.recognition ? { ...intakeState.recognition, items: [...(intakeState.recognition.items || [])] } : null;
        if (nextRec) {
          nextRec.items = nextRec.items.filter(it => it.slotIndex !== si);
          nextRec.items.forEach((it, idx) => { it.order = idx + 1; });
          if (!nextRec.items.length) nextRec = null;
        }
        const firstFilled = curSlots.find(Boolean);
        callbacks.onUpdateIntake({
          slotImages: curSlots,
          previewUrl: firstFilled?.previewUrl || '',
          imageDataUrl: firstFilled?.imageDataUrl || '',
          recognition: nextRec
        });
      });
    });
  }

  container.querySelector('#btnManualBlank').addEventListener('click', () => {
    const rDef = ROUND_DEFS.find(r => r.no === selectedRound);
    const mode = rDef?.mode || 'course';
    const count = (mode === 'course' || selectedRound >= 3) ? 3 : 1;
    const curSlots = Array.isArray(intakeState.slotImages) && intakeState.slotImages.length === 3
      ? intakeState.slotImages
      : [null, null, null];
    const items = Array.from({ length: count }).map((_, i) => ({
      order: i + 1,
      slotIndex: selectedRound >= 3 ? i : undefined,
      imageDataUrl: selectedRound >= 3 ? (curSlots[i]?.imageDataUrl || null) : null,
      song: '',
      difficulty: 'IN',
      constant: 16.1,
      score: mode === 'course' ? 985000 : null,
      acc: 0.985,
      singleRks: computeEntryMetrics({ mode, score: mode === 'course' ? 985000 : null, acc: 0.985, constant: 16.1 }).singleRks,
      judgments: {},
      mathVerified: false,
      verifyWarnings: []
    }));
    callbacks.onUpdateIntake({
      recognition: {
        engine: '手动填报（将由 AI 核验比对录像结尾结算分）',
        isPhigrosResult: true,
        mode,
        courseTotalScore: mode === 'course' ? 2955000 : null,
        courseBadge: mode === 'course' ? '金48' : null,
        items,
        notes: ''
      },
      errorText: ''
    });
  });

  if (rec) {
    bindEditorEvents(container, rec, tournament, selectedRound, selectedTeamId, selectedPlayerId, intakeState, isLockedForUser, isAdmin, callbacks);
  }
}

export async function handleImageFile(file, tournament, intakeState, callbacks) {
  if (Number(intakeState.round || 1) >= 3) {
    return handleSlotImageFiles([file], null, tournament, intakeState, callbacks);
  }
  const rawDataUrl = await fileToDataUrl(file);
  const compactDataUrl = await downscaleImageDataUrl(rawDataUrl, 1280);
  callbacks.onUpdateIntake({
    previewUrl: compactDataUrl,
    imageDataUrl: compactDataUrl,
    busy: true,
    progressText: '正在准备图片并识别…',
    errorText: ''
  });

  try {
    const backendKind = getActiveBackendKind();
    const rec = await recognizePhigrosScreenshot(
      compactDataUrl,
      msg => callbacks.onUpdateIntake({ progressText: msg }),
      backendKind !== 'local' ? recognizeViaBackend : null
    );
    if (Array.isArray(rec?.items) && rec.items.length > 3) {
      rec.items = rec.items.slice(0, 3);
    }
    callbacks.onUpdateIntake({ recognition: rec, busy: false, progressText: '' });
  } catch (err) {
    callbacks.onUpdateIntake({ busy: false, progressText: '', errorText: err.message || '图片识别失败' });
  }
}

export async function handleSlotImageFiles(filesInput, targetSlotIndex, tournament, intakeState, callbacks) {
  const files = [...(filesInput || [])].filter(isLikelyImageFile).slice(0, 3);
  if (!files.length) return;

  const ensureSlots = () => (Array.isArray(intakeState.slotImages) && intakeState.slotImages.length === 3
    ? [...intakeState.slotImages]
    : [null, null, null]);

  const initialSlots = ensureSlots();
  // Assign each incoming file to a slot index (0..2)
  const assignments = [];
  if (targetSlotIndex !== null && targetSlotIndex !== undefined && files.length === 1) {
    assignments.push({ slotIdx: Math.max(0, Math.min(2, Number(targetSlotIndex))), file: files[0] });
  } else {
    const taken = new Set();
    const emptyOrder = [0, 1, 2].filter(i => !initialSlots[i]);
    for (let k = 0; k < files.length; k++) {
      let si = emptyOrder.shift();
      if (si === undefined) {
        // Fallback: start from targetSlotIndex or first not-yet-assigned slot
        const start = Number.isInteger(targetSlotIndex) ? targetSlotIndex : (files.length === 1 ? 2 : 0);
        si = [start, 0, 1, 2].find(cand => !taken.has(cand));
      }
      if (si === undefined || si < 0 || si > 2) break;
      taken.add(si);
      assignments.push({ slotIdx: si, file: files[k] });
    }
  }
  if (!assignments.length) return;

  // Read & downscale all selected images first so thumbnails appear immediately
  const prepared = [];
  const slotsAfterPrep = ensureSlots();
  for (const a of assignments) {
    const rawDataUrl = await fileToDataUrl(a.file);
    const compactDataUrl = await downscaleImageDataUrl(rawDataUrl, 1120);
    slotsAfterPrep[a.slotIdx] = {
      previewUrl: compactDataUrl,
      imageDataUrl: compactDataUrl,
      busy: true,
      error: '',
      songSummary: ''
    };
    prepared.push({ slotIdx: a.slotIdx, dataUrl: compactDataUrl });
  }

  const firstFilled = slotsAfterPrep.find(Boolean);
  callbacks.onUpdateIntake({
    slotImages: slotsAfterPrep,
    previewUrl: firstFilled?.previewUrl || '',
    imageDataUrl: firstFilled?.imageDataUrl || '',
    busy: true,
    progressText: `正在识别 ${prepared.length} 张单曲成绩图（1/${prepared.length}）…`,
    errorText: ''
  });

  const backendKind = getActiveBackendKind();
  const errs = [];

  for (let i = 0; i < prepared.length; i++) {
    const { slotIdx, dataUrl } = prepared[i];
    callbacks.onUpdateIntake({
      progressText: `正在识别第 ${i + 1}/${prepared.length} 张成绩图（曲 #${slotIdx + 1}）…`
    });
    try {
      const oneRec = await recognizePhigrosScreenshot(
        dataUrl,
        msg => callbacks.onUpdateIntake({ progressText: `[曲 #${slotIdx + 1}] ${msg}` }),
        backendKind !== 'local' ? recognizeViaBackend : null
      );
      const firstIt = Array.isArray(oneRec?.items) && oneRec.items.length ? oneRec.items[0] : null;

      const curSlots = ensureSlots();
      const prevRec = intakeState.recognition && intakeState.recognition.mode === 'normal'
        ? { ...intakeState.recognition, items: [...(intakeState.recognition.items || [])] }
        : {
            engine: oneRec?.engine || 'AI 多图识别',
            isPhigrosResult: true,
            mode: 'normal',
            courseTotalScore: null,
            courseBadge: null,
            items: [],
            notes: ''
          };
      prevRec.engine = oneRec?.engine || prevRec.engine;

      const newItem = firstIt ? {
        ...firstIt,
        slotIndex: slotIdx,
        imageDataUrl: dataUrl,
        order: slotIdx + 1
      } : {
        order: slotIdx + 1,
        slotIndex: slotIdx,
        imageDataUrl: dataUrl,
        song: '',
        difficulty: 'IN',
        constant: 16.1,
        score: null,
        acc: 0.99,
        singleRks: 0,
        judgments: {},
        mathVerified: false,
        verifyWarnings: ['未能自动识别曲名，请手动核对右侧条目']
      };

      // Replace existing item bound to this slotIndex, or append
      const existIdx = prevRec.items.findIndex(x => x.slotIndex === slotIdx);
      if (existIdx !== -1) {
        prevRec.items[existIdx] = newItem;
      } else {
        // Also replace an unbound blank row if present
        const blankIdx = prevRec.items.findIndex(x => (x.slotIndex === undefined || x.slotIndex === null) && !x.song);
        if (blankIdx !== -1) prevRec.items[blankIdx] = newItem;
        else if (prevRec.items.length < 3) prevRec.items.push(newItem);
        else prevRec.items[Math.min(slotIdx, prevRec.items.length - 1)] = newItem;
      }
      prevRec.items.sort((a, b) => (a.slotIndex ?? 99) - (b.slotIndex ?? 99));
      prevRec.items.forEach((it, idx) => { it.order = idx + 1; });

      const summary = firstIt && firstIt.song
        ? `✓ ${firstIt.song} (${firstIt.difficulty} ${(Number(firstIt.acc || 0) * 100).toFixed(2)}%)`
        : '已上传，请右侧核对曲名与 ACC';
      curSlots[slotIdx] = {
        previewUrl: dataUrl,
        imageDataUrl: dataUrl,
        busy: false,
        error: firstIt ? '' : '未检出完整成绩，请右侧手填',
        songSummary: summary
      };
      callbacks.onUpdateIntake({
        slotImages: curSlots,
        recognition: prevRec
      });
    } catch (err) {
      if (err?.isAuthError || err?.status === 401) {
        const curSlots = ensureSlots();
        for (const p of prepared) {
          if (curSlots[p.slotIdx]) curSlots[p.slotIdx] = { ...curSlots[p.slotIdx], busy: false };
        }
        callbacks.onUpdateIntake({
          slotImages: curSlots,
          busy: false,
          progressText: '',
          errorText: '登录凭证已过期，请重新登录后再上传识别（已保留你已选的视频和图片）'
        });
        return;
      }
      const msg = err?.message || '识别失败';
      errs.push(`曲 #${slotIdx + 1}：${msg}`);
      const curSlots = ensureSlots();
      curSlots[slotIdx] = {
        previewUrl: dataUrl,
        imageDataUrl: dataUrl,
        busy: false,
        error: '识别失败，可右侧手填或重传',
        songSummary: ''
      };
      // Still attach a blank editable row so player keeps their uploaded screenshot
      const prevRec = intakeState.recognition && intakeState.recognition.mode === 'normal'
        ? { ...intakeState.recognition, items: [...(intakeState.recognition.items || [])] }
        : {
            engine: '多图上传（部分需手动核对）',
            isPhigrosResult: true,
            mode: 'normal',
            courseTotalScore: null,
            courseBadge: null,
            items: [],
            notes: ''
          };
      const existIdx = prevRec.items.findIndex(x => x.slotIndex === slotIdx);
      const fallbackItem = {
        order: slotIdx + 1,
        slotIndex: slotIdx,
        imageDataUrl: dataUrl,
        song: '',
        difficulty: 'IN',
        constant: 16.1,
        score: null,
        acc: 0.99,
        singleRks: 0,
        judgments: {},
        mathVerified: false,
        verifyWarnings: ['自动识别失败，请手动填写曲名与 ACC']
      };
      if (existIdx !== -1) prevRec.items[existIdx] = { ...prevRec.items[existIdx], imageDataUrl: dataUrl };
      else if (prevRec.items.length < 3) prevRec.items.push(fallbackItem);
      prevRec.items.sort((a, b) => (a.slotIndex ?? 99) - (b.slotIndex ?? 99));
      prevRec.items.forEach((it, idx) => { it.order = idx + 1; });
      callbacks.onUpdateIntake({ slotImages: curSlots, recognition: prevRec });
    }
  }

  callbacks.onUpdateIntake({
    busy: false,
    progressText: '',
    errorText: errs.length ? errs.join('；') : ''
  });
}

function renderRecognitionEditor(rec, tournament, roundNo, teamId, playerId, parsedHandcam, isLocked, hasLocalSheet = false, isSubmitting = false) {
  const rDef = ROUND_DEFS.find(r => r.no === Number(roundNo));
  const mult = rDef?.multiplier || 0;

  let totalRksSum = 0;
  const rowsHtml = (rec.items || []).map((it, idx) => {
    const metrics = computeEntryMetrics({
      mode: rec.mode, score: it.score, acc: it.acc, constant: it.constant,
      playerId, round: roundNo, song: it.song, difficulty: it.difficulty, tournament
    });
    it.acc = metrics.acc;
    it.singleRks = metrics.singleRks;
    totalRksSum += metrics.singleRks;

    const ruleCheck = validateSubmissionAgainstRules({
      round: roundNo, teamId, playerId, mode: rec.mode,
      song: it.song, difficulty: it.difficulty, constant: it.constant
    }, tournament);

    const allWarnings = [...(it.verifyWarnings || []), ...(ruleCheck.warnings || [])];

    return `
      <div class="rec-item" data-idx="${idx}">
        <div class="rec-item-head">
          <span class="rec-order">#${idx + 1}</span>
          <span class="tag ${ruleCheck.slotType === 'fixed' ? 'tag-fixed' : 'tag-self'}">
            ${ruleCheck.slotType === 'fixed' ? '固定曲目' : '自选曲目'}
          </span>
          ${it.imageDataUrl && Number(roundNo) >= 3 ? `<span class="tag tag-web">🖼 曲#${(it.slotIndex ?? idx) + 1} 图</span>` : ''}
          ${it.mathVerified ? '<span class="ok-tick">✓ 数学验算通过</span>' : ''}
          <span class="mono cyan-text rec-rks-out">单曲 rks ${metrics.singleRks.toFixed(4)}${metrics.scoreModifier ? ` (${esc(metrics.scoreModifier.label)})` : ''} → +${(metrics.singleRks * mult).toFixed(2)}</span>
          ${rec.items.length > 1 ? `<button class="btn-icon-del" data-del-item="${idx}" title="删除">×</button>` : ''}
        </div>

        <div class="rec-fields">
          <div class="field span-2">
            <span>曲名（点击选曲或输入关键词，自动匹配官方定数）</span>
            <div class="song-picker-wrap">
              <div class="song-picker-input-row">
                <input type="text" data-field="song" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" value="${esc(it.song)}" placeholder="点击选曲或输入曲名">
                <button type="button" class="btn-secondary small song-picker-btn" data-open-song-picker="${idx}" title="打开完整曲目清单">选曲 ▾</button>
              </div>
            </div>
          </div>
          <label class="field">
            <span>难度</span>
            <select data-field="difficulty">
              ${['EZ', 'HD', 'IN', 'AT'].map(d => `<option value="${d}" ${it.difficulty === d ? 'selected' : ''}>${d}</option>`).join('')}
            </select>
          </label>
          <label class="field">
            <span>官方定数</span>
            <input type="number" step="0.1" min="1" max="20" data-field="constant" value="${Number(it.constant || 0).toFixed(1)}">
          </label>
          <label class="field">
            <span>${rec.mode === 'course' ? '课题单曲分 (0~1000000)' : '普通总分（选填）'}</span>
            <input type="number" step="1" min="0" max="1000000" data-field="score" value="${it.score ?? ''}" placeholder="${rec.mode === 'course' ? '例如 985000' : '选填，按 ACC 算分'}">
          </label>
          <label class="field">
            <span>ACC (%)</span>
            <input type="number" step="0.01" min="0" max="100" data-field="accPct" value="${(metrics.acc * 100).toFixed(2)}" ${rec.mode === 'course' ? 'readonly' : ''}>
          </label>
        </div>

        ${allWarnings.length ? `<div class="rec-warnings">${allWarnings.map(w => `<div>⚠ ${esc(w)}</div>`).join('')}</div>` : ''}
      </div>
    `;
  }).join('');

  return `
    <div class="rec-meta-bar">
      <span>引擎：<strong>${esc(rec.engine)}</strong></span>
      <label class="inline-select">
        模式：
        <select id="recModeSelect">
          <option value="course" ${rec.mode === 'course' ? 'selected' : ''}>课题模式（单曲分÷100w）</option>
          <option value="normal" ${rec.mode === 'normal' ? 'selected' : ''}>普通模式（直接取 ACC）</option>
        </select>
      </label>
      ${rec.mode === 'course' ? `<span>总分：<strong class="mono">${rec.courseTotalScore ?? '—'}</strong> · 牌子：<strong class="cyan-text">${esc(rec.courseBadge || '—')}</strong></span>` : ''}
    </div>

    ${rec.notes ? `<div class="rec-note">${esc(rec.notes)}</div>` : ''}
    <div class="rec-items-list">${rowsHtml}</div>

    <div class="rec-summary-bar">
      <div>
        本批合计单曲 rks：<strong class="mono cyan-text">${totalRksSum.toFixed(4)}</strong>
        · R${roundNo}（×${mult}）预计加分：<strong class="mono cyan-text">+${(totalRksSum * mult).toFixed(2)}</strong>
        ${hasLocalSheet
          ? ' · <span class="ok-tick">✓ 本地多节点核验图已就绪（提交即自动 AI 核验）</span>'
          : (!parsedHandcam ? ' · <span style="color:var(--rose)">⚠ 请先在左侧选择本地视频（动态抽 ≥12 帧）或填 B 站链接</span>' : '')}
      </div>
      <div class="rec-actions">
        ${(rec.items || []).length < 3
          ? `<button class="btn-ghost" id="btnAddItemRow" ${isSubmitting ? 'disabled' : ''}>+ 增加一首（${(rec.items || []).length}/3）</button>`
          : `<span class="pill-muted" style="font-size:12px">已达单次上限 3/3 首</span>`}
        <button class="btn-primary" id="btnSubmitScore" ${isLocked || isSubmitting ? 'disabled' : ''}>${isSubmitting ? '⏳ 正在提交并 AI 核验（请勿重复点击）…' : (isLocked ? '该轮次未开放提交' : '确认提交成绩与手元/屏元')}</button>
      </div>
    </div>
  `;
}

function bindEditorEvents(container, rec, tournament, roundNo, teamId, playerId, intakeState, isLocked, isAdmin, callbacks) {
  container.querySelector('#recModeSelect')?.addEventListener('change', e => {
    rec.mode = e.target.value;
    callbacks.onUpdateIntake({ recognition: { ...rec } });
  });

  const fixedChartsForRound = tournament.roundPools?.[String(roundNo)]?.fixedCharts
    || tournament.roundPools?.[roundNo]?.fixedCharts
    || [];

  container.querySelectorAll('.rec-item').forEach(row => {
    const idx = Number(row.dataset.idx);
    const it = rec.items[idx];
    const songInputEl = row.querySelector('[data-field="song"]');
    const pickerBtnEl = row.querySelector('[data-open-song-picker]');

    attachSongCombobox(songInputEl, {
      roundNo,
      fixedCharts: fixedChartsForRound,
      getDifficulty: () => it.difficulty,
      triggerBtn: pickerBtnEl,
      onSelect: (picked) => {
        it.song = picked.song;
        it.songId = picked.songId || null;
        if (picked.difficulty) it.difficulty = picked.difficulty;
        if (Number.isFinite(Number(picked.constant)) && Number(picked.constant) > 0) {
          it.constant = Number(picked.constant);
        }
        callbacks.onUpdateIntake({ recognition: { ...rec } });
      }
    });

    songInputEl.addEventListener('change', e => {
      it.song = e.target.value.trim();
      const matched = matchSongInput(it.song, it.difficulty, fixedChartsForRound);
      if (matched) {
        it.song = matched.song;
        it.songId = matched.songId;
        it.difficulty = matched.difficulty;
        it.constant = matched.constant;
      }
      callbacks.onUpdateIntake({ recognition: { ...rec } });
    });

    row.querySelector('[data-field="difficulty"]').addEventListener('change', e => {
      it.difficulty = e.target.value;
      const matched = matchSongInput(it.song, it.difficulty, fixedChartsForRound);
      if (matched && matched.allDiffs?.[it.difficulty] !== undefined) it.constant = matched.allDiffs[it.difficulty];
      callbacks.onUpdateIntake({ recognition: { ...rec } });
    });

    row.querySelector('[data-field="constant"]').addEventListener('change', e => {
      it.constant = Number(e.target.value) || 0;
      callbacks.onUpdateIntake({ recognition: { ...rec } });
    });

    row.querySelector('[data-field="score"]').addEventListener('change', e => {
      it.score = e.target.value === '' ? null : (Number(e.target.value) || 0);
      if (rec.mode === 'course') {
        it.acc = Math.min(1, Math.max(0, it.score / 1000000));
        if (rec.items.length === 3) rec.courseTotalScore = rec.items.reduce((a, x) => a + Number(x.score || 0), 0);
      }
      const v = crossVerifyScore({ mode: rec.mode, score: it.score, acc: it.acc, judgments: it.judgments });
      it.mathVerified = v.verified;
      it.verifyWarnings = v.warnings;
      callbacks.onUpdateIntake({ recognition: { ...rec } });
    });

    row.querySelector('[data-field="accPct"]').addEventListener('change', e => {
      it.acc = Math.min(1, Math.max(0, Number(e.target.value) / 100));
      callbacks.onUpdateIntake({ recognition: { ...rec } });
    });

    row.querySelector('[data-del-item]')?.addEventListener('click', () => {
      const removed = rec.items.splice(idx, 1)[0];
      const patch = { recognition: { ...rec } };
      if (Number(roundNo) >= 3 && removed && Number.isInteger(removed.slotIndex) && Array.isArray(intakeState.slotImages)) {
        const nextSlots = [...intakeState.slotImages];
        nextSlots[removed.slotIndex] = null;
        patch.slotImages = nextSlots;
        const firstFilled = nextSlots.find(Boolean);
        patch.previewUrl = firstFilled?.previewUrl || '';
        patch.imageDataUrl = firstFilled?.imageDataUrl || '';
      }
      callbacks.onUpdateIntake(patch);
    });
  });

  container.querySelector('#btnAddItemRow')?.addEventListener('click', () => {
    if ((rec.items || []).length >= 3) {
      callbacks.onToast('每次上传最多只能上传 3 首曲目', 'error');
      return;
    }
    rec.items.push({ order: rec.items.length + 1, song: '', difficulty: 'IN', constant: 16.1, score: rec.mode === 'course' ? 980000 : null, acc: 0.98, singleRks: 0, judgments: {}, mathVerified: false, verifyWarnings: [] });
    callbacks.onUpdateIntake({ recognition: { ...rec } });
  });

  container.querySelector('#btnSubmitScore')?.addEventListener('click', () => {
    if (intakeState.submitting) return;
    if (isLocked) {
      callbacks.onToast('该轮次已截稿或未开赛，请切换到当前开放轮次提交', 'error');
      return;
    }
    const rawLink = container.querySelector('#handcamRawInput')?.value?.trim() || intakeState.handcamRaw || '';
    const code = container.querySelector('#handcamCodeInput')?.value?.trim() || intakeState.handcamCode || '';
    const parsed = parseHandcamLink(rawLink, code);
    const hasSheet = Boolean(intakeState.contactSheetBase64);

    // Allow submit directly with local 9-grid (ZERO external link needed!), OR with public Bilibili/direct link!
    if (!hasSheet && !parsed) {
      callbacks.onToast('请先点「🎬 选择本地手元/屏元视频」（自动锁定打歌范围抽 9 帧，原视频不上传/不保存），或填写 B 站公开链接！', 'error');
      const box = container.querySelector('#handcamSheetBox');
      if (box) {
        box.scrollIntoView({ behavior: 'smooth', block: 'center' });
        box.classList.add('sheet-pulse');
        setTimeout(() => box.classList.remove('sheet-pulse'), 1600);
      }
      return;
    }
    if (!hasSheet && parsed && parsed.needsLocalSheet && !isAdmin && !intakeState.codecFallbackAllowed) {
      callbacks.onToast(`使用「${parsed.providerLabel}」时，请先点上方「🎬 选择本地手元/屏元视频」抽 9 帧（原视频不上传，提交 5 秒 AI 全绿通过）！`, 'error');
      const box = container.querySelector('#handcamSheetBox');
      if (box) {
        box.scrollIntoView({ behavior: 'smooth', block: 'center' });
        box.classList.add('sheet-pulse');
        setTimeout(() => box.classList.remove('sheet-pulse'), 1600);
      }
      return;
    }
    const rawValid = rec.items.filter(it => it.song && Number(it.constant) > 0);
    if (!rawValid.length) {
      callbacks.onToast('请至少确认 1 首有效曲目与定数', 'error');
      return;
    }
    if (rawValid.length > 3) {
      callbacks.onToast('每次上传最多只能上传 3 首曲目，请先删除多余条目', 'error');
      return;
    }
    // Deduplicate identical (song, difficulty) inside the same submission batch
    const dedupMap = new Map();
    for (const it of rawValid) {
      const k = `${String(it.song || '').toLowerCase().replace(/\s+/g, '')}::${String(it.difficulty || 'IN').toUpperCase()}`;
      if (!dedupMap.has(k) || Number(it.score || 0) > Number(dedupMap.get(k).score || 0)) {
        dedupMap.set(k, it);
      }
    }
    const validItems = [...dedupMap.values()].map((it, idx) => {
      if (Number(roundNo) >= 3 && !it.imageDataUrl && Array.isArray(intakeState.slotImages)) {
        const sIdx = Number.isInteger(it.slotIndex) ? it.slotIndex : idx;
        const slotImg = intakeState.slotImages[sIdx]?.imageDataUrl || null;
        if (slotImg) return { ...it, imageDataUrl: slotImg };
      }
      return it;
    });
    if (validItems.length < rawValid.length) {
      callbacks.onToast('检测到同批内有重复曲目，已自动去重保留较高分条目', 'info');
    }
    const fallbackImageUrl = intakeState.imageDataUrl
      || validItems.find(it => it.imageDataUrl)?.imageDataUrl
      || (Array.isArray(intakeState.slotImages) ? intakeState.slotImages.find(Boolean)?.imageDataUrl : null)
      || null;
    // If player submitted purely via local video 9-grid without an external URL, generate a unique batch key so 3 songs stay grouped!
    const effectiveHandcamRaw = rawLink || `local-9grid://r${roundNo}-${playerId || 'player'}-${Date.now()}`;
    callbacks.onSubmit({
      round: Number(roundNo),
      playerId,
      items: validItems,
      courseTotalScore: rec.mode === 'course' ? rec.courseTotalScore : null,
      courseBadge: rec.mode === 'course' ? rec.courseBadge : null,
      imageDataUrl: fallbackImageUrl,
      handcamRaw: effectiveHandcamRaw,
      handcamCode: code || parsed?.code || '',
      contactSheetBase64: intakeState.contactSheetBase64 || null,
      videoDurationSeconds: intakeState.videoDurationSeconds || null,
      timelineReport: intakeState.timelineReport || null
    });
  });
}
