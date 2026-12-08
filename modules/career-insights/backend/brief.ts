// 离线研判：脚本读聚合指标 → 调模型 → 按 (as_of, prompt_version) upsert 到 career_briefs；
// 读者只经 loadCareerBrief 读缓存，不触碰模型。模型输入只有聚合数字、时间窗、样本量和可引用编号：
// 职族/技能一律换成中文展示名，占比写成百分比，内部 id 不进 prompt；模型输出必须是中文，
// 落库前再做一次确定性中文化清洗，任何数字都仍然必须已在输入中出现。
import type { Db } from "@aihot/backend/db";
import { BEIJING_TIMEZONE } from "@aihot/contracts/time";
import type { CareerBriefLongTermDirectionV1, CareerBriefV1, CareerShortTermTrendV1 } from "../contracts/insights.ts";
import type { PolicyExtractionV1 } from "../contracts/policy-extraction.ts";
import { ROLE_FAMILY_LABELS, SKILL_LABELS } from "../data/dictionaries.ts";
import { INDUSTRY_CHAINS } from "../data/industry-chains.ts";
import { loadCareerCatalog, type CareerCatalogOptions } from "./career-catalog.ts";
import { loadCareerShortTermTrend } from "./career-trends.ts";
import { listPolicyExtractions } from "./policy-extraction.ts";
import { careerPolicyRelevanceSql } from "./policy-relevance.ts";

export const CAREER_BRIEF_PROMPT_VERSION = "career-brief/18";
export const CAREER_BRIEF_PURPOSE = "career-brief";
export const CAREER_BRIEF_CONTRACT_VERSION = "0.1" as const;

const MAX_FACT_CHARS = 60;
const JOB_EVIDENCE_LIMIT = 10;
const POLICY_EVIDENCE_LIMIT = 5;
const MAX_POLICY_TARGET_LABELS = 6;
const MAX_LONG_TERM_POLICIES = 3;
const MAX_REPRESENTATIVE_JOBS = 3;
const MIN_OBSERVATION_DAYS = 2;
const SHORT_TERM_MIN_OBSERVATION_DAYS = 30;
const MAX_TOKENS_HINT = "不超过 60 个字";

const EARLY_LIMITATION = "观测日不足两个，只反映当前已观测到的岗位，不构成走势判断。";
const EARLY_INFERENCE = "当前观测日不足两个，只陈述现状，暂不判断走势。";
const WINDOW_WORDS = ["观察窗", "观测窗", "观测日", "置信度"] as const;
const CONFIDENCE_LABELS: Readonly<Record<CareerBriefV1["confidence"], string>> = {
  low: "低",
  medium: "中",
  high: "高",
};
const TREND_TERMS = [
  "增长", "下降", "走势", "上升", "下滑", "上涨", "下跌", "回落", "攀升", "走低", "走高",
  "减少", "增加", "提升", "降低", "扩大", "收窄", "trend", "growth", "decline", "increase",
  "decrease", "rise", "fall",
] as const;
const CONFIDENCE_VALUES = ["low", "medium", "high"] as const;
const NUMBER_TOKEN = /(\d[\d,]*(?:\.\d+)?)(%?)/g;
const DATE_TOKEN = /\d{1,4}/g;
const CONTEXT_CHARS = 80;
const CONTEXT_PADDING = 24;
const RELATIVE_TOLERANCE = 1e-6;
const YEAR_MIN = 1900;
const YEAR_MAX = 2100;

const SYSTEM_PROMPT = [
  "你是学生就业数据研判助手。输入是一份中文 JSON 聚合统计：数据截止、观察窗天数、样本量、观测日数、方向、职位、技能、技能占比分母、政策长期方向、岗位供给、短期周度变化，以及可引用证据；所有名称都是中文展示值。",
  "只输出一个 JSON 对象，字段为 facts、inferences、actions、limitations、confidence、evidence、primary_chains，不要输出 JSON 之外的文字。",
  "正文（facts、inferences、actions、limitations 的文本）必须全部使用中文，不得出现任何内部 ID、英文标识或英文字段名（例如 role_family、skills、share、ai_application_development、data_analysis 都不得出现在正文里）；JSON 字段名（facts、inferences、actions、limitations、confidence、evidence）、枚举值（job/policy、low/medium/high）与证据编号（UUID）属于接口格式，不在此限。引用职族或技能必须使用输入里的中文名称；引用技能占比必须写成百分比并在同一处说明分母（例如「占 166 个有技能岗位的 43.4%」），不要单独写百分比、不要写小数或 share；facts、inferences、actions、limitations 都适用。日期只写中文年月日（如 2026年11月25日），不要写 ISO 时间戳、T、Z、毫秒或生成时间。",
  "facts：只陈述输入中已有的事实，每条只写一件事（不要在一句里罗列多个方向或技能），每条不超过 60 个字；inferences：趋势推断，必须写明观察窗或置信度措辞；actions：给学生可执行的准备建议；limitations：数据与方法的限制。",
  "长期趋势由页面按字段展示（政策方向、产业链、相关岗位数、公司数、近 30 天观测岗位数与变化、代表岗位），facts 与 inferences 都不要写长期方向条目，也不要在正文重复这些字段；inferences 只写短期趋势、技能信号和总体判断。长期趋势只陈述供给事实，不得把政策写成岗位变化的原因，不作因果推断。",
  "primary_chains：按输入「长期趋势.政策方向」的顺序，为每个方向选择一个最相关的产业链，必须原样取自该方向的「目标产业链」；只输出字符串数组，不写解释，不要输出内部 ID。",
  "短期趋势只依据输入的短期状态、原因和周度数据。短期观察窗口不足 30 天时，只在 limitations 中写明“观察窗口 X 天（不足 30 天），暂不给出短期趋势”，不得输出需求上升或下降判断。",
  `只能使用输入中已经出现的数字，禁止编造或自行推算新数字（facts 每条${MAX_TOKENS_HINT}）。禁止任何算术运算（加、减、乘、除、求和、合并、平均、占比换算）；不要把一个以上输入数字组合成一个新数字，也不要写“合计/总共/累计”等汇总数；需要比较时分别引用两个原始数字。`,
  "引用技能必须使用输入「技能」中的具体技能名称（如 Python、英语、数据分析、单片机、PLC），不得用「自动化」「电子电路」「测试」等宽泛技术类别替代；输入没有具体技能时不要编造。",
  "evidence：只能引用输入「可引用证据」中已有的编号；输出时 kind 取 job（对应类型 岗位）或 policy（对应类型 政策），id 填该编号，title 原样返回；没有可引用项时给空数组。",
  "confidence：low、medium、high 之一。观测日不足两个时不要写增长、下降、走势一类判断。",
].join("\n");

