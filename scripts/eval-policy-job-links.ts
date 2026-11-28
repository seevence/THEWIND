// 政策—岗位链接评估：读取人工标注 JSONL → 按页面展示顺序算 precision@k 与证据覆盖率，
// 并在标注文件包含负样本（origin=sampled_negative）时额外输出评估池指标。
// node scripts/eval-policy-job-links.ts --gold .data/policy-job-links-review.jsonl [--k 10] [--json] [--require-negatives]
//
// 金标行格式（每行一个 JSON；confirmed 为 null 表示还没标注；origin 缺省视为 displayed）：
//   {"policy_item_id":"...","job_id":"...","confirmed":true,"origin":"displayed"}
// 没有金标、已标注不足 k 条时输出 insufficient_data 且退出码 1，绝不输出 0 冒充准确率。
// 评估池指标要求展示行与负样本行都至少标注一条，否则 insufficient_data；召回率始终为 null。
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import type {
  LabeledPoolSummaryV1,
  PolicyLinkEvalOriginV1,
} from "../modules/career-insights/data/policy-eval.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const DEFAULT_GOLD = ".data/policy-job-links-review.jsonl";
const DEFAULT_K = 10;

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

function positiveIntArg(name: string, fallback: number): number {
  const raw = stringArg(name);
  if (raw === undefined) return fallback;
  const value = Number.parseInt(raw, 10);
  if (!/^[1-9][0-9]*$/.test(raw) || !Number.isSafeInteger(value)) throw new Error(`${name} 需要一个正整数`);
  return value;
}

function describeError(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

interface ParsedLabel {
  policy_item_id: string;
  job_id: string;
  confirmed: boolean;
  origin: PolicyLinkEvalOriginV1;
}

interface GoldParseResult {
  labels: Map<string, ParsedLabel>;
  rows: number;
  unlabelled: number;
}

function pairKey(policyItemId: string, jobId: string): string {
  return `${policyItemId}\u0000${jobId}`;
}

/** 校验整份金标文件后再连库；任何一行不合法都直接失败，避免带病评估。 */
function parseGoldJsonl(text: string): GoldParseResult {
  const labels = new Map<string, ParsedLabel>();
  let rows = 0;
  let unlabelled = 0;
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = index + 1;
    if (!raw.trim() || raw.trim().startsWith("//")) continue;
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      throw new Error(`第 ${line} 行不是合法 JSON`);
    }
    const record = value as Record<string, unknown> | null;
    const policyId = record?.policy_item_id;
    const jobId = record?.job_id;
    if (typeof policyId !== "string" || policyId.trim() === "" || typeof jobId !== "string" || jobId.trim() === "") {
      throw new Error(`第 ${line} 行缺少 policy_item_id / job_id`);
    }
    rows += 1;
    // 旧复核文件没有 origin，按已展示链接处理。
    const rawOrigin = record?.origin;
    let origin: PolicyLinkEvalOriginV1 = "displayed";
    if (rawOrigin !== undefined && rawOrigin !== null) {
      if (rawOrigin !== "displayed" && rawOrigin !== "sampled_negative") {
        throw new Error(`第 ${line} 行 origin 只能是 displayed / sampled_negative`);
      }
      origin = rawOrigin;
    }
    const confirmed = record?.confirmed;
    if (confirmed === null || confirmed === undefined) {
      unlabelled += 1;
      continue;
    }
    if (typeof confirmed !== "boolean") throw new Error(`第 ${line} 行 confirmed 必须是 true / false（未标注用 null）`);
    const key = pairKey(policyId, jobId);
    if (labels.has(key)) throw new Error(`第 ${line} 行重复标注 ${policyId} / ${jobId}`);
    labels.set(key, { policy_item_id: policyId, job_id: jobId, confirmed, origin });
  }
  return { labels, rows, unlabelled };
}

