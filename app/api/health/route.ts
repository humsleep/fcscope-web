import { getAdmin } from '@/lib/supabase/admin';
import { dbHealth } from '@/lib/health';

export const dynamic = 'force-dynamic';

/** 장애 감시용. 다른 라우트는 DB 가 막혀도 빈 데이터로 200 을 주므로 여기서만 알 수 있다(.github/workflows/health.yml). */
export async function GET() {
  const db = getAdmin();
  let status = dbHealth(null);
  try {
    if (db) status = dbHealth(await db.rpc('db_size_bytes').abortSignal(AbortSignal.timeout(8000)));
  } catch {
    // db_down
  }
  return Response.json({ status }, { status: status === 'ok' ? 200 : 503, headers: { 'Cache-Control': 'no-store' } });
}
