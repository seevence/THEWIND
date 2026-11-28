import { createHash } from "node:crypto";

/**
 * 政策链路评估（0.1）：行业/职业/工具抽取的 precision/recall、链接 precision@k、证据覆盖率。
 *
 * 口径：
 * - 没有金标（gold 为空）时一律 status=insufficient_data，不返回 0 冒充准确率。
 * - 指标按政策逐条做集合比较，再汇总 TP/FP/FN；同一政策内重复标签只计一次。
 * - 默认归一化只做大小写/空白处理；政策工具额外把中文说法映射到契约枚举。
 * - 链接 precision@k 要求至少有 k 条已标注链接，否则返回 insufficient_data。
 */
export const POLICY_EVAL_VERSION = "0.1" as const;

export type PolicyLabelFieldV1 = "industries" | "occupations" | "instruments";

export const POLICY_LABEL_FIELDS: readonly PolicyLabelFieldV1[] = [
  "industries",
  "occupations",
  "instruments",
];

export interface PolicyLabelSetV1 {
  policy_item_id: string;
  industries: readonly string[];
  occupations: readonly string[];
  instruments: readonly string[];
}

export interface FieldScoreV1 {
  field: PolicyLabelFieldV1;
  status: "ok" | "insufficient_data";
  true_positives: number;
  false_positives: number;
  false_negatives: number;
  precision: number | null;
  recall: number | null;
  f1: number | null;
  gold_count: number;
  predicted_count: number;
}

export interface PolicyExtractionMetricsV1 {
  status: "ok" | "insufficient_data";
  policy_count: number;
  fields: Record<PolicyLabelFieldV1, FieldScoreV1>;
  overall: Omit<FieldScoreV1, "field">;
}

const INSTRUMENT_ALIASES: Readonly<Record<string, string>> = {
  subsidy: "subsidy",
  补贴: "subsidy",
  补助: "subsidy",
  奖励: "subsidy",
  tax: "tax",
  税收: "tax",
  减税: "tax",
  免税: "tax",
  planning: "planning",
  规划: "planning",
  计划: "planning",
  standard: "standard",
  标准: "standard",
  talent: "talent",
  人才: "talent",
  人才引进: "talent",
  procurement: "procurement",
  采购: "procurement",
  finance: "finance",
  金融: "finance",
  信贷: "finance",
  融资: "finance",
  other: "other",
  其他: "other",
};

export type LabelCanonicalizerV1 = (label: string) => string;

export interface PolicyEvalOptionsV1 {
  /** 按字段覆盖默认归一化；返回空串表示该标签无效并丢弃。 */
  canonicalizers?: Partial<Record<PolicyLabelFieldV1, LabelCanonicalizerV1>>;
}

/** 通用标签归一化：去首尾空白、合并内部空白、英文小写。 */
export function normalizeLabel(label: string): string {
  return label.trim().replace(/\s+/g, " ").toLowerCase();
}

function defaultCanonicalizer(field: PolicyLabelFieldV1): LabelCanonicalizerV1 {
  if (field === "instruments") {
    return (label) => {
      const normalized = normalizeLabel(label);
      return INSTRUMENT_ALIASES[normalized] ?? normalized;
    };
  }
  return normalizeLabel;
}

function toSet(labels: readonly string[], canonicalize: LabelCanonicalizerV1): Set<string> {
  const set = new Set<string>();
  for (const label of labels) {
    const canonical = canonicalize(label);
    if (canonical.length > 0) set.add(canonical);
  }
  return set;
}

