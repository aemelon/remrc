/**
 * Re：幻律杯 (MIRAGE RHYTHM CUP) — Cloudflare Workers + D1 Unified API (Plan A)
 *
 * Features:
 * - Zero-credit-card media hosting (compressed score screenshots & AI 9-grid sheets in D1 + Edge CDN cache)
 * - Web Crypto PBKDF2-SHA256 password hashing + HS256 JWT sessions (no third-party auth needed)
 * - 30-player whitelist accounts (A1..J3) + ADMIN role isolation
 * - Server-side Vision API recognition with per-player hourly rate limiting (anti-abuse & anti-tamper)
 * - Re：幻律杯 R1–R4 scoring & rule validation (R5 strictly sealed)
 * - Direct local AI Handcam Grader sync endpoints (/api/grader/pending & /api/grader/report)
 */

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, x-grader-secret',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
};

const ROUND_DEFS = {
  1: { multiplier: 11, mode: 'course', modeCn: '课题模式', startAt: '2026-12-05T20:00:00+08:00', endAt: '2026-12-12T20:00:00+08:00', timeRangeText: '12.5 20:00 ~ 12.12 20:00' },
  2: { multiplier: 13, mode: 'course', modeCn: '课题模式', startAt: '2026-12-12T20:00:00+08:00', endAt: '2026-12-19T20:00:00+08:00', timeRangeText: '12.12 20:00 ~ 12.19 20:00' },
  3: { multiplier: 15, mode: 'normal', modeCn: '普通模式', startAt: '2026-12-19T20:00:00+08:00', endAt: '2026-12-26T20:00:00+08:00', timeRangeText: '12.19 20:00 ~ 12.26 20:00' },
  4: { multiplier: 17, mode: 'normal', modeCn: '普通模式', startAt: '2026-12-26T20:00:00+08:00', endAt: '2027-01-01T20:00:00+08:00', timeRangeText: '12.26 20:00 ~ 1.1 20:00' },
};

function getRoundWindowState(round, nowMs = Date.now()) {
  const def = ROUND_DEFS[round];
  if (!def) return 'upcoming';
  const start = Date.parse(def.startAt);
  const end = Date.parse(def.endAt);
  if (nowMs < start) return 'upcoming';
  if (nowMs >= end) return 'ended';
  return 'open';
}

const PHIGROS_VISION_PROMPT = `你是专业的 Phigros（菲格罗斯）音游结算图精准识别引擎。请判断这张图片是否为 Phigros 结算图（普通模式或课题模式），若是则精准提取所有字段。

1. 普通模式（mode = "normal"）：
   - 左侧斜切曲绘卡：曲名 + 难度（EZ/HD/IN/AT Lv.XX）
   - 右上：7位补零分数（0000000~1000000）、评级（φ/V/S/A/B/C/F）
   - 右中：Max Combo、Accuracy（如 99.45%）
   - 右下：Perfect / Good / Bad / Miss / Early / Late
   - 顶部右上角：玩家昵称与 RKS

2. 课题模式（mode = "course"）：
   - 三曲连打严判，无连击分，单曲满分 1,000,000，总分满分 3,000,000
   - 包含课题牌子（彩/金/橙/蓝/绿 + 等级和）、总分、以及 3 首曲目各自的曲名、难度、单曲分数及判定统计（若仅展示单曲则返回 1 条）。

严格输出纯 JSON：
{
  "isPhigrosResult": true,
  "mode": "course" | "normal",
  "playerName": "昵称或null",
  "playerRks": 16.25,
  "courseTotalScore": 2954120,
  "courseBadge": "金48",
  "items": [
    {
      "order": 1,
      "song": "精确曲名",
      "difficulty": "EZ" | "HD" | "IN" | "AT",
      "level": 15,
      "score": 988420,
      "acc": 98.84,
      "perfect": 1120,
      "good": 22,
      "bad": 0,
      "miss": 2,
      "early": 10,
      "late": 12,
      "maxCombo": 1142,
      "confidence": 0.96
    }
  ],
  "notes": ""
}`;

function jsonResp(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders },
  });
}

// ---------------------------------------------------------------------------
// Web Crypto PBKDF2 Password Hashing & HS256 JWT
// ---------------------------------------------------------------------------
function toHex(bytes) {
  return [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
}

function fromHex(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' }, key, 256);
  return `pbkdf2:${toHex(salt)}:${toHex(new Uint8Array(bits))}`;
}

async function verifyPassword(password, stored) {
  if (!stored) return { ok: false, needsUpgrade: false };
  if (stored.startsWith('plain:')) {
    return { ok: stored.slice(6) === password, needsUpgrade: true };
  }
  if (stored.startsWith('pbkdf2:')) {
    const [, saltHex, hashHex] = stored.split(':');
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt: fromHex(saltHex), iterations: 100000, hash: 'SHA-256' },
      key, 256
    );
    return { ok: toHex(new Uint8Array(bits)) === hashHex, needsUpgrade: false };
  }
  return { ok: false, needsUpgrade: false };
}

function b64uEncode(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64uDecode(str) {
  const pad = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const bin = atob(pad);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function signJwt(payload, secret) {
  const enc = new TextEncoder();
  const h = b64uEncode(enc.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const b = b64uEncode(enc.encode(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + 86400 * 14 })));
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(`${h}.${b}`)));
  return `${h}.${b}.${b64uEncode(sig)}`;
}

