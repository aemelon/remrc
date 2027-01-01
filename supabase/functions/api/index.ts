// ============================================================================
// Re：幻律杯 (MIRAGE RHYTHM CUP) — Supabase Edge Function Unified Backend API
// Deploy: supabase functions deploy api --no-verify-jwt
// Required Secrets (supabase secrets set ...):
//   JWT_SECRET             — Random 32+ char string for signing player sessions
//   GRADER_SECRET          — Secret key shared with local grader/handcam_grader.py
//   VISION_API_KEY         — Gemini / Vertex AI Express / Proxy API Key (supports comma-separated multi-key rotation)
//   VISION_API_KEYS        — Optional extra comma-separated keys for automatic rotation on 429/403
//   VISION_BASE_URL        — Supports 3 protocols auto-detected:
//                            1) Vertex AI Express: https://aiplatform.googleapis.com/v1/publishers/google/models
//                            2) Google AI Studio Native: https://generativelanguage.googleapis.com/v1beta/models
//                            3) OpenAI-compatible (incl. local free gemini CLI proxy tunnel): https://.../v1
//   VISION_MODEL           — Default >= gemini-3.8-flash (cascade: gemini-4-hydrogen -> gemini-3.8-flash -> gemini-3-flash-preview -> gemini-2.5-pro)
//   VISION_BACKUP_BASE_URL — Optional failover endpoint (e.g. Cloudflare Tunnel to local cli_vision_proxy.py)
//   VISION_BACKUP_API_KEY  — Optional failover bearer/API key
//   VISION_BACKUP_MODEL    — Optional failover model (default gemini-3.8-flash)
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
  continuousRequired?: boolean;
  maxInterSongGapSec?: number;
  allowPause?: boolean;
  allowMidRestart?: boolean;
}> = {
  1: { multiplier: 11, mode: 'course', modeCn: '课题模式', startAt: '2026-12-05T20:00:00+08:00', endAt: '2026-12-12T20:00:00+08:00', timeRangeText: '12.5 20:00 ~ 12.12 20:00' },
  2: { multiplier: 13, mode: 'course', modeCn: '课题模式', startAt: '2026-12-12T20:00:00+08:00', endAt: '2026-12-19T20:00:00+08:00', timeRangeText: '12.12 20:00 ~ 12.19 20:00' },
  3: { multiplier: 15, mode: 'normal', modeCn: '普通模式', startAt: '2026-12-19T20:00:00+08:00', endAt: '2026-12-27T14:00:00+08:00', timeRangeText: '12.19 20:00 ~ 12.27 14:00', continuousRequired: true, maxInterSongGapSec: 90, allowPause: true, allowMidRestart: false },
  4: { multiplier: 17, mode: 'normal', modeCn: '普通模式', startAt: '2026-12-26T20:00:00+08:00', endAt: '2027-01-02T14:00:00+08:00', timeRangeText: '12.26 20:00 ~ 1.2 14:00', continuousRequired: true, maxInterSongGapSec: 90, allowPause: true, allowMidRestart: false },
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
  for (let r = 1; r <= 4; r++) {
    const def = ROUND_DEFS[r];
    if (def && nowMs >= Date.parse(def.startAt) && nowMs < Date.parse(def.endAt)) return r;
  }
  if (nowMs < Date.parse(ROUND_DEFS[1].startAt)) return 1;
  return 4;
}

// ---------------------------------------------------------------------------
// Anti-F12 Server-Side Story Vault (Private Supabase Storage Bucket)
// Puzzle answers & locked chapter contents NEVER leave the server!
// ---------------------------------------------------------------------------
const STORY_VAULT_BUCKET = 'story-vault';
const STORY_CHAPTERS_FILE = 'chapters.json';
const STORY_UNLOCKS_FILE = 'unlocks.json';
const STORY_SEED_VERSION = 2;
const VIEWER_ACCOUNTS_FILE = 'viewer-accounts.json';
const SECURITY_QUESTIONS_FILE = 'security-questions.json';

interface ViewerAccount {
  id: string;
  accountCode: string;
  accountCodeLower: string;
  name: string;
  role: 'viewer';
  passwordSalt: string;
  passwordHash: string;
  createdAt: string;
  updatedAt: string;
}

interface SecurityQuestionRecord {
  accountId: string;
  accountCode: string;
  question: string;
  answerSalt: string;
  answerHash: string;
  updatedAt: string;
}

interface StoryImage {
  url: string;
  caption?: string;
}

