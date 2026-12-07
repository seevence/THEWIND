import type { IndustryChainId } from "./industry-chains.ts";

/**
 * 政策行业受控词表（0.1）。
 *
 * 目的：模型抽取的 industry_name 经常同义发散（储能/新型储能/电化学储能），
 * 下游产业链匹配与统计会被拆成多个行业。这里给出一份稳定词表：
 * - 能命中词表时，industry_code 用本词表的稳定代码，industry_name 归一为规范名；
 * - 命中不了就保留原文，不强行归类、不编造代码。
 *
 * 代码分两类：
 * - `IND_*`：与 8 条产业链对齐的内部稳定代码；
 * - GB/T 4754-2017 门类/大类代码：只用于通用行业，`gb_t_4754_code` 同步保留。
 *
 * 词表只做确定性字符串匹配，不做语义相似；扩充词表必须同步跑抽取与匹配测试。
 */
export const INDUSTRY_VOCABULARY_VERSION = "0.1" as const;

export interface IndustryVocabularyEntryV1 {
  /** 政策抽取结果里写入 industry_code 的稳定值。 */
  industry_code: string;
  /** 规范行业名；命中别名时统一改写为该名称。 */
  industry_name: string;
  /** 同义词/近义词；按长度优先匹配，越长越具体。 */
  aliases: readonly string[];
  /** 对应的 GB/T 4754-2017 门类或大类代码，仅作参考。 */
  gb_t_4754_code: string | null;
  /** 与产业链词典对齐；通用行业为 null。 */
  chain_id: IndustryChainId | null;
}

