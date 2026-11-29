import type { RoleFamily } from "../contracts/index.ts";

/**
 * 产业链词典（0.1）：政策目标行业 → 产业链节点 → 岗位职族/技能。
 *
 * 口径：
 * - 只维护与当前岗位库能对上的 8 条链；匹配是确定性字符串命中，不做语义猜测。
 * - 政策侧只认链名/节点别名；岗位侧必须职族命中且标题或技能至少再命中一项，
 *   避免「硬件工程师」这种泛化标题被强塞进某条链。
 * - 别名要足够具体：不收录「ai」「储能」「汽车」这类裸词，防止顺带提及造成误报。
 * - 词典升级必须同步跑 policy-job-match 与 policy-eval 的回归测试。
 */
export const INDUSTRY_CHAIN_DICTIONARY_VERSION = "0.1" as const;

export type IndustryChainId = string;

export interface IndustryChainNodeV1 {
  node_id: string;
  name: string;
  /** 政策行业/链节点文本中的命中词，必须具体。 */
  aliases: readonly string[];
  /** 该节点对应的岗位职族；只作岗位侧映射，不用于政策命中。 */
  role_families: readonly RoleFamily[];
  /** 技能 ID 取自 SKILL_ALIASES 的值域。 */
  skills: readonly string[];
  /** 岗位标题中的命中词。 */
  title_keywords: readonly string[];
}

export interface IndustryChainV1 {
  chain_id: IndustryChainId;
  name: string;
  aliases: readonly string[];
  nodes: readonly IndustryChainNodeV1[];
}

