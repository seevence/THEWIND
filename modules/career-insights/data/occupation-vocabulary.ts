import type { RoleFamily } from "../contracts/index.ts";

/**
 * 政策职业受控词表（0.1）：职业名称 → 《职业分类大典（2022 年版）》职业编码 → 职族。
 *
 * 口径：
 * - 只收录能从人社部/大典公开材料核对到编码的职业；核对不到编码的职业不编造，返回 null。
 * - 2-02-11「电气工程技术人员」是**小类代码**，不是细类代码；用于电力电子/储能等没有独立细类的方向。
 * - 词表只做确定性匹配；模型输出的具体职业名保留，只补 occupation_code 和缺失的 role_family。
 * - 新增条目必须标注编码来源，并同步跑 policy-extraction 与 policy-job-match 测试。
 */
export const OCCUPATION_VOCABULARY_VERSION = "0.1" as const;

export interface OccupationVocabularyEntryV1 {
  /** 《职业分类大典（2022 年版）》职业编码。 */
  occupation_code: string;
  occupation_name: string;
  aliases: readonly string[];
  /** 职业的默认职族；只在模型未给出 role_family 时兜底。 */
  role_family: Exclude<RoleFamily, "unknown">;
  /** 编码粒度或来源说明，便于复核。 */
  note: string;
}

