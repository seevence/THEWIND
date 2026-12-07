// Worker 与 PostgreSQL 同时由编排拉起时，db 容器 healthy 并不代表数据库已完成 recovery：
// 连接会在启动瞬间报 SQLSTATE 57P03「the database system is starting up」，worker 直接崩溃
// 会触发编排反复重启，还会错过 pg-boss 的 missed: "once" 补跑。启动期的数据库调用在这里
// 短暂重试，超过截止时间才把真实错误抛出去。
const DEFAULT_DEADLINE_MS = 60_000;
const BASE_DELAY_MS = 250;
const MAX_DELAY_MS = 2_000;

export interface DatabaseStartupRetryOptions {
  /** 总共重试多久；超过后抛出最后一次错误。 */
  readonly deadlineMs?: number;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly log?: (line: string) => void;
}

function retryLine(step: string, attempt: number, waitMs: number, error: unknown): string {
  return JSON.stringify({
    level: "warn",
    msg: "database not ready at worker startup, retrying",
    step,
    attempt,
    waitMs,
    error: String(error).slice(0, 200),
  });
}

export async function retryDatabaseStartup<T>(
  step: string,
  fn: () => Promise<T>,
  options: DatabaseStartupRetryOptions = {},
): Promise<T> {
  const deadlineMs = options.deadlineMs ?? DEFAULT_DEADLINE_MS;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const log = options.log ?? ((line: string) => console.warn(line));
  const startedAt = now();
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      if (now() - startedAt >= deadlineMs) {
        throw error;
      }
      const waitMs = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** (attempt - 1));
      log(retryLine(step, attempt, waitMs, error));
      await sleep(waitMs);
    }
  }
}
