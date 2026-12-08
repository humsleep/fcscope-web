/** 인스턴스 메모리 TTL 캐시. 가득 차면 가장 먼저 넣은 것부터 버린다. */
export class TtlCache {
  private map = new Map<string, { value: string; until: number }>();
  constructor(private readonly max: number) {}

  get(key: string, now = Date.now()): string | undefined {
    const hit = this.map.get(key);
    if (hit && hit.until > now) return hit.value;
    this.map.delete(key);
    return undefined;
  }

  set(key: string, value: string, ttlSec: number, now = Date.now()): void {
    this.map.delete(key);
    if (this.map.size >= this.max) this.map.delete(this.map.keys().next().value!);
    this.map.set(key, { value, until: now + ttlSec * 1000 });
  }
}
