/**
 * 趋势因子纯计算：无 I/O、无副作用，同一输入字节级可复现。
 * 只消费标准化事件，按实体聚合出方向、强度、置信度与证据 id。
 */

import type { FactorSpecV1, FactorValueV1 } from "../contracts/factors.ts";
import type { RoleFamily, StudentFriendly } from "../contracts/job.ts";
import { InvalidParameterError } from "../backend/errors.ts";
import { SKILL_LABELS } from "./dictionaries.ts";

export type { FactorValueV1 } from "../contracts/factors.ts";
export type { FactorSpecV1 } from "../contracts/factors.ts";

export interface FactorJobEventV1 {
  job_id: string;
  source_key: string;
  job_key: string;
  content_hash: string;
  company_name: string;
  role_family: RoleFamily;
  skills: string[];
  student_friendly: StudentFriendly;
  published_at: string | null;
  observed_at: string;
  bucket: "real_new" | "late_discovered" | "backfill" | "unknown_date";
  batch_complete: boolean;
}

export interface FactorComputeOptionsV1 {
  as_of: string;
  window_days: number;
  baseline_days: number;
}

export interface FactorComputeInputV1 {
  events: readonly FactorJobEventV1[];
  options: FactorComputeOptionsV1;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const KNOWN_SKILL_IDS: ReadonlySet<string> = new Set(Object.keys(SKILL_LABELS));

interface Windows {
  current: FactorJobEventV1[];
  baseline: FactorJobEventV1[];
}

interface RawResult {
  value: number | null;
  numerator: number;
  denominator: number | null;
  sampleSize: number;
  /** 当前窗口内构成分子的岗位，用于置信度的公司集中度与证据 id。 */
  currentJobs: readonly FactorJobEventV1[];
  /** 需要各自满足 min_sample 的两侧样本量。 */
  minSideSamples: readonly number[];
  baselineDenominatorZero: boolean;
  extraInsufficient?: boolean;
}

export function computeFactors(
  specs: readonly FactorSpecV1[],
  input: FactorComputeInputV1,
): FactorValueV1[] {
  const { events, options } = input;
  validateOptions(options);

  const asOfMs = Date.parse(options.as_of);
  const currentStartMs = asOfMs - options.window_days * DAY_MS;
  const baselineStartMs = currentStartMs - options.baseline_days * DAY_MS;

  // 只保留完整批次中的 real_new 事件，并丢弃落在窗口之外的行。
  const windows: Windows = { current: [], baseline: [] };
  for (const event of events) {
    if (event.bucket !== "real_new" || event.batch_complete !== true) continue;
    const observedMs = Date.parse(event.observed_at);
    if (!Number.isFinite(observedMs) || observedMs > asOfMs) continue;
    if (observedMs > currentStartMs) {
      windows.current.push(event);
    } else if (observedMs > baselineStartMs) {
      windows.baseline.push(event);
    }
  }

  const values: FactorValueV1[] = [];
  for (const spec of specs) {
    switch (spec.factor_id) {
      case "job_supply_momentum":
        values.push(...computeSupplyMomentum(spec, windows, options));
        break;
      case "skill_penetration_delta":
        values.push(...computeSkillPenetration(spec, windows, options));
        break;
      case "skill_combo_shift":
        values.push(...computeSkillCombo(spec, windows, options));
        break;
      case "company_hiring_breadth":
        values.push(...computeCompanyBreadth(spec, windows, options));
        break;
      case "student_friendly_share_delta":
        values.push(...computeStudentFriendly(spec, windows, options));
        break;
      default:
        throw new InvalidParameterError(`Unknown factor id: ${String((spec as FactorSpecV1).factor_id)}`);
    }
  }
  return values;
}

function computeSupplyMomentum(
  spec: FactorSpecV1,
  windows: Windows,
  options: FactorComputeOptionsV1,
): FactorValueV1[] {
  const currentByFamily = groupByRoleFamily(windows.current);
  const baselineByFamily = groupByRoleFamily(windows.baseline);
  const families = unionSorted(currentByFamily.keys(), baselineByFamily.keys());

  return families.map((family) => {
    const currentJobs = currentByFamily.get(family) ?? [];
    const baselineJobs = baselineByFamily.get(family) ?? [];
    const numerator = currentJobs.length;
    const denominator = baselineJobs.length;
    const value = denominator === 0 ? null : numerator / denominator - 1;
    return finalize(spec, family, {
      value,
      numerator,
      denominator,
      sampleSize: currentJobs.length,
      currentJobs,
      minSideSamples: [currentJobs.length, baselineJobs.length],
      baselineDenominatorZero: denominator === 0,
    }, options);
  });
}

function computeSkillPenetration(
  spec: FactorSpecV1,
  windows: Windows,
  options: FactorComputeOptionsV1,
): FactorValueV1[] {
  const currentScoped = windows.current.filter((event) => event.skills.length > 0);
  const baselineScoped = windows.baseline.filter((event) => event.skills.length > 0);
  const skillIds = unionSorted(
    knownSkillIdsIn(currentScoped),
    knownSkillIdsIn(baselineScoped),
  );

  return skillIds.map((skillId) => {
    const currentJobs = currentScoped.filter((event) => event.skills.includes(skillId));
    const baselineJobs = baselineScoped.filter((event) => event.skills.includes(skillId));
    const currentShare = currentScoped.length === 0 ? null : currentJobs.length / currentScoped.length;
    const baselineShare =
      baselineScoped.length === 0 ? null : baselineJobs.length / baselineScoped.length;
    const value =
      currentShare === null || baselineShare === null ? null : currentShare - baselineShare;
    return finalize(spec, skillId, {
      value,
      numerator: currentJobs.length,
      denominator: currentScoped.length,
      sampleSize: currentScoped.length,
      currentJobs,
      minSideSamples: [currentScoped.length, baselineScoped.length],
      baselineDenominatorZero: baselineScoped.length === 0,
    }, options);
  });
}

function computeSkillCombo(
  spec: FactorSpecV1,
  windows: Windows,
  options: FactorComputeOptionsV1,
): FactorValueV1[] {
  const currentScoped = windows.current.filter((event) => event.skills.length > 0);
  const baselineScoped = windows.baseline.filter((event) => event.skills.length > 0);
  const currentCombos = comboIndex(currentScoped);
  const baselineCombos = comboIndex(baselineScoped);
  const combos = unionSorted(currentCombos.keys(), baselineCombos.keys());

  return combos.map((combo) => {
    const currentJobs = currentCombos.get(combo) ?? [];
    const baselineJobs = baselineCombos.get(combo) ?? [];
    const currentShare = currentScoped.length === 0 ? null : currentJobs.length / currentScoped.length;
    const baselineShare =
      baselineScoped.length === 0 ? null : baselineJobs.length / baselineScoped.length;
    const value =
      currentShare === null || baselineShare === null ? null : currentShare - baselineShare;
    return finalize(spec, combo, {
      value,
      numerator: currentJobs.length,
      denominator: currentScoped.length,
      sampleSize: currentScoped.length,
      currentJobs,
      minSideSamples: [currentScoped.length, baselineScoped.length],
      baselineDenominatorZero: baselineScoped.length === 0,
    }, options);
  });
}

function computeCompanyBreadth(
  spec: FactorSpecV1,
  windows: Windows,
  options: FactorComputeOptionsV1,
): FactorValueV1[] {
  const currentByFamily = groupByRoleFamily(windows.current);
  const baselineByFamily = groupByRoleFamily(windows.baseline);
  const families = unionSorted(currentByFamily.keys(), baselineByFamily.keys());
  const minCompanies = spec.min_companies ?? 0;

  return families.map((family) => {
    const currentJobs = currentByFamily.get(family) ?? [];
    const baselineJobs = baselineByFamily.get(family) ?? [];
    const currentCompanies = distinctCompanies(currentJobs);
    const baselineCompanies = distinctCompanies(baselineJobs);
    const numerator = currentCompanies.size;
    const denominator = baselineCompanies.size;
    const value = denominator === 0 ? null : numerator / denominator - 1;
    return finalize(spec, family, {
      value,
      numerator,
      denominator,
      sampleSize: numerator,
      currentJobs,
      minSideSamples: [numerator, denominator],
      baselineDenominatorZero: denominator === 0,
      extraInsufficient: numerator < minCompanies,
    }, options);
  });
}

function computeStudentFriendly(
  spec: FactorSpecV1,
  windows: Windows,
  options: FactorComputeOptionsV1,
): FactorValueV1[] {
  const currentByFamily = groupByRoleFamily(windows.current);
  const baselineByFamily = groupByRoleFamily(windows.baseline);
  const families = unionSorted(currentByFamily.keys(), baselineByFamily.keys());

  return families.map((family) => {
    const currentJobs = currentByFamily.get(family) ?? [];
    const baselineJobs = baselineByFamily.get(family) ?? [];
    const currentFriendly = currentJobs.filter((event) => event.student_friendly === "yes");
    const baselineFriendly = baselineJobs.filter((event) => event.student_friendly === "yes");
    const currentShare = currentJobs.length === 0 ? null : currentFriendly.length / currentJobs.length;
    const baselineShare =
      baselineJobs.length === 0 ? null : baselineFriendly.length / baselineJobs.length;
    const value =
      currentShare === null || baselineShare === null ? null : currentShare - baselineShare;
    return finalize(spec, family, {
      value,
      numerator: currentFriendly.length,
      denominator: currentJobs.length,
      sampleSize: currentJobs.length,
      currentJobs: currentFriendly,
      minSideSamples: [currentJobs.length, baselineJobs.length],
      baselineDenominatorZero: baselineJobs.length === 0,
    }, options);
  });
}

function finalize(
  spec: FactorSpecV1,
  entityId: string,
  raw: RawResult,
  options: FactorComputeOptionsV1,
): FactorValueV1 {
  const evidenceJobIds = topEvidenceJobIds(raw.currentJobs);
  const insufficient =
    raw.baselineDenominatorZero
    || raw.value === null
    || raw.extraInsufficient === true
    || raw.minSideSamples.some((sample) => sample < spec.min_sample);

  if (insufficient) {
    return {
      factor_id: spec.factor_id,
      factor_version: spec.version,
      entity_type: spec.entity_type,
      entity_id: entityId,
      as_of: options.as_of,
      window_days: options.window_days,
      value: null,
      numerator_count: raw.numerator,
      denominator_count: raw.denominator,
      sample_size: raw.sampleSize,
      state: "insufficient_data",
      direction: "insufficient",
      strength: null,
      confidence: "insufficient",
      evidence_job_ids: evidenceJobIds,
      disclaimer: spec.disclaimer,
    };
  }

  if (raw.value === null) {
    throw new Error("factor value must not be null after insufficient check");
  }
  const value = raw.value;
  const direction = value > spec.flat_threshold ? "up" : value < -spec.flat_threshold ? "down" : "flat";
  const strength = Math.min(1, Math.abs(value) / spec.strength_full_scale);
  const confidence =
    raw.sampleSize >= 2 * spec.min_sample && maxCompanyShare(raw.currentJobs) <= 0.5
      ? "strong"
      : "watch";

  return {
    factor_id: spec.factor_id,
    factor_version: spec.version,
    entity_type: spec.entity_type,
    entity_id: entityId,
    as_of: options.as_of,
    window_days: options.window_days,
    value,
    numerator_count: raw.numerator,
    denominator_count: raw.denominator,
    sample_size: raw.sampleSize,
    state: "ok",
    direction,
    strength,
    confidence,
    evidence_job_ids: evidenceJobIds,
    disclaimer: spec.disclaimer,
  };
}

function validateOptions(options: FactorComputeOptionsV1): void {
  if (!Number.isFinite(Date.parse(options.as_of))) {
    throw new InvalidParameterError("as_of must be a valid ISO timestamp.");
  }
  if (!Number.isFinite(options.window_days) || options.window_days <= 0) {
    throw new InvalidParameterError("window_days must be a positive number.");
  }
  if (!Number.isFinite(options.baseline_days) || options.baseline_days <= 0) {
    throw new InvalidParameterError("baseline_days must be a positive number.");
  }
}

function groupByRoleFamily(events: readonly FactorJobEventV1[]): Map<string, FactorJobEventV1[]> {
  const groups = new Map<string, FactorJobEventV1[]>();
  for (const event of events) {
    if (event.role_family === "unknown") continue;
    const list = groups.get(event.role_family);
    if (list === undefined) groups.set(event.role_family, [event]);
    else list.push(event);
  }
  return groups;
}

function distinctCompanies(events: readonly FactorJobEventV1[]): Set<string> {
  return new Set(events.map((event) => event.company_name));
}

function knownSkillIdsIn(events: readonly FactorJobEventV1[]): string[] {
  const ids = new Set<string>();
  for (const event of events) {
    for (const skill of event.skills) {
      if (KNOWN_SKILL_IDS.has(skill)) ids.add(skill);
    }
  }
  return [...ids];
}

function comboIndex(events: readonly FactorJobEventV1[]): Map<string, FactorJobEventV1[]> {
  const index = new Map<string, FactorJobEventV1[]>();
  for (const event of events) {
    const ids = [...new Set(event.skills.filter((skill) => KNOWN_SKILL_IDS.has(skill)))].sort();
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) {
        const combo = `${ids[i]}+${ids[j]}`;
        const list = index.get(combo);
        if (list === undefined) index.set(combo, [event]);
        else list.push(event);
      }
    }
  }
  return index;
}

function unionSorted(left: Iterable<string>, right: Iterable<string>): string[] {
  const union = new Set<string>(left);
  for (const item of right) union.add(item);
  return [...union].sort(compareStrings);
}

function compareStrings(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function topEvidenceJobIds(events: readonly FactorJobEventV1[]): string[] {
  const sorted = [...events].sort((left, right) => {
    const leftMs = Date.parse(left.observed_at);
    const rightMs = Date.parse(right.observed_at);
    if (leftMs !== rightMs) return rightMs - leftMs;
    return compareStrings(left.job_id, right.job_id);
  });
  const seen = new Set<string>();
  const result: string[] = [];
  for (const event of sorted) {
    if (seen.has(event.job_id)) continue;
    seen.add(event.job_id);
    result.push(event.job_id);
    if (result.length >= 10) break;
  }
  return result;
}

function maxCompanyShare(events: readonly FactorJobEventV1[]): number {
  if (events.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const event of events) {
    counts.set(event.company_name, (counts.get(event.company_name) ?? 0) + 1);
  }
  let max = 0;
  for (const count of counts.values()) {
    if (count > max) max = count;
  }
  return max / events.length;
}