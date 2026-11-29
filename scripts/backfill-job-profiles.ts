// 岗位画像回填：career_jobs.raw_text → 模型抽取 → 证据/词典校验 → career_job_profiles 幂等 upsert。
// node scripts/backfill-job-profiles.ts [--limit N] [--only-missing] [--dry-run] [--json]
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";

import { z } from "zod";
import {
  JOB_PROFILE_PROMPT_VERSION,
  buildJobProfilePrompt,
  parseJobProfile,
  type JobProfileInputV1,
} from "../modules/career-insights/data/job-profile.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 5_000;
const LLM_MAX_TOKENS = 4_000;
const LLM_TIMEOUT_MS = 120_000;
const MAX_ATTEMPTS = 3;
const RETRY_BASE_DELAY_MS = 1_500;
const JOB_PROFILE_PURPOSE = "career.job-profile";

const draftSchema = z.object({
  chain_nodes: z.array(z.unknown()).optional(),
  skills: z.array(z.unknown()).optional(),
  overall_confidence: z.number(),
  limitations: z.array(z.unknown()).optional(),
});

interface Summary {
  ok: boolean;
  dry_run: boolean;
  model: string | null;
  scanned: number;
  extracted: number;
  failed: number;
  retried: number;
  titles?: string[];
  error?: string;
}

function loadDotEnvIfPresent(): void {
  const file = path.join(REPO_ROOT, ".env");
  if (!existsSync(file)) return;
  for (const [key, value] of Object.entries(parseEnv(readFileSync(file, "utf8")))) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

function positiveIntArg(name: string, fallback: number, maximum: number): number {
  const index = process.argv.indexOf(name);
  if (index < 0) return fallback;
  const raw = process.argv[index + 1] ?? "";
  const value = Number.parseInt(raw, 10);
  if (!/^[1-9][0-9]*$/.test(raw) || !Number.isSafeInteger(value) || value > maximum) {
    throw new Error(`${name} 需要一个 1-${maximum} 的整数`);
  }
  return value;
}

function describeError(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function emit(summary: Summary, jsonMode: boolean): void {
  if (jsonMode) {
    process.stdout.write(JSON.stringify(summary) + "\n");
    return;
  }
  if (summary.dry_run) {
    console.log(`待抽取岗位数=${summary.scanned}`);
    for (const title of summary.titles ?? []) console.log(title);
    return;
  }
  if (summary.error) console.error(summary.error);
  console.log(`scanned=${summary.scanned} extracted=${summary.extracted} failed=${summary.failed}`);
}

function emptySummary(dryRun: boolean): Summary {
  return { ok: true, dry_run: dryRun, model: null, scanned: 0, extracted: 0, failed: 0, retried: 0 };
}

async function run(): Promise<void> {
  const jsonMode = process.argv.includes("--json");
  const dryRun = process.argv.includes("--dry-run");
  const onlyMissing = process.argv.includes("--only-missing");
  const limit = positiveIntArg("--limit", DEFAULT_LIMIT, MAX_LIMIT);
  const concurrency = positiveIntArg("--concurrency", 1, 8);
  const jobIdsIndex = process.argv.indexOf("--job-ids");
  const jobIds = jobIdsIndex < 0
    ? undefined
    : (process.argv[jobIdsIndex + 1] ?? "").split(",").map((id) => id.trim()).filter((id) => id.length > 0);

  loadDotEnvIfPresent();
  const { config, credential } = await import("../packages/backend/src/config.ts");
  if (!dryRun && !config.modelCallsEnabled) {
    const summary = emptySummary(dryRun);
    summary.ok = false;
    summary.error = "MODEL_CALLS_ENABLED 为 false；请设置 MODEL_CALLS_ENABLED=true 并配置 LLM_* 后运行";
    emit(summary, jsonMode);
    process.exitCode = 1;
    return;
  }

  const { sql, closeDb } = await import("../packages/backend/src/db.ts");
  try {
    const { listJobsForProfiling, saveJobProfile } = await import("../modules/career-insights/backend/job-profiles.ts");
    const jobs = await listJobsForProfiling(sql, {
      limit,
      ...(jobIds === undefined ? {} : { jobIds }),
      ...(onlyMissing ? { onlyMissing: true } : {}),
    });
    if (dryRun) {
      emit({ ...emptySummary(true), scanned: jobs.length, titles: jobs.map((job) => job.title) }, jsonMode);
      return;
    }

    // 复用现有结构化抽取模型步骤，画像回执仍以独立 purpose 区分。
    const [{ careerStepModel }, { MODELS, chatJson }] = await Promise.all([
      import("../modules/career-insights/backend/models.ts"),
      import("../packages/backend/src/providers/llm.ts"),
    ]);
    const model = await careerStepModel("career.policy-extract", sql);
    const spec = MODELS[model];
    if (
      spec === undefined ||
      !credential("models", spec.baseUrlEnv) ||
      !credential("models", spec.apiKeyEnv) ||
      !spec.model
    ) {
      const summary = { ...emptySummary(false), model, scanned: jobs.length };
      summary.ok = false;
      summary.error = `模型 ${model} 未配置，未写入任何岗位画像`;
      emit(summary, jsonMode);
      process.exitCode = 1;
      return;
    }

    let extracted = 0;
    let failed = 0;
    let retried = 0;
    let processed = 0;
    let cursor = 0;
    // 并发只影响吞吐：每条 upsert 独立、幂等，失败重试仍在单条内部完成。
    const worker = async (): Promise<void> => {
      while (true) {
        const index = cursor;
        cursor += 1;
        const job = jobs[index];
        if (job === undefined) return;
        const prompt = buildJobProfilePrompt(job);
        for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
          try {
            const result = await chatJson({
              model,
              purpose: JOB_PROFILE_PURPOSE,
              subject: job.job_id,
              promptVersion: JOB_PROFILE_PROMPT_VERSION,
              system: prompt.system,
              user: prompt.user,
              schema: draftSchema,
              temperature: 0.1,
              maxTokens: LLM_MAX_TOKENS,
              timeoutMs: LLM_TIMEOUT_MS,
              attemptTag: `attempt-${attempt}`,
            });
            const profile = parseJobProfile(JSON.stringify(result.data), job, { model_version: result.model });
            await saveJobProfile(sql, profile);
            extracted += 1;
            if (attempt > 1) retried += 1;
            break;
          } catch (error) {
            if (attempt >= MAX_ATTEMPTS) {
              failed += 1;
              console.error(`${job.job_id}: ${describeError(error)}`);
              break;
            }
            console.error(
              `${job.job_id}: 第 ${attempt} 次失败，${RETRY_BASE_DELAY_MS * attempt}ms 后重试：${describeError(error)}`,
            );
            await sleep(RETRY_BASE_DELAY_MS * attempt);
          }
        }
        processed += 1;
        if (processed % 50 === 0) {
          console.error(`进度 ${processed}/${jobs.length}（成功 ${extracted}，失败 ${failed}）`);
        }
      }
    };
    await Promise.all(Array.from({ length: concurrency }, () => worker()));

    const summary: Summary = {
      ok: failed === 0,
      dry_run: false,
      model,
      scanned: jobs.length,
      extracted,
      failed,
      retried,
    };
    emit(summary, jsonMode);
    if (failed > 0) process.exitCode = 1;
  } finally {
    await closeDb();
  }
}

run().catch((error) => {
  const message = describeError(error);
  if (process.argv.includes("--json")) {
    process.stdout.write(JSON.stringify({ ok: false, error: message }) + "\n");
  } else {
    console.error(message);
  }
  process.exitCode = 1;
});