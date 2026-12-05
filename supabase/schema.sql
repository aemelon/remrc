-- ============================================================================
-- Re：幻律杯 (MIRAGE RHYTHM CUP) — Supabase PostgreSQL Schema (Plan B, ¥0)
-- Copy-paste into Supabase Dashboard -> SQL Editor -> Run
-- ============================================================================

create extension if not exists pgcrypto;

-- 1. Tournament Configuration (single row id = 1)
create table if not exists public.tournament_config (
  id integer primary key default 1 check (id = 1),
  is_demo boolean not null default true,
  demo_notice text default '当前展示包含算式演示数据（非真实成绩），主办方可在管理台一键清空。',
  active_round integer not null default 1 check (active_round between 1 and 4),
  round_pools jsonb not null default '{}'::jsonb,
  anti_cheat_tokens jsonb not null default '{"1":"ReMRC-R1","2":"ReMRC-R2","3":"ReMRC-R3","4":"ReMRC-R4"}'::jsonb,
  updated_at timestamptz not null default now()
);

-- 2. Teams (10 teams of 3 = 30 players)
create table if not exists public.teams (
  id text primary key,
  tag text not null,
  name text not null,
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);

-- 3. Players & Admin Accounts (private table - password_hash never exposed publicly)
create table if not exists public.players (
  id text primary key,
  account_code text unique not null,          -- Login ID, e.g. A1..J3, ADMIN
  name text not null,
  phi_name text,                              -- Phigros in-game nickname
  team_id text references public.teams(id) on delete set null,
  role text not null default 'player' check (role in ('player', 'admin')),
  initial_rks numeric(5,2) not null default 15.50,
  password_hash text not null,                -- crypt(password, gen_salt('bf'))
  must_change_password boolean not null default true,
  created_at timestamptz not null default now()
);

-- Public safe view of players (no password_hash)
create or replace view public.players_public as
select id, account_code, name, team_id, role, initial_rks, created_at, phi_name
from public.players;

-- 4. Submissions (Score + Handcam Link + AI 9-Grid Grading Report)
create table if not exists public.submissions (
  id text primary key,
  round integer not null check (round between 1 and 4),
  team_id text not null references public.teams(id) on delete cascade,
  player_id text not null references public.players(id) on delete cascade,
  mode text not null check (mode in ('course', 'normal')),
  slot_type text not null default 'fixed' check (slot_type in ('fixed', 'selfPick')),
  song_id text,
  song text not null,
  difficulty text not null check (difficulty in ('EZ', 'HD', 'IN', 'AT')),
  constant numeric(4,1) not null,
  score integer,
  acc numeric(8,6) not null,
  single_rks numeric(8,4) not null,
  course_total_score integer,
  course_badge text,
  course_order integer,
  judgments jsonb not null default '{}'::jsonb,
  math_verified boolean not null default false,
  screenshot_url text,
  -- Handcam Video Link fields
  handcam_raw text,
  handcam_provider text,                      -- bilibili | 123pan | quark | baidu | alipan | direct | other
  handcam_bvid text,                          -- e.g. BV1xx411c7mD
  handcam_url text,                           -- Normalized playable/openable URL
  handcam_code text,                          -- Cloud drive extraction code (提取码)
  -- AI Handcam Grading fields
  handcam_status text not null default 'pending'
    check (handcam_status in ('pending', 'ai_pass', 'ai_review', 'ai_flag', 'verified', 'rejected')),
  ai_risk_score integer,                      -- 0 (safe) .. 100 (high risk)
  ai_verdict text,                            -- pass | review | flag
  ai_report jsonb,                            -- Full structured AI findings JSON
  contact_sheet_url text,                     -- 3x3 9-grid contact sheet image URL
  warnings jsonb not null default '[]'::jsonb,
  submitted_at timestamptz not null default now(),
  graded_at timestamptz
);

create index if not exists idx_submissions_round_team on public.submissions(round, team_id);
create index if not exists idx_submissions_handcam_status on public.submissions(handcam_status);
create index if not exists idx_submissions_player on public.submissions(player_id);

-- 5. Recognition Rate Limiting (anti-abuse for Vision API)
create table if not exists public.rate_limits (
  id bigserial primary key,
  player_id text not null references public.players(id) on delete cascade,
  action text not null default 'recognize',
  created_at timestamptz not null default now()
);
create index if not exists idx_rate_limits_lookup on public.rate_limits(player_id, action, created_at desc);

