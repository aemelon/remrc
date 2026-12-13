// ============================================================================
// Re：幻律杯 (MIRAGE RHYTHM CUP) — Supabase Edge Function Unified Backend API
// Deploy: supabase functions deploy api --no-verify-jwt
// Required Secrets (supabase secrets set ...):
//   JWT_SECRET      — Random 32+ char string for signing player sessions
//   GRADER_SECRET   — Secret key shared with local grader/handcam_grader.py
//   VISION_API_KEY  — Free Gemini 2.5 Flash / SiliconFlow / BigModel API Key
//   VISION_BASE_URL — e.g. https://generativelanguage.googleapis.com/v1beta/openai
//                     or https://api.siliconflow.cn/v1
//   VISION_MODEL    — e.g. gemini-2.5-flash or Qwen/Qwen2.5-VL-72B-Instruct
// ============================================================================

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-grader-secret, x-story-tokens',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
};

const ROUND_DEFS: Record<number, {
  multiplier: number;
  mode: 'course' | 'normal';
  modeCn: string;
  startAt: string;
  endAt: string;
  timeRangeText: string;
}> = {
  1: { multiplier: 11, mode: 'course', modeCn: '课题模式', startAt: '2026-12-05T20:00:00+08:00', endAt: '2026-12-12T20:00:00+08:00', timeRangeText: '12.5 20:00 ~ 12.12 20:00' },
  2: { multiplier: 13, mode: 'course', modeCn: '课题模式', startAt: '2026-12-12T20:00:00+08:00', endAt: '2026-12-19T20:00:00+08:00', timeRangeText: '12.12 20:00 ~ 12.19 20:00' },
  3: { multiplier: 15, mode: 'normal', modeCn: '普通模式', startAt: '2026-12-19T20:00:00+08:00', endAt: '2026-12-26T20:00:00+08:00', timeRangeText: '12.19 20:00 ~ 12.26 20:00' },
  4: { multiplier: 17, mode: 'normal', modeCn: '普通模式', startAt: '2026-12-26T20:00:00+08:00', endAt: '2027-01-01T20:00:00+08:00', timeRangeText: '12.26 20:00 ~ 1.1 20:00' },
};

function getRoundWindowState(round: number, nowMs = Date.now()): 'upcoming' | 'open' | 'ended' {
  const def = ROUND_DEFS[round];
  if (!def) return 'upcoming';
  const start = Date.parse(def.startAt);
  const end = Date.parse(def.endAt);
  if (nowMs < start) return 'upcoming';
  if (nowMs >= end) return 'ended';
  return 'open';
}

function getCurrentScheduleRound(nowMs = Date.now()): number {
  for (let r = 4; r >= 1; r--) {
    const def = ROUND_DEFS[r];
    if (def && nowMs >= Date.parse(def.startAt)) return r;
  }
  return 1;
}

// ---------------------------------------------------------------------------
// Anti-F12 Server-Side Story Vault (Private Supabase Storage Bucket)
// Puzzle answers & locked chapter contents NEVER leave the server!
// ---------------------------------------------------------------------------
const STORY_VAULT_BUCKET = 'story-vault';
const STORY_CHAPTERS_FILE = 'chapters.json';
const STORY_UNLOCKS_FILE = 'unlocks.json';

interface StoryImage {
  url: string;
  caption?: string;
}

interface StoryChapter {
  id: string;
  round: number; // Chapter index 1..5 (decoupled from tournament rounds)
  sortOrder: number;
  code: string;
  title: string;
  subtitle: string;
  lockMode: 'open' | 'puzzle' | 'round' | 'manual';
  parentIds?: string[]; // DAG edges: e.g. ['anchor-1'], ['ch-r1-01'], or multi-parent merge ['a','b']
  posX?: number | null; // Optional visual editor offset X relative to chapter anchor center
  posY?: number | null; // Optional visual editor offset Y upward from chapter anchor
  puzzlePrompt: string;
  puzzleHint: string;
  acceptedAnswers: string[];
  caseSensitive?: boolean;
  answerVersion?: string;
  glitchOverride: number | null;
  content: string;
  images: StoryImage[];
  updatedAt?: string;
}

const DEFAULT_STORY_CHAPTERS: StoryChapter[] = [
  {
    "lockMode": "open",
    "puzzlePrompt": "",
    "puzzleHint": "",
    "acceptedAnswers": [],
    "caseSensitive": false,
    "glitchOverride": null,
    "images": [],
    "updatedAt": "2026-12-13T05:00:00.000Z",
    "id": "ch-r1-01",
    "round": 1,
    "sortOrder": 1,
    "code": "FILE 01",
    "title": "瓦克大道的重影",
    "subtitle": "线索 01 · 实地目击口述 · 2027.08.12 18:45",
    "content": "> 档案编号：MC-2027-08-CHI-01 · 线索 01\n> 时间：2027年8月12日 18:14 — 23:40（北美中部夏令时）\n> 地点：美国伊利诺伊州 · 芝加哥环线（The Loop）\n\n**【线索 01】实地目击口述 · 瓦克大道（Wacker Drive）河岸步道**\n\n> 记录时间：2027年8月12日 18:45\n\n八月中旬的芝加哥傍晚，密歇根湖吹过来的风难得带着一股晒干柏油的燥意。\n\n埃文·科瓦尔斯基推开威利斯大厦西侧的旋转门时，只觉得脚底板生疼。作为伊利诺伊理工建筑系的大三暑期实习生，他刚在三十八楼改完一轮惨无人道的商业综合体日照分析图。好在他的手机后台挂着刚续费的个人代理，回家的路上，耳机里正用一种近乎懒洋洋的熟人语调替他念着邮件摘要——顺带帮他把下周房东涨租的试探性邮件挡了回去，措辞既客气又滴水不漏。\n\n2027 年的普通人就是这么活着的：兜里揣着的还是那块平平无奇的玻璃屏手机，但每个人背后都站着一个全天候不睡觉、比你更懂人情世故的隐形秘书。\n\n埃文吸了一口早就不冰的燕麦拿铁，顺着瓦克大道往地铁站溜达。夕阳正卡在西边两栋全玻璃幕墙大楼的窄缝里，金红色的光线以一个极低的角度斜切过路面。\n\n就在那一瞬，埃文猛地刹住了脚步。\n\n前方十几米处，一个扎高马尾的姑娘正沿着河岸铁栏杆慢跑。可在低斜的夕阳余晖里，她的身体边缘忽然剥离出了一层极薄、半透明的“重影”。不是手机镜头眩光，也不是熬夜画图留下的视觉残像。那个淡青灰色的轮廓比她的真实动作慢了半拍，就像隔着一块正在缓缓晃动的厚玻璃看人，连她马尾辫甩动的弧度都被拉长、边缘泛出一道细微的冷蓝色毛边——活像老式电脑显卡过热时的画面撕裂。\n\n埃文下意识举起手机想拍，取景框里的画面比肉眼还要诡异：高耸的玻璃幕墙之间，原本澄澈的晚空里浮现出无数肉眼几乎看不见的幽蓝色光斑，像信号接触不良的雪花噪点，安静地穿过高架轻轨的钢梁。\n\n“帮我看一眼刚拍的视频，”埃文压低声音对着手机麦克风说，生怕旁边路人当他是自言自语的疯子，“这是摄像头排线松了，还是屏幕花屏？”\n\n耳机里安静了足足两秒。在 2027 年，两秒的沉默已经足够让后台大模型跑完上百轮交叉验证了。\n\n“埃文，你的镜头模组和 OLED 面板硬件完全正常。”`Gemini 6 Sodium` 的声音依旧平静温和，却透出一丝罕见的迟疑，“画面里的图像错位是真实发生在物理空间里的。我刚刚调取了过去五分钟内芝加哥环线区域公开发布的短视频流，发现有超过两千条在同一时段拍摄的画面出现了完全一致的水平重影，偏移量在 4 到 6 厘米之间。我比对了过去五十年的大气光学气象记录，排除了热岛效应与海市蜃楼可能……目前没有任何已知的物理模型能解释这一现象。”\n\n埃文愣在原地，刚想再问，西边的太阳彻底沉进了楼群的遮蔽线以下。天色暗下来的那一秒，柏油路面上那层诡异的青蓝色重影就像被掐断了电源一样，瞬间消失得干干净净。"
  },
  {
    "lockMode": "open",
    "puzzlePrompt": "",
    "puzzleHint": "",
    "acceptedAnswers": [],
    "caseSensitive": false,
    "glitchOverride": null,
    "images": [],
    "updatedAt": "2026-12-13T05:00:00.000Z",
    "id": "ch-r1-02",
    "round": 1,
    "sortOrder": 2,
    "code": "FILE 02",
    "title": "十四纳秒",
    "subtitle": "线索 02 · Jump-Delta 加密频道 #infra-alert · 18:49",
    "content": "> 档案编号：MC-2027-08-CHI-01 · 线索 02\n> 时间：2027年8月12日 18:14 — 23:40（北美中部夏令时）\n> 地点：美国伊利诺伊州 · 芝加哥环线（The Loop）\n\n**【线索 02】内部加密频道通讯录 · Jump-Delta 量化交易公司（芝加哥核心机房）**\n\n> 频道：#infra-alert ｜ 日期：2027-08-12\n\n> **18:49:03 ｜ @tomasz_w**\n> 谁在动极光镇到环线机房的无线微波专线？延迟刚才跳了 14 纳秒。大晴天的，这不科学，我今晚七点半还约了人在河北区喝啤酒呢。\n\n> **18:49:19 ｜ @nina_b**\n> 别看我，没人碰过配置。我的代码代理刚刚自动介入排查了，`Claude Opus 6.6` 花了三秒钟把底层路由内核全拆了一遍，确认软件层面零丢包。它给的结论离谱到家了——说是空气对无线电波的折射率在过去六分钟里自己乱飘了。\n\n> **18:49:45 ｜ @tomasz_w**\n> 让你家 AI 少看点民科论坛，查查是不是市政施工队在密歇根大道架了新的信号基站。\n\n> **18:50:12 ｜ @nina_b**\n> 它已经把市政公开传感器接口全翻了一遍，方圆五公里没有任何新增发射源。等等……它刚拉取了周边七家投行机房的公开时钟同步日志，全芝加哥金融区的高精度原子钟校准信号都在同一时间出现了微弱的相位抖动。\n\n> **18:51:04 ｜ @graham_h**\n> 都别管时钟了，看一眼监控大屏！3号机柜的高频算力卡正在集体报误码。不是液冷失效，是芯片内部的光互连信号出现了无法解释的相位噪点——就像有一团看不见的静电雾直接渗进了硅片里。\n\n> **18:51:38 ｜ @nina_b**\n> 我的 AI 代理刚刚跑完一轮推演，因为这种未知量子态干扰在传感器上呈现出类似显卡花屏的频谱撕裂，它把这玩意临时标记为 **“Glitch 粒子”**。它说只要这种微粒浓度继续缓慢爬升，现代高密度精密芯片的误码率就会越来越高……它甚至在报告最后给了一条极其复古的建议，让我们把核心冷数据备份刻录到老式磁带库里。\n\n> **18:52:01 ｜ @tomasz_w**\n> 磁带库？这都 2027 年了，它是不是训练数据污染产生幻觉了？\n\n> **18:52:29 ｜ @nina_b**\n> ……我刚看完了它附带的物理推演草稿。虽然我也看不懂那堆量子场方程，但啤酒先别喝了，明天一早我们最好去订购一批 LTO 磁带机。"
  },
  {
    "lockMode": "open",
    "puzzlePrompt": "",
    "puzzleHint": "",
    "acceptedAnswers": [],
    "caseSensitive": false,
    "glitchOverride": null,
    "images": [],
    "updatedAt": "2026-12-13T05:00:00.000Z",
    "id": "ch-r1-03",
    "round": 1,
    "sortOrder": 3,
    "code": "FILE 03",
    "title": "日落掠射窗口",
    "subtitle": "线索 03 · 联合监测站内部简报（未公开）· 21:15",
    "content": "> 档案编号：MC-2027-08-CHI-01 · 线索 03\n> 时间：2027年8月12日 18:14 — 23:40（北美中部夏令时）\n> 地点：美国伊利诺伊州 · 芝加哥环线（The Loop）\n\n**【线索 03】芝加哥大学联合市政环境监测站 · 内部异常简报（未公开）**\n\n> 推演生成节点：`GPT-7.4 sol` · 市政公共安全推演中枢 #CHI-09\n> 时间：2027年8月12日 21:15\n\n**事件摘要：环线区域（The Loop）日落时段群体性视觉错位报告**\n\n今日 18:30 至 19:05 日落窗口期内，西北大学纪念医院及周边急诊中心共接诊 83 名无外伤、但出现急性方向感迷失的患者。患者普遍描述在玻璃幕墙密集的街道行走时，看到“台阶凭空往旁边挪了几厘米”“迎面走来的行人带着一层青蓝色重影”，其中 19 人因踏空路缘石扭伤脚踝。\n\n**跨维度异常关联分析：**\n\n**1. 空间场强异常**：位于瓦巴什大道的高精度电磁与量子传感阵列于 18:10 捕获到一种此前从未记录过的宏观量子态云团。该云团**无质量、无气味、不与常规化学试剂反应**，无法被任何物理滤网捕获，仅在穿过特大城市密集的钢筋电网时产生微弱的相位耦合信号。联合监测组暂将其命名为 **“Glitch 粒子云”**。\n\n**2. 日落“掠射窗口”规律**：数据显示，该现象与白天气温高低无关。只有当太阳快要落山、光线以 **3° 至 9° 的极低角度**斜射进摩天楼玻璃幕墙之间时，才会触发肉眼可见的空间视觉偏移；一旦太阳完全沉入地平线下方，偏移现象便彻底归零。\n\n**3. 当前处置建议**：由于该现象在夜晚完全不可见，且未造成实质性破坏，绝大多数市民将其误认为“盛夏傍晚的视觉疲劳”或“手机拍摄时的算法 Bug”。建议暂不对外发布恐慌性通告，持续秘密监测城市电网区域的粒子蓄积变化。"
  },
  {
    "lockMode": "open",
    "puzzlePrompt": "",
    "puzzleHint": "",
    "acceptedAnswers": [],
    "caseSensitive": false,
    "glitchOverride": null,
    "images": [],
    "updatedAt": "2026-12-13T05:00:00.000Z",
    "id": "ch-r1-04",
    "round": 1,
    "sortOrder": 4,
    "code": "FILE 04",
    "title": "湖街站台的雪花",
    "subtitle": "线索 04 · 值班室语音备忘录 · 23:36",
    "content": "> 档案编号：MC-2027-08-CHI-01 · 线索 04\n> 时间：2027年8月12日 18:14 — 23:40（北美中部夏令时）\n> 地点：美国伊利诺伊州 · 芝加哥环线（The Loop）\n\n**【线索 04】值班室语音备忘录 · 湖街（Lake Street）高架轻轨站台**\n\n> 时间：2027年8月12日 23:36\n\n“……所以我就跟那个穿着金融街马甲的年轻人说，先生，末班粉线十分钟前就开走了，你要回西郊得下楼去坐夜班巴士。”\n\n站台值班室里，老调度员雷蒙德揉了揉发酸的胃，把半凉的廉价咖啡推到一边，对着桌上亮着微光的语音记录终端叹了口气。今年芝加哥交通局把夜班人工督导全裁掉了，只留了一个接入后台 AI 的语音汇报盒，雷蒙德总觉得对着个铁盒子说话怪别扭的。\n\n“他当时站在黄线外面，死活不肯往后退，低着头盯着铁轨看。你猜他跟我说什么？他说：‘老爹，你看铁轨上方，为什么空气里像飘着一层蓝色的屏幕雪花？’我凑过去看了一眼，芝加哥八月天晚上哪来的雪花。可仔细一瞧，高架桥两边的钢梁旁边，真泛着一层极淡、极碎的幽蓝色微光，风吹不散，手伸过去也摸不着，就像把碎掉的星光投影在了空气里。”\n\n值班室的荧光灯管忽然极其轻微地闪烁了两下，发出几乎听不见的“滋”声。\n\n“后来那个年轻人走了，可我总觉得今晚的夜风不对劲。平时这个点，瓦巴什大道上那些跑夜班的网约车顺畅得很，今晚好几个司机在无线电里骂街，说导航地图莫名其妙把整条街往旁边偏了半个车道。”\n\n雷蒙德伸手拉上了值班室的百叶窗，金属叶片合拢时发出一声清脆的轻响。\n\n“行了，汇报完毕。我不知道这算气象问题还是信号故障，总之明早首班车之前，让电力段派人来查查高架桥的供电线路吧——这鬼天气，真让人心里发毛。”"
  },
  {
    "lockMode": "manual",
    "puzzlePrompt": "",
    "puzzleHint": "",
    "acceptedAnswers": [],
    "caseSensitive": false,
    "glitchOverride": null,
    "images": [],
    "updatedAt": "2026-12-13T05:00:00.000Z",
    "id": "ch-r2-01",
    "round": 2,
    "sortOrder": 1,
    "parentIds": ["anchor-2"],
    "code": "FILE ??",
    "title": "[ 未解密 · 大熄灯 ]",
    "subtitle": "Chapter 2 // 档案尚未写入",
    "content": "> [档案尚未写入]"
  },
  {
    "lockMode": "manual",
    "puzzlePrompt": "",
    "puzzleHint": "",
    "acceptedAnswers": [],
    "caseSensitive": false,
    "glitchOverride": null,
    "images": [],
    "updatedAt": "2026-12-13T05:00:00.000Z",
    "id": "ch-r3-01",
    "round": 3,
    "sortOrder": 1,
    "parentIds": ["anchor-3"],
    "code": "FILE ??",
    "title": "[ 未解密 · 新十九世纪 ]",
    "subtitle": "Chapter 3 // 档案尚未写入",
    "content": "> [档案尚未写入]"
  },
  {
    "lockMode": "manual",
    "puzzlePrompt": "",
    "puzzleHint": "",
    "acceptedAnswers": [],
    "caseSensitive": false,
    "glitchOverride": null,
    "images": [],
    "updatedAt": "2026-12-13T05:00:00.000Z",
    "id": "ch-r4-01",
    "round": 4,
    "sortOrder": 1,
    "parentIds": ["anchor-4"],
    "code": "FILE ??",
    "title": "[ 未解密 · 第一次巅峰 ]",
    "subtitle": "Chapter 4 // 档案尚未写入",
    "content": "> [档案尚未写入]"
  },
  {
    "lockMode": "manual",
    "puzzlePrompt": "",
    "puzzleHint": "",
    "acceptedAnswers": [],
    "caseSensitive": false,
    "glitchOverride": null,
    "images": [],
    "updatedAt": "2026-12-13T05:00:00.000Z",
    "id": "ch-r5-01",
    "round": 5,
    "sortOrder": 1,
    "parentIds": ["anchor-5"],
    "code": "FILE ??",
    "title": "[ 未解密 · 平淡的秋冬...？ ]",
    "subtitle": "Chapter 5 // 档案尚未写入",
    "content": "> [档案尚未写入]"
  }
];

