// 导出政策—岗位链接评估池（JSONL）：已展示链接 + 从 excluded 候选中确定性抽出的负样本。
// node scripts/export-policy-link-eval-pool.ts [--negatives 100] [--policy-limit 500] [--job-limit 5000]
//   [--out .data/policy-link-eval-pool.jsonl] [--json]
//
// - displayed：status != excluded 且有政策原文证据句的链接，与页面/落库口径一致。
// - sampled_negative：matchPolicyToJobs 真实算出的 excluded 对，按 sha256(policy_item_id+job_id)
//   升序取前 N 条，跨运行可复现；绝不编造不存在的政策-岗位对。
// 每行 confirmed / note 留 null，人工标注成 true / false 后交给 scripts/eval-policy-job-links.ts。
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import type {
  JobMatchInputV1,
  PolicyJobMatchV1,
  PolicyMatchInputV1,
} from "../modules/career-insights/data/policy-job-match.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const DEFAULT_OUT = ".data/policy-link-eval-pool.jsonl";
const DEFAULT_NEGATIVES = 100;
// 与 listPolicyMatchInputs / listJobMatchInputs 的上限一致：尽量覆盖全部可计算的候选。
const MAX_POLICY_LIMIT = 500;
const MAX_JOB_LIMIT = 5_000;
const DEFAULT_POLICY_LIMIT = MAX_POLICY_LIMIT;
const DEFAULT_JOB_LIMIT = MAX_JOB_LIMIT;
/** policies × jobs 的上限：500 × 5000 会把全部候选对留在内存里，先拦住，要求显式缩小范围。 */
const MAX_PAIR_BUDGET = 250_000;

function loadDotEnvIfPresent(): void {
  const file = path.join(REPO_ROOT, ".env");
  if (!existsSync(file)) return;
  for (const [key, value] of Object.entries(parseEnv(readFileSync(file, "utf8")))) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

function stringArg(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index < 0) return undefined;
  const value = process.argv[index + 1];
  if (value === undefined || value.startsWith("--")) throw new Error(`${name} 需要一个参数`);
  return value;
}

function nonNegativeIntArg(name: string, fallback: number): number {
  const index = process.argv.indexOf(name);
  if (index < 0) return fallback;
  const raw = process.argv[index + 1];
  if (raw === undefined || raw.startsWith("--") || !/^[0-9]+$/.test(raw)) {
    throw new Error(`${name} 需要一个非负整数`);
  }
  const value = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(value)) throw new Error(`${name} 需要一个非负整数`);
  return value;
}

function positiveIntArg(name: string, fallback: number, maximum: number): number {
  const raw = stringArg(name);
  if (raw === undefined) return fallback;
  if (!/^[1-9][0-9]*$/.test(raw)) throw new Error(`${name} 需要一个 1-${maximum} 的整数`);
  const value = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(value) || value > maximum) throw new Error(`${name} 需要一个 1-${maximum} 的整数`);
  return value;
}

