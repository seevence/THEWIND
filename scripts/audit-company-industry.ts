// 审计岗位库「公司行业」标签覆盖率：公司名能否推断出至少一条产业链。
// node scripts/audit-company-industry.ts          中文报告
// node scripts/audit-company-industry.ts --json   机器可读摘要
// 只读数据库，不写文件、不调用模型。
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { summarizeCompanyCoverage } from "../modules/career-insights/data/company-industry-audit.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function loadDotEnvIfPresent(): void {
  const file = path.join(REPO_ROOT, ".env");
  if (!existsSync(file)) return;
  for (const [key, value] of Object.entries(parseEnv(readFileSync(file, "utf8")))) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

function formatPercent(value: number | null): string {
  return value === null ? "无数据" : `${(value * 100).toFixed(1)}%`;
}

function describeError(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

interface CompanyRow {
  company_name: string;
  job_count: number;
}

async function run(): Promise<void> {
  const jsonMode = process.argv.includes("--json");
  loadDotEnvIfPresent();

  const { sql, closeDb } = await import("../packages/backend/src/db.ts");
  try {
    const rows = await sql<CompanyRow[]>`
      SELECT company_name, COUNT(*)::int AS job_count
      FROM career_jobs
      GROUP BY company_name
    `;
    const summary = summarizeCompanyCoverage(rows);

    if (jsonMode) {
      process.stdout.write(JSON.stringify({ ok: true, ...summary }) + "\n");
      return;
    }

    const companyRate =
      summary.companies === 0 ? null : summary.covered_companies / summary.companies;
    const totalJobs = summary.covered_jobs + summary.uncovered_jobs;

    console.log("公司行业标签覆盖率审计");
    console.log(
      `- 公司：覆盖 ${summary.covered_companies} / ${summary.companies}（${formatPercent(companyRate)}），未覆盖 ${summary.uncovered_companies} 家`,
    );
    console.log(
      `- 岗位：覆盖 ${summary.covered_jobs} / ${totalJobs}（${formatPercent(summary.coverage_by_jobs)}），未覆盖 ${summary.uncovered_jobs} 个`,
    );

    if (summary.top_uncovered.length === 0) {
      console.log("未覆盖岗位最多的公司：无");
    } else {
      console.log(`未覆盖岗位最多的公司（前 ${summary.top_uncovered.length} 家）：`);
      summary.top_uncovered.forEach((row, index) => {
        console.log(`  ${index + 1}. ${row.company_name}（${row.job_count} 个岗位）`);
      });
    }
    console.log(
      "说明：未覆盖表示公司名既未命中白名单也未命中保守关键词；若主营行业明确，可补充 company-industry.ts 的白名单。",
    );
  } finally {
    await closeDb();
  }
}

run().catch((error) => {
  console.error(describeError(error));
  process.exitCode = 1;
});
