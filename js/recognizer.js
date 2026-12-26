/**
 * Dual-Engine Phigros Score Screenshot Recognizer
 *
 * Supports BOTH:
 * - Phigros 普通模式结算界面 (Normal Mode Result Screen)
 *   Left: slanted song illustration + song title + difficulty (EZ/HD/IN/AT Lv.XX)
 *   Right top: 7-digit zero-padded Score (0000000..1000000), Rank (φ/V/S/A/B/C/F), NEW BEST
 *   Right mid: Max Combo, Accuracy (XX.XX%)
 *   Right bottom: Perfect, Good, Bad, Miss, Early, Late
 *   Top right: Player Name, Challenge Badge, RKS
 *
 * - Phigros 课题模式结算界面 (Challenge Mode Result Screen)
 *   3-song summary screen: Total Score (up to 3,000,000), Challenge Badge (color + level sum),
 *   3 individual song entries with song title, difficulty (EZ/HD/IN/AT Lv.XX),
 *   individual score (0..1,000,000, pure accuracy without combo bonus), and Perfect/Good/Bad/Miss/Early/Late.
 *   Also handles single-song challenge frames/crops.
 *
 * Engines:
 * 1. Vision LLM API (OpenAI-compatible: Gemini / Qwen-VL / SiliconFlow / OpenRouter / GPT-4o) — Recommended for 99%+ accuracy
 * 2. Local Browser OCR (Tesseract.js) + Phigros Pattern & Fuzzy Chart Matcher — Works offline with zero API key
 */

import { matchPhigrosChart, getChartsDb } from './charts-db.js?v=20261219c';
import { computeEntryMetrics, crossVerifyScore, getCourseBadgeTier } from './rules.js?v=20261226b';

const VISION_KEY = 'remrc_vision_config_v1';

export function loadVisionConfig() {
  try {
    const saved = JSON.parse(localStorage.getItem(VISION_KEY) || '{}');
    return {
      engine: saved.engine || 'auto', // 'auto' | 'vision' | 'local_ocr'
      baseUrl: saved.baseUrl || 'https://api.siliconflow.cn/v1',
      model: saved.model || 'Qwen/Qwen2.5-VL-72B-Instruct',
      apiKey: saved.apiKey || ''
    };
  } catch (_) {
    return {
      engine: 'auto',
      baseUrl: 'https://api.siliconflow.cn/v1',
      model: 'Qwen/Qwen2.5-VL-72B-Instruct',
      apiKey: ''
    };
  }
}

export function saveVisionConfig(cfg) {
  localStorage.setItem(VISION_KEY, JSON.stringify({
    engine: cfg.engine || 'auto',
    baseUrl: (cfg.baseUrl || '').trim().replace(/\/+$/, ''),
    model: (cfg.model || '').trim(),
    apiKey: (cfg.apiKey || '').trim()
  }));
}

export const PHIGROS_VISION_PROMPT = `你是专业的 Phigros（菲格罗斯）音游结算图精准识别引擎。请仔细观察这张图片（可能是游戏内截图、平板/手机翻拍、手元录像截帧或微信压缩图），准确判断模式并提取所有字段。

【界面识别规范】
1. 普通模式结算界面（mode = "normal"）：
   - 左侧斜切曲绘卡：下方含曲名（Song Title）与难度等级（如 EZ Lv.6 / HD Lv.12 / IN Lv.15 / AT Lv.16）。
   - 右上模块：7位补零分数（0000000~1000000）、评级（φ/V/S/A/B/C/F）。
   - 右中模块：Max Combo 与 Accuracy（如 99.45% 或 100.00%）。
   - 右下模块：Perfect、Good、Bad、Miss、Early、Late 计数。
   - 顶部右上角：玩家昵称、课题牌子与 RKS。

2. 课题模式结算界面（mode = "course"）：
   - 课题模式为三曲连打（严判 ±40ms，无连击分，单曲满分 1,000,000，总分满分 3,000,000）。
   - 总结算图包含：课题段位牌子（颜色：彩/金/橙/蓝/绿 + 三曲等级之和如 48）、总分（<=3000000）、以及 3 首曲目各自的曲名、难度（EZ/HD/IN/AT Lv.XX）、单曲分数（0~1000000）及判定统计（若有显示）。
   - 若图片仅展示课题模式中的 1 首单曲，items 数组返回 1 条即可；若展示 3 首总结算，items 数组按 1、2、3 顺序返回 3 条！

【严格输出纯 JSON（禁止 markdown 代码块以外的废话）】
{
  "isPhigrosResult": true,
  "mode": "course" 或 "normal",
  "playerName": "顶部玩家昵称或null",
  "playerRks": 16.25 或 null,
  "courseTotalScore": 2954120 或 null,
  "courseBadge": "金48" 或 null,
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
  "notes": "若图片模糊、有反光或非Phigros结算图请简述原因"
}`;