/**
 * 正文里常见的 snake_case 字段名 → 中文说法。只收 snake_case 形态：share、skills 这类单词字段
 * 与 confidence 取值（low/medium/high）不做无条件替换，否则 high-paying、medium-sized 这类
 * 普通英文词会被误伤（换模型后正文里可能出现英文描述）。
 */
const FIELD_NAME_TERMS: ReadonlyArray<readonly [string, string]> = [
  ["role_family", "职族"],
  ["top_skills", "主要技能"],
  ["student_friendly_count", "学生友好岗位数"],
  ["student_friendly", "学生友好"],
  ["new_in_window", "观察窗内新增岗位数"],
  ["company_count", "公司数"],
  ["job_count", "岗位数"],
  ["job_key", "岗位"],
  ["title_display", "职位名称"],
  ["title_key", "职位"],
  ["evidence_candidates", "可引用证据"],
  ["sample_size", "样本量"],
  ["observation_days", "观测日数"],
  ["window_days", "观察窗天数"],
  ["as_of", "数据截止"],
  ["contract_version", "契约版本"],
  ["generated_at", "生成时间"],
];

/**
 * 中文化替换表：职族 id、全部技能 id、snake_case 字段名。按 id 长度降序拼成一个正则，
 * 保证 data_analysis 先于 data 命中；两侧用词边界，避免把 Google、email、metadata、
 * database 这类普通英文词拆开。词典里没有的技能不展示（宁可不出现内部 id）。
 */
/** 这些技能 id 本身是普通英文词，正文里出现时不应被当成内部标识替换成中文。 */
const SKILL_IDS_NOT_REWRITTEN: ReadonlySet<string> = new Set([
  "database",
  "testing",
  "automation",
  "materials",
  "storage",
  "packaging",
  "communications",
  "middleware",
  "electronics",
]);

const DOMAIN_TERM_ENTRIES: ReadonlyArray<readonly [string, string]> = [
  ...Object.entries(ROLE_FAMILY_LABELS),
  ...Object.entries(SKILL_LABELS).filter(([id]) => !SKILL_IDS_NOT_REWRITTEN.has(id)),
  ...FIELD_NAME_TERMS,
];

const DOMAIN_TERM_REPLACEMENTS: ReadonlyMap<string, string> = new Map(
  DOMAIN_TERM_ENTRIES.map(([id, label]) => [id.toLowerCase(), label]),
);

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const DOMAIN_TERM_SOURCE =
  "(?<![A-Za-z0-9_])(?:" +
  [...new Set(DOMAIN_TERM_ENTRIES.map(([id]) => id))]
    .sort((left, right) => right.length - left.length || left.localeCompare(right))
    .map(escapeRegExp)
    .join("|") +
  ")(?![A-Za-z0-9_])";

const DOMAIN_TERM_PATTERN = new RegExp(DOMAIN_TERM_SOURCE, "giu");

/**
 * 残留兜底用的「内部标识形态」：snake_case（至少两段、全小写字母/数字/下划线、长度 ≥4）。
 * 与替换表相互独立，因此替换表之外的新 id（如 rust_engineer、latest_published_at）也能被判不合规，
 * 而不是静默漏过；词典展示名（Python、SQL 等）不是 snake_case，天然放行。
 */
const INTERNAL_IDENTIFIER_PATTERN = /(?<![A-Za-z0-9_])([a-z][a-z0-9]*(?:_[a-z0-9]+)+)(?![A-Za-z0-9_])/gu;
const MIN_INTERNAL_IDENTIFIER_CHARS = 4;
const DISPLAY_NAME_WHITELIST: ReadonlySet<string> = new Set([
  ...Object.values(SKILL_LABELS),
  ...Object.values(ROLE_FAMILY_LABELS),
]);

export type CareerBriefEvidenceV1 = CareerBriefV1["evidence"][number];

/**
 * 聚合输入：内部保留职族/技能 id 与小数占比，只用于拼中文 prompt 和数字白名单校验，
 * 不会原样发给模型；没有公司名、URL 或原文。
 */
export interface CareerBriefInputV1 {
  as_of: string;
  window_days: number;
  sample_size: number;
  observation_days: number;
  /** 技能占比的分母：有技能的岗位数（未识别技能的岗位不进分母）。 */
  skills_sample_size: number;
  directions: CareerCatalogResponseDirectionsV1;
  titles: CareerCatalogResponseTitlesV1;
  skills: CareerCatalogResponseSkillsV1;
  short_term: CareerShortTermTrendV1 | null;
  long_term: {
    policies: Array<{
      policy_item_id: string;
      title: string;
      target_chains: string[];
      representative_jobs: string[];
      relevant_job_count: number;
      company_count: number;
      observed_job_count: number;
      previous_observed_job_count: number | null;
      observed_job_delta: number | null;
      new_job_count: number;
    }>;
  } | null;
  evidence_candidates: CareerBriefEvidenceV1[];
}