function scoreOf(
  field: PolicyLabelFieldV1,
  pairs: ReadonlyArray<{
    gold: Set<string>;
    predicted: Set<string>;
  }>,
): FieldScoreV1 {
  let truePositives = 0;
  let falsePositives = 0;
  let falseNegatives = 0;
  let goldCount = 0;
  let predictedCount = 0;

  for (const pair of pairs) {
    for (const label of pair.gold) {
      goldCount += 1;
      if (pair.predicted.has(label)) truePositives += 1;
      else falseNegatives += 1;
    }
    for (const label of pair.predicted) {
      predictedCount += 1;
      if (!pair.gold.has(label)) falsePositives += 1;
    }
  }

  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + falseNegatives;
  // 没有金标时不输出任何准确率数值，避免 0 被当成「准确率为 0」。
  const precision =
    goldCount === 0 || precisionDenominator === 0 ? null : truePositives / precisionDenominator;
  const recall =
    goldCount === 0 || recallDenominator === 0 ? null : truePositives / recallDenominator;
  const f1 =
    precision === null || recall === null || precision + recall === 0
      ? null
      : (2 * precision * recall) / (precision + recall);

  return {
    field,
    status: goldCount === 0 ? "insufficient_data" : "ok",
    true_positives: truePositives,
    false_positives: falsePositives,
    false_negatives: falseNegatives,
    precision: round4(precision),
    recall: round4(recall),
    f1: round4(f1),
    gold_count: goldCount,
    predicted_count: predictedCount,
  };
}

function round4(value: number | null): number | null {
  return value === null ? null : Math.round(value * 10_000) / 10_000;
}

/**
 * 二项比例的 95% Wilson 置信区间（z=1.96）。
 * total<=0、非整数计数、successes 越界等非法输入返回 null；结果截断到 [0,1] 并四舍五入 4 位。
 */
export function wilsonInterval(
  successes: number,
  total: number,
): { low: number; high: number } | null {
  if (
    !Number.isInteger(successes) ||
    !Number.isInteger(total) ||
    total <= 0 ||
    successes < 0 ||
    successes > total
  ) {
    return null;
  }
  const z = 1.96;
  const z2 = z * z;
  const p = successes / total;
  const denominator = 1 + z2 / total;
  const center = (p + z2 / (2 * total)) / denominator;
  const half =
    (z * Math.sqrt((p * (1 - p)) / total + z2 / (4 * total * total))) / denominator;
  const low = Math.max(0, center - half);
  const high = Math.min(1, center + half);
  return { low: round4(low) as number, high: round4(high) as number };
}

/**
 * 抽取指标：按 policy_item_id 对齐 gold 与 predicted；gold 中不存在的政策，
 * 其预测全部计为 FP（说明模型多抽了未标注政策）。
 */
export function computeExtractionMetrics(
  gold: readonly PolicyLabelSetV1[],
  predicted: readonly PolicyLabelSetV1[],
  options: PolicyEvalOptionsV1 = {},
): PolicyExtractionMetricsV1 {
  const goldById = new Map(gold.map((item) => [item.policy_item_id, item]));
  const predictedById = new Map(predicted.map((item) => [item.policy_item_id, item]));
  const policyIds = [...new Set([...goldById.keys(), ...predictedById.keys()])].sort();

  const emptyGold: PolicyLabelSetV1 = {
    policy_item_id: "",
    industries: [],
    occupations: [],
    instruments: [],
  };

  const fields = {} as Record<PolicyLabelFieldV1, FieldScoreV1>;
  const overallPairs: Array<{ gold: Set<string>; predicted: Set<string> }> = [];

  for (const field of POLICY_LABEL_FIELDS) {
    const canonicalize = options.canonicalizers?.[field] ?? defaultCanonicalizer(field);
    const pairs = policyIds.map((policyId) => {
      const goldItem = goldById.get(policyId) ?? emptyGold;
      const predictedItem = predictedById.get(policyId) ?? emptyGold;
      return {
        gold: toSet(goldItem[field], canonicalize),
        predicted: toSet(predictedItem[field], canonicalize),
      };
    });
    // 预测里多出来的政策必须计入 FP：它们没有对应的 gold 行，上面的并集已包含，无需重复处理。
    fields[field] = scoreOf(field, pairs);
    for (const pair of pairs) overallPairs.push(pair);
  }

  const overallScore = scoreOf("industries", overallPairs);
  const overall = {
    status: overallScore.status,
    true_positives: overallScore.true_positives,
    false_positives: overallScore.false_positives,
    false_negatives: overallScore.false_negatives,
    precision: overallScore.precision,
    recall: overallScore.recall,
    f1: overallScore.f1,
    gold_count: overallScore.gold_count,
    predicted_count: overallScore.predicted_count,
  };

  return {
    status: overall.status,
    policy_count: policyIds.length,
    fields,
    overall,
  };
}

