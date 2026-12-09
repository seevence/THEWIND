import type { Db } from "@aihot/backend/db";
import type {
  CareerShortTermTrendV1,
  CareerTrendState,
  CareerTrendWeekV1,
} from "../contracts/insights.ts";
import { classifyPublicationBucket } from "../data/publication-buckets.ts";

export interface CareerShortTermTrendOptions {
  window_days?: number;
  min_real_new?: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const EPOCH_ISO = "1970-01-01T00:00:00.000Z";
const MAX_SET_CHANGE_RATIO = 0.2;
const GONE_CONFIRMED_BATCHES = 3;
const EVIDENCE_LIMIT = 10;
const DEFAULT_WINDOW_DAYS = 30;
const DEFAULT_MIN_REAL_NEW = 5;

interface BatchRow {
  batch_id: string;
  source_key: string;
  fetched_at: Date;
  complete: boolean | null;
  observed_at: Date | null;
}

interface MemberRow {
  batch_id: string;
  job_ids: string[];
}

interface JobDetailRow {
  id: string;
  company_name: string;
  published_at: string | null;
}

interface Batch {
  batch_id: string;
  source_key: string;
  fetched_at: number;
  observed_at: number;
  complete: boolean | null;
  /** 该批次采到的岗位 id。同一岗位在一个批次里可能有多条观测，Set 天然去重。 */
  jobs: Set<string>;
}

interface WeekBucket {
  real_new: number;
  late_discovered: number;
  backfill: number;
  unknown_date: number;
  gone_confirmed: number;
  rolling: number;
  coverage_complete: boolean | null;
  realNewCompanies: Map<string, number>;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** 时间列的毫秒值：postgres.js 给的是 Date，其它驱动可能给字符串或数字。 */
function toMillis(value: Date | string | number): number {
  return value instanceof Date ? value.getTime() : new Date(value).getTime();
}

/** 北京时间（UTC+8，无夏令时）自然周的周一，返回 YYYY-MM-DD。 */
function beijingWeekStart(time: number): string {
  const shifted = new Date(time + 8 * 60 * 60 * 1000);
  const daysSinceMonday = (shifted.getUTCDay() + 6) % 7;
  return new Date(shifted.getTime() - daysSinceMonday * DAY_MS).toISOString().slice(0, 10);
}

function mergeCoverage(left: boolean | null, right: boolean | null): boolean | null {
  if (left === false || right === false) return false;
  if (left === null || right === null) return null;
  return true;
}


export async function loadCareerShortTermTrend(
  db: Db,
  options: CareerShortTermTrendOptions = {},
): Promise<CareerShortTermTrendV1> {
  const windowDays = options.window_days ?? DEFAULT_WINDOW_DAYS;
  const minRealNew = options.min_real_new ?? DEFAULT_MIN_REAL_NEW;

  // 每个来源只读取当前窗口及窗口前最近一个基线批次；空 run 也保留为空批次。
  // 批次头一次取回（12k 行），岗位成员按批次聚成数组再一次取回：原先是 80 万行 × 10 列的宽表，
  // 其中 content_hash / company_name / published_at 只有「新增岗位」才用得上，现在改成按需再取。
  const batchRows = await db<BatchRow[]>`
    WITH bounds AS (
      SELECT MAX(fetched_at) AS latest_at
      FROM career_ingest_runs
      WHERE kind = 'jobs'
    )
    SELECT r.id AS batch_id, r.source_key, r.fetched_at, r.complete,
           MAX(o.observed_at) AS observed_at
    FROM career_ingest_runs r
    CROSS JOIN bounds
    LEFT JOIN career_job_observations o ON o.batch_id = r.id
    WHERE r.kind = 'jobs'
      AND (
        r.fetched_at >= bounds.latest_at - (${windowDays} * INTERVAL '1 day')
        OR r.fetched_at = (
          SELECT MAX(previous_run.fetched_at)
          FROM career_ingest_runs previous_run
          WHERE previous_run.kind = 'jobs'
            AND previous_run.source_key = r.source_key
            AND previous_run.fetched_at < bounds.latest_at - (${windowDays} * INTERVAL '1 day')
        )
      )
    GROUP BY r.id, r.source_key, r.fetched_at, r.complete`;

  const memberRows = batchRows.length === 0 ? [] : await db<MemberRow[]>`
    SELECT batch_id, array_agg(job_id::text) AS job_ids
    FROM career_job_observations
    WHERE batch_id = ANY(${batchRows.map((row) => row.batch_id)}::uuid[])
    GROUP BY batch_id`;
  const jobsByBatch = new Map(memberRows.map((row) => [row.batch_id, row.job_ids]));

  const batchesById = new Map<string, Batch>();
  let earliest = Number.POSITIVE_INFINITY;
  let latest = Number.NEGATIVE_INFINITY;
  for (const row of batchRows) {
    const fetchedAt = toMillis(row.fetched_at);
    earliest = Math.min(earliest, fetchedAt);
    latest = Math.max(latest, fetchedAt);
    batchesById.set(row.batch_id, {
      batch_id: row.batch_id,
      source_key: row.source_key,
      fetched_at: fetchedAt,
      observed_at: row.observed_at === null ? fetchedAt : toMillis(row.observed_at),
      complete: row.complete,
      jobs: new Set(jobsByBatch.get(row.batch_id) ?? []),
    });
  }

  // 新增岗位的公司与发布日期：只有 real_new 计数、头部公司占比与证据列表用得到。
  const jobDetails = new Map<string, JobDetailRow>();
  for (const row of await db<JobDetailRow[]>`SELECT id, company_name, published_at FROM career_jobs`) {
    jobDetails.set(row.id, row);
  }
  const batches = [...batchesById.values()];
  const bySource = new Map<string, Batch[]>();
  for (const batch of batches) {
    const list = bySource.get(batch.source_key) ?? [];
    list.push(batch);
    bySource.set(batch.source_key, list);
  }
  for (const list of bySource.values()) {
    list.sort((left, right) => left.fetched_at - right.fetched_at || left.batch_id.localeCompare(right.batch_id));
  }

  const observationDays = batches.length === 0 ? 0 : (latest - earliest) / DAY_MS;
  const weeks = new Map<string, WeekBucket>();
  const reasons: string[] = [];
  const realNewEvidence: Array<{ job_id: string; observed_at: number }> = [];
  let coverageChanged = false;

  const weekOf = (batch: Batch): WeekBucket => {
    const start = beijingWeekStart(batch.observed_at);
    let week = weeks.get(start);
    if (!week) {
      week = {
        real_new: 0,
        late_discovered: 0,
        backfill: 0,
        unknown_date: 0,
        gone_confirmed: 0,
        rolling: 0,
        coverage_complete: batch.complete,
        realNewCompanies: new Map(),
      };
      weeks.set(start, week);
    } else {
      week.coverage_complete = mergeCoverage(week.coverage_complete, batch.complete);
    }
    return week;
  };

  for (const [sourceKey, sourceBatches] of bySource) {
    const known = new Set<string>(sourceBatches[0]?.jobs ?? []);
    // 每个岗位连续在覆盖完整批次中缺席的次数；确认下架后不再重复计数，重新出现则重置。
    const absence = new Map<string, { count: number; confirmed: boolean }>();
    for (let index = 1; index < sourceBatches.length; index += 1) {
      const previous = sourceBatches[index - 1]!;
      const current = sourceBatches[index]!;
      const currentWeek = weekOf(current);
      // 只用集合差：added 的明细决定周桶与证据，removed 只进变化率。
      const added: string[] = [];
      for (const jobId of current.jobs) if (!previous.jobs.has(jobId)) added.push(jobId);
      let removed = 0;
      for (const jobId of previous.jobs) if (!current.jobs.has(jobId)) removed += 1;

      const changeRatio = (added.length + removed) / Math.max(previous.jobs.size, 1);
      if (changeRatio > MAX_SET_CHANGE_RATIO) {
        coverageChanged = true;
        reasons.push(
          `来源 ${sourceKey} 在 ${new Date(current.observed_at).toISOString()} 的相邻批次岗位集合变化超过 20%，不输出需求升降结论`,
        );
      }

      for (const jobId of added) {
        const job = jobDetails.get(jobId);
        if (!job) continue;
        const bucket = classifyPublicationBucket(job.published_at, new Date(current.observed_at));
        currentWeek[bucket] += 1;
        if (bucket === "real_new") {
          currentWeek.realNewCompanies.set(job.company_name, (currentWeek.realNewCompanies.get(job.company_name) ?? 0) + 1);
          realNewEvidence.push({ job_id: jobId, observed_at: current.fetched_at });
        }
      }

      const currentKeys = current.jobs;
      for (const key of known) {
        const state = absence.get(key) ?? { count: 0, confirmed: false };
        if (currentKeys.has(key)) {
          absence.set(key, { count: 0, confirmed: false });
          continue;
        }
        if (current.complete === true) {
          state.count += 1;
          if (state.count >= GONE_CONFIRMED_BATCHES) {
            if (!state.confirmed) currentWeek.gone_confirmed += 1;
            state.confirmed = true;
          } else {
            currentWeek.rolling += 1;
          }
        } else if (!state.confirmed) {
          currentWeek.rolling += 1;
        }
        absence.set(key, state);
      }
      for (const key of currentKeys) known.add(key);
    }
  }

  const weekList: CareerTrendWeekV1[] = [...weeks.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([weekStart, week]) => {
      const topCompany = Math.max(0, ...week.realNewCompanies.values());
      return {
        week_start: weekStart,
        real_new: week.real_new,
        late_discovered: week.late_discovered,
        backfill: week.backfill,
        unknown_date: week.unknown_date,
        gone_confirmed: week.gone_confirmed,
        rolling: week.rolling,
        coverage_complete: week.coverage_complete,
        sample_size: week.real_new + week.late_discovered + week.backfill + week.unknown_date,
        top_company_share: week.real_new === 0 ? null : round2(topCompany / week.real_new),
      };
    });

  const realNewTotal = weekList.reduce((sum, week) => sum + week.real_new, 0);
  const weeklyAverage = weekList.length === 0 ? 0 : realNewTotal / weekList.length;
  const anyIncomplete = batches.some((batch) => batch.complete === false);
  const anyCoverageUnknown = batches.some((batch) => batch.complete === null);
  const hasAdjacentBatch = [...bySource.values()].some((sourceBatches) => sourceBatches.length >= 2);

  let state: CareerTrendState;
  if (!hasAdjacentBatch) {
    state = "snapshot";
    if (batches.length === 0) reasons.push("尚无采集批次，仅输出快照");
    else if (batches.length === 1) reasons.push("仅有 1 个采集批次，仅输出快照事实");
    else reasons.push("每个来源均只有 1 个采集批次，仅输出快照事实");
  } else if (coverageChanged) {
    state = "insufficient";
  } else if (weeklyAverage < minRealNew) {
    state = "insufficient";
    reasons.push(`真实新增周均 ${round2(weeklyAverage)} 个，低于 ${minRealNew} 个，样本不足`);
  } else if (observationDays < windowDays || anyIncomplete || anyCoverageUnknown) {
    state = "change";
    if (observationDays < windowDays) {
      reasons.push(`观察窗口 ${round2(observationDays)} 天（不足 ${windowDays} 天），仅输出批次变动事实`);
    }
    if (anyIncomplete) reasons.push("存在覆盖不完整的采集批次，仅输出批次变动事实");
    if (anyCoverageUnknown) reasons.push("存在覆盖状态未知的采集批次，仅输出批次变动事实");
  } else {
    state = "trend";
    reasons.push("观察期与覆盖满足要求；趋势仅基于本站采集样本，仅供参考");
  }

  const evidenceJobIds: string[] = [];
  const seenJobs = new Set<string>();
  const orderedEvidence = realNewEvidence.sort(
    (left, right) => right.observed_at - left.observed_at || left.job_id.localeCompare(right.job_id),
  );
  for (const event of orderedEvidence) {
    if (seenJobs.has(event.job_id)) continue;
    seenJobs.add(event.job_id);
    evidenceJobIds.push(event.job_id);
    if (evidenceJobIds.length >= EVIDENCE_LIMIT) break;
  }

  return {
    state,
    observation_days: round2(observationDays),
    window_days: windowDays,
    weeks: weekList,
    reasons,
    evidence_job_ids: evidenceJobIds,
    generated_at: batches.length === 0 ? EPOCH_ISO : new Date(latest).toISOString(),
  };
}