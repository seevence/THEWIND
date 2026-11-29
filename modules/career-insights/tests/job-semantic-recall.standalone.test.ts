import assert from "node:assert/strict";
import test from "node:test";
import type { PolicyMatchInputV1 } from "../data/policy-job-match.ts";
import {
  buildJobRecallText,
  buildPolicyRecallText,
  lexicalOverlapScore,
  selectSemanticCandidates,
  SEMANTIC_RECALL_MIN_COSINE,
  SEMANTIC_RECALL_MIN_SCORE,
  SEMANTIC_RECALL_TOP_PER_POLICY,
} from "../backend/job-semantic-recall.ts";

const policy: PolicyMatchInputV1 = {
  policy_item_id: "policy-1",
  title: "人工智能产业人才支持政策",
  published_at: "2026-01-01",
  industries: [{
    industry_code: null,
    industry_name: "人工智能",
    chain_node: "大模型",
    confidence: 0.9,
    evidence_quote: "支持人工智能产业发展。",
  }],
  occupations: [{
    occupation_code: null,
    occupation_name: "算法工程师",
    role_family: "ai_algorithm",
    confidence: 0.9,
    evidence_quote: "支持算法人才培养。",
  }],
  instruments: [{
    type: "talent",
    description: "人才补贴",
    strength: "最高三十万元",
    effective_date: null,
    evidence_quote: "给予人才补贴。",
  }],
};

test("召回文本保留政策结构化字段与岗位正文", () => {
  const policyText = buildPolicyRecallText(policy);
  for (const expected of [
    "人工智能产业人才支持政策",
    "人工智能",
    "大模型",
    "算法工程师",
    "ai_algorithm",
    "人才补贴",
    "最高三十万元",
    "给予人才补贴。",
  ]) {
    assert.ok(policyText.includes(expected), `缺少政策文本：${expected}`);
  }
  assert.equal(
    buildJobRecallText({ title: "算法工程师", company_name: "示例科技", raw_text: "负责模型训练。" }),
    "算法工程师\n示例科技\n负责模型训练。",
  );
});

test("词法重叠对空串返回零，按政策词项覆盖率计分", () => {
  assert.equal(lexicalOverlapScore("", "人工智能"), 0);
  assert.equal(lexicalOverlapScore("人工智能", ""), 0);
  assert.equal(lexicalOverlapScore("人工智能", "人工智能"), 1);
  assert.equal(lexicalOverlapScore("人工智能", "完全无关"), 0);
  const partial = lexicalOverlapScore("人工智能 人才补贴", "人工智能算法岗位");
  assert.ok(partial > 0 && partial < 1);
});

test("候选排除证据链岗位并按分数、岗位 ID 稳定排序", () => {
  const input = {
    policy_item_id: policy.policy_item_id,
    scores: new Map([
      ["job-b", 0.2],
      ["job-a", 0.2],
      ["job-c", 0.7],
      ["direct-job", 0.99],
      ["low-job", SEMANTIC_RECALL_MIN_SCORE - 0.001],
    ]),
    directJobIds: new Set(["direct-job"]),
    inferredJobIds: new Set(["job-b", "job-c"]),
    method: "lexical" as const,
  };
  assert.deepEqual(selectSemanticCandidates(input), [
    { job_id: "job-c", score: 0.7, in_inferred_layer: true },
    { job_id: "job-a", score: 0.2, in_inferred_layer: false },
    { job_id: "job-b", score: 0.2, in_inferred_layer: true },
  ]);
  assert.deepEqual(
    selectSemanticCandidates({ ...input, top: 1 }).map((candidate) => candidate.job_id),
    ["job-c"],
  );
  assert.equal(SEMANTIC_RECALL_TOP_PER_POLICY, 50);
});

test("向量模式使用独立余弦阈值并支持显式覆盖", () => {
  const input = {
    policy_item_id: policy.policy_item_id,
    scores: new Map([
      ["below", SEMANTIC_RECALL_MIN_COSINE - 0.001],
      ["boundary", SEMANTIC_RECALL_MIN_COSINE],
      ["best", 0.9],
    ]),
    directJobIds: new Set<string>(),
    inferredJobIds: new Set<string>(),
    method: "embedding" as const,
  };
  assert.deepEqual(
    selectSemanticCandidates(input).map((candidate) => candidate.job_id),
    ["best", "boundary"],
  );
  assert.deepEqual(
    selectSemanticCandidates({ ...input, minScore: 0.91 }),
    [],
  );
});