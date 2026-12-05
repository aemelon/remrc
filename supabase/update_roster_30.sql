-- ============================================================================
-- Re：幻律杯 (MIRAGE RHYTHM CUP) — 30 人正式分组名单一键更新 SQL
-- 粘贴到 Supabase -> SQL Editor -> New query -> Run 即可一步完成
-- 已严格核对手写底稿与官方分组图（10 组 × 3 人，组和 48.04~48.91，均 RKS 16.22）
-- ============================================================================

-- 1. 为 players 表补充 phi_name（Phi 游戏内昵称）字段并重建公开视图
alter table public.players add column if not exists phi_name text;

drop view if exists public.players_public;
create view public.players_public as
select id, account_code, name, team_id, role, initial_rks, created_at, phi_name
from public.players;

grant select on public.players_public to anon, authenticated;
grant select on public.tournament_config, public.teams, public.submissions to anon, authenticated;

-- 2. 确保 10 个正式分组（A 组 ~ J 组）存在并按序排列
insert into public.teams (id, tag, name, sort_order) values
  ('team-a', 'A组', 'A 组', 1),
  ('team-b', 'B组', 'B 组', 2),
  ('team-c', 'C组', 'C 组', 3),
  ('team-d', 'D组', 'D 组', 4),
  ('team-e', 'E组', 'E 组', 5),
  ('team-f', 'F组', 'F 组', 6),
  ('team-g', 'G组', 'G 组', 7),
  ('team-h', 'H组', 'H 组', 8),
  ('team-i', 'I组', 'I 组', 9),
  ('team-j', 'J组', 'J 组', 10)
on conflict (id) do update set
  tag = excluded.tag,
  name = excluded.name,
  sort_order = excluded.sort_order;