export interface LinkLabelV1 {
  link_id: string;
  confirmed: boolean;
}

export interface LinkPrecisionAtKV1 {
  k: number;
  labelled: number;
  confirmed: number;
  precision_at_k: number | null;
  status: "ok" | "insufficient_data";
}

/**
 * 链接 precision@k：输入必须已按展示顺序排序，取前 k 条计算已确认占比。
 * 已标注链接不足 k 条时返回 insufficient_data，不把不足量当分母。
 */
export function computeLinkPrecisionAtK(
  labels: readonly LinkLabelV1[],
  k: number,
): LinkPrecisionAtKV1 {
  if (!Number.isInteger(k) || k <= 0) {
    throw new Error("k 必须是正整数");
  }
  if (labels.length < k) {
    return {
      k,
      labelled: labels.length,
      confirmed: labels.filter((label) => label.confirmed).length,
      precision_at_k: null,
      status: "insufficient_data",
    };
  }
  const top = labels.slice(0, k);
  const confirmed = top.filter((label) => label.confirmed).length;
  return {
    k,
    labelled: labels.length,
    confirmed,
    precision_at_k: round4(confirmed / k),
    status: "ok",
  };
}

function pairDigest(policyItemId: string, jobId: string): string {
  return createHash("sha256").update(`${policyItemId}\u0000${jobId}`).digest("hex");
}

/**
 * 按政策分层确定性抽样：每条政策内按 sha256(policy_item_id + "\u0000" + job_id) 升序取前 perPolicy 条。
 *
 * - 输出先按 policy_item_id 升序分组，再按组内哈希顺序排列；与输入顺序无关，可跨运行复现。
 * - 同组不足 perPolicy 时全取；空输入返回空数组。
 * - perPolicy 必须是正整数，否则抛错，避免静默导出空集或全量。
 */
export function selectDeterministicByPolicy<
  T extends { policy_item_id: string; job_id: string },
>(items: readonly T[], perPolicy: number): T[] {
  if (!Number.isInteger(perPolicy) || perPolicy <= 0) {
    throw new Error("perPolicy 必须是正整数");
  }
  const groups = new Map<string, Array<{ item: T; digest: string; key: string }>>();
  for (const item of items) {
    const key = `${item.policy_item_id}\u0000${item.job_id}`;
    const entry = { item, digest: pairDigest(item.policy_item_id, item.job_id), key };
    const group = groups.get(item.policy_item_id);
    if (group === undefined) groups.set(item.policy_item_id, [entry]);
    else group.push(entry);
  }
  const selected: T[] = [];
  for (const policyItemId of [...groups.keys()].sort()) {
    const group = groups.get(policyItemId) ?? [];
    group.sort((left, right) => left.digest.localeCompare(right.digest) || left.key.localeCompare(right.key));
    for (const entry of group.slice(0, perPolicy)) selected.push(entry.item);
  }
  return selected;
}

export interface EvidenceCoverageV1 {
  total: number;
  with_evidence: number;
  coverage: number | null;
  status: "ok" | "insufficient_data";
}

/** 评估池行的来源：页面已展示的链接，或从真实 excluded 候选里确定性抽出的负样本。 */
export type PolicyLinkEvalOriginV1 = "displayed" | "sampled_negative";

