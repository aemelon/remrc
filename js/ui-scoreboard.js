/**
 * Live Scoreboard Renderer
 * - Automatic UTC+8 Round DDL Countdown & Auto-Switching (R1..R4)
 * - Announcements & Round Song Notifications Board
 * - 10-Team / 30-Player Iridescent Glass Cards + Individual Contribution
 * - Grouped Video Submission Feed (3 songs sharing 1 video = 1 unified entry!)
 */

import {
  ROUND_DEFS, getCourseBadgeTier, getNormalRank, getSelfPickConstraint,
  getScheduleStatus, getRoundWindowState, formatCountdown, groupSubmissionsByVideo,
  renderAnnouncementHtml, normalizeAnnouncementImages, getPriorSelfPickSongs
} from './rules.js?v=20261219d';
import { getHandcamStatusBadge } from './video-helper.js?v=20261220a';

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtScore(n) {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return '—';
  return String(Math.round(Number(n))).padStart(7, '0');
}

function fmtAcc(acc01) {
  if (acc01 === null || acc01 === undefined || !Number.isFinite(Number(acc01))) return '—';
  return `${(Number(acc01) * 100).toFixed(2)}%`;
}

function fmtTime(iso) {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    return d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
  } catch (_) {
    return iso;
  }
}

function diffClass(diff) {
  const d = String(diff || '').toUpperCase();
  if (d === 'AT') return 'diff-at';
  if (d === 'IN') return 'diff-in';
  if (d === 'HD') return 'diff-hd';
  return 'diff-ez';
}

