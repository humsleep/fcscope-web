import { getAdmin } from '@/lib/supabase/admin';
import { ok } from '@/lib/api/v1';
import { pickSchedule, scheduleEnd, SCHEDULE_LOOKAHEAD_DAYS, type ScheduleRow } from '@/lib/schedule';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/schedule — 앱 홈 "오늘의 피온"의 이벤트·쿠폰·선수 갱신·점검 일정.
 * DB 가 막혀도(2026-12 장애) 홈이 깨지지 않게 실패는 빈 목록으로 준다.
 */
export async function GET() {
  const db = getAdmin();
  if (!db) return ok({ items: [] }, 300);
  const now = Date.now();
  try {
    // 끝났을 수 있는 행까지 넉넉히 받고 정확한 거르기는 pickSchedule 에 맡긴다(ends_at 이 비면 시작+하루).
    const { data, error } = await db
      .from('schedule_items')
      .select('id, kind, title, detail, code, link, starts_at, ends_at')
      .lte('starts_at', new Date(now + SCHEDULE_LOOKAHEAD_DAYS * 86_400_000).toISOString())
      .or(`ends_at.is.null,ends_at.gt.${new Date(now).toISOString()}`)
      .order('starts_at', { ascending: true })
      .limit(100);
    if (error) throw error;
    const rows = ((data ?? []) as ScheduleRow[]).filter((r) => scheduleEnd(r) > now);
    return ok({ items: pickSchedule(rows, now) }, 300);
  } catch {
    return ok({ items: [] }, 60);
  }
}
