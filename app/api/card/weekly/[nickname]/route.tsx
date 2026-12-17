import { getOuid, getUserBasic, getUserMatches } from "@/lib/nexon/api";
import { getMatchDetailsBatch, webCacheMode } from "@/lib/nexon/cached";
import { summarizeMatch, type MatchSummary } from "@/lib/nexon/summary";
import { weeklyRecap, weeklyStamp } from "@/lib/nexon/weekly";
import { renderCard } from "@/lib/card/render";
import { limitNexonFanout } from "@/lib/security/rate-limit";

export const runtime = "nodejs";

/**
 * 주간 성적표 카드 — "이번 주 3승 1패 · 평균 스코어 8.2" 9:16 자랑 카드.
 * 이미 있는 최근 경기만 사용(추가 넥슨 팬아웃은 카드 렌더용 1회). rival/streak 카드와 동일 파이프라인.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ nickname: string }> }
) {
  const rl = limitNexonFanout(req.headers, "card");
  if (!rl.ok)
    return new Response("rate limited", {
      status: 429,
      headers: { "Retry-After": String(rl.retryAfter) },
    });

  const { nickname } = await params;
  let decoded: string;
  try {
    decoded = decodeURIComponent(nickname);
  } catch {
    return new Response("bad request", { status: 400 });
  }

  try {
    const ouid = await getOuid(decoded);
    const basic = await getUserBasic(ouid);

    const ids = await getUserMatches(ouid, 50, 30) /* 앱·페이지와 같은 30경기 */.catch(() => [] as string[]);
    // 웹 조회는 캐시에 남지 않으므로 사람이 누르면 넥슨에서 받는다. 링크 미리보기 봇은 캐시만.
    const details = await getMatchDetailsBatch(ids, webCacheMode(req.headers.get("user-agent")));
    const summaries: MatchSummary[] = [];
    for (const d of details) {
      const s = summarizeMatch(d, ouid);
      if (s) summaries.push(s);
    }

    // 캐시에 없을 뿐인데 "기록 없음" 카드를 하루 동안 캐시시키지 않는다.
    if (ids.length > 0 && summaries.length === 0) return new Response("no cached matches", { status: 404 });
    const w = weeklyRecap(summaries);
    if (w.games === 0) {
      return renderCard({
        kicker: "주간 리포트",
        title: "—",
        subtitle: `${basic.nickname} · 최근 7일 공식경기 없음`,
        footerUrl: "fcscope",
      });
    }

    const color: "gold" | "lime" | "lose" =
      w.winRate >= 60 ? "gold" : w.winRate >= 45 ? "lime" : "lose";
    return renderCard({
      kicker: "주간 리포트",
      title: `${w.win}승 ${w.draw}무 ${w.lose}패`,
      subtitle: `${basic.nickname} · 최근 7일 ${w.games}경기`,
      // 스탬프 색은 문구의 의미로(연승은 승률이 낮아도 좋은 사건). 승률 배지는 승률 기준 그대로.
      stamp: weeklyStamp(w),
      badges: [
        { label: "승률", value: `${w.winRate}%`, color },
        { label: "평균 스코어", value: w.avgScore.toFixed(1) },
        { label: "득실", value: `${w.goalsFor}:${w.goalsAgainst}` },
      ],
      footerUrl: "fcscope",
    });
  } catch {
    return new Response("not found", { status: 404 });
  }
}
