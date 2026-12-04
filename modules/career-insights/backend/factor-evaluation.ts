import type { FactorId, FactorSpecV1, FactorValueV1 } from "../contracts/factors.ts";
import { FACTOR_SPECS_V1 } from "../data/factor-specs.ts";
import { InvalidParameterError } from "./errors.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;
const HORIZON_WEEKS = 4;
const MIN_SAMPLE_PAIRS = 30;
const MIN_PLACEBO_PAIRS = 3;

export interface FactorEvalConfigV1 {
  factor_ids: readonly FactorId[];
  from: string;
  to: string;
  window_days: number;
  baseline_days: number;
  min_history_weeks: number;
  holdout_ratio: number;
  baselines: readonly ("persistence" | "moving_average_4w")[];
  placebo_shifts_weeks: readonly number[];
  data_source: "observation" | "publication_cohort_proxy";
}

export interface FactorEvalResultV1 {
  factor_id: FactorId;
  factor_version: string;
  data_source: "observation" | "publication_cohort_proxy";
  history_weeks: number;
  sample_pairs: number;
  coverage_rate: number;
  direction_accuracy: number;
  baseline_direction_accuracy: number;
  spearman_ic: number | null;
  placebo_p: number | null;
  fdr_adjusted_p: number | null;
  verdict: "pass" | "fail" | "insufficient_history";
  metrics: Record<string, number | null>;
}

interface SnapshotPoint {
  snapshot: FactorValueV1;
  as_of: number;
}

interface EvaluationPair {
  entity_id: string;
  as_of: number;
  value: number;
  direction: FactorValueV1["direction"];
  outcome: number;
}

type DirectionSign = -1 | 0 | 1;

function parseIso(value: string, label: string): number {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) {
    throw new InvalidParameterError(`Invalid ISO date for ${label}: ${value}.`, { field: label });
  }
  return parsed;
}

function signOf(value: number): DirectionSign {
  if (value > 0) return 1;
  if (value < 0) return -1;
  return 0;
}

function factorSign(direction: FactorValueV1["direction"]): DirectionSign {
  if (direction === "up") return 1;
  if (direction === "down") return -1;
  return 0;
}

function pointKey(entityId: string, asOf: number): string {
  return `${entityId}\u0000${asOf}`;
}

/**
 * 结果变量取快照分子/分母还原出的同一实体指标水平；回测只比较相邻窗口的水平变化，
 * 因此岗位数/公司数用 numerator_count，占比类因子用 numerator_count / denominator_count。
 */
function metricLevel(factorId: FactorId, snapshot: FactorValueV1): number | null {
  if (factorId === "job_supply_momentum" || factorId === "company_hiring_breadth") {
    return Number.isFinite(snapshot.numerator_count) ? snapshot.numerator_count : null;
  }
  const denominator = snapshot.denominator_count;
  if (denominator === null || !Number.isFinite(denominator) || denominator <= 0) return null;
  return snapshot.numerator_count / denominator;
}

function averageRanks(values: readonly number[]): number[] {
  const order = values
    .map((value, index) => ({ value, index }))
    .sort((left, right) => left.value - right.value || left.index - right.index);
  const ranks = new Array<number>(values.length).fill(0);
  let cursor = 0;
  while (cursor < order.length) {
    let end = cursor + 1;
    while (end < order.length && order[end].value === order[cursor].value) end += 1;
    const average = (cursor + 1 + end) / 2;
    for (let index = cursor; index < end; index += 1) {
      ranks[order[index].index] = average;
    }
    cursor = end;
  }
  return ranks;
}

