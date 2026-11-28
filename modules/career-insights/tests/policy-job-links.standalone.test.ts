import assert from "node:assert/strict";
import { test } from "node:test";
import {
  fromStoredPolicyJobLink,
  policyJobLinkExcerpt,
  selectPersistablePolicyJobMatches,
  toStoredPolicyJobLink,
} from "../backend/policy-job-links.ts";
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
