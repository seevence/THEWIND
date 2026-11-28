/**
 * 政策结构化抽取契约：政策 → 行业 → 职业/岗位。
 *
 * 约束：
 * - 每条判断必须带 evidence_quote，且原文必须能在政策正文中找到；没有证据句的判断不落库。
 * - industry_code / occupation_code 可以为空，但名称必填；编码由后续词典映射补全。
 * - confidence 是模型自评，不是统计显著性；页面必须与“不表示因果”的口径一起展示。
 */
export const POLICY_EXTRACTION_SCHEMA_VERSION = "1.0" as const;

export interface PolicyEvidenceQuoteV1 {
  /** 政策原文中的一句/一段，必须逐字出现。 */
  evidence_quote: string;
}

export interface PolicyIndustryLinkV1 extends PolicyEvidenceQuoteV1 {
  industry_code: string | null;
  industry_name: string;
  /** 产业链环节，例如“储能变流器/PCS”“半导体设备”。 */
  chain_node: string | null;
  confidence: number;
  /**
   * 是否为政策直接支持/规范的目标行业。
   * 因技术融合、应用场景、金融支持等顺带提及的行业应为 false；缺省按旧数据兼容处理。
   */
  is_primary?: boolean;
}

export interface PolicyOccupationLinkV1 extends PolicyEvidenceQuoteV1 {
  occupation_code: string | null;
  occupation_name: string;
  /** 对应岗位方向，例如“电力电子工程师”“嵌入式软件工程师”。 */
  role_family: string | null;
  confidence: number;
  /** 是否为政策直接指向的职业/岗位方向；顺带提及为 false。 */
  is_primary?: boolean;
}

export type PolicyInstrumentType =
  | "subsidy"
  | "tax"
  | "planning"
  | "standard"
  | "talent"
  | "procurement"
  | "finance"
  | "other";

export interface PolicyInstrumentV1 extends PolicyEvidenceQuoteV1 {
  type: PolicyInstrumentType;
  description: string;
  effective_date: string | null;
  /** 力度描述，例如“最高 30% 补贴”“三年行动”，没有则 null。 */
  strength: string | null;
}

export interface PolicyExtractionV1 {
  schema_version: typeof POLICY_EXTRACTION_SCHEMA_VERSION;
  policy_item_id: string;
  policy_title: string;
  model_version: string;
  prompt_version: string;
  extracted_at: string;
  industries: PolicyIndustryLinkV1[];
  occupations: PolicyOccupationLinkV1[];
  instruments: PolicyInstrumentV1[];
  overall_confidence: number;
  limitations: string[];
}
