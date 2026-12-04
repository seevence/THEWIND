/**
 * 趋势因子对外契约：因子定义、因子值与只读接口响应。
 * 纯类型模块，不依赖任何运行时代码。
 */

export type FactorId =
  | "job_supply_momentum"
  | "skill_penetration_delta"
  | "skill_combo_shift"
  | "company_hiring_breadth"
  | "student_friendly_share_delta";
export type FactorEntityType = "role_family" | "skill" | "skill_combo" | "company" | "overall";
export type FactorUnit = "ratio_delta" | "ratio" | "count_delta" | "index";
export type FactorState = "ok" | "insufficient_data" | "not_applicable";
export type FactorDirection = "up" | "down" | "flat" | "insufficient";
export type FactorConfidence = "strong" | "watch" | "insufficient";
export type FactorStatus = "candidate" | "shadow" | "active" | "retired";

export interface FactorSpecV1 {
  factor_id: FactorId;
  version: string;
  label: string;
  definition: string;
  entity_type: FactorEntityType;
  unit: FactorUnit;
  window_days: number;
  baseline_days: number;
  min_sample: number;
  min_companies?: number;
  flat_threshold: number;
  strength_full_scale: number;
  null_policy: string;
  evidence_type: "job" | "observation";
  status: FactorStatus;
  disclaimer: string;
}

export interface FactorValueV1 {
  factor_id: FactorId;
  factor_version: string;
  entity_type: FactorEntityType;
  entity_id: string;
  as_of: string;
  window_days: number;
  value: number | null;
  numerator_count: number;
  denominator_count: number | null;
  sample_size: number;
  state: FactorState;
  direction: FactorDirection;
  strength: number | null;
  confidence: FactorConfidence;
  evidence_job_ids: string[];
  disclaimer: string;
}

export interface FactorsResponseV1 {
  contract_version: "0.1";
  as_of: string;
  window_days: number;
  factors: FactorValueV1[];
}