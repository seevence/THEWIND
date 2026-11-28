import type { DataOrigin } from "./job.ts";

/**
 * 政策—岗位「推断关联」图层的公开读侧契约（0.1）。
 *
 * 与证据链（policy-job-links）严格区分：证据链只展示政策原文支持的链接；
 * 本图层展示政策原文未逐条支持、由公司行业与产业链邻接关系推断出的岗位关联，
 * 仅供浏览线索，不作为政策原文证据，也不表示因果。
 */
export const POLICY_INFERRED_LINK_CONTRACT_VERSION = "0.1" as const;

/** 推断依据：公司行业命中政策目标行业 / 公司或岗位属于政策目标链的相邻行业。 */
export type PolicyInferredBasisV1 = "company_industry" | "chain_adjacency";

/** 政策原文命中到的目标产业链（只需链级名称用于展示）。 */
export interface PolicyInferredTargetChainV1 {
  chain_id: string;
  chain_name: string;
}

/** 相邻产业链路径：从政策目标链指向相邻链，方向只描述邻接表维护的相对位置。 */
export interface PolicyInferredAdjacencyV1 {
  policy_chain: string;
  neighbor_chain: string;
  direction: "upstream" | "downstream";
  relation: string;
}

export interface PolicyInferredLinkItemV1 {
  policy_item_id: string;
  policy: {
    title: string;
    published_at: string | null;
    official_url: string;
  };
  job: {
    id: string;
    title: string;
    company_name: string;
    published_at: string | null;
    official_url: string;
  };
  basis: PolicyInferredBasisV1;
  target_chains: PolicyInferredTargetChainV1[];
  /** 公司行业规则/白名单推断出的产业链 ID。 */
  company_chains: string[];
  /** 岗位命中的产业链 ID。 */
  job_chains: string[];
  /** 仅 chain_adjacency 有值；company_industry 为 null。 */
  adjacency: PolicyInferredAdjacencyV1 | null;
  /** 人可读的推断说明，同样不是政策原文证据。 */
  reason: string;
}

export interface PolicyInferredLinkFiltersV1 {
  /** 只看某类推断依据；不带则两类都返回。 */
  basis?: PolicyInferredBasisV1;
  /** 只看某条政策（policy_item_id）的推断关联；不带则返回全部政策。 */
  policy_id?: string;
  page: number;
  page_size: number;
}

/** 政策分面：统计全部推断条目（不随当前筛选变化），按 count 降序、同数按 policy_item_id 升序。 */
export interface PolicyInferredPolicyFacetV1 {
  policy_item_id: string;
  title: string;
  count: number;
}

export interface PolicyInferredLinkFacetsV1 {
  policies: PolicyInferredPolicyFacetV1[];
  /** 两类推断依据的全量计数；即使 0 也保留键。 */
  bases: Record<PolicyInferredBasisV1, number>;
}

export interface PolicyInferredLinkListResponseV1 {
  contract_version: typeof POLICY_INFERRED_LINK_CONTRACT_VERSION;
  data_origin: DataOrigin;
  as_of: string;
  items: PolicyInferredLinkItemV1[];
  page: number;
  page_size: number;
  total: number;
  filters: PolicyInferredLinkFiltersV1;
  /** 全量分面：不受 basis / policy_id / page / page_size 影响，用于筛选 chips。 */
  facets: PolicyInferredLinkFacetsV1;
  /** 固定口径说明：推断来源、非证据、非因果与覆盖范围。 */
  limitations: string[];
}