export interface PolicyLinkEvalLabelRowV1 {
  policy_item_id: string;
  job_id: string;
  origin: PolicyLinkEvalOriginV1;
  confirmed: boolean;
}

export interface DisplayedPoolBucketV1 {
  labelled: number;
  confirmed: number;
  rejected: number;
}

export interface SampledNegativePoolBucketV1 extends DisplayedPoolBucketV1 {
  /** 负样本中被判为误报的占比；没有负样本标注时为 null。 */
  rejection_rate: number | null;
}

export interface LabeledPoolSummaryV1 {
  status: "ok" | "insufficient_data";
  displayed: DisplayedPoolBucketV1;
  sampled_negative: SampledNegativePoolBucketV1;
  /** sampled_negative 中 confirmed / labelled：被排除但实际相关的比例；没有足够标注时为 null。 */
  related_rate: number | null;
  /** related_rate 的 95% Wilson 置信区间。 */
  related_rate_ci_low: number | null;
  related_rate_ci_high: number | null;
  recall: null;
  recall_note: string;
}

export const POLICY_LINK_POOL_RECALL_NOTE = "未对全部政策-岗位对穷举标注，无法计算召回";

/**
 * 评估池汇总：同时看已展示链接与从 excluded 候选抽出的负样本。
 *
 * 口径：
 * - 只有展示行和负样本行都至少标注一条时才 status=ok 并给出比例；否则一律 insufficient_data。
 * - 没有负样本就不知道模型漏掉了什么，因此绝不输出召回率，只给固定的 recall_note。
 * - rejected = labelled - confirmed；负样本的 rejection_rate 表示“这些候选确实是误报”的比例。
 * - related_rate 与 rejection_rate 互补：负样本中被人工确认真实相关的占比，附 Wilson 95% CI。
 */
export function summarizeLabeledPool(
  rows: readonly PolicyLinkEvalLabelRowV1[],
): LabeledPoolSummaryV1 {
  const countBucket = (origin: PolicyLinkEvalOriginV1) => {
    const subset = rows.filter((row) => row.origin === origin);
    const confirmed = subset.filter((row) => row.confirmed).length;
    return { labelled: subset.length, confirmed, rejected: subset.length - confirmed };
  };

  const displayed = countBucket("displayed");
  const sampledNegative = countBucket("sampled_negative");
  const status: "ok" | "insufficient_data" =
    displayed.labelled > 0 && sampledNegative.labelled > 0 ? "ok" : "insufficient_data";
  const relatedInterval =
    status === "ok" ? wilsonInterval(sampledNegative.confirmed, sampledNegative.labelled) : null;

  return {
    status,
    displayed,
    sampled_negative: {
      ...sampledNegative,
      rejection_rate:
        status === "ok" ? round4(sampledNegative.rejected / sampledNegative.labelled) : null,
    },
    related_rate:
      status === "ok" ? round4(sampledNegative.confirmed / sampledNegative.labelled) : null,
    related_rate_ci_low: relatedInterval?.low ?? null,
    related_rate_ci_high: relatedInterval?.high ?? null,
    recall: null,
    recall_note: POLICY_LINK_POOL_RECALL_NOTE,
  };
}

/** 证据句覆盖率：链接中至少有一条非空政策原文证据的占比，目标 100%。 */
export function computeEvidenceCoverage(
  links: ReadonlyArray<{ evidence_quotes: readonly string[] }>,
): EvidenceCoverageV1 {
  const total = links.length;
  if (total === 0) {
    return { total: 0, with_evidence: 0, coverage: null, status: "insufficient_data" };
  }
  const withEvidence = links.filter((link) =>
    link.evidence_quotes.some((quote) => quote.trim().length > 0),
  ).length;
  return {
    total,
    with_evidence: withEvidence,
    coverage: round4(withEvidence / total),
    status: "ok",
  };
}