-- 3. 批量写入 / 更新全部 30 名正式选手的群昵称、Phi内昵称、所属小组与参考 rks
--    （已有账号保留原密码哈希，不会覆盖已修改的密码）
insert into public.players (id, account_code, name, phi_name, team_id, role, initial_rks, password_hash, must_change_password) values
  ('p-a1', 'A1', 'Hybird', 'HybirdQwQ', 'team-a', 'player', 16.85, crypt('phi2026', gen_salt('bf')), true),
  ('p-a2', 'A2', '鸢依', '鸢依', 'team-a', 'player', 16.30, crypt('phi2026', gen_salt('bf')), true),
  ('p-a3', 'A3', 'Sara萱', 'Earthjade', 'team-a', 'player', 15.76, crypt('phi2026', gen_salt('bf')), true),
  ('p-b1', 'B1', 'Sakura.', 'Sakura.', 'team-b', 'player', 17.00, crypt('phi2026', gen_salt('bf')), true),
  ('p-b2', 'B2', 'wliaowlyu', '云销雨霁彩彻区明', 'team-b', 'player', 16.02, crypt('phi2026', gen_salt('bf')), true),
  ('p-b3', 'B3', 'Φ', 'timber', 'team-b', 'player', 15.88, crypt('phi2026', gen_salt('bf')), true),
  ('p-c1', 'C1', 'Azurite Theorem', 'AzuriteThm', 'team-c', 'player', 17.22, crypt('phi2026', gen_salt('bf')), true),
  ('p-c2', 'C2', 'juliajohn', 'Ito-juliajohn', 'team-c', 'player', 16.13, crypt('phi2026', gen_salt('bf')), true),
  ('p-c3', 'C3', '飘逸.茆', '飘逸.茆', 'team-c', 'player', 15.54, crypt('phi2026', gen_salt('bf')), true),
  ('p-d1', 'D1', '只上忠', 'OmЁЯтозà', 'team-d', 'player', 17.02, crypt('phi2026', gen_salt('bf')), true),
  ('p-d2', 'D2', 'Dream_weavers', 'Dream_weavers', 'team-d', 'player', 16.03, crypt('phi2026', gen_salt('bf')), true),
  ('p-d3', 'D3', 'mcshzc', 'mcshzc', 'team-d', 'player', 15.77, crypt('phi2026', gen_salt('bf')), true),
  ('p-e1', 'E1', 'ly07-', 'ly07-', 'team-e', 'player', 17.14, crypt('phi2026', gen_salt('bf')), true),
  ('p-e2', 'E2', 'XCHF_1924a', '夏草复合体_HF', 'team-e', 'player', 16.07, crypt('phi2026', gen_salt('bf')), true),
  ('p-e3', 'E3', '......', '......', 'team-e', 'player', 15.59, crypt('phi2026', gen_salt('bf')), true),
  ('p-f1', 'F1', '-ZerionX', '-ZerionX', 'team-f', 'player', 17.12, crypt('phi2026', gen_salt('bf')), true),
  ('p-f2', 'F2', '口-|-口', 'LuciferA53', 'team-f', 'player', 16.47, crypt('phi2026', gen_salt('bf')), true),
  ('p-f3', 'F3', '绾', 'minclover', 'team-f', 'player', 15.15, crypt('phi2026', gen_salt('bf')), true),
  ('p-g1', 'G1', '英吉喵', '英吉喵', 'team-g', 'player', 17.12, crypt('phi2026', gen_salt('bf')), true),
  ('p-g2', 'G2', 'Mvann.', 'Mvann.', 'team-g', 'player', 16.50, crypt('phi2026', gen_salt('bf')), true),
  ('p-g3', 'G3', '田宇垚', 'cyan cliff', 'team-g', 'player', 15.12, crypt('phi2026', gen_salt('bf')), true),
  ('p-h1', 'H1', '周悦航', 'AinoA', 'team-h', 'player', 17.23, crypt('phi2026', gen_salt('bf')), true),
  ('p-h2', 'H2', '孟原sans', 'Smy-110217', 'team-h', 'player', 16.70, crypt('phi2026', gen_salt('bf')), true),
  ('p-h3', 'H3', '白sir', 'bai', 'team-h', 'player', 14.48, crypt('phi2026', gen_salt('bf')), true),
  ('p-i1', 'I1', '彭彦哲', 'i love pyz qwq', 'team-i', 'player', 17.12, crypt('phi2026', gen_salt('bf')), true),
  ('p-i2', 'I2', 'undefined', 'Ito_你个松饼脑袋', 'team-i', 'player', 16.67, crypt('phi2026', gen_salt('bf')), true),
  ('p-i3', 'I3', '1s''', '1s''', 'team-i', 'player', 14.61, crypt('phi2026', gen_salt('bf')), true),
  ('p-j1', 'J1', 'henry_in_out', 'henry_in_out', 'team-j', 'player', 17.34, crypt('phi2026', gen_salt('bf')), true),
  ('p-j2', 'J2', 'zhy', '单刀一双掷', 'team-j', 'player', 16.73, crypt('phi2026', gen_salt('bf')), true),
  ('p-j3', 'J3', 'Φ行云流水wmy.', 'Φ行云流水wmy', 'team-j', 'player', 13.97, crypt('phi2026', gen_salt('bf')), true)
on conflict (id) do update set
  account_code = excluded.account_code,
  name = excluded.name,
  phi_name = excluded.phi_name,
  team_id = excluded.team_id,
  initial_rks = excluded.initial_rks;

-- 4. 关闭演示标记，正式进入 Re：幻律杯 团体赛
update public.tournament_config
set is_demo = false,
    demo_notice = '',
    updated_at = now()
where id = 1;

-- 5. 验证更新结果（执行后下方会直接列出 10 组 RKS 总和供你核对）
select t.tag as 组别,
       count(p.id) as 人数,
       round(sum(p.initial_rks), 2) as 队和rks,
       string_agg(p.account_code || ':' || p.name || '(' || p.initial_rks || ')', ' / ' order by p.account_code) as 队员明细
from public.teams t
join public.players p on p.team_id = t.id and p.role = 'player'
group by t.id, t.tag, t.sort_order
order by t.sort_order;