export const OCCUPATION_VOCABULARY: readonly OccupationVocabularyEntryV1[] = [
  {
    occupation_code: "2-02-38-01",
    occupation_name: "人工智能工程技术人员",
    aliases: ["人工智能工程技术人员", "人工智能工程师", "ai工程师", "机器学习工程师", "深度学习工程师"],
    role_family: "ai_algorithm",
    note: "大典 2022 数字职业",
  },
  {
    occupation_code: "2-02-38-02",
    occupation_name: "物联网工程技术人员",
    aliases: ["物联网工程技术人员", "物联网工程师"],
    role_family: "hardware_engineering",
    note: "大典 2022 数字职业",
  },
  {
    occupation_code: "2-02-38-03",
    occupation_name: "大数据工程技术人员",
    aliases: ["大数据工程技术人员", "大数据工程师", "大数据开发工程师"],
    role_family: "data",
    note: "大典 2022 数字职业",
  },
  {
    occupation_code: "2-02-38-04",
    occupation_name: "云计算工程技术人员",
    aliases: ["云计算工程技术人员", "云计算工程师", "云平台工程师"],
    role_family: "ai_application_development",
    note: "大典 2022 数字职业",
  },
  {
    occupation_code: "2-02-38-05",
    occupation_name: "智能制造工程技术人员",
    aliases: ["智能制造工程技术人员", "智能制造工程师"],
    role_family: "manufacturing_quality",
    note: "大典 2022 数字职业",
  },
  {
    occupation_code: "2-02-38-06",
    occupation_name: "工业互联网工程技术人员",
    aliases: ["工业互联网工程技术人员", "工业互联网工程师"],
    role_family: "ai_application_development",
    note: "大典 2022 数字职业",
  },
  {
    occupation_code: "2-02-38-09",
    occupation_name: "集成电路工程技术人员",
    aliases: ["集成电路工程技术人员", "集成电路工程师", "芯片设计工程师", "ic设计工程师", "芯片验证工程师", "版图工程师"],
    role_family: "hardware_engineering",
    note: "大典 2022 数字职业",
  },
  {
    occupation_code: "2-02-38-10",
    occupation_name: "机器人工程技术人员",
    aliases: ["机器人工程技术人员", "机器人工程师", "机器人算法工程师"],
    role_family: "hardware_engineering",
    note: "大典 2022 数字职业",
  },
  {
    occupation_code: "2-02-10-03",
    occupation_name: "计算机软件工程技术人员",
    aliases: ["计算机软件工程技术人员", "软件工程师", "软件开发工程师", "后端开发工程师", "前端开发工程师", "全栈工程师"],
    role_family: "ai_application_development",
    note: "大典 2022 数字职业",
  },
  {
    occupation_code: "2-02-10-06",
    occupation_name: "嵌入式系统设计工程技术人员",
    aliases: ["嵌入式系统设计工程技术人员", "嵌入式工程师", "嵌入式软件工程师", "嵌入式硬件工程师", "嵌入式系统工程师"],
    role_family: "hardware_engineering",
    note: "大典 2022 数字职业",
  },
  {
    occupation_code: "2-02-10-07",
    occupation_name: "信息安全工程技术人员",
    aliases: ["信息安全工程技术人员", "信息安全工程师", "网络安全工程师"],
    role_family: "ai_application_development",
    note: "大典 2022 数字职业",
  },
  {
    occupation_code: "2-02-30-09",
    occupation_name: "数据分析处理工程技术人员",
    aliases: ["数据分析处理工程技术人员", "数据分析师", "数据分析工程师"],
    role_family: "data",
    note: "大典 2022 数字职业",
  },
  {
    occupation_code: "2-02-30-11",
    occupation_name: "供应链工程技术人员",
    aliases: ["供应链工程技术人员", "供应链工程师"],
    role_family: "corporate_functions",
    note: "大典 2022 数字职业",
  },
  {
    occupation_code: "2-02-07-07",
    occupation_name: "自动控制工程技术人员",
    aliases: ["自动控制工程技术人员", "自动化工程师", "自动控制工程师", "控制工程师"],
    role_family: "hardware_engineering",
    note: "大典 2022 数字职业",
  },
  {
    occupation_code: "2-02-07-11",
    occupation_name: "汽车工程技术人员",
    aliases: ["汽车工程技术人员", "汽车工程师", "整车工程师"],
    role_family: "hardware_engineering",
    note: "大典 2022 职业编码（地方人社目录核对）",
  },
  {
    occupation_code: "2-02-11",
    occupation_name: "电气工程技术人员",
    aliases: [
      "电气工程技术人员",
      "电力电子工程师",
      "电力电子工程技术人员",
      "电气工程师",
      "储能系统工程师",
      "电池系统工程师",
    ],
    role_family: "hardware_engineering",
    note: "大典 2022 小类代码，电力电子/储能方向无独立细类时使用",
  },
  {
    occupation_code: "2-02-34-02",
    occupation_name: "工业设计工程技术人员",
    aliases: ["工业设计工程技术人员", "工业设计师"],
    role_family: "ai_product_operations",
    note: "大典 2022 数字职业",
  },
  {
    occupation_code: "4-01-06-01",
    occupation_name: "电子商务师",
    aliases: ["电子商务师", "电商运营"],
    role_family: "ai_product_operations",
    note: "大典 2022 数字职业",
  },
  {
    occupation_code: "4-01-06-02",
    occupation_name: "互联网营销师",
    aliases: ["互联网营销师", "网络营销师"],
    role_family: "sales_business",
    note: "大典 2022 数字职业",
  },
  {
    occupation_code: "4-02-06-05",
    occupation_name: "供应链管理师",
    aliases: ["供应链管理师"],
    role_family: "corporate_functions",
    note: "大典 2022 数字职业",
  },
  {
    occupation_code: "4-04-05-01",
    occupation_name: "计算机程序设计员",
    aliases: ["计算机程序设计员", "程序员"],
    role_family: "ai_application_development",
    note: "大典 2022 数字职业",
  },
  {
    occupation_code: "4-04-05-02",
    occupation_name: "计算机软件测试员",
    aliases: ["计算机软件测试员", "软件测试工程师", "软件测试员"],
    role_family: "ai_application_development",
    note: "大典 2022 数字职业",
  },
  {
    occupation_code: "4-04-05-05",
    occupation_name: "人工智能训练师",
    aliases: ["人工智能训练师", "数据标注员"],
    role_family: "data",
    note: "大典 2022 数字职业",
  },
  {
    occupation_code: "4-04-05-07",
    occupation_name: "服务机器人应用技术员",
    aliases: ["服务机器人应用技术员"],
    role_family: "manufacturing_quality",
    note: "大典 2022 数字职业",
  },
  {
    occupation_code: "4-04-05-10",
    occupation_name: "数字孪生应用技术员",
    aliases: ["数字孪生应用技术员", "数字孪生工程师"],
    role_family: "ai_application_development",
    note: "大典 2022 数字职业",
  },
  {
    occupation_code: "4-07-02-05",
    occupation_name: "商务数据分析师",
    aliases: ["商务数据分析师", "商业分析师"],
    role_family: "data",
    note: "大典 2022 数字职业",
  },
  {
    occupation_code: "6-31-07-01",
    occupation_name: "工业机器人系统运维员",
    aliases: ["工业机器人系统运维员", "工业机器人运维员", "机器人运维员"],
    role_family: "manufacturing_quality",
    note: "大典 2022 数字职业",
  },
  {
    occupation_code: "6-31-07-02",
    occupation_name: "工业视觉系统运维员",
    aliases: ["工业视觉系统运维员", "工业视觉运维员"],
    role_family: "manufacturing_quality",
    note: "大典 2022 数字职业",
  },
  {
    occupation_code: "6-31-07-03",
    occupation_name: "工业机器人系统操作员",
    aliases: ["工业机器人系统操作员", "工业机器人操作员"],
    role_family: "manufacturing_quality",
    note: "大典 2022 数字职业",
  },
];

