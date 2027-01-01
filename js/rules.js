/**
 * Re：幻律杯 (MIRAGE RHYTHM CUP) — Official Rules & Phigros Scoring Engine
 * Strictly conforms to remiracup-2026-intro (ReMirageCup_赛事介绍_AI.md).
 * Pending fields (R5, solo rules, third division, prizes, kickoffDate) remain null/sealed.
 */

export const ROUND_DEFS = [
  {
    no: 1, label: 'R1', cnTitle: '第一轮', multiplier: 11, mode: 'course', modeCn: '课题模式',
    note: '三首连续提交，顺序自定', sealed: false,
    startAt: '2026-12-05T20:00:00+08:00', endAt: '2026-12-12T20:00:00+08:00',
    timeRangeText: '12.05 20:00 ~ 12.12 20:00'
  },
  {
    no: 2, label: 'R2', cnTitle: '第二轮', multiplier: 13, mode: 'course', modeCn: '课题模式',
    note: '三首连续提交，顺序自定', sealed: false,
    startAt: '2026-12-12T20:00:00+08:00', endAt: '2026-12-19T20:00:00+08:00',
    timeRangeText: '12.12 20:00 ~ 12.19 20:00'
  },
  {
    no: 3, label: 'R3', cnTitle: '第三轮', multiplier: 15, mode: 'normal', modeCn: '普通模式',
    note: '三首连续录制（顺序自定 · 结算至下曲启动≤90s · 允许暂停 · 禁止曲中重开）', sealed: false,
    continuousRequired: true, maxInterSongGapSec: 90, allowPause: true, allowMidRestart: false,
    startAt: '2026-12-19T20:00:00+08:00', endAt: '2026-12-27T14:00:00+08:00',
    timeRangeText: '12.19 20:00 ~ 12.27 14:00'
  },
  {
    no: 4, label: 'R4', cnTitle: '第四轮', multiplier: 17, mode: 'normal', modeCn: '普通模式',
    note: '三首连续录制（顺序自定 · 结算至下曲启动≤90s · 允许暂停 · 禁止曲中重开）', sealed: false,
    continuousRequired: true, maxInterSongGapSec: 90, allowPause: true, allowMidRestart: false,
    startAt: '2026-12-26T20:00:00+08:00', endAt: '2027-01-02T14:00:00+08:00',
    timeRangeText: '12.26 20:00 ~ 01.02 14:00'
  },
  {
    no: 5, label: 'R5', cnTitle: '第五轮', multiplier: null, mode: null, modeCn: '待公布',
    note: '内容未公布（SEALED）', sealed: true,
    startAt: null, endAt: null, timeRangeText: '待公布'
  }
];

/**
 * Determine current active round & DDL countdown strictly in UTC+8 schedule.
 * Automatically transitions to the next round the exact second a DDL passes!
 */
export function getScheduleStatus(nowMs = Date.now()) {
  const openRounds = ROUND_DEFS.filter(r => !r.sealed && r.startAt && r.endAt);
  for (const r of openRounds) {
    const start = Date.parse(r.startAt);
    const end = Date.parse(r.endAt);
    if (nowMs >= start && nowMs < end) {
      return {
        phase: 'active',
        activeRound: r.no,
        roundDef: r,
        remainingMs: end - nowMs,
        targetIso: r.endAt,
        label: `距 ${r.label}（${r.cnTitle}）截止`
      };
    }
  }
  const firstStart = Date.parse(openRounds[0].startAt);
  if (nowMs < firstStart) {
    return {
      phase: 'upcoming',
      activeRound: 1,
      roundDef: openRounds[0],
      remainingMs: firstStart - nowMs,
      targetIso: openRounds[0].startAt,
      label: `距 R1 开赛`
    };
  }
  return {
    phase: 'ended',
    activeRound: 4,
    roundDef: openRounds[openRounds.length - 1],
    remainingMs: 0,
    targetIso: openRounds[openRounds.length - 1].endAt,
    label: 'R1–R4 已全部截稿（等待 R5 公布）'
  };
}

export function getRoundWindowState(roundNo, nowMs = Date.now()) {
  const r = getRoundDef(roundNo);
  if (!r || r.sealed || !r.startAt || !r.endAt) return 'sealed';
  const start = Date.parse(r.startAt);
  const end = Date.parse(r.endAt);
  if (nowMs < start) return 'upcoming';
  if (nowMs >= end) return 'ended';
  return 'active';
}

export function formatCountdown(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '00天 00:00:00';
  const totalSec = Math.floor(ms / 1000);
  const days = Math.floor(totalSec / 86400);
  const hrs = String(Math.floor((totalSec % 86400) / 3600)).padStart(2, '0');
  const mins = String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0');
  const secs = String(totalSec % 60).padStart(2, '0');
  return days > 0 ? `${days}天 ${hrs}:${mins}:${secs}` : `${hrs}:${mins}:${secs}`;
}

const HANDCAM_STATUS_PRIORITY = {
  verified: 5,
  ai_pass: 4,
  ai_review: 3,
  ai_flag: 2,
  pending: 1,
  rejected: 0
};

function normSongKey(s) {
  return String(s || '').toLowerCase().replace(/\s+/g, '').trim();
}

function pickBetterSubmission(a, b) {
  const aRej = a.status === 'rejected' || a.handcamStatus === 'rejected';
  const bRej = b.status === 'rejected' || b.handcamStatus === 'rejected';
  if (aRej !== bRej) return aRej ? b : a;
  const pa = HANDCAM_STATUS_PRIORITY[a.handcamStatus || 'pending'] ?? 1;
  const pb = HANDCAM_STATUS_PRIORITY[b.handcamStatus || 'pending'] ?? 1;
  if (pa !== pb) return pb > pa ? b : a;
  const ra = Number(a.singleRks || 0);
  const rb = Number(b.singleRks || 0);
  if (Math.abs(ra - rb) > 1e-6) return rb > ra ? b : a;
  const ta = Date.parse(a.submittedAt || '') || 0;
  const tb = Date.parse(b.submittedAt || '') || 0;
  return tb >= ta ? b : a;
}

