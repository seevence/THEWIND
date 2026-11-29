import type { RoleFamily } from "../contracts/job.ts";
import {
  JOB_PROFILE_SCHEMA_VERSION,
  type JobProfileChainNodeV1,
  type JobProfileV1,
} from "../contracts/job-profile.ts";
import { INDUSTRY_CHAINS, type IndustryChainV1 } from "./industry-chains.ts";

export const JOB_PROFILE_PROMPT_VERSION = "job-profile/1";
export const JOB_PROFILE_MIN_NODE_CONFIDENCE = 0.5;
export const JOB_PROFILE_MAX_BODY_CHARS = 12_000;

const MAX_CHAIN_NODES = 6;
const MAX_SKILLS = 20;
const MAX_LIMITATIONS = 5;

export class JobProfileValidationError extends Error {
  override name = "JobProfileValidationError" as const;
}

export interface JobProfileInputV1 {
  job_id: string;
  title: string;
  company_name: string;
  role_family: RoleFamily;
  raw_text: string;
}

interface JobProfileParseOptionsV1 {
  model_version?: string;
  now?: () => Date;
  chains?: readonly IndustryChainV1[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJsonObject(raw: string): Record<string, unknown> {
  let text = raw.trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text);
  if (fence) text = fence[1]!.trim();
  try {
    const value: unknown = JSON.parse(text);
    if (!isRecord(value)) throw new JobProfileValidationError("raw must be a JSON object");
    return value;
  } catch (error) {
    if (error instanceof JobProfileValidationError) throw error;
    throw new JobProfileValidationError("raw must be a valid JSON object");
  }
}

function withoutWhitespace(value: string): string {
  return value.replace(/\s+/g, "");
}

function stringArray(value: unknown, field: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new JobProfileValidationError(`${field} must be an array`);
  return [...new Set(value.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean))];
}

export function buildJobProfilePrompt(
  input: JobProfileInputV1,
  chains: readonly IndustryChainV1[] = INDUSTRY_CHAINS,
): { system: string; user: string } {
  const catalog = chains.map((chain) => {
    const nodes = chain.nodes.map((node) =>
      `  - node_id=${node.node_id}；节点=${node.name}；职族=${node.role_families.join(",")}`,
    ).join("\n");
    return `- chain_id=${chain.chain_id}；产业链=${chain.name}\n${nodes}`;
  }).join("\n");

  const system = `你是岗位画像抽取器。根据岗位 JD 正文，把岗位对齐到给定的产业链受控节点。
只输出一个 JSON 对象，不要输出 Markdown、解释或任何额外文本。
JSON 字段必须为 chain_nodes、skills、overall_confidence、limitations：
- chain_nodes 是数组，每项只含 chain_id、node_id、confidence、evidence_quote，最多 6 项，同一 chain_id/node_id 不重复。
- chain_id 和 node_id 只能逐字使用下方受控清单，不得创造或推测清单外节点；没有可靠节点时返回空数组。
- confidence 与 overall_confidence 均为 0 到 1 的数字；不确定时降低置信度，不猜测。
- evidence_quote 必须是从 JD 正文连续复制的原句，能够直接支持该节点；校验时忽略空白字符，不得改写、拼接或编造。
- skills 是从 JD 明确提到的技能，字符串数组，最多 20 项。
- limitations 是抽取限制，字符串数组，最多 5 项。

受控产业链/节点清单：
${catalog}`;

  const user = JSON.stringify({
    job_id: input.job_id,
    title: input.title,
    company_name: input.company_name,
    role_family: input.role_family,
    raw_text: input.raw_text.slice(0, JOB_PROFILE_MAX_BODY_CHARS),
    raw_text_truncated: input.raw_text.length > JOB_PROFILE_MAX_BODY_CHARS,
  }, null, 2);
  return { system, user };
}