function normalizeStoryAnswer(raw: string, caseSensitive = false): string {
  // Normalize fullwidth ASCII chars (！-～) to halfwidth, collapse whitespace
  let s = String(raw || '').replace(/[\uFF01-\uFF5E]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0));
  s = s.replace(/\u3000/g, ' ').trim().replace(/\s+/g, ' ');
  return caseSensitive ? s : s.toLowerCase();
}

function constantTimeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ba = enc.encode(a);
  const bb = enc.encode(b);
  const len = Math.max(ba.length, bb.length);
  let diff = ba.length ^ bb.length;
  for (let i = 0; i < len; i++) {
    diff |= (ba[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

async function computeAnswerVersion(answers: string[], caseSensitive = false): Promise<string> {
  const canonical = answers
    .map(a => normalizeStoryAnswer(a, caseSensitive))
    .filter(Boolean)
    .sort()
    .join('\n');
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical)));
  return Array.from(hash.slice(0, 6)).map(b => b.toString(16).padStart(2, '0')).join('');
}

let storyVaultChecked = false;
async function ensureStoryVault(sb: ReturnType<typeof createClient>) {
  if (storyVaultChecked) return;
  try {
    const { data } = await sb.storage.getBucket(STORY_VAULT_BUCKET);
    if (!data) {
      await sb.storage.createBucket(STORY_VAULT_BUCKET, { public: false });
    }
    storyVaultChecked = true;
  } catch {
    try {
      await sb.storage.createBucket(STORY_VAULT_BUCKET, { public: false });
      storyVaultChecked = true;
    } catch {
      // ignore if already created concurrently
    }
  }
}

function normalizeStoryChapterList(raw: unknown): StoryChapter[] {
  const list = Array.isArray(raw) ? raw : [];
  const out: StoryChapter[] = [];
  for (let i = 0; i < list.length; i++) {
    const c = list[i] as Record<string, unknown>;
    if (!c || typeof c !== 'object') continue;
    const round = Math.max(1, Math.min(5, Math.round(Number(c.round || 1))));
    const rawMode = String(c.lockMode || 'open');
    const lockMode = (['open', 'puzzle', 'manual'].includes(rawMode)
      ? rawMode
      : 'open') as StoryChapter['lockMode'];
    const rawParents = Array.isArray(c.parentIds)
      ? [...new Set(c.parentIds.map(x => String(x || '').trim()).filter(Boolean))]
      : undefined;
    const px = (c.posX === null || c.posX === undefined || c.posX === '') ? null : Number(c.posX);
    const py = (c.posY === null || c.posY === undefined || c.posY === '') ? null : Number(c.posY);
    const rawAns = Array.isArray(c.acceptedAnswers)
      ? c.acceptedAnswers.map(x => String(x || '').trim()).filter(Boolean)
      : (typeof c.acceptedAnswers === 'string'
        ? c.acceptedAnswers.split(/[|\n,，]/).map(x => x.trim()).filter(Boolean)
        : []);
    const images: StoryImage[] = Array.isArray(c.images)
      ? c.images
          .map(img => (typeof img === 'string' ? { url: img.trim(), caption: '' } : { url: String((img as Record<string, unknown>)?.url || '').trim(), caption: String((img as Record<string, unknown>)?.caption || '').trim() }))
          .filter(img => Boolean(img.url))
      : [];
    const goRaw = c.glitchOverride;
    const glitchOverride = (goRaw === null || goRaw === undefined || goRaw === '')
      ? null
      : Math.max(0, Math.min(100, Number(goRaw)));
    out.push({
      id: String(c.id || `ch-r${round}-${Date.now()}-${i}`).trim(),
      round,
      sortOrder: Number.isFinite(Number(c.sortOrder)) ? Number(c.sortOrder) : (i + 1),
      code: String(c.code || `FILE ${String(i + 1).padStart(2, '0')}`).trim(),
      title: String(c.title || '未命名档案').trim(),
      subtitle: String(c.subtitle || '').trim(),
      lockMode,
      parentIds: rawParents,
      posX: Number.isFinite(px as number) ? Math.round(px as number) : null,
      posY: Number.isFinite(py as number) ? Math.round(py as number) : null,
      puzzlePrompt: String(c.puzzlePrompt || '').trim(),
      puzzleHint: String(c.puzzleHint || '').trim(),
      acceptedAnswers: rawAns,
      caseSensitive: Boolean(c.caseSensitive),
      answerVersion: typeof c.answerVersion === 'string' ? c.answerVersion : undefined,
      glitchOverride: Number.isFinite(glitchOverride as number) ? glitchOverride : null,
      content: String(c.content || ''),
      images,
      updatedAt: typeof c.updatedAt === 'string' ? c.updatedAt : new Date().toISOString(),
    });
  }
  out.sort((a, b) => (a.round - b.round) || (a.sortOrder - b.sortOrder) || a.id.localeCompare(b.id));
  // Ensure every node has valid parentIds (fallback to sequential chain within its chapter)
  const validIds = new Set(out.map(x => x.id));
  const lastInChapter: Record<number, string> = {};
  for (const ch of out) {
    if (Array.isArray(ch.parentIds)) {
      ch.parentIds = ch.parentIds.filter(pid => pid !== ch.id && (pid.startsWith('anchor-') || validIds.has(pid)));
    } else {
      ch.parentIds = lastInChapter[ch.round] ? [lastInChapter[ch.round]] : [`anchor-${ch.round}`];
    }
    if (!ch.parentIds.length) {
      ch.parentIds = [`anchor-${ch.round}`];
    }
    lastInChapter[ch.round] = ch.id;
  }
  return out;
}

