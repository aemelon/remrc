/**
 * Re：幻律杯 (MIRAGE RHYTHM CUP) — Main Application Controller
 * Plan B: 30-Player Accounts + Score Upload & Handcam Video Viewer + Supabase Realtime
 */

import { loadChartsDb, getChartsDb, matchPhigrosChart } from './charts-db.js?v=20261219c';
import { attachSongCombobox, matchSongInput } from './song-picker.js?v=20270101a';
import {
  ROUND_DEFS, computeEntryMetrics, computeTournamentStandings, getScheduleStatus,
  getRoundWindowState, formatCountdown, groupSubmissionsByVideo, dedupePlayerRoundSubmissions,
  normalizeAnnouncementImages, parseAdjustmentFactor, formatAdjustmentFormula, getScoreAdjustmentConfig
} from './rules.js?v=20270101a';
import {
  fetchTournamentState, loadCachedTournamentSnapshot, loadSession, saveSession, loginAccount, registerViewerAccount, changeMyPassword,
  fetchMySecurityQuestion, saveMySecurityQuestion, lookupSecurityQuestion, resetPasswordBySecurityQuestion,
  submitPlayerScores, supplementSubmissionSheet, updateSubmission, deleteSubmission, adminAction, subscribeRealtimeUpdates,
  fetchStoryArchive, unlockStoryChapter, markStoryChapterRead, fetchAdminStory, saveAdminStory, resetAllStoryUnlocks,
  consumeSessionExpiredNotice, getLastLoginAccountCode, refreshAuthSessionIfNeeded
} from './backend.js?v=20270101a';
import { renderScoreboard } from './ui-scoreboard.js?v=20270101a';
import { renderStoryArchive, stopStoryMode } from './ui-story.js?v=20261215a';
import { renderIntake, handleImageFile } from './ui-intake.js?v=20270101a';
import { renderAdmin } from './ui-admin.js?v=20270101a';
import { openHandcamModal } from './video-helper.js?v=20270101a';
import { initThemeSwitcher } from './theme.js?v=20261215a';
import { initDeviceAdaptation } from './device.js?v=20261215a';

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
  loadError: null,
  usingCachedSnapshot: false,
  cachedSnapshotAt: null,
  unsubscribeRealtime: null,
  admin: {
    handcamFilter: 'attention',
    storyAdmin: { loading: false, loaded: false, error: '', chapters: [], unlockStats: {} }
  },
  story: {
    loading: false,
    loaded: false,
    error: '',
    data: null,
    selectedRound: 1,
    activeChapterId: null
  },
  intake: {
    round: 1,
    teamId: '',
    playerId: '',
    handcamRaw: '',
    handcamCode: '',
    contactSheetDataUrl: '',
    contactSheetBase64: '',
    settlementPreviewDataUrl: '',
    settlementDetected: null,
    videoDurationSeconds: null,
    sheetSizeKB: 0,
    frameCount: 0,
    timelineReport: null,
    gameplayWindowText: '',
    sheetProgress: '',
    previewUrl: '',
    imageDataUrl: '',
    slotImages: [null, null, null],
    busy: false,
    submitting: false,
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
    const needAuditGroups = groupSubmissionsByVideo(appState.tournament.submissions || [], { tournament: appState.tournament })
      .filter(g => ['pending', 'ai_review', 'ai_flag'].includes(g.handcamStatus)).length;
    document.querySelectorAll('.nav-pending-badge').forEach(badge => {
      badge.textContent = needAuditGroups;
      badge.style.display = needAuditGroups > 0 ? 'inline-flex' : 'none';
    });
  }

  // Account button in top bar (only rewrite DOM when auth signature changes so Realtime ticks never drop clicks)
  const accountCluster = document.getElementById('accountCluster');
  if (accountCluster) {
    const user = appState.session?.user;
    const authSig = user ? `${user.role}:${user.accountCode}:${user.name}` : 'guest';
    if (accountCluster.dataset.authSig !== authSig) {
      accountCluster.dataset.authSig = authSig;
      if (user) {
        const rolePrefix = user.role === 'viewer' ? '观测员' : user.accountCode;
        accountCluster.innerHTML = `
          <button type="button" class="btn-secondary small" id="btnAccountMenu" title="账号安全 / 密保问题 / 退出登录">
            <span class="mono">${esc(rolePrefix)}</span> · ${esc(user.name)}
          </button>`;
      } else {
        accountCluster.innerHTML = `<button type="button" class="btn-primary small" id="btnTopLogin">登录 / 注册</button>`;
      }
    }
  }

  document.querySelectorAll('.nav-btn[data-tab], .mob-tab-btn[data-tab]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === appState.tab);
  });
}

const PRESET_SECURITY_QUESTIONS = [
  '你最喜欢的 Phigros 曲目是？',
  '你第一首收掉（AP / φ）的 IN 或 AT 曲目是？',
  '你最喜欢的动漫/游戏角色是谁？',
  '你出生的城市或最喜欢的城市是？',
  '你最常用的游戏昵称或网名是？',
];

function formatRoleLabel(role) {
  if (role === 'admin') return '赛事管理员';
  if (role === 'viewer') return '非选手账号（观测员）';
  return '参赛选手';
}

