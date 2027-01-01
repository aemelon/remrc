/**
 * Organizer Admin Console
 * - Grouped Video Audit Queue (3 Challenge Mode songs sharing 1 video = 1 review entry!)
 * - Announcements & Round Song Notification Publisher (with 1-click generator from song pool)
 * - 30 Player Accounts & 10 Teams Manager + Batch Password Reset CSV
 * - R1–R4 Song Pool Editor (8 fixed + 1 self-pick)
 */

import {
  ROUND_DEFS, getScheduleStatus, groupSubmissionsByVideo, countDuplicateSubmissions,
  getSelfPickConstraint, renderAnnouncementHtml, normalizeAnnouncementImages,
  parseAdjustmentFactor, formatAdjustmentFormula, getScoreAdjustmentConfig,
  getAllScoreAdjustmentRules, computeEntryMetrics, computeTournamentStandings,
  dedupePlayerRoundSubmissions
} from './rules.js?v=20270101a';
import { getChartsDb, matchPhigrosChart } from './charts-db.js?v=20261219c';
import { attachSongCombobox, matchSongInput } from './song-picker.js?v=20270101a';
import { loadCloudflareConfig, saveCloudflareConfig, loadSupabaseConfig, saveSupabaseConfig } from './backend.js?v=20270101a';
import { loadVisionConfig, saveVisionConfig, fileToDataUrl } from './recognizer.js?v=20270101a';
import { getHandcamStatusBadge } from './video-helper.js?v=20270101a';
import { generateRoundPoolPoster } from './pool-poster.js?v=20270101a';
import { formatStoryContent, getRoundTheme } from './ui-story.js?v=20261215a';

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function compressImageDataUrl(dataUrl, maxDim = 1400, quality = 0.84) {
  return new Promise(resolve => {
    const img = new Image();
    img.onload = () => {
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        const ratio = Math.min(maxDim / width, maxDim / height);
        width = Math.max(1, Math.round(width * ratio));
        height = Math.max(1, Math.round(height * ratio));
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);
      resolve(canvas.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

function ensureManualScoreDraft(adminState, activeRound, teams) {
  if (!adminState.manualScoreDraft) {
    const firstPlayer = teams?.[0]?.players?.[0] || null;
    adminState.manualScoreDraft = {
      round: activeRound || 1,
      playerId: firstPlayer?.id || '',
      handcamStatus: 'verified',
      handcamRaw: '',
      note: '',
      replaceExisting: false,
      submitting: false,
      items: [
        { song: '', difficulty: 'IN', constant: '', score: '', acc: '' }
      ]
    };
  }
  if (!Array.isArray(adminState.manualScoreDraft.items) || !adminState.manualScoreDraft.items.length) {
    adminState.manualScoreDraft.items = [{ song: '', difficulty: 'IN', constant: '', score: '', acc: '' }];
  }
  return adminState.manualScoreDraft;
}

function ensureAdjDraft(adminState, activeRound, teams) {
  if (!adminState.adjDraft) {
    const firstTeam = teams[0] || null;
    const firstPlayer = firstTeam?.players?.[0] || null;
    adminState.adjDraft = {
      editingId: null,
      scope: 'chart',
      round: activeRound || 1,
      teamId: firstTeam?.id || '',
      playerId: firstPlayer?.id || '',
      submissionId: '',
      manualSong: '',
      manualDiff: 'IN',
      factorInput: '1',
      deltaInput: '0',
      reason: ''
    };
  }
  return adminState.adjDraft;
}

const ADJ_SCOPE_META = {
  chart: { label: '🎵 单曲调分', unit: '单曲 rks', desc: '对任意轮次中指定选手的指定单曲 rks 乘以系数或加减分' },
  player_round: { label: '👤 选手整轮', unit: '该轮加权分', desc: '对任意轮次中指定选手的整轮加权得分乘以系数或加减分' },
  player_all: { label: '🔁 选手全轮单曲', unit: '每轮单曲 rks', desc: '对指定选手在全部轮次（R1–R4）的每首单曲 rks 统一乘以系数或加减分' },
  team_round: { label: '👥 队伍整轮', unit: '该队轮次总分', desc: '对任意轮次中指定队伍的该轮总得分乘以系数或加减分' },
  global_round: { label: '🌐 全轮整体', unit: '全轮各队总分', desc: '对任意轮次中全部队伍的整体得分统一乘以系数或加减分' }
};

function ensureStoryDraft(adminState) {
  if (!adminState.storyDraft) {
    adminState.storyDraft = {
      editingId: null,
      round: 1,
      sortOrder: 99,
      code: 'FILE 06',
      title: '',
      subtitle: '',
      lockMode: 'open',
      puzzlePrompt: '',
      puzzleHint: '',
      acceptedAnswersText: '',
      caseSensitive: false,
      glitchOverride: '',
      content: '',
      images: []
    };
  }
  return adminState.storyDraft;
}

function wrapTextareaSelection(textarea, prefix, suffix, placeholder = '文本') {
  const start = textarea.selectionStart ?? 0;
  const end = textarea.selectionEnd ?? 0;
  const val = textarea.value;
  const selected = val.slice(start, end) || placeholder;
  const next = val.slice(0, start) + prefix + selected + suffix + val.slice(end);
  textarea.value = next;
  textarea.focus();
  textarea.setSelectionRange(start + prefix.length, start + prefix.length + selected.length);
}

function ensureAnnDraft(adminState, activeRound) {
  if (!adminState.annDraft) {
    adminState.annDraft = {
      editingId: null,
      title: '',
      roundTag: `R${activeRound}`,
      pinned: true,
      content: '',
      images: []
    };
  }
  return adminState.annDraft;
}

function toggleBoldSelection(textarea) {
  const start = textarea.selectionStart ?? 0;
  const end = textarea.selectionEnd ?? 0;
  const val = textarea.value;
  const sel = val.slice(start, end);

  if (sel) {
    // Unwrap if already wrapped in **...**
    if (sel.startsWith('**') && sel.endsWith('**') && sel.length > 4) {
      const inner = sel.slice(2, -2);
      textarea.value = val.slice(0, start) + inner + val.slice(end);
      textarea.focus();
      textarea.setSelectionRange(start, start + inner.length);
      return;
    }
    if (val.slice(Math.max(0, start - 2), start) === '**' && val.slice(end, end + 2) === '**') {
      textarea.value = val.slice(0, start - 2) + sel + val.slice(end + 2);
      textarea.focus();
      textarea.setSelectionRange(start - 2, end - 2);
      return;
    }
    textarea.value = val.slice(0, start) + `**${sel}**` + val.slice(end);
    textarea.focus();
    textarea.setSelectionRange(start + 2, end + 2);
  } else {
    const placeholder = '加粗文字';
    textarea.value = val.slice(0, start) + `**${placeholder}**` + val.slice(end);
    textarea.focus();
    textarea.setSelectionRange(start + 2, start + 2 + placeholder.length);
  }
}

export function renderAdmin(container, tournament, session, adminState, callbacks) {
  const user = session?.user || null;
  const cfCfg = loadCloudflareConfig();
  const sbCfg = loadSupabaseConfig();
  const vis = loadVisionConfig();

  if (!user || user.role !== 'admin') {
    container.innerHTML = `
      <section class="card auth-gate-card">
        <div class="dz-icon">⛨</div>
        <h3>赛事管理台仅限主办方（ADMIN）访问</h3>
        <p class="sub">请使用管理员账号 <code>ADMIN</code> 登录，管理公告与曲目推送、30 人账号密码、合并手元/屏元审核队列与 R1–R4 曲池。</p>
        <div style="margin-top:16px">
          <button class="btn-primary" id="btnAdminLoginPrompt">登录管理员账号</button>
        </div>
      </section>
    `;
    container.querySelector('#btnAdminLoginPrompt')?.addEventListener('click', () => callbacks.onOpenLogin('ADMIN'));
    return;
  }

  const filter = adminState.handcamFilter || 'attention';
  const rawSubs = tournament.submissions || [];
  const dupCount = countDuplicateSubmissions(rawSubs);
  const allGroups = groupSubmissionsByVideo(rawSubs, { tournament });
  const filteredGroups = allGroups.filter(g => {
    if (filter === 'pending') return g.handcamStatus === 'pending';
    if (filter === 'attention') return ['pending', 'ai_review', 'ai_flag'].includes(g.handcamStatus);
    if (filter === 'verified') return ['ai_pass', 'verified'].includes(g.handcamStatus);
    return true;
  });

  const playerMap = {};
  const teamMap = {};
  for (const t of (tournament.teams || [])) {
    teamMap[t.id] = t;
    for (const p of (t.players || [])) playerMap[p.id] = p;
  }

  const sched = getScheduleStatus();
  const activeRound = sched.activeRound;
  const teams = tournament.teams || [];
  const announcements = Array.isArray(tournament.roundPools?._announcements) ? tournament.roundPools._announcements : [];

  container.innerHTML = `
    <div class="admin-stack">
      <!-- Grouped Video Audit Queue (3 songs sharing 1 video = 1 single review card!) -->
      <section class="card">
        <div class="card-head">
          <div>
            <h3>手元/屏元录像 & AI 九宫格批阅队列 <span class="badge-count">${filteredGroups.length} 条录像</span></h3>
            <p class="sub">同一选手同一场录像的多首曲目已自动合并为 1 条批阅，点击「✓ 通过 / ✕ 驳回」将同步更新该视频下的全部曲目</p>
          </div>
          <div class="filter-pills">
            ${dupCount > 0 ? `<button class="btn-secondary small" id="btnDedupeSubs" title="清理数据库中因重复点击产生的历史重复曲目">🧹 清理历史重复记录 (${dupCount})</button>` : ''}
            ${[
              ['attention', '需关注 (待审/复核/标红)'],
              ['pending', '待 AI 核验'],
              ['verified', '已通过'],
              ['all', '全部']
            ].map(([k, label]) => `
              <button class="btn-ghost small ${filter === k ? 'active-pill' : ''}" data-hc-filter="${k}">${label}</button>
            `).join('')}
          </div>
        </div>
        ${filteredGroups.length === 0
          ? `<div class="empty-state">当前筛选条件下没有手元/屏元记录。</div>`
          : `<div class="pending-list">
              ${filteredGroups.map(g => {
                const p = playerMap[g.playerId];
                const t = teamMap[g.teamId];
                return `
                  <div class="pending-row grouped">
                    <div class="pr-main">
                      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                        <span class="fi-round">R${g.round} · ${g.items.length}曲合并</span>
                        <strong>${esc(p?.accountCode || '')} ${esc(p?.name || g.playerId)}</strong>
                        <span class="muted">(${esc(t?.tag || '')})</span>
                        ${getHandcamStatusBadge(g.handcamStatus, g.aiRiskScore)}
                        <span class="mono cyan-text">合计 rks ${g.rksSum.toFixed(4)} (+${g.weightedSum.toFixed(2)})</span>
                      </div>
                      <div class="pr-songs-mini">
                        ${g.items.map(s => `
                          <span class="pr-song-chip mono">
                            ${esc(s.song)} <em>${esc(s.difficulty)} ${Number(s.constant).toFixed(1)}</em> · ACC ${(Number(s.acc) * 100).toFixed(2)}% · rks ${Number(s.singleRks).toFixed(4)}
                          </span>`).join('')}
                      </div>
                      ${g.aiReport?.reason ? `<div class="sub" style="margin-top:5px">AI 结论：${esc(g.aiReport.reason)}</div>` : ''}
                      ${g.warnings.length ? `<div class="rec-warnings" style="margin-top:5px">${g.warnings.map(w => `⚠ ${esc(w)}`).join('；')}</div>` : ''}
                    </div>
                    <div class="pending-actions">
                      <button class="btn-secondary small" data-watch-sub="${esc(g.primaryId)}">▶ 查看手元/屏元 & AI报告</button>
                      <button class="btn-primary small" data-set-hc-group="${esc(g.ids.join(','))}" data-hc-val="verified">✓ 全部通过</button>
                      <button class="btn-danger small" data-set-hc-group="${esc(g.ids.join(','))}" data-hc-val="rejected">✕ 全部驳回</button>
                    </div>
                  </div>`;
              }).join('')}
            </div>`}
      </section>

      <!-- Admin Manual Score Entry (Directly Add Player Scores for Any Round) -->
      <section class="card" id="adminManualScoreSection">
        ${(() => {
          const msDraft = ensureManualScoreDraft(adminState, activeRound, teams);
          const allPlayersFlat = teams.flatMap(t => (t.players || []).map(p => ({ ...p, _teamTag: t.tag, _teamName: t.name })));
          if (!msDraft.playerId && allPlayersFlat[0]) msDraft.playerId = allPlayersFlat[0].id;
          const msRound = Number(msDraft.round || activeRound || 1);
          const msRoundDef = ROUND_DEFS.find(r => r.no === msRound) || ROUND_DEFS[0];
          const isCourseMode = msRoundDef.mode === 'course';
          const msPool = tournament.roundPools?.[String(msRound)] || {};
          const msFixedCharts = (msPool.fixedCharts || []).filter(fc => fc && fc.song);
          const msExistingSubs = dedupePlayerRoundSubmissions(
            rawSubs.filter(s =>
              s.status !== 'rejected' &&
              s.handcamStatus !== 'rejected' &&
              Number(s.round) === msRound &&
              s.playerId === msDraft.playerId
            )
          );

          const calcRowMetrics = (it) => {
            const c = Number(it.constant || 0);
            if (!String(it.song || '').trim() || !Number.isFinite(c) || c <= 0) return null;
            const rawScore = it.score !== '' && it.score !== null && it.score !== undefined ? Number(it.score) : null;
            const rawAcc = it.acc !== '' && it.acc !== null && it.acc !== undefined ? Number(it.acc) : null;
            if (isCourseMode) {
              if ((rawScore === null || !Number.isFinite(rawScore)) && (rawAcc === null || !Number.isFinite(rawAcc))) return null;
              const effScore = (rawScore !== null && Number.isFinite(rawScore))
                ? Math.round(Math.min(1000000, Math.max(0, rawScore)))
                : Math.round(Math.min(1, Math.max(0, rawAcc > 1.0001 ? rawAcc / 100 : rawAcc)) * 1000000);
              return computeEntryMetrics({
                mode: 'course',
                score: effScore,
                constant: c,
                playerId: msDraft.playerId,
                round: msRound,
                song: it.song,
                difficulty: it.difficulty || 'IN',
                tournament
              });
            }
            if ((rawAcc === null || !Number.isFinite(rawAcc)) && (rawScore === null || !Number.isFinite(rawScore))) return null;
            const effAcc = (rawAcc !== null && Number.isFinite(rawAcc)) ? rawAcc : (rawScore / 1000000);
            return computeEntryMetrics({
              mode: 'normal',
              score: rawScore !== null && Number.isFinite(rawScore) ? Math.round(rawScore) : null,
              acc: effAcc,
              constant: c,
              playerId: msDraft.playerId,
              round: msRound,
              song: it.song,
              difficulty: it.difficulty || 'IN',
              tournament
            });
          };

          let totalPreviewRks = 0;
          let validPreviewCount = 0;
          const rowPreviews = msDraft.items.map(it => {
            const m = calcRowMetrics(it);
            if (m) {
              totalPreviewRks += m.singleRks;
              validPreviewCount++;
            }
            return m;
          });

          return `
            <div class="card-head">
              <div>
                <h3>✍️ 管理员手动录入选手成绩（免录像 · 不受轮次 DDL 限制）</h3>
                <p class="sub">可直接为任意选手补录 R1–R4 任意轮次成绩（支持 1–3 首），自动匹配 332 首 Phigros 官方定数并实时刷新全站积分榜</p>
              </div>
              <span class="pill-cyan">${msRoundDef.label} · ${msRoundDef.modeCn} ×${msRoundDef.multiplier}</span>
            </div>

            <div class="form-grid-2" style="margin-bottom:10px">
              <label class="field">
                <span>选择轮次</span>
                <select id="msRound">
                  ${[1, 2, 3, 4].map(rn => {
                    const rd = ROUND_DEFS.find(r => r.no === rn);
                    return `<option value="${rn}" ${msRound === rn ? 'selected' : ''}>${rd.label} · ${rd.cnTitle}（${rd.modeCn} ×${rd.multiplier}）</option>`;
                  }).join('')}
                </select>
              </label>
              <label class="field">
                <span>选择选手</span>
                <select id="msPlayer">
                  ${allPlayersFlat.map(p => `
                    <option value="${esc(p.id)}" ${msDraft.playerId === p.id ? 'selected' : ''}>${esc(p.accountCode)} · ${esc(p.name)}（${esc(p._teamTag)}）</option>
                  `).join('')}
                </select>
              </label>
            </div>

            <!-- Current existing submissions of selected player in selected round -->
            <div class="ms-existing-bar">
              <div class="sub" style="margin-bottom:${msExistingSubs.length ? '6px' : '0'}">
                📋 该选手在 <strong>R${msRound}</strong> 当前已有 <strong>${msExistingSubs.length} / 3</strong> 首有效成绩${msExistingSubs.length ? '：' : '（暂无，可直接录入）'}
              </div>
              ${msExistingSubs.length ? `
                <div class="ms-existing-chips">
                  ${msExistingSubs.map(s => `
                    <span class="ms-ex-chip mono">
                      <strong>${esc(s.song)}</strong> ${esc(s.difficulty)} ${Number(s.constant || 0).toFixed(1)} · ${s.mode === 'course' ? `分 ${s.score}` : `ACC ${(Number(s.acc || 0) * 100).toFixed(2)}%`} · rks ${Number(s.singleRks || 0).toFixed(4)}
                      <button type="button" class="ms-mini-btn" data-ms-edit-sub="${esc(s.id)}" title="修改此条">✎</button>
                      <button type="button" class="ms-mini-btn danger" data-ms-del-sub="${esc(s.id)}" title="删除此条">✕</button>
                    </span>
                  `).join('')}
                </div>` : ''}
            </div>

            <!-- 1-Click Fixed Pool Quick-Fill Chips -->
            ${msFixedCharts.length ? `
              <div class="ms-quick-pool">
                <span class="sub">⚡ 一键填入 R${msRound} 固定曲池：</span>
                ${msFixedCharts.map((fc, idx) => `
                  <button type="button" class="ms-pool-chip" data-ms-quick-song="${idx}" title="点击自动填入曲名、难度与定数">
                    + ${esc(fc.song)} <span class="mono">${esc(fc.difficulty || 'IN')} ${Number(fc.constant || 0).toFixed(1)}</span>
                  </button>
                `).join('')}
              </div>` : ''}

            <!-- Song Rows (1 to 3 songs) -->
            <div class="ms-items-list" id="msItemsWrap">
              ${msDraft.items.map((it, idx) => {
                const m = rowPreviews[idx];
                const previewTxt = m
                  ? `ACC ${(m.acc * 100).toFixed(2)}% · rks <strong>${m.singleRks.toFixed(4)}</strong>（+${(m.singleRks * msRoundDef.multiplier).toFixed(2)}）`
                  : `<span class="muted">填写曲名、定数与${isCourseMode ? '课题分' : 'ACC'}自动算分</span>`;
                return `
                  <div class="ms-item-row" data-ms-idx="${idx}">
                    <div class="ms-row-top">
                      <span class="mono muted ms-row-no">0${idx + 1}</span>
                      <div class="song-picker-wrap ms-song-wrap">
                        <div class="song-picker-input-row">
                          <input type="text" class="ms-inp-song" data-ms-field="song" autocomplete="off" value="${esc(it.song || '')}" placeholder="点击选曲或输入 Phigros 曲名">
                          <button type="button" class="btn-secondary small song-picker-btn" data-ms-song-picker="${idx}" title="打开曲目清单">选曲 ▾</button>
                        </div>
                      </div>
                      <select class="ms-inp-diff" data-ms-field="difficulty">
                        ${['EZ', 'HD', 'IN', 'AT'].map(d => `<option value="${d}" ${(it.difficulty || 'IN') === d ? 'selected' : ''}>${d}</option>`).join('')}
                      </select>
                      <input type="number" class="ms-inp-const" step="0.1" min="1" max="20" data-ms-field="constant" value="${it.constant !== '' && it.constant !== undefined ? esc(it.constant) : ''}" placeholder="定数">
                      ${isCourseMode ? `
                        <input type="number" class="ms-inp-score" step="1" min="0" max="1000000" data-ms-field="score" value="${it.score !== '' && it.score !== undefined ? esc(it.score) : ''}" placeholder="课题分 0~1000000">
                      ` : `
                        <input type="number" class="ms-inp-acc" step="0.01" min="0" max="100" data-ms-field="acc" value="${it.acc !== '' && it.acc !== undefined ? esc(it.acc) : ''}" placeholder="ACC % (如 99.12)">
                        <input type="number" class="ms-inp-score-opt" step="1" min="0" max="1000000" data-ms-field="score" value="${it.score !== '' && it.score !== undefined ? esc(it.score) : ''}" placeholder="分数(选填)">
                      `}
                      ${msDraft.items.length > 1
                        ? `<button type="button" class="btn-ghost small" data-ms-del-row="${idx}" title="移除该行">✕</button>`
                        : ''}
                    </div>
                    <div class="ms-row-preview mono" data-ms-row-preview="${idx}">${previewTxt}</div>
                  </div>`;
              }).join('')}
            </div>

            <div class="btn-row wrap" style="margin:10px 0 12px">
              ${msDraft.items.length < 3 ? `<button type="button" class="btn-secondary small" id="btnMsAddRow">+ 再加一首（${msDraft.items.length}/3）</button>` : ''}
              <button type="button" class="btn-ghost small" id="btnMsClearRows">清空曲目输入</button>
            </div>

            <div class="form-grid-3" style="margin-bottom:10px">
              <label class="field">
                <span>入库核验状态</span>
                <select id="msStatus">
                  <option value="verified" ${msDraft.handcamStatus !== 'pending' ? 'selected' : ''}>✓ 人工核验通过（直接计入正式榜）</option>
                  <option value="pending" ${msDraft.handcamStatus === 'pending' ? 'selected' : ''}>⏳ 待核验（进入审核队列）</option>
                </select>
              </label>
              <label class="field">
                <span>录像链接（选填，留空即管理员手录）</span>
                <input type="text" id="msHandcamRaw" value="${esc(msDraft.handcamRaw || '')}" placeholder="选填：BV号 / 网盘链接">
              </label>
              <label class="field">
                <span>录入备注（选填）</span>
                <input type="text" id="msNote" value="${esc(msDraft.note || '')}" placeholder="如：群内补录 / 线下代录" maxlength="160">
              </label>
            </div>

            <label style="display:inline-flex;align-items:center;gap:7px;font-size:13px;cursor:pointer;margin-bottom:10px">
              <input type="checkbox" id="msReplaceExisting" ${msDraft.replaceExisting ? 'checked' : ''}>
              <span>覆盖该选手在 R${msRound} 的全部已有成绩（不勾选则仅追加或覆盖同名同难度曲目）</span>
            </label>

            <div class="rec-note" id="msTotalPreview" style="margin-bottom:12px">
              ${validPreviewCount > 0
                ? `预计录入 <strong>${validPreviewCount}</strong> 首 · 合计单曲 rks <strong class="mono">${totalPreviewRks.toFixed(4)}</strong> · ${msRoundDef.label}（×${msRoundDef.multiplier}）预计加分 <strong class="mono cyan-text">+${(totalPreviewRks * msRoundDef.multiplier).toFixed(2)}</strong>`
                : `请填写至少 1 首曲目与成绩（支持直接点击上方 R${msRound} 固定曲池一键填入）。`}
            </div>

            <div class="btn-row wrap">
              <button type="button" class="btn-primary" id="btnAdminAddScores" ${msDraft.submitting ? 'disabled' : ''}>
                ${msDraft.submitting ? '正在录入并同步积分榜…' : `➕ 确认录入该选手 R${msRound} 成绩`}
              </button>
            </div>
          `;
        })()}
      </section>

      <!-- Admin Score Adjustment Center (Single Chart / Player Round / Player All / Team Round / Global Round) -->
      <section class="card" id="adminScoreAdjSection">
        ${(() => {
          const adjDraft = ensureAdjDraft(adminState, activeRound, teams);
          const adjCfg = getScoreAdjustmentConfig(tournament);
          const activeRules = getAllScoreAdjustmentRules(tournament);
          const allPlayersFlat = teams.flatMap(t => (t.players || []).map(p => ({ ...p, _teamTag: t.tag, _teamName: t.name })));
          if (!adjDraft.playerId && allPlayersFlat[0]) adjDraft.playerId = allPlayersFlat[0].id;
          if (!adjDraft.teamId && teams[0]) adjDraft.teamId = teams[0].id;
          const scopeMeta = ADJ_SCOPE_META[adjDraft.scope] || ADJ_SCOPE_META.chart;

          // Gather player's actual submissions in selected round for chart picker
          const playerRoundSubs = dedupePlayerRoundSubmissions(
            rawSubs.filter(s =>
              s.status !== 'rejected' &&
              s.handcamStatus !== 'rejected' &&
              Number(s.round) === Number(adjDraft.round) &&
              s.playerId === adjDraft.playerId
            )
          );
          if (adjDraft.scope === 'chart' && adjDraft.submissionId !== '__manual__') {
            const existsInList = playerRoundSubs.some(s => s.id === adjDraft.submissionId);
            if (!existsInList) {
              adjDraft.submissionId = playerRoundSubs[0]?.id || '__manual__';
            }
          }
          const selectedSub = playerRoundSubs.find(s => s.id === adjDraft.submissionId) || null;
          const standingsNow = computeTournamentStandings(tournament);

          // Helper to format target display for rules table
          const describeRuleTarget = r => {
            const rLabel = r.round ? `R${r.round}` : '全轮(R1–R4)';
            if (r.scope === 'chart') {
              const p = playerMap[r.playerId];
              const pName = p ? `${p.accountCode} · ${p.name}` : (r.playerId || '未知选手');
              return `${rLabel} · ${pName} · 《${r.song || '指定曲目'}》${r.difficulty ? ` (${r.difficulty})` : ''}`;
            }
            if (r.scope === 'player_round' || r.scope === 'player_all') {
              const p = playerMap[r.playerId];
              const pName = p ? `${p.accountCode} · ${p.name}` : (r.accountCode || r.playerId || '未知选手');
              return `${rLabel} · ${pName}`;
            }
            if (r.scope === 'team_round') {
              const t = teamMap[r.teamId];
              return `${rLabel} · ${t ? `${t.tag} ${t.name}` : r.teamId}`;
            }
            return `${rLabel} · 全部队伍`;
          };

          // Compute instant preview text
          const factorCheck = parseAdjustmentFactor(adjDraft.factorInput);
          const deltaVal = Number(adjDraft.deltaInput || 0);
          let previewHtml = '';
          if (!factorCheck.ok) {
            previewHtml = `<span style="color:var(--rose)">⚠ ${esc(factorCheck.error)}</span>`;
          } else if (!Number.isFinite(deltaVal)) {
            previewHtml = `<span style="color:var(--rose)">⚠ 加减分请输入有效数值</span>`;
          } else if (Math.abs(factorCheck.factor - 1) <= 1e-9 && Math.abs(deltaVal) <= 1e-9) {
            previewHtml = `<span class="muted">请输入非 1 的自定义系数（如 <code>14.48/15.29</code> 或 <code>0.95</code>），或非 0 的加减分（如 <code>+0.5</code> / <code>-2</code>）。</span>`;
          } else {
            const formulaStr = formatAdjustmentFormula({ factor: factorCheck.factor, factorExpr: factorCheck.expr, delta: deltaVal });
            if (adjDraft.scope === 'chart' && selectedSub) {
              const rDef = ROUND_DEFS.find(r => r.no === Number(adjDraft.round));
              const m = computeEntryMetrics({
                mode: rDef?.mode || selectedSub.mode,
                score: selectedSub.score,
                acc: selectedSub.acc,
                constant: selectedSub.constant,
                playerId: selectedSub.playerId,
                tournament
              });
              const baseVal = m.rawSingleRks;
              const afterVal = Number(Math.max(0, baseVal * factorCheck.factor + deltaVal).toFixed(4));
              const diff = afterVal - baseVal;
              previewHtml = `预览（《${esc(selectedSub.song)}》）：原单曲 rks <strong>${baseVal.toFixed(4)}</strong> ${esc(formulaStr)} → <strong class="cyan-text">${afterVal.toFixed(4)}</strong>（Δ ${diff >= 0 ? '+' : ''}${diff.toFixed(4)}）`;
            } else if (adjDraft.scope === 'player_round') {
              const pRec = standingsNow.individualRanking.find(x => x.player.id === adjDraft.playerId);
              const baseW = pRec?.byRound?.[adjDraft.round]?.baseWeighted ?? 0;
              const afterW = Number(Math.max(0, baseW * factorCheck.factor + deltaVal).toFixed(2));
              const diff = afterW - baseW;
              previewHtml = `预览（R${adjDraft.round} 选手整轮）：原加权分 <strong>${baseW.toFixed(2)}</strong> ${esc(formulaStr)} → <strong class="cyan-text">${afterW.toFixed(2)}</strong>（Δ ${diff >= 0 ? '+' : ''}${diff.toFixed(2)}）`;
            } else if (adjDraft.scope === 'team_round') {
              const tRec = standingsNow.teamResults.find(x => x.team.id === adjDraft.teamId);
              const baseT = tRec?.rounds?.[adjDraft.round]?.baseRoundScore ?? 0;
              const afterT = Number(Math.max(0, baseT * factorCheck.factor + deltaVal).toFixed(2));
              const diff = afterT - baseT;
              previewHtml = `预览（${esc(tRec?.team?.name || '')} R${adjDraft.round}）：原轮次总分 <strong>${baseT.toFixed(2)}</strong> ${esc(formulaStr)} → <strong class="cyan-text">${afterT.toFixed(2)}</strong>（Δ ${diff >= 0 ? '+' : ''}${diff.toFixed(2)}）`;
            } else {
              previewHtml = `生效公式：<strong>${esc(scopeMeta.unit)} ${esc(formulaStr)}</strong>（保存后立即实时重算全站积分榜）`;
            }
          }

          const isH3Disabled = adjCfg.disabledBuiltins.includes('builtin-h3-nerf');

          return `
            <div class="card-head">
              <div>
                <h3>⚖️ 管理员调分中心（单曲 / 选手整轮 / 队伍整轮 / 全轮整体）</h3>
                <p class="sub">可对任意轮次中任意选手的任意曲目，或每轮整体成绩乘以自定义系数（支持小数如 <code>0.95</code> 或分数如 <code>14.48/15.29</code>）或直接加减分，实时同步全站榜单</p>
              </div>
              ${adjDraft.editingId ? `<span class="tag tag-self">✎ 正在修改调分规则</span>` : `<span class="pill-cyan">${activeRules.length} 条生效中</span>`}
            </div>

            <div class="adj-scope-pills" style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px">
              ${Object.entries(ADJ_SCOPE_META).map(([k, meta]) => `
                <button type="button" class="btn-ghost small ${adjDraft.scope === k ? 'active-pill' : ''}" data-adj-scope="${k}">${meta.label}</button>
              `).join('')}
            </div>
            <div class="sub" style="margin-bottom:10px">${esc(scopeMeta.desc)}</div>

            <div class="form-grid-2">
              ${adjDraft.scope !== 'player_all' ? `
                <label class="field">
                  <span>选择轮次</span>
                  <select id="adjRound">
                    ${[1, 2, 3, 4].map(rn => {
                      const rd = ROUND_DEFS.find(r => r.no === rn);
                      return `<option value="${rn}" ${Number(adjDraft.round) === rn ? 'selected' : ''}>${rd.label} · ${rd.cnTitle}（${rd.modeCn} ×${rd.multiplier}）</option>`;
                    }).join('')}
                  </select>
                </label>` : ''}

              ${['chart', 'player_round', 'player_all'].includes(adjDraft.scope) ? `
                <label class="field">
                  <span>选择选手</span>
                  <select id="adjPlayer">
                    ${allPlayersFlat.map(p => `
                      <option value="${esc(p.id)}" ${adjDraft.playerId === p.id ? 'selected' : ''}>${esc(p.accountCode)} · ${esc(p.name)}（${esc(p._teamTag)}）</option>
                    `).join('')}
                  </select>
                </label>` : ''}

              ${adjDraft.scope === 'team_round' ? `
                <label class="field">
                  <span>选择队伍</span>
                  <select id="adjTeam">
                    ${teams.map(t => `
                      <option value="${esc(t.id)}" ${adjDraft.teamId === t.id ? 'selected' : ''}>${esc(t.tag)} · ${esc(t.name)}</option>
                    `).join('')}
                  </select>
                </label>` : ''}

              ${adjDraft.scope === 'chart' ? `
                <label class="field span-2">
                  <span>选择该选手 R${adjDraft.round} 曲目（已提交曲目自动列出，也可手动指定）</span>
                  <select id="adjSubmission">
                    ${playerRoundSubs.map(s => `
                      <option value="${esc(s.id)}" ${adjDraft.submissionId === s.id ? 'selected' : ''}>
                        ${esc(s.song)} (${esc(s.difficulty)} ${Number(s.constant || 0).toFixed(1)}) · ${s.mode === 'course' ? `分 ${s.score}` : `ACC ${(Number(s.acc || 0) * 100).toFixed(2)}%`} · 现 rks ${Number(s.singleRks || 0).toFixed(4)}
                      </option>
                    `).join('')}
                    <option value="__manual__" ${adjDraft.submissionId === '__manual__' ? 'selected' : ''}>+ 手动指定曲名（含尚未上传的曲目）</option>
                  </select>
                </label>
                ${adjDraft.submissionId === '__manual__' ? `
                  <label class="field">
                    <span>指定曲名</span>
                    <input type="text" id="adjManualSong" list="adminSongList" value="${esc(adjDraft.manualSong || '')}" placeholder="输入精确曲名">
                  </label>
                  <label class="field">
                    <span>难度（可选）</span>
                    <select id="adjManualDiff">
                      <option value="" ${!adjDraft.manualDiff ? 'selected' : ''}>不限难度</option>
                      ${['EZ', 'HD', 'IN', 'AT'].map(d => `<option value="${d}" ${adjDraft.manualDiff === d ? 'selected' : ''}>${d}</option>`).join('')}
                    </select>
                  </label>` : ''}` : ''}

              <label class="field">
                <span>自定义系数（×，默认 1，支持分数如 <code>14.48/15.29</code>）</span>
                <input type="text" id="adjFactor" value="${esc(adjDraft.factorInput)}" placeholder="例如：1、0.95 或 14.48/15.29">
              </label>
              <label class="field">
                <span>加减分（±${esc(scopeMeta.unit)}，默认 0，正加负减）</span>
                <input type="number" step="0.01" id="adjDelta" value="${esc(adjDraft.deltaInput)}" placeholder="例如：0、+0.5 或 -5">
              </label>
              <label class="field span-2">
                <span>调整原因 / 公开备注（选填，将显示在榜单标签悬浮提示中）</span>
                <input type="text" id="adjReason" value="${esc(adjDraft.reason || '')}" placeholder="例如：削分补偿、手元超时扣分、特殊加分">
              </label>
            </div>

            <div class="adj-preview-bar mono" id="adjLivePreview">${previewHtml}</div>

            <div class="btn-row">
              <button type="button" class="btn-primary" id="btnSaveScoreAdj">${adjDraft.editingId ? '💾 保存调分修改' : '✓ 添加并立即生效'}</button>
              ${adjDraft.editingId ? `<button type="button" class="btn-secondary" id="btnCancelEditAdj">取消编辑</button>` : ''}
            </div>

            <div class="pending-list" style="margin-top:14px">
              <div class="pending-row" style="opacity:${isH3Disabled ? '0.6' : '1'}">
                <div style="min-width:0;flex:1">
                  <span class="fi-round">🔁 选手全轮单曲</span>
                  <span class="tag tag-web">系统内置</span>
                  ${isH3Disabled ? '<span class="pill-muted" style="font-size:11px;padding:1px 7px">已停用</span>' : '<span class="tag tag-self">生效中</span>'}
                  <strong>全轮(R1–R4) · H3 · 白sir</strong>
                  <span class="mono cyan-text" style="margin-left:6px">×14.48/15.29</span>
                  <span class="sub" style="margin-left:6px">削分系数</span>
                </div>
                <div class="pending-actions">
                  <button type="button" class="btn-ghost small" id="btnToggleBuiltinH3">${isH3Disabled ? '恢复启用' : '停用此内置规则'}</button>
                </div>
              </div>
              ${adjCfg.rules.map(r => {
                const sm = ADJ_SCOPE_META[r.scope] || { label: r.scope };
                return `
                  <div class="pending-row ${adjDraft.editingId === r.id ? 'editing-row' : ''}">
                    <div style="min-width:0;flex:1">
                      <span class="fi-round">${sm.label}</span>
                      <strong>${esc(describeRuleTarget(r))}</strong>
                      <span class="mono cyan-text" style="margin-left:6px">${esc(formatAdjustmentFormula(r))}</span>
                      ${r.reason ? `<span class="sub" style="margin-left:6px">· ${esc(r.reason)}</span>` : ''}
                    </div>
                    <div class="pending-actions">
                      <button type="button" class="btn-secondary small" data-edit-adj="${esc(r.id)}">✎ 编辑</button>
                      <button type="button" class="btn-danger small" data-del-adj="${esc(r.id)}">✕ 删除</button>
                    </div>
                  </div>`;
              }).join('')}
            </div>
          `;
        })()}
      </section>

      <!-- Announcements & Round Song Notification Publisher -->
      <section class="card" id="adminAnnSection">
        ${(() => {
          const draft = ensureAnnDraft(adminState, activeRound);
          const isEditing = Boolean(draft.editingId);
          return `
            <div class="card-head">
              <div>
                <h3>📢 赛事公告与每轮曲目推送管理</h3>
                <p class="sub">支持<strong>文字加粗</strong>（选中按 <kbd>Ctrl+B</kbd> 或点 <code>B 加粗</code>）、<strong>导入多张图片</strong>（本地选图 / <code>Ctrl+V</code> 直接粘贴截图 / 外链）与<strong>随时修改已有公告</strong></p>
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap">
                ${isEditing ? `<span class="tag tag-self">✎ 正在修改公告</span>` : ''}
                <button class="btn-secondary small" id="btnGenRoundAnn">⚡ 从当前轮次曲池一键填充曲目通知</button>
              </div>
            </div>
            <div class="form-grid-2">
              <label class="field">
                <span>公告标题</span>
                <input type="text" id="annTitle" value="${esc(draft.title)}" placeholder="例如：R1 第一轮曲池公布（12.05 20:00 ~ 12.12 20:00）">
              </label>
              <label class="field">
                <span>轮次标签 & 置顶</span>
                <div style="display:flex;gap:8px;align-items:center">
                  <select id="annRoundTag" style="flex:1">
                    ${(() => {
                      const baseTags = [
                        ['R1', 'R1 第一轮'],
                        ['R2', 'R2 第二轮'],
                        ['R3', 'R3 第三轮'],
                        ['R4', 'R4 第四轮'],
                        ['全赛程', '全赛程公告'],
                        ['活动/解谜', '活动 / 解谜'],
                        ['重要通知', '重要通知']
                      ];
                      if (draft.roundTag && !baseTags.some(([v]) => v === draft.roundTag)) {
                        baseTags.push([draft.roundTag, draft.roundTag]);
                      }
                      return baseTags.map(([val, label]) => `<option value="${esc(val)}" ${draft.roundTag === val ? 'selected' : ''}>${esc(label)}</option>`).join('');
                    })()}
                  </select>
                  <label style="display:inline-flex;align-items:center;gap:4px;font-size:12.5px;white-space:nowrap">
                    <input type="checkbox" id="annPinned" ${draft.pinned ? 'checked' : ''}> 置顶
                  </label>
                </div>
              </label>
              <div class="field span-2">
                <span>公告正文（使用 <code>**加粗文字**</code> 可加粗，支持在输入框内直接 <kbd>Ctrl+V</kbd> 粘贴图片）</span>
                <div class="ann-toolbar">
                  <button type="button" class="btn-secondary small" id="btnAnnBold" title="加粗选中文字 (Ctrl+B)"><strong>B</strong> 加粗文字</button>
                  <label class="btn-secondary small file-btn" id="lblAnnUploadImg">
                    🖼️ 导入图片
                    <input type="file" id="annImageInput" accept="image/*" multiple hidden>
                  </label>
                  <button type="button" class="btn-ghost small" id="btnAnnImageUrl">🔗 插入图片链接</button>
                  <span class="sub" id="annImgProgress" style="margin-left:auto"></span>
                </div>
                <textarea id="annContent" rows="6" placeholder="粘贴本轮 8 首固定曲目、自选曲难度下限、截止时间或赛事通知…&#10;选中任意文字点上方「B 加粗文字」或按 Ctrl+B 即可加粗，直接 Ctrl+V 可粘贴海报/曲池截图。">${esc(draft.content)}</textarea>
              </div>
            </div>

            <div id="annDraftImagesWrap" class="ann-draft-images ${draft.images.length ? '' : 'hidden'}">
              ${draft.images.map((src, i) => `
                <div class="ann-draft-thumb">
                  <img src="${esc(src)}" alt="公告配图 ${i + 1}">
                  <div class="ann-thumb-ops">
                    ${i > 0 ? `<button type="button" class="btn-ghost small" data-move-img="${i}" data-dir="-1" title="左移">←</button>` : ''}
                    ${i < draft.images.length - 1 ? `<button type="button" class="btn-ghost small" data-move-img="${i}" data-dir="1" title="右移">→</button>` : ''}
                    <button type="button" class="btn-danger small" data-rm-draft-img="${i}" title="移除图片">✕</button>
                  </div>
                </div>`).join('')}
            </div>

            <div class="ann-live-preview" id="annLivePreviewWrap" style="${draft.content || draft.images.length ? '' : 'display:none'}">
              <div class="sub" style="margin-bottom:6px">首页实时效果预览（原图无裁剪）：</div>
              <div class="ann-body" id="annLivePreviewBody">${renderAnnouncementHtml(draft.content)}</div>
              ${draft.images.length ? `
                <div class="ann-gallery ${draft.images.length === 1 ? 'single' : ''}" style="margin-top:8px">
                  ${draft.images.map((src, i) => `
                    <div class="ann-img-card" style="cursor:default">
                      <img src="${esc(src)}" alt="原图预览 ${i + 1}">
                    </div>`).join('')}
                </div>` : ''}
            </div>

            <div class="btn-row">
              <button class="btn-primary" id="btnPublishAnn">${isEditing ? '💾 保存公告修改' : '📢 发布公告到首页'}</button>
              ${isEditing ? `<button type="button" class="btn-secondary" id="btnCancelEditAnn">取消修改</button>` : ''}
            </div>
          `;
        })()}

        ${announcements.length ? `
          <div class="pending-list" style="margin-top:14px">
            ${announcements.map((a, idx) => {
              const imgs = normalizeAnnouncementImages(a);
              const isCur = adminState.annDraft?.editingId === a.id;
              return `
                <div class="pending-row ${isCur ? 'editing-row' : ''}">
                  <div style="min-width:0;flex:1">
                    <span class="fi-round">${esc(a.roundTag || '通知')}</span>
                    ${a.pinned ? '<span class="tag tag-self">置顶</span>' : ''}
                    ${imgs.length ? `<span class="tag tag-web">🖼️ ${imgs.length} 张图</span>` : ''}
                    ${a.updatedAt ? '<span class="pill-muted" style="font-size:10.5px;padding:1px 7px">已修改</span>' : ''}
                    <strong>${esc(a.title)}</strong>
                    <div class="sub" style="margin-top:3px">${renderAnnouncementHtml(String(a.content || '').slice(0, 140))}${String(a.content || '').length > 140 ? '…' : ''}</div>
                  </div>
                  <div class="pending-actions">
                    <button class="btn-secondary small" data-edit-ann="${idx}">✎ 修改</button>
                    <button class="btn-ghost small" data-pin-ann="${idx}">${a.pinned ? '取消置顶' : '置顶'}</button>
                    <button class="btn-danger small" data-del-ann="${idx}">删除</button>
                  </div>
                </div>`;
            }).join('')}
          </div>` : `
          <div class="empty-state" style="margin-top:14px;padding:16px">
            当前首页展示系统默认赛程公告。
            <button type="button" class="btn-secondary small" id="btnLoadDefaultAnn" style="margin-left:8px">✎ 导入默认公告进行修改</button>
          </div>`}
      </section>

      <!-- Round Song Pools -->
      <section class="card">
        <div class="card-head">
          <div>
            <h3>轮次曲池配置（每轮 8 固定 + 1 组内自选）</h3>
            <p class="sub">自动对接官方 332 首 Phigros 定数库与官方曲绘；支持自选曲「仅下限 / 仅上限 / 上下限区间 / 不限」，保存后自动生成 1920×1200 高清曲目海报同步至公告！</p>
          </div>
        </div>
        ${[1, 2, 3, 4].map(rn => {
          const rDef = ROUND_DEFS.find(r => r.no === rn);
          const pool = tournament.roundPools?.[String(rn)] || { round: rn, selfPickMode: 'min', selfPickMinDiff: 16.1, selfPickMaxDiff: null, fixedCharts: [] };
          const sp = getSelfPickConstraint(pool);
          return `
            <details class="pool-details" ${rn === activeRound ? 'open' : ''}>
              <summary>${rDef.label} · ${rDef.modeCn}（×${rDef.multiplier} · ${rDef.timeRangeText}） — 已配置 ${(pool.fixedCharts || []).length}/8 首固定曲 · ${esc(sp.pillLabel)}</summary>
              <div class="pool-editor-body" data-pool-round="${rn}">
                <div class="pool-selfpick-bar">
                  <label class="field inline-field" style="margin-bottom:0">
                    <span>自选曲难度限制</span>
                    <select data-pool-spmode="${rn}">
                      <option value="min" ${sp.mode === 'min' ? 'selected' : ''}>仅限下限（≥）</option>
                      <option value="max" ${sp.mode === 'max' ? 'selected' : ''}>仅限上限（≤）</option>
                      <option value="range" ${sp.mode === 'range' ? 'selected' : ''}>同时限上下限（~）</option>
                      <option value="none" ${sp.mode === 'none' ? 'selected' : ''}>不限难度</option>
                    </select>
                  </label>
                  <label class="field inline-field" data-spmin-wrap="${rn}" style="margin-bottom:0;${sp.mode === 'min' || sp.mode === 'range' ? '' : 'display:none'}">
                    <span>下限 ≥</span>
                    <input type="number" step="0.1" min="1" max="20" style="width:82px" data-pool-mindiff="${rn}" value="${sp.min !== null ? sp.min.toFixed(1) : '16.1'}">
                  </label>
                  <label class="field inline-field" data-spmax-wrap="${rn}" style="margin-bottom:0;${sp.mode === 'max' || sp.mode === 'range' ? '' : 'display:none'}">
                    <span>上限 ≤</span>
                    <input type="number" step="0.1" min="1" max="20" style="width:82px" data-pool-maxdiff="${rn}" value="${sp.max !== null ? sp.max.toFixed(1) : '16.8'}">
                  </label>
                  <div style="margin-left:auto;display:flex;gap:6px;flex-wrap:wrap">
                    <button type="button" class="btn-secondary small" data-gen-poster-ann="${rn}">🎨 生成 ${rDef.label} 海报并同步公告</button>
                    <button type="button" class="btn-ghost small" data-dl-poster="${rn}">⬇ 下载高清 PNG</button>
                  </div>
                </div>
                <div class="fixed-slots-grid" style="margin-top:10px">
                  ${Array.from({ length: 8 }).map((_, si) => {
                    const fc = pool.fixedCharts?.[si] || { song: '', difficulty: 'IN', constant: '' };
                    return `
                      <div class="fixed-slot-row" data-slot="${si}">
                        <span class="mono muted">0${si + 1}</span>
                        <input type="text" list="adminSongList" data-sfield="song" value="${esc(fc.song)}" placeholder="固定曲目 ${si + 1}">
                        <select data-sfield="difficulty">
                          ${['EZ', 'HD', 'IN', 'AT'].map(d => `<option value="${d}" ${fc.difficulty === d ? 'selected' : ''}>${d}</option>`).join('')}
                        </select>
                        <input type="number" step="0.1" data-sfield="constant" value="${fc.constant !== '' && fc.constant !== undefined ? Number(fc.constant).toFixed(1) : ''}" placeholder="定数">
                      </div>`;
                  }).join('')}
                </div>
              </div>
            </details>`;
        }).join('')}
        <div class="btn-row wrap">
          <button class="btn-primary" id="btnSavePools">💾 保存曲池配置</button>
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:12.5px;color:var(--text-soft)">
            <input type="checkbox" id="chkAutoPosterOnSave" checked>
            保存后自动生成曲目一览海报图并同步到首页公告（替代文字曲目列表）
          </label>
          <span class="sub" id="poolPosterProgress"></span>
        </div>
      </section>

      <!-- 30 Player Accounts & 10 Teams -->
      <section class="card">
        <div class="card-head">
          <div>
            <h3>30 名选手个人账号与 10 组分组管理</h3>
            <p class="sub">每人独立登录账号（如 A1~J3），支持修改群昵称、Phi内昵称、参考 rks，以及一键批量重置 30 人密码导出 CSV</p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn-secondary small" id="btnBatchResetPwd">⚡ 批量随机重置 30 人密码并导出 CSV</button>
            <button class="btn-primary small" id="btnAddTeam">+ 新增三人小组</button>
          </div>
        </div>
        <div class="admin-teams-list">
          ${teams.map((t, ti) => `
            <div class="admin-team-box" data-team-idx="${ti}">
              <div class="atb-head">
                <input type="text" class="inp-sm" data-tfield="tag" value="${esc(t.tag)}" placeholder="简称">
                <input type="text" class="inp-md" data-tfield="name" value="${esc(t.name)}" placeholder="队伍名称">
                <button class="btn-danger small" data-del-team="${ti}">删除组</button>
              </div>
              <div class="atb-players">
                ${(t.players || []).map((p, pi) => `
                  <div class="atb-player-row" data-player-idx="${pi}">
                    <span class="mono muted">账号</span>
                    <input type="text" class="inp-sm mono" data-pfield="accountCode" value="${esc(p.accountCode || '')}" placeholder="A1">
                    <input type="text" class="span-grow" data-pfield="name" value="${esc(p.name)}" placeholder="群昵称">
                    <input type="text" class="span-grow" data-pfield="phiName" value="${esc(p.phiName || p.name)}" placeholder="Phi游戏内昵称">
                    <input type="number" step="0.01" data-pfield="initialRks" value="${Number(p.initialRks || 0).toFixed(2)}" placeholder="参考 rks">
                    <button type="button" class="btn-ghost small" data-reset-player-id="${esc(p.id)}" data-reset-player-label="${esc(p.accountCode)} · ${esc(p.name)}" title="单独重置该选手登录密码">🔑 重置密码</button>
                  </div>`).join('')}
              </div>
            </div>`).join('')}
        </div>
        <div class="btn-row">
          <button class="btn-primary" id="btnSaveTeams">保存分组与 30 人账号名单</button>
        </div>
      </section>

      <!-- Anti-F12 Story Archive & Puzzle Gate CMS -->
      ${renderAdminStorySection(adminState)}

      <!-- Backend & Export Settings -->
      <section class="card">
        <div class="card-head">
          <div>
            <h3>云端后端与导出工具</h3>
            <p class="sub">当前后端：<strong>${cfCfg.enabled ? `Cloudflare (${esc(cfCfg.apiUrl)})` : (sbCfg.enabled ? 'Supabase 云端实时库' : '本地模式')}</strong></p>
          </div>
        </div>
        <div class="btn-row wrap">
          <button class="btn-secondary" id="btnExportGraderCfg">导出本地批阅配置 grader/config.json</button>
          <button class="btn-ghost" id="btnExportJson">导出赛况 JSON 备份</button>
        </div>
        <details style="margin-top:12px">
          <summary class="sub" style="cursor:pointer">高级：修改云端连接配置（Supabase / Cloudflare）</summary>
          <div class="form-grid-2" style="margin-top:10px">
            <label class="field span-2">
              <span>Supabase Project URL</span>
              <input type="text" id="sbUrl" value="${esc(sbCfg.url)}">
            </label>
            <label class="field span-2">
              <span>Supabase Publishable / Anon Key</span>
              <input type="password" id="sbAnonKey" value="${esc(sbCfg.anonKey)}">
            </label>
            <label class="field span-2">
              <span>可选：Cloudflare Worker API 域名（留空则走 Supabase）</span>
              <input type="text" id="cfApiUrl" value="${esc(cfCfg.apiUrl)}" placeholder="https://api.你的域名.top">
            </label>
          </div>
          <div class="btn-row">
            <button class="btn-primary small" id="btnSaveBackend">保存并重连后端</button>
          </div>
        </details>
      </section>
    </div>
  `;

  // Audit filter & actions
  container.querySelector('#btnDedupeSubs')?.addEventListener('click', () => {
    if (!confirm(`检测到 ${dupCount} 条因连点或重传产生的历史重复曲目记录，确定一键清理冗余副本（保留最优/最新那条）吗？`)) return;
    callbacks.onAdminDedupeSubmissions?.();
  });
  container.querySelectorAll('[data-hc-filter]').forEach(btn => {
    btn.addEventListener('click', () => callbacks.onSetHandcamFilter(btn.dataset.hcFilter));
  });
  container.querySelectorAll('[data-watch-sub]').forEach(btn => {
    btn.addEventListener('click', () => callbacks.onWatchHandcam(btn.dataset.watchSub));
  });
  container.querySelectorAll('[data-set-hc-group]').forEach(btn => {
    btn.addEventListener('click', () => {
      const ids = btn.dataset.setHcGroup.split(',').filter(Boolean);
      callbacks.onAdminSetHandcamStatus(ids, btn.dataset.hcVal);
    });
  });

  // Admin Score Adjustment Center wiring
  const adjDraft = ensureAdjDraft(adminState, activeRound, teams);
  const rerenderAdmin = () => {
    renderAdmin(container, tournament, session, adminState, callbacks);
  };

  // Admin Manual Score Entry wiring
  const msDraft = ensureManualScoreDraft(adminState, activeRound, teams);
  const syncManualScoreFromDom = () => {
    const rEl = container.querySelector('#msRound');
    const pEl = container.querySelector('#msPlayer');
    const stEl = container.querySelector('#msStatus');
    const hcEl = container.querySelector('#msHandcamRaw');
    const ntEl = container.querySelector('#msNote');
    const rpEl = container.querySelector('#msReplaceExisting');
    if (rEl) msDraft.round = Number(rEl.value);
    if (pEl) msDraft.playerId = pEl.value;
    if (stEl) msDraft.handcamStatus = stEl.value;
    if (hcEl) msDraft.handcamRaw = hcEl.value;
    if (ntEl) msDraft.note = ntEl.value;
    if (rpEl) msDraft.replaceExisting = Boolean(rpEl.checked);
    container.querySelectorAll('#msItemsWrap .ms-item-row').forEach((row, idx) => {
      if (!msDraft.items[idx]) return;
      const sInp = row.querySelector('[data-ms-field="song"]');
      const dInp = row.querySelector('[data-ms-field="difficulty"]');
      const cInp = row.querySelector('[data-ms-field="constant"]');
      const scInp = row.querySelector('[data-ms-field="score"]');
      const aInp = row.querySelector('[data-ms-field="acc"]');
      if (sInp) msDraft.items[idx].song = sInp.value;
      if (dInp) msDraft.items[idx].difficulty = dInp.value;
      if (cInp) msDraft.items[idx].constant = cInp.value;
      if (scInp) msDraft.items[idx].score = scInp.value;
      if (aInp) msDraft.items[idx].acc = aInp.value;
    });
  };

  const updateManualScoreLivePreviews = () => {
    syncManualScoreFromDom();
    const rNo = Number(msDraft.round || activeRound || 1);
    const rDef = ROUND_DEFS.find(r => r.no === rNo) || ROUND_DEFS[0];
    const isCourse = rDef.mode === 'course';
    let sumRks = 0;
    let validCnt = 0;
    msDraft.items.forEach((it, idx) => {
      const pEl = container.querySelector(`[data-ms-row-preview="${idx}"]`);
      const c = Number(it.constant || 0);
      const rawScore = it.score !== '' && it.score !== null && it.score !== undefined ? Number(it.score) : null;
      const rawAcc = it.acc !== '' && it.acc !== null && it.acc !== undefined ? Number(it.acc) : null;
      let m = null;
      if (String(it.song || '').trim() && Number.isFinite(c) && c > 0) {
        if (isCourse && rawScore !== null && Number.isFinite(rawScore)) {
          m = computeEntryMetrics({
            mode: 'course',
            score: Math.round(Math.min(1000000, Math.max(0, rawScore))),
            constant: c,
            playerId: msDraft.playerId,
            round: rNo,
            song: it.song,
            difficulty: it.difficulty || 'IN',
            tournament
          });
        } else if (!isCourse && ((rawAcc !== null && Number.isFinite(rawAcc)) || (rawScore !== null && Number.isFinite(rawScore)))) {
          m = computeEntryMetrics({
            mode: 'normal',
            score: rawScore !== null && Number.isFinite(rawScore) ? Math.round(rawScore) : null,
            acc: rawAcc !== null && Number.isFinite(rawAcc) ? rawAcc : (rawScore / 1000000),
            constant: c,
            playerId: msDraft.playerId,
            round: rNo,
            song: it.song,
            difficulty: it.difficulty || 'IN',
            tournament
          });
        }
      }
      if (m) {
        sumRks += m.singleRks;
        validCnt++;
        if (pEl) pEl.innerHTML = `ACC ${(m.acc * 100).toFixed(2)}% · rks <strong>${m.singleRks.toFixed(4)}</strong>（+${(m.singleRks * rDef.multiplier).toFixed(2)}）`;
      } else if (pEl) {
        pEl.innerHTML = `<span class="muted">填写曲名、定数与${isCourse ? '课题分' : 'ACC'}自动算分</span>`;
      }
    });
    const totEl = container.querySelector('#msTotalPreview');
    if (totEl) {
      totEl.innerHTML = validCnt > 0
        ? `预计录入 <strong>${validCnt}</strong> 首 · 合计单曲 rks <strong class="mono">${sumRks.toFixed(4)}</strong> · ${rDef.label}（×${rDef.multiplier}）预计加分 <strong class="mono cyan-text">+${(sumRks * rDef.multiplier).toFixed(2)}</strong>`
        : `请填写至少 1 首曲目与成绩（支持直接点击上方 R${rNo} 固定曲池一键填入）。`;
    }
  };

  ['#msRound', '#msPlayer'].forEach(sel => {
    container.querySelector(sel)?.addEventListener('change', () => {
      syncManualScoreFromDom();
      rerenderAdmin();
    });
  });

  container.querySelectorAll('[data-ms-edit-sub]').forEach(btn => {
    btn.addEventListener('click', () => callbacks.onEditSubmission?.(btn.dataset.msEditSub));
  });
  container.querySelectorAll('[data-ms-del-sub]').forEach(btn => {
    btn.addEventListener('click', () => callbacks.onDeleteSubmission?.(btn.dataset.msDelSub));
  });

  container.querySelectorAll('[data-ms-quick-song]').forEach(btn => {
    btn.addEventListener('click', () => {
      syncManualScoreFromDom();
      const rNo = Number(msDraft.round || activeRound || 1);
      const fcList = (tournament.roundPools?.[String(rNo)]?.fixedCharts || []).filter(fc => fc && fc.song);
      const fc = fcList[Number(btn.dataset.msQuickSong)];
      if (!fc) return;
      const emptyIdx = msDraft.items.findIndex(it => !String(it.song || '').trim());
      const entry = {
        song: fc.song,
        difficulty: (fc.difficulty || 'IN').toUpperCase(),
        constant: fc.constant !== undefined && fc.constant !== '' ? Number(fc.constant).toFixed(1) : '',
        score: '',
        acc: ''
      };
      if (emptyIdx !== -1) {
        msDraft.items[emptyIdx] = { ...msDraft.items[emptyIdx], ...entry };
      } else if (msDraft.items.length < 3) {
        msDraft.items.push(entry);
      } else {
        msDraft.items[msDraft.items.length - 1] = { ...msDraft.items[msDraft.items.length - 1], ...entry };
      }
      rerenderAdmin();
    });
  });

  const msRoundNum = Number(msDraft.round || activeRound || 1);
  const msRoundFixedCharts = (tournament.roundPools?.[String(msRoundNum)]?.fixedCharts || []).filter(fc => fc && fc.song);

  container.querySelectorAll('#msItemsWrap .ms-item-row').forEach((row, idx) => {
    const sInp = row.querySelector('[data-ms-field="song"]');
    const dInp = row.querySelector('[data-ms-field="difficulty"]');
    const cInp = row.querySelector('[data-ms-field="constant"]');
    const pBtn = row.querySelector('[data-ms-song-picker]');

    attachSongCombobox(sInp, {
      roundNo: msRoundNum,
      fixedCharts: msRoundFixedCharts,
      getDifficulty: () => dInp?.value || 'IN',
      triggerBtn: pBtn,
      onSelect: (picked) => {
        if (sInp) sInp.value = picked.song;
        if (dInp && picked.difficulty) dInp.value = picked.difficulty;
        if (cInp && Number.isFinite(Number(picked.constant)) && Number(picked.constant) > 0) {
          cInp.value = Number(picked.constant).toFixed(1);
        }
        updateManualScoreLivePreviews();
      }
    });

    const autoFillChart = (updateDiff = false) => {
      const name = sInp?.value?.trim();
      if (!name) return;
      const m = matchSongInput(name, updateDiff ? '' : dInp?.value, msRoundFixedCharts);
      if (m) {
        if (updateDiff && dInp && m.difficulty) dInp.value = m.difficulty;
        const chosenDiff = dInp?.value || m.difficulty || 'IN';
        const exactConst = m.allDiffs?.[chosenDiff] ?? m.constant;
        if (exactConst && cInp) cInp.value = Number(exactConst).toFixed(1);
      }
      updateManualScoreLivePreviews();
    };
    sInp?.addEventListener('change', () => autoFillChart(true));
    sInp?.addEventListener('blur', () => autoFillChart(false));
    dInp?.addEventListener('change', () => autoFillChart(false));
    row.querySelectorAll('input, select').forEach(el => {
      el.addEventListener('input', updateManualScoreLivePreviews);
    });
  });

  container.querySelector('#btnMsAddRow')?.addEventListener('click', () => {
    syncManualScoreFromDom();
    if (msDraft.items.length < 3) {
      msDraft.items.push({ song: '', difficulty: 'IN', constant: '', score: '', acc: '' });
      rerenderAdmin();
    }
  });

  container.querySelectorAll('[data-ms-del-row]').forEach(btn => {
    btn.addEventListener('click', () => {
      syncManualScoreFromDom();
      const idx = Number(btn.dataset.msDelRow);
      if (msDraft.items.length > 1) {
        msDraft.items.splice(idx, 1);
        rerenderAdmin();
      }
    });
  });

  container.querySelector('#btnMsClearRows')?.addEventListener('click', () => {
    syncManualScoreFromDom();
    msDraft.items = [{ song: '', difficulty: 'IN', constant: '', score: '', acc: '' }];
    msDraft.handcamRaw = '';
    msDraft.note = '';
    msDraft.replaceExisting = false;
    rerenderAdmin();
  });

  container.querySelector('#btnAdminAddScores')?.addEventListener('click', async () => {
    syncManualScoreFromDom();
    const rNo = Number(msDraft.round || activeRound || 1);
    const rDef = ROUND_DEFS.find(r => r.no === rNo) || ROUND_DEFS[0];
    const isCourse = rDef.mode === 'course';
    if (!msDraft.playerId) return callbacks.onToast('请选择要录入成绩的选手', 'error');

    const cleanedItems = [];
    for (let i = 0; i < msDraft.items.length; i++) {
      const it = msDraft.items[i];
      const song = String(it.song || '').trim();
      const difficulty = String(it.difficulty || 'IN').toUpperCase();
      const constant = Number(it.constant || 0);
      const hasScore = it.score !== '' && it.score !== null && it.score !== undefined;
      const hasAcc = it.acc !== '' && it.acc !== null && it.acc !== undefined;
      if (!song && !hasScore && !hasAcc) continue;
      if (!song) return callbacks.onToast(`第 ${i + 1} 首请填写曲名`, 'error');
      if (!Number.isFinite(constant) || constant <= 0) return callbacks.onToast(`第 ${i + 1} 首《${song}》请填写有效定数`, 'error');
      if (isCourse) {
        const sc = Number(it.score);
        if (!hasScore || !Number.isFinite(sc) || sc < 0 || sc > 1000000) {
          return callbacks.onToast(`第 ${i + 1} 首《${song}》请填写有效的课题单曲分（0~1000000）`, 'error');
        }
        cleanedItems.push({ song, difficulty, constant: Number(constant.toFixed(1)), score: Math.round(sc) });
      } else {
        const ac = Number(it.acc);
        if (!hasAcc || !Number.isFinite(ac) || ac < 0 || ac > 100) {
          return callbacks.onToast(`第 ${i + 1} 首《${song}》请填写有效的 ACC 百分比（0~100）`, 'error');
        }
        const sc = hasScore && Number.isFinite(Number(it.score)) ? Math.round(Number(it.score)) : null;
        cleanedItems.push({ song, difficulty, constant: Number(constant.toFixed(1)), acc: ac, score: sc });
      }
    }
    if (!cleanedItems.length) {
      return callbacks.onToast('请至少填写 1 首完整曲目成绩', 'error');
    }

    msDraft.submitting = true;
    rerenderAdmin();
    try {
      const ok = await callbacks.onAdminAddScores?.({
        round: rNo,
        playerId: msDraft.playerId,
        items: cleanedItems,
        handcamStatus: msDraft.handcamStatus,
        handcamRaw: msDraft.handcamRaw.trim(),
        note: msDraft.note.trim(),
        replaceExisting: Boolean(msDraft.replaceExisting)
      });
      if (ok) {
        msDraft.items = [{ song: '', difficulty: 'IN', constant: '', score: '', acc: '' }];
        msDraft.handcamRaw = '';
        msDraft.note = '';
        msDraft.replaceExisting = false;
      }
    } finally {
      msDraft.submitting = false;
      rerenderAdmin();
    }
  });

  const syncAdjDraftFromDom = () => {
    const rEl = container.querySelector('#adjRound');
    const pEl = container.querySelector('#adjPlayer');
    const tEl = container.querySelector('#adjTeam');
    const sEl = container.querySelector('#adjSubmission');
    const msEl = container.querySelector('#adjManualSong');
    const mdEl = container.querySelector('#adjManualDiff');
    const fEl = container.querySelector('#adjFactor');
    const dEl = container.querySelector('#adjDelta');
    const rsEl = container.querySelector('#adjReason');
    if (rEl) adjDraft.round = Number(rEl.value);
    if (pEl) adjDraft.playerId = pEl.value;
    if (tEl) adjDraft.teamId = tEl.value;
    if (sEl) adjDraft.submissionId = sEl.value;
    if (msEl) adjDraft.manualSong = msEl.value;
    if (mdEl) adjDraft.manualDiff = mdEl.value;
    if (fEl) adjDraft.factorInput = fEl.value;
    if (dEl) adjDraft.deltaInput = dEl.value;
    if (rsEl) adjDraft.reason = rsEl.value;
  };

  container.querySelectorAll('[data-adj-scope]').forEach(btn => {
    btn.addEventListener('click', () => {
      syncAdjDraftFromDom();
      adjDraft.scope = btn.dataset.adjScope;
      adjDraft.editingId = null;
      rerenderAdmin();
    });
  });

  ['#adjRound', '#adjPlayer', '#adjTeam', '#adjSubmission', '#adjManualDiff'].forEach(sel => {
    container.querySelector(sel)?.addEventListener('change', () => {
      syncAdjDraftFromDom();
      rerenderAdmin();
    });
  });

  const updateAdjLivePreview = () => {
    syncAdjDraftFromDom();
    const previewEl = container.querySelector('#adjLivePreview');
    if (!previewEl) return;
    const fc = parseAdjustmentFactor(adjDraft.factorInput);
    const dv = Number(adjDraft.deltaInput || 0);
    const sm = ADJ_SCOPE_META[adjDraft.scope] || ADJ_SCOPE_META.chart;
    if (!fc.ok) {
      previewEl.innerHTML = `<span style="color:var(--rose)">⚠ ${esc(fc.error)}</span>`;
      return;
    }
    if (!Number.isFinite(dv)) {
      previewEl.innerHTML = `<span style="color:var(--rose)">⚠ 加减分请输入有效数值</span>`;
      return;
    }
    if (Math.abs(fc.factor - 1) <= 1e-9 && Math.abs(dv) <= 1e-9) {
      previewEl.innerHTML = `<span class="muted">请输入非 1 的自定义系数（如 <code>14.48/15.29</code> 或 <code>0.95</code>），或非 0 的加减分（如 <code>+0.5</code> / <code>-2</code>）。</span>`;
      return;
    }
    const formulaStr = formatAdjustmentFormula({ factor: fc.factor, factorExpr: fc.expr, delta: dv });
    if (adjDraft.scope === 'chart' && adjDraft.submissionId && adjDraft.submissionId !== '__manual__') {
      const targetSub = rawSubs.find(s => s.id === adjDraft.submissionId);
      if (targetSub) {
        const rd = ROUND_DEFS.find(r => r.no === Number(adjDraft.round));
        const m = computeEntryMetrics({
          mode: rd?.mode || targetSub.mode,
          score: targetSub.score,
          acc: targetSub.acc,
          constant: targetSub.constant,
          playerId: targetSub.playerId,
          tournament
        });
        const baseVal = m.rawSingleRks;
        const afterVal = Number(Math.max(0, baseVal * fc.factor + dv).toFixed(4));
        const diff = afterVal - baseVal;
        previewEl.innerHTML = `预览（《${esc(targetSub.song)}》）：原单曲 rks <strong>${baseVal.toFixed(4)}</strong> ${esc(formulaStr)} → <strong class="cyan-text">${afterVal.toFixed(4)}</strong>（Δ ${diff >= 0 ? '+' : ''}${diff.toFixed(4)}）`;
        return;
      }
    }
    previewEl.innerHTML = `生效公式：<strong>${esc(sm.unit)} ${esc(formulaStr)}</strong>（保存后立即实时重算全站积分榜）`;
  };

  container.querySelector('#adjFactor')?.addEventListener('input', updateAdjLivePreview);
  container.querySelector('#adjDelta')?.addEventListener('input', updateAdjLivePreview);
  container.querySelector('#adjManualSong')?.addEventListener('input', syncAdjDraftFromDom);
  container.querySelector('#adjReason')?.addEventListener('input', syncAdjDraftFromDom);

  const persistScoreAdjustments = async (nextAdjCfg, msg) => {
    const nextPools = { ...(tournament.roundPools || {}), _scoreAdjustments: nextAdjCfg };
    await callbacks.onAdminUpdateConfig({
      activeRound,
      roundPools: nextPools,
      antiCheatTokens: {},
      isDemo: false
    }, msg);
  };

  container.querySelector('#btnCancelEditAdj')?.addEventListener('click', () => {
    adjDraft.editingId = null;
    adjDraft.factorInput = '1';
    adjDraft.deltaInput = '0';
    adjDraft.reason = '';
    rerenderAdmin();
  });

  container.querySelector('#btnSaveScoreAdj')?.addEventListener('click', async () => {
    syncAdjDraftFromDom();
    const fc = parseAdjustmentFactor(adjDraft.factorInput);
    if (!fc.ok) return callbacks.onToast(fc.error, 'error');
    const dv = Number(adjDraft.deltaInput === '' ? 0 : adjDraft.deltaInput);
    if (!Number.isFinite(dv)) return callbacks.onToast('加减分请输入有效数值', 'error');
    if (Math.abs(fc.factor - 1) <= 1e-9 && Math.abs(dv) <= 1e-9) {
      return callbacks.onToast('系数不能为 1 且加减分不能同时为 0', 'error');
    }

    const newRule = {
      id: adjDraft.editingId || `adj-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      scope: adjDraft.scope,
      round: adjDraft.scope === 'player_all' ? null : Number(adjDraft.round),
      teamId: adjDraft.scope === 'team_round' ? adjDraft.teamId : null,
      playerId: ['chart', 'player_round', 'player_all'].includes(adjDraft.scope) ? adjDraft.playerId : null,
      submissionId: null,
      song: null,
      difficulty: null,
      factor: fc.factor,
      factorExpr: fc.expr,
      delta: dv,
      reason: String(adjDraft.reason || '').trim(),
      updatedAt: new Date().toISOString()
    };

    if (adjDraft.scope === 'chart') {
      if (adjDraft.submissionId && adjDraft.submissionId !== '__manual__') {
        const sub = rawSubs.find(s => s.id === adjDraft.submissionId);
        if (!sub) return callbacks.onToast('请选择有效的曲目成绩', 'error');
        newRule.submissionId = sub.id;
        newRule.song = sub.song;
        newRule.difficulty = sub.difficulty;
      } else {
        const ms = String(adjDraft.manualSong || '').trim();
        if (!ms) return callbacks.onToast('请填写要调整分数的曲名', 'error');
        newRule.song = ms;
        newRule.difficulty = adjDraft.manualDiff || null;
      }
    }

    const prevCfg = getScoreAdjustmentConfig(tournament);
    const nextRules = [...prevCfg.rules];
    const idx = nextRules.findIndex(r => r.id === newRule.id);
    if (idx !== -1) nextRules[idx] = newRule;
    else nextRules.unshift(newRule);

    adjDraft.editingId = null;
    adjDraft.factorInput = '1';
    adjDraft.deltaInput = '0';
    adjDraft.reason = '';
    await persistScoreAdjustments(
      { rules: nextRules, disabledBuiltins: prevCfg.disabledBuiltins },
      `已保存调分规则（${formatAdjustmentFormula(newRule)}），全站积分榜已即时生效！`
    );
  });

  container.querySelector('#btnToggleBuiltinH3')?.addEventListener('click', async () => {
    const prevCfg = getScoreAdjustmentConfig(tournament);
    const set = new Set(prevCfg.disabledBuiltins);
    if (set.has('builtin-h3-nerf')) set.delete('builtin-h3-nerf');
    else set.add('builtin-h3-nerf');
    await persistScoreAdjustments(
      { rules: prevCfg.rules, disabledBuiltins: [...set] },
      set.has('builtin-h3-nerf') ? '已停用内置 H3 削分规则' : '已恢复启用内置 H3 ×14.48/15.29 削分规则'
    );
  });

  container.querySelectorAll('[data-edit-adj]').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.editAdj;
      const rule = getScoreAdjustmentConfig(tournament).rules.find(r => r.id === id);
      if (!rule) return;
      adjDraft.editingId = rule.id;
      adjDraft.scope = rule.scope;
      if (rule.round) adjDraft.round = Number(rule.round);
      if (rule.teamId) adjDraft.teamId = rule.teamId;
      if (rule.playerId) adjDraft.playerId = rule.playerId;
      if (rule.scope === 'chart') {
        if (rule.submissionId && rawSubs.some(s => s.id === rule.submissionId)) {
          adjDraft.submissionId = rule.submissionId;
        } else {
          adjDraft.submissionId = '__manual__';
          adjDraft.manualSong = rule.song || '';
          adjDraft.manualDiff = rule.difficulty || '';
        }
      }
      adjDraft.factorInput = rule.factorExpr || String(rule.factor ?? 1);
      adjDraft.deltaInput = String(rule.delta ?? 0);
      adjDraft.reason = rule.reason || '';
      rerenderAdmin();
      container.querySelector('#adminScoreAdjSection')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });

  container.querySelectorAll('[data-del-adj]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.delAdj;
      if (!confirm('确定删除这条调分规则并恢复原始分数吗？')) return;
      const prevCfg = getScoreAdjustmentConfig(tournament);
      const nextRules = prevCfg.rules.filter(r => r.id !== id);
      if (adjDraft.editingId === id) adjDraft.editingId = null;
      await persistScoreAdjustments(
        { rules: nextRules, disabledBuiltins: prevCfg.disabledBuiltins },
        '已删除调分规则，积分榜已实时恢复！'
      );
    });
  });

  // Announcements (Create, Edit, Bold Formatting, Image Import, Pin Toggle, Delete)
  const draft = ensureAnnDraft(adminState, activeRound);
  const titleEl = container.querySelector('#annTitle');
  const tagEl = container.querySelector('#annRoundTag');
  const pinEl = container.querySelector('#annPinned');
  const contentEl = container.querySelector('#annContent');
  const previewWrap = container.querySelector('#annLivePreviewWrap');
  const previewBody = container.querySelector('#annLivePreviewBody');
  const imgProgressEl = container.querySelector('#annImgProgress');

  const syncDraftFromInputs = () => {
    draft.title = titleEl?.value || '';
    draft.roundTag = tagEl?.value || `R${activeRound}`;
    draft.pinned = Boolean(pinEl?.checked);
    draft.content = contentEl?.value || '';
    if (previewWrap && previewBody) {
      previewBody.innerHTML = renderAnnouncementHtml(draft.content);
      previewWrap.style.display = (draft.content.trim() || draft.images.length) ? 'block' : 'none';
    }
  };

  titleEl?.addEventListener('input', syncDraftFromInputs);
  tagEl?.addEventListener('change', syncDraftFromInputs);
  pinEl?.addEventListener('change', syncDraftFromInputs);
  contentEl?.addEventListener('input', syncDraftFromInputs);

  const resetAnnDraft = () => {
    adminState.annDraft = {
      editingId: null,
      title: '',
      roundTag: `R${activeRound}`,
      pinned: true,
      content: '',
      images: []
    };
  };

  const importImageFiles = async files => {
    const imgFiles = [...(files || [])].filter(f => f && /^image\//i.test(f.type));
    if (!imgFiles.length) return;
    syncDraftFromInputs();
    if (imgProgressEl) imgProgressEl.textContent = `正在导入 ${imgFiles.length} 张原图…`;
    for (let i = 0; i < imgFiles.length; i++) {
      try {
        if (imgProgressEl) imgProgressEl.textContent = `正在导入原图 (${i + 1}/${imgFiles.length})…`;
        // Strictly preserve the exact original image bytes & resolution (zero downscaling, zero JPEG re-encoding)
        const raw = await fileToDataUrl(imgFiles[i]);
        let finalUrl = null;
        if (callbacks.onUploadAnnouncementImage) {
          try {
            finalUrl = await callbacks.onUploadAnnouncementImage(raw);
          } catch (_) {
            finalUrl = null;
          }
        }
        if (!finalUrl) {
          // Keep exact original image untouched even if Edge Function hasn't been redeployed yet
          finalUrl = raw;
        }
        draft.images.push(finalUrl);
      } catch (err) {
        callbacks.onToast(`原图导入失败：${err.message || err}`, 'error');
      }
    }
    if (imgProgressEl) imgProgressEl.textContent = '';
    rerenderAdmin();
  };

  container.querySelector('#btnAnnBold')?.addEventListener('click', () => {
    if (!contentEl) return;
    toggleBoldSelection(contentEl);
    syncDraftFromInputs();
  });

  contentEl?.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      toggleBoldSelection(contentEl);
      syncDraftFromInputs();
    }
  });

  contentEl?.addEventListener('paste', e => {
    const items = e.clipboardData?.items || [];
    const pastedImages = [];
    for (const item of items) {
      if (item.type && item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) pastedImages.push(f);
      }
    }
    if (pastedImages.length) {
      e.preventDefault();
      importImageFiles(pastedImages);
    }
  });

  container.querySelector('#annImageInput')?.addEventListener('change', e => {
    importImageFiles(e.target.files);
    e.target.value = '';
  });

  container.querySelector('#btnAnnImageUrl')?.addEventListener('click', () => {
    syncDraftFromInputs();
    const u = prompt('请粘贴外部图片直链（需以 https:// 开头）：');
    if (!u) return;
    const trimmed = u.trim();
    if (!/^https?:\/\/.+/i.test(trimmed)) {
      return callbacks.onToast('请输入以 http:// 或 https:// 开头的有效图片链接', 'error');
    }
    draft.images.push(trimmed);
    rerenderAdmin();
  });

  container.querySelectorAll('[data-rm-draft-img]').forEach(btn => {
    btn.addEventListener('click', () => {
      syncDraftFromInputs();
      draft.images.splice(Number(btn.dataset.rmDraftImg), 1);
      rerenderAdmin();
    });
  });

  container.querySelectorAll('[data-move-img]').forEach(btn => {
    btn.addEventListener('click', () => {
      syncDraftFromInputs();
      const i = Number(btn.dataset.moveImg);
      const j = i + Number(btn.dataset.dir);
      if (j < 0 || j >= draft.images.length) return;
      [draft.images[i], draft.images[j]] = [draft.images[j], draft.images[i]];
      rerenderAdmin();
    });
  });

  async function buildAndUploadRoundPoster(rn, poolObj, progressSetter) {
    const poster = await generateRoundPoolPoster(rn, poolObj, progressSetter);
    let finalUrl = null;
    if (callbacks.onUploadAnnouncementImage) {
      try {
        if (progressSetter) progressSetter(`正在上传 R${rn} 海报图（${poster.sizeKB}KB）…`);
        finalUrl = await callbacks.onUploadAnnouncementImage(poster.dataUrl);
      } catch (_) {
        finalUrl = null;
      }
    }
    if (!finalUrl) finalUrl = poster.dataUrl;
    return { ...poster, url: finalUrl };
  }

  function buildPosterAnnouncementEntry(rn, poolObj, imageUrl, existingEntry = null) {
    const rDef = ROUND_DEFS.find(r => r.no === Number(rn));
    const sp = getSelfPickConstraint(poolObj);
    const nowIso = new Date().toISOString();
    return {
      id: existingEntry?.id || `pool-poster-r${rn}`,
      roundTag: rDef.label,
      pinned: existingEntry ? Boolean(existingEntry.pinned) : true,
      title: `${rDef.label}（${rDef.cnTitle}）曲目一览与截稿通知`,
      content: [
        `**截止时间（UTC+8）：**${rDef.timeRangeText}（到点自动切换下一轮）`,
        `**赛制说明：**${rDef.modeCn}（**×${rDef.multiplier}**）· 8 首固定曲 + 1 首队内自选（**${sp.fullLabel}**）· 请通过「手元/屏元」窗口直接选择本地视频提交（**推荐录制手元**）。`,
        `**自选曲规则提醒：**前几轮作为自选曲的歌以后仍可能作为必选曲；**仅对选手本人而言**，之前任意轮打过的自选曲不能再次选作自选曲（组内其他队友仍可选，未打过自选曲的选手不受限制）。`
      ].join('\n'),
      images: [imageUrl],
      createdAt: existingEntry?.createdAt || nowIso,
      updatedAt: existingEntry ? nowIso : undefined
    };
  }

  container.querySelector('#btnGenRoundAnn')?.addEventListener('click', async () => {
    const rn = activeRound;
    const rDef = ROUND_DEFS.find(r => r.no === rn);
    const pool = tournament.roundPools?.[String(rn)] || { fixedCharts: [], selfPickMode: 'min', selfPickMinDiff: 16.1 };
    const sp = getSelfPickConstraint(pool);
    try {
      const res = await buildAndUploadRoundPoster(rn, pool, msg => {
        if (imgProgressEl) imgProgressEl.textContent = msg;
      });
      if (imgProgressEl) imgProgressEl.textContent = '';
      draft.title = `${rDef.label}（${rDef.cnTitle}）曲目一览与截稿通知`;
      draft.roundTag = rDef.label;
      draft.content = [
        `**截止时间（UTC+8）：**${rDef.timeRangeText}（到点自动切换下一轮）`,
        `**赛制说明：**${rDef.modeCn}（**×${rDef.multiplier}**）· 8 首固定曲 + 1 首队内自选（**${sp.fullLabel}**）· 请通过「手元/屏元」窗口直接选择本地视频提交（**推荐录制手元**）。`,
        `**自选曲规则提醒：**前几轮作为自选曲的歌以后仍可能作为必选曲；**仅对选手本人而言**，之前任意轮打过的自选曲不能再次选作自选曲（组内其他队友仍可选，未打过自选曲的选手不受限制）。`
      ].join('\n');
      draft.images = [res.url];
      callbacks.onToast(`已生成 ${rDef.label} 曲目一览海报（已匹配 ${res.loadedJackets}/8 张官方曲绘），核对后点击发布即可！`, 'success');
      rerenderAdmin();
    } catch (err) {
      if (imgProgressEl) imgProgressEl.textContent = '';
      callbacks.onToast(`生成曲目海报失败：${err.message || err}`, 'error');
    }
  });

  container.querySelector('#btnLoadDefaultAnn')?.addEventListener('click', () => {
    draft.editingId = null;
    draft.roundTag = '全赛程';
    draft.pinned = true;
    draft.title = 'Re：幻律杯 团体赛四轮截止时间（UTC+8）与提交须知';
    draft.content = [
      '**R1：**12.05 20:00 ~ 12.12 20:00（课题 ×11）',
      '**R2：**12.12 20:00 ~ 12.19 20:00（课题 ×13）',
      '**R3：**12.19 20:00 ~ 12.27 14:00（普通 ×15）',
      '**R4：**12.26 20:00 ~ 01.02 14:00（普通 ×17）',
      '各轮截止时间到达后系统自动切换至下一轮。请通过「上传成绩与手元/屏元」窗口提交（**推荐录制手元**），所有录像均需通过审核计入有效成绩。'
    ].join('\n');
    draft.images = [];
    rerenderAdmin();
  });

  container.querySelector('#btnCancelEditAnn')?.addEventListener('click', () => {
    resetAnnDraft();
    rerenderAdmin();
  });

  container.querySelector('#btnPublishAnn')?.addEventListener('click', async () => {
    syncDraftFromInputs();
    const title = draft.title.trim();
    const content = draft.content.trim();
    if (!title || (!content && !draft.images.length)) {
      return callbacks.onToast('请填写公告标题，以及正文或至少 1 张图片', 'error');
    }

    const nextPools = { ...(tournament.roundPools || {}) };
    const list = Array.isArray(nextPools._announcements) ? [...nextPools._announcements] : [];
    const nowIso = new Date().toISOString();

    if (draft.editingId) {
      const idx = list.findIndex(x => x.id === draft.editingId);
      if (idx !== -1) {
        list[idx] = {
          ...list[idx],
          roundTag: draft.roundTag,
          pinned: draft.pinned,
          title,
          content,
          images: [...draft.images],
          updatedAt: nowIso
        };
      } else {
        list.unshift({
          id: draft.editingId,
          roundTag: draft.roundTag,
          pinned: draft.pinned,
          title,
          content,
          images: [...draft.images],
          createdAt: nowIso
        });
      }
    } else {
      list.unshift({
        id: `ann-${Date.now()}`,
        roundTag: draft.roundTag,
        pinned: draft.pinned,
        title,
        content,
        images: [...draft.images],
        createdAt: nowIso
      });
    }

    nextPools._announcements = list;
    const wasEditing = Boolean(draft.editingId);
    resetAnnDraft();
    await callbacks.onAdminUpdateConfig({
      activeRound,
      roundPools: nextPools,
      antiCheatTokens: {},
      isDemo: false
    }, wasEditing ? '公告修改已保存并同步至首页！' : '公告已发布到首页！');
  });

  container.querySelectorAll('[data-edit-ann]').forEach(btn => {
    btn.addEventListener('click', () => {
      const a = announcements[Number(btn.dataset.editAnn)];
      if (!a) return;
      adminState.annDraft = {
        editingId: a.id || `ann-${Date.now()}`,
        title: a.title || '',
        roundTag: a.roundTag || `R${activeRound}`,
        pinned: Boolean(a.pinned),
        content: a.content || '',
        images: normalizeAnnouncementImages(a)
      };
      rerenderAdmin();
      container.querySelector('#adminAnnSection')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });

  container.querySelectorAll('[data-pin-ann]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.pinAnn);
      const nextPools = { ...(tournament.roundPools || {}) };
      const list = Array.isArray(nextPools._announcements) ? [...nextPools._announcements] : [];
      if (!list[idx]) return;
      list[idx] = { ...list[idx], pinned: !list[idx].pinned };
      nextPools._announcements = list;
      callbacks.onAdminUpdateConfig({
        activeRound,
        roundPools: nextPools,
        antiCheatTokens: {},
        isDemo: false
      }, list[idx].pinned ? '已置顶该公告' : '已取消置顶');
    });
  });

  container.querySelectorAll('[data-del-ann]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.delAnn);
      const target = announcements[idx];
      if (!confirm(`确定删除公告「${target?.title || ''}」吗？`)) return;
      const nextPools = { ...(tournament.roundPools || {}) };
      const list = Array.isArray(nextPools._announcements) ? [...nextPools._announcements] : [];
      const [removed] = list.splice(idx, 1);
      if (removed && adminState.annDraft?.editingId === removed.id) resetAnnDraft();
      nextPools._announcements = list;
      callbacks.onAdminUpdateConfig({
        activeRound,
        roundPools: nextPools,
        antiCheatTokens: {},
        isDemo: false
      }, '已删除该公告');
    });
  });

  // Backend & Export
  container.querySelector('#btnSaveBackend')?.addEventListener('click', () => {
    saveSupabaseConfig(container.querySelector('#sbUrl').value, container.querySelector('#sbAnonKey').value);
    saveCloudflareConfig(container.querySelector('#cfApiUrl').value);
    callbacks.onSupabaseConfigSaved();
  });

  container.querySelector('#btnExportGraderCfg')?.addEventListener('click', () => {
    const curSb = loadSupabaseConfig();
    const cfg = {
      mode: 'supabase',
      supabase_url: curSb.url || 'https://kbteereijkbzptoehjxv.supabase.co',
      supabase_function_path: curSb.functionPath || 'swift-handler/api',
      grader_secret: '请填入与 Supabase Secrets 一致的 GRADER_SECRET',
      local_tournament_json: '../data/tournament.json',
      local_videos_dir: './videos',
      contact_sheets_dir: './output_sheets',
      baselines_dir: './baselines',
      poll_interval_seconds: 30,
      vision_api: {
        base_url: 'https://generativelanguage.googleapis.com/v1beta/openai',
        model: 'gemini-4-hydrogen',
        api_key: vis.apiKey || '请填入你的 Gemini API Key (AIzaSy...)'
      },
      bilibili_cookies_file: ''
    };
    downloadBlob(JSON.stringify(cfg, null, 2), 'config.json', 'application/json');
    callbacks.onToast('已下载 grader/config.json！', 'success');
  });

  container.querySelector('#btnExportJson')?.addEventListener('click', () => {
    downloadBlob(JSON.stringify(tournament, null, 2), 'tournament.json', 'application/json');
  });

  container.querySelectorAll('[data-reset-player-id]').forEach(btn => {
    btn.addEventListener('click', () => {
      const pid = btn.dataset.resetPlayerId;
      const label = btn.dataset.resetPlayerLabel || pid;
      const pwd = prompt(`请输入要为「${label}」设置的新密码（至少 4 位）：`, 'phi2026');
      if (pwd === null) return;
      const trimmed = pwd.trim();
      if (trimmed.length < 4) {
        callbacks.onToast('新密码至少需要 4 位', 'error');
        return;
      }
      callbacks.onAdminResetPlayerPassword?.(pid, label, trimmed);
    });
  });

  // Batch reset passwords
  container.querySelector('#btnBatchResetPwd')?.addEventListener('click', async () => {
    if (!confirm('确定为全部 30 名选手重新生成随机 6 位初始密码并导出 CSV 分发清单吗？')) return;
    const creds = await callbacks.onBatchResetPasswords();
    if (creds && creds.length) {
      const csv = '\uFEFF账号,选手昵称,小组,初始密码\n' +
        creds.map(c => `${c.accountCode},${c.name},${c.teamId},${c.password}`).join('\n');
      downloadBlob(csv, 'ReMRC_30人账号密码分发清单.csv', 'text/csv;charset=utf-8');
    }
  });

  // Teams & Roster
  container.querySelector('#btnAddTeam')?.addEventListener('click', () => {
    const idx = teams.length + 1;
    const tid = `team-${Date.now()}`;
    teams.push({
      id: tid, tag: `G${idx}`, name: `第 ${idx} 组`, sortOrder: idx,
      players: [1, 2, 3].map(n => ({ id: `${tid}-p${n}`, accountCode: `G${idx}_${n}`, name: `选手 ${idx}-${n}`, phiName: `选手 ${idx}-${n}`, initialRks: 15.50 }))
    });
    callbacks.onAdminSaveRoster(teams);
  });

  container.querySelectorAll('[data-del-team]').forEach(btn => {
    btn.addEventListener('click', () => {
      teams.splice(Number(btn.dataset.delTeam), 1);
      callbacks.onAdminSaveRoster(teams);
    });
  });

  container.querySelector('#btnSaveTeams')?.addEventListener('click', () => {
    container.querySelectorAll('.admin-team-box').forEach(box => {
      const ti = Number(box.dataset.teamIdx);
      const t = teams[ti];
      if (!t) return;
      t.tag = box.querySelector('[data-tfield="tag"]').value.trim() || `G${ti + 1}`;
      t.name = box.querySelector('[data-tfield="name"]').value.trim() || `第 ${ti + 1} 组`;
      box.querySelectorAll('.atb-player-row').forEach(pr => {
        const pi = Number(pr.dataset.playerIdx);
        const p = t.players[pi];
        if (!p) return;
        p.accountCode = pr.querySelector('[data-pfield="accountCode"]').value.trim().toUpperCase() || p.accountCode;
        p.name = pr.querySelector('[data-pfield="name"]').value.trim() || p.name;
        p.phiName = pr.querySelector('[data-pfield="phiName"]')?.value.trim() || p.name;
        p.initialRks = Number(pr.querySelector('[data-pfield="initialRks"]').value) || 15.5;
      });
    });
    callbacks.onAdminSaveRoster(teams);
  });

  // Pool editor: self-pick mode toggle, autocomplete, single-round poster generate/download & save
  const poolProgressEl = container.querySelector('#poolPosterProgress');

  const readPoolFromDom = body => {
    const rn = body.dataset.poolRound;
    const rDef = ROUND_DEFS.find(r => r.no === Number(rn));
    const spMode = body.querySelector(`[data-pool-spmode="${rn}"]`)?.value || 'min';
    const rawMin = body.querySelector(`[data-pool-mindiff="${rn}"]`)?.value;
    const rawMax = body.querySelector(`[data-pool-maxdiff="${rn}"]`)?.value;
    const minDiff = (spMode === 'min' || spMode === 'range') && rawMin !== '' && Number.isFinite(Number(rawMin)) ? Number(rawMin) : null;
    const maxDiff = (spMode === 'max' || spMode === 'range') && rawMax !== '' && Number.isFinite(Number(rawMax)) ? Number(rawMax) : null;
    const fixedCharts = [];
    body.querySelectorAll('.fixed-slot-row').forEach((row, idx) => {
      const song = row.querySelector('[data-sfield="song"]').value.trim();
      const difficulty = row.querySelector('[data-sfield="difficulty"]').value;
      const constant = Number(row.querySelector('[data-sfield="constant"]').value);
      if (song) {
        const hit = matchPhigrosChart(song, difficulty);
        fixedCharts.push({
          slot: idx + 1,
          songId: hit?.songId || null,
          composer: hit?.composer || null,
          song: hit?.song || song,
          difficulty: hit?.difficulty || difficulty,
          constant: Number.isFinite(constant) && constant > 0 ? constant : (hit?.constant || 15.0)
        });
      }
    });
    return {
      round: Number(rn),
      mode: rDef.mode,
      multiplier: rDef.multiplier,
      selfPickMode: spMode,
      selfPickMinDiff: minDiff,
      selfPickMaxDiff: maxDiff,
      fixedCharts
    };
  };

  container.querySelectorAll('[data-pool-spmode]').forEach(sel => {
    sel.addEventListener('change', () => {
      const rn = sel.dataset.poolSpmode;
      const mode = sel.value;
      const minW = container.querySelector(`[data-spmin-wrap="${rn}"]`);
      const maxW = container.querySelector(`[data-spmax-wrap="${rn}"]`);
      if (minW) minW.style.display = (mode === 'min' || mode === 'range') ? '' : 'none';
      if (maxW) maxW.style.display = (mode === 'max' || mode === 'range') ? '' : 'none';
    });
  });

  container.querySelectorAll('.fixed-slot-row').forEach(row => {
    const songInp = row.querySelector('[data-sfield="song"]');
    const diffSel = row.querySelector('[data-sfield="difficulty"]');
    const constInp = row.querySelector('[data-sfield="constant"]');
    const autofill = () => {
      const hit = matchPhigrosChart(songInp.value.trim(), diffSel.value);
      if (hit) {
        songInp.value = hit.song;
        diffSel.value = hit.difficulty;
        constInp.value = Number(hit.constant).toFixed(1);
      }
    };
    songInp.addEventListener('change', autofill);
    diffSel.addEventListener('change', autofill);
  });

  const upsertPosterAnnouncement = (annList, rn, poolObj, imageUrl) => {
    const tag = `R${rn}`;
    const idx = annList.findIndex(a =>
      a.id === `pool-poster-r${rn}` ||
      (a.roundTag === tag && /曲目/.test(String(a.title || '')))
    );
    const entry = buildPosterAnnouncementEntry(rn, poolObj, imageUrl, idx !== -1 ? annList[idx] : null);
    if (idx !== -1) annList[idx] = entry;
    else annList.unshift(entry);
  };

  container.querySelectorAll('[data-gen-poster-ann]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const rn = Number(btn.dataset.genPosterAnn);
      const body = container.querySelector(`.pool-editor-body[data-pool-round="${rn}"]`);
      if (!body) return;
      const poolObj = readPoolFromDom(body);
      if (!poolObj.fixedCharts.length) {
        return callbacks.onToast(`请先为 R${rn} 填入至少 1 首固定曲目再生成海报`, 'error');
      }
      btn.disabled = true;
      try {
        const res = await buildAndUploadRoundPoster(rn, poolObj, msg => {
          if (poolProgressEl) poolProgressEl.textContent = msg;
        });
        const nextPools = { ...(tournament.roundPools || {}) };
        nextPools[String(rn)] = poolObj;
        const annList = Array.isArray(nextPools._announcements) ? [...nextPools._announcements] : [];
        upsertPosterAnnouncement(annList, rn, poolObj, res.url);
        nextPools._announcements = annList;
        if (poolProgressEl) poolProgressEl.textContent = '';
        await callbacks.onAdminUpdateConfig({
          activeRound,
          roundPools: nextPools,
          antiCheatTokens: {},
          isDemo: false
        }, `已保存 R${rn} 曲池并同步高清曲目海报到首页公告（含 ${res.loadedJackets}/8 张曲绘）！`);
      } catch (err) {
        if (poolProgressEl) poolProgressEl.textContent = '';
        callbacks.onToast(`生成海报失败：${err.message || err}`, 'error');
      } finally {
        btn.disabled = false;
      }
    });
  });

  container.querySelectorAll('[data-dl-poster]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const rn = Number(btn.dataset.dlPoster);
      const body = container.querySelector(`.pool-editor-body[data-pool-round="${rn}"]`);
      if (!body) return;
      const poolObj = readPoolFromDom(body);
      btn.disabled = true;
      try {
        const res = await generateRoundPoolPoster(rn, poolObj, msg => {
          if (poolProgressEl) poolProgressEl.textContent = msg;
        });
        if (poolProgressEl) poolProgressEl.textContent = '';
        const a = document.createElement('a');
        a.href = res.canvas.toDataURL('image/png');
        a.download = `ReMRC_R${rn}_曲目一览海报.png`;
        a.click();
        callbacks.onToast(`已下载 R${rn} 高清曲目海报 PNG（1920×1200）！`, 'success');
      } catch (err) {
        if (poolProgressEl) poolProgressEl.textContent = '';
        callbacks.onToast(`导出海报失败：${err.message || err}`, 'error');
      } finally {
        btn.disabled = false;
      }
    });
  });

  container.querySelector('#btnSavePools')?.addEventListener('click', async () => {
    const saveBtn = container.querySelector('#btnSavePools');
    const autoPoster = Boolean(container.querySelector('#chkAutoPosterOnSave')?.checked);
    const prevPools = tournament.roundPools || {};
    const nextPools = { ...prevPools };
    const changedRounds = [];

    container.querySelectorAll('.pool-editor-body').forEach(body => {
      const rn = body.dataset.poolRound;
      const poolObj = readPoolFromDom(body);
      const prevSig = JSON.stringify({
        m: prevPools[rn]?.selfPickMode || 'min',
        lo: prevPools[rn]?.selfPickMinDiff ?? null,
        hi: prevPools[rn]?.selfPickMaxDiff ?? null,
        fc: (prevPools[rn]?.fixedCharts || []).map(c => `${c.song}|${c.difficulty}|${c.constant}`)
      });
      const nextSig = JSON.stringify({
        m: poolObj.selfPickMode,
        lo: poolObj.selfPickMinDiff,
        hi: poolObj.selfPickMaxDiff,
        fc: poolObj.fixedCharts.map(c => `${c.song}|${c.difficulty}|${c.constant}`)
      });
      if (poolObj.fixedCharts.length && prevSig !== nextSig) {
        changedRounds.push(Number(rn));
      }
      nextPools[rn] = poolObj;
    });

    // If user clicked Save with auto-poster checked and no diff was detected, still refresh active round if it has songs and no poster yet
    if (autoPoster && !changedRounds.length && nextPools[String(activeRound)]?.fixedCharts?.length) {
      changedRounds.push(activeRound);
    }

    if (autoPoster && changedRounds.length) {
      if (saveBtn) saveBtn.disabled = true;
      try {
        const annList = Array.isArray(nextPools._announcements) ? [...nextPools._announcements] : [];
        for (const rn of changedRounds) {
          const res = await buildAndUploadRoundPoster(rn, nextPools[String(rn)], msg => {
            if (poolProgressEl) poolProgressEl.textContent = msg;
          });
          upsertPosterAnnouncement(annList, rn, nextPools[String(rn)], res.url);
        }
        nextPools._announcements = annList;
        if (poolProgressEl) poolProgressEl.textContent = '';
        await callbacks.onAdminUpdateConfig({
          activeRound,
          roundPools: nextPools,
          antiCheatTokens: {},
          isDemo: false
        }, `已保存曲池，并自动生成 ${changedRounds.map(r => `R${r}`).join(' / ')} 曲目一览海报同步到首页公告！`);
      } catch (err) {
        if (poolProgressEl) poolProgressEl.textContent = '';
        callbacks.onToast(`海报生成失败（曲池未丢失，可重试）：${err.message || err}`, 'error');
      } finally {
        if (saveBtn) saveBtn.disabled = false;
      }
      return;
    }

    callbacks.onAdminUpdateConfig({
      activeRound,
      roundPools: nextPools,
      antiCheatTokens: {},
      isDemo: false
    }, '已保存轮次曲池配置！');
  });

  // Wire Story Archive & Puzzle Gate CMS
  bindAdminStorySection(container, adminState, callbacks, rerenderAdmin);
}

function ensureStoryGraphState(adminState) {
  if (!adminState.storyGraph) {
    adminState.storyGraph = {
      viewChapter: 1, // 0 = all C1-C5, 1..5 = focus chapter
      mode: 'drag',   // 'drag' | 'connect'
      connectFromId: null,
      dirty: false,
    };
  }
  return adminState.storyGraph;
}

function computeEditorNodePos(chapters, viewChapter) {
  const STAGE_W = 820;
  const CX = STAGE_W / 2;
  const isAll = Number(viewChapter) === 0;
  const visibleChapters = isAll ? [1, 2, 3, 4, 5] : [Number(viewChapter)];
  const bandH = {};
  for (const r of visibleChapters) {
    const rChs = chapters.filter(c => Number(c.round || 1) === r);
    const maxPy = rChs.reduce((m, c) => Math.max(m, Number.isFinite(c.posY) ? c.posY : 0), 0);
    bandH[r] = Math.max(460, maxPy + 180);
  }
  const anchorYs = {};
  let cursor = 120;
  for (const r of [...visibleChapters].sort((a, b) => b - a)) {
    cursor += bandH[r];
    anchorYs[r] = cursor - 80;
  }
  const STAGE_H = cursor + 40;
  const anchorY = (r) => anchorYs[r] ?? 475;

  const anchorPos = new Map();
  for (const r of visibleChapters) {
    anchorPos.set(`anchor-${r}`, { id: `anchor-${r}`, round: r, x: CX, y: anchorY(r), theme: getRoundTheme(r) });
  }

  const nodePos = new Map();
  const visibleNodes = chapters.filter(c => visibleChapters.includes(Number(c.round || 1)));

  for (const r of visibleChapters) {
    const rChs = visibleNodes.filter(c => Number(c.round || 1) === r);
    const localIds = new Set(rChs.map(c => c.id));
    const depthMap = new Map();
    const getDepth = (ch, stack = new Set()) => {
      if (depthMap.has(ch.id)) return depthMap.get(ch.id);
      if (stack.has(ch.id)) return 0;
      stack.add(ch.id);
      let d = 0;
      for (const pid of (ch.parentIds || [])) {
        if (localIds.has(pid)) {
          const p = rChs.find(x => x.id === pid);
          if (p) d = Math.max(d, getDepth(p, stack) + 1);
        }
      }
      stack.delete(ch.id);
      depthMap.set(ch.id, d);
      return d;
    };
    const byDepth = new Map();
    let maxD = 0;
    for (const ch of rChs) {
      const d = getDepth(ch);
      maxD = Math.max(maxD, d);
      if (!byDepth.has(d)) byDepth.set(d, []);
      byDepth.get(d).push(ch);
    }

    const ay = anchorY(r);
    const waveX = [-120, 120, -105, 110, -120, 120];
    for (const ch of rChs) {
      const d = depthMap.get(ch.id) || 0;
      const sibs = byDepth.get(d) || [ch];
      const sIdx = sibs.indexOf(ch);
      let x, y;
      if (Number.isFinite(ch.posX) && Number.isFinite(ch.posY)) {
        x = Math.max(66, Math.min(STAGE_W - 66, CX + ch.posX));
        y = Math.max(46, Math.min(STAGE_H - 46, ay - ch.posY));
      } else {
        const frac = maxD === 0 ? 0.45 : (d / maxD);
        y = Math.round(ay - (105 + frac * (isAll ? 245 : 310)));
        if (sibs.length > 1) {
          const span = Math.min(480, (sibs.length - 1) * 165);
          x = Math.round(CX - span * 0.5 + (sIdx / (sibs.length - 1)) * span);
        } else {
          x = Math.round(CX + (rChs.length === 1 ? 0 : waveX[d % waveX.length]));
        }
      }
      nodePos.set(ch.id, { ch, x, y, anchorY: ay });
    }
  }

  return { STAGE_W, STAGE_H, CX, anchorPos, nodePos, visibleNodes };
}

function renderAdminStorySection(adminState) {
  const storyAdmin = adminState.storyAdmin || { loading: false, loaded: false, error: '', chapters: [], unlockStats: {} };
  const sDraft = ensureStoryDraft(adminState);
  const sg = ensureStoryGraphState(adminState);
  const chapters = storyAdmin.chapters || [];
  const lockLabels = {
    open: '✦ 公开（读完前置解锁）',
    puzzle: '🔐 密码解谜关卡',
    manual: '🔒 未解密封存'
  };

  const graph = computeEditorNodePos(chapters, sg.viewChapter);
  const wires = [];
  for (const [, np] of graph.nodePos) {
    const ch = np.ch;
    const parents = Array.isArray(ch.parentIds) && ch.parentIds.length ? ch.parentIds : [`anchor-${ch.round}`];
    for (const pid of parents) {
      const src = graph.anchorPos.get(pid) || graph.nodePos.get(pid);
      if (!src) continue;
      const midY = ((src.y + np.y) * 0.5).toFixed(1);
      const d = `M ${src.x} ${src.y} C ${src.x} ${midY}, ${np.x} ${midY}, ${np.x} ${np.y}`;
      wires.push({ fromId: pid, toId: ch.id, d, isGate: ch.lockMode === 'puzzle' });
    }
  }

  const editingNode = sDraft.editingId ? chapters.find(c => c.id === sDraft.editingId) : null;
  const draftParents = Array.isArray(sDraft.parentIds) && sDraft.parentIds.length
    ? sDraft.parentIds
    : [`anchor-${Number(sDraft.round || 1)}`];

  const parentLabel = (pid) => {
    if (pid.startsWith('anchor-')) {
      const r = Number(pid.replace('anchor-', '')) || 1;
      return `CH.${r} 平行四边形（${getRoundTheme(r).name}）`;
    }
    const found = chapters.find(c => c.id === pid);
    return found ? `${found.code} · ${found.title}` : pid;
  };

  return `
    <section class="card" id="adminStorySection">
      <div class="card-head">
        <div>
          <h3>📖 幻律档案 · 可视化星图编辑器（防 F12 服务端加密）</h3>
          <p class="sub">
            支持从任意章节平行四边形引出多条分支路线、合并汇聚与链式阅读解锁（需先读完前置文档才能进入下一个节点）。
            <strong>所有密码答案与未解锁正文仅存 Supabase 私有加密桶，F12 绝对不可见。</strong>
          </p>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button type="button" class="btn-secondary small" id="btnReloadAdminStory">↻ 同步云端</button>
          <button type="button" class="btn-ghost small" id="btnResetStoryUnlocks" title="清空所有玩家的阅读与解谜进度">🔄 重置全员进度</button>
        </div>
      </div>

      ${storyAdmin.loading && !storyAdmin.loaded ? `
        <div class="rec-note">正在加载服务端加密剧情库…</div>
      ` : storyAdmin.error ? `
        <div class="error-box" style="margin-bottom:12px">加载失败：${esc(storyAdmin.error)}</div>
      ` : `
        <!-- Visual Node-Graph Toolbar -->
        <div class="sg-toolbar">
          <div class="sg-tabs">
            <button type="button" class="btn-ghost small ${sg.viewChapter === 0 ? 'active-tab' : ''}" data-sg-ch="0">全部 (C1–C5)</button>
            ${[1, 2, 3, 4, 5].map(r => `
              <button type="button" class="btn-ghost small ${sg.viewChapter === r ? 'active-tab' : ''}" data-sg-ch="${r}">C${r} ${esc(getRoundTheme(r).name)}</button>
            `).join('')}
          </div>
          <div class="sg-actions">
            <button type="button" class="btn-secondary small ${sg.mode === 'drag' ? 'sg-mode-on' : ''}" id="btnSgModeDrag">✋ 拖拽排布</button>
            <button type="button" class="btn-secondary small ${sg.mode === 'connect' ? 'sg-mode-on' : ''}" id="btnSgModeConnect">🔗 连线 / 断线</button>
            <button type="button" class="btn-secondary small" id="btnSgAddFile">+ 新增文件</button>
            <button type="button" class="btn-secondary small" id="btnSgAddPuzzle">+ 新增密码关卡</button>
            <button type="button" class="btn-ghost small" id="btnSgAutoLayout">✨ 自动整理</button>
            <button type="button" class="btn-primary small" id="btnSgSaveGraph">
              💾 保存星图到云端${sg.dirty ? ' ●' : ''}
            </button>
          </div>
        </div>

        <div class="sg-status-bar mono">
          ${sg.mode === 'connect'
            ? (sg.connectFromId
              ? `<span style="color:#5eead4">🔗 已选起点：${esc(parentLabel(sg.connectFromId))} → 请点击任意目标文件节点建立/取消连线（点击已有连线可直接断开）</span>`
              : `<span>🔗 连线模式：先点击一个「章节平行四边形」或「文件节点」作为起点，再点击目标节点连线；点击任意连线可直接断开</span>`)
            : `<span>✋ 拖拽模式：拖动节点自定义分支/汇聚位置，点击节点在下方编辑正文与属性（自下而上推进：平行四边形 → 上游文件 → 下游文件）</span>`}
          ${sg.dirty ? `<span style="color:#fbbf24;margin-left:auto">● 有未保存的布局/连线更改</span>` : ''}
        </div>

        <!-- Interactive Visual Constellation Graph Canvas -->
        <div class="sg-canvas-wrap">
          <div class="sg-stage ${sg.mode === 'connect' ? 'mode-connect' : ''}" id="storyGraphStage" style="width:${graph.STAGE_W}px;height:${graph.STAGE_H}px">
            <svg class="sg-svg" width="${graph.STAGE_W}" height="${graph.STAGE_H}" viewBox="0 0 ${graph.STAGE_W} ${graph.STAGE_H}">
              <defs>
                <marker id="sgArrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
                  <path d="M 0 1 L 7 4 L 0 7 z" fill="rgba(125,211,252,0.85)" />
                </marker>
                <marker id="sgArrowGate" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
                  <path d="M 0 1 L 7 4 L 0 7 z" fill="rgba(251,191,36,0.9)" />
                </marker>
              </defs>
              ${wires.map(w => `
                <g class="sg-wire-group" data-wire-from="${esc(w.fromId)}" data-wire-to="${esc(w.toId)}">
                  <path d="${w.d}" class="sg-wire-hit" />
                  <path d="${w.d}" class="sg-wire ${w.isGate ? 'gate' : ''}" marker-end="url(#${w.isGate ? 'sgArrowGate' : 'sgArrow'})" />
                </g>
              `).join('')}
            </svg>

            <!-- Chapter Anchor Parallelograms -->
            ${[...graph.anchorPos.values()].map(a => `
              <div class="sg-anchor ${sg.connectFromId === a.id ? 'is-source' : ''}" data-sg-source="${esc(a.id)}" style="left:${a.x}px;top:${a.y}px;--na:${a.theme.accent}">
                <div class="sg-anchor-skew">
                  <div class="sg-anchor-inner">
                    <span class="mono" style="font-size:10px;opacity:0.78">${esc(a.theme.chapterLabel)}</span>
                    <strong>${esc(a.theme.name)}</strong>
                  </div>
                </div>
              </div>
            `).join('')}

            <!-- Draggable File / Puzzle Nodes -->
            ${[...graph.nodePos.values()].map(np => {
              const ch = np.ch;
              const isSel = sDraft.editingId === ch.id;
              const isSrc = sg.connectFromId === ch.id;
              const modeCls = ch.lockMode === 'puzzle' ? 'is-puzzle' : (ch.lockMode === 'manual' ? 'is-sealed' : 'is-open');
              return `
                <div class="sg-node ${modeCls} ${isSel ? 'is-selected' : ''} ${isSrc ? 'is-source' : ''}"
                     data-sg-node="${esc(ch.id)}"
                     data-sg-round="${ch.round}"
                     style="left:${np.x}px;top:${np.y}px">
                  <div class="sg-node-top mono">
                    <span>${ch.lockMode === 'puzzle' ? '◈' : (ch.lockMode === 'manual' ? '🔒' : '✦')} ${esc(ch.code)}</span>
                    <span class="sg-node-ch">C${ch.round}</span>
                  </div>
                  <div class="sg-node-title">${esc(ch.title)}</div>
                </div>
              `;
            }).join('')}
          </div>
        </div>

        <!-- Node Inspector & Content Editor -->
        <div class="card" style="background:var(--bg-subtle);margin:14px 0 0;padding:15px 16px">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:10px">
            <strong>${editingNode ? `✎ 正在编辑节点：${esc(sDraft.code)} · ${esc(sDraft.title)}` : '✦ 新建剧情文件 / 密码解谜关卡'}</strong>
            <div style="display:flex;gap:8px">
              ${editingNode ? `<button type="button" class="btn-danger small" id="btnDelCurrentStory">删除此节点</button>` : ''}
              ${editingNode ? `<button type="button" class="btn-ghost small" id="btnCancelStoryEdit">取消选中</button>` : ''}
            </div>
          </div>

          <div class="form-grid-2">
            <label class="field">
              <span>所属章节（与赛事轮次独立）</span>
              <select id="stEdRound">
                ${[1, 2, 3, 4, 5].map(r => {
                  const t = getRoundTheme(r);
                  return `<option value="${r}" ${Number(sDraft.round) === r ? 'selected' : ''}>Chapter ${r} · ${t.name}（故障 ${Math.round(t.glitch * 100)}%）</option>`;
                }).join('')}
              </select>
            </label>

            <label class="field">
              <span>解锁机制</span>
              <select id="stEdLockMode">
                <option value="open" ${sDraft.lockMode === 'open' ? 'selected' : ''}>✦ 公开（读完所有前置节点后自动解锁）</option>
                <option value="puzzle" ${sDraft.lockMode === 'puzzle' ? 'selected' : ''}>🔐 密码解谜关卡（读完前置后需输入正确密码解锁）</option>
                <option value="manual" ${sDraft.lockMode === 'manual' ? 'selected' : ''}>🔒 未解密封存（暂不开放正文）</option>
              </select>
            </label>

            <label class="field">
              <span>档案编号（如 FILE 01 / KEY 01）</span>
              <input type="text" id="stEdCode" value="${esc(sDraft.code)}" placeholder="FILE 01">
            </label>

            <label class="field">
              <span>自定义故障强度（选填 0~100%，留空则随章节曲线）</span>
              <input type="number" id="stEdGlitch" min="0" max="100" step="1" value="${esc(sDraft.glitchOverride)}" placeholder="留空自动">
            </label>

            <div class="field span-2">
              <span>前置连线（支持多路分支与多父节点汇聚；读完所有前置节点后解锁本节点）</span>
              <div class="sg-parent-chips">
                ${draftParents.map(pid => `
                  <span class="sg-chip mono">
                    ${esc(parentLabel(pid))}
                    ${draftParents.length > 1 ? `<button type="button" data-rm-parent="${esc(pid)}" title="断开此连线">×</button>` : ''}
                  </span>
                `).join('')}
                <select id="stAddParentSelect" style="width:auto;min-width:190px;padding:4px 8px;font-size:12px">
                  <option value="">+ 添加前置节点 / 章节起点…</option>
                  ${[1, 2, 3, 4, 5].map(r => `<option value="anchor-${r}">CH.${r} 平行四边形（${esc(getRoundTheme(r).name)}）</option>`).join('')}
                  ${chapters.filter(c => c.id !== sDraft.editingId).map(c => `<option value="${esc(c.id)}">C${c.round} · ${esc(c.code)} ${esc(c.title)}</option>`).join('')}
                </select>
              </div>
            </div>

            <label class="field span-2">
              <span>档案标题</span>
              <input type="text" id="stEdTitle" value="${esc(sDraft.title)}" placeholder="例如：瓦克大道的重影">
            </label>

            <label class="field span-2">
              <span>副标题 / 状态注记（选填）</span>
              <input type="text" id="stEdSubtitle" value="${esc(sDraft.subtitle)}" placeholder="例如：线索 01 · 实地目击口述">
            </label>

            ${sDraft.lockMode === 'puzzle' ? `
              <div class="span-2" style="padding:12px 14px;border-radius:12px;background:rgba(245,158,11,0.09);border:1px solid rgba(245,158,11,0.35)">
                <div style="font-weight:700;margin-bottom:8px;color:var(--gold)">🔐 服务端密码关卡配置（F12 绝对不可见）</div>
                <div class="form-grid-2">
                  <label class="field span-2">
                    <span>解谜题目 / 终端提示语</span>
                    <textarea id="stEdPuzzlePrompt" rows="2" placeholder="输入展示在密码弹窗中的题目…">${esc(sDraft.puzzlePrompt)}</textarea>
                  </label>
                  <label class="field span-2">
                    <span>折叠线索提示（选填）</span>
                    <input type="text" id="stEdPuzzleHint" value="${esc(sDraft.puzzleHint)}" placeholder="例如：留意前置档案中加粗的词">
                  </label>
                  <label class="field span-2">
                    <span>正确答案（多个可接受答案用 <code>|</code> 分隔，仅存服务端私有加密桶）</span>
                    <input type="text" id="stEdAnswers" class="mono" value="${esc(sDraft.acceptedAnswersText)}" placeholder="例如：MIRAGE|幻律">
                  </label>
                  <label class="field span-2" style="flex-direction:row;align-items:center;gap:8px">
                    <input type="checkbox" id="stEdCaseSensitive" ${sDraft.caseSensitive ? 'checked' : ''}>
                    <span>严格区分英文大小写</span>
                  </label>
                </div>
              </div>
            ` : ''}

            <label class="field span-2">
              <span>档案正文（支持 **加粗**、<code>&#96;代码标签&#96;</code>、||点击刮开涂黑||、~~故障抖动字~~、&gt; 日志引用）</span>
              <div class="ann-toolbar">
                <button type="button" class="btn-secondary small" id="btnStBold"><strong>B</strong> 加粗</button>
                <button type="button" class="btn-secondary small" id="btnStRedact">█ 涂黑遮罩</button>
                <button type="button" class="btn-secondary small" id="btnStGlitch">⚡ 故障字</button>
                <button type="button" class="btn-secondary small" id="btnStQuote">&gt; 日志块</button>
                <label class="btn-secondary small" style="cursor:pointer;margin:0">
                  🖼 插入附图
                  <input type="file" id="stImgInput" accept="image/*" style="display:none">
                </label>
                <span class="sub mono" id="stImgProgress"></span>
              </div>
              <textarea id="stEdContent" rows="7" placeholder="输入剧情正文…">${esc(sDraft.content)}</textarea>
            </label>
          </div>

          ${Array.isArray(sDraft.images) && sDraft.images.length ? `
            <div class="ann-draft-images" style="margin-bottom:10px">
              ${sDraft.images.map((img, i) => `
                <div class="ann-draft-thumb">
                  <img src="${esc(img.url)}" alt="附图 ${i + 1}">
                  <div class="ann-thumb-ops">
                    <span class="sub mono" style="font-size:11px">图 ${i + 1}</span>
                    <button type="button" class="btn-danger small" data-rm-st-img="${i}">删除</button>
                  </div>
                </div>
              `).join('')}
            </div>
          ` : ''}

          <div class="btn-row wrap" style="margin-top:12px">
            <button type="button" class="btn-primary" id="btnSaveStoryChapter">
              ${editingNode ? '💾 保存此节点并同步云端' : '✦ 添加节点并同步云端'}
            </button>
          </div>
        </div>
      `}
    </section>
  `;
}

function bindAdminStorySection(container, adminState, callbacks, rerenderAdmin) {
  const storyAdmin = adminState.storyAdmin || { loading: false, loaded: false, error: '', chapters: [], unlockStats: {} };
  const sDraft = ensureStoryDraft(adminState);
  const sg = ensureStoryGraphState(adminState);
  const chapters = storyAdmin.chapters || [];

  const selectChapterForEdit = (ch) => {
    adminState.storyDraft = {
      editingId: ch.id,
      round: Number(ch.round || 1),
      sortOrder: Number(ch.sortOrder || 1),
      parentIds: Array.isArray(ch.parentIds) && ch.parentIds.length ? [...ch.parentIds] : [`anchor-${ch.round || 1}`],
      posX: Number.isFinite(ch.posX) ? ch.posX : null,
      posY: Number.isFinite(ch.posY) ? ch.posY : null,
      hasEncryptedGate: Boolean(ch.hasEncryptedGate),
      glitchUi: Boolean(ch.glitchUi),
      gatesChapter: ch.gatesChapter ?? null,
      code: ch.code || '',
      title: ch.title || '',
      subtitle: ch.subtitle || '',
      lockMode: ch.lockMode === 'round' ? 'open' : (ch.lockMode || 'open'),
      puzzlePrompt: ch.puzzlePrompt || '',
      puzzleHint: ch.puzzleHint || '',
      acceptedAnswersText: (ch.acceptedAnswers || []).join(' | '),
      caseSensitive: Boolean(ch.caseSensitive),
      glitchOverride: ch.glitchOverride !== null && ch.glitchOverride !== undefined ? String(ch.glitchOverride) : '',
      content: ch.content || '',
      images: Array.isArray(ch.images) ? ch.images.map(x => ({ ...x })) : []
    };
  };

  const syncStoryDraftFromDom = () => {
    const rEl = container.querySelector('#stEdRound');
    const lmEl = container.querySelector('#stEdLockMode');
    const cdEl = container.querySelector('#stEdCode');
    const glEl = container.querySelector('#stEdGlitch');
    const tiEl = container.querySelector('#stEdTitle');
    const suEl = container.querySelector('#stEdSubtitle');
    const ppEl = container.querySelector('#stEdPuzzlePrompt');
    const phEl = container.querySelector('#stEdPuzzleHint');
    const anEl = container.querySelector('#stEdAnswers');
    const csEl = container.querySelector('#stEdCaseSensitive');
    const ctEl = container.querySelector('#stEdContent');
    if (rEl) sDraft.round = Number(rEl.value || 1);
    if (lmEl) sDraft.lockMode = lmEl.value || 'open';
    if (cdEl) sDraft.code = cdEl.value;
    if (glEl) sDraft.glitchOverride = glEl.value;
    if (tiEl) sDraft.title = tiEl.value;
    if (suEl) sDraft.subtitle = suEl.value;
    if (ppEl) sDraft.puzzlePrompt = ppEl.value;
    if (phEl) sDraft.puzzleHint = phEl.value;
    if (anEl) sDraft.acceptedAnswersText = anEl.value;
    if (csEl) sDraft.caseSensitive = Boolean(csEl.checked);
    if (ctEl) sDraft.content = ctEl.value;
  };

  // Cycle check so visual wiring never creates infinite loops
  const wouldCreateCycle = (fromId, toId) => {
    if (fromId === toId) return true;
    if (fromId.startsWith('anchor-')) return false;
    const seen = new Set([toId]);
    const stack = [fromId];
    while (stack.length) {
      const cur = stack.pop();
      if (seen.has(cur)) return true;
      const node = chapters.find(c => c.id === cur);
      if (node && Array.isArray(node.parentIds)) {
        for (const p of node.parentIds) {
          if (!p.startsWith('anchor-')) stack.push(p);
        }
      }
    }
    return false;
  };

  // Chapter filter tabs
  container.querySelectorAll('[data-sg-ch]').forEach(btn => {
    btn.addEventListener('click', () => {
      sg.viewChapter = Number(btn.dataset.sgCh);
      sg.connectFromId = null;
      rerenderAdmin();
    });
  });

  // Mode toggles
  container.querySelector('#btnSgModeDrag')?.addEventListener('click', () => {
    sg.mode = 'drag';
    sg.connectFromId = null;
    rerenderAdmin();
  });
  container.querySelector('#btnSgModeConnect')?.addEventListener('click', () => {
    sg.mode = 'connect';
    sg.connectFromId = null;
    rerenderAdmin();
  });

  // Quick spawn new File or Puzzle node directly in the visual graph
  const spawnNode = (lockMode) => {
    const chNo = sg.viewChapter > 0 ? sg.viewChapter : Number(sDraft.round || 1);
    const sameCh = chapters.filter(c => Number(c.round) === chNo);
    const parentId = (sDraft.editingId && chapters.some(c => c.id === sDraft.editingId && Number(c.round) === chNo))
      ? sDraft.editingId
      : `anchor-${chNo}`;
    const pNode = chapters.find(c => c.id === parentId);
    const nextNum = chapters.length + 1;
    const newId = `ch-r${chNo}-${Date.now().toString(36)}`;
    const newEntry = {
      id: newId,
      round: chNo,
      sortOrder: sameCh.length + 1,
      parentIds: [parentId],
      posX: pNode && Number.isFinite(pNode.posX) ? Math.min(240, pNode.posX + 95) : (sameCh.length % 2 === 0 ? -90 : 90),
      posY: pNode && Number.isFinite(pNode.posY) ? Math.min(400, pNode.posY + 105) : Math.min(390, 120 + sameCh.length * 80),
      code: lockMode === 'puzzle' ? `KEY ${String(nextNum).padStart(2, '0')}` : `FILE ${String(nextNum).padStart(2, '0')}`,
      title: lockMode === 'puzzle' ? '新建密码关卡' : '新建档案节点',
      subtitle: '',
      lockMode,
      puzzlePrompt: lockMode === 'puzzle' ? '请输入解密密钥…' : '',
      puzzleHint: '',
      acceptedAnswers: lockMode === 'puzzle' ? ['MIRAGE'] : [],
      caseSensitive: false,
      glitchOverride: null,
      content: '> [新档案正文]',
      images: [],
      updatedAt: new Date().toISOString(),
    };
    storyAdmin.chapters = [...chapters, newEntry];
    sg.dirty = true;
    selectChapterForEdit(newEntry);
    rerenderAdmin();
    container.querySelector('#stEdTitle')?.focus();
  };

  container.querySelector('#btnSgAddFile')?.addEventListener('click', () => spawnNode('open'));
  container.querySelector('#btnSgAddPuzzle')?.addEventListener('click', () => spawnNode('puzzle'));

  // Auto-layout clears custom posX/posY in current view
  container.querySelector('#btnSgAutoLayout')?.addEventListener('click', () => {
    for (const ch of storyAdmin.chapters) {
      if (sg.viewChapter === 0 || Number(ch.round) === sg.viewChapter) {
        ch.posX = null;
        ch.posY = null;
      }
    }
    sg.dirty = true;
    if (sDraft.editingId) {
      const cur = storyAdmin.chapters.find(c => c.id === sDraft.editingId);
      if (cur) { sDraft.posX = null; sDraft.posY = null; }
    }
    rerenderAdmin();
  });

  // Save entire graph to cloud
  container.querySelector('#btnSgSaveGraph')?.addEventListener('click', async () => {
    sg.dirty = false;
    await callbacks.onSaveAdminStory?.(storyAdmin.chapters, '已保存可视化星图布局与连线到云端！');
  });

  // Click any wire to disconnect it
  container.querySelectorAll('.sg-wire-group').forEach(g => {
    g.addEventListener('click', (e) => {
      e.stopPropagation();
      const fromId = g.dataset.wireFrom;
      const toId = g.dataset.wireTo;
      const target = storyAdmin.chapters.find(c => c.id === toId);
      if (!target) return;
      const cur = Array.isArray(target.parentIds) ? target.parentIds : [];
      const next = cur.filter(p => p !== fromId);
      if (!next.length) {
        callbacks.onToast?.('每个节点至少需要保留一条上游连线（可先连上新线再断开旧线）', 'info');
        return;
      }
      target.parentIds = next;
      sg.dirty = true;
      if (sDraft.editingId === toId) sDraft.parentIds = [...next];
      rerenderAdmin();
    });
  });

  // Anchor parallelogram click in Connect Mode
  container.querySelectorAll('.sg-anchor').forEach(el => {
    el.addEventListener('click', () => {
      if (sg.mode !== 'connect') return;
      const aid = el.dataset.sgSource;
      sg.connectFromId = sg.connectFromId === aid ? null : aid;
      rerenderAdmin();
    });
  });

  // Interactive Node Dragging + Connect Mode on #storyGraphStage
  const stageEl = container.querySelector('#storyGraphStage');
  const graphMeta = computeEditorNodePos(chapters, sg.viewChapter);

  container.querySelectorAll('.sg-node').forEach(nodeEl => {
    nodeEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const nid = nodeEl.dataset.sgNode;
      const ch = storyAdmin.chapters.find(c => c.id === nid);
      if (!ch) return;

      if (sg.mode === 'connect') {
        e.preventDefault();
        if (!sg.connectFromId) {
          sg.connectFromId = nid;
          rerenderAdmin();
          return;
        }
        if (sg.connectFromId === nid) {
          sg.connectFromId = null;
          rerenderAdmin();
          return;
        }
        const fromId = sg.connectFromId;
        const cur = Array.isArray(ch.parentIds) ? [...ch.parentIds] : [`anchor-${ch.round}`];
        if (cur.includes(fromId)) {
          if (cur.length > 1) {
            ch.parentIds = cur.filter(x => x !== fromId);
            sg.dirty = true;
          } else {
            callbacks.onToast?.('至少保留一条上游连线', 'info');
          }
        } else {
          if (wouldCreateCycle(fromId, nid)) {
            callbacks.onToast?.('不能形成循环连线！', 'error');
            return;
          }
          // If replacing default anchor when connecting from a node? Keep multi-parent! User can click old wire to delete.
          ch.parentIds = [...cur, fromId];
          sg.dirty = true;
        }
        if (sDraft.editingId === nid) sDraft.parentIds = [...ch.parentIds];
        sg.connectFromId = null;
        rerenderAdmin();
        return;
      }

      // Drag Mode
      e.preventDefault();
      const startX = e.clientX;
      const startY = e.clientY;
      const origLeft = parseFloat(nodeEl.style.left) || graphMeta.CX;
      const origTop = parseFloat(nodeEl.style.top) || 200;
      const meta = graphMeta.nodePos.get(nid);
      const ay = meta ? meta.anchorY : 475;
      let moved = false;

      const onMove = (ev) => {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (Math.hypot(dx, dy) > 5) moved = true;
        if (!moved) return;
        const nx = Math.max(66, Math.min(graphMeta.STAGE_W - 66, origLeft + dx));
        const ny = Math.max(46, Math.min(graphMeta.STAGE_H - 46, origTop + dy));
        nodeEl.style.left = `${nx}px`;
        nodeEl.style.top = `${ny}px`;
        ch.posX = Math.round(nx - graphMeta.CX);
        ch.posY = Math.round(ay - ny);
        if (sDraft.editingId === nid) {
          sDraft.posX = ch.posX;
          sDraft.posY = ch.posY;
        }
        // Live-update SVG wires attached to this node!
        if (stageEl) {
          stageEl.querySelectorAll('.sg-wire-group').forEach(wg => {
            const fid = wg.dataset.wireFrom;
            const tid = wg.dataset.wireTo;
            if (fid !== nid && tid !== nid) return;
            const getPt = (id) => {
              if (id === nid) return { x: nx, y: ny };
              if (id.startsWith('anchor-')) return graphMeta.anchorPos.get(id);
              const el2 = stageEl.querySelector(`.sg-node[data-sg-node="${CSS.escape(id)}"]`);
              return el2 ? { x: parseFloat(el2.style.left), y: parseFloat(el2.style.top) } : null;
            };
            const p1 = getPt(fid);
            const p2 = getPt(tid);
            if (!p1 || !p2) return;
            const midY = ((p1.y + p2.y) * 0.5).toFixed(1);
            const d = `M ${p1.x} ${p1.y} C ${p1.x} ${midY}, ${p2.x} ${midY}, ${p2.x} ${p2.y}`;
            wg.querySelectorAll('path').forEach(p => p.setAttribute('d', d));
          });
        }
      };

      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        if (moved) {
          sg.dirty = true;
          rerenderAdmin();
        } else {
          selectChapterForEdit(ch);
          rerenderAdmin();
        }
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });
  });

  // Inspector parent chips add/remove
  container.querySelectorAll('[data-rm-parent]').forEach(btn => {
    btn.addEventListener('click', () => {
      syncStoryDraftFromDom();
      const rm = btn.dataset.rmParent;
      const cur = Array.isArray(sDraft.parentIds) ? sDraft.parentIds : [];
      if (cur.length <= 1) return;
      sDraft.parentIds = cur.filter(x => x !== rm);
      if (sDraft.editingId) {
        const ch = storyAdmin.chapters.find(c => c.id === sDraft.editingId);
        if (ch) { ch.parentIds = [...sDraft.parentIds]; sg.dirty = true; }
      }
      rerenderAdmin();
    });
  });

  container.querySelector('#stAddParentSelect')?.addEventListener('change', (e) => {
    const val = e.target.value;
    if (!val) return;
    syncStoryDraftFromDom();
    if (sDraft.editingId && wouldCreateCycle(val, sDraft.editingId)) {
      callbacks.onToast?.('不能形成循环连线！', 'error');
      e.target.value = '';
      return;
    }
    const cur = Array.isArray(sDraft.parentIds) && sDraft.parentIds.length
      ? [...sDraft.parentIds]
      : [`anchor-${Number(sDraft.round || 1)}`];
    if (!cur.includes(val)) cur.push(val);
    sDraft.parentIds = cur;
    if (sDraft.editingId) {
      const ch = storyAdmin.chapters.find(c => c.id === sDraft.editingId);
      if (ch) { ch.parentIds = [...cur]; sg.dirty = true; }
    }
    rerenderAdmin();
  });

  container.querySelector('#btnReloadAdminStory')?.addEventListener('click', () => {
    sg.dirty = false;
    callbacks.onLoadAdminStory?.(true);
  });

  container.querySelector('#btnResetStoryUnlocks')?.addEventListener('click', async () => {
    if (!confirm('确定清空所有玩家的剧情阅读与解谜进度（含你本地浏览器缓存）吗？')) return;
    await callbacks.onResetStoryUnlocks?.();
  });

  container.querySelector('#btnCancelStoryEdit')?.addEventListener('click', () => {
    adminState.storyDraft = null;
    rerenderAdmin();
  });

  container.querySelector('#btnDelCurrentStory')?.addEventListener('click', async () => {
    const id = sDraft.editingId;
    if (!id || !confirm('确定删除当前选中的剧情节点吗？')) return;
    const next = (storyAdmin.chapters || []).filter(c => c.id !== id).map(c => ({
      ...c,
      parentIds: (c.parentIds || []).filter(p => p !== id),
    }));
    adminState.storyDraft = null;
    sg.dirty = false;
    await callbacks.onSaveAdminStory?.(next, '已删除剧情节点并同步云端！');
  });

  container.querySelector('#stEdLockMode')?.addEventListener('change', () => {
    syncStoryDraftFromDom();
    rerenderAdmin();
  });

  const contentTa = container.querySelector('#stEdContent');
  container.querySelector('#btnStBold')?.addEventListener('click', () => {
    if (!contentTa) return;
    wrapTextareaSelection(contentTa, '**', '**', '加粗文本');
    syncStoryDraftFromDom();
  });
  container.querySelector('#btnStRedact')?.addEventListener('click', () => {
    if (!contentTa) return;
    wrapTextareaSelection(contentTa, '||', '||', '被涂黑的隐秘信息');
    syncStoryDraftFromDom();
  });
  container.querySelector('#btnStGlitch')?.addEventListener('click', () => {
    if (!contentTa) return;
    wrapTextareaSelection(contentTa, '~~', '~~', '正在崩坏的文字');
    syncStoryDraftFromDom();
  });
  container.querySelector('#btnStQuote')?.addEventListener('click', () => {
    if (!contentTa) return;
    wrapTextareaSelection(contentTa, '> ', '', '[观测日志] ');
    syncStoryDraftFromDom();
  });

  container.querySelector('#stImgInput')?.addEventListener('change', async e => {
    const file = e.target.files?.[0];
    if (!file) return;
    syncStoryDraftFromDom();
    const prog = container.querySelector('#stImgProgress');
    if (prog) prog.textContent = '正在上传附图…';
    try {
      const raw = await fileToDataUrl(file);
      let finalUrl = null;
      if (callbacks.onUploadAnnouncementImage) {
        finalUrl = await callbacks.onUploadAnnouncementImage(raw);
      }
      sDraft.images = [...(sDraft.images || []), { url: finalUrl || raw, caption: '' }];
      if (prog) prog.textContent = '';
      rerenderAdmin();
    } catch (err) {
      if (prog) prog.textContent = '';
      callbacks.onToast?.(`附图上传失败：${err.message || err}`, 'error');
    }
  });

  container.querySelectorAll('[data-rm-st-img]').forEach(btn => {
    btn.addEventListener('click', () => {
      syncStoryDraftFromDom();
      sDraft.images.splice(Number(btn.dataset.rmStImg), 1);
      rerenderAdmin();
    });
  });

  container.querySelector('#btnSaveStoryChapter')?.addEventListener('click', async () => {
    syncStoryDraftFromDom();
    const title = String(sDraft.title || '').trim();
    if (!title) return callbacks.onToast?.('请填写档案标题', 'error');

    const answers = String(sDraft.acceptedAnswersText || '')
      .split(/[|\n,，]/)
      .map(s => s.trim())
      .filter(Boolean);
    if (sDraft.lockMode === 'puzzle' && !answers.length && !sDraft.hasEncryptedGate) {
      return callbacks.onToast?.('密码解谜关卡至少需要填写 1 个正确答案', 'error');
    }

    const goStr = String(sDraft.glitchOverride ?? '').trim();
    const glitchOverride = goStr === '' ? null : Math.max(0, Math.min(100, Number(goStr)));

    const list = [...(storyAdmin.chapters || [])];
    const isEdit = Boolean(sDraft.editingId);
    const sameRoundMax = list
      .filter(c => Number(c.round) === Number(sDraft.round))
      .reduce((m, c) => Math.max(m, Number(c.sortOrder || 0)), 0);

    const parentIds = Array.isArray(sDraft.parentIds) && sDraft.parentIds.length
      ? [...new Set(sDraft.parentIds)]
      : [`anchor-${Number(sDraft.round || 1)}`];

    const entry = {
      id: isEdit ? sDraft.editingId : `ch-r${sDraft.round}-${Date.now().toString(36)}`,
      round: Number(sDraft.round || 1),
      sortOrder: isEdit ? Number(sDraft.sortOrder || sameRoundMax + 1) : (sameRoundMax + 1),
      parentIds,
      posX: Number.isFinite(sDraft.posX) ? sDraft.posX : null,
      posY: Number.isFinite(sDraft.posY) ? sDraft.posY : null,
      glitchUi: Boolean(sDraft.glitchUi),
      gatesChapter: sDraft.gatesChapter ?? null,
      hasEncryptedGate: Boolean(sDraft.hasEncryptedGate && !answers.length),
      code: String(sDraft.code || `FILE ${list.length + 1}`).trim(),
      title,
      subtitle: String(sDraft.subtitle || '').trim(),
      lockMode: sDraft.lockMode || 'open',
      puzzlePrompt: sDraft.lockMode === 'puzzle' ? String(sDraft.puzzlePrompt || '').trim() : '',
      puzzleHint: sDraft.lockMode === 'puzzle' ? String(sDraft.puzzleHint || '').trim() : '',
      acceptedAnswers: sDraft.lockMode === 'puzzle' ? answers : [],
      caseSensitive: Boolean(sDraft.caseSensitive),
      glitchOverride: Number.isFinite(glitchOverride) ? glitchOverride : null,
      content: String(sDraft.content || ''),
      images: Array.isArray(sDraft.images) ? sDraft.images : [],
      updatedAt: new Date().toISOString()
    };

    const idx = list.findIndex(c => c.id === entry.id);
    if (idx !== -1) list[idx] = entry;
    else list.push(entry);

    sg.dirty = false;
    selectChapterForEdit(entry);
    await callbacks.onSaveAdminStory?.(
      list,
      entry.lockMode === 'puzzle'
        ? `已保存密码关卡「${entry.code} · ${entry.title}」（答案仅存服务端私有加密桶，F12 不可见）！`
        : `已保存节点「${entry.code} · ${entry.title}」并同步至幻律档案库！`
    );
  });
}

function downloadBlob(content, filename, type) {
  const blob = new Blob([content], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