-- ============================================================================
-- Helper SQL RPC for Password Verification & Hashing (called by Edge Function)
-- ============================================================================
create or replace function public.verify_player_login(p_account_code text, p_password text)
returns table(
  id text, account_code text, name text, team_id text, role text, initial_rks numeric, must_change_password boolean
)
language sql
security definer
as $$
  select id, account_code, name, team_id, role, initial_rks, must_change_password
  from public.players
  where lower(account_code) = lower(trim(p_account_code))
    and password_hash = crypt(p_password, password_hash)
  limit 1;
$$;

create or replace function public.set_player_password(p_player_id text, p_new_password text, p_must_change boolean default false)
returns void
language sql
security definer
as $$
  update public.players
  set password_hash = crypt(p_new_password, gen_salt('bf')),
      must_change_password = p_must_change
  where id = p_player_id;
$$;

-- Restrict RPCs to service_role only (Edge Function calls them)
revoke all on function public.verify_player_login(text, text) from public, anon, authenticated;
revoke all on function public.set_player_password(text, text, boolean) from public, anon, authenticated;

-- ============================================================================
-- Row Level Security (RLS) — Public read scoreboard, writes ONLY via Edge Function
-- ============================================================================
alter table public.tournament_config enable row level security;
alter table public.teams enable row level security;
alter table public.players enable row level security;
alter table public.submissions enable row level security;
alter table public.rate_limits enable row level security;

drop policy if exists "public_read_config" on public.tournament_config;
create policy "public_read_config" on public.tournament_config for select using (true);

drop policy if exists "public_read_teams" on public.teams;
create policy "public_read_teams" on public.teams for select using (true);

drop policy if exists "public_read_submissions" on public.submissions;
create policy "public_read_submissions" on public.submissions for select using (true);

-- Grant read on public view (hiding password_hash) and public scoreboard tables
grant select on public.players_public to anon, authenticated;
grant select on public.tournament_config, public.teams, public.submissions to anon, authenticated;

-- Enable Supabase Realtime on submissions & tournament_config
alter publication supabase_realtime add table public.submissions;
alter publication supabase_realtime add table public.tournament_config;

-- ============================================================================
-- Storage Buckets (Score Screenshots & AI 9-Grid Contact Sheets)
-- ============================================================================
insert into storage.buckets (id, name, public)
values ('score-screenshots', 'score-screenshots', true)
on conflict (id) do nothing;

insert into storage.buckets (id, name, public)
values ('handcam-sheets', 'handcam-sheets', true)
on conflict (id) do nothing;

drop policy if exists "public_read_score_screenshots" on storage.objects;
create policy "public_read_score_screenshots" on storage.objects
  for select using (bucket_id in ('score-screenshots', 'handcam-sheets'));

-- ============================================================================
-- Seed Initial Config, 10 Teams (30 Player Accounts A1..J3) + 1 Admin Account
-- Default Admin: ADMIN / remrc2026 (请部署后立即在网页右上角修改密码!)
-- Default Players: A1..J3 / phi2026 (管理员可在后台一键批量随机重置并导出分发清单)
-- ============================================================================
insert into public.tournament_config (id, is_demo, active_round, round_pools)
values (
  1,
  false,
  1,
  '{
    "1": {"round": 1, "mode": "course", "multiplier": 11, "selfPickMinDiff": 16.1, "fixedCharts": []},
    "2": {"round": 2, "mode": "course", "multiplier": 13, "selfPickMinDiff": 16.1, "fixedCharts": []},
    "3": {"round": 3, "mode": "normal", "multiplier": 15, "selfPickMinDiff": 16.1, "fixedCharts": []},
    "4": {"round": 4, "mode": "normal", "multiplier": 17, "selfPickMinDiff": 16.1, "fixedCharts": []}
  }'::jsonb
)
on conflict (id) do nothing;

-- Seed 10 Teams (Group A .. Group J)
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
on conflict (id) do nothing;

-- Seed Admin account
insert into public.players (id, account_code, name, team_id, role, initial_rks, password_hash, must_change_password)
values ('admin-1', 'ADMIN', '赛事主办方', null, 'admin', 0.00, crypt('remrc2026', gen_salt('bf')), true)
on conflict (id) do nothing;

-- Seed 30 Player Accounts (A1..J3)
do $$
declare
  grp text;
  idx int;
  code text;
begin
  foreach grp in array array['A','B','C','D','E','F','G','H','I','J'] loop
    for idx in 1..3 loop
      code := grp || idx::text;
      insert into public.players (id, account_code, name, team_id, role, initial_rks, password_hash, must_change_password)
      values (
        'p-' || lower(code),
        code,
        '选手 ' || code,
        'team-' || lower(grp),
        'player',
        15.50,
        crypt('phi2026', gen_salt('bf')),
        true
      )
      on conflict (id) do nothing;
    end loop;
  end loop;
end $$;
