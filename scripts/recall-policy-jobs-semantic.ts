import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { closeDb, sql } from "@aihot/backend/db";
import { cosine32, vectorsFor } from "@aihot/backend/events/recall";
import { embeddingsAvailable } from "@aihot/backend/providers/embeddings";
import type { RoleFamily } from "../modules/career-insights/contracts/job.ts";
import type { PolicyExtractionV1 } from "../modules/career-insights/contracts/policy-extraction.ts";
import { matchInferredJobs, type InferredLinkJobInputV1 } from "../modules/career-insights/data/adjacent-job-match.ts";
import { matchIndustryChain, type IndustryChainId } from "../modules/career-insights/data/industry-chains.ts";
import type { PolicyMatchInputV1 } from "../modules/career-insights/data/policy-job-match.ts";
import { isPolicyEligibleForLinking } from "../modules/career-insights/data/policy-job-match.ts";
import { loadCompanyIndustryOverrides } from "../modules/career-insights/backend/company-industries.ts";
import {
  buildJobRecallText,
  buildPolicyRecallText,
  chainScopedJobIds,
  lexicalOverlapScore,
  phraseHitScore,
  policyKeyPhrases,
  selectSemanticCandidates,
  SEMANTIC_RECALL_MIN_COSINE,
  SEMANTIC_RECALL_MIN_SCORE,
  SEMANTIC_RECALL_TOP_PER_POLICY,
  type RecallMethodV1,
  type SemanticRecallCandidateV1,
} from "../modules/career-insights/backend/job-semantic-recall.ts";

const JOB_LIMIT = 5_000;

type RequestedMethod = RecallMethodV1 | "auto";

interface CliOptions {
  limit: number | null;
  top: number;
  method: RequestedMethod;
  minScore: number | null;
}

interface PolicyRow {
  policy_item_id: string;
  policy_title: string;
  published_at: Date | string | null;
  extraction: PolicyExtractionV1 | string;
}

interface JobRow {
  id: string;
  title: string;
  company_name: string;
  role_family: string;
  skills: unknown;
  published_at: string | null;
  official_url: string;
  raw_text: string;
}

interface RecallJob extends InferredLinkJobInputV1 {
  raw_text: string;
}

function positiveInteger(value: string | undefined, flag: string): number {
  if (value === undefined || !/^[1-9]\d*$/.test(value)) {
    throw new Error(`${flag} 需要正整数`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw new Error(`${flag} 超出安全整数范围`);
  return parsed;
}

function parseCliArgs(args: readonly string[]): CliOptions {
  const options: CliOptions = { limit: null, top: SEMANTIC_RECALL_TOP_PER_POLICY, method: "auto", minScore: null };
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index];
    if (flag === "--limit") {
      options.limit = positiveInteger(args[index + 1], flag);
      index += 1;
    } else if (flag === "--top") {
      options.top = positiveInteger(args[index + 1], flag);
      index += 1;
    } else if (flag === "--method") {
      const method = args[index + 1];
      if (method !== "auto" && method !== "embedding" && method !== "lexical") {
        throw new Error("--method 仅支持 auto、embedding、lexical");
      }
      options.method = method;
      index += 1;
    } else if (flag === "--min-score") {
      const value = Number(args[index + 1] ?? "");
      if (!Number.isFinite(value) || value <= 0 || value >= 1) {
        throw new Error("--min-score 需要 0 到 1 之间的小数");
      }
      options.minScore = value;
      index += 1;
    } else {
      throw new Error(`未知参数：${String(flag)}`);
    }
  }
  return options;
}

function parseExtraction(value: PolicyExtractionV1 | string): PolicyExtractionV1 {
  return typeof value === "string" ? JSON.parse(value) as PolicyExtractionV1 : value;
}

function dateOnly(value: Date | string | null): string | null {
  if (value === null) return null;
  return typeof value === "string" ? value.slice(0, 10) : value.toISOString().slice(0, 10);
}

function toPolicyInput(row: PolicyRow): PolicyMatchInputV1 {
  const extraction = parseExtraction(row.extraction);
  return {
    policy_item_id: row.policy_item_id,
    title: row.policy_title,
    published_at: dateOnly(row.published_at),
    industries: extraction.industries ?? [],
    occupations: extraction.occupations ?? [],
    instruments: extraction.instruments ?? [],
  };
}