/**
 * Deduplicate identical (round, playerId, song, difficulty) rows caused by double-clicks or re-uploads,
 * keeping the canonical best/latest record per chart.
 */
export function dedupePlayerRoundSubmissions(submissions) {
  const map = new Map();
  for (const s of (submissions || [])) {
    const key = `${Number(s.round)}::${s.playerId}::${normSongKey(s.song)}::${String(s.difficulty || '').toUpperCase()}`;
    const prev = map.get(key);
    map.set(key, prev ? pickBetterSubmission(prev, s) : s);
  }
  return [...map.values()];
}

export function countDuplicateSubmissions(submissions) {
  const raw = submissions || [];
  if (raw.length <= 1) return 0;
  return Math.max(0, raw.length - dedupePlayerRoundSubmissions(raw).length);
}

export const PLAYER_SCORE_MODIFIERS = {
  'p-h3': {
    id: 'builtin-h3-nerf',
    scope: 'player_all',
    playerId: 'p-h3',
    accountCode: 'H3',
    factor: 14.48 / 15.29,
    factorExpr: '14.48/15.29',
    expr: '14.48/15.29',
    delta: 0,
    reason: '削分系数',
    label: '削分 ×14.48/15.29',
    builtin: true
  },
  H3: {
    id: 'builtin-h3-nerf',
    scope: 'player_all',
    playerId: 'p-h3',
    accountCode: 'H3',
    factor: 14.48 / 15.29,
    factorExpr: '14.48/15.29',
    expr: '14.48/15.29',
    delta: 0,
    reason: '削分系数',
    label: '削分 ×14.48/15.29',
    builtin: true
  }
};

/**
 * Parse a multiplier input supporting decimals ("0.95", "1.05") or fractions ("14.48/15.29").
 */
export function parseAdjustmentFactor(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return { ok: true, factor: 1, expr: '1' };
  const frac = raw.match(/^\s*([+-]?\d+(?:\.\d+)?)\s*\/\s*([+-]?\d+(?:\.\d+)?)\s*$/);
  if (frac) {
    const num = Number(frac[1]);
    const den = Number(frac[2]);
    if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) {
      return { ok: false, error: '分数格式无效（分母不能为 0）' };
    }
    const val = num / den;
    if (!Number.isFinite(val) || val < 0) {
      return { ok: false, error: '系数必须为非负有效数值' };
    }
    return { ok: true, factor: val, expr: `${frac[1]}/${frac[2]}` };
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) {
    return { ok: false, error: '系数请输入有效非负小数或分数（如 0.95 或 14.48/15.29）' };
  }
  return { ok: true, factor: n, expr: raw };
}

export function formatAdjustmentFormula(adj) {
  if (!adj) return '';
  const f = Number(adj.factor ?? 1);
  const d = Number(adj.delta ?? 0);
  const parts = [];
  if (Number.isFinite(f) && Math.abs(f - 1) > 1e-9) {
    const fStr = adj.factorExpr || adj.expr || Number(f.toFixed(4)).toString();
    parts.push(`×${fStr}`);
  }
  if (Number.isFinite(d) && Math.abs(d) > 1e-9) {
    const sign = d > 0 ? '+' : '';
    parts.push(`${sign}${Number(d.toFixed(4))}`);
  }
  return parts.join(' ');
}

export function getScoreAdjustmentConfig(tournament = null) {
  const raw = tournament?.roundPools?._scoreAdjustments;
  const rules = Array.isArray(raw?.rules) ? raw.rules : [];
  const disabledBuiltins = Array.isArray(raw?.disabledBuiltins) ? raw.disabledBuiltins : [];
  return { rules, disabledBuiltins };
}

export function getAllScoreAdjustmentRules(tournament = null) {
  const { rules, disabledBuiltins } = getScoreAdjustmentConfig(tournament);
  const list = [];
  if (!disabledBuiltins.includes('builtin-h3-nerf')) {
    list.push({ ...PLAYER_SCORE_MODIFIERS['p-h3'] });
  }
  for (const r of rules) {
    if (!r || typeof r !== 'object') continue;
    const f = Number(r.factor ?? 1);
    const d = Number(r.delta ?? 0);
    if (!Number.isFinite(f) || !Number.isFinite(d)) continue;
    if (Math.abs(f - 1) <= 1e-9 && Math.abs(d) <= 1e-9) continue;
    list.push({
      ...r,
      factor: f,
      delta: d,
      factorExpr: r.factorExpr || r.expr || (Math.abs(f - 1) > 1e-9 ? String(Number(f.toFixed(4))) : '1'),
      label: r.label || `${r.reason ? `${r.reason} ` : '调分 '}${formatAdjustmentFormula(r)}`.trim()
    });
  }
  return list;
}

export function applyScoreAdjustments(baseValue, matchedRules, decimals = 4) {
  const base = Number(baseValue || 0);
  if (!Array.isArray(matchedRules) || !matchedRules.length) {
    return {
      base: Number(base.toFixed(decimals)),
      rawValue: base,
      value: Number(base.toFixed(decimals)),
      changed: false,
      applied: [],
      summaryLabel: ''
    };
  }
  let cur = base;
  const applied = [];
  for (const r of matchedRules) {
    const f = Number(r.factor ?? 1);
    const d = Number(r.delta ?? 0);
    if (!Number.isFinite(f) || !Number.isFinite(d)) continue;
    if (Math.abs(f - 1) <= 1e-9 && Math.abs(d) <= 1e-9) continue;
    cur = Math.max(0, cur * f + d);
    applied.push({
      id: r.id,
      scope: r.scope,
      factor: f,
      factorExpr: r.factorExpr || r.expr || '',
      delta: d,
      reason: r.reason || '',
      formula: formatAdjustmentFormula(r),
      label: r.label || `${r.reason ? `${r.reason} ` : '调分 '}${formatAdjustmentFormula(r)}`.trim(),
      builtin: Boolean(r.builtin)
    });
  }
  const finalVal = Number(cur.toFixed(decimals));
  const summaryLabel = applied.map(a => a.formula).filter(Boolean).join(' · ');
  return {
    base: Number(base.toFixed(decimals)),
    rawValue: cur,
    value: finalVal,
    changed: applied.length > 0 && Math.abs(finalVal - Number(base.toFixed(decimals))) > 1e-9,
    applied,
    summaryLabel
  };
}

