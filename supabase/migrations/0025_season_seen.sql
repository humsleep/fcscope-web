-- 0025: 이미 본 시즌(클래스) ID — 새 클래스 출시 푸시(app/api/cron/push-new-season)가 비교 기준으로 쓴다.
--
-- 넥슨 메타데이터(seasonid.json)를 매일 받아 여기 없는 ID 가 있으면 "새 클래스" 로 보고 푸시한다.
-- 테이블이 비어 있는 첫 실행은 기록만 하고 보내지 않는다. 행 수는 시즌 수(수백 개)라 정리할 필요 없음.
-- service_role 전용(RLS on, 정책 없음).
create table if not exists season_seen (
  season_id   integer primary key,
  class_name  text not null,
  first_seen  timestamptz not null default now()
);
alter table season_seen enable row level security;
