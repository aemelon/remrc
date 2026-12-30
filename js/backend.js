/**
 * Unified Backend Client
 * Supports 3 modes seamlessly in priority order:
 *  1. Plan A — Cloudflare Workers + D1 (custom domain, e.g. https://api.remrc.top)
 *  2. Plan B — Supabase Cloud + Realtime (optional)
 *  3. Local Standalone Mode — backed by data/tournament.json + localStorage
 */

import { CLOUDFLARE_CONFIG } from './api-config.js?v=20261215a';
import { SUPABASE_CONFIG } from './supabase-config.js?v=20261230b';
import { ROUND_DEFS, computeEntryMetrics, validateSubmissionAgainstRules } from './rules.js?v=20261226c';
import { parseHandcamLink } from './video-helper.js?v=20261226a';

const CF_CFG_KEY = 'remrc_cf_cfg_v1';
const SB_CFG_KEY = 'remrc_supabase_cfg_v3';
const SESSION_KEY = 'remrc_session_v2';
const LAST_ACCOUNT_KEY = 'remrc_last_account_v1';
const LOCAL_DB_KEY = 'remrc_local_db_v2';
const SNAPSHOT_CACHE_KEY = 'remrc_snapshot_cache_v1';

let _sbMetaCache = null;

export function loadCachedTournamentSnapshot() {
  try {
    const raw = localStorage.getItem(SNAPSHOT_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.data || !Array.isArray(parsed.data.teams)) return null;
    return parsed;
  } catch (_) {
    return null;
  }
}

function saveCachedTournamentSnapshot(data) {
  try {
    if (!data || !Array.isArray(data.teams)) return;
    localStorage.setItem(SNAPSHOT_CACHE_KEY, JSON.stringify({
      cachedAt: new Date().toISOString(),
      data
    }));
  } catch (_) {
    // Ignore quota errors if localStorage is full
  }
}

let _sessionExpiredNotice = null;

function parseJwtPayload(token) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length !== 3) return null;
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64 + '==='.slice((b64.length + 3) % 4);
    const bin = atob(pad);
    const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch (_) {
    return null;
  }
}

export function isSessionTokenValid(token, backendKind = getActiveBackendKind()) {
  const t = String(token || '').trim();
  if (!t) return false;
  if (backendKind === 'local') return true;
  if (t.startsWith('local-')) return false;
  const payload = parseJwtPayload(t);
  if (!payload) return false;
  if (payload.exp && Number(payload.exp) <= Math.floor(Date.now() / 1000) + 30) {
    return false;
  }
  return true;
}

export function getLastLoginAccountCode() {
  try {
    return localStorage.getItem(LAST_ACCOUNT_KEY) || '';
  } catch (_) {
    return '';
  }
}

export function consumeSessionExpiredNotice() {
  const v = _sessionExpiredNotice;
  _sessionExpiredNotice = null;
  return v;
}

function notifyAuthExpired(message = '登录状态已过期，请重新登录') {
  const prev = (() => {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); } catch (_) { return null; }
  })();
  const prevCode = prev?.user?.accountCode || getLastLoginAccountCode() || '';
  if (prevCode) {
    try { localStorage.setItem(LAST_ACCOUNT_KEY, prevCode); } catch (_) {}
  }
  localStorage.removeItem(SESSION_KEY);
  try {
    window.dispatchEvent(new CustomEvent('remrc-auth-expired', { detail: { message, accountCode: prevCode } }));
  } catch (_) {}
}

export function loadCloudflareConfig() {
  try {
    const saved = JSON.parse(localStorage.getItem(CF_CFG_KEY) || '{}');
    const apiUrl = (saved.apiUrl || CLOUDFLARE_CONFIG.apiUrl || '').trim().replace(/\/+$/, '');
    return { apiUrl, enabled: Boolean(apiUrl) };
  } catch (_) {
    const apiUrl = (CLOUDFLARE_CONFIG.apiUrl || '').trim().replace(/\/+$/, '');
    return { apiUrl, enabled: Boolean(apiUrl) };
  }
}

export function saveCloudflareConfig(apiUrl) {
  localStorage.setItem(CF_CFG_KEY, JSON.stringify({
    apiUrl: (apiUrl || '').trim().replace(/\/+$/, '')
  }));
}

export function loadSupabaseConfig() {
  const cleanUrl = u => (u || '').trim().replace(/\/rest\/v1\/?$/i, '').replace(/\/+$/, '');
  const fnPath = (SUPABASE_CONFIG.functionPath || 'api').replace(/^\/+|\/+$/g, '');
  try {
    const saved = JSON.parse(localStorage.getItem(SB_CFG_KEY) || '{}');
    const savedUrl = cleanUrl(saved.url);
    const ignoreLegacy = /oymttdwyyfyteyovnghp\.supabase\.co/i.test(savedUrl);
    const url = (!ignoreLegacy && savedUrl) ? savedUrl : cleanUrl(SUPABASE_CONFIG.url);
    const anonKey = (!ignoreLegacy && saved.anonKey ? saved.anonKey : SUPABASE_CONFIG.anonKey || '').trim();
    return { url, anonKey, functionPath: saved.functionPath || fnPath, enabled: Boolean(url && anonKey) };
  } catch (_) {
    const url = cleanUrl(SUPABASE_CONFIG.url);
    const anonKey = (SUPABASE_CONFIG.anonKey || '').trim();
    return { url, anonKey, functionPath: fnPath, enabled: Boolean(url && anonKey) };
  }
}

export function saveSupabaseConfig(url, anonKey) {
  localStorage.setItem(SB_CFG_KEY, JSON.stringify({
    url: (url || '').trim().replace(/\/rest\/v1\/?$/i, '').replace(/\/+$/, ''),
    anonKey: (anonKey || '').trim()
  }));
}

export function getActiveBackendKind() {
  if (loadCloudflareConfig().enabled) return 'cloudflare';
  if (loadSupabaseConfig().enabled) return 'supabase';
  return 'local';
}