export function getPlayerScoreModifier(playerId, accountCode = null, tournament = null) {
  const custom = tournament?.roundPools?._scoreModifiers || {};
  const pid = String(playerId || '').trim();
  const code = String(accountCode || '').trim().toUpperCase();
  const allRules = getAllScoreAdjustmentRules(tournament);
  const playerAllRules = allRules.filter(r =>
    r.scope === 'player_all' &&
    ((r.playerId && r.playerId === pid) || (r.accountCode && String(r.accountCode).toUpperCase() === code))
  );
  if (playerAllRules.length) {
    // Combine multiple player_all rules cleanly (most common: 1 rule such as H3 ×14.48/15.29)
    const first = playerAllRules[0];
    const combinedFactor = playerAllRules.reduce((acc, r) => acc * Number(r.factor ?? 1), 1);
    const combinedDelta = playerAllRules.reduce((acc, r) => acc + Number(r.delta ?? 0), 0);
    const formula = playerAllRules.map(formatAdjustmentFormula).filter(Boolean).join(' · ');
    const reasonPrefix = playerAllRules.length === 1 && first.reason ? first.reason : '调分';
    return {
      factor: combinedFactor,
      delta: combinedDelta,
      expr: playerAllRules.length === 1 ? (first.factorExpr || first.expr || Number(combinedFactor.toFixed(4)).toString()) : Number(combinedFactor.toFixed(4)).toString(),
      formula,
      label: playerAllRules.length === 1 && first.builtin ? first.label : `${reasonPrefix} ${formula}`.trim(),
      rules: playerAllRules
    };
  }
  const hit = custom[pid] || custom[code] || null;
  if (!hit || !Number.isFinite(Number(hit.factor)) || Number(hit.factor) <= 0) return null;
  return {
    factor: Number(hit.factor),
    delta: Number(hit.delta || 0),
    expr: hit.expr || `${Number(hit.factor).toFixed(4)}`,
    formula: formatAdjustmentFormula(hit),
    label: hit.label || `削分 ×${hit.expr || Number(hit.factor).toFixed(4)}`,
    rules: [hit]
  };
}

export function getChartScoreAdjustments({ round = null, playerId = null, submissionId = null, song = null, difficulty = null, tournament = null } = {}) {
  const allRules = getAllScoreAdjustmentRules(tournament);
  const rn = round !== null && round !== undefined ? Number(round) : null;
  const pid = String(playerId || '').trim();
  const sid = String(submissionId || '').trim();
  const sk = normSongKey(song);
  const diff = String(difficulty || '').toUpperCase();
  return allRules.filter(r => {
    if (r.scope !== 'chart') return false;
    if (sid && r.submissionId && r.submissionId === sid) return true;
    if (rn !== null && Number(r.round) !== rn) return false;
    if (pid && r.playerId && r.playerId !== pid) return false;
    if (sk && r.song && normSongKey(r.song) !== sk) return false;
    if (diff && r.difficulty && String(r.difficulty).toUpperCase() !== diff) return false;
    return Boolean((r.submissionId && sid === r.submissionId) || (r.playerId === pid && sk && normSongKey(r.song) === sk));
  });
}

export function getRoundScoreAdjustments(scope, { round, playerId = null, teamId = null, tournament = null } = {}) {
  const allRules = getAllScoreAdjustmentRules(tournament);
  const rn = Number(round);
  return allRules.filter(r => {
    if (r.scope !== scope) return false;
    if (Number(r.round) !== rn) return false;
    if (scope === 'player_round') return String(r.playerId || '') === String(playerId || '');
    if (scope === 'team_round') return String(r.teamId || '') === String(teamId || '');
    if (scope === 'global_round') return true;
    return false;
  });
}

/**
 * Return songs used as self-pick in any earlier round (round < beforeRound).
 * When playerId is provided, scopes strictly to that player's own prior self-picks:
 * Official rule: for each individual player, any song they played as a self-pick in previous rounds
 * CANNOT be picked as a self-pick again by that same player (teammates / other players CAN pick it,
 * and it may still appear as a fixed song in later rounds).
 */
export function getPriorSelfPickSongs(tournament, beforeRound, playerId = null) {
  const targetRound = Number(beforeRound);
  const pid = playerId ? String(playerId).trim() : null;
  const map = new Map();
  if (!Number.isFinite(targetRound) || targetRound <= 1) return map;
  const subs = (tournament?.submissions || []).filter(s =>
    s &&
    s.status !== 'rejected' &&
    s.handcamStatus !== 'rejected' &&
    Number(s.round) > 0 &&
    Number(s.round) < targetRound &&
    (!pid || String(s.playerId || '').trim() === pid)
  );
  for (const s of subs) {
    const rn = Number(s.round);
    const pool = tournament?.roundPools?.[String(rn)];
    const fixedCharts = pool?.fixedCharts || [];
    const sk = normSongKey(s.song);
    if (!sk) continue;
    const isFixedInThatRound = fixedCharts.some(fc =>
      normSongKey(fc.song) === sk &&
      (!fc.difficulty || String(fc.difficulty).toUpperCase() === String(s.difficulty || '').toUpperCase())
    );
    const isSelfPick = s.slotType === 'selfPick' || (!s.slotType && !isFixedInThatRound);
    if (!isSelfPick) continue;
    if (!map.has(sk)) map.set(sk, []);
    const arr = map.get(sk);
    if (!arr.some(x => x.round === rn && x.playerId === s.playerId)) {
      arr.push({
        round: rn,
        song: s.song,
        difficulty: s.difficulty,
        teamId: s.teamId,
        playerId: s.playerId
      });
    }
  }
  return map;
}

