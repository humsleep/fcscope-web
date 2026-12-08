import type { SupabaseClient } from '@supabase/supabase-js';

const HOUR = 3_600_000;
// 하루 29MB 이상 쌓인다(2026-12 실측 2.7GB). 30일이면 무료 한도 500MB 를 넘는다.
export const MATCH_CACHE_KEEP_DAYS = 7;
// 실행당 최대 6 × 8시간 = 이틀치. Workers 외부 호출 50개 한도 안에서 하루 증가분보다 빨리 지운다.
const MAX_ITER = 6;
const WINDOW = 8 * HOUR;

/**
 * 오래된 match_cache 정리. 지운 행 수를 돌려주고, DB 오류는 던진다.
 *
 * id 목록(`in`)이 아니라 시간 구간으로 지운다 — id 수천 개가 URL 에 실리면 요청이 거절된다.
 * match_date 가 아니라 created_at 기준 — 오래전 경기는 날짜가 드문드문해 구간 수가 끝없이 늘어난다.
 */
export async function pruneMatchCache(db: SupabaseClient, now = Date.now()): Promise<number> {
  const cutoff = now - MATCH_CACHE_KEEP_DAYS * 24 * HOUR;
  const cutoffIso = new Date(cutoff).toISOString();
  let deleted = 0;
  let window = WINDOW;
  for (let i = 0; i < MAX_ITER; i++) {
    const { data, error: edgeErr } = await db
      .from('match_cache')
      .select('created_at')
      .lt('created_at', cutoffIso)
      .order('created_at', { ascending: true })
      .limit(1);
    if (edgeErr) throw new Error(`match_cache select: ${edgeErr.message}`);
    if (!data?.length) break;
    const end = Math.min(Date.parse(data[0].created_at as string) + window, cutoff);
    const { count, error } = await db
      .from('match_cache')
      .delete({ count: 'exact' })
      .lt('created_at', new Date(end).toISOString());
    if (error) {
      // 한 구간이 너무 커서 시간 초과면 다음 실행도 같은 구간에서 막힌다 — 줄여서 다시 시도.
      if (i === MAX_ITER - 1) throw new Error(`match_cache delete: ${error.message}`);
      window /= 4;
      continue;
    }
    deleted += count ?? 0;
    if (end === cutoff) break;
  }
  return deleted;
}