function stripMarkdownPreview(text) {
  return String(text || '')
    .replace(/\*\*([^\n*]+)\*\*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function highlightKeywordInHtml(html, keyword) {
  const kw = String(keyword || '').trim();
  if (!kw) return html;
  const escapedKw = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(${escapedKw})`, 'gi');
  // Only replace inside text segments outside HTML tags so tags/attributes are never broken
  return html.replace(/(<[^>]+>)|([^<]+)/g, (m, tag, text) => {
    if (tag) return tag;
    return text.replace(re, '<mark class="ann-hl">$1</mark>');
  });
}

export function getTournamentAnnouncements(tournament) {
  const saved = tournament.roundPools?._announcements;
  if (Array.isArray(saved) && saved.length > 0) {
    return [...saved].sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  }
  return [
    {
      id: 'default-schedule',
      roundTag: '全赛程',
      pinned: true,
      title: 'Re：幻律杯 团体赛四轮截止时间（UTC+8）与提交须知',
      content: '**R1：**12.05 20:00 ~ 12.12 20:00（课题 ×11）\n**R2：**12.12 20:00 ~ 12.19 20:00（课题 ×13）\n**R3：**12.19 20:00 ~ 12.26 20:00（普通 ×15）\n**R4：**12.26 20:00 ~ 01.01 20:00（普通 ×17）\n各轮截止时间到达后系统自动切换至下一轮。请通过「上传成绩与手元/屏元」窗口提交（**推荐录制手元**），所有录像均需通过审核计入有效成绩。',
      createdAt: '2026-12-05T12:00:00Z'
    }
  ];
}

export function renderScoreboard(container, tournament, standings, state, callbacks) {
  const selectedRound = state.selectedRound || 'all';
  const expandedTeamIds = state.expandedTeamIds || new Set();
  const currentUser = state.session?.user || null;

  const sched = getScheduleStatus();
  const activeRound = sched.activeRound;
  const activeDef = sched.roundDef;
  const isUrgent = sched.phase === 'active' && sched.remainingMs < 24 * 3600 * 1000;

  const teamSums = standings.teamResults.map(t => Number(t.totalInitialRks || 0)).filter(x => x > 0);
  const totalPlayers = standings.individualRanking.length || 30;
  const sumAllRks = teamSums.reduce((a, b) => a + b, 0);
  const avgPlayerRks = totalPlayers ? (sumAllRks / totalPlayers).toFixed(2) : '0.00';
  const avgTeamRks = teamSums.length ? (sumAllRks / teamSums.length).toFixed(2) : '0.00';

  const heroBannerHtml = `
    <section class="hero-banner">
      <div class="hero-left">
        <div class="hero-kicker">MIRAGE RHYTHM CUP · PHIGROS TEAM DIVISION</div>
        <h2 class="hero-title">Re：幻律杯 · 团体赛实时赛况 <small>${totalPlayers} 人 · ${standings.teamResults.length} 组 × 3 人</small></h2>
        <div class="ddl-bar ${isUrgent ? 'urgent' : ''}">
          <span class="ddl-badge">${sched.phase === 'active' ? `${activeDef.label} 进行中` : (sched.phase === 'upcoming' ? '即将开赛' : 'R1–R4 已截稿')}</span>
          <span class="ddl-label">${esc(sched.label)}：</span>
          <strong class="mono ddl-clock" data-ddl-clock>${sched.phase === 'ended' ? '已截止' : formatCountdown(sched.remainingMs)}</strong>
          <span class="ddl-range mono">UTC+8 · ${esc(activeDef.timeRangeText)}</span>
        </div>
      </div>
      <div class="hero-kpis">
        <div class="kpi-pill"><span class="kpi-k">人均 RKS</span><span class="kpi-v">${avgPlayerRks}</span></div>
        <div class="kpi-pill"><span class="kpi-k">队均 RKS 和</span><span class="kpi-v">${avgTeamRks}</span></div>
        <div class="kpi-pill"><span class="kpi-k">已交曲目</span><span class="kpi-v accent">${standings.totalVerifiedSubmissions} 曲</span></div>
        <div class="kpi-pill"><span class="kpi-k">当前轮次</span><span class="kpi-v">${activeDef.label} ×${activeDef.multiplier}</span></div>
      </div>
    </section>
  `;

  // Announcements & Round Song Notifications Board (Collapsible + Tag Filter + Keyword Search)
  const announcements = getTournamentAnnouncements(tournament).map((a, i) => ({
    ...a,
    _key: a.id || `ann-idx-${i}`,
    _tag: String(a.roundTag || '通知').trim() || '通知'
  }));
  if (!(state.expandedAnnIds instanceof Set)) {
    state.expandedAnnIds = new Set(announcements[0] ? [announcements[0]._key] : []);
  }
  const isAdmin = currentUser?.role === 'admin';
  const tagCounts = new Map();
  for (const a of announcements) {
    tagCounts.set(a._tag, (tagCounts.get(a._tag) || 0) + 1);
  }
  const tagOrder = ['R1', 'R2', 'R3', 'R4', '全赛程', '活动/解谜', '重要通知'];
  const allTags = [...tagCounts.keys()].sort((a, b) => {
    const ia = tagOrder.indexOf(a);
    const ib = tagOrder.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b, 'zh-CN');
  });
  if (state.annTag && state.annTag !== 'all' && !tagCounts.has(state.annTag)) {
    state.annTag = 'all';
  }

  const annHtml = `
    <section class="card ann-board">
      <div class="card-head ann-board-head">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <h3>📢 赛事公告与每轮曲目通知</h3>
          <span class="pill-cyan" id="annCountBadge">${announcements.length} 条通知</span>
        </div>
        <div class="ann-head-actions">
          <button type="button" class="btn-ghost small" id="btnToggleFoldAllAnn">全部折叠 ▴</button>
          ${isAdmin ? `<button type="button" class="btn-secondary small" id="btnHomeManageAnn">✎ 发布 / 管理公告</button>` : ''}
        </div>
      </div>

      <div class="ann-filter-bar">
        <div class="ann-search-wrap">
          <span class="ann-search-ic" aria-hidden="true">🔍</span>
          <input type="text" id="annSearchInput" value="${esc(state.annSearch || '')}" placeholder="搜索公告标题、正文或标签关键词…" autocomplete="off">
          <button type="button" class="ann-search-clear" id="btnClearAnnSearch" title="清空搜索" style="${state.annSearch ? '' : 'display:none'}">✕</button>
        </div>
        <div class="ann-tag-pills" id="annTagPills">
          <button type="button" class="ann-tag-pill ${(state.annTag || 'all') === 'all' ? 'active' : ''}" data-ann-filter-tag="all">全部 (${announcements.length})</button>
          ${allTags.map(tag => `
            <button type="button" class="ann-tag-pill ${state.annTag === tag ? 'active' : ''}" data-ann-filter-tag="${esc(tag)}">${esc(tag)} (${tagCounts.get(tag)})</button>
          `).join('')}
        </div>
      </div>

      <div class="ann-list" id="annListContainer"></div>
      <div id="annMoreWrap" style="margin-top:10px;text-align:center;display:none">
        <button type="button" class="btn-ghost small" id="btnToggleAllAnn"></button>
      </div>
    </section>
  `;

  const demoBanner = tournament.meta?.isDemo
    ? `<div class="banner-demo"><span class="pulse-dot"></span><div><strong>演示模式</strong> — ${esc(tournament.meta.demoNotice || '')}</div></div>`
    : '';

  const roundStripHtml = `
    <div class="round-strip">
      <button class="round-pill ${selectedRound === 'all' ? 'active' : ''}" data-round="all">
        <span class="rp-label">总榜</span>
        <span class="rp-meta">R1–R4 小计 · 10 组 30 人</span>
      </button>
      ${ROUND_DEFS.map(r => {
        if (r.sealed) {
          return `
            <div class="round-pill sealed" title="第 5 轮内容尚未公布（pending）">
              <span class="rp-label">${r.label}</span>
              <span class="rp-meta">×? · 待公布</span>
            </div>`;
        }
        const isActive = Number(selectedRound) === r.no;
        const winState = getRoundWindowState(r.no);
        const chip = winState === 'active'
          ? '<span class="live-chip">进行中</span>'
          : (winState === 'ended' ? '<span class="ended-chip">已截稿</span>' : '<span class="soon-chip">未开始</span>');
        return `
          <button class="round-pill ${isActive ? 'active' : ''}" data-round="${r.no}">
            <span class="rp-label">${r.label} <em>×${r.multiplier}</em>${chip}</span>
            <span class="rp-meta">${r.modeCn} · ${r.timeRangeText}</span>
          </button>`;
      }).join('')}
    </div>
  `;

  let poolHtml = '';
  if (selectedRound !== 'all') {
    const rDef = ROUND_DEFS.find(r => r.no === Number(selectedRound));
    const pool = tournament.roundPools?.[String(selectedRound)];
    const fixed = pool?.fixedCharts || [];
    const sp = getSelfPickConstraint(pool);
    const myPriorSelfMap = (Number(selectedRound) > 1 && currentUser?.role === 'player' && currentUser?.id)
      ? getPriorSelfPickSongs(tournament, Number(selectedRound), currentUser.id)
      : new Map();
    const myPriorSelfSongs = [...myPriorSelfMap.values()].map(arr => ({
      song: arr[0].song,
      rounds: [...new Set(arr.map(x => `R${x.round}`))].sort().join('/')
    }));
    poolHtml = `
      <section class="card pool-card">
        <div class="card-head">
          <div>
            <h3>${rDef.label} 曲池配置 · ${rDef.modeCn}（倍率 ×${rDef.multiplier}）</h3>
            <p class="sub">${rDef.note} · 每组 9 首（8 固定 + 1 自选），每人 3 首，组内不重复；选手本人不可重复自选自己前轮打过的自选曲（同队其他队友仍可选）</p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <span class="pill-cyan">${esc(sp.pillLabel)}</span>
            <span class="pill-muted mono">UTC+8 ${esc(rDef.timeRangeText)}</span>
          </div>
        </div>
        <div class="chart-matrix">
          ${Array.from({ length: 8 }).map((_, i) => {
            const c = fixed[i];
            if (!c) {
              return `<div class="matrix-cell empty"><span class="mc-idx">0${i + 1}</span><span class="mc-name">固定曲目待公布</span><span class="mc-diff">FIXED</span></div>`;
            }
            return `
              <div class="matrix-cell">
                <div class="mc-top">
                  <span class="mc-idx">0${i + 1}</span>
                  <span class="diff-pill ${diffClass(c.difficulty)}">${esc(c.difficulty)} ${Number(c.constant).toFixed(1)}</span>
                </div>
                <div class="mc-name" title="${esc(c.song)}">${esc(c.song)}</div>
              </div>`;
          }).join('')}
          <div class="matrix-cell self-pick">
            <div class="mc-top">
              <span class="mc-idx">09</span>
              <span class="diff-pill diff-self">${esc(sp.pillLabel)}</span>
            </div>
            <div class="mc-name">组内自选曲目（${esc(sp.fullLabel)}）</div>
            <div class="mc-sub">组内分配 · 本人不可复用自己前轮自选曲（队友可选）</div>
          </div>
        </div>
        ${myPriorSelfSongs.length ? `
          <div class="prior-selfpick-strip">
            <strong>你本人前轮打过的自选曲（仅你本人本轮不可再作自选，组内其他队友仍可选）：</strong>
            <span>${myPriorSelfSongs.map(x => `${esc(x.song)} <small class="mono muted">(${esc(x.rounds)})</small>`).join('、')}</span>
          </div>` : ''}
      </section>
    `;
  }

  const teamsSorted = [...standings.teamResults];
  if (selectedRound !== 'all') {
    teamsSorted.sort((a, b) => (b.rounds[selectedRound]?.roundScore || 0) - (a.rounds[selectedRound]?.roundScore || 0));
  }

  const teamCardsHtml = teamsSorted.length === 0
    ? `<div class="empty-state">尚未配置参赛队伍。</div>`
    : teamsSorted.map((tr, idx) => {
      const rank = idx + 1;
      const isExpanded = expandedTeamIds.has(tr.team.id);
      const focusScore = selectedRound === 'all' ? tr.subtotalScore : (tr.rounds[selectedRound]?.roundScore || 0);
      const focusCharts = selectedRound === 'all'
        ? `${tr.totalChartsCompleted} / 36 曲`
        : `${tr.rounds[selectedRound]?.chartCount || 0} / 9 曲`;
      const rWarnings = selectedRound === 'all'
        ? [1, 2, 3, 4].flatMap(n => tr.rounds[n]?.warnings || [])
        : (tr.rounds[selectedRound]?.warnings || []);

      const roundMiniBars = [1, 2, 3, 4].map(n => {
        const rd = tr.rounds[n];
        const hasRoundAdj = Array.isArray(rd.roundAdjustments) && rd.roundAdjustments.length > 0;
        const adjTip = hasRoundAdj
          ? `原分 ${Number(rd.baseRoundScore || 0).toFixed(2)} · ${rd.roundAdjustments.map(a => a.label).join('；')}`
          : '';
        return `
          <div class="r-mini ${Number(selectedRound) === n ? 'focus' : ''}" ${adjTip ? `title="${esc(adjTip)}"` : ''}>
            <span class="rm-k">R${n} <small>×${rd.multiplier}</small>${hasRoundAdj ? ' <em class="rm-adj">调分</em>' : ''}</span>
            <span class="rm-v">${rd.roundScore.toFixed(2)}</span>
            <span class="rm-c">${rd.chartCount}/9</span>
          </div>`;
      }).join('') + `
        <div class="r-mini sealed">
          <span class="rm-k">R5 <small>×?</small></span>
          <span class="rm-v">待公布</span>
          <span class="rm-c">SEALED</span>
        </div>`;

      const detailHtml = isExpanded ? renderTeamDetail(tr, selectedRound, currentUser) : '';

      return `
        <article class="team-card rank-${rank <= 3 ? rank : 'other'} ${isExpanded ? 'expanded' : ''}">
          <div class="team-row" data-toggle-team="${esc(tr.team.id)}">
            <div class="team-rank"><span class="rank-num">#${rank}</span></div>
            <div class="team-identity">
              <div class="team-title-line">
                <span class="team-tag">${esc(tr.team.tag || 'TEAM')}</span>
                <h4>${esc(tr.team.name)}</h4>
                <span class="avg-rks">队和 rks ${Number(tr.totalInitialRks || 0).toFixed(2)} · 均值 ${tr.avgInitialRks.toFixed(2)}</span>
                ${rWarnings.length ? `<span class="warn-badge" title="${esc(rWarnings.join('；'))}">⚠ ${rWarnings.length} 项提醒</span>` : ''}
              </div>
              <div class="team-members-inline">
                ${tr.playerBreakdown.map(pb => `
                  <span class="member-chip ${currentUser?.id === pb.player.id ? 'is-me' : ''}">
                    <span class="mono muted">${esc(pb.player.accountCode || '')}</span> ${esc(pb.player.name)}
                    <em>${selectedRound === 'all' ? pb.weightedContribution.toFixed(1) : (pb.byRound[selectedRound]?.weighted || 0).toFixed(1)}</em>
                  </span>`).join('')}
              </div>
            </div>
            <div class="team-rounds-grid">${roundMiniBars}</div>
            <div class="team-total">
              <div class="tt-label">${selectedRound === 'all' ? 'R1–R4 小计' : `R${selectedRound} 轮次分`}</div>
              <div class="tt-score">${focusScore.toFixed(2)}</div>
              <div class="tt-sub">${focusCharts} · <span class="expand-hint">${isExpanded ? '收起 ▲' : '明细 ▼'}</span></div>
            </div>
          </div>
          ${detailHtml}
        </article>
      `;
    }).join('');

  const indivHtml = standings.individualRanking.length === 0
    ? `<div class="empty-state">暂无个人贡献数据</div>`
    : `<div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>排名</th>
              <th>账号 / 选手</th>
              <th>所属小组</th>
              <th>参考 rks</th>
              <th>完赛曲数</th>
              <th>加权贡献总分</th>
              <th>队内占比</th>
            </tr>
          </thead>
          <tbody>
            ${standings.individualRanking.map(p => `
              <tr class="${currentUser?.id === p.player.id ? 'row-me' : ''}">
                <td class="mono">#${p.rank}</td>
                <td>
                  <span class="mono muted">${esc(p.player.accountCode || '')}</span> <strong>${esc(p.player.name)}</strong>
                  ${p.scoreModifier ? `<span class="tag tag-self" title="${esc(p.scoreModifier.label)}" style="margin-left:4px">${esc(p.scoreModifier.label)}</span>` : ''}
                  ${p.player.phiName && p.player.phiName !== p.player.name ? `<div class="sub" style="margin:0;font-size:11px">Phi · ${esc(p.player.phiName)}</div>` : ''}
                  <div class="mob-only-meta sub">${esc(p.teamName)} · 参考 rks ${Number(p.player.initialRks || 0).toFixed(2)}</div>
                </td>
                <td><span class="team-tag small">${esc(p.teamTag || '')}</span> ${esc(p.teamName)}</td>
                <td class="mono">${Number(p.player.initialRks || 0).toFixed(2)}</td>
                <td class="mono">${p.chartCount} 曲</td>
                <td class="mono cyan-text"><strong>${p.weightedContribution.toFixed(2)}</strong></td>
                <td class="mono">
                  <div class="share-bar-wrap">
                    <div class="share-bar" style="width:${Math.min(100, p.sharePct)}%"></div>
                    <span>${p.sharePct.toFixed(1)}%</span>
                  </div>
                </td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>`;

  // Grouped Live Feed (3 songs sharing 1 video -> 1 single clean feed card!)
  const teamMap = Object.fromEntries((tournament.teams || []).map(t => [t.id, t]));
  const playerMap = {};
  for (const t of (tournament.teams || [])) {
    for (const p of (t.players || [])) playerMap[p.id] = p;
  }
  const groupedFeed = groupSubmissionsByVideo(
    (tournament.submissions || []).filter(s => s.status !== 'rejected'),
    { tournament }
  ).slice(0, 15);

  const feedHtml = groupedFeed.length === 0
    ? `<div class="empty-state">暂无成绩提交记录。选手登录后可前往「上传成绩与手元/屏元」提交！</div>`
    : `<div class="feed-list">
        ${groupedFeed.map(g => {
          const team = teamMap[g.teamId];
          const player = playerMap[g.playerId];
          return `
            <div class="feed-item">
              <div class="fi-left">
                <span class="fi-round">R${g.round} · ${g.mode === 'course' ? `课题 ${g.items.length}曲` : `普通 ${g.items.length}曲`}</span>
                <strong>${esc(player?.accountCode || '')} ${esc(player?.name || g.playerId)}</strong>
                <span class="fi-team">${esc(team?.tag || '')}</span>
                ${g.scoreModifier ? `<span class="tag tag-self">${esc(g.scoreModifier.label)}</span>` : ''}
                ${getHandcamStatusBadge(g.handcamStatus, g.aiRiskScore)}
                ${(g.handcamUrl || g.handcamRaw)
                  ? `<button class="btn-watch-xs" data-watch-sub="${esc(g.primaryId)}">▶ 查看手元/屏元${g.aiReport ? ' & AI报告' : ''}</button>`
                  : ''}
              </div>
              <div class="fi-songs-stack">
                ${g.items.map(s => `
                  <div class="fi-song-line">
                    <span class="diff-pill ${diffClass(s.difficulty)}">${esc(s.difficulty)} ${Number(s.constant || 0).toFixed(1)}</span>
                    <span class="fi-song">${esc(s.song)}</span>
                    ${s.slotType === 'selfPick' ? '<span class="tag tag-self">自选</span>' : ''}
                    <span class="mono muted" style="margin-left:auto">${s.mode === 'course' ? fmtScore(s.score) : fmtAcc(s.acc)} · <strong class="cyan-text">${Number(s.singleRks).toFixed(4)}</strong></span>
                  </div>`).join('')}
              </div>
              <div class="fi-right mono">
                <span>合计 rks ${g.rksSum.toFixed(4)}</span>
                <span class="fi-weighted">+${g.weightedSum.toFixed(2)}</span>
                <span class="fi-time">${fmtTime(g.submittedAt)}</span>
              </div>
            </div>`;
        }).join('')}
      </div>`;

  container.innerHTML = `
    ${heroBannerHtml}
    ${annHtml}
    ${demoBanner}
    ${roundStripHtml}
    ${poolHtml}
    <section class="section-block">
      <div class="section-head">
        <h2>小组实时积分榜 <small>${selectedRound === 'all' ? 'R1–R4 阶段小计（R5 待公布）' : `第 ${selectedRound} 轮明细`}</small></h2>
        <div class="section-actions">
          <button class="btn-primary small" id="btnGoUpload">+ 上传成绩与手元/屏元</button>
          <button class="btn-ghost small" id="btnExpandAll">${expandedTeamIds.size === teamsSorted.length && teamsSorted.length > 0 ? '全部收起' : '展开全部小组'}</button>
        </div>
      </div>
      <div class="teams-list">${teamCardsHtml}</div>
    </section>

    <div class="two-col-grid">
      <section class="card">
        <div class="card-head">
          <div>
            <h3>个人贡献榜（30 人全榜单）</h3>
            <p class="sub">按单曲 rks × 轮次倍率累计（组内贡献越高个人奖品越丰厚 · 具体奖品待公布）</p>
          </div>
        </div>
        ${indivHtml}
      </section>
      <section class="card">
        <div class="card-head">
          <div>
            <h3>实时提交与录像核验动态</h3>
            <p class="sub">同一场多曲录像自动合并为 1 条展示，点击「▶ 查看手元/屏元」可直看视频与 AI 报告</p>
          </div>
        </div>
        ${feedHtml}
      </section>
    </div>

    <section class="card rules-footer-card">
      <div class="card-head">
        <h3>赛制速查与录像提交规范</h3>
        <span class="pill-muted">依据 remiracup-2026-intro</span>
      </div>
      <div class="rules-grid">
        <div class="rule-box">
          <div class="rb-k">计分公式</div>
          <div class="rb-v">
            课题模式（R1 ×11 / R2 ×13）：<code>acc = 单曲课题分 ÷ 1,000,000</code><br>
            普通模式（R3 ×15 / R4 ×17）：直接使用游戏结算 <code>acc</code><br>
            单曲 rks：<code>((acc×100 − 55) / 45)² × 谱面定数</code>（acc &lt; 70% 为 0）
          </div>
        </div>
        <div class="rule-box">
          <div class="rb-k">手元/屏元提交与 R3/R4 连打规范</div>
          <div class="rb-v">
            请通过「手元/屏元」窗口直接选择本地视频（<strong>推荐录制手元，支持 iOS HDR</strong>）：浏览器在内存中动态抽取<strong>不少于 12 帧</strong>关键节点图（涵盖<strong>进入曲目启动页、曲中随机、曲中暂停、结算画面</strong>），<strong>不保存也不上传原视频</strong>，自动测算曲间间隔并 AI 核验。<br>
            <strong>R3 / R4 连续录制要求：</strong>三首曲目必须连续打（顺序自定）；从当前曲目刚弹出结算画面至下一首刚进入曲目启动页间隔<strong>不可超过 90 秒</strong>；<strong>允许暂停，严禁曲中重开</strong>。也可选填 B 站公开链接或网盘链接留档。
          </div>
        </div>
        <div class="rule-box">
          <div class="rb-k">四轮截止时间（UTC+8）</div>
          <div class="rb-v">
            R1：12.05 20:00 ~ 12.12 20:00<br>
            R2：12.12 20:00 ~ 12.19 20:00<br>
            R3：12.19 20:00 ~ 12.26 20:00<br>
            R4：12.26 20:00 ~ 01.01 20:00（R5 待公布）
          </div>
        </div>
        <div class="rule-box">
          <div class="rb-k">自选曲跨轮规则</div>
          <div class="rb-v">
            每组每轮 8 首固定曲 + 1 首组内自选曲，全队 9 首互不重复。<br>
            <strong>跨轮说明：</strong>前轮自选曲以后仍可能作为必选曲；<strong>仅限本人维度</strong>——每位选手之前任意轮打过的自选曲，本人不可再选作自选曲（组内其他队友仍可选；此前未打过自选曲的选手不受限制）。
          </div>
        </div>
      </div>
    </section>
  `;

  container.querySelectorAll('.round-pill[data-round]').forEach(btn => {
    btn.addEventListener('click', () => {
      const val = btn.dataset.round;
      callbacks.onSelectRound(val === 'all' ? 'all' : Number(val));
    });
  });

  container.querySelectorAll('[data-toggle-team]').forEach(el => {
    el.addEventListener('click', () => callbacks.onToggleTeam(el.dataset.toggleTeam));
  });

  container.querySelector('#btnExpandAll')?.addEventListener('click', () => {
    callbacks.onToggleAllTeams(teamsSorted.map(t => t.team.id));
  });

  container.querySelector('#btnGoUpload')?.addEventListener('click', () => callbacks.onGoUpload());

  container.querySelector('#btnHomeManageAnn')?.addEventListener('click', () => {
    callbacks.onEditAnnouncement?.(null);
  });

  // In-place announcement filtering, collapsing, and IME-safe keyword search
  const annListEl = container.querySelector('#annListContainer');
  const annCountBadge = container.querySelector('#annCountBadge');
  const annSearchInput = container.querySelector('#annSearchInput');
  const btnClearAnnSearch = container.querySelector('#btnClearAnnSearch');
  const btnToggleFoldAllAnn = container.querySelector('#btnToggleFoldAllAnn');
  const annMoreWrap = container.querySelector('#annMoreWrap');
  const btnToggleAllAnn = container.querySelector('#btnToggleAllAnn');

  const getFilteredAnnouncements = () => {
    const tag = state.annTag || 'all';
    const kw = String(state.annSearch || '').trim().toLowerCase();
    return announcements.filter(a => {
      if (tag !== 'all' && a._tag !== tag) return false;
      if (!kw) return true;
      const hay = `${a.title || ''}\n${a.content || ''}\n${a._tag}`.toLowerCase();
      return hay.includes(kw);
    });
  };

  const renderAnnListInPlace = () => {
    if (!annListEl) return;
    const kw = String(state.annSearch || '').trim();
    const filtered = getFilteredAnnouncements();
    const isFiltering = (state.annTag && state.annTag !== 'all') || Boolean(kw);
    const showAll = Boolean(state.showAllAnnouncements) || isFiltering;
    const shown = showAll ? filtered : filtered.slice(0, 6);

    if (annCountBadge) {
      annCountBadge.textContent = isFiltering
        ? `匹配 ${filtered.length} / ${announcements.length} 条`
        : `${announcements.length} 条通知`;
    }
    if (btnClearAnnSearch) {
      btnClearAnnSearch.style.display = kw ? 'inline-flex' : 'none';
    }

    const anyExpanded = shown.some(a => state.expandedAnnIds.has(a._key));
    if (btnToggleFoldAllAnn) {
      btnToggleFoldAllAnn.textContent = anyExpanded ? '全部折叠 ▴' : '全部展开 ▾';
      btnToggleFoldAllAnn.style.display = shown.length ? 'inline-flex' : 'none';
    }

    if (annMoreWrap && btnToggleAllAnn) {
      if (!isFiltering && filtered.length > 6) {
        annMoreWrap.style.display = 'block';
        btnToggleAllAnn.textContent = showAll ? '收起历史公告' : `展开全部 ${filtered.length} 条公告`;
      } else {
        annMoreWrap.style.display = 'none';
      }
    }

    if (!shown.length) {
      annListEl.innerHTML = `
        <div class="empty-state" style="padding:20px 14px">
          未找到符合条件的公告。
          <button type="button" class="btn-secondary small" id="btnResetAnnFilters" style="margin-left:8px">重置筛选</button>
        </div>`;
      annListEl.querySelector('#btnResetAnnFilters')?.addEventListener('click', () => {
        state.annSearch = '';
        state.annTag = 'all';
        if (annSearchInput) annSearchInput.value = '';
        container.querySelectorAll('[data-ann-filter-tag]').forEach(p => {
          p.classList.toggle('active', p.dataset.annFilterTag === 'all');
        });
        renderAnnListInPlace();
      });
      return;
    }

    annListEl.innerHTML = shown.map(a => {
      const imgs = normalizeAnnouncementImages(a);
      const isExpanded = state.expandedAnnIds.has(a._key);
      const titleHtml = highlightKeywordInHtml(esc(a.title), kw);
      const bodyHtml = a.content ? highlightKeywordInHtml(renderAnnouncementHtml(a.content), kw) : '';
      const teaserPlain = stripMarkdownPreview(a.content);
      const teaserText = teaserPlain
        ? `${teaserPlain.slice(0, 68)}${teaserPlain.length > 68 ? '…' : ''}`
        : (imgs.length ? `含 ${imgs.length} 张原图配图，点击展开查看` : '点击展开查看详情');
      const teaserHtml = highlightKeywordInHtml(esc(teaserText), kw);

      return `
        <article class="ann-item ${a.pinned ? 'pinned' : ''} ${isExpanded ? 'expanded' : 'collapsed'}">
          <div class="ann-top ann-toggle-head" data-toggle-ann="${esc(a._key)}" role="button" tabindex="0" aria-expanded="${isExpanded}">
            <span class="ann-chevron" aria-hidden="true">${isExpanded ? '▾' : '▸'}</span>
            ${a.pinned ? '<span class="tag tag-self">置顶</span>' : ''}
            <span class="fi-round">${esc(a._tag)}</span>
            <strong class="ann-title-txt">${titleHtml}</strong>
            ${imgs.length ? `<span class="tag tag-web">🖼️ ${imgs.length} 张图</span>` : ''}
            <span class="fi-time mono">${fmtTime(a.updatedAt || a.createdAt)}${a.updatedAt ? ' · 已修改' : ''}</span>
            <span class="ann-row-ops">
              <button type="button" class="ann-fold-btn" data-toggle-ann="${esc(a._key)}">${isExpanded ? '收起' : '展开'}</button>
              ${isAdmin ? `<button type="button" class="btn-watch-xs" data-home-edit-ann="${esc(a._key)}" title="修改此公告">✎ 修改</button>` : ''}
            </span>
          </div>
          ${isExpanded
            ? `
              <div class="ann-expand-body">
                ${bodyHtml ? `<div class="ann-body">${bodyHtml}</div>` : ''}
                ${imgs.length ? `
                  <div class="ann-gallery ${imgs.length === 1 ? 'single' : ''}">
                    ${imgs.map((src, imgIdx) => `
                      <button type="button" class="ann-img-card" data-ann-key="${esc(a._key)}" data-img-idx="${imgIdx}" title="点击查看原图（支持放大与下载）">
                        <img src="${esc(src)}" alt="${esc(a.title)} 配图 ${imgIdx + 1}" loading="lazy">
                      </button>`).join('')}
                  </div>` : ''}
              </div>`
            : `<div class="ann-teaser" data-toggle-ann="${esc(a._key)}">${teaserHtml}</div>`}
        </article>`;
    }).join('');

    annListEl.querySelectorAll('[data-toggle-ann]').forEach(el => {
      const toggleThis = e => {
        if (e.target.closest('[data-home-edit-ann]')) return;
        e.stopPropagation();
        const key = el.dataset.toggleAnn;
        if (state.expandedAnnIds.has(key)) state.expandedAnnIds.delete(key);
        else state.expandedAnnIds.add(key);
        renderAnnListInPlace();
      };
      el.addEventListener('click', toggleThis);
      if (el.classList.contains('ann-toggle-head')) {
        el.addEventListener('keydown', e => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            toggleThis(e);
          }
        });
      }
    });

    annListEl.querySelectorAll('[data-home-edit-ann]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const target = announcements.find(x => x._key === btn.dataset.homeEditAnn);
        if (target) callbacks.onEditAnnouncement?.(target);
      });
    });

    annListEl.querySelectorAll('[data-ann-key][data-img-idx]').forEach(btn => {
      btn.addEventListener('click', () => {
        const ann = announcements.find(x => x._key === btn.dataset.annKey);
        const imgs = normalizeAnnouncementImages(ann);
        const imgIdx = Number(btn.dataset.imgIdx);
        const src = imgs[imgIdx];
        if (!src) return;
        const caption = `${ann?.title || '公告配图'}${imgs.length > 1 ? ` (${imgIdx + 1}/${imgs.length})` : ''}`;
        openImageLightbox(src, caption, ann?.title || '公告原图');
      });
    });
  };

  renderAnnListInPlace();

  annSearchInput?.addEventListener('input', () => {
    state.annSearch = annSearchInput.value;
    // Auto-expand matched items when actively searching so hits are immediately readable
    if (state.annSearch.trim()) {
      getFilteredAnnouncements().forEach(a => state.expandedAnnIds.add(a._key));
    }
    renderAnnListInPlace();
  });

  btnClearAnnSearch?.addEventListener('click', () => {
    state.annSearch = '';
    if (annSearchInput) {
      annSearchInput.value = '';
      annSearchInput.focus();
    }
    renderAnnListInPlace();
  });

  container.querySelectorAll('[data-ann-filter-tag]').forEach(pill => {
    pill.addEventListener('click', () => {
      state.annTag = pill.dataset.annFilterTag || 'all';
      container.querySelectorAll('[data-ann-filter-tag]').forEach(p => {
        p.classList.toggle('active', p === pill);
      });
      // When selecting a specific tag, auto-expand matching announcements for convenience
      if (state.annTag !== 'all') {
        getFilteredAnnouncements().forEach(a => state.expandedAnnIds.add(a._key));
      }
      renderAnnListInPlace();
    });
  });

  btnToggleFoldAllAnn?.addEventListener('click', () => {
    const filtered = getFilteredAnnouncements();
    const anyExpanded = filtered.some(a => state.expandedAnnIds.has(a._key));
    if (anyExpanded) {
      filtered.forEach(a => state.expandedAnnIds.delete(a._key));
    } else {
      filtered.forEach(a => state.expandedAnnIds.add(a._key));
    }
    renderAnnListInPlace();
  });

  btnToggleAllAnn?.addEventListener('click', () => {
    state.showAllAnnouncements = !state.showAllAnnouncements;
    renderAnnListInPlace();
  });

  container.querySelectorAll('[data-watch-sub]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      callbacks.onWatchHandcam(btn.dataset.watchSub);
    });
  });

  container.querySelectorAll('[data-edit-sub]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      callbacks.onEditSubmission?.(btn.dataset.editSub);
    });
  });

  container.querySelectorAll('[data-adjust-sub]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      callbacks.onAdjustSubmission?.(btn.dataset.adjustSub);
    });
  });

  container.querySelectorAll('[data-del-sub]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      callbacks.onDeleteSubmission(btn.dataset.delSub);
    });
  });
}