/**
 * Group individual chart submissions into video-batch entries
 * (e.g., 3 Challenge Mode songs sharing one video -> 1 unified review card).
 */
export function groupSubmissionsByVideo(submissions, { dedupe = true, tournament = null } = {}) {
  const source = dedupe ? dedupePlayerRoundSubmissions(submissions) : (submissions || []);
  const map = new Map();
  for (const s of source) {
    const rDef = getRoundDef(s.round);
    const eff = computeEntryMetrics({
      mode: rDef?.mode || s.mode || 'normal',
      score: s.score,
      acc: s.acc,
      constant: s.constant,
      playerId: s.playerId,
      round: s.round,
      song: s.song,
      difficulty: s.difficulty,
      submissionId: s.id,
      tournament
    });
    const item = {
      ...s,
      acc: eff.acc,
      rawSingleRks: eff.rawSingleRks,
      singleRks: eff.singleRks,
      scoreModifier: eff.scoreModifier,
      chartAdjustments: eff.chartAdjustments
    };
    const key = `${s.round}::${s.playerId}::${s.handcamUrl || s.handcamRaw || s.id}`;
    if (!map.has(key)) {
      map.set(key, {
        key,
        primaryId: s.id,
        ids: [],
        round: Number(s.round),
        teamId: s.teamId,
        playerId: s.playerId,
        mode: s.mode,
        scoreModifier: eff.scoreModifier,
        handcamRaw: s.handcamRaw,
        handcamProvider: s.handcamProvider,
        handcamBvid: s.handcamBvid,
        handcamUrl: s.handcamUrl,
        handcamCode: s.handcamCode,
        handcamStatus: s.handcamStatus || 'pending',
        aiRiskScore: s.aiRiskScore,
        aiVerdict: s.aiVerdict,
        aiReport: s.aiReport,
        contactSheetUrl: s.contactSheetUrl,
        screenshotUrl: s.screenshotUrl,
        courseTotalScore: s.courseTotalScore,
        courseBadge: s.courseBadge,
        submittedAt: s.submittedAt,
        items: [],
        warnings: [],
        rksSum: 0
      });
    }
    const g = map.get(key);
    g.ids.push(s.id);
    g.items.push(item);
    g.rksSum += Number(item.singleRks || 0);
    if (Array.isArray(s.warnings)) {
      for (const w of s.warnings) {
        if (!g.warnings.includes(w)) g.warnings.push(w);
      }
    }
    if (!g.contactSheetUrl && s.contactSheetUrl) g.contactSheetUrl = s.contactSheetUrl;
    if (!g.aiReport && s.aiReport) g.aiReport = s.aiReport;
    if (s.submittedAt && (!g.submittedAt || s.submittedAt > g.submittedAt)) g.submittedAt = s.submittedAt;
  }

  const list = [...map.values()].map(g => {
    g.items.sort((a, b) => Number(a.courseOrder || 9) - Number(b.courseOrder || 9));
    g.rksSum = Number(g.rksSum.toFixed(4));
    const rDef = getRoundDef(g.round);
    g.weightedSum = Number((g.rksSum * (rDef?.multiplier || 0)).toFixed(2));
    return g;
  });

  list.sort((a, b) => new Date(b.submittedAt || 0) - new Date(a.submittedAt || 0));
  return list;
}

export const COURSE_BADGE_TIERS = [
  { min: 3000000, name: '彩', cls: 'badge-rainbow' },
  { min: 2940000, name: '金', cls: 'badge-gold' },
  { min: 2850000, name: '橙', cls: 'badge-orange' },
  { min: 2700000, name: '蓝', cls: 'badge-blue' },
  { min: 2460000, name: '绿', cls: 'badge-green' }
];

export function getRoundDef(roundNo) {
  return ROUND_DEFS.find(r => r.no === Number(roundNo)) || null;
}

/**
 * Normalize accuracy input into 0..1 range.
 * Accepts either 0..1 (e.g. 0.9942) or 0..100 (e.g. 99.42).
 */
export function normalizeAcc(accInput) {
  const n = Number(accInput);
  if (!Number.isFinite(n) || n < 0) return 0;
  if (n > 1.0001) return Math.min(1, n / 100);
  return Math.min(1, n);
}

/**
 * Course mode (课题模式) accuracy = singleScore / 1,000,000 (0..1)
 */
export function courseScoreToAcc(score) {
  const s = Number(score);
  if (!Number.isFinite(s) || s <= 0) return 0;
  return Math.min(1, Math.max(0, s / 1000000));
}

/**
 * Official Phigros single-chart RKS formula:
 * acc >= 70% ? ((acc*100 - 55) / 45)^2 * chartConstant : 0
 */
export function calcSingleRks(acc01, chartConstant) {
  const acc = normalizeAcc(acc01);
  const c = Number(chartConstant);
  if (!Number.isFinite(c) || c <= 0 || acc < 0.7) return 0;
  const ratio = (acc * 100 - 55) / 45;
  return Number((ratio * ratio * c).toFixed(4));
}

/**
 * Compute single-chart RKS according to mode ('course' or 'normal'),
 * automatically applying player-wide modifiers (e.g. H3 × 14.48/15.29) and per-chart admin adjustments.
 */
