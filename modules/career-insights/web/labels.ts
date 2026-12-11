import type { DegreeLevel, EmploymentType, PolicyJobLinkStatusV1, RoleFamily, StudentFriendly } from "@aihot/career-insights/contracts";
import { FEISHU_SPEC_ROWS, MOKA_SPEC_ROWS, ZHIYE_SPEC_ROWS } from "../data/source-specs.ts";

const SAFE_EXTERNAL_URL = /^https?:\/\//i;

/**
 * 只放行 http(s) 绝对地址。字段来自采集数据，`javascript:`、`data:`、协议相对 `//host`
 * 都会把不可信内容变成可点击外链，一律退化为纯文本。
 */
export function isSafeExternalUrl(value: unknown): value is string {
  return typeof value === "string" && SAFE_EXTERNAL_URL.test(value);
}

/** 与 data/dictionaries.ts 的 THEME_LABELS 同步；data 包依赖 node:crypto，不能进浏览器构建。 */
export const THEME_LABELS: Readonly<Record<string, string>> = {
  artificial_intelligence: "人工智能",
  ai_innovation: "人工智能创新",
  digital_economy: "数字经济",
  industrial_digitalization: "产业数字化",
  data_infrastructure: "数据基础设施",
  talent_development: "人才培养",
  employment_promotion: "就业促进",
};

/**
 * 2026-12 新增的配置驱动政策源；sourceKey 与 label 必须与
 * collector/adapters/policy-generic-specs.ts 逐条一致（web 不能直接 import 后端 collector）。
 */
const GENERIC_POLICY_LABELS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "mof-policy", label: "财政部政策发布" },
  { value: "gd-hrss-policy", label: "广东省人力资源和社会保障厅规范性文件" },
  { value: "sd-hrss-policy", label: "山东省人力资源和社会保障厅最新文件" },
  { value: "bj-hrss-policy", label: "北京市人力资源和社会保障局政策文件" },
  { value: "wh-hrss-policy", label: "武汉市人力资源和社会保障局政策法规" },
  { value: "xa-hrss-policy", label: "西安市人力资源和社会保障局政策文件" },
  { value: "zj-hrss-policy", label: "浙江省人力资源和社会保障厅政策法规" },
  { value: "sc-hrss-policy", label: "四川省人力资源和社会保障厅政策法规" },
  { value: "js-jyt-policy", label: "江苏省教育厅政策文件" },
  { value: "fj-hrss-policy", label: "福建省人力资源和社会保障厅最新文件" },
  { value: "sx-hrss-policy", label: "山西省人力资源和社会保障厅部门文件" },
  { value: "hi-hrss-policy", label: "海南省人力资源和社会保障厅政策文件" },
  { value: "cq-hrss-policy", label: "重庆市人力资源和社会保障局行政规范性文件" },
  { value: "tj-hrss-policy", label: "天津市人力资源和社会保障局最新文件" },
  { value: "gy-hrss-policy", label: "贵阳市人力资源和社会保障局部门文件" },
  { value: "ln-jyt-policy", label: "辽宁省教育厅教育厅文件" },
  { value: "fj-jyt-policy", label: "福建省教育厅重要文件" },
  { value: "ha-jyt-policy", label: "河南省教育厅文件通知" },
  { value: "hb-jyt-policy", label: "湖北省教育厅规范性文件" },
  { value: "sc-jyt-policy", label: "四川省教育厅行政规范性文件" },
  { value: "sn-jyt-policy", label: "陕西省教育厅行政规范性文件" },
  { value: "hi-jyt-policy", label: "海南省教育厅政策文件" },
  { value: "nc-hrss-policy", label: "南昌市人力资源和社会保障局政策法规" },
  { value: "yc-hrss-policy", label: "银川市人力资源和社会保障局部门文件" },
  { value: "sasac-policy", label: "国务院国资委政策" },
  { value: "ty-hrss-policy", label: "太原市人力资源和社会保障局政策法规" },
  { value: "xj-hrss-policy", label: "新疆维吾尔自治区人力资源和社会保障厅政策文件" },
  { value: "gz-hrss-policy", label: "贵州省人力资源和社会保障厅政策文件" },
  { value: "yt-hrss-policy", label: "烟台市人力资源和社会保障局政策文件" },
  { value: "qz-hrss-policy", label: "泉州市人力资源和社会保障局政策法规" },
  { value: "ndrc-ghs-policy", label: "国家发展改革委规划司重要工作" },
  { value: "ndrc-national-plan-policy", label: "国家发展改革委国家级专项规划" },
  { value: "gd-gov-plan-policy", label: "广东省人民政府文件（粤府）" },
  { value: "bj-gov-plan-policy", label: "北京市人民政府文件" },
];

