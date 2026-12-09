// 首页精简 summary（/api/site/career-insights/summary/home）：只带首页渲染需要的标量与两个指标，
// 不查证据、不算共享主题。用真实库表证明它与完整 summary 的口径一致、且不泄漏多余字段。
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import type { NormalizedJobV1 } from "../contracts/index.ts";
import { SqlCareerRepository } from "../backend/sql-repository.ts";
import { ingestBatch } from "../backend/ingest.ts";
import { NORMALIZER_VERSION } from "../data/normalize.ts";

const repository = new SqlCareerRepository(sql);
const digest = (seed: string) => createHash("sha256").update(seed).digest("hex");

function job(overrides: Partial<NormalizedJobV1> = {}): NormalizedJobV1 {
  const jobKey = overrides.job_key ?? "job-1";
  const skills = overrides.skills ?? ["python"];
  return {
    schema_version: "1.0",
    normalizer_version: NORMALIZER_VERSION,
    source_key: "iflytek-official-careers",
    job_key: jobKey,
    company_name: "甲公司",
    title: "数据分析工程师",
    official_url: `https://careers.example/jobs/${jobKey}`,
    role_family: "data",
    locations: ["北京"],
    degree: "bachelor",
    degree_raw: "本科",
    experience_min_years: null,
    experience_max_years: null,
    experience_raw: null,
    employment_type: "campus",
    student_friendly: "yes",
    skills,
    skill_evidence: skills.map((skill) => ({ skill_id: skill, evidence_text: skill })),
    published_at: null,
    fetched_at: "2026-01-01T00:00:00.000Z",
    collector_version: "test-collector-1",
    content_hash: digest(jobKey),
    raw_text: "岗位文本",
    raw_payload: { id: jobKey },
    ...overrides,
  };
}

async function seed(fetchedAt: string, ...jobs: NormalizedJobV1[]): Promise<void> {
  await ingestBatch(sql, {
    schema_version: "1.0",
    source_key: "iflytek-official-careers",
    fetched_at: fetchedAt,
    collector_version: "test-collector-1",
    jobs,
  });
}

beforeEach(async () => {
  await sql`TRUNCATE career_policy_job_links, career_job_observations, career_jobs, career_policies, career_ingest_runs RESTART IDENTITY CASCADE`;
});

after(async () => {
  await closeDb();
});

test("首页精简 summary 只带标量与两个指标，口径与完整 summary 一致", async () => {
  await seed("2026-01-01T00:00:00.000Z", job({ job_key: "a", student_friendly: "yes" }));
  await seed(
    "2026-01-02T00:00:00.000Z",
    job({ job_key: "b", student_friendly: "unknown", company_name: "乙公司" }),
  );

  const [home, full] = await Promise.all([repository.summaryHome(), repository.summary()]);

  // 标量与完整版逐项一致：首页展示的每个数字都不能因为走精简接口而变。
  assert.equal(home.sample_size, full.sample_size);
  assert.equal(home.company_count, full.company_count);
  assert.equal(home.source_count, full.source_count);
  assert.equal(home.as_of, full.as_of);
  assert.equal(home.has_multiple_snapshots, full.has_multiple_snapshots);
  assert.equal(home.data_origin, full.data_origin);
  assert.equal(home.contract_version, full.contract_version);

  // 只保留首页用到的两个指标，且不查证据。
  assert.deepEqual(home.metrics.map((entry) => entry.metric_id), ["student_friendly_share", "observed_new_jobs"]);
  for (const entry of home.metrics) assert.deepEqual(entry.evidence, []);

  // 首页展示的取值与完整版同一指标一致。
  const fullStudent = full.metrics.find((entry) => entry.metric_id === "student_friendly_share");
  const homeStudent = home.metrics.find((entry) => entry.metric_id === "student_friendly_share");
  assert.equal(homeStudent?.numerator_count, fullStudent?.numerator_count);
  assert.equal(homeStudent?.unknown_count, fullStudent?.unknown_count);
  assert.equal(homeStudent?.value, fullStudent?.value);

  // 精简版不带共享主题与完整指标集：这是它比完整版小两个数量级的原因。
  assert.equal("shared_themes" in home, false);
  assert.ok(full.metrics.length > home.metrics.length);
});

test("单快照时首页新增岗位指标同样是 insufficient_data", async () => {
  await seed("2026-01-01T00:00:00.000Z", job({ job_key: "only" }));

  const home = await repository.summaryHome();
  assert.equal(home.has_multiple_snapshots, false);
  const newJobs = home.metrics.find((entry) => entry.metric_id === "observed_new_jobs");
  assert.equal(newJobs?.status, "insufficient_data");
  assert.equal(newJobs?.value, null);
});

test("空库时首页精简 summary 不伪造数字", async () => {
  const home = await repository.summaryHome();
  assert.equal(home.sample_size, 0);
  assert.equal(home.company_count, 0);
  assert.equal(home.has_multiple_snapshots, false);
  for (const entry of home.metrics) assert.equal(entry.status, "insufficient_data");
});