async function verifyJwt(token, secret) {
  try {
    const [h, b, s] = token.split('.');
    if (!h || !b || !s) return null;
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    const ok = await crypto.subtle.verify('HMAC', key, b64uDecode(s), enc.encode(`${h}.${b}`));
    if (!ok) return null;
    const payload = JSON.parse(new TextDecoder().decode(b64uDecode(b)));
    if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Phigros Scoring & Handcam URL Helpers
// ---------------------------------------------------------------------------
const PLAYER_SCORE_MODIFIERS = {
  'p-h3': 14.48 / 15.29,
  H3: 14.48 / 15.29,
};

function calcSingleRks(acc01, constant, playerId = '', opts = null) {
  const acc = Math.max(0, Math.min(1, Number(acc01) || 0));
  const c = Number(constant) || 0;
  if (c <= 0 || acc < 0.7) return 0;
  const r = (acc * 100 - 55) / 45;
  let cur = Number((r * r * c).toFixed(4));
  const pid = String(playerId || '').trim();
  const adjCfg = opts?.roundPools?._scoreAdjustments || null;
  const disabledBuiltins = Array.isArray(adjCfg?.disabledBuiltins) ? adjCfg.disabledBuiltins : [];
  if (!disabledBuiltins.includes('builtin-h3-nerf') && PLAYER_SCORE_MODIFIERS[pid]) {
    cur = Math.max(0, cur * PLAYER_SCORE_MODIFIERS[pid]);
  }
  const rules = Array.isArray(adjCfg?.rules) ? adjCfg.rules : [];
  const norm = v => String(v || '').toLowerCase().replace(/\s+/g, '').trim();
  const sk = norm(opts?.song);
  const diff = String(opts?.difficulty || '').toUpperCase();
  const rn = opts?.round !== undefined ? Number(opts.round) : null;
  const sid = String(opts?.submissionId || '').trim();
  for (const rule of rules) {
    if (!rule || typeof rule !== 'object') continue;
    const f = Number(rule.factor ?? 1);
    const d = Number(rule.delta ?? 0);
    if (!Number.isFinite(f) || !Number.isFinite(d)) continue;
    if (rule.scope === 'player_all' && String(rule.playerId || '').trim() === pid) {
      cur = Math.max(0, cur * f + d);
    } else if (rule.scope === 'chart') {
      const matchById = sid && rule.submissionId && String(rule.submissionId) === sid;
      const matchByChart =
        rn !== null && Number(rule.round) === rn &&
        String(rule.playerId || '').trim() === pid &&
        sk && norm(rule.song) === sk &&
        (!rule.difficulty || String(rule.difficulty).toUpperCase() === diff);
      if (matchById || matchByChart) {
        cur = Math.max(0, cur * f + d);
      }
    }
  }
  return Number(cur.toFixed(4));
}

function parseHandcamInput(rawInput, codeInput = '') {
  const raw = String(rawInput || '').trim();
  if (!raw) return { provider: null, bvid: null, url: null, code: null };

  if (/^local-9grid:\/\//i.test(raw)) {
    return { provider: 'local_9grid', bvid: null, url: raw, code: null };
  }

  let code = String(codeInput || '').trim();
  if (!code) {
    const qm = raw.match(/[?&](?:pwd|code|passcode|password|extract_code)=([a-zA-Z0-9]{4,10})/i);
    if (qm) code = qm[1];
  }
  if (!code) {
    const m = raw.match(/(?:提取码|访问码|密码|口令|提取|码)\s*[:：=]?\s*([a-zA-Z0-9]{4,10})/);
    if (m) code = m[1];
  }

  const bvMatch = raw.match(/\b(BV[0-9A-Za-z]{10})\b/);
  if (bvMatch) {
    return {
      provider: 'bilibili',
      bvid: bvMatch[1],
      url: `https://www.bilibili.com/video/${bvMatch[1]}`,
      code: null,
    };
  }

  const urlMatch = raw.match(/https?:\/\/[^\s"'<>]+/i);
  let url = urlMatch ? urlMatch[0] : (raw.startsWith('www.') ? `https://${raw}` : '');
  if (!url) return { provider: null, bvid: null, url: null, code: null };
  url = url.replace(/[，。；！？、）】》]+$/, '');

  const lower = url.toLowerCase();
  let provider = 'other';
  if (lower.includes('b23.tv') || lower.includes('bilibili.com')) provider = 'bilibili';
  else if (lower.includes('123pan.com') || lower.includes('123pan.cn') || lower.includes('123684.com') || lower.includes('123684.cn') || lower.includes('123865.com') || lower.includes('123865.cn') || lower.includes('123912.com') || lower.includes('123912.cn')) provider = '123pan';
  else if (lower.includes('quark.cn')) provider = 'quark';
  else if (lower.includes('xunlei.com')) provider = 'xunlei';
  else if (lower.includes('pan.baidu.com') || lower.includes('yun.baidu.com')) provider = 'baidu';
  else if (lower.includes('alipan.com') || lower.includes('aliyundrive.com')) provider = 'alipan';
  else if (lower.includes('drive.uc.cn') || lower.includes('fast.uc.cn')) provider = 'uc';
  else if (lower.includes('cloud.189.cn')) provider = 'cloud189';
  else if (/lanzou[a-z0-9]*\.com|lanzn\.com|ilanzou\.com/.test(lower)) provider = 'lanzou';
  else if (lower.includes('weiyun.com')) provider = 'weiyun';
  else if (lower.includes('mypikpak.com') || lower.includes('pikpak')) provider = 'pikpak';
  else if (lower.includes('drive.google.com')) provider = 'gdrive';
  else if (lower.includes('1drv.ms') || lower.includes('onedrive.live.com')) provider = 'onedrive';
  else if (lower.includes('youtube.com') || lower.includes('youtu.be')) provider = 'youtube';
  else if (/\.(mp4|mov|webm|mkv|m4v)(\?|$)/i.test(lower)) provider = 'direct';

  return { provider, bvid: null, url, code: code || null };
}

function safeJsonParse(str, fallback) {
  try { return str ? JSON.parse(str) : fallback; } catch { return fallback; }
}

// ---------------------------------------------------------------------------
// Main Worker Fetch Handler
// ---------------------------------------------------------------------------
export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });

    const url = new URL(request.url);
    const route = url.pathname.replace(/^\/api/, '') || '/';
    const jwtSecret = env.JWT_SECRET || 'dev-change-me-in-cloudflare-secrets';
    const graderSecret = env.GRADER_SECRET || '';

    const getAuthUser = async () => {
      const h = request.headers.get('authorization') || '';
      const tok = h.replace(/^Bearer\s+/i, '').trim();
      return tok ? await verifyJwt(tok, jwtSecret) : null;
    };

    try {
      // ----------------------------------------------------------------
      // GET /health
      // ----------------------------------------------------------------
      if (request.method === 'GET' && route === '/health') {
        const cfg = await env.DB.prepare('SELECT active_round, updated_at FROM tournament_config WHERE id = 1').first();
        return jsonResp({ ok: true, engine: 'cloudflare-d1', config: cfg });
      }

      // ----------------------------------------------------------------
      // GET /media/:id — Serve stored screenshots & AI 9-grid contact sheets
      // ----------------------------------------------------------------
      if (request.method === 'GET' && route.startsWith('/media/')) {
        const mediaId = route.slice('/media/'.length).trim();
        const row = await env.DB.prepare('SELECT mime_type, data_b64 FROM media WHERE id = ?').bind(mediaId).first();
        if (!row) return new Response('Not Found', { status: 404, headers: CORS_HEADERS });
        const bin = atob(row.data_b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return new Response(bytes, {
          status: 200,
          headers: {
            ...CORS_HEADERS,
            'Content-Type': row.mime_type || 'image/jpeg',
            'Cache-Control': 'public, max-age=31536000, immutable',
          },
        });
      }

      // ----------------------------------------------------------------
      // GET /state — Full public live scoreboard state (zero secrets!)
      // ----------------------------------------------------------------
      if (request.method === 'GET' && route === '/state') {
        const [cfg, teamsRes, playersRes, subsRes] = await Promise.all([
          env.DB.prepare('SELECT * FROM tournament_config WHERE id = 1').first(),
          env.DB.prepare('SELECT id, tag, name, sort_order FROM teams ORDER BY sort_order ASC, id ASC').all(),
          env.DB.prepare("SELECT id, account_code, name, phi_name, team_id, role, initial_rks FROM players WHERE role = 'player' ORDER BY account_code ASC").all(),
          env.DB.prepare('SELECT * FROM submissions ORDER BY submitted_at DESC').all(),
        ]);

        const playersByTeam = new Map();
        for (const p of (playersRes.results || [])) {
          if (!playersByTeam.has(p.team_id)) playersByTeam.set(p.team_id, []);
          playersByTeam.get(p.team_id).push({
            id: p.id,
            accountCode: p.account_code,
            name: p.name,
            phiName: p.phi_name || p.name,
            initialRks: Number(p.initial_rks || 15.5),
          });
        }

        const teams = (teamsRes.results || []).map(t => ({
          id: t.id,
          tag: t.tag,
          name: t.name,
          sortOrder: Number(t.sort_order || 0),
          players: playersByTeam.get(t.id) || [],
        }));

        const submissions = (subsRes.results || []).map(row => ({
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
          judgments: safeJsonParse(row.judgments, {}),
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
          aiReport: safeJsonParse(row.ai_report, null),
          contactSheetUrl: row.contact_sheet_url || null,
          warnings: safeJsonParse(row.warnings, []),
          submittedAt: row.submitted_at,
          gradedAt: row.graded_at || null,
          status: row.handcam_status === 'rejected' ? 'rejected' : 'verified',
          source: 'web',
        }));

        return jsonResp({
          meta: {
            isDemo: Boolean(cfg?.is_demo),
            demoNotice: cfg?.demo_notice || '',
            activeRound: Number(cfg?.active_round || 1),
            antiCheatTokens: safeJsonParse(cfg?.anti_cheat_tokens, { '1': 'ReMRC-R1', '2': 'ReMRC-R2', '3': 'ReMRC-R3', '4': 'ReMRC-R4' }),
            updatedAt: cfg?.updated_at || new Date().toISOString(),
          },
          roundPools: safeJsonParse(cfg?.round_pools, {}),
          teams,
          submissions,
          pendingQueue: [],
        }, 200, { 'Cache-Control': 'no-store' });
      }

      // ----------------------------------------------------------------
      // POST /login
      // ----------------------------------------------------------------
      if (request.method === 'POST' && route === '/login') {
        const { accountCode, password } = await request.json();
        if (!accountCode || !password) return jsonResp({ error: '请输入账号与密码' }, 400);

        const rawInput = String(accountCode).trim();
        const row = await env.DB.prepare(
          'SELECT id, account_code, name, phi_name, team_id, role, initial_rks, password_hash, must_change_password FROM players WHERE lower(account_code) = lower(?) OR lower(name) = lower(?) OR lower(phi_name) = lower(?) LIMIT 1'
        ).bind(rawInput, rawInput, rawInput).first();

        if (!row) return jsonResp({ error: '账号或密码错误' }, 401);
        const check = await verifyPassword(String(password), row.password_hash);
        if (!check.ok) return jsonResp({ error: '账号或密码错误' }, 401);

        // Transparently upgrade initial plain:* seed hash to PBKDF2 on first login
        if (check.needsUpgrade) {
          const upgraded = await hashPassword(String(password));
          await env.DB.prepare('UPDATE players SET password_hash = ? WHERE id = ?').bind(upgraded, row.id).run();
        }

        const user = {
          id: row.id,
          accountCode: row.account_code,
          name: row.name,
          phiName: row.phi_name || row.name,
          teamId: row.team_id,
          role: row.role,
          mustChangePassword: Boolean(row.must_change_password),
        };
        const token = await signJwt({
          playerId: user.id,
          accountCode: user.accountCode,
          name: user.name,
          teamId: user.teamId,
          role: user.role,
        }, jwtSecret);

        return jsonResp({ token, user });
      }

      // ----------------------------------------------------------------
      // POST /change-password
      // ----------------------------------------------------------------
      if (request.method === 'POST' && route === '/change-password') {
        const auth = await getAuthUser();
        if (!auth) return jsonResp({ error: '请先登录' }, 401);
        const { newPassword } = await request.json();
        if (!newPassword || String(newPassword).length < 4) return jsonResp({ error: '新密码至少 4 位' }, 400);
        const hashed = await hashPassword(String(newPassword));
        await env.DB.prepare('UPDATE players SET password_hash = ?, must_change_password = 0 WHERE id = ?')
          .bind(hashed, String(auth.playerId)).run();
        return jsonResp({ ok: true });
      }

      // ----------------------------------------------------------------
      // POST /recognize — Server-side Vision API (rate limited: 12/hr per player)
      // ----------------------------------------------------------------
      if (request.method === 'POST' && route === '/recognize') {
        const auth = await getAuthUser();
        if (!auth) return jsonResp({ error: '请先登录后再上传识别成绩图' }, 401);

        if (auth.role !== 'admin') {
          const cutoff = Math.floor(Date.now() / 1000) - 3600;
          const cntRow = await env.DB.prepare(
            "SELECT count(*) as c FROM rate_limits WHERE player_id = ? AND action = 'recognize' AND created_at >= ?"
          ).bind(String(auth.playerId), cutoff).first();
          if ((cntRow?.c || 0) >= 12) {
            return jsonResp({ error: '本小时识别次数已达上限（12次/小时），请稍后再试' }, 429);
          }
          await env.DB.prepare("INSERT INTO rate_limits (player_id, action, created_at) VALUES (?, 'recognize', ?)")
            .bind(String(auth.playerId), Math.floor(Date.now() / 1000)).run();
        }

        const { imageDataUrl } = await request.json();
        if (!imageDataUrl || !String(imageDataUrl).startsWith('data:image/')) {
          return jsonResp({ error: '请上传有效的图片文件' }, 400);
        }

        const apiKey = env.VISION_API_KEY || '';
        const baseUrl = (env.VISION_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai').replace(/\/+$/, '');
        const model = env.VISION_MODEL || 'gemini-2.5-flash';
        if (!apiKey) return jsonResp({ error: '后端尚未配置 VISION_API_KEY，请在 Cloudflare Workers Secrets 中设置' }, 500);

        const aiRes = await fetch(`${baseUrl}/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({
            model,
            temperature: 0.05,
            max_tokens: 1400,
            messages: [{
              role: 'user',
              content: [
                { type: 'text', text: PHIGROS_VISION_PROMPT },
                { type: 'image_url', image_url: { url: imageDataUrl } },
              ],
            }],
          }),
        });

        if (!aiRes.ok) return jsonResp({ error: `Vision API 调用失败 (${aiRes.status})` }, 502);
        const aiJson = await aiRes.json();
        const rawText = aiJson.choices?.[0]?.message?.content || '';
        const cleaned = rawText.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
        const a = cleaned.indexOf('{');
        const b = cleaned.lastIndexOf('}');
        const parsed = JSON.parse(a !== -1 && b > a ? cleaned.slice(a, b + 1) : cleaned);
        return jsonResp({ ok: true, model, result: parsed });
      }

      // ----------------------------------------------------------------
      // POST /submit — Player submits scores + screenshot + handcam link
      // ----------------------------------------------------------------
      if (request.method === 'POST' && route === '/submit') {
        const auth = await getAuthUser();
        if (!auth) return jsonResp({ error: '请先登录' }, 401);

        const body = await request.json();
        const round = Number(body.round);
        const rDef = ROUND_DEFS[round];
        if (!rDef) return jsonResp({ error: '无效轮次（仅支持 R1–R4，R5 尚未公布）' }, 400);

        if (auth.role !== 'admin') {
          const winState = getRoundWindowState(round);
          if (winState === 'ended') {
            return jsonResp({ error: `R${round} 提交窗口已于 ${rDef.timeRangeText}（UTC+8）截止，无法继续提交` }, 403);
          }
          if (winState === 'upcoming') {
            return jsonResp({ error: `R${round} 尚未开放提交（开放时间：${rDef.timeRangeText} UTC+8）` }, 403);
          }
        }

        const targetPlayerId = auth.role === 'admin' && body.playerId ? String(body.playerId) : String(auth.playerId);
        const playerRow = await env.DB.prepare('SELECT id, team_id, name FROM players WHERE id = ?').bind(targetPlayerId).first();
        if (!playerRow || !playerRow.team_id) return jsonResp({ error: '未找到有效的参赛小组' }, 400);

        const handcam = parseHandcamInput(body.handcamRaw, body.handcamCode);
        if (!handcam.url) return jsonResp({ error: '请填写有效的 B 站链接 / BV 号，或云盘手元/屏元录像链接' }, 400);

        // Store screenshot in D1 media table (served at /api/media/:id)
        let screenshotUrl = null;
        if (body.imageDataUrl && String(body.imageDataUrl).startsWith('data:image/')) {
          const m = String(body.imageDataUrl).match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
          if (m && m[2].length < 1_800_000) {
            const mediaId = `sc-${playerRow.id}-${Date.now()}`;
            await env.DB.prepare('INSERT INTO media (id, mime_type, data_b64) VALUES (?, ?, ?)')
              .bind(mediaId, m[1], m[2]).run();
            screenshotUrl = `${url.origin}/api/media/${mediaId}`;
          }
        }

        const cfg = await env.DB.prepare('SELECT round_pools FROM tournament_config WHERE id = 1').first();
        const pools = safeJsonParse(cfg?.round_pools, {});
        const pool = pools[String(round)] || {};
        const fixedCharts = pool.fixedCharts || [];
        const spMode = ['min', 'max', 'range', 'none'].includes(pool.selfPickMode) ? pool.selfPickMode : 'min';
        const minDiff = (spMode === 'min' || spMode === 'range') && pool.selfPickMinDiff !== null && pool.selfPickMinDiff !== undefined && pool.selfPickMinDiff !== '' ? Number(pool.selfPickMinDiff) : (spMode === 'min' ? 16.1 : null);
        const maxDiff = (spMode === 'max' || spMode === 'range') && pool.selfPickMaxDiff !== null && pool.selfPickMaxDiff !== undefined && pool.selfPickMaxDiff !== '' ? Number(pool.selfPickMaxDiff) : null;

        const teamSubsRes = await env.DB.prepare(
          "SELECT id, player_id, song, difficulty FROM submissions WHERE round = ? AND team_id = ? AND handcam_status != 'rejected'"
        ).bind(round, playerRow.team_id).all();
        const teamSubs = teamSubsRes.results || [];
        const priorSelfRes = round > 1
          ? await env.DB.prepare(
              "SELECT round, song, difficulty FROM submissions WHERE round < ? AND player_id = ? AND slot_type = 'selfPick' AND handcam_status != 'rejected'"
            ).bind(round, playerRow.id).all()
          : { results: [] };
        const priorSelfSubs = priorSelfRes.results || [];

        const norm = v => String(v || '').toLowerCase().replace(/\s+/g, '');
        const rawItems = Array.isArray(body.items) ? body.items : [];
        if (!rawItems.length) return jsonResp({ error: '至少需要提交 1 首有效曲目' }, 400);
        if (rawItems.length > 3) return jsonResp({ error: '每次上传最多只能上传 3 首曲目，请删除多余条目后重试' }, 400);

        const dedupIncoming = new Map();
        for (const it of rawItems) {
          const sName = String(it?.song || '').trim();
          const sDiff = String(it?.difficulty || 'IN').toUpperCase();
          const sConst = Number(it?.constant || 0);
          if (!sName || sConst <= 0) continue;
          const k = `${norm(sName)}::${sDiff}`;
          const prev = dedupIncoming.get(k);
          if (!prev || Number(it?.score || 0) >= Number(prev?.score || 0)) dedupIncoming.set(k, it);
        }
        const items = [...dedupIncoming.values()].slice(0, 3);
        if (!items.length) return jsonResp({ error: '没有可入库的有效曲目' }, 400);

        const existingPlayerSubs = teamSubs.filter(s => s.player_id === playerRow.id);
        const incomingKeys = new Set(items.map(it => `${norm(it.song)}::${String(it.difficulty || 'IN').toUpperCase()}`));
        const replaceIdSet = new Set();
        for (const ex of existingPlayerSubs) {
          if (incomingKeys.has(`${norm(ex.song)}::${String(ex.difficulty || 'IN').toUpperCase()}`)) replaceIdSet.add(ex.id);
        }
        if (rDef.mode === 'course' && items.length === 3 && existingPlayerSubs.length > 0) {
          for (const ex of existingPlayerSubs) replaceIdSet.add(ex.id);
        }
        const remainingOldCount = existingPlayerSubs.filter(ex => !replaceIdSet.has(ex.id)).length;
        if (remainingOldCount + items.length > 3) {
          return jsonResp({ error: `每人每轮最多提交 3 首曲目（你本轮已有 ${existingPlayerSubs.length} 首成绩，请先修改或撤回旧成绩）` }, 400);
        }
        for (const oldId of replaceIdSet) {
          await env.DB.prepare('DELETE FROM submissions WHERE id = ?').bind(oldId).run();
        }

        const nowIso = new Date().toISOString();
        const created = [];

        for (let i = 0; i < items.length; i++) {
          const it = items[i];
          const song = String(it.song || '').trim();
          const difficulty = String(it.difficulty || 'IN').toUpperCase();
          const constant = Number(it.constant || 0);
          if (!song || constant <= 0) continue;

          const score = it.score !== null && it.score !== undefined ? Math.round(Number(it.score)) : null;
          const acc01 = rDef.mode === 'course'
            ? Math.min(1, Math.max(0, (score || 0) / 1000000))
            : (Number(it.acc) > 1.0001 ? Number(it.acc) / 100 : Number(it.acc || 0));
          const singleRks = calcSingleRks(acc01, constant, playerRow.id, { round, song, difficulty, roundPools: pools });

          const isFixed = fixedCharts.some(fc =>
            norm(fc.song) === norm(song) && (!fc.difficulty || fc.difficulty.toUpperCase() === difficulty)
          );
          const slotType = isFixed ? 'fixed' : 'selfPick';
          const warnings = [];
          if (slotType === 'selfPick') {
            if (minDiff !== null && Number.isFinite(minDiff) && constant < minDiff - 1e-6) warnings.push(`自选曲定数 ${constant.toFixed(1)} 低于本轮下限 ≥${minDiff.toFixed(1)}`);
            if (maxDiff !== null && Number.isFinite(maxDiff) && constant > maxDiff + 1e-6) warnings.push(`自选曲定数 ${constant.toFixed(1)} 高于本轮上限 ≤${maxDiff.toFixed(1)}`);
            const priorHits = priorSelfSubs.filter(s => norm(s.song) === norm(song));
            if (priorHits.length) {
              const rs = [...new Set(priorHits.map(h => `R${h.round}`))].sort().join('/');
              warnings.push(`禁止本人重复自选：「${song}」你已在前轮（${rs}）作为自选曲打过，本人不能在本轮再次选作自选曲（其他队友仍可选）`);
            }
          }
          if (teamSubs.some(s => s.player_id !== playerRow.id && norm(s.song) === norm(song))) {
            warnings.push(`组内重复曲目：「${song}」已由队友提交`);
          }

          const id = `sub-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`;
          await env.DB.prepare(
            `INSERT INTO submissions (
              id, round, team_id, player_id, mode, slot_type, song_id, song, difficulty, constant,
              score, acc, single_rks, course_total_score, course_badge, course_order,
              judgments, math_verified, screenshot_url,
              handcam_raw, handcam_provider, handcam_bvid, handcam_url, handcam_code,
              handcam_status, warnings, submitted_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
          ).bind(
            id, round, playerRow.team_id, playerRow.id, rDef.mode, slotType,
            it.songId || null, song, difficulty, constant,
            score, Number(acc01.toFixed(6)), singleRks,
            rDef.mode === 'course' ? (body.courseTotalScore || null) : null,
            rDef.mode === 'course' ? (body.courseBadge || null) : null,
            rDef.mode === 'course' ? (it.order || i + 1) : null,
            JSON.stringify(it.judgments || {}), it.mathVerified ? 1 : 0, screenshotUrl,
            body.handcamRaw, handcam.provider, handcam.bvid, handcam.url, handcam.code,
            JSON.stringify(warnings), nowIso
          ).run();

          created.push({ id, song, difficulty, constant, acc: acc01, singleRks });
        }

        if (!created.length) return jsonResp({ error: '没有可入库的有效曲目' }, 400);
        await env.DB.prepare('UPDATE tournament_config SET updated_at = ? WHERE id = 1').bind(nowIso).run();
        return jsonResp({ ok: true, submissions: created });
      }

      // ----------------------------------------------------------------
      // PUT /submission — Edit current-round submission in place
      // ----------------------------------------------------------------
      if (request.method === 'PUT' && route === '/submission') {
        const auth = await getAuthUser();
        if (!auth) return jsonResp({ error: '请先登录' }, 401);
        const body = await request.json();
        const id = String(body.id || url.searchParams.get('id') || '').trim();
        if (!id) return jsonResp({ error: '缺少 id' }, 400);

        const existing = await env.DB.prepare('SELECT * FROM submissions WHERE id = ?').bind(id).first();
        if (!existing) return jsonResp({ error: '记录不存在' }, 404);
        if (auth.role !== 'admin' && existing.player_id !== auth.playerId) return jsonResp({ error: '无权修改他人成绩' }, 403);
        const round = Number(existing.round);
        const rDef = ROUND_DEFS[round];
        if (!rDef) return jsonResp({ error: '无效轮次' }, 400);
        if (auth.role !== 'admin' && getRoundWindowState(round) !== 'open') {
          return jsonResp({ error: `R${round} 提交窗口已锁定，截止后选手无法自行修改` }, 403);
        }

        const song = String(body.song ?? existing.song ?? '').trim();
        const difficulty = String(body.difficulty ?? existing.difficulty ?? 'IN').toUpperCase();
        const constant = Number(body.constant ?? existing.constant ?? 0);
        if (!song || !['EZ', 'HD', 'IN', 'AT'].includes(difficulty) || !Number.isFinite(constant) || constant <= 0 || constant > 20) {
          return jsonResp({ error: '曲名、难度或定数无效' }, 400);
        }
        const rawScore = body.score !== undefined ? body.score : existing.score;
        const score = rawScore !== null && rawScore !== undefined && rawScore !== '' ? Math.round(Number(rawScore)) : null;
        const accInput = body.acc !== undefined ? Number(body.acc) : Number(existing.acc || 0);
        const acc01 = rDef.mode === 'course'
          ? Math.min(1, Math.max(0, (score || 0) / 1000000))
          : (accInput > 1.0001 ? Math.min(1, Math.max(0, accInput / 100)) : Math.min(1, Math.max(0, accInput)));
        const norm = v => String(v || '').toLowerCase().replace(/\s+/g, '');

        const teamSubsRes = await env.DB.prepare(
          "SELECT id, player_id, song, difficulty, score, handcam_url FROM submissions WHERE round = ? AND team_id = ? AND handcam_status != 'rejected' AND id != ?"
        ).bind(round, existing.team_id, id).all();
        const teamSubs = teamSubsRes.results || [];
        if (teamSubs.some(s => s.player_id === existing.player_id && norm(s.song) === norm(song) && String(s.difficulty || '').toUpperCase() === difficulty)) {
          return jsonResp({ error: `你本轮已存在「${song} (${difficulty})」的记录，不能修改为重复曲目` }, 400);
        }

        const cfg = await env.DB.prepare('SELECT round_pools FROM tournament_config WHERE id = 1').first();
        const poolsObj = safeJsonParse(cfg?.round_pools, {});
        const pool = poolsObj[String(round)] || {};
        const singleRks = calcSingleRks(acc01, constant, existing.player_id, { round, song, difficulty, submissionId: id, roundPools: poolsObj });
        const priorSelfRes = round > 1
          ? await env.DB.prepare(
              "SELECT round, song, difficulty FROM submissions WHERE round < ? AND player_id = ? AND slot_type = 'selfPick' AND handcam_status != 'rejected'"
            ).bind(round, existing.player_id).all()
          : { results: [] };
        const priorSelfSubs = priorSelfRes.results || [];
        const fixedCharts = pool.fixedCharts || [];
        const spMode = ['min', 'max', 'range', 'none'].includes(pool.selfPickMode) ? pool.selfPickMode : 'min';
        const minDiff = (spMode === 'min' || spMode === 'range') && pool.selfPickMinDiff !== null && pool.selfPickMinDiff !== undefined && pool.selfPickMinDiff !== '' ? Number(pool.selfPickMinDiff) : (spMode === 'min' ? 16.1 : null);
        const maxDiff = (spMode === 'max' || spMode === 'range') && pool.selfPickMaxDiff !== null && pool.selfPickMaxDiff !== undefined && pool.selfPickMaxDiff !== '' ? Number(pool.selfPickMaxDiff) : null;
        const isFixed = fixedCharts.some(fc => norm(fc.song) === norm(song) && (!fc.difficulty || fc.difficulty.toUpperCase() === difficulty));
        const slotType = isFixed ? 'fixed' : 'selfPick';
        const warnings = [];
        if (slotType === 'selfPick') {
          if (minDiff !== null && Number.isFinite(minDiff) && constant < minDiff - 1e-6) warnings.push(`自选曲定数 ${constant.toFixed(1)} 低于本轮下限 ≥${minDiff.toFixed(1)}`);
          if (maxDiff !== null && Number.isFinite(maxDiff) && constant > maxDiff + 1e-6) warnings.push(`自选曲定数 ${constant.toFixed(1)} 高于本轮上限 ≤${maxDiff.toFixed(1)}`);
          const priorHits = priorSelfSubs.filter(s => norm(s.song) === norm(song));
          if (priorHits.length) {
            const rs = [...new Set(priorHits.map(h => `R${h.round}`))].sort().join('/');
            warnings.push(`禁止本人重复自选：「${song}」你已在前轮（${rs}）作为自选曲打过，本人不能在本轮再次选作自选曲（其他队友仍可选）`);
          }
        }
        if (teamSubs.some(s => s.player_id !== existing.player_id && norm(s.song) === norm(song))) {
          warnings.push(`组内重复曲目：「${song}」已由队友提交`);
        }

        const changedMaterial = norm(song) !== norm(existing.song) || difficulty !== String(existing.difficulty || '').toUpperCase() || Math.abs(constant - Number(existing.constant || 0)) > 1e-4 || Number(score || 0) !== Number(existing.score || 0) || Math.abs(acc01 - Number(existing.acc || 0)) > 1e-5;
        const nextStatus = (auth.role !== 'admin' && changedMaterial && ['ai_pass', 'verified'].includes(String(existing.handcam_status || '')))
          ? 'ai_review'
          : existing.handcam_status;

        await env.DB.prepare(
          'UPDATE submissions SET song = ?, difficulty = ?, constant = ?, score = ?, acc = ?, single_rks = ?, slot_type = ?, warnings = ?, handcam_status = ? WHERE id = ?'
        ).bind(song, difficulty, constant, score, Number(acc01.toFixed(6)), singleRks, slotType, JSON.stringify(warnings), nextStatus, id).run();
        await env.DB.prepare('UPDATE tournament_config SET updated_at = ? WHERE id = 1').bind(new Date().toISOString()).run();
        return jsonResp({ ok: true });
      }

      // ----------------------------------------------------------------
      // DELETE /submission?id=...
      // ----------------------------------------------------------------
      if (request.method === 'DELETE' && route === '/submission') {
        const auth = await getAuthUser();
        if (!auth) return jsonResp({ error: '请先登录' }, 401);
        const id = url.searchParams.get('id');
        if (!id) return jsonResp({ error: '缺少 id' }, 400);

        const existing = await env.DB.prepare('SELECT id, player_id, round FROM submissions WHERE id = ?').bind(id).first();
        if (!existing) return jsonResp({ error: '记录不存在' }, 404);
        if (auth.role !== 'admin' && existing.player_id !== auth.playerId) return jsonResp({ error: '无权删除他人成绩' }, 403);
        if (auth.role !== 'admin' && getRoundWindowState(Number(existing.round)) !== 'open') {
          return jsonResp({ error: `R${existing.round} 提交窗口已锁定，截止后选手无法自行撤回` }, 403);
        }

        await env.DB.prepare('DELETE FROM submissions WHERE id = ?').bind(id).run();
        return jsonResp({ ok: true });
      }

      // ----------------------------------------------------------------
      // POST /admin/manage
      // ----------------------------------------------------------------
      if (request.method === 'POST' && route === '/admin/manage') {
        const auth = await getAuthUser();
        if (!auth || auth.role !== 'admin') return jsonResp({ error: '仅限赛事管理员操作' }, 403);

        const body = await request.json();
        const action = body.action;

        if (action === 'update_config') {
          await env.DB.prepare(
            'UPDATE tournament_config SET active_round = ?, round_pools = ?, anti_cheat_tokens = ?, is_demo = ?, updated_at = ? WHERE id = 1'
          ).bind(
            Number(body.activeRound || 1),
            JSON.stringify(body.roundPools || {}),
            JSON.stringify(body.antiCheatTokens || {}),
            body.isDemo ? 1 : 0,
            new Date().toISOString()
          ).run();
          return jsonResp({ ok: true });
        }

        if (action === 'update_roster') {
          for (const t of (body.teams || [])) {
            await env.DB.prepare(
              'INSERT INTO teams (id, tag, name, sort_order) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET tag=excluded.tag, name=excluded.name, sort_order=excluded.sort_order'
            ).bind(t.id, t.tag, t.name, Number(t.sortOrder || 0)).run();

            for (const p of (t.players || [])) {
              const ex = await env.DB.prepare('SELECT id FROM players WHERE id = ?').bind(p.id).first();
              if (ex) {
                await env.DB.prepare(
                  'UPDATE players SET account_code = ?, name = ?, phi_name = ?, team_id = ?, initial_rks = ? WHERE id = ?'
                ).bind(p.accountCode, p.name, p.phiName || p.name, t.id, Number(p.initialRks || 15.5), p.id).run();
              } else {
                const hashed = await hashPassword(p.initialPassword || 'phi2026');
                await env.DB.prepare(
                  "INSERT INTO players (id, account_code, name, phi_name, team_id, role, initial_rks, password_hash, must_change_password) VALUES (?, ?, ?, ?, ?, 'player', ?, ?, 1)"
                ).bind(p.id, p.accountCode, p.name, p.phiName || p.name, t.id, Number(p.initialRks || 15.5), hashed).run();
              }
            }
          }
          return jsonResp({ ok: true });
        }

        if (action === 'reset_passwords') {
          const playersRes = await env.DB.prepare(
            "SELECT id, account_code, name, team_id FROM players WHERE role = 'player' ORDER BY account_code ASC"
          ).all();
          const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
          const credentials = [];
          for (const p of (playersRes.results || [])) {
            const rand = crypto.getRandomValues(new Uint8Array(6));
            let pwd = '';
            for (let i = 0; i < 6; i++) pwd += chars[rand[i] % chars.length];
            const hashed = await hashPassword(pwd);
            await env.DB.prepare('UPDATE players SET password_hash = ?, must_change_password = 1 WHERE id = ?')
              .bind(hashed, p.id).run();
            credentials.push({ accountCode: p.account_code, name: p.name, teamId: p.team_id, password: pwd });
          }
          return jsonResp({ ok: true, credentials });
        }

        if (action === 'reset_player_password') {
          const playerId = String(body.playerId || '').trim();
          const newPassword = String(body.newPassword || 'phi2026');
          if (!playerId) return jsonResp({ error: '缺少 playerId' }, 400);
          if (newPassword.length < 4) return jsonResp({ error: '新密码至少 4 位' }, 400);
          const hashed = await hashPassword(newPassword);
          await env.DB.prepare('UPDATE players SET password_hash = ?, must_change_password = ? WHERE id = ?')
            .bind(hashed, body.mustChangePassword ? 1 : 0, playerId).run();
          return jsonResp({ ok: true, playerId });
        }

        if (action === 'set_handcam_status') {
          const ids = Array.isArray(body.submissionIds) && body.submissionIds.length
            ? body.submissionIds.map(x => String(x)).filter(Boolean)
            : (body.submissionId ? [String(body.submissionId)] : []);
          if (!ids.length) return jsonResp({ error: '缺少 submissionId(s)' }, 400);
          const nowIso = new Date().toISOString();
          for (const id of ids) {
            await env.DB.prepare('UPDATE submissions SET handcam_status = ?, graded_at = ? WHERE id = ?')
              .bind(String(body.status), nowIso, id).run();
          }
          return jsonResp({ ok: true, updated: ids.length });
        }

        if (action === 'dedupe_submissions') {
          const allRes = await env.DB.prepare('SELECT id, round, player_id, song, difficulty, single_rks, handcam_status, submitted_at FROM submissions').all();
          const prio = { verified: 5, ai_pass: 4, ai_review: 3, ai_flag: 2, pending: 1, rejected: 0 };
          const normKey = v => String(v || '').toLowerCase().replace(/\s+/g, '');
          const bestMap = new Map();
          const delIds = [];
          for (const r of (allRes.results || [])) {
            const key = `${Number(r.round)}::${r.player_id}::${normKey(r.song)}::${String(r.difficulty || '').toUpperCase()}`;
            const prev = bestMap.get(key);
            if (!prev) { bestMap.set(key, r); continue; }
            const pa = prio[prev.handcam_status || 'pending'] ?? 1;
            const pb = prio[r.handcam_status || 'pending'] ?? 1;
            const ra = Number(prev.single_rks || 0);
            const rb = Number(r.single_rks || 0);
            const ta = Date.parse(prev.submitted_at || '') || 0;
            const tb = Date.parse(r.submitted_at || '') || 0;
            const keepNew = pb !== pa ? pb > pa : (Math.abs(rb - ra) > 1e-6 ? rb > ra : tb >= ta);
            if (keepNew) { delIds.push(prev.id); bestMap.set(key, r); }
            else delIds.push(r.id);
          }
          for (const did of delIds) await env.DB.prepare('DELETE FROM submissions WHERE id = ?').bind(did).run();
          return jsonResp({ ok: true, deleted: delIds.length });
        }

        if (action === 'upload_announcement_image') {
          const m = String(body.imageDataUrl || '').match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
          if (!m || m[2].length > 2_000_000) return jsonResp({ error: '请上传有效的图片文件（小于 1.5MB）' }, 400);
          const mediaId = `ann-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          await env.DB.prepare('INSERT INTO media (id, mime_type, data_b64) VALUES (?, ?, ?)')
            .bind(mediaId, m[1], m[2]).run();
          return jsonResp({ ok: true, url: `${url.origin}/api/media/${mediaId}` });
        }

        return jsonResp({ error: `未知管理动作: ${action}` }, 400);
      }

      // ----------------------------------------------------------------
      // Local AI Handcam Grader Endpoints (secured by X-Grader-Secret)
      // ----------------------------------------------------------------
      if (route.startsWith('/grader/')) {
        const provided = request.headers.get('x-grader-secret') || '';
        if (!graderSecret || provided !== graderSecret) return jsonResp({ error: '无效的 GRADER_SECRET' }, 403);

        if (request.method === 'GET' && route === '/grader/pending') {
          const cfg = await env.DB.prepare('SELECT * FROM tournament_config WHERE id = 1').first();
          const pendingRes = await env.DB.prepare(
            `SELECT s.*, p.account_code, p.name as player_name, p.initial_rks
             FROM submissions s
             LEFT JOIN players p ON p.id = s.player_id
             WHERE s.handcam_status = 'pending'
             ORDER BY s.submitted_at ASC`
          ).all();
          const pending = (pendingRes.results || []).map(r => ({
            ...r,
            players: { account_code: r.account_code, name: r.player_name, initial_rks: r.initial_rks },
          }));
          return jsonResp({
            ok: true,
            config: {
              active_round: cfg?.active_round || 1,
              anti_cheat_tokens: safeJsonParse(cfg?.anti_cheat_tokens, {}),
            },
            pending,
          });
        }

        if (request.method === 'POST' && route === '/grader/report') {
          const body = await request.json();
          const ids = Array.isArray(body.submissionIds) ? body.submissionIds : [body.submissionId];
          let sheetUrl = body.contactSheetUrl || null;

          if (body.contactSheetBase64 && String(body.contactSheetBase64).length < 1_800_000) {
            const mediaId = `sheet-${ids[0]}-${Date.now()}`;
            await env.DB.prepare('INSERT INTO media (id, mime_type, data_b64) VALUES (?, ?, ?)')
              .bind(mediaId, 'image/jpeg', body.contactSheetBase64).run();
            sheetUrl = `${url.origin}/api/media/${mediaId}`;
          }

          const verdictMap = { pass: 'ai_pass', review: 'ai_review', flag: 'ai_flag' };
          const status = verdictMap[String(body.verdict || 'review')] || 'ai_review';
          const nowIso = new Date().toISOString();

          for (const id of ids) {
            await env.DB.prepare(
              'UPDATE submissions SET handcam_status = ?, ai_risk_score = ?, ai_verdict = ?, ai_report = ?, contact_sheet_url = ?, graded_at = ? WHERE id = ?'
            ).bind(
              status,
              Number(body.riskScore ?? 50),
              String(body.verdict || 'review'),
              JSON.stringify(body.report || {}),
              sheetUrl,
              nowIso,
              id
            ).run();
          }

          await env.DB.prepare('UPDATE tournament_config SET updated_at = ? WHERE id = 1').bind(nowIso).run();
          return jsonResp({ ok: true, updated: ids.length, contactSheetUrl: sheetUrl, status });
        }
      }

      return jsonResp({ error: 'Not Found' }, 404);
    } catch (err) {
      return jsonResp({ error: err instanceof Error ? err.message : String(err) }, 500);
    }
  },
};