function describeError(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

function pairKey(policyItemId: string, jobId: string): string {
  return `${policyItemId}\u0000${jobId}`;
}

function sampleDigest(policyItemId: string, jobId: string): string {
  return createHash("sha256").update(pairKey(policyItemId, jobId)).digest("hex");
}

type EvalPoolOrigin = "displayed" | "sampled_negative";

interface EvalPoolRow {
  policy_item_id: string;
  job_id: string;
  origin: EvalPoolOrigin;
  /** null 表示还没标注；复核时改成 true（确认）或 false（误报），并可在 note 写原因。 */
  confirmed: boolean | null;
  note: string | null;
  status: PolicyJobMatchV1["status"];
  score: number;
  policy_title: string;
  policy_quotes: string[];
  industry_chain: string[];
  job_nodes: string[];
  job_title: string;
  company_name: string;
  job_published_at: string | null;
  policy_official_url: string;
  job_official_url: string;
}

interface Summary {
  ok: boolean;
  out: string;
  displayed: number;
  sampled_negative: number;
  excluded_available: number;
  candidates: number;
  status_counts: {
    confirmed_candidate: number;
    review: number;
    excluded: number;
  };
}

async function run(): Promise<void> {
  const jsonMode = process.argv.includes("--json");
  const negatives = nonNegativeIntArg("--negatives", DEFAULT_NEGATIVES);
  const policyLimit = positiveIntArg("--policy-limit", DEFAULT_POLICY_LIMIT, MAX_POLICY_LIMIT);
  const jobLimit = positiveIntArg("--job-limit", DEFAULT_JOB_LIMIT, MAX_JOB_LIMIT);
  const outPath = stringArg("--out") ?? DEFAULT_OUT;

  loadDotEnvIfPresent();
  const { sql, closeDb } = await import("../packages/backend/src/db.ts");
  try {
    const {
      listJobMatchInputs,
      listPolicyMatchInputs,
      selectPersistablePolicyJobMatches,
    } = await import("../modules/career-insights/backend/policy-job-links.ts");
    const { matchPolicyToJobs } = await import(
      "../modules/career-insights/data/policy-job-match.ts"
    );

    const policies: PolicyMatchInputV1[] = await listPolicyMatchInputs(sql, {
      limit: policyLimit,
    });
    const jobs: JobMatchInputV1[] = await listJobMatchInputs(sql, { limit: jobLimit });
    if (policies.length * jobs.length > MAX_PAIR_BUDGET) {
      throw new Error(
        `候选组合 ${policies.length} × ${jobs.length} = ${policies.length * jobs.length} 超过 ${MAX_PAIR_BUDGET}；` +
          "请用 --policy-limit / --job-limit 缩小范围后再导出",
      );
    }

    // 同一 (policy_item_id, job_id) 只保留一条，避免重复政策行产生重复候选。
    const candidatePairs = new Map<string, PolicyJobMatchV1>();
    for (const policy of policies) {
      for (const match of matchPolicyToJobs(policy, jobs)) {
        const key = pairKey(match.policy_item_id, match.job_id);
        if (!candidatePairs.has(key)) candidatePairs.set(key, match);
      }
    }
    const candidates = [...candidatePairs.values()];

    const policyById = new Map<string, PolicyMatchInputV1>();
    for (const policy of policies) {
      if (!policyById.has(policy.policy_item_id)) policyById.set(policy.policy_item_id, policy);
    }
    const jobById = new Map(jobs.map((job) => [job.id, job]));

    const policyIds = [...new Set(policies.map((policy) => policy.policy_item_id))];
    const policyUrls = new Map<string, string>();
    if (policyIds.length > 0) {
      const rows = await sql<{ policy_item_id: string; official_url: string }[]>`
        SELECT policy_item_id, official_url
        FROM career_policies
        WHERE policy_item_id IN ${sql(policyIds)}
        ORDER BY policy_item_id ASC`;
      for (const row of rows) {
        if (!policyUrls.has(row.policy_item_id)) {
          policyUrls.set(row.policy_item_id, row.official_url);
        }
      }
    }

    const toRow = (match: PolicyJobMatchV1, origin: EvalPoolOrigin): EvalPoolRow => {
      const policy = policyById.get(match.policy_item_id);
      const job = jobById.get(match.job_id);
      if (policy === undefined || job === undefined) {
        throw new Error(`候选 ${match.policy_item_id} / ${match.job_id} 找不到对应政策或岗位`);
      }
      return {
        policy_item_id: match.policy_item_id,
        job_id: match.job_id,
        origin,
        confirmed: null,
        note: null,
        status: match.status,
        score: match.score,
        policy_title: policy.title,
        policy_quotes: [...match.evidence.policy_quotes],
        industry_chain: match.evidence.industry_chain.map((node) =>
          [node.chain_name, node.node_name].filter(Boolean).join(" / "),
        ),
        job_nodes: match.evidence.job_chain_nodes.map(
          (node) => `${node.chain_name} / ${node.node_name}`,
        ),
        job_title: job.title,
        company_name: job.company_name,
        job_published_at: job.published_at,
        policy_official_url: policyUrls.get(match.policy_item_id) ?? "",
        job_official_url: job.official_url,
      };
    };

    const displayed = selectPersistablePolicyJobMatches(candidates).map((match) =>
      toRow(match, "displayed"),
    );

    const excluded = candidates.filter((match) => match.status === "excluded");
    const sampled = excluded
      .map((match) => ({
        match,
        digest: sampleDigest(match.policy_item_id, match.job_id),
        key: pairKey(match.policy_item_id, match.job_id),
      }))
      .sort((left, right) => left.digest.localeCompare(right.digest) || left.key.localeCompare(right.key))
      .slice(0, negatives)
      .map((entry) => toRow(entry.match, "sampled_negative"));

    const rows = [...displayed, ...sampled];
    const fullPath = path.resolve(REPO_ROOT, outPath);
    mkdirSync(path.dirname(fullPath), { recursive: true });
    writeFileSync(
      fullPath,
      rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length === 0 ? "" : "\n"),
      "utf8",
    );

    const statusCounts = { confirmed_candidate: 0, review: 0, excluded: 0 };
    for (const match of candidates) statusCounts[match.status] += 1;

    const summary: Summary = {
      ok: true,
      out: outPath,
      displayed: displayed.length,
      sampled_negative: sampled.length,
      excluded_available: excluded.length,
      candidates: candidates.length,
      status_counts: statusCounts,
    };

    // 侧车 meta：评估脚本据此把负样本相关率外推到全部 excluded 候选（粗估，不是召回率）。
    const meta = {
      generated_at: new Date().toISOString(),
      out: outPath,
      displayed: summary.displayed,
      sampled_negative: summary.sampled_negative,
      excluded_available: summary.excluded_available,
      candidates: summary.candidates,
      status_counts: summary.status_counts,
      sampling: { method: "sha256" },
    };
    writeFileSync(`${fullPath}.meta.json`, JSON.stringify(meta, null, 2) + "\n", "utf8");

    if (jsonMode) {
      process.stdout.write(JSON.stringify(summary) + "\n");
    } else {
      console.log(
        `候选人 ${summary.candidates} 条（confirmed=${summary.status_counts.confirmed_candidate} ` +
          `review=${summary.status_counts.review} excluded=${summary.status_counts.excluded}）`,
      );
      console.log(
        `已导出展示链接 ${summary.displayed} 条 · 负样本 ${summary.sampled_negative}/${summary.excluded_available} 条 → ${outPath}`,
      );
      console.log(`抽样元数据 → ${outPath}.meta.json`);
      console.log("把每行 confirmed 改成 true / false（略过不想标的行），再运行：");
      console.log(`  node scripts/eval-policy-job-links.ts --gold ${outPath} --k 10`);
    }
  } finally {
    await closeDb();
  }
}

run().catch((error) => {
  console.error(describeError(error));
  process.exitCode = 1;
});
