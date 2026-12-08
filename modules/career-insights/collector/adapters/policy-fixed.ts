// 固定全文页政策适配器：没有列表页的权威文件（如国家五年规划纲要）按登记 URL 直接抓正文。
// 与列表型适配器同样只读公开静态 HTML；单篇失败即整源失败，不静默漏掉纲要这类核心文件。
import type { PolicyEvidenceRefV1 } from "../../contracts/index.ts";
import type { CareerSourceDefinition } from "../index.ts";
import { CAREER_SOURCE_DEFINITIONS } from "../sources.ts";
import { ConfigError, ParseFailedError } from "../fetch/errors.ts";
import type { FetchTransport, PageRequest } from "../fetch/transport.ts";
import { detectPolicyThemes } from "../../data/policy-themes.ts";
import { GENERIC_POLICY_USER_AGENT, parseGenericPolicyDetail } from "./policy-generic.ts";
import { policyItemIdFromUrl } from "./policy-id.ts";
import type { PolicySourceAdapter } from "./policy-sources.ts";
import type { FixedPolicyDocument, FixedPolicySourceSpec } from "./policy-fixed-specs.ts";

const PAGE_TIMEOUT_MS = 25_000;
const MIN_INTERVAL_MS = 1_000;
const EXCERPT_LENGTH = 200;
const MAX_THEMES = 3;

export interface FixedPolicyAdapterOptions {
  readonly sleep?: (ms: number) => Promise<void>;
}

function resolveDefinition(sourceKey: string): CareerSourceDefinition {
  const definition = CAREER_SOURCE_DEFINITIONS.find((item) => item.source_key === sourceKey);
  if (definition === undefined) {
    throw new ConfigError(`来源 ${sourceKey} 未在 CAREER_SOURCE_DEFINITIONS 中登记`);
  }
  return definition;
}

function buildRequest(
  spec: FixedPolicySourceSpec,
  url: string,
  signal: AbortSignal | undefined,
): PageRequest {
  return {
    url,
    method: "GET",
    headers: { accept: "text/html", "user-agent": GENERIC_POLICY_USER_AGENT },
    pageTimeoutMs: PAGE_TIMEOUT_MS,
    sourceKey: spec.sourceKey,
    ...(signal === undefined ? {} : { signal }),
  };
}

function toPolicyRef(
  spec: FixedPolicySourceSpec,
  document: FixedPolicyDocument,
  bodyRaw: string,
  publishedAt: string | null,
): PolicyEvidenceRefV1 {
  if (publishedAt === null) {
    throw new ParseFailedError(`政策 ${document.url} 缺少可解析的发布时间`, spec.sourceKey);
  }
  const body = bodyRaw.replace(/\s+/g, " ").trim();
  return {
    policy_item_id: policyItemIdFromUrl(document.url),
    title: document.title,
    issuer: document.issuer,
    published_at: publishedAt,
    official_url: document.url,
    source_tier: "government_official",
    theme_ids: detectPolicyThemes(document.title, bodyRaw, MAX_THEMES),
    evidence_excerpt: body.slice(0, EXCERPT_LENGTH).trim(),
    body_text: bodyRaw.trim(),
  };
}

export function createFixedPolicyAdapter(
  transport: FetchTransport,
  spec: FixedPolicySourceSpec,
  options: FixedPolicyAdapterOptions = {},
): PolicySourceAdapter {
  const definition = resolveDefinition(spec.sourceKey);
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  return {
    definition,
    async collect(signal?: AbortSignal): Promise<PolicyEvidenceRefV1[]> {
      const out: PolicyEvidenceRefV1[] = [];
      const failures: string[] = [];
      for (const [index, document] of spec.documents.entries()) {
        if (signal?.aborted === true) {
          throw new DOMException("采集被取消", "AbortError");
        }
        if (index > 0) await sleep(MIN_INTERVAL_MS);
        try {
          const response = await transport.fetchPage(buildRequest(spec, document.url, signal));
          const detail = parseGenericPolicyDetail(
            response.body.toString("utf8"),
            document.url,
            { bodySelector: document.bodySelector, sourceKey: spec.sourceKey },
            document.publishedAt,
          );
          out.push(toPolicyRef(spec, document, detail.bodyRaw, detail.publishedAt));
        } catch (error) {
          failures.push(
            `${document.url} ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      if (failures.length > 0) {
        throw new ParseFailedError(
          `固定政策全文解析失败 ${failures.length}/${spec.documents.length} 条：${failures.join("; ")}`,
          spec.sourceKey,
        );
      }
      return out;
    },
  };
}
