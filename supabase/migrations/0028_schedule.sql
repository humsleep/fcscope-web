-- 0028: 피온 일정 — 이벤트·쿠폰·선수 갱신·점검. 앱 홈 "오늘의 피온"이 읽는다(GET /api/v1/schedule).
-- 운영자가 /admin 에서 입력한다(배포 없이). 읽기·쓰기 모두 서버(service_role) 전용 — 정책 없음.

create table if not exists schedule_items (
  id          bigint generated always as identity primary key,
  kind        text not null check (kind in ('event', 'coupon', 'update', 'maintenance')),
  title       text not null check (char_length(title) between 1 and 80),
  detail      text check (char_length(detail) <= 300),
  code        text check (char_length(code) <= 40),   -- 쿠폰 코드
  link        text check (link ~ '^https://'),         -- 공식 공지 등 외부 링크(https 만)
  starts_at   timestamptz not null,
  ends_at     timestamptz,                             -- 없으면 시작 시각 하루짜리
  created_at  timestamptz not null default now(),
  check (ends_at is null or ends_at >= starts_at)
);

alter table schedule_items enable row level security;

create index if not exists schedule_items_window_idx on schedule_items (starts_at, ends_at);