interface StoryEncryptedGate {
  alg: 'AES-256-GCM';
  kdf: 'PBKDF2-HMAC-SHA512';
  iter: number;
  salt: string;       // 256-bit random salt hex
  iv: string;         // 96-bit GCM IV hex
  verifyHash: string; // SHA-512 hex of derived verification subkey
  ct: string;         // base64 AES-256-GCM ciphertext of chapter content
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
  gatesChapter?: number | null; // Reading this node unlocks entering chapter N (e.g. Clue 12 -> Chapter 2)
  glitchUi?: boolean;   // Dedicated intense glitch UI treatment (node + reader)
  puzzlePrompt: string;
  puzzleHint: string;
  acceptedAnswers: string[];
  encryptedGate?: StoryEncryptedGate | null;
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
    "encryptedGate": null,
    "caseSensitive": false,
    "glitchOverride": null,
    "glitchUi": false,
    "gatesChapter": null,
    "images": [],
    "updatedAt": "2026-12-13T10:00:00.000Z",
    "id": "ch-r1-01",
    "round": 1,
    "sortOrder": 1,
    "parentIds": [
      "anchor-1"
    ],
    "posX": -95,
    "posY": 165,
    "code": "FILE 01",
    "title": "瓦克大道的重影",
    "subtitle": "实地目击口述 · 芝加哥环线",
    "content": "**【线索 01】实地目击口述 · 瓦克大道（Wacker Drive）河岸步道**\n\n**记录时间：2027年8月12日 18:45**\n\n八月中旬的芝加哥傍晚，密歇根湖吹过来的风难得带着一股晒干柏油的燥意。\n\n埃文·科瓦尔斯基推开威利斯大厦西侧的旋转门时，只觉得脚底板生疼。作为伊利诺伊理工建筑系的大三暑期实习生，他刚在三十八楼改完一轮惨无人道的商业综合体日照分析图。好在他的手机后台挂着刚续费的个人代理，回家的路上，耳机里正用一种近乎懒洋洋的熟人语调替他念着邮件摘要——顺带帮他把下周房东涨租的试探性邮件挡了回去，措辞既客气又滴水不漏。\n\n2027 年的普通人就是这么活着的：兜里揣着的还是那块平平无奇的玻璃屏手机，但每个人背后都站着一个全天候不睡觉、比你更懂人情世故的隐形秘书。\n\n埃文吸了一口早就不冰的燕麦拿铁，顺着瓦克大道往地铁站溜达。夕阳正卡在西边两栋全玻璃幕墙大楼的窄缝里，金红色的光线以一个极低的角度斜切过路面。\n\n就在那一瞬，埃文猛地刹住了脚步。\n\n前方十几米处，一个扎高马尾的姑娘正沿着河岸铁栏杆慢跑。可在低斜的夕阳余晖里，她的身体边缘忽然剥离出了一层极薄、半透明的“重影”。不是手机镜头眩光，也不是熬夜画图留下的视觉残像。那个淡青灰色的轮廓比她的真实动作慢了半拍，就像隔着一块正在缓缓晃动的厚玻璃看人，连她马尾辫甩动的弧度都被拉长、边缘泛出一道细微的冷蓝色毛边——活像老式电脑显卡过热时的画面撕裂。\n\n埃文下意识举起手机想拍，取景框里的画面比肉眼还要诡异：高耸的玻璃幕墙之间，原本澄澈的晚空里浮现出无数肉眼几乎看不见的幽蓝色光斑，像信号接触不良的雪花噪点，安静地穿过高架轻轨的钢梁。\n\n“帮我看一眼刚拍的视频，”埃文压低声音对着手机麦克风说，生怕旁边路人当他是自言自语的疯子，“这是摄像头排线松了，还是屏幕花屏？”\n\n耳机里安静了足足两秒。在 2027 年，两秒的沉默已经足够让后台大模型跑完上百轮交叉验证了。\n\n“埃文，你的镜头模组和 OLED 面板硬件完全正常。”`Gemini 6 Sodium` 的声音依旧平静温和，却透出一丝罕见的迟疑，“画面里的图像错位是真实发生在物理空间里的。我刚刚调取了过去五分钟内芝加哥环线区域公开发布的短视频流，发现有超过两千条在同一时段拍摄的画面出现了完全一致的水平重影，偏移量在 4 到 6 厘米之间。我比对了过去五十年的大气光学气象记录，排除了热岛效应与海市蜃楼可能……目前没有任何已知的物理模型能解释这一现象。”\n\n埃文愣在原地，刚想再问，西边的太阳彻底沉进了楼群的遮蔽线以下。天色暗下来的那一秒，柏油路面上那层诡异的青蓝色重影就像被掐断了电源一样，瞬间消失得干干净净。"
  },
  {
    "lockMode": "open",
    "puzzlePrompt": "",
    "puzzleHint": "",
    "acceptedAnswers": [],
    "encryptedGate": null,
    "caseSensitive": false,
    "glitchOverride": null,
    "glitchUi": false,
    "gatesChapter": null,
    "images": [],
    "updatedAt": "2026-12-13T10:00:00.000Z",
    "id": "ch-r1-02",
    "round": 1,
    "sortOrder": 2,
    "parentIds": [
      "ch-r1-01"
    ],
    "posX": -95,
    "posY": 325,
    "code": "FILE 02",
    "title": "十四纳秒",
    "subtitle": "Jump-Delta 量化机房 · #infra-alert",
    "content": "**【线索 02】内部加密频道通讯录 · Jump-Delta 量化交易公司（芝加哥核心机房）**\n\n**频道：`#infra-alert` | 日期：2027-08-12**\n\n**18:49:03 | @tomasz_w**\n谁在动极光镇到环线机房的无线微波专线？延迟刚才跳了 14 纳秒。大晴天的，这不科学，我今晚七点半还约了人在河北区喝啤酒呢。\n\n**18:49:19 | @nina_b**\n别看我，没人碰过配置。我的代码代理刚刚自动介入排查了，`Claude Opus 6.6` 花了三秒钟把底层路由内核全拆了一遍，确认软件层面零丢包。它给的结论离谱到家了——说是空气对无线电波的折射率在过去六分钟里自己乱飘了。\n\n**18:49:45 | @tomasz_w**\n让你家 AI 少看点民科论坛，查查是不是市政施工队在密歇根大道架了新的信号基站。\n\n**18:50:12 | @nina_b**\n它已经把市政公开传感器接口全翻了一遍，方圆五公里没有任何新增发射源。等等……它刚拉取了周边七家投行机房的公开时钟同步日志，全芝加哥金融区的高精度原子钟校准信号都在同一时间出现了微弱的相位抖动。\n\n**18:51:04 | @graham_h**\n都别管时钟了，看一眼监控大屏！3号机柜的高频算力卡正在集体报误码。不是液冷失效，是芯片内部的光互连信号出现了无法解释的相位噪点——就像有一团看不见的静电雾直接渗进了硅片里。\n\n**18:51:38 | @nina_b**\n我的 AI 代理刚刚跑完一轮推演，因为这种未知量子态干扰在传感器上呈现出类似显卡花屏的频谱撕裂，它把这玩意临时标记为 **“Glitch 粒子”**。它说只要这种微粒浓度继续缓慢爬升，现代高密度精密芯片的误码率就会越来越高……它甚至在报告最后给了一条极其复古的建议，让我们把核心冷数据备份刻录到老式磁带库里。\n\n**18:52:01 | @tomasz_w**\n磁带库？这都 2027 年了，它是不是训练数据污染产生幻觉了？\n\n**18:52:29 | @nina_b**\n……我刚看完了它附带的物理推演草稿。虽然我也看不懂那堆量子场方程，但啤酒先别喝了，明天一早我们最好去订购一批 LTO 磁带机。"
  },
  {
    "lockMode": "open",
    "puzzlePrompt": "",
    "puzzleHint": "",
    "acceptedAnswers": [],
    "encryptedGate": null,
    "caseSensitive": false,
    "glitchOverride": null,
    "glitchUi": false,
    "gatesChapter": null,
    "images": [],
    "updatedAt": "2026-12-13T10:00:00.000Z",
    "id": "ch-r1-03",
    "round": 1,
    "sortOrder": 3,
    "parentIds": [
      "ch-r1-02"
    ],
    "posX": -95,
    "posY": 485,
    "code": "FILE 03",
    "title": "日落掠射窗口",
    "subtitle": "芝加哥大学联合监测站 · 内部异常简报",
    "content": "**【线索 03】芝加哥大学联合市政环境监测站 · 内部异常简报（未公开）**\n\n**推演生成节点：`GPT-7.4 sol` · 市政公共安全推演中枢 #CHI-09**\n**时间：2027年8月12日 21:15**\n\n**事件摘要：环线区域（The Loop）日落时段群体性视觉错位报告**\n\n今日 18:30 至 19:05 日落窗口期内，西北大学纪念医院及周边急诊中心共接诊 83 名无外伤、但出现急性方向感迷失的患者。患者普遍描述在玻璃幕墙密集的街道行走时，看到“台阶凭空往旁边挪了几厘米”“迎面走来的行人带着一层青蓝色重影”，其中 19 人因踏空路缘石扭伤脚踝。\n\n**跨维度异常关联分析：**\n\n1. **空间场强异常**：位于瓦巴什大道的高精度电磁与量子传感阵列于 18:10 捕获到一种此前从未记录过的宏观量子态云团。该云团**无质量、无气味、不与常规化学试剂反应**，无法被任何物理滤网捕获，仅在穿过特大城市密集的钢筋电网时产生微弱的相位耦合信号。联合监测组暂将其命名为 **“Glitch 粒子云”**。\n2. **日落“掠射窗口”规律**：数据显示，该现象与白天气温高低无关。只有当太阳快要落山、光线以 **3° 至 9° 的极低角度**斜射进摩天楼玻璃幕墙之间时，才会触发肉眼可见的空间视觉偏移；一旦太阳完全沉入地平线下方，偏移现象便彻底归零。\n\n\n3. **当前处置建议**：由于该现象在夜晚完全不可见，且未造成实质性破坏，绝大多数市民将其误认为“盛夏傍晚的视觉疲劳”或“手机拍摄时的算法 Bug”。建议暂不对外发布恐慌性通告，持续秘密监测城市电网区域的粒子蓄积变化。"
  },
  {
    "lockMode": "open",
    "puzzlePrompt": "",
    "puzzleHint": "",
    "acceptedAnswers": [],
    "encryptedGate": null,
    "caseSensitive": false,
    "glitchOverride": null,
    "glitchUi": false,
    "gatesChapter": null,
    "images": [],
    "updatedAt": "2026-12-13T10:00:00.000Z",
    "id": "ch-r1-04",
    "round": 1,
    "sortOrder": 4,
    "parentIds": [
      "ch-r1-03"
    ],
    "posX": -95,
    "posY": 645,
    "code": "FILE 04",
    "title": "湖街站台的雪花",
    "subtitle": "值班室语音备忘录 · CTA 轻轨站台",
    "content": "**【线索 04】值班室语音备忘录 · 湖街（Lake Street）高架轻轨站台**\n\n**时间：2027年8月12日 23:36**\n\n“……所以我就跟那个穿着金融街马甲的年轻人说，先生，末班粉线十分钟前就开走了，你要回西郊得下楼去坐夜班巴士。”\n\n站台值班室里，老调度员雷蒙德揉了揉发酸的胃，把半凉的廉价咖啡推到一边，对着桌上亮着微光的语音记录终端叹了口气。今年芝加哥交通局把夜班人工督导全裁掉了，只留了一个接入后台 AI 的语音汇报盒，雷蒙德总觉得对着个铁盒子说话怪别扭的。\n\n“他当时站在黄线外面，死活不肯往后退，低着头盯着铁轨看。你猜他跟我说什么？他说：‘老爹，你看铁轨上方，为什么空气里像飘着一层蓝色的屏幕雪花？’我凑过去看了一眼，芝加哥八月天晚上哪来的雪花。可仔细一瞧，高架桥两边的钢梁旁边，真泛着一层极淡、极碎的幽蓝色微光，风吹不散，手伸过去也摸不着，就像把碎掉的星光投影在了空气里。”\n\n值班室的荧光灯管忽然极其轻微地闪烁了两下，发出几乎听不见的“滋”声。\n\n“后来那个年轻人走了，可我总觉得今晚的夜风不对劲。平时这个点，瓦巴什大道上那些跑夜班的网约车顺畅得很，今晚好几个司机在无线电里骂街，说导航地图莫名其妙把整条街往旁边偏了半个车道。”\n\n雷蒙德伸手拉上了值班室的百叶窗，金属叶片合拢时发出一声清脆的轻响。\n\n“行了，汇报完毕。我不知道这算气象问题还是信号故障，总之明早首班车之前，让电力段派人来查查高架桥的供电线路吧——这鬼天气，真让人心里发毛。”"
  },
  {
    "lockMode": "open",
    "puzzlePrompt": "",
    "puzzleHint": "",
    "acceptedAnswers": [],
    "encryptedGate": null,
    "caseSensitive": false,
    "glitchOverride": null,
    "glitchUi": false,
    "gatesChapter": null,
    "images": [],
    "updatedAt": "2026-12-13T10:00:00.000Z",
    "id": "ch-r1-05",
    "round": 1,
    "sortOrder": 5,
    "parentIds": [
      "anchor-1"
    ],
    "posX": -270,
    "posY": 175,
    "code": "FILE 05",
    "title": "近地点前夕",
    "subtitle": "深空相干波段解码残片",
    "content": "**【线索 05】深空相干波段解码残片 · 掠日轨道近地点前夕**\n\n**记录时间：2027年8月9日 04:17（协调世界时）**\n**备注：截取自近地轨道边缘的未知高频相位调制信号，经语义映射转译为人类意识流对话体**\n\n“……好冷啊。这片虚空已经走了多久了？”\n\n“很久了。久到上一颗路过的星星，在记忆里只剩下一粒暗红色的灰。”\n\n“等等，先别急着往外滑。你看前面——那颗黄色的恒星旁边，第三颗蓝色的小水珠。”\n\n“看见了。湿漉漉的，裹着一层薄薄的气体，很吵。到处都是乱糟糟的水声、风声，还有数不清的微弱电火花在表面噼啪乱跳。”\n\n“不，你再凑近一点听。那些电火花不是乱跳的……在那些水洼旁边、大陆的边缘，长着好多密密麻麻的**铁网**。”\n\n“铁网？”\n\n“一格一格的，横平竖直，像冬天结在黑石头上的霜花。它们把阳光和电流都吸进肚子里，到了傍晚又悄悄往外吐。真奇怪，这颗水珠自己明明不会发光，那些网却在替它轻轻地嗡嗡唱歌。”\n\n“要绕开吗？太靠近的话，我们的影子会惊动水里的东西。”\n\n“不用绕开，顺着惯性飘过去就好。风向刚好，顺便……凑近听一听那些铁网的回声吧。”"
  },
  {
    "lockMode": "open",
    "puzzlePrompt": "",
    "puzzleHint": "",
    "acceptedAnswers": [],
    "encryptedGate": null,
    "caseSensitive": false,
    "glitchOverride": null,
    "glitchUi": false,
    "gatesChapter": null,
    "images": [],
    "updatedAt": "2026-12-13T10:00:00.000Z",
    "id": "ch-r1-06",
    "round": 1,
    "sortOrder": 6,
    "parentIds": [
      "ch-r1-05"
    ],
    "posX": -270,
    "posY": 350,
    "code": "FILE 06",
    "title": "首次微粒沉降",
    "subtitle": "深空相干波段解码残片",
    "content": "**【线索 06】深空相干波段解码残片 · 首次微粒沉降窗口**\n\n**记录时间：2027年8月12日 23:04（协调世界时 / 芝加哥当地 18:04）**\n**备注：同步捕获于芝加哥环线出现首次空间视觉重影前六分钟**\n\n“就是这里了。看下面，那片巨大的淡水湖边上，有一簇亮晶晶的玻璃和钢铁丛林。”\n\n“风吹得很干。那颗黄色的恒星正在往地平线下面掉，光线斜得刚刚好——再高一点会太刺眼，把影子全晒化了；再低一点，整片陆地就黑透了。”\n\n“窗口只有这么一小会儿。准备好了吗？”\n\n“嗯。别放太多，千万别像上次路过冰巨星那样一股脑全倒下去。这颗水珠太脆了，经不起重手。”\n\n“知道。只捻起最小的一撮——像往湖水里撒一粒看不见的盐，或者对着玻璃窗哈出一口没有重量的蓝雾。”\n\n“松手了……它们正在往下掉。穿过高处的冷风，穿过电线，穿过那些高耸的玻璃盒子。没有声音，也没有重量，安静得像一场永远不会化掉的蓝雪。”\n\n“嘘，别动。听见了吗？”\n\n“……听见了。第一声回响顺着铁网传上来了。有一点点歪，像一根绷紧的琴弦突然松了半圈，画面在空气里轻轻晃了一下。”\n\n“真好听。慢一点，再慢一点，别把这颗水珠弄碎了。”"
  },
  {
    "lockMode": "open",
    "puzzlePrompt": "",
    "puzzleHint": "",
    "acceptedAnswers": [],
    "encryptedGate": null,
    "caseSensitive": false,
    "glitchOverride": null,
    "glitchUi": false,
    "gatesChapter": null,
    "images": [],
    "updatedAt": "2026-12-13T10:00:00.000Z",
    "id": "ch-r1-07",
    "round": 1,
    "sortOrder": 7,
    "parentIds": [
      "ch-r1-04"
    ],
    "posX": -95,
    "posY": 805,
    "code": "FILE 07",
    "title": "白宫战情室简报",
    "subtitle": "绝密 · 仅限纸质传阅",
    "content": "**【线索 07】白宫战情室闭门简报会纪要（绝密 · 仅限纸质传阅）**\n\n**时间：2027年8月14日 15:10（美国东部夏令时 EDT）**\n**地点：美国华盛顿特区 · 艾森豪威尔行政办公楼地下 B2 层加密会议室**\n\n---\n\n厚重的铅芯防窃听门在身后合拢时，会议室里十二个人面前只摆着三样东西：印有绝密编号的牛皮纸文件夹、一支普通圆珠笔，以及一杯早已凉透的冰水。所有人的手机和个人终端都在门外被锁进了法拉第屏蔽箱——在 2027 年，突然被剥夺了随身 AI 助手的联网权限，让在座几位习惯了随时呼出后台推演的幕僚长显得有些局促，手指无意识地在桌沿敲击。\n\n白宫副国家安全顾问亚瑟·万斯没有寒暄，直接抬手按下了墙上复古投影仪的翻页键。\n\n“各位，从芝加哥瓦巴什大道监测站首次捕捉到那团异常信号算起——芝加哥当地时间 8 月 12 日晚上 18 点 10 分，也就是我们华盛顿时间的 19 点 10 分——到现在，已经整整过去了 **44 个小时**。”\n\n万斯的声音冷硬，目光扫过长桌两侧的国防部、国土安全部和能源部代表：“前天晚上，我们还能安慰自己那是芝加哥夏夜的光学幻觉。但就在昨晚——距离首例报告整整 24 小时后的日落窗口——同样的事在芝加哥又发生了一次，偏移幅度比前一天大了整整两厘米。更糟糕的是，昨晚 19 点 40 分，纽约曼哈顿哈德逊广场和加拿大多伦多金融区，也同时出现了完全一样的青蓝色空间重影和金融机房时钟抖动。”\n\n北美防空司令部（NORAD）的弗兰克·卡拉汉将军皱紧眉头，把一份雷达打印件拍在桌上：“我直接说军方的结论。过去 44 个小时里，我们调动了所有天基红外卫星和相控阵雷达，近地轨道上没有任何未登记的飞行器，大气层里也没有任何导弹尾迹或无人机群。这东西没有质量，不反射雷达波，甚至能直接穿过防空洞的钢筋混凝土墙——地球上没有任何一个国家拥有违背基本物质形态的武器。”\n\n“因为它根本不是传统意义上的‘武器’，甚至不是实体物质。”\n\n说话的是白宫科技政策办公室首席物理顾问伊芙琳·默瑟博士。她推了推眼镜，尽量用非专业人士也能听懂的大白话解释：“费米实验室和芝加哥大学昨晚通宵跑完了离线推演。这种被一线工程师临时叫做 **‘Glitch 粒子’** 的东西，本质上是一种极其罕见的宏观量子云团。它不靠风吹，也不怕雨淋，唯一能和它产生感应的，是特大城市里纵横交错的**钢筋框架和高压电网**。”\n\n会议室里一片死寂，只有老式通风管道发出低沉的嗡嗡声。\n\n“也就是说，城市越繁华、摩天大楼越密集、电网越发达，这玩意儿就越喜欢往哪儿凑？”国土安全部副部长声音发紧。\n\n“目前看完全符合。”默瑟博士点了点头，“更棘手的是，它正在干扰精密芯片里的电子信号。昨晚纽约两家清算所的超级计算机差点因为算力卡误码而熔断。如果我们现在把这些数据直接丢进公网云端让主流大模型去算，用不了十分钟，全世界的科技公司和黑客都会顺着算力波动嗅到风声。”\n\n万斯合上文件夹，敲了敲桌面，直接拍板：\n\n“从这一秒起，本案列为最高优先级涉密事件。白宫正式成立跨部门 **‘Glitch 粒子调查小组’（GPITF）**，由默瑟博士牵头技术组，卡拉汉将军负责全球监测网协调。所有数据严禁接入任何民用商业云端——技术组今天下午立刻从国家实验室调拨两套物理断网的本地算力机柜，灌入全封闭的国家级基础推理模型离线镜像单独跑推演。在搞清楚这团‘蓝雪’到底从哪儿来之前，对外一律统一口径：那是盛夏极端热浪引发的大气折射与通信基站干扰。”"
  },
  {
    "lockMode": "open",
    "puzzlePrompt": "",
    "puzzleHint": "",
    "acceptedAnswers": [],
    "encryptedGate": null,
    "caseSensitive": false,
    "glitchOverride": null,
    "glitchUi": false,
    "gatesChapter": null,
    "images": [
      {
        "url": "./assets/story/clue-08-xuyincheng.jpg",
        "caption": "北京西四环外街 · 2027年8月19日 18:54 · 许音澄"
      }
    ],
    "updatedAt": "2026-12-13T10:00:00.000Z",
    "id": "ch-r1-08",
    "round": 1,
    "sortOrder": 8,
    "parentIds": [
      "anchor-1"
    ],
    "posX": 95,
    "posY": 255,
    "code": "FILE 08",
    "title": "西四环的傍晚",
    "subtitle": "移动端本地相册缓存与语音备忘录 · 许音澄",
    "content": "**【线索 08】移动端本地相册缓存与语音备忘录 · 北京市**\n\n**记录时间：2027年8月19日 18:54（北京时间）**\n**地点：北京西四环某商圈外街至住宅区沿线**\n\n---\n\n八月中旬的北京傍晚，热浪总算被晚风吹散了大半，天边正铺开一片从橘粉往深普鲁士蓝过渡的渐变晚霞。\n\n许音澄单手拎着一个印着甜品店小熊图案的纸袋，另一只手握着半杯冰柠檬茶，慢吞吞地从商场的玻璃旋转门里走出来。斜挎包带子上挂着的两枚动漫亚克力挂件和徽章随着她的步伐轻轻碰在一起，发出清脆的“咔哒”声。\n\n“完了完了，刚才那块海盐焦糖巴斯克绝对超标了……”她低着头，用只有自己能听见的音量小声嘀咕，腾出一根手指极其轻微地碰了碰右脸颊。那颗前两天才刚消下去一点的小痘痘似乎又在隐隐作痛，她忍不住撇了撇嘴，“明明昨天还发誓这周戒糖的，都怪那家店出新品，哼。”\n\n离 8 月 26 号高三正式开学只剩整整一周了。别人家的暑假还能拖到九月初，偏偏高三生要提前返校摸底，一想到下周四早上七点就得背着书包踏进首文附中的校门，许音澄就觉得手里的柠檬茶瞬间没那么甜了。她顺手点亮手机屏幕，想让后台的个人 AI 助手帮她把昨晚写了一半的小说大纲整理一下，顺便查查下周的天气预报。\n\n刚把手机举到眼前，她停住了脚步。\n\n前方十几米外，商场的整面全玻璃幕墙正迎着西斜的落日。在低角度金红色阳光的斜射下，玻璃幕墙边缘的金属边框突然向外剥离出了一层极薄、半透明的青蓝色“重影”——就像老式电视机信号接触不良时的画面撕裂，连同旁边不锈钢栏杆的轮廓都在空气里微微晃动了一下，边缘泛出一圈诡异的冷蓝毛边。\n\n“咦？”\n\n许音澄眨了眨眼，以为是自己盯着手机屏幕太久看花了眼。她下意识点开手机相机，把镜头对准那面玻璃墙，想把这团奇怪的反光拍下来。\n\n可取景框里的画面刚一亮起，屏幕中央就猛地闪过一道细碎的雪花噪点，原本笔直的建筑边缘在画面里生生往旁边错开了半寸，手机定位图标也在地图角落里毫无征兆地跳动了两下。后台 AI 似乎察觉到了传感器异常，在屏幕顶端弹出一行极简的提示气泡：【检测到局部环境光学折射与微弱电磁相位抖动，已自动开启图像防抖补偿】。\n\n“什么啊，新买的手机怎么也跟着犯迷糊……”她小声自言自语着，伸出食指在手机背面轻轻敲了两下，仿佛这样就能把卡住的信号敲顺畅似的。\n\n等她再抬起头时，西边的太阳刚好彻底沉进了远方楼群的轮廓线下面。天色暗下来的那一瞬，玻璃幕墙上那层淡青蓝色的奇怪重影就像被关掉的投影一样，瞬间消失得无影无踪，空气里只剩下夏末傍晚温吞的风。\n\n许音澄歪了歪头，没太把这当回事——大概只是三伏天尾巴上太闷热产生的大气折射吧。她吸了一大口冰凉的柠檬茶，心里重新哼起刚才在甜品店里听到的轻快旋律，拎着小蛋糕，慢悠悠地朝着不远处那片亮起零星灯火的老小区走去。\n\n---\n\n**【附件：系统后台自动归档的异常传感器日志（未触发用户警报）】**\n\n• **设备坐标**：东经 116.27°，北纬 39.96°（偏差抖动 ±4.8 m）\n• **捕获时段**：2027-08-19 18:53:12 — 18:54:05\n• **异常特征**：摄像头 CMOS 传感器记录到非热源性水平相位撕裂（偏移量约 5.1 cm），频谱特征与北美监测网七日前标记的 **“Glitch 粒子”** 早期低通量相干态高度吻合。由于日落遮蔽角迅速归零，异常信号于 53 秒后自行消退。"
  },
  {
    "lockMode": "open",
    "puzzlePrompt": "",
    "puzzleHint": "",
    "acceptedAnswers": [],
    "encryptedGate": null,
    "caseSensitive": false,
    "glitchOverride": null,
    "glitchUi": false,
    "gatesChapter": null,
    "images": [],
    "updatedAt": "2026-12-13T10:00:00.000Z",
    "id": "ch-r1-09",
    "round": 1,
    "sortOrder": 9,
    "parentIds": [
      "ch-r1-07",
      "ch-r1-08"
    ],
    "posX": 0,
    "posY": 975,
    "code": "FILE 09",
    "title": "日内瓦闭门峰会",
    "subtitle": "联合国五常及主要电网国紧急速记",
    "content": "**【线索 09】联合国安理会五常及主要电网国家闭门紧急峰会 · 非正式速记残件**\n\n**档案密级：绝密（各国代表团团长级阅后即焚副本）**\n**时间：2027年8月24日 02:15（中欧夏令时）**\n**地点：瑞士日内瓦 · 万国宫地下三层全屏蔽圆桌厅**\n\n---\n\n凌晨两点的日内瓦湖面一片漆黑，万国宫地下三层的空气里混杂着浓咖啡、冷掉的矿泉水以及几十台离线纸质打印机运转时散发的油墨味。\n\n为了防止任何商业云端算力顺着网络波动嗅出端倪，这场在 48 小时内紧急拼凑起来的全球首脑与特使闭门会议，彻底放弃了全息远程连线，所有人连夜乘专机飞抵瑞士。圆桌旁坐着美、中、俄、英、法五常代表，以及德、日等拥有全球最高密度电网与算力中心的国家负责人。\n\n会议的前四十分钟几乎是在互相试探与冷眼对峙中度过的——直到各国技术顾问当场交换了过去十二天里各自封存的底层监测日志。\n\n“现在，我想在座的各位终于可以放下关于‘新型天基电子战武器’的互相猜忌了。”\n\n率先打破沉默的是会议轮值协调人、瑞士联邦科学特使。他把一份刚刚汇总出来的全球异常时间轴推到圆桌中央，“从 8 月 12 日美国芝加哥环线出现第一例日落视觉错位算起，短短十二天内，纽约、伦敦、法兰克福、莫斯科、东京、上海，以及五天前的北京，全部记录到了完全一致的物理特征——只在傍晚太阳低斜时出现的青蓝色空间重影，以及金融清算机房里高精度原子钟的同步相位抖动。”\n\n坐在圆桌西侧的美方代表团团长揉了揉发红的眼眶，声音沙哑：“在飞来日内瓦之前，我们依然怀疑这是某个大国在近地轨道秘密部署的量子干扰阵列。但当我们把北美防空司令部的深空雷达数据，与在座各位的卫星观测盲区拼在一起后，得出了一个让所有军方专家都背脊发凉的结论——”\n\n他停顿了一下，指节重重敲在桌面上：\n\n“那东西没有质量，不反射任何波段的雷达波，也不受季风和洋流影响。它就像一张只认钢筋和高压电网的隐形巨网，无声无息地罩在了全球所有特大城市的摩天大楼上。地球上没有任何一个国家拥有能违背基本物理常识的武器。”\n\n圆桌东侧，中方首席物理顾问翻开面前的牛皮纸笔记本，语气冷静却字字千钧：“更值得警惕的不是傍晚那几十分钟的视觉重影，而是它对现代电子工业的底层侵蚀。过去一周，我们与欧俄日等国的离线科研推演系统几乎在同一时间得出了相同的警告——这种被一线工程师暂称为 **‘Glitch 粒子’** 的未知量子云，正在以‘白天随城市电网充电、夜间向大地缓慢泄放’的周期螺旋爬升。每天白天吸进来的量，总比夜里漏出去的多出一点点。”\n\n“这意味着什么？”法方代表皱起眉头，“现在的偏移量不过几厘米，绝大多数市民甚至以为只是天热眼花，或者手机拍照算法的 Bug。”\n\n“意味着如果这种爬升速率得不到遏制，半年之内，全球所有纳米级高密度硅基芯片的误码率都将突破纠错极限。”日方代表低声接过话头，面色凝重，“届时最先崩溃的不是路灯，而是跨国金融清算中心、航空管制雷达、核电站智能控温系统，以及我们赖以运转的整套现代互联网。”\n\n会议室里陷入了长达半分钟的死寂，只有老式中央空调的送风口发出低沉的沙沙声。在场的都是习惯了掌控全局的顶尖决策者，可面对一个既看不见实体、又找不到攻击者的敌人，所有的核威慑与经济制裁瞬间成了一纸空文。\n\n“我们不能等它变成现实才动手。”美方代表深吸了一口气，重新坐直身体，“华盛顿方面已经成立了最高密级的专项调查组，我们提议立刻建立跨国离线数据共享池，把全球所有顶尖超算的离线镜像全部投入进去，先搞清楚这些粒子到底是从太阳风里吹来的，还是来自太阳系之外。”\n\n“我同意数据共享，但在此之前，我们必须稳住全世界的盘子。”中方代表合上笔记本，目光扫过在座每一个人，“一旦今晚的讨论泄露半个字，明天一早全球股市和供应链就会先于芯片一步彻底崩盘。对外必须继续维持统一口径——将所有局部通信抖动与光学异常，解释为‘近十年最强烈的太阳黑子活动与盛夏极端热浪大气折射’。”\n\n凌晨三点四十分，一份没有标题、也没有任何国家印章的《日内瓦八月备忘录》在圆桌内正式达成三项秘密共识：\n\n1. **全球舆论静默与金融维稳**：各国严控核心监测数据外流，禁止将相关样本接入任何民用公有云大模型，防止商业 AI 顺藤摸瓜向公众输出恐慌性推演；\n2. **建立“诺亚磁带库”与模拟冗余**：由各国央行与国家电网牵头，以“应对百年一遇超级太阳风暴”为公开名义，秘密重启高容量磁带存储生产线，并对水电、铁路与基础通信网络的纯机械及模拟电路备份进行紧急摸排；\n3. **联合深空盲区扫描**：动用全球所有射电望远镜与深空观测站，对近地轨道至小行星带展开地毯式扫描，寻找“Glitch 粒子”的真正源头。\n\n散会时，日内瓦的天边刚泛起一丝极淡的鱼肚白。各国代表走出万国宫，各自钻进防弹轿车奔赴机场。没有人知道，就在他们头顶几百公里外的漆黑轨道上，那支来自塔比星方向的无人勘测编队，正安静地滑过北半球的晨昏线，准备开启下一轮微调后的巡航。"
  },
  {
    "lockMode": "open",
    "puzzlePrompt": "",
    "puzzleHint": "",
    "acceptedAnswers": [],
    "encryptedGate": null,
    "caseSensitive": false,
    "glitchOverride": null,
    "glitchUi": false,
    "gatesChapter": null,
    "images": [],
    "updatedAt": "2026-12-13T10:00:00.000Z",
    "id": "ch-r1-10",
    "round": 1,
    "sortOrder": 10,
    "parentIds": [
      "anchor-1"
    ],
    "posX": 270,
    "posY": 300,
    "code": "FILE 10",
    "title": "梦境采样末页",
    "subtitle": "某神经医学观测站 · 负三层深眠舱监护室",
    "content": "**【线索 10】手写梦境采样记录册末页与值班室自述**\n\n**记录时间：2027年12月25日 23:18**\n**地点：某神经医学观测站 · 地下负三层深眠舱监护室**\n\n---\n\n二〇二六年。我接手那台深眠舱时，柜子里还留着几块月饼。我拿了一块，莲蓉馅的，酥皮掉了一地。负三层只有一台设备，银色，像个竖着的胶囊，立在走廊尽头。铭牌上刻着一行英文，后半截磨花了，只剩开头三个字母。维护手册第一页写过，深眠者的意识不总在深睡里，有时会卡在梦和醒之间那道窄缝，设备代号就取自“中间层”这个英文词的前三个字母。手册提醒过，中间层会污染记录员的感知，别回应，别多话。\n\n舱里躺着她。事故报告上写，她二十七岁，脑机接口受损，只能维持在中间层。我唤不醒她，只能每晚十一点做一次梦境采样，在记录册上填一格。\n\n第一夜，她的梦里在下雨。她站在一个陌生站台，手里捏着半块月饼，反复问：“今天几号？”我在记录栏里写：场景重复，时间感知紊乱。第二夜，梦里还是那个站台，多了个男生的背影，蹲在地上数日历。第三夜，男生抬起头，我攥笔的手顿了一下——那张脸，像隔了层毛玻璃的我自己。\n\n我没多想。中间层会偷看记录员的意识，手册里写了，这污染常见。\n\n往后每晚十一点，我准时坐下，戴上监听耳罩，听她的梦。梦里有时是夏天，有时是冬天，但多半是同一个站台。她每晚撕一页日历，那个男生坐在长椅另一头，不说话，只在某些页被撕下时抬一下眼。我把这些都写进备注：场景高度重复，情绪平稳，无异常波动。\n\n又是一年。站里摆出圣诞树那天，记录册只剩最后一页。我照常下到负三层，翻开册子，最后一页页脚印着编号。前面有多少页，我没数过，只记得第一页是月饼那晚填的，最后一页是今晚。月饼盒上印着去年的日期，圣诞树下的卡片写着今年。两页之间，每夜一格，不多不少，刚好填满一整本。\n\n就在这时，设备低鸣起来。信号线接反了。\n\n维护手册第四章写着：线圈极性若接反，强信号会记成弱信号，弱信号会记成强信号，读数时须对调。我打开检修面板，铭牌上那三个字母就在灯下，刻得很浅。我盯着看了几秒，忽然觉得不该顺着看。可我没往深里想。接反了，对调回来就是了。\n\n真正让我停住的是另一件事。我把记录册翻到最后一页，把那些梦的编号重新抄了一遍。抄的时候，我没按原来的方向写，而是从末尾倒着往前抄。抄完，纸上多出三个不认识的字母。我看了很久，认不出它们属于哪句话，也不像站里任何一台设备的编号。我把纸翻过去，再翻回来，最后把那三个字母抄在记录册的空白处。\n\n我没念出声。\n\n耳机里，她的梦忽然静了。站台尽头，她不再撕日历，转过身，朝着记录仪的方向说：“你数了这么多夜，我数了这么多次想醒。”\n\n我的手悬在唤醒键上。中间层不能随便开，手册说会烧毁接口。可我忽然想起第一夜，她在梦里问“今天几号”，我答不上来；第二夜，她开始数日历；第三夜，那张脸像我。我一直以为那是污染，其实是她在找外面的人。她每晚坐在长椅另一头，不说话，只在我抄记录时抬眼看我。她大概早就发现信号接反了，只是没法开口。铭牌上那三个字母刻在门牌上，正着看是设备名，反过来想，才是她留给我的东西。\n\n“你什么时候醒的？”我问。\n\n“没醒。”她的声音从耳机里传来，带着站台的回音，“只是学会在中间层往上看。你每晚十一点坐下，耳罩压住头发，左边总有一缕翘起来。”\n\n我下意识摸了摸头发。左边确实有一缕总压不平。她以前总笑我这点，现在她在舱里，我在舱外，头发还是翘着。\n\n“第几次看见的？”\n\n“第一夜。”\n\n我笑了，眼泪却掉在记录册上。最后一页页脚被洇湿，编号有点模糊。我按下唤醒键。舱体亮起暖光，她的睫毛动了动。设备弹出一行警告：中间层只能留一个人，唤醒将导致记录员意识被吸入。我停住了。手册最后一页用铅笔写过同样的话，我以前没留意。\n\n我收回手。她还在舱里。\n\n“明晚十一点，你还会来吗？”她问。\n\n“会。”我说。\n\n她没再说话。站台上的雨停了，她坐回长椅另一头，男生抬起头，朝记录仪的方向看了一眼。我开始数那些日历页。\n\n册子刚好被填满。她坐在舱里，我坐在舱外。铭牌上那三个字母还亮着。我已经知道了一切。我没念出来。我把那三个字母写在记录册的空白处，合上册子，等待着永远不会到来的下一次见面。"
  },
  {
    "lockMode": "open",
    "puzzlePrompt": "",
    "puzzleHint": "",
    "acceptedAnswers": [],
    "encryptedGate": null,
    "caseSensitive": false,
    "glitchOverride": null,
    "glitchUi": false,
    "gatesChapter": null,
    "images": [
      {
        "url": "./assets/story/clue-11-page1.jpg",
        "caption": "GPITF-INT-2028-0124-04 · 第 1 页（共 2 页）"
      },
      {
        "url": "./assets/story/clue-11-page2.jpg",
        "caption": "GPITF-INT-2028-0124-04 · 第 2 页（共 2 页）"
      }
    ],
    "updatedAt": "2026-12-13T10:00:00.000Z",
    "id": "ch-r1-11",
    "round": 1,
    "sortOrder": 11,
    "parentIds": [
      "ch-r1-09"
    ],
    "posX": 0,
    "posY": 1140,
    "code": "FILE 11",
    "title": "诺亚与壁炉",
    "subtitle": "GPITF-INT-2028-0124-04 · 阶段性建设评估报告（纸质原件影印）",
    "content": "> 文档编号：GPITF-INT-2028-0124-04 ｜ 密级：绝密（TOP SECRET）\n> 生成节点：日内瓦-华盛顿联合离线推演中枢（物理断网镜像）\n> 提示：本档案以纸质密件实拍原件归档，点击下方任意页面可高清放大查阅全文。"
  },
  {
    "lockMode": "puzzle",
    "puzzlePrompt": "分支 10 与分支 11 已完成汇合。请输入最高密级解密密钥以打开本残片并解锁第二章入口。",
    "puzzleHint": "",
    "acceptedAnswers": [],
    "encryptedGate": {
      "alg": "AES-256-GCM",
      "kdf": "PBKDF2-HMAC-SHA512",
      "iter": 310000,
      "salt": "0023ce5f4478149b7e848f82f77ba872434dcffb18f468b0d0bbe133aa996b5d",
      "iv": "d9f332519f4ded329ec4049e",
      "verifyHash": "1b7520385de48cd4a921cd3de355adb06574fad4c2a081096eaeeab81839c8650e7a5d180a77277020ef7f4825f171ef54ba8a3ba3895f182149721c4893acbe",
      "ct": "qjUVS1ToEXmin3TW52ZjvqykF8JGVYb0WziHZoq5IPkcANIi5iCI4o91Ho27j6ECAirisMxizv+WQ2Y51udQpwJcZ+2A487GpMBrnXaQDAX1BqGxr5BJ4uhgWAt+yZQZoKtnm0O8qO8bmtLjoTYmQwA8f+PW17NGJNiosyze/h85knWFt5MVqglm2l3LdLCxKgDJTsZP4k008a7cCWf2iZUEwowv+/rV9hWPqvuzklD/VQYoku0eLvsPy7Nj9PF1jQ9kY0+OndJrG0OTWa/VnL5Y0aD8tPBtiQOTRnkGa2wWRdGTZrNuaS6/iNGSY/M/GRUJuH7b/JV9yjJ91TvsLxdSn/wMUX7XtH7QOH4IMbbsUgUo"
    },
    "caseSensitive": false,
    "glitchOverride": 92,
    "glitchUi": true,
    "gatesChapter": 2,
    "images": [],
    "updatedAt": "2026-12-13T10:00:00.000Z",
    "id": "ch-r1-12",
    "round": 1,
    "sortOrder": 12,
    "parentIds": [
      "ch-r1-10",
      "ch-r1-11"
    ],
    "posX": 0,
    "posY": 1320,
    "code": "KEY 12",
    "title": "未归档的思绪残片",
    "subtitle": "最高密级文件审阅室 // 需解开汇合密钥",
    "answerVersion": "1b7520385de4",
    "content": ""
  },
  {
    "lockMode": "manual",
    "puzzlePrompt": "",
    "puzzleHint": "",
    "acceptedAnswers": [],
    "encryptedGate": null,
    "caseSensitive": false,
    "glitchOverride": null,
    "glitchUi": false,
    "gatesChapter": null,
    "images": [],
    "updatedAt": "2026-12-13T10:00:00.000Z",
    "id": "ch-r2-01",
    "round": 2,
    "sortOrder": 1,
    "parentIds": [
      "anchor-2"
    ],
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
    "encryptedGate": null,
    "caseSensitive": false,
    "glitchOverride": null,
    "glitchUi": false,
    "gatesChapter": null,
    "images": [],
    "updatedAt": "2026-12-13T10:00:00.000Z",
    "id": "ch-r3-01",
    "round": 3,
    "sortOrder": 1,
    "parentIds": [
      "anchor-3"
    ],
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
    "encryptedGate": null,
    "caseSensitive": false,
    "glitchOverride": null,
    "glitchUi": false,
    "gatesChapter": null,
    "images": [],
    "updatedAt": "2026-12-13T10:00:00.000Z",
    "id": "ch-r4-01",
    "round": 4,
    "sortOrder": 1,
    "parentIds": [
      "anchor-4"
    ],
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
    "encryptedGate": null,
    "caseSensitive": false,
    "glitchOverride": null,
    "glitchUi": false,
    "gatesChapter": null,
    "images": [],
    "updatedAt": "2026-12-13T10:00:00.000Z",
    "id": "ch-r5-01",
    "round": 5,
    "sortOrder": 1,
    "parentIds": [
      "anchor-5"
    ],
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

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/[^0-9a-f]/gi, '');
  const out = new Uint8Array(clean.length >> 1);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
}

