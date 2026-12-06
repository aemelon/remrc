/**
 * Live Scoreboard Renderer (10 Teams / 30 Players, Rounds R1–R4 + Sealed R5,
 * Individual Contribution, In-Page Handcam Viewer & AI Verification Badges)
 */

import { ROUND_DEFS, getCourseBadgeTier, getNormalRank } from './rules.js';
import { getHandcamStatusBadge } from './video-helper.js';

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

export function renderScoreboard(container, tournament, standings, state, callbacks) {
  const selectedRound = state.selectedRound || 'all';
  const expandedTeamIds = state.expandedTeamIds || new Set();
  const currentUser = state.session?.user || null;

  const demoBanner = tournament.meta?.isDemo
    ? `<div class="banner-demo">
         <span class="pulse-dot"></span>
         <div>
           <strong>算式演示模式（非真实成绩）</strong> — ${esc(tournament.meta.demoNotice || '当前为 30 人演示数据。')}
         </div>
       </div>`
    : '';

  const activeRound = Number(tournament.meta?.activeRound || 1);
  const activeToken = tournament.meta?.antiCheatTokens?.[String(activeRound)] || `ReMRC-R${activeRound}`;
  const activeDef = ROUND_DEFS.find(r => r.no === activeRound) || ROUND_DEFS[0];

  // Aggregate KPI pills mirroring the official grouping poster header
  const teamSums = standings.teamResults.map(t => Number(t.totalInitialRks || 0)).filter(x => x > 0);
  const totalPlayers = standings.individualRanking.length || 30;
  const sumAllRks = teamSums.reduce((a, b) => a + b, 0);
  const avgPlayerRks = totalPlayers ? (sumAllRks / totalPlayers).toFixed(2) : '0.00';
  const avgTeamRks = teamSums.length ? (sumAllRks / teamSums.length).toFixed(2) : '0.00';
  const rksRange = teamSums.length ? `${Math.min(...teamSums).toFixed(2)}–${Math.max(...teamSums).toFixed(2)}` : '—';

  const heroBannerHtml = `
    <section class="hero-banner">
      <div>
        <div class="hero-kicker">MIRAGE RHYTHM CUP · PHIGROS TEAM DIVISION</div>
        <h2 class="hero-title">Re：幻律杯 · 团体赛实时赛况 <small>${totalPlayers} 人 · ${standings.teamResults.length} 组 × 3 人</small></h2>
      </div>
      <div class="hero-kpis">
        <div class="kpi-pill"><span class="kpi-k">人均 RKS</span><span class="kpi-v">${avgPlayerRks}</span></div>
        <div class="kpi-pill"><span class="kpi-k">队均 RKS 和</span><span class="kpi-v">${avgTeamRks}</span></div>
        <div class="kpi-pill"><span class="kpi-k">已交曲目</span><span class="kpi-v accent">${standings.totalVerifiedSubmissions} 曲</span></div>
        <div class="kpi-pill"><span class="kpi-k">当前轮次</span><span class="kpi-v">${activeDef.label} ×${activeDef.multiplier}</span></div>
      </div>
    </section>
  `;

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
              <span class="rp-meta">×? · ??? SEALED</span>
            </div>`;
        }
        const isActive = Number(selectedRound) === r.no;
        const isLive = activeRound === r.no;
        return `
          <button class="round-pill ${isActive ? 'active' : ''}" data-round="${r.no}">
            <span class="rp-label">${r.label} <em>×${r.multiplier}</em>${isLive ? '<span class="live-chip">LIVE</span>' : ''}</span>
            <span class="rp-meta">${r.modeCn} · 8固定+1自选</span>
          </button>`;
      }).join('')}
    </div>
  `;

  let poolHtml = '';
  if (selectedRound !== 'all') {
    const rDef = ROUND_DEFS.find(r => r.no === Number(selectedRound));
    const pool = tournament.roundPools?.[String(selectedRound)];
    const fixed = pool?.fixedCharts || [];
    const roundToken = tournament.meta?.antiCheatTokens?.[String(selectedRound)] || `ReMRC-R${selectedRound}`;
    poolHtml = `
      <section class="card pool-card">
        <div class="card-head">
          <div>
            <h3>${rDef.label} 曲池配置 · ${rDef.modeCn}（倍率 ×${rDef.multiplier}）</h3>
            <p class="sub">${rDef.note} · 每组 9 首（8 固定 + 1 自选），每人 3 首，组内不重复</p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <span class="pill-cyan">自选下限 ≥ ${pool?.selfPickMinDiff ?? 16.1}</span>
            <span class="pill-muted">本轮手元防伪口令：<strong class="cyan-text">${esc(roundToken)}</strong></span>
          </div>
        </div>
        <div class="chart-matrix">
          ${Array.from({ length: 8 }).map((_, i) => {
            const c = fixed[i];
            if (!c) {
              return `<div class="matrix-cell empty"><span class="mc-idx">0${i + 1}</span><span class="mc-name">固定曲目待配置</span><span class="mc-diff">FIXED</span></div>`;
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
              <span class="diff-pill diff-self">自选 ≥${pool?.selfPickMinDiff ?? 16.1}</span>
            </div>
            <div class="mc-name">组内自选曲目</div>
            <div class="mc-sub">由组内讨论分配给 1 名队员</div>
          </div>
        </div>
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
        return `
          <div class="r-mini ${Number(selectedRound) === n ? 'focus' : ''}">
            <span class="rm-k">R${n} <small>×${rd.multiplier}</small></span>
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
              <div class="tt-sub">${focusCharts} · <span class="expand-hint">${isExpanded ? '收起明细 ▲' : '展开明细 ▼'}</span></div>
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
              <th>初始 rks</th>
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
                  ${p.player.phiName && p.player.phiName !== p.player.name ? `<div class="sub" style="margin:0;font-size:11px">Phi · ${esc(p.player.phiName)}</div>` : ''}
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

  const teamMap = Object.fromEntries((tournament.teams || []).map(t => [t.id, t]));
  const playerMap = {};
  for (const t of (tournament.teams || [])) {
    for (const p of (t.players || [])) playerMap[p.id] = p;
  }

  const feedHtml = standings.recentFeed.length === 0
    ? `<div class="empty-state">暂无成绩提交记录。选手登录后可前往「上传成绩与手元」提交！</div>`
    : `<div class="feed-list">
        ${standings.recentFeed.slice(0, 18).map(s => {
          const team = teamMap[s.teamId];
          const player = playerMap[s.playerId];
          const rDef = ROUND_DEFS.find(r => r.no === Number(s.round));
          return `
            <div class="feed-item">
              <div class="fi-left">
                <span class="fi-round">R${s.round} · ${s.mode === 'course' ? '课题' : '普通'}</span>
                <strong>${esc(player?.name || s.playerId)}</strong>
                <span class="fi-team">${esc(team?.tag || '')}</span>
                ${getHandcamStatusBadge(s.handcamStatus, s.aiRiskScore)}
              </div>
              <div class="fi-mid">
                <span class="diff-pill ${diffClass(s.difficulty)}">${esc(s.difficulty)} ${Number(s.constant || 0).toFixed(1)}</span>
                <span class="fi-song">${esc(s.song)}</span>
                ${s.slotType === 'selfPick' ? '<span class="tag tag-self">自选</span>' : ''}
                ${(s.handcamUrl || s.handcamRaw)
                  ? `<button class="btn-watch-xs" data-watch-sub="${esc(s.id)}">▶ 查看手元${s.aiReport ? ' & AI报告' : ''}</button>`
                  : ''}
              </div>
              <div class="fi-right mono">
                <span>${s.mode === 'course' ? `课题分 ${fmtScore(s.score)}` : `ACC ${fmtAcc(s.acc)}`}</span>
                <span class="cyan-text">rks ${Number(s.singleRks || 0).toFixed(4)}</span>
                <span class="fi-weighted">+${((s.singleRks || 0) * (rDef?.multiplier || 0)).toFixed(2)}</span>
                <span class="fi-time">${fmtTime(s.submittedAt)}</span>
              </div>
            </div>`;
        }).join('')}
      </div>`;

  container.innerHTML = `
    ${heroBannerHtml}
    ${demoBanner}
    ${roundStripHtml}
    ${poolHtml}
    <section class="section-block">
      <div class="section-head">
        <h2>小组实时积分榜 <small>${selectedRound === 'all' ? `R1–R4 阶段小计（R5 待公布）· 当前手元防伪口令：${activeToken}` : `第 ${selectedRound} 轮明细`}</small></h2>
        <div class="section-actions">
          <button class="btn-primary small" id="btnGoUpload">+ 上传我的成绩与手元</button>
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
            <h3>实时提交流 & 手元 AI 核验动态</h3>
            <p class="sub">点击任意条目的「▶ 查看手元」可站内直看 B 站视频 / 云盘链接与 AI 九宫格报告</p>
          </div>
        </div>
        ${feedHtml}
      </section>
    </div>

    <section class="card rules-footer-card">
      <div class="card-head">
        <h3>赛制速查与手元提交规范</h3>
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
          <div class="rb-k">手元与防伪口令</div>
          <div class="rb-v">
            录手元开场 3 秒请展示本轮防伪口令（当前 <code>${esc(activeToken)}</code>）。<br>
            上传至 <strong>B 站请务必设为「公开」</strong>（仅自己可见他人及 AI 无法访问）；如需私密请传 <strong>123云盘 / 夸克 / 百度网盘</strong> 并填提取码。
          </div>
        </div>
        <div class="rule-box">
          <div class="rb-k">待公布项声明（pending）</div>
          <div class="rb-v">
            R5 内容与倍率 · 个人赛细则（需开腾讯会议） · 第三分部 ？？？ · 奖品详情 · 开赛日期（严格以官方后续公告为准）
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

  container.querySelectorAll('[data-watch-sub]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      callbacks.onWatchHandcam(btn.dataset.watchSub);
    });
  });

  container.querySelectorAll('[data-del-sub]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      callbacks.onDeleteSubmission(btn.dataset.delSub);
    });
  });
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
                    const canWithdraw = currentUser && (currentUser.role === 'admin' || currentUser.id === pb.player.id);
                    return `
                      <div class="chart-row">
                        <div class="cr-top">
                          <span class="cr-round">R${c._round}</span>
                          <span class="diff-pill ${diffClass(c.difficulty)}">${esc(c.difficulty)} ${Number(c.constant).toFixed(1)}</span>
                          <span class="cr-song" title="${esc(c.song)}">${esc(c.song)}</span>
                          ${c.slotType === 'selfPick' ? '<span class="tag tag-self">自选</span>' : ''}
                          ${rankTag}
                        </div>
                        <div class="cr-bot mono">
                          <span>分 ${fmtScore(c.score)}</span>
                          <span>ACC ${fmtAcc(c.acc)}</span>
                          <span class="cyan-text">rks ${Number(c.singleRks).toFixed(4)}</span>
                        </div>
                        <div class="cr-actions">
                          ${getHandcamStatusBadge(c.handcamStatus, c.aiRiskScore)}
                          ${(c.handcamUrl || c.handcamRaw)
                            ? `<button class="btn-watch-xs" data-watch-sub="${esc(c.id)}">▶ 查看手元</button>`
                            : ''}
                          ${canWithdraw
                            ? `<button class="btn-del-xs" data-del-sub="${esc(c.id)}" title="撤回该成绩">撤回</button>`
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
