/**
 * 피온 일정(이벤트·쿠폰·선수 갱신·점검) — 운영자 입력 검증과 앱에 내려줄 항목 고르기.
 * DB 를 모르는 순수 함수라 단위 테스트로 검증한다(scripts/qa-unit-tests.ts).
 */

export const SCHEDULE_KINDS = ['event', 'coupon', 'update', 'maintenance'] as const;
export type ScheduleKind = (typeof SCHEDULE_KINDS)[number];

export const SCHEDULE_KIND_LABEL: Record<ScheduleKind, string> = {
  event: '이벤트',
  coupon: '쿠폰',
  update: '선수 갱신',
  maintenance: '점검',
};

export interface ScheduleRow {
  id: number;
  kind: ScheduleKind;
  title: string;
  detail: string | null;
  code: string | null;
  link: string | null;
  starts_at: string;
  ends_at: string | null;
}

export interface ScheduleItem {
  id: number;
  kind: ScheduleKind;
  title: string;
  detail: string | null;
  code: string | null;
  link: string | null;
  startsAt: string;
  endsAt: string;
}

const DAY = 86_400_000;
/** 앞으로 이만큼 안에 시작하는 일정까지 보여 준다 */
export const SCHEDULE_LOOKAHEAD_DAYS = 14;

/** 끝 시각 — 비어 있으면 시작 + 하루 */
export function scheduleEnd(r: Pick<ScheduleRow, 'starts_at' | 'ends_at'>): number {
  return r.ends_at ? Date.parse(r.ends_at) : Date.parse(r.starts_at) + DAY;
}

/** 진행 중이거나 곧 시작하는 일정. 진행 중 먼저, 그 안에서는 빨리 끝나는 순(마감 임박이 위), 예정은 빨리 시작하는 순. */
export function pickSchedule(rows: ScheduleRow[], now = Date.now()): ScheduleItem[] {
  const horizon = now + SCHEDULE_LOOKAHEAD_DAYS * DAY;
  return rows
    .filter((r) => scheduleEnd(r) > now && Date.parse(r.starts_at) <= horizon)
    .map((r) => ({ r, start: Date.parse(r.starts_at), end: scheduleEnd(r) }))
    .sort((a, b) => {
      const aLive = a.start <= now, bLive = b.start <= now;
      if (aLive !== bLive) return aLive ? -1 : 1;
      return aLive ? a.end - b.end : a.start - b.start;
    })
    .slice(0, 20)
    .map(({ r, end }) => ({
      id: r.id,
      kind: r.kind,
      title: r.title,
      detail: r.detail,
      code: r.code,
      link: r.link,
      startsAt: new Date(r.starts_at).toISOString(),
      endsAt: new Date(end).toISOString(),
    }));
}

export type ScheduleInput = Omit<ScheduleRow, 'id'>;

/** 운영자 입력 검증. 성공이면 DB 에 넣을 행, 실패면 한국어 오류 문구. */
export function parseScheduleInput(p: Record<string, unknown>): { ok: true; row: ScheduleInput } | { ok: false; error: string } {
  const kind = String(p.kind ?? '') as ScheduleKind;
  if (!SCHEDULE_KINDS.includes(kind)) return { ok: false, error: '종류를 고르세요.' };
  const title = String(p.title ?? '').trim();
  if (!title || title.length > 80) return { ok: false, error: '제목은 1~80자로 입력하세요.' };
  const detail = String(p.detail ?? '').trim().slice(0, 300) || null;
  const code = String(p.code ?? '').trim().slice(0, 40) || null;
  if (kind === 'coupon' && !code) return { ok: false, error: '쿠폰 코드를 입력하세요.' };
  const link = String(p.link ?? '').trim() || null;
  if (link && !/^https:\/\/[^\s]+$/.test(link)) return { ok: false, error: '링크는 https:// 로 시작해야 해요.' };
  const start = Date.parse(String(p.startsAt ?? ''));
  if (!Number.isFinite(start)) return { ok: false, error: '시작 시각을 입력하세요.' };
  let endsAt: string | null = null;
  if (p.endsAt) {
    const end = Date.parse(String(p.endsAt));
    if (!Number.isFinite(end) || end < start) return { ok: false, error: '끝 시각이 시작보다 빨라요.' };
    endsAt = new Date(end).toISOString();
  }
  return { ok: true, row: { kind, title, detail, code, link, starts_at: new Date(start).toISOString(), ends_at: endsAt } };
}
