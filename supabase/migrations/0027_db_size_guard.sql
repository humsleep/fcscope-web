-- 0027: DB 용량 안전장치 — 무료 한도 500MB 를 넘으면 Supabase 가 로그인까지 전부 막는다(2026-12 장애).
--
-- 매시간 DB 안에서(pg_cron) 돈다. 서버 배포·Cloudflare 한도와 무관하게 동작하게 하려는 것이다.
-- DELETE 는 파일 크기를 줄이지 않으므로 캐시를 통째로 비운다(TRUNCATE). 넥슨에서 다시 채워진다.
create extension if not exists pg_cron;

create or replace function public.match_cache_guard()
returns void language plpgsql
set search_path = '' set lock_timeout = '5s'
as $$
begin
  -- 캐시가 작으면 비워도 소용없다(다른 표가 원인) — 매시간 헛되이 지우지 않는다.
  if pg_database_size(current_database()) > 350 * 1024 * 1024
     and pg_total_relation_size('public.match_cache') > 50 * 1024 * 1024 then
    truncate table public.match_cache;
  end if;
end $$;
revoke all on function public.match_cache_guard() from public, anon, authenticated, service_role;

-- /api/health 가 읽는 DB 전체 크기
create or replace function public.db_size_bytes()
returns bigint language sql stable
set search_path = ''
as $$ select pg_database_size(current_database()) $$;
revoke all on function public.db_size_bytes() from public, anon, authenticated;
grant execute on function public.db_size_bytes() to service_role;

select cron.schedule('match-cache-guard', '17 * * * *', 'select public.match_cache_guard()');
