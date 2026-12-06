/**
 * Organizer Admin Console (Plan B: Supabase + 30 Player Accounts + Handcam AI Audit Queue)
 */

import { ROUND_DEFS } from './rules.js';
import { getChartsDb, matchPhigrosChart } from './charts-db.js';
import { loadCloudflareConfig, saveCloudflareConfig, loadSupabaseConfig, saveSupabaseConfig } from './backend.js';
import { loadVisionConfig, saveVisionConfig } from './recognizer.js';
import { getHandcamStatusBadge } from './video-helper.js';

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
        <p class="sub">请使用管理员账号 <code>ADMIN</code> 登录，管理 30 人账号密码、R1–R4 曲池、手元防伪口令、AI 批阅队列与 Supabase 云端连接。</p>
        <div style="margin-top:16px">
          <button class="btn-primary" id="btnAdminLoginPrompt">登录管理员账号</button>
        </div>
        ${tournament.meta?.isDemo ? `<p class="sub" style="margin-top:12px">本地演示默认管理员：<code>ADMIN</code> / <code>remrc2026</code></p>` : ''}
      </section>
    `;
    container.querySelector('#btnAdminLoginPrompt')?.addEventListener('click', () => callbacks.onOpenLogin('ADMIN'));
    return;
  }

  const filter = adminState.handcamFilter || 'attention'; // 'attention' | 'pending' | 'all' | 'verified'
  const subs = tournament.submissions || [];
  const filteredSubs = subs.filter(s => {
    if (filter === 'pending') return s.handcamStatus === 'pending';
    if (filter === 'attention') return ['pending', 'ai_review', 'ai_flag'].includes(s.handcamStatus);
    if (filter === 'verified') return ['ai_pass', 'verified'].includes(s.handcamStatus);
    return true;
  });

  const playerMap = {};
  const teamMap = {};
  for (const t of (tournament.teams || [])) {
    teamMap[t.id] = t;
    for (const p of (t.players || [])) playerMap[p.id] = p;
  }

  const activeRound = Number(tournament.meta?.activeRound || 1);
  const tokens = tournament.meta?.antiCheatTokens || { '1': 'ReMRC-R1', '2': 'ReMRC-R2', '3': 'ReMRC-R3', '4': 'ReMRC-R4' };
  const teams = tournament.teams || [];

  container.innerHTML = `
    <div class="admin-stack">
      <!-- Handcam AI Audit Queue -->
      <section class="card">
        <div class="card-head">
          <div>
            <h3>手元录像 & AI 九宫格批阅队列 <span class="badge-count">${filteredSubs.length}</span></h3>
            <p class="sub">点击「▶ 查看手元 & AI报告」可直接在网页观看 B 站视频 / 云盘链接、AI 九宫格抽帧图与风险评估</p>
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
        ${filteredSubs.length === 0
          ? `<div class="empty-state">当前筛选条件下没有手元记录。</div>`
          : `<div class="pending-list">
              ${filteredSubs.map(s => {
                const p = playerMap[s.playerId];
                const t = teamMap[s.teamId];
                return `
                  <div class="pending-row">
                    <div>
                      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                        <span class="fi-round">R${s.round}</span>
                        <strong>${esc(p?.accountCode || '')} ${esc(p?.name || s.playerId)}</strong>
                        <span class="muted">(${esc(t?.tag || '')})</span>
                        <strong>${esc(s.song)}</strong>
                        <span class="mono muted">${esc(s.difficulty)} ${Number(s.constant).toFixed(1)} · ACC ${(Number(s.acc) * 100).toFixed(2)}% · rks ${Number(s.singleRks).toFixed(4)}</span>
                        ${getHandcamStatusBadge(s.handcamStatus, s.aiRiskScore)}
                      </div>
                      ${s.aiReport?.reason ? `<div class="sub" style="margin-top:4px">AI 结论：${esc(s.aiReport.reason)}</div>` : ''}
                      ${(s.warnings || []).length ? `<div class="rec-warnings" style="margin-top:5px">${s.warnings.map(w => `⚠ ${esc(w)}`).join('；')}</div>` : ''}
                    </div>
                    <div class="pending-actions">
                      <button class="btn-secondary small" data-watch-sub="${esc(s.id)}">▶ 查看手元 & AI报告</button>
                      <button class="btn-primary small" data-set-hc="${esc(s.id)}" data-hc-val="verified">✓ 通过</button>
                      <button class="btn-danger small" data-set-hc="${esc(s.id)}" data-hc-val="rejected">✕ 驳回</button>
                    </div>
                  </div>`;
              }).join('')}
            </div>`}
      </section>

      <!-- Plan A Cloudflare (Primary) & Plan B Supabase (Fallback) -->
      <div class="two-col-grid">
        <section class="card">
          <div class="card-head">
            <div>
              <h3>方案 A：Cloudflare 自定义域名后端（推荐 · 永不休眠）</h3>
              <p class="sub">当前状态：<strong>${cfCfg.enabled ? `已连接 Cloudflare (${esc(cfCfg.apiUrl)})` : (sbCfg.enabled ? '已连接 Supabase' : '本地模式')}</strong>。正式上线请填入 <code>js/api-config.js</code> 后推送</p>
            </div>
          </div>
          <div class="form-grid-2">
            <label class="field span-2">
              <span>Cloudflare Worker 自定义 API 域名（如 https://api.remrc.top）</span>
              <input type="text" id="cfApiUrl" value="${esc(cfCfg.apiUrl)}" placeholder="https://api.你的域名.top">
            </label>
          </div>
          <div class="btn-row wrap">
            <button class="btn-primary" id="btnSaveCf">保存并连接 Cloudflare</button>
            <button class="btn-secondary" id="btnExportGraderCfg">导出本地 AI 手元批阅配置 grader/config.json</button>
          </div>
          <details style="margin-top:12px">
            <summary class="sub" style="cursor:pointer">备用：切换为 Supabase 连接（留空 Cloudflare 时生效）</summary>
            <div class="form-grid-2" style="margin-top:10px">
              <label class="field span-2">
                <span>Supabase Project URL</span>
                <input type="text" id="sbUrl" value="${esc(sbCfg.url)}" placeholder="https://xxxxxxxx.supabase.co">
              </label>
              <label class="field span-2">
                <span>Supabase Anon Public Key</span>
                <input type="password" id="sbAnonKey" value="${esc(sbCfg.anonKey)}" placeholder="eyJhbGciOi...">
              </label>
            </div>
            <button class="btn-ghost small" id="btnSaveSb">保存 Supabase 配置</button>
          </details>
        </section>

        <section class="card">
          <div class="card-head">
            <div>
              <h3>本地演示用识图引擎 & 轮次防伪口令</h3>
              <p class="sub">云端模式下识图走 Supabase Secrets；本地演示时可用此处配置。每轮防伪口令会展示给所有选手</p>
            </div>
          </div>
          <div class="form-grid-2">
            <label class="field">
              <span>当前活跃轮次</span>
              <select id="adminActiveRound">
                ${ROUND_DEFS.filter(r => !r.sealed).map(r => `
                  <option value="${r.no}" ${r.no === activeRound ? 'selected' : ''}>${r.label} · ${r.modeCn}（×${r.multiplier}）</option>
                `).join('')}
              </select>
            </label>
            <label class="field">
              <span>R1 手元防伪口令</span>
              <input type="text" id="tokR1" value="${esc(tokens['1'] || 'ReMRC-R1')}">
            </label>
            <label class="field">
              <span>R2 手元防伪口令</span>
              <input type="text" id="tokR2" value="${esc(tokens['2'] || 'ReMRC-R2')}">
            </label>
            <label class="field">
              <span>R3 / R4 防伪口令（逗号分隔）</span>
              <input type="text" id="tokR34" value="${esc(`${tokens['3'] || 'ReMRC-R3'}, ${tokens['4'] || 'ReMRC-R4'}`)}">
            </label>
            <label class="field">
              <span>本地测试 Vision Base URL（选填）</span>
              <input type="text" id="visBaseUrl" value="${esc(vis.baseUrl)}">
            </label>
            <label class="field">
              <span>本地测试 Vision API Key（选填）</span>
              <input type="password" id="visApiKey" value="${esc(vis.apiKey)}" placeholder="sk-...">
            </label>
          </div>
          <div class="btn-row wrap">
            <button class="btn-primary" id="btnSaveRoundTokens">保存轮次与防伪口令</button>
            <button class="btn-ghost" id="btnExportJson">导出赛况 JSON</button>
            <button class="btn-danger" id="btnClearDemo">清空演示成绩（切换正式赛）</button>
          </div>
        </section>
      </div>

      <!-- 30 Player Accounts & 10 Teams -->
      <section class="card">
        <div class="card-head">
          <div>
            <h3>30 名选手个人账号与 10 组分组管理</h3>
            <p class="sub">每人独立登录账号（如 A1~J3），支持修改昵称、初始 rks，以及一键批量生成随机 6 位密码并导出 CSV 分发清单</p>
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

      <!-- Round Song Pools -->
      <section class="card">
        <div class="card-head">
          <div>
            <h3>轮次曲池配置（每轮 8 固定 + 1 组内自选）</h3>
            <p class="sub">自动对接官方 329 首 Phigros 定数库；R5 保持 SEALED 待公布状态</p>
          </div>
        </div>
        ${[1, 2, 3, 4].map(rn => {
          const rDef = ROUND_DEFS.find(r => r.no === rn);
          const pool = tournament.roundPools?.[String(rn)] || { round: rn, selfPickMinDiff: 16.1, fixedCharts: [] };
          return `
            <details class="pool-details" ${rn === activeRound ? 'open' : ''}>
              <summary>${rDef.label} · ${rDef.modeCn}（×${rDef.multiplier}） — 已配置 ${(pool.fixedCharts || []).length}/8 首固定曲 · 自选下限 ≥ ${pool.selfPickMinDiff ?? 16.1}</summary>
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
    </div>

    <datalist id="adminSongList">
      ${getChartsDb().map(c => `<option value="${esc(c.song)}"></option>`).join('')}
    </datalist>
  `;

  // Filter buttons
  container.querySelectorAll('[data-hc-filter]').forEach(btn => {
    btn.addEventListener('click', () => callbacks.onSetHandcamFilter(btn.dataset.hcFilter));
  });

  container.querySelectorAll('[data-watch-sub]').forEach(btn => {
    btn.addEventListener('click', () => callbacks.onWatchHandcam(btn.dataset.watchSub));
  });

  container.querySelectorAll('[data-set-hc]').forEach(btn => {
    btn.addEventListener('click', () => callbacks.onAdminSetHandcamStatus(btn.dataset.setHc, btn.dataset.hcVal));
  });

  // Save Cloudflare config
  container.querySelector('#btnSaveCf').addEventListener('click', () => {
    saveCloudflareConfig(container.querySelector('#cfApiUrl').value);
    callbacks.onSupabaseConfigSaved();
  });

  // Save Supabase config
  container.querySelector('#btnSaveSb').addEventListener('click', () => {
    saveSupabaseConfig(container.querySelector('#sbUrl').value, container.querySelector('#sbAnonKey').value);
    callbacks.onSupabaseConfigSaved();
  });

  // Export grader/config.json (auto-matches Plan A Cloudflare or Plan B Supabase)
  container.querySelector('#btnExportGraderCfg').addEventListener('click', () => {
    const curCf = loadCloudflareConfig();
    const curSb = loadSupabaseConfig();
    const curVis = loadVisionConfig();
    const cfg = {
      mode: curCf.enabled ? 'cloudflare' : 'supabase',
      supabase_url: curSb.url || 'https://oymttdwyyfyteyovnghp.supabase.co',
      supabase_function_path: curSb.functionPath || 'swift-handler/api',
      cloudflare_api_url: curCf.apiUrl || '',
      grader_secret: '请填入与 Supabase Secrets 一致的 GRADER_SECRET',
      local_tournament_json: '../data/tournament.json',
      local_videos_dir: './videos',
      contact_sheets_dir: './output_sheets',
      baselines_dir: './baselines',
      poll_interval_seconds: 30,
      vision_api: {
        base_url: 'https://generativelanguage.googleapis.com/v1beta/openai',
        model: 'gemini-4-hydrogen',
        api_key: curVis.apiKey || '请填入你的 Gemini API Key (AIzaSy...)'
      },
      bilibili_cookies_file: ''
    };
    downloadBlob(JSON.stringify(cfg, null, 2), 'config.json', 'application/json');
    callbacks.onToast('已下载 grader/config.json，放入 grader/ 目录即可运行本地 AI 九宫格手元批阅脚本！', 'success');
  });

  // Save round & anti-cheat tokens
  container.querySelector('#btnSaveRoundTokens').addEventListener('click', () => {
    const [t3, t4] = container.querySelector('#tokR34').value.split(/[,，]/).map(s => s.trim());
    saveVisionConfig({
      ...vis,
      baseUrl: container.querySelector('#visBaseUrl').value,
      apiKey: container.querySelector('#visApiKey').value
    });
    callbacks.onAdminUpdateConfig({
      activeRound: Number(container.querySelector('#adminActiveRound').value),
      roundPools: tournament.roundPools,
      antiCheatTokens: {
        '1': container.querySelector('#tokR1').value.trim() || 'ReMRC-R1',
        '2': container.querySelector('#tokR2').value.trim() || 'ReMRC-R2',
        '3': t3 || 'ReMRC-R3',
        '4': t4 || 'ReMRC-R4'
      },
      isDemo: tournament.meta?.isDemo ?? false
    });
  });

  container.querySelector('#btnExportJson').addEventListener('click', () => {
    downloadBlob(JSON.stringify(tournament, null, 2), 'tournament.json', 'application/json');
  });

  container.querySelector('#btnClearDemo').addEventListener('click', () => {
    if (!confirm('确定清空当前演示成绩并切换到正式赛吗？（保留 10 组 30 人账号结构）')) return;
    callbacks.onClearDemo();
  });

  // Batch reset 30 passwords & download CSV
  container.querySelector('#btnBatchResetPwd').addEventListener('click', async () => {
    if (!confirm('确定为全部 30 名选手重新生成随机 6 位初始密码并导出 CSV 分发清单吗？')) return;
    const creds = await callbacks.onBatchResetPasswords();
    if (creds && creds.length) {
      const csv = '\uFEFF账号,选手昵称,小组,初始密码\n' +
        creds.map(c => `${c.accountCode},${c.name},${c.teamId},${c.password}`).join('\n');
      downloadBlob(csv, 'ReMRC_30人账号密码分发清单.csv', 'text/csv;charset=utf-8');
    }
  });

  // Add / delete / save teams
  container.querySelector('#btnAddTeam').addEventListener('click', () => {
    const idx = teams.length + 1;
    const tid = `team-${Date.now()}`;
    teams.push({
      id: tid,
      tag: `G${idx}`,
      name: `第 ${idx} 组`,
      sortOrder: idx,
      players: [1, 2, 3].map(n => ({
        id: `${tid}-p${n}`,
        accountCode: `G${idx}_${n}`,
        name: `选手 ${idx}-${n}`,
        initialRks: 15.50
      }))
    });
    callbacks.onAdminSaveRoster(teams);
  });

  container.querySelectorAll('[data-del-team]').forEach(btn => {
    btn.addEventListener('click', () => {
      teams.splice(Number(btn.dataset.delTeam), 1);
      callbacks.onAdminSaveRoster(teams);
    });
  });

  container.querySelector('#btnSaveTeams').addEventListener('click', () => {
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

  // Auto-fill constant in pool editor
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

  container.querySelector('#btnSavePools').addEventListener('click', () => {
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
      antiCheatTokens: tokens,
      isDemo: tournament.meta?.isDemo ?? false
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