async function loadStoryChapters(sb: ReturnType<typeof createClient>): Promise<{ chapters: StoryChapter[]; isDefault: boolean }> {
  await ensureStoryVault(sb);
  const { data, error } = await sb.storage.from(STORY_VAULT_BUCKET).download(STORY_CHAPTERS_FILE);
  if (error || !data) {
    const defaults = normalizeStoryChapterList(DEFAULT_STORY_CHAPTERS);
    for (const ch of defaults) {
      if (ch.lockMode === 'puzzle') {
        ch.answerVersion = await computeAnswerVersion(ch.acceptedAnswers, ch.caseSensitive);
      }
    }
    return { chapters: defaults, isDefault: true };
  }
  try {
    const text = await data.text();
    const parsed = JSON.parse(text);
    const list = normalizeStoryChapterList(Array.isArray(parsed) ? parsed : parsed?.chapters);
    for (const ch of list) {
      if (ch.lockMode === 'puzzle' && !ch.answerVersion) {
        ch.answerVersion = await computeAnswerVersion(ch.acceptedAnswers, ch.caseSensitive);
      }
    }
    return { chapters: list, isDefault: false };
  } catch {
    return { chapters: normalizeStoryChapterList(DEFAULT_STORY_CHAPTERS), isDefault: true };
  }
}

async function saveStoryChapters(sb: ReturnType<typeof createClient>, chapters: StoryChapter[]) {
  await ensureStoryVault(sb);
  const normalized = normalizeStoryChapterList(chapters);
  for (const ch of normalized) {
    if (ch.lockMode === 'puzzle') {
      ch.answerVersion = await computeAnswerVersion(ch.acceptedAnswers, ch.caseSensitive);
    } else {
      delete ch.answerVersion;
    }
  }
  const bytes = new TextEncoder().encode(JSON.stringify({ chapters: normalized, updatedAt: new Date().toISOString() }, null, 2));
  const up = await sb.storage.from(STORY_VAULT_BUCKET).upload(STORY_CHAPTERS_FILE, bytes, {
    contentType: 'application/json; charset=utf-8',
    upsert: true,
  });
  if (up.error) throw new Error(`剧情库保存失败: ${up.error.message}`);
  return normalized;
}

