import { getAdmin } from '@/lib/supabase/admin';
import { getRankerStatsCached, kstToday, rankerKey } from '@/lib/nexon/ranker';
import { getRankerStats } from '@/lib/nexon/api';
import { unpackMatchDetail } from '@/lib/nexon/pack';
import { pruneMatchCache } from '@/lib/nexon/match-cache-retention';
import { popularCombosCounted } from '@/lib/nexon/popular-combos';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// 스냅샷 대상 매치 종류 (공식경기 / 감독모드)
const MATCH_TYPES = [50, 52];
const RECENT_MATCHES = 400; // 인기 집계에 쓸 최근 캐시 매치 수
const TOP_PLAYERS = 80; // 매치 종류별 예열할 선수×포지션 조합 수(라인당 20 — 넥슨 4콜)

/**
 * 랭커 스냅샷 워밍 크론 (Vercel Cron, 일 1회).
 * match_cache에서 최근 자주 쓰인 선수×포지션을 뽑아 랭커 스탯을 미리 채워둔다.
 * 부산물: 스냅샷이 쌓이면 "이번 주 뜨는 카드" 시계열 자산이 된다.
 */
export async function GET(req: Request) {
  // fail-closed: CRON_SECRET 미설정이면 크론 자체가 동작하지 않음(개방 금지).
  // Vercel Cron은 CRON_SECRET 설정 시 Authorization: Bearer 헤더를 자동 전송.
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get('authorization') !== `Bearer ${secret}`) {
    return new Response('unauthorized', { status: 401 });
  }

  const db = getAdmin();
  if (!db) {
    return Response.json({ ok: false, reason: 'supabase not configured' });
  }

  const summary: Record<string, number> = {};
  const probes: Record<string, string> = {};
  const retention: Record<string, number> = {};

  // 랭커 집계보다 먼저 — 집계가 CPU·시간 한도로 죽어도 용량 정리는 끝나 있어야 한다.
  try {
    retention.match_cache_deleted = await pruneMatchCache(db);
  } catch (err) {
    retention.match_cache_deleted = -1;
    console.error('[ranker-snapshot] match_cache 정리 실패', err);
  }

  for (const matchtype of MATCH_TYPES) {
    let rows: { payload: unknown }[] = [];
    try {
      const { data } = await db
        .from('match_cache')
        .select('payload')
        .eq('match_type', matchtype)
        .order('match_date', { ascending: false })
        .limit(RECENT_MATCHES);
      rows = (data as { payload: unknown }[]) ?? [];
    } catch {
      summary[`type_${matchtype}`] = -1;
      continue;
    }

    // payload 는 배열 패킹 저장이다(lib/nexon/pack.ts, 2026-09-08~). 예전엔 row.payload.matchInfo 를
    // 바로 읽어 패킹 행에서 항상 undefined → 조합 0개 → 랭커 예열이 직전 스냅샷 폴백에만 의존했다.
    let top: { id: number; po: number; n?: number }[] = popularCombosCounted(
      rows.map((r) => unpackMatchDetail(r.payload)),
      TOP_PLAYERS
    );

    // 폴백: match_cache가 비면(콜드스타트) 직전 스냅샷의 조합을 재예열
    // → 한 번 시딩되면 검색이 없어도 랭킹이 매일 갱신·유지된다.
    if (top.length === 0) {
      try {
        const { data: prev } = await db
          .from('ranker_stats_snapshot')
          .select('sp_id, sp_position, snapshot_date, payload')
          .eq('match_type', matchtype)
          .is('payload->empty', null)
          .order('snapshot_date', { ascending: false })
          .limit(TOP_PLAYERS * 3);
        const seen = new Set<string>();
        const combos: { id: number; po: number; n?: number }[] = [];
        for (const r of prev ?? []) {
          const key = rankerKey(r.sp_id as number, r.sp_position as number);
          if (seen.has(key)) continue;
          seen.add(key);
          // 전날 usage 를 오늘 값으로 옮기지 않는다(순위가 고정되고 "오늘 스냅샷"처럼 보였다). 예열만 한다.
          combos.push({ id: r.sp_id as number, po: r.sp_position as number });
          if (combos.length >= TOP_PLAYERS) break;
        }
        top = combos;
      } catch {
        // 폴백 실패 시 이번 타입은 건너뜀
      }
    }

    // 진단 프로브: getRankerStatsCached 는 넥슨 에러를 삼킨다(tombstone 오염 방지). 결과가 계속 비어
    // 원인을 알 수 없었으므로 인기 조합 1개로 한 번 직접 불러 응답 개수/에러 코드를 남긴다(넥슨 1콜).
    if (top.length > 0) {
      try {
        const probe = await getRankerStats(matchtype, top.slice(0, 1));
        probes[`type_${matchtype}`] = `ok:${probe.length}`;
      } catch (err) {
        const e = err as { name?: string; status?: number; code?: string; message?: string };
        probes[`type_${matchtype}`] = `err:${e.status ?? '?'}:${e.code ?? e.name ?? '?'}:${(e.message ?? '').slice(0, 120)}`;
      }
    }

    const warmed = await getRankerStatsCached(matchtype, top);

    // 사용 횟수(usage)를 오늘 스냅샷에 붙인다 — 픽 랭킹은 이 값으로 정렬한다(lib/meta/picks.ts).
    // 유저 조회 중에 저장된 행(usage 없음)은 인기 순위에서 빠진다.
    const usageRows = top
      .filter((c) => typeof c.n === 'number' && c.n > 0 && warmed.has(rankerKey(c.id, c.po)))
      .map((c) => ({
        match_type: matchtype,
        sp_id: c.id,
        sp_position: c.po,
        snapshot_date: kstToday(),
        payload: { ...warmed.get(rankerKey(c.id, c.po))!, usage: c.n },
      }));
    if (usageRows.length > 0) {
      // supabase-js 는 throw 하지 않고 { error } 를 준다 — 실패를 요약에 남긴다.
      const { error } = await db
        .from('ranker_stats_snapshot')
        .upsert(usageRows, { onConflict: 'match_type,sp_id,sp_position,snapshot_date' });
      summary[`usage_${matchtype}`] = error ? -1 : usageRows.length;
    } else {
      summary[`usage_${matchtype}`] = 0;
    }
    summary[`type_${matchtype}`] = warmed.size;
    // 진단용: 조합 수(0 이면 match_cache/폴백 문제) vs 실데이터 수(0 이면 넥슨 ranker-stats 응답 문제)
    summary[`combos_${matchtype}`] = top.length;
    summary[`cache_rows_${matchtype}`] = rows.length;
  }

  // 보관기간 정리 — 캐시 테이블 무한 증가 방지(Disk + 무료 500MB 한도 + IO).
  // 핫패스는 최근 매치/스냅샷만 읽으므로 오래된 행은 삭제해도 안전
  // (오래된 매치는 조회 시 넥슨에서 재캐시됨). best-effort, 실패해도 크론 성공.
  const day = 24 * 60 * 60 * 1000;
  try {
    const snapCutoff = new Date(Date.now() - 60 * day)
      .toISOString()
      .slice(0, 10); // snapshot_date는 date 타입
    const { count } = await db
      .from('ranker_stats_snapshot')
      .delete({ count: 'estimated' })
      .lt('snapshot_date', snapCutoff);
    retention.ranker_snapshot_deleted = count ?? 0;
  } catch {
    retention.ranker_snapshot_deleted = -1;
  }

  // search_log — sitemap 은 최근 500개만 쓴다. 오래 방치된 닉네임은 색인 가치가 없다.
  try {
    const cutoff = new Date(Date.now() - 180 * day).toISOString();
    const { count } = await db
      .from('search_log')
      .delete({ count: 'estimated' })
      .lt('last_seen', cutoff);
    retention.search_log_deleted = count ?? 0;
  } catch {
    retention.search_log_deleted = -1;
  }

  // user_snapshots — 마이페이지는 최근 14개만 읽는다(스파크라인).
  try {
    const cutoff = new Date(Date.now() - 180 * day).toISOString().slice(0, 10);
    const { count } = await db
      .from('user_snapshots')
      .delete({ count: 'estimated' })
      .lt('snapshot_date', cutoff);
    retention.user_snapshots_deleted = count ?? 0;
  } catch {
    retention.user_snapshots_deleted = -1;
  }

  // app_events — 앱 익명 사용 기록. 재방문·공유 통계는 최근 30일 위주로 본다.
  // 한 번에 지우면 WAL 이 폭증하므로 나눠 지운다. id(identity) 구간으로 잘라
  // 한 문장이 최대 BATCH 행만 건드리게 하고, 실행당 반복 상한을 둬 며칠에 걸쳐 수렴시킨다.
  // (in(id 목록) 대신 구간을 쓰는 건 5,000개 id 가 URL 에 실리지 않게 하기 위해서다.)
  try {
    const cutoff = new Date(Date.now() - 180 * day).toISOString();
    const BATCH = 5_000;
    const MAX_ITER = 20;
    let deleted = 0;
    for (let i = 0; i < MAX_ITER; i++) {
      const { data: edge, error: edgeErr } = await db
        .from('app_events')
        .select('id')
        .lt('created_at', cutoff)
        .order('id', { ascending: true })
        .limit(1);
      if (edgeErr || !edge?.length) break;
      const lo = Number(edge[0].id);
      const { count, error } = await db
        .from('app_events')
        .delete({ count: 'exact' })
        .gte('id', lo)
        .lt('id', lo + BATCH)
        .lt('created_at', cutoff);
      if (error) break;
      deleted += count ?? 0;
      await new Promise((r) => setTimeout(r, 200)); // 체크포인트 숨돌리기
    }
    retention.app_events_deleted = deleted;
  } catch {
    retention.app_events_deleted = -1;
  }

  // Workers 로그에서 바로 볼 수 있게 남긴다(비밀값 없음).
  console.log('[ranker-snapshot]', JSON.stringify({ warmed: summary, probes, retention }));
  return Response.json({ ok: true, warmed: summary, probes, retention });
}