/** 固定全文页政策源；与 collector/adapters/policy-fixed-specs.ts 逐条一致。 */
const FIXED_POLICY_LABELS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "national-fiveyear-plan-policy", label: "国家“十五五”规划纲要与中共中央建议" },
];

/** 政策来源与 collector/sources.ts 中 `enabled: true` 的政策源一致，顺序即注册表顺序。 */
export const POLICY_SOURCE_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "state-council-policy", label: "中国政府网政策文件库" },
  { value: "ndrc-policy", label: "国家发展改革委政策发布" },
  { value: "moe-policy", label: "教育部公告公示" },
  { value: "mohrss-policy", label: "中国就业网（人力资源社会保障部）中央就业政策" },
  { value: "changsha-rsj-policy", label: "长沙市人力资源和社会保障局劳动就业公告" },
  { value: "hunan-jyt-policy", label: "湖南省教育厅通知公告" },
  ...GENERIC_POLICY_LABELS,
  ...FIXED_POLICY_LABELS,
  { value: "hunan-rsj-policy", label: "湖南省人力资源和社会保障厅通知公告" },
];

const POLICY_SOURCE_LABELS: Readonly<Record<string, string>> = Object.fromEntries(
  POLICY_SOURCE_OPTIONS.map((option) => [option.value, option.label]),
);

/** 优先用全量来源表，静态清单之外的已知来源也能显示中文名；未知来源回退 source_key，不丢筛选能力。 */
export function policySourceLabel(sourceKey: string): string {
  return CAREER_SOURCE_LABELS[sourceKey] ?? POLICY_SOURCE_LABELS[sourceKey] ?? sourceKey;
}

export const POLICY_SOURCE_TIER_LABELS: Readonly<Record<string, string>> = {
  government_official: "政府官网",
  official_media: "官方媒体",
  other_public: "其他公开来源",
};

/**
 * 岗位与采集来源的中文名，与 collector/sources.ts 的 label 逐条同步。
 * web 不能直接 import collector（那是后端包，会带进 Node 依赖），所以这里维护一份前端映射；
 * 库里出现未登记的来源时回落 source_key（旧缓存、联调样例），不把空值或猜测的名字端给读者。
 */
/**
 * 岗位与采集来源的中文名。
 *
 * zhiye / feishu 两类门户的来源由 data/source-specs.ts 的规格表派生（原先这里手工维护 1,200 多条，
 * 靠人肉与 collector 同步，现在不会再漂移）；其余手工登记的官方站与政策源单独列出。
 * 库里出现未登记的来源时回落 source_key（旧缓存、联调样例），不把空值或猜测的名字端给读者。
 */
