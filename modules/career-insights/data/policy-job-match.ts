import type {
  EmploymentType,
  JobProfileV1,
  PolicyIndustryLinkV1,
  PolicyInstrumentV1,
  PolicyOccupationLinkV1,
  RoleFamily,
} from "../contracts/index.ts";
import { ROLE_FAMILY_KEYWORDS } from "./dictionaries.ts";
import {
  INDUSTRY_CHAINS,
  matchIndustryChain,
  matchJobChainNodes,
  type IndustryChainMatchV1,
  type IndustryChainV1,
  type JobChainNodeMatchV1,
} from "./industry-chains.ts";
import { selectProfileChainNodes } from "./job-profile.ts";
import { resolveOccupationVocabulary } from "./occupation-vocabulary.ts";

/**
 * 政策—岗位候选链接打分（0.2）。
 *
 * 只做「可解释的加权证据」，不训练模型、不输出因果：
 * - 必须有行业或职业交集，否则一律 excluded；技能/时间只能加分，不能单独建立链接。
 * - 行业命中具体链节点记 0.45，只命中链名记 0.25；职业职族命中记 0.25。
 * - 技能交集最多 0.15（每个 0.05），政策发布后一年内记 0.10，人才政策 × 校招/实习记 0.05。
 * - 抽取置信度低于 0.5 的行业/职业字段直接忽略，并在 limitations 中披露。
 * - 分数只用于排序与人工复核队列，页面必须同时展示证据路径。
 */
export const POLICY_JOB_MATCH_VERSION = "0.3" as const;

export const POLICY_JOB_MATCH_WEIGHTS = {
  industry_node: 0.45,
  industry_chain: 0.25,
  occupation_role_family: 0.25,
  occupation_title: 0.15,
  shared_skill: 0.05,
  shared_skill_max: 0.15,
  time_window: 0.1,
  talent_campus: 0.05,
} as const;

export const POLICY_JOB_MATCH_CONFIRM_THRESHOLD = 0.6;
/** 链级 0.25 + 时间窗 0.10 太弱，不再进入复核；职业标题命中 0.50 起。 */
export const POLICY_JOB_MATCH_REVIEW_THRESHOLD = 0.5;
export const POLICY_JOB_MATCH_TIME_WINDOW_DAYS = 365;
export const POLICY_MATCH_MIN_FIELD_CONFIDENCE = 0.5;

export type PolicyJobMatchStatusV1 = "confirmed_candidate" | "review" | "excluded";

export interface PolicyMatchInputV1 {
  policy_item_id: string;
  title: string;
  published_at: string | null;
  industries: readonly PolicyIndustryLinkV1[];
  occupations: readonly PolicyOccupationLinkV1[];
  instruments: readonly PolicyInstrumentV1[];
}

export interface JobMatchInputV1 {
  id: string;
  title: string;
  company_name: string;
  role_family: RoleFamily;
  skills: readonly string[];
  employment_type: EmploymentType;
  published_at: string | null;
  official_url: string;
  profile?: JobProfileV1 | null;
}

export interface PolicyJobMatchV1 {
  policy_item_id: string;
  job_id: string;
  score: number;
  status: PolicyJobMatchStatusV1;
  /** 人可读的证据路径，按固定顺序输出，便于页面直接展示。 */
  reasons: string[];
  evidence: {
    policy_quotes: string[];
    industry_chain: IndustryChainMatchV1[];
    job_chain_nodes: JobChainNodeMatchV1[];
    job_profile_quotes: string[];
    occupation_role_families: RoleFamily[];
    shared_skills: string[];
  };
  time_window: {
    policy_date: string | null;
    job_date: string | null;
    days: number | null;
    in_window: boolean;
  };
  limitations: string[];
}

/**
 * 职业文本 → 职族。先复用岗位标题词典，再补职业名称里常见的写法
 * （如「嵌入式软件工程师」不在标题词典里）。无法确定时返回 null，不猜测。
 */