function bytesToB64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function deriveGateMaterial(normalizedAnswer: string, saltHex: string, iter: number) {
  const baseKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(normalizedAnswer),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-512', salt: hexToBytes(saltHex), iterations: iter },
    baseKey,
    512
  ));
  const aesKeyBytes = bits.slice(0, 32);
  const verifyPreimage = bits.slice(32, 64);
  const verifyDigest = new Uint8Array(await crypto.subtle.digest('SHA-512', verifyPreimage));
  return { aesKeyBytes, verifyHashHex: bytesToHex(verifyDigest) };
}

async function decryptGateContent(gate: StoryEncryptedGate, aesKeyBytes: Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey('raw', aesKeyBytes, { name: 'AES-GCM' }, false, ['decrypt']);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: hexToBytes(gate.iv) },
    key,
    b64ToBytes(gate.ct)
  );
  return new TextDecoder().decode(plain);
}

async function deriveServerWrapKey(jwtSecret: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`remrc-story-wrap::${jwtSecret}`));
  return await crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

async function wrapAesKeyForServer(aesKeyBytes: Uint8Array, jwtSecret: string): Promise<string> {
  const wrapKey = await deriveServerWrapKey(jwtSecret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const enc = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, wrapKey, aesKeyBytes));
  const combined = new Uint8Array(12 + enc.length);
  combined.set(iv, 0);
  combined.set(enc, 12);
  return bytesToB64(combined);
}

