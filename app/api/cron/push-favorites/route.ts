import { NextResponse } from 'next/server';
import { getOuid, getUserMatches } from '@/lib/nexon/api';
import { getMatchDetailsBatch } from '@/lib/nexon/cached';
import { summarizeMatch, type MatchSummary } from '@/lib/nexon/summary';
import { apnsConfigured } from '@/lib/push/apns';
import { cronAuthorized, dispatch, loadDevices } from '@/lib/push/cron';
import { favoriteHighlight } from '@/lib/push/policy';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/** 넥슨 팬아웃 상한 — 최근 접속 기기의 즐겨찾기부터. shortcut: 고유 즐겨찾기가 이보다 많으면 뒤쪽은 빠진다, 사용자가 늘면 배치를 나눈다 */
const MAX_NICKS = 200;

/**
 * 즐겨찾기 구단주 하이라이트 — 매일 KST 23시. 기기당 하루 1통, 가장 큰 연승(없으면 가장 바쁜 하루) 하나만.
 * 최근 10경기만 본다. 하이라이트가 없으면 보내지 않는다(빈 알림 금지).
 */
export async function GET(req: Request) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  if (!apnsConfigured()) return NextResponse.json({ error: 'apns not configured' }, { status: 503 });
  const devices = await loadDevices('favorites');
  const nicks = new Map<string, string>(); // 소문자 → 원래 표기
  for (const d of devices) for (const f of d.favorites ?? []) if (nicks.size < MAX_NICKS && !nicks.has(f.toLowerCase())) nicks.set(f.toLowerCase(), f);

  const hl = new Map<string, NonNullable<ReturnType<typeof favoriteHighlight>>>();
  let lookupFailed = 0;
  for (const [lower, nick] of nicks) {
    try {
      const ouid = await getOuid(nick);
      const details = await getMatchDetailsBatch(await getUserMatches(ouid, 50, 10), 'store');
      const h = favoriteHighlight(details.map((d) => summarizeMatch(d, ouid)).filter((m): m is MatchSummary => m !== null));
      if (h) hl.set(lower, h);
    } catch {
      lookupFailed++;
    }
  }
  const rank = (h: NonNullable<ReturnType<typeof favoriteHighlight>>) => (h.kind === 'streak' ? 100 + h.streak : h.games);
  const groups = devices.flatMap((d) => {
    const best = (d.favorites ?? [])
      .map((f) => ({ nick: nicks.get(f.toLowerCase()) ?? f, h: hl.get(f.toLowerCase()) }))
      .filter((x): x is { nick: string; h: NonNullable<typeof x.h> } => !!x.h)
      .sort((a, b) => rank(b.h) - rank(a.h))[0];
    if (!best) return [];
    const { nick, h } = best;
    const text = h.kind === 'streak'
      ? { title: `🔥 ${nick}님 지금 ${h.streak}연승 중`, body: '즐겨찾기한 구단주가 불붙었어요. 어떤 스쿼드로 이기는지 확인해 보세요.' }
      : { title: `⚽ ${nick}님 오늘 ${h.games}경기`, body: `${h.win}승 ${h.lose}패. 오늘 경기 흐름을 확인해 보세요.` };
    return [{ tokens: [d.token], payload: { ...text, link: `https://www.fcscope.xyz/user/${encodeURIComponent(nick)}`, collapseId: 'favorites' } }];
  });
  const r = await dispatch(groups);
  return NextResponse.json({ devices: devices.length, nicknames: nicks.size, highlights: hl.size, lookupFailed, ...r });
}
