import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getAdmin } from '@/lib/supabase/admin';
import { isAdminEmail } from '@/lib/admin-auth';
import { parseScheduleInput } from '@/lib/schedule';

async function requireAdmin() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user && isAdminEmail(user.email) ? user : null;
}

/** 일정 등록 */
export async function POST(request: Request) {
  if (!(await requireAdmin()))
    return NextResponse.json({ error: '권한이 없습니다.' }, { status: 403 });
  const db = getAdmin();
  if (!db)
    return NextResponse.json({ error: '설정이 필요합니다.' }, { status: 503 });

  let payload: Record<string, unknown>;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ error: '잘못된 요청입니다.' }, { status: 400 });
  }
  const parsed = parseScheduleInput(payload);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });

  const { error } = await db.from('schedule_items').insert(parsed.row);
  if (error)
    return NextResponse.json({ error: '등록에 실패했습니다.' }, { status: 500 });
  return NextResponse.json({ ok: true });
}

/** 일정 삭제 — ?id= */
export async function DELETE(request: Request) {
  if (!(await requireAdmin()))
    return NextResponse.json({ error: '권한이 없습니다.' }, { status: 403 });
  const db = getAdmin();
  if (!db)
    return NextResponse.json({ error: '설정이 필요합니다.' }, { status: 503 });
  const id = Number(new URL(request.url).searchParams.get('id'));
  if (!Number.isInteger(id) || id <= 0)
    return NextResponse.json({ error: '잘못된 요청입니다.' }, { status: 400 });
  const { error } = await db.from('schedule_items').delete().eq('id', id);
  if (error)
    return NextResponse.json({ error: '처리에 실패했습니다.' }, { status: 500 });
  return NextResponse.json({ ok: true });
}