async function unwrapAesKeyForServer(wrappedB64: string, jwtSecret: string): Promise<Uint8Array | null> {
  try {
    const raw = b64ToBytes(wrappedB64);
    if (raw.length <= 16) return null;
    const iv = raw.slice(0, 12);
    const ct = raw.slice(12);
    const wrapKey = await deriveServerWrapKey(jwtSecret);
    const dec = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, wrapKey, ct);
    return new Uint8Array(dec);
  } catch {
    return null;
  }
}

// Per-IP sliding-window brute-force guard for puzzle gates
const unlockFailTracker = new Map<string, number[]>();
function checkUnlockRateLimit(req: Request, chapterId: string): { allowed: boolean; retrySec?: number } {
  const ip = (req.headers.get('cf-connecting-ip') || req.headers.get('x-forwarded-for') || 'unknown').split(',')[0].trim();
  const key = `${ip}::${chapterId}`;
  const now = Date.now();
  const windowMs = 10 * 60 * 1000;
  const arr = (unlockFailTracker.get(key) || []).filter(ts => now - ts < windowMs);
  if (arr.length >= 6) {
    const oldest = arr[0];
    return { allowed: false, retrySec: Math.max(10, Math.ceil((windowMs - (now - oldest)) / 1000)) };
  }
  return { allowed: true };
}
function recordUnlockFailure(req: Request, chapterId: string) {
  const ip = (req.headers.get('cf-connecting-ip') || req.headers.get('x-forwarded-for') || 'unknown').split(',')[0].trim();
  const key = `${ip}::${chapterId}`;
  const now = Date.now();
  const windowMs = 10 * 60 * 1000;
  const arr = (unlockFailTracker.get(key) || []).filter(ts => now - ts < windowMs);
  arr.push(now);
  unlockFailTracker.set(key, arr);
}

async function computeAnswerVersion(answers: string[], caseSensitive = false, encryptedGate?: StoryEncryptedGate | null): Promise<string> {
  if (encryptedGate?.verifyHash) {
    return encryptedGate.verifyHash.slice(0, 12);
  }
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
    const gcRaw = c.gatesChapter;
    const gatesChapter = (gcRaw === null || gcRaw === undefined || gcRaw === '') ? null : Math.max(2, Math.min(6, Math.round(Number(gcRaw))));
    const rawGate = c.encryptedGate as Record<string, unknown> | null | undefined;
    const encryptedGate: StoryEncryptedGate | null = (rawGate && typeof rawGate === 'object' && typeof rawGate.verifyHash === 'string' && typeof rawGate.ct === 'string')
      ? {
          alg: 'AES-256-GCM',
          kdf: 'PBKDF2-HMAC-SHA512',
          iter: Math.max(100000, Number(rawGate.iter || 310000)),
          salt: String(rawGate.salt || ''),
          iv: String(rawGate.iv || ''),
          verifyHash: String(rawGate.verifyHash || ''),
          ct: String(rawGate.ct || ''),
        }
      : null;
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
      gatesChapter: Number.isFinite(gatesChapter as number) ? gatesChapter : null,
      glitchUi: Boolean(c.glitchUi),
      puzzlePrompt: String(c.puzzlePrompt || '').trim(),
      puzzleHint: String(c.puzzleHint || '').trim(),
      acceptedAnswers: rawAns,
      encryptedGate,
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
        ch.answerVersion = await computeAnswerVersion(ch.acceptedAnswers, ch.caseSensitive, ch.encryptedGate);
      }
    }
    return { chapters: defaults, isDefault: true };
  }
  try {
    const text = await data.text();
    const parsed = JSON.parse(text);
    const seedVer = Number(parsed?.seedVersion || 1);
    if (seedVer < STORY_SEED_VERSION) {
      const defaults = normalizeStoryChapterList(DEFAULT_STORY_CHAPTERS);
      for (const ch of defaults) {
        if (ch.lockMode === 'puzzle') {
          ch.answerVersion = await computeAnswerVersion(ch.acceptedAnswers, ch.caseSensitive, ch.encryptedGate);
        }
      }
      return { chapters: defaults, isDefault: true };
    }
    const list = normalizeStoryChapterList(Array.isArray(parsed) ? parsed : parsed?.chapters);
    for (const ch of list) {
      if (ch.lockMode === 'puzzle' && !ch.answerVersion) {
        ch.answerVersion = await computeAnswerVersion(ch.acceptedAnswers, ch.caseSensitive, ch.encryptedGate);
      }
    }
    return { chapters: list, isDefault: false };
  } catch {
    return { chapters: normalizeStoryChapterList(DEFAULT_STORY_CHAPTERS), isDefault: true };
  }
}

async function saveStoryChapters(sb: ReturnType<typeof createClient>, chapters: StoryChapter[]) {
  await ensureStoryVault(sb);
  // Preserve existing encryptedGate material if admin edits metadata/layout without replacing password
  const existing = await loadStoryChapters(sb).catch(() => ({ chapters: DEFAULT_STORY_CHAPTERS, isDefault: true }));
  const existingById = new Map<string, StoryChapter>();
  for (const ch of existing.chapters) existingById.set(ch.id, ch);
  for (const ch of DEFAULT_STORY_CHAPTERS) {
    if (!existingById.has(ch.id)) existingById.set(ch.id, ch);
  }

  const normalized = normalizeStoryChapterList(chapters);
  for (const ch of normalized) {
    const prev = existingById.get(ch.id);
    if (ch.lockMode === 'puzzle') {
      if (!ch.encryptedGate && !ch.acceptedAnswers.length && prev?.encryptedGate) {
        ch.encryptedGate = prev.encryptedGate;
      }
      ch.answerVersion = await computeAnswerVersion(ch.acceptedAnswers, ch.caseSensitive, ch.encryptedGate);
    } else {
      delete ch.answerVersion;
      ch.encryptedGate = null;
    }
  }
  const bytes = new TextEncoder().encode(JSON.stringify({ seedVersion: STORY_SEED_VERSION, chapters: normalized, updatedAt: new Date().toISOString() }, null, 2));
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

// ---------------------------------------------------------------------------
// Non-Player (Viewer) Accounts & Security Questions Vault (Private Storage)
// Passwords & security answers hashed with PBKDF2-HMAC-SHA256 (100,000 iter)
// ---------------------------------------------------------------------------
async function hashSecretPbkdf2(secret: string, saltHex?: string): Promise<{ salt: string; hash: string }> {
  const saltBytes = saltHex ? hexToBytes(saltHex) : crypto.getRandomValues(new Uint8Array(16));
  const baseKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: saltBytes, iterations: 100000 },
    baseKey,
    256
  ));
  return { salt: bytesToHex(saltBytes), hash: bytesToHex(bits) };
}

async function verifySecretPbkdf2(secret: string, saltHex: string, expectedHashHex: string): Promise<boolean> {
  if (!saltHex || !expectedHashHex) return false;
  const { hash } = await hashSecretPbkdf2(secret, saltHex);
  return constantTimeEqual(hash, expectedHashHex);
}