export interface OccupationVocabularyMatchV1 {
  occupation_code: string;
  occupation_name: string;
  role_family: Exclude<RoleFamily, "unknown">;
  matched_term: string;
  match_type: "exact" | "contains";
}

function normalizeOccupationTerm(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\s\u3000、，,。；;：:（）()《》〈〉【】\[\]\-—_/\\·]/g, "");
}

/**
 * 职业文本 → 受控职业词表。精确优先，其次包含匹配并取最长词；
 * 匹配不到返回 null，不把相近职业硬塞进某个编码。
 */
export function resolveOccupationVocabulary(text: string): OccupationVocabularyMatchV1 | null {
  const normalized = normalizeOccupationTerm(text);
  if (normalized.length === 0) return null;

  let best: { entry: OccupationVocabularyEntryV1; term: string; type: "exact" | "contains" } | null = null;
  for (const entry of OCCUPATION_VOCABULARY) {
    for (const candidate of [entry.occupation_name, ...entry.aliases]) {
      const term = normalizeOccupationTerm(candidate);
      if (term.length === 0) continue;
      if (normalized === term) {
        return {
          occupation_code: entry.occupation_code,
          occupation_name: entry.occupation_name,
          role_family: entry.role_family,
          matched_term: candidate,
          match_type: "exact",
        };
      }
      if (!normalized.includes(term) && !(normalized.length >= 2 && term.includes(normalized))) continue;
      if (best === null || term.length > normalizeOccupationTerm(best.term).length) {
        best = { entry, term: candidate, type: "contains" };
      }
    }
  }

  if (best === null) return null;
  return {
    occupation_code: best.entry.occupation_code,
    occupation_name: best.entry.occupation_name,
    role_family: best.entry.role_family,
    matched_term: best.term,
    match_type: best.type,
  };
}

/**
 * 精确命中某职业条目时，返回该条目的全部写法（职业名 + 别名），供岗位搜索做同义扩展。
 *
 * 只认**精确**相等：岗位搜索会把关键词当子串匹配，若这里也做 contains，「工程师」这种泛词会被
 * 扩成某一个具体职业，把无关岗位塞进结果。匹配不到返回空数组。
 */
export function occupationAliasesForExactTerm(term: string): string[] {
  const normalized = normalizeOccupationTerm(term);
  if (normalized === "") return [];
  for (const entry of OCCUPATION_VOCABULARY) {
    for (const candidate of [entry.occupation_name, ...entry.aliases]) {
      if (normalizeOccupationTerm(candidate) === normalized) return [entry.occupation_name, ...entry.aliases];
    }
  }
  return [];
}

/** 给抽取 prompt 的紧凑职业词表。 */
export function formatOccupationVocabularyForPrompt(): string {
  return OCCUPATION_VOCABULARY.map(
    (entry) => `${entry.occupation_code}\t${entry.occupation_name}（${entry.aliases.slice(0, 3).join("、")}）`,
  ).join("\n");
}
