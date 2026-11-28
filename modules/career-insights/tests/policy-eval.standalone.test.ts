import assert from "node:assert/strict";
import { test } from "node:test";
import {
  computeEvidenceCoverage,
  computeExtractionMetrics,
  computeLinkPrecisionAtK,
  normalizeLabel,
  type PolicyLabelSetV1,
} from "../data/policy-eval.ts";

const GOLD: PolicyLabelSetV1[] = [
  {
    policy_item_id: "p1",
    industries: ["新型储能", "半导体"],
    occupations: ["算法工程师"],
    instruments: ["补贴"],
  },
  {
    policy_item_id: "p2",
    industries: ["半导体"],
    occupations: [],
    instruments: ["规划"],
  },
];

const PREDICTED: PolicyLabelSetV1[] = [
  {
    policy_item_id: "p1",
    industries: ["新型储能", "人工智能"],
    occupations: ["算法工程师", "数据工程师"],
    instruments: ["subsidy"],
  },
  {
    policy_item_id: "p2",
    industries: ["半导体", " 半导体 "],
    occupations: [],
    instruments: [],
  },
];

test("标签归一化合并大小写与空白", () => {
  assert.equal(normalizeLabel("  Semiconductor   Equipment "), "semiconductor equipment");
});

test("行业/职业/工具三类字段分别计算 precision/recall/f1", () => {
  const metrics = computeExtractionMetrics(GOLD, PREDICTED);

  assert.equal(metrics.status, "ok");
  assert.equal(metrics.policy_count, 2);

  assert.deepEqual(metrics.fields.industries, {
    field: "industries",
    status: "ok",
    true_positives: 2,
    false_positives: 1,
    false_negatives: 1,
    precision: 0.6667,
    recall: 0.6667,
    f1: 0.6667,
    gold_count: 3,
    predicted_count: 3,
  });
  assert.deepEqual(metrics.fields.occupations, {
    field: "occupations",
    status: "ok",
    true_positives: 1,
    false_positives: 1,
    false_negatives: 0,
    precision: 0.5,
    recall: 1,
    f1: 0.6667,
    gold_count: 1,
    predicted_count: 2,
  });
  // 工具字段的中文说法会映射到契约枚举后再比较。
  assert.deepEqual(metrics.fields.instruments, {
    field: "instruments",
    status: "ok",
    true_positives: 1,
    false_positives: 0,
    false_negatives: 1,
    precision: 1,
    recall: 0.5,
    f1: 0.6667,
    gold_count: 2,
    predicted_count: 1,
  });
});

test("总体指标汇总三类字段的 TP/FP/FN", () => {
  const metrics = computeExtractionMetrics(GOLD, PREDICTED);

  assert.deepEqual(metrics.overall, {
    status: "ok",
    true_positives: 4,
    false_positives: 2,
    false_negatives: 2,
    precision: 0.6667,
    recall: 0.6667,
    f1: 0.6667,
    gold_count: 6,
    predicted_count: 6,
  });
});

test("没有金标时不输出准确率，预测多出的政策计为 FP", () => {
  const metrics = computeExtractionMetrics([], [
    { policy_item_id: "p1", industries: ["人工智能"], occupations: [], instruments: [] },
  ]);

  assert.equal(metrics.status, "insufficient_data");
  assert.equal(metrics.policy_count, 1);
  assert.equal(metrics.fields.industries.false_positives, 1);
  assert.equal(metrics.fields.industries.precision, null);
  assert.equal(metrics.fields.industries.recall, null);
  assert.equal(metrics.overall.precision, null);
});

test("自定义归一化可把同义行业合并", () => {
  const metrics = computeExtractionMetrics(
    [{ policy_item_id: "p1", industries: ["新型储能"], occupations: [], instruments: [] }],
    [{ policy_item_id: "p1", industries: ["储能"], occupations: [], instruments: [] }],
    { canonicalizers: { industries: (label) => (label.includes("储能") ? "storage" : label) } },
  );

  assert.equal(metrics.fields.industries.true_positives, 1);
  assert.equal(metrics.fields.industries.precision, 1);
  assert.equal(metrics.fields.industries.recall, 1);
});

test("链接 precision@k 只在前 k 条已标注时给出数值", () => {
  const labels = [
    { link_id: "a", confirmed: true },
    { link_id: "b", confirmed: false },
    { link_id: "c", confirmed: true },
    { link_id: "d", confirmed: true },
  ];

  assert.deepEqual(computeLinkPrecisionAtK(labels, 3), {
    k: 3,
    labelled: 4,
    confirmed: 2,
    precision_at_k: 0.6667,
    status: "ok",
  });

  const insufficient = computeLinkPrecisionAtK(labels.slice(0, 2), 3);
  assert.equal(insufficient.status, "insufficient_data");
  assert.equal(insufficient.precision_at_k, null);
  assert.throws(() => computeLinkPrecisionAtK(labels, 0));
});

test("证据覆盖率目标 100%，空输入为证据不足", () => {
  const coverage = computeEvidenceCoverage([
    { evidence_quotes: ["支持储能变流器研发。"] },
    { evidence_quotes: ["   "] },
    { evidence_quotes: ["培养算法工程师。"] },
  ]);
  assert.deepEqual(coverage, {
    total: 3,
    with_evidence: 2,
    coverage: 0.6667,
    status: "ok",
  });
  assert.deepEqual(computeEvidenceCoverage([]), {
    total: 0,
    with_evidence: 0,
    coverage: null,
    status: "insufficient_data",
  });
});