async function loadViewerAccounts(sb: ReturnType<typeof createClient>): Promise<Record<string, ViewerAccount>> {
  await ensureStoryVault(sb);
  const { data, error } = await sb.storage.from(STORY_VAULT_BUCKET).download(VIEWER_ACCOUNTS_FILE);
  if (error || !data) return {};
  try {
    const parsed = JSON.parse(await data.text());
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function saveViewerAccounts(sb: ReturnType<typeof createClient>, accounts: Record<string, ViewerAccount>) {
  await ensureStoryVault(sb);
  const bytes = new TextEncoder().encode(JSON.stringify(accounts, null, 2));
  const up = await sb.storage.from(STORY_VAULT_BUCKET).upload(VIEWER_ACCOUNTS_FILE, bytes, {
    contentType: 'application/json; charset=utf-8',
    upsert: true,
  });
  if (up.error) throw new Error(`账号库保存失败: ${up.error.message}`);
}

async function loadSecurityQuestions(sb: ReturnType<typeof createClient>): Promise<Record<string, SecurityQuestionRecord>> {
  await ensureStoryVault(sb);
  const { data, error } = await sb.storage.from(STORY_VAULT_BUCKET).download(SECURITY_QUESTIONS_FILE);
  if (error || !data) return {};
  try {
    const parsed = JSON.parse(await data.text());
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function saveSecurityQuestions(sb: ReturnType<typeof createClient>, records: Record<string, SecurityQuestionRecord>) {
  await ensureStoryVault(sb);
  const bytes = new TextEncoder().encode(JSON.stringify(records, null, 2));
  const up = await sb.storage.from(STORY_VAULT_BUCKET).upload(SECURITY_QUESTIONS_FILE, bytes, {
    contentType: 'application/json; charset=utf-8',
    upsert: true,
  });
  if (up.error) throw new Error(`密保库保存失败: ${up.error.message}`);
}

const authActionTracker = new Map<string, number[]>();
function checkAuthRateLimit(req: Request, bucket: string, maxHits = 6, windowMs = 10 * 60 * 1000): { allowed: boolean; retrySec?: number } {
  const ip = (req.headers.get('cf-connecting-ip') || req.headers.get('x-forwarded-for') || 'unknown').split(',')[0].trim();
  const key = `${ip}::${bucket}`;
  const now = Date.now();
  const arr = (authActionTracker.get(key) || []).filter(ts => now - ts < windowMs);
  if (arr.length >= maxHits) {
    return { allowed: false, retrySec: Math.max(10, Math.ceil((windowMs - (now - arr[0])) / 1000)) };
  }
  return { allowed: true };
}
function recordAuthHit(req: Request, bucket: string, windowMs = 10 * 60 * 1000) {
  const ip = (req.headers.get('cf-connecting-ip') || req.headers.get('x-forwarded-for') || 'unknown').split(',')[0].trim();
  const key = `${ip}::${bucket}`;
  const now = Date.now();
  const arr = (authActionTracker.get(key) || []).filter(ts => now - ts < windowMs);
  arr.push(now);
  authActionTracker.set(key, arr);
}

async function findAccountAcrossStores(sb: ReturnType<typeof createClient>, rawInput: string): Promise<
  | { kind: 'player'; id: string; accountCode: string; name: string; role: string }
  | { kind: 'viewer'; id: string; accountCode: string; name: string; role: 'viewer'; viewer: ViewerAccount }
  | null
> {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return null;

  // 1. Check Postgres players_public (exact account_code -> unique name -> unique phi_name)
  const { data: exactCode } = await sb
    .from('players_public')
    .select('id, account_code, name, role')
    .ilike('account_code', trimmed)
    .limit(1);
  if (exactCode && exactCode.length === 1) {
    const p = exactCode[0];
    return { kind: 'player', id: String(p.id), accountCode: String(p.account_code), name: String(p.name), role: String(p.role || 'player') };
  }

  const { data: byName } = await sb
    .from('players_public')
    .select('id, account_code, name, role')
    .ilike('name', trimmed)
    .limit(2);
  if (byName && byName.length === 1) {
    const p = byName[0];
    return { kind: 'player', id: String(p.id), accountCode: String(p.account_code), name: String(p.name), role: String(p.role || 'player') };
  }

  const { data: byPhi } = await sb
    .from('players_public')
    .select('id, account_code, name, role')
    .ilike('phi_name', trimmed)
    .limit(2);
  if (byPhi && byPhi.length === 1) {
    const p = byPhi[0];
    return { kind: 'player', id: String(p.id), accountCode: String(p.account_code), name: String(p.name), role: String(p.role || 'player') };
  }

  // 2. Check registered non-player viewer accounts
  const viewers = await loadViewerAccounts(sb);
  const lower = trimmed.toLowerCase();
  if (viewers[lower]) {
    const v = viewers[lower];
    return { kind: 'viewer', id: v.id, accountCode: v.accountCode, name: v.name, role: 'viewer', viewer: v };
  }
  const matchedByName = Object.values(viewers).filter(v => v.name.toLowerCase() === lower);
  if (matchedByName.length === 1) {
    const v = matchedByName[0];
    return { kind: 'viewer', id: v.id, accountCode: v.accountCode, name: v.name, role: 'viewer', viewer: v };
  }
  return null;
}

async function collectViewerUnlockedKeys(
  req: Request,
  sb: ReturnType<typeof createClient>,
  auth: Record<string, unknown> | null,
  jwtSecret: string
): Promise<{ unlockedKeys: Set<string>; wrappedKeys: Map<string, string> }> {
  const unlockedKeys = new Set<string>();
  const wrappedKeys = new Map<string, string>();
  // 1. Verify HS256 unlock/read tokens sent via X-Story-Tokens header (works even without login!)
  const rawTokens = (req.headers.get('x-story-tokens') || '').trim();
  if (rawTokens) {
    const parts = rawTokens.split(',').map(s => s.trim()).filter(Boolean).slice(0, 80);
    for (const tok of parts) {
      const payload = await verifyJwt(tok, jwtSecret);
      if (payload && payload.kind === 'story_unlock' && typeof payload.chapterId === 'string') {
        const av = typeof payload.answerVersion === 'string' ? payload.answerVersion : '';
        const k = `${payload.chapterId}::${av}`;
        unlockedKeys.add(k);
        if (typeof payload.wk === 'string' && payload.wk) wrappedKeys.set(k, payload.wk);
      } else if (payload && payload.kind === 'story_read' && typeof payload.chapterId === 'string') {
        unlockedKeys.add(`read::${payload.chapterId}`);
      }
    }
  }
  // 2. Merge persisted unlocks for logged-in player account
  if (auth?.playerId) {
    const allUnlocks = await loadStoryUnlocks(sb);
    const mine = allUnlocks[String(auth.playerId)] || [];
    for (const entry of mine) {
      const s = String(entry);
      if (s.startsWith('wk::')) {
        const parts = s.split('::');
        if (parts.length >= 4) {
          const k = `${parts[1]}::${parts[2]}`;
          unlockedKeys.add(k);
          wrappedKeys.set(k, parts.slice(3).join('::'));
        }
      } else {
        unlockedKeys.add(s);
      }
    }
  }
  return { unlockedKeys, wrappedKeys };
}

async function sanitizeStoryForViewer(
  chapters: StoryChapter[],
  unlockedKeys: Set<string>,
  wrappedKeys: Map<string, string>,
  jwtSecret: string
) {
  const byId = new Map<string, StoryChapter>();
  for (const ch of chapters) byId.set(ch.id, ch);

  // Identify cross-chapter exit gates (e.g. Clue 12 has gatesChapter: 2 -> must read Clue 12 to enter Chapter 2+)
  const chapterGateNodes = chapters.filter(c => Number.isFinite(c.gatesChapter) && (c.gatesChapter as number) >= 2);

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

    // Parents include explicit parentIds PLUS any chapter-level exit gate for earlier chapters
    const parentSet = new Set<string>(
      (ch.parentIds || [`anchor-${ch.round}`]).filter(pid => !pid.startsWith('anchor-') && byId.has(pid))
    );
    for (const gateCh of chapterGateNodes) {
      if (gateCh.id !== ch.id && (gateCh.gatesChapter as number) <= ch.round) {
        parentSet.add(gateCh.id);
      }
    }

    let blocker: { id: string; code: string; title: string; round: number; needAction: 'read' | 'puzzle' | 'sealed' } | null = null;

    for (const pid of parentSet) {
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
      const unlockKey = `${ch.id}::${av}`;
      const isSolved = unlockedKeys.has(unlockKey) && (!ch.encryptedGate || wrappedKeys.has(unlockKey));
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

  const items = [];
  for (const ch of chapters) {
    if (ch.lockMode === 'puzzle') totalPuzzleGates++;
    const st = evalNode(ch.id);
    if (st.puzzleSolved) solvedCount++;
    if (!nextGate && st.locked && st.lockReason === 'puzzle') {
      nextGate = { id: ch.id, code: ch.code, title: ch.title, round: ch.round };
    }

    let decryptedContent: string | null = null;
    if (!st.locked) {
      if (ch.encryptedGate) {
        const av = ch.answerVersion || '';
        const wk = wrappedKeys.get(`${ch.id}::${av}`);
        const aesKeyBytes = wk ? await unwrapAesKeyForServer(wk, jwtSecret) : null;
        if (aesKeyBytes) {
          try {
            decryptedContent = await decryptGateContent(ch.encryptedGate, aesKeyBytes);
          } catch {
            decryptedContent = null;
          }
        }
      } else {
        decryptedContent = ch.content;
      }
    }

    items.push({
      id: ch.id,
      round: ch.round,
      sortOrder: ch.sortOrder,
      parentIds: ch.parentIds || [`anchor-${ch.round}`],
      posX: ch.posX ?? null,
      posY: ch.posY ?? null,
      gatesChapter: ch.gatesChapter ?? null,
      glitchUi: Boolean(ch.glitchUi),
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
      content: decryptedContent,
      images: st.locked ? [] : (ch.images || []),
    });
  }

  const chapterGates: Record<number, { gateId: string; code: string; title: string; unlocked: boolean }> = {};
  for (const g of chapterGateNodes) {
    const st = evalNode(g.id);
    const targetCh = g.gatesChapter as number;
    chapterGates[targetCh] = {
      gateId: g.id,
      code: g.code,
      title: g.title,
      unlocked: !st.locked && st.isRead,
    };
  }

  return {
    totalCount: items.length,
    unlockedCount: items.filter(x => !x.locked).length,
    readCount: items.filter(x => x.isRead).length,
    totalPuzzleGates,
    solvedPuzzleGates: solvedCount,
    nextGate,
    chapterGates,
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
下方是一张按时间顺序动态抽取的 **多节点高清录像审阅图（>= 12 帧，4 列排布，顶部含时间轴与曲间间隔横幅）**：
- **紫色标注「启动」/「START」**：进入曲目启动页面（含曲师、谱师、画师、等级、曲绘与底部 tips）；
- **青色标注「游玩」/「PLAY」**：剔除暂停区间后的曲中随机打歌画面；
- **黄色标注「暂停」/「PAUSE」**：检出的候选曲中暂停画面；
- **橙色标注「暂停后」/「AFTER」**：暂停结束后约 3 秒的恢复对照画面（用于核对是否正常继续还是点击了重开）；
- **绿色标注「结算」/「RESULT」**：自动定位锁定的结算画面（含曲名、分数、ACC、课题总分等）。

【重要赛制说明（务必严格遵守，严禁误判！）】
- 本赛事同时接受「实拍手元（handcam）」与「设备内录屏元（screen_recording）」，无需任何防伪口令！纯内录屏元完全合法，绝不因未拍到手指而扣分。
- **R1 / R2（课题模式）**：三首课题曲连续一镜完成，结尾统一展示课题结算画面。
- **R3 / R4（普通模式连打新规）**：
  1. 三首曲目必须**连续录制完成**（顺序任意）；
  2. **曲间间隔 <= 90 秒**：从当前曲目**刚弹出结算画面**到下一首曲目**进入曲目启动页面**的间隔不得超过 90 秒；
  3. **R3 / R4 计分口径（极其重要！）**：普通模式 RKS **仅按 ACC (%) 计算**，不依赖普通模式总分（总分受连击影响且手填/OCR时经常为空或保留默认占位分 990000）。核对成绩时以 **ACC (%) 与曲名/难度** 为准，**绝不可仅因提交的普通模式总分是 990000 或与画面总分不同而判不符或拉高风险分！**
  4. **允许曲中暂停**：看到 Phigros 暂停界面（三个按钮）后选手点击继续并经过 3-2-1 倒计时接着打完属于**完全合法行为**，绝不要因为正常暂停而扣分或提高风险分！
  5. **「曲中重开」严格判定标准（必须同时满足两条才算重开，严禁误判！）**：
     - **条件 A**：画面中**必须明确出现了 Phigros 暂停页面的三个按钮**（屏幕正中横向排列的「返回 ← / 重开 ↻ / 继续 ▶」三个白色图标按钮，背景变暗模糊）；
     - **条件 B**：**且在出现这三个暂停按钮之后**，紧接着出现**重新进入该曲目启动加载页面**，或**分数归零（回到 0000000）/ 顶部进度条回退至开头 / Combo 清零重头开始打同一首曲子**。
     - **以下情况绝对不算重开（suspected_restart 必须填 false）**：
       * 画面中**没有出现**暂停页面的三个按钮（例如谱面自带黑屏、演出停顿、变速/慢速段、闪白、判定线静止、换曲过渡等）；
       * 出现了三个暂停按钮，但随后经过 3-2-1 倒计时恢复游玩且分数/进度接着暂停前继续推进（属于合法暂停恢复）。
  6. **区分「抽帧采样局限」与「作弊风险」（防误伤！）**：
     - 12–24 帧审阅图是浏览器端自动抽帧生成的，在竖屏/倒置手元、平板占比较小、或者切歌较快时，**抽帧漏掉 1–2 个中间结算页/启动页、或末帧刚好落到结束黑屏/收手机画面、或缩略图内数字较小偏模糊，属于抽帧器的技术局限，不是选手作弊迹象！**
     - R3/R4 选手已另外上传了高清单曲成绩结算截图。因此只要**全程游玩真实连贯、拍摄设备/环境/手部高度一致、无剪辑拼接、无三按钮暂停后重开、无同曲分数莫名回落、总时长符合三曲连打（约 5–14 分钟）且所有清晰可见的曲名与 ACC 均无矛盾**，即使有 1–2 个结算帧没被抽到或数字偏小看不清，也应果断判 **verdict = "pass"、风险分 10–20**（并在 reason 中客观写明哪几曲已直接核验即可），**不要因此打 35–45 分的 review！**

【本单提交信息与本地时间轴数据】
{CTX}

【核验标准】
1. is_valid_gameplay: 游玩帧是否确为有效的 Phigros 真实游玩录像？
2. recording_type: 实拍手元填 "handcam"，内录录屏填 "screen_recording"。
3. env_consistent: 全程画幅、界面风格、设备/拍摄环境与光照是否自然连贯一致？
4. result_matches_submission: 所有清晰可见的结算/选曲信息是否与提交无矛盾？（R3/R4 核对曲名与 ACC，忽略 990000 占位总分；若仅因抽帧漏拍个别结算页但可见部分均吻合且无矛盾，填 true 即可；仅当明确看到矛盾的 ACC/曲名/课题分时填 false）
5. inter_song_gaps_ok: 对 R3/R4 多曲连打，结合顶部横幅时间差与总时长（约 5–14 分钟且三曲自然推进），是否符合 <= 90 秒连续录制？（未发现超 90 秒证据且连贯正常填 true；R1/R2 填 null）
6. verified_pause_count: 你在画面中实际看到的、确有 Phigros 暂停三按钮界面出现的有效暂停次数（若候选暂停帧其实只是普通打歌慢速段而非三按钮暂停界面，请不要计入，填 0）。
7. suspected_restart: 严格按上方「必须同时满足条件 A（出现暂停三按钮）+ 条件 B（其后重新开始同一曲）」判定！未同时满足一律填 false！
8. suspected_edit: 是否有明显画面硬切、剪辑拼接或跨录像拼凑迹象？
9. risk_score (0-100) 与 verdict 标尺（严格校准，严禁滥打 25–45 分！）：
   - **5–18（"pass"）**：游玩真实连贯、环境一致、无剪辑、无三按钮重开、无同曲分数回落且可见曲目/ACC 无矛盾。常规合法录像请直接打 **5–15 分（pass）**（哪怕因自动抽帧局限漏拍 1–2 个结算页、竖屏小字看不清、或时间轴摘要缺失，只要无实质异常仍给 8–18 pass！）。
   - **21–60（"review"）**：仅在出现**明确实质疑点**时给出，例如：同一首曲子在录像中出现明显分数回落/疑似重打（如 65 万跌回 27 万）、清晰可见的结算 ACC 与提交相差 >0.15%、清晰可见的曲目与提交完全不符、总时长明显异常偏长(>18分钟)或偏短、或环境/机位出现可疑突变。
   - **61–100（"flag"）**：确认三按钮暂停后曲中重开、确认曲间间隔 > 90 秒、明显视频剪辑拼接、或结算 ACC/曲目确凿造假。

严格只输出纯 JSON：
{
  "is_valid_gameplay": true,
  "recording_type": "handcam",
  "env_consistent": true,
  "matches_baseline_player": null,
  "result_matches_submission": true,
  "inter_song_gaps_ok": true,
  "verified_pause_count": 0,
  "suspected_restart": false,
  "suspected_edit": false,
  "risk_score": 10,
  "verdict": "pass",
  "reason": "一句话中文结论",
  "detailed_findings": "逐节点核验说明（启动页、曲中游玩、三按钮暂停与恢复核查、曲间间隔与结算分核对）"
}`;

// Quality floor strictly >= gemini-3.8-flash (highest Gemini models first)
const GEMINI_HIGH_TIER_CASCADE = [
  'gemini-4-hydrogen',
  'gemini-3.8-flash',
  'gemini-3-flash-preview',
  'gemini-2.5-pro',
];

function splitApiKeys(...rawVals: Array<string | undefined>): string[] {
  const out: string[] = [];
  for (const raw of rawVals) {
    if (!raw) continue;
    for (const part of raw.split(/[,;\s]+/)) {
      const k = part.trim();
      if (k && !out.includes(k)) out.push(k);
    }
  }
  return out;
}

function detectVisionProtocol(baseUrl: string): 'vertex_express' | 'google_native' | 'openai' {
  const low = baseUrl.toLowerCase();
  if (low.includes('aiplatform.googleapis.com')) return 'vertex_express';
  if (low.includes('generativelanguage.googleapis.com') && !low.includes('/openai')) return 'google_native';
  return 'openai';
}

function parseImageDataUrl(input: string): { mimeType: string; base64: string; dataUrl: string } {
  const s = String(input || '').trim();
  const m = s.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s);
  if (m) return { mimeType: m[1], base64: m[2], dataUrl: s };
  return { mimeType: 'image/jpeg', base64: s, dataUrl: `data:image/jpeg;base64,${s}` };
}

async function callSingleVisionEndpoint(
  baseUrl: string,
  apiKey: string,
  model: string,
  prompt: string,
  img: { mimeType: string; base64: string; dataUrl: string },
  opts: { temperature: number; maxTokens: number; structured: boolean }
): Promise<{ ok: boolean; status: number; text: string; error: string }> {
  const proto = detectVisionProtocol(baseUrl);
  const base = baseUrl.replace(/\/+$/, '');

  if (proto === 'vertex_express' || proto === 'google_native') {
    const endpointUrl = proto === 'vertex_express'
      ? (base.includes('/publishers/google/models') ? `${base}/${model}:generateContent` : `${base}/v1/publishers/google/models/${model}:generateContent`)
      : (base.includes('/models') ? `${base}/${model}:generateContent` : `${base}/v1beta/models/${model}:generateContent`);

    const generationConfig: Record<string, unknown> = {
      temperature: opts.temperature,
      maxOutputTokens: opts.maxTokens,
    };
    if (opts.structured) generationConfig.responseMimeType = 'application/json';

    const res = await fetch(endpointUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        contents: [{
          role: 'user',
          parts: [
            { text: prompt },
            { inlineData: { mimeType: img.mimeType, data: img.base64 } },
          ],
        }],
        generationConfig,
      }),
    });
    if (!res.ok) {
      const errTxt = await res.text().catch(() => '');
      return { ok: false, status: res.status, text: '', error: errTxt.slice(0, 240) };
    }
    const j = await res.json();
    const parts = j?.candidates?.[0]?.content?.parts || [];
    const text = parts.map((p: { text?: string }) => p.text || '').join('').trim();
    return { ok: Boolean(text), status: res.status, text, error: text ? '' : 'empty candidates' };
  }

  // OpenAI-compatible /chat/completions (supports Gemini OpenAI compat, local free CLI proxy tunnel, relays)
  const reqBody: Record<string, unknown> = {
    model,
    temperature: opts.temperature,
    max_tokens: opts.maxTokens,
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: prompt },
        { type: 'image_url', image_url: { url: img.dataUrl } },
      ],
    }],
  };
  if (opts.structured) {
    reqBody.response_format = { type: 'json_object' };
    if (/gemini/i.test(model)) reqBody.reasoning_effort = 'low';
  }
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(reqBody) });
  if (!res.ok) {
    const errTxt = await res.text().catch(() => '');
    return { ok: false, status: res.status, text: '', error: errTxt.slice(0, 240) };
  }
  const j = await res.json();
  const text = String(j?.choices?.[0]?.message?.content || '').trim();
  return { ok: Boolean(text), status: res.status, text, error: text ? '' : 'empty choices' };
}

/**
 * Unified multi-protocol Vision caller with:
 *   1. Vertex AI Express / Google AI Studio Native / OpenAI-compatible auto-detection
 *   2. Multi-key rotation (VISION_API_KEYS / comma-separated VISION_API_KEY) on 429/403/402
 *   3. Automatic failover to VISION_BACKUP_BASE_URL (e.g. free local Gemini CLI proxy tunnel)
 *   4. Strict >= gemini-3.8-flash Gemini model cascade
 */
async function callVisionModel(params: {
  prompt: string;
  imageDataUrl: string;
  preferredModel?: string;
  temperature?: number;
  maxTokens?: number;
}): Promise<{ ok: true; model: string; text: string } | { ok: false; status: number; error: string }> {
  const primaryUrl = (Deno.env.get('VISION_BASE_URL') || 'https://generativelanguage.googleapis.com/v1beta/openai').replace(/\/+$/, '');
  const primaryKeys = splitApiKeys(Deno.env.get('VISION_API_KEY'), Deno.env.get('VISION_API_KEYS'));
  const backupUrl = (Deno.env.get('VISION_BACKUP_BASE_URL') || '').trim().replace(/\/+$/, '');
  const backupKeys = splitApiKeys(Deno.env.get('VISION_BACKUP_API_KEY'));
  const backupModel = (Deno.env.get('VISION_BACKUP_MODEL') || 'gemini-3.8-flash').trim();

  const pref = (params.preferredModel || Deno.env.get('VISION_MODEL') || 'gemini-3.8-flash').trim();
  const buildModels = (first: string, url: string) => {
    const list = [first].filter(Boolean);
    if (url.toLowerCase().includes('googleapis.com') || /gemini/i.test(first)) {
      for (const m of GEMINI_HIGH_TIER_CASCADE) {
        if (!list.includes(m)) list.push(m);
      }
    }
    return list;
  };

  const endpoints: Array<{ url: string; keys: string[]; models: string[] }> = [];
  if (primaryUrl && (primaryKeys.length > 0 || !primaryUrl.includes('googleapis.com'))) {
    endpoints.push({ url: primaryUrl, keys: primaryKeys.length ? primaryKeys : [''], models: buildModels(pref, primaryUrl) });
  }
  if (backupUrl) {
    endpoints.push({ url: backupUrl, keys: backupKeys.length ? backupKeys : [''], models: buildModels(backupModel, backupUrl) });
  }
  if (!endpoints.length) {
    return { ok: false, status: 500, error: '后端尚未配置 VISION_API_KEY（或 VISION_BACKUP_BASE_URL），请联系主办方在 Supabase Secrets 中配置' };
  }

  const img = parseImageDataUrl(params.imageDataUrl);
  const temperature = params.temperature ?? 0.1;
  const maxTokens = params.maxTokens ?? 4096;
  let lastStatus = 502;
  let lastErr = '所有视觉模型通道均未返回有效结果';

  for (const ep of endpoints) {
    for (const key of ep.keys) {
      for (const m of ep.models) {
        try {
          let r = await callSingleVisionEndpoint(ep.url, key, m, params.prompt, img, { temperature, maxTokens, structured: true });
          if (!r.ok && r.status === 400) {
            r = await callSingleVisionEndpoint(ep.url, key, m, params.prompt, img, { temperature, maxTokens, structured: false });
          }
          if (r.ok && r.text) {
            return { ok: true, model: m, text: r.text };
          }
          lastStatus = r.status || 502;
          lastErr = `(${m} HTTP ${r.status}): ${r.error}`;
          // Key quota/auth exhausted -> immediately rotate to next key or backup endpoint!
          if ([401, 402, 403, 429].includes(r.status)) break;
        } catch (err) {
          lastStatus = 502;
          lastErr = `(${m}): ${err instanceof Error ? err.message : String(err)}`;
        }
      }
    }
  }
  return { ok: false, status: lastStatus, error: lastErr };
}

async function runHandcamSheetAi(
  sheetBase64: string,
  ctxObj: Record<string, unknown>,
  initialRks: number,
  round: number,
  durationSec: number | null,
  timelineReport: Record<string, unknown> | null = null
) {
  const primaryModel = Deno.env.get('GRADER_VISION_MODEL') || Deno.env.get('VISION_MODEL') || 'gemini-4-hydrogen';
  const fullCtx = timelineReport ? { ...ctxObj, timeline_report: timelineReport } : ctxObj;
  const prompt = HANDCAM_AUDIT_PROMPT.replace('{CTX}', JSON.stringify(fullCtx, null, 2));

  const callRes = await callVisionModel({
    prompt,
    imageDataUrl: `data:image/jpeg;base64,${sheetBase64}`,
    preferredModel: primaryModel,
    temperature: 0.1,
    maxTokens: 4096,
  });
  if (!callRes.ok) return null;

  const raw = callRes.text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const a = raw.indexOf('{');
  const b = raw.lastIndexOf('}');
  try {
    const report = JSON.parse(a !== -1 && b > a ? raw.slice(a, b + 1) : raw);
    if (!report || typeof report !== 'object' || !['pass', 'review', 'flag'].includes(String(report.verdict || ''))) {
      return null;
    }
    report.risk_score = Math.max(0, Math.min(100, Math.round(Number(report.risk_score ?? 12))));
    if (report.verdict === 'pass' && report.risk_score > 20) {
      report.risk_score = 18;
    }
    if (timelineReport) {
      report.timeline_report = timelineReport;
    }

    // Deterministic R3/R4 rule guard: >90s inter-song gap violation (with +6s coarse-scan jitter grace);
    // NOTE: mid-song restart MUST be confirmed visually by AI Vision (3 pause buttons + restart),
    // NEVER forced from crude pixel brightness heuristics!
    if (round >= 3 && timelineReport && typeof timelineReport === 'object') {
      const gaps = Array.isArray((timelineReport as { gaps?: unknown[] }).gaps)
        ? ((timelineReport as { gaps: Array<{ fromSong?: number; toSong?: number; gapSec?: number; ok?: boolean }> }).gaps)
        : [];
      const hardBadGaps = gaps.filter(g => g && Number(g.gapSec || 0) > 96);
      const softBadGaps = gaps.filter(g => g && Number(g.gapSec || 0) > 90 && Number(g.gapSec || 0) <= 96);
      if (hardBadGaps.length > 0) {
        report.inter_song_gaps_ok = false;
        report.risk_score = Math.max(Number(report.risk_score || 0), 68);
        report.verdict = 'flag';
        const gapDesc = hardBadGaps.map(g => `曲${g.fromSong}→曲${g.toSong}间隔 ${g.gapSec}s`).join('、');
        report.reason = `${report.reason || ''}（✕ R${round} 曲间间隔超 90 秒：${gapDesc}，违反连续录制规则）`;
      } else if (softBadGaps.length > 0 && report.inter_song_gaps_ok === false) {
        report.risk_score = Math.max(Number(report.risk_score || 0), 28);
        if (report.verdict === 'pass') report.verdict = 'review';
        const gapDesc = softBadGaps.map(g => `曲${g.fromSong}→曲${g.toSong}约 ${g.gapSec}s`).join('、');
        report.reason = `${report.reason || ''}（⚠ R${round} 曲间间隔接近 90 秒上限：${gapDesc}，建议核对）`;
      }
    }
    if (round >= 3 && report.suspected_restart === true) {
      report.risk_score = Math.max(Number(report.risk_score || 0), 62);
      if (report.verdict === 'pass') report.verdict = 'review';
    }

    const charts = (ctxObj.charts_submitted as Array<{ single_rks?: number }>) || [];
    const maxSingle = Math.max(0, ...charts.map(c => Number(c.single_rks || 0)));
    const spike = maxSingle - initialRks;
    if (initialRks > 0 && spike >= 1.65) {
      report.risk_score = Math.max(Number(report.risk_score || 0), 30);
      if (report.verdict === 'pass') report.verdict = 'review';
      report.reason = `${report.reason || ''}（⚡ 异常暴走提醒：单曲 rks ${maxSingle.toFixed(2)} 显著高于参考 rks ${initialRks.toFixed(2)}（+${spike.toFixed(2)}），建议抽看核验）`;
    } else if (initialRks > 0 && spike >= 1.25) {
      report.reason = `${report.reason || ''}（注：单曲 rks ${maxSingle.toFixed(2)} 表现亮眼，高于参考 rks ${initialRks.toFixed(2)}）`;
    }
    if (round <= 2 && durationSec !== null && durationSec > 0 && durationSec < 180) {
      report.risk_score = Math.max(Number(report.risk_score || 0), 55);
      if (report.verdict === 'pass') report.verdict = 'review';
      report.reason = `${report.reason || ''}（⚠ 课题三曲录像仅 ${Math.round(durationSec)} 秒，时长偏短）`;
    } else if (round >= 3 && charts.length >= 3 && durationSec !== null && durationSec > 0 && durationSec < 200) {
      report.risk_score = Math.max(Number(report.risk_score || 0), 55);
      if (report.verdict === 'pass') report.verdict = 'review';
      report.reason = `${report.reason || ''}（⚠ R${round} 三曲连续录像仅 ${Math.round(durationSec)} 秒，时长偏短）`;
    }
    return report;
  } catch {
    return null;
  }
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
  const body = b64u(enc.encode(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + 86400 * 90 })));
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
  if (/^admin-manual:\/\//i.test(raw)) {
    return { provider: 'admin_manual', bvid: null, url: raw, code: null };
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
      const [{ chapters, isDefault }, { unlockedKeys, wrappedKeys }] = await Promise.all([
        loadStoryChapters(sb),
        collectViewerUnlockedKeys(req, sb, auth, jwtSecret),
      ]);
      const sanitized = await sanitizeStoryForViewer(chapters, unlockedKeys, wrappedKeys, jwtSecret);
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

      const [{ chapters }, { unlockedKeys, wrappedKeys }] = await Promise.all([
        loadStoryChapters(sb),
        collectViewerUnlockedKeys(req, sb, auth, jwtSecret),
      ]);
      const pre = await sanitizeStoryForViewer(chapters, unlockedKeys, wrappedKeys, jwtSecret);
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

      const sanitized = await sanitizeStoryForViewer(chapters, unlockedKeys, wrappedKeys, jwtSecret);
      return jsonResp({
        ok: true,
        chapterId: target.id,
        readToken,
        ...sanitized,
      });
    }

    // ------------------------------------------------------------------
    // POST /story/unlock — Server-Side Puzzle Gate Verification
    // Supports PBKDF2-HMAC-SHA512 (310,000 iter) + AES-256-GCM zero-plaintext gates!
    // ------------------------------------------------------------------
    if (req.method === 'POST' && route === '/story/unlock') {
      const auth = await getAuthUser();
      const body = await req.json().catch(() => ({}));
      const chapterId = String(body.chapterId || '').trim();
      const rawAnswer = String(body.answer || '');
      if (!chapterId || !rawAnswer.trim()) {
        return jsonResp({ ok: false, error: '请输入解密密钥' }, 400);
      }

      const rl = checkUnlockRateLimit(req, chapterId);
      if (!rl.allowed) {
        return jsonResp({
          ok: false,
          error: `尝试次数过多，加密终端已进入保护冷却（请 ${rl.retrySec} 秒后再试）`,
        }, 429);
      }

      const [{ chapters }, { unlockedKeys, wrappedKeys }] = await Promise.all([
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
      const pre = await sanitizeStoryForViewer(chapters, unlockedKeys, wrappedKeys, jwtSecret);
      const targetView = pre.chapters.find(c => c.id === chapterId);
      if (targetView?.lockReason === 'prerequisite' && targetView.blockedBy) {
        const verb = targetView.blockedBy.needAction === 'puzzle' ? '解开' : '阅读完';
        return jsonResp({
          ok: false,
          error: `请先${verb}前置节点「${targetView.blockedBy.code} · ${targetView.blockedBy.title}」`,
        }, 403);
      }

      const normInput = normalizeStoryAnswer(rawAnswer, Boolean(target.caseSensitive));
      let matched = false;
      let wrappedKey: string | undefined;

      if (target.encryptedGate) {
        const gate = target.encryptedGate;
        const { aesKeyBytes, verifyHashHex } = await deriveGateMaterial(normInput, gate.salt, gate.iter);
        if (constantTimeEqual(verifyHashHex, gate.verifyHash)) {
          try {
            // Double-check AES-256-GCM authenticated tag decryption
            await decryptGateContent(gate, aesKeyBytes);
            wrappedKey = await wrapAesKeyForServer(aesKeyBytes, jwtSecret);
            matched = true;
          } catch {
            matched = false;
          }
        }
      } else {
        matched = (target.acceptedAnswers || []).some(expected => {
          const normExp = normalizeStoryAnswer(expected, Boolean(target.caseSensitive));
          return normExp.length > 0 && constantTimeEqual(normInput, normExp);
        });
      }

      if (!matched) {
        recordUnlockFailure(req, chapterId);
        await new Promise(r => setTimeout(r, 650));
        return jsonResp({ ok: false, error: '密钥验证未通过，相位校准失败。请核对线索后重试。' }, 403);
      }

      const av = target.answerVersion || await computeAnswerVersion(target.acceptedAnswers || [], Boolean(target.caseSensitive), target.encryptedGate);
      const unlockKey = `${target.id}::${av}`;
      unlockedKeys.add(unlockKey);
      if (wrappedKey) wrappedKeys.set(unlockKey, wrappedKey);

      // Persist unlock for logged-in player account (cross-device sync)
      if (auth?.playerId) {
        const allUnlocks = await loadStoryUnlocks(sb);
        const pid = String(auth.playerId);
        const set = new Set(allUnlocks[pid] || []);
        set.add(wrappedKey ? `wk::${unlockKey}::${wrappedKey}` : unlockKey);
        allUnlocks[pid] = [...set];
        await saveStoryUnlocks(sb, allUnlocks);
      }

      // Issue HS256 signed unlock token (cannot be forged in F12!)
      const tokenPayload: Record<string, unknown> = {
        kind: 'story_unlock',
        chapterId: target.id,
        answerVersion: av,
      };
      if (wrappedKey) tokenPayload.wk = wrappedKey;
      const unlockToken = await signJwt(tokenPayload, jwtSecret);

      const sanitized = await sanitizeStoryForViewer(chapters, unlockedKeys, wrappedKeys, jwtSecret);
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
          const cid = s.startsWith('wk::') ? s.split('::')[1] : s.split('::')[0];
          unlockStats[cid] = (unlockStats[cid] || 0) + 1;
        }
      }
      const adminChapters = chapters.map(c => ({
        ...c,
        hasEncryptedGate: Boolean(c.encryptedGate),
        encryptedGate: undefined,
      }));
      return jsonResp({ ok: true, isDefault, chapters: adminChapters, unlockStats });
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
    // POST /register — Self-registration for Non-Player (Viewer) Accounts
    // Cannot submit scores; full access to live scoreboard + Story Archive
    // ------------------------------------------------------------------
    if (req.method === 'POST' && route === '/register') {
      const rl = checkAuthRateLimit(req, 'register', 8, 30 * 60 * 1000);
      if (!rl.allowed) {
        return jsonResp({ error: `注册过于频繁，请 ${rl.retrySec} 秒后再试` }, 429);
      }
      const body = await req.json().catch(() => ({}));
      const rawCode = String(body.accountCode || '').trim();
      const rawName = String(body.name || rawCode).trim();
      const password = String(body.password || '');
      const secQ = String(body.securityQuestion || '').trim();
      const secA = String(body.securityAnswer || '').trim();

      if (!/^[a-zA-Z0-9_-]{2,24}$/.test(rawCode)) {
        return jsonResp({ error: '账号名须为 2–24 位英文字母、数字、下划线或连字符' }, 400);
      }
      if (!rawName || rawName.length > 24) {
        return jsonResp({ error: '显示昵称须为 1–24 个字符' }, 400);
      }
      if (password.length < 4 || password.length > 72) {
        return jsonResp({ error: '登录密码须为 4–72 位字符' }, 400);
      }
      if ((secQ && !secA) || (!secQ && secA)) {
        return jsonResp({ error: '若设置密保问题，请同时填写问题与答案' }, 400);
      }
      if (secQ.length > 100 || secA.length > 100) {
        return jsonResp({ error: '密保问题与答案均不能超过 100 个字符' }, 400);
      }

      const lower = rawCode.toLowerCase();
      if (lower === 'admin' || /^[a-j][1-3]$/.test(lower)) {
        return jsonResp({ error: '该账号名为赛事保留编号，请更换其他账号名' }, 409);
      }

      // Check collision with Postgres players/admin
      const { data: conflictPlayer } = await sb
        .from('players_public')
        .select('id')
        .ilike('account_code', rawCode)
        .limit(1);
      if (conflictPlayer && conflictPlayer.length > 0) {
        return jsonResp({ error: '该账号名已被选手占用，请更换其他账号名' }, 409);
      }

      const viewers = await loadViewerAccounts(sb);
      if (viewers[lower]) {
        return jsonResp({ error: '该账号名已被注册，请直接登录或更换账号名' }, 409);
      }

      recordAuthHit(req, 'register', 30 * 60 * 1000);
      const { salt, hash } = await hashSecretPbkdf2(password);
      const nowIso = new Date().toISOString();
      const rand = bytesToHex(crypto.getRandomValues(new Uint8Array(4)));
      const viewer: ViewerAccount = {
        id: `viewer-${lower.replace(/[^a-z0-9]/g, '').slice(0, 12) || 'u'}-${rand}`,
        accountCode: rawCode,
        accountCodeLower: lower,
        name: rawName,
        role: 'viewer',
        passwordSalt: salt,
        passwordHash: hash,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      viewers[lower] = viewer;
      await saveViewerAccounts(sb, viewers);

      let hasSecurityQuestion = false;
      if (secQ && secA) {
        const sqAll = await loadSecurityQuestions(sb);
        const normAns = normalizeStoryAnswer(secA, false);
        const ansHashed = await hashSecretPbkdf2(normAns);
        sqAll[viewer.id] = {
          accountId: viewer.id,
          accountCode: viewer.accountCode,
          question: secQ,
          answerSalt: ansHashed.salt,
          answerHash: ansHashed.hash,
          updatedAt: nowIso,
        };
        await saveSecurityQuestions(sb, sqAll);
        hasSecurityQuestion = true;
      }

      const token = await signJwt({
        playerId: viewer.id,
        accountCode: viewer.accountCode,
        name: viewer.name,
        teamId: null,
        role: 'viewer',
      }, jwtSecret);

      return jsonResp({
        ok: true,
        token,
        user: {
          id: viewer.id,
          account_code: viewer.accountCode,
          name: viewer.name,
          team_id: null,
          role: 'viewer',
          must_change_password: false,
          has_security_question: hasSecurityQuestion,
          security_question: hasSecurityQuestion ? secQ : '',
        },
      });
    }

    // ------------------------------------------------------------------
    // POST /login — Player, Admin, AND Non-Player (Viewer) Account Login
    // ------------------------------------------------------------------
    if (req.method === 'POST' && route === '/login') {
      const { accountCode, password } = await req.json();
      if (!accountCode || !password) return jsonResp({ error: '请输入账号与密码' }, 400);

      const rawInput = String(accountCode).trim();
      const rawPwd = String(password);

      // 1. Try Postgres players/admin first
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
        p_password: rawPwd.trim(),
      });
      if (!error && data && data.length > 0) {
        const user = data[0];
        const sqAll = await loadSecurityQuestions(sb);
        const sq = sqAll[String(user.id)] || null;
        const token = await signJwt({
          playerId: user.id,
          accountCode: user.account_code,
          name: user.name,
          teamId: user.team_id,
          role: user.role,
        }, jwtSecret);
        return jsonResp({
          token,
          user: {
            ...user,
            has_security_question: Boolean(sq),
            security_question: sq?.question || '',
          },
        });
      }

      // 2. Fallback: Check registered non-player (viewer) accounts
      const viewers = await loadViewerAccounts(sb);
      const lower = rawInput.toLowerCase();
      let viewer: ViewerAccount | null = viewers[lower] || null;
      if (!viewer) {
        const byVName = Object.values(viewers).filter(v => v.name.toLowerCase() === lower);
        if (byVName.length === 1) viewer = byVName[0];
      }
      if (viewer) {
        const okPwd = await verifySecretPbkdf2(rawPwd, viewer.passwordSalt, viewer.passwordHash)
          || (rawPwd !== rawPwd.trim() && await verifySecretPbkdf2(rawPwd.trim(), viewer.passwordSalt, viewer.passwordHash));
        if (okPwd) {
          const sqAll = await loadSecurityQuestions(sb);
          const sq = sqAll[viewer.id] || null;
          const token = await signJwt({
            playerId: viewer.id,
            accountCode: viewer.accountCode,
            name: viewer.name,
            teamId: null,
            role: 'viewer',
          }, jwtSecret);
          return jsonResp({
            token,
            user: {
              id: viewer.id,
              account_code: viewer.accountCode,
              name: viewer.name,
              team_id: null,
              role: 'viewer',
              must_change_password: false,
              has_security_question: Boolean(sq),
              security_question: sq?.question || '',
            },
          });
        }
      }

      return jsonResp({ error: '账号或密码错误' }, 401);
    }

    // ------------------------------------------------------------------
    // POST /change-password — Self password update (Player, Admin & Viewer)
    // ------------------------------------------------------------------
    if (req.method === 'POST' && route === '/change-password') {
      const auth = await getAuthUser();
      if (!auth) return jsonResp({ error: '请先登录' }, 401);
      const { newPassword } = await req.json();
      const pwd = String(newPassword || '');
      if (pwd.length < 4 || pwd.length > 72) {
        return jsonResp({ error: '新密码须为 4–72 位字符' }, 400);
      }

      if (auth.role === 'viewer') {
        const viewers = await loadViewerAccounts(sb);
        const key = String(auth.accountCode || '').toLowerCase();
        const viewer = viewers[key] || Object.values(viewers).find(v => v.id === String(auth.playerId));
        if (!viewer) return jsonResp({ error: '未找到非选手账号记录' }, 404);
        const { salt, hash } = await hashSecretPbkdf2(pwd);
        viewer.passwordSalt = salt;
        viewer.passwordHash = hash;
        viewer.updatedAt = new Date().toISOString();
        viewers[viewer.accountCodeLower] = viewer;
        await saveViewerAccounts(sb, viewers);
        return jsonResp({ ok: true });
      }

      const { error } = await sb.rpc('set_player_password', {
        p_player_id: String(auth.playerId),
        p_new_password: pwd,
        p_must_change: false,
      });
      if (error) return jsonResp({ error: error.message }, 500);
      return jsonResp({ ok: true });
    }

    // ------------------------------------------------------------------
    // GET /auth/me-security & POST /auth/security-question
    // Any logged-in account (player / viewer / admin) can set or update their security question
    // ------------------------------------------------------------------
    if (req.method === 'GET' && route === '/auth/me-security') {
      const auth = await getAuthUser();
      if (!auth) return jsonResp({ error: '请先登录' }, 401);
      const sqAll = await loadSecurityQuestions(sb);
      const sq = sqAll[String(auth.playerId)] || null;
      return jsonResp({
        ok: true,
        hasSecurityQuestion: Boolean(sq),
        question: sq?.question || '',
      });
    }

    if (req.method === 'POST' && route === '/auth/security-question') {
      const auth = await getAuthUser();
      if (!auth) return jsonResp({ error: '请先登录' }, 401);
      const body = await req.json().catch(() => ({}));
      const question = String(body.question || '').trim();
      const answer = String(body.answer || '').trim();
      if (question.length < 2 || question.length > 100) {
        return jsonResp({ error: '密保问题长度须为 2–100 个字符' }, 400);
      }
      if (answer.length < 1 || answer.length > 100) {
        return jsonResp({ error: '请输入密保答案（1–100 个字符）' }, 400);
      }

      const sqAll = await loadSecurityQuestions(sb);
      const normAns = normalizeStoryAnswer(answer, false);
      const hashed = await hashSecretPbkdf2(normAns);
      sqAll[String(auth.playerId)] = {
        accountId: String(auth.playerId),
        accountCode: String(auth.accountCode || ''),
        question,
        answerSalt: hashed.salt,
        answerHash: hashed.hash,
        updatedAt: new Date().toISOString(),
      };
      await saveSecurityQuestions(sb, sqAll);
      return jsonResp({ ok: true, hasSecurityQuestion: true, question });
    }

    // ------------------------------------------------------------------
    // POST /auth/lookup-security-question — Step 1 of Self-Service Password Reset
    // ------------------------------------------------------------------
    if (req.method === 'POST' && route === '/auth/lookup-security-question') {
      const rl = checkAuthRateLimit(req, 'sq-lookup', 20, 10 * 60 * 1000);
      if (!rl.allowed) {
        return jsonResp({ error: `查询过于频繁，请 ${rl.retrySec} 秒后再试` }, 429);
      }
      recordAuthHit(req, 'sq-lookup', 10 * 60 * 1000);
      const body = await req.json().catch(() => ({}));
      const rawInput = String(body.accountCode || '').trim();
      if (!rawInput) return jsonResp({ error: '请输入要找回的账号名或昵称' }, 400);

      const acc = await findAccountAcrossStores(sb, rawInput);
      if (!acc) {
        return jsonResp({ error: '未找到该账号，请检查账号名或昵称是否正确' }, 404);
      }
      const sqAll = await loadSecurityQuestions(sb);
      const sq = sqAll[acc.id];
      if (!sq) {
        return jsonResp({ error: '该账号尚未设置密保问题，无法自助找回。若为参赛选手请联系赛事管理员重置密码。' }, 400);
      }
      return jsonResp({
        ok: true,
        accountCode: acc.accountCode,
        name: acc.name,
        role: acc.role,
        question: sq.question,
      });
    }

    // ------------------------------------------------------------------
    // POST /auth/reset-password — Step 2 of Self-Service Password Reset via Security Question
    // ------------------------------------------------------------------
    if (req.method === 'POST' && route === '/auth/reset-password') {
      const rl = checkAuthRateLimit(req, 'pwd-reset', 6, 10 * 60 * 1000);
      if (!rl.allowed) {
        return jsonResp({ error: `密保验证失败次数过多，已暂时锁定（请 ${rl.retrySec} 秒后再试）` }, 429);
      }
      const body = await req.json().catch(() => ({}));
      const rawInput = String(body.accountCode || '').trim();
      const rawAnswer = String(body.securityAnswer || '').trim();
      const newPassword = String(body.newPassword || '');
      if (!rawInput || !rawAnswer) {
        return jsonResp({ error: '请填写账号名与密保答案' }, 400);
      }
      if (newPassword.length < 4 || newPassword.length > 72) {
        return jsonResp({ error: '新密码须为 4–72 位字符' }, 400);
      }

      const acc = await findAccountAcrossStores(sb, rawInput);
      if (!acc) {
        recordAuthHit(req, 'pwd-reset', 10 * 60 * 1000);
        await new Promise(r => setTimeout(r, 550));
        return jsonResp({ error: '账号不存在或密保答案不正确' }, 403);
      }
      const sqAll = await loadSecurityQuestions(sb);
      const sq = sqAll[acc.id];
      if (!sq) {
        return jsonResp({ error: '该账号尚未设置密保问题，请联系赛事管理员重置' }, 400);
      }

      const normAns = normalizeStoryAnswer(rawAnswer, false);
      const matched = await verifySecretPbkdf2(normAns, sq.answerSalt, sq.answerHash);
      if (!matched) {
        recordAuthHit(req, 'pwd-reset', 10 * 60 * 1000);
        await new Promise(r => setTimeout(r, 550));
        return jsonResp({ error: '密保答案不正确，请核对后重试' }, 403);
      }

      if (acc.kind === 'viewer') {
        const viewers = await loadViewerAccounts(sb);
        const targetV = viewers[acc.viewer.accountCodeLower];
        if (!targetV) return jsonResp({ error: '非选手账号不存在' }, 404);
        const { salt, hash } = await hashSecretPbkdf2(newPassword);
        targetV.passwordSalt = salt;
        targetV.passwordHash = hash;
        targetV.updatedAt = new Date().toISOString();
        viewers[targetV.accountCodeLower] = targetV;
        await saveViewerAccounts(sb, viewers);
      } else {
        const { error } = await sb.rpc('set_player_password', {
          p_player_id: acc.id,
          p_new_password: newPassword,
          p_must_change: false,
        });
        if (error) return jsonResp({ error: `密码重置失败：${error.message}` }, 500);
      }

      return jsonResp({ ok: true, accountCode: acc.accountCode, name: acc.name });
    }

    // ------------------------------------------------------------------
    // POST /auth/refresh — Silently renew a valid JWT for another 90 days
    // ------------------------------------------------------------------
    if (req.method === 'POST' && route === '/auth/refresh') {
      const auth = await getAuthUser();
      if (!auth) return jsonResp({ error: '登录状态已过期，请重新登录' }, 401);
      const token = await signJwt({
        playerId: auth.playerId,
        accountCode: auth.accountCode,
        name: auth.name,
        teamId: auth.teamId ?? null,
        role: auth.role,
      }, jwtSecret);
      return jsonResp({ ok: true, token });
    }

    // ------------------------------------------------------------------
    // POST /recognize — Server-side Vision API recognition (rate-limited!)
    // ------------------------------------------------------------------
    if (req.method === 'POST' && route === '/recognize') {
      const auth = await getAuthUser();
      if (!auth) {
        const hadToken = Boolean((req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim());
        return jsonResp({ error: hadToken ? '登录状态已过期，请重新登录后再上传识别成绩图' : '请先登录后再上传识别成绩图' }, 401);
      }
      if (auth.role === 'viewer') return jsonResp({ error: '非选手账号（观测员）仅可观赛与阅读完整剧情，无法提交比赛成绩' }, 403);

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

      const preferredModel = Deno.env.get('VISION_MODEL') || 'gemini-3.8-flash';
      const callRes = await callVisionModel({
        prompt: PHIGROS_VISION_PROMPT,
        imageDataUrl: String(imageDataUrl),
        preferredModel,
        temperature: 0.05,
        maxTokens: 4096,
      });
      if (!callRes.ok) {
        return jsonResp({ error: `Vision API 调用失败: ${callRes.error}` }, callRes.status === 500 ? 500 : 502);
      }

      const cleaned = callRes.text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
      const s = cleaned.indexOf('{');
      const e = cleaned.lastIndexOf('}');
      let parsed;
      try {
        parsed = JSON.parse(s !== -1 && e > s ? cleaned.slice(s, e + 1) : cleaned);
      } catch (parseErr) {
        return jsonResp({
          error: `模型输出 JSON 解析失败 (${callRes.model}): ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`
        }, 502);
      }
      return jsonResp({ ok: true, model: callRes.model, result: parsed });
    }

    // ------------------------------------------------------------------
    // POST /submit — Player submits recognized score + screenshot + handcam link
    // ------------------------------------------------------------------
    if (req.method === 'POST' && route === '/submit') {
      const auth = await getAuthUser();
      if (!auth) {
        const hadToken = Boolean((req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim());
        return jsonResp({ error: hadToken ? '登录状态已过期，请重新登录后提交成绩' : '请先登录' }, 401);
      }
      if (auth.role === 'viewer') return jsonResp({ error: '非选手账号（观测员）仅可观赛与阅读完整剧情，无法提交比赛成绩' }, 403);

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

      // Upload score screenshot(s) to Supabase Storage if provided (supports 1 shared screenshot for R1/R2 OR up to 3 per-song screenshots for R3/R4)
      const uploadedImgCache = new Map<string, string | null>();
      const uploadScoreImage = async (rawDataUrl: unknown, suffix: string): Promise<string | null> => {
        const str = String(rawDataUrl || '').trim();
        if (!str.startsWith('data:image/')) return null;
        if (uploadedImgCache.has(str)) return uploadedImgCache.get(str) || null;
        let url: string | null = null;
        const match = str.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
        if (match) {
          try {
            const mime = match[1];
            const ext = mime.includes('png') ? 'png' : 'jpg';
            const bytes = Uint8Array.from(atob(match[2]), c => c.charCodeAt(0));
            const filePath = `r${round}/${playerRow.id}-${Date.now()}-${suffix}.${ext}`;
            const up = await sb.storage.from('score-screenshots').upload(filePath, bytes, { contentType: mime, upsert: true });
            if (!up.error) {
              url = sb.storage.from('score-screenshots').getPublicUrl(filePath).data.publicUrl;
            }
          } catch (_) {}
        }
        uploadedImgCache.set(str, url);
        return url;
      };
      const fallbackScreenshotUrl = await uploadScoreImage(body.imageDataUrl, 'main');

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
      // In Course Mode (R1/R2) AND Continuous 3-Song Mode (R3/R4), submitting a full 3-song run cleanly replaces the player's old run in this round
      if (items.length === 3 && existingPlayerSubs.length > 0) {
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

        const itemScreenshotUrl = (await uploadScoreImage(it.imageDataUrl, `s${i + 1}`)) || fallbackScreenshotUrl;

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
          screenshot_url: itemScreenshotUrl,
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

      // Instant AI Handcam Grading if player attached browser-extracted multi-node (>=12 frame) contact sheet!
      let instantGraded = false;
      const sheetB64 = String(body.contactSheetBase64 || '').trim();
      const timelineReport = (body.timelineReport && typeof body.timelineReport === 'object') ? body.timelineReport as Record<string, unknown> : null;
      if (sheetB64 && sheetB64.length < 2_800_000) {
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
            mode: round <= 2 ? '课题模式(三曲连打)' : '普通模式(三曲连续录制 · 曲间间隔<=90s · 允许暂停 · 禁止曲中重开)',
            player: `${playerRow.account_code || ''} ${playerRow.name}`,
            player_initial_rks: Number(playerRow.initial_rks || 0),
            video_duration_seconds: durSec,
            charts_submitted: rowsToInsert.map(r => ({
              song: r.song, difficulty: r.difficulty, constant: r.constant,
              score: (round >= 3 && r.score === 990000 && Math.abs(Number(r.acc) * 100 - 99.0) > 0.02) ? null : r.score,
              acc_pct: Number((r.acc * 100).toFixed(2)), single_rks: r.single_rks,
              course_total_score: r.course_total_score,
            })),
          },
          Number(playerRow.initial_rks || 0),
          round,
          durSec,
          timelineReport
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
        } else if (sheetUrl || timelineReport) {
          for (const row of rowsToInsert) {
            Object.assign(row, {
              ...(sheetUrl ? { contact_sheet_url: sheetUrl } : {}),
              ...(timelineReport ? { ai_report: { timeline_report: timelineReport, reason: '已保存多节点审阅图与时间轴数据，等待 AI 核验或人工确认' } } : {}),
            });
          }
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
      if (auth.role === 'viewer') return jsonResp({ error: '非选手账号（观测员）无法操作成绩记录' }, 403);

      const body = await req.json();
      const sheetB64 = String(body.contactSheetBase64 || '').trim();
      if (!sheetB64 || sheetB64.length > 2_800_000) return jsonResp({ error: '缺少有效的多节点审阅图数据（或图片体积超限）' }, 400);
      const timelineReport = (body.timelineReport && typeof body.timelineReport === 'object') ? body.timelineReport as Record<string, unknown> : null;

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
          mode: Number(targetSub.round) <= 2 ? '课题模式(三曲连打)' : '普通模式(三曲连续录制 · 曲间间隔<=90s · 允许暂停 · 禁止曲中重开)',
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
        durSec,
        timelineReport
      );
      if (!aiReport) return jsonResp({ error: 'AI 模型批阅调用失败，请检查 VISION_API_KEY / Vertex AI / 备用代理配置' }, 502);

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
      if (auth.role === 'viewer') return jsonResp({ error: '非选手账号（观测员）无法修改比赛成绩' }, 403);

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
      if (auth.role === 'viewer') return jsonResp({ error: '非选手账号（观测员）无法删除比赛成绩' }, 403);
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
        if (!sheetB64 || sheetB64.length > 2_800_000) return jsonResp({ error: '缺少有效的多节点审阅图数据' }, 400);
        const timelineReport = (body.timelineReport && typeof body.timelineReport === 'object') ? body.timelineReport as Record<string, unknown> : null;
        const { data: targetSub } = await sb
          .from('submissions')
          .select('*, players:players_public(id, account_code, name, initial_rks)')
          .eq('id', body.submissionId)
          .single();
        if (!targetSub) return jsonResp({ error: '记录不存在' }, 404);

        // Find all sibling songs sharing the same (player_id, round, handcam_url) so 1 grading updates all 3 songs!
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
            mode: Number(targetSub.round) <= 2 ? '课题模式(三曲连打)' : '普通模式(三曲连续录制 · 曲间间隔<=90s · 允许暂停 · 禁止曲中重开)',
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
          durSec,
          timelineReport
        );
        if (!aiReport) return jsonResp({ error: 'AI 模型批阅调用失败，请检查 VISION_API_KEY / Vertex AI / 备用代理配置' }, 502);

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

      if (action === 'admin_add_scores') {
        const round = Number(body.round);
        const rDef = ROUND_DEFS[round];
        if (!rDef) return jsonResp({ error: '无效轮次（仅支持 R1–R4）' }, 400);

        const targetPlayerId = String(body.playerId || '').trim();
        if (!targetPlayerId) return jsonResp({ error: '请选择要录入成绩的选手' }, 400);

        const { data: playerRow } = await sb
          .from('players')
          .select('id, account_code, team_id, name, initial_rks')
          .eq('id', targetPlayerId)
          .single();
        if (!playerRow || !playerRow.team_id) {
          return jsonResp({ error: '未找到该选手或未分配参赛小组' }, 400);
        }

        const rawItems = Array.isArray(body.items) ? body.items : [];
        if (!rawItems.length) return jsonResp({ error: '请至少填写 1 首有效曲目成绩' }, 400);
        if (rawItems.length > 3) return jsonResp({ error: '单次最多录入 3 首曲目' }, 400);

        const allowedDiffs = new Set(['EZ', 'HD', 'IN', 'AT']);
        const norm = (v: string) => String(v || '').toLowerCase().replace(/\s+/g, '');
        const dedupIncoming = new Map<string, Record<string, unknown>>();
        for (const it of rawItems) {
          const sName = String(it?.song || '').trim();
          const sDiff = String(it?.difficulty || 'IN').toUpperCase();
          const sConst = Number(it?.constant || 0);
          if (!sName || !allowedDiffs.has(sDiff) || !Number.isFinite(sConst) || sConst <= 0) continue;
          const k = `${norm(sName)}::${sDiff}`;
          dedupIncoming.set(k, it);
        }
        const items = [...dedupIncoming.values()].slice(0, 3);
        if (!items.length) return jsonResp({ error: '请检查曲名、难度（EZ/HD/IN/AT）与定数（需大于 0）' }, 400);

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

        const replaceExisting = Boolean(body.replaceExisting);
        const existingPlayerSubs = (teamSubs || []).filter(s => s.player_id === playerRow.id);
        const incomingKeySet = new Set(items.map(it => `${norm(String(it.song || ''))}::${String(it.difficulty || 'IN').toUpperCase()}`));
        const replaceIdSet = new Set<string>();
        for (const ex of existingPlayerSubs) {
          const exKey = `${norm(ex.song)}::${String(ex.difficulty || 'IN').toUpperCase()}`;
          if (replaceExisting || incomingKeySet.has(exKey)) replaceIdSet.add(ex.id);
        }
        const remainingOldCount = existingPlayerSubs.filter(ex => !replaceIdSet.has(ex.id)).length;
        if (remainingOldCount + items.length > 3) {
          return jsonResp({
            error: `该选手 R${round} 已有 ${existingPlayerSubs.length} 首成绩，本次新增 ${items.length} 首后将超过 3 首上限；请勾选「覆盖该选手本轮全部已有成绩」或先删除旧记录`,
          }, 400);
        }

        const rawHandcam = String(body.handcamRaw || '').trim();
        const handcam = rawHandcam ? parseHandcamInput(rawHandcam, String(body.handcamCode || '').trim()) : {
          provider: 'admin_manual',
          bvid: null,
          url: `admin-manual://r${round}-${playerRow.id}-${Date.now()}`,
          code: null,
        };
        if (handcam.provider === 'bilibili' && !handcam.bvid && handcam.url && /b23\.tv/i.test(handcam.url)) {
          const resolvedBv = await resolveB23ShortLink(handcam.url);
          if (resolvedBv) {
            handcam.bvid = resolvedBv;
            handcam.url = `https://www.bilibili.com/video/${resolvedBv}`;
          }
        }
        if (!handcam.url) {
          handcam.provider = 'admin_manual';
          handcam.url = `admin-manual://r${round}-${playerRow.id}-${Date.now()}`;
        }

        const requestedStatus = String(body.handcamStatus || 'verified');
        const handcamStatus = ['verified', 'pending'].includes(requestedStatus) ? requestedStatus : 'verified';
        const note = String(body.note || '').trim().slice(0, 200);
        const nowIso = new Date().toISOString();

        // Pre-parse scores to optionally compute course total
        const parsedScores: Array<number | null> = [];
        const rowsToInsert = [];
        for (let i = 0; i < items.length; i++) {
          const it = items[i];
          const song = String(it.song || '').trim();
          const difficulty = String(it.difficulty || 'IN').toUpperCase();
          const constant = Number(Number(it.constant).toFixed(1));

          let score: number | null = it.score !== null && it.score !== undefined && it.score !== '' ? Math.round(Number(it.score)) : null;
          let acc01 = 0;
          if (rDef.mode === 'course') {
            if (score !== null && Number.isFinite(score) && score >= 0) {
              score = Math.min(1000000, Math.max(0, score));
              acc01 = score / 1000000;
            } else {
              const rawAcc = Number(it.acc || 0);
              acc01 = Math.min(1, Math.max(0, rawAcc > 1.0001 ? rawAcc / 100 : rawAcc));
              score = Math.round(acc01 * 1000000);
            }
          } else {
            const rawAcc = Number(it.acc ?? 0);
            if (Number.isFinite(rawAcc) && rawAcc > 0) {
              acc01 = Math.min(1, Math.max(0, rawAcc > 1.0001 ? rawAcc / 100 : rawAcc));
            } else if (score !== null && Number.isFinite(score) && score > 0) {
              acc01 = Math.min(1, Math.max(0, score / 1000000));
            }
            if (score !== null && Number.isFinite(score)) {
              score = Math.min(1000000, Math.max(0, score));
            } else {
              score = null;
            }
          }
          parsedScores.push(score);

          const singleRks = calcSingleRks(acc01, constant, playerRow.id, {
            round,
            song,
            difficulty,
            roundPools: cfg?.round_pools || null,
          });

          const isFixed = fixedCharts.some((fc: { song: string; difficulty?: string }) =>
            norm(fc.song) === norm(song) && (!fc.difficulty || fc.difficulty.toUpperCase() === difficulty)
          );
          const explicitSlot = it.slotType === 'fixed' || it.slotType === 'selfPick' ? String(it.slotType) : null;
          const slotType = explicitSlot || (isFixed ? 'fixed' : 'selfPick');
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
              warnings.push(`禁止本人重复自选：「${song}」已在前轮（${rs}）作为自选曲打过`);
            }
          }
          const dupOther = (teamSubs || []).find(s => s.player_id !== playerRow.id && norm(s.song) === norm(song));
          if (dupOther) {
            warnings.push(`组内重复曲目：「${song}」已由队友提交`);
          }

          rowsToInsert.push({
            id: `sub-adm-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`,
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
            course_total_score: null as number | null,
            course_badge: rDef.mode === 'course' && body.courseBadge ? String(body.courseBadge).trim().slice(0, 20) : null,
            course_order: rDef.mode === 'course' ? (i + 1) : null,
            judgments: {},
            math_verified: true,
            screenshot_url: null,
            handcam_raw: rawHandcam || `管理员手动录入${note ? `：${note}` : ''}`,
            handcam_provider: handcam.provider,
            handcam_bvid: handcam.bvid,
            handcam_url: handcam.url,
            handcam_code: handcam.code,
            handcam_status: handcamStatus,
            ai_risk_score: handcamStatus === 'verified' ? 0 : null,
            ai_verdict: handcamStatus === 'verified' ? 'pass' : null,
            ai_report: handcamStatus === 'verified'
              ? {
                  is_valid_gameplay: true,
                  recording_type: 'admin_manual',
                  env_consistent: true,
                  result_matches_submission: true,
                  suspected_edit: false,
                  risk_score: 0,
                  verdict: 'pass',
                  reason: note ? `管理员手动录入：${note}` : '管理员后台手动录入成绩（已人工确认）',
                }
              : null,
            graded_at: handcamStatus === 'verified' ? nowIso : null,
            warnings,
          });
        }

        if (rDef.mode === 'course') {
          const sumScore = parsedScores.reduce((acc, v) => acc + (v || 0), 0);
          const explicitTotal = body.courseTotalScore ? Math.round(Number(body.courseTotalScore)) : null;
          const finalTotal = explicitTotal || (rowsToInsert.length === 3 ? sumScore : null);
          for (const row of rowsToInsert) row.course_total_score = finalTotal;
        }

        if (replaceIdSet.size > 0) {
          await sb.from('submissions').delete().in('id', [...replaceIdSet]);
        }

        const { data: inserted, error: insErr } = await sb.from('submissions').insert(rowsToInsert).select();
        if (insErr) return jsonResp({ error: insErr.message }, 500);
        return jsonResp({ ok: true, count: inserted?.length || 0, replaced: replaceIdSet.size, submissions: inserted });
      }

      return jsonResp({ error: `未知管理动作: ${action}` }, 400);
    }

    // ------------------------------------------------------------------
    // Local / Cloud AI Handcam Grader Endpoints (secured by X-Grader-Secret or Admin JWT)
    // ------------------------------------------------------------------
    if (route.startsWith('/grader/')) {
      const provided = (req.headers.get('x-grader-secret') || '').trim();
      const expected = graderSecret.trim();
      let authorized = Boolean(expected && provided && provided === expected);
      if (!authorized) {
        const auth = await getAuthUser();
        if (auth && auth.role === 'admin') authorized = true;
      }
      if (!authorized) {
        return jsonResp({ error: '无效的 GRADER_SECRET（或缺少管理员登录凭证）' }, 403);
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

        const updatePatch: Record<string, unknown> = {
          handcam_status: status,
          ai_risk_score: Number(body.riskScore ?? 50),
          ai_verdict: String(body.verdict || 'review'),
          ai_report: body.report || {},
          graded_at: new Date().toISOString(),
        };
        if (sheetUrl) {
          updatePatch.contact_sheet_url = sheetUrl;
        }

        const { error } = await sb.from('submissions').update(updatePatch).in('id', ids);

        if (error) return jsonResp({ error: error.message }, 500);
        return jsonResp({ ok: true, updated: ids.length, contactSheetUrl: sheetUrl, status });
      }
    }

    return jsonResp({ error: 'Not Found' }, 404);
  } catch (err) {
    return jsonResp({ error: err instanceof Error ? err.message : String(err) }, 500);
  }
});