function openLoginModal(prefillCode = '', initialMode = 'login') {
  document.getElementById('authModalBackdrop')?.remove();
  if (!prefillCode) prefillCode = getLastLoginAccountCode();
  const isDemo = Boolean(appState.tournament?.meta?.isDemo);
  const backdrop = document.createElement('div');
  backdrop.id = 'authModalBackdrop';
  backdrop.className = 'modal-backdrop';

  let mode = ['login', 'register', 'reset'].includes(initialMode) ? initialMode : 'login';
  let resetLookup = null; // { accountCode, name, role, question }

  const close = () => backdrop.remove();

  const renderModal = () => {
    backdrop.innerHTML = `
      <div class="modal-dialog modal-sm auth-modal-card" role="dialog" aria-modal="true">
        <div class="modal-head">
          <div>
            <h3>${mode === 'login' ? 'Re：幻律杯 账号登录' : (mode === 'register' ? '注册非选手账号' : '密保重置密码')}</h3>
            <div class="sub">
              ${mode === 'login'
                ? '支持选手账号（A1~J3）、已注册非选手账号及管理员登录'
                : (mode === 'register'
                  ? '观赛与阅读完整「幻律档案」专用（不可提交比赛成绩）'
                  : '通过已设置的密保问题自助重设登录密码')}
            </div>
          </div>
          <button class="btn-icon" id="btnCloseAuthModal">✕</button>
        </div>

        <div class="auth-mode-tabs">
          <button type="button" class="auth-tab-btn ${mode === 'login' ? 'active' : ''}" data-auth-mode="login">账号登录</button>
          <button type="button" class="auth-tab-btn ${mode === 'register' ? 'active' : ''}" data-auth-mode="register">注册非选手</button>
          <button type="button" class="auth-tab-btn ${mode === 'reset' ? 'active' : ''}" data-auth-mode="reset">忘记密码</button>
        </div>

        ${mode === 'login' ? `
          <form class="modal-body" id="loginForm">
            <label class="field" style="margin-bottom:12px">
              <span>账号名或昵称（选手 A1~J3 / 非选手账号 / ADMIN）</span>
              <input type="text" id="loginCode" value="${esc(prefillCode)}" placeholder="例如 E2、你的注册账号或昵称" required autofocus>
            </label>
            <label class="field" style="margin-bottom:10px">
              <span>登录密码</span>
              <input type="password" id="loginPwd" placeholder="输入密码" required>
            </label>
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;font-size:12.5px">
              <button type="button" class="auth-text-link" id="btnGoRegister">还没有账号？注册非选手账号</button>
              <button type="button" class="auth-text-link" id="btnGoReset">忘记密码？</button>
            </div>
            ${isDemo ? `<div class="rec-note">演示模式测试账号：选手 <code>A1</code>~<code>J3</code> 密码 <code>phi2026</code> · 管理员 <code>ADMIN</code> 密码 <code>remrc2026</code></div>` : ''}
            <div class="error-box" id="authErr" style="display:none"></div>
            <button type="submit" class="btn-primary" id="btnAuthSubmit" style="width:100%">登录</button>
          </form>
        ` : mode === 'register' ? `
          <form class="modal-body" id="registerForm">
            <div class="rec-note" style="margin-bottom:12px">
              ✦ <strong>非选手账号（观测员）</strong>可浏览完整赛况、曲池与公告，并云端同步解锁阅读<strong>完整「幻律档案」剧情</strong>；仅不可提交比赛成绩。
            </div>
            <div class="form-grid-2" style="gap:10px;margin-bottom:10px">
              <label class="field">
                <span>登录账号名（2–24位英文/数字/_/-）</span>
                <input type="text" id="regCode" placeholder="例如 mirage_fan" pattern="[A-Za-z0-9_\\-]{2,24}" required autofocus>
              </label>
              <label class="field">
                <span>显示昵称（1–24字符）</span>
                <input type="text" id="regName" placeholder="例如 星海观测者" maxlength="24" required>
              </label>
            </div>
            <div class="form-grid-2" style="gap:10px;margin-bottom:12px">
              <label class="field">
                <span>设置密码（至少 4 位，建议 6 位以上）</span>
                <input type="password" id="regPwd" placeholder="输入密码" minlength="4" maxlength="72" required>
              </label>
              <label class="field">
                <span>确认密码</span>
                <input type="password" id="regPwd2" placeholder="再次输入密码" minlength="4" maxlength="72" required>
              </label>
            </div>
            <div class="auth-sec-box">
              <div class="auth-sec-title">🛡 密保问题（推荐设置，忘记密码时可自助找回）</div>
              <label class="field" style="margin-bottom:8px">
                <span>选择或自定义密保问题</span>
                <select id="regSecPreset">
                  <option value="">暂不设置（日后可在账号设置中补充）</option>
                  ${PRESET_SECURITY_QUESTIONS.map(q => `<option value="${esc(q)}">${esc(q)}</option>`).join('')}
                  <option value="__custom__">✎ 自定义密保问题…</option>
                </select>
              </label>
              <label class="field" id="regSecCustomWrap" style="display:none;margin-bottom:8px">
                <span>自定义密保问题</span>
                <input type="text" id="regSecCustom" placeholder="例如：我最喜欢的一句台词是？" maxlength="100">
              </label>
              <label class="field" id="regSecAnsWrap" style="display:none">
                <span>密保答案（不区分大小写，服务端高强度加密存储）</span>
                <input type="text" id="regSecAns" placeholder="输入密保答案" maxlength="100" autocomplete="off">
              </label>
            </div>
            <div class="error-box" id="authErr" style="display:none;margin-top:10px"></div>
            <button type="submit" class="btn-primary" id="btnAuthSubmit" style="width:100%;margin-top:12px">注册并自动登录</button>
          </form>
        ` : `
          <div class="modal-body">
            ${!resetLookup ? `
              <form id="resetLookupForm">
                <label class="field" style="margin-bottom:12px">
                  <span>输入需要找回密码的账号名或昵称</span>
                  <input type="text" id="rstLookupCode" value="${esc(prefillCode)}" placeholder="支持选手账号（如 E2）或已注册的非选手账号" required autofocus>
                </label>
                <div class="error-box" id="authErr" style="display:none"></div>
                <button type="submit" class="btn-primary" id="btnAuthSubmit" style="width:100%">下一步：查询密保问题 →</button>
              </form>
            ` : `
              <form id="resetConfirmForm">
                <div class="rec-note" style="margin-bottom:12px">
                  正在为 <strong>${esc(resetLookup.accountCode)} · ${esc(resetLookup.name)}</strong>（${formatRoleLabel(resetLookup.role)}）重置密码
                  <button type="button" class="auth-text-link" id="btnResetSwitchAcc" style="margin-left:8px">换个账号</button>
                </div>
                <div class="auth-sec-question-card" style="margin-bottom:12px">
                  <div class="sub" style="margin-bottom:4px">密保问题</div>
                  <div style="font-weight:700;font-size:14.5px">${esc(resetLookup.question)}</div>
                </div>
                <label class="field" style="margin-bottom:10px">
                  <span>密保答案</span>
                  <input type="text" id="rstAnswer" placeholder="输入你设置的密保答案" autocomplete="off" required autofocus>
                </label>
                <div class="form-grid-2" style="gap:10px;margin-bottom:12px">
                  <label class="field">
                    <span>新密码（至少 4 位）</span>
                    <input type="password" id="rstNewPwd" placeholder="输入新密码" minlength="4" maxlength="72" required>
                  </label>
                  <label class="field">
                    <span>确认新密码</span>
                    <input type="password" id="rstNewPwd2" placeholder="再次输入新密码" minlength="4" maxlength="72" required>
                  </label>
                </div>
                <div class="error-box" id="authErr" style="display:none"></div>
                <button type="submit" class="btn-primary" id="btnAuthSubmit" style="width:100%">验证密保并重置密码</button>
              </form>
            `}
          </div>
        `}
      </div>
    `;

    backdrop.querySelector('#btnCloseAuthModal')?.addEventListener('click', close);
    backdrop.querySelectorAll('[data-auth-mode]').forEach(btn => {
      btn.addEventListener('click', () => {
        mode = btn.dataset.authMode;
        resetLookup = null;
        renderModal();
      });
    });
    backdrop.querySelector('#btnGoRegister')?.addEventListener('click', () => { mode = 'register'; renderModal(); });
    backdrop.querySelector('#btnGoReset')?.addEventListener('click', () => { mode = 'reset'; resetLookup = null; renderModal(); });

    const showErr = (msg) => {
      const errEl = backdrop.querySelector('#authErr');
      if (errEl) { errEl.textContent = msg; errEl.style.display = 'block'; }
    };

    if (mode === 'login') {
      backdrop.querySelector('#loginForm')?.addEventListener('submit', async e => {
        e.preventDefault();
        const code = backdrop.querySelector('#loginCode').value.trim();
        const pwd = backdrop.querySelector('#loginPwd').value;
        const btn = backdrop.querySelector('#btnAuthSubmit');
        const errEl = backdrop.querySelector('#authErr');
        if (errEl) errEl.style.display = 'none';
        if (btn) { btn.disabled = true; btn.textContent = '登录中…'; }
        try {
          const sess = await loginAccount(code, pwd, appState.tournament);
          appState.session = sess;
          appState.story.loaded = false;
          appState.admin.storyAdmin.loaded = false;
          close();
          showToast(`欢迎回来，${sess.user.accountCode} · ${sess.user.name}（${formatRoleLabel(sess.user.role)}）`, 'success');
          renderActiveView();
        } catch (err) {
          showErr(err.message);
          if (btn) { btn.disabled = false; btn.textContent = '登录'; }
        }
      });
    } else if (mode === 'register') {
      const presetSel = backdrop.querySelector('#regSecPreset');
      const customWrap = backdrop.querySelector('#regSecCustomWrap');
      const ansWrap = backdrop.querySelector('#regSecAnsWrap');
      const syncSecFields = () => {
        const v = presetSel?.value || '';
        if (customWrap) customWrap.style.display = v === '__custom__' ? 'flex' : 'none';
        if (ansWrap) ansWrap.style.display = v ? 'flex' : 'none';
      };
      presetSel?.addEventListener('change', syncSecFields);

      backdrop.querySelector('#registerForm')?.addEventListener('submit', async e => {
        e.preventDefault();
        const accountCode = backdrop.querySelector('#regCode').value.trim();
        const name = backdrop.querySelector('#regName').value.trim();
        const password = backdrop.querySelector('#regPwd').value;
        const password2 = backdrop.querySelector('#regPwd2').value;
        const presetVal = presetSel?.value || '';
        const securityQuestion = presetVal === '__custom__'
          ? (backdrop.querySelector('#regSecCustom')?.value || '').trim()
          : presetVal;
        const securityAnswer = (backdrop.querySelector('#regSecAns')?.value || '').trim();

        if (password !== password2) return showErr('两次输入的密码不一致');
        if (securityQuestion && !securityAnswer) return showErr('已选择密保问题，请填写密保答案');

        const btn = backdrop.querySelector('#btnAuthSubmit');
        const errEl = backdrop.querySelector('#authErr');
        if (errEl) errEl.style.display = 'none';
        if (btn) { btn.disabled = true; btn.textContent = '注册中…'; }
        try {
          const sess = await registerViewerAccount({
            accountCode, name, password, securityQuestion, securityAnswer
          }, appState.tournament);
          appState.session = sess;
          appState.story.loaded = false;
          close();
          showToast(`注册成功！已登录非选手账号 ${sess.user.accountCode} · ${sess.user.name}`, 'success');
          renderActiveView();
        } catch (err) {
          showErr(err.message);
          if (btn) { btn.disabled = false; btn.textContent = '注册并自动登录'; }
        }
      });
    } else if (mode === 'reset' && !resetLookup) {
      backdrop.querySelector('#resetLookupForm')?.addEventListener('submit', async e => {
        e.preventDefault();
        const code = backdrop.querySelector('#rstLookupCode').value.trim();
        const btn = backdrop.querySelector('#btnAuthSubmit');
        const errEl = backdrop.querySelector('#authErr');
        if (errEl) errEl.style.display = 'none';
        if (btn) { btn.disabled = true; btn.textContent = '查询中…'; }
        try {
          const res = await lookupSecurityQuestion(code);
          resetLookup = res;
          prefillCode = res.accountCode;
          renderModal();
        } catch (err) {
          showErr(err.message);
          if (btn) { btn.disabled = false; btn.textContent = '下一步：查询密保问题 →'; }
        }
      });
    } else if (mode === 'reset' && resetLookup) {
      backdrop.querySelector('#btnResetSwitchAcc')?.addEventListener('click', () => {
        resetLookup = null;
        renderModal();
      });
      backdrop.querySelector('#resetConfirmForm')?.addEventListener('submit', async e => {
        e.preventDefault();
        const securityAnswer = backdrop.querySelector('#rstAnswer').value.trim();
        const newPassword = backdrop.querySelector('#rstNewPwd').value;
        const newPassword2 = backdrop.querySelector('#rstNewPwd2').value;
        if (newPassword !== newPassword2) return showErr('两次输入的新密码不一致');
        const btn = backdrop.querySelector('#btnAuthSubmit');
        const errEl = backdrop.querySelector('#authErr');
        if (errEl) errEl.style.display = 'none';
        if (btn) { btn.disabled = true; btn.textContent = '校验并重置中…'; }
        try {
          const res = await resetPasswordBySecurityQuestion({
            accountCode: resetLookup.accountCode,
            securityAnswer,
            newPassword,
          });
          showToast(`✓ 账号 ${res.accountCode} 密码已重置，请使用新密码登录`, 'success');
          prefillCode = res.accountCode;
          resetLookup = null;
          mode = 'login';
          renderModal();
        } catch (err) {
          showErr(err.message);
          if (btn) { btn.disabled = false; btn.textContent = '验证密保并重置密码'; }
        }
      });
    }
  };

  document.body.appendChild(backdrop);
  backdrop.addEventListener('click', e => { if (e.target === backdrop) close(); });
  renderModal();
}

