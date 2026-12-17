import 'server-only';
import { getAdmin } from '@/lib/supabase/admin';
import { baseLabelOfCode, posLineOf } from '@/lib/squad/assign';
import type { RankerStat } from '@/lib/nexon/types';

export interface PickRow {
  spId: number;
  position: number;
  matchCount: number;
  /** 경기당 득점 — ranker-stats status.goal은 이미 '평균' 값(경기당) */
  goalsPerMatch: number;
  /** 패스 성공률 0~100 */
  passPct: number;
  /** FC Scope 가 모은 최근 경기에서 이 카드×포지션이 선발로 뛴 횟수 — 인기 순위 기준. 크론 행에만 있다. */
  usage?: number;
  /** 전일 대비 순위 변동 (+상승/−하락), null=NEW, undefined=비교 불가 */
  delta?: number | null;
}

/** 랭커 스냅샷이 워밍되는 매치 유형 (cron: ranker-snapshot). 그 외엔 데이터 없음. */
export const SNAPSHOT_MATCH_TYPES = [50, 52] as const;

type PicksResult = { date: string | null; byLine: Map<string, PickRow[]> };

// 인스턴스 로컬 1시간 메모 — 스냅샷은 일 단위 데이터라 매 요청 300+400×3행 스캔이 낭비.
// TTL을 페이지 ISR(revalidate=3600)과 맞춰 추가 staleness 0. 키는 (matchType,withDelta) 몇 개뿐.
const PICKS_TTL_MS = 3_600_000;
const picksMemo = new Map<string, { at: number; val: PicksResult }>();

/**
 * 채택일의 라인별 픽 랭킹을 스냅샷에서 로드 (1시간 인스턴스 캐시).
 * @param matchType 기본 50 (공식경기) → /meta 기존 동작 보존
 * @param withDelta 기본 true. false면 전일 비교(추가 DB 호출) 생략
 */
export async function loadPicks(
  matchType: number = 50,
  withDelta: boolean = true
): Promise<PicksResult> {
  const key = `${matchType}:${withDelta}`;
  const now = Date.now();
  const hit = picksMemo.get(key);
  if (hit && now - hit.at < PICKS_TTL_MS) return hit.val;
  const val = await loadPicksUncached(matchType, withDelta);
  // 콜드/에러(날짜나 행이 빔)는 캐시하지 않아 다음 요청에서 재시도
  if (val.date !== null && val.byLine.size > 0) picksMemo.set(key, { at: now, val });
  return val;
}

