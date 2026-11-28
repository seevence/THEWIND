import type { DataOrigin, RoleFamily } from "./job.ts";

/**
 * 政策—岗位证据链的公开读侧契约（0.1）。
 *
 * 每条记录回答「哪条政策原文 → 哪个产业链节点 → 哪个在招岗位」，并带上文本匹配的分数与理由。
 * 分数只用于排序与人工复核，不是概率、不代表因果，也不等于真实招聘需求。
 */
export const POLICY_JOB_LINK_CONTRACT_VERSION = "0.1" as const;

/** 只读已落库的可复核链接；excluded 不落库也不对外。 */
export type PolicyJobLinkStatusV1 = "confirmed_candidate" | "review";

/** 政策命中的产业链环节；scope=chain 表示只命中链名，链路更粗。 */
export interface PolicyJobLinkChainNodeV1 {
  chain_id: string;
  chain_name: string;
  node_id: string | null;
  node_name: string | null;
  matched_alias: string;
  scope: "chain" | "node";
}

/** 岗位命中的产业链环节：标题命中词与技能命中词分开给出。 */
export interface PolicyJobLinkJobNodeV1 {
  chain_id: string;
  chain_name: string;
  node_id: string;
  node_name: string;
  title_matches: string[];
  skill_matches: string[];
  score: number;
}

export interface PolicyJobLinkTimeWindowV1 {
  policy_date: string | null;
  job_date: string | null;
  days: number | null;
  in_window: boolean;
}

export interface PolicyJobLinkItemV1 {
  policy_item_id: string;
  policy: {
    title: string;
    issuer: string;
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
  score: number;
  status: PolicyJobLinkStatusV1;
  reasons: string[];
  /** 政策原文中的证据句，逐字来自正文；为空的不落库。 */
  policy_quotes: string[];
  industry_chain: PolicyJobLinkChainNodeV1[];
  job_chain_nodes: PolicyJobLinkJobNodeV1[];
  occupation_role_families: RoleFamily[];
  shared_skills: string[];
  time_window: PolicyJobLinkTimeWindowV1;
  limitations: string[];
  computed_at: string;
}

export interface PolicyJobLinkFiltersV1 {
  /** 只看某条政策（policy_item_id）的证据链；不带则返回全部政策。 */
  policy_id?: string;
  status?: PolicyJobLinkStatusV1;
  page: number;
  page_size: number;
}

export interface PolicyJobLinkListResponseV1 {
  contract_version: typeof POLICY_JOB_LINK_CONTRACT_VERSION;
  data_origin: DataOrigin;
  as_of: string;
  items: PolicyJobLinkItemV1[];
  page: number;
  page_size: number;
  total: number;
  filters: PolicyJobLinkFiltersV1;
}