export function loadSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const sess = JSON.parse(raw);
    const kind = getActiveBackendKind();
    if (!sess || !isSessionTokenValid(sess.token, kind)) {
      const code = sess?.user?.accountCode || '';
      if (code) {
        try { localStorage.setItem(LAST_ACCOUNT_KEY, code); } catch (_) {}
      }
      localStorage.removeItem(SESSION_KEY);
      _sessionExpiredNotice = { accountCode: code };
      return null;
    }
    return sess;
  } catch (_) {
    return null;
  }
}

export function saveSession(session) {
  if (!session) {
    localStorage.removeItem(SESSION_KEY);
  } else {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    if (session.user?.accountCode) {
      try { localStorage.setItem(LAST_ACCOUNT_KEY, session.user.accountCode); } catch (_) {}
    }
  }
}

export async function refreshAuthSessionIfNeeded() {
  const kind = getActiveBackendKind();
  if (kind !== 'supabase') return null;
  const sess = loadSession();
  if (!sess?.token) return null;
  const payload = parseJwtPayload(sess.token);
  const nowSec = Math.floor(Date.now() / 1000);
  // Renew silently whenever < 60 days remaining (keeps active players logged in continuously!)
  if (payload?.exp && (Number(payload.exp) - nowSec) > 86400 * 60) return sess;
  try {
    const res = await sbApiCall(loadSupabaseConfig(), '/auth/refresh', { body: {}, token: sess.token });
    if (res?.token) {
      const next = { ...sess, token: res.token };
      saveSession(next);
      return next;
    }
  } catch (_) {}
  return sess;
}