export function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('图片读取失败'));
    reader.readAsDataURL(file);
  });
}

/**
 * Resize huge images to max 1600px width before sending to Vision API (faster & cheaper).
 */
export async function downscaleImageDataUrl(dataUrl, maxDim = 1600) {
  return new Promise(resolve => {
    const img = new Image();
    img.onload = () => {
      let { width, height } = img;
      if (width <= maxDim && height <= maxDim) {
        resolve(dataUrl);
        return;
      }
      const scale = maxDim / Math.max(width, height);
      width = Math.round(width * scale);
      height = Math.round(height * scale);
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, width, height);
      resolve(canvas.toDataURL('image/jpeg', 0.9));
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

function extractJsonObject(text) {
  const cleaned = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
  try {
    return JSON.parse(cleaned);
  } catch (_) {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1));
    }
    throw new Error('模型返回的 JSON 无法解析');
  }
}

/**
 * Post-process recognized raw output:
 * - Match each item against official Phigros 332-song chart constants DB
 * - Compute exact acc & singleRks per Re：幻律杯 rules
 * - Run mathematical cross-verification
 */
function postProcessRecognition(raw, engineLabel) {
  const mode = raw.mode === 'course' ? 'course' : 'normal';
  const rawItems = Array.isArray(raw.items) ? raw.items : [];
  const siblingScores = mode === 'course' ? rawItems.map(x => Number(x.score || 0)) : null;

  const items = rawItems.map((it, idx) => {
    const matched = matchPhigrosChart(it.song, it.difficulty, it.level);
    const song = matched ? matched.song : (it.song || '未识别曲名');
    const songId = matched ? matched.songId : null;
    const difficulty = matched ? matched.difficulty : (String(it.difficulty || 'IN').toUpperCase());
    const constant = matched ? matched.constant : (Number(it.level) || 15.0);

    const scoreNum = Number.isFinite(Number(it.score)) ? Math.round(Number(it.score)) : null;
    const rawAcc = it.acc !== null && it.acc !== undefined ? Number(it.acc) : null;
    const metrics = computeEntryMetrics({
      mode,
      score: scoreNum,
      acc: rawAcc,
      constant
    });

    const judgments = {
      perfect: Number.isFinite(Number(it.perfect)) ? Number(it.perfect) : null,
      good: Number.isFinite(Number(it.good)) ? Number(it.good) : null,
      bad: Number.isFinite(Number(it.bad)) ? Number(it.bad) : null,
      miss: Number.isFinite(Number(it.miss)) ? Number(it.miss) : null,
      early: Number.isFinite(Number(it.early)) ? Number(it.early) : null,
      late: Number.isFinite(Number(it.late)) ? Number(it.late) : null,
      maxCombo: Number.isFinite(Number(it.maxCombo)) ? Number(it.maxCombo) : null
    };

    const verify = crossVerifyScore({
      mode,
      score: scoreNum,
      acc: metrics.acc,
      judgments,
      courseSiblingScores: siblingScores,
      courseTotalScore: raw.courseTotalScore
    });

    return {
      order: it.order || idx + 1,
      rawSong: it.song || '',
      songId,
      song,
      difficulty,
      constant,
      matchedFromDb: Boolean(matched),
      matchConfidence: matched ? matched.matchConfidence : 0,
      score: scoreNum,
      acc: metrics.acc,
      singleRks: metrics.singleRks,
      judgments,
      confidence: Number(it.confidence ?? (matched ? 0.85 : 0.6)),
      mathVerified: verify.verified,
      verifyChecks: verify.checks,
      verifyWarnings: verify.warnings
    };
  });

  const courseTotal = mode === 'course'
    ? (Number.isFinite(Number(raw.courseTotalScore))
      ? Number(raw.courseTotalScore)
      : (items.length === 3 ? items.reduce((a, x) => a + Number(x.score || 0), 0) : null))
    : null;

  let courseBadge = raw.courseBadge || null;
  if (!courseBadge && mode === 'course' && courseTotal) {
    const tier = getCourseBadgeTier(courseTotal);
    const lvSum = items.reduce((a, x) => a + Math.floor(Number(x.constant || 0)), 0);
    if (tier) courseBadge = `${tier.name}${lvSum || ''}`;
  }

  return {
    engine: engineLabel,
    isPhigrosResult: raw.isPhigrosResult !== false && items.length > 0,
    mode,
    playerName: raw.playerName || null,
    playerRks: Number.isFinite(Number(raw.playerRks)) ? Number(raw.playerRks) : null,
    courseTotalScore: courseTotal,
    courseBadge,
    items,
    notes: raw.notes || ''
  };
}

