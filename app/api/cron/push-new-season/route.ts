import { NextResponse } from 'next/server';
import { getAdmin } from '@/lib/supabase/admin';
import { apnsConfigured } from '@/lib/push/apns';
import { cronAuthorized, dispatch, loadDevices } from '@/lib/push/cron';
import { newSeasons } from '@/lib/push/policy';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const SEASON_META = 'https://open.api.nexon.com/static/fconline/meta/seasonid.json';

/**
 * 새 클래스 출시 푸시 — 매일 KST 18시. 정기점검(목요일)에 새 클래스가 풀리면 그날 저녁에 알린다.
 * 넥슨 시즌 메타데이터를 season_seen(0025)과 비교한다. 첫 실행은 기록만 한다.
 */
export async function GET(req: Request) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const db = getAdmin();
  if (!db) return NextResponse.json({ error: 'db not configured' }, { status: 503 });
  const res = await fetch(SEASON_META, { cache: 'no-store' });
  if (!res.ok) return NextResponse.json({ error: `seasonid ${res.status}` }, { status: 502 });
  const all = ((await res.json()) as { seasonId: number; className: string }[]).filter((s) => Number.isInteger(s.seasonId) && s.className);
  if (!all.length) return NextResponse.json({ error: 'empty seasonid' }, { status: 502 });

  const { data, error } = await db.from('season_seen').select('season_id');
  if (error) return NextResponse.json({ error: 'season_seen missing — 0025 마이그레이션 적용 필요' }, { status: 500 });
  const { fresh, notify } = newSeasons(all, new Set((data ?? []).map((r) => r.season_id as number)));
  if (!fresh.length) return NextResponse.json({ fresh: 0 });

  // 먼저 기록 — 발송이 실패해도 다음 날 같은 클래스를 또 보내지 않게
  const { error: insErr } = await db.from('season_seen').upsert(fresh.map((s) => ({ season_id: s.seasonId, class_name: s.className })), { onConflict: 'season_id' });
  if (insErr) return NextResponse.json({ error: 'season_seen insert failed' }, { status: 500 });
  if (!notify || !apnsConfigured()) return NextResponse.json({ fresh: fresh.length, notified: false });

  const names = fresh.map((s) => s.className.split(/[(（]/)[0].trim() || s.className);
  const devices = await loadDevices('meta');
  const r = await dispatch([
    {
      tokens: devices.map((d) => d.token),
      payload: {
        title: `🆕 새 클래스 출시 — ${names.join(', ')}`,
        body: '새 시즌 카드가 풀렸어요. 랭커들이 벌써 쓰는지 선수 탭 픽 랭킹에서 확인해 보세요.',
        link: 'https://www.fcscope.xyz/meta',
        collapseId: 'new-season',
      },
    },
  ]);
  return NextResponse.json({ fresh: fresh.length, names, devices: devices.length, ...r });
}
