import assert from "node:assert/strict";
import { test } from "node:test";
import {
  fromStoredPolicyJobLink,
  policyJobLinkExcerpt,
  selectPersistablePolicyJobMatches,
  toStoredPolicyJobLink,
} from "../backend/policy-job-links.ts";
import { fromPolicyJobLinkRow } from "../backend/policy-job-link-read.ts";
import type { PolicyJobMatchV1 } from "../data/policy-job-match.ts";

function match(overrides: Partial<PolicyJobMatchV1> = {}): PolicyJobMatchV1 {
  return {
    policy_item_id: "policy-1",
    job_id: "11111111-1111-4111-8111-111111111111",
    score: 0.8,
    status: "confirmed_candidate",
    reasons: ["行业链节点一致：半导体/集成电路 / 半导体设备/零部件"],
    evidence: {
      policy_quotes: ["支持半导体设备产业发展"],
      industry_chain: [],
      job_chain_nodes: [],
      job_profile_quotes: [],
      occupation_role_families: ["manufacturing_quality"],
      shared_skills: [],
    },
    time_window: {
      policy_date: "2026-01-01",
      job_date: "2026-03-01",
      days: 59,
      in_window: true,
    },
    limitations: [],
    ...overrides,
  };
}

test("存储行往返保留分数、证据与时间窗", () => {
  const row = toStoredPolicyJobLink(match(), {
    match_version: "0.1",
    computed_at: "2026-11-28T00:00:00.000Z",
  });
  assert.equal(row.status, "confirmed_candidate");
  assert.equal(row.score, 0.8);
  assert.equal(row.computed_at, "2026-11-28T00:00:00.000Z");

  const back = fromStoredPolicyJobLink({
    ...row,
    // postgres numeric 返回字符串
    score: "0.800",
    reasons: row.reasons,
    evidence: row.evidence,
    time_window: row.time_window,
    limitations: row.limitations,
    computed_at: row.computed_at,
  });
  assert.equal(back.score, 0.8);
  assert.deepEqual(back.evidence, row.evidence);
  assert.deepEqual(back.time_window, row.time_window);
  assert.deepEqual(back.reasons, row.reasons);
});

test("excluded 链接不得落库", () => {
  assert.throws(
    () =>
      toStoredPolicyJobLink(match({ status: "excluded" }), {
        match_version: "0.1",
        computed_at: "2026-11-28T00:00:00.000Z",
      }),
    /excluded/,
  );
});

test("旧存储行缺少画像证据时自动补空数组", () => {
  const stored = toStoredPolicyJobLink(match(), {
    match_version: "0.1",
    computed_at: "2026-11-28T00:00:00.000Z",
  });
  const back = fromStoredPolicyJobLink({
    ...stored,
    evidence: {
      policy_quotes: stored.evidence.policy_quotes,
      industry_chain: stored.evidence.industry_chain,
      job_chain_nodes: stored.evidence.job_chain_nodes,
      occupation_role_families: stored.evidence.occupation_role_families,
      shared_skills: stored.evidence.shared_skills,
    },
  });
  assert.deepEqual(back.evidence.job_profile_quotes, []);
});

test("只保留 confirmed/review 且有政策原文证据的链接", () => {
  const matches = [
    match(),
    match({ job_id: "job-review", status: "review", score: 0.4 }),
    match({ job_id: "job-excluded", status: "excluded" }),
    match({ job_id: "job-no-quote", evidence: { ...match().evidence, policy_quotes: [] } }),
  ];
  assert.deepEqual(
    selectPersistablePolicyJobMatches(matches).map((item) => item.job_id),
    ["11111111-1111-4111-8111-111111111111", "job-review"],
  );
});

test("证据摘录压缩空白并截断", () => {
  assert.equal(policyJobLinkExcerpt("  支持\n\n半导体   设备  "), "支持 半导体 设备");
  assert.equal(policyJobLinkExcerpt("   "), null);
  assert.equal(policyJobLinkExcerpt(null), null);
  assert.equal(policyJobLinkExcerpt("a".repeat(600))?.length, 500);
});

test("读侧行映射保留分数、证据、时间窗与政策/岗位字段", () => {
  const item = fromPolicyJobLinkRow({
    policy_item_id: "policy-1",
    job_id: "11111111-1111-4111-8111-111111111111",
    // postgres numeric 返回字符串
    score: "0.800",
    status: "confirmed_candidate",
    reasons: ["行业链节点一致：电力电子/新型储能 / 电芯/电池"],
    evidence: {
      policy_quotes: ["支持新型储能产业规模化发展。"],
      industry_chain: [
        {
          chain_id: "power_electronics_storage",
          chain_name: "电力电子/新型储能",
          node_id: "cell",
          node_name: "电芯/电池",
          matched_alias: "新型储能",
          scope: "node",
        },
      ],
      job_chain_nodes: [],
      job_profile_quotes: [],
      occupation_role_families: ["manufacturing_quality"],
      shared_skills: ["python"],
    },
    time_window: { policy_date: "2026-01-01", job_date: "2026-03-01", days: 59, in_window: true },
    limitations: [],
    computed_at: "2026-11-28T00:00:00.000Z",
    policy_title: "十五五新型储能实施方案",
    policy_issuer: "示例部门",
    policy_published_at: new Date("2026-01-01T00:00:00.000Z"),
    policy_official_url: "https://example.gov/policies/1",
    job_title: "储能电池工艺工程师",
    job_company_name: "示例储能公司",
    job_published_at: "2026-03-01",
    job_official_url: "https://careers.example/jobs/1",
  });

  assert.equal(item.score, 0.8);
  assert.equal(item.policy.published_at, "2026-01-01");
  assert.equal(item.policy.title, "十五五新型储能实施方案");
  assert.equal(item.job.published_at, "2026-03-01");
  assert.deepEqual(item.policy_quotes, ["支持新型储能产业规模化发展。"]);
  assert.deepEqual(item.industry_chain.map((node) => node.node_name), ["电芯/电池"]);
  assert.deepEqual(item.time_window, { policy_date: "2026-01-01", job_date: "2026-03-01", days: 59, in_window: true });
  assert.equal(item.computed_at, "2026-11-28T00:00:00.000Z");
});