export const INDUSTRY_VOCABULARY: readonly IndustryVocabularyEntryV1[] = [
  {
    industry_code: "IND_AI",
    industry_name: "人工智能",
    aliases: ["人工智能", "生成式人工智能", "通用人工智能", "大模型", "智能体", "ai"],
    gb_t_4754_code: "I65",
    chain_id: "ai",
  },
  {
    industry_code: "IND_SOFTWARE",
    industry_name: "软件和信息技术服务业",
    aliases: ["软件和信息技术服务业", "信息技术服务业", "软件产业", "软件业", "工业软件", "软件"],
    gb_t_4754_code: "I65",
    chain_id: "software",
  },
  {
    industry_code: "IND_SEMICONDUCTOR",
    industry_name: "半导体和集成电路",
    aliases: ["半导体", "集成电路", "芯片", "晶圆制造", "封装测试", "半导体设备"],
    gb_t_4754_code: "C39",
    chain_id: "semiconductor",
  },
  {
    industry_code: "IND_POWER_STORAGE",
    industry_name: "新型储能",
    aliases: [
      "新型储能",
      "储能电池",
      "储能变流器",
      "电化学储能",
      "电力电子",
      "锂离子电池",
      "动力电池",
      "新能源电池",
      "逆变器",
      "储能",
    ],
    gb_t_4754_code: "C38",
    chain_id: "power_electronics_storage",
  },
  {
    industry_code: "IND_AUTO_ELECTRONICS",
    industry_name: "汽车电子",
    aliases: ["汽车电子", "智能网联汽车", "新能源汽车", "车载电子", "智能座舱", "自动驾驶"],
    gb_t_4754_code: "C36",
    chain_id: "automotive_electronics",
  },
  {
    industry_code: "IND_ROBOTICS",
    industry_name: "机器人",
    aliases: ["机器人", "工业机器人", "服务机器人", "机器人本体"],
    gb_t_4754_code: "C35",
    chain_id: "robotics",
  },
  {
    industry_code: "IND_MEDICAL_DEVICE",
    industry_name: "医疗器械",
    aliases: ["医疗器械", "医疗电子", "高端医疗装备", "医学影像设备", "体外诊断", "医用耗材"],
    gb_t_4754_code: "C35",
    chain_id: "medical_electronics",
  },
  {
    industry_code: "IND_SMART_MANUFACTURING",
    industry_name: "智能制造",
    aliases: ["智能制造", "工业互联网", "智能工厂"],
    gb_t_4754_code: "C",
    chain_id: "manufacturing",
  },
  {
    industry_code: "IND_MANUFACTURING",
    industry_name: "制造业",
    aliases: ["制造业", "制造"],
    gb_t_4754_code: "C",
    chain_id: null,
  },
  {
    industry_code: "IND_HIGH_END_MANUFACTURING",
    industry_name: "高端制造",
    aliases: ["高端制造", "高端装备制造", "高端装备", "先进制造业", "先进制造"],
    gb_t_4754_code: "C",
    chain_id: "manufacturing",
  },
  {
    industry_code: "IND_BIOMEDICINE",
    industry_name: "生物医药",
    aliases: ["生物医药", "生物制药", "生物制造", "创新药", "生物技术"],
    gb_t_4754_code: "C27",
    chain_id: null,
  },
  {
    industry_code: "IND_EMBODIED_AI",
    industry_name: "具身智能",
    aliases: ["具身智能", "具身机器人", "人形机器人"],
    gb_t_4754_code: "C35",
    chain_id: "robotics",
  },
  {
    industry_code: "IND_NEW_MATERIALS",
    industry_name: "新材料",
    aliases: ["新材料", "先进材料", "材料产业"],
    gb_t_4754_code: "C",
    chain_id: null,
  },
  {
    industry_code: "IND_NEW_ENERGY",
    industry_name: "新能源",
    aliases: ["新能源", "清洁能源", "可再生能源", "光伏", "风电"],
    gb_t_4754_code: "D",
    chain_id: null,
  },
  {
    industry_code: "IND_LOW_ALTITUDE",
    industry_name: "低空经济",
    aliases: ["低空经济", "无人机", "eVTOL", "通用航空"],
    gb_t_4754_code: "C37",
    chain_id: null,
  },
  {
    industry_code: "IND_COMMERCIAL_SPACE",
    industry_name: "商业航天",
    aliases: ["商业航天", "航天产业", "卫星互联网", "商业卫星"],
    gb_t_4754_code: "C37",
    chain_id: null,
  },
  {
    industry_code: "IND_QUANTUM",
    industry_name: "量子科技",
    aliases: ["量子科技", "量子计算", "量子通信", "量子信息"],
    gb_t_4754_code: "I",
    chain_id: null,
  },
  {
    industry_code: "IND_HYDROGEN",
    industry_name: "氢能",
    aliases: ["氢能", "绿氢", "氢燃料电池"],
    gb_t_4754_code: "D",
    chain_id: null,
  },
  {
    industry_code: "IND_BCI",
    industry_name: "脑机接口",
    aliases: ["脑机接口", "脑科学"],
    gb_t_4754_code: "C35",
    chain_id: null,
  },
  {
    industry_code: "IND_6G",
    industry_name: "第六代移动通信",
    aliases: ["第六代移动通信", "6G"],
    gb_t_4754_code: "I",
    chain_id: null,
  },
  {
    industry_code: "IND_DIGITAL_ECONOMY",
    industry_name: "数字经济",
    aliases: ["数字经济", "平台经济", "数据产业"],
    gb_t_4754_code: "I",
    chain_id: null,
  },
  {
    industry_code: "IND_SILVER_ECONOMY",
    industry_name: "银发经济",
    aliases: ["银发经济", "养老服务", "养老产业", "托育服务"],
    gb_t_4754_code: "Q",
    chain_id: null,
  },
  {
    industry_code: "IND_MODERN_AGRICULTURE",
    industry_name: "现代农业",
    aliases: ["现代农业", "智慧农业", "农业科技"],
    gb_t_4754_code: "A",
    chain_id: null,
  },
  {
    industry_code: "IND_CULTURAL_TOURISM",
    industry_name: "文化旅游",
    aliases: ["文化旅游", "文旅", "旅游业", "旅游"],
    gb_t_4754_code: "R",
    chain_id: null,
  },
  {
    industry_code: "IND_MODERN_LOGISTICS",
    industry_name: "现代物流",
    aliases: ["现代物流", "智慧物流", "物流产业"],
    gb_t_4754_code: "G",
    chain_id: null,
  },
  {
    industry_code: "IND_INFO",
    industry_name: "信息传输、软件和信息技术服务业",
    aliases: ["信息传输、软件和信息技术服务业", "信息传输软件和信息技术服务业", "信息传输"],
    gb_t_4754_code: "I",
    chain_id: null,
  },
  {
    industry_code: "IND_RESEARCH",
    industry_name: "科学研究和技术服务业",
    aliases: ["科学研究和技术服务业", "科技服务业", "研发服务"],
    gb_t_4754_code: "M",
    chain_id: null,
  },
  {
    industry_code: "IND_POWER",
    industry_name: "电力、热力、燃气及水生产和供应业",
    aliases: ["电力、热力、燃气及水生产和供应业", "电力热力燃气及水生产和供应业", "电力", "能源"],
    gb_t_4754_code: "D",
    chain_id: null,
  },
  {
    industry_code: "IND_CONSTRUCTION",
    industry_name: "建筑业",
    aliases: ["建筑业", "建筑"],
    gb_t_4754_code: "E",
    chain_id: null,
  },
  {
    industry_code: "IND_RETAIL",
    industry_name: "批发和零售业",
    aliases: ["批发和零售业", "批发零售", "零售", "商贸"],
    gb_t_4754_code: "F",
    chain_id: null,
  },
  {
    industry_code: "IND_LOGISTICS",
    industry_name: "交通运输、仓储和邮政业",
    aliases: ["交通运输、仓储和邮政业", "交通运输", "仓储", "物流", "邮政"],
    gb_t_4754_code: "G",
    chain_id: null,
  },
  {
    industry_code: "IND_FINANCE",
    industry_name: "金融业",
    aliases: ["金融业", "金融"],
    gb_t_4754_code: "J",
    chain_id: null,
  },
  {
    industry_code: "IND_EDUCATION",
    industry_name: "教育",
    aliases: ["教育"],
    gb_t_4754_code: "P",
    chain_id: null,
  },
  {
    industry_code: "IND_HEALTH",
    industry_name: "卫生和社会工作",
    aliases: ["卫生和社会工作", "医疗卫生", "卫生健康", "卫生", "医疗"],
    gb_t_4754_code: "Q",
    chain_id: null,
  },
  {
    industry_code: "IND_AGRICULTURE",
    industry_name: "农、林、牧、渔业",
    aliases: ["农、林、牧、渔业", "农林牧渔业", "农业", "林业", "牧业", "渔业"],
    gb_t_4754_code: "A",
    chain_id: null,
  },
  {
    industry_code: "IND_CULTURE",
    industry_name: "文化、体育和娱乐业",
    aliases: ["文化、体育和娱乐业", "文体娱乐", "文化", "体育", "娱乐"],
    gb_t_4754_code: "R",
    chain_id: null,
  },
];

