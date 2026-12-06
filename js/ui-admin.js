/**
 * Organizer Admin Console
 * - Grouped Video Audit Queue (3 Challenge Mode songs sharing 1 video = 1 review entry!)
 * - Announcements & Round Song Notification Publisher (with 1-click generator from song pool)
 * - 30 Player Accounts & 10 Teams Manager + Batch Password Reset CSV
 * - R1–R4 Song Pool Editor (8 fixed + 1 self-pick)
 */

import { ROUND_DEFS, getScheduleStatus, groupSubmissionsByVideo } from './rules.js?v=20261206c';
import { getChartsDb, matchPhigrosChart } from './charts-db.js?v=20261206c';
import { loadCloudflareConfig, saveCloudflareConfig, loadSupabaseConfig, saveSupabaseConfig } from './backend.js?v=20261206c';
import { loadVisionConfig, saveVisionConfig } from './recognizer.js?v=20261206c';
import { getHandcamStatusBadge } from './video-helper.js?v=20261206c';

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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
  const allGroups = groupSubmissionsByVideo(tournament.submissions || []);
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

      <!-- Announcements & Round Song Notification Publisher -->
      <section class="card">
        <div class="card-head">
          <div>
            <h3>📢 赛事公告与每轮曲目推送管理</h3>
            <p class="sub">发布的公告会立刻置顶展示在官网首页，支持一键把某轮 8 固定 + 1 自选曲池排版生成曲目通知</p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn-secondary small" id="btnGenRoundAnn">⚡ 从当前轮次曲池一键填充曲目通知</button>
          </div>
        </div>
        <div class="form-grid-2">
          <label class="field">
            <span>公告标题</span>
            <input type="text" id="annTitle" placeholder="例如：R1 第一轮曲池公布（12.05 20:00 ~ 12.12 20:00）">
          </label>
          <label class="field">
            <span>轮次标签 & 置顶</span>
            <div style="display:flex;gap:8px;align-items:center">
              <select id="annRoundTag" style="flex:1">
                <option value="R1">R1 第一轮</option>
                <option value="R2">R2 第二轮</option>
                <option value="R3">R3 第三轮</option>
                <option value="R4">R4 第四轮</option>
                <option value="全赛程">全赛程公告</option>
              </select>
              <label style="display:inline-flex;align-items:center;gap:4px;font-size:12.5px;white-space:nowrap">
                <input type="checkbox" id="annPinned" checked> 置顶
              </label>
            </div>
          </label>
          <label class="field span-2">
            <span>公告正文（支持换行）</span>
            <textarea id="annContent" rows="4" placeholder="粘贴本轮 8 首固定曲目、自选曲难度下限、截止时间或赛事通知…"></textarea>
          </label>
        </div>
        <div class="btn-row">
          <button class="btn-primary" id="btnPublishAnn">发布公告到首页</button>
        </div>

        ${announcements.length ? `
          <div class="pending-list" style="margin-top:14px">
            ${announcements.map((a, idx) => `
              <div class="pending-row">
                <div>
                  <span class="fi-round">${esc(a.roundTag || '通知')}</span>
                  ${a.pinned ? '<span class="tag tag-self">置顶</span>' : ''}
                  <strong>${esc(a.title)}</strong>
                  <div class="sub">${esc(String(a.content || '').slice(0, 120))}</div>
                </div>
                <div class="pending-actions">
                  <button class="btn-danger small" data-del-ann="${idx}">删除</button>
                </div>
              </div>`).join('')}
          </div>` : ''}
      </section>

      <!-- Round Song Pools -->
      <section class="card">
        <div class="card-head">
          <div>
            <h3>轮次曲池配置（每轮 8 固定 + 1 组内自选）</h3>
            <p class="sub">自动对接官方 329 首 Phigros 定数库；轮次按 UTC+8 截止时间自动切换（R5 保持未公布）</p>
          </div>
        </div>
        ${[1, 2, 3, 4].map(rn => {
          const rDef = ROUND_DEFS.find(r => r.no === rn);
          const pool = tournament.roundPools?.[String(rn)] || { round: rn, selfPickMinDiff: 16.1, fixedCharts: [] };
          return `
            <details class="pool-details" ${rn === activeRound ? 'open' : ''}>
              <summary>${rDef.label} · ${rDef.modeCn}（×${rDef.multiplier} · ${rDef.timeRangeText}） — 已配置 ${(pool.fixedCharts || []).length}/8 首固定曲 · 自选下限 ≥ ${pool.selfPickMinDiff ?? 16.1}</summary>
              <div class="pool-editor-body" data-pool-round="${rn}">
                <label class="field inline-field">
                  <span>自选曲难度下限</span>
                  <input type="number" step="0.1" data-pool-mindiff="${rn}" value="${pool.selfPickMinDiff ?? 16.1}">
                </label>
                <div class="fixed-slots-grid">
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
        <div class="btn-row">
          <button class="btn-primary" id="btnSavePools">保存曲池配置</button>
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
                  </div>`).join('')}
              </div>
            </div>`).join('')}
        </div>
        <div class="btn-row">
          <button class="btn-primary" id="btnSaveTeams">保存分组与 30 人账号名单</button>
        </div>
      </section>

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

    <datalist id="adminSongList">
      ${getChartsDb().map(c => `<option value="${esc(c.song)}"></option>`).join('')}
    </datalist>
  `;

  // Audit filter & actions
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

  // Announcements
  container.querySelector('#btnGenRoundAnn')?.addEventListener('click', () => {
    const rn = activeRound;
    const rDef = ROUND_DEFS.find(r => r.no === rn);
    const pool = tournament.roundPools?.[String(rn)] || { fixedCharts: [], selfPickMinDiff: 16.1 };
    const lines = [
      `时间（UTC+8）：${rDef.timeRangeText}（截止后自动切换下一轮）`,
      `模式与倍率：${rDef.modeCn}（×${rDef.multiplier}），${rDef.note}`,
      `自选曲要求：定数 ≥ ${pool.selfPickMinDiff ?? 16.1}，组内讨论分配，同轮 9 首不可重复`,
      `本轮 8 首固定曲目：`
    ];
    (pool.fixedCharts || []).forEach((c, i) => {
      lines.push(`  0${i + 1}. ${c.song} [${c.difficulty} ${Number(c.constant).toFixed(1)}]`);
    });
    if (!(pool.fixedCharts || []).length) lines.push('  （请先在下方曲池配置填入 8 首固定曲目）');
    lines.push('提交方式：登录个人账号 → 上传成绩图与手元/屏元录像（推荐录制手元，审核通过后计分）。');

    container.querySelector('#annTitle').value = `${rDef.label}（${rDef.cnTitle}）曲目与截稿时间通知`;
    container.querySelector('#annRoundTag').value = rDef.label;
    container.querySelector('#annContent').value = lines.join('\n');
  });

  container.querySelector('#btnPublishAnn')?.addEventListener('click', () => {
    const title = container.querySelector('#annTitle').value.trim();
    const content = container.querySelector('#annContent').value.trim();
    const roundTag = container.querySelector('#annRoundTag').value;
    const pinned = container.querySelector('#annPinned').checked;
    if (!title || !content) return callbacks.onToast('请填写公告标题和正文', 'error');

    const nextPools = { ...(tournament.roundPools || {}) };
    const list = Array.isArray(nextPools._announcements) ? [...nextPools._announcements] : [];
    list.unshift({
      id: `ann-${Date.now()}`,
      roundTag,
      pinned,
      title,
      content,
      createdAt: new Date().toISOString()
    });
    nextPools._announcements = list;
    callbacks.onAdminUpdateConfig({
      activeRound,
      roundPools: nextPools,
      antiCheatTokens: {},
      isDemo: false
    });
  });

  container.querySelectorAll('[data-del-ann]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.delAnn);
      const nextPools = { ...(tournament.roundPools || {}) };
      const list = Array.isArray(nextPools._announcements) ? [...nextPools._announcements] : [];
      list.splice(idx, 1);
      nextPools._announcements = list;
      callbacks.onAdminUpdateConfig({
        activeRound,
        roundPools: nextPools,
        antiCheatTokens: {},
        isDemo: false
      });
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
      supabase_url: curSb.url || 'https://oymttdwyyfyteyovnghp.supabase.co',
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

  // Pool editor autocomplete & save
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

  container.querySelector('#btnSavePools')?.addEventListener('click', () => {
    const nextPools = { ...(tournament.roundPools || {}) };
    container.querySelectorAll('.pool-editor-body').forEach(body => {
      const rn = body.dataset.poolRound;
      const rDef = ROUND_DEFS.find(r => r.no === Number(rn));
      const minDiff = Number(body.querySelector(`[data-pool-mindiff="${rn}"]`).value) || 16.1;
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
            song: hit?.song || song,
            difficulty: hit?.difficulty || difficulty,
            constant: Number.isFinite(constant) && constant > 0 ? constant : (hit?.constant || 15.0)
          });
        }
      });
      nextPools[rn] = { round: Number(rn), mode: rDef.mode, multiplier: rDef.multiplier, selfPickMinDiff: minDiff, fixedCharts };
    });
    callbacks.onAdminUpdateConfig({
      activeRound,
      roundPools: nextPools,
      antiCheatTokens: {},
      isDemo: false
    });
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
