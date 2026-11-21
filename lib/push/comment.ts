import 'server-only';
import { getAdmin } from '@/lib/supabase/admin';
import { apnsConfigured } from './apns';
import { dispatch } from './cron';
import { commentRecipients } from './policy';

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * 새 댓글 → 글쓴이(답글이면 원 댓글 작성자도) 기기로 푸시. 로그인한 기기만 user_id 가 연결돼 있다(/api/v1/devices).
 * 댓글 등록 응답 뒤에 돈다 — 실패해도 댓글은 이미 저장됐으므로 조용히 넘긴다.
 */
export async function notifyComment(c: { postId: string; commenterId: string; commenterNick: string; parentId: string | null; body: string }) {
  if (!apnsConfigured()) return;
  const db = getAdmin();
  if (!db) return;
  const [{ data: post }, parent] = await Promise.all([
    db.from('community_posts').select('author_id, title').eq('id', c.postId).maybeSingle(),
    c.parentId ? db.from('community_comments').select('author_id').eq('id', c.parentId).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  if (!post) return;
  const parentAuthor = (parent.data as { author_id: string } | null)?.author_id ?? null;
  const to = commentRecipients(c.commenterId, post.author_id, parentAuthor);
  if (!to.length) return;
  const { data: devices } = await db.from('device_tokens').select('token, user_id').eq('platform', 'ios').in('user_id', to);
  if (!devices?.length) return;
  const link = `https://www.fcscope.xyz/community/${c.postId}`;
  const text = `${c.commenterNick}: ${clip(c.body.replace(/\s+/g, ' '), 80)}`;
  await dispatch(
    to.map((uid) => ({
      tokens: devices.filter((d) => d.user_id === uid).map((d) => d.token),
      payload: {
        // 원 댓글 작성자이면서 글쓴이가 아니면 "답글", 나머지는 "댓글"
        title: uid === parentAuthor && uid !== post.author_id ? '💬 내 댓글에 답글이 달렸어요' : `💬 "${clip(post.title, 20)}"에 새 댓글`,
        body: text,
        link,
        collapseId: `comment-${c.postId}`,
      },
    })).filter((g) => g.tokens.length)
  );
}
