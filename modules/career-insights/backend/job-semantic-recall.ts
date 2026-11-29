import type { RoleFamily } from "../contracts/job.ts";
import type { PolicyMatchInputV1 } from "../data/policy-job-match.ts";
import { inferCompanyChains } from "../data/company-industry.ts";
import { matchJobChainNodes, type IndustryChainV1 } from "../data/industry-chains.ts";
import { adjacentEdgesFor } from "../data/industry-adjacency.ts";

export const SEMANTIC_RECALL_TOP_PER_POLICY = 50;
export const SEMANTIC_RECALL_MIN_SCORE = 0.1;
export const SEMANTIC_RECALL_MIN_COSINE = 0.45;

export type RecallMethodV1 = "embedding" | "lexical";

export interface SemanticRecallCandidateV1 {
  policy_item_id: string;
  job_id: string;
  company_name: string;
  job_title: string;
  published_at: string | null;
  official_url: string;
  score: number;
  method: RecallMethodV1;
  in_inferred_layer: boolean;
  confirmed: null;
}

function textParts(parts: readonly (string | null | undefined)[]): string {
  return [...new Set(parts.map((part) => part?.trim() ?? "").filter((part) => part.length > 0))].join("\n");
}

export function buildPolicyRecallText(policy: PolicyMatchInputV1): string {
  return textParts([
    policy.title,
    ...policy.industries.flatMap((industry) => [
      industry.industry_name,
      industry.chain_node,
      industry.evidence_quote,
    ]),
    ...policy.occupations.flatMap((occupation) => [
      occupation.occupation_name,
      occupation.role_family,
      occupation.evidence_quote,
    ]),
    ...policy.instruments.flatMap((instrument) => [
      instrument.description,
      instrument.strength,
      instrument.evidence_quote,
    ]),
  ]);
}

export function buildJobRecallText(job: {
  title: string;
  company_name: string;
  raw_text: string;
}): string {
  return textParts([job.title, job.company_name, job.raw_text]);
}

/**
 * 中文按字符 bigram、英文/数字按词提取；分数是政策词项被岗位覆盖的比例。
 * 使用集合去重，避免长正文中的重复词放大重叠率。
 */
function lexicalTerms(text: string): Set<string> {
  const terms = new Set<string>();
  const tokens = text.normalize("NFKC").toLowerCase().match(/[\p{Script=Han}]+|[a-z0-9]+/gu) ?? [];
  for (const token of tokens) {
    if (/^[\p{Script=Han}]+$/u.test(token)) {
      if (token.length === 1) terms.add(token);
      for (let index = 0; index < token.length - 1; index += 1) {
        terms.add(token.slice(index, index + 2));
      }
    } else {
      terms.add(token);
    }
  }
  return terms;
}

export function lexicalOverlapScore(policyText: string, jobText: string): number {
  if (policyText.trim().length === 0 || jobText.trim().length === 0) return 0;
  const policyTerms = lexicalTerms(policyText);
  if (policyTerms.size === 0) return 0;
  const jobTerms = lexicalTerms(jobText);
  let overlap = 0;
  for (const term of policyTerms) {
    if (jobTerms.has(term)) overlap += 1;
  }
  return overlap / policyTerms.size;
}

const GENERIC_OCCUPATION_SUFFIX = /(工程技术人员|工程师|技术人员|技术员|管理师|设计师|分析师|操作员|运维员|训练师|程序员|专员|经理|人员|岗位|方向|师)$/;

/**
 * 政策关键短语：只取主行业/主职业与链节点，不取整段证据句。
 * 用途是「无向量时的关键词兜底」——短语必须能在岗位标题或 JD 原文里被找到，
 * 因此比全文 bigram 重叠更有区分度，也不会把泛化政策召回到无关岗位。
 */