/** 模型可见的输入：名称全部是中文展示值，占比是百分比字符串，只有可引用证据保留编号。 */
interface CareerBriefPromptInputV1 {
  数据截止: string;
  观察窗天数: number;
  样本量: number;
  观测日数: number;
  /** 技能占比的分母：有技能的岗位数，模型引用占比时必须一并说明。 */
  技能占比分母: number;
  方向: Array<{
    职族: string;
    岗位数: number;
    公司数: number;
    观察窗内新增岗位数: number;
    学生友好岗位数: number;
    主要技能: string[];
  }>;
  职位: Array<{
    职位名称: string;
    岗位数: number;
    公司数: number;
    城市: string[];
    主要技能: string[];
    学生友好岗位数: number;
  }>;
  技能: Array<{
    技能: string;
    岗位数: number;
    占比: string;
  }>;
  长期趋势: {
    政策方向: Array<{
      政策标题: string;
      目标产业链: string[];
      代表岗位: string[];
      近30天观测岗位数: number;
      上一周期观测岗位数: number | null;
      观测岗位数变化: number | null;
      近30天新增岗位数: number;
      相关岗位数: number;
      相关公司数: number;
    }>;
  } | null;
  短期趋势: {
    状态: string;
    观察窗口天数: number;
    统计窗口天数: number;
    状态原因: string[];
    周度: Array<{
      周开始日期: string;
      真实新发布岗位数: number;
      延迟发现岗位数: number;
      历史回填岗位数: number;
      发布日期未知岗位数: number;
      确认消失岗位数: number;
      持续观察岗位数: number;
      覆盖完整性: string;
      样本量: number;
      头部公司岗位占比: string | null;
    }>;
  } | null;
  可引用证据: Array<{
    类型: "岗位" | "政策";
    编号: string;
    标题: string;
  }>;
}

type CareerCatalogResponseDirectionsV1 = Awaited<ReturnType<typeof loadCareerCatalog>>["directions"];
type CareerCatalogResponseTitlesV1 = Awaited<ReturnType<typeof loadCareerCatalog>>["titles"];
type CareerCatalogResponseSkillsV1 = Awaited<ReturnType<typeof loadCareerCatalog>>["skills"];

export interface CareerBriefDraftV1 {
  facts: string[];
  inferences: string[];
  actions: string[];
  limitations: string[];
  confidence: string;
  evidence: CareerBriefEvidenceV1[];
}

export interface CareerBriefRecordV1 extends CareerBriefV1 {
  observation_days: number;
  prompt_version: string;
  receipt_id: number | null;
  model: string | null;
}

export class CareerBriefValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CareerBriefValidationError";
  }
}

export interface CareerBriefInputOptions {
  limit: number;
  window_days: number;
}

interface ObservationDaysRow {
  days: number;
}

interface JobEvidenceRow {
  id: string;
  title: string;
}

interface SkillsSampleRow {
  count: number;
}

interface PolicyEvidenceRow {
  id: string;
  title: string;
}

interface PolicySupplyRow {
  policy_item_id: string;
  relevant_job_count: number;
  company_count: number;
}

interface PolicyJobTitleRow {
  policy_item_id: string;
  title: string;
  score: number;
}

interface PolicyTrendRow {
  policy_item_id: string;
  observed_current: number;
  observed_previous: number;
  new_current: number;
}

interface ObservationSpanRow {
  first_at: Date | null;
  last_at: Date | null;
}

const CHAIN_BY_NODE: ReadonlyMap<string, string> = new Map(
  INDUSTRY_CHAINS.flatMap((chain) =>
    chain.nodes.map((node) => [node.name, chain.name] as const),
  ),
);

interface PolicyTargetEntry {
  readonly key: string;
  readonly label: string;
  readonly chainName: string | null;
  readonly nodes: string[];
}

/**
 * 政策目标方向：链节点能对上产业词典时写成「产业链（节点、节点）」，否则回退主行业名称。
 * 只保留 chain_node 会让养老、教育、中医药等未进 8 条产业链的政策从长期趋势里消失；
 * 只写节点又看不出属于哪条产业链，读者无法判断方向。
 */
export function policyTargetLabels(extraction: PolicyExtractionV1): string[] {
  const primary = extraction.industries.filter((industry) => industry.is_primary !== false);
  const entries: PolicyTargetEntry[] = [];
  const index = new Map<string, PolicyTargetEntry>();

  for (const industry of primary) {
    const node = industry.chain_node?.trim() ?? "";
    if (node.length > 0) {
      const chainName = CHAIN_BY_NODE.get(node);
      if (chainName === undefined) {
        const key = `node:${node}`;
        if (!index.has(key)) {
          const entry = { key, label: node, chainName: null, nodes: [] };
          entries.push(entry);
          index.set(key, entry);
        }
        continue;
      }
      const key = `chain:${chainName}`;
      const existing = index.get(key);
      if (existing !== undefined) {
        if (!existing.nodes.includes(node)) existing.nodes.push(node);
        continue;
      }
      const entry = { key, label: chainName, chainName, nodes: [node] };
      entries.push(entry);
      index.set(key, entry);
      continue;
    }

    const name = industry.industry_name.trim();
    if (name.length === 0) continue;
    const key = `industry:${name}`;
    if (index.has(key)) continue;
    const entry = { key, label: name, chainName: null, nodes: [] };
    entries.push(entry);
    index.set(key, entry);
  }

  return entries
    .slice(0, MAX_POLICY_TARGET_LABELS)
    .map((entry) =>
      entry.chainName === null ? entry.label : `${entry.chainName}（${entry.nodes.join("、")}）`,
    );
}

const TECH_ENABLER_MARKERS = ["人工智能", "软件", "机器人", "脑机接口", "智能消费", "新材料", "新能源", "半导体", "集成电路"];
const BROAD_PLAN_MARKERS = ["规划纲要", "五年规划", "建议", "国民经济和社会发展"];

/**
 * 选择卡片标题使用的“最主要产业链”：
 * - 规划纲要/建议这类宽口径文件，尊重模型选择；
 * - 农业、残疾人、教育、医疗等非科技政策，优先选非技术使能类方向，避免所有卡片都写成人工智能；
 * - 模型选择不在候选内时回退到第一个候选。
 */