/**
 * Engine 1: Multimodal Vision API (OpenAI-compatible /v1/chat/completions)
 */
async function recognizeWithVisionApi(dataUrl, cfg) {
  if (!cfg.apiKey) throw new Error('未配置 Vision API Key');
  const resized = await downscaleImageDataUrl(dataUrl, 1600);
  const endpoint = `${cfg.baseUrl.replace(/\/+$/, '')}/chat/completions`;

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiKey}`
    },
    body: JSON.stringify({
      model: cfg.model,
      temperature: 0.05,
      max_tokens: 8192,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: PHIGROS_VISION_PROMPT },
            { type: 'image_url', image_url: { url: resized } }
          ]
        }
      ]
    })
  });

  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Vision API 请求失败 (${res.status}): ${txt.slice(0, 200)}`);
  }

  const payload = await res.json();
  const content = payload.choices?.[0]?.message?.content || '';
  const parsed = extractJsonObject(content);
  return postProcessRecognition(parsed, `Vision API (${cfg.model})`);
}

/**
 * Lazily load Tesseract.js from jsDelivr CDN for zero-API-key offline browser OCR.
 */
let tesseractPromise = null;
function loadTesseract() {
  if (window.Tesseract) return Promise.resolve(window.Tesseract);
  if (tesseractPromise) return tesseractPromise;
  tesseractPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
    script.onload = () => resolve(window.Tesseract);
    script.onerror = () => reject(new Error('无法加载本地 OCR 引擎 (Tesseract.js)'));
    document.head.appendChild(script);
  });
  return tesseractPromise;
}

/**
 * Engine 2: Local Browser OCR + Phigros Pattern Parser
 */