export const INDUSTRY_CHAINS: readonly IndustryChainV1[] = [
  {
    chain_id: "ai",
    name: "人工智能",
    aliases: ["人工智能", "artificial intelligence", "生成式人工智能", "大模型", "智能体"],
    nodes: [
      {
        node_id: "ai_compute",
        name: "算力/基础设施",
        aliases: ["算力", "智算中心", "人工智能服务器", "ai服务器", "算力中心"],
        role_families: ["ai_algorithm", "ai_application_development", "data"],
        skills: ["kubernetes", "docker", "distributed_systems", "linux", "python"],
        title_keywords: ["算力", "智算", "gpu", "昇腾", "ai基础设施"],
      },
      {
        node_id: "ai_framework",
        name: "框架/推理平台",
        aliases: ["深度学习框架", "推理框架", "训练框架", "ai框架", "模型压缩", "推理引擎"],
        role_families: ["ai_algorithm", "ai_application_development"],
        skills: ["pytorch", "tensorflow", "cpp", "python", "distributed_systems"],
        title_keywords: ["框架", "推理引擎", "模型压缩", "cuda", "编译器"],
      },
      {
        node_id: "ai_model",
        name: "模型/算法",
        aliases: ["人工智能算法", "机器学习", "深度学习", "大模型训练", "计算机视觉", "自然语言处理"],
        role_families: ["ai_algorithm"],
        skills: [
          "machine_learning",
          "deep_learning",
          "natural_language_processing",
          "computer_vision",
          "large_language_models",
          "pytorch",
          "tensorflow",
        ],
        title_keywords: ["算法", "机器学习", "深度学习", "nlp", "自然语言", "视觉", "大模型", "llm"],
      },
      {
        node_id: "ai_application",
        name: "应用/解决方案",
        aliases: ["人工智能应用", "ai应用", "智能体应用", "行业大模型", "人工智能解决方案"],
        role_families: ["ai_application_development", "ai_product_operations"],
        skills: [
          "large_language_models",
          "retrieval_augmented_generation",
          "ai_agents",
          "prompt_engineering",
          "fine_tuning",
        ],
        title_keywords: ["ai应用", "智能体", "agent", "rag", "大模型应用", "ai产品"],
      },
      {
        node_id: "ai_data_service",
        name: "数据服务",
        aliases: ["数据标注", "人工智能数据", "语料", "训练数据集", "数据服务"],
        role_families: ["data"],
        skills: ["data_engineering", "data_analysis", "data_science"],
        title_keywords: ["数据标注", "语料", "数据服务", "数据集"],
      },
    ],
  },
  {
    chain_id: "software",
    name: "软件与信息服务",
    aliases: ["软件", "信息技术服务", "软件和信息技术服务业", "工业软件"],
    nodes: [
      {
        node_id: "base_software",
        name: "基础软件",
        aliases: ["基础软件", "操作系统", "数据库", "中间件", "编译器"],
        role_families: ["ai_application_development"],
        skills: ["linux", "cpp", "mysql", "postgresql"],
        title_keywords: ["操作系统", "数据库", "中间件", "编译器", "内核"],
      },
      {
        node_id: "application_software",
        name: "应用软件",
        aliases: ["应用软件", "行业软件", "管理软件", "erp", "saas"],
        role_families: ["ai_application_development", "ai_product_operations"],
        skills: ["java", "javascript", "typescript", "react", "python"],
        title_keywords: ["应用软件", "erp", "saas", "管理软件", "行业软件"],
      },
      {
        node_id: "cloud_service",
        name: "云服务/云平台",
        aliases: ["云计算", "云服务", "云平台", "iaas", "paas"],
        role_families: ["ai_application_development", "data"],
        skills: ["kubernetes", "docker", "microservices", "distributed_systems", "linux"],
        title_keywords: ["云计算", "云平台", "云服务", "paas", "iaas"],
      },
      {
        node_id: "dev_test_ops",
        name: "测试/运维",
        aliases: ["软件测试", "运维服务", "devops", "sre"],
        role_families: ["ai_application_development"],
        skills: ["linux", "docker", "kubernetes", "python"],
        title_keywords: ["测试开发", "运维", "devops", "sre"],
      },
      {
        node_id: "software_product",
        name: "软件产品/运营",
        aliases: ["软件产品", "软件运营", "产品运营"],
        role_families: ["ai_product_operations"],
        skills: ["product_design", "user_research", "growth_operations"],
        title_keywords: ["产品经理", "产品运营", "软件产品"],
      },
    ],
  },
  {
    chain_id: "semiconductor",
    name: "半导体/集成电路",
    aliases: ["半导体", "集成电路", "芯片", "晶圆制造", "封装测试"],
    nodes: [
      {
        node_id: "ic_design",
        name: "芯片设计/验证",
        aliases: ["集成电路设计", "芯片设计", "ic设计", "版图设计", "数字电路", "模拟电路"],
        role_families: ["hardware_engineering"],
        skills: ["cpp"],
        title_keywords: ["芯片设计", "ic设计", "版图", "数字电路", "模拟电路", "soc", "asic", "验证工程师"],
      },
      {
        node_id: "wafer_fab",
        name: "晶圆制造/工艺",
        aliases: ["晶圆制造", "半导体工艺", "制程", "光刻", "刻蚀", "薄膜", "清洗", "量测"],
        role_families: ["hardware_engineering", "manufacturing_quality"],
        skills: [],
        title_keywords: ["晶圆", "光刻", "刻蚀", "薄膜", "量测", "制程", "工艺工程师"],
      },
      {
        node_id: "packaging_test",
        name: "封装测试",
        aliases: ["封装测试", "先进封装", "芯片封装"],
        role_families: ["hardware_engineering", "manufacturing_quality"],
        skills: [],
        title_keywords: ["封装", "cp测试", "ft测试", "芯片测试"],
      },
      {
        node_id: "semiconductor_equipment",
        name: "半导体设备/零部件",
        aliases: ["半导体设备", "集成电路设备", "半导体零部件", "真空设备"],
        role_families: ["hardware_engineering", "manufacturing_quality"],
        skills: [],
        title_keywords: ["半导体设备", "设备工程师", "真空", "射频电源", "零部件"],
      },
      {
        node_id: "eda",
        name: "EDA/设计工具",
        aliases: ["eda", "集成电路设计工具", "电子设计自动化"],
        role_families: ["ai_application_development", "hardware_engineering"],
        skills: ["cpp", "algorithms"],
        title_keywords: ["eda", "设计工具", "自动化设计"],
      },
    ],
  },
  {
    chain_id: "power_electronics_storage",
    name: "电力电子/新型储能",
    aliases: ["新型储能", "储能", "电力电子", "新能源电池", "锂离子电池"],
    nodes: [
      {
        node_id: "cell",
        name: "电芯/电池",
        aliases: ["电芯", "储能电池", "锂离子电池", "动力电池", "正极材料", "负极材料", "电解液", "隔膜", "电池材料"],
        role_families: ["hardware_engineering", "manufacturing_quality"],
        skills: [],
        title_keywords: ["电芯", "电池", "正极", "负极", "电解液", "隔膜"],
      },
      {
        node_id: "pcs",
        name: "储能变流器/PCS",
        aliases: ["储能变流器", "pcs", "逆变器", "功率器件", "igbt", "碳化硅"],
        role_families: ["hardware_engineering"],
        skills: [],
        title_keywords: ["pcs", "变流器", "逆变器", "电力电子", "功率器件", "igbt", "sic"],
      },
      {
        node_id: "bms",
        name: "电池管理/BMS",
        aliases: ["bms", "电池管理系统", "电池管理"],
        role_families: ["hardware_engineering", "ai_application_development"],
        skills: ["cpp"],
        title_keywords: ["bms", "电池管理"],
      },
      {
        node_id: "ems",
        name: "能量管理/EMS",
        aliases: ["ems", "能量管理系统", "能量管理"],
        role_families: ["ai_algorithm", "ai_application_development", "hardware_engineering"],
        skills: ["cpp", "python", "data_analysis"],
        title_keywords: ["ems", "能量管理系统", "储能能量管理"],
      },
      {
        node_id: "system_integration",
        name: "系统集成",
        aliases: ["储能系统集成", "储能系统", "系统集成"],
        role_families: ["hardware_engineering", "manufacturing_quality"],
        skills: [],
        title_keywords: ["储能系统集成", "储能系统", "储能集成"],
      },
      {
        node_id: "station_operation",
        name: "电站运营/运维",
        aliases: ["储能电站", "电站运营", "储能运维"],
        role_families: ["manufacturing_quality", "sales_business"],
        skills: [],
        title_keywords: ["储能电站", "电站运维", "电站运营"],
      },
    ],
  },
  {
    chain_id: "automotive_electronics",
    name: "汽车电子",
    aliases: ["汽车电子", "智能网联汽车", "新能源汽车", "智能网联"],
    nodes: [
      {
        node_id: "vehicle_electronics",
        name: "车载电子/域控",
        aliases: ["车载电子", "域控制器", "车规级电子", "汽车电子电气"],
        role_families: ["hardware_engineering"],
        skills: ["cpp"],
        title_keywords: ["车载", "域控", "域控制器", "车规", "ecu", "电子电气"],
      },
      {
        node_id: "smart_cockpit",
        name: "智能座舱",
        aliases: ["智能座舱", "车载信息娱乐", "车机系统"],
        role_families: ["ai_application_development", "hardware_engineering"],
        skills: ["cpp", "javascript"],
        title_keywords: ["智能座舱", "座舱", "车机", "hmi"],
      },
      {
        node_id: "autonomous_driving",
        name: "自动驾驶/感知",
        aliases: ["自动驾驶", "智能驾驶", "高级辅助驾驶", "激光雷达", "毫米波雷达"],
        role_families: ["ai_algorithm", "hardware_engineering"],
        skills: ["computer_vision", "cpp", "deep_learning", "machine_learning"],
        title_keywords: ["自动驾驶", "智能驾驶", "adas", "感知", "激光雷达", "毫米波"],
      },
      {
        node_id: "powertrain",
        name: "三电/电驱",
        aliases: ["三电系统", "电驱动", "动力总成", "电机电控"],
        role_families: ["hardware_engineering", "manufacturing_quality"],
        skills: [],
        title_keywords: ["三电", "电驱", "电机", "电控", "动力总成"],
      },
      {
        node_id: "automotive_quality",
        name: "车规测试/质量",
        aliases: ["整车试验", "车规认证", "汽车质量"],
        role_families: ["manufacturing_quality"],
        skills: [],
        title_keywords: ["车规", "整车试验", "道路试验", "汽车质量"],
      },
    ],
  },
  {
    chain_id: "robotics",
    name: "机器人",
    aliases: ["机器人", "人形机器人", "工业机器人", "服务机器人"],
    nodes: [
      {
        node_id: "robot_body",
        name: "本体/结构",
        aliases: ["机器人本体", "机器人结构", "机器人关节"],
        role_families: ["hardware_engineering"],
        skills: [],
        title_keywords: ["机器人本体", "机械结构", "结构设计", "关节"],
      },
      {
        node_id: "servo_drive",
        name: "伺服/驱动",
        aliases: ["伺服系统", "伺服驱动器", "减速器", "机器人驱动"],
        role_families: ["hardware_engineering"],
        skills: ["cpp"],
        title_keywords: ["伺服", "驱动器", "电机控制", "减速器"],
      },
      {
        node_id: "control_algorithm",
        name: "运动控制/控制算法",
        aliases: ["运动控制", "机器人控制", "轨迹规划"],
        role_families: ["ai_algorithm", "ai_application_development"],
        skills: ["cpp", "algorithms"],
        title_keywords: ["运动控制", "控制算法", "轨迹规划", "机器人算法"],
      },
      {
        node_id: "perception_algorithm",
        name: "感知/导航",
        aliases: ["机器人视觉", "机器人导航", "同步定位与建图"],
        role_families: ["ai_algorithm"],
        skills: ["computer_vision", "cpp", "deep_learning"],
        title_keywords: ["slam", "导航", "视觉感知", "机器人视觉"],
      },
      {
        node_id: "robot_integration",
        name: "系统集成/调试",
        aliases: ["机器人系统集成", "机器人调试", "自动化集成"],
        role_families: ["manufacturing_quality", "hardware_engineering"],
        skills: [],
        title_keywords: ["机器人集成", "调试工程师", "自动化集成"],
      },
    ],
  },
  {
    chain_id: "medical_electronics",
    name: "医疗电子/医疗器械",
    aliases: ["医疗器械", "医疗电子", "高端医疗装备", "体外诊断"],
    nodes: [
      {
        node_id: "medical_imaging",
        name: "医学影像",
        aliases: ["医学影像", "影像设备", "医用影像"],
        role_families: ["hardware_engineering", "ai_algorithm"],
        skills: ["computer_vision"],
        title_keywords: ["医学影像", "影像设备", "ct", "mri", "超声"],
      },
      {
        node_id: "patient_monitoring",
        name: "监护/生命支持",
        aliases: ["监护仪", "生命支持设备", "呼吸机", "输液泵"],
        role_families: ["hardware_engineering", "manufacturing_quality"],
        skills: [],
        title_keywords: ["监护仪", "生命支持", "呼吸机", "输液泵"],
      },
      {
        node_id: "ivd",
        name: "体外诊断",
        aliases: ["体外诊断", "ivd", "诊断试剂", "检验设备"],
        role_families: ["hardware_engineering", "manufacturing_quality"],
        skills: [],
        title_keywords: ["体外诊断", "ivd", "试剂", "检验设备"],
      },
      {
        node_id: "medical_software",
        name: "医疗软件/算法",
        aliases: ["医疗软件", "医疗人工智能", "辅助诊断", "影像算法"],
        role_families: ["ai_algorithm", "ai_application_development"],
        skills: ["computer_vision", "deep_learning", "machine_learning"],
        title_keywords: ["医疗软件", "医疗算法", "辅助诊断", "影像算法"],
      },
      {
        node_id: "medical_regulatory",
        name: "注册/质量",
        aliases: ["医疗器械注册", "医疗器械质量", "法规注册"],
        role_families: ["manufacturing_quality", "corporate_functions"],
        skills: [],
        title_keywords: ["医疗器械注册", "注册工程师", "医疗器械质量", "法规注册"],
      },
    ],
  },
  {
    chain_id: "manufacturing",
    name: "智能制造",
    aliases: ["智能制造", "制造业", "工业互联网", "先进制造业"],
    nodes: [
      {
        node_id: "smart_factory",
        name: "智能工厂/自动化",
        aliases: ["智能工厂", "自动化产线", "工业互联网", "数字化车间"],
        role_families: ["manufacturing_quality", "hardware_engineering"],
        skills: ["docker", "microservices", "data_engineering"],
        title_keywords: ["智能工厂", "自动化", "产线", "plc", "工业互联网"],
      },
      {
        node_id: "process_engineering",
        name: "工艺工程",
        aliases: ["工艺工程", "制造工艺", "生产工艺"],
        role_families: ["manufacturing_quality"],
        skills: [],
        title_keywords: ["工艺工程师", "工艺", "制程"],
      },
      {
        node_id: "quality_engineering",
        name: "质量工程",
        aliases: ["质量工程", "质量管理", "品质管理"],
        role_families: ["manufacturing_quality"],
        skills: [],
        title_keywords: ["质量工程师", "sqe", "pqe", "品质"],
      },
      {
        node_id: "equipment_maintenance",
        name: "设备维护",
        aliases: ["设备维护", "设备管理", "产线维护"],
        role_families: ["manufacturing_quality"],
        skills: [],
        title_keywords: ["设备工程师", "设备维护", "维修"],
      },
      {
        node_id: "supply_chain_planning",
        name: "供应链/计划",
        aliases: ["供应链管理", "生产计划", "采购管理"],
        role_families: ["corporate_functions", "manufacturing_quality"],
        skills: [],
        title_keywords: ["供应链", "生产计划", "采购", "物流"],
      },
    ],
  },
];