const OTHER_SOURCE_LABELS: Readonly<Record<string, string>> = {
  "alibaba-official-careers": "阿里巴巴官方招聘",
  "tencent-official-careers": "腾讯官方招聘",
  "meituan-official-careers": "美团官方招聘",
  "baidu-official-careers": "百度官方招聘",
  "bytedance-official-careers": "字节跳动官方招聘",
  "state-council-policy": "中国政府网政策文件库",
  "ndrc-policy": "国家发展改革委政策发布",
  "huawei-official-careers": "华为官方招聘",
  "moe-policy": "教育部公告公示",
  "mohrss-policy": "中国就业网（人力资源社会保障部）中央就业政策",
  "netease-official-careers": "网易官方招聘",
  "didi-official-careers": "滴滴官方招聘",
  "honor-official-careers": "荣耀官方招聘",
  "changsha-rsj-policy": "长沙市人力资源和社会保障局劳动就业公告",
  "hunan-jyt-policy": "湖南省教育厅通知公告",
  "cscec-official-careers": "中国建筑社会招聘",
  "hunan-rsj-policy": "湖南省人力资源和社会保障厅通知公告",
  "mof-policy": "财政部政策发布",
  "gd-hrss-policy": "广东省人力资源和社会保障厅规范性文件",
  "sd-hrss-policy": "山东省人力资源和社会保障厅最新文件",
  "bj-hrss-policy": "北京市人力资源和社会保障局政策文件",
  "wh-hrss-policy": "武汉市人力资源和社会保障局政策法规",
  "xa-hrss-policy": "西安市人力资源和社会保障局政策文件",
  "zj-hrss-policy": "浙江省人力资源和社会保障厅政策法规",
  "sc-hrss-policy": "四川省人力资源和社会保障厅政策法规",
  "js-jyt-policy": "江苏省教育厅政策文件",
  "fj-hrss-policy": "福建省人力资源和社会保障厅最新文件",
  "sx-hrss-policy": "山西省人力资源和社会保障厅部门文件",
  "hi-hrss-policy": "海南省人力资源和社会保障厅政策文件",
  "cq-hrss-policy": "重庆市人力资源和社会保障局行政规范性文件",
  "tj-hrss-policy": "天津市人力资源和社会保障局最新文件",
  "gy-hrss-policy": "贵阳市人力资源和社会保障局部门文件",
  "ln-jyt-policy": "辽宁省教育厅教育厅文件",
  "fj-jyt-policy": "福建省教育厅重要文件",
  "ha-jyt-policy": "河南省教育厅文件通知",
  "hb-jyt-policy": "湖北省教育厅规范性文件",
  "sc-jyt-policy": "四川省教育厅行政规范性文件",
  "sn-jyt-policy": "陕西省教育厅行政规范性文件",
  "hi-jyt-policy": "海南省教育厅政策文件",
  "nc-hrss-policy": "南昌市人力资源和社会保障局政策法规",
  "yc-hrss-policy": "银川市人力资源和社会保障局部门文件",
  "sasac-policy": "国务院国资委政策",
  "ty-hrss-policy": "太原市人力资源和社会保障局政策法规",
  "xj-hrss-policy": "新疆维吾尔自治区人力资源和社会保障厅政策文件",
  "gz-hrss-policy": "贵州省人力资源和社会保障厅政策文件",
  "yt-hrss-policy": "烟台市人力资源和社会保障局政策文件",
  "qz-hrss-policy": "泉州市人力资源和社会保障局政策法规",
  "ndrc-ghs-policy": "国家发展改革委规划司重要工作",
  "ndrc-national-plan-policy": "国家发展改革委国家级专项规划",
  "gd-gov-plan-policy": "广东省人民政府文件（粤府）",
  "bj-gov-plan-policy": "北京市人民政府文件",
  "national-fiveyear-plan-policy": "国家“十五五”规划纲要与中共中央建议",
};

export const CAREER_SOURCE_LABELS: Readonly<Record<string, string>> = {
  ...Object.fromEntries(ZHIYE_SPEC_ROWS.map(([tenant, , label]) => [`${tenant}-official-careers`, label])),
  ...Object.fromEntries(FEISHU_SPEC_ROWS.map(([tenant, , label]) => [`${tenant}-feishu-careers`, label])),
  ...Object.fromEntries(MOKA_SPEC_ROWS.map(([tenant, , , , label]) => [`${tenant}-moka-careers`, label])),
  ...OTHER_SOURCE_LABELS,
};
export function careerSourceLabel(sourceKey: string): string {
  return CAREER_SOURCE_LABELS[sourceKey] ?? sourceKey;
}

/**
 * 岗位详情页的外部入口文案。zhiye 平台没有稳定的单条职位详情 URL，
 * `official_url` 指向企业官方职位列表页，因此文案必须说「列表」，不能承诺打开的就是这一条职位。
 */
export const OFFICIAL_JOB_LIST_LINK_LABEL = "查看官方职位列表";

