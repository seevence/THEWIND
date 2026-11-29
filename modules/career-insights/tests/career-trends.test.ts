// 短期趋势聚合：以观测批次（而非 career_jobs 库存）为证据源，覆盖 snapshot/change/trend/insufficient
// 四态、事件时间分桶、窗口过滤、精确批次排序、真实新增证据、覆盖降级与零事件观测周。
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, beforeEach, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { loadCareerShortTermTrend } from "../backend/career-trends.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const SOURCE = "test-trend-source";

interface SeedJob {
  id: string;
  job_key: string;
}

interface BatchOptions {
  sourceKey?: string;
  fetchedAt?: number;
  batchId?: string;
}

async function addJob(
  jobKey: string,
  publishedAt: string | null = null,
  companyName = "趋势公司",
  sourceKey = SOURCE,
): Promise<SeedJob> {
  const id = randomUUID();
  await sql`
    INSERT INTO career_jobs (id, source_key, job_key, company_name, title, official_url, role_family,
      degree, employment_type, student_friendly, collector_version, content_hash, raw_text,
      published_at, fetched_at, first_seen_at, last_seen_at, created_at, updated_at)
    VALUES (${id}, ${sourceKey}, ${jobKey}, ${companyName}, '算法工程师',
      ${`https://example.org/jobs/${jobKey}`}, 'ai_algorithm', 'bachelor', 'experienced', 'no',
      'test-1', md5(${jobKey}), '岗位文本', ${publishedAt}, now(), now(), now(), now(), now())`;
  return { id, job_key: jobKey };
}

async function addBaseJobs(count: number, sourceKey = SOURCE, keyPrefix = "base"): Promise<SeedJob[]> {
  const jobs: SeedJob[] = [];
  for (let index = 0; index < count; index += 1) {
    jobs.push(await addJob(`${keyPrefix}-${index}`, null, "趋势公司", sourceKey));
  }
  return jobs;
}

async function addBatch(
  observedAt: number,
  complete: boolean | null,
  jobs: SeedJob[],
  options: BatchOptions = {},
): Promise<void> {
  const observedAtIso = new Date(observedAt).toISOString();
  const fetchedAtIso = new Date(options.fetchedAt ?? observedAt).toISOString();
  const sourceKey = options.sourceKey ?? SOURCE;
  const runId = options.batchId ?? randomUUID();
  await sql`
    INSERT INTO career_ingest_runs (id, kind, source_key, fetched_at, collector_version, data_origin, status, complete)
    VALUES (${runId}, 'jobs', ${sourceKey}, ${fetchedAtIso}::timestamptz, 'test-1', 'live', 'ok', ${complete})`;
  for (const job of jobs) {
    await sql`
      INSERT INTO career_job_observations (job_id, observed_at, content_hash, collector_version, source_url, raw_excerpt, batch_id)
      VALUES (${job.id}, ${observedAtIso}::timestamptz, md5(${job.job_key}), 'test-1',
        ${`https://example.org/jobs/${job.job_key}`}, '节选', ${runId})`;
  }
}

function dateOnly(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}

beforeEach(async () => {
  await sql`TRUNCATE career_policy_job_links, career_job_observations, career_jobs, career_ingest_runs RESTART IDENTITY CASCADE`;
});

after(async () => {
  await closeDb();
});

test("an empty table returns a snapshot without weeks", async () => {
  const trend = await loadCareerShortTermTrend(sql);

  assert.equal(trend.state, "snapshot");
  assert.equal(trend.observation_days, 0);
  assert.equal(trend.window_days, 30);
  assert.deepEqual(trend.weeks, []);
  assert.deepEqual(trend.evidence_job_ids, []);
  assert.equal(trend.generated_at, "1970-01-01T00:00:00.000Z");
});

test("a single batch is only a snapshot", async () => {
  const now = Date.now();
  const base = await addBaseJobs(3);
  await addBatch(now - DAY_MS, true, base);

  const trend = await loadCareerShortTermTrend(sql);

  assert.equal(trend.state, "snapshot");
  assert.deepEqual(trend.weeks, [], "no adjacent batch pair means no change events");
  assert.ok(trend.reasons.some((reason) => reason.includes("1 个采集批次")));
});

test("a short observation window yields change with real_new evidence", async () => {
  const now = Date.now();
  const base = await addBaseJobs(5);
  const added = await addJob("new-1", dateOnly(now - 3 * DAY_MS));
  await addBatch(now - 10 * DAY_MS, true, base);
  await addBatch(now - 2 * DAY_MS, true, [...base, added]);

  const trend = await loadCareerShortTermTrend(sql, { min_real_new: 0 });

  assert.equal(trend.state, "change");
  assert.equal(trend.observation_days, 8);
  assert.ok(trend.reasons.some((reason) => reason.includes("不足 30 天")));
  assert.equal(trend.weeks.length, 1);
  assert.equal(trend.weeks[0]!.real_new, 1);
  assert.equal(trend.weeks[0]!.sample_size, 1);
  assert.equal(trend.weeks[0]!.coverage_complete, true);
  assert.deepEqual(trend.evidence_job_ids, [added.id]);
  assert.equal(trend.generated_at, new Date(now - 2 * DAY_MS).toISOString());
});

test("additions are bucketed by published_at and a >20% set change forces insufficient", async () => {
  const now = Date.now();
  const anchor = await addJob("anchor");
  const realNew = await addJob("new-real", dateOnly(now - 3 * DAY_MS));
  const late = await addJob("new-late", dateOnly(now - 17 * DAY_MS));
  const backfill = await addJob("new-backfill", dateOnly(now - 62 * DAY_MS));
  const unknown = await addJob("new-unknown", null);
  await addBatch(now - 10 * DAY_MS, true, [anchor]);
  await addBatch(now - 2 * DAY_MS, true, [anchor, realNew, late, backfill, unknown]);

  const trend = await loadCareerShortTermTrend(sql);

  assert.equal(trend.state, "insufficient", "4 additions over 1 previous job exceed the 20% set-change gate");
  assert.ok(trend.reasons.some((reason) => reason.includes("20%")));
  assert.equal(trend.weeks.length, 1);
  const week = trend.weeks[0]!;
  assert.equal(week.real_new, 1);
  assert.equal(week.late_discovered, 1);
  assert.equal(week.backfill, 1);
  assert.equal(week.unknown_date, 1);
  assert.equal(week.sample_size, 4);
  assert.equal(week.top_company_share, 1);
  assert.deepEqual(trend.evidence_job_ids, [realNew.id], "only real_new jobs become evidence");
});

test("a covered 30+ day window with enough real_new yields trend", async () => {
  const now = Date.now();
  const base = await addBaseJobs(25);
  const added: SeedJob[] = [];
  for (let index = 0; index < 5; index += 1) {
    added.push(await addJob(`trend-new-${index}`, dateOnly(now - 2 * DAY_MS)));
  }
  await addBatch(now - 35 * DAY_MS, true, base);
  await addBatch(now - DAY_MS, true, [...base, ...added]);

  const trend = await loadCareerShortTermTrend(sql);

  assert.equal(trend.state, "trend");
  assert.equal(trend.observation_days, 34);
  assert.equal(trend.weeks.length, 1);
  assert.equal(trend.weeks[0]!.real_new, 5, "5 additions over 25 previous jobs stay within the 20% gate");
  assert.equal(trend.weeks[0]!.top_company_share, 1);
  assert.equal(trend.evidence_job_ids.length, 5);
  assert.ok(trend.reasons.some((reason) => reason.includes("仅供参考")));
});

test("a low weekly real_new average is insufficient", async () => {
  const now = Date.now();
  const base = await addBaseJobs(5);
  const added = await addJob("only-new", dateOnly(now - 2 * DAY_MS));
  await addBatch(now - 35 * DAY_MS, true, base);
  await addBatch(now - DAY_MS, true, [...base, added]);

  const trend = await loadCareerShortTermTrend(sql);

  assert.equal(trend.state, "insufficient");
  assert.ok(trend.reasons.some((reason) => reason.includes("样本不足")));
  assert.equal(trend.weeks[0]!.real_new, 1);
});

test("an incomplete batch downgrades a would-be trend to change", async () => {
  const now = Date.now();
  const base = await addBaseJobs(25);
  const added: SeedJob[] = [];
  for (let index = 0; index < 5; index += 1) {
    added.push(await addJob(`partial-new-${index}`, dateOnly(now - 2 * DAY_MS)));
  }
  await addBatch(now - 35 * DAY_MS, true, base);
  await addBatch(now - DAY_MS, false, [...base, ...added]);

  const trend = await loadCareerShortTermTrend(sql);

  assert.equal(trend.state, "change");
  assert.ok(trend.reasons.some((reason) => reason.includes("覆盖不完整")));
  assert.equal(trend.weeks[0]!.coverage_complete, false);
});

test("unknown coverage downgrades a would-be trend and is disclosed separately", async () => {
  const now = Date.now();
  const base = await addBaseJobs(25);
  const added: SeedJob[] = [];
  for (let index = 0; index < 5; index += 1) {
    added.push(await addJob(`unknown-coverage-new-${index}`, dateOnly(now - 2 * DAY_MS)));
  }
  await addBatch(now - 35 * DAY_MS, true, base);
  await addBatch(now - DAY_MS, null, [...base, ...added]);

  const trend = await loadCareerShortTermTrend(sql);

  assert.equal(trend.state, "change");
  assert.ok(trend.reasons.some((reason) => reason.includes("覆盖状态未知")));
  assert.equal(trend.weeks[0]!.coverage_complete, null);
});

test("a job missing from 3 consecutive complete batches is gone_confirmed, before that rolling", async () => {
  const now = Date.now();
  const leaver = await addJob("leaver");
  const base = await addBaseJobs(9);
  const staying = base;
  await addBatch(now - 40 * DAY_MS, true, [leaver, ...base]);
  await addBatch(now - 30 * DAY_MS, true, staying);
  await addBatch(now - 20 * DAY_MS, true, staying);
  await addBatch(now - 10 * DAY_MS, true, staying);
  await addBatch(now - DAY_MS, true, staying);

  const trend = await loadCareerShortTermTrend(sql, { min_real_new: 0 });

  assert.equal(trend.state, "trend", "1 removal over 10 jobs stays within the 20% gate");
  const goneConfirmed = trend.weeks.reduce((sum, week) => sum + week.gone_confirmed, 0);
  const rolling = trend.weeks.reduce((sum, week) => sum + week.rolling, 0);
  assert.equal(goneConfirmed, 1, "the third complete absence confirms the job is gone, exactly once");
  assert.equal(rolling, 2, "the first two complete absences are rolling");
  assert.deepEqual(trend.evidence_job_ids, []);
});

test("historical publication buckets remain fixed to their event batch time", async () => {
  const base = await addBaseJobs(5);
  const added = await addJob("stable-history-new", "2026-01-01");
  const first = Date.parse("2026-01-01T00:00:00.000Z");
  const second = Date.parse("2026-01-02T00:00:00.000Z");
  const later = Date.parse("2026-01-10T00:00:00.000Z");
  await addBatch(first, true, base);
  await addBatch(second, true, [...base, added]);

  const before = await loadCareerShortTermTrend(sql, { min_real_new: 0 });
  const historicalWeek = before.weeks.find((week) => week.real_new === 1)!;
  await addBatch(later, true, [...base, added]);
  const after = await loadCareerShortTermTrend(sql, { min_real_new: 0 });

  assert.deepEqual(
    after.weeks.find((week) => week.week_start === historicalWeek.week_start),
    historicalWeek,
  );
  assert.equal(after.generated_at, new Date(later).toISOString());
});

test("coverage anomalies outside the current window do not block a trend", async () => {
  const now = Date.now();
  const oldAnchor = await addJob("old-window-anchor");
  const base = await addBaseJobs(25);
  const added: SeedJob[] = [];
  for (let index = 0; index < 5; index += 1) {
    added.push(await addJob(`window-new-${index}`, dateOnly(now - 2 * DAY_MS)));
  }
  await addBatch(now - 100 * DAY_MS, false, [oldAnchor]);
  await addBatch(now - 35 * DAY_MS, true, base);
  await addBatch(now - DAY_MS, true, [...base, ...added]);

  const trend = await loadCareerShortTermTrend(sql);

  assert.equal(trend.state, "trend");
  assert.ok(!trend.reasons.some((reason) => reason.includes("覆盖不完整") || reason.includes("20%")));
});

test("same-day batches use precise run fetched_at instead of batch uuid order", async () => {
  const day = Date.parse("2026-11-01T00:00:00.000Z");
  const first = await addJob("same-day-first");
  const second = await addJob("same-day-second", "2026-10-31");
  const third = await addJob("same-day-third", "2026-08-01");
  await addBatch(day, true, [second], {
    fetchedAt: day + 9 * 60 * 60 * 1000,
    batchId: "00000000-0000-4000-8000-000000000001",
  });
  await addBatch(day, true, [third], {
    fetchedAt: day + 10 * 60 * 60 * 1000,
    batchId: "00000000-0000-4000-8000-000000000002",
  });
  await addBatch(day, true, [first], {
    fetchedAt: day + 8 * 60 * 60 * 1000,
    batchId: "00000000-0000-4000-8000-000000000003",
  });

  const trend = await loadCareerShortTermTrend(sql, { min_real_new: 0 });

  assert.equal(trend.weeks.length, 1);
  assert.equal(trend.weeks[0]!.real_new, 1);
  assert.equal(trend.weeks[0]!.backfill, 1);
  assert.equal(trend.weeks[0]!.unknown_date, 0);
});

test("zero-event observation weeks count in the weekly average", async () => {
  const base = await addBaseJobs(25);
  const added: SeedJob[] = [];
  for (let index = 0; index < 5; index += 1) {
    added.push(await addJob(`zero-week-new-${index}`, "2026-11-02"));
  }
  await addBatch(Date.parse("2026-10-15T04:00:00.000Z"), true, base);
  await addBatch(Date.parse("2026-11-03T04:00:00.000Z"), true, [...base, ...added]);
  await addBatch(Date.parse("2026-11-17T04:00:00.000Z"), true, [...base, ...added]);

  const trend = await loadCareerShortTermTrend(sql);

  assert.equal(trend.state, "insufficient");
  assert.equal(trend.weeks.length, 2);
  assert.equal(trend.weeks[1]!.real_new, 0);
  assert.ok(trend.reasons.some((reason) => reason.includes("真实新增周均 2.5 个")));
});

test("multiple sources with one batch each remain a snapshot", async () => {
  const now = Date.now();
  const sourceA = `${SOURCE}-a`;
  const sourceB = `${SOURCE}-b`;
  const jobsA = await addBaseJobs(3, sourceA, "source-a");
  const jobsB = await addBaseJobs(3, sourceB, "source-b");
  await addBatch(now, true, jobsA, { sourceKey: sourceA });
  await addBatch(now, true, jobsB, { sourceKey: sourceB });

  const trend = await loadCareerShortTermTrend(sql);

  assert.equal(trend.state, "snapshot");
  assert.deepEqual(trend.weeks, []);
  assert.ok(trend.reasons.some((reason) => reason.includes("每个来源均只有 1 个采集批次")));
});