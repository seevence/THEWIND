import type { Db } from "@aihot/backend/db";
import type { FactorId, FactorValueV1, FactorsResponseV1 } from "../contracts/factors.ts";
import { FACTOR_SPECS_V1 } from "../data/factor-specs.ts";
import { DataUnavailableError, InvalidParameterError } from "./errors.ts";

export type { FactorsResponseV1 } from "../contracts/factors.ts";

const EPOCH_ISO = "1970-01-01T00:00:00.000Z";
const MIN_WINDOW_DAYS = 1;
const MAX_WINDOW_DAYS = 365;
/** 与 sql-repository.run 的连接错误映射保持一致，保证只读接口也走现有 503 路径。 */
const CONNECTION_ERROR_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "57P03", "53300"]);

interface FactorSnapshotRow {
  factor_id: string;
  factor_version: string;
  entity_type: string;
  entity_id: string;
  as_of: Date | string;
  window_days: number;
  value: number | null;
  numerator_count: number;
  denominator_count: number | null;
  sample_size: number;
  state: string;
  direction: string;
  strength: number | null;
  confidence: string;
  evidence_job_ids: unknown;
  disclaimer: string;
}

function toIso(value: Date | string): string {
  return typeof value === "string" ? value : new Date(value).toISOString();
}

function evidenceIds(value: unknown): string[] {
  const parsed = typeof value === "string" ? (JSON.parse(value) as unknown) : value;
  return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
}

function toFactorValue(row: FactorSnapshotRow): FactorValueV1 {
  return {
    factor_id: row.factor_id as FactorValueV1["factor_id"],
    factor_version: row.factor_version,
    entity_type: row.entity_type as FactorValueV1["entity_type"],
    entity_id: row.entity_id,
    as_of: toIso(row.as_of),
    window_days: row.window_days,
    value: row.value,
    numerator_count: row.numerator_count,
    denominator_count: row.denominator_count,
    sample_size: row.sample_size,
    state: row.state as FactorValueV1["state"],
    direction: row.direction as FactorValueV1["direction"],
    strength: row.strength,
    confidence: row.confidence as FactorValueV1["confidence"],
    evidence_job_ids: evidenceIds(row.evidence_job_ids),
    disclaimer: row.disclaimer,
  };
}

async function withDataUnavailableError<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    const code = error instanceof Error ? (error as Error & { code?: unknown }).code : undefined;
    if (typeof code === "string" && CONNECTION_ERROR_CODES.has(code)) throw new DataUnavailableError();
    throw error;
  }
}

function assertWindowDays(value: number): void {
  if (!Number.isInteger(value) || value < MIN_WINDOW_DAYS || value > MAX_WINDOW_DAYS) {
    throw new InvalidParameterError(`window_days must be an integer between ${MIN_WINDOW_DAYS} and ${MAX_WINDOW_DAYS}.`, {
      parameter: "window_days",
    });
  }
}

/**
 * 只读 active 因子：每个 (factor_id, entity_type, entity_id) 取 as_of <= now() 的最新一条快照。
 * 非 active（candidate/shadow/retired）因子与无快照的因子不进入响应，避免未准入的观察层外泄。
 */
export async function readActiveFactors(
  db: Db,
  options: { window_days: number; factor_ids?: readonly FactorId[] },
): Promise<FactorsResponseV1> {
  assertWindowDays(options.window_days);

  const specs = FACTOR_SPECS_V1;
  const knownIds = new Set(specs.map((spec) => spec.factor_id));
  for (const factorId of options.factor_ids ?? []) {
    if (!knownIds.has(factorId)) {
      throw new InvalidParameterError(`Unknown factor: ${factorId}.`, { parameter: "factor_ids" });
    }
  }

  const activeSpecs = specs.filter(
    (spec) => spec.status === "active"
      && (options.factor_ids === undefined || options.factor_ids.includes(spec.factor_id)),
  );
  if (activeSpecs.length === 0) {
    return { contract_version: "0.1", as_of: EPOCH_ISO, window_days: options.window_days, factors: [] };
  }

  const factorIds = activeSpecs.map((spec) => spec.factor_id);
  const rows = await withDataUnavailableError(() => db<FactorSnapshotRow[]>`
    SELECT DISTINCT ON (factor_id, entity_type, entity_id)
      factor_id, factor_version, entity_type, entity_id, as_of, window_days,
      value, numerator_count, denominator_count, sample_size, state, direction,
      strength, confidence, evidence_job_ids, disclaimer
    FROM career_factor_snapshots
    WHERE factor_id IN ${db(factorIds)} AND window_days = ${options.window_days} AND as_of <= now()
    ORDER BY factor_id, entity_type, entity_id, as_of DESC, factor_version DESC`);

  const specOrder = new Map(activeSpecs.map((spec, index) => [spec.factor_id, index]));
  const factors = rows
    .map(toFactorValue)
    .sort((left, right) => specOrder.get(left.factor_id)! - specOrder.get(right.factor_id)!);
  const latest = factors.reduce<string | null>(
    (max, factor) => (max === null || factor.as_of > max ? factor.as_of : max),
    null,
  );

  return {
    contract_version: "0.1",
    as_of: latest ?? EPOCH_ISO,
    window_days: options.window_days,
    factors,
  };
}