interface Summary {
  ok: boolean;
  status: "ok" | "insufficient_data";
  gold_path: string;
  gold_rows: number;
  unlabelled_rows: number;
  labelled_links: number;
  displayed_links: number;
  stale_labels: number;
  k: number;
  precision_at_k: number | null;
  confirmed_in_top_k: number | null;
  evidence_coverage: number | null;
  evidence_total: number;
  evidence_with_quotes: number;
  pool: LabeledPoolSummaryV1;
  extrapolation: ExtrapolationV1 | null;
  error?: string;
}

interface ExtrapolationV1 {
  excluded_available: number;
  related_rate: number;
  estimated_related_excluded: number;
  estimated_related_excluded_low: number;
  estimated_related_excluded_high: number;
  assumption: string;
}

const EXTRAPOLATION_ASSUMPTION = "均匀抽样 excluded 候选；不是召回率，也不是全量穷举";

/** 读取导出脚本写的同名侧车 meta；缺失返回 null，存在但内容非法直接失败。 */
function readExcludedAvailable(fullPath: string): number | null {
  const metaPath = `${fullPath}.meta.json`;
  if (!existsSync(metaPath)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(metaPath, "utf8"));
  } catch {
    throw new Error(`meta 文件 ${metaPath} 不是合法 JSON`);
  }
  const value = (parsed as Record<string, unknown> | null)?.excluded_available;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new Error(`${metaPath} 的 excluded_available 必须是非负整数`);
  }
  return value;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

