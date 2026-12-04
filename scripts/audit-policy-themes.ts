// 政策主题标注审计：用当前 detectPolicyThemes 重新检测已有政策，
// 找出与库内 theme_ids 漂移的记录。
// node scripts/audit-policy-themes.ts               只读审计，打印差异（默认不写库）
// node scripts/audit-policy-themes.ts --write       把检测结果写回 theme_ids（修正历史漂移）
// node scripts/audit-policy-themes.ts --json        输出单行 JSON 汇总，便于脚本/报告引用
// 只修主题标注，不改正文；不新增关键词，也不为无主题政策强行补标签。
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { fileURLToPath } from "node:url";

import type { JSONValue } from "postgres";
import { detectPolicyThemes } from "../modules/career-insights/data/policy-themes.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const MAX_THEMES = 3;

function loadDotEnvIfPresent(): void {
  const file = path.join(REPO_ROOT, ".env");
  if (!existsSync(file)) return;
  for (const [key, value] of Object.entries(parseEnv(readFileSync(file, "utf8")))) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

interface PolicyRow {
  policy_item_id: string;
  source_key: string;
  title: string;
  published_at: string | null;
  body_text: string;
  theme_ids: string[];
}

interface PolicyThemeDiff {
  policy_item_id: string;
  source_key: string;
  title: string;
  published_at: string | null;
  current: string[];
  detected: string[];
  added: string[];
  removed: string[];
}

interface Summary {
  ok: boolean;
  write: boolean;
  scanned: number;
  diff: number;
  updated: number;
  added_themes: number;
  removed_themes: number;
  diffs: PolicyThemeDiff[];
  errors: string[];
}

function sameThemes(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const leftSorted = [...left].sort();
  const rightSorted = [...right].sort();
  return leftSorted.every((theme, index) => theme === rightSorted[index]);
}

async function run(): Promise<void> {
  const jsonMode = process.argv.includes("--json");
  const write = process.argv.includes("--write");
  loadDotEnvIfPresent();
  const { sql, closeDb } = await import("../packages/backend/src/db.ts");
  const summary: Summary = {
    ok: true,
    write,
    scanned: 0,
    diff: 0,
    updated: 0,
    added_themes: 0,
    removed_themes: 0,
    diffs: [],
    errors: [],
  };
  try {
    const rows = await sql<PolicyRow[]>`
      SELECT policy_item_id, source_key, title, published_at::text AS published_at, body_text, theme_ids
      FROM career_policies
      ORDER BY published_at DESC NULLS LAST, policy_item_id ASC`;
    summary.scanned = rows.length;

    for (const policy of rows) {
      const detected = detectPolicyThemes(policy.title, policy.body_text, MAX_THEMES);
      if (sameThemes(policy.theme_ids, detected)) continue;
      const currentSet = new Set(policy.theme_ids);
      const detectedSet = new Set(detected);
      const diff: PolicyThemeDiff = {
        policy_item_id: policy.policy_item_id,
        source_key: policy.source_key,
        title: policy.title,
        published_at: policy.published_at,
        current: policy.theme_ids,
        detected,
        added: detected.filter((theme) => !currentSet.has(theme)),
        removed: policy.theme_ids.filter((theme) => !detectedSet.has(theme)),
      };
      summary.diffs.push(diff);
      summary.diff += 1;
      summary.added_themes += diff.added.length;
      summary.removed_themes += diff.removed.length;
      if (!write) continue;
      try {
        await sql`
          UPDATE career_policies
          SET theme_ids = ${sql.json(detected as unknown as JSONValue)}::jsonb,
              updated_at = now()
          WHERE policy_item_id = ${policy.policy_item_id}`;
        summary.updated += 1;
      } catch (error) {
        summary.errors.push(`${policy.policy_item_id}: ${describeError(error)}`);
      }
    }

    summary.ok = summary.errors.length === 0;
    if (jsonMode) {
      process.stdout.write(JSON.stringify(summary) + "\n");
    } else {
      for (const diff of summary.diffs) {
        console.log(
          `${diff.policy_item_id} | ${diff.title.slice(0, 50)} | ` +
            `current=${JSON.stringify(diff.current)} -> detected=${JSON.stringify(diff.detected)}`,
        );
      }
      console.log(
        `scanned=${summary.scanned} diff=${summary.diff} updated=${summary.updated} ` +
          `added=${summary.added_themes} removed=${summary.removed_themes} write=${summary.write}`,
      );
      for (const error of summary.errors) console.error(error);
    }
    if (!summary.ok) process.exitCode = 1;
  } finally {
    await closeDb();
  }
}

run().catch((error) => {
  console.error(describeError(error));
  process.exitCode = 1;
});