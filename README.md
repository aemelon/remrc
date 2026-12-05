# Re：幻律杯（MIRAGE RHYTHM CUP）30 人自助成绩上传、手元核验与 AI 九宫格批阅平台

基于 **方案 B（GitHub Pages + Supabase，真正 ¥0 免域名）** 构建的 Phigros 30 人（10 组 × 3 人）团体赛实时赛况与手元核验系统。

---

## 核心功能

1. **30 名选手独立个人账号（`A1`~`J3` + `ADMIN`）**
   - 白名单账密体系（不依赖国内易被拦截的海外邮件验证码和第三方 OAuth），微信内置浏览器直接可用。
   - 权限严格隔离：选手只能上传和撤回**本人**成绩；管理员可在后台修改分组昵称、一键批量随机重置 30 人密码并导出 CSV 分发清单。
   - 浏览器本地演示默认账号：选手 `A1`~`J3` / `phi2026`，管理员 `ADMIN` / `remrc2026`。

2. **网站上传 Phigros 成绩图 + 关联手元录像（站内直看）**
   - 精准支持 **课题模式（R1 ×11 / R2 ×13，单曲分 ÷ 1,000,000）** 与 **普通模式（R3 ×15 / R4 ×17）**，内置 **329 首 Phigros 官方定数库** 与数学交叉验算。
   - 手元支持 **B 站 BV 号 / 链接**（网页弹窗直接内嵌官方播放器观看）以及 **123云盘 / 夸克网盘 / 百度网盘 / 阿里云盘** 链接（自动提取文本中的 `提取码`，一键复制与跳转）。
   - **关于 B 站可见性提醒**：B 站「仅自己可见」他人及 AI 均无法查看，请要求传 B 站的选手设为 **公开**；不想公开的选手请上传至 **123云盘 / 夸克网盘** 并附带提取码。

3. **本地低成本 FFmpeg 九宫格 + AI 手元批阅脚本（`grader/handcam_grader.py`）**
   - 自动拉取待核验提交（课题模式 3 首共用 1 条录像自动合并，只抽 1 次帧、只调 1 次 AI）。
   - `yt-dlp` 自动下载 B 站公开视频（限制 `≤720p`），`FFmpeg`（内置 `imageio-ffmpeg` 免配 PATH）抽取 9 帧拼成 1 张 `1800×1200` 高清九宫格图（开场口令 + 6 帧游玩过程 + 2 帧结尾结算）。
   - 多模态 AI（免费 Gemini 2.5 Flash / 智谱 `glm-4v-flash` / Qwen2.5-VL）自动比对：是否真实手元、开场防伪口令、环境一致性、与选手历史基准帧防代打比对、结尾结算分数吻合度，并输出 **风险分（0–100）** 与 **pass / review / flag** 裁决。
   - 自动上传九宫格审阅图并回写 Supabase，全网网页 **1 秒内实时刷新**核验徽章与审阅报告！

---

## 5 分钟免费上线指南（方案 B：¥0）

### 第一步：初始化 Supabase 云端后端（¥0）
1. 注册并新建一个免费 [Supabase](https://supabase.com) 项目（地区选 **Tokyo** 或 **Singapore**）。
2. 打开 **SQL Editor**，将 `supabase/schema.sql` 全文粘贴并点击 **Run**（自动建表、配置 RLS 权限、开启 Realtime、创建 10 组 30 人账号和管理员账号）。
3. 部署统一后端 Edge Function（负责安全登录、防前端篡改识图、防刷限流、AI 批阅回写）：
   ```bash
   npm i -g supabase
   supabase login
   supabase link --project-ref <你的项目ID>
   supabase secrets set JWT_SECRET="随机32位以上字符串" GRADER_SECRET="你的本地批阅密钥" VISION_API_KEY="你的免费Gemini或智谱Key" VISION_BASE_URL="https://generativelanguage.googleapis.com/v1beta/openai" VISION_MODEL="gemini-2.5-flash"
   supabase functions deploy api --no-verify-jwt
   ```
4. （防 7 天休眠）在 GitHub 仓库 **Settings → Secrets and variables → Actions → Variables** 新增变量 `SUPABASE_URL`，内置的 `.github/workflows/keepalive.yml` 会每天自动保活。

### 第二步：绑定前端并部署到 GitHub Pages（¥0）
1. 打开 `js/supabase-config.js`，填入你的 `url` 和 `anonKey`（公开只读密钥，安全可入库）。
2. 将本目录推送到 GitHub `main` 分支，在仓库 **Settings → Pages → Source** 选择 **GitHub Actions**。
3. 打开你的 GitHub Pages 网址，登录 `ADMIN` / `remrc2026` → 立即修改管理员密码 → 在「赛事管理台」配置 R1–R4 八首固定曲目与防伪口令 → 点击「批量随机重置 30 人密码并导出 CSV」分发给 30 位选手！

### 第三步：启动本地手元 AI 九宫格批阅脚本
1. 在网页「赛事管理台」点击「导出 `grader/config.json`」，保存到 `grader/config.json` 并填入 `grader_secret` 与你的免费 Vision API Key。
2. 安装依赖并运行：
   ```powershell
   cd grader
   pip install -r requirements.txt
   python handcam_grader.py --watch
   ```
   或者直接双击 `grader/start_grader.bat`。
   - 选手传 B 站 BV 号/链接时，脚本会自动下载并批阅回写；
   - 选手传云盘链接时，脚本会在终端提示你把云盘文件下载保存为 `grader/videos/<账号>_R<轮次>.mp4` 后自动接管抽九宫格与 AI 批阅！