export interface IndustryChainMatchV1 {
  chain_id: IndustryChainId;
  chain_name: string;
  node_id: string | null;
  node_name: string | null;
  matched_alias: string;
  /** node 表示命中具体环节；chain 只命中了链名，链路更粗。 */
  scope: "chain" | "node";
}

function includesAlias(text: string, alias: string): boolean {
  const normalized = alias.trim().toLowerCase();
  if (normalized.length === 0) return false;
  // 纯 ASCII 关键词要求词边界，避免 MEMS 命中 EMS、PCBA 命中 PCS。
  if (!/^[a-z0-9+#./ -]+$/.test(normalized)) return text.includes(normalized);
  let index = text.indexOf(normalized);
  while (index !== -1) {
    const before = text[index - 1] ?? "";
    const after = text[index + normalized.length] ?? "";
    if (!/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after)) return true;
    index = text.indexOf(normalized, index + 1);
  }
  return false;
}

/**
 * 政策行业/链节点文本 → 产业链节点。每条链优先返回节点级命中；
 * 只命中链名时返回 scope=chain、node=null。同一链不重复返回。
 */
export class IndustryChainValidationError extends Error {
  override name: "IndustryChainValidationError" = "IndustryChainValidationError";
}

const ROLE_FAMILY_VALUES = new Set<string>([
  "ai_algorithm",
  "ai_application_development",
  "data",
  "ai_product_operations",
  "hardware_engineering",
  "manufacturing_quality",
  "sales_business",
  "corporate_functions",
  "unknown",
]);

function documentRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new IndustryChainValidationError(`${label} 必须是 JSON 对象。`);
  }
  return value as Record<string, unknown>;
}

