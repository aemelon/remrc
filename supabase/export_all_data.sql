-- ============================================================================
-- Re：幻律杯 (MIRAGE RHYTHM CUP) — 一键全量数据导出 SQL
-- 用途：当旧 Supabase 项目触发 HTTP 402 (exceed_egress_quota) 需要零费用迁移到
--       新 Supabase 项目时，在旧项目 Dashboard -> SQL Editor 中运行本脚本，
--       点击结果中的单行 JSON 复制保存，即可一键导入新库（100% 保留 R1-R4 全部数据与密码）。
-- ============================================================================
SELECT jsonb_build_object(
  'exported_at', now(),
  'tournament_config', COALESCE((SELECT jsonb_agg(t) FROM public.tournament_config t), '[]'::jsonb),
  'teams', COALESCE((SELECT jsonb_agg(t ORDER BY sort_order, id) FROM public.teams t), '[]'::jsonb),
  'players', COALESCE((SELECT jsonb_agg(p ORDER BY account_code) FROM public.players p), '[]'::jsonb),
  'submissions', COALESCE((SELECT jsonb_agg(s ORDER BY submitted_at ASC) FROM public.submissions s), '[]'::jsonb)
) AS remrc_full_backup;
