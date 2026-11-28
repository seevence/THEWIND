// 导出政策—岗位链接复核清单（JSONL）：一条链接一行，confirmed 留 null 等人工标注。
// node scripts/export-policy-job-link-review.ts [--out .data/policy-job-links-review.jsonl] [--json]
// 标注后交给 scripts/eval-policy-job-links.ts 计算 precision@k；未标注的行不进入指标。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const DEFAULT_OUT = ".data/policy-job-links-review.jsonl";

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

function describeError(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

interface ReviewRow {
  policy_item_id: string;
  job_id: string;
  /** null 表示还没标注；复核时改成 true（确认）或 false（误报），并可在 note 写原因。 */
  confirmed: boolean | null;
  note: string | null;
  score: number;
  status: string;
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

function reviewRow(item: Awaited<ReturnType<typeof loadLinks>>[number]): ReviewRow {
  return {
    policy_item_id: item.policy_item_id,
    job_id: item.job.id,
    confirmed: null,
    note: null,
    score: item.score,
    status: item.status,
    policy_title: item.policy.title,
    policy_quotes: item.policy_quotes,
    industry_chain: item.industry_chain.map((node) => [node.chain_name, node.node_name].filter(Boolean).join(" / ")),
    job_nodes: item.job_chain_nodes.map((node) => `${node.chain_name} / ${node.node_name}`),
    job_title: item.job.title,
    company_name: item.job.company_name,
    job_published_at: item.job.published_at,
    policy_official_url: item.policy.official_url,
    job_official_url: item.job.official_url,
  };
}

async function loadLinks() {
  const { sql, closeDb } = await import("../packages/backend/src/db.ts");
  try {
    const { listAllPolicyJobLinks } = await import("../modules/career-insights/backend/policy-job-link-read.ts");
    return await listAllPolicyJobLinks(sql);
  } finally {
    await closeDb();
  }
}

async function run(): Promise<void> {
  const jsonMode = process.argv.includes("--json");
  const outPath = stringArg("--out") ?? DEFAULT_OUT;

  loadDotEnvIfPresent();
  const links = await loadLinks();
  const rows = links.map(reviewRow);
  const fullPath = path.resolve(REPO_ROOT, outPath);
  mkdirSync(path.dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length === 0 ? "" : "\n"), "utf8");

  if (jsonMode) {
    process.stdout.write(JSON.stringify({ ok: true, out: outPath, rows: rows.length }) + "\n");
  } else {
    console.log(`已导出 ${rows.length} 条链接到 ${outPath}`);
    console.log("把每行 confirmed 改成 true / false（可写 note 说明原因），再运行：");
    console.log(`  node scripts/eval-policy-job-links.ts --gold ${outPath} --k 10`);
  }
}

run().catch((error) => {
  console.error(describeError(error));
  process.exitCode = 1;
});
