import { sql, type Db } from "@aihot/backend/db";
import type {
  PolicyInferredAdjacencyV1,
  PolicyInferredBasisV1,
  PolicyInferredLinkFiltersV1,
  PolicyInferredLinkItemV1,
  PolicyInferredLinkListResponseV1,
  PolicyInferredPolicyFacetV1,
  PolicyInferredTargetChainV1,
} from "../contracts/index.ts";
import type { RoleFamily } from "../contracts/job.ts";
import type { PolicyExtractionV1 } from "../contracts/policy-extraction.ts";
import {
  matchInferredJobs,
  type InferredLinkJobInputV1,
  type PolicyInferredMatchV1,
} from "../data/adjacent-job-match.ts";
import { INDUSTRY_CHAINS, matchIndustryChain, type IndustryChainId } from "../data/industry-chains.ts";
import { loadCompanyIndustryOverrides } from "./company-industries.ts";
import { InvalidParameterError } from "./errors.ts";
import { MAX_PAGE, MAX_PAGE_SIZE } from "./limits.ts";
import { resolveDataOrigin, type OriginCounts } from "./provenance.ts";

/**
 * 政策—岗位「推断关联」读侧。
 *
 * 与证据链不同，这里不读 career_policy_job_links 作为证据，而是：
 * - 政策抽取出的主行业 → 目标产业链；
 * - 公司名称规则/白名单 → 公司产业链，命中目标链即 company_industry；
 * - 维护的产业链邻接表 → 相邻行业岗位，命中即 chain_adjacency；
 * - 已在证据链直接链接的岗位不再出现在推断层，避免同一岗位重复出现。
 */

const EPOCH_ISO = "1970-01-01T00:00:00.000Z";
const DEFAULT_POLICY_LIMIT = 50;
const DEFAULT_JOB_LIMIT = 5_000;

const LIMITATIONS: readonly string[] = [
  "推断层：公司行业来自名称规则/白名单，产业链相邻来自维护的邻接表；政策原文未逐条支持该岗位。",
  "不作为政策原文证据或因果结论。",
  "只覆盖已接入信源的岗位。",
];

interface PolicyInferredPolicyRow {
  policy_item_id: string;
  title: string;
  published_at: Date | string;
  official_url: string;
  fetched_at: Date | string;
  data_origin: string;
  extraction: PolicyExtractionV1 | string;
}

interface PolicyInferredJobRow {
  id: string;
  title: string;
  company_name: string;
  role_family: string;
  skills: unknown;
  published_at: string | null;
  official_url: string;
}

/** 传给推断匹配的政策输入：主行业解析出的目标链 + chain_id → 中文链名。 */
interface InferredPolicyInput {
  policy_item_id: string;
  target_chains: IndustryChainId[];
  target_chain_names: Record<string, string>;
}

function assertPaging(filters: PolicyInferredLinkFiltersV1): void {
  if (!Number.isSafeInteger(filters.page) || filters.page < 1 || filters.page > MAX_PAGE) {
    throw new InvalidParameterError(`Query parameter must be between 1 and ${MAX_PAGE}: page.`, { parameter: "page" });
  }
  if (!Number.isSafeInteger(filters.page_size) || filters.page_size < 1 || filters.page_size > MAX_PAGE_SIZE) {
    throw new InvalidParameterError(`Query parameter must be between 1 and ${MAX_PAGE_SIZE}: page_size.`, {
      parameter: "page_size",
    });
  }
}

function parseExtraction(value: PolicyExtractionV1 | string): PolicyExtractionV1 {
  return typeof value === "string" ? (JSON.parse(value) as PolicyExtractionV1) : value;
}

function toDateOnly(value: Date | string | null): string | null {
  if (value === null) return null;
  return typeof value === "string" ? value.slice(0, 10) : new Date(value).toISOString().slice(0, 10);
}

function toJobInput(row: PolicyInferredJobRow): InferredLinkJobInputV1 {
  return {
    id: String(row.id),
    title: row.title,
    company_name: row.company_name,
    role_family: row.role_family as RoleFamily,
    skills: Array.isArray(row.skills) ? row.skills.filter((skill): skill is string => typeof skill === "string") : [],
    published_at: row.published_at,
    official_url: row.official_url,
  };
}

