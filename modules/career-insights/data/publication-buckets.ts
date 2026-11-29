export type PublicationBucket = "real_new" | "late_discovered" | "backfill" | "unknown_date";

const DAY_MS = 24 * 60 * 60 * 1000;
const REAL_NEW_MAX_AGE_MS = 7 * DAY_MS;
const LATE_DISCOVERED_MAX_AGE_MS = 30 * DAY_MS;

/**
 * 新增岗位按 published_at 距 now 的年龄分桶；只有 real_new 计入需求增长。
 * 空、非法与未来日期一律 unknown_date；恰好 7 天仍算 real_new，恰好 30 天仍算 late_discovered。
 */
export function classifyPublicationBucket(published_at: string | null | undefined, now: Date): PublicationBucket {
  if (typeof published_at !== "string" || published_at.trim() === "") return "unknown_date";
  const publishedAt = Date.parse(published_at);
  if (!Number.isFinite(publishedAt)) return "unknown_date";
  const age = now.getTime() - publishedAt;
  if (age < 0) return "unknown_date";
  if (age <= REAL_NEW_MAX_AGE_MS) return "real_new";
  if (age <= LATE_DISCOVERED_MAX_AGE_MS) return "late_discovered";
  return "backfill";
}