function requiredText(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new IndustryChainValidationError(`${label} 必须是非空字符串。`);
  }
  return value.trim();
}

function stringArray(value: unknown, label: string, allowEmpty = true): string[] {
  if (!Array.isArray(value)) throw new IndustryChainValidationError(`${label} 必须是数组。`);
  if (!allowEmpty && value.length === 0) {
    throw new IndustryChainValidationError(`${label} 不能为空。`);
  }
  return value.map((item, index) => requiredText(item, `${label}[${index}]`));
}

export function parseIndustryChainDocument(value: unknown): IndustryChainV1 {
  const document = documentRecord(value, "产业链文档");
  if (!Array.isArray(document.nodes) || document.nodes.length === 0) {
    throw new IndustryChainValidationError("nodes 必须是非空数组。");
  }
  const nodes = document.nodes.map((value, index): IndustryChainNodeV1 => {
    const node = documentRecord(value, `nodes[${index}]`);
    const roleFamilies = stringArray(node.role_families, `nodes[${index}].role_families`);
    for (const roleFamily of roleFamilies) {
      if (!ROLE_FAMILY_VALUES.has(roleFamily)) {
        throw new IndustryChainValidationError(`nodes[${index}].role_families 含非法职族：${roleFamily}。`);
      }
    }
    return {
      node_id: requiredText(node.node_id, `nodes[${index}].node_id`),
      name: requiredText(node.name, `nodes[${index}].name`),
      aliases: stringArray(node.aliases, `nodes[${index}].aliases`, false),
      role_families: roleFamilies as RoleFamily[],
      skills: stringArray(node.skills, `nodes[${index}].skills`),
      title_keywords: stringArray(node.title_keywords, `nodes[${index}].title_keywords`),
    };
  });
  return {
    chain_id: requiredText(document.chain_id, "chain_id"),
    name: requiredText(document.name, "name"),
    aliases: stringArray(document.aliases, "aliases", false),
    nodes,
  };
}

