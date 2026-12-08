import { NexonApiError, nexonFetch } from './client';
import { isOuidLookupNotFound } from './errors';
import type { MatchDetail, MaxDivision, RankerStat, UserBasic } from './types';

/**
 * 닉네임 → 계정 식별자. 닉네임 변경 직후에는 조회 실패 가능.
 * 없는 닉네임에 넥슨이 주는 400(OPENAPI00003/00004)은 이 단계에서만 USER_NOT_FOUND 로 번역한다.
 */
export async function getOuid(nickname: string): Promise<string> {
  try {
    const res = await nexonFetch<{ ouid: string }>('id', { nickname }, 3600);
    return res.ouid;
  } catch (err) {
    if (isOuidLookupNotFound(err)) {
      throw new NexonApiError((err as Error).message, 404, 'USER_NOT_FOUND');
    }
    throw err;
  }
}

export function getUserBasic(ouid: string): Promise<UserBasic> {
  return nexonFetch<UserBasic>('user/basic', { ouid }, 300);
}

export function getMaxDivisions(ouid: string): Promise<MaxDivision[]> {
  return nexonFetch<MaxDivision[]>('user/maxdivision', { ouid }, 3600);
}

/** 매치 ID 목록 (최신순). limit 최대 100. */
export function getUserMatches(
  ouid: string,
  matchtype: number,
  limit = 10,
  offset = 0
): Promise<string[]> {
  return nexonFetch<string[]>(
    'user/match',
    { ouid, matchtype, offset, limit },
    0 // 전적 갱신 버튼이 바로 반영되게
  );
}

/** 매치 상세 — 보관은 match_cache(lib/nexon/cached.ts)가 한다 */
export function getMatchDetail(matchid: string): Promise<MatchDetail> {
  return nexonFetch<MatchDetail>('match-detail', { matchid }, 0);
}

/**
 * 랭커 선수 스탯 — 선수×포지션 조합 배열을 한 번에 조회.
 * players = [{ id: spId, po: spPosition }, ...] (URL 인코딩 JSON)
 * 변동 데이터라 짧은 revalidate만; 장기 보관은 ranker_stats_snapshot 사용.
 */
export async function getRankerStats(
  matchtype: number,
  players: { id: number; po: number }[]
): Promise<RankerStat[]> {
  const raw = await nexonFetch<(RankerStat & { spid?: number })[]>(
    'ranker-stats',
    { matchtype, players: JSON.stringify(players) },
    3600
  );
  // 🔴 넥슨은 선수 ID 를 `spid`(소문자)로 준다(2026-09-19 라이브 실측). 다른 API 의 `spId` 와 다르다.
  // 예전엔 stat.spId 를 그대로 읽어 키가 "undefined:25" 가 됐고, 랭커 데이터가 전부 버려졌다.
  return (raw ?? []).map(({ spid, ...rest }) => ({ ...rest, spId: rest.spId ?? spid ?? 0 }));
}