/** 与 data/dictionaries.ts 的 ROLE_FAMILY_LABELS 一致；unknown 站内统一写「未归类」。 */
export const ROLE_FAMILY_LABELS: Record<RoleFamily, string> = {
  ai_algorithm: "AI 算法",
  ai_application_development: "软件 / AI 应用开发",
  data: "数据",
  ai_product_operations: "AI 产品 / 运营",
  hardware_engineering: "硬件 / 电子 / 机械",
  manufacturing_quality: "制造 / 工艺 / 质量",
  design_creative: "设计 / 创意",
  healthcare: "医疗健康",
  education_training: "教育培训",
  sales_business: "销售 / 商务",
  corporate_functions: "职能（财务/人力/行政/采购）",
  unknown: "未归类",
};

export const EMPLOYMENT_TYPE_LABELS: Record<EmploymentType, string> = {
  campus: "校园招聘",
  internship: "实习",
  experienced: "社招",
  other: "其他",
  unknown: "未知",
};

export const STUDENT_FRIENDLY_LABELS: Record<StudentFriendly, string> = {
  yes: "是",
  no: "否",
  unknown: "未知",
};

/** 政策—岗位证据链只展示已落库的两种可复核状态；excluded 不落库也不展示。 */
export const POLICY_JOB_LINK_STATUS_LABELS: Record<PolicyJobLinkStatusV1, string> = {
  confirmed_candidate: "已确认候选",
  review: "待复核",
};

/** 后端研判（CareerBriefV1）与信号（CareerSignalV1）共用的置信度等级。 */
export type ConfidenceLevel = "low" | "medium" | "high";

const CONFIDENCE_LABELS: Readonly<Record<ConfidenceLevel, string>> = {
  low: "低置信",
  medium: "中置信",
  high: "高置信",
};

/**
 * 全站统一的置信度文案：low/medium/high → 低置信/中置信/高置信。
 * 等级由后端按观测日与样本量判定，前端只翻译，不重新判定，也不改等级顺序。
 * 洞察页（研判徽标、信号卡）已改用本函数；首页 apps/web 的 HomeWorkbench.tsx 仍是本地
 * 「置信度低/中/高」常量，下一轮由首页改为引用本函数即可对齐，不要再新增一套映射。
 */
export function confidenceLabel(confidence: ConfidenceLevel): string {
  return CONFIDENCE_LABELS[confidence];
}

/** DegreeLevel 全枚举的中文名；unknown 不是「未知学历」而是源页面没写，站内统一写「未明确」。 */
export const DEGREE_LABELS: Readonly<Record<DegreeLevel, string>> = {
  any_explicit: "学历不限",
  bachelor: "本科",
  master: "硕士",
  doctor: "博士",
  other: "其他",
  unknown: "未明确",
};

/** 接口回退的旧枚举值同样按「未明确」处理，不把英文枚举端给读者。 */
export function degreeLabel(degree: string): string {
  return (DEGREE_LABELS as Readonly<Record<string, string>>)[degree] ?? DEGREE_LABELS.unknown;
}

