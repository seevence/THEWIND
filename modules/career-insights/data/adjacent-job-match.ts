import type { RoleFamily } from "../contracts/index.ts";
import { inferCompanyChains } from "./company-industry.ts";
import { INDUSTRY_CHAINS, matchJobChainNodes, type IndustryChainId } from "./industry-chains.ts";
import { adjacentEdgesFor, type AdjacentChainEdgeV1 } from "./industry-adjacency.ts";

/**
 * 政策—岗位「推断层」匹配（0.1）。
 *
 * 背景：政策证据链只展示政策原文能支持的岗位；用户确认后还需要一层
 * 明确标注为「推断」的候选，覆盖两类情况：
 * 1) 公司行业命中政策目标行业，但岗位标题没命中链节点；
 * 2) 公司/岗位属于政策目标产业链的相邻行业（上下游）。
 *
 * 约束：
 * - 推断层与证据链相互独立，输出必须带 basis/reason 说明，不得声称政策原文支持。
 * - 已进入证据链的岗位（directJobIds）不再重复进入推断层。
 * - 只收技术/制造类职族，销售、职能、产品运营等不参与，避免把公司里的非技术岗位拉进来。
 */
export const ADJACENT_JOB_MATCH_VERSION = "0.1" as const;

export interface InferredLinkJobInputV1 {
  id: string;
  title: string;
  company_name: string;
  role_family: RoleFamily;
  skills: readonly string[];
  published_at: string | null;
  official_url: string;
}

export type InferredLinkBasisV1 = "company_industry" | "chain_adjacency";

export interface PolicyInferredMatchV1 {
  policy_item_id: string;
  job: InferredLinkJobInputV1;
  basis: InferredLinkBasisV1;
  company_chains: IndustryChainId[];
  job_chains: IndustryChainId[];
  adjacency: {
    policy_chain: IndustryChainId;
    neighbor_chain: IndustryChainId;
    direction: "upstream" | "downstream";
    relation: string;
  } | null;
  reason: string;
}

/** 推断层只纳技术/制造类职族；销售、职能、产品运营、未知职族一律排除。 */
const INFERRED_ROLE_FAMILIES: ReadonlySet<RoleFamily> = new Set<RoleFamily>([
  "ai_algorithm",
  "ai_application_development",
  "data",
  "hardware_engineering",
  "manufacturing_quality",
]);

/**
 * 标题里的技术词门槛：职族由规则归一化，个别管理岗会被归进技术族（例如“项目经理”），
 * 只靠职族会把公司里的管理/协调岗也拉进推断层。标题必须至少含一个技术词才保留。
 */
const TECHNICAL_TITLE_KEYWORDS: readonly string[] = [
  "工程师",
  "研发",
  "开发",
  "测试",
  "工艺",
  "质量",
  "设备",
  "设计",
  "算法",
  "技术",
  "架构",
  "运维",
  "生产",
  "制造",
  "实验",
  "研究",
  "分析",
  "集成",
  "应用",
];

function hasTechnicalTitle(title: string): boolean {
  return TECHNICAL_TITLE_KEYWORDS.some((keyword) => title.includes(keyword));
}

function chainName(
  chainId: IndustryChainId,
  names?: Readonly<Record<string, string>>,
): string {
  return (
    names?.[chainId] ?? INDUSTRY_CHAINS.find((chain) => chain.chain_id === chainId)?.name ?? chainId
  );
}

function directionLabel(direction: "upstream" | "downstream"): string {
  return direction === "upstream" ? "上游" : "下游";
}

/** 命中目标链的邻接边里，优先公司链、其次岗位链。 */
function findAdjacency(
  targets: readonly IndustryChainId[],
  companyChains: readonly IndustryChainId[],
  jobChains: readonly IndustryChainId[],
): AdjacentChainEdgeV1 | null {
  const edges = adjacentEdgesFor(targets);
  const byCompany = edges.find((edge) => companyChains.includes(edge.neighbor_chain));
  if (byCompany !== undefined) return byCompany;
  const byJob = edges.find((edge) => jobChains.includes(edge.neighbor_chain));
  return byJob ?? null;
}

export interface InferredLinkMatchOptions {
  /** 后台维护的公司行业覆盖；键为 trim 后的公司名。命中时不再使用内置规则。 */
  companyTags?: ReadonlyMap<string, readonly IndustryChainId[]>;
}

/**
 * 单条政策 × 岗位列表，返回推断层候选。规则按优先级执行：
 * a) 跳过已进入证据链的岗位；
 * b) 只考虑技术/制造类职族；
 * c) 岗位链由标题 + 职族 + 技能推导并去重；
 * d) 公司链 ∩ 政策目标链非空 → basis=company_industry（adjacency 为 null）；
 * e) 否则公司链或岗位链命中目标链的相邻链 → basis=chain_adjacency；
 * f) 其余不返回。同一岗位只返回一条，company_industry 优先。
 *
 * 公司链优先取 options.companyTags（后台标签），没有才回落到 inferCompanyChains。
 */
export function matchInferredJobs(
  policy: {
    policy_item_id: string;
    target_chains: readonly IndustryChainId[];
    target_chain_names?: Readonly<Record<string, string>>;
  },
  jobs: readonly InferredLinkJobInputV1[],
  directJobIds: ReadonlySet<string>,
  options: InferredLinkMatchOptions = {},
): PolicyInferredMatchV1[] {
  const targets = [...new Set(policy.target_chains)];
  if (targets.length === 0) return [];

  const results: PolicyInferredMatchV1[] = [];
  for (const job of jobs) {
    if (directJobIds.has(job.id)) continue;
    if (!INFERRED_ROLE_FAMILIES.has(job.role_family)) continue;
    if (!hasTechnicalTitle(job.title)) continue;

    const jobChains = [
      ...new Set(
        matchJobChainNodes({
          title: job.title,
          role_family: job.role_family,
          skills: job.skills,
        }).map((match) => match.chain_id),
      ),
    ];
    const override = options.companyTags?.get(job.company_name.trim());
    const companyChains = override === undefined ? inferCompanyChains(job.company_name) : [...override];

    const companyTarget = targets.find((chainId) => companyChains.includes(chainId));
    if (companyTarget !== undefined) {
      results.push({
        policy_item_id: policy.policy_item_id,
        job,
        basis: "company_industry",
        company_chains: companyChains,
        job_chains: jobChains,
        adjacency: null,
        reason: `公司行业命中政策目标行业（${chainName(companyTarget, policy.target_chain_names)}）；岗位链节点未命中该目标行业`,
      });
      continue;
    }

    const edge = findAdjacency(targets, companyChains, jobChains);
    if (edge === null) continue;

    results.push({
      policy_item_id: policy.policy_item_id,
      job,
      basis: "chain_adjacency",
      company_chains: companyChains,
      job_chains: jobChains,
      adjacency: {
        policy_chain: edge.policy_chain,
        neighbor_chain: edge.neighbor_chain,
        direction: edge.direction,
        relation: edge.relation,
      },
      reason: `公司/岗位所属 ${edge.neighbor_name} 与政策目标 ${chainName(edge.policy_chain, policy.target_chain_names)} 存在 ${edge.relation}（${directionLabel(edge.direction)}，推断）`,
    });
  }

  return results;
}