export interface IndustryVocabularyMatchV1 {
  industry_code: string;
  industry_name: string;
  matched_term: string;
  match_type: "exact" | "contains";
  gb_t_4754_code: string | null;
  chain_id: IndustryChainId | null;
}

/** 归一化：去空白与常见标点，英文小写；保留中文与字母数字。 */
export function normalizeIndustryTerm(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\s\u3000、，,。；;：:（）()《》〈〉【】\[\]\-—_/\\·]/g, "");
}

/**
 * 政策行业文本 → 受控词表。
 * 先精确匹配，再包含匹配并取最长命中词；都无法命中返回 null，不猜测。
 */
export function resolveIndustryVocabulary(text: string): IndustryVocabularyMatchV1 | null {
  const normalized = normalizeIndustryTerm(text);
  if (normalized.length === 0) return null;

  let best: { entry: IndustryVocabularyEntryV1; term: string; type: "exact" | "contains" } | null = null;

  for (const entry of INDUSTRY_VOCABULARY) {
    for (const candidate of [entry.industry_name, ...entry.aliases]) {
      const term = normalizeIndustryTerm(candidate);
      if (term.length === 0) continue;
      if (normalized === term) {
        return {
          industry_code: entry.industry_code,
          industry_name: entry.industry_name,
          matched_term: candidate,
          match_type: "exact",
          gb_t_4754_code: entry.gb_t_4754_code,
          chain_id: entry.chain_id,
        };
      }
      if (!normalized.includes(term) && !(normalized.length >= 2 && term.includes(normalized))) continue;
      if (best === null || term.length > normalizeIndustryTerm(best.term).length) {
        best = { entry, term: candidate, type: "contains" };
      }
    }
  }

  if (best === null) return null;
  return {
    industry_code: best.entry.industry_code,
    industry_name: best.entry.industry_name,
    matched_term: best.term,
    match_type: best.type,
    gb_t_4754_code: best.entry.gb_t_4754_code,
    chain_id: best.entry.chain_id,
  };
}

/** 给抽取 prompt 的紧凑词表；只列代码、规范名和 4 个别名，避免 prompt 过长。 */
export function formatIndustryVocabularyForPrompt(): string {
  return INDUSTRY_VOCABULARY.map(
    (entry) => `${entry.industry_code}\t${entry.industry_name}（${entry.aliases.slice(0, 4).join("、")}）`,
  ).join("\n");
}
