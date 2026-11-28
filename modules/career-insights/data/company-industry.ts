import { INDUSTRY_CHAINS, type IndustryChainId } from "./industry-chains.ts";

/**
 * 公司行业推断（0.1）：公司名 → 可能所属的产业链。
 *
 * 口径：
 * - 只为「推断层」提供公司行业线索，不构成政策原文证据。
 * - 关键词规则必须保守：不收录「科技」「信息」「智能」「新能源」这类过宽词，
 *   没有把握时返回空数组，绝不猜测。
 * - 显式白名单优先于通用关键词；白名单命中后不再叠加关键词结果，
 *   避免公司名中的后缀词（如「软件」）把主营业态带偏。
 */
export const COMPANY_INDUSTRY_RULES_VERSION = "0.1" as const;

/** 显式白名单：已知主营行业，覆盖优先。 */
const COMPANY_CHAIN_OVERRIDES: ReadonlyArray<{
  keyword: string;
  chains: readonly IndustryChainId[];
}> = [
  { keyword: "南芯半导体", chains: ["semiconductor"] },
  { keyword: "芯海科技", chains: ["semiconductor"] },
  { keyword: "珠海冠宇", chains: ["power_electronics_storage"] },
  { keyword: "欣旺达", chains: ["power_electronics_storage"] },
  { keyword: "中兴派能", chains: ["power_electronics_storage"] },
  { keyword: "江铃汽车", chains: ["automotive_electronics"] },
  { keyword: "优必选", chains: ["robotics"] },
  { keyword: "联影医疗", chains: ["medical_electronics"] },
];

/**
 * 保守关键词规则：只收录能明确指向单一行业的词。
 * 「电子」也算过宽（几乎覆盖所有硬件公司），因此不收。
 */
const COMPANY_CHAIN_KEYWORDS: ReadonlyArray<{
  chain: IndustryChainId;
  keywords: readonly string[];
}> = [
  {
    chain: "semiconductor",
    keywords: ["半导体", "集成电路", "芯片", "晶圆", "微电子", "封测"],
  },
  {
    chain: "power_electronics_storage",
    keywords: ["储能", "电池", "电芯", "锂电", "逆变器", "电力电子"],
  },
  {
    chain: "automotive_electronics",
    keywords: ["汽车", "整车", "智能网联", "车载"],
  },
  {
    chain: "robotics",
    keywords: ["机器人"],
  },
  {
    chain: "medical_electronics",
    keywords: ["医疗器械", "医疗电子", "医学影像"],
  },
  {
    chain: "ai",
    keywords: ["人工智能", "大模型", "智算"],
  },
  {
    chain: "software",
    keywords: ["软件", "云计算", "信息技术服务"],
  },
  {
    chain: "manufacturing",
    keywords: ["智能制造", "精密制造"],
  },
];

function toOrderedChains(chains: ReadonlySet<IndustryChainId>): IndustryChainId[] {
  // 按 INDUSTRY_CHAINS 的固定顺序输出，保证结果稳定。
  return INDUSTRY_CHAINS.map((chain) => chain.chain_id).filter((chainId) =>
    chains.has(chainId),
  );
}

/**
 * 公司名 → 产业链列表。白名单命中时只取白名单结果；
 * 否则按保守关键词命中，多个行业可同时返回。无法判断返回空数组。
 */
export function inferCompanyChains(companyName: string): IndustryChainId[] {
  const name = companyName.trim().toLowerCase();
  if (name.length === 0) return [];

  const overridden = new Set<IndustryChainId>();
  for (const rule of COMPANY_CHAIN_OVERRIDES) {
    if (name.includes(rule.keyword.toLowerCase())) {
      for (const chain of rule.chains) overridden.add(chain);
    }
  }
  if (overridden.size > 0) return toOrderedChains(overridden);

  const matched = new Set<IndustryChainId>();
  for (const rule of COMPANY_CHAIN_KEYWORDS) {
    if (rule.keywords.some((keyword) => name.includes(keyword.toLowerCase()))) {
      matched.add(rule.chain);
    }
  }
  return toOrderedChains(matched);
}