export function policyKeyPhrases(policy: PolicyMatchInputV1, max = 20): string[] {
  const industries = policy.industries.filter(
    (industry) => industry.is_primary !== false && industry.confidence >= 0.5,
  );
  const occupations = policy.occupations.filter(
    (occupation) => occupation.is_primary !== false && occupation.confidence >= 0.5,
  );
  const phrases = new Set<string>();
  for (const industry of industries) {
    for (const raw of [industry.industry_name, industry.chain_node]) {
      const phrase = raw?.trim().toLowerCase() ?? "";
      if (phrase.length >= 2) phrases.add(phrase);
    }
  }
  for (const occupation of occupations) {
    for (const token of occupation.occupation_name.trim().toLowerCase().split(/[\s、，,；;：:（）()《》\/\\\-—·]+/)) {
      const phrase = token.replace(GENERIC_OCCUPATION_SUFFIX, "");
      if (phrase.length >= 2) phrases.add(phrase);
    }
  }
  return [...phrases].slice(0, max);
}

/** 命中政策关键短语的比例；短语为空时返回 0（调用方回退到 bigram 重叠）。 */
export function phraseHitScore(phrases: readonly string[], jobText: string): number {
  if (phrases.length === 0 || jobText.trim().length === 0) return 0;
  const haystack = jobText.toLowerCase();
  let hits = 0;
  for (const phrase of phrases) {
    if (haystack.includes(phrase)) hits += 1;
  }
  return hits / phrases.length;
}

export interface ChainScopeJobV1 {
  id: string;
  title: string;
  company_name: string;
  role_family: RoleFamily;
  skills: readonly string[];
}

/**
 * 召回范围过滤：只在政策目标链及其相邻链内找候选。
 * 相似度只负责排序，这一层负责「不许跨产业链召回」，避免节约战略召回到金融岗。
 * includeAdjacent 默认 true（邻接链算同一产业上下文）；目标链为空时返回空集合。
 */
export function chainScopedJobIds(
  input: {
    targetChainIds: readonly string[];
    jobs: readonly ChainScopeJobV1[];
    companyTags?: ReadonlyMap<string, readonly string[]> | null;
    includeAdjacent?: boolean;
  },
  chains?: readonly IndustryChainV1[],
): Set<string> {
  const targets = [...new Set(input.targetChainIds)];
  if (targets.length === 0) return new Set();
  const scope = new Set<string>(targets);
  if (input.includeAdjacent !== false) {
    for (const edge of adjacentEdgesFor(targets)) scope.add(edge.neighbor_chain);
  }

  const result = new Set<string>();
  for (const job of input.jobs) {
    const jobChains = matchJobChainNodes(
      { title: job.title, role_family: job.role_family, skills: job.skills },
      chains,
    ).map((match) => match.chain_id);
    const override = input.companyTags?.get(job.company_name.trim());
    const companyChains = override === undefined ? inferCompanyChains(job.company_name) : [...override];
    if ([...jobChains, ...companyChains].some((chainId) => scope.has(chainId))) {
      result.add(job.id);
    }
  }
  return result;
}

export function selectSemanticCandidates(input: {
  policy_item_id: string;
  scores: ReadonlyMap<string, number>;
  directJobIds: ReadonlySet<string>;
  inferredJobIds: ReadonlySet<string>;
  method: RecallMethodV1;
  top?: number;
  minScore?: number;
}): Array<{ job_id: string; score: number; in_inferred_layer: boolean }> {
  const minScore = input.minScore ??
    (input.method === "embedding" ? SEMANTIC_RECALL_MIN_COSINE : SEMANTIC_RECALL_MIN_SCORE);
  const top = Math.max(0, Math.floor(input.top ?? SEMANTIC_RECALL_TOP_PER_POLICY));
  if (top === 0 || Number.isNaN(top)) return [];

  const candidates: Array<{ job_id: string; score: number; in_inferred_layer: boolean }> = [];
  for (const [jobId, score] of input.scores) {
    if (input.directJobIds.has(jobId) || !Number.isFinite(score) || score < minScore) continue;
    candidates.push({
      job_id: jobId,
      score,
      in_inferred_layer: input.inferredJobIds.has(jobId),
    });
  }

  return candidates
    .sort((left, right) => right.score - left.score || left.job_id.localeCompare(right.job_id))
    .slice(0, top);
}