export function computeEntryMetrics({
  mode, score, acc, constant,
  playerId = null, accountCode = null,
  round = null, song = null, difficulty = null, submissionId = null,
  tournament = null
}) {
  const resolvedAcc = mode === 'course'
    ? (Number.isFinite(Number(score)) && Number(score) > 0 ? courseScoreToAcc(score) : normalizeAcc(acc))
    : normalizeAcc(acc);
  const rawSingleRks = calcSingleRks(resolvedAcc, constant);
  const scoreModifier = (playerId || accountCode) ? getPlayerScoreModifier(playerId, accountCode, tournament) : null;
  const chartRules = getChartScoreAdjustments({ round, playerId, submissionId, song, difficulty, tournament });
  const combinedRules = [
    ...(scoreModifier?.rules || (scoreModifier ? [{
      id: 'legacy-player-mod',
      scope: 'player_all',
      factor: scoreModifier.factor,
      factorExpr: scoreModifier.expr,
      delta: scoreModifier.delta || 0,
      label: scoreModifier.label
    }] : [])),
    ...chartRules
  ];
  const adjRes = applyScoreAdjustments(rawSingleRks, combinedRules, 4);
  return {
    acc: Number(resolvedAcc.toFixed(6)),
    rawSingleRks,
    singleRks: adjRes.value,
    scoreModifier,
    chartAdjustments: adjRes.applied,
    adjustmentSummary: adjRes.summaryLabel
  };
}

/**
 * Determine Challenge Mode badge tier from total 3-song score.
 */
export function getCourseBadgeTier(totalScore) {
  const s = Number(totalScore);
  if (!Number.isFinite(s)) return null;
  for (const tier of COURSE_BADGE_TIERS) {
    if (s >= tier.min) return tier;
  }
  return { min: 0, name: '未过线', cls: 'badge-fail' };
}

/**
 * Determine Normal Mode rank letter from score + judgments.
 */
export function getNormalRank(score, judgments) {
  const s = Number(score);
  if (!Number.isFinite(s)) return '-';
  if (s >= 1000000) return 'φ';
  const bad = Number(judgments?.bad ?? NaN);
  const miss = Number(judgments?.miss ?? NaN);
  if (Number.isFinite(bad) && Number.isFinite(miss) && bad === 0 && miss === 0 && s >= 700000) {
    return 'V(FC)';
  }
  if (s >= 960000) return 'V';
  if (s >= 920000) return 'S';
  if (s >= 880000) return 'A';
  if (s >= 820000) return 'B';
  if (s >= 700000) return 'C';
  return 'F';
}

/**
 * Cross-verify extracted numbers mathematically to catch OCR/Vision misreads.
 * Returns { verified: boolean, checks: string[], warnings: string[] }
 */
export function crossVerifyScore({ mode, score, acc, judgments, courseSiblingScores, courseTotalScore }) {
  const checks = [];
  const warnings = [];
  let verified = false;

  const p = Number(judgments?.perfect);
  const g = Number(judgments?.good);
  const b = Number(judgments?.bad);
  const m = Number(judgments?.miss);
  const hasJudgments = [p, g, b, m].every(x => Number.isFinite(x) && x >= 0) && (p + g + b + m) > 0;
  const totalNotes = hasJudgments ? (p + g + b + m) : 0;

  if (mode === 'course') {
    if (Number.isFinite(Number(score))) {
      if (Number(score) < 0 || Number(score) > 1000000) {
        warnings.push(`课题单曲分数 ${score} 超出 0–1,000,000 范围`);
      } else {
        checks.push(`课题单曲分有效 (${score} → ACC ${(score / 10000).toFixed(2)}%)`);
      }
    } else {
      warnings.push('缺少课题模式单曲分数');
    }

    if (hasJudgments && Number.isFinite(Number(score))) {
      const expectedAcc = (p + 0.65 * g) / totalNotes;
      const scoreAcc = courseScoreToAcc(score);
      const diffPct = Math.abs(expectedAcc - scoreAcc) * 100;
      if (diffPct <= 0.12) {
        checks.push(`判定反算吻合 (Δ=${diffPct.toFixed(3)}%)`);
        verified = true;
      } else {
        warnings.push(`判定反算偏差 ${diffPct.toFixed(2)}%（判定=${(expectedAcc * 100).toFixed(2)}%，分数=${(scoreAcc * 100).toFixed(2)}%）`);
      }
    }

    if (Array.isArray(courseSiblingScores) && courseSiblingScores.length === 3 && Number.isFinite(Number(courseTotalScore))) {
      const sum3 = courseSiblingScores.reduce((a, x) => a + Number(x || 0), 0);
      if (Math.abs(sum3 - Number(courseTotalScore)) <= 2) {
        checks.push(`三曲求和吻合总分 (${sum3} = ${courseTotalScore})`);
        verified = true;
      } else {
        warnings.push(`三曲分数之和 (${sum3}) 与课题总分 (${courseTotalScore}) 不一致`);
      }
    }
  } else {
    const acc01 = normalizeAcc(acc);
    if (acc01 <= 0 || acc01 > 1) {
      warnings.push('普通模式 ACC 无效或缺失');
    }
    if (hasJudgments && acc01 > 0) {
      const expectedAcc = (p + 0.65 * g) / totalNotes;
      const diffPct = Math.abs(expectedAcc - acc01) * 100;
      if (diffPct <= 0.08) {
        checks.push(`判定反算 ACC 吻合 (Δ=${diffPct.toFixed(3)}%)`);
        verified = true;
      } else {
        warnings.push(`ACC 与判定数偏差 ${diffPct.toFixed(2)}%（理论 ${(expectedAcc * 100).toFixed(2)}%，识别 ${(acc01 * 100).toFixed(2)}%）`);
      }

      const mc = Number(judgments?.maxCombo);
      if (Number.isFinite(mc) && mc >= 0 && Number.isFinite(Number(score))) {
        const expectedScore = Math.round(900000 * expectedAcc + 100000 * (mc / totalNotes));
        const scoreDiff = Math.abs(expectedScore - Number(score));
        if (scoreDiff <= 15) {
          checks.push(`分数公式验算通过 (理论 ${expectedScore})`);
          verified = true;
        } else {
          warnings.push(`总分与判定/连击理论值偏差 ${scoreDiff} 分`);
        }
      }
    }
  }

  return { verified, checks, warnings };
}

