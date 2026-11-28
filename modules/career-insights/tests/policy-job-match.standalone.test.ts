import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  PolicyIndustryLinkV1,
  PolicyInstrumentV1,
  PolicyOccupationLinkV1,
} from "../contracts/index.ts";
import {
  POLICY_JOB_MATCH_TIME_WINDOW_DAYS,
  matchPolicyToJob,
  matchPolicyToJobs,
  resolveRoleFamilyFromText,
  selectDisplayableMatches,
  type JobMatchInputV1,
  type PolicyMatchInputV1,
} from "../data/policy-job-match.ts";

function industry(
  industryName: string,
  chainNode: string | null = null,
  confidence = 0.9,
): PolicyIndustryLinkV1 {
  return {
    industry_code: null,
    industry_name: industryName,
    chain_node: chainNode,
    confidence,
    evidence_quote: `${industryName}是本次政策支持方向。`,
  };
}

function occupation(occupationName: string, roleFamily: string | null = null, confidence = 0.9): PolicyOccupationLinkV1 {
  return {
    occupation_code: null,
    occupation_name: occupationName,
    role_family: roleFamily,
    confidence,
    evidence_quote: `支持培养${occupationName}。`,
  };
}

function talentInstrument(): PolicyInstrumentV1 {
  return {
    type: "talent",
    description: "人才引进与培养",
    effective_date: null,
    strength: null,
    evidence_quote: "加大人才引进力度。",
  };
}

function policy(overrides: Partial<PolicyMatchInputV1> = {}): PolicyMatchInputV1 {
  return {
    policy_item_id: "policy-1",
    title: "关于支持产业发展的若干措施",
    published_at: "2026-01-01",
    industries: [],
    occupations: [],
    instruments: [],
    ...overrides,
  };
}

function job(overrides: Partial<JobMatchInputV1> = {}): JobMatchInputV1 {
  return {
    id: "job-1",
    title: "半导体设备工程师",
    company_name: "示例公司",
    role_family: "manufacturing_quality",
    skills: [],
    employment_type: "experienced",
    published_at: "2026-03-01",
    official_url: "https://example.com/job-1",
    ...overrides,
  };
}

test("职业文本映射职族：优先复用标题词典，再补职业写法", () => {
  assert.equal(resolveRoleFamilyFromText("算法工程师"), "ai_algorithm");
  assert.equal(resolveRoleFamilyFromText("嵌入式软件工程师"), "ai_application_development");
  assert.equal(resolveRoleFamilyFromText("电力电子工程师"), "hardware_engineering");
  assert.equal(resolveRoleFamilyFromText("设备工程师"), "manufacturing_quality");
  // 模型直接输出枚举值时也要能识别。
  assert.equal(resolveRoleFamilyFromText("hardware_engineering"), "hardware_engineering");
  // 职业受控词表兜底：官方职业名能映射到职族。
  assert.equal(resolveRoleFamilyFromText("人工智能工程技术人员"), "ai_algorithm");
  assert.equal(resolveRoleFamilyFromText("储能电站智能运维人员"), "hardware_engineering");
  assert.equal(resolveRoleFamilyFromText("量子占星师"), null);
});

test("公示/名单类政策不参与链接", () => {
  const match = matchPolicyToJob(
    policy({
      title: "2026年湖南省基础教育创新案例入选名单公示",
      industries: [industry("人工智能")],
    }),
    job({ title: "算法工程师", role_family: "ai_algorithm", published_at: "2026-02-01" }),
  );
  assert.equal(match.status, "excluded");
  assert.equal(match.score, 0);
  assert.ok(match.reasons[0]?.includes("公示"));
});

test("技能命中但岗位标题没有链节点词时不建链", () => {
  const match = matchPolicyToJob(
    policy({ industries: [industry("新型储能")] }),
    job({
      title: "C++量化开发岗",
      role_family: "ai_application_development",
      skills: ["cpp"],
      published_at: "2026-02-01",
    }),
  );
  assert.equal(match.status, "excluded");
  assert.equal(match.evidence.job_chain_nodes.length, 0);
});

test("职族一致但岗位标题没有职业词时，不构成职业证据", () => {
  const match = matchPolicyToJob(
    policy({ occupations: [occupation("中药饮片生产")] }),
    job({
      title: "厂建安全工程师",
      role_family: "manufacturing_quality",
      published_at: "2026-02-01",
    }),
  );
  assert.equal(match.status, "excluded");
  assert.deepEqual(match.evidence.occupation_role_families, []);
});

test("只链接政策的主行业，顺带提及的行业不建链", () => {
  const policyWithPrimary = policy({
    industries: [
      { ...industry("新型储能", "储能电池及关键材料制造"), is_primary: true },
      { ...industry("人工智能"), is_primary: false },
    ],
  });

  const aiJob = matchPolicyToJob(
    policyWithPrimary,
    job({ title: "AI Agent工程师", role_family: "ai_application_development" }),
  );
  assert.equal(aiJob.status, "excluded");

  const storageJob = matchPolicyToJob(
    policyWithPrimary,
    job({ title: "电芯研发工程师", role_family: "hardware_engineering" }),
  );
  assert.notEqual(storageJob.status, "excluded");
  assert.ok(storageJob.evidence.industry_chain.every((item) => item.chain_id !== "ai"));
});

