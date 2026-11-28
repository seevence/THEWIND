import type { DataOrigin } from "./job.ts";

/**
 * 政策事件研究的公开读侧契约（0.1）。
 *
 * 每条记录回答「某条政策发布前后，目标行业的岗位周度计数相对对照组怎样变化」。
 * 差异字段与 data/policy-event-study.ts 的计算结果同形（结构重复定义，避免 contracts 依赖 data），
 * 不额外增加显著性字段；所有差异都只是描述性关联，不代表政策导致岗位变化。
 */
export const POLICY_EVENT_STUDY_CONTRACT_VERSION = "0.1" as const;

/** 政策原文命中的产业链；只命中链名时 node 为 null。 */
export interface PolicyEventStudyTargetChainV1 {
  chain_id: string;
  chain_name: string;
  node: string | null;
}

/** 事件窗内的一周：offset_weeks 是相对政策周的偏移，0 表示政策周本身（不展示）。 */
export interface PolicyEventStudyWeeklyPointV1 {
  week: string;
  offset_weeks: number;
  treatment: number | null;
  control: number | null;
}

export interface PolicyEventStudyResultV1 {
  status: "ok" | "insufficient_data";
  policy_week: string;
  pre_weeks: number;
  post_weeks: number;
  treatment_mean_pre: number | null;
  treatment_mean_post: number | null;
  control_mean_pre: number | null;
  control_mean_post: number | null;
  treatment_delta: number | null;
  control_delta: number | null;
  /** 目标组变化 − 对照组变化；只描述关联，不表示因果。 */
  difference_in_differences: number | null;
  treatment_jobs_in_window: number;
  series: PolicyEventStudyWeeklyPointV1[];
  limitations: string[];
}

/** 把政策日期前移若干周后的安慰剂检验；结果同样只作描述。 */
export interface PolicyEventStudyPlaceboV1 {
  shift_weeks: number;
  placebo_policy_week: string;
  result: PolicyEventStudyResultV1;
}

export interface PolicyEventStudyItemV1 {
  policy_item_id: string;
  title: string;
  /** 政策发布日期（YYYY-MM-DD）。 */
  published_at: string;
  official_url: string;
  target_chains: PolicyEventStudyTargetChainV1[];
  /** 目标组/对照组的前后周均与双重差分；样本不足时为 insufficient_data。 */
  event: PolicyEventStudyResultV1;
  placebo: PolicyEventStudyPlaceboV1;
  /** 命中目标产业链节点的岗位数，用来解释样本量。 */
  target_job_count: number;
}

export interface PolicyEventStudyResponseV1 {
  contract_version: typeof POLICY_EVENT_STUDY_CONTRACT_VERSION;
  data_origin: DataOrigin;
  as_of: string;
  items: PolicyEventStudyItemV1[];
  /** 全局口径与限制，逐条展示，避免把描述性差异读成因果。 */
  limitations: string[];
}