/** 与 data/dictionaries.ts 的 SKILL_LABELS 全量同步（100 项）；web 不能直接 import 后者，因为 data 包依赖 node:crypto。 */
export const SKILL_LABELS: Readonly<Record<string, string>> = {
  python: "Python",
  sql: "SQL",
  machine_learning: "机器学习",
  deep_learning: "深度学习",
  pytorch: "PyTorch",
  tensorflow: "TensorFlow",
  large_language_models: "大语言模型",
  natural_language_processing: "自然语言处理",
  computer_vision: "计算机视觉",
  data_analysis: "数据分析",
  data_mining: "数据挖掘",
  data_engineering: "数据工程",
  data_science: "数据科学",
  data_visualization: "数据可视化",
  spark: "Spark",
  java: "Java",
  javascript: "JavaScript",
  typescript: "TypeScript",
  react: "React",
  nodejs: "Node.js",
  cpp: "C++",
  go: "Go",
  docker: "Docker",
  kubernetes: "Kubernetes",
  linux: "Linux",
  git: "Git",
  redis: "Redis",
  mysql: "MySQL",
  postgresql: "PostgreSQL",
  microservices: "微服务",
  distributed_systems: "分布式系统",
  recommendation_systems: "推荐系统",
  search_algorithms: "搜索算法",
  retrieval_augmented_generation: "RAG 检索增强",
  ai_agents: "智能体",
  prompt_engineering: "提示词工程",
  fine_tuning: "模型微调",
  product_design: "产品设计",
  user_research: "用户研究",
  ab_testing: "A/B 测试",
  operations_analysis: "运营分析",
  growth_operations: "用户增长",
  algorithms: "数据结构与算法",
  english: "英语",
  electron: "Electron",
  mechanical_design: "机械设计",
  electrical: "电气工程",
  electronics: "电子电路",
  automation: "自动化",
  manufacturing_process: "制造工艺",
  testing: "测试",
  structural_design: "结构设计",
  pcb: "PCB 设计",
  mcu: "单片机（MCU）",
  plc: "PLC",
  bms: "BMS 电池管理",
  power_electronics: "电力电子",
  simulation: "仿真分析",
  cad: "CAD 建模",
  welding: "焊接工艺",
  mold_design: "模具设计",
  injection_molding: "注塑成型",
  materials: "材料工程",
  chemistry: "化学",
  biology: "生物",
  pharma: "制药",
  inspection: "检测检验",
  reliability: "可靠性",
  rf: "射频",
  optics: "光学",
  thermal_design: "热设计",
  emc: "电磁兼容",
  fpga: "FPGA",
  labview: "LabVIEW",
  matlab: "MATLAB",
  csharp: "C#",
  it_operations: "IT 运维",
  project_management: "项目管理",
  enterprise_software: "企业信息化系统",
  ic_design: "集成电路设计",
  quality_management: "质量管理体系",
  software_engineering: "软件工程",
  network_engineering: "网络工程",
  ehs: "安全环保",
  semiconductor_process: "半导体工艺",
  database: "数据库",
  storage: "存储技术",
  automotive_engineering: "汽车工程",
  hvac: "暖通空调",
  packaging: "封装工艺",
  cloud_computing: "云计算",
  industrial_engineering: "工业工程",
  frontend_development: "前端开发",
  big_data: "大数据",
  communications: "通信技术",
  battery_energy: "电池与储能",
  middleware: "中间件",
  mobile_development: "移动端开发",
  cybersecurity: "信息安全",
  software_architecture: "系统架构",
};

export function skillLabel(skillId: string): string {
  return SKILL_LABELS[skillId] ?? skillId.replaceAll("_", " ");
}

/**
 * 内部 ID / 英文字段名 → 中文领域词。洞察页渲染研判与信号文本时统一过一遍，
 * 旧缓存里的文本可能带 ai_application_development、data_analysis、role_family 这类内部标识。
 *
 * 两条约束：
 * - 长 id 优先：data_analysis 必须先于 data 命中；
 * - 只认 ASCII 词边界：前后是 A-Za-z0-9_ 的不算命中，避免改到 metadata / email 之类单词内部，
 *   同时允许中文紧邻（「职族：ai_algorithm」也要能替换）。
 */
const DOMAIN_FIELD_LABELS: Readonly<Record<string, string>> = {
  role_family: "职族",
  skills: "技能",
  skill: "技能",
  share: "占比",
  student_friendly: "学生友好",
  job_count: "岗位数",
  company_count: "公司数",
};

function escapeRegExp(text: string): string {
  const specials = ".+*?^$()[]{}|\\";
  return [...text].map((char) => (specials.includes(char) ? "\\" + char : char)).join("");
}

const DOMAIN_TERM_REPLACEMENTS: ReadonlyArray<{ pattern: RegExp; label: string }> = (
  [
    ...Object.entries(SKILL_LABELS),
    ...Object.entries(ROLE_FAMILY_LABELS),
    ...Object.entries(DOMAIN_FIELD_LABELS),
  ] as Array<readonly [string, string]>
)
  .sort(([left], [right]) => right.length - left.length)
  .map(([id, label]) => ({
    pattern: new RegExp(`(?<![A-Za-z0-9_])${escapeRegExp(id)}(?![A-Za-z0-9_])`, "g"),
    label,
  }));

export function localizeDomainTerms(text: string): string {
  let localized = text;
  for (const { pattern, label } of DOMAIN_TERM_REPLACEMENTS) {
    localized = localized.replace(pattern, label);
  }
  return localized;
}