async function loadPicksUncached(
  matchType: number = 50,
  withDelta: boolean = true
): Promise<PicksResult> {
  const empty = { date: null, byLine: new Map<string, PickRow[]>() };
  const db = getAdmin();
  if (!db) return empty;

  async function rowsForDate(cand: string): Promise<PickRow[]> {
    const db2 = getAdmin();
    if (!db2) return [];
    // 크론이 usage 를 붙인 행을 먼저 가져온다. 한 쿼리로 400행을 sp_id 순으로 자르면 유저 조회 행(usage 없음)이
    // 많은 날 인기 카드(최신 시즌 = sp_id 큰 쪽)가 잘려 나갔다.
    const base = () =>
      db2
        .from('ranker_stats_snapshot')
        .select('sp_id, sp_position, payload')
        .eq('match_type', matchType)
        .eq('snapshot_date', cand)
        .is('payload->empty', null); // tombstone({empty:true}) 제외
    let { data } = await base().not('payload->usage', 'is', null).order('sp_id', { ascending: true }).limit(400);
    if (!data || data.length === 0) {
      ({ data } = await base().order('sp_id', { ascending: true }).limit(400)); // 결정적 순서 (임의 누락 방지)
    }
    const rows: PickRow[] = [];
    for (const r of data ?? []) {
      const payload = r.payload as (RankerStat & { usage?: number }) | null;
      const st = payload?.status ?? {};
      const matchCount = st.matchCount ?? 0;
      if (matchCount <= 0) continue;
      // status.goal 등은 ranker-stats 스펙상 이미 '평균(경기당)' 값 → matchCount로 다시 나누지 않는다.
      // spRating은 ranker-stats에 없는 필드라 사용하지 않음.
      const passTry = st.passTry ?? 0;
      rows.push({
        spId: r.sp_id as number,
        position: r.sp_position as number,
        matchCount,
        goalsPerMatch: Math.round((st.goal ?? 0) * 100) / 100,
        passPct: passTry > 0 ? Math.round(((st.passSuccess ?? 0) / passTry) * 100) : 0,
        ...(typeof payload?.usage === 'number' ? { usage: payload.usage } : {}),
      });
    }
    // 인기 순위는 사용 횟수로만 매긴다. 넥슨 matchCount 는 조합마다 20 으로 같아 순위가 sp_id 순이 됐다.
    // 크론이 usage 를 붙인 행이 있으면 그 행만 쓴다(유저 조회로 저장된 행은 인기와 무관).
    const ranked = rows.filter((r) => (r.usage ?? 0) > 0);
    return ranked.length > 0 ? ranked : rows;
  }
  const hasUsage = (rows: PickRow[]) => rows.some((r) => (r.usage ?? 0) > 0);

  function groupByLine(rows: PickRow[]): Map<string, PickRow[]> {
    const byLine = new Map<string, PickRow[]>();
    for (const row of rows) {
      const line = posLineOf(baseLabelOfCode(row.position));
      const arr = byLine.get(line) ?? [];
      arr.push(row);
      byLine.set(line, arr);
    }
    for (const arr of byLine.values())
      arr.sort((a, b) => (b.usage ?? 0) - (a.usage ?? 0) || b.matchCount - a.matchCount || a.spId - b.spId);
    return byLine;
  }

  try {
    // 최근 날짜 후보를 뽑아, 유효 데이터가 충분한 날을 채택 (자정 직후 편향/빈 랭킹 방지)
    // 최근 날짜 4개를 하나씩 거슬러 찾는다. 행을 한꺼번에 받아 중복 제거하면 PostgREST 행 상한(기본 1000)에
    // 오늘 행만 걸려 이전 날짜 후보가 사라졌다.
    const candidates: string[] = [];
    for (let k = 0; k < 4; k++) {
      let q = db
        .from('ranker_stats_snapshot')
        .select('snapshot_date')
        .eq('match_type', matchType)
        .order('snapshot_date', { ascending: false })
        .limit(1);
      if (candidates.length > 0) q = q.lt('snapshot_date', candidates[candidates.length - 1]);
      const { data: d } = await q;
      const next = d?.[0]?.snapshot_date as string | undefined;
      if (!next) break;
      candidates.push(next);
    }
    if (candidates.length === 0) return empty;

    const MIN_ROWS = 20;
    let date: string | null = null;
    let best: PickRow[] = [];

    // 크론이 사용 횟수(usage)를 붙인 날을 우선한다. 자정(KST) 직후엔 오늘 날짜 행이 유저 조회분(usage 없음)뿐이라
    // 그날을 고르면 순위가 matchCount(늘 20) 순 = 무의미해지고 전부 NEW 로 떴다(2026-09-20 실측).
    const loaded: PickRow[][] = [];
    for (const cand of candidates) {
      const rows = await rowsForDate(cand);
      loaded.push(rows);
      // 전일 비교가 없으면 채택일만 있으면 된다(외부 호출 절약).
      if (!withDelta && hasUsage(rows) && rows.length >= MIN_ROWS) break;
    }
    let chosenIdx = loaded.findIndex((rows) => hasUsage(rows) && rows.length >= MIN_ROWS);
    if (chosenIdx < 0) chosenIdx = loaded.findIndex((rows) => hasUsage(rows));
    if (chosenIdx < 0) {
      for (let i = 0; i < Math.min(loaded.length, 3); i++) {
        if (loaded[i].length >= MIN_ROWS) { chosenIdx = i; break; }
        if (chosenIdx < 0 || loaded[i].length > loaded[chosenIdx].length) chosenIdx = i;
      }
    }
    if (chosenIdx >= 0) {
      date = candidates[chosenIdx];
      best = loaded[chosenIdx];
    }

    const byLine = groupByLine(best);

    // 순위 변동(▲▼/NEW): 채택일 이전의 usage 있는 스냅샷과 라인 내 순위 비교. 기준이 다른 날(usage 없음)과는 비교하지 않는다.
    if (withDelta && chosenIdx >= 0) {
      const chosenHasUsage = hasUsage(best);
      const prevIdx = loaded.findIndex((rows, i) => i > chosenIdx && hasUsage(rows) === chosenHasUsage && rows.length > 0);
      if (prevIdx > 0) {
        const prevRows = loaded[prevIdx];
        const prevRank = new Map<string, number>();
        for (const [, arr] of groupByLine(prevRows)) {
          arr.forEach((r, idx) => prevRank.set(`${r.spId}:${r.position}`, idx + 1));
        }
        for (const [, arr] of byLine) {
          arr.forEach((r, idx) => {
            const prev = prevRank.get(`${r.spId}:${r.position}`);
            r.delta = prev === undefined ? null : prev - (idx + 1);
          });
        }
      }
    }

    return { date, byLine };
  } catch {
    return empty;
  }
}

