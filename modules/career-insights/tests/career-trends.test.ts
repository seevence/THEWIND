// 短期趋势聚合：以观测批次（而非 career_jobs 库存）为证据源，覆盖 snapshot/change/trend/insufficient
// 四态、发布时间分桶、真实新增证据、连续 3 次完整覆盖缺席判 gone_confirmed，以及覆盖变化闸门。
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

async function addJob(jobKey: string, publishedAt: string | null = null, companyName = "趋势公司"): Promise<SeedJob> {
  const id = randomUUID();
  await sql`
    INSERT INTO career_jobs (id, source_key, job_key, company_name, title, official_url, role_family,
      degree, employment_type, student_friendly, collector_version, content_hash, raw_text,
      published_at, fetched_at, first_seen_at, last_seen_at, created_at, updated_at)
    VALUES (${id}, ${SOURCE}, ${jobKey}, ${companyName}, '算法工程师',
      ${`https://example.org/jobs/${jobKey}`}, 'ai_algorithm', 'bachelor', 'experienced', 'no',
      'test-1', md5(${jobKey}), '岗位文本', ${publishedAt}, now(), now(), now(), now(), now())`;
  return { id, job_key: jobKey };
}

async function addBaseJobs(count: number): Promise<SeedJob[]> {
  const jobs: SeedJob[] = [];
  for (let index = 0; index < count; index += 1) {
    jobs.push(await addJob(`base-${index}`));
  }
  return jobs;
}

async function addBatch(observedAt: number, complete: boolean | null, jobs: SeedJob[]): Promise<void> {
  const observedAtIso = new Date(observedAt).toISOString();
  const runId = randomUUID();
  await sql`
    INSERT INTO career_ingest_runs (id, kind, source_key, fetched_at, collector_version, data_origin, status, complete)
    VALUES (${runId}, 'jobs', ${SOURCE}, ${observedAtIso}::timestamptz, 'test-1', 'live', 'ok', ${complete})`;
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
  await sql`TRUNCATE career_policy_job_links, career_job_observations, career_jobs, career_ingest_runs RESTART IDENTITY`;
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