export function choosePrimaryChain(
  policyTitle: string,
  chains: readonly string[],
  modelChoice?: string,
): string {
  if (chains.length === 0) return "";
  const validChoice = modelChoice !== undefined && chains.includes(modelChoice) ? modelChoice : undefined;
  const broad = BROAD_PLAN_MARKERS.some((marker) => policyTitle.includes(marker));
  const sameTerm = (chain: string): boolean => {
    const core = chain.replace(/（.*?）/g, "");
    return policyTitle.includes(core) || (core.length >= 2 && policyTitle.includes(core.slice(0, 2)));
  };
  const enabler = (chain: string): boolean => TECH_ENABLER_MARKERS.some((marker) => chain.includes(marker));
  if (validChoice !== undefined && (broad || !enabler(validChoice) || sameTerm(validChoice))) {
    return validChoice;
  }
  if (!broad) {
    const specific = chains.find((chain) => !enabler(chain));
    if (specific !== undefined) return specific;
  }
  return validChoice ?? chains[0] ?? "";
}

export async function buildCareerBriefInput(db: Db, options: CareerBriefInputOptions): Promise<CareerBriefInputV1> {
  const catalogOptions: CareerCatalogOptions = { limit: options.limit, window_days: options.window_days };
  const shortTerm = await loadCareerShortTermTrend(db, { window_days: options.window_days });
  const trendEvidenceJobIds = shortTerm.evidence_job_ids;
  const [
    catalog,
    observationDays,
    skillsSample,
    jobEvidence,
    policyEvidence,
    policyExtractions,
    policySupply,
    policyJobTitles,
    policyTrends,
    observationSpan,
  ] = await Promise.all([
    loadCareerCatalog(db, catalogOptions),
    db<ObservationDaysRow[]>`
      SELECT COUNT(DISTINCT (observed_at AT TIME ZONE ${BEIJING_TIMEZONE})::date)::int AS days
      FROM career_job_observations`,
    // 技能占比的分母，与 loadCareerCatalog 的 skills[].share 同口径：只算有技能的岗位。
    db<SkillsSampleRow[]>`
      SELECT COUNT(*)::int AS count
      FROM career_jobs
      WHERE jsonb_typeof(skills) = 'array' AND jsonb_array_length(skills) > 0`,
    db<JobEvidenceRow[]>`
      SELECT id::text AS id, title
      FROM career_jobs
      ORDER BY
        CASE WHEN id = ANY(${trendEvidenceJobIds}::uuid[]) THEN 0 ELSE 1 END,
        array_position(${trendEvidenceJobIds}::uuid[], id) ASC NULLS LAST,
        last_seen_at DESC, id ASC
      LIMIT ${JOB_EVIDENCE_LIMIT}`,
    db<PolicyEvidenceRow[]>`
      SELECT id::text AS id, title
      FROM career_policies
      WHERE ${careerPolicyRelevanceSql()}
      ORDER BY last_seen_at DESC, id ASC
      LIMIT ${POLICY_EVIDENCE_LIMIT}`,
    listPolicyExtractions(db),
    db<PolicySupplyRow[]>`
      SELECT l.policy_item_id,
             COUNT(DISTINCT l.job_id)::int AS relevant_job_count,
             COUNT(DISTINCT j.company_name)::int AS company_count
      FROM career_policy_job_links l
      JOIN career_jobs j ON j.id = l.job_id
      GROUP BY l.policy_item_id`,
    db<PolicyJobTitleRow[]>`
      SELECT l.policy_item_id, j.title, MAX(l.score)::float8 AS score
      FROM career_policy_job_links l
      JOIN career_jobs j ON j.id = l.job_id
      GROUP BY l.policy_item_id, j.title
      ORDER BY l.policy_item_id ASC, score DESC, j.title ASC`,
    db<PolicyTrendRow[]>`
      WITH anchor AS (SELECT MAX(observed_at) AS at FROM career_job_observations)
      SELECT l.policy_item_id,
             COUNT(DISTINCT o.job_id) FILTER (WHERE o.observed_at >= anchor.at - ${options.window_days}::int * interval '1 day')::int AS observed_current,
             COUNT(DISTINCT o.job_id) FILTER (WHERE o.observed_at >= anchor.at - ${options.window_days}::int * interval '2 days' AND o.observed_at < anchor.at - ${options.window_days}::int * interval '1 day')::int AS observed_previous,
             COUNT(DISTINCT j.id) FILTER (WHERE j.first_seen_at >= anchor.at - ${options.window_days}::int * interval '1 day')::int AS new_current
      FROM career_policy_job_links l
      JOIN career_jobs j ON j.id = l.job_id
      CROSS JOIN anchor
      LEFT JOIN career_job_observations o ON o.job_id = l.job_id
      GROUP BY l.policy_item_id`,
    db<ObservationSpanRow[]>`
      SELECT MIN(observed_at) AS first_at, MAX(observed_at) AS last_at
      FROM career_job_observations`,
  ]);

  const supplyByPolicy = new Map(policySupply.map((row) => [row.policy_item_id, row]));
  const linkedTitlesByPolicy = new Map<string, string[]>();
  const trendByPolicy = new Map(policyTrends.map((row) => [row.policy_item_id, row]));
  // 观测历史不足两个窗口时没有上一周期可比，变化量如实置空，不拿 0 充数。
  const span = observationSpan[0];
  const spanMs =
    span === undefined || span.first_at === null || span.last_at === null
      ? 0
      : new Date(span.last_at).getTime() - new Date(span.first_at).getTime();
  const changeComparable = spanMs >= options.window_days * 2 * 24 * 60 * 60 * 1000;
  for (const row of policyJobTitles) {
    const titles = linkedTitlesByPolicy.get(row.policy_item_id) ?? [];
    if (titles.length >= MAX_REPRESENTATIVE_JOBS) continue;
    if (!titles.includes(row.title)) titles.push(row.title);
    linkedTitlesByPolicy.set(row.policy_item_id, titles);
  }
  const policies = policyExtractions
    .map((extraction) => {
      const supply = supplyByPolicy.get(extraction.policy_item_id);
      const trend = trendByPolicy.get(extraction.policy_item_id);
      // 代表岗位优先用政策抽取的目标职业；不足 3 个时用已匹配岗位标题补齐。
      const representativeJobs = [
        ...new Set(
          extraction.occupations
            .filter((occupation) => occupation.is_primary !== false)
            .map((occupation) => occupation.occupation_name.trim())
            .filter((name) => name.length > 0),
        ),
      ].slice(0, MAX_REPRESENTATIVE_JOBS);
      for (const title of linkedTitlesByPolicy.get(extraction.policy_item_id) ?? []) {
        if (representativeJobs.length >= MAX_REPRESENTATIVE_JOBS) break;
        if (!representativeJobs.includes(title)) representativeJobs.push(title);
      }
      return {
        policy_item_id: extraction.policy_item_id,
        title: extraction.policy_title,
        target_chains: policyTargetLabels(extraction),
        representative_jobs: representativeJobs,
        relevant_job_count: supply?.relevant_job_count ?? 0,
        observed_job_count: trend?.observed_current ?? 0,
        previous_observed_job_count: changeComparable ? (trend?.observed_previous ?? 0) : null,
        observed_job_delta: changeComparable ? (trend?.observed_current ?? 0) - (trend?.observed_previous ?? 0) : null,
        new_job_count: trend?.new_current ?? 0,
        company_count: supply?.company_count ?? 0,
      };
    })
    .sort(
      (left, right) =>
        right.relevant_job_count - left.relevant_job_count ||
        left.title.localeCompare(right.title, "zh-CN"),
    )
    .slice(0, MAX_LONG_TERM_POLICIES);

  return {
    as_of: catalog.as_of,
    window_days: catalog.window_days,
    sample_size: catalog.sample_size,
    observation_days: observationDays[0]?.days ?? 0,
    skills_sample_size: skillsSample[0]?.count ?? 0,
    directions: catalog.directions,
    titles: catalog.titles,
    skills: catalog.skills,
    short_term: shortTerm,
    long_term: policies.length === 0 ? null : { policies },
    evidence_candidates: [
      ...jobEvidence.map((row) => ({ kind: "job" as const, id: row.id, title: row.title })),
      ...policyEvidence.map((row) => ({ kind: "policy" as const, id: row.id, title: row.title })),
    ],
  };
}