export function mergeIndustryChains(
  base: readonly IndustryChainV1[],
  overrides: readonly IndustryChainV1[],
): IndustryChainV1[] {
  const merged = new Map<string, IndustryChainV1>();
  for (const chain of base) merged.set(chain.chain_id, chain);
  for (const chain of overrides) merged.set(chain.chain_id, chain);
  return [...merged.values()];
}

export function matchIndustryChain(
  text: string,
  chains: readonly IndustryChainV1[] = INDUSTRY_CHAINS,
): IndustryChainMatchV1[] {
  const haystack = text.trim().toLowerCase();
  if (haystack.length === 0) return [];

  const matches: IndustryChainMatchV1[] = [];
  for (const chain of chains) {
    let nodeMatch: IndustryChainMatchV1 | null = null;
    for (const node of chain.nodes) {
      const alias = node.aliases.find((candidate) => includesAlias(haystack, candidate));
      if (alias === undefined) continue;
      nodeMatch = {
        chain_id: chain.chain_id,
        chain_name: chain.name,
        node_id: node.node_id,
        node_name: node.name,
        matched_alias: alias,
        scope: "node",
      };
      break;
    }
    if (nodeMatch !== null) {
      matches.push(nodeMatch);
      continue;
    }
    const chainAlias = chain.aliases.find((candidate) => includesAlias(haystack, candidate));
    if (chainAlias !== undefined) {
      matches.push({
        chain_id: chain.chain_id,
        chain_name: chain.name,
        node_id: null,
        node_name: null,
        matched_alias: chainAlias,
        scope: "chain",
      });
    }
  }
  return matches;
}