/**
 * 政策抽取的主行业 → 目标产业链集合。
 * 只匹配 industry_name（政策明确支持/规范的目标行业），不把 chain_node 的细分子行业也拿来推链：
 * chain_node 往往包含顺带提及的上下游词（如节约政策里的“动力电池全生命周期管理”），
 * 用它推链会把推断层扩到与政策目标无关的行业。
 */
function targetChainsOf(extraction: PolicyExtractionV1): {
  chains: PolicyInferredTargetChainV1[];
  names: Record<string, string>;
} {
  const chains: PolicyInferredTargetChainV1[] = [];
  const names: Record<string, string> = {};
  for (const industry of extraction.industries ?? []) {
    if (industry.is_primary === false) continue;
    for (const match of matchIndustryChain(industry.industry_name)) {
      if (!chains.some((chain) => chain.chain_id === match.chain_id)) {
        chains.push({ chain_id: match.chain_id, chain_name: match.chain_name });
      }
      names[match.chain_id] = match.chain_name;
    }
  }
  return { chains, names };
}

/** 邻接路径统一用中文链名展示；目标链名优先用抽取结果，其余查产业链词典。 */
function toAdjacency(
  adjacency: PolicyInferredMatchV1["adjacency"],
  names: Record<string, string>,
): PolicyInferredAdjacencyV1 | null {
  if (adjacency === null) return null;
  const chainName = (chainId: string): string =>
    names[chainId] ?? INDUSTRY_CHAINS.find((chain) => chain.chain_id === chainId)?.name ?? chainId;
  return {
    policy_chain: chainName(adjacency.policy_chain),
    neighbor_chain: chainName(adjacency.neighbor_chain),
    direction: adjacency.direction,
    relation: adjacency.relation,
  };
}

/** 日期字符串 → 排序值；缺失或不可解析的排在最后。 */
function sortTime(value: string | null): number {
  if (value === null) return Number.NEGATIVE_INFINITY;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms;
}

interface CountedEntry {
  policy_time: number;
  job_time: number;
  policy_id: string;
  job_id: string;
  item: PolicyInferredLinkItemV1;
}

/**
 * 推断关联列表：两个图层合并后排序分页。
 * 排序：政策发布日期倒序（null 最后）→ 岗位发布日期倒序（null 最后）→ 政策/岗位 ID。
 */