/** 技能 id → 中文展示名；词典里没有的技能不展示，避免把内部 id 写进 prompt。 */
function skillLabel(skill: string): string | null {
  return SKILL_LABELS[skill] ?? null;
}

function skillLabels(skills: ReadonlyArray<{ skill: string }>): string[] {
  const labels: string[] = [];
  for (const entry of skills) {
    const label = skillLabel(entry.skill);
    if (label !== null) labels.push(label);
  }
  return labels;
}

/** 一位小数的百分比，与日报评论同一写法；模型可以直接引用这个字符串。 */
function percentText(share: number): string {
  return (share * 100).toFixed(1) + "%";
}

const SHORT_TERM_STATE_LABELS: Readonly<Record<CareerShortTermTrendV1["state"], string>> = {
  snapshot: "单次快照",
  change: "仅批次变动",
  trend: "可参考趋势",
  insufficient: "样本不足",
};

function coverageLabel(complete: boolean | null): string {
  if (complete === true) return "完整";
  if (complete === false) return "不完整";
  return "未知";
}

/** 把内部聚合输入翻成模型可见的中文输入：不出现职族/技能 id 和小数占比。 */
function buildCareerBriefPromptInput(input: CareerBriefInputV1): CareerBriefPromptInputV1 {
  return {
    数据截止: input.as_of,
    观察窗天数: input.window_days,
    样本量: input.sample_size,
    观测日数: input.observation_days,
    技能占比分母: input.skills_sample_size,
    方向: input.directions.map((entry) => ({
      职族: ROLE_FAMILY_LABELS[entry.role_family],
      岗位数: entry.job_count,
      公司数: entry.company_count,
      观察窗内新增岗位数: entry.new_in_window,
      学生友好岗位数: entry.student_friendly_count,
      主要技能: skillLabels(entry.top_skills),
    })),
    职位: input.titles.map((entry) => ({
      职位名称: entry.title_display,
      岗位数: entry.job_count,
      公司数: entry.company_count,
      城市: entry.cities,
      主要技能: skillLabels(entry.top_skills),
      学生友好岗位数: entry.student_friendly_count,
    })),
    技能: input.skills.flatMap((entry) => {
      const label = skillLabel(entry.skill);
      return label === null ? [] : [{ 技能: label, 岗位数: entry.job_count, 占比: percentText(entry.share) }];
    }),
    长期趋势: input.long_term === null ? null : {
      政策方向: input.long_term.policies.map((policy) => ({
        政策标题: policy.title,
        目标产业链: policy.target_chains,
        代表岗位: policy.representative_jobs,
        近30天观测岗位数: policy.observed_job_count,
        上一周期观测岗位数: policy.previous_observed_job_count,
        观测岗位数变化: policy.observed_job_delta,
        近30天新增岗位数: policy.new_job_count,
        相关岗位数: policy.relevant_job_count,
        相关公司数: policy.company_count,
      })),
    },
    短期趋势: input.short_term === null ? null : {
      状态: SHORT_TERM_STATE_LABELS[input.short_term.state],
      观察窗口天数: input.short_term.observation_days,
      统计窗口天数: input.short_term.window_days,
      状态原因: input.short_term.reasons,
      周度: input.short_term.weeks.map((week) => ({
        周开始日期: week.week_start,
        真实新发布岗位数: week.real_new,
        延迟发现岗位数: week.late_discovered,
        历史回填岗位数: week.backfill,
        发布日期未知岗位数: week.unknown_date,
        确认消失岗位数: week.gone_confirmed,
        持续观察岗位数: week.rolling,
        覆盖完整性: coverageLabel(week.coverage_complete),
        样本量: week.sample_size,
        头部公司岗位占比: week.top_company_share === null ? null : percentText(week.top_company_share),
      })),
    },
    可引用证据: input.evidence_candidates.map((candidate) => ({
      类型: candidate.kind === "job" ? ("岗位" as const) : ("政策" as const),
      编号: candidate.id,
      标题: candidate.title,
    })),
  };
}

