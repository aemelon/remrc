/**
 * Re：幻律杯 (MIRAGE RHYTHM CUP) — Main Application Controller
 * Plan B: 30-Player Accounts + Score Upload & Handcam Video Viewer + Supabase Realtime
 */

import { loadChartsDb } from './charts-db.js?v=20261207c';
import { computeTournamentStandings, getScheduleStatus, formatCountdown, groupSubmissionsByVideo, normalizeAnnouncementImages } from './rules.js?v=20261207c';
import {
  fetchTournamentState, loadSession, saveSession, loginAccount, changeMyPassword,
  submitPlayerScores, supplementSubmissionSheet, deleteSubmission, adminAction, subscribeRealtimeUpdates
} from './backend.js?v=20261207c';
import { renderScoreboard } from './ui-scoreboard.js?v=20261207c';
import { renderIntake, handleImageFile } from './ui-intake.js?v=20261207c';
import { renderAdmin } from './ui-admin.js?v=20261207c';
import { openHandcamModal } from './video-helper.js?v=20261207c';
import { initThemeSwitcher } from './theme.js?v=20261207c';
import { initDeviceAdaptation } from './device.js?v=20261207c';

const appState = {
  tab: 'scoreboard',
  selectedRound: 'all',
  expandedTeamIds: new Set(['team-a']),
  annSearch: '',
  annTag: 'all',
  expandedAnnIds: null,
  tournament: null,
  session: loadSession(),
  backendMode: 'local',
  sourceLabel: 'Loading…',
  lastSyncAt: null,
  unsubscribeRealtime: null,
  admin: { handcamFilter: 'attention' },
  intake: {
    round: 1,
    teamId: '',
    playerId: '',
    handcamRaw: '',
    handcamCode: '',
    contactSheetDataUrl: '',
    contactSheetBase64: '',
    videoDurationSeconds: null,
    sheetSizeKB: 0,
    sheetProgress: '',
    previewUrl: '',
    imageDataUrl: '',
    busy: false,
    progressText: '',
    errorText: '',
    recognition: null
  }
};

function esc(str) {
  return String(str ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function showToast(msg, type = 'info') {
  const host = document.getElementById('toastHost');
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.textContent = msg;
  host.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 260);
  }, 3800);
}

function updateTopHud() {
  const syncEl = document.getElementById('syncMeta');
  if (syncEl) {
    const timeStr = appState.lastSyncAt
      ? appState.lastSyncAt.toLocaleTimeString('zh-CN', { hour12: false })
      : '--:--:--';
    syncEl.innerHTML = `
      <span class="live-dot ${appState.backendMode === 'local' ? 'warn' : ''}"></span>
      <span>${esc(appState.sourceLabel)}</span>
      <span class="mono muted">${timeStr}</span>
    `;
  }

  // Pending video-group count badge (3 songs sharing 1 video = 1 badge item!)
  if (appState.tournament) {
    const needAuditGroups = groupSubmissionsByVideo(appState.tournament.submissions || [])
      .filter(g => ['pending', 'ai_review', 'ai_flag'].includes(g.handcamStatus)).length;
    document.querySelectorAll('.nav-pending-badge').forEach(badge => {
      badge.textContent = needAuditGroups;
      badge.style.display = needAuditGroups > 0 ? 'inline-flex' : 'none';
    });
  }

  // Account button in top bar
  const accountCluster = document.getElementById('accountCluster');
  if (accountCluster) {
    const user = appState.session?.user;
    if (user) {
      accountCluster.innerHTML = `
        <button class="btn-secondary small" id="btnAccountMenu" title="修改密码 / 退出登录">
          <span class="mono">${esc(user.accountCode)}</span> · ${esc(user.name)}
        </button>`;
      accountCluster.querySelector('#btnAccountMenu').addEventListener('click', openAccountMenuModal);
    } else {
      accountCluster.innerHTML = `<button class="btn-primary small" id="btnTopLogin">选手登录</button>`;
      accountCluster.querySelector('#btnTopLogin').addEventListener('click', () => openLoginModal());
    }
  }

  document.querySelectorAll('.nav-btn[data-tab], .mob-tab-btn[data-tab]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === appState.tab);
  });
}