function dataUrlToBlobUrl(src) {
  if (!/^data:image\//i.test(src)) return { url: src, ext: 'png', isBlob: false };
  const m = src.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/i);
  if (!m) return { url: src, ext: 'png', isBlob: false };
  const mime = m[1].toLowerCase();
  const ext = mime.includes('png') ? 'png' : (mime.includes('webp') ? 'webp' : (mime.includes('gif') ? 'gif' : 'jpg'));
  const bin = atob(m[2]);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const blob = new Blob([bytes], { type: mime });
  return { url: URL.createObjectURL(blob), ext, isBlob: true };
}

function openImageLightbox(src, caption = '', baseName = '公告原图') {
  document.getElementById('annLightboxBackdrop')?.remove();
  const resolved = dataUrlToBlobUrl(src);
  const safeName = `${String(baseName || '公告原图').replace(/[\\/:*?"<>|]+/g, '_')}.${resolved.ext}`;

  const backdrop = document.createElement('div');
  backdrop.id = 'annLightboxBackdrop';
  backdrop.className = 'img-lightbox-backdrop';
  backdrop.innerHTML = `
    <div class="img-lightbox-box" role="dialog" aria-modal="true">
      <div class="img-lightbox-bar">
        <span>${esc(caption || '公告原图')}</span>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <button type="button" class="btn-ghost small" id="btnToggleZoomImg">🔍 1:1 原尺寸</button>
          <button type="button" class="btn-secondary small" id="btnOpenOrigTab">新窗口打开原图 ↗</button>
          <a class="btn-secondary small" href="${esc(resolved.url)}" download="${esc(safeName)}">⬇ 下载原图</a>
          <button type="button" class="btn-icon" id="btnCloseAnnLightbox" title="关闭">✕</button>
        </div>
      </div>
      <div class="img-lightbox-stage" id="annLightboxStage">
        <img src="${esc(resolved.url)}" alt="${esc(caption || '公告原图')}" id="annLightboxImg" title="点击切换适应屏幕 / 1:1 原始像素">
      </div>
    </div>
  `;
  document.body.appendChild(backdrop);

  const stage = backdrop.querySelector('#annLightboxStage');
  const imgEl = backdrop.querySelector('#annLightboxImg');
  const zoomBtn = backdrop.querySelector('#btnToggleZoomImg');
  let zoomed = false;
  let openedInNewTab = false;

  const toggleZoom = () => {
    zoomed = !zoomed;
    stage?.classList.toggle('zoomed', zoomed);
    if (zoomBtn) zoomBtn.textContent = zoomed ? '🔍 适应屏幕' : '🔍 1:1 原尺寸';
  };
  zoomBtn?.addEventListener('click', toggleZoom);
  imgEl?.addEventListener('click', toggleZoom);

  backdrop.querySelector('#btnOpenOrigTab')?.addEventListener('click', () => {
    openedInNewTab = true;
    window.open(resolved.url, '_blank');
  });

  const close = () => {
    backdrop.remove();
    window.removeEventListener('keydown', onEsc);
    // Keep blob alive if user opened it in a new tab so the new tab doesn't lose the image
    if (resolved.isBlob && !openedInNewTab) {
      setTimeout(() => URL.revokeObjectURL(resolved.url), 1000);
    }
  };
  const onEsc = e => { if (e.key === 'Escape') close(); };
  window.addEventListener('keydown', onEsc);
  backdrop.querySelector('#btnCloseAnnLightbox')?.addEventListener('click', close);
  backdrop.addEventListener('click', e => { if (e.target === backdrop) close(); });
}

