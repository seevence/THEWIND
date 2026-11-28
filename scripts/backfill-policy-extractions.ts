// 政策结构化抽取回填：读取 career_policies.body_text → 模型抽取 → 证据句逐字校验 → 写 career_policy_extractions。
// node scripts/backfill-policy-extractions.ts [--limit N] [--dry-run] [--json]
// 需要 MODEL_CALLS_ENABLED=true 与 LLM_* 配置；政策正文为空的历史行会被跳过，需先重新采集/导入。
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { fileURLToPath } from "node:url";

import { z } from "zod";
import {
  POLICY_EXTRACTION_PROMPT_VERSION,
  POLICY_EXTRACTION_PURPOSE,
  extractPolicyStructure,
  listPoliciesForExtraction,
  savePolicyExtraction,
} from "../modules/career-insights/backend/policy-extraction.ts";
import { careerStepModel } from "../modules/career-insights/backend/models.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 500;
const LLM_MAX_TOKENS = 2_000;
const LLM_TIMEOUT_MS = 120_000;

/** 只校验“模型返回了 JSON 对象”，逐条证据句校验交给 parsePolicyExtraction。 */
const draftSchema = z.object({
  industries: z.array(z.unknown()).optional(),
  occupations: z.array(z.unknown()).optional(),
  instruments: z.array(z.unknown()).optional(),
  overall_confidence: z.number().optional(),
  limitations: z.array(z.string()).optional(),
});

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

interface Summary {
  ok: boolean;
  dry_run: boolean;
  model: string | null;
  scanned: number;
  extracted: number;
  failed: number;
  skipped_empty_body: number;
  error?: string;
}

function emit(summary: Summary, jsonMode: boolean): void {
  if (jsonMode) process.stdout.write(JSON.stringify(summary) + "\n");
  else {
    console.log(`scanned=${summary.scanned} extracted=${summary.extracted} failed=${summary.failed}`);
  }
}

async function run(): Promise<void> {
  const jsonMode = process.argv.includes("--json");
  const dryRun = process.argv.includes("--dry-run");
  const limit = positiveIntArg("--limit", DEFAULT_LIMIT, MAX_LIMIT);

  loadDotEnvIfPresent();
  const { config } = await import("../packages/backend/src/config.ts");
  if (!config.modelCallsEnabled) {
    const message = "MODEL_CALLS_ENABLED 为 false。本脚本会真实调用模型；请设置 MODEL_CALLS_ENABLED=true 后再运行。";
    emit(
      { ok: false, dry_run: dryRun, model: null, scanned: 0, extracted: 0, failed: 0, skipped_empty_body: 0, error: message },
      jsonMode,
    );
    process.exitCode = 1;
    return;
  }

  const { sql, closeDb } = await import("../packages/backend/src/db.ts");
  try {
    const { chatJson } = await import("../packages/backend/src/providers/llm.ts");
    const model = await careerStepModel("career.policy-extract", sql);
    const countRows = await sql<{ count: string }[]>`
      SELECT count(*)::text AS count FROM career_policies WHERE body_text = ''`;
    const skippedEmptyBody = Number.parseInt(countRows[0]?.count ?? "0", 10);

    const policies = await listPoliciesForExtraction(sql, limit);
    let extracted = 0;
    let failed = 0;
    for (const policy of policies) {
      try {
        const extraction = await extractPolicyStructure(policy, async (input) => {
          const result = await chatJson({
            model,
            purpose: POLICY_EXTRACTION_PURPOSE,
            subject: input.subject,
            promptVersion: POLICY_EXTRACTION_PROMPT_VERSION,
            system: input.system,
            user: input.user,
            schema: draftSchema,
            temperature: 0.1,
            maxTokens: LLM_MAX_TOKENS,
            timeoutMs: LLM_TIMEOUT_MS,
          });
          return { draft: result.data, model: result.model };
        });
        if (!dryRun) await savePolicyExtraction(sql, extraction);
        extracted += 1;
      } catch (error) {
        failed += 1;
        console.error(`${policy.policy_item_id}: ${describeError(error)}`);
      }
    }

    const summary: Summary = {
      ok: failed === 0,
      dry_run: dryRun,
      model,
      scanned: policies.length,
      extracted,
      failed,
      skipped_empty_body: skippedEmptyBody,
    };
    emit(summary, jsonMode);
    if (failed > 0) process.exitCode = 1;
  } finally {
    await closeDb();
  }
}

run().catch((error) => {
  console.error(describeError(error));
  process.exitCode = 1;
});