function spearman(xs: readonly number[], ys: readonly number[]): number | null {
  if (xs.length !== ys.length || xs.length < MIN_SAMPLE_PAIRS) return null;
  const rankX = averageRanks(xs);
  const rankY = averageRanks(ys);
  const mean = (xs.length + 1) / 2;
  let covariance = 0;
  let varianceX = 0;
  let varianceY = 0;
  for (let index = 0; index < xs.length; index += 1) {
    const dx = rankX[index] - mean;
    const dy = rankY[index] - mean;
    covariance += dx * dy;
    varianceX += dx * dx;
    varianceY += dy * dy;
  }
  if (varianceX === 0 || varianceY === 0) return null;
  return covariance / Math.sqrt(varianceX * varianceY);
}

/** 仅用于安慰剂检验的较小样本秩相关，避免与 observed IC 的 30 对门槛混用。 */
function spearmanForPlacebo(xs: readonly number[], ys: readonly number[]): number | null {
  if (xs.length !== ys.length || xs.length < MIN_PLACEBO_PAIRS) return null;
  const rankX = averageRanks(xs);
  const rankY = averageRanks(ys);
  const mean = (xs.length + 1) / 2;
  let covariance = 0;
  let varianceX = 0;
  let varianceY = 0;
  for (let index = 0; index < xs.length; index += 1) {
    const dx = rankX[index] - mean;
    const dy = rankY[index] - mean;
    covariance += dx * dy;
    varianceX += dx * dx;
    varianceY += dy * dy;
  }
  if (varianceX === 0 || varianceY === 0) return null;
  return covariance / Math.sqrt(varianceX * varianceY);
}

function benjaminiHochberg(pValues: readonly number[]): number[] {
  const order = pValues
    .map((pValue, index) => ({ pValue, index }))
    .sort((left, right) => left.pValue - right.pValue || left.index - right.index);
  const adjusted = new Array<number>(order.length).fill(1);
  let carry = 1;
  for (let position = order.length - 1; position >= 0; position -= 1) {
    const candidate = Math.min(1, (order[position].pValue * order.length) / (position + 1));
    carry = Math.min(carry, candidate);
    adjusted[order[position].index] = carry;
  }
  return adjusted;
}

function specFor(factorId: FactorId): FactorSpecV1 {
  const spec = FACTOR_SPECS_V1.find((item) => item.factor_id === factorId);
  if (spec === undefined) {
    throw new InvalidParameterError(`Unknown factor_id: ${factorId}.`, { field: "factor_ids" });
  }
  return spec;
}

