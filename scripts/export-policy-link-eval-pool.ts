// 导出政策—岗位链接评估池（JSONL）：已展示链接 + 从 excluded 候选中确定性抽出的负样本。
// node scripts/export-policy-link-eval-pool.ts [--negatives 100 | --per-policy 40]
//   [--policy-limit 500] [--job-limit 5000] [--carry-labels <path>] [--markdown]
//   [--out .data/policy-link-eval-pool.jsonl] [--json]
//
// - displayed：status != excluded 且有政策原文证据句的链接，与页面/落库口径一致。
// - sampled_negative：matchPolicyToJobs 真实算出的 excluded 对。
//   uniform 模式按 sha256(policy_item_id+job_id) 升序取前 N 条，跨运行可复现；
//   --per-policy 模式改为每条政策各取 N 条（组内同一哈希顺序），与 --negatives 互斥。
//   绝不编造不存在的政策-岗位对。
// - --carry-labels：把已有 JSONL 中展示链接（origin 非 sampled_negative）的 confirmed/note
//   复制到新导出，只复制 confirmed 为 boolean 的行；旧负样本不携带，新抽样负样本保持待复核。
// - --markdown：在输出 JSONL 旁写同名 .md 复核清单（编号、政策、岗位、链、原文、判定复选框）。
// 每行 confirmed / note 默认留 null，人工标注成 true / false 后交给 scripts/eval-policy-job-links.ts。
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { selectDeterministicByPolicy } from "../modules/career-insights/data/policy-eval.ts";
import type {
  JobMatchInputV1,
  PolicyJobMatchV1,
  PolicyMatchInputV1,
} from "../modules/career-insights/data/policy-job-match.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const DEFAULT_OUT = ".data/policy-link-eval-pool.jsonl";
const DEFAULT_NEGATIVES = 100;
const MAX_PER_POLICY = 10_000;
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

interface CarriedLabel {
  confirmed: boolean;
  note: string | null;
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
  sampling_method: "sha256" | "sha256_per_policy";
  per_policy: number | null;
  carried_labels: number;
  negative_policy_counts: Record<string, number>;
  markdown: string | null;
}

/** 读取已有复核 JSONL：只收 confirmed 为 boolean 的行，null/缺失的行不携带。 */
function loadCarriedLabels(relativePath: string): Map<string, CarriedLabel> {
  const fullPath = path.resolve(REPO_ROOT, relativePath);
  if (!existsSync(fullPath)) throw new Error(`找不到 --carry-labels 文件 ${relativePath}`);
  const carried = new Map<string, CarriedLabel>();
  const text = readFileSync(fullPath, "utf8");
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = index + 1;
    if (!raw.trim() || raw.trim().startsWith("//")) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error(`${relativePath} 第 ${line} 行不是合法 JSON`);
    }
    const record = parsed as Record<string, unknown> | null;
    // 只携带展示链接的既有确认：旧负样本来自不同抽样框，不应替新抽样集作答。
    if (record?.origin === "sampled_negative") continue;
    const policyId = record?.policy_item_id;
    const jobId = record?.job_id;
    if (
      typeof policyId !== "string" ||
      policyId.trim() === "" ||
      typeof jobId !== "string" ||
      jobId.trim() === ""
    ) {
      throw new Error(`${relativePath} 第 ${line} 行缺少 policy_item_id / job_id`);
    }
    const confirmed = record?.confirmed;
    if (typeof confirmed !== "boolean") continue;
    const note = typeof record?.note === "string" ? record.note : null;
    carried.set(pairKey(policyId, jobId), { confirmed, note });
  }
  return carried;
}

function markdownPathFor(jsonlPath: string): string {
  return jsonlPath.endsWith(".jsonl")
    ? `${jsonlPath.slice(0, -".jsonl".length)}.md`
    : `${jsonlPath}.md`;
}

function orDash(value: string | null | undefined): string {
  return value !== null && value !== undefined && value.trim() !== "" ? value : "—";
}

function renderReviewMarkdown(
  rows: readonly EvalPoolRow[],
  context: {
    method: "sha256" | "sha256_per_policy";
    perPolicy: number | null;
    excludedAvailable: number;
    displayed: number;
    carried: number;
  },
): string {
  const lines: string[] = [];
  lines.push(`# 负样本复核清单（${rows.length} 条）`, "");
  const samplingText =
    context.method === "sha256"
      ? `从 ${context.excludedAvailable} 条被排除候选中按 sha256 确定性抽样。`
      : `从 ${context.excludedAvailable} 条被排除候选中，按政策分层：每条政策内按 sha256 排序后各取前 ${context.perPolicy} 条。`;
  lines.push(
    `背景：这 ${rows.length} 条是匹配规则判为 \`excluded\`、没有进入页面的政策—岗位对，${samplingText}`,
    "",
  );
  lines.push(
    "判定口径：标「其实相关」= 该政策与该岗位确实相关，属于系统漏掉的链接（漏链）；标「确实无关」= 系统正确排除。",
    "",
  );
  if (context.displayed > 0) {
    lines.push(
      `说明：另带 ${context.displayed} 条已展示链接，其中 ${context.carried} 条沿用了既有确认，不在本清单中重复复核。`,
      "",
    );
  }
  lines.push(
    "注意：这只能估计“被排除的候选里有多少是被错误排除的”，不能得到召回率——没有对全部候选穷举标注。",
    "",
  );

  rows.forEach((row, index) => {
    const publishedAt = orDash(row.job_published_at);
    lines.push(
      `## 负样本 ${index + 1}`,
      "",
      `- 政策：${orDash(row.policy_title)}`,
      `- 岗位：${orDash(row.job_title)} · ${orDash(row.company_name)} · ${publishedAt}`,
      `- 政策链：${row.industry_chain.length > 0 ? row.industry_chain.join("、") : "—"}`,
      `- 岗位链：${row.job_nodes.length > 0 ? row.job_nodes.join("、") : "—"}`,
      `- 原文：政策 ${orDash(row.policy_official_url)} · 岗位 ${orDash(row.job_official_url)}`,
      "- 判定：☐ 其实相关（漏链）　☐ 确实无关",
      "",
    );
  });
  return lines.join("\n");
}

