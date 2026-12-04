import { createHash } from "node:crypto";
import type { Db } from "@aihot/backend/db";
import type { JSONValue } from "postgres";
import type { RoleFamily, StudentFriendly } from "../contracts/job.ts";
import {
  computeFactors,
  type FactorJobEventV1,
  type FactorValueV1,
} from "../data/factors.ts";
import { FACTOR_SPECS_V1, type FactorSpecV1 } from "../data/factor-specs.ts";
import { classifyPublicationBucket } from "../data/publication-buckets.ts";
import { InvalidParameterError } from "./errors.ts";
import { inTransaction } from "./transaction.ts";
import type { FactorEvalResultV1 } from "./factor-evaluation.ts";

export type FactorDataSource = "observation" | "publication_cohort_proxy";

export interface FactorDataOptionsV1 {
  data_source: FactorDataSource;
  from: string; // inclusive ISO date/time
  to: string;   // inclusive ISO date/time
}

export interface RunFactorSnapshotOptionsV1 {
  as_of: string;
  /** 不传则使用每个 FactorSpecV1 自带的 window_days。 */
  window_days?: number;
  /** 不传则使用每个 FactorSpecV1 自带的 baseline_days。 */
  baseline_days?: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

interface ObservationEventRow {
  source_key: string;
  complete: boolean | null;
  effective_observed_at: Date;
  job_id: string;
  job_key: string;
  content_hash: string;
  company_name: string;
  role_family: RoleFamily;
  skills: unknown;
  student_friendly: StudentFriendly;
  published_at: string | null;
}

interface PublicationEventRow {
  source_key: string;
  job_id: string;
  job_key: string;
  content_hash: string;
  company_name: string;
  role_family: RoleFamily;
  skills: unknown;
  student_friendly: StudentFriendly;
  published_at: string | null;
}

function parseIsoInstant(value: string, field: string): number {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) {
    throw new InvalidParameterError(`Invalid ISO date for ${field}.`, { parameter: field });
  }
  return ms;
}

