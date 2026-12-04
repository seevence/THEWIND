// 趋势因子 walk-forward 回测：逐周重算因子快照 → 纯函数评估 → 输出 JSON 报告。
// node scripts/eval-trend-factors.ts --source observation --from 2025-01-01T00:00:00.000Z --to 2026-12-01T00:00:00.000Z
// node scripts/eval-trend-factors.ts --source publication_cohort_proxy --write --json
//
// 数据不足时按因子返回 insufficient_history，不抛错也不伪造 0；只有 --write 才写 career_factor_evaluations。
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";

import type { FactorId, FactorValueV1 } from "../modules/career-insights/contracts/factors.ts";
import { FACTOR_SPECS_V1 } from "../modules/career-insights/data/factor-specs.ts";
import { computeFactors } from "../modules/career-insights/data/factors.ts";
import {
  type FactorEvalConfigV1,
  type FactorEvalResultV1,
  evaluateFactors,
} from "../modules/career-insights/backend/factor-evaluation.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;
const DEFAULT_WINDOW_DAYS = 30;
const DEFAULT_BASELINE_DAYS = 30;
const DEFAULT_MIN_HISTORY_WEEKS = 26;
const DEFAULT_HOLDOUT_RATIO = 0.3;
const DEFAULT_LOOKBACK_DAYS = DEFAULT_WINDOW_DAYS + DEFAULT_BASELINE_DAYS + 30 * 7;
const PLACEBO_SHIFTS_WEEKS = [-4, -2, 2, 4] as const;
const BASELINES = ["persistence", "moving_average_4w"] as const;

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

function positiveInt(name: string, fallback: number): number {
  const raw = optionValue(name);
  if (raw === undefined) return fallback;
  const value = Number.parseInt(raw, 10);
  if (!/^[1-9][0-9]*$/.test(raw) || !Number.isSafeInteger(value)) {
    throw new Error(`--${name} 需要一个正整数`);
  }
  return value;
}

function ratio(name: string, fallback: number): number {
  const raw = optionValue(name);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0 || value >= 1) {
    throw new Error(`--${name} 需要在 (0, 1) 区间`);
  }
  return value;
}

function isoDate(name: string, fallback: number): number {
  const raw = optionValue(name);
  if (raw === undefined) return fallback;
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) throw new Error(`--${name} 需要 ISO 日期时间`);
  return parsed;
}

function parseSource(): "observation" | "publication_cohort_proxy" {
  const raw = optionValue("source") ?? "observation";
  if (raw !== "observation" && raw !== "publication_cohort_proxy") {
    throw new Error("--source 只能是 observation / publication_cohort_proxy");
  }
  return raw;
}

function parseFactorIds(): FactorId[] {
  const raw = optionValue("factor-ids");
  if (raw === undefined) return FACTOR_SPECS_V1.map((spec) => spec.factor_id);
  const known = new Set<string>(FACTOR_SPECS_V1.map((spec) => spec.factor_id));
  const ids = raw
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "");
  if (ids.length === 0) throw new Error("--factor-ids 不能为空");
  for (const id of ids) {
    if (!known.has(id)) throw new Error(`未知 factor_id: ${id}`);
  }
  return ids as FactorId[];
}

function hashConfig(config: FactorEvalConfigV1): string {
  const payload = JSON.stringify({
    factor_ids: [...config.factor_ids].sort(),
    from: config.from,
    to: config.to,
    window_days: config.window_days,
    baseline_days: config.baseline_days,
    min_history_weeks: config.min_history_weeks,
    holdout_ratio: config.holdout_ratio,
    baselines: config.baselines,
    placebo_shifts_weeks: config.placebo_shifts_weeks,
    data_source: config.data_source,
  });
  return createHash("sha256").update(payload).digest("hex");
}

