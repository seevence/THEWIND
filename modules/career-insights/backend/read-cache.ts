/**
 * 职业读路径的进程内缓存。
 *
 * catalog / signals / summary 每次请求都要把整张 career_jobs 拉进 Node 再聚合（8.5 万行，
 * 实测 0.7–3.8 秒），而这三个接口本来就声明 `Cache-Control: public, max-age=60`
 * （见 http.ts 的 PUBLIC_CACHE_CONTROL）。这里按同一个 60 秒口径把结果留在进程内：
 * 数据新鲜度不比 HTTP 缓存已经承诺的差，重复请求直接从内存返回，并发请求共享同一次计算
 * （single-flight），避免惊群把数据库再压一遍。
 *
 * TTL 由环境变量 CAREER_READ_CACHE_TTL_MS 控制，缺省 0 = 关闭。测试默认关闭：
 * 同一个进程里「先 seed 再读」必须每次真算，否则会拿到上一次的结果。
 */
export interface ReadCache {
  get<T>(key: string, compute: () => Promise<T>): Promise<T>;
}

interface CacheEntry<T> {
  expiresAt: number;
  value: Promise<T>;
}

/** 解析缓存 TTL（毫秒）；非正数、NaN 与未设置一律视为关闭。 */
export function readCacheTtlMs(raw: string | undefined = process.env.CAREER_READ_CACHE_TTL_MS): number {
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

/** TTL <= 0 返回 null（调用方直接计算），避免在热路径上多一层判断。 */
export function createReadCache(ttlMs: number, now: () => number = Date.now): ReadCache | null {
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) return null;
  const entries = new Map<string, CacheEntry<unknown>>();
  return {
    get<T>(key: string, compute: () => Promise<T>): Promise<T> {
      const hit = entries.get(key) as CacheEntry<T> | undefined;
      if (hit !== undefined && hit.expiresAt > now()) return hit.value;
      const value = compute();
      entries.set(key, { expiresAt: now() + ttlMs, value });
      // 计算失败不留在缓存里：下一次请求重新计算，不把一次数据库故障放大成一个 TTL。
      value.catch(() => {
        if (entries.get(key)?.value === value) entries.delete(key);
      });
      return value;
    },
  };
}