async function loadStoryUnlocks(sb: ReturnType<typeof createClient>): Promise<Record<string, string[]>> {
  await ensureStoryVault(sb);
  const { data, error } = await sb.storage.from(STORY_VAULT_BUCKET).download(STORY_UNLOCKS_FILE);
  if (error || !data) return {};
  try {
    const parsed = JSON.parse(await data.text());
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function saveStoryUnlocks(sb: ReturnType<typeof createClient>, unlocks: Record<string, string[]>) {
  await ensureStoryVault(sb);
  const bytes = new TextEncoder().encode(JSON.stringify(unlocks));
  await sb.storage.from(STORY_VAULT_BUCKET).upload(STORY_UNLOCKS_FILE, bytes, {
    contentType: 'application/json; charset=utf-8',
    upsert: true,
  });
}

async function collectViewerUnlockedKeys(
  req: Request,
  sb: ReturnType<typeof createClient>,
  auth: Record<string, unknown> | null,
  jwtSecret: string
): Promise<Set<string>> {
  const unlocked = new Set<string>();
  // 1. Verify HS256 unlock tokens sent via X-Story-Tokens header (works even without login!)
  const rawTokens = (req.headers.get('x-story-tokens') || '').trim();
  if (rawTokens) {
    const parts = rawTokens.split(',').map(s => s.trim()).filter(Boolean).slice(0, 60);
    for (const tok of parts) {
      const payload = await verifyJwt(tok, jwtSecret);
      if (payload && payload.kind === 'story_unlock' && typeof payload.chapterId === 'string') {
        const av = typeof payload.answerVersion === 'string' ? payload.answerVersion : '';
        unlocked.add(`${payload.chapterId}::${av}`);
      } else if (payload && payload.kind === 'story_read' && typeof payload.chapterId === 'string') {
        unlocked.add(`read::${payload.chapterId}`);
      }
    }
  }
  // 2. Merge persisted unlocks for logged-in player account
  if (auth?.playerId) {
    const allUnlocks = await loadStoryUnlocks(sb);
    const mine = allUnlocks[String(auth.playerId)] || [];
    for (const k of mine) unlocked.add(String(k));
  }
  return unlocked;
}

function sanitizeStoryForViewer(
  chapters: StoryChapter[],
  unlockedKeys: Set<string>
) {
  const byId = new Map<string, StoryChapter>();
  for (const ch of chapters) byId.set(ch.id, ch);

  // Memoized DAG evaluation (supports branching from anchor-1..5, splitting, and multi-parent merging)
  // Every non-anchor parent in parentIds must be BOTH unlocked AND read before its child unlocks!
  const evalCache = new Map<string, {
    locked: boolean;
    lockReason: 'manual' | 'prerequisite' | 'puzzle' | null;
    blockedBy: { id: string; code: string; title: string; round: number; needAction: 'read' | 'puzzle' | 'sealed' } | null;
    puzzleSolved: boolean;
    isRead: boolean;
  }>();
  const visiting = new Set<string>();

  const evalNode = (id: string) => {
    if (evalCache.has(id)) return evalCache.get(id)!;
    const ch = byId.get(id);
    if (!ch || visiting.has(id)) {
      return { locked: true, lockReason: 'manual' as const, blockedBy: null, puzzleSolved: false, isRead: false };
    }
    visiting.add(id);

    const parents = (ch.parentIds || [`anchor-${ch.round}`]).filter(pid => !pid.startsWith('anchor-') && byId.has(pid));
    let blocker: { id: string; code: string; title: string; round: number; needAction: 'read' | 'puzzle' | 'sealed' } | null = null;

    for (const pid of parents) {
      const pNode = byId.get(pid)!;
      const pState = evalNode(pid);
      if (pState.locked) {
        blocker = {
          id: pNode.id,
          code: pNode.code,
          title: pNode.title,
          round: pNode.round,
          needAction: pState.lockReason === 'puzzle' ? 'puzzle' : (pState.lockReason === 'manual' ? 'sealed' : 'read'),
        };
        break;
      }
      if (!pState.isRead) {
        blocker = {
          id: pNode.id,
          code: pNode.code,
          title: pNode.title,
          round: pNode.round,
          needAction: 'read',
        };
        break;
      }
    }

    visiting.delete(id);

    let res: {
      locked: boolean;
      lockReason: 'manual' | 'prerequisite' | 'puzzle' | null;
      blockedBy: { id: string; code: string; title: string; round: number; needAction: 'read' | 'puzzle' | 'sealed' } | null;
      puzzleSolved: boolean;
      isRead: boolean;
    };

    if (ch.lockMode === 'manual') {
      res = { locked: true, lockReason: 'manual', blockedBy: null, puzzleSolved: false, isRead: false };
    } else if (blocker) {
      res = { locked: true, lockReason: 'prerequisite', blockedBy: blocker, puzzleSolved: false, isRead: false };
    } else if (ch.lockMode === 'puzzle') {
      const av = ch.answerVersion || '';
      const isSolved = unlockedKeys.has(`${ch.id}::${av}`);
      if (isSolved) {
        res = { locked: false, lockReason: null, blockedBy: null, puzzleSolved: true, isRead: unlockedKeys.has(`read::${ch.id}`) };
      } else {
        res = { locked: true, lockReason: 'puzzle', blockedBy: null, puzzleSolved: false, isRead: false };
      }
    } else {
      res = { locked: false, lockReason: null, blockedBy: null, puzzleSolved: false, isRead: unlockedKeys.has(`read::${ch.id}`) };
    }

    evalCache.set(id, res);
    return res;
  };

  let solvedCount = 0;
  let totalPuzzleGates = 0;
  let nextGate: { id: string; code: string; title: string; round: number } | null = null;

  const items = chapters.map(ch => {
    if (ch.lockMode === 'puzzle') totalPuzzleGates++;
    const st = evalNode(ch.id);
    if (st.puzzleSolved) solvedCount++;
    if (!nextGate && st.locked && st.lockReason === 'puzzle') {
      nextGate = { id: ch.id, code: ch.code, title: ch.title, round: ch.round };
    }

    return {
      id: ch.id,
      round: ch.round,
      sortOrder: ch.sortOrder,
      parentIds: ch.parentIds || [`anchor-${ch.round}`],
      posX: ch.posX ?? null,
      posY: ch.posY ?? null,
      code: ch.code,
      title: ch.title,
      subtitle: ch.subtitle,
      lockMode: ch.lockMode,
      glitchOverride: ch.glitchOverride,
      updatedAt: ch.updatedAt || null,
      locked: st.locked,
      lockReason: st.lockReason,
      blockedBy: st.blockedBy,
      isRead: st.isRead,
      puzzlePrompt: st.lockReason === 'puzzle'
        ? (ch.puzzlePrompt || '请输入解密密钥以解锁该节点并推进后续档案。')
        : (st.puzzleSolved ? (ch.puzzlePrompt || '') : null),
      puzzleHint: st.lockReason === 'puzzle' ? (ch.puzzleHint || '') : null,
      puzzleSolved: st.puzzleSolved,
      content: st.locked ? null : ch.content,
      images: st.locked ? [] : (ch.images || []),
    };
  });

  return {
    totalCount: items.length,
    unlockedCount: items.filter(x => !x.locked).length,
    readCount: items.filter(x => x.isRead).length,
    totalPuzzleGates,
    solvedPuzzleGates: solvedCount,
    nextGate,
    chapters: items,
  };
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
   - 典型布局：纵向排列的 3 条斜切横幅（从上到下为第 1、2、3 曲），每条左侧为曲绘 + 左下曲名 + 右下难度（如 IN Lv.15 / IN Lv.16），右侧上方为 7 位补零单曲分数（如 0992226），下方为 Perfect / Good / Bad / Miss / Early / Late；右下角大字为三曲总分（如 2938006）与评级，右上角为玩家昵称、课题牌子（数字如 48）与 RKS（如 16.16）。
   - 若仅展示 1 首单曲则返回 1 条，展示 3 条横幅则按从上到下顺序返回 3 条，且三曲单曲分之和必须等于右下角总分。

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

const HANDCAM_AUDIT_PROMPT = `你是 Phigros 音游比赛「Re：幻律杯」的手元/屏元录像 AI 核验裁判。
下方是一张按时间顺序抽取的 3×3 九宫格录像审阅图（#1 为开场，#2-#7 为游玩过程，#8-#9 为结尾结算画面）。

【重要赛制说明】
- 本赛事同时接受「实拍手元（handcam）」与「设备内录屏元（screen_recording）」，无需任何防伪口令！
- 纯内录屏元完全合法，绝不要因为画面中没有拍到手指或物理设备边框而扣分、提高风险分或标记异常。

【本单提交信息】
{CTX}

【核验标准】
1. is_valid_gameplay: 画面是否确为有效的 Phigros 真实游玩录像（实拍手元或设备内录屏元均可，只要非静态图/无关视频/明显自动演示即填 true）？
2. recording_type: 拍摄类型，实拍手元填 "handcam"，内录录屏填 "screen_recording"。
3. env_consistent: #1~#9 全程画幅、界面风格、设备/拍摄环境与光照是否自然连贯一致？
4. result_matches_submission: 结尾帧(#8/#9)可见的结算画面（分数/ACC/课题总分/曲名）是否与提交一致？
5. suspected_edit: 是否有明显画面硬切、背景/色温突变或课题中途拼接迹象？
6. risk_score (0-100) 与 verdict: 0-20 为 "pass"，21-60 为 "review"，61-100 为 "flag"。

严格只输出纯 JSON：
{
  "is_valid_gameplay": true,
  "recording_type": "handcam",
  "env_consistent": true,
  "matches_baseline_player": null,
  "result_matches_submission": true,
  "suspected_edit": false,
  "risk_score": 10,
  "verdict": "pass",
  "reason": "一句话中文结论",
  "detailed_findings": "逐帧核验说明"
}`;

async function runHandcamSheetAi(sheetBase64: string, ctxObj: Record<string, unknown>, initialRks: number, round: number, durationSec: number | null) {
  const apiKey = Deno.env.get('VISION_API_KEY') || '';
  const baseUrl = (Deno.env.get('VISION_BASE_URL') || 'https://generativelanguage.googleapis.com/v1beta/openai').replace(/\/+$/, '');
  const primaryModel = Deno.env.get('GRADER_VISION_MODEL') || 'gemini-4-hydrogen';
  if (!apiKey) return null;

  const prompt = HANDCAM_AUDIT_PROMPT.replace('{CTX}', JSON.stringify(ctxObj, null, 2));

  const candidates = [primaryModel, Deno.env.get('VISION_MODEL') || 'gemini-3.8-flash', 'gemini-2.5-flash']
    .filter((v, i, a) => v && a.indexOf(v) === i);

  for (const m of candidates) {
    const reqBody: Record<string, unknown> = {
      model: m,
      temperature: 0.1,
      max_tokens: 8192,
      response_format: { type: 'json_object' },
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: prompt },
          { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${sheetBase64}` } },
        ],
      }],
    };
    if (/gemini/i.test(m)) reqBody.reasoning_effort = 'low';

    let res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(reqBody),
    });
    if (res.status === 400) {
      delete reqBody.response_format;
      delete reqBody.reasoning_effort;
      res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(reqBody),
      });
    }
    if (!res.ok) continue;

    const j = await res.json();
    const raw = (j.choices?.[0]?.message?.content || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
    const a = raw.indexOf('{');
    const b = raw.lastIndexOf('}');
    try {
      const report = JSON.parse(a !== -1 && b > a ? raw.slice(a, b + 1) : raw);
      const charts = (ctxObj.charts_submitted as Array<{ single_rks?: number }>) || [];
      const maxSingle = Math.max(0, ...charts.map(c => Number(c.single_rks || 0)));
      if (initialRks > 0 && maxSingle - initialRks >= 0.85) {
        report.risk_score = Math.max(Number(report.risk_score || 0), 35);
        if (report.verdict === 'pass') report.verdict = 'review';
        report.reason = `${report.reason || ''}（⚡ 暴走提醒：单曲 rks ${maxSingle.toFixed(2)} 显著高于参考 rks ${initialRks.toFixed(2)}，建议人工抽看）`;
      }
      if (round <= 2 && durationSec !== null && durationSec > 0 && durationSec < 180) {
        report.risk_score = Math.max(Number(report.risk_score || 0), 55);
        if (report.verdict === 'pass') report.verdict = 'review';
        report.reason = `${report.reason || ''}（⚠ 课题三曲录像仅 ${Math.round(durationSec)} 秒，时长偏短）`;
      }
      return report;
    } catch {
      continue;
    }
  }
  return null;
}

function jsonResp(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' },
  });
}

// Minimal HS256 JWT implementation using Web Crypto
async function signJwt(payload: Record<string, unknown>, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const b64u = (bytes: Uint8Array) =>
    btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const header = b64u(enc.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const body = b64u(enc.encode(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + 86400 * 14 })));
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(`${header}.${body}`)));
  return `${header}.${body}.${b64u(sig)}`;
}

async function verifyJwt(token: string, secret: string): Promise<Record<string, unknown> | null> {
  try {
    const [h, b, s] = token.split('.');
    if (!h || !b || !s) return null;
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    const pad = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
    const sigBytes = Uint8Array.from(atob(pad), c => c.charCodeAt(0));
    const ok = await crypto.subtle.verify('HMAC', key, sigBytes, enc.encode(`${h}.${b}`));
    if (!ok) return null;
    const bodyPad = b.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b.length + 3) % 4);
    const payload = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(bodyPad), c => c.charCodeAt(0))));
    if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

const PLAYER_SCORE_MODIFIERS: Record<string, number> = {
  'p-h3': 14.48 / 15.29,
  H3: 14.48 / 15.29,
};

function calcSingleRks(
  acc01: number,
  constant: number,
  playerId = '',
  opts?: {
    round?: number;
    song?: string;
    difficulty?: string;
    submissionId?: string;
    roundPools?: Record<string, unknown> | null;
  }
): number {
  const acc = Math.max(0, Math.min(1, Number(acc01) || 0));
  const c = Number(constant) || 0;
  if (c <= 0 || acc < 0.7) return 0;
  const r = (acc * 100 - 55) / 45;
  let cur = Number((r * r * c).toFixed(4));
  const pid = String(playerId || '').trim();
  const adjCfg = (opts?.roundPools as Record<string, unknown> | null)?._scoreAdjustments as
    | { rules?: Array<Record<string, unknown>>; disabledBuiltins?: string[] }
    | undefined;
  const disabledBuiltins = Array.isArray(adjCfg?.disabledBuiltins) ? adjCfg!.disabledBuiltins : [];
  if (!disabledBuiltins.includes('builtin-h3-nerf') && PLAYER_SCORE_MODIFIERS[pid]) {
    cur = Math.max(0, cur * PLAYER_SCORE_MODIFIERS[pid]);
  }
  const rules = Array.isArray(adjCfg?.rules) ? adjCfg!.rules : [];
  const norm = (v: unknown) => String(v || '').toLowerCase().replace(/\s+/g, '').trim();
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

function extractShareCode(text: string): string {
  const raw = String(text || '').trim();
  if (!raw) return '';
  const qm = raw.match(/[?&](?:pwd|code|passcode|password|extract_code)=([a-zA-Z0-9]{4,10})/i);
  if (qm) return qm[1];
  const cm = raw.match(/(?:提取码|访问码|密码|口令|提取|码)\s*[:：=]?\s*([a-zA-Z0-9]{4,10})/);
  if (cm) return cm[1];
  return '';
}

function parseHandcamInput(rawInput: string, codeInput = '') {
  const raw = String(rawInput || '').trim();
  if (!raw) return { provider: null, bvid: null, url: null, code: null };

  if (/^local-9grid:\/\//i.test(raw)) {
    return { provider: 'local_9grid', bvid: null, url: raw, code: null };
  }

  const code = String(codeInput || '').trim() || extractShareCode(raw);

  // Extract bare BV id or Bilibili URL
  const bvMatch = raw.match(/\b(BV[0-9A-Za-z]{10})\b/);
  if (bvMatch) {
    const bvid = bvMatch[1];
    return {
      provider: 'bilibili',
      bvid,
      url: `https://www.bilibili.com/video/${bvid}`,
      code: null,
    };
  }

  const urlMatch = raw.match(/https?:\/\/[^\s"'<>]+/i);
  let url = urlMatch ? urlMatch[0] : '';
  if (!url) {
    const bare = raw.match(/\b((?:www\.|pan\.|share\.|drive\.|b23\.tv\/|1drv\.ms\/)[a-zA-Z0-9._~:/?#[\]@!$&'()*+,;=%-]+)/i);
    if (bare) url = `https://${bare[1]}`;
  }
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

async function resolveB23ShortLink(url: string): Promise<string | null> {
  if (!/b23\.tv/i.test(url)) return null;
  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'manual',
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0' },
    });
    const loc = res.headers.get('location') || '';
    const m = loc.match(/\b(BV[0-9A-Za-z]{10})\b/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  const url = new URL(req.url);
  // Normalize path after /api
  const route = url.pathname.replace(/^.*\/api/, '') || '/';

  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const jwtSecret = Deno.env.get('JWT_SECRET') || serviceKey.slice(0, 32);
  const graderSecret = Deno.env.get('GRADER_SECRET') || '';

  const sb = createClient(supabaseUrl, serviceKey);

  // Helper to authenticate player/admin JWT
  const getAuthUser = async () => {
    const authHeader = req.headers.get('authorization') || '';
    const token = authHeader.replace(/^Bearer\s+/i, '').trim();
    if (!token) return null;
    return await verifyJwt(token, jwtSecret);
  };

  try {
    // ------------------------------------------------------------------
    // GET /health — Keepalive ping endpoint
    // ------------------------------------------------------------------
    if (req.method === 'GET' && route === '/health') {
      const { data } = await sb.from('tournament_config').select('active_round, updated_at').eq('id', 1).single();
      return jsonResp({ ok: true, config: data });
    }

    // ------------------------------------------------------------------
    // GET /story — Public / Player Story Archive (100% F12-proof!)
    // Strictly redacts puzzle answers AND locked / unread-prerequisite bodies
    // ------------------------------------------------------------------
    if (req.method === 'GET' && route === '/story') {
      const auth = await getAuthUser();
      const [{ chapters, isDefault }, unlockedKeys] = await Promise.all([
        loadStoryChapters(sb),
        collectViewerUnlockedKeys(req, sb, auth, jwtSecret),
      ]);
      const sanitized = sanitizeStoryForViewer(chapters, unlockedKeys);
      return jsonResp({ ok: true, isDefault, ...sanitized });
    }

    // ------------------------------------------------------------------
    // POST /story/read — Mark an unlocked node as read to advance its DAG children
    // ------------------------------------------------------------------
    if (req.method === 'POST' && route === '/story/read') {
      const auth = await getAuthUser();
      const body = await req.json().catch(() => ({}));
      const chapterId = String(body.chapterId || '').trim();
      if (!chapterId) return jsonResp({ ok: false, error: '缺少档案节点 ID' }, 400);

      const [{ chapters }, unlockedKeys] = await Promise.all([
        loadStoryChapters(sb),
        collectViewerUnlockedKeys(req, sb, auth, jwtSecret),
      ]);
      const pre = sanitizeStoryForViewer(chapters, unlockedKeys);
      const target = pre.chapters.find(c => c.id === chapterId);
      if (!target) return jsonResp({ ok: false, error: '档案节点不存在' }, 404);
      if (target.locked) {
        return jsonResp({ ok: false, error: '该档案节点尚未解锁，无法标记已读' }, 403);
      }

      const readKey = `read::${target.id}`;
      unlockedKeys.add(readKey);

      if (auth?.playerId) {
        const allUnlocks = await loadStoryUnlocks(sb);
        const pid = String(auth.playerId);
        const set = new Set(allUnlocks[pid] || []);
        set.add(readKey);
        allUnlocks[pid] = [...set];
        await saveStoryUnlocks(sb, allUnlocks);
      }

      const readToken = await signJwt({
        kind: 'story_read',
        chapterId: target.id,
      }, jwtSecret);

      const sanitized = sanitizeStoryForViewer(chapters, unlockedKeys);
      return jsonResp({
        ok: true,
        chapterId: target.id,
        readToken,
        ...sanitized,
      });
    }

    // ------------------------------------------------------------------
    // POST /story/unlock — Server-Side Puzzle Gate Verification
    // Never leaks expected answers; issues HS256 unlock token on match
    // ------------------------------------------------------------------
    if (req.method === 'POST' && route === '/story/unlock') {
      const auth = await getAuthUser();
      const body = await req.json().catch(() => ({}));
      const chapterId = String(body.chapterId || '').trim();
      const rawAnswer = String(body.answer || '');
      if (!chapterId || !rawAnswer.trim()) {
        return jsonResp({ ok: false, error: '请输入解密密钥' }, 400);
      }

      const [{ chapters }, unlockedKeys] = await Promise.all([
        loadStoryChapters(sb),
        collectViewerUnlockedKeys(req, sb, auth, jwtSecret),
      ]);
      const target = chapters.find(c => c.id === chapterId);
      if (!target) {
        return jsonResp({ ok: false, error: '档案节点不存在' }, 404);
      }
      if (target.lockMode !== 'puzzle') {
        return jsonResp({ ok: false, error: '该档案节点不需要密码解密' }, 400);
      }

      // Enforce DAG prerequisites: every parent node must be unlocked & read first
      const pre = sanitizeStoryForViewer(chapters, unlockedKeys);
      const targetView = pre.chapters.find(c => c.id === chapterId);
      if (targetView?.lockReason === 'prerequisite' && targetView.blockedBy) {
        const verb = targetView.blockedBy.needAction === 'puzzle' ? '解开' : '阅读完';
        return jsonResp({
          ok: false,
          error: `请先${verb}前置节点「${targetView.blockedBy.code} · ${targetView.blockedBy.title}」`,
        }, 403);
      }

      const normInput = normalizeStoryAnswer(rawAnswer, Boolean(target.caseSensitive));
      const matched = (target.acceptedAnswers || []).some(expected => {
        const normExp = normalizeStoryAnswer(expected, Boolean(target.caseSensitive));
        return normExp.length > 0 && constantTimeEqual(normInput, normExp);
      });

      if (!matched) {
        // Gentle server-side delay to deter console brute-force loops
        await new Promise(r => setTimeout(r, 380));
        return jsonResp({ ok: false, error: '密钥验证未通过，相位校准失败。请核对线索后重试。' }, 403);
      }

      const av = target.answerVersion || await computeAnswerVersion(target.acceptedAnswers || [], Boolean(target.caseSensitive));
      const unlockKey = `${target.id}::${av}`;
      unlockedKeys.add(unlockKey);

      // Persist unlock for logged-in player account (cross-device sync)
      if (auth?.playerId) {
        const allUnlocks = await loadStoryUnlocks(sb);
        const pid = String(auth.playerId);
        const set = new Set(allUnlocks[pid] || []);
        set.add(unlockKey);
        allUnlocks[pid] = [...set];
        await saveStoryUnlocks(sb, allUnlocks);
      }

      // Issue HS256 signed unlock token (cannot be forged in F12!)
      const unlockToken = await signJwt({
        kind: 'story_unlock',
        chapterId: target.id,
        answerVersion: av,
      }, jwtSecret);

      const sanitized = sanitizeStoryForViewer(chapters, unlockedKeys);
      return jsonResp({
        ok: true,
        chapterId: target.id,
        unlockToken,
        ...sanitized,
      });
    }

    // ------------------------------------------------------------------
    // GET /admin/story & POST /admin/story — Admin-Only Full Story CMS
    // ------------------------------------------------------------------
    if (req.method === 'GET' && route === '/admin/story') {
      const auth = await getAuthUser();
      if (!auth || auth.role !== 'admin') return jsonResp({ error: '仅限赛事管理员查看完整解密档案' }, 403);
      const { chapters, isDefault } = await loadStoryChapters(sb);
      const unlocks = await loadStoryUnlocks(sb);
      const unlockStats: Record<string, number> = {};
      for (const keys of Object.values(unlocks)) {
        for (const k of keys) {
          const s = String(k);
          if (s.startsWith('read::')) continue;
          const cid = s.split('::')[0];
          unlockStats[cid] = (unlockStats[cid] || 0) + 1;
        }
      }
      return jsonResp({ ok: true, isDefault, chapters, unlockStats });
    }

    if (req.method === 'POST' && route === '/admin/story') {
      const auth = await getAuthUser();
      if (!auth || auth.role !== 'admin') return jsonResp({ error: '仅限赛事管理员编辑剧情档案' }, 403);
      const body = await req.json();
      if (body.action === 'reset_unlocks') {
        await saveStoryUnlocks(sb, {});
        return jsonResp({ ok: true, cleared: true });
      }
      if (!Array.isArray(body.chapters)) {
        return jsonResp({ error: '缺少 chapters 数组' }, 400);
      }
      const saved = await saveStoryChapters(sb, body.chapters);
      return jsonResp({ ok: true, chapters: saved });
    }

    // ------------------------------------------------------------------
    // POST /login — Account Code + Password login
    // ------------------------------------------------------------------
    if (req.method === 'POST' && route === '/login') {
      const { accountCode, password } = await req.json();
      if (!accountCode || !password) return jsonResp({ error: '请输入账号与密码' }, 400);

      const rawInput = String(accountCode).trim();
      let resolvedCode = rawInput;
      const { data: exactCode } = await sb
        .from('players_public')
        .select('account_code')
        .ilike('account_code', rawInput)
        .limit(1);
      if (!exactCode || exactCode.length === 0) {
        const { data: byName } = await sb
          .from('players_public')
          .select('account_code')
          .ilike('name', rawInput)
          .limit(2);
        if (byName && byName.length === 1 && byName[0].account_code) {
          resolvedCode = byName[0].account_code;
        } else {
          const { data: byPhi } = await sb
            .from('players_public')
            .select('account_code')
            .ilike('phi_name', rawInput)
            .limit(2);
          if (byPhi && byPhi.length === 1 && byPhi[0].account_code) {
            resolvedCode = byPhi[0].account_code;
          }
        }
      }

      const { data, error } = await sb.rpc('verify_player_login', {
        p_account_code: resolvedCode,
        p_password: String(password).trim(),
      });
      if (error || !data || data.length === 0) {
        return jsonResp({ error: '账号或密码错误' }, 401);
      }

      const user = data[0];
      const token = await signJwt({
        playerId: user.id,
        accountCode: user.account_code,
        name: user.name,
        teamId: user.team_id,
        role: user.role,
      }, jwtSecret);

      return jsonResp({ token, user });
    }

    // ------------------------------------------------------------------
    // POST /change-password — Self password update
    // ------------------------------------------------------------------
    if (req.method === 'POST' && route === '/change-password') {
      const auth = await getAuthUser();
      if (!auth) return jsonResp({ error: '请先登录' }, 401);
      const { newPassword } = await req.json();
      if (!newPassword || String(newPassword).length < 4) {
        return jsonResp({ error: '新密码至少 4 位' }, 400);
      }
      const { error } = await sb.rpc('set_player_password', {
        p_player_id: String(auth.playerId),
        p_new_password: String(newPassword),
        p_must_change: false,
      });
      if (error) return jsonResp({ error: error.message }, 500);
      return jsonResp({ ok: true });
    }

    // ------------------------------------------------------------------
    // POST /recognize — Server-side Vision API recognition (rate-limited!)
    // ------------------------------------------------------------------
    if (req.method === 'POST' && route === '/recognize') {
      const auth = await getAuthUser();
      if (!auth) return jsonResp({ error: '请先登录后再上传识别成绩图' }, 401);

      // Enforce 12 calls/hour per player (admin exempt)
      if (auth.role !== 'admin') {
        const oneHourAgo = new Date(Date.now() - 3600 * 1000).toISOString();
        const { count } = await sb
          .from('rate_limits')
          .select('*', { count: 'exact', head: true })
          .eq('player_id', String(auth.playerId))
          .eq('action', 'recognize')
          .gte('created_at', oneHourAgo);
        if ((count || 0) >= 12) {
          return jsonResp({ error: '本小时识别次数已达上限（12次/小时），请稍后再试' }, 429);
        }
        await sb.from('rate_limits').insert({ player_id: String(auth.playerId), action: 'recognize' });
      }

      const { imageDataUrl } = await req.json();
      if (!imageDataUrl || !String(imageDataUrl).startsWith('data:image/')) {
        return jsonResp({ error: '请上传有效的图片文件' }, 400);
      }

      const apiKey = Deno.env.get('VISION_API_KEY') || '';
      const baseUrl = (Deno.env.get('VISION_BASE_URL') || 'https://generativelanguage.googleapis.com/v1beta/openai').replace(/\/+$/, '');
      const model = Deno.env.get('VISION_MODEL') || 'gemini-2.5-flash';
      if (!apiKey) {
        return jsonResp({ error: '后端尚未配置 VISION_API_KEY，请联系主办方在 Supabase Secrets 中配置' }, 500);
      }

      const buildReqBody = (useStructured: boolean) => {
        const body: Record<string, unknown> = {
          model,
          temperature: 0.05,
          max_tokens: 8192,
          messages: [{
            role: 'user',
            content: [
              { type: 'text', text: PHIGROS_VISION_PROMPT },
              { type: 'image_url', image_url: { url: imageDataUrl } },
            ],
          }],
        };
        if (useStructured) {
          body.response_format = { type: 'json_object' };
          if (/gemini/i.test(model)) body.reasoning_effort = 'low';
        }
        return body;
      };

      let aiRes = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(buildReqBody(true)),
      });

      // Fallback without response_format / reasoning_effort if a custom OpenAI proxy rejects those fields
      if (aiRes.status === 400) {
        aiRes = await fetch(`${baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(buildReqBody(false)),
        });
      }

      if (!aiRes.ok) {
        const errBody = await aiRes.text().catch(() => '');
        return jsonResp({ error: `Vision API 调用失败 (${aiRes.status}): ${errBody.slice(0, 180)}` }, 502);
      }
      const aiJson = await aiRes.json();
      const choice = aiJson.choices?.[0];
      const rawText = choice?.message?.content || '';
      const cleaned = rawText.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
      const s = cleaned.indexOf('{');
      const e = cleaned.lastIndexOf('}');
      let parsed;
      try {
        parsed = JSON.parse(s !== -1 && e > s ? cleaned.slice(s, e + 1) : cleaned);
      } catch (parseErr) {
        return jsonResp({
          error: `模型输出 JSON 解析失败 (finish=${choice?.finish_reason || 'unknown'}): ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`
        }, 502);
      }
      return jsonResp({ ok: true, model, result: parsed });
    }

    // ------------------------------------------------------------------
    // POST /submit — Player submits recognized score + screenshot + handcam link
    // ------------------------------------------------------------------
    if (req.method === 'POST' && route === '/submit') {
      const auth = await getAuthUser();
      if (!auth) return jsonResp({ error: '请先登录' }, 401);

      const body = await req.json();
      const round = Number(body.round);
      const rDef = ROUND_DEFS[round];
      if (!rDef) return jsonResp({ error: '无效轮次（仅支持 R1–R4，R5 未公布）' }, 400);

      // Enforce UTC+8 round DDL window for players (admin exempt)
      if (auth.role !== 'admin') {
        const winState = getRoundWindowState(round);
        if (winState === 'ended') {
          return jsonResp({ error: `R${round} 提交窗口已于 ${rDef.timeRangeText}（UTC+8）截止，无法继续提交` }, 403);
        }
        if (winState === 'upcoming') {
          return jsonResp({ error: `R${round} 尚未开放提交（开放时间：${rDef.timeRangeText} UTC+8）` }, 403);
        }
      }

      // Strictly enforce identity: player can ONLY submit for themselves!
      const targetPlayerId = auth.role === 'admin' && body.playerId ? String(body.playerId) : String(auth.playerId);
      const { data: playerRow } = await sb.from('players').select('id, account_code, team_id, name, initial_rks').eq('id', targetPlayerId).single();
      if (!playerRow || !playerRow.team_id) return jsonResp({ error: '未找到有效的参赛小组归属' }, 400);

      const sheetB64Pre = String(body.contactSheetBase64 || '').trim();
      const handcam = parseHandcamInput(body.handcamRaw, body.handcamCode);
      if (!handcam.url && sheetB64Pre) {
        handcam.provider = 'local_9grid';
        handcam.url = `local-9grid://r${round}-${playerRow.id}-${Date.now()}`;
      }
      if (!handcam.url) {
        return jsonResp({ error: '请先选择本地手元/屏元视频（3 秒抽九宫格），或填写有效的 B 站/网盘链接' }, 400);
      }
      if (handcam.provider === 'bilibili' && !handcam.bvid && /b23\.tv/i.test(handcam.url)) {
        const resolvedBv = await resolveB23ShortLink(handcam.url);
        if (resolvedBv) {
          handcam.bvid = resolvedBv;
          handcam.url = `https://www.bilibili.com/video/${resolvedBv}`;
        }
      }

      // Upload screenshot to Supabase Storage if provided
      let screenshotUrl: string | null = null;
      if (body.imageDataUrl && String(body.imageDataUrl).startsWith('data:image/')) {
        const match = String(body.imageDataUrl).match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
        if (match) {
          const mime = match[1];
          const ext = mime.includes('png') ? 'png' : 'jpg';
          const bytes = Uint8Array.from(atob(match[2]), c => c.charCodeAt(0));
          const filePath = `r${round}/${playerRow.id}-${Date.now()}.${ext}`;
          const up = await sb.storage.from('score-screenshots').upload(filePath, bytes, { contentType: mime, upsert: true });
          if (!up.error) {
            screenshotUrl = sb.storage.from('score-screenshots').getPublicUrl(filePath).data.publicUrl;
          }
        }
      }

      // Fetch tournament config for rule validation
      const { data: cfg } = await sb.from('tournament_config').select('round_pools').eq('id', 1).single();
      const pool = cfg?.round_pools?.[String(round)] || {};
      const fixedCharts = pool.fixedCharts || [];
      const spMode = ['min', 'max', 'range', 'none'].includes(pool.selfPickMode) ? pool.selfPickMode : 'min';
      const minDiff = (spMode === 'min' || spMode === 'range') && pool.selfPickMinDiff !== null && pool.selfPickMinDiff !== undefined && pool.selfPickMinDiff !== '' ? Number(pool.selfPickMinDiff) : (spMode === 'min' ? 16.1 : null);
      const maxDiff = (spMode === 'max' || spMode === 'range') && pool.selfPickMaxDiff !== null && pool.selfPickMaxDiff !== undefined && pool.selfPickMaxDiff !== '' ? Number(pool.selfPickMaxDiff) : null;

      const [{ data: teamSubs }, { data: priorSelfSubs }] = await Promise.all([
        sb.from('submissions')
          .select('id, player_id, song, difficulty')
          .eq('round', round)
          .eq('team_id', playerRow.team_id)
          .neq('handcam_status', 'rejected'),
        round > 1
          ? sb.from('submissions')
              .select('round, song, difficulty')
              .lt('round', round)
              .eq('player_id', playerRow.id)
              .eq('slot_type', 'selfPick')
              .neq('handcam_status', 'rejected')
          : Promise.resolve({ data: [] as Array<{ round: number; song: string; difficulty: string }> }),
      ]);

      const norm = (v: string) => String(v || '').toLowerCase().replace(/\s+/g, '');
      const rawItems = Array.isArray(body.items) ? body.items : [];
      if (!rawItems.length) return jsonResp({ error: '至少需要提交 1 首有效曲目' }, 400);
      if (rawItems.length > 3) return jsonResp({ error: '每次上传最多只能上传 3 首曲目，请删除多余条目后重试' }, 400);

      // Deduplicate identical (song, difficulty) within incoming batch (keep higher score/acc)
      const dedupIncoming = new Map<string, Record<string, unknown>>();
      for (const it of rawItems) {
        const sName = String(it?.song || '').trim();
        const sDiff = String(it?.difficulty || 'IN').toUpperCase();
        const sConst = Number(it?.constant || 0);
        if (!sName || sConst <= 0) continue;
        const k = `${norm(sName)}::${sDiff}`;
        const prev = dedupIncoming.get(k);
        if (!prev || Number(it?.score || 0) >= Number(prev?.score || 0)) {
          dedupIncoming.set(k, it);
        }
      }
      const items = [...dedupIncoming.values()].slice(0, 3);
      if (!items.length) return jsonResp({ error: '没有可入库的有效曲目' }, 400);

      // Enforce max 3 songs per player per round & prevent duplicate double-click batches!
      const existingPlayerSubs = (teamSubs || []).filter(s => s.player_id === playerRow.id);
      const incomingKeySet = new Set(items.map(it => `${norm(String(it.song || ''))}::${String(it.difficulty || 'IN').toUpperCase()}`));
      const replaceIdSet = new Set<string>();
      for (const ex of existingPlayerSubs) {
        const exKey = `${norm(ex.song)}::${String(ex.difficulty || 'IN').toUpperCase()}`;
        if (incomingKeySet.has(exKey)) replaceIdSet.add(ex.id);
      }
      // In Course Mode (3 songs in 1 continuous run), submitting a full 3-song run cleanly replaces the player's old run in this round
      if (rDef.mode === 'course' && items.length === 3 && existingPlayerSubs.length > 0) {
        for (const ex of existingPlayerSubs) replaceIdSet.add(ex.id);
      }
      const remainingOldCount = existingPlayerSubs.filter(ex => !replaceIdSet.has(ex.id)).length;
      if (remainingOldCount + items.length > 3) {
        return jsonResp({
          error: `每人每轮最多提交 3 首曲目（你本轮已有 ${existingPlayerSubs.length} 首成绩，本次新增后将超出 3 首，请先修改或撤回旧成绩）`,
        }, 400);
      }

      const rowsToInsert = [];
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
        const singleRks = calcSingleRks(acc01, constant, playerRow.id, {
          round,
          song,
          difficulty,
          roundPools: cfg?.round_pools || null,
        });

        const isFixed = fixedCharts.some((fc: { song: string; difficulty?: string }) =>
          norm(fc.song) === norm(song) && (!fc.difficulty || fc.difficulty.toUpperCase() === difficulty)
        );
        const slotType = isFixed ? 'fixed' : 'selfPick';
        const warnings: string[] = [];

        if (slotType === 'selfPick') {
          if (minDiff !== null && Number.isFinite(minDiff) && constant < minDiff - 1e-6) {
            warnings.push(`自选曲定数 ${constant.toFixed(1)} 低于本轮下限 ≥${minDiff.toFixed(1)}`);
          }
          if (maxDiff !== null && Number.isFinite(maxDiff) && constant > maxDiff + 1e-6) {
            warnings.push(`自选曲定数 ${constant.toFixed(1)} 高于本轮上限 ≤${maxDiff.toFixed(1)}`);
          }
          const priorHits = (priorSelfSubs || []).filter(s => norm(s.song) === norm(song));
          if (priorHits.length) {
            const rs = [...new Set(priorHits.map(h => `R${h.round}`))].sort().join('/');
            warnings.push(`禁止本人重复自选：「${song}」你已在前轮（${rs}）作为自选曲打过，本人不能在本轮再次选作自选曲（其他队友仍可选）`);
          }
        }
        const dupOther = (teamSubs || []).find(s => s.player_id !== playerRow.id && norm(s.song) === norm(song));
        if (dupOther) {
          warnings.push(`组内重复曲目：「${song}」已由队友提交`);
        }

        rowsToInsert.push({
          id: `sub-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`,
          round,
          team_id: playerRow.team_id,
          player_id: playerRow.id,
          mode: rDef.mode,
          slot_type: slotType,
          song_id: it.songId || null,
          song,
          difficulty,
          constant,
          score,
          acc: Number(acc01.toFixed(6)),
          single_rks: singleRks,
          course_total_score: rDef.mode === 'course' ? (body.courseTotalScore || null) : null,
          course_badge: rDef.mode === 'course' ? (body.courseBadge || null) : null,
          course_order: rDef.mode === 'course' ? (it.order || i + 1) : null,
          judgments: it.judgments || {},
          math_verified: Boolean(it.mathVerified),
          screenshot_url: screenshotUrl,
          handcam_raw: body.handcamRaw,
          handcam_provider: handcam.provider,
          handcam_bvid: handcam.bvid,
          handcam_url: handcam.url,
          handcam_code: handcam.code,
          handcam_status: 'pending',
          warnings,
        });
      }

      if (!rowsToInsert.length) return jsonResp({ error: '没有可入库的有效曲目' }, 400);

      // Instant 5-second AI Handcam Grading if player attached browser-extracted 9-grid contact sheet!
      let instantGraded = false;
      const sheetB64 = String(body.contactSheetBase64 || '').trim();
      if (sheetB64 && sheetB64.length < 1_800_000) {
        let sheetUrl: string | null = null;
        try {
          const sBytes = Uint8Array.from(atob(sheetB64), c => c.charCodeAt(0));
          const sPath = `sheets/r${round}-${playerRow.id}-${Date.now()}.jpg`;
          const up = await sb.storage.from('handcam-sheets').upload(sPath, sBytes, { contentType: 'image/jpeg', upsert: true });
          if (!up.error) sheetUrl = sb.storage.from('handcam-sheets').getPublicUrl(sPath).data.publicUrl;
        } catch (_) {}

        const durSec = Number.isFinite(Number(body.videoDurationSeconds)) ? Number(body.videoDurationSeconds) : null;
        const aiReport = await runHandcamSheetAi(
          sheetB64,
          {
            round,
            mode: rDef.modeCn,
            player: `${playerRow.account_code || ''} ${playerRow.name}`,
            player_initial_rks: Number(playerRow.initial_rks || 0),
            video_duration_seconds: durSec,
            charts_submitted: rowsToInsert.map(r => ({
              song: r.song, difficulty: r.difficulty, constant: r.constant,
              score: r.score, acc_pct: Number((r.acc * 100).toFixed(2)), single_rks: r.single_rks,
              course_total_score: r.course_total_score,
            })),
          },
          Number(playerRow.initial_rks || 0),
          round,
          durSec
        );

        if (aiReport) {
          const vmap: Record<string, string> = { pass: 'ai_pass', review: 'ai_review', flag: 'ai_flag' };
          const gradedAt = new Date().toISOString();
          for (const row of rowsToInsert) {
            Object.assign(row, {
              handcam_status: vmap[String(aiReport.verdict || 'review')] || 'ai_review',
              ai_risk_score: Number(aiReport.risk_score ?? 50),
              ai_verdict: String(aiReport.verdict || 'review'),
              ai_report: aiReport,
              contact_sheet_url: sheetUrl,
              graded_at: gradedAt,
            });
          }
          instantGraded = true;
        } else if (sheetUrl) {
          for (const row of rowsToInsert) Object.assign(row, { contact_sheet_url: sheetUrl });
        }
      }

      // Remove replaced/duplicate rows for this player+round atomically before inserting fresh rows
      if (replaceIdSet.size > 0) {
        await sb.from('submissions').delete().in('id', [...replaceIdSet]);
      }

      const { data: inserted, error } = await sb.from('submissions').insert(rowsToInsert).select();
      if (error) return jsonResp({ error: error.message }, 500);

      // If not already instant-graded in browser, trigger 24/7 GitHub Actions cloud auto-grader (Bilibili videoshot!)
      let cloudGraderTriggered = false;
      const ghToken = Deno.env.get('GITHUB_DISPATCH_TOKEN') || '';
      const ghRepo = Deno.env.get('GITHUB_REPO') || 'aemelon/remrc';
      if (!instantGraded && ghToken && ghRepo) {
        try {
          const dispRes = await fetch(`https://api.github.com/repos/${ghRepo}/dispatches`, {
            method: 'POST',
            headers: {
              Accept: 'application/vnd.github+json',
              Authorization: `Bearer ${ghToken}`,
              'User-Agent': 'reMRC-supabase-edge/1.0',
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              event_type: 'new-handcam',
              client_payload: {
                round,
                playerId: playerRow.id,
                count: inserted?.length || 0,
              },
            }),
          });
          cloudGraderTriggered = dispRes.ok;
        } catch (_) {}
      }

      return jsonResp({ ok: true, submissions: inserted, instantGraded, cloudGraderTriggered });
    }

    // ------------------------------------------------------------------
    // POST /supplement-sheet — Player (owner) or Admin supplements local 9-grid for instant AI grading
    // ------------------------------------------------------------------
    if (req.method === 'POST' && route === '/supplement-sheet') {
      const auth = await getAuthUser();
      if (!auth) return jsonResp({ error: '请先登录' }, 401);

      const body = await req.json();
      const sheetB64 = String(body.contactSheetBase64 || '').trim();
      if (!sheetB64 || sheetB64.length > 2_000_000) return jsonResp({ error: '缺少有效的九宫格图片数据' }, 400);

      const { data: targetSub } = await sb
        .from('submissions')
        .select('*, players:players_public(id, account_code, name, initial_rks)')
        .eq('id', body.submissionId)
        .single();
      if (!targetSub) return jsonResp({ error: '记录不存在' }, 404);
      if (auth.role !== 'admin' && targetSub.player_id !== auth.playerId) {
        return jsonResp({ error: '只能为自己提交的录像补交九宫格核验' }, 403);
      }

      const { data: siblings } = await sb
        .from('submissions')
        .select('*')
        .eq('player_id', targetSub.player_id)
        .eq('round', targetSub.round)
        .eq('handcam_url', targetSub.handcam_url);
      const groupRows = siblings && siblings.length ? siblings : [targetSub];
      const ids = groupRows.map((r: { id: string }) => r.id);

      let sheetUrl: string | null = null;
      const sBytes = Uint8Array.from(atob(sheetB64), c => c.charCodeAt(0));
      const sPath = `sheets/sup-${ids[0]}-${Date.now()}.jpg`;
      const up = await sb.storage.from('handcam-sheets').upload(sPath, sBytes, { contentType: 'image/jpeg', upsert: true });
      if (!up.error) sheetUrl = sb.storage.from('handcam-sheets').getPublicUrl(sPath).data.publicUrl;

      const durSec = Number.isFinite(Number(body.videoDurationSeconds)) ? Number(body.videoDurationSeconds) : null;
      const pInfo = targetSub.players || {};

      const aiReport = await runHandcamSheetAi(
        sheetB64,
        {
          round: targetSub.round,
          mode: Number(targetSub.round) <= 2 ? '课题模式' : '普通模式',
          player: `${pInfo.account_code || ''} ${pInfo.name || targetSub.player_id}`,
          player_initial_rks: Number(pInfo.initial_rks || 0),
          video_duration_seconds: durSec,
          charts_submitted: groupRows.map((r: Record<string, unknown>) => ({
            song: r.song, difficulty: r.difficulty, constant: r.constant,
            score: r.score, acc_pct: Number((Number(r.acc) * 100).toFixed(2)), single_rks: r.single_rks,
            course_total_score: r.course_total_score,
          })),
        },
        Number(pInfo.initial_rks || 0),
        Number(targetSub.round),
        durSec
      );
      if (!aiReport) return jsonResp({ error: 'AI 模型批阅调用失败，请检查 VISION_API_KEY' }, 502);

      const vmap: Record<string, string> = { pass: 'ai_pass', review: 'ai_review', flag: 'ai_flag' };
      const status = vmap[String(aiReport.verdict || 'review')] || 'ai_review';
      await sb.from('submissions').update({
        handcam_status: status,
        ai_risk_score: Number(aiReport.risk_score ?? 50),
        ai_verdict: String(aiReport.verdict || 'review'),
        ai_report: aiReport,
        contact_sheet_url: sheetUrl,
        graded_at: new Date().toISOString(),
      }).in('id', ids);

      return jsonResp({ ok: true, updated: ids.length, status, report: aiReport, contactSheetUrl: sheetUrl });
    }

    // ------------------------------------------------------------------
    // PUT /submission — Edit current-round submission in place (owner in active window, or admin anytime)
    // ------------------------------------------------------------------
    if (req.method === 'PUT' && route === '/submission') {
      const auth = await getAuthUser();
      if (!auth) return jsonResp({ error: '请先登录' }, 401);

      const body = await req.json();
      const id = String(body.id || url.searchParams.get('id') || '').trim();
      if (!id) return jsonResp({ error: '缺少成绩记录 id' }, 400);

      const { data: existing } = await sb.from('submissions').select('*').eq('id', id).single();
      if (!existing) return jsonResp({ error: '记录不存在' }, 404);
      if (auth.role !== 'admin' && existing.player_id !== auth.playerId) {
        return jsonResp({ error: '无权修改他人成绩' }, 403);
      }
      const round = Number(existing.round);
      const rDef = ROUND_DEFS[round];
      if (!rDef) return jsonResp({ error: '无效轮次' }, 400);
      if (auth.role !== 'admin' && getRoundWindowState(round) !== 'open') {
        return jsonResp({ error: `R${round} 提交窗口已锁定，截止后选手无法自行修改，请联系管理员` }, 403);
      }

      const song = String(body.song ?? existing.song ?? '').trim();
      const difficulty = String(body.difficulty ?? existing.difficulty ?? 'IN').toUpperCase();
      const constant = Number(body.constant ?? existing.constant ?? 0);
      if (!song) return jsonResp({ error: '曲名不能为空' }, 400);
      if (!['EZ', 'HD', 'IN', 'AT'].includes(difficulty)) return jsonResp({ error: '难度必须为 EZ / HD / IN / AT' }, 400);
      if (!Number.isFinite(constant) || constant <= 0 || constant > 20) return jsonResp({ error: '定数无效' }, 400);

      const rawScore = body.score !== undefined ? body.score : existing.score;
      const score = rawScore !== null && rawScore !== undefined && rawScore !== '' ? Math.round(Number(rawScore)) : null;
      if (score !== null && (!Number.isFinite(score) || score < 0 || score > 1000000)) {
        return jsonResp({ error: '分数必须在 0 ~ 1,000,000 之间' }, 400);
      }

      const accInput = body.acc !== undefined ? Number(body.acc) : Number(existing.acc || 0);
      const acc01 = rDef.mode === 'course'
        ? Math.min(1, Math.max(0, (score || 0) / 1000000))
        : (accInput > 1.0001 ? Math.min(1, Math.max(0, accInput / 100)) : Math.min(1, Math.max(0, accInput)));
      const norm = (v: string) => String(v || '').toLowerCase().replace(/\s+/g, '');

      // Fetch round pool, team submissions & prior-round self-picks for validation
      const [{ data: cfg }, { data: teamSubs }, { data: priorSelfSubs }] = await Promise.all([
        sb.from('tournament_config').select('round_pools').eq('id', 1).single(),
        sb.from('submissions')
          .select('id, player_id, song, difficulty, score, handcam_url')
          .eq('round', round)
          .eq('team_id', existing.team_id)
          .neq('handcam_status', 'rejected')
          .neq('id', id),
        round > 1
          ? sb.from('submissions')
              .select('round, song, difficulty')
              .lt('round', round)
              .eq('player_id', existing.player_id)
              .eq('slot_type', 'selfPick')
              .neq('handcam_status', 'rejected')
          : Promise.resolve({ data: [] as Array<{ round: number; song: string; difficulty: string }> }),
      ]);

      const singleRks = calcSingleRks(acc01, constant, existing.player_id, {
        round,
        song,
        difficulty,
        submissionId: id,
        roundPools: cfg?.round_pools || null,
      });

      // Prevent colliding with another chart already uploaded by this same player in this round
      const dupSelf = (teamSubs || []).find(s =>
        s.player_id === existing.player_id &&
        norm(s.song) === norm(song) &&
        String(s.difficulty || '').toUpperCase() === difficulty
      );
      if (dupSelf) {
        return jsonResp({ error: `你本轮已存在「${song} (${difficulty})」的记录，不能修改为重复曲目` }, 400);
      }

      const pool = cfg?.round_pools?.[String(round)] || {};
      const fixedCharts = pool.fixedCharts || [];
      const spMode = ['min', 'max', 'range', 'none'].includes(pool.selfPickMode) ? pool.selfPickMode : 'min';
      const minDiff = (spMode === 'min' || spMode === 'range') && pool.selfPickMinDiff !== null && pool.selfPickMinDiff !== undefined && pool.selfPickMinDiff !== '' ? Number(pool.selfPickMinDiff) : (spMode === 'min' ? 16.1 : null);
      const maxDiff = (spMode === 'max' || spMode === 'range') && pool.selfPickMaxDiff !== null && pool.selfPickMaxDiff !== undefined && pool.selfPickMaxDiff !== '' ? Number(pool.selfPickMaxDiff) : null;

      const isFixed = fixedCharts.some((fc: { song: string; difficulty?: string }) =>
        norm(fc.song) === norm(song) && (!fc.difficulty || fc.difficulty.toUpperCase() === difficulty)
      );
      const slotType = isFixed ? 'fixed' : 'selfPick';
      const warnings: string[] = [];
      if (slotType === 'selfPick') {
        if (minDiff !== null && Number.isFinite(minDiff) && constant < minDiff - 1e-6) {
          warnings.push(`自选曲定数 ${constant.toFixed(1)} 低于本轮下限 ≥${minDiff.toFixed(1)}`);
        }
        if (maxDiff !== null && Number.isFinite(maxDiff) && constant > maxDiff + 1e-6) {
          warnings.push(`自选曲定数 ${constant.toFixed(1)} 高于本轮上限 ≤${maxDiff.toFixed(1)}`);
        }
        const priorHits = (priorSelfSubs || []).filter(s => norm(s.song) === norm(song));
        if (priorHits.length) {
          const rs = [...new Set(priorHits.map(h => `R${h.round}`))].sort().join('/');
          warnings.push(`禁止本人重复自选：「${song}」你已在前轮（${rs}）作为自选曲打过，本人不能在本轮再次选作自选曲（其他队友仍可选）`);
        }
      }
      const dupOther = (teamSubs || []).find(s => s.player_id !== existing.player_id && norm(s.song) === norm(song));
      if (dupOther) {
        warnings.push(`组内重复曲目：「${song}」已由队友提交`);
      }

      const changedMaterial =
        norm(song) !== norm(existing.song) ||
        difficulty !== String(existing.difficulty || '').toUpperCase() ||
        Math.abs(constant - Number(existing.constant || 0)) > 1e-4 ||
        Number(score || 0) !== Number(existing.score || 0) ||
        Math.abs(acc01 - Number(existing.acc || 0)) > 1e-5;

      const patch: Record<string, unknown> = {
        song,
        difficulty,
        constant,
        score,
        acc: Number(acc01.toFixed(6)),
        single_rks: singleRks,
        slot_type: slotType,
        warnings,
      };
      if (body.songId !== undefined) patch.song_id = body.songId || null;

      // Keep anti-cheat integrity: if a non-admin player edits score/song on an already-passed record, mark for quick organizer review against the saved 9-grid
      if (auth.role !== 'admin' && changedMaterial && ['ai_pass', 'verified'].includes(String(existing.handcam_status || ''))) {
        patch.handcam_status = 'ai_review';
      }

      // In Course Mode, recalculate shared course_total_score across sibling songs sharing the same video
      if (rDef.mode === 'course' && existing.handcam_url) {
        const siblings = (teamSubs || []).filter(s => s.player_id === existing.player_id && s.handcam_url === existing.handcam_url);
        if (siblings.length === 2 && score !== null) {
          const newTotal = score + siblings.reduce((accSum, s) => accSum + Number(s.score || 0), 0);
          patch.course_total_score = newTotal;
          await sb.from('submissions').update({ course_total_score: newTotal }).in('id', siblings.map(s => s.id));
        }
      }

      const { data: updated, error } = await sb.from('submissions').update(patch).eq('id', id).select().single();
      if (error) return jsonResp({ error: error.message }, 500);
      return jsonResp({ ok: true, submission: updated });
    }

    // ------------------------------------------------------------------
    // DELETE /submission — Player withdraws own submission (or admin deletes any)
    // ------------------------------------------------------------------
    if (req.method === 'DELETE' && route === '/submission') {
      const auth = await getAuthUser();
      if (!auth) return jsonResp({ error: '请先登录' }, 401);
      const id = url.searchParams.get('id');
      if (!id) return jsonResp({ error: '缺少 id' }, 400);

      const { data: existing } = await sb.from('submissions').select('id, player_id, round').eq('id', id).single();
      if (!existing) return jsonResp({ error: '记录不存在' }, 404);
      if (auth.role !== 'admin' && existing.player_id !== auth.playerId) {
        return jsonResp({ error: '无权删除他人成绩' }, 403);
      }
      if (auth.role !== 'admin' && getRoundWindowState(Number(existing.round)) !== 'open') {
        return jsonResp({ error: `R${existing.round} 提交窗口已锁定，截止后选手无法自行撤回，请联系管理员` }, 403);
      }
      await sb.from('submissions').delete().eq('id', id);
      return jsonResp({ ok: true });
    }

    // ------------------------------------------------------------------
    // POST /admin/manage — Admin actions (update teams/players/pools/verdicts/passwords)
    // ------------------------------------------------------------------
    if (req.method === 'POST' && route === '/admin/manage') {
      const auth = await getAuthUser();
      if (!auth || auth.role !== 'admin') return jsonResp({ error: '仅限赛事管理员操作' }, 403);

      const body = await req.json();
      const action = body.action;

      if (action === 'update_config') {
        const patch: Record<string, unknown> = {
          active_round: body.activeRound,
          round_pools: body.roundPools,
          is_demo: body.isDemo ?? false,
          updated_at: new Date().toISOString(),
        };
        if (body.antiCheatTokens !== undefined) {
          patch.anti_cheat_tokens = body.antiCheatTokens;
        }
        const { error } = await sb.from('tournament_config').update(patch).eq('id', 1);
        if (error) return jsonResp({ error: error.message }, 500);
        return jsonResp({ ok: true });
      }

      if (action === 'update_roster') {
        for (const t of (body.teams || [])) {
          await sb.from('teams').upsert({ id: t.id, tag: t.tag, name: t.name, sort_order: t.sortOrder ?? 0 });
          for (const p of (t.players || [])) {
            const { data: ex } = await sb.from('players').select('id').eq('id', p.id).maybeSingle();
            if (ex) {
              await sb.from('players').update({
                account_code: p.accountCode,
                name: p.name,
                phi_name: p.phiName || p.name,
                team_id: t.id,
                initial_rks: Number(p.initialRks || 15.5),
              }).eq('id', p.id);
            } else {
              await sb.from('players').insert({
                id: p.id,
                account_code: p.accountCode,
                name: p.name,
                phi_name: p.phiName || p.name,
                team_id: t.id,
                role: 'player',
                initial_rks: Number(p.initialRks || 15.5),
                password_hash: 'temp',
                must_change_password: true,
              });
              await sb.rpc('set_player_password', {
                p_player_id: p.id,
                p_new_password: p.initialPassword || 'phi2026',
                p_must_change: true,
              });
            }
          }
        }
        return jsonResp({ ok: true });
      }

      if (action === 'reset_passwords') {
        const generated: Array<{ accountCode: string; name: string; teamId: string; password: string }> = [];
        const { data: players } = await sb.from('players').select('id, account_code, name, team_id').eq('role', 'player').order('account_code');
        const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
        for (const p of (players || [])) {
          let pwd = '';
          const rand = crypto.getRandomValues(new Uint8Array(6));
          for (let i = 0; i < 6; i++) pwd += chars[rand[i] % chars.length];
          await sb.rpc('set_player_password', { p_player_id: p.id, p_new_password: pwd, p_must_change: true });
          generated.push({ accountCode: p.account_code, name: p.name, teamId: p.team_id, password: pwd });
        }
        return jsonResp({ ok: true, credentials: generated });
      }

      if (action === 'reset_player_password') {
        const playerId = String(body.playerId || '').trim();
        const newPassword = String(body.newPassword || 'phi2026');
        if (!playerId) return jsonResp({ error: '缺少 playerId' }, 400);
        if (newPassword.length < 4) return jsonResp({ error: '新密码至少 4 位' }, 400);
        const { error } = await sb.rpc('set_player_password', {
          p_player_id: playerId,
          p_new_password: newPassword,
          p_must_change: Boolean(body.mustChangePassword ?? false),
        });
        if (error) return jsonResp({ error: error.message }, 500);
        return jsonResp({ ok: true, playerId });
      }

      if (action === 'set_handcam_status') {
        const ids: string[] = Array.isArray(body.submissionIds) && body.submissionIds.length
          ? body.submissionIds.map((x: unknown) => String(x)).filter(Boolean)
          : (body.submissionId ? [String(body.submissionId)] : []);
        if (!ids.length) return jsonResp({ error: '缺少 submissionId(s)' }, 400);
        const { error } = await sb.from('submissions').update({
          handcam_status: body.status,
          graded_at: new Date().toISOString(),
        }).in('id', ids);
        if (error) return jsonResp({ error: error.message }, 500);
        return jsonResp({ ok: true, updated: ids.length });
      }

      if (action === 'grade_with_sheet') {
        const sheetB64 = String(body.contactSheetBase64 || '').trim();
        if (!sheetB64) return jsonResp({ error: '缺少九宫格图片数据' }, 400);
        const { data: targetSub } = await sb
          .from('submissions')
          .select('*, players:players_public(id, account_code, name, initial_rks)')
          .eq('id', body.submissionId)
          .single();
        if (!targetSub) return jsonResp({ error: '记录不存在' }, 404);

        // Find all sibling songs sharing the same (player_id, round, handcam_url) so 1 grading updates all 3 Challenge Mode songs!
        const { data: siblings } = await sb
          .from('submissions')
          .select('*')
          .eq('player_id', targetSub.player_id)
          .eq('round', targetSub.round)
          .eq('handcam_url', targetSub.handcam_url);
        const groupRows = siblings && siblings.length ? siblings : [targetSub];
        const ids = groupRows.map((r: { id: string }) => r.id);

        let sheetUrl: string | null = null;
        const sBytes = Uint8Array.from(atob(sheetB64), c => c.charCodeAt(0));
        const sPath = `sheets/admin-${ids[0]}-${Date.now()}.jpg`;
        const up = await sb.storage.from('handcam-sheets').upload(sPath, sBytes, { contentType: 'image/jpeg', upsert: true });
        if (!up.error) sheetUrl = sb.storage.from('handcam-sheets').getPublicUrl(sPath).data.publicUrl;

        const durSec = Number.isFinite(Number(body.videoDurationSeconds)) ? Number(body.videoDurationSeconds) : null;
        const pInfo = targetSub.players || {};

        const aiReport = await runHandcamSheetAi(
          sheetB64,
          {
            round: targetSub.round,
            mode: Number(targetSub.round) <= 2 ? '课题模式' : '普通模式',
            player: `${pInfo.account_code || ''} ${pInfo.name || targetSub.player_id}`,
            player_initial_rks: Number(pInfo.initial_rks || 0),
            video_duration_seconds: durSec,
            charts_submitted: groupRows.map((r: Record<string, unknown>) => ({
              song: r.song, difficulty: r.difficulty, constant: r.constant,
              score: r.score, acc_pct: Number((Number(r.acc) * 100).toFixed(2)), single_rks: r.single_rks,
              course_total_score: r.course_total_score,
            })),
          },
          Number(pInfo.initial_rks || 0),
          Number(targetSub.round),
          durSec
        );
        if (!aiReport) return jsonResp({ error: 'AI 模型批阅调用失败，请检查 VISION_API_KEY' }, 502);

        const vmap: Record<string, string> = { pass: 'ai_pass', review: 'ai_review', flag: 'ai_flag' };
        const status = vmap[String(aiReport.verdict || 'review')] || 'ai_review';
        await sb.from('submissions').update({
          handcam_status: status,
          ai_risk_score: Number(aiReport.risk_score ?? 50),
          ai_verdict: String(aiReport.verdict || 'review'),
          ai_report: aiReport,
          contact_sheet_url: sheetUrl,
          graded_at: new Date().toISOString(),
        }).in('id', ids);

        return jsonResp({ ok: true, updated: ids.length, status, report: aiReport, contactSheetUrl: sheetUrl });
      }

      if (action === 'dedupe_submissions') {
        const { data: allRows, error: fetchErr } = await sb
          .from('submissions')
          .select('id, round, player_id, song, difficulty, single_rks, handcam_status, submitted_at');
        if (fetchErr) return jsonResp({ error: fetchErr.message }, 500);

        const prio: Record<string, number> = {
          verified: 5, ai_pass: 4, ai_review: 3, ai_flag: 2, pending: 1, rejected: 0,
        };
        const normKey = (v: string) => String(v || '').toLowerCase().replace(/\s+/g, '');
        const bestMap = new Map<string, Record<string, unknown>>();
        const idsToDelete: string[] = [];

        for (const r of (allRows || [])) {
          const key = `${Number(r.round)}::${r.player_id}::${normKey(r.song)}::${String(r.difficulty || '').toUpperCase()}`;
          const prev = bestMap.get(key);
          if (!prev) {
            bestMap.set(key, r);
            continue;
          }
          const pa = prio[String(prev.handcam_status || 'pending')] ?? 1;
          const pb = prio[String(r.handcam_status || 'pending')] ?? 1;
          const ra = Number(prev.single_rks || 0);
          const rb = Number(r.single_rks || 0);
          const ta = Date.parse(String(prev.submitted_at || '')) || 0;
          const tb = Date.parse(String(r.submitted_at || '')) || 0;
          const keepNew = pb !== pa ? pb > pa : (Math.abs(rb - ra) > 1e-6 ? rb > ra : tb >= ta);
          if (keepNew) {
            idsToDelete.push(String(prev.id));
            bestMap.set(key, r);
          } else {
            idsToDelete.push(String(r.id));
          }
        }

        if (idsToDelete.length > 0) {
          const { error: delErr } = await sb.from('submissions').delete().in('id', idsToDelete);
          if (delErr) return jsonResp({ error: delErr.message }, 500);
        }
        return jsonResp({ ok: true, deleted: idsToDelete.length });
      }

      if (action === 'upload_announcement_image') {
        const rawDataUrl = String(body.imageDataUrl || '');
        const match = rawDataUrl.match(/^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,(.+)$/i);
        if (!match) return jsonResp({ error: '请上传有效的图片文件（PNG/JPG/WebP/GIF）' }, 400);
        if (match[2].length > 20_000_000) return jsonResp({ error: '图片体积超过 15MB 上限' }, 400);
        const mime = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
        const ext = mime.includes('png') ? 'png' : (mime.includes('webp') ? 'webp' : (mime.includes('gif') ? 'gif' : 'jpg'));
        const bytes = Uint8Array.from(atob(match[2]), c => c.charCodeAt(0));
        const rand = Math.random().toString(36).slice(2, 7);
        const filePath = `announcements/ann-${Date.now()}-${rand}.${ext}`;
        const up = await sb.storage.from('score-screenshots').upload(filePath, bytes, { contentType: mime, upsert: true });
        if (up.error) return jsonResp({ error: `图片上传失败: ${up.error.message}` }, 500);
        const publicUrl = sb.storage.from('score-screenshots').getPublicUrl(filePath).data.publicUrl;
        return jsonResp({ ok: true, url: publicUrl });
      }

      return jsonResp({ error: `未知管理动作: ${action}` }, 400);
    }

    // ------------------------------------------------------------------
    // Local / Cloud AI Handcam Grader Endpoints (secured by X-Grader-Secret)
    // ------------------------------------------------------------------
    if (route.startsWith('/grader/')) {
      const provided = (req.headers.get('x-grader-secret') || '').trim();
      const expected = graderSecret.trim();
      if (!expected || provided !== expected) {
        return jsonResp({ error: '无效的 GRADER_SECRET' }, 403);
      }

      if (req.method === 'GET' && route === '/grader/pending') {
        const { data: cfg } = await sb.from('tournament_config').select('*').eq('id', 1).single();
        const { data: subs } = await sb
          .from('submissions')
          .select('*, players:players_public(id, account_code, name, initial_rks)')
          .eq('handcam_status', 'pending')
          .order('submitted_at', { ascending: true });
        return jsonResp({ ok: true, config: cfg, pending: subs || [] });
      }

      if (req.method === 'POST' && route === '/grader/report') {
        const body = await req.json();
        const ids: string[] = Array.isArray(body.submissionIds) ? body.submissionIds : [body.submissionId];
        let sheetUrl: string | null = body.contactSheetUrl || null;

        if (body.contactSheetBase64) {
          const bytes = Uint8Array.from(atob(body.contactSheetBase64), c => c.charCodeAt(0));
          const path = `sheets/${ids[0]}-${Date.now()}.jpg`;
          const up = await sb.storage.from('handcam-sheets').upload(path, bytes, { contentType: 'image/jpeg', upsert: true });
          if (!up.error) {
            sheetUrl = sb.storage.from('handcam-sheets').getPublicUrl(path).data.publicUrl;
          }
        }

        const verdictMap: Record<string, string> = {
          pass: 'ai_pass',
          review: 'ai_review',
          flag: 'ai_flag',
        };
        const status = verdictMap[String(body.verdict || 'review')] || 'ai_review';

        const { error } = await sb.from('submissions').update({
          handcam_status: status,
          ai_risk_score: Number(body.riskScore ?? 50),
          ai_verdict: String(body.verdict || 'review'),
          ai_report: body.report || {},
          contact_sheet_url: sheetUrl,
          graded_at: new Date().toISOString(),
        }).in('id', ids);

        if (error) return jsonResp({ error: error.message }, 500);
        return jsonResp({ ok: true, updated: ids.length, contactSheetUrl: sheetUrl, status });
      }
    }

    return jsonResp({ error: 'Not Found' }, 404);
  } catch (err) {
    return jsonResp({ error: err instanceof Error ? err.message : String(err) }, 500);
  }
});