/** 라인 라벨 (posLineOf 반환값과 동일 키). */
export const LINE_TITLE: Record<string, string> = {
  ATT: "공격",
  MID: "미드필드",
  DEF: "수비",
  GK: "골키퍼",
};

export interface TopMover {
  spId: number;
  position: number;
  /** >0 = 라인 내 순위 상승폭, null = 오늘 새로 진입(NEW) */
  delta: number | null;
  matchCount: number;
  /** 선발 횟수 — 동률 판정 기준(matchCount 는 늘 20) */
  usage?: number;
  line: string;
}

/**
 * "오늘의 급상승" 1건 선정 — loadPicks가 이미 채운 delta 재활용(추가 호출 0).
 * 상승폭 최대(동률 시 사용량 큰 카드) 우선, 없으면 NEW 진입 중 사용량 최대.
 * 후보는 각 라인 상위 10위(=화면에 실제 노출되는 목록)로 제한.
 */
export function pickTopMover(byLine: Map<string, PickRow[]>): TopMover | null {
  let riser: (TopMover & { delta: number }) | null = null;
  let newcomer: TopMover | null = null;
  for (const [line, rows] of byLine) {
    for (const r of rows.slice(0, 10)) {
      if (typeof r.delta === "number" && r.delta > 0) {
        if (
          !riser ||
          r.delta > riser.delta ||
          (r.delta === riser.delta && (r.usage ?? 0) > (riser.usage ?? 0))
        ) {
          riser = { spId: r.spId, position: r.position, delta: r.delta, matchCount: r.matchCount, usage: r.usage, line };
        }
      } else if (r.delta === null) {
        if (!newcomer || (r.usage ?? 0) > (newcomer.usage ?? 0)) {
          newcomer = { spId: r.spId, position: r.position, delta: null, matchCount: r.matchCount, usage: r.usage, line };
        }
      }
    }
  }
  return riser ?? newcomer;
}

/**
 * 주간 리포트용 — 급상승(delta>0) + 신규진입(NEW) 카드를 임팩트순으로 최대 limit개.
 * 각 라인 상위 10위 내에서만(=노출 목록과 일치). 상승폭↓ → 사용량↓ 순, NEW는 사용량순 후순위.
 */
export function topMovers(byLine: Map<string, PickRow[]>, limit = 6): TopMover[] {
  const risers: (TopMover & { delta: number })[] = [];
  const newcomers: TopMover[] = [];
  for (const [line, rows] of byLine) {
    for (const r of rows.slice(0, 10)) {
      if (typeof r.delta === "number" && r.delta > 0) {
        risers.push({ spId: r.spId, position: r.position, delta: r.delta, matchCount: r.matchCount, usage: r.usage, line });
      } else if (r.delta === null) {
        newcomers.push({ spId: r.spId, position: r.position, delta: null, matchCount: r.matchCount, usage: r.usage, line });
      }
    }
  }
  risers.sort((a, b) => b.delta - a.delta || (b.usage ?? 0) - (a.usage ?? 0));
  newcomers.sort((a, b) => (b.usage ?? 0) - (a.usage ?? 0));
  return [...risers, ...newcomers].slice(0, limit);
}

/**
 * 라인별 상위 topN 픽의 spId 집합(라인 → Set<spId>).
 * 대조는 정확 포지션 코드가 아니라 "같은 라인 안의 spId"로 한다 —
 * ST=24/25/26처럼 한 포지션이 여러 코드를 가져 정확 코드 매칭은 오탐(거짓 미포함)이 생기기 때문.
 */
export function topPickIdsByLine(
  byLine: Map<string, PickRow[]>,
  topN: number = 10
): Map<string, Set<number>> {
  const out = new Map<string, Set<number>>();
  for (const [line, arr] of byLine) {
    // 인기 TOP 은 크론이 붙인 사용 횟수(usage)로만 정한다. usage 없는 날(크론 누락 — 2026-09-28 실측 0/122행)엔
    // loadPicks 가 유저 조회로 저장된 행으로 대체하는데, 그 행은 **조회한 유저 본인의 선수**라 자기 스쿼드가
    // "인기 TOP10 16/18명"으로 나왔다(다음 날 같은 계정 0/18). 그런 날은 비교 불가로 비워 둔다 → picks=null.
    const ranked = arr.filter((r) => (r.usage ?? 0) > 0);
    out.set(line, new Set(ranked.slice(0, topN).map((r) => r.spId)));
  }
  return out;
}

/** 카드(spId, 포지션 코드)가 자기 라인의 상위 topN 픽에 드는가. */
export function isTopPick(
  idsByLine: Map<string, Set<number>>,
  spId: number,
  positionCode: number
): boolean {
  const line = posLineOf(baseLabelOfCode(positionCode));
  return idsByLine.get(line)?.has(spId) ?? false;
}