async function run(): Promise<void> {
  const jsonMode = process.argv.includes("--json");
  const markdownMode = process.argv.includes("--markdown");
  const negativesProvided = process.argv.includes("--negatives");
  const perPolicy = process.argv.includes("--per-policy")
    ? positiveIntArg("--per-policy", 1, MAX_PER_POLICY)
    : null;
  if (perPolicy !== null && negativesProvided) {
    throw new Error("--per-policy 与 --negatives 互斥，只能传一个");
  }
  const negatives = negativesProvided
    ? nonNegativeIntArg("--negatives", DEFAULT_NEGATIVES)
    : DEFAULT_NEGATIVES;
  const policyLimit = positiveIntArg("--policy-limit", DEFAULT_POLICY_LIMIT, MAX_POLICY_LIMIT);
  const jobLimit = positiveIntArg("--job-limit", DEFAULT_JOB_LIMIT, MAX_JOB_LIMIT);
  const outPath = stringArg("--out") ?? DEFAULT_OUT;
  const carryLabelsPath = stringArg("--carry-labels");
  const carriedLabels = carryLabelsPath === undefined ? null : loadCarriedLabels(carryLabelsPath);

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
    const sampledMatches =
      perPolicy === null
        ? excluded
            .map((match) => ({
              match,
              digest: sampleDigest(match.policy_item_id, match.job_id),
              key: pairKey(match.policy_item_id, match.job_id),
            }))
            .sort(
              (left, right) =>
                left.digest.localeCompare(right.digest) || left.key.localeCompare(right.key),
            )
            .slice(0, negatives)
            .map((entry) => entry.match)
        : selectDeterministicByPolicy(excluded, perPolicy);
    const sampled = sampledMatches.map((match) => toRow(match, "sampled_negative"));

    const rows = [...displayed, ...sampled];
    let carriedRows = 0;
    let carriedDisplayed = 0;
    if (carriedLabels !== null) {
      for (const row of rows) {
        const carried = carriedLabels.get(pairKey(row.policy_item_id, row.job_id));
        if (carried === undefined) continue;
        row.confirmed = carried.confirmed;
        row.note = carried.note;
        carriedRows += 1;
        if (row.origin === "displayed") carriedDisplayed += 1;
      }
    }

    const fullPath = path.resolve(REPO_ROOT, outPath);
    mkdirSync(path.dirname(fullPath), { recursive: true });
    writeFileSync(
      fullPath,
      rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length === 0 ? "" : "\n"),
      "utf8",
    );

    const samplingMethod = perPolicy === null ? "sha256" : "sha256_per_policy";
    const negativePolicyCounts: Record<string, number> = {};
    for (const row of sampled) {
      negativePolicyCounts[row.policy_item_id] = (negativePolicyCounts[row.policy_item_id] ?? 0) + 1;
    }

    let markdownOut: string | null = null;
    if (markdownMode) {
      const markdownFullPath = markdownPathFor(fullPath);
      writeFileSync(
        markdownFullPath,
        renderReviewMarkdown(sampled, {
          method: samplingMethod,
          perPolicy,
          excludedAvailable: excluded.length,
          displayed: displayed.length,
          carried: carriedDisplayed,
        }),
        "utf8",
      );
      markdownOut = path.relative(REPO_ROOT, markdownFullPath);
    }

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
      sampling_method: samplingMethod,
      per_policy: perPolicy,
      carried_labels: carriedRows,
      negative_policy_counts: negativePolicyCounts,
      markdown: markdownOut,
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
      sampling: { method: samplingMethod, per_policy: perPolicy },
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
      console.log(
        `抽样：${
          samplingMethod === "sha256"
            ? `uniform sha256 前 ${negatives} 条`
            : `按政策分层，每条政策前 ${perPolicy} 条`
        }`,
      );
      if (perPolicy !== null) {
        const distribution = Object.entries(negativePolicyCounts)
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([policyId, count]) => `${policyId}=${count}`)
          .join(" · ");
        console.log(`各政策负样本分布（${Object.keys(negativePolicyCounts).length} 条政策）：${distribution}`);
      }
      if (carriedLabels !== null) {
        console.log(`携带既有标注 ${summary.carried_labels} 条（展示链接 ${carriedDisplayed} 条）`);
      }
      if (markdownOut !== null) console.log(`复核清单 → ${markdownOut}`);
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
