import type { Db } from "@aihot/backend/db";
import type { CareerObservationBatchV1, IngestResultV1 } from "../contracts/api.ts";
import type { DataOrigin } from "../contracts/index.ts";
import { assertCareerJobSourceKey, assertIngestBatch, ingestBatch } from "./ingest.ts";
import { finishRun, startRun, type IngestRunKey, type IngestRunStatus } from "./run-repository.ts";

export interface RunIngestResult extends IngestResultV1 {
  run_id: string;
  status: IngestRunStatus;
}

export async function ingestWithRun(
  db: Db,
  batch: CareerObservationBatchV1,
  dataOrigin: DataOrigin = "live",
): Promise<RunIngestResult> {
  // 先校验再建 run 行：被拒批次若已 startRun，会留下 status=failed 的 ghost 来源，日报按来源
  // 统计时出现无标签条目。ingestBatch 内仍保留同一校验作为双保险。
  assertIngestBatch(batch);
  const sourceKey = batch.source_key.trim();
  assertCareerJobSourceKey(sourceKey);

  const key: IngestRunKey = {
    kind: "jobs",
    source_key: sourceKey,
    fetched_at: batch.fetched_at,
    collector_version: batch.collector_version,
    data_origin: dataOrigin,
  };
  const started = await startRun(db, key);
  const coverage = batch.coverage ?? {
    covered_pages: 0,
    total_pages: null,
    covered_jobs: batch.jobs.length,
    total_jobs: null,
    complete: null,
  };

  try {
    const result = await ingestBatch(db, batch, { data_origin: dataOrigin, batch_id: started.id });
    const status: IngestRunStatus = result.rejected > 0 ? "partial" : "ok";
    const finalCoverage = result.rejected > 0 ? { ...coverage, complete: false } : coverage;
    const runId = await finishRun(
      db,
      key,
      status,
      {
        job_count: batch.jobs.length,
        accepted: result.accepted,
        updated: result.updated,
        duplicates: result.duplicates,
        rejected: result.rejected,
      },
      result.rejected > 0 ? `${result.rejected} job(s) rejected` : null,
      finalCoverage,
    );
    return { ...result, run_id: runId, status };
  } catch (error) {
    await finishRun(
      db,
      key,
      "failed",
      { job_count: batch.jobs.length },
      error instanceof Error ? error.message : String(error),
      { ...coverage, complete: false },
    );
    throw error;
  }
}