function toRecallJob(row: JobRow): RecallJob {
  return {
    id: row.id,
    title: row.title,
    company_name: row.company_name,
    role_family: row.role_family as RoleFamily,
    skills: Array.isArray(row.skills)
      ? row.skills.filter((skill): skill is string => typeof skill === "string")
      : [],
    published_at: row.published_at,
    official_url: row.official_url,
    raw_text: row.raw_text,
  };
}

function inferredJobIdsFor(
  policy: PolicyMatchInputV1,
  jobs: readonly RecallJob[],
  directJobIds: ReadonlySet<string>,
  companyTags: ReadonlyMap<string, readonly IndustryChainId[]> | null,
): Set<string> {
  const targetChains = targetChainsFor(policy);
  if (targetChains.length === 0) return new Set();

  const matches = matchInferredJobs(
    { policy_item_id: policy.policy_item_id, target_chains: targetChains },
    jobs,
    directJobIds,
    { companyTags: companyTags ?? undefined },
  );
  return new Set(matches.map((match) => match.job.id));
}

function targetChainsFor(policy: PolicyMatchInputV1): IndustryChainId[] {
  const targetChains = new Set<IndustryChainId>();
  for (const industry of policy.industries) {
    if (industry.is_primary === false) continue;
    for (const text of [industry.industry_name, industry.chain_node ?? ""]) {
      if (text.trim().length === 0) continue;
      for (const match of matchIndustryChain(text)) {
        // 只取节点级命中：链级泛化（如“人工智能”）会把整条链的岗位都当成召回范围，
        // 漏链发现需要政策明确支持的具体环节，链级政策留给推断层与人工判断。
        if (match.node_id === null) continue;
        targetChains.add(match.chain_id);
      }
    }
  }
  return [...targetChains];
}

function markdownCell(value: string): string {
  return value.replaceAll("|", "\\|").replace(/\r?\n/g, " ");
}

function renderMarkdown(
  candidates: readonly SemanticRecallCandidateV1[],
  policies: readonly PolicyMatchInputV1[],
  jobCount: number,
  method: RecallMethodV1,
  top: number,
  minScore: number,
): string {
  const policyTitles = new Map(policies.map((policy) => [policy.policy_item_id, policy.title]));
  const lines = [
    method === "lexical"
      ? "> 词法重叠召回，非向量语义。结果仅供人工标注，不进入任何线上分数。"
      : "> 向量语义召回。结果仅供人工标注，不进入任何线上分数。",
    "",
    "# 政策×岗位召回候选池",
    "",
    `- 召回方式：${method}`,
    `- 政策数：${policies.length}；岗位池：${jobCount}；每政策最多：${top}；最低相似度：${minScore}`,
    `- 候选数：${candidates.length}；已排除证据链已有岗位；confirmed 一律为 null，等待人工标注。`,
    "",
    "| 政策 | 公司 | 岗位 | 相似度 | 是否在推断层 | confirmed |",
    "| --- | --- | --- | ---: | --- | --- |",
  ];
  for (const candidate of candidates) {
    const policyTitle = policyTitles.get(candidate.policy_item_id) ?? candidate.policy_item_id;
    lines.push(
      `| ${markdownCell(policyTitle)} (${markdownCell(candidate.policy_item_id)}) ` +
      `| ${markdownCell(candidate.company_name)} | ${markdownCell(candidate.job_title)} ` +
      `| ${candidate.score.toFixed(6)} | ${candidate.in_inferred_layer ? "是" : "否"} | null |`,
    );
  }
  return `${lines.join("\n")}\n`;
}

