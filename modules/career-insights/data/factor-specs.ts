/**
 * 趋势因子注册表（v1）：版本常量与 5 个候选因子定义。
 * 仅为纯常量，不含 I/O；修改阈值必须升 FACTOR_VERSION。
 */

import type { FactorSpecV1 } from "../contracts/factors.ts";

export type {
  FactorId,
  FactorEntityType,
  FactorUnit,
  FactorState,
  FactorDirection,
  FactorConfidence,
  FactorStatus,
  FactorSpecV1,
} from "../contracts/factors.ts";

export const FACTOR_VERSION = "factor/1.0.0";

export const FACTOR_SPECS_V1: readonly FactorSpecV1[] = [
  {
    factor_id: "job_supply_momentum",
    version: FACTOR_VERSION,
    label: "岗位供给动量",
    definition:
      "当前窗口 real_new 岗位数相对基线窗口的比率变化：numerator/denominator - 1。",
    entity_type: "role_family",
    unit: "ratio_delta",
    window_days: 30,
    baseline_days: 30,
    min_sample: 5,
    flat_threshold: 0.05,
    strength_full_scale: 1,
    null_policy:
      "任一侧样本不足 min_sample 或基线岗位数为 0 时 state=insufficient_data、value=null，不推断方向。",
    evidence_type: "observation",
    status: "candidate",
    disclaimer: "仅统计完整观测批次中的 real_new 岗位，反映平台首次发现的新需求，不代表整体招聘市场。",
  },
  {
    factor_id: "skill_penetration_delta",
    version: FACTOR_VERSION,
    label: "技能渗透率变化",
    definition: "当前窗口含指定技能的岗位占比相对基线窗口的变化（小数，0.02 表示 2pp）。",
    entity_type: "skill",
    unit: "ratio_delta",
    window_days: 30,
    baseline_days: 30,
    min_sample: 30,
    flat_threshold: 0.02,
    strength_full_scale: 0.2,
    null_policy:
      "任一侧样本不足 min_sample、skills 非空岗位数为 0 或基线分母为 0 时 state=insufficient_data、value=null。",
    evidence_type: "observation",
    status: "candidate",
    disclaimer: "技能识别依赖词典覆盖率，占比变化不代表技能市场的绝对需求。",
  },
  {
    factor_id: "skill_combo_shift",
    version: FACTOR_VERSION,
    label: "技能组合迁移",
    definition: "当前窗口同时含指定两个技能的岗位占比相对基线窗口的变化。",
    entity_type: "skill_combo",
    unit: "ratio_delta",
    window_days: 30,
    baseline_days: 30,
    min_sample: 20,
    flat_threshold: 0.01,
    strength_full_scale: 0.1,
    null_policy:
      "任一侧样本不足 min_sample 或基线分母为 0 时 state=insufficient_data、value=null。",
    evidence_type: "observation",
    status: "candidate",
    disclaimer: "组合仅基于词典内技能 id，未覆盖全部技能共现模式。",
  },
  {
    factor_id: "company_hiring_breadth",
    version: FACTOR_VERSION,
    label: "招聘企业广度变化",
    definition:
      "当前窗口招聘的去重企业数相对基线窗口的比率变化：numerator/denominator - 1，用于观察需求分散度。",
    entity_type: "role_family",
    unit: "ratio_delta",
    window_days: 30,
    baseline_days: 30,
    min_sample: 5,
    min_companies: 3,
    flat_threshold: 0.1,
    strength_full_scale: 1,
    null_policy:
      "任一侧企业数不足 min_sample、当前企业数低于 min_companies 或基线企业数为 0 时 state=insufficient_data、value=null。",
    evidence_type: "observation",
    status: "candidate",
    disclaimer: "企业数变化受采集来源覆盖影响，不等于市场招聘主体数量的真实变化。",
  },
  {
    factor_id: "student_friendly_share_delta",
    version: FACTOR_VERSION,
    label: "学生友好岗位占比变化",
    definition: "当前窗口 student_friendly=yes 岗位占全部岗位比例相对基线窗口的变化。",
    entity_type: "role_family",
    unit: "ratio_delta",
    window_days: 30,
    baseline_days: 30,
    min_sample: 30,
    flat_threshold: 0.02,
    strength_full_scale: 0.2,
    null_policy:
      "任一侧样本不足 min_sample 或基线分母为 0 时 state=insufficient_data、value=null；unknown 计入分母。",
    evidence_type: "observation",
    status: "candidate",
    disclaimer: "学生友好标签仅依据明确字段或文本证据，unknown 不表示不友好。",
  },
];

if (FACTOR_SPECS_V1.length === 0) {
  throw new Error("FACTOR_SPECS_V1 must not be empty.");
}
{
  const seen = new Set<string>();
  for (const spec of FACTOR_SPECS_V1) {
    if (seen.has(spec.factor_id)) {
      throw new Error(`Duplicate factor_id in FACTOR_SPECS_V1: ${spec.factor_id}`);
    }
    seen.add(spec.factor_id);
  }
}