function normalizeSkills(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function sortEvents(events: FactorJobEventV1[]): FactorJobEventV1[] {
  return events.sort((left, right) => {
    if (left.source_key !== right.source_key) return left.source_key < right.source_key ? -1 : 1;
    if (left.observed_at !== right.observed_at) return left.observed_at < right.observed_at ? -1 : 1;
    if (left.job_key !== right.job_key) return left.job_key < right.job_key ? -1 : 1;
    return 0;
  });
}

async function loadObservationEvents(
  db: Db,
  options: FactorDataOptionsV1,
): Promise<FactorJobEventV1[]> {
  const rows = await db<ObservationEventRow[]>`
    SELECT r.source_key, r.complete,
           COALESCE(o.observed_at, r.fetched_at) AS effective_observed_at,
           j.id::text AS job_id, j.job_key, j.content_hash, j.company_name,
           j.role_family, j.skills, j.student_friendly, j.published_at
    FROM career_ingest_runs r
    JOIN career_job_observations o ON o.batch_id = r.id
    JOIN career_jobs j ON j.id = o.job_id
    WHERE r.kind = 'jobs'
      AND r.complete = true
      AND COALESCE(o.observed_at, r.fetched_at) >= ${options.from}::timestamptz
      AND COALESCE(o.observed_at, r.fetched_at) <= ${options.to}::timestamptz
    ORDER BY r.source_key ASC, effective_observed_at ASC, j.job_key ASC`;

  const events = rows.map((row): FactorJobEventV1 => {
    const observedMs = new Date(row.effective_observed_at).getTime();
    return {
      job_id: row.job_id,
      source_key: row.source_key,
      job_key: row.job_key,
      content_hash: row.content_hash,
      company_name: row.company_name,
      role_family: row.role_family,
      skills: normalizeSkills(row.skills),
      student_friendly: row.student_friendly,
      published_at: row.published_at,
      observed_at: new Date(observedMs).toISOString(),
      bucket: classifyPublicationBucket(row.published_at, new Date(observedMs)),
      batch_complete: row.complete === true,
    };
  });
  return sortEvents(events);
}

async function loadPublicationCohortEvents(
  db: Db,
  options: FactorDataOptionsV1,
  fromMs: number,
  toMs: number,
): Promise<FactorJobEventV1[]> {
  // 代理时间轴：只按 YYYY-MM-DD 前缀做粗筛，避免对自由文本 published_at 直接做 timestamptz 转换。
  const rows = await db<PublicationEventRow[]>`
    SELECT j.source_key, j.id::text AS job_id, j.job_key, j.content_hash, j.company_name,
           j.role_family, j.skills, j.student_friendly, j.published_at
    FROM career_jobs j
    WHERE j.published_at IS NOT NULL
      AND j.published_at <> ''
      AND left(j.published_at, 10) >= left(${options.from}, 10)
      AND left(j.published_at, 10) <= left(${options.to}, 10)
    ORDER BY j.source_key ASC, j.published_at ASC, j.job_key ASC`;

  const events: FactorJobEventV1[] = [];
  for (const row of rows) {
    const publishedMs = Date.parse(row.published_at ?? "");
    if (!Number.isFinite(publishedMs) || publishedMs < fromMs || publishedMs > toMs) continue;
    events.push({
      job_id: row.job_id,
      source_key: row.source_key,
      job_key: row.job_key,
      content_hash: row.content_hash,
      company_name: row.company_name,
      role_family: row.role_family,
      skills: normalizeSkills(row.skills),
      student_friendly: row.student_friendly,
      published_at: row.published_at,
      observed_at: new Date(publishedMs).toISOString(),
      bucket: "real_new",
      batch_complete: true,
    });
  }
  return sortEvents(events);
}

/**
 * 读取指定范围内的标准因子事件。`observation` 只取完整批次中的观测；`publication_cohort_proxy`
 * 仅供回测以 `published_at` 作为代理时间轴，绝不进入生产快照。
 */
export async function loadFactorEvents(
  db: Db,
  options: FactorDataOptionsV1,
): Promise<FactorJobEventV1[]> {
  const fromMs = parseIsoInstant(options.from, "from");
  const toMs = parseIsoInstant(options.to, "to");
  if (fromMs > toMs) {
    throw new InvalidParameterError("`from` must be earlier than or equal to `to`.", { parameter: "from" });
  }
  if (options.data_source === "publication_cohort_proxy") {
    return loadPublicationCohortEvents(db, options, fromMs, toMs);
  }
  return loadObservationEvents(db, options);
}

function computeInputsHash(events: readonly FactorJobEventV1[]): string {
  const canonical = [...events]
    .sort((left, right) => (left.job_id < right.job_id ? -1 : left.job_id > right.job_id ? 1 : 0))
    .map((event) => ({
      job_id: event.job_id,
      content_hash: event.content_hash,
      observed_at: event.observed_at,
      bucket: event.bucket,
      batch_complete: event.batch_complete,
    }));
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

/**
 * 幂等写入快照批次：同一 `(factor_id, factor_version, entity_type, entity_id, window_days, as_of)`
 * 且 `inputs_hash` 未变化时不更新任何行，整批写入在一个事务内完成。
 */
export async function upsertFactorSnapshots(
  db: Db,
  values: readonly FactorValueV1[],
  inputsHash: string,
): Promise<{ written: number }> {
  if (values.length === 0) return { written: 0 };
  return inTransaction(db, async (tx) => {
    let written = 0;
    for (const value of values) {
      const rows = await tx<{ factor_id: string }[]>`
        INSERT INTO career_factor_snapshots (
          factor_id, factor_version, entity_type, entity_id, window_days, as_of,
          value, numerator_count, denominator_count, sample_size, state, direction,
          strength, confidence, inputs_hash, evidence_job_ids, disclaimer
        ) VALUES (
          ${value.factor_id}, ${value.factor_version}, ${value.entity_type}, ${value.entity_id},
          ${value.window_days}, ${value.as_of}::timestamptz, ${value.value}, ${value.numerator_count},
          ${value.denominator_count}, ${value.sample_size}, ${value.state}, ${value.direction},
          ${value.strength}, ${value.confidence}, ${inputsHash},
          ${tx.json(value.evidence_job_ids as unknown as JSONValue)}::jsonb, ${value.disclaimer}
        )
        ON CONFLICT (factor_id, factor_version, entity_type, entity_id, window_days, as_of)
        DO UPDATE SET
          value = EXCLUDED.value,
          numerator_count = EXCLUDED.numerator_count,
          denominator_count = EXCLUDED.denominator_count,
          sample_size = EXCLUDED.sample_size,
          state = EXCLUDED.state,
          direction = EXCLUDED.direction,
          strength = EXCLUDED.strength,
          confidence = EXCLUDED.confidence,
          inputs_hash = EXCLUDED.inputs_hash,
          evidence_job_ids = EXCLUDED.evidence_job_ids,
          disclaimer = EXCLUDED.disclaimer,
          generated_at = now()
        WHERE career_factor_snapshots.inputs_hash <> EXCLUDED.inputs_hash
        RETURNING factor_id`;
      written += rows.length;
    }
    return { written };
  });
}

export async function upsertFactorEvaluation(
  db: Db,
  result: FactorEvalResultV1,
  configHash: string,
): Promise<void> {
  await db`
    INSERT INTO career_factor_evaluations (
      factor_id, factor_version, data_source, config_hash, history_weeks, metrics, verdict
    ) VALUES (
      ${result.factor_id}, ${result.factor_version}, ${result.data_source}, ${configHash},
      ${result.history_weeks}, ${db.json(result.metrics as unknown as JSONValue)}::jsonb, ${result.verdict}
    )
    ON CONFLICT (factor_id, factor_version, data_source, config_hash)
    DO UPDATE SET
      history_weeks = EXCLUDED.history_weeks,
      metrics = EXCLUDED.metrics,
      verdict = EXCLUDED.verdict,
      generated_at = now()`;
}

interface SpecGroup {
  window_days: number;
  baseline_days: number;
  specs: FactorSpecV1[];
}

function groupSpecs(options: RunFactorSnapshotOptionsV1): SpecGroup[] {
  const groups = new Map<string, SpecGroup>();
  for (const spec of FACTOR_SPECS_V1) {
    const windowDays = options.window_days ?? spec.window_days;
    const baselineDays = options.baseline_days ?? spec.baseline_days;
    const key = `${windowDays}:${baselineDays}`;
    const existing = groups.get(key);
    if (existing) existing.specs.push(spec);
    else groups.set(key, { window_days: windowDays, baseline_days: baselineDays, specs: [spec] });
  }
  return [...groups.values()];
}

/**
 * 手动生成一批因子快照：读取完整观测批次 → 纯计算 → 幂等写入。生产快照只用 observation 数据源。
 */
export async function runFactorSnapshot(
  db: Db,
  options: RunFactorSnapshotOptionsV1,
): Promise<{ written: number; factor_count: number; entity_count: number }> {
  const asOfMs = parseIsoInstant(options.as_of, "as_of");
  const groups = groupSpecs(options);
  const maxSpanDays = groups.reduce(
    (max, group) => Math.max(max, group.window_days + group.baseline_days),
    0,
  );
  const from = new Date(asOfMs - maxSpanDays * DAY_MS).toISOString();

  const events = await loadFactorEvents(db, {
    data_source: "observation",
    from,
    to: options.as_of,
  });
  const inputsHash = computeInputsHash(events);

  const values: FactorValueV1[] = [];
  for (const group of groups) {
    values.push(
      ...computeFactors(group.specs, {
        events,
        options: {
          as_of: options.as_of,
          window_days: group.window_days,
          baseline_days: group.baseline_days,
        },
      }),
    );
  }

  const { written } = await upsertFactorSnapshots(db, values, inputsHash);
  return {
    written,
    factor_count: new Set(values.map((value) => value.factor_id)).size,
    entity_count: values.length,
  };
}