/**
 * Normalize & evaluate a round pool's self-pick difficulty constraint.
 * Supports 4 modes:
 * - 'min'   : lower bound only (e.g. >= 16.1)
 * - 'max'   : upper bound only (e.g. <= 15.8)
 * - 'range' : both lower and upper bounds (e.g. 15.5 ~ 16.8)
 * - 'none'  : unrestricted (any difficulty)
 */
export function getSelfPickConstraint(pool) {
  const rawMin = pool?.selfPickMinDiff;
  const rawMax = pool?.selfPickMaxDiff;
  const hasMinVal = rawMin !== null && rawMin !== undefined && rawMin !== '' && Number.isFinite(Number(rawMin));
  const hasMaxVal = rawMax !== null && rawMax !== undefined && rawMax !== '' && Number.isFinite(Number(rawMax));
  let mode = pool?.selfPickMode;
  if (!['min', 'max', 'range', 'none'].includes(mode)) {
    if (hasMinVal && hasMaxVal) mode = 'range';
    else if (hasMaxVal && !hasMinVal) mode = 'max';
    else mode = 'min';
  }
  const min = mode === 'min' || mode === 'range' ? (hasMinVal ? Number(rawMin) : 16.1) : null;
  const max = mode === 'max' || mode === 'range' ? (hasMaxVal ? Number(rawMax) : 16.5) : null;

  let shortLabel = '不限难度';
  let badgeLabel = 'FREE';
  let fullLabel = '不限难度';
  let pillLabel = '自选不限';

  if (mode === 'min' && min !== null) {
    const s = min.toFixed(1);
    shortLabel = `≥ ${s}`;
    badgeLabel = `${s}+`;
    fullLabel = `定数 ≥ ${s}`;
    pillLabel = `自选 ≥ ${s}`;
  } else if (mode === 'max' && max !== null) {
    const s = max.toFixed(1);
    shortLabel = `≤ ${s}`;
    badgeLabel = `≤${s}`;
    fullLabel = `定数 ≤ ${s}`;
    pillLabel = `自选 ≤ ${s}`;
  } else if (mode === 'range' && min !== null && max !== null) {
    const lo = Math.min(min, max).toFixed(1);
    const hi = Math.max(min, max).toFixed(1);
    shortLabel = `${lo} ~ ${hi}`;
    badgeLabel = `${lo}-${hi}`;
    fullLabel = `定数 ${lo} ~ ${hi}`;
    pillLabel = `自选 ${lo}~${hi}`;
  }

  return {
    mode,
    min: mode === 'range' && min !== null && max !== null ? Math.min(min, max) : min,
    max: mode === 'range' && min !== null && max !== null ? Math.max(min, max) : max,
    shortLabel,
    badgeLabel,
    fullLabel,
    pillLabel,
    check(constant) {
      const c = Number(constant);
      if (!Number.isFinite(c) || c <= 0) return { ok: true, warning: null };
      const lo = this.min;
      const hi = this.max;
      if (lo !== null && c < lo - 1e-6) {
        return { ok: false, warning: `自选曲定数 ${c.toFixed(1)} 低于本轮下限（要求 ${this.fullLabel}）` };
      }
      if (hi !== null && c > hi + 1e-6) {
        return { ok: false, warning: `自选曲定数 ${c.toFixed(1)} 高于本轮上限（要求 ${this.fullLabel}）` };
      }
      return { ok: true, warning: null };
    }
  };
}

/**
 * Validate a candidate submission against Re：幻律杯 rules for a round & team.
 */
export function validateSubmissionAgainstRules(entry, tournament) {
  const warnings = [];
  const roundDef = getRoundDef(entry.round);
  if (!roundDef) {
    warnings.push(`无效轮次: R${entry.round}`);
    return { valid: false, slotType: 'unknown', warnings };
  }
  if (roundDef.sealed) {
    warnings.push('R5 内容尚未公布（SEALED），当前不可计入');
    return { valid: false, slotType: 'unknown', warnings };
  }
  if (entry.mode && entry.mode !== roundDef.mode) {
    warnings.push(`模式不匹配：R${entry.round} 要求${roundDef.modeCn}，识别为${entry.mode === 'course' ? '课题模式' : '普通模式'}`);
  }

  const pool = tournament.roundPools?.[String(entry.round)];
  const fixedCharts = pool?.fixedCharts || [];
  const normKey = s => String(s || '').toLowerCase().replace(/\s+/g, '').trim();

  let slotType = entry.slotType || 'selfPick';
  const matchedFixed = fixedCharts.find(fc =>
    normKey(fc.song) === normKey(entry.song) &&
    (!fc.difficulty || fc.difficulty.toUpperCase() === String(entry.difficulty || '').toUpperCase())
  );

  if (matchedFixed) {
    slotType = 'fixed';
  } else {
    slotType = 'selfPick';
    const spCheck = getSelfPickConstraint(pool).check(entry.constant);
    if (!spCheck.ok && spCheck.warning) {
      warnings.push(spCheck.warning);
    }
    if (entry.playerId) {
      const priorSelfMap = getPriorSelfPickSongs(tournament, entry.round, entry.playerId);
      const priorHits = priorSelfMap.get(normKey(entry.song));
      if (priorHits && priorHits.length) {
        const roundsStr = [...new Set(priorHits.map(h => `R${h.round}`))].sort().join('/');
        warnings.push(`禁止本人重复自选：「${entry.song}」你已在前轮（${roundsStr}）作为自选曲打过，本人不能在本轮再次选作自选曲（组内其他队友仍可选，后续作为必选曲亦可打）`);
      }
    }
  }

  // Check duplicate song within the same team in the same round by a DIFFERENT player
  const existingTeamSubs = (tournament.submissions || []).filter(s =>
    s.status === 'verified' &&
    Number(s.round) === Number(entry.round) &&
    s.teamId === entry.teamId &&
    s.id !== entry.id
  );

  const dupOtherPlayer = existingTeamSubs.find(s =>
    s.playerId !== entry.playerId &&
    normKey(s.song) === normKey(entry.song)
  );
  if (dupOtherPlayer) {
    warnings.push(`组内重复曲目：「${entry.song}」已由队友提交（规则要求同轮 9 首互不重复）`);
  }

  // Check if player already has 3 distinct songs in this round
  const playerSongs = new Set(
    existingTeamSubs
      .filter(s => s.playerId === entry.playerId)
      .map(s => `${normKey(s.song)}::${String(s.difficulty || '').toUpperCase()}`)
  );
  const currentKey = `${normKey(entry.song)}::${String(entry.difficulty || '').toUpperCase()}`;
  if (!playerSongs.has(currentKey) && playerSongs.size >= 3) {
    warnings.push(`该选手本轮已有 3 首曲目记录（每人每轮最多计入 3 首）`);
  }

  return {
    valid: warnings.length === 0,
    slotType,
    warnings
  };
}

