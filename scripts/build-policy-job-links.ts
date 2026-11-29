// 政策—岗位链接重算：读取 career_policy_extractions + career_jobs → 打分 → 写 career_policy_job_links。
// node scripts/build-policy-job-links.ts [--policy-limit N] [--job-limit N] [--policy-id ID ...] [--with-overrides] [--dry-run] [--json]
// 不需要模型调用；只依赖数据库与已落库的抽取结果。
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const DEFAULT_POLICY_LIMIT = 50;
const MAX_POLICY_LIMIT = 500;
const DEFAULT_JOB_LIMIT = 2_000;
const MAX_JOB_LIMIT = 5_000;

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

function repeatedArg(name: string): string[] {
  const values: string[] = [];
  for (let index = 0; index < process.argv.length; index += 1) {
    if (process.argv[index] !== name) continue;
    const value = process.argv[index + 1];
    if (value !== undefined && !value.startsWith("--")) values.push(value);
  }
  return values;
}

function describeError(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

interface Summary {
  ok: boolean;
  dry_run: boolean;
  policies: number;
  jobs: number;
  candidates: number;
  persisted: number;
  deleted: number;
  status_counts: {
    confirmed_candidate: number;
    review: number;
    excluded: number;
  };
  error?: string;
}

async function run(): Promise<void> {
  const jsonMode = process.argv.includes("--json");
  const dryRun = process.argv.includes("--dry-run");
  const withOverrides = process.argv.includes("--with-overrides");
  const policyLimit = positiveIntArg("--policy-limit", DEFAULT_POLICY_LIMIT, MAX_POLICY_LIMIT);
  const jobLimit = positiveIntArg("--job-limit", DEFAULT_JOB_LIMIT, MAX_JOB_LIMIT);
  const policyIds = repeatedArg("--policy-id");

  loadDotEnvIfPresent();
  const { sql, closeDb } = await import("../packages/backend/src/db.ts");
  try {
    const { rebuildPolicyJobLinks } = await import(
      "../modules/career-insights/backend/policy-job-links.ts"
    );
    const chains = withOverrides
      ? await (await import("../modules/career-insights/backend/industry-chains-store.ts")).resolveIndustryChains(sql)
      : undefined;
    const result = await rebuildPolicyJobLinks(sql, {
      policyLimit,
      jobLimit,
      ...(policyIds.length === 0 ? {} : { policyIds }),
      ...(chains === undefined ? {} : { chains }),
      dryRun,
    });
    const summary: Summary = { ok: true, ...result };
    if (jsonMode) process.stdout.write(JSON.stringify(summary) + "\n");
    else {
      console.log(
        `policies=${summary.policies} jobs=${summary.jobs} candidates=${summary.candidates} ` +
          `persisted=${summary.persisted} deleted=${summary.deleted} dry_run=${summary.dry_run}`,
      );
      console.log(
        `confirmed=${summary.status_counts.confirmed_candidate} review=${summary.status_counts.review} ` +
          `excluded=${summary.status_counts.excluded}`,
      );
    }
  } catch (error) {
    const summary: Summary = {
      ok: false,
      dry_run: dryRun,
      policies: 0,
      jobs: 0,
      candidates: 0,
      persisted: 0,
      deleted: 0,
      status_counts: { confirmed_candidate: 0, review: 0, excluded: 0 },
      error: describeError(error),
    };
    if (jsonMode) process.stdout.write(JSON.stringify(summary) + "\n");
    else console.error(summary.error);
    process.exitCode = 1;
  } finally {
    await closeDb();
  }
}

run().catch((error) => {
  console.error(describeError(error));
  process.exitCode = 1;
});