function evaluateOne(
  config: FactorEvalConfigV1,
  factorId: FactorId,
  snapshots: readonly FactorValueV1[],
): FactorEvalResultV1 {
  const spec = specFor(factorId);
  const points: SnapshotPoint[] = [];
  for (const snapshot of snapshots) {
    if (snapshot.factor_id !== factorId || snapshot.factor_version !== spec.version) continue;
    const asOf = Date.parse(snapshot.as_of);
    if (!Number.isFinite(asOf)) continue;
    points.push({ snapshot, as_of: asOf });
  }

  const byKey = new Map<string, SnapshotPoint>();
  for (const point of points) {
    byKey.set(pointKey(point.snapshot.entity_id, point.as_of), point);
  }
  const weekSet = new Set<number>();
  let covered = 0;
  for (const point of byKey.values()) {
    weekSet.add(point.as_of);
    if (point.snapshot.state === "ok" && point.snapshot.value !== null) covered += 1;
  }
  const historyWeeks = weekSet.size;
  const coverageRate = byKey.size === 0 ? 0 : covered / byKey.size;

  const entityPoints = new Map<string, SnapshotPoint[]>();
  for (const point of byKey.values()) {
    const list = entityPoints.get(point.snapshot.entity_id);
    if (list === undefined) {
      entityPoints.set(point.snapshot.entity_id, [point]);
    } else {
      list.push(point);
    }
  }
  for (const list of entityPoints.values()) {
    list.sort((left, right) => left.as_of - right.as_of);
  }

  const pairs: EvaluationPair[] = [];
  for (const point of byKey.values()) {
    const snapshot = point.snapshot;
    if (snapshot.state !== "ok" || snapshot.value === null) continue;
    const currentLevel = metricLevel(factorId, snapshot);
    if (currentLevel === null) continue;
    const future = byKey.get(pointKey(snapshot.entity_id, point.as_of + HORIZON_WEEKS * WEEK_MS));
    if (future === undefined) continue;
    const futureLevel = metricLevel(factorId, future.snapshot);
    if (futureLevel === null) continue;
    pairs.push({
      entity_id: snapshot.entity_id,
      as_of: point.as_of,
      value: snapshot.value,
      direction: snapshot.direction,
      outcome: futureLevel - currentLevel,
    });
  }
  pairs.sort((left, right) => left.entity_id.localeCompare(right.entity_id) || left.as_of - right.as_of);

  const movingAverageSign = (pair: EvaluationPair): DirectionSign => {
    const list = entityPoints.get(pair.entity_id) ?? [];
    const values: number[] = [];
    for (const point of list) {
      if (point.as_of > pair.as_of) break;
      if (point.as_of <= pair.as_of - HORIZON_WEEKS * WEEK_MS) continue;
      const snapshot = point.snapshot;
      if (snapshot.state === "ok" && snapshot.value !== null) values.push(snapshot.value);
    }
    if (values.length === 0) return 0;
    const average = values.reduce((sum, value) => sum + value, 0) / values.length;
    return signOf(average);
  };

  let directionalPairs = 0;
  let factorHits = 0;
  let persistenceHits = 0;
  let movingAverageHits = 0;
  for (const pair of pairs) {
    const outcomeSign = signOf(pair.outcome);
    if (outcomeSign === 0) continue;
    directionalPairs += 1;
    if (factorSign(pair.direction) === outcomeSign) factorHits += 1;
    if (signOf(pair.value) === outcomeSign) persistenceHits += 1;
    if (movingAverageSign(pair) === outcomeSign) movingAverageHits += 1;
  }

  const directionAccuracy = directionalPairs === 0 ? 0 : factorHits / directionalPairs;
  const persistenceAccuracy = directionalPairs === 0 ? 0 : persistenceHits / directionalPairs;
  const movingAverageAccuracy = directionalPairs === 0 ? 0 : movingAverageHits / directionalPairs;
  const baselineAccuracy = Math.max(
    config.baselines.includes("persistence") ? persistenceAccuracy : 0,
    config.baselines.includes("moving_average_4w") ? movingAverageAccuracy : 0,
  );

  const values = pairs.map((pair) => pair.value);
  const outcomes = pairs.map((pair) => pair.outcome);
  const spearmanIc = pairs.length < MIN_SAMPLE_PAIRS ? null : spearman(values, outcomes);

  const placeboIcs: number[] = [];
  for (const shift of config.placebo_shifts_weeks) {
    if (!Number.isInteger(shift)) continue;
    const shiftedValues: number[] = [];
    const shiftedOutcomes: number[] = [];
    for (const pair of pairs) {
      const shifted = byKey.get(pointKey(pair.entity_id, pair.as_of + shift * WEEK_MS));
      if (shifted === undefined) continue;
      if (shifted.snapshot.state !== "ok" || shifted.snapshot.value === null) continue;
      shiftedValues.push(shifted.snapshot.value);
      shiftedOutcomes.push(pair.outcome);
    }
    const ic = spearmanForPlacebo(shiftedValues, shiftedOutcomes);
    if (ic !== null) placeboIcs.push(ic);
  }
  const placeboP =
    spearmanIc === null || placeboIcs.length === 0
      ? null
      : (placeboIcs.filter((ic) => Math.abs(ic) >= Math.abs(spearmanIc)).length + 1) / (placeboIcs.length + 1);

  const insufficient = historyWeeks < config.min_history_weeks || pairs.length < MIN_SAMPLE_PAIRS;
  const metrics: Record<string, number | null> = {
    history_weeks: historyWeeks,
    sample_pairs: pairs.length,
    directional_pairs: directionalPairs,
    coverage_rate: coverageRate,
    direction_accuracy: directionAccuracy,
    baseline_direction_accuracy: baselineAccuracy,
    persistence_direction_accuracy: persistenceAccuracy,
    moving_average_4w_direction_accuracy: movingAverageAccuracy,
    spearman_ic: spearmanIc,
    placebo_p: placeboP,
    placebo_ic_count: placeboIcs.length,
    fdr_adjusted_p: null,
    holdout_ratio: config.holdout_ratio,
  };

  return {
    factor_id: factorId,
    factor_version: spec.version,
    data_source: config.data_source,
    history_weeks: historyWeeks,
    sample_pairs: pairs.length,
    coverage_rate: coverageRate,
    direction_accuracy: directionAccuracy,
    baseline_direction_accuracy: baselineAccuracy,
    spearman_ic: spearmanIc,
    placebo_p: placeboP,
    fdr_adjusted_p: null,
    verdict: insufficient ? "insufficient_history" : "fail",
    metrics,
  };
}

