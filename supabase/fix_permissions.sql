-- ============================================================================
-- 一次性补齐 Edge Function (service_role) 权限与 pgcrypto 路径修复
-- 粘贴到 Supabase -> SQL Editor -> New query -> Run 即可！
-- ============================================================================

grant usage on schema public, extensions to anon, authenticated, service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant select on public.players_public, public.tournament_config, public.teams, public.submissions to anon, authenticated;

drop function if exists public.verify_player_login(text, text);
create function public.verify_player_login(p_account_code text, p_password text)
returns table(
  id text, account_code text, name text, phi_name text, team_id text, role text, initial_rks numeric, must_change_password boolean
)
language sql
security definer
set search_path = public, extensions
as $$
  select id, account_code, name, phi_name, team_id, role, initial_rks, must_change_password
  from public.players
  where lower(account_code) = lower(trim(p_account_code))
    and password_hash = crypt(p_password, password_hash)
  limit 1;
$$;

create or replace function public.set_player_password(p_player_id text, p_new_password text, p_must_change boolean default false)
returns void
language sql
security definer
set search_path = public, extensions
as $$
  update public.players
  set password_hash = crypt(p_new_password, gen_salt('bf')),
      must_change_password = p_must_change
  where id = p_player_id;
$$;

revoke all on function public.verify_player_login(text, text) from public, anon, authenticated;
revoke all on function public.set_player_password(text, text, boolean) from public, anon, authenticated;
grant execute on function public.verify_player_login(text, text) to service_role;
grant execute on function public.set_player_password(text, text, boolean) to service_role;

-- 快速自检：验证 A1 和 ADMIN 的默认密码能否匹配
select account_code, name, role from public.verify_player_login('A1', 'phi2026')
union all
select account_code, name, role from public.verify_player_login('ADMIN', 'remrc2026');