const OCCUPATION_ROLE_FAMILY_EXTRAS: ReadonlyArray<{
  role_family: Exclude<RoleFamily, "unknown">;
  keywords: readonly string[];
}> = [
  {
    role_family: "ai_algorithm",
    keywords: ["算法", "机器学习", "深度学习", "计算机视觉", "自然语言", "大模型", "llm", "人工智能"],
  },
  {
    role_family: "ai_application_development",
    keywords: ["嵌入式软件", "软件开发", "开发工程师", "后端", "前端", "全栈", "测试开发", "数字孪生", "人工智能应用"],
  },
  { role_family: "data", keywords: ["数据分析", "数据开发", "数据工程", "数据科学"] },
  { role_family: "ai_product_operations", keywords: ["产品经理", "产品运营"] },
  {
    role_family: "hardware_engineering",
    keywords: [
      "嵌入式",
      "电力电子",
      "电气",
      "电子",
      "硬件",
      "电路",
      "机械",
      "结构",
      "射频",
      "fpga",
      "芯片",
      "光学",
      "储能",
      "电池",
      "电芯",
      "光伏",
      "逆变器",
      "电源",
    ],
  },
  {
    role_family: "manufacturing_quality",
    keywords: ["工艺", "制造", "质量", "设备", "生产", "装配", "技师", "技工", "电站运维", "设备运维"],
  },
  { role_family: "sales_business", keywords: ["销售", "商务", "市场", "客户"] },
  { role_family: "corporate_functions", keywords: ["财务", "人力", "行政", "采购", "法务", "供应链"] },
];

const ROLE_FAMILY_IDS: readonly RoleFamily[] = [
  "ai_algorithm",
  "ai_application_development",
  "data",
  "ai_product_operations",
  "hardware_engineering",
  "manufacturing_quality",
  "sales_business",
  "corporate_functions",
  "unknown",
];

export function resolveRoleFamilyFromText(text: string): RoleFamily | null {
  const haystack = text.trim().toLowerCase();
  if (haystack.length === 0) return null;
  // 模型可能直接输出枚举值（hardware_engineering），先按枚举识别。
  const direct = ROLE_FAMILY_IDS.find((roleFamily) => roleFamily === haystack);
  if (direct !== undefined) return direct;
  for (const [roleFamily, keywords] of Object.entries(ROLE_FAMILY_KEYWORDS)) {
    if (keywords.some((keyword) => haystack.includes(keyword.toLowerCase()))) {
      return roleFamily as RoleFamily;
    }
  }
  for (const entry of OCCUPATION_ROLE_FAMILY_EXTRAS) {
    if (entry.keywords.some((keyword) => haystack.includes(keyword.toLowerCase()))) {
      return entry.role_family;
    }
  }
  // 最后用职业受控词表兜底：官方职业名（如“人工智能工程技术人员”）能稳定映射到职族。
  const vocabulary = resolveOccupationVocabulary(text);
  return vocabulary?.role_family ?? null;
}