test("只使用政策的主职业，顺带提及的职业不建立证据", () => {
  const policyWithPrimary = policy({
    occupations: [
      { ...occupation("储能工程师"), is_primary: true },
      { ...occupation("人工智能工程技术人员"), is_primary: false },
    ],
  });
  const match = matchPolicyToJob(
    policyWithPrimary,
    job({ title: "人工智能算法工程师", role_family: "ai_algorithm" }),
  );

  assert.equal(match.status, "excluded");
  assert.deepEqual(match.evidence.occupation_role_families, []);
});

test("行业链节点 + 职业职族 + 时间窗 = 确认候选，证据路径完整", () => {
  const match = matchPolicyToJob(
    policy({
      industries: [industry("半导体设备")],
      occupations: [occupation("设备工程师")],
    }),
    job(),
  );

  assert.equal(match.status, "confirmed_candidate");
  assert.equal(match.score, 0.95);
  assert.equal(match.time_window.days, 59);
  assert.equal(match.time_window.in_window, true);
  assert.deepEqual(
    match.evidence.industry_chain.map((item) => [item.chain_id, item.node_id]),
    [["semiconductor", "semiconductor_equipment"]],
  );
  assert.equal(match.evidence.occupation_role_families.includes("manufacturing_quality"), true);
  assert.equal(match.evidence.policy_quotes.length, 2);
  assert.ok(match.reasons.some((reason) => reason.includes("行业链节点一致")));
  assert.ok(match.reasons.some((reason) => reason.includes("职业职族一致")));
  assert.ok(match.reasons.some((reason) => reason.includes("政策后")));
});

test("只有职业证据也能进入复核队列，但不到确认阈值", () => {
  const match = matchPolicyToJob(
    policy({
      occupations: [occupation("算法工程师")],
      published_at: "2026-01-01",
    }),
    job({
      title: "算法工程师",
      role_family: "ai_algorithm",
      employment_type: "campus",
      published_at: "2026-02-01",
    }),
  );

  assert.equal(match.status, "review");
  assert.equal(match.score, 0.5);
  assert.equal(match.evidence.industry_chain.length, 0);
  assert.deepEqual(match.evidence.occupation_role_families, ["ai_algorithm"]);
});

test("人才政策 × 校招岗位加分，链节点 + 职族 + 技能 + 时间窗可达确认", () => {
  const match = matchPolicyToJob(
    policy({
      industries: [industry("大模型训练")],
      occupations: [occupation("算法工程师")],
      instruments: [talentInstrument()],
    }),
    job({
      title: "大模型算法工程师",
      role_family: "ai_algorithm",
      skills: ["pytorch"],
      employment_type: "campus",
      published_at: "2026-02-01",
    }),
  );

  assert.equal(match.status, "confirmed_candidate");
  assert.equal(match.score, 1);
  assert.deepEqual(match.evidence.shared_skills, ["pytorch"]);
  assert.ok(match.reasons.some((reason) => reason.includes("人才政策 × 校招/实习岗位")));
});

test("没有行业或职业证据时不建立链接，技能与时间不能单独成链", () => {
  const match = matchPolicyToJob(
    policy({ occupations: [occupation("设备工程师", null, 0.3)] }),
    job({ published_at: "2026-02-01" }),
  );

  assert.equal(match.status, "excluded");
  assert.ok(match.reasons.some((reason) => reason.includes("没有行业或职业证据")));
  assert.ok(match.limitations.some((limitation) => limitation.includes("低置信度职业")));
});

test("岗位早于政策发布时不计时间窗，但仍保留行业/职业证据", () => {
  const match = matchPolicyToJob(
    policy({
      published_at: "2026-06-01",
      industries: [industry("半导体设备")],
      occupations: [occupation("设备工程师")],
    }),
    job(),
  );

  assert.equal(match.time_window.in_window, false);
  assert.ok(match.time_window.days !== null && match.time_window.days < 0);
  assert.ok(match.reasons.some((reason) => reason.includes("岗位早于政策发布")));
  assert.equal(match.status, "confirmed_candidate");
  assert.equal(match.score, 0.85);
});

test("批量打分按分数排序，展示层过滤无证据链接", () => {
  const matches = matchPolicyToJobs(
    policy({
      industries: [industry("半导体设备")],
      occupations: [occupation("设备工程师")],
    }),
    [
      job({ id: "job-strong" }),
      job({ id: "job-weak", title: "行政专员", role_family: "corporate_functions" }),
      job({ id: "job-empty", title: "行政专员", role_family: "corporate_functions", published_at: null }),
    ],
  );

  assert.equal(matches[0]?.job_id, "job-strong");
  const displayable = selectDisplayableMatches(matches);
  assert.deepEqual(displayable.map((match) => match.job_id), ["job-strong"]);
});

test("时间窗常量固定为一年", () => {
  assert.equal(POLICY_JOB_MATCH_TIME_WINDOW_DAYS, 365);
});
