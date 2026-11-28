import { sql, type Db } from "@aihot/backend/db";
import type {
  PolicyEventStudyItemV1,
  PolicyEventStudyResponseV1,
  PolicyEventStudyTargetChainV1,
} from "../contracts/policy-event-study.ts";
import type { PolicyExtractionV1 } from "../contracts/policy-extraction.ts";
import type { DataOrigin, RoleFamily } from "../contracts/job.ts";
import { matchIndustryChain, matchJobChainNodes } from "../data/industry-chains.ts";
import {
  aggregateWeeklyJobCounts,
  isoWeekStart,
  runPlaceboTest,
  runPolicyEventStudy,
  type JobWeekSourceV1,
  type PolicyEventStudyInputV1,
} from "../data/policy-event-study.ts";
import { resolveDataOrigin, type OriginCounts } from "./provenance.ts";

const EPOCH_ISO = "1970-01-01T00:00:00.000Z";
const POLICY_LIMIT = 20;
const JOB_LIMIT = 5_000;
const PLACEBO_SHIFT_WEEKS = 8;

const LIMITATIONS = [
  "仅为描述性关联，不代表政策导致岗位变化",
  "目标组为政策明确支持行业所在产业链节点上的岗位，对照组为命中其他产业链节点的岗位；未命中任何链节点的岗位不参与比较",
  "周度计数只覆盖已接入信源，不代表全市场招聘需求",
  "政策周按发布日所在周的周一计算，未做生效日校正",
];

interface PolicyEventRow {
  policy_item_id: string;
  title: string;
  published_at: Date | string;
  official_url: string;
  fetched_at: Date | string;
  data_origin: string;
  extraction: PolicyExtractionV1 | string;
}

interface JobEventRow {
  title: string;
  role_family: string;
  skills: unknown;
  published_at: string | null;
  first_seen_at: Date | string;
}

function toDateOnly(value: Date | string): string {
  return typeof value === "string" ? value.slice(0, 10) : new Date(value).toISOString().slice(0, 10);
}

function toIso(value: Date | string): string {
  return typeof value === "string" ? value : new Date(value).toISOString();
}

function parseExtraction(value: PolicyExtractionV1 | string): PolicyExtractionV1 {
  return typeof value === "string" ? (JSON.parse(value) as PolicyExtractionV1) : value;
}

function skillIds(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((skill): skill is string => typeof skill === "string") : [];
}

/** 政策抽取的行业（is_primary 不为 false）→ 产业链集合；同一链只保留一条，优先保留节点级命中。 */
function targetChainsOf(extraction: PolicyExtractionV1): PolicyEventStudyTargetChainV1[] {
  const chains = new Map<string, PolicyEventStudyTargetChainV1>();
  for (const industry of extraction.industries ?? []) {
    if (industry.is_primary === false) continue;
    const text = [industry.industry_name, industry.chain_node ?? ""].join(" ").trim();
    for (const match of matchIndustryChain(text)) {
      const existing = chains.get(match.chain_id);
      if (existing === undefined || (existing.node === null && match.node_name !== null)) {
        chains.set(match.chain_id, {
          chain_id: match.chain_id,
          chain_name: match.chain_name,
          node: match.node_name,
        });
      }
    }
  }
  return [...chains.values()];
}

function toWeekSource(job: JobEventRow): JobWeekSourceV1 {
  return {
    published_at: job.published_at,
    first_seen_at: toIso(job.first_seen_at),
  };
}

function toJobInput(job: JobEventRow): { title: string; role_family: RoleFamily; skills: string[] } {
  return {
    title: job.title,
    role_family: job.role_family as RoleFamily,
    skills: skillIds(job.skills),
  };
}

/**
 * 政策事件研究：读取有结构化抽取且有发布日期的政策（最多 20 条，按日期倒序），
 * 与岗位快照（最多 5000 条）按产业链节点分组，计算目标组/对照组的前后周均与双重差分，
 * 并对每条政策跑一次安慰剂检验。样本不足时原样返回 insufficient_data，不补数据、不回退为 0。
 */
export async function listPolicyEventStudies(db: Db): Promise<PolicyEventStudyResponseV1> {
  const [policyRows, jobRows] = await Promise.all([
    db<PolicyEventRow[]>`
      SELECT p.policy_item_id, p.title, p.published_at, p.official_url,
             p.fetched_at, p.data_origin, e.extraction
      FROM career_policy_extractions e
      JOIN career_policies p ON p.policy_item_id = e.policy_item_id
      WHERE p.published_at IS NOT NULL
      ORDER BY p.published_at DESC, p.policy_item_id ASC
      LIMIT ${POLICY_LIMIT}`,
    db<JobEventRow[]>`
      SELECT title, role_family, skills, published_at, first_seen_at
      FROM career_jobs
      ORDER BY last_seen_at DESC, id ASC
      LIMIT ${JOB_LIMIT}`,
  ]);

  const counts: OriginCounts = { live: 0, verified_import: 0, synthetic_fixture: 0 };
  let asOfMs = 0;
  for (const row of policyRows) {
    if (row.data_origin === "live" || row.data_origin === "verified_import" || row.data_origin === "synthetic_fixture") {
      counts[row.data_origin] += 1;
    }
    const fetchedMs = Date.parse(toIso(row.fetched_at));
    if (!Number.isNaN(fetchedMs) && fetchedMs > asOfMs) asOfMs = fetchedMs;
  }

  // 岗位 → 链节点只算一次，政策循环里只做集合判断。
  const chainedJobs = jobRows.map((job) => ({
    job,
    chains: new Set(matchJobChainNodes(toJobInput(job)).map((match) => match.chain_id)),
  }));

  const items: PolicyEventStudyItemV1[] = [];
  for (const row of policyRows) {
    const publishedAt = toDateOnly(row.published_at);
    const policyWeek = isoWeekStart(publishedAt);
    if (policyWeek === null) continue;

    const targetChains = targetChainsOf(parseExtraction(row.extraction));
    const targetIds = new Set(targetChains.map((chain) => chain.chain_id));
    const treatment: JobEventRow[] = [];
    const control: JobEventRow[] = [];
    for (const entry of chainedJobs) {
      if (entry.chains.size === 0) continue;
      const inTarget = [...entry.chains].some((chainId) => targetIds.has(chainId));
      (inTarget ? treatment : control).push(entry.job);
    }

    const input: PolicyEventStudyInputV1 = {
      treatment: aggregateWeeklyJobCounts(treatment.map(toWeekSource)),
      control: aggregateWeeklyJobCounts(control.map(toWeekSource)),
      policy_week: policyWeek,
    };

    items.push({
      policy_item_id: row.policy_item_id,
      title: row.title,
      published_at: publishedAt,
      official_url: row.official_url,
      target_chains: targetChains,
      event: runPolicyEventStudy(input),
      placebo: runPlaceboTest(input, PLACEBO_SHIFT_WEEKS),
      target_job_count: treatment.length,
    });
  }

  const dataOrigin: DataOrigin = resolveDataOrigin(counts);
  return {
    contract_version: "0.1",
    data_origin: dataOrigin,
    as_of: asOfMs === 0 ? EPOCH_ISO : new Date(asOfMs).toISOString(),
    items,
    limitations: LIMITATIONS,
  };
}