/**
 * Aggregate the full tournament standings:
 * - Per-team round scores (R1..R4), R1–R4 subtotal (R5 kept explicitly pending/null)
 * - Per-player breakdown & individual contribution ranking
 * - Deduplicated best score per (team, round, player, song+diff)
 */
export function computeTournamentStandings(tournament) {
  const teams = tournament.teams || [];
  const allSubs = (tournament.submissions || []).filter(s => s.status === 'verified');
  const normKey = s => String(s || '').toLowerCase().replace(/\s+/g, '').trim();

  const teamResults = teams.map(team => {
    const players = team.players || [];
    const totalInitialRks = players.reduce((acc, p) => acc + Number(p.initialRks || 0), 0);
    const avgInitialRks = players.length ? totalInitialRks / players.length : 0;

    const roundsData = {};
    let subtotalScore = 0;
    let totalChartsCompleted = 0;
    const playerStatsMap = {};
    const playerCodeById = {};
    for (const p of players) {
      playerCodeById[p.id] = p.accountCode || null;
      playerStatsMap[p.id] = {
        player: p,
        teamId: team.id,
        teamName: team.name,
        teamTag: team.tag,
        scoreModifier: getPlayerScoreModifier(p.id, p.accountCode, tournament),
        weightedContribution: 0,
        rawRksSum: 0,
        chartCount: 0,
        byRound: {}
      };
    }

    for (const rDef of ROUND_DEFS) {
      if (rDef.sealed) {
        roundsData[rDef.no] = {
          round: rDef.no,
          sealed: true,
          multiplier: null,
          mode: null,
          rksSum: null,
          roundScore: null,
          charts: [],
          chartCount: 0,
          warnings: []
        };
        continue;
      }

      const rSubs = allSubs.filter(s => s.teamId === team.id && Number(s.round) === rDef.no);
      // Group by player + song + diff, keep highest singleRks
      const bestByChart = new Map();
      for (const s of rSubs) {
        const key = `${s.playerId}::${normKey(s.song)}::${String(s.difficulty || '').toUpperCase()}`;
        const metrics = computeEntryMetrics({
          mode: rDef.mode,
          score: s.score,
          acc: s.acc,
          constant: s.constant,
          playerId: s.playerId,
          accountCode: playerCodeById[s.playerId],
          round: rDef.no,
          song: s.song,
          difficulty: s.difficulty,
          submissionId: s.id,
          tournament
        });
        const enriched = {
          ...s,
          acc: metrics.acc,
          rawSingleRks: metrics.rawSingleRks,
          singleRks: metrics.singleRks,
          scoreModifier: metrics.scoreModifier,
          chartAdjustments: metrics.chartAdjustments,
          adjustmentSummary: metrics.adjustmentSummary
        };
        const prev = bestByChart.get(key);
        if (!prev || enriched.singleRks > prev.singleRks) {
          bestByChart.set(key, enriched);
        }
      }

      // Limit each player to top 3 charts in this round
      const byPlayer = new Map();
      for (const item of bestByChart.values()) {
        if (!byPlayer.has(item.playerId)) byPlayer.set(item.playerId, []);
        byPlayer.get(item.playerId).push(item);
      }

      const selectedCharts = [];
      const roundWarnings = [];
      const seenSongsInTeam = new Map();

      let teamBaseWeightedFromPlayers = 0;

      for (const p of players) {
        const list = (byPlayer.get(p.id) || [])
          .sort((a, b) => b.singleRks - a.singleRks)
          .slice(0, 3);
        const pRksSum = list.reduce((a, x) => a + x.singleRks, 0);
        const pBaseWeighted = pRksSum * rDef.multiplier;
        const pRoundRules = getRoundScoreAdjustments('player_round', { round: rDef.no, playerId: p.id, tournament });
        const pAdj = applyScoreAdjustments(pBaseWeighted, pRoundRules, 2);
        const pWeightedRaw = pAdj.applied.length ? pAdj.rawValue : pBaseWeighted;
        const pWeighted = pAdj.value;
        teamBaseWeightedFromPlayers += pWeightedRaw;

        playerStatsMap[p.id].byRound[rDef.no] = {
          charts: list,
          rksSum: Number(pRksSum.toFixed(4)),
          baseWeighted: Number(pBaseWeighted.toFixed(2)),
          weighted: pWeighted,
          roundAdjustments: pAdj.applied
        };
        playerStatsMap[p.id].rawRksSum += pRksSum;
        playerStatsMap[p.id].weightedContribution += pWeightedRaw;
        playerStatsMap[p.id].chartCount += list.length;

        const playerPriorSelfMap = getPriorSelfPickSongs(tournament, rDef.no, p.id);
        for (const item of list) {
          const sk = normKey(item.song);
          if (seenSongsInTeam.has(sk)) {
            roundWarnings.push(`R${rDef.no} 组内曲目重复: ${item.song}`);
          } else {
            seenSongsInTeam.set(sk, item.playerId);
          }
          if (item.slotType === 'selfPick' && playerPriorSelfMap.has(sk)) {
            const rs = [...new Set(playerPriorSelfMap.get(sk).map(h => `R${h.round}`))].sort().join('/');
            roundWarnings.push(`R${rDef.no} ${p.name} 重复自选「${item.song}」（本人已在前轮 ${rs} 作为自选曲打过）`);
          }
          selectedCharts.push(item);
        }
      }

      // Check self-pick count (max 1 per team per round)
      const selfPicks = selectedCharts.filter(c => c.slotType === 'selfPick');
      if (selfPicks.length > 1) {
        roundWarnings.push(`R${rDef.no} 出现 ${selfPicks.length} 首自选曲（规则为 8 固定 + 1 自选）`);
      }

      const rksSum = selectedCharts.reduce((a, x) => a + x.singleRks, 0);
      const baseRoundScore = teamBaseWeightedFromPlayers;
      const teamRoundRules = [
        ...getRoundScoreAdjustments('team_round', { round: rDef.no, teamId: team.id, tournament }),
        ...getRoundScoreAdjustments('global_round', { round: rDef.no, tournament })
      ];
      const teamAdj = applyScoreAdjustments(baseRoundScore, teamRoundRules, 2);
      const roundScore = teamAdj.value;
      subtotalScore += roundScore;
      totalChartsCompleted += selectedCharts.length;

      roundsData[rDef.no] = {
        round: rDef.no,
        sealed: false,
        multiplier: rDef.multiplier,
        mode: rDef.mode,
        modeCn: rDef.modeCn,
        rksSum: Number(rksSum.toFixed(4)),
        baseRoundScore: Number(baseRoundScore.toFixed(2)),
        roundScore,
        roundAdjustments: teamAdj.applied,
        charts: selectedCharts,
        chartCount: selectedCharts.length,
        warnings: roundWarnings
      };
    }

    const playerBreakdown = Object.values(playerStatsMap).map(ps => ({
      ...ps,
      rawRksSum: Number(ps.rawRksSum.toFixed(4)),
      weightedContribution: Number(ps.weightedContribution.toFixed(2)),
      sharePct: subtotalScore > 0 ? Number(((ps.weightedContribution / subtotalScore) * 100).toFixed(1)) : 0
    })).sort((a, b) => b.weightedContribution - a.weightedContribution);

    return {
      team,
      totalInitialRks: Number(totalInitialRks.toFixed(2)),
      avgInitialRks: Number(avgInitialRks.toFixed(2)),
      rounds: roundsData,
      subtotalScore: Number(subtotalScore.toFixed(2)),
      finalTotalWithR5: null, // R5 is pending/sealed; never fabricate
      totalChartsCompleted,
      totalChartsExpectedR1toR4: 36,
      playerBreakdown
    };
  });

  teamResults.sort((a, b) => {
    if (b.subtotalScore !== a.subtotalScore) return b.subtotalScore - a.subtotalScore;
    return Number(a.team.sortOrder || 99) - Number(b.team.sortOrder || 99);
  });
  teamResults.forEach((tr, idx) => { tr.rank = idx + 1; });

  const individualRanking = teamResults
    .flatMap(tr => tr.playerBreakdown)
    .sort((a, b) => b.weightedContribution - a.weightedContribution)
    .map((p, idx) => ({ ...p, rank: idx + 1 }));

  const dedupedSubs = dedupePlayerRoundSubmissions(allSubs);
  const recentFeed = [...dedupedSubs]
    .sort((a, b) => new Date(b.submittedAt || 0) - new Date(a.submittedAt || 0))
    .slice(0, 30);

  return {
    teamResults,
    individualRanking,
    recentFeed,
    totalVerifiedSubmissions: dedupedSubs.length,
    pendingCount: (tournament.pendingQueue || []).length
  };
}

