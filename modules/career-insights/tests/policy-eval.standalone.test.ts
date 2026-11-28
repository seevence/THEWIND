import assert from "node:assert/strict";
import { test } from "node:test";
import {
  POLICY_LINK_POOL_RECALL_NOTE,
  computeEvidenceCoverage,
  computeExtractionMetrics,
  computeLinkPrecisionAtK,
  normalizeLabel,
  selectDeterministicByPolicy,
  summarizeLabeledPool,
  wilsonInterval,
  type PolicyLabelSetV1,
  type PolicyLinkEvalLabelRowV1,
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

test("Wilson 95% 区间覆盖 3/100、0/10、1/1 三个边界", () => {
  assert.deepEqual(wilsonInterval(3, 100), { low: 0.0103, high: 0.0845 });
  assert.deepEqual(wilsonInterval(0, 10), { low: 0, high: 0.2775 });
  assert.deepEqual(wilsonInterval(1, 1), { low: 0.2065, high: 1 });
});

test("Wilson 区间总是包含点估计且 low<=high", () => {
  for (const [successes, total] of [
    [0, 1],
    [1, 3],
    [5, 8],
    [9, 10],
    [10, 10],
    [50, 100],
  ] as const) {
    const interval = wilsonInterval(successes, total);
    assert.ok(interval !== null);
    const point = successes / total;
    assert.ok(interval.low <= point && point <= interval.high);
    assert.ok(interval.low <= interval.high);
  }
});

test("Wilson 区间对非法输入返回 null", () => {
  assert.equal(wilsonInterval(0, 0), null);
  assert.equal(wilsonInterval(1, 0), null);
  assert.equal(wilsonInterval(2, 1), null);
  assert.equal(wilsonInterval(-1, 10), null);
  assert.equal(wilsonInterval(1.5, 10), null);
  assert.equal(wilsonInterval(1, 2.5), null);
});

function poolRow(
  origin: "displayed" | "sampled_negative",
  confirmed: boolean,
  index: number,
): PolicyLinkEvalLabelRowV1 {
  return {
    policy_item_id: `policy-${origin}-${index}`,
    job_id: `job-${origin}-${index}`,
    origin,
    confirmed,
  };
}

test("评估池同时有展示行与负样本时给出确认占比与否决率", () => {
  const summary = summarizeLabeledPool([
    poolRow("displayed", true, 1),
    poolRow("displayed", false, 2),
    poolRow("sampled_negative", true, 1),
    poolRow("sampled_negative", false, 2),
    poolRow("sampled_negative", false, 3),
  ]);

  assert.equal(summary.status, "ok");
  assert.deepEqual(summary.displayed, { labelled: 2, confirmed: 1, rejected: 1 });
  assert.deepEqual(summary.sampled_negative, {
    labelled: 3,
    confirmed: 1,
    rejected: 2,
    rejection_rate: 0.6667,
  });
  assert.equal(summary.recall, null);
  assert.equal(summary.recall_note, POLICY_LINK_POOL_RECALL_NOTE);
  // 负样本 1 条被确认真实相关 / 共 3 条，与被否决率互补。
  assert.equal(summary.related_rate, 0.3333);
  const relatedInterval = wilsonInterval(1, 3);
  assert.equal(summary.related_rate_ci_low, relatedInterval?.low);
  assert.equal(summary.related_rate_ci_high, relatedInterval?.high);
});

test("没有负样本时评估池为 insufficient_data，不输出比例", () => {
  const summary = summarizeLabeledPool([
    poolRow("displayed", true, 1),
    poolRow("displayed", false, 2),
  ]);

  assert.equal(summary.status, "insufficient_data");
  assert.deepEqual(summary.displayed, { labelled: 2, confirmed: 1, rejected: 1 });
  assert.deepEqual(summary.sampled_negative, {
    labelled: 0,
    confirmed: 0,
    rejected: 0,
    rejection_rate: null,
  });
  assert.equal(summary.related_rate, null);
  assert.equal(summary.related_rate_ci_low, null);
  assert.equal(summary.related_rate_ci_high, null);
  assert.equal(summary.recall, null);
  assert.equal(summary.recall_note, "未对全部政策-岗位对穷举标注，无法计算召回");
});

test("全确认与全误报分别得到 0 与 1 的负样本否决率", () => {
  const allConfirmed = summarizeLabeledPool([
    poolRow("displayed", true, 1),
    poolRow("sampled_negative", true, 1),
  ]);
  assert.equal(allConfirmed.status, "ok");
  assert.equal(allConfirmed.sampled_negative.rejection_rate, 0);

  const allRejected = summarizeLabeledPool([
    poolRow("displayed", true, 1),
    poolRow("sampled_negative", false, 1),
  ]);
  assert.equal(allRejected.status, "ok");
  assert.equal(allRejected.sampled_negative.rejection_rate, 1);
});

test("空输入时评估池为 insufficient_data，所有计数为 0", () => {
  const summary = summarizeLabeledPool([]);

  assert.equal(summary.status, "insufficient_data");
  assert.deepEqual(summary.displayed, { labelled: 0, confirmed: 0, rejected: 0 });
  assert.deepEqual(summary.sampled_negative, {
    labelled: 0,
    confirmed: 0,
    rejected: 0,
    rejection_rate: null,
  });
  assert.equal(summary.related_rate, null);
  assert.equal(summary.related_rate_ci_low, null);
  assert.equal(summary.related_rate_ci_high, null);
  assert.equal(summary.recall, null);
  assert.equal(summary.recall_note, POLICY_LINK_POOL_RECALL_NOTE);
});

function policyPair(policyItemId: string, jobId: string): { policy_item_id: string; job_id: string } {
  return { policy_item_id: policyItemId, job_id: jobId };
}

test("按政策分层抽样：组间按政策 ID 升序、组内截断到 perPolicy", () => {
  const items = [
    ...["j1", "j2", "j3", "j4"].map((jobId) => policyPair("p2", jobId)),
    ...["j1", "j2", "j3", "j4"].map((jobId) => policyPair("p1", jobId)),
    ...["j1", "j2"].map((jobId) => policyPair("p10", jobId)),
  ];

  const selected = selectDeterministicByPolicy(items, 2);

  assert.equal(selected.length, 6);
  assert.deepEqual(
    selected.map((item) => item.policy_item_id),
    ["p1", "p1", "p10", "p10", "p2", "p2"],
  );
});

test("按政策分层抽样对同一输入与逆序输入结果一致", () => {
  const items = [
    ...["j1", "j2", "j3", "j4", "j5"].map((jobId) => policyPair("p1", jobId)),
    ...["j1", "j2", "j3"].map((jobId) => policyPair("p2", jobId)),
  ];

  const first = selectDeterministicByPolicy(items, 3);
  const second = selectDeterministicByPolicy(items, 3);
  const reversed = selectDeterministicByPolicy([...items].reverse(), 3);

  assert.deepEqual(first, second);
  assert.deepEqual(first, reversed);
});

test("组内不足 perPolicy 时全取", () => {
  const items = [policyPair("p1", "j1"), policyPair("p1", "j2"), policyPair("p2", "j1")];

  const selected = selectDeterministicByPolicy(items, 5);

  assert.equal(selected.length, 3);
  assert.deepEqual(
    selected.map((item) => item.policy_item_id),
    ["p1", "p1", "p2"],
  );
});

test("空输入返回空数组", () => {
  assert.deepEqual(selectDeterministicByPolicy([], 3), []);
});

test("非法 perPolicy 抛错", () => {
  const items = [policyPair("p1", "j1")];
  for (const invalid of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => selectDeterministicByPolicy(items, invalid));
  }
});