async function run(options: CliOptions): Promise<void> {
  if (options.method === "embedding" && !embeddingsAvailable()) {
    throw new Error("embedding 模式不可用：请配置模型开关及 EMBEDDING_API_KEY 或 DASHSCOPE_API_KEY；未写出候选文件");
  }
  const method: RecallMethodV1 = options.method === "auto"
    ? embeddingsAvailable() ? "embedding" : "lexical"
    : options.method;

  const policyLimit = options.limit === null ? sql`` : sql`LIMIT ${options.limit}`;
  const [policyRows, jobRows, directRows, companyTags] = await Promise.all([
    sql<PolicyRow[]>`
      SELECT e.policy_item_id, e.policy_title, e.extraction,
             (SELECT p.published_at FROM career_policies p
              WHERE p.policy_item_id = e.policy_item_id
              ORDER BY p.published_at DESC NULLS LAST, p.fetched_at DESC LIMIT 1) AS published_at
      FROM career_policy_extractions e
      ORDER BY e.extracted_at DESC, e.policy_item_id ASC
      ${policyLimit}`,
    sql<JobRow[]>`
      SELECT id::text AS id, title, company_name, role_family, skills,
             published_at, official_url, raw_text
      FROM career_jobs
      ORDER BY published_at DESC NULLS LAST, id ASC
      LIMIT ${JOB_LIMIT}`,
    sql<{ policy_item_id: string; job_id: string }[]>`
      SELECT policy_item_id, job_id::text AS job_id FROM career_policy_job_links`,
    loadCompanyIndustryOverrides(sql).catch(() => null),
  ]);

  const policies = policyRows.map(toPolicyInput).filter((policy) => isPolicyEligibleForLinking(policy.title));
  const jobs = jobRows.map(toRecallJob);
  const jobsById = new Map(jobs.map((job) => [job.id, job]));
  const jobTexts = new Map(jobs.map((job) => [job.id, buildJobRecallText(job)]));
  const directByPolicy = new Map<string, Set<string>>();
  for (const row of directRows) {
    const existing = directByPolicy.get(row.policy_item_id);
    if (existing === undefined) directByPolicy.set(row.policy_item_id, new Set([row.job_id]));
    else existing.add(row.job_id);
  }

  const vectors = method === "embedding"
    ? await vectorsFor([
        ...policies.map((policy) => ({
          id: `policy:${policy.policy_item_id}`,
          text: buildPolicyRecallText(policy),
        })),
        ...jobs.map((job) => ({ id: `job:${job.id}`, text: jobTexts.get(job.id) ?? "" })),
      ])
    : null;

  const candidates: SemanticRecallCandidateV1[] = [];
  for (const policy of policies) {
    const policyText = buildPolicyRecallText(policy);
    const directJobIds = directByPolicy.get(policy.policy_item_id) ?? new Set<string>();
    const inferredJobIds = inferredJobIdsFor(policy, jobs, directJobIds, companyTags);
    const scopedJobIds = chainScopedJobIds({
      targetChainIds: targetChainsFor(policy),
      jobs,
      companyTags,
    });
    const scores = new Map<string, number>();

    if (method === "lexical") {
      const phrases = policyKeyPhrases(policy);
      for (const job of jobs) {
        if (!scopedJobIds.has(job.id)) continue;
        const jobText = jobTexts.get(job.id) ?? "";
        scores.set(
          job.id,
          phrases.length > 0
            ? phraseHitScore(phrases, jobText)
            : lexicalOverlapScore(policyText, jobText),
        );
      }
    } else {
      const policyVector = vectors?.get(`policy:${policy.policy_item_id}`);
      if (policyVector !== undefined) {
        for (const job of jobs) {
          if (!scopedJobIds.has(job.id)) continue;
          const jobVector = vectors?.get(`job:${job.id}`);
          if (jobVector !== undefined) scores.set(job.id, cosine32(policyVector, jobVector));
        }
      }
    }

    const selected = selectSemanticCandidates({
      policy_item_id: policy.policy_item_id,
      scores,
      directJobIds,
      inferredJobIds,
      method,
      top: options.top,
      ...(options.minScore === null ? {} : { minScore: options.minScore }),
    });
    for (const item of selected) {
      const job = jobsById.get(item.job_id);
      if (job === undefined) continue;
      candidates.push({
        policy_item_id: policy.policy_item_id,
        job_id: job.id,
        company_name: job.company_name,
        job_title: job.title,
        published_at: job.published_at,
        official_url: job.official_url,
        score: item.score,
        method,
        in_inferred_layer: item.in_inferred_layer,
        confirmed: null,
      });
    }
  }

  const jsonl = candidates.length === 0
    ? ""
    : `${candidates.map((candidate) => JSON.stringify(candidate)).join("\n")}\n`;
  const minScore = options.minScore ??
    (method === "embedding" ? SEMANTIC_RECALL_MIN_COSINE : SEMANTIC_RECALL_MIN_SCORE);
  const markdown = renderMarkdown(candidates, policies, jobs.length, method, options.top, minScore);
  const outputDir = path.resolve(import.meta.dirname, "../.data");
  await mkdir(outputDir, { recursive: true });
  await Promise.all([
    writeFile(path.join(outputDir, "policy-semantic-recall.jsonl"), jsonl, "utf8"),
    writeFile(path.join(outputDir, "policy-semantic-recall.md"), markdown, "utf8"),
  ]);
  console.log(`政策×岗位召回完成：method=${method}，policies=${policies.length}，jobs=${jobs.length}，candidates=${candidates.length}`);
}

if (import.meta.main) {
  try {
    await run(parseCliArgs(process.argv.slice(2)));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  } finally {
    await closeDb();
  }
}