async function cfApiCall(cfg, route, { method = 'POST', body = null, token = null, extraHeaders = null } = {}) {
  const headers = { 'Content-Type': 'application/json', ...(extraHeaders || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${cfg.apiUrl}/api${route}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store'
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data.error || `Cloudflare API 请求失败 (${res.status})`;
    const err = new Error(msg);
    err.status = res.status;
    if (res.status === 401 && token) {
      err.isAuthError = true;
      notifyAuthExpired(msg);
    }
    throw err;
  }
  return data;
}

function mapSubmissionFromSb(row) {
  return {
    id: row.id,
    round: Number(row.round),
    teamId: row.team_id,
    playerId: row.player_id,
    mode: row.mode,
    slotType: row.slot_type || 'fixed',
    songId: row.song_id || null,
    song: row.song,
    difficulty: row.difficulty,
    constant: Number(row.constant),
    score: row.score !== null && row.score !== undefined ? Number(row.score) : null,
    acc: Number(row.acc),
    singleRks: Number(row.single_rks),
    courseTotalScore: row.course_total_score ? Number(row.course_total_score) : null,
    courseBadge: row.course_badge || null,
    courseOrder: row.course_order ? Number(row.course_order) : null,
    judgments: row.judgments || {},
    mathVerified: Boolean(row.math_verified),
    screenshotUrl: row.screenshot_url || null,
    handcamRaw: row.handcam_raw || '',
    handcamProvider: row.handcam_provider || null,
    handcamBvid: row.handcam_bvid || null,
    handcamUrl: row.handcam_url || null,
    handcamCode: row.handcam_code || null,
    handcamStatus: row.handcam_status || 'pending',
    aiRiskScore: row.ai_risk_score !== null && row.ai_risk_score !== undefined ? Number(row.ai_risk_score) : null,
    aiVerdict: row.ai_verdict || null,
    aiReport: row.ai_report || null,
    contactSheetUrl: row.contact_sheet_url || null,
    warnings: row.warnings || [],
    submittedAt: row.submitted_at,
    gradedAt: row.graded_at || null,
    status: row.handcam_status === 'rejected' ? 'rejected' : 'verified',
    source: 'web'
  };
}

async function sbRestGet(cfg, path) {
  const headers = { apikey: cfg.anonKey, Accept: 'application/json' };
  // Legacy JWT anon keys (eyJ...) accept Authorization Bearer; new sb_publishable_* keys use apikey header only
  if (cfg.anonKey.startsWith('eyJ')) {
    headers.Authorization = `Bearer ${cfg.anonKey}`;
  }
  const res = await fetch(`${cfg.url}/rest/v1/${path}`, {
    headers,
    cache: 'no-store'
  });
  if (!res.ok) {
    let detail = '';
    try {
      const j = await res.json();
      detail = j?.message || j?.error || '';
    } catch (_) {}
    const isQuota = res.status === 402 || /exceed_egress_quota/i.test(detail);
    const err = new Error(
      isQuota
        ? 'Supabase 云端流量配额暂时超限 (HTTP 402)，主办方正在紧急恢复服务，所有已提交成绩安全无损'
        : `Supabase 查询失败 (${res.status})${detail ? `: ${detail}` : ''}`
    );
    err.status = res.status;
    err.isQuotaError = isQuota;
    throw err;
  }
  return await res.json();
}

async function sbApiCall(cfg, route, { method = 'POST', body = null, token = null, extraHeaders = null } = {}) {
  const headers = { apikey: cfg.anonKey, 'Content-Type': 'application/json', ...(extraHeaders || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  const fnPath = (cfg.functionPath || 'swift-handler/api').replace(/^\/+|\/+$/g, '');
  const res = await fetch(`${cfg.url}/functions/v1/${fnPath}${route}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store'
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const rawMsg = data.error || data.message || `后端请求失败 (${res.status})`;
    const isQuota = res.status === 402 || /exceed_egress_quota/i.test(rawMsg);
    const msg = isQuota
      ? 'Supabase 云端流量配额暂时超限 (HTTP 402)，主办方正在紧急恢复服务，所有已提交成绩安全无损'
      : rawMsg;
    const err = new Error(msg);
    err.status = res.status;
    err.isQuotaError = isQuota;
    if (res.status === 401 && token) {
      err.isAuthError = true;
      notifyAuthExpired(msg);
    }
    throw err;
  }
  return data;
}

// ---------------------------------------------------------------------------
// Load Full Tournament State (with Realtime Delta Mode to save 80%+ egress)
// ---------------------------------------------------------------------------
const SB_SUBMISSION_SELECT = [
  'id', 'round', 'team_id', 'player_id', 'mode', 'slot_type', 'song_id', 'song',
  'difficulty', 'constant', 'score', 'acc', 'single_rks', 'course_total_score',
  'course_badge', 'course_order', 'judgments', 'math_verified', 'screenshot_url',
  'handcam_raw', 'handcam_provider', 'handcam_bvid', 'handcam_url', 'handcam_code',
  'handcam_status', 'ai_risk_score', 'ai_verdict', 'ai_report', 'contact_sheet_url',
  'warnings', 'submitted_at', 'graded_at'
].join(',');

export async function fetchTournamentState({ submissionsOnly = false } = {}) {
  const kind = getActiveBackendKind();

  if (kind === 'cloudflare') {
    const cf = loadCloudflareConfig();
    const data = await cfApiCall(cf, '/state', { method: 'GET' });
    saveCachedTournamentSnapshot(data);
    return { mode: 'cloudflare', sourceLabel: `Cloudflare 实时库 (${new URL(cf.apiUrl).host})`, data };
  }

  if (kind === 'supabase') {
    const cfg = loadSupabaseConfig();
    let cfgRows, teamRows, playerRows, subRows;
    if (submissionsOnly && _sbMetaCache) {
      subRows = await sbRestGet(cfg, `submissions?select=${SB_SUBMISSION_SELECT}&order=submitted_at.desc`);
      ({ cfgRows, teamRows, playerRows } = _sbMetaCache);
    } else {
      [cfgRows, teamRows, playerRows, subRows] = await Promise.all([
        sbRestGet(cfg, 'tournament_config?id=eq.1'),
        sbRestGet(cfg, 'teams?order=sort_order.asc,id.asc'),
        sbRestGet(cfg, 'players_public?order=account_code.asc'),
        sbRestGet(cfg, `submissions?select=${SB_SUBMISSION_SELECT}&order=submitted_at.desc`)
      ]);
      _sbMetaCache = { cfgRows, teamRows, playerRows };
    }

    const tCfg = cfgRows[0] || {};
    const playersByTeam = new Map();
    for (const p of playerRows) {
      if (p.role !== 'player') continue;
      if (!playersByTeam.has(p.team_id)) playersByTeam.set(p.team_id, []);
      playersByTeam.get(p.team_id).push({
        id: p.id,
        accountCode: p.account_code,
        name: p.name,
        phiName: p.phi_name || p.name,
        initialRks: Number(p.initial_rks || 15.5)
      });
    }

    const resultData = {
      meta: {
        isDemo: Boolean(tCfg.is_demo),
        demoNotice: tCfg.demo_notice || '',
        activeRound: Number(tCfg.active_round || 1),
        antiCheatTokens: tCfg.anti_cheat_tokens || { '1': 'ReMRC-R1', '2': 'ReMRC-R2', '3': 'ReMRC-R3', '4': 'ReMRC-R4' },
        updatedAt: tCfg.updated_at || new Date().toISOString()
      },
      roundPools: tCfg.round_pools || {},
      teams: teamRows.map(t => ({ id: t.id, tag: t.tag, name: t.name, sortOrder: t.sort_order, players: playersByTeam.get(t.id) || [] })),
      submissions: subRows.map(mapSubmissionFromSb),
      pendingQueue: []
    };
    saveCachedTournamentSnapshot(resultData);

    return {
      mode: 'supabase',
      sourceLabel: 'Supabase 云端实时库',
      data: resultData
    };
  }

  const localRaw = localStorage.getItem(LOCAL_DB_KEY);
  if (localRaw) {
    try {
      return { mode: 'local', sourceLabel: '本地模式（填好自定义 API 域名即连 Cloudflare）', data: JSON.parse(localRaw) };
    } catch (_) {
      localStorage.removeItem(LOCAL_DB_KEY);
    }
  }
  const res = await fetch(`./data/tournament.json?_t=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`加载本地数据失败 (${res.status})`);
  return { mode: 'local', sourceLabel: '本地模式（填好自定义 API 域名即连 Cloudflare）', data: await res.json() };
}

function saveLocalTournament(data) {
  data.meta = data.meta || {};
  data.meta.updatedAt = new Date().toISOString();
  localStorage.setItem(LOCAL_DB_KEY, JSON.stringify(data));
}

export function resetLocalTournamentCache() {
  localStorage.removeItem(LOCAL_DB_KEY);
}

// ---------------------------------------------------------------------------
// Authentication
// ---------------------------------------------------------------------------
export async function loginAccount(accountCode, password, currentTournament) {
  const kind = getActiveBackendKind();
  const rawCode = String(accountCode || '').trim();
  const code = rawCode.toUpperCase();
  const pwd = String(password || '');

  if (kind === 'cloudflare') {
    const res = await cfApiCall(loadCloudflareConfig(), '/login', { body: { accountCode: rawCode, password: pwd } });
    const session = { token: res.token, user: res.user };
    saveSession(session);
    return session;
  }

  if (kind === 'supabase') {
    const res = await sbApiCall(loadSupabaseConfig(), '/login', { body: { accountCode: rawCode, password: pwd } });
    const session = {
      token: res.token,
      user: {
        id: res.user.id,
        accountCode: res.user.account_code,
        name: res.user.name,
        teamId: res.user.team_id,
        role: res.user.role,
        mustChangePassword: Boolean(res.user.must_change_password),
        hasSecurityQuestion: Boolean(res.user.has_security_question),
        securityQuestion: res.user.security_question || ''
      }
    };
    saveSession(session);
    return session;
  }

  const adminAccount = currentTournament.localAccounts?.admin || { id: 'admin-1', accountCode: 'ADMIN', name: '赛事主办方', password: 'remrc2026', role: 'admin', teamId: null };
  if (code === adminAccount.accountCode.toUpperCase() && pwd === adminAccount.password) {
    const session = { token: 'local-admin', user: { id: adminAccount.id, accountCode: adminAccount.accountCode, name: adminAccount.name, teamId: null, role: 'admin' } };
    saveSession(session);
    return session;
  }

  for (const t of (currentTournament.teams || [])) {
    for (const p of (t.players || [])) {
      if (String(p.accountCode || '').toUpperCase() === code && pwd === (p.password || 'phi2026')) {
        const session = { token: `local-${p.id}`, user: { id: p.id, accountCode: p.accountCode, name: p.name, teamId: t.id, role: 'player' } };
        saveSession(session);
        return session;
      }
    }
  }
  const localViewers = currentTournament.localAccounts?.viewers || [];
  const lv = localViewers.find(v => String(v.accountCode || '').toLowerCase() === rawCode.toLowerCase() && v.password === pwd);
  if (lv) {
    const session = { token: `local-${lv.id}`, user: { id: lv.id, accountCode: lv.accountCode, name: lv.name, teamId: null, role: 'viewer', hasSecurityQuestion: Boolean(lv.securityQuestion), securityQuestion: lv.securityQuestion || '' } };
    saveSession(session);
    return session;
  }
  throw new Error('账号或密码错误（默认：管理员 ADMIN / remrc2026，选手 A1~J3 / phi2026）');
}

export async function registerViewerAccount({ accountCode, name, password, securityQuestion = '', securityAnswer = '' }, currentTournament) {
  const kind = getActiveBackendKind();
  const payload = {
    accountCode: String(accountCode || '').trim(),
    name: String(name || accountCode || '').trim(),
    password: String(password || ''),
    securityQuestion: String(securityQuestion || '').trim(),
    securityAnswer: String(securityAnswer || '').trim(),
  };

  if (kind === 'supabase') {
    const res = await sbApiCall(loadSupabaseConfig(), '/register', { body: payload });
    const session = {
      token: res.token,
      user: {
        id: res.user.id,
        accountCode: res.user.account_code,
        name: res.user.name,
        teamId: null,
        role: 'viewer',
        mustChangePassword: false,
        hasSecurityQuestion: Boolean(res.user.has_security_question),
        securityQuestion: res.user.security_question || ''
      }
    };
    saveSession(session);
    return session;
  }
  if (kind === 'cloudflare') {
    const res = await cfApiCall(loadCloudflareConfig(), '/register', { body: payload });
    const session = { token: res.token, user: res.user };
    saveSession(session);
    return session;
  }

  // Local demo fallback
  currentTournament.localAccounts = currentTournament.localAccounts || {};
  currentTournament.localAccounts.viewers = currentTournament.localAccounts.viewers || [];
  if (currentTournament.localAccounts.viewers.some(v => v.accountCode.toLowerCase() === payload.accountCode.toLowerCase())) {
    throw new Error('该账号名已被注册');
  }
  const lv = {
    id: `viewer-${Date.now().toString(36)}`,
    accountCode: payload.accountCode,
    name: payload.name,
    password: payload.password,
    role: 'viewer',
    securityQuestion: payload.securityQuestion,
    securityAnswer: payload.securityAnswer.toLowerCase(),
  };
  currentTournament.localAccounts.viewers.push(lv);
  saveLocalTournament(currentTournament);
  const session = { token: `local-${lv.id}`, user: { id: lv.id, accountCode: lv.accountCode, name: lv.name, teamId: null, role: 'viewer', hasSecurityQuestion: Boolean(lv.securityQuestion), securityQuestion: lv.securityQuestion || '' } };
  saveSession(session);
  return session;
}

export async function fetchMySecurityQuestion() {
  const kind = getActiveBackendKind();
  const session = loadSession();
  if (!session?.token) return { hasSecurityQuestion: false, question: '' };
  if (kind === 'supabase') {
    return await sbApiCall(loadSupabaseConfig(), '/auth/me-security', { method: 'GET', token: session.token });
  }
  if (kind === 'cloudflare') {
    return await cfApiCall(loadCloudflareConfig(), '/auth/me-security', { method: 'GET', token: session.token });
  }
  return {
    hasSecurityQuestion: Boolean(session.user?.hasSecurityQuestion),
    question: session.user?.securityQuestion || ''
  };
}

export async function saveMySecurityQuestion(question, answer) {
  const kind = getActiveBackendKind();
  const session = loadSession();
  if (!session?.token) throw new Error('请先登录');
  const body = { question: String(question || '').trim(), answer: String(answer || '').trim() };
  if (kind === 'supabase') {
    const res = await sbApiCall(loadSupabaseConfig(), '/auth/security-question', { body, token: session.token });
    session.user.hasSecurityQuestion = true;
    session.user.securityQuestion = res.question || body.question;
    saveSession(session);
    return res;
  }
  if (kind === 'cloudflare') {
    const res = await cfApiCall(loadCloudflareConfig(), '/auth/security-question', { body, token: session.token });
    session.user.hasSecurityQuestion = true;
    session.user.securityQuestion = res.question || body.question;
    saveSession(session);
    return res;
  }
  session.user.hasSecurityQuestion = true;
  session.user.securityQuestion = body.question;
  saveSession(session);
  return { ok: true, hasSecurityQuestion: true, question: body.question };
}

export async function lookupSecurityQuestion(accountCode) {
  const kind = getActiveBackendKind();
  const body = { accountCode: String(accountCode || '').trim() };
  if (kind === 'supabase') {
    return await sbApiCall(loadSupabaseConfig(), '/auth/lookup-security-question', { body });
  }
  if (kind === 'cloudflare') {
    return await cfApiCall(loadCloudflareConfig(), '/auth/lookup-security-question', { body });
  }
  throw new Error('离线演示模式不支持云端密保找回，请连接 Supabase 后端');
}

export async function resetPasswordBySecurityQuestion({ accountCode, securityAnswer, newPassword }) {
  const kind = getActiveBackendKind();
  const body = {
    accountCode: String(accountCode || '').trim(),
    securityAnswer: String(securityAnswer || '').trim(),
    newPassword: String(newPassword || ''),
  };
  if (kind === 'supabase') {
    return await sbApiCall(loadSupabaseConfig(), '/auth/reset-password', { body });
  }
  if (kind === 'cloudflare') {
    return await cfApiCall(loadCloudflareConfig(), '/auth/reset-password', { body });
  }
  throw new Error('离线演示模式不支持云端密码重置');
}

export async function changeMyPassword(newPassword, currentTournament) {
  const kind = getActiveBackendKind();
  const session = loadSession();
  if (!session) throw new Error('请先登录');

  if (kind === 'cloudflare') {
    await cfApiCall(loadCloudflareConfig(), '/change-password', { body: { newPassword }, token: session.token });
    session.user.mustChangePassword = false;
    saveSession(session);
    return;
  }
  if (kind === 'supabase') {
    await sbApiCall(loadSupabaseConfig(), '/change-password', { body: { newPassword }, token: session.token });
    session.user.mustChangePassword = false;
    saveSession(session);
    return;
  }

  if (session.user.role === 'admin') {
    currentTournament.localAccounts = currentTournament.localAccounts || {};
    currentTournament.localAccounts.admin = { ...(currentTournament.localAccounts.admin || { id: 'admin-1', accountCode: 'ADMIN', name: '赛事主办方', role: 'admin' }), password: newPassword };
  } else {
    for (const t of (currentTournament.teams || [])) {
      for (const p of (t.players || [])) {
        if (p.id === session.user.id) p.password = newPassword;
      }
    }
  }
  saveLocalTournament(currentTournament);
}

// ---------------------------------------------------------------------------
// Server-Side Score Image Recognition (Cloudflare Worker or Supabase Edge)
// ---------------------------------------------------------------------------
export async function recognizeViaBackend(imageDataUrl) {
  const kind = getActiveBackendKind();
  const session = loadSession();
  if (!session?.token) return null;

  if (kind === 'cloudflare') {
    return await cfApiCall(loadCloudflareConfig(), '/recognize', { body: { imageDataUrl }, token: session.token });
  }
  if (kind === 'supabase') {
    return await sbApiCall(loadSupabaseConfig(), '/recognize', { body: { imageDataUrl }, token: session.token });
  }
  return null;
}

// ---------------------------------------------------------------------------
// Submit Score + Screenshot + Handcam Link
// ---------------------------------------------------------------------------
export async function submitPlayerScores(payload, currentTournament) {
  const kind = getActiveBackendKind();
  const session = loadSession();
  if (!session) throw new Error('请先登录你的参赛账号后再提交成绩');
  if (session.user?.role === 'viewer') throw new Error('非选手账号（观测员）无法提交比赛成绩');

  if (kind === 'cloudflare') {
    const res = await cfApiCall(loadCloudflareConfig(), '/submit', { body: payload, token: session.token });
    return res.submissions || [];
  }
  if (kind === 'supabase') {
    const res = await sbApiCall(loadSupabaseConfig(), '/submit', { body: payload, token: session.token });
    return (res.submissions || []).map(mapSubmissionFromSb);
  }

  const targetPlayerId = session.user.role === 'admin' && payload.playerId ? payload.playerId : session.user.id;
  let targetTeamId = session.user.teamId;
  if (!targetTeamId || session.user.role === 'admin') {
    for (const t of (currentTournament.teams || [])) {
      if ((t.players || []).some(p => p.id === targetPlayerId)) { targetTeamId = t.id; break; }
    }
  }
  if (!targetTeamId) throw new Error('未找到该选手所属小组');

  const handcam = parseHandcamLink(payload.handcamRaw, payload.handcamCode);
  if (!handcam) throw new Error('请填写有效的 B 站链接 / BV 号，或云盘手元录像链接');

  const rawItems = (payload.items || []).filter(it => it.song && Number(it.constant) > 0);
  if (!rawItems.length) throw new Error('至少需要提交 1 首有效曲目');
  if (rawItems.length > 3) throw new Error('每次上传最多只能上传 3 首曲目');

  const now = new Date().toISOString();
  const created = [];
  for (let i = 0; i < rawItems.length; i++) {
    const it = rawItems[i];
    const mode = Number(payload.round) <= 2 ? 'course' : 'normal';
    const metrics = computeEntryMetrics({
      mode, score: it.score, acc: it.acc, constant: it.constant,
      playerId: targetPlayerId, round: payload.round, song: it.song, difficulty: it.difficulty,
      tournament: currentTournament
    });
    const ruleCheck = validateSubmissionAgainstRules({
      round: payload.round, teamId: targetTeamId, playerId: targetPlayerId, mode,
      song: it.song, difficulty: it.difficulty, constant: it.constant
    }, currentTournament);

    created.push({
      id: `sub-${Date.now()}-${i}`,
      round: Number(payload.round),
      teamId: targetTeamId,
      playerId: targetPlayerId,
      mode,
      slotType: ruleCheck.slotType,
      songId: it.songId || null,
      song: it.song,
      difficulty: it.difficulty,
      constant: Number(it.constant),
      score: Number(it.score || 0),
      acc: metrics.acc,
      singleRks: metrics.singleRks,
      courseTotalScore: mode === 'course' ? (payload.courseTotalScore || null) : null,
      courseBadge: mode === 'course' ? (payload.courseBadge || null) : null,
      courseOrder: mode === 'course' ? (it.order || i + 1) : null,
      judgments: it.judgments || {},
      mathVerified: Boolean(it.mathVerified),
      screenshotUrl: it.imageDataUrl || payload.imageDataUrl || null,
      handcamRaw: payload.handcamRaw,
      handcamProvider: handcam.provider,
      handcamBvid: handcam.bvid,
      handcamUrl: handcam.url,
      handcamCode: handcam.code,
      handcamStatus: 'pending',
      aiRiskScore: null,
      aiVerdict: null,
      aiReport: null,
      contactSheetUrl: null,
      warnings: ruleCheck.warnings,
      submittedAt: now,
      status: 'verified',
      source: 'web'
    });
  }

  currentTournament.submissions = currentTournament.submissions || [];
  currentTournament.submissions.unshift(...created);
  saveLocalTournament(currentTournament);
  return created;
}

export async function supplementSubmissionSheet(submissionId, contactSheetBase64, videoDurationSeconds, currentTournament, timelineReport = null) {
  const kind = getActiveBackendKind();
  const session = loadSession();
  if (!session) throw new Error('请先登录');

  if (kind === 'supabase') {
    if (session.user.role === 'admin') {
      return await sbApiCall(loadSupabaseConfig(), '/admin/manage', {
        body: { action: 'grade_with_sheet', submissionId, contactSheetBase64, videoDurationSeconds, timelineReport },
        token: session.token
      });
    }
    return await sbApiCall(loadSupabaseConfig(), '/supplement-sheet', {
      body: { submissionId, contactSheetBase64, videoDurationSeconds, timelineReport },
      token: session.token
    });
  }
  if (kind === 'cloudflare') {
    return await cfApiCall(loadCloudflareConfig(), '/supplement-sheet', {
      body: { submissionId, contactSheetBase64, videoDurationSeconds, timelineReport },
      token: session.token
    });
  }
  return { ok: true, updated: 1, status: 'ai_pass', report: { verdict: 'pass', reason: '本地模式多节点核验图已附带', timeline_report: timelineReport } };
}

export async function updateSubmission(payload, currentTournament) {
  const kind = getActiveBackendKind();
  const session = loadSession();
  if (!session) throw new Error('请先登录');

  if (kind === 'cloudflare') {
    return await cfApiCall(loadCloudflareConfig(), '/submission', { method: 'PUT', body: payload, token: session.token });
  }
  if (kind === 'supabase') {
    const res = await sbApiCall(loadSupabaseConfig(), '/submission', { method: 'PUT', body: payload, token: session.token });
    return res.submission ? mapSubmissionFromSb(res.submission) : res;
  }

  const sub = (currentTournament.submissions || []).find(s => s.id === payload.id);
  if (!sub) throw new Error('成绩记录不存在');
  if (session.user.role !== 'admin' && sub.playerId !== session.user.id) {
    throw new Error('只能修改自己的成绩');
  }
  const mode = Number(sub.round) <= 2 ? 'course' : 'normal';
  const metrics = computeEntryMetrics({
    mode, score: payload.score, acc: payload.acc, constant: payload.constant,
    playerId: sub.playerId, round: sub.round, song: payload.song, difficulty: payload.difficulty, submissionId: sub.id,
    tournament: currentTournament
  });
  const ruleCheck = validateSubmissionAgainstRules({
    id: sub.id, round: sub.round, teamId: sub.teamId, playerId: sub.playerId, mode,
    song: payload.song, difficulty: payload.difficulty, constant: payload.constant
  }, currentTournament);

  sub.song = payload.song;
  sub.songId = payload.songId || sub.songId;
  sub.difficulty = payload.difficulty;
  sub.constant = Number(payload.constant);
  sub.score = payload.score !== null && payload.score !== undefined ? Math.round(Number(payload.score)) : null;
  sub.acc = metrics.acc;
  sub.singleRks = metrics.singleRks;
  sub.slotType = ruleCheck.slotType;
  sub.warnings = ruleCheck.warnings;
  if (session.user.role !== 'admin' && ['ai_pass', 'verified'].includes(sub.handcamStatus)) {
    sub.handcamStatus = 'ai_review';
  }
  saveLocalTournament(currentTournament);
  return sub;
}

export async function deleteSubmission(id, currentTournament) {
  const kind = getActiveBackendKind();
  const session = loadSession();
  if (!session) throw new Error('请先登录');

  if (kind === 'cloudflare') {
    await cfApiCall(loadCloudflareConfig(), `/submission?id=${encodeURIComponent(id)}`, { method: 'DELETE', token: session.token });
    return;
  }
  if (kind === 'supabase') {
    await sbApiCall(loadSupabaseConfig(), `/submission?id=${encodeURIComponent(id)}`, { method: 'DELETE', token: session.token });
    return;
  }

  const idx = (currentTournament.submissions || []).findIndex(s => s.id === id);
  if (idx === -1) return;
  if (session.user.role !== 'admin' && currentTournament.submissions[idx].playerId !== session.user.id) {
    throw new Error('只能撤回自己的成绩');
  }
  currentTournament.submissions.splice(idx, 1);
  saveLocalTournament(currentTournament);
}

// ---------------------------------------------------------------------------
// Admin Operations
// ---------------------------------------------------------------------------
export async function adminAction(action, params, currentTournament) {
  const kind = getActiveBackendKind();
  const session = loadSession();
  if (!session || session.user.role !== 'admin') throw new Error('请先登录管理员账号 (ADMIN)');

  if (kind === 'cloudflare') {
    return await cfApiCall(loadCloudflareConfig(), '/admin/manage', { body: { action, ...params }, token: session.token });
  }
  if (kind === 'supabase') {
    return await sbApiCall(loadSupabaseConfig(), '/admin/manage', { body: { action, ...params }, token: session.token });
  }

  if (action === 'update_config') {
    currentTournament.meta = { ...(currentTournament.meta || {}), activeRound: params.activeRound, antiCheatTokens: params.antiCheatTokens, isDemo: Boolean(params.isDemo) };
    if (params.roundPools) currentTournament.roundPools = params.roundPools;
    saveLocalTournament(currentTournament);
    return { ok: true };
  }
  if (action === 'update_roster') {
    currentTournament.teams = params.teams;
    saveLocalTournament(currentTournament);
    return { ok: true };
  }
  if (action === 'reset_passwords') {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const credentials = [];
    for (const t of (currentTournament.teams || [])) {
      for (const p of (t.players || [])) {
        let pwd = '';
        for (let i = 0; i < 6; i++) pwd += chars[Math.floor(Math.random() * chars.length)];
        p.password = pwd;
        credentials.push({ accountCode: p.accountCode, name: p.name, teamId: t.name, password: pwd });
      }
    }
    saveLocalTournament(currentTournament);
    return { ok: true, credentials };
  }
  if (action === 'reset_player_password') {
    for (const t of (currentTournament.teams || [])) {
      for (const p of (t.players || [])) {
        if (p.id === params.playerId) {
          p.password = params.newPassword || 'phi2026';
          saveLocalTournament(currentTournament);
          return { ok: true, playerId: p.id };
        }
      }
    }
    throw new Error('未找到该选手账号');
  }
  if (action === 'set_handcam_status') {
    const ids = Array.isArray(params.submissionIds) && params.submissionIds.length ? params.submissionIds : [params.submissionId];
    const nowIso = new Date().toISOString();
    for (const sub of (currentTournament.submissions || [])) {
      if (ids.includes(sub.id)) {
        sub.handcamStatus = params.status;
        sub.status = params.status === 'rejected' ? 'rejected' : 'verified';
        sub.gradedAt = nowIso;
      }
    }
    saveLocalTournament(currentTournament);
    return { ok: true };
  }
  if (action === 'dedupe_submissions') {
    const subs = currentTournament.submissions || [];
    const seen = new Map();
    const kept = [];
    for (const s of subs) {
      const k = `${Number(s.round)}::${s.playerId}::${String(s.song || '').toLowerCase().replace(/\s+/g, '')}::${String(s.difficulty || '').toUpperCase()}`;
      if (!seen.has(k)) { seen.set(k, s); kept.push(s); }
    }
    const deleted = subs.length - kept.length;
    currentTournament.submissions = kept;
    saveLocalTournament(currentTournament);
    return { ok: true, deleted };
  }
  if (action === 'upload_announcement_image') {
    return { ok: true, url: params.imageDataUrl };
  }
  if (action === 'admin_add_scores') {
    const round = Number(params.round || 1);
    const rDef = ROUND_DEFS.find(r => r.no === round) || ROUND_DEFS[0];
    let targetTeam = null;
    let targetPlayer = null;
    for (const t of (currentTournament.teams || [])) {
      for (const p of (t.players || [])) {
        if (p.id === params.playerId) { targetTeam = t; targetPlayer = p; break; }
      }
      if (targetPlayer) break;
    }
    if (!targetPlayer || !targetTeam) throw new Error('未找到该选手');
    const items = (params.items || []).filter(it => it && String(it.song || '').trim() && Number(it.constant) > 0).slice(0, 3);
    if (!items.length) throw new Error('请至少填写 1 首有效曲目成绩');
    const norm = v => String(v || '').toLowerCase().replace(/\s+/g, '');
    const incomingKeys = new Set(items.map(it => `${norm(it.song)}::${String(it.difficulty || 'IN').toUpperCase()}`));
    const kept = (currentTournament.submissions || []).filter(s => {
      if (Number(s.round) !== round || s.playerId !== targetPlayer.id) return true;
      if (params.replaceExisting) return false;
      const k = `${norm(s.song)}::${String(s.difficulty || 'IN').toUpperCase()}`;
      return !incomingKeys.has(k);
    });
    const remainingOld = kept.filter(s => Number(s.round) === round && s.playerId === targetPlayer.id && s.handcamStatus !== 'rejected').length;
    if (remainingOld + items.length > 3) throw new Error('该选手本轮成绩将超过 3 首，请勾选「覆盖本轮旧成绩」或先删除旧记录');
    const nowIso = new Date().toISOString();
    const handcamUrl = String(params.handcamRaw || '').trim() || `admin-manual://r${round}-${targetPlayer.id}-${Date.now()}`;
    const pool = currentTournament.roundPools?.[String(round)] || {};
    const fixedCharts = pool.fixedCharts || [];
    const created = items.map((it, idx) => {
      const diff = String(it.difficulty || 'IN').toUpperCase();
      const constant = Number(Number(it.constant).toFixed(1));
      const score = it.score !== null && it.score !== undefined && it.score !== '' ? Math.round(Number(it.score)) : null;
      const metrics = computeEntryMetrics({
        mode: rDef.mode,
        score,
        acc: it.acc,
        constant,
        playerId: targetPlayer.id,
        round,
        song: it.song,
        difficulty: diff,
        tournament: currentTournament
      });
      const isFixed = fixedCharts.some(fc => norm(fc.song) === norm(it.song) && (!fc.difficulty || fc.difficulty.toUpperCase() === diff));
      return {
        id: `sub-adm-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
        round,
        teamId: targetTeam.id,
        playerId: targetPlayer.id,
        mode: rDef.mode,
        slotType: it.slotType || (isFixed ? 'fixed' : 'selfPick'),
        song: String(it.song).trim(),
        difficulty: diff,
        constant,
        score: metrics.score,
        acc: metrics.acc,
        singleRks: metrics.singleRks,
        handcamRaw: params.handcamRaw || `管理员手动录入${params.note ? `：${params.note}` : ''}`,
        handcamProvider: params.handcamRaw ? 'other' : 'admin_manual',
        handcamUrl,
        handcamStatus: params.handcamStatus === 'pending' ? 'pending' : 'verified',
        status: 'verified',
        aiRiskScore: params.handcamStatus === 'pending' ? null : 0,
        aiVerdict: params.handcamStatus === 'pending' ? null : 'pass',
        aiReport: params.handcamStatus === 'pending' ? null : { reason: params.note ? `管理员手动录入：${params.note}` : '管理员后台手动录入成绩' },
        warnings: [],
        submittedAt: nowIso,
        gradedAt: params.handcamStatus === 'pending' ? null : nowIso
      };
    });
    currentTournament.submissions = [...created, ...kept];
    saveLocalTournament(currentTournament);
    return { ok: true, count: created.length, submissions: created };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Live Updates (Cloudflare 8s polling OR Supabase Realtime WebSocket)
// ---------------------------------------------------------------------------
let realtimeClient = null;
let realtimeChannel = null;

export async function subscribeRealtimeUpdates(onChange) {
  const kind = getActiveBackendKind();

  if (kind === 'cloudflare') {
    const timer = setInterval(() => {
      if (!document.hidden) onChange();
    }, 8000);
    return () => clearInterval(timer);
  }

  if (kind === 'supabase') {
    const cfg = loadSupabaseConfig();
    try {
      const { createClient } = await import('https://esm.sh/@supabase/supabase-js@2.49.1');
      if (realtimeChannel && realtimeClient) await realtimeClient.removeChannel(realtimeChannel);
      let debounceTimer = null;
      let needFullRefresh = false;
      const schedule = (full) => {
        if (full) needFullRefresh = true;
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
          debounceTimer = null;
          const runFull = needFullRefresh;
          needFullRefresh = false;
          if (!document.hidden) onChange({ submissionsOnly: !runFull });
        }, 3000);
      };
      realtimeClient = createClient(cfg.url, cfg.anonKey);
      realtimeChannel = realtimeClient
        .channel('remrc-live')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'submissions' }, () => schedule(false))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'tournament_config' }, () => schedule(true))
        .subscribe();
      return () => {
        if (debounceTimer) clearTimeout(debounceTimer);
        if (realtimeChannel && realtimeClient) realtimeClient.removeChannel(realtimeChannel);
      };
    } catch (_) {
      return () => {};
    }
  }

  return () => {};
}

// ---------------------------------------------------------------------------
// Story Archive API (F12-Proof Server-Side Vault + Signed Unlock Tokens)
// ---------------------------------------------------------------------------
const STORY_TOKENS_KEY = 'remrc_story_tokens_v1';
const LOCAL_STORY_KEY = 'remrc_local_story_v1';

export function getLocalStoryTokens() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORY_TOKENS_KEY) || '[]');
    return Array.isArray(raw) ? raw.filter(x => typeof x === 'string' && x.length > 10) : [];
  } catch (_) {
    return [];
  }
}

export function saveLocalStoryToken(token) {
  if (!token) return;
  const set = new Set(getLocalStoryTokens());
  set.add(String(token));
  localStorage.setItem(STORY_TOKENS_KEY, JSON.stringify([...set]));
}

export function clearLocalStoryTokens() {
  localStorage.removeItem(STORY_TOKENS_KEY);
}

export async function fetchStoryArchive() {
  const kind = getActiveBackendKind();
  const session = loadSession();
  const tokens = getLocalStoryTokens();
  const extraHeaders = tokens.length ? { 'X-Story-Tokens': tokens.join(',') } : null;

  if (kind === 'supabase') {
    return await sbApiCall(loadSupabaseConfig(), '/story', {
      method: 'GET',
      token: session?.token || null,
      extraHeaders
    });
  }
  if (kind === 'cloudflare') {
    return await cfApiCall(loadCloudflareConfig(), '/story', {
      method: 'GET',
      token: session?.token || null,
      extraHeaders
    });
  }
  const saved = JSON.parse(localStorage.getItem(LOCAL_STORY_KEY) || 'null');
  const chapters = Array.isArray(saved) ? saved : [];
  return {
    ok: true,
    isDefault: !saved,
    activeRound: 2,
    totalCount: chapters.length,
    unlockedCount: chapters.filter(c => c.lockMode === 'open').length,
    totalPuzzleGates: chapters.filter(c => c.lockMode === 'puzzle').length,
    solvedPuzzleGates: 0,
    nextGate: null,
    chapters
  };
}

export async function unlockStoryChapter(chapterId, answer) {
  const kind = getActiveBackendKind();
  const session = loadSession();
  const tokens = getLocalStoryTokens();
  const extraHeaders = tokens.length ? { 'X-Story-Tokens': tokens.join(',') } : null;

  if (kind === 'supabase') {
    const res = await sbApiCall(loadSupabaseConfig(), '/story/unlock', {
      method: 'POST',
      body: { chapterId, answer },
      token: session?.token || null,
      extraHeaders
    });
    if (res.unlockToken) saveLocalStoryToken(res.unlockToken);
    return res;
  }
  if (kind === 'cloudflare') {
    const res = await cfApiCall(loadCloudflareConfig(), '/story/unlock', {
      method: 'POST',
      body: { chapterId, answer },
      token: session?.token || null,
      extraHeaders
    });
    if (res.unlockToken) saveLocalStoryToken(res.unlockToken);
    return res;
  }
  throw new Error('本地离线模式不支持服务端加密验证，请连接 Supabase 后端');
}

export async function markStoryChapterRead(chapterId) {
  const kind = getActiveBackendKind();
  const session = loadSession();
  const tokens = getLocalStoryTokens();
  const extraHeaders = tokens.length ? { 'X-Story-Tokens': tokens.join(',') } : null;

  if (kind === 'supabase') {
    const res = await sbApiCall(loadSupabaseConfig(), '/story/read', {
      method: 'POST',
      body: { chapterId },
      token: session?.token || null,
      extraHeaders
    });
    if (res.readToken) saveLocalStoryToken(res.readToken);
    return res;
  }
  if (kind === 'cloudflare') {
    const res = await cfApiCall(loadCloudflareConfig(), '/story/read', {
      method: 'POST',
      body: { chapterId },
      token: session?.token || null,
      extraHeaders
    });
    if (res.readToken) saveLocalStoryToken(res.readToken);
    return res;
  }
  return null;
}

export async function fetchAdminStory() {
  const kind = getActiveBackendKind();
  const session = loadSession();
  if (!session || session.user?.role !== 'admin') throw new Error('仅限管理员访问');
  if (kind === 'supabase') {
    return await sbApiCall(loadSupabaseConfig(), '/admin/story', {
      method: 'GET',
      token: session.token
    });
  }
  if (kind === 'cloudflare') {
    return await cfApiCall(loadCloudflareConfig(), '/admin/story', {
      method: 'GET',
      token: session.token
    });
  }
  const saved = JSON.parse(localStorage.getItem(LOCAL_STORY_KEY) || '[]');
  return { ok: true, chapters: saved, unlockStats: {} };
}

export async function saveAdminStory(chapters) {
  const kind = getActiveBackendKind();
  const session = loadSession();
  if (!session || session.user?.role !== 'admin') throw new Error('仅限管理员保存');
  if (kind === 'supabase') {
    return await sbApiCall(loadSupabaseConfig(), '/admin/story', {
      method: 'POST',
      body: { chapters },
      token: session.token
    });
  }
  if (kind === 'cloudflare') {
    return await cfApiCall(loadCloudflareConfig(), '/admin/story', {
      method: 'POST',
      body: { chapters },
      token: session.token
    });
  }
  localStorage.setItem(LOCAL_STORY_KEY, JSON.stringify(chapters));
  return { ok: true, chapters };
}

export async function resetAllStoryUnlocks() {
  const kind = getActiveBackendKind();
  const session = loadSession();
  if (!session || session.user?.role !== 'admin') throw new Error('仅限管理员操作');
  clearLocalStoryTokens();
  if (kind === 'supabase') {
    return await sbApiCall(loadSupabaseConfig(), '/admin/story', {
      method: 'POST',
      body: { action: 'reset_unlocks' },
      token: session.token
    });
  }
  if (kind === 'cloudflare') {
    return await cfApiCall(loadCloudflareConfig(), '/admin/story', {
      method: 'POST',
      body: { action: 'reset_unlocks' },
      token: session.token
    });
  }
  return { ok: true };
}
