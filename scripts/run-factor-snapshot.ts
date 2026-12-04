// 手动触发一批趋势因子快照：读取完整观测批次 → computeFactors → upsert career_factor_snapshots。
// node scripts/run-factor-snapshot.ts --as-of=2026-12-01T00:00:00.000Z
// node scripts/run-factor-snapshot.ts --as-of 2026-12-01T00:00:00.000Z --window-days 30 --baseline-days 30 --json
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function loadDotEnvIfPresent(): void {
  const file = path.join(REPO_ROOT, ".env");
  if (!existsSync(file)) return;
  for (const [key, value] of Object.entries(parseEnv(readFileSync(file, "utf8")))) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

function optionValue(name: string): string | undefined {
  const prefix = `--${name}=`;
  const inline = process.argv.find((argument) => argument.startsWith(prefix));
  if (inline !== undefined) return inline.slice(prefix.length);
  const index = process.argv.indexOf(`--${name}`);
  if (index < 0) return undefined;
  const value = process.argv[index + 1];
  if (value === undefined || value.startsWith("--")) throw new Error(`--${name} 需要一个参数`);
  return value;
}

function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

function positiveInt(name: string): number | undefined {
  const raw = optionValue(name);
  if (raw === undefined) return undefined;
  const value = Number.parseInt(raw, 10);
  if (!/^[1-9][0-9]*$/.test(raw) || !Number.isSafeInteger(value)) {
    throw new Error(`--${name} 需要一个正整数`);
  }
  return value;
}

function describeError(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

function printHelp(): void {
  console.log("用法: node scripts/run-factor-snapshot.ts --as-of=<ISO> [--window-days N] [--baseline-days N] [--json]");
  console.log("  --as-of 必填；缺省窗口使用每个因子定义自带的 window_days / baseline_days。");
  console.log("  --json 时 stdout 只输出一行汇总，人读日志走 stderr。");
}

interface SnapshotSummary {
  ok: true;
  as_of: string;
  written: number;
  factor_count: number;
  entity_count: number;
}

async function run(): Promise<void> {
  if (hasFlag("help") || hasFlag("h")) {
    printHelp();
    return;
  }
  const jsonMode = hasFlag("json");
  const rawAsOf = optionValue("as-of");
  if (rawAsOf === undefined) throw new Error("--as-of 必填，例如 --as-of=2026-12-01T00:00:00.000Z");
  const asOfMs = Date.parse(rawAsOf);
  if (!Number.isFinite(asOfMs)) throw new Error("--as-of 需要 ISO 日期时间");
  const asOf = new Date(asOfMs).toISOString();
  const windowDays = positiveInt("window-days");
  const baselineDays = positiveInt("baseline-days");

  loadDotEnvIfPresent();
  const { sql, closeDb } = await import("../packages/backend/src/db.ts");
  try {
    const { runFactorSnapshot } = await import("../modules/career-insights/backend/factor-service.ts");
    const result = await runFactorSnapshot(sql, {
      as_of: asOf,
      ...(windowDays === undefined ? {} : { window_days: windowDays }),
      ...(baselineDays === undefined ? {} : { baseline_days: baselineDays }),
    });
    const summary: SnapshotSummary = { ok: true, as_of: asOf, ...result };
    if (jsonMode) {
      process.stdout.write(JSON.stringify(summary) + "\n");
    } else {
      console.log(
        `as_of=${asOf} · 写入 ${summary.written} 行快照 · 因子 ${summary.factor_count} 个 · 实体 ${summary.entity_count} 个`,
      );
    }
  } finally {
    await closeDb();
  }
}

run().catch((error) => {
  console.error(describeError(error));
  process.exitCode = 1;
});