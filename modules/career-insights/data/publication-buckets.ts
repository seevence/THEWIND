export type PublicationBucket = "real_new" | "late_discovered" | "backfill" | "unknown_date";

const DAY_MS = 24 * 60 * 60 * 1000;
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const REAL_NEW_MAX_AGE_MS = 7 * DAY_MS;
const LATE_DISCOVERED_MAX_AGE_MS = 30 * DAY_MS;
const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseDateOnlyDay(value: string): number | null {
  const match = DATE_ONLY_PATTERN.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const timestamp = Date.UTC(year, month - 1, day);
  const parsed = new Date(timestamp);
  if (
    parsed.getUTCFullYear() !== year
    || parsed.getUTCMonth() !== month - 1
    || parsed.getUTCDate() !== day
  ) {
    return null;
  }
  return timestamp / DAY_MS;
}

function bucketByAge(age: number, dayBased: boolean): PublicationBucket {
  if (age < 0) return "unknown_date";
  const realNewLimit = dayBased ? 7 : REAL_NEW_MAX_AGE_MS;
  const lateDiscoveredLimit = dayBased ? 30 : LATE_DISCOVERED_MAX_AGE_MS;
  if (age <= realNewLimit) return "real_new";
  if (age <= lateDiscoveredLimit) return "late_discovered";
  return "backfill";
}

/**
 * 日期型发布时间按北京自然日分桶，时间戳按实际时长分桶；只有 real_new 计入需求增长。
 * 空、非法与未来日期一律 unknown_date；恰好 7 天仍算 real_new，恰好 30 天仍算 late_discovered。
 */
export function classifyPublicationBucket(published_at: string | null | undefined, now: Date): PublicationBucket {
  if (typeof published_at !== "string" || published_at.trim() === "" || !Number.isFinite(now.getTime())) {
    return "unknown_date";
  }
  const value = published_at.trim();
  if (DATE_ONLY_PATTERN.test(value)) {
    const publishedDay = parseDateOnlyDay(value);
    if (publishedDay === null) return "unknown_date";
    const nowDay = Math.floor((now.getTime() + BEIJING_OFFSET_MS) / DAY_MS);
    return bucketByAge(nowDay - publishedDay, true);
  }
  const publishedAt = Date.parse(value);
  if (!Number.isFinite(publishedAt)) return "unknown_date";
  return bucketByAge(now.getTime() - publishedAt, false);
}