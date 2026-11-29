import type { PolicyMatchInputV1 } from "../data/policy-job-match.ts";

export const SEMANTIC_RECALL_TOP_PER_POLICY = 50;
export const SEMANTIC_RECALL_MIN_SCORE = 0.05;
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