// 0027 이 350MB 에서 캐시를 비운다. 여기까지 왔다면 안전장치가 못 막은 것이다(무료 한도 500MB).
export const DB_ALERT_BYTES = 430 * 1024 * 1024;

export function dbHealth(res: { data: unknown; error: unknown } | null): 'ok' | 'db_down' | 'db_nearly_full' {
  if (!res || res.error || typeof res.data !== 'number') return 'db_down';
  return res.data > DB_ALERT_BYTES ? 'db_nearly_full' : 'ok';
}