/**
 * Safely render announcement text to HTML:
 * - Escapes all raw HTML first (strict XSS protection)
 * - Supports **bold text** -> <strong class="ann-bold">...</strong>
 * - Auto-links https://... URLs
 * - Preserves line breaks
 */
export function renderAnnouncementHtml(rawText) {
  const escaped = String(rawText ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  // Auto-link bare http(s) URLs first, then apply **bold** formatting
  const withLinks = escaped.replace(
    /(https?:\/\/[^\s<>"'*]+)/g,
    '<a class="ann-link" href="$1" target="_blank" rel="noopener noreferrer">$1</a>'
  );
  const withBold = withLinks.replace(
    /\*\*([^\n*](?:[^\n]*?[^\n*])?)\*\*/g,
    '<strong class="ann-bold">$1</strong>'
  );
  return withBold.replace(/\r?\n/g, '<br>');
}

const ANNOUNCEMENT_IMAGE_OVERRIDES = {
  'https://oymttdwyyfyteyovnghp.supabase.co/storage/v1/object/public/score-screenshots/announcements/ann-1798288862790-3pqdd.jpg':
    './assets/posters/round4_pool.jpg?v=20261226c'
};

/**
 * Normalize & validate safe image URLs/data-URIs attached to an announcement.
 */
export function normalizeAnnouncementImages(ann) {
  const raw = Array.isArray(ann?.images)
    ? ann.images
    : (ann?.imageUrl ? [ann.imageUrl] : []);
  return raw
    .map(u => {
      const s = String(u || '').trim();
      return ANNOUNCEMENT_IMAGE_OVERRIDES[s] || s;
    })
    .filter(u => /^(https?:\/\/|data:image\/(?:png|jpe?g|webp|gif);base64,|\.?\/)/i.test(u));
}