export function buildCareerBriefPrompt(input: CareerBriefInputV1): { system: string; user: string } {
  return { system: SYSTEM_PROMPT, user: JSON.stringify(buildCareerBriefPromptInput(input)) };
}

/**
 * 确定性中文化：把模型输出里残留的职族/技能 id 与常见英文字段名换成中文展示值。
 * 长 id 优先匹配，两侧词边界保证 Google、email、metadata、database 这类普通英文词不受影响。
 */
function localizeDomainTerms(text: string): string {
  return text.replace(DOMAIN_TERM_PATTERN, (match) => DOMAIN_TERM_REPLACEMENTS.get(match.toLowerCase()) ?? match);
}

/**
 * 兜底校验：正文里出现任何 snake_case 形态的内部标识就判模型输出不合规（而不是静默放过）。
 * 中文化替换表负责已知 id，这里负责替换表之外的未知 id：两者用不同的判定依据，互相独立，
 * 所以断言是可达的（删掉它，含 rust_engineer 的输出会从「失败」变成「写库」，测试会红）。
 */
function assertNoInternalTerms(texts: readonly string[]): void {
  for (const text of texts) {
    for (const match of text.matchAll(INTERNAL_IDENTIFIER_PATTERN)) {
      const identifier = match[1]!;
      if (identifier.length < MIN_INTERNAL_IDENTIFIER_CHARS) continue;
      if (DISPLAY_NAME_WHITELIST.has(identifier)) continue;
      throw new CareerBriefValidationError(
        `Model output contains an internal identifier: ${identifier} (context: ${text.slice(0, CONTEXT_CHARS)}).`,
      );
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function textItems(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) throw new CareerBriefValidationError(`Model output field ${field} must be an array of strings.`);
  return value.map((item) => {
    if (typeof item !== "string" || item.trim() === "") {
      throw new CareerBriefValidationError(`Model output field ${field} must contain non-empty strings.`);
    }
    return item.trim();
  });
}

/** facts 超过 60 字时截断，并用省略号标出被切开的位置（避免在半句或数字中间无声硬切）。 */
function clampFact(text: string): string {
  const characters = [...text];
  if (characters.length <= MAX_FACT_CHARS) return text;
  return characters.slice(0, MAX_FACT_CHARS - 1).join("") + "…";
}

interface NumberToken {
  raw: string;
  value: number;
  percent: boolean;
  digits: number;
  index: number;
}

/** 聚合输入里的数字可能嵌在对象与数组内（如 skills[].share），全部收集为可引用值。 */
function collectNumbers(value: unknown, out: number[]): void {
  if (typeof value === "number") {
    if (Number.isFinite(value)) out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectNumbers(item, out);
    return;
  }
  if (isRecord(value)) {
    for (const item of Object.values(value)) collectNumbers(item, out);
  }
}

/**
 * 输入里所有字符串值中的连续数字片段（证据标题的职位号如 J107214、方向/技能 id、UUID 等）。
 * 这些字符串本身就是模型输入的一部分，模型引用其中的数字是 grounded 的，不能判成编造。
 * 但只在 token 与片段精确相等时放行，输入里没有的数字（如 999）仍然会被拒绝。
 */
function collectStringNumberFragments(value: unknown, out: Set<string>): void {
  if (typeof value === "string") {
    for (const fragment of value.match(/\d+/gu) ?? []) out.add(fragment);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStringNumberFragments(item, out);
    return;
  }
  if (isRecord(value)) {
    for (const item of Object.values(value)) collectStringNumberFragments(item, out);
  }
}

/** token 的纯数字文本（去掉千分位逗号与百分号），用于与输入字符串里的数字片段精确匹配。 */
function tokenDigitText(token: NumberToken): string {
  return token.raw.replaceAll(",", "").replace(/%$/u, "");
}

function decimalDigits(raw: string): number {
  const dot = raw.indexOf(".");
  return dot < 0 ? 0 : raw.length - dot - 1;
}

function numberTokens(text: string): NumberToken[] {
  const tokens: NumberToken[] = [];
  for (const match of text.matchAll(NUMBER_TOKEN)) {
    const digitsPart = match[1]!.replaceAll(",", "");
    const value = Number(digitsPart);
    if (!Number.isFinite(value)) continue;
    tokens.push({
      raw: match[0],
      value,
      percent: match[2] === "%",
      digits: decimalDigits(digitsPart),
      index: match.index ?? 0,
    });
  }
  return tokens;
}

function nearEquals(value: number, target: number): boolean {
  return Math.abs(value - target) <= Math.max(RELATIVE_TOLERANCE, Math.abs(target) * RELATIVE_TOLERANCE);
}

function equalAt(value: number, target: number, digits: number): boolean {
  const factor = 10 ** digits;
  return Math.round(value * factor) === Math.round(target * factor);
}

/** 日期文本（as_of、日报的数据日期）里的年、月、日片段可以原样引用，不算编造。 */
function dateTokens(dateTexts: readonly string[]): Set<number> {
  const tokens = new Set<number>();
  for (const text of dateTexts) {
    for (const match of text.matchAll(DATE_TOKEN)) tokens.add(Number(match[0]));
  }
  return tokens;
}

function isDateToken(token: NumberToken, dates: ReadonlySet<number>): boolean {
  if (!Number.isInteger(token.value)) return false;
  return dates.has(token.value) || (token.value >= YEAR_MIN && token.value <= YEAR_MAX);
}

/**
 * 引用判定：token 与输入字符串里的数字片段精确相等、等于某个数值、日期片段，
 * 或按输出自身精度舍入后相等。
 * 0.426573… 可被引成 0.4266（4 位）、0.43、42.7%、42.66%；
 * 整数（0 位小数）只认精确相等，因此 43%（把 42.65% 粗舍）会被拒绝。
 */
function matchesKnownNumber(
  token: NumberToken,
  known: readonly number[],
  dates: ReadonlySet<number>,
  stringFragments: ReadonlySet<string>,
): boolean {
  if (stringFragments.has(tokenDigitText(token))) return true;
  if (isDateToken(token, dates)) return true;
  return known.some((value) => {
    if (!Number.isFinite(value)) return false;
    if (nearEquals(token.value, value)) return true;
    if (nearEquals(token.value / 100, value)) return true;
    if (token.digits === 0) return false;
    if (equalAt(token.percent ? value * 100 : value, token.value, token.digits)) return true;
    return token.percent ? false : equalAt(value * 100, token.value, token.digits);
  });
}

function numberContext(text: string, token: NumberToken): string {
  const start = Math.max(0, token.index - CONTEXT_PADDING);
  const end = Math.min(text.length, token.index + token.raw.length + CONTEXT_PADDING);
  const snippet = text.slice(start, end).replace(/\s+/g, " ").trim();
  const characters = [...snippet];
  return characters.length <= CONTEXT_CHARS ? snippet : characters.slice(0, CONTEXT_CHARS).join("");
}

/**
 * 数字白名单校验（就业研判与日报 AI 评论共用）：values 里所有数值、以及所有字符串值里的连续数字片段
 * 都可以被引用；dateTexts 里的年/月/日片段同样放行。引用判定的精度规则见 matchesKnownNumber。
 */
export function assertKnownNumbers(values: unknown, dateTexts: readonly string[], texts: readonly string[]): void {
  const known: number[] = [];
  collectNumbers(values, known);
  const stringFragments = new Set<string>();
  collectStringNumberFragments(values, stringFragments);
  const dates = dateTokens(dateTexts);
  for (const text of texts) {
    for (const token of numberTokens(text)) {
      if (matchesKnownNumber(token, known, dates, stringFragments)) continue;
      throw new CareerBriefValidationError(
        `Model output contains a number absent from the aggregate input: ${token.raw} (context: ${numberContext(text, token)}).`,
      );
    }
  }
}

function assertOnlyKnownNumbers(input: CareerBriefInputV1, texts: readonly string[]): void {
  assertKnownNumbers(input, [input.as_of], texts);
}

function parseConfidence(value: unknown): CareerBriefV1["confidence"] {
  if (typeof value === "string" && (CONFIDENCE_VALUES as readonly string[]).includes(value)) {
    return value as CareerBriefV1["confidence"];
  }
  throw new CareerBriefValidationError(`Model output confidence must be one of ${CONFIDENCE_VALUES.join(", ")}.`);
}

function knownEvidence(input: CareerBriefInputV1, value: unknown): CareerBriefEvidenceV1[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new CareerBriefValidationError("Model output field evidence must be an array.");
  const candidates = new Map(input.evidence_candidates.map((candidate) => [`${candidate.kind}:${candidate.id}`, candidate]));
  const evidence: CareerBriefEvidenceV1[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!isRecord(item) || typeof item.id !== "string") continue;
    if (item.kind !== "job" && item.kind !== "policy") continue;
    const key = `${item.kind}:${item.id}`;
    const candidate = candidates.get(key);
    // 模型只能引用输入里的 id；title 以库内为准，不采信模型回写的标题。
    if (candidate === undefined || seen.has(key)) continue;
    seen.add(key);
    evidence.push({ kind: candidate.kind, id: candidate.id, title: candidate.title });
  }
  return evidence;
}

export interface ComposeCareerBriefOptions {
  generated_at: string;
  prompt_version?: string;
  receipt_id?: number | null;
  model?: string | null;
}

/**
 * 把模型草稿变成可缓存的记录：先把残留的内部英文标识换成中文（再校验没有残留），
 * 然后截断 facts、丢弃输入外的证据、校验数字来源，观测日不足两个时强制 low 置信度并移除走势断言。
 */
export function composeCareerBrief(
  input: CareerBriefInputV1,
  rawDraft: unknown,
  options: ComposeCareerBriefOptions,
): CareerBriefRecordV1 {
  if (!isRecord(rawDraft)) throw new CareerBriefValidationError("Model output must be a JSON object.");
  const localizedFacts = textItems(rawDraft.facts, "facts").map(localizeDomainTerms);
  let inferences = textItems(rawDraft.inferences, "inferences").map(localizeDomainTerms);
  let limitations = textItems(rawDraft.limitations, "limitations").map(localizeDomainTerms);
  const actions = textItems(rawDraft.actions, "actions").map(localizeDomainTerms);
  const evidence = knownEvidence(input, rawDraft.evidence);
  const primaryChains = Array.isArray(rawDraft.primary_chains)
    ? textItems(rawDraft.primary_chains, "primary_chains")
    : [];
  assertNoInternalTerms([...localizedFacts, ...inferences, ...actions, ...limitations]);
  assertOnlyKnownNumbers(input, [...localizedFacts, ...inferences, ...actions, ...limitations]);
  const facts = localizedFacts.map(clampFact);

  const earlyObservation = input.observation_days < MIN_OBSERVATION_DAYS;
  const shortTermRestricted = input.short_term !== null && (
    input.short_term.state !== "trend" || input.short_term.observation_days < SHORT_TERM_MIN_OBSERVATION_DAYS
  );
  const confidence = earlyObservation ? "low" : parseConfidence(rawDraft.confidence);
  if (earlyObservation || shortTermRestricted) {
    inferences = inferences.filter((item) => !TREND_TERMS.some((term) => item.toLowerCase().includes(term)));
  }
  if (earlyObservation) {
    if (inferences.length === 0) inferences = [EARLY_INFERENCE];
    if (!limitations.includes(EARLY_LIMITATION)) limitations = [...limitations, EARLY_LIMITATION];
  }
  if (input.short_term !== null && input.short_term.observation_days < SHORT_TERM_MIN_OBSERVATION_DAYS) {
    const observationLimit = `观察窗口 ${Math.round(input.short_term.observation_days)} 天（不足 30 天），暂不给出短期趋势`;
    // 模型可能写成“短期观察窗口…”或带句号，统一收回，只保留一条固定表述。
    const isObservationLimit = (item: string): boolean =>
      item.includes("不足 30 天") && item.includes("暂不给出短期趋势");
    inferences = inferences.filter((item) => !isObservationLimit(item));
    limitations = limitations.filter((item) => !isObservationLimit(item));
    limitations.push(observationLimit);
  }
  if (!inferences.some((item) => WINDOW_WORDS.some((word) => item.includes(word)))) {
    inferences.push(`以上基于 ${input.window_days} 天观察窗，置信度：${CONFIDENCE_LABELS[confidence]}。`);
  }

  // 模型偶尔会输出重复句子；同一批缓存里只保留一次。
  inferences = [...new Set(inferences)];
  limitations = [...new Set(limitations)];

  return {
    contract_version: CAREER_BRIEF_CONTRACT_VERSION,
    generated_at: options.generated_at,
    as_of: input.as_of,
    sample_size: input.sample_size,
    window_days: input.window_days,
    facts,
    inferences,
    actions,
    evidence,
    limitations,
    long_term: (input.long_term?.policies ?? []).map((policy, index) => {
      const candidate = primaryChains[index];
      const primaryChain = choosePrimaryChain(policy.title, policy.target_chains, candidate);
      return {
        policy_title: policy.title,
        primary_chain: primaryChain,
        target_chains: policy.target_chains,
        relevant_job_count: policy.relevant_job_count,
        company_count: policy.company_count,
        observed_job_count: policy.observed_job_count,
        previous_observed_job_count: policy.previous_observed_job_count,
        observed_job_delta: policy.observed_job_delta,
        new_job_count: policy.new_job_count,
        representative_jobs: policy.representative_jobs,
      };
    }),
    confidence,
    observation_days: input.observation_days,
    prompt_version: options.prompt_version ?? CAREER_BRIEF_PROMPT_VERSION,
    receipt_id: options.receipt_id ?? null,
    model: options.model ?? null,
  };
}

interface CareerBriefRow {
  as_of: Date;
  generated_at: Date;
  sample_size: number;
  window_days: number;
  confidence: string;
  facts: string[];
  inferences: string[];
  actions: string[];
  evidence: CareerBriefEvidenceV1[];
  limitations: string[];
  long_term: CareerBriefLongTermDirectionV1[] | null;
}

export async function loadCareerBrief(db: Db): Promise<CareerBriefV1 | null> {
  const rows = await db<CareerBriefRow[]>`
    SELECT as_of, generated_at, sample_size, window_days, confidence, facts, inferences, actions, evidence, limitations, long_term
    FROM career_briefs
    ORDER BY generated_at DESC, as_of DESC, prompt_version DESC
    LIMIT 1`;
  const row = rows[0];
  if (row === undefined) return null;
  return {
    contract_version: CAREER_BRIEF_CONTRACT_VERSION,
    generated_at: new Date(row.generated_at).toISOString(),
    as_of: new Date(row.as_of).toISOString(),
    sample_size: row.sample_size,
    window_days: row.window_days,
    facts: row.facts,
    inferences: row.inferences,
    actions: row.actions,
    evidence: row.evidence,
    limitations: row.limitations,
    long_term: row.long_term ?? [],
    confidence: row.confidence as CareerBriefV1["confidence"],
  };
}

export async function saveCareerBrief(db: Db, record: CareerBriefRecordV1): Promise<void> {
  await db`
    INSERT INTO career_briefs (
      contract_version, as_of, generated_at, sample_size, window_days, observation_days, prompt_version,
      confidence, facts, inferences, actions, evidence, limitations, long_term, receipt_id, model
    ) VALUES (
      ${record.contract_version}, ${record.as_of}, ${record.generated_at}, ${record.sample_size},
      ${record.window_days}, ${record.observation_days}, ${record.prompt_version}, ${record.confidence},
      ${db.json(record.facts)}::jsonb, ${db.json(record.inferences)}::jsonb, ${db.json(record.actions)}::jsonb,
      ${db.json(record.evidence)}::jsonb, ${db.json(record.limitations)}::jsonb, ${db.json(record.long_term ?? [])}::jsonb, ${record.receipt_id}, ${record.model}
    )
    ON CONFLICT (as_of, prompt_version) DO UPDATE SET
      contract_version = EXCLUDED.contract_version,
      generated_at = EXCLUDED.generated_at,
      sample_size = EXCLUDED.sample_size,
      window_days = EXCLUDED.window_days,
      observation_days = EXCLUDED.observation_days,
      confidence = EXCLUDED.confidence,
      facts = EXCLUDED.facts,
      inferences = EXCLUDED.inferences,
      actions = EXCLUDED.actions,
      evidence = EXCLUDED.evidence,
      limitations = EXCLUDED.limitations,
      long_term = EXCLUDED.long_term,
      receipt_id = EXCLUDED.receipt_id,
      model = EXCLUDED.model,
      updated_at = now()`;
}

export interface CareerBriefModelResultV1 {
  draft: unknown;
  receipt_id?: number | null;
  model?: string | null;
}

export type CareerBriefLlmCaller = (
  input: CareerBriefInputV1,
  prompt: { system: string; user: string },
) => Promise<CareerBriefModelResultV1>;

export interface GenerateCareerBriefOptions {
  limit: number;
  window_days: number;
  prompt_version?: string;
  dry_run?: boolean;
  now?: () => Date;
}

/** 无样本时不调用模型也不写库，返回 null。 */
export async function generateCareerBrief(
  db: Db,
  callLlm: CareerBriefLlmCaller,
  options: GenerateCareerBriefOptions,
): Promise<CareerBriefRecordV1 | null> {
  const input = await buildCareerBriefInput(db, { limit: options.limit, window_days: options.window_days });
  if (input.sample_size === 0) return null;
  const result = await callLlm(input, buildCareerBriefPrompt(input));
  const record = composeCareerBrief(input, result.draft, {
    generated_at: (options.now ?? (() => new Date()))().toISOString(),
    ...(options.prompt_version === undefined ? {} : { prompt_version: options.prompt_version }),
    receipt_id: result.receipt_id ?? null,
    model: result.model ?? null,
  });
  if (options.dry_run !== true) await saveCareerBrief(db, record);
  return record;
}