export function parseJobProfile(
  raw: string,
  input: JobProfileInputV1,
  options: JobProfileParseOptionsV1 = {},
): JobProfileV1 {
  const value = parseJsonObject(raw);
  const overallConfidence = value.overall_confidence;
  if (
    typeof overallConfidence !== "number" ||
    !Number.isFinite(overallConfidence) ||
    overallConfidence < 0 ||
    overallConfidence > 1
  ) {
    throw new JobProfileValidationError("overall_confidence must be a finite number between 0 and 1");
  }

  const rawNodes = value.chain_nodes === undefined ? [] : value.chain_nodes;
  if (!Array.isArray(rawNodes)) throw new JobProfileValidationError("chain_nodes must be an array");

  const chains = options.chains ?? INDUSTRY_CHAINS;
  const allowedNodes = new Map<string, Set<string>>();
  for (const chain of chains) {
    allowedNodes.set(chain.chain_id, new Set(chain.nodes.map((node) => node.node_id)));
  }

  const normalizedBody = withoutWhitespace(input.raw_text);
  const chainNodes: JobProfileChainNodeV1[] = [];
  const seen = new Set<string>();
  const generatedLimitations: string[] = [];

  for (const [index, candidate] of rawNodes.entries()) {
    if (!isRecord(candidate)) {
      generatedLimitations.push(`已丢弃第 ${index + 1} 个格式错误的链节点`);
      continue;
    }
    const chainId = typeof candidate.chain_id === "string" ? candidate.chain_id.trim() : "";
    const nodeId = typeof candidate.node_id === "string" ? candidate.node_id.trim() : "";
    if (!chainId || !nodeId) {
      generatedLimitations.push(`已丢弃第 ${index + 1} 个缺少 chain_id/node_id 的链节点`);
      continue;
    }

    const confidence = candidate.confidence;
    if (typeof confidence !== "number" || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
      generatedLimitations.push(`已丢弃 confidence 越界的链节点：${chainId}/${nodeId}`);
      continue;
    }
    if (!allowedNodes.get(chainId)?.has(nodeId)) {
      generatedLimitations.push(`已丢弃受控词典外链节点：${chainId}/${nodeId}`);
      continue;
    }

    if (typeof candidate.evidence_quote !== "string") {
      throw new JobProfileValidationError(`evidence_quote is required for ${chainId}/${nodeId}`);
    }
    const evidenceQuote = candidate.evidence_quote.trim();
    const normalizedQuote = withoutWhitespace(evidenceQuote);
    if (!normalizedQuote || !normalizedBody.includes(normalizedQuote)) {
      throw new JobProfileValidationError(
        `evidence_quote is not present in job raw_text after whitespace removal: ${chainId}/${nodeId}`,
      );
    }

    const key = `${chainId}\n${nodeId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (chainNodes.length >= MAX_CHAIN_NODES) continue;
    chainNodes.push({
      chain_id: chainId,
      node_id: nodeId,
      confidence,
      evidence_quote: evidenceQuote,
    });
  }

  if (seen.size > MAX_CHAIN_NODES) {
    generatedLimitations.push("链节点超过 6 个，已按模型输出顺序截断");
  }
  const skills = stringArray(value.skills, "skills").slice(0, MAX_SKILLS);
  const modelLimitations = stringArray(value.limitations, "limitations");
  const limitations = [...new Set([...generatedLimitations, ...modelLimitations])].slice(0, MAX_LIMITATIONS);

  return {
    schema_version: JOB_PROFILE_SCHEMA_VERSION,
    job_id: input.job_id,
    job_title: input.title,
    model_version: options.model_version ?? "unknown",
    prompt_version: JOB_PROFILE_PROMPT_VERSION,
    extracted_at: (options.now?.() ?? new Date()).toISOString(),
    chain_nodes: chainNodes,
    skills,
    overall_confidence: overallConfidence,
    limitations,
  };
}

export function selectProfileChainNodes(
  profile: JobProfileV1,
  minConfidence = JOB_PROFILE_MIN_NODE_CONFIDENCE,
): JobProfileChainNodeV1[] {
  return profile.chain_nodes.filter((node) => node.confidence >= minConfidence);
}