export async function listPolicyInferredLinks(
  db: Db,
  filters: PolicyInferredLinkFiltersV1,
): Promise<PolicyInferredLinkListResponseV1> {
  assertPaging(filters);

  const [policyRows, jobRows, directRows, companyTags] = await Promise.all([
    db<PolicyInferredPolicyRow[]>`
      SELECT p.policy_item_id, p.title, p.published_at, p.official_url,
             p.fetched_at, p.data_origin, e.extraction
      FROM career_policy_extractions e
      JOIN career_policies p ON p.policy_item_id = e.policy_item_id
      WHERE p.published_at IS NOT NULL
      ORDER BY p.published_at DESC, p.policy_item_id ASC
      LIMIT ${DEFAULT_POLICY_LIMIT}`,
    db<PolicyInferredJobRow[]>`
      SELECT id::text AS id, title, company_name, role_family, skills,
             published_at, official_url
      FROM career_jobs
      ORDER BY published_at DESC NULLS LAST, id ASC
      LIMIT ${DEFAULT_JOB_LIMIT}`,
    db<{ policy_item_id: string; job_id: string }[]>`
      SELECT policy_item_id, job_id::text AS job_id
      FROM career_policy_job_links`,
    // 后台标签只是推断层的增强项：读取失败（例如迁移尚未执行）时降级为内置规则，
    // 不能让整页推断关联失败。
    loadCompanyIndustryOverrides(db).catch(() => null),
  ]);

  const jobs = jobRows.map(toJobInput);

  // 同一政策的直接链接岗位按政策分组，传给推断匹配器后在推断层剔除。
  const directByPolicy = new Map<string, string[]>();
  for (const row of directRows) {
    const existing = directByPolicy.get(row.policy_item_id);
    if (existing === undefined) directByPolicy.set(row.policy_item_id, [row.job_id]);
    else existing.push(row.job_id);
  }

  const counted: CountedEntry[] = [];
  let latestFetchedAt: Date | null = null;
  const counts: OriginCounts = { live: 0, verified_import: 0, synthetic_fixture: 0 };

  for (const row of policyRows) {
    const fetchedAt = new Date(row.fetched_at);
    if (latestFetchedAt === null || fetchedAt.getTime() > latestFetchedAt.getTime()) latestFetchedAt = fetchedAt;
    if (row.data_origin === "live" || row.data_origin === "verified_import" || row.data_origin === "synthetic_fixture") {
      counts[row.data_origin] += 1;
    }

    const extraction = parseExtraction(row.extraction);
    const { chains, names } = targetChainsOf(extraction);
    if (chains.length === 0) continue;

    const policy: InferredPolicyInput = {
      policy_item_id: row.policy_item_id,
      target_chains: chains.map((chain) => chain.chain_id as IndustryChainId),
      target_chain_names: names,
    };
    const matches = matchInferredJobs(
      policy,
      jobs,
      new Set(directByPolicy.get(row.policy_item_id) ?? []),
      { companyTags: companyTags ?? undefined },
    );

    const policyDate = toDateOnly(row.published_at);
    const policyTime = sortTime(policyDate);
    for (const match of matches) {
      const item: PolicyInferredLinkItemV1 = {
        policy_item_id: row.policy_item_id,
        policy: {
          title: row.title,
          published_at: policyDate,
          official_url: row.official_url,
        },
        job: {
          id: match.job.id,
          title: match.job.title,
          company_name: match.job.company_name,
          published_at: match.job.published_at,
          official_url: match.job.official_url,
        },
        basis: match.basis,
        target_chains: chains,
        company_chains: match.company_chains,
        job_chains: match.job_chains,
        adjacency: toAdjacency(match.adjacency, names),
        reason: match.reason,
      };
      counted.push({
        policy_time: policyTime,
        job_time: sortTime(match.job.published_at),
        policy_id: row.policy_item_id,
        job_id: match.job.id,
        item,
      });
    }
  }

  counted.sort(
    (left, right) =>
      right.policy_time - left.policy_time ||
      right.job_time - left.job_time ||
      left.policy_id.localeCompare(right.policy_id) ||
      left.job_id.localeCompare(right.job_id),
  );

  // facets 统计全部推断条目，不受 basis / policy_id 影响；筛选只缩小 items 与 total。
  const basisCounts: Record<PolicyInferredBasisV1, number> = { company_industry: 0, chain_adjacency: 0 };
  const policyCounts = new Map<string, PolicyInferredPolicyFacetV1>();
  for (const entry of counted) {
    basisCounts[entry.item.basis] += 1;
    const existing = policyCounts.get(entry.policy_id);
    if (existing === undefined) {
      policyCounts.set(entry.policy_id, {
        policy_item_id: entry.policy_id,
        title: entry.item.policy.title,
        count: 1,
      });
    } else {
      existing.count += 1;
    }
  }
  const policies = [...policyCounts.values()].sort(
    (left, right) => right.count - left.count || left.policy_item_id.localeCompare(right.policy_item_id),
  );

  const filtered = counted.filter(
    (entry) =>
      (filters.basis === undefined || entry.item.basis === filters.basis) &&
      (filters.policy_id === undefined || entry.policy_id === filters.policy_id),
  );
  const all = filtered.map((entry) => entry.item);
  const offset = (filters.page - 1) * filters.page_size;

  return {
    contract_version: "0.1",
    data_origin: resolveDataOrigin(counts),
    as_of: latestFetchedAt === null ? EPOCH_ISO : latestFetchedAt.toISOString(),
    items: all.slice(offset, offset + filters.page_size),
    page: filters.page,
    page_size: filters.page_size,
    total: all.length,
    filters: { ...filters, page: filters.page, page_size: filters.page_size },
    facets: { policies, bases: basisCounts },
    limitations: companyTags === null
      ? [...LIMITATIONS, "后台标签读取失败，使用内置规则。"]
      : [...LIMITATIONS],
  };
}