function verdictFor(result: FactorEvalResultV1): "pass" | "fail" {
  const predictive =
    (result.spearman_ic !== null && result.spearman_ic >= 0.2) ||
    result.direction_accuracy >= result.baseline_direction_accuracy + 0.05;
  const significant =
    result.placebo_p !== null &&
    result.placebo_p < 0.1 &&
    result.fdr_adjusted_p !== null &&
    result.fdr_adjusted_p < 0.1;
  return result.coverage_rate >= 0.8 && predictive && significant ? "pass" : "fail";
}

export function evaluateFactors(
  config: FactorEvalConfigV1,
  snapshots: readonly FactorValueV1[],
): FactorEvalResultV1[] {
  const from = parseIso(config.from, "from");
  const to = parseIso(config.to, "to");
  if (from > to) {
    throw new InvalidParameterError("'from' must not be later than 'to'.", { from: config.from, to: config.to });
  }
  if (!Number.isFinite(config.window_days) || config.window_days <= 0) {
    throw new InvalidParameterError("'window_days' must be a positive number.", { field: "window_days" });
  }
  if (!Number.isFinite(config.baseline_days) || config.baseline_days <= 0) {
    throw new InvalidParameterError("'baseline_days' must be a positive number.", { field: "baseline_days" });
  }
  if (!(config.holdout_ratio > 0 && config.holdout_ratio < 1)) {
    throw new InvalidParameterError("'holdout_ratio' must be within (0, 1).", { field: "holdout_ratio" });
  }
  if (!Number.isInteger(config.min_history_weeks) || config.min_history_weeks < 0) {
    throw new InvalidParameterError("'min_history_weeks' must be a non-negative integer.", {
      field: "min_history_weeks",
    });
  }
  for (const shift of config.placebo_shifts_weeks) {
    if (!Number.isInteger(shift)) {
      throw new InvalidParameterError("'placebo_shifts_weeks' must contain integers.", {
        field: "placebo_shifts_weeks",
      });
    }
  }

  const results = config.factor_ids.map((factorId) => evaluateOne(config, factorId, snapshots));

  const pEntries = results
    .map((result) => ({ result, pValue: result.placebo_p }))
    .filter((entry) => entry.pValue !== null)
    .map((entry) => ({ result: entry.result, pValue: entry.pValue as number }));
  if (pEntries.length > 0) {
    const adjusted = benjaminiHochberg(pEntries.map((entry) => entry.pValue));
    pEntries.forEach((entry, position) => {
      entry.result.fdr_adjusted_p = adjusted[position];
      entry.result.metrics.fdr_adjusted_p = adjusted[position];
    });
  }

  for (const result of results) {
    result.verdict = result.verdict === "insufficient_history" ? "insufficient_history" : verdictFor(result);
  }
  return results;
}