async function recognizeWithLocalOcr(dataUrl, onProgress) {
  if (onProgress) onProgress('正在加载本地 OCR 引擎…');
  const Tesseract = await loadTesseract();
  if (onProgress) onProgress('正在识别画面文字与数字…');

  const result = await Tesseract.recognize(dataUrl, 'eng', {
    logger: m => {
      if (onProgress && m.status === 'recognizing text') {
        onProgress(`本地 OCR 识别中 ${Math.round((m.progress || 0) * 100)}%`);
      }
    }
  });

  const text = result.data?.text || '';
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);

  // Detect 7-digit scores (0000000..3000000)
  const scoreMatches = [...text.matchAll(/\b([0-3]\d{6})\b/g)].map(m => Number(m[1]));
  const total3m = scoreMatches.find(s => s > 1000000 && s <= 3000000) || null;
  const singleScores = scoreMatches.filter(s => s >= 100000 && s <= 1000000);

  // Detect percentages (e.g. 99.45%, 100.00%)
  const accMatches = [...text.matchAll(/\b(100\.00|\d{2}\.\d{2})\s*%/g)].map(m => Number(m[1]));

  // Detect difficulties (EZ/HD/IN/AT Lv.15)
  const diffMatches = [...text.matchAll(/\b(EZ|HD|IN|AT)\s*(?:Lv\.?\s*)?(\d{1,2})\b/gi)]
    .map(m => ({ diff: m[1].toUpperCase(), level: Number(m[2]) }));

  // Detect judgments
  const findCount = label => {
    const m = text.match(new RegExp(`${label}\\s*[:\\-]?\\s*(\\d{1,4})`, 'i'));
    return m ? Number(m[1]) : null;
  };
  const perfect = findCount('Perfect');
  const good = findCount('Good');
  const bad = findCount('Bad');
  const miss = findCount('Miss');
  const early = findCount('Early');
  const late = findCount('Late');
  const maxCombo = findCount('Max\\s*Combo');

  // Match official Phigros song titles across OCR lines
  const matchedSongs = [];
  const usedIds = new Set();
  for (const line of lines) {
    if (line.length < 3 || /^\d+[\d\s.%:+-]*$/.test(line)) continue;
    const hit = matchPhigrosChart(line, diffMatches[matchedSongs.length]?.diff || '', diffMatches[matchedSongs.length]?.level || null);
    if (hit && hit.matchConfidence >= 0.72 && !usedIds.has(hit.songId)) {
      usedIds.add(hit.songId);
      matchedSongs.push(hit);
    }
  }

  // Fallback scan full text against DB for exact substring matches
  if (matchedSongs.length === 0) {
    const lowerAll = text.toLowerCase();
    for (const c of getChartsDb()) {
      if (c.song.length >= 5 && lowerAll.includes(c.song.toLowerCase())) {
        const hit = matchPhigrosChart(c.song, diffMatches[0]?.diff || '', diffMatches[0]?.level || null);
        if (hit && !usedIds.has(hit.songId)) {
          usedIds.add(hit.songId);
          matchedSongs.push(hit);
        }
      }
    }
  }

  const isCourse = Boolean(total3m) || singleScores.length >= 3 || /challenge|课题/i.test(text);
  const count = isCourse ? Math.max(matchedSongs.length, Math.min(3, singleScores.length), 1) : 1;

  const items = [];
  for (let i = 0; i < count; i++) {
    const ms = matchedSongs[i];
    const dm = diffMatches[i] || diffMatches[0];
    items.push({
      order: i + 1,
      song: ms ? ms.song : '',
      difficulty: dm?.diff || ms?.difficulty || 'IN',
      level: dm?.level || (ms ? Math.floor(ms.constant) : 15),
      score: singleScores[i] ?? null,
      acc: !isCourse ? (accMatches[i] ?? null) : null,
      perfect: i === 0 ? perfect : null,
      good: i === 0 ? good : null,
      bad: i === 0 ? bad : null,
      miss: i === 0 ? miss : null,
      early: i === 0 ? early : null,
      late: i === 0 ? late : null,
      maxCombo: i === 0 ? maxCombo : null,
      confidence: ms ? 0.72 : 0.45
    });
  }

  return postProcessRecognition({
    isPhigrosResult: true,
    mode: isCourse ? 'course' : 'normal',
    courseTotalScore: total3m,
    items,
    notes: '本地浏览器 OCR 识别结果（建议配置免费 Vision API 如 Qwen-VL / Gemini 获得 99%+ 准确率，或在下方直接微调数值）'
  }, 'Local OCR (Tesseract.js)');
}

/**
 * Main entry point: recognize a Phigros screenshot File or DataURL.
 * When Supabase backend is enabled & user is logged in, automatically uses the
 * secure server-side Edge Function Vision API (zero API key exposure in browser!).
 */
export async function recognizePhigrosScreenshot(fileOrDataUrl, onProgress = null, backendRecognizeFn = null) {
  const dataUrl = typeof fileOrDataUrl === 'string' ? fileOrDataUrl : await fileToDataUrl(fileOrDataUrl);

  if (typeof backendRecognizeFn === 'function') {
    if (onProgress) onProgress('正在通过云端安全后端调用 Vision AI 识别成绩图…');
    const resized = await downscaleImageDataUrl(dataUrl, 1600);
    try {
      const resp = await backendRecognizeFn(resized);
      if (resp && resp.result) {
        return postProcessRecognition(resp.result, `Supabase Edge Vision (${resp.model || 'AI'})`);
      }
    } catch (err) {
      if (err?.isAuthError || err?.status === 401) {
        throw err;
      }
      if (onProgress) onProgress('云端 AI 识图繁忙，自动切换浏览器本地 OCR 识别（仍可正常核对并提交）…');
    }
  }

  const cfg = loadVisionConfig();

  if (cfg.engine === 'vision' || (cfg.engine === 'auto' && cfg.apiKey)) {
    if (onProgress) onProgress(`正在调用 Vision 模型 (${cfg.model}) 精准解析…`);
    return await recognizeWithVisionApi(dataUrl, cfg);
  }
  return await recognizeWithLocalOcr(dataUrl, onProgress);
}