function renderTeamDetail(tr, selectedRound, currentUser) {
  const roundsToShow = selectedRound === 'all' ? [1, 2, 3, 4] : [Number(selectedRound)];
  return `
    <div class="team-detail">
      <div class="players-grid">
        ${tr.playerBreakdown.map(pb => {
          const charts = roundsToShow.flatMap(rn => (pb.byRound[rn]?.charts || []).map(c => ({ ...c, _round: rn })));
          return `
            <div class="player-box ${currentUser?.id === pb.player.id ? 'player-me' : ''}">
              <div class="pb-head">
                <div>
                  <strong><span class="mono muted">${esc(pb.player.accountCode || '')}</span> ${esc(pb.player.name)}</strong>
                  ${pb.scoreModifier ? `<span class="tag tag-self" style="margin-left:5px">${esc(pb.scoreModifier.label)}</span>` : ''}
                  ${roundsToShow.flatMap(rn => (pb.byRound[rn]?.roundAdjustments || []).map(a => `<span class="tag tag-self" style="margin-left:4px" title="${esc(a.label)}">R${rn} ${esc(a.formula)}</span>`)).join('')}
                  <span class="pb-rks">${pb.player.phiName && pb.player.phiName !== pb.player.name ? `Phi · ${esc(pb.player.phiName)} · ` : '同游戏昵称 · '}参考 rks ${Number(pb.player.initialRks || 0).toFixed(2)}</span>
                </div>
                <div class="pb-contrib mono">
                  <span class="cyan-text">${pb.weightedContribution.toFixed(2)}</span>
                  <small>占比 ${pb.sharePct.toFixed(1)}%</small>
                </div>
              </div>
              <div class="pb-charts">
                ${charts.length === 0
                  ? `<div class="pb-empty">本视图下暂无已上传成绩</div>`
                  : charts.map(c => {
                    const badgeTier = c.mode === 'course' && c.courseTotalScore ? getCourseBadgeTier(c.courseTotalScore) : null;
                    const rankTag = c.mode === 'course'
                      ? (c.courseBadge ? `<span class="course-badge ${badgeTier?.cls || ''}">${esc(c.courseBadge)}</span>` : '<span class="tag">课题</span>')
                      : `<span class="rank-badge">${esc(getNormalRank(c.score, c.judgments))}</span>`;
                    const canWithdraw = currentUser && (currentUser.role === 'admin' || (currentUser.id === pb.player.id && getRoundWindowState(c._round) === 'active'));
                    const hasChartAdj = Array.isArray(c.chartAdjustments) && c.chartAdjustments.length > 0;
                    const chartAdjTip = hasChartAdj
                      ? `原 rks ${Number(c.rawSingleRks || 0).toFixed(4)} · ${c.chartAdjustments.map(a => a.label).join('；')}`
                      : '';
                    const isAdminUser = currentUser?.role === 'admin';
                    return `
                      <div class="chart-row">
                        <div class="cr-top">
                          <span class="cr-round">R${c._round}</span>
                          <span class="diff-pill ${diffClass(c.difficulty)}">${esc(c.difficulty)} ${Number(c.constant).toFixed(1)}</span>
                          <span class="cr-song" title="${esc(c.song)}">${esc(c.song)}</span>
                          ${c.slotType === 'selfPick' ? '<span class="tag tag-self">自选</span>' : ''}
                          ${hasChartAdj ? `<span class="tag tag-self" title="${esc(chartAdjTip)}">${esc(c.adjustmentSummary || '已调分')}</span>` : ''}
                          ${rankTag}
                        </div>
                        <div class="cr-bot mono">
                          <span>分 ${fmtScore(c.score)}</span>
                          <span>ACC ${fmtAcc(c.acc)}</span>
                          <span class="cyan-text" ${chartAdjTip ? `title="${esc(chartAdjTip)}"` : ''}>rks ${Number(c.singleRks).toFixed(4)}${hasChartAdj ? ` <small class="muted">(原 ${Number(c.rawSingleRks || 0).toFixed(2)})</small>` : ''}</span>
                        </div>
                        <div class="cr-actions">
                          ${getHandcamStatusBadge(c.handcamStatus, c.aiRiskScore)}
                          ${(c.handcamUrl || c.handcamRaw)
                            ? `<button class="btn-watch-xs" data-watch-sub="${esc(c.id)}">▶ 查看手元/屏元</button>`
                            : ''}
                          ${isAdminUser
                            ? `<button class="btn-watch-xs" data-adjust-sub="${esc(c.id)}" title="管理员调分（乘系数或加减分）">⚖ 调分</button>`
                            : ''}
                          ${canWithdraw
                            ? `<button class="btn-watch-xs" data-edit-sub="${esc(c.id)}" title="修改当前轮成绩">✎ 修改</button>
                               <button class="btn-del-xs" data-del-sub="${esc(c.id)}" title="撤回该成绩">撤回</button>`
                            : ''}
                        </div>
                      </div>`;
                  }).join('')}
              </div>
            </div>`;
        }).join('')}
      </div>
    </div>
  `;
}
