/**
 * Official Phigros Chart Constants Database & Fuzzy Matcher
 * Backed by data/charts.json (332 official Phigros v4.2.0 songs, EZ/HD/IN/AT constants).
 */

let chartsCache = [];
let loadedSource = '';

export async function loadChartsDb() {
  if (chartsCache.length > 0) return chartsCache;
  const res = await fetch('./data/charts.json?v=4.2.0');
  if (!res.ok) throw new Error(`无法加载谱面定数库 (${res.status})`);
  const json = await res.json();
  chartsCache = json.charts || [];
  loadedSource = json.source || '';
  return chartsCache;
}

export function getChartsDb() {
  return chartsCache;
}

export function getChartsSource() {
  return loadedSource;
}

function normalizeTitle(str) {
  return String(str || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’'`´]/g, "'")
    .replace(/[‐‑‒–—―]/g, '-')
    .replace(/[^a-z0-9\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]+/g, ' ')
    .trim();
}

function compactTitle(str) {
  return normalizeTitle(str).replace(/\s+/g, '');
}

function levenshtein(a, b) {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  const dp = new Array(n + 1);
  for (let j = 0; j <= n; j++) dp[j] = j;
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const tmp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = tmp;
    }
  }
  return dp[n];
}

function titleSimilarity(query, candidate) {
  const qa = compactTitle(query);
  const cb = compactTitle(candidate);
  if (!qa || !cb) return 0;
  if (qa === cb) return 1.0;
  if (cb.includes(qa) && qa.length >= 4) return 0.88 + 0.1 * (qa.length / cb.length);
  if (qa.includes(cb) && cb.length >= 4) return 0.86 + 0.1 * (cb.length / qa.length);
  const dist = levenshtein(qa, cb);
  const maxLen = Math.max(qa.length, cb.length);
  return Math.max(0, 1 - dist / maxLen);
}

/**
 * Find the best matching official Phigros song & chart constant.
 * Optionally hints difficulty ('EZ'|'HD'|'IN'|'AT') and displayed level integer (e.g. 15, 16).
 */
export function matchPhigrosChart(queryTitle, difficultyHint = '', levelHint = null) {
  if (!chartsCache.length || !queryTitle) return null;
  const diff = String(difficultyHint || '').toUpperCase().replace(/[^A-Z]/g, '');
  let best = null;
  let bestScore = 0;

  for (const item of chartsCache) {
    let score = titleSimilarity(queryTitle, item.song);
    if (score < 0.45) continue;

    // Bonus if the hinted difficulty exists on this song
    if (diff && item.diffs[diff] !== undefined) {
      score += 0.08;
      // Bonus if integer level matches floor(constant)
      if (Number.isFinite(Number(levelHint)) && Math.floor(item.diffs[diff]) === Number(levelHint)) {
        score += 0.06;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }

  if (!best || bestScore < 0.52) return null;

  let chosenDiff = diff && best.diffs[diff] !== undefined ? diff : null;
  if (!chosenDiff && Number.isFinite(Number(levelHint))) {
    // Pick difficulty whose floor(constant) matches levelHint
    for (const d of ['AT', 'IN', 'HD', 'EZ']) {
      if (best.diffs[d] !== undefined && Math.floor(best.diffs[d]) === Number(levelHint)) {
        chosenDiff = d;
        break;
      }
    }
  }
  if (!chosenDiff) {
    chosenDiff = best.diffs.IN !== undefined ? 'IN' : (best.diffs.AT !== undefined ? 'AT' : Object.keys(best.diffs)[0]);
  }

  return {
    songId: best.id,
    song: best.song,
    composer: best.composer,
    difficulty: chosenDiff,
    constant: best.diffs[chosenDiff],
    allDiffs: best.diffs,
    matchConfidence: Number(Math.min(1, bestScore).toFixed(3))
  };
}

/**
 * Search songs for UI autocomplete dropdowns.
 */
export function searchCharts(keyword, minConstant = null, limit = 20) {
  const q = compactTitle(keyword);
  const scored = [];
  for (const item of chartsCache) {
    if (minConstant !== null) {
      const hasMin = Object.values(item.diffs).some(v => v >= minConstant);
      if (!hasMin) continue;
    }
    if (!q) {
      scored.push({ item, score: 1 });
      continue;
    }
    const sc = Math.max(
      titleSimilarity(keyword, item.song),
      titleSimilarity(keyword, item.composer) * 0.75
    );
    if (sc >= 0.35 || compactTitle(item.song).includes(q)) {
      scored.push({ item, score: sc });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map(x => x.item);
}