function parseTime(value: string | null): number | null {
  if (value === null) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

function dedupe(values: readonly string[]): string[] {
  return [...new Set(values.filter((value) => value.trim().length > 0))];
}

function policyChainMatches(
  policy: PolicyMatchInputV1,
  limitations: string[],
  chains?: readonly IndustryChainV1[],
): IndustryChainMatchV1[] {
  const usable: PolicyIndustryLinkV1[] = [];
  for (const industry of policy.industries) {
    if (industry.confidence < POLICY_MATCH_MIN_FIELD_CONFIDENCE) {
      limitations.push(`已忽略低置信度行业「${industry.industry_name}」(${industry.confidence})`);
      continue;
    }
    usable.push(industry);
  }
  const primary = usable.filter((industry) => industry.is_primary === true);
  // 有明确主行业时只链接主行业；旧数据没有标记才退回全部行业。
  const source = primary.length > 0 ? primary : usable;

  const matches: IndustryChainMatchV1[] = [];
  for (const industry of source) {
    const texts = [industry.industry_name, industry.chain_node ?? ""];
    for (const text of texts) {
      for (const match of matchIndustryChain(text, chains)) {
        const key = `${match.chain_id}\u0000${match.node_id ?? ""}`;
        if (matches.some((item) => `${item.chain_id}\u0000${item.node_id ?? ""}` === key)) continue;
        matches.push(match);
      }
    }
  }
  return matches;
}

function occupationRoleFamilies(
  policy: PolicyMatchInputV1,
  limitations: string[],
): RoleFamily[] {
  const usable: PolicyOccupationLinkV1[] = [];
  for (const occupation of policy.occupations) {
    if (occupation.confidence < POLICY_MATCH_MIN_FIELD_CONFIDENCE) {
      limitations.push(`已忽略低置信度职业「${occupation.occupation_name}」(${occupation.confidence})`);
      continue;
    }
    usable.push(occupation);
  }
  const primary = usable.filter((occupation) => occupation.is_primary === true);
  const source = primary.length > 0 ? primary : usable;

  const roleFamilies: RoleFamily[] = [];
  for (const occupation of source) {
    const roleFamily =
      resolveRoleFamilyFromText(occupation.role_family ?? "") ??
      resolveRoleFamilyFromText(occupation.occupation_name);
    if (roleFamily === null) {
      limitations.push(`职业「${occupation.occupation_name}」未映射到职族`);
      continue;
    }
    if (!roleFamilies.includes(roleFamily)) roleFamilies.push(roleFamily);
  }
  return roleFamilies;
}

function policyNodeSkills(
  matches: readonly IndustryChainMatchV1[],
  chains: readonly IndustryChainV1[] = INDUSTRY_CHAINS,
): string[] {
  const skillIds: string[] = [];
  for (const match of matches) {
    if (match.node_id === null) continue;
    const chain = chains.find((item) => item.chain_id === match.chain_id);
    const node = chain?.nodes.find((item) => item.node_id === match.node_id);
    for (const skillId of node?.skills ?? []) {
      if (!skillIds.includes(skillId)) skillIds.push(skillId);
    }
  }
  return skillIds;
}

function profileJobChainNodes(
  job: JobMatchInputV1,
  titleNodes: readonly JobChainNodeMatchV1[],
  chains: readonly IndustryChainV1[] = INDUSTRY_CHAINS,
): JobChainNodeMatchV1[] {
  if (job.profile == null) return [];
  const matches: JobChainNodeMatchV1[] = [];
  for (const profileNode of selectProfileChainNodes(job.profile)) {
    if (
      titleNodes.some(
        (node) => node.chain_id === profileNode.chain_id && node.node_id === profileNode.node_id,
      )
    ) {
      continue;
    }
    const chain = chains.find((item) => item.chain_id === profileNode.chain_id);
    const node = chain?.nodes.find((item) => item.node_id === profileNode.node_id);
    if (chain === undefined || node === undefined || !node.role_families.includes(job.role_family)) {
      continue;
    }
    matches.push({
      chain_id: chain.chain_id,
      chain_name: chain.name,
      node_id: node.node_id,
      node_name: node.name,
      title_matches: [],
      skill_matches: [],
      score: 0,
      source: "profile",
      evidence_quote: profileNode.evidence_quote,
    });
  }
  return matches;
}

/** 公示、名单、评选结果类标题不是产业政策，不参与政策-岗位链接。 */
const POLICY_LINK_TITLE_EXCLUSIONS: readonly string[] = [
  "公示",
  "名单",
  "入选",
  "评选",
  "表彰",
  "结果",
  "招聘公告",
  "招录公告",
  "招标",
  "中标",
  "采购公告",
];

export function isPolicyEligibleForLinking(title: string): boolean {
  return !POLICY_LINK_TITLE_EXCLUSIONS.some((keyword) => title.includes(keyword));
}

const OCCUPATION_GENERIC_SUFFIX =
  /(工程技术人员|工程师|技术人员|技术员|管理师|设计师|分析师|操作员|运维员|训练师|程序员|专员|经理|人员|岗位|方向|师)$/;

/**
 * 职业名与岗位标题的字面重合：先比全名，再剥掉“工程师/经理”等泛化后缀比核心词。
 * 职族一致但标题没有职业词时，不构成职业证据（否则「中药饮片生产」会连到所有制造岗位）。
 */
export function occupationMatchesJobTitle(
  occupations: readonly PolicyOccupationLinkV1[],
  jobTitle: string,
): boolean {
  const title = jobTitle.toLowerCase();
  const usable = occupations.filter(
    (occupation) => occupation.confidence >= POLICY_MATCH_MIN_FIELD_CONFIDENCE,
  );
  const primary = usable.filter((occupation) => occupation.is_primary === true);
  const source = primary.length > 0 ? primary : usable;
  for (const occupation of source) {
    const name = occupation.occupation_name.trim().toLowerCase();
    if (name.length >= 2 && title.includes(name)) return true;
    for (const token of name.split(/[\s、，,；;：:（）()《》\/\\\-—·]+/)) {
      if (token.length < 2) continue;
      const stripped = token.replace(OCCUPATION_GENERIC_SUFFIX, "");
      if (stripped.length >= 2 && title.includes(stripped)) return true;
    }
  }
  return false;
}

/** 单条政策 × 单个岗位，返回完整证据路径与状态。 */
export function matchPolicyToJob(
  policy: PolicyMatchInputV1,
  job: JobMatchInputV1,
  chains?: readonly IndustryChainV1[],
): PolicyJobMatchV1 {
  if (!isPolicyEligibleForLinking(policy.title)) {
    return {
      policy_item_id: policy.policy_item_id,
      job_id: job.id,
      score: 0,
      status: "excluded",
      reasons: ["政策标题属于公示/名单/结果类，不参与政策-岗位链接"],
      evidence: {
        policy_quotes: [],
        industry_chain: [],
        job_chain_nodes: [],
        job_profile_quotes: [],
        occupation_role_families: [],
        shared_skills: [],
      },
      time_window: {
        policy_date: policy.published_at,
        job_date: job.published_at,
        days: null,
        in_window: false,
      },
      limitations: ["政策标题是公示/名单/结果类，跳过链接计算"],
    };
  }

  const limitations: string[] = [];
  const chainMatches = policyChainMatches(policy, limitations, chains);
  const roleFamilies = occupationRoleFamilies(policy, limitations);
  const titleJobNodes = matchJobChainNodes(job, chains);
  const profileJobNodes = profileJobChainNodes(job, titleJobNodes, chains);
  const jobNodes = [...titleJobNodes, ...profileJobNodes];
  const jobProfileQuotes = dedupe(profileJobNodes.map((node) => node.evidence_quote ?? ""));
  if (profileJobNodes.length > 0) {
    limitations.push("岗位链节点来自 JD 正文抽取，非岗位标题");
  }

  const reasons: string[] = [];
  let score = 0;

  const nodeOverlap = chainMatches.find(
    (policyMatch) =>
      policyMatch.node_id !== null &&
      jobNodes.some(
        (jobNode) =>
          jobNode.chain_id === policyMatch.chain_id && jobNode.node_id === policyMatch.node_id,
      ),
  );
  const nodeOverlapJobNode =
    nodeOverlap === undefined
      ? undefined
      : jobNodes.find(
          (jobNode) =>
            jobNode.chain_id === nodeOverlap.chain_id && jobNode.node_id === nodeOverlap.node_id,
        );
  const chainOverlap = chainMatches.find((policyMatch) =>
    jobNodes.some((jobNode) => jobNode.chain_id === policyMatch.chain_id),
  );
  const hasIndustryEvidence = nodeOverlap !== undefined || chainOverlap !== undefined;

  if (nodeOverlap !== undefined) {
    score += POLICY_JOB_MATCH_WEIGHTS.industry_node;
    if (nodeOverlapJobNode?.source === "profile") {
      reasons.push(`行业链节点一致（岗位 JD 证据）：${nodeOverlap.chain_name} / ${nodeOverlap.node_name}`);
    } else {
      reasons.push(`行业链节点一致：${nodeOverlap.chain_name} / ${nodeOverlap.node_name}`);
    }
  } else if (chainOverlap !== undefined) {
    score += POLICY_JOB_MATCH_WEIGHTS.industry_chain;
    reasons.push(`产业链一致：${chainOverlap.chain_name}`);
    if (chainOverlap.scope === "chain") {
      limitations.push("政策只定位到产业链，未细化到具体环节");
    }
  }

  const occupationOverlap = roleFamilies.find((roleFamily) => roleFamily === job.role_family);
  const occupationTitleHit = occupationMatchesJobTitle(policy.occupations, job.title);
  // 职族一致但标题没有职业词、行业也不同链时，不构成职业证据。
  const hasOccupationEvidence =
    occupationOverlap !== undefined && (occupationTitleHit || hasIndustryEvidence);
  if (hasOccupationEvidence) {
    score += POLICY_JOB_MATCH_WEIGHTS.occupation_role_family;
    reasons.push(`职业职族一致：${job.role_family}`);
    if (occupationTitleHit) {
      score += POLICY_JOB_MATCH_WEIGHTS.occupation_title;
      reasons.push("岗位标题含政策职业词");
    }
  }

  const jobSkills = new Set(job.skills);
  const sharedSkills = policyNodeSkills(chainMatches, chains).filter((skillId) => jobSkills.has(skillId));
  if (sharedSkills.length > 0) {
    score += Math.min(
      POLICY_JOB_MATCH_WEIGHTS.shared_skill_max,
      sharedSkills.length * POLICY_JOB_MATCH_WEIGHTS.shared_skill,
    );
    reasons.push(`技能交集：${sharedSkills.join("、")}`);
  }

  const policyMs = parseTime(policy.published_at);
  const jobMs = parseTime(job.published_at);
  let days: number | null = null;
  let inWindow = false;
  if (policyMs !== null && jobMs !== null) {
    days = Math.round((jobMs - policyMs) / 86_400_000);
    inWindow = days >= 0 && days <= POLICY_JOB_MATCH_TIME_WINDOW_DAYS;
    if (inWindow) {
      score += POLICY_JOB_MATCH_WEIGHTS.time_window;
      reasons.push(`岗位发布于政策后 ${days} 天内`);
    } else if (days < 0) {
      reasons.push("岗位早于政策发布，不计时间窗");
    } else {
      reasons.push(`岗位距政策 ${days} 天，超出时间窗`);
    }
  } else {
    limitations.push("政策或岗位发布日期缺失，未计入时间窗");
  }

  const hasTalentInstrument = policy.instruments.some(
    (instrument) => instrument.type === "talent",
  );
  const isStudentRole = job.employment_type === "campus" || job.employment_type === "internship";
  if (hasTalentInstrument && isStudentRole) {
    score += POLICY_JOB_MATCH_WEIGHTS.talent_campus;
    reasons.push("人才政策 × 校招/实习岗位");
  }

  const hasFieldEvidence = hasIndustryEvidence || hasOccupationEvidence;
  // 时间窗与人才政策只是“时点/身份”线索，不能单独证明岗位内容属于该环节。
  // 复核至少要有内容层证据：职族一致、标题含政策职业词、或技能交集。
  const hasStructuralEvidence =
    occupationOverlap !== undefined ||
    occupationTitleHit ||
    sharedSkills.length > 0 ||
    (nodeOverlapJobNode?.title_matches.length ?? 0) > 0;
  const rounded = Math.min(1, Math.round(score * 100) / 100);

  let status: PolicyJobMatchStatusV1;
  if (!hasFieldEvidence) {
    status = "excluded";
    reasons.push("没有行业或职业证据，不建立链接");
  } else if (!hasStructuralEvidence) {
    status = "excluded";
    reasons.push("只有行业节点与时间窗证据，缺少职族/标题/技能证据，仅保留为弱信号");
  } else if (rounded >= POLICY_JOB_MATCH_CONFIRM_THRESHOLD) {
    status = "confirmed_candidate";
  } else if (rounded >= POLICY_JOB_MATCH_REVIEW_THRESHOLD) {
    status = "review";
  } else {
    status = "excluded";
    reasons.push("低于复核阈值，仅保留为弱信号");
  }

  if (chainMatches.length === 0) limitations.push("政策未解析出可映射的行业");
  if (roleFamilies.length === 0) limitations.push("政策未解析出可映射的职业");

  return {
    policy_item_id: policy.policy_item_id,
    job_id: job.id,
    score: rounded,
    status,
    reasons,
    evidence: {
      policy_quotes: dedupe(
        [...policy.industries, ...policy.occupations]
          .filter((link) => link.confidence >= POLICY_MATCH_MIN_FIELD_CONFIDENCE)
          .map((link) => link.evidence_quote),
      ),
      industry_chain: chainMatches,
      job_chain_nodes: jobNodes,
      job_profile_quotes: jobProfileQuotes,
      occupation_role_families: hasOccupationEvidence ? roleFamilies : [],
      shared_skills: sharedSkills,
    },
    time_window: {
      policy_date: policy.published_at,
      job_date: job.published_at,
      days,
      in_window: inWindow,
    },
    limitations: dedupe(limitations),
  };
}

/** 批量打分，按分数降序、岗位 ID 升序稳定排序。 */
export function matchPolicyToJobs(
  policy: PolicyMatchInputV1,
  jobs: readonly JobMatchInputV1[],
  chains?: readonly IndustryChainV1[],
): PolicyJobMatchV1[] {
  return jobs
    .map((job) => matchPolicyToJob(policy, job, chains))
    .sort((left, right) => right.score - left.score || left.job_id.localeCompare(right.job_id));
}

/**
 * 页面可展示的链接：状态非 excluded、且有行业或职业证据、且至少一条政策原文证据。
 * 没有证据路径的链接一律不展示。
 */
export function selectDisplayableMatches(
  matches: readonly PolicyJobMatchV1[],
): PolicyJobMatchV1[] {
  return matches.filter(
    (match) =>
      match.status !== "excluded" &&
      match.evidence.policy_quotes.length > 0 &&
      (match.evidence.industry_chain.length > 0 ||
        match.evidence.occupation_role_families.length > 0),
  );
}