function openLoginModal(prefillCode = '') {
  document.getElementById('authModalBackdrop')?.remove();
  const isDemo = Boolean(appState.tournament?.meta?.isDemo);
  const backdrop = document.createElement('div');
  backdrop.id = 'authModalBackdrop';
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal-dialog modal-sm" role="dialog" aria-modal="true">
      <div class="modal-head">
        <div>
          <h3>Re：幻律杯 账号登录</h3>
          <div class="sub">使用主办方下发的个人参赛账号（如 A1~J3）或管理员账号</div>
        </div>
        <button class="btn-icon" id="btnCloseAuthModal">✕</button>
      </div>
      <form class="modal-body" id="loginForm">
        <label class="field" style="margin-bottom:12px">
          <span>参赛账号（区分 A1~J3 / ADMIN）</span>
          <input type="text" id="loginCode" value="${esc(prefillCode)}" placeholder="例如 A1 或 ADMIN" required autofocus>
        </label>
        <label class="field" style="margin-bottom:14px">
          <span>登录密码</span>
          <input type="password" id="loginPwd" placeholder="输入密码" required>
        </label>
        ${isDemo ? `<div class="rec-note">演示模式测试账号：选手 <code>A1</code>~<code>J3</code> 密码 <code>phi2026</code> · 管理员 <code>ADMIN</code> 密码 <code>remrc2026</code></div>` : ''}
        <div class="error-box" id="loginErr" style="display:none"></div>
        <button type="submit" class="btn-primary" style="width:100%">登录</button>
      </form>
    </div>
  `;
  document.body.appendChild(backdrop);

  const close = () => backdrop.remove();
  backdrop.querySelector('#btnCloseAuthModal').addEventListener('click', close);
  backdrop.addEventListener('click', e => { if (e.target === backdrop) close(); });

  backdrop.querySelector('#loginForm').addEventListener('submit', async e => {
    e.preventDefault();
    const code = backdrop.querySelector('#loginCode').value.trim();
    const pwd = backdrop.querySelector('#loginPwd').value;
    const errEl = backdrop.querySelector('#loginErr');
    errEl.style.display = 'none';
    try {
      const sess = await loginAccount(code, pwd, appState.tournament);
      appState.session = sess;
      close();
      showToast(`欢迎回来，${sess.user.accountCode} · ${sess.user.name}`, 'success');
      renderActiveView();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.style.display = 'block';
    }
  });
}

function openAccountMenuModal() {
  document.getElementById('authModalBackdrop')?.remove();
  const user = appState.session?.user;
  if (!user) return;
  const backdrop = document.createElement('div');
  backdrop.id = 'authModalBackdrop';
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal-dialog modal-sm" role="dialog" aria-modal="true">
      <div class="modal-head">
        <div>
          <h3>账号设置 · ${esc(user.accountCode)}</h3>
          <div class="sub">${esc(user.name)}（${user.role === 'admin' ? '赛事管理员' : '参赛选手'}）</div>
        </div>
        <button class="btn-icon" id="btnCloseAccModal">✕</button>
      </div>
      <form class="modal-body" id="pwdForm">
        <label class="field" style="margin-bottom:12px">
          <span>修改我的登录密码（至少 4 位）</span>
          <input type="password" id="newPwdInput" placeholder="输入新密码" minlength="4" required>
        </label>
        <div class="btn-row" style="justify-content:space-between">
          <button type="submit" class="btn-primary">保存新密码</button>
          <button type="button" class="btn-danger" id="btnLogout">退出登录</button>
        </div>
      </form>
    </div>
  `;
  document.body.appendChild(backdrop);

  const close = () => backdrop.remove();
  backdrop.querySelector('#btnCloseAccModal').addEventListener('click', close);
  backdrop.addEventListener('click', e => { if (e.target === backdrop) close(); });

  backdrop.querySelector('#pwdForm').addEventListener('submit', async e => {
    e.preventDefault();
    try {
      await changeMyPassword(backdrop.querySelector('#newPwdInput').value, appState.tournament);
      showToast('密码已更新！', 'success');
      close();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  backdrop.querySelector('#btnLogout').addEventListener('click', () => {
    saveSession(null);
    appState.session = null;
    close();
    showToast('已退出登录', 'info');
    renderActiveView();
  });
}

function openSubmissionViewer(subId) {
  const allSubs = appState.tournament?.submissions || [];
  const sub = allSubs.find(s => s.id === subId);
  if (!sub) return;
  const siblingItems = allSubs.filter(s =>
    Number(s.round) === Number(sub.round) &&
    s.playerId === sub.playerId &&
    (s.handcamUrl || s.handcamRaw || s.id) === (sub.handcamUrl || sub.handcamRaw || sub.id)
  );
  let playerName = sub.playerId;
  let teamName = sub.teamId;
  for (const t of (appState.tournament?.teams || [])) {
    if (t.id === sub.teamId) teamName = t.name;
    for (const p of (t.players || [])) {
      if (p.id === sub.playerId) playerName = `${p.accountCode} · ${p.name}`;
    }
  }
  const isAdmin = appState.session?.user?.role === 'admin';
  const isOwner = Boolean(appState.session?.user && appState.session.user.id === sub.playerId);
  openHandcamModal(sub, {
    playerName,
    teamName,
    siblingItems,
    isAdmin,
    isOwner,
    onAdminSetStatus: isAdmin ? async (idsOrId, status) => {
      await handleSetHandcamStatus(idsOrId, status);
    } : null,
    onGradeWithSheet: (isAdmin || isOwner) ? async (id, base64, durationSeconds) => {
      try {
        const res = await supplementSubmissionSheet(id, base64, durationSeconds, appState.tournament);
        showToast(`AI 核验完成（同步更新 ${res.updated || 1} 曲）：${res.report?.reason || res.status}`, 'success');
        await refreshData();
      } catch (err) {
        showToast(err.message, 'error');
      }
    } : null
  });
}

async function handleSetHandcamStatus(idsOrId, status) {
  const ids = (Array.isArray(idsOrId) ? idsOrId : [idsOrId]).filter(Boolean);
  if (!ids.length) return;
  try {
    const res = await adminAction('set_handcam_status', { submissionId: ids[0], submissionIds: ids, status }, appState.tournament);
    // Backwards-compatible fallback if Edge Function hasn't been redeployed yet (returns { ok: true } without updated count)
    if (ids.length > 1 && (!res || res.updated === undefined)) {
      await Promise.all(
        ids.slice(1).map(id => adminAction('set_handcam_status', { submissionId: id, status }, appState.tournament))
      );
    }
    showToast(`已同步更新该录像下 ${ids.length} 首曲目的审核状态`, 'success');
    await refreshData();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function renderActiveView() {
  updateTopHud();
  const root = document.getElementById('appRoot');
  if (!appState.tournament) {
    root.innerHTML = `<div class="empty-state">正在加载 Re：幻律杯实时赛况与 329 首 Phigros 官方谱面定数库…</div>`;
    return;
  }

  const standings = computeTournamentStandings(appState.tournament);

  if (appState.tab === 'scoreboard') {
    renderScoreboard(root, appState.tournament, standings, appState, {
      onSelectRound: r => { appState.selectedRound = r; renderActiveView(); },
      onToggleTeam: tid => {
        if (appState.expandedTeamIds.has(tid)) appState.expandedTeamIds.delete(tid);
        else appState.expandedTeamIds.add(tid);
        renderActiveView();
      },
      onToggleAllTeams: ids => {
        if (appState.expandedTeamIds.size === ids.length) appState.expandedTeamIds.clear();
        else ids.forEach(id => appState.expandedTeamIds.add(id));
        renderActiveView();
      },
      onGoUpload: () => {
        appState.tab = 'intake';
        renderActiveView();
      },
      onToggleAllAnn: () => {
        appState.showAllAnnouncements = !appState.showAllAnnouncements;
        renderActiveView();
      },
      onEditAnnouncement: ann => {
        const saved = appState.tournament?.roundPools?._announcements;
        const isSaved = ann && Array.isArray(saved) && saved.some(x => x.id === ann.id);
        appState.admin.annDraft = ann
          ? {
              editingId: isSaved ? ann.id : null,
              title: ann.title || '',
              roundTag: ann.roundTag || `R${getScheduleStatus().activeRound}`,
              pinned: Boolean(ann.pinned),
              content: ann.content || '',
              images: normalizeAnnouncementImages(ann)
            }
          : null;
        appState.tab = 'admin';
        renderActiveView();
        setTimeout(() => {
          document.getElementById('adminAnnSection')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 60);
      },
      onWatchHandcam: subId => openSubmissionViewer(subId),
      onDeleteSubmission: async subId => {
        if (!confirm('确定撤回该条成绩记录吗？')) return;
        try {
          await deleteSubmission(subId, appState.tournament);
          showToast('已撤回成绩记录', 'info');
          await refreshData();
        } catch (err) {
          showToast(err.message, 'error');
        }
      }
    });
  } else if (appState.tab === 'intake') {
    renderIntake(root, appState.tournament, appState.intake, appState.session, {
      onOpenLogin: () => openLoginModal(),
      onUpdateIntake: patch => { Object.assign(appState.intake, patch); renderActiveView(); },
      onToast: showToast,
      onSubmit: async payload => {
        try {
          showToast(payload.contactSheetBase64 ? '正在提交并当场进行 AI 九宫格手元核验（约 5 秒）…' : '正在提交成绩并触发云端手元核验…', 'info');
          const created = await submitPlayerScores(payload, appState.tournament);
          const first = created[0];
          const statusMsg = first?.handcamStatus === 'ai_pass'
            ? '✓ AI 手元核验已直接通过！'
            : (first?.handcamStatus === 'ai_review' || first?.handcamStatus === 'ai_flag'
              ? `AI 已出报告：${first.aiReport?.reason || '建议复核'}`
              : '云端 24h AI 批阅已自动排队（B 站视频约 30–60 秒出结果）');
          showToast(`已提交 ${created.length} 条成绩！${statusMsg}`, 'success');
          appState.intake.recognition = null;
          appState.intake.previewUrl = '';
          appState.intake.imageDataUrl = '';
          appState.intake.handcamRaw = '';
          appState.intake.handcamCode = '';
          appState.intake.contactSheetDataUrl = '';
          appState.intake.contactSheetBase64 = '';
          appState.intake.videoDurationSeconds = null;
          appState.intake.sheetSizeKB = 0;
          appState.tab = 'scoreboard';
          await refreshData();
        } catch (err) {
          showToast(err.message, 'error');
        }
      }
    });
  } else if (appState.tab === 'admin') {
    renderAdmin(root, appState.tournament, appState.session, appState.admin, {
      onOpenLogin: code => openLoginModal(code),
      onToast: showToast,
      onSetHandcamFilter: f => { appState.admin.handcamFilter = f; renderActiveView(); },
      onWatchHandcam: subId => openSubmissionViewer(subId),
      onAdminSetHandcamStatus: handleSetHandcamStatus,
      onSupabaseConfigSaved: async () => {
        saveSession(null);
        appState.session = null;
        showToast('云端后端配置已保存，正在重新拉取最新赛况…', 'success');
        await refreshData();
        await initRealtime();
      },
      onUploadAnnouncementImage: async imageDataUrl => {
        const res = await adminAction('upload_announcement_image', { imageDataUrl }, appState.tournament);
        return res?.url || null;
      },
      onAdminUpdateConfig: async (cfgPayload, successMsg = '已保存轮次与曲池配置') => {
        try {
          await adminAction('update_config', cfgPayload, appState.tournament);
          showToast(successMsg, 'success');
          await refreshData();
        } catch (err) {
          showToast(err.message, 'error');
        }
      },
      onAdminSaveRoster: async teams => {
        try {
          await adminAction('update_roster', { teams }, appState.tournament);
          showToast('已保存 10 组 30 人账号与分组名单', 'success');
          await refreshData();
        } catch (err) {
          showToast(err.message, 'error');
        }
      },
      onBatchResetPasswords: async () => {
        try {
          const res = await adminAction('reset_passwords', {}, appState.tournament);
          showToast(`已重置 ${res.credentials?.length || 0} 名选手密码并导出 CSV 分发清单`, 'success');
          return res.credentials || [];
        } catch (err) {
          showToast(err.message, 'error');
          return [];
        }
      },
      onClearDemo: async () => {
        try {
          appState.tournament.submissions = [];
          await adminAction('update_config', {
            activeRound: appState.tournament.meta?.activeRound || 1,
            roundPools: appState.tournament.roundPools,
            antiCheatTokens: appState.tournament.meta?.antiCheatTokens,
            isDemo: false
          }, appState.tournament);
          showToast('已清空演示成绩，正式赛已就绪！', 'success');
          await refreshData();
        } catch (err) {
          showToast(err.message, 'error');
        }
      }
    });
  }
}

async function refreshData() {
  try {
    const res = await fetchTournamentState();
    appState.tournament = res.data;
    appState.backendMode = res.mode;
    appState.sourceLabel = res.sourceLabel;
    appState.lastSyncAt = new Date();
    const sched = getScheduleStatus();
    if (!appState.intake._userPickedRound) {
      appState.intake.round = sched.activeRound;
    }
    renderActiveView();
  } catch (err) {
    showToast(`数据拉取失败: ${err.message}`, 'error');
  }
}

async function initRealtime() {
  if (appState.unsubscribeRealtime) {
    appState.unsubscribeRealtime();
    appState.unsubscribeRealtime = null;
  }
  appState.unsubscribeRealtime = await subscribeRealtimeUpdates(() => {
    refreshData();
  });
}

function startDdlClockTicker() {
  let lastRound = getScheduleStatus().activeRound;
  let lastPhase = getScheduleStatus().phase;
  setInterval(() => {
    const st = getScheduleStatus();
    const txt = st.phase === 'ended' ? '已截止' : formatCountdown(st.remainingMs);
    document.querySelectorAll('[data-ddl-clock]').forEach(el => {
      el.textContent = txt;
    });
    if (st.activeRound !== lastRound || st.phase !== lastPhase) {
      lastRound = st.activeRound;
      lastPhase = st.phase;
      appState.intake.round = st.activeRound;
      appState.intake._userPickedRound = false;
      showToast(`已到达截止时间，系统自动切换至 R${st.activeRound}！`, 'info');
      renderActiveView();
    }
  }, 1000);
}

async function init() {
  initThemeSwitcher();
  initDeviceAdaptation();
  startDdlClockTicker();
  document.querySelectorAll('.nav-btn[data-tab], .mob-tab-btn[data-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      appState.tab = btn.dataset.tab;
      window.scrollTo({ top: 0, behavior: 'smooth' });
      renderActiveView();
    });
  });

  document.getElementById('btnManualRefresh')?.addEventListener('click', async () => {
    await refreshData();
    showToast('已刷新最新实时赛况', 'info');
  });

  // Global Ctrl+V paste on upload tab
  window.addEventListener('paste', e => {
    if (!appState.session?.user) return;
    const items = e.clipboardData?.items || [];
    for (const item of items) {
      if (item.type && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          appState.tab = 'intake';
          renderActiveView();
          handleImageFile(file, appState.tournament, appState.intake, {
            onUpdateIntake: patch => { Object.assign(appState.intake, patch); renderActiveView(); }
          });
          showToast('已粘贴成绩截图，正在识别…', 'info');
          break;
        }
      }
    }
  });

  try {
    await loadChartsDb();
  } catch (err) {
    showToast(err.message, 'error');
  }

  await refreshData();
  await initRealtime();
}

init();