function openAccountMenuModal() {
  document.getElementById('authModalBackdrop')?.remove();
  const user = appState.session?.user;
  if (!user) return;
  const backdrop = document.createElement('div');
  backdrop.id = 'authModalBackdrop';
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal-dialog modal-sm auth-modal-card" role="dialog" aria-modal="true">
      <div class="modal-head">
        <div>
          <h3>账号与安全 · ${esc(user.accountCode)}</h3>
          <div class="sub">${esc(user.name)}（${formatRoleLabel(user.role)}）</div>
        </div>
        <button class="btn-icon" id="btnCloseAccModal">✕</button>
      </div>
      <div class="modal-body" style="display:flex;flex-direction:column;gap:16px">
        <form id="pwdForm">
          <div class="auth-sec-title" style="margin-bottom:8px">🔑 修改登录密码</div>
          <div class="form-grid-2" style="gap:8px;margin-bottom:10px">
            <label class="field">
              <span>新密码（至少 4 位）</span>
              <input type="password" id="newPwdInput" placeholder="输入新密码" minlength="4" maxlength="72" required>
            </label>
            <label class="field">
              <span>确认新密码</span>
              <input type="password" id="newPwdInput2" placeholder="再次输入新密码" minlength="4" maxlength="72" required>
            </label>
          </div>
          <button type="submit" class="btn-primary small" id="btnSavePwd">保存新密码</button>
        </form>

        <hr style="border:none;border-top:1px solid var(--border);margin:0">

        <form id="secQForm">
          <div class="auth-sec-title" style="margin-bottom:6px">🛡 密保问题（用于忘记密码时自助重置）</div>
          <div class="sub" id="secQStatusText" style="margin-bottom:10px">
            ${user.hasSecurityQuestion ? `当前已设置密保：<strong>${esc(user.securityQuestion || '已配置')}</strong>` : '当前状态：尚未设置密保问题（建议立即设置）'}
          </div>
          <label class="field" style="margin-bottom:8px">
            <span>选择或自定义密保问题</span>
            <select id="accSecPreset">
              ${PRESET_SECURITY_QUESTIONS.map(q => `<option value="${esc(q)}" ${user.securityQuestion === q ? 'selected' : ''}>${esc(q)}</option>`).join('')}
              <option value="__custom__" ${user.securityQuestion && !PRESET_SECURITY_QUESTIONS.includes(user.securityQuestion) ? 'selected' : ''}>✎ 自定义密保问题…</option>
            </select>
          </label>
          <label class="field" id="accSecCustomWrap" style="display:${user.securityQuestion && !PRESET_SECURITY_QUESTIONS.includes(user.securityQuestion) ? 'flex' : 'none'};margin-bottom:8px">
            <span>自定义密保问题</span>
            <input type="text" id="accSecCustom" value="${user.securityQuestion && !PRESET_SECURITY_QUESTIONS.includes(user.securityQuestion) ? esc(user.securityQuestion) : ''}" placeholder="输入你的密保问题" maxlength="100">
          </label>
          <label class="field" style="margin-bottom:10px">
            <span>密保答案（修改或重设答案，服务端加密保存）</span>
            <input type="text" id="accSecAns" placeholder="输入密保答案" maxlength="100" autocomplete="off" required>
          </label>
          <button type="submit" class="btn-secondary small" id="btnSaveSecQ">保存密保问题</button>
        </form>

        <hr style="border:none;border-top:1px solid var(--border);margin:0">

        <div class="btn-row" style="justify-content:space-between;align-items:center">
          <span class="sub" style="font-size:12px">${user.role === 'viewer' ? '非选手账号支持完整剧情进度云端同步' : '所有密码与密保均由云端加密校验'}</span>
          <button type="button" class="btn-danger small" id="btnLogout">退出登录</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(backdrop);

  const close = () => backdrop.remove();
  backdrop.querySelector('#btnCloseAccModal').addEventListener('click', close);
  backdrop.addEventListener('click', e => { if (e.target === backdrop) close(); });

  const presetEl = backdrop.querySelector('#accSecPreset');
  const customWrap = backdrop.querySelector('#accSecCustomWrap');
  const customEl = backdrop.querySelector('#accSecCustom');
  const statusEl = backdrop.querySelector('#secQStatusText');
  presetEl?.addEventListener('change', () => {
    if (customWrap) customWrap.style.display = presetEl.value === '__custom__' ? 'flex' : 'none';
  });

  // Sync live security question status from server
  fetchMySecurityQuestion().then(res => {
    if (!res || !document.body.contains(backdrop)) return;
    user.hasSecurityQuestion = Boolean(res.hasSecurityQuestion);
    user.securityQuestion = res.question || '';
    saveSession(appState.session);
    if (statusEl) {
      statusEl.innerHTML = res.hasSecurityQuestion
        ? `当前已设置密保：<strong>${esc(res.question)}</strong>`
        : '当前状态：尚未设置密保问题（建议立即设置）';
    }
    if (res.question && presetEl) {
      if (PRESET_SECURITY_QUESTIONS.includes(res.question)) {
        presetEl.value = res.question;
        if (customWrap) customWrap.style.display = 'none';
      } else {
        presetEl.value = '__custom__';
        if (customWrap) customWrap.style.display = 'flex';
        if (customEl) customEl.value = res.question;
      }
    }
  }).catch(() => {});

  backdrop.querySelector('#pwdForm').addEventListener('submit', async e => {
    e.preventDefault();
    const p1 = backdrop.querySelector('#newPwdInput').value;
    const p2 = backdrop.querySelector('#newPwdInput2').value;
    if (p1 !== p2) return showToast('两次输入的新密码不一致', 'error');
    const btn = backdrop.querySelector('#btnSavePwd');
    btn.disabled = true;
    try {
      await changeMyPassword(p1, appState.tournament);
      showToast('密码已更新！', 'success');
      backdrop.querySelector('#newPwdInput').value = '';
      backdrop.querySelector('#newPwdInput2').value = '';
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  });

  backdrop.querySelector('#secQForm').addEventListener('submit', async e => {
    e.preventDefault();
    const question = presetEl.value === '__custom__' ? customEl.value.trim() : presetEl.value;
    const answer = backdrop.querySelector('#accSecAns').value.trim();
    if (!question || question.length < 2) return showToast('请填写有效的密保问题', 'error');
    if (!answer) return showToast('请输入密保答案', 'error');
    const btn = backdrop.querySelector('#btnSaveSecQ');
    btn.disabled = true;
    try {
      const res = await saveMySecurityQuestion(question, answer);
      user.hasSecurityQuestion = true;
      user.securityQuestion = res.question || question;
      if (statusEl) statusEl.innerHTML = `当前已设置密保：<strong>${esc(user.securityQuestion)}</strong>`;
      backdrop.querySelector('#accSecAns').value = '';
      showToast('✓ 密保问题已加密保存，后续可用作密码重置！', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  });

  backdrop.querySelector('#btnLogout').addEventListener('click', () => {
    saveSession(null);
    appState.session = null;
    appState.story.loaded = false;
    appState.admin.storyAdmin.loaded = false;
    close();
    showToast('已退出登录', 'info');
    renderActiveView();
  });
}

function openSubmissionViewer(subId) {
  const allSubs = appState.tournament?.submissions || [];
  const sub = allSubs.find(s => s.id === subId);
  if (!sub) return;
  const siblingItems = dedupePlayerRoundSubmissions(allSubs.filter(s =>
    Number(s.round) === Number(sub.round) &&
    s.playerId === sub.playerId &&
    (s.handcamUrl || s.handcamRaw || s.id) === (sub.handcamUrl || sub.handcamRaw || sub.id)
  ));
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
    onGradeWithSheet: (isAdmin || isOwner) ? async (id, base64, durationSeconds, timelineReport = null) => {
      try {
        const res = await supplementSubmissionSheet(id, base64, durationSeconds, appState.tournament, timelineReport);
        showToast(`AI 核验完成（同步更新 ${res.updated || 1} 曲）：${res.report?.reason || res.status}`, 'success');
        await refreshData();
      } catch (err) {
        showToast(err.message, 'error');
      }
    } : null
  });
}

function openEditSubmissionModal(subId) {
  document.getElementById('editSubModalBackdrop')?.remove();
  const sub = (appState.tournament?.submissions || []).find(s => s.id === subId);
  if (!sub) return;
  const user = appState.session?.user;
  if (!user) return openLoginModal();
  const isAdmin = user.role === 'admin';
  const rDef = ROUND_DEFS.find(r => r.no === Number(sub.round)) || ROUND_DEFS[0];
  if (!isAdmin && (user.id !== sub.playerId || getRoundWindowState(sub.round) !== 'active')) {
    showToast(`仅可在 R${sub.round} 开放期间修改自己的成绩`, 'error');
    return;
  }

  let playerLabel = sub.playerId;
  for (const t of (appState.tournament?.teams || [])) {
    for (const p of (t.players || [])) {
      if (p.id === sub.playerId) playerLabel = `${p.accountCode} · ${p.name}`;
    }
  }

  const isCourse = rDef.mode === 'course';
  const mult = rDef.multiplier || 0;
  const initMetrics = computeEntryMetrics({
    mode: rDef.mode, score: sub.score, acc: sub.acc, constant: sub.constant,
    playerId: sub.playerId, round: sub.round, song: sub.song, difficulty: sub.difficulty, submissionId: sub.id,
    tournament: appState.tournament
  });

  const backdrop = document.createElement('div');
  backdrop.id = 'editSubModalBackdrop';
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal-dialog modal-md" role="dialog" aria-modal="true" style="max-width:520px;width:94vw">
      <div class="modal-head">
        <div>
          <h3>✎ 修改当前轮成绩 · R${rDef.no}</h3>
          <div class="sub">${esc(playerLabel)} · ${esc(rDef.modeCn)}（×${mult}）</div>
        </div>
        <button class="btn-icon" id="btnCloseEditSub">✕</button>
      </div>
      <form class="modal-body" id="editSubForm">
        <div class="form-grid-2">
          <div class="field span-2">
            <span>曲名（点击选曲或输入关键词，自动匹配官方定数）</span>
            <div class="song-picker-wrap">
              <div class="song-picker-input-row">
                <input type="text" id="esSong" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" value="${esc(sub.song)}" required>
                <button type="button" class="btn-secondary small song-picker-btn" id="esSongPickerBtn" title="打开曲目选择清单">选曲 ▾</button>
              </div>
            </div>
          </div>
          <label class="field">
            <span>难度</span>
            <select id="esDiff">
              ${['EZ', 'HD', 'IN', 'AT'].map(d => `<option value="${d}" ${String(sub.difficulty || '').toUpperCase() === d ? 'selected' : ''}>${d}</option>`).join('')}
            </select>
          </label>
          <label class="field">
            <span>官方定数</span>
            <input type="number" id="esConst" step="0.1" min="1" max="20" value="${Number(sub.constant || 0).toFixed(1)}" required>
          </label>
          <label class="field">
            <span>${isCourse ? '课题单曲分 (0~1000000)' : '普通总分 (0~1000000)'}</span>
            <input type="number" id="esScore" step="1" min="0" max="1000000" value="${sub.score ?? ''}" ${isCourse ? 'required' : ''}>
          </label>
          <label class="field">
            <span>ACC (%)</span>
            <input type="number" id="esAcc" step="0.01" min="0" max="100" value="${(initMetrics.acc * 100).toFixed(2)}" ${isCourse ? 'readonly' : 'required'}>
          </label>
        </div>
        <div class="rec-note" id="esLiveRks" style="margin-top:10px">
          实时单曲 rks：<strong class="mono cyan-text">${initMetrics.singleRks.toFixed(4)}</strong> · R${rDef.no}（×${mult}）加权分：<strong class="mono cyan-text">+${(initMetrics.singleRks * mult).toFixed(2)}</strong>
        </div>
        ${!isAdmin ? `<div class="sub" style="margin:8px 0 12px">提示：当前轮次截稿前可随时修改已上传成绩；修改分数或曲名后将标记为「待复核」供主办方对照原录像九宫格快速确认。</div>` : '<div style="height:10px"></div>'}
        <div class="error-box" id="esErr" style="display:none;margin-bottom:10px"></div>
        <div class="btn-row" style="justify-content:flex-end">
          <button type="button" class="btn-ghost" id="btnCancelEditSub">取消</button>
          <button type="submit" class="btn-primary" id="btnSaveEditSub">💾 保存修改</button>
        </div>
      </form>
    </div>
  `;
  document.body.appendChild(backdrop);

  const songInp = backdrop.querySelector('#esSong');
  const diffSel = backdrop.querySelector('#esDiff');
  const constInp = backdrop.querySelector('#esConst');
  const scoreInp = backdrop.querySelector('#esScore');
  const accInp = backdrop.querySelector('#esAcc');
  const liveBox = backdrop.querySelector('#esLiveRks');
  const errEl = backdrop.querySelector('#esErr');
  const saveBtn = backdrop.querySelector('#btnSaveEditSub');
  let matchedSongId = sub.songId || null;

  const recalc = () => {
    const sc = Number(scoreInp.value || 0);
    const ac = isCourse ? Math.min(1, Math.max(0, sc / 1000000)) : Math.min(1, Math.max(0, Number(accInp.value || 0) / 100));
    if (isCourse) accInp.value = (ac * 100).toFixed(2);
    const m = computeEntryMetrics({
      mode: rDef.mode, score: sc, acc: ac, constant: Number(constInp.value || 0),
      playerId: sub.playerId, round: sub.round, song: songInp.value.trim(), difficulty: diffSel.value, submissionId: sub.id,
      tournament: appState.tournament
    });
    const adjBadge = m.adjustmentSummary ? ` <span class="tag tag-self">${esc(m.adjustmentSummary)}</span>` : '';
    liveBox.innerHTML = `实时单曲 rks：<strong class="mono cyan-text">${m.singleRks.toFixed(4)}</strong>${adjBadge} · R${rDef.no}（×${mult}）加权分：<strong class="mono cyan-text">+${(m.singleRks * mult).toFixed(2)}</strong>`;
  };

  const esFixedCharts = appState.tournament?.roundPools?.[String(sub.round)]?.fixedCharts
    || appState.tournament?.roundPools?.[sub.round]?.fixedCharts
    || [];
  attachSongCombobox(songInp, {
    roundNo: sub.round,
    fixedCharts: esFixedCharts,
    getDifficulty: () => diffSel.value,
    triggerBtn: backdrop.querySelector('#esSongPickerBtn'),
    onSelect: (picked) => {
      songInp.value = picked.song;
      matchedSongId = picked.songId || null;
      if (picked.difficulty) diffSel.value = picked.difficulty;
      if (Number.isFinite(Number(picked.constant)) && Number(picked.constant) > 0) {
        constInp.value = Number(picked.constant).toFixed(1);
      }
      recalc();
    }
  });

  songInp.addEventListener('change', () => {
    const matched = matchSongInput(songInp.value.trim(), diffSel.value, esFixedCharts);
    if (matched) {
      songInp.value = matched.song;
      matchedSongId = matched.songId || null;
      diffSel.value = matched.difficulty;
      constInp.value = Number(matched.constant).toFixed(1);
    }
    recalc();
  });
  diffSel.addEventListener('change', () => {
    const matched = matchSongInput(songInp.value.trim(), diffSel.value, esFixedCharts);
    if (matched && matched.allDiffs?.[diffSel.value] !== undefined) {
      constInp.value = Number(matched.allDiffs[diffSel.value]).toFixed(1);
    }
    recalc();
  });
  constInp.addEventListener('input', recalc);
  scoreInp.addEventListener('input', recalc);
  accInp.addEventListener('input', recalc);

  const close = () => {
    backdrop.remove();
    window.removeEventListener('keydown', onEsc);
  };
  const onEsc = e => { if (e.key === 'Escape') close(); };
  window.addEventListener('keydown', onEsc);
  backdrop.querySelector('#btnCloseEditSub')?.addEventListener('click', close);
  backdrop.querySelector('#btnCancelEditSub')?.addEventListener('click', close);
  backdrop.addEventListener('click', e => { if (e.target === backdrop) close(); });

  backdrop.querySelector('#editSubForm').addEventListener('submit', async e => {
    e.preventDefault();
    errEl.style.display = 'none';
    saveBtn.disabled = true;
    saveBtn.textContent = '正在保存…';
    try {
      const sc = scoreInp.value !== '' ? Math.round(Number(scoreInp.value)) : null;
      const ac = isCourse ? Math.min(1, Math.max(0, (sc || 0) / 1000000)) : Math.min(1, Math.max(0, Number(accInp.value || 0) / 100));
      await updateSubmission({
        id: sub.id,
        song: songInp.value.trim(),
        songId: matchedSongId,
        difficulty: diffSel.value,
        constant: Number(constInp.value),
        score: sc,
        acc: ac
      }, appState.tournament);
      close();
      showToast('成绩已修改并实时同步到积分榜！', 'success');
      await refreshData();
    } catch (err) {
      errEl.textContent = err.message || '保存修改失败';
      errEl.style.display = 'block';
      saveBtn.disabled = false;
      saveBtn.textContent = '💾 保存修改';
    }
  });
}

function openQuickScoreAdjustModal(subId) {
  document.getElementById('quickAdjModalBackdrop')?.remove();
  const user = appState.session?.user;
  if (!user || user.role !== 'admin') return;
  const sub = (appState.tournament?.submissions || []).find(s => s.id === subId);
  if (!sub) return;

  const rDef = ROUND_DEFS.find(r => r.no === Number(sub.round)) || ROUND_DEFS[0];
  let playerLabel = sub.playerId;
  for (const t of (appState.tournament?.teams || [])) {
    for (const p of (t.players || [])) {
      if (p.id === sub.playerId) playerLabel = `${p.accountCode} · ${p.name}`;
    }
  }

  const adjCfg = getScoreAdjustmentConfig(appState.tournament);
  const existingRule = adjCfg.rules.find(r =>
    r.scope === 'chart' && (
      r.submissionId === sub.id ||
      (Number(r.round) === Number(sub.round) && r.playerId === sub.playerId && String(r.song || '').toLowerCase().replace(/\s+/g, '') === String(sub.song || '').toLowerCase().replace(/\s+/g, ''))
    )
  ) || null;

  const baseMetrics = computeEntryMetrics({
    mode: rDef.mode, score: sub.score, acc: sub.acc, constant: sub.constant,
    playerId: sub.playerId, tournament: appState.tournament
  });
  const baseRks = baseMetrics.singleRks; // after any player_all modifier (e.g. H3)

  const backdrop = document.createElement('div');
  backdrop.id = 'quickAdjModalBackdrop';
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal-dialog modal-md" role="dialog" aria-modal="true" style="max-width:500px;width:94vw">
      <div class="modal-head">
        <div>
          <h3>⚖️ 单曲调分 · R${rDef.no}</h3>
          <div class="sub">${esc(playerLabel)} · 《${esc(sub.song)}》(${esc(sub.difficulty)} ${Number(sub.constant || 0).toFixed(1)})</div>
        </div>
        <button class="btn-icon" id="btnCloseQuickAdj">✕</button>
      </div>
      <form class="modal-body" id="quickAdjForm">
        <div class="form-grid-2">
          <label class="field">
            <span>自定义系数（×，支持小数或分数）</span>
            <input type="text" id="qaFactor" value="${esc(existingRule ? (existingRule.factorExpr || String(existingRule.factor ?? 1)) : '1')}" placeholder="例如 0.95 或 14.48/15.29">
          </label>
          <label class="field">
            <span>加减分（±单曲 rks）</span>
            <input type="number" step="0.01" id="qaDelta" value="${esc(existingRule ? String(existingRule.delta ?? 0) : '0')}" placeholder="正数加分/负数减分">
          </label>
          <label class="field span-2">
            <span>调整原因 / 备注（选填）</span>
            <input type="text" id="qaReason" value="${esc(existingRule?.reason || '')}" placeholder="例如：削分、补分、扣分说明">
          </label>
        </div>
        <div class="adj-preview-bar mono" id="qaPreview"></div>
        <div class="error-box" id="qaErr" style="display:none;margin-bottom:10px"></div>
        <div class="btn-row" style="justify-content:space-between;flex-wrap:wrap">
          <button type="button" class="btn-ghost small" id="btnOpenFullAdjCenter">打开完整调分中心 ↗</button>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            ${existingRule ? `<button type="button" class="btn-danger small" id="btnRemoveQuickAdj">清除调分</button>` : ''}
            <button type="button" class="btn-ghost" id="btnCancelQuickAdj">取消</button>
            <button type="submit" class="btn-primary" id="btnSaveQuickAdj">💾 立即生效</button>
          </div>
        </div>
      </form>
    </div>
  `;
  document.body.appendChild(backdrop);

  const fInp = backdrop.querySelector('#qaFactor');
  const dInp = backdrop.querySelector('#qaDelta');
  const rInp = backdrop.querySelector('#qaReason');
  const prevEl = backdrop.querySelector('#qaPreview');
  const errEl = backdrop.querySelector('#qaErr');
  const close = () => backdrop.remove();

  const updatePreview = () => {
    const fc = parseAdjustmentFactor(fInp.value);
    const dv = Number(dInp.value === '' ? 0 : dInp.value);
    if (!fc.ok) {
      prevEl.innerHTML = `<span style="color:var(--rose)">⚠ ${esc(fc.error)}</span>`;
      return;
    }
    if (!Number.isFinite(dv)) {
      prevEl.innerHTML = `<span style="color:var(--rose)">⚠ 加减分无效</span>`;
      return;
    }
    const after = Number(Math.max(0, baseRks * fc.factor + dv).toFixed(4));
    const diff = after - baseRks;
    const formula = formatAdjustmentFormula({ factor: fc.factor, factorExpr: fc.expr, delta: dv }) || '无变化';
    prevEl.innerHTML = `基准单曲 rks <strong>${baseRks.toFixed(4)}</strong>（${esc(formula)}）→ <strong class="cyan-text">${after.toFixed(4)}</strong>（Δ ${diff >= 0 ? '+' : ''}${diff.toFixed(4)}，R${rDef.no} 加权 ${((after - baseRks) * (rDef.multiplier || 0) >= 0 ? '+' : '')}${((after - baseRks) * (rDef.multiplier || 0)).toFixed(2)}）`;
  };
  updatePreview();
  fInp.addEventListener('input', updatePreview);
  dInp.addEventListener('input', updatePreview);

  backdrop.querySelector('#btnCloseQuickAdj').addEventListener('click', close);
  backdrop.querySelector('#btnCancelQuickAdj').addEventListener('click', close);
  backdrop.addEventListener('click', e => { if (e.target === backdrop) close(); });

  backdrop.querySelector('#btnOpenFullAdjCenter').addEventListener('click', () => {
    close();
    appState.tab = 'admin';
    appState.admin.adjDraft = {
      editingId: existingRule?.id || null,
      scope: 'chart',
      round: Number(sub.round),
      teamId: sub.teamId,
      playerId: sub.playerId,
      submissionId: sub.id,
      manualSong: sub.song,
      manualDiff: sub.difficulty,
      factorInput: fInp.value || '1',
      deltaInput: dInp.value || '0',
      reason: rInp.value || ''
    };
    renderActiveView();
    setTimeout(() => {
      document.getElementById('adminScoreAdjSection')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  });

  const saveConfigAdj = async (nextRules, msg) => {
    const activeRound = getScheduleStatus().activeRound;
    const nextPools = {
      ...(appState.tournament.roundPools || {}),
      _scoreAdjustments: { rules: nextRules, disabledBuiltins: adjCfg.disabledBuiltins }
    };
    await adminAction('update_config', {
      activeRound,
      roundPools: nextPools,
      antiCheatTokens: {},
      isDemo: false
    }, appState.tournament);
    close();
    showToast(msg, 'success');
    await refreshData();
  };

  backdrop.querySelector('#btnRemoveQuickAdj')?.addEventListener('click', async () => {
    try {
      const nextRules = adjCfg.rules.filter(r => r.id !== existingRule.id);
      await saveConfigAdj(nextRules, '已清除该单曲调分规则，恢复原始分数！');
    } catch (err) {
      errEl.textContent = err.message || '清除失败';
      errEl.style.display = 'block';
    }
  });

  backdrop.querySelector('#quickAdjForm').addEventListener('submit', async e => {
    e.preventDefault();
    errEl.style.display = 'none';
    const fc = parseAdjustmentFactor(fInp.value);
    if (!fc.ok) {
      errEl.textContent = fc.error;
      errEl.style.display = 'block';
      return;
    }
    const dv = Number(dInp.value === '' ? 0 : dInp.value);
    if (!Number.isFinite(dv)) {
      errEl.textContent = '加减分请输入有效数值';
      errEl.style.display = 'block';
      return;
    }
    if (Math.abs(fc.factor - 1) <= 1e-9 && Math.abs(dv) <= 1e-9) {
      errEl.textContent = '系数为 1 且加减分为 0 时无需保存（如需还原请点「清除调分」）';
      errEl.style.display = 'block';
      return;
    }
    const rule = {
      id: existingRule?.id || `adj-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      scope: 'chart',
      round: Number(sub.round),
      teamId: sub.teamId,
      playerId: sub.playerId,
      submissionId: sub.id,
      song: sub.song,
      difficulty: sub.difficulty,
      factor: fc.factor,
      factorExpr: fc.expr,
      delta: dv,
      reason: String(rInp.value || '').trim(),
      updatedAt: new Date().toISOString()
    };
    const nextRules = [...adjCfg.rules];
    const idx = nextRules.findIndex(r => r.id === rule.id);
    if (idx !== -1) nextRules[idx] = rule;
    else nextRules.unshift(rule);
    try {
      await saveConfigAdj(nextRules, `已为《${sub.song}》应用调分（${formatAdjustmentFormula(rule)}）！`);
    } catch (err) {
      errEl.textContent = err.message || '保存失败';
      errEl.style.display = 'block';
    }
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
  if (appState.tab !== 'story') {
    stopStoryMode();
  }
  if (!appState.tournament && appState.tab !== 'story') {
    if (appState.loadError) {
      const isQuota = Boolean(appState.loadError.isQuotaError || appState.loadError.status === 402);
      root.innerHTML = `
        <section class="card" style="max-width:680px;margin:32px auto;padding:28px 26px;text-align:center">
          <div style="font-size:36px;margin-bottom:10px">${isQuota ? '⚠️' : '🔌'}</div>
          <h2 style="margin:0 0 10px;font-size:20px">${isQuota ? '云端数据库流量配额暂时超限（HTTP 402）' : '暂时无法连接到 Re：幻律杯云端服务'}</h2>
          <p class="muted" style="line-height:1.7;margin:0 0 16px;font-size:14px">
            ${esc(appState.loadError.message || '网络请求失败')}
          </p>
          ${isQuota ? `
            <div class="rec-note" style="text-align:left;margin:0 auto 18px;font-size:13px;line-height:1.65">
              <strong>说明：</strong><br>
              1. <strong>所有已提交的 R1–R4 成绩与手元记录均安全保存在云端数据库，未发生丢失。</strong><br>
              2. 当前因 Supabase 免费版月度下行流量配额触顶，云端接口暂时被服务商拦截（HTTP 402），主办方正在紧急恢复/迁移中。<br>
              3. 恢复后刷新本页即可正常查看实时榜与提交 R4 成绩。
            </div>
          ` : ''}
          <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
            <button type="button" class="btn-primary" id="btnRetryConnect">↻ 重新尝试连接</button>
          </div>
        </section>`;
      document.getElementById('btnRetryConnect')?.addEventListener('click', () => refreshData({ force: true }));
      return;
    }
    root.innerHTML = `<div class="empty-state">正在加载 Re：幻律杯实时赛况与 332 首 Phigros 官方谱面定数库…</div>`;
    return;
  }

  if (appState.tab === 'story') {
    if (!appState.story.loaded && !appState.story.loading) {
      loadStoryArchiveData(false);
    }
    renderStoryArchive(root, appState.story, appState.session, {
      onToast: showToast,
      onExitStory: () => {
        appState.tab = 'scoreboard';
        renderActiveView();
      },
      onReloadStory: () => loadStoryArchiveData(true),
      onSelectStoryRound: r => {
        appState.story.selectedRound = r;
        appState.story.activeChapterId = null;
        renderActiveView();
      },
      onOpenChapter: cid => {
        const prevActive = appState.story.activeChapterId;
        appState.story.activeChapterId = cid;
        const ch = cid ? (appState.story.data?.chapters || []).find(c => c.id === cid) : null;
        if (ch) appState.story.selectedRound = ch.round;
        renderActiveView();

        // Auto-unlock next clue(s) along this branch as soon as the player opens and views this clue!
        if (ch && !ch.locked && !ch.isRead) {
          if (!appState.story.markingIds) appState.story.markingIds = new Set();
          if (!appState.story.markingIds.has(cid)) {
            appState.story.markingIds.add(cid);
            const prevChapters = appState.story.data?.chapters || [];
            const prevLockedMap = new Map(prevChapters.map(c => [c.id, { locked: c.locked, lockReason: c.lockReason }]));
            const prevCh2Open = Boolean(appState.story.data?.chapterGates?.[2]?.unlocked);

            markStoryChapterRead(cid).then(res => {
              appState.story.markingIds.delete(cid);
              if (!res || !res.ok) return;
              if (!appState.story.justLitEdges) appState.story.justLitEdges = new Set();
              if (!appState.story.justUnlockedIds) appState.story.justUnlockedIds = new Set();

              const nextChapters = res.chapters || [];
              const newlyUnlockedLabels = [];
              for (const nc of nextChapters) {
                const prev = prevLockedMap.get(nc.id);
                const parents = Array.isArray(nc.parentIds) ? nc.parentIds : [];
                if (parents.includes(cid)) {
                  const becameOpen = prev?.locked && !nc.locked;
                  const becamePuzzleReady = prev?.lockReason === 'prerequisite' && nc.lockReason === 'puzzle';
                  if (becameOpen || becamePuzzleReady) {
                    for (const p of parents) appState.story.justLitEdges.add(`${p}->${nc.id}`);
                    appState.story.justUnlockedIds.add(nc.id);
                    newlyUnlockedLabels.push(nc.code);
                  } else if (nc.locked && nc.lockReason === 'prerequisite') {
                    // One incoming branch of a merge node just charged
                    appState.story.justLitEdges.add(`${cid}->${nc.id}`);
                  }
                }
              }
              if (!prevCh2Open && res.chapterGates?.[2]?.unlocked) {
                appState.story.justLitEdges.add(`${cid}->anchor-2`);
                newlyUnlockedLabels.push('CHAPTER 2');
              }

              appState.story.data = res;
              appState.story.loaded = true;
              if (newlyUnlockedLabels.length) {
                showToast(`✦ 已自动充能解锁：${newlyUnlockedLabels.join(' / ')}`, 'success');
              }

              // Preserve reader scroll position if still reading
              const bodyEl = document.querySelector('.sro-scroll-body');
              const savedScroll = bodyEl ? bodyEl.scrollTop : 0;
              if (appState.tab === 'story') {
                renderActiveView();
                if (savedScroll > 0) {
                  const nextBody = document.querySelector('.sro-scroll-body');
                  if (nextBody) nextBody.scrollTop = savedScroll;
                }
              }
            }).catch(() => {
              appState.story.markingIds?.delete(cid);
            });
          }
        } else if (!cid && prevActive && appState.story.justLitEdges?.size) {
          // Clear queued edge charge animations right after the map renders and animates them
          setTimeout(() => {
            appState.story.justLitEdges?.clear();
            appState.story.justUnlockedIds?.clear();
          }, 1700);
        }
      },
      onUnlockChapter: async (chapterId, answer) => {
        return await unlockStoryChapter(chapterId, answer);
      },
      onStoryUnlocked: (freshData, unlockedId) => {
        if (!appState.story.justLitEdges) appState.story.justLitEdges = new Set();
        if (!appState.story.justUnlockedIds) appState.story.justUnlockedIds = new Set();
        const unlockedCh = (freshData?.chapters || []).find(c => c.id === unlockedId);
        if (unlockedCh) {
          for (const p of (unlockedCh.parentIds || [])) {
            appState.story.justLitEdges.add(`${p}->${unlockedId}`);
          }
          appState.story.justUnlockedIds.add(unlockedId);
          appState.story.selectedRound = unlockedCh.round;
        }
        appState.story.data = freshData;
        appState.story.loaded = true;
        appState.story.activeChapterId = unlockedId;
        showToast('🔓 密钥验证通过！节点已解密并自动解锁后续通道', 'success');
        renderActiveView();

        // Automatically mark unlocked node read on view so Clue 12 opens Chapter 2 seamlessly
        if (unlockedCh && !unlockedCh.isRead) {
          markStoryChapterRead(unlockedId).then(res => {
            if (!res || !res.ok) return;
            if (res.chapterGates?.[2]?.unlocked) {
              appState.story.justLitEdges.add(`${unlockedId}->anchor-2`);
            }
            appState.story.data = res;
            const bodyEl = document.querySelector('.sro-scroll-body');
            const savedScroll = bodyEl ? bodyEl.scrollTop : 0;
            if (appState.tab === 'story') {
              renderActiveView();
              if (savedScroll > 0) {
                const nextBody = document.querySelector('.sro-scroll-body');
                if (nextBody) nextBody.scrollTop = savedScroll;
              }
            }
          }).catch(() => {});
        }
      },
      onOpenAdminStory: () => {
        appState.tab = 'admin';
        renderActiveView();
        setTimeout(() => {
          document.getElementById('adminStorySection')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 80);
      }
    });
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
      onEditSubmission: subId => openEditSubmissionModal(subId),
      onAdjustSubmission: subId => openQuickScoreAdjustModal(subId),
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
      onOpenLogin: (mode = 'login') => openLoginModal('', mode),
      onOpenAccountMenu: () => openAccountMenuModal(),
      onGoStory: () => { appState.tab = 'story'; renderActiveView(); },
      onGoScoreboard: () => { appState.tab = 'scoreboard'; renderActiveView(); },
      onUpdateIntake: patch => { Object.assign(appState.intake, patch); renderActiveView(); },
      onToast: showToast,
      onSubmit: async payload => {
        if (appState.intake.submitting) return;
        appState.intake.submitting = true;
        renderActiveView();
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
          appState.intake.slotImages = [null, null, null];
          appState.intake.handcamRaw = '';
          appState.intake.handcamCode = '';
          appState.intake.contactSheetDataUrl = '';
          appState.intake.contactSheetBase64 = '';
          appState.intake.settlementPreviewDataUrl = '';
          appState.intake.settlementDetected = null;
          appState.intake.videoDurationSeconds = null;
          appState.intake.sheetSizeKB = 0;
          appState.intake.frameCount = 0;
          appState.intake.timelineReport = null;
          appState.intake.gameplayWindowText = '';
          appState.tab = 'scoreboard';
          await refreshData();
        } catch (err) {
          showToast(err.message, 'error');
        } finally {
          appState.intake.submitting = false;
          renderActiveView();
        }
      }
    });
  } else if (appState.tab === 'admin') {
    if (appState.session?.user?.role === 'admin' && !appState.admin.storyAdmin.loaded && !appState.admin.storyAdmin.loading) {
      loadAdminStoryData(false);
    }
    renderAdmin(root, appState.tournament, appState.session, appState.admin, {
      onOpenLogin: code => openLoginModal(code),
      onToast: showToast,
      onLoadAdminStory: force => loadAdminStoryData(force),
      onSaveAdminStory: async (chapters, msg) => {
        try {
          const res = await saveAdminStory(chapters);
          appState.admin.storyAdmin.chapters = res.chapters || chapters;
          appState.admin.storyAdmin.loaded = true;
          appState.story.loaded = false; // refresh public view next time
          showToast(msg || '已保存剧情档案！', 'success');
          renderActiveView();
        } catch (err) {
          showToast(err.message || '保存剧情档案失败', 'error');
        }
      },
      onResetStoryUnlocks: async () => {
        try {
          await resetAllStoryUnlocks();
          appState.story.loaded = false;
          appState.story.activeChapterId = null;
          await loadAdminStoryData(true);
          showToast('已重置云端与本地全部解谜解锁进度！', 'success');
        } catch (err) {
          showToast(err.message || '重置失败', 'error');
        }
      },
      onSetHandcamFilter: f => { appState.admin.handcamFilter = f; renderActiveView(); },
      onWatchHandcam: subId => openSubmissionViewer(subId),
      onEditSubmission: subId => openEditSubmissionModal(subId),
      onDeleteSubmission: async subId => {
        if (!confirm('确定撤回该条成绩记录吗？')) return;
        try {
          await deleteSubmission(subId, appState.tournament);
          showToast('已撤回成绩记录', 'info');
          await refreshData();
        } catch (err) {
          showToast(err.message, 'error');
        }
      },
      onAdminAddScores: async payload => {
        try {
          const res = await adminAction('admin_add_scores', payload, appState.tournament);
          const cnt = res?.count || payload.items?.length || 0;
          showToast(`✓ 已成功录入 ${cnt} 首 R${payload.round} 成绩并同步积分榜！`, 'success');
          await refreshData();
          return true;
        } catch (err) {
          showToast(err.message || '录入成绩失败', 'error');
          return false;
        }
      },
      onAdminSetHandcamStatus: handleSetHandcamStatus,
      onAdminDedupeSubmissions: async () => {
        try {
          const res = await adminAction('dedupe_submissions', {}, appState.tournament);
          showToast(`已清理 ${res.deleted || 0} 条历史重复曲目记录！`, 'success');
          await refreshData();
        } catch (err) {
          showToast(err.message, 'error');
        }
      },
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
      onAdminResetPlayerPassword: async (playerId, label, newPassword) => {
        try {
          await adminAction('reset_player_password', { playerId, newPassword }, appState.tournament);
          showToast(`已将「${label}」的密码重置为 ${newPassword}！`, 'success');
        } catch (err) {
          showToast(err.message, 'error');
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

async function loadStoryArchiveData(force = false) {
  if (appState.story.loading) return;
  if (appState.story.loaded && !force) return;
  appState.story.loading = true;
  appState.story.error = '';
  if (appState.tab === 'story') renderActiveView();
  try {
    const res = await fetchStoryArchive();
    appState.story.data = res;
    appState.story.loaded = true;
  } catch (err) {
    appState.story.error = err.message || '加载失败';
  } finally {
    appState.story.loading = false;
    if (appState.tab === 'story') renderActiveView();
  }
}

async function loadAdminStoryData(force = false) {
  if (appState.session?.user?.role !== 'admin') return;
  if (appState.admin.storyAdmin.loading) return;
  if (appState.admin.storyAdmin.loaded && !force) return;
  appState.admin.storyAdmin.loading = true;
  appState.admin.storyAdmin.error = '';
  if (appState.tab === 'admin') renderActiveView();
  try {
    const res = await fetchAdminStory();
    appState.admin.storyAdmin.chapters = res.chapters || [];
    appState.admin.storyAdmin.unlockStats = res.unlockStats || {};
    appState.admin.storyAdmin.loaded = true;
  } catch (err) {
    appState.admin.storyAdmin.error = err.message || '加载失败';
  } finally {
    appState.admin.storyAdmin.loading = false;
    if (appState.tab === 'admin') renderActiveView();
  }
}

async function refreshData({ submissionsOnly = false, force = false } = {}) {
  try {
    const res = await fetchTournamentState({ submissionsOnly: submissionsOnly && !force });
    appState.tournament = res.data;
    appState.backendMode = res.mode;
    appState.sourceLabel = res.sourceLabel;
    appState.lastSyncAt = new Date();
    appState.loadError = null;
    appState.usingCachedSnapshot = false;
    appState.cachedSnapshotAt = null;
    const sched = getScheduleStatus();
    if (!appState.intake._userPickedRound) {
      appState.intake.round = sched.activeRound;
    }
    renderActiveView();
    return true;
  } catch (err) {
    appState.loadError = err;
    const isQuota = Boolean(err?.isQuotaError || err?.status === 402);
    appState.sourceLabel = isQuota ? '云端配额受限 (402)' : '云端连接异常';
    appState.backendMode = 'local';
    if (!appState.tournament) {
      const snap = loadCachedTournamentSnapshot();
      if (snap?.data) {
        appState.tournament = snap.data;
        appState.usingCachedSnapshot = true;
        appState.cachedSnapshotAt = snap.cachedAt || null;
        appState.sourceLabel = isQuota ? '缓存快照（云端 402 维护中）' : '缓存快照（离线只读）';
      }
    }
    renderActiveView();
    if (appState.usingCachedSnapshot && appState.tab === 'scoreboard') {
      const root = document.getElementById('appRoot');
      if (root && !document.getElementById('cachedSnapshotBanner')) {
        const banner = document.createElement('div');
        banner.id = 'cachedSnapshotBanner';
        banner.className = 'error-box';
        banner.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:14px;flex-wrap:wrap';
        const ts = appState.cachedSnapshotAt ? new Date(appState.cachedSnapshotAt).toLocaleString('zh-CN', { hour12: false }) : '未知时间';
        banner.innerHTML = `<span>⚠️ <strong>云端服务暂时受限（${isQuota ? 'HTTP 402 流量配额超限' : '网络异常'}）</strong>：当前显示本机缓存的只读赛况快照（${esc(ts)}），暂不可提交新成绩，主办方正在紧急恢复中。</span><button type="button" class="btn-secondary small" id="btnBannerRetry">↻ 重试连接</button>`;
        root.prepend(banner);
        document.getElementById('btnBannerRetry')?.addEventListener('click', () => refreshData({ force: true }));
      }
    }
    showToast(`数据拉取失败: ${err.message}`, 'error');
    return false;
  }
}

async function initRealtime() {
  if (appState.unsubscribeRealtime) {
    appState.unsubscribeRealtime();
    appState.unsubscribeRealtime = null;
  }
  appState.unsubscribeRealtime = await subscribeRealtimeUpdates((opts) => {
    refreshData(opts || {});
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

  // Delegated click handler on topbar account cluster (resilient to any re-renders)
  document.getElementById('accountCluster')?.addEventListener('click', e => {
    if (e.target.closest('#btnAccountMenu')) {
      openAccountMenuModal();
    } else if (e.target.closest('#btnTopLogin')) {
      openLoginModal();
    }
  });

  document.getElementById('btnManualRefresh')?.addEventListener('click', async () => {
    const ok = await refreshData({ force: true });
    if (ok) showToast('已刷新最新实时赛况', 'info');
  });

  // Automatically recover cleanly whenever an expired/invalid JWT hits HTTP 401
  window.addEventListener('remrc-auth-expired', e => {
    const code = e?.detail?.accountCode || appState.session?.user?.accountCode || getLastLoginAccountCode();
    appState.session = null;
    appState.intake.busy = false;
    appState.intake.progressText = '';
    appState.intake.submitting = false;
    renderActiveView();
    showToast('登录凭证已过期，请重新登录（你已上传的录像与已填成绩均已保留）', 'error');
    if (!document.getElementById('authModalBackdrop')) {
      openLoginModal(code, 'login');
    }
  });

  // Check if a stale expired session was just cleared on page load, or silently renew an active session
  const expiredOnLoad = consumeSessionExpiredNotice();
  if (expiredOnLoad) {
    showToast(`上次登录的账号${expiredOnLoad.accountCode ? `（${expiredOnLoad.accountCode}）` : ''}凭证已过期，请重新登录一次（有效期现已延长至 90 天）`, 'info');
  } else if (appState.session?.token) {
    refreshAuthSessionIfNeeded().then(nextSess => {
      if (nextSess && nextSess.token) appState.session = nextSess;
    }).catch(() => {});
  }

  // Global Ctrl+V paste on upload tab (players & admin only; non-player viewers cannot upload scores)
  window.addEventListener('paste', e => {
    if (!appState.session?.user || appState.session.user.role === 'viewer') return;
    const items = e.clipboardData?.items || [];
    for (const item of items) {
      if (item.type && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          appState.tab = 'intake';
          renderActiveView();
          handleImageFile(file, appState.tournament, appState.intake, {
            onUpdateIntake: patch => { Object.assign(appState.intake, patch); renderActiveView(); },
            onToast: showToast
          });
          showToast(Number(appState.intake.round || 1) >= 3 ? '已粘贴成绩截图，自动填入下一空槽并识别…' : '已粘贴成绩截图，正在识别…', 'info');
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

  const loadedOk = await refreshData();
  if (loadedOk) {
    await initRealtime();
  }
}

init();
