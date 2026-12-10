// 平台模型版增量兜底 CLI：与 backfill-incremental-llm.ts 同一套选行、预算、合并校验逻辑，
// 但模型调用走 WorkBuddy 云服务网关（免密钥、按平台积分计费），用于峰时替代按 token 计费的
// DeepSeek API。无回执入库（绕过 chatJson），用量只进本次汇总。
// node scripts/backfill-incremental-llm-platform.ts --apply --budget-rows 1200 --budget-tokens 3000000 --since-hours 720 [--shard i/n]
import path from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { createWorkBuddyCloud } from "@tencent-ai/workbuddy-cloud-sdk";
import {
  emptyIncrementalLlmDetail,
  runIncrementalLlm,
  SqlIncrementalJobStore,
  type LlmCaller,
} from "../modules/career-insights/backend/llm-incremental.ts";
import {
  llmNormalizationSchema,
} from "./backfill-normalizer-llm.ts";
import { careerNormalizationSpec, parseBackfillArgs, parseShardArg } from "./backfill-incremental-llm.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const CALL_TIMEOUT_MS = 120_000;

function loadDotEnvIfPresent(): void {
  const file = path.join(REPO_ROOT, ".env");
  if (!existsSync(file)) return;
  const parsed = parseEnv(readFileSync(file, "utf8"));
  for (const [key, value] of Object.entries(parsed)) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

function shardHash(id: string): number {
  let h = 0;
  for (let c = 0; c < id.length; c += 1) h = (Math.imul(h, 31) + id.charCodeAt(c)) | 0;
  return h >>> 0;
}

function shardStore(store: SqlIncrementalJobStore, shard: { index: number; count: number }) {
  return {
    listCandidates: async (since: Date) => {
      const rows = await store.listCandidates(since);
      return rows.filter((row) => shardHash(row.id) % shard.count === shard.index);
    },
    updateLlmFields: (id: string, fields: Parameters<SqlIncrementalJobStore["updateLlmFields"]>[1]) =>
      store.updateLlmFields(id, fields),
  };
}

/** 提取 JSON 对象：模型偶发包 markdown 围栏或前后缀文本，这里只取最外层大括号。 */
function extractJson(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) throw new Error(`模型输出无 JSON：${text.slice(0, 120)}`);
  return JSON.parse(text.slice(start, end + 1));
}

async function main(): Promise<void> {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log("用法: node scripts/backfill-incremental-llm-platform.ts [--apply] [--budget-rows N] [--budget-tokens N] [--since-hours N] [--shard i/n]");
    console.log("  与 backfill-incremental-llm.ts 同参数；模型走 WorkBuddy 云网关（PLATFORM_LLM_* 环境变量）。");
    return;
  }
  loadDotEnvIfPresent();
  const args = parseBackfillArgs(process.argv);
  const endpoint = process.env.PLATFORM_LLM_ENDPOINT;
  const publishableKey = process.env.PLATFORM_LLM_PUBLISHABLE_KEY;
  const model = process.env.PLATFORM_LLM_MODEL ?? "hy4flash-free";
  if (!endpoint || !publishableKey) {
    console.error("缺少 PLATFORM_LLM_ENDPOINT / PLATFORM_LLM_PUBLISHABLE_KEY");
    process.exitCode = 2;
    return;
  }
  const shard = parseShardArg(process.argv);
  const since = new Date(Date.now() - args.sinceHours * 3_600_000);
  const cloud = createWorkBuddyCloud({ endpoint, publishableKey });

  // 熔断冷却：免费档在持续负载下会触发限流（实测连续调用约 80 分钟后开始大面积 CloudOpenAIError，
  // 冷却后单调用恢复正常）。连续失败达到阈值即暂停整片 COOLDOWN_MS，把"撞墙崩盘"变成"自动歇脚"。
  let consecutiveFailures = 0;
  let cooldownUntil = 0;
  const FAILURE_THRESHOLD = 8;
  const COOLDOWN_MS = 5 * 60_000;

  const callLlm: LlmCaller = async ({ system, user }) => {
    if (consecutiveFailures >= FAILURE_THRESHOLD && cooldownUntil > Date.now()) {
      await new Promise((resolve) => setTimeout(resolve, cooldownUntil - Date.now()));
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CALL_TIMEOUT_MS);
    let content = "";
    let usage: Record<string, unknown> | null = null;
    try {
      for await (const chunk of cloud.llm.chat.completions.create({
        model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        stream: true,
        stream_options: { include_usage: true },
        temperature: 0,
        response_format: { type: "json_object" },
        signal: controller.signal,
      })) {
        const delta = chunk.choices[0]?.delta;
        if (delta?.content) content += delta.content;
        if (chunk.usage) usage = chunk.usage as Record<string, unknown>;
      }
    } catch (error) {
      consecutiveFailures += 1;
      if (consecutiveFailures >= FAILURE_THRESHOLD) {
        cooldownUntil = Date.now() + COOLDOWN_MS;
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
    consecutiveFailures = 0;
    const data = llmNormalizationSchema.parse(extractJson(content));
    const usageOf = usage as { prompt_tokens?: number; completion_tokens?: number } | null;
    return {
      data,
      usage: usageOf && typeof usageOf.prompt_tokens === "number"
        ? { prompt_tokens: usageOf.prompt_tokens, completion_tokens: usageOf.completion_tokens ?? 0 }
        : null,
    };
  };

  try {
    const { sql, closeDb } = await import("../packages/backend/src/db.ts");
    const base = new SqlIncrementalJobStore(sql);
    try {
      // 限流恢复期可设 PLATFORM_LLM_CONCURRENCY=1 单路慢速磨完剩余行，避免并发触发限流。
      const concurrency = Number.parseInt(process.env.PLATFORM_LLM_CONCURRENCY ?? "", 10);
      const detail = await runIncrementalLlm({
        since,
        apply: args.apply,
        maxRows: args.budgetRows,
        maxPromptTokens: args.budgetTokens,
        ...(Number.isFinite(concurrency) && concurrency > 0 ? { concurrency } : {}),
        store: shard ? shardStore(base, shard) : base,
        callLlm,
        spec: careerNormalizationSpec,
        log: (line) => console.error(line),
      });
      // cron 契约：stdout 最后一行是单行 JSON 汇总（parseIncrementalLlmDetail 解析），人读日志走 stderr。
      process.stdout.write(`${JSON.stringify(detail)}\n`);
      console.error(`汇总（${detail.apply ? "apply" : "dry-run"}，平台模型 ${model}${shard ? `，分片 ${shard.index}/${shard.count}` : ""}）:`);
      console.error(`  候选 ${detail.candidates} 行，调用 ${detail.called} 行，已更新 ${detail.changed} 行，失败 ${detail.failed}`);
      console.error(`  usage: prompt_tokens=${detail.usage.prompt_tokens}, completion_tokens=${detail.usage.completion_tokens}`);
      if (!detail.apply) console.error("未传 --apply，未写库。");
    } finally {
      await closeDb();
    }
  } catch (error) {
    const message = error instanceof Error ? `${error.name}: ${error.message}` : "unknown";
    console.error(`兜底失败: ${message}`);
    process.exitCode = 2;
  }
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === path.resolve(import.meta.dirname, "backfill-incremental-llm-platform.ts")) {
  await main();
}
