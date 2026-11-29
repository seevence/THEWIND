import assert from "node:assert/strict";
import { test } from "node:test";
import { JOB_PROFILE_SCHEMA_VERSION } from "../contracts/job-profile.ts";
import type { IndustryChainV1 } from "../data/industry-chains.ts";
import {
  JOB_PROFILE_MAX_BODY_CHARS,
  JOB_PROFILE_PROMPT_VERSION,
  JobProfileValidationError,
  buildJobProfilePrompt,
  parseJobProfile,
  selectProfileChainNodes,
  type JobProfileInputV1,
} from "../data/job-profile.ts";

const CHAINS: readonly IndustryChainV1[] = [
  {
    chain_id: "chain-ai",
    name: "人工智能",
    aliases: ["AI"],
    nodes: [
      {
        node_id: "algorithm",
        name: "算法研发",
        aliases: ["机器学习"],
        role_families: ["ai_algorithm"],
        skills: ["Python"],
        title_keywords: ["算法工程师"],
      },
      {
        node_id: "platform",
        name: "平台研发",
        aliases: ["训练平台"],
        role_families: ["ai_application_development"],
        skills: ["TensorFlow"],
        title_keywords: ["平台工程师"],
      },
    ],
  },
];

const INPUT: JobProfileInputV1 = {
  job_id: "job-1",
  title: "机器学习算法工程师",
  company_name: "示例公司",
  role_family: "ai_algorithm",
  raw_text: "负责机器学习模型研发，优化训练效果。\n熟悉 Python 与 TensorFlow。",
};

function validDraft(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    chain_nodes: [
      {
        chain_id: "chain-ai",
        node_id: "algorithm",
        confidence: 0.9,
        evidence_quote: "负责机器学习模型研发，优化训练效果。",
      },
    ],
    skills: ["Python", "TensorFlow"],
    overall_confidence: 0.85,
    limitations: ["仅依据岗位正文"],
    ...overrides,
  };
}

function parse(raw: unknown, input = INPUT): ReturnType<typeof parseJobProfile> {
  return parseJobProfile(JSON.stringify(raw), input, {
    model_version: "test-model",
    now: () => new Date("2026-11-29T00:00:00.000Z"),
    chains: CHAINS,
  });
}

test("prompt 列出受控链节点、要求逐字证据且只输出一个 JSON 对象", () => {
  const prompt = buildJobProfilePrompt(INPUT, CHAINS);
  assert.equal(JOB_PROFILE_PROMPT_VERSION, "job-profile/1");
  assert.match(prompt.system, /只输出一个 JSON 对象/);
  assert.match(prompt.system, /chain-ai/);
  assert.match(prompt.system, /algorithm/);
  assert.match(prompt.system, /evidence_quote/);
  assert.match(prompt.system, /逐字使用/);
  assert.match(prompt.user, /负责机器学习模型研发/);

  const longPrompt = buildJobProfilePrompt({ ...INPUT, raw_text: "长".repeat(JOB_PROFILE_MAX_BODY_CHARS + 10) }, CHAINS);
  assert.match(longPrompt.user, /"raw_text_truncated": true/);
});

test("合法结果被接受，写入画像元数据并保留模型节点顺序", () => {
  const profile = parse(validDraft());
  assert.equal(profile.schema_version, JOB_PROFILE_SCHEMA_VERSION);
  assert.equal(profile.job_id, INPUT.job_id);
  assert.equal(profile.job_title, INPUT.title);
  assert.equal(profile.model_version, "test-model");
  assert.equal(profile.prompt_version, JOB_PROFILE_PROMPT_VERSION);
  assert.equal(profile.extracted_at, "2026-11-29T00:00:00.000Z");
  assert.equal(profile.chain_nodes[0]?.node_id, "algorithm");
  assert.equal(profile.overall_confidence, 0.85);
});

test("证据句忽略空白后仍须逐字属于 JD 原文", () => {
  const draft = validDraft();
  const nodes = draft.chain_nodes as Array<Record<string, unknown>>;
  nodes[0]!.evidence_quote = "负责 机器学习\n模型研发，优化训练效果。";
  assert.equal(parse(draft).chain_nodes.length, 1);

  nodes[0]!.evidence_quote = "负责原文没有的职责。";
  assert.throws(() => parse(draft), JobProfileValidationError);
  nodes[0]!.evidence_quote = "   ";
  assert.throws(() => parse(draft), /evidence_quote/);
});

test("非 JSON 对象与 overall_confidence 越界使整条画像失败", () => {
  assert.throws(
    () => parseJobProfile("[]", INPUT, { chains: CHAINS }),
    JobProfileValidationError,
  );
  assert.throws(() => parse(validDraft({ overall_confidence: 1.2 })), /overall_confidence/);
  assert.throws(() => parse(validDraft({ overall_confidence: Number.NaN })), /overall_confidence/);
});

test("词典外和置信度越界节点被丢弃并记录 limitations", () => {
  const profile = parse(validDraft({
    chain_nodes: [
      { chain_id: "unknown", node_id: "algorithm", confidence: 0.9, evidence_quote: "负责机器学习模型研发，优化训练效果。" },
      { chain_id: "chain-ai", node_id: "algorithm", confidence: 1.2, evidence_quote: "负责机器学习模型研发，优化训练效果。" },
    ],
    limitations: [],
  }));
  assert.deepEqual(profile.chain_nodes, []);
  assert.deepEqual(profile.limitations, [
    "已丢弃受控词典外链节点：unknown/algorithm",
    "已丢弃 confidence 越界的链节点：chain-ai/algorithm",
  ]);
});

test("节点按 chain_id/node_id 去重并限制为 6 个，技能限制为 20 个", () => {
  const manyChains: readonly IndustryChainV1[] = [{
    ...CHAINS[0]!,
    nodes: Array.from({ length: 8 }, (_, index) => ({
      ...CHAINS[0]!.nodes[0]!,
      node_id: `node-${index}`,
    })),
  }];
  const draft = validDraft({
    chain_nodes: [
      ...Array.from({ length: 8 }, (_, index) => ({
        chain_id: "chain-ai",
        node_id: `node-${index}`,
        confidence: 0.8,
        evidence_quote: "负责机器学习模型研发，优化训练效果。",
      })),
      {
        chain_id: "chain-ai",
        node_id: "node-0",
        confidence: 0.4,
        evidence_quote: "负责机器学习模型研发，优化训练效果。",
      },
    ],
    skills: Array.from({ length: 25 }, (_, index) => `skill-${index}`),
  });
  const profile = parseJobProfile(JSON.stringify(draft), INPUT, { chains: manyChains });
  assert.equal(profile.chain_nodes.length, 6);
  assert.equal(profile.chain_nodes[0]?.confidence, 0.8);
  assert.equal(profile.skills.length, 20);
  assert.ok(profile.limitations.some((item) => item.includes("截断")));
});

test("selectProfileChainNodes 只按阈值过滤且不改变顺序", () => {
  const profile = parse(validDraft({
    chain_nodes: [
      { chain_id: "chain-ai", node_id: "algorithm", confidence: 0.49, evidence_quote: "负责机器学习模型研发，优化训练效果。" },
      { chain_id: "chain-ai", node_id: "platform", confidence: 0.7, evidence_quote: "熟悉 Python 与 TensorFlow。" },
    ],
  }));
  const selected = selectProfileChainNodes(profile);
  assert.deepEqual(selected.map((node) => node.node_id), ["platform"]);
  assert.deepEqual(selectProfileChainNodes(profile, 0.4).map((node) => node.node_id), ["algorithm", "platform"]);
});