-- ============================================================================
-- 一键按最新公式 ((acc*100 - 55) / 45)^2 * constant 重算数据库里所有已有成绩的 single_rks
-- 粘贴到 Supabase -> SQL Editor -> Run 即可（如目前还没人提交成绩则影响 0 行，无副作用）
-- ============================================================================
update public.submissions
set single_rks = case
  when acc < 0.70 or constant <= 0 then 0
  else round(power(((acc * 100.0 - 55.0) / 45.0), 2) * constant, 4)
end;