async function run(): Promise<void> {
  const jsonMode = process.argv.includes("--json");
  const requireNegatives = process.argv.includes("--require-negatives");
  const goldPath = stringArg("--gold") ?? DEFAULT_GOLD;
  const k = positiveIntArg("--k", DEFAULT_K);

  loadDotEnvIfPresent();
  const fullPath = path.resolve(REPO_ROOT, goldPath);
  if (!existsSync(fullPath)) {
    throw new Error(
      `找不到金标文件 ${goldPath}；先运行 node scripts/export-policy-job-link-review.ts 导出复核清单并填写 confirmed`,
    );
  }
  const { labels, rows, unlabelled } = parseGoldJsonl(readFileSync(fullPath, "utf8"));
  const excludedAvailable = readExcludedAvailable(fullPath);

  const { sql, closeDb } = await import("../packages/backend/src/db.ts");
  try {
    const { listAllPolicyJobLinks } = await import("../modules/career-insights/backend/policy-job-link-read.ts");
    const { computeEvidenceCoverage, computeLinkPrecisionAtK, summarizeLabeledPool } = await import(
      "../modules/career-insights/data/policy-eval.ts"
    );

    const displayed = await listAllPolicyJobLinks(sql);
    const displayedKeys = new Set(displayed.map((item) => pairKey(item.policy_item_id, item.job.id)));
    const ordered = displayed
      .map((item) => labels.get(pairKey(item.policy_item_id, item.job.id)))
      .filter((label): label is ParsedLabel => label !== undefined && label.origin === "displayed")
      .map((label) => label.confirmed);
    const precision = computeLinkPrecisionAtK(
      ordered.map((confirmed, index) => ({ link_id: String(index + 1), confirmed })),
      k,
    );
    const coverage = computeEvidenceCoverage(displayed.map((item) => ({ evidence_quotes: item.policy_quotes })));
    // 负样本本来就不在展示列表里，只有展示行的失效标注才值得提示。
    const stale = [...labels.values()].filter(
      (label) =>
        label.origin === "displayed" && !displayedKeys.has(pairKey(label.policy_item_id, label.job_id)),
    ).length;
    const pool = summarizeLabeledPool(
      [...labels.values()].map(({ policy_item_id, job_id, origin, confirmed }) => ({
        policy_item_id,
        job_id,
        origin,
        confirmed,
      })),
    );
    // 外推：用负样本相关率 × 全部 excluded 候选数，粗估“被排除但实际相关”的链接量。
    const extrapolation: ExtrapolationV1 | null =
      pool.status === "ok" &&
      excludedAvailable !== null &&
      pool.related_rate !== null &&
      pool.related_rate_ci_low !== null &&
      pool.related_rate_ci_high !== null
        ? {
            excluded_available: excludedAvailable,
            related_rate: pool.related_rate,
            estimated_related_excluded: round2(pool.related_rate * excludedAvailable),
            estimated_related_excluded_low: round2(pool.related_rate_ci_low * excludedAvailable),
            estimated_related_excluded_high: round2(pool.related_rate_ci_high * excludedAvailable),
            assumption: EXTRAPOLATION_ASSUMPTION,
          }
        : null;

    const summary: Summary = {
      ok: precision.status === "ok",
      status: precision.status,
      gold_path: goldPath,
      gold_rows: rows,
      unlabelled_rows: unlabelled,
      labelled_links: precision.labelled,
      displayed_links: displayed.length,
      stale_labels: stale,
      k,
      precision_at_k: precision.precision_at_k,
      confirmed_in_top_k: precision.status === "ok" ? precision.confirmed : null,
      evidence_coverage: coverage.coverage,
      evidence_total: coverage.total,
      evidence_with_quotes: coverage.with_evidence,
      pool,
      extrapolation,
    };

    if (jsonMode) {
      process.stdout.write(JSON.stringify(summary) + "\n");
    } else {
      console.log(
        `金标 ${rows} 行（已标注 ${rows - unlabelled} / 未标注 ${unlabelled}）· 展示链接 ${displayed.length} 条 · 失效标注 ${stale} 条`,
      );
      if (precision.status === "ok") {
        console.log(`链接 precision@${k}：${precision.precision_at_k}（前 ${k} 条中确认 ${precision.confirmed} 条）`);
      } else {
        console.log(`链接 precision@${k}：insufficient_data（已标注 ${precision.labelled} 条，少于 k=${k}）`);
      }
      console.log(
        `证据覆盖率：${coverage.with_evidence}/${coverage.total}${coverage.coverage === null ? "" : ` = ${coverage.coverage}`}`,
      );
      const poolText =
        pool.status === "ok"
          ? `展示 ${pool.displayed.labelled} 条（确认 ${pool.displayed.confirmed} / 否决 ${pool.displayed.rejected}）· ` +
            `负样本 ${pool.sampled_negative.labelled} 条（确认 ${pool.sampled_negative.confirmed} / 否决 ${pool.sampled_negative.rejected}，否决率 ${pool.sampled_negative.rejection_rate}）`
          : `insufficient_data（展示已标注 ${pool.displayed.labelled} 条，负样本已标注 ${pool.sampled_negative.labelled} 条）`;
      console.log(`评估池指标：${poolText}`);
      if (pool.status === "ok" && pool.related_rate !== null) {
        const percent = (value: number) => `${round2(value * 100)}%`;
        const relatedText =
          `被排除候选的相关率：${percent(pool.related_rate)}` +
          `（95% CI ${percent(pool.related_rate_ci_low ?? 0)}–${percent(pool.related_rate_ci_high ?? 0)}）`;
        const extrapolationText =
          extrapolation === null
            ? "；缺少 .meta.json，未做外推"
            : `；按均匀抽样粗估可能漏链 ${extrapolation.estimated_related_excluded} 条` +
              `（${extrapolation.estimated_related_excluded_low}–${extrapolation.estimated_related_excluded_high}），不是召回率`;
        console.log(`${relatedText}${extrapolationText}`);
      }
      console.log(`召回：${pool.recall_note}`);
    }
    if (precision.status !== "ok") process.exitCode = 1;
    if (requireNegatives && pool.status !== "ok") process.exitCode = 1;
  } finally {
    await closeDb();
  }
}

run().catch((error) => {
  console.error(describeError(error));
  process.exitCode = 1;
});
