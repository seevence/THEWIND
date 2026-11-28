// 政策附件正文回填：通知类政策正文只有几百字，实质内容在 PDF 附件里。
// node scripts/backfill-policy-pdf-bodies.ts [--limit N] [--dry-run] [--json]
// 读取 career_policies 的 official_url → 解析详情页 PDF 链接 → 下载并抽取文本 → 并入 body_text。
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { fileURLToPath } from "node:url";

import { extractText } from "unpdf";
import type { JSONValue } from "postgres";
import { HttpTransport } from "../modules/career-insights/collector/fetch/http-transport.ts";
import {
  MAX_ATTACHMENTS_PER_POLICY,
  POLICY_ATTACHMENT_MARKER,
  extractPolicyAttachmentUrls,
  mergePolicyBodyWithAttachments,
  type PolicyAttachmentTextV1,
} from "../modules/career-insights/collector/adapters/policy-attachments.ts";
import { detectPolicyThemes } from "../modules/career-insights/data/policy-themes.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const PAGE_TIMEOUT_MS = 25_000;
const MIN_INTERVAL_MS = 1_000;
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const MAX_THEMES = 3;
const SHORT_BODY_CHARS = 3_000;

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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface PolicyRow {
  policy_item_id: string;
  source_key: string;
  title: string;
  official_url: string;
  body_text: string;
}

interface Summary {
  ok: boolean;
  dry_run: boolean;
  scanned: number;
  updated: number;
  pdfs_fetched: number;
  skipped_no_pdf: number;
  failed: number;
  errors: string[];
}

async function run(): Promise<void> {
  const jsonMode = process.argv.includes("--json");
  const dryRun = process.argv.includes("--dry-run");
  const limit = positiveIntArg("--limit", DEFAULT_LIMIT, MAX_LIMIT);

  loadDotEnvIfPresent();
  const { sql, closeDb } = await import("../packages/backend/src/db.ts");
  const transport = new HttpTransport();
  const summary: Summary = {
    ok: true,
    dry_run: dryRun,
    scanned: 0,
    updated: 0,
    pdfs_fetched: 0,
    skipped_no_pdf: 0,
    failed: 0,
    errors: [],
  };

  try {
    const policies = await sql<PolicyRow[]>`
      SELECT policy_item_id, source_key, title, official_url, body_text
      FROM career_policies
      WHERE official_url <> ''
        AND length(body_text) < ${SHORT_BODY_CHARS}
        AND position(${POLICY_ATTACHMENT_MARKER} in body_text) = 0
      ORDER BY published_at DESC NULLS LAST, policy_item_id ASC
      LIMIT ${limit}`;

    for (const policy of policies) {
      summary.scanned += 1;
      try {
        const page = await transport.fetchPage({
          url: policy.official_url,
          method: "GET",
          headers: { accept: "text/html" },
          pageTimeoutMs: PAGE_TIMEOUT_MS,
          sourceKey: policy.source_key,
        });
        const attachmentUrls = extractPolicyAttachmentUrls(
          page.body.toString("utf8"),
          page.finalUrl,
        ).slice(0, MAX_ATTACHMENTS_PER_POLICY);

        if (attachmentUrls.length === 0) {
          summary.skipped_no_pdf += 1;
          continue;
        }

        const attachments: PolicyAttachmentTextV1[] = [];
        for (const url of attachmentUrls) {
          await sleep(MIN_INTERVAL_MS);
          try {
            const response = await transport.fetchPage({
              url,
              method: "GET",
              headers: { accept: "application/pdf" },
              pageTimeoutMs: PAGE_TIMEOUT_MS,
              sourceKey: policy.source_key,
            });
            if (response.body.length > MAX_ATTACHMENT_BYTES) {
              throw new Error(`附件超过 ${MAX_ATTACHMENT_BYTES} 字节`);
            }
            const extracted = await extractText(new Uint8Array(response.body), { mergePages: true });
            const text = extracted.text.trim();
            if (text.length < 20) continue;
            attachments.push({ url, text });
            summary.pdfs_fetched += 1;
          } catch (error) {
            summary.errors.push(`${policy.policy_item_id} ${url}: ${describeError(error)}`);
          }
        }

        if (attachments.length === 0) {
          summary.skipped_no_pdf += 1;
          continue;
        }

        const merged = mergePolicyBodyWithAttachments(policy.body_text, attachments);
        if (merged.added === 0) continue;

        if (!dryRun) {
          const themes = detectPolicyThemes(policy.title, merged.body, MAX_THEMES);
          await sql`
            UPDATE career_policies
            SET body_text = ${merged.body},
                theme_ids = ${sql.json(themes as unknown as JSONValue)}::jsonb,
                updated_at = now()
            WHERE policy_item_id = ${policy.policy_item_id}`;
        }
        summary.updated += 1;
      } catch (error) {
        summary.failed += 1;
        summary.errors.push(`${policy.policy_item_id}: ${describeError(error)}`);
      }
    }

    summary.ok = summary.failed === 0;
    if (summary.errors.length > 10) summary.errors = summary.errors.slice(0, 10);
    if (jsonMode) process.stdout.write(JSON.stringify(summary) + "\n");
    else {
      console.log(
        `scanned=${summary.scanned} updated=${summary.updated} pdfs=${summary.pdfs_fetched} ` +
          `skipped_no_pdf=${summary.skipped_no_pdf} failed=${summary.failed} dry_run=${summary.dry_run}`,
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