function describeError(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

function printHelp(): void {
  console.log("用法: node scripts/eval-trend-factors.ts [--source observation|publication_cohort_proxy]");
  console.log("  [--from ISO] [--to ISO] [--window-days N] [--baseline-days N]");
  console.log("  [--factor-ids id1,id2] [--min-history-weeks N] [--holdout-ratio R] [--write] [--json]");
  console.log("  默认输出单行 JSON 报告；--write 同时按 config_hash upsert career_factor_evaluations。");
  console.log("  publication_cohort_proxy 只用于历史代理回测，结果不得作为 active 晋升的唯一依据。");
}

interface EvalReport {
  contract_version: "0.1";
  data_source: FactorEvalConfigV1["data_source"];
  from: string;
  to: string;
  window_days: number;
  baseline_days: number;
  config_hash: string;
  generated_at: string;
  event_count: number;
  snapshot_count: number;
  as_of_weeks: number;
  results: FactorEvalResultV1[];
}

async function run(): Promise<void> {
  if (hasFlag("help") || hasFlag("h")) {
    printHelp();
    return;
  }
  const jsonMode = hasFlag("json");
  const write = hasFlag("write");

  const dataSource = parseSource();
  const toMs = isoDate("to", Date.now());
  const defaultFromMs = toMs - DEFAULT_LOOKBACK_DAYS * DAY_MS;
  const fromMs = isoDate("from", defaultFromMs);
  if (fromMs > toMs) throw new Error("--from 不能晚于 --to");

  const config: FactorEvalConfigV1 = {
    factor_ids: parseFactorIds(),
    from: new Date(fromMs).toISOString(),
    to: new Date(toMs).toISOString(),
    window_days: positiveInt("window-days", DEFAULT_WINDOW_DAYS),
    baseline_days: positiveInt("baseline-days", DEFAULT_BASELINE_DAYS),
    min_history_weeks: positiveInt("min-history-weeks", DEFAULT_MIN_HISTORY_WEEKS),
    holdout_ratio: ratio("holdout-ratio", DEFAULT_HOLDOUT_RATIO),
    baselines: BASELINES,
    placebo_shifts_weeks: PLACEBO_SHIFTS_WEEKS,
    data_source: dataSource,
  };
  const configHash = hashConfig(config);

  loadDotEnvIfPresent();
  const { sql, closeDb } = await import("../packages/backend/src/db.ts");
  try {
    const { loadFactorEvents, upsertFactorEvaluation } = await import(
      "../modules/career-insights/backend/factor-service.ts"
    );
    const events = await loadFactorEvents(sql, {
      data_source: config.data_source,
      from: config.from,
      to: config.to,
    });

    const selectedSpecs = FACTOR_SPECS_V1.filter((spec) => config.factor_ids.includes(spec.factor_id));
    const snapshots: FactorValueV1[] = [];
    const firstAsOf = fromMs + (config.window_days + config.baseline_days) * DAY_MS;
    let asOfWeeks = 0;
    for (let asOf = firstAsOf; asOf <= toMs; asOf += WEEK_MS) {
      asOfWeeks += 1;
      snapshots.push(
        ...computeFactors(selectedSpecs, {
          events,
          options: {
            as_of: new Date(asOf).toISOString(),
            window_days: config.window_days,
            baseline_days: config.baseline_days,
          },
        }),
      );
    }

    const results = evaluateFactors(config, snapshots);
    if (write) {
      for (const result of results) {
        await upsertFactorEvaluation(sql, result, configHash);
      }
    }

    const report: EvalReport = {
      contract_version: "0.1",
      data_source: config.data_source,
      from: config.from,
      to: config.to,
      window_days: config.window_days,
      baseline_days: config.baseline_days,
      config_hash: configHash,
      generated_at: new Date().toISOString(),
      event_count: events.length,
      snapshot_count: snapshots.length,
      as_of_weeks: asOfWeeks,
      results,
    };
    process.stdout.write(JSON.stringify(report) + "\n");

    if (!jsonMode) {
      console.error(
        `数据源 ${config.data_source} · 事件 ${events.length} · 快照 ${snapshots.length} · 周数 ${asOfWeeks}`,
      );
      for (const result of results) {
        console.error(
          `${result.factor_id}: ${result.verdict} · coverage=${result.coverage_rate.toFixed(3)}` +
            ` · direction=${result.direction_accuracy.toFixed(3)}/${result.baseline_direction_accuracy.toFixed(3)}` +
            ` · ic=${result.spearman_ic === null ? "null" : result.spearman_ic.toFixed(3)}` +
            ` · placebo_p=${result.placebo_p === null ? "null" : result.placebo_p.toFixed(3)}` +
            ` · fdr=${result.fdr_adjusted_p === null ? "null" : result.fdr_adjusted_p.toFixed(3)}`,
        );
      }
      if (write) console.error(`已写入 career_factor_evaluations（config_hash=${configHash}）`);
    }
  } finally {
    await closeDb();
  }
}

run().catch((error) => {
  console.error(describeError(error));
  process.exitCode = 1;
});