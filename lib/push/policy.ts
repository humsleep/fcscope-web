/**
 * 푸시 발송 정책 — 서버 의존성 없는 순수 함수(단위 테스트 대상).
 */

export const APNS_PRODUCTION = 'https://api.push.apple.com';
export const APNS_SANDBOX = 'https://api.sandbox.push.apple.com';

/**
 * APNS_SANDBOX 해석 — '1' 또는 'true' 일 때만 샌드박스.
 * 예전엔 truthy 검사라 "0"/"false" 도 샌드박스로 가서, 운영 토큰이 전부 BadDeviceToken 으로 보였다
 * (→ 무효 토큰 정리가 device_tokens 를 비울 수 있었다).
 */
export function apnsHost(sandboxEnv: string | undefined): string {
  const v = (sandboxEnv ?? '').trim().toLowerCase();
  return v === '1' || v === 'true' ? APNS_SANDBOX : APNS_PRODUCTION;
}

export interface PushResult {
  token: string;
  /** HTTP 상태. 0 = 네트워크/세션 오류·타임아웃(APNs 판정 아님 → 절대 삭제 대상 아님) */
  status: number;
  reason?: string;
}

/** 무효 토큰 판별(삭제 후보) */
export function isDeadToken(r: PushResult): boolean {
  return r.status === 410 || (r.status === 400 && (r.reason === 'BadDeviceToken' || r.reason === 'DeviceTokenNotForTopic'));
}

/** 서킷 브레이커: 이만큼 이상 보낸 실행에서 */
export const DEAD_BREAKER_MIN_BATCH = 5;
/** 무효 판정이 이 비율을 넘으면 삭제하지 않는다 */
export const DEAD_BREAKER_MAX_RATIO = 0.5;

/**
 * 무효 토큰을 지워도 되는가.
 * 실제 기기가 한 번에 절반 넘게 죽는 일은 없다 — 그렇게 보이면 환경 설정 오류(샌드박스/번들 ID/키)다.
 * 그 상태로 지우면 첫 크론이 device_tokens 를 통째로 비우므로, 삭제를 건너뛰고 결과에 보고한다.
 */
export function deadTokenDecision(total: number, dead: number): { delete: boolean; tripped: boolean } {
  if (dead <= 0 || total <= 0) return { delete: false, tripped: false };
  const tripped = total >= DEAD_BREAKER_MIN_BATCH && dead / total > DEAD_BREAKER_MAX_RATIO;
  return { delete: !tripped, tripped };
}

/** 댓글 알림 받을 사람 — 글쓴이와(답글이면) 원 댓글 작성자. 본인 댓글엔 알리지 않는다. */
export function commentRecipients(commenterId: string, postAuthorId: string | null, parentAuthorId: string | null): string[] {
  return [...new Set([postAuthorId, parentAuthorId])].filter((id): id is string => !!id && id !== commenterId);
}

/** 즐겨찾기 알림에 쓰는 최소 경기 정보(MatchSummary 의 부분집합) */
export interface FavMatch { matchDate: string; result: '승' | '무' | '패' | '?' }

export const FAV_STREAK_MIN = 3;
export const FAV_BUSY_MIN = 5;
const DAY_MS = 86_400_000;

function matchTime(raw: string): number {
  // lib/nexon/weekly.ts 의 toTime 과 같은 해석 — 시간대 표기가 없으면 Z 로 본다
  return new Date(raw.endsWith('Z') || raw.includes('+') ? raw : `${raw}Z`).getTime();
}

/**
 * 즐겨찾기 구단주의 오늘 하이라이트 — 최근 24시간 안에 경기가 있을 때만.
 * 현재 연승이 3 이상이면 연승, 아니면 24시간 안에 5경기 이상 했을 때 하루 성적. 둘 다 아니면 null(빈 알림 금지).
 * 최신 경기가 24시간보다 오래됐으면 어제 보낸 연승을 또 보내지 않도록 null.
 */
export function favoriteHighlight(matches: FavMatch[], now: number = Date.now()):
  | { kind: 'streak'; streak: number }
  | { kind: 'busy'; games: number; win: number; lose: number }
  | null {
  const sorted = matches
    .map((m) => ({ ...m, t: matchTime(m.matchDate) }))
    .filter((m) => !Number.isNaN(m.t))
    .sort((a, b) => b.t - a.t);
  if (!sorted.length || sorted[0].t < now - DAY_MS) return null;
  let streak = 0;
  for (const m of sorted) {
    if (m.result !== '승') break;
    streak++;
  }
  if (streak >= FAV_STREAK_MIN) return { kind: 'streak', streak };
  const today = sorted.filter((m) => m.t >= now - DAY_MS);
  if (today.length < FAV_BUSY_MIN) return null;
  return {
    kind: 'busy',
    games: today.length,
    win: today.filter((m) => m.result === '승').length,
    lose: today.filter((m) => m.result === '패').length,
  };
}

/** 한 번에 이보다 많이 "새 클래스"로 보이면 메타데이터 이상(ID 재배치 등)으로 보고 알리지 않는다 */
export const NEW_SEASON_MAX = 5;

/**
 * 시즌 메타데이터 비교. seen 이 비었으면 첫 실행 — 전부 기록만 하고 알리지 않는다.
 * 반환 fresh = 처음 보는 시즌, notify = 푸시를 보낼지.
 */
export function newSeasons<T extends { seasonId: number }>(all: T[], seen: Set<number>): { fresh: T[]; notify: boolean } {
  const fresh = all.filter((s) => !seen.has(s.seasonId));
  return { fresh, notify: seen.size > 0 && fresh.length > 0 && fresh.length <= NEW_SEASON_MAX };
}
