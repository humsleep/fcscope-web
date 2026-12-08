-- 0026: match_cache 정리(lib/nexon/match-cache-retention.ts)가 created_at 구간으로 지운다.
-- 인덱스가 없으면 매번 전체 스캔이라 statement timeout 에 걸릴 수 있다.
create index if not exists match_cache_created_at_idx on match_cache (created_at);
