import 'server-only';

/**
 * 크롤러/미리보기 봇 User-Agent 판별.
 *
 * 봇을 구분하는 이유는 차단이 아니라 **비용**이다.
 * `/user` 는 동적 SSR 이라 크롤 1회당 넥슨 최대 36콜을 유발하고,
 * sitemap 이 프로필 500개를 `daily` 로 광고한다.
 *
 * 봇에게는 **이미 캐시된 데이터만** 보여준다(`webCacheMode`, lib/nexon/cached.ts).
 * 브라우저로 위장한 봇은 여기서 못 거른다 — 그래서 웹 조회는 아예 DB 에 저장하지 않는다.
 */
const BOT_UA_RE =
  /(bot|crawl|spider|slurp|mediapartners|facebookexternalhit|embedly|preview|headless|monitor|scanner|curl|wget|python-requests|node-fetch|axios)/i;

export function isBot(userAgent: string | null | undefined): boolean {
  return Boolean(userAgent && BOT_UA_RE.test(userAgent));
}
