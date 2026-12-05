-- ============================================================================
-- Re：幻律杯 (MIRAGE RHYTHM CUP) — Cloudflare D1 (SQLite) 数据库架构与 30 人正式名单
-- 方案 A：自定义域名 + Cloudflare Workers + D1（¥0、免绑卡、永不休眠、国内微信秒开）
-- 执行命令：npx wrangler d1 execute remrc-db --remote --file=./schema.sql
-- ============================================================================

CREATE TABLE IF NOT EXISTS tournament_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  is_demo INTEGER NOT NULL DEFAULT 0,
  demo_notice TEXT NOT NULL DEFAULT '',
  active_round INTEGER NOT NULL DEFAULT 1,
  round_pools TEXT NOT NULL DEFAULT '{}',
  anti_cheat_tokens TEXT NOT NULL DEFAULT '{"1":"ReMRC-R1","2":"ReMRC-R2","3":"ReMRC-R3","4":"ReMRC-R4"}',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS teams (
  id TEXT PRIMARY KEY,
  tag TEXT NOT NULL,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS players (
  id TEXT PRIMARY KEY,
  account_code TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  phi_name TEXT,
  team_id TEXT REFERENCES teams(id) ON DELETE SET NULL,
  role TEXT NOT NULL DEFAULT 'player',
  initial_rks REAL NOT NULL DEFAULT 15.50,
  password_hash TEXT NOT NULL,
  must_change_password INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS submissions (
  id TEXT PRIMARY KEY,
  round INTEGER NOT NULL,
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  mode TEXT NOT NULL,
  slot_type TEXT NOT NULL DEFAULT 'fixed',
  song_id TEXT,
  song TEXT NOT NULL,
  difficulty TEXT NOT NULL,
  constant REAL NOT NULL,
  score INTEGER,
  acc REAL NOT NULL,
  single_rks REAL NOT NULL,
  course_total_score INTEGER,
  course_badge TEXT,
  course_order INTEGER,
  judgments TEXT NOT NULL DEFAULT '{}',
  math_verified INTEGER NOT NULL DEFAULT 0,
  screenshot_url TEXT,
  handcam_raw TEXT,
  handcam_provider TEXT,
  handcam_bvid TEXT,
  handcam_url TEXT,
  handcam_code TEXT,
  handcam_status TEXT NOT NULL DEFAULT 'pending',
  ai_risk_score INTEGER,
  ai_verdict TEXT,
  ai_report TEXT,
  contact_sheet_url TEXT,
  warnings TEXT NOT NULL DEFAULT '[]',
  submitted_at TEXT NOT NULL DEFAULT (datetime('now')),
  graded_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_sub_round_team ON submissions(round, team_id);
CREATE INDEX IF NOT EXISTS idx_sub_hc_status ON submissions(handcam_status);
CREATE INDEX IF NOT EXISTS idx_sub_player ON submissions(player_id);

-- 免绑卡图片存储表（存压缩后的成绩图 & AI 九宫格图，通过 /api/media/:id + Cloudflare CDN 边缘缓存输出）
CREATE TABLE IF NOT EXISTS media (
  id TEXT PRIMARY KEY,
  mime_type TEXT NOT NULL,
  data_b64 TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS rate_limits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  player_id TEXT NOT NULL,
  action TEXT NOT NULL DEFAULT 'recognize',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rl_lookup ON rate_limits(player_id, action, created_at);

-- 初始赛事配置
INSERT OR IGNORE INTO tournament_config (id, is_demo, demo_notice, active_round, round_pools) VALUES (1, 0, '', 1, '{"1": {"round": 1, "mode": "course", "multiplier": 11, "selfPickMinDiff": 16.1, "fixedCharts": [{"slot": 1, "songId": "Spasmodic.姜米條", "song": "Spasmodic", "difficulty": "IN", "constant": 15.5}, {"slot": 2, "songId": "ChronosCollapseLaCampanella.SunsetRay", "song": "Chronos Collapse - La Campanella", "difficulty": "IN", "constant": 16.3}, {"slot": 3, "songId": "Retribution.nm-y&Kry.exe", "song": "Retribution", "difficulty": "IN", "constant": 16.2}, {"slot": 4, "songId": "Igallta.Se-U-Ra", "song": "Igallta", "difficulty": "IN", "constant": 16.1}, {"slot": 5, "songId": "Rrhar''il.TeamGrimoire", "song": "Rrhar''il", "difficulty": "IN", "constant": 16.1}, {"slot": 6, "songId": "Non-MelodicRagez(MUGEdit).Normal1zer", "song": "Non-Melodic Ragez (MUG Edit)", "difficulty": "IN", "constant": 16.1}, {"slot": 7, "songId": "Credits.Frums", "song": "Credits", "difficulty": "AT", "constant": 15.8}, {"slot": 8, "songId": "DESTRUCTION321.Normal1zervs.BrokenNerdz", "song": "DESTRUCTION 3,2,1", "difficulty": "IN", "constant": 16.1}]}, "2": {"round": 2, "mode": "course", "multiplier": 13, "selfPickMinDiff": 16.1, "fixedCharts": []}, "3": {"round": 3, "mode": "normal", "multiplier": 15, "selfPickMinDiff": 16.1, "fixedCharts": []}, "4": {"round": 4, "mode": "normal", "multiplier": 17, "selfPickMinDiff": 16.1, "fixedCharts": []}}');

-- 10 个正式小组（A 组 ~ J 组）
INSERT INTO teams (id, tag, name, sort_order) VALUES ('team-a', 'A组', 'A 组', 1) ON CONFLICT(id) DO UPDATE SET tag=excluded.tag, name=excluded.name, sort_order=excluded.sort_order;
INSERT INTO teams (id, tag, name, sort_order) VALUES ('team-b', 'B组', 'B 组', 2) ON CONFLICT(id) DO UPDATE SET tag=excluded.tag, name=excluded.name, sort_order=excluded.sort_order;
INSERT INTO teams (id, tag, name, sort_order) VALUES ('team-c', 'C组', 'C 组', 3) ON CONFLICT(id) DO UPDATE SET tag=excluded.tag, name=excluded.name, sort_order=excluded.sort_order;
INSERT INTO teams (id, tag, name, sort_order) VALUES ('team-d', 'D组', 'D 组', 4) ON CONFLICT(id) DO UPDATE SET tag=excluded.tag, name=excluded.name, sort_order=excluded.sort_order;
INSERT INTO teams (id, tag, name, sort_order) VALUES ('team-e', 'E组', 'E 组', 5) ON CONFLICT(id) DO UPDATE SET tag=excluded.tag, name=excluded.name, sort_order=excluded.sort_order;
INSERT INTO teams (id, tag, name, sort_order) VALUES ('team-f', 'F组', 'F 组', 6) ON CONFLICT(id) DO UPDATE SET tag=excluded.tag, name=excluded.name, sort_order=excluded.sort_order;
INSERT INTO teams (id, tag, name, sort_order) VALUES ('team-g', 'G组', 'G 组', 7) ON CONFLICT(id) DO UPDATE SET tag=excluded.tag, name=excluded.name, sort_order=excluded.sort_order;
INSERT INTO teams (id, tag, name, sort_order) VALUES ('team-h', 'H组', 'H 组', 8) ON CONFLICT(id) DO UPDATE SET tag=excluded.tag, name=excluded.name, sort_order=excluded.sort_order;
INSERT INTO teams (id, tag, name, sort_order) VALUES ('team-i', 'I组', 'I 组', 9) ON CONFLICT(id) DO UPDATE SET tag=excluded.tag, name=excluded.name, sort_order=excluded.sort_order;
INSERT INTO teams (id, tag, name, sort_order) VALUES ('team-j', 'J组', 'J 组', 10) ON CONFLICT(id) DO UPDATE SET tag=excluded.tag, name=excluded.name, sort_order=excluded.sort_order;

-- 管理员账号（默认 ADMIN / remrc2026，首次登录会自动升级为 PBKDF2 加密哈希，请立即改密！）
INSERT OR IGNORE INTO players (id, account_code, name, phi_name, team_id, role, initial_rks, password_hash, must_change_password) VALUES ('admin-1', 'ADMIN', '赛事主办方', 'ADMIN', NULL, 'admin', 0.00, 'plain:remrc2026', 1);

-- 30 名正式选手账号（A1~J3，初始密码 phi2026，首次登录自动升级 PBKDF2，或管理员后台一键随机重置导出 CSV）
INSERT INTO players (id, account_code, name, phi_name, team_id, role, initial_rks, password_hash, must_change_password) VALUES ('p-a1', 'A1', 'Hybird', 'HybirdQwQ', 'team-a', 'player', 16.85, 'plain:phi2026', 1) ON CONFLICT(id) DO UPDATE SET account_code=excluded.account_code, name=excluded.name, phi_name=excluded.phi_name, team_id=excluded.team_id, initial_rks=excluded.initial_rks;
INSERT INTO players (id, account_code, name, phi_name, team_id, role, initial_rks, password_hash, must_change_password) VALUES ('p-a2', 'A2', '鸢依', '鸢依', 'team-a', 'player', 16.30, 'plain:phi2026', 1) ON CONFLICT(id) DO UPDATE SET account_code=excluded.account_code, name=excluded.name, phi_name=excluded.phi_name, team_id=excluded.team_id, initial_rks=excluded.initial_rks;
INSERT INTO players (id, account_code, name, phi_name, team_id, role, initial_rks, password_hash, must_change_password) VALUES ('p-a3', 'A3', 'Sara萱', 'Earthjade', 'team-a', 'player', 15.76, 'plain:phi2026', 1) ON CONFLICT(id) DO UPDATE SET account_code=excluded.account_code, name=excluded.name, phi_name=excluded.phi_name, team_id=excluded.team_id, initial_rks=excluded.initial_rks;
INSERT INTO players (id, account_code, name, phi_name, team_id, role, initial_rks, password_hash, must_change_password) VALUES ('p-b1', 'B1', 'Sakura.', 'Sakura.', 'team-b', 'player', 17.00, 'plain:phi2026', 1) ON CONFLICT(id) DO UPDATE SET account_code=excluded.account_code, name=excluded.name, phi_name=excluded.phi_name, team_id=excluded.team_id, initial_rks=excluded.initial_rks;
INSERT INTO players (id, account_code, name, phi_name, team_id, role, initial_rks, password_hash, must_change_password) VALUES ('p-b2', 'B2', 'wliaowlyu', '云销雨霁彩彻区明', 'team-b', 'player', 16.02, 'plain:phi2026', 1) ON CONFLICT(id) DO UPDATE SET account_code=excluded.account_code, name=excluded.name, phi_name=excluded.phi_name, team_id=excluded.team_id, initial_rks=excluded.initial_rks;
INSERT INTO players (id, account_code, name, phi_name, team_id, role, initial_rks, password_hash, must_change_password) VALUES ('p-b3', 'B3', 'Φ', 'timber', 'team-b', 'player', 15.88, 'plain:phi2026', 1) ON CONFLICT(id) DO UPDATE SET account_code=excluded.account_code, name=excluded.name, phi_name=excluded.phi_name, team_id=excluded.team_id, initial_rks=excluded.initial_rks;
INSERT INTO players (id, account_code, name, phi_name, team_id, role, initial_rks, password_hash, must_change_password) VALUES ('p-c1', 'C1', 'Azurite Theorem', 'AzuriteThm', 'team-c', 'player', 17.22, 'plain:phi2026', 1) ON CONFLICT(id) DO UPDATE SET account_code=excluded.account_code, name=excluded.name, phi_name=excluded.phi_name, team_id=excluded.team_id, initial_rks=excluded.initial_rks;
INSERT INTO players (id, account_code, name, phi_name, team_id, role, initial_rks, password_hash, must_change_password) VALUES ('p-c2', 'C2', 'juliajohn', 'Ito-juliajohn', 'team-c', 'player', 16.13, 'plain:phi2026', 1) ON CONFLICT(id) DO UPDATE SET account_code=excluded.account_code, name=excluded.name, phi_name=excluded.phi_name, team_id=excluded.team_id, initial_rks=excluded.initial_rks;
INSERT INTO players (id, account_code, name, phi_name, team_id, role, initial_rks, password_hash, must_change_password) VALUES ('p-c3', 'C3', '飘逸.茆', '飘逸.茆', 'team-c', 'player', 15.54, 'plain:phi2026', 1) ON CONFLICT(id) DO UPDATE SET account_code=excluded.account_code, name=excluded.name, phi_name=excluded.phi_name, team_id=excluded.team_id, initial_rks=excluded.initial_rks;
INSERT INTO players (id, account_code, name, phi_name, team_id, role, initial_rks, password_hash, must_change_password) VALUES ('p-d1', 'D1', '只上忠', 'OmЁЯтозà', 'team-d', 'player', 17.02, 'plain:phi2026', 1) ON CONFLICT(id) DO UPDATE SET account_code=excluded.account_code, name=excluded.name, phi_name=excluded.phi_name, team_id=excluded.team_id, initial_rks=excluded.initial_rks;
INSERT INTO players (id, account_code, name, phi_name, team_id, role, initial_rks, password_hash, must_change_password) VALUES ('p-d2', 'D2', 'Dream_weavers', 'Dream_weavers', 'team-d', 'player', 16.03, 'plain:phi2026', 1) ON CONFLICT(id) DO UPDATE SET account_code=excluded.account_code, name=excluded.name, phi_name=excluded.phi_name, team_id=excluded.team_id, initial_rks=excluded.initial_rks;
INSERT INTO players (id, account_code, name, phi_name, team_id, role, initial_rks, password_hash, must_change_password) VALUES ('p-d3', 'D3', 'mcshzc', 'mcshzc', 'team-d', 'player', 15.77, 'plain:phi2026', 1) ON CONFLICT(id) DO UPDATE SET account_code=excluded.account_code, name=excluded.name, phi_name=excluded.phi_name, team_id=excluded.team_id, initial_rks=excluded.initial_rks;
INSERT INTO players (id, account_code, name, phi_name, team_id, role, initial_rks, password_hash, must_change_password) VALUES ('p-e1', 'E1', 'ly07-', 'ly07-', 'team-e', 'player', 17.14, 'plain:phi2026', 1) ON CONFLICT(id) DO UPDATE SET account_code=excluded.account_code, name=excluded.name, phi_name=excluded.phi_name, team_id=excluded.team_id, initial_rks=excluded.initial_rks;
INSERT INTO players (id, account_code, name, phi_name, team_id, role, initial_rks, password_hash, must_change_password) VALUES ('p-e2', 'E2', 'XCHF_1924a', '夏草复合体_HF', 'team-e', 'player', 16.07, 'plain:phi2026', 1) ON CONFLICT(id) DO UPDATE SET account_code=excluded.account_code, name=excluded.name, phi_name=excluded.phi_name, team_id=excluded.team_id, initial_rks=excluded.initial_rks;
INSERT INTO players (id, account_code, name, phi_name, team_id, role, initial_rks, password_hash, must_change_password) VALUES ('p-e3', 'E3', '......', '......', 'team-e', 'player', 15.59, 'plain:phi2026', 1) ON CONFLICT(id) DO UPDATE SET account_code=excluded.account_code, name=excluded.name, phi_name=excluded.phi_name, team_id=excluded.team_id, initial_rks=excluded.initial_rks;
INSERT INTO players (id, account_code, name, phi_name, team_id, role, initial_rks, password_hash, must_change_password) VALUES ('p-f1', 'F1', '-ZerionX', '-ZerionX', 'team-f', 'player', 17.12, 'plain:phi2026', 1) ON CONFLICT(id) DO UPDATE SET account_code=excluded.account_code, name=excluded.name, phi_name=excluded.phi_name, team_id=excluded.team_id, initial_rks=excluded.initial_rks;
INSERT INTO players (id, account_code, name, phi_name, team_id, role, initial_rks, password_hash, must_change_password) VALUES ('p-f2', 'F2', '口-|-口', 'LuciferA53', 'team-f', 'player', 16.47, 'plain:phi2026', 1) ON CONFLICT(id) DO UPDATE SET account_code=excluded.account_code, name=excluded.name, phi_name=excluded.phi_name, team_id=excluded.team_id, initial_rks=excluded.initial_rks;
INSERT INTO players (id, account_code, name, phi_name, team_id, role, initial_rks, password_hash, must_change_password) VALUES ('p-f3', 'F3', '绾', 'minclover', 'team-f', 'player', 15.15, 'plain:phi2026', 1) ON CONFLICT(id) DO UPDATE SET account_code=excluded.account_code, name=excluded.name, phi_name=excluded.phi_name, team_id=excluded.team_id, initial_rks=excluded.initial_rks;
INSERT INTO players (id, account_code, name, phi_name, team_id, role, initial_rks, password_hash, must_change_password) VALUES ('p-g1', 'G1', '英吉喵', '英吉喵', 'team-g', 'player', 17.12, 'plain:phi2026', 1) ON CONFLICT(id) DO UPDATE SET account_code=excluded.account_code, name=excluded.name, phi_name=excluded.phi_name, team_id=excluded.team_id, initial_rks=excluded.initial_rks;
INSERT INTO players (id, account_code, name, phi_name, team_id, role, initial_rks, password_hash, must_change_password) VALUES ('p-g2', 'G2', 'Mvann.', 'Mvann.', 'team-g', 'player', 16.50, 'plain:phi2026', 1) ON CONFLICT(id) DO UPDATE SET account_code=excluded.account_code, name=excluded.name, phi_name=excluded.phi_name, team_id=excluded.team_id, initial_rks=excluded.initial_rks;
INSERT INTO players (id, account_code, name, phi_name, team_id, role, initial_rks, password_hash, must_change_password) VALUES ('p-g3', 'G3', '田宇垚', 'cyan cliff', 'team-g', 'player', 15.12, 'plain:phi2026', 1) ON CONFLICT(id) DO UPDATE SET account_code=excluded.account_code, name=excluded.name, phi_name=excluded.phi_name, team_id=excluded.team_id, initial_rks=excluded.initial_rks;
INSERT INTO players (id, account_code, name, phi_name, team_id, role, initial_rks, password_hash, must_change_password) VALUES ('p-h1', 'H1', '周悦航', 'AinoA', 'team-h', 'player', 17.23, 'plain:phi2026', 1) ON CONFLICT(id) DO UPDATE SET account_code=excluded.account_code, name=excluded.name, phi_name=excluded.phi_name, team_id=excluded.team_id, initial_rks=excluded.initial_rks;
INSERT INTO players (id, account_code, name, phi_name, team_id, role, initial_rks, password_hash, must_change_password) VALUES ('p-h2', 'H2', '孟原sans', 'Smy-110217', 'team-h', 'player', 16.70, 'plain:phi2026', 1) ON CONFLICT(id) DO UPDATE SET account_code=excluded.account_code, name=excluded.name, phi_name=excluded.phi_name, team_id=excluded.team_id, initial_rks=excluded.initial_rks;
INSERT INTO players (id, account_code, name, phi_name, team_id, role, initial_rks, password_hash, must_change_password) VALUES ('p-h3', 'H3', '白sir', 'bai', 'team-h', 'player', 14.48, 'plain:phi2026', 1) ON CONFLICT(id) DO UPDATE SET account_code=excluded.account_code, name=excluded.name, phi_name=excluded.phi_name, team_id=excluded.team_id, initial_rks=excluded.initial_rks;
INSERT INTO players (id, account_code, name, phi_name, team_id, role, initial_rks, password_hash, must_change_password) VALUES ('p-i1', 'I1', '彭彦哲', 'i love pyz qwq', 'team-i', 'player', 17.12, 'plain:phi2026', 1) ON CONFLICT(id) DO UPDATE SET account_code=excluded.account_code, name=excluded.name, phi_name=excluded.phi_name, team_id=excluded.team_id, initial_rks=excluded.initial_rks;
INSERT INTO players (id, account_code, name, phi_name, team_id, role, initial_rks, password_hash, must_change_password) VALUES ('p-i2', 'I2', 'undefined', 'Ito_你个松饼脑袋', 'team-i', 'player', 16.67, 'plain:phi2026', 1) ON CONFLICT(id) DO UPDATE SET account_code=excluded.account_code, name=excluded.name, phi_name=excluded.phi_name, team_id=excluded.team_id, initial_rks=excluded.initial_rks;
INSERT INTO players (id, account_code, name, phi_name, team_id, role, initial_rks, password_hash, must_change_password) VALUES ('p-i3', 'I3', '1s''', '1s''', 'team-i', 'player', 14.61, 'plain:phi2026', 1) ON CONFLICT(id) DO UPDATE SET account_code=excluded.account_code, name=excluded.name, phi_name=excluded.phi_name, team_id=excluded.team_id, initial_rks=excluded.initial_rks;
INSERT INTO players (id, account_code, name, phi_name, team_id, role, initial_rks, password_hash, must_change_password) VALUES ('p-j1', 'J1', 'henry_in_out', 'henry_in_out', 'team-j', 'player', 17.34, 'plain:phi2026', 1) ON CONFLICT(id) DO UPDATE SET account_code=excluded.account_code, name=excluded.name, phi_name=excluded.phi_name, team_id=excluded.team_id, initial_rks=excluded.initial_rks;
INSERT INTO players (id, account_code, name, phi_name, team_id, role, initial_rks, password_hash, must_change_password) VALUES ('p-j2', 'J2', 'zhy', '单刀一双掷', 'team-j', 'player', 16.73, 'plain:phi2026', 1) ON CONFLICT(id) DO UPDATE SET account_code=excluded.account_code, name=excluded.name, phi_name=excluded.phi_name, team_id=excluded.team_id, initial_rks=excluded.initial_rks;
INSERT INTO players (id, account_code, name, phi_name, team_id, role, initial_rks, password_hash, must_change_password) VALUES ('p-j3', 'J3', 'Φ行云流水wmy.', 'Φ行云流水wmy', 'team-j', 'player', 13.97, 'plain:phi2026', 1) ON CONFLICT(id) DO UPDATE SET account_code=excluded.account_code, name=excluded.name, phi_name=excluded.phi_name, team_id=excluded.team_id, initial_rks=excluded.initial_rks;