export interface JobChainNodeMatchV1 {
  chain_id: IndustryChainId;
  chain_name: string;
  node_id: string;
  node_name: string;
  title_matches: string[];
  skill_matches: string[];
  /** 标题命中 2 分/个（上限 4），技能命中 1 分/个（上限 2）。 */
  score: number;
  source?: "title" | "profile";
  evidence_quote?: string | null;
}

/**
 * 岗位 → 产业链节点。职族必须命中节点职族，且标题必须命中节点标题词；
 * 技能只加分，不能单独建立链路（否则「C++量化开发」会被技能 cpp 误挂到 BMS/EMS）。
 */
export function matchJobChainNodes(
  job: {
    title: string;
    role_family: RoleFamily;
    skills: readonly string[];
  },
  chains: readonly IndustryChainV1[] = INDUSTRY_CHAINS,
): JobChainNodeMatchV1[] {
  const title = job.title.toLowerCase();
  const skills = new Set(job.skills);
  const matches: JobChainNodeMatchV1[] = [];

  for (const chain of chains) {
    for (const node of chain.nodes) {
      if (!node.role_families.includes(job.role_family)) continue;
      const titleMatches = node.title_keywords.filter((keyword) => includesAlias(title, keyword));
      if (titleMatches.length === 0) continue;
      const skillMatches = node.skills.filter((skillId) => skills.has(skillId));
      matches.push({
        chain_id: chain.chain_id,
        chain_name: chain.name,
        node_id: node.node_id,
        node_name: node.name,
        title_matches: titleMatches,
        skill_matches: skillMatches,
        score: Math.min(4, titleMatches.length * 2) + Math.min(2, skillMatches.length),
        source: "title",
        evidence_quote: null,
      });
    }
  }

  const chainOrder = new Map(chains.map((chain, index) => [chain.chain_id, index]));
  return matches.sort(
    (left, right) =>
      right.score - left.score ||
      (chainOrder.get(left.chain_id) ?? Number.MAX_SAFE_INTEGER) -
        (chainOrder.get(right.chain_id) ?? Number.MAX_SAFE_INTEGER) ||
      left.node_id.localeCompare(right.node_id),
  );
}

/** 某职族可能涉及的产业链，用于页面侧做候选链提示；不表示已建立链接。 */
export function industryChainsForRoleFamily(
  roleFamily: RoleFamily,
  chains: readonly IndustryChainV1[] = INDUSTRY_CHAINS,
): string[] {
  const chainIds: string[] = [];
  for (const chain of chains) {
    if (chain.nodes.some((node) => node.role_families.includes(roleFamily))) {
      chainIds.push(chain.chain_id);
    }
  }
  return chainIds;
}
