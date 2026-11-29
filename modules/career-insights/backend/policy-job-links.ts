import { sql as postgresSql, type Db } from "@aihot/backend/db";
import type { JSONValue } from "postgres";
import type {
  EmploymentType,
  PolicyExtractionV1,
  RoleFamily,
} from "../contracts/index.ts";
import {
  POLICY_JOB_MATCH_VERSION,
  matchPolicyToJobs,
  type JobMatchInputV1,
  type PolicyJobMatchV1,
  type PolicyMatchInputV1,
} from "../data/policy-job-match.ts";
import type { IndustryChainV1 } from "../data/industry-chains.ts";
import { listJobProfileMap } from "./job-profiles.ts";
import { inTransaction } from "./transaction.ts";

/**
 * 政策—岗位链接落库（0.1）。
 *
 * - 只落可复核链接（confirmed_candidate / review 且有政策原文证据），excluded 不入库。
 * - 每次按政策整体替换：先删该政策的旧链接，再写本次结果，避免阈值调整后残留旧分数。
 * - 打分与证据路径完全来自 `data/policy-job-match.ts`，这里只做序列化与读写。
 */
export const POLICY_JOB_LINK_STORAGE_VERSION = "0.1" as const;

const DEFAULT_POLICY_LIMIT = 50;
const MAX_POLICY_LIMIT = 500;
const DEFAULT_JOB_LIMIT = 2_000;
const MAX_JOB_LIMIT = 5_000;
const EXCERPT_LIMIT = 500;

export type StoredPolicyJobLinkStatusV1 = "confirmed_candidate" | "review";

export interface StoredPolicyJobLinkV1 {
  policy_item_id: string;
  job_id: string;
  score: number;
  status: StoredPolicyJobLinkStatusV1;
  match_version: string;
  reasons: string[];
  evidence: PolicyJobMatchV1["evidence"];
  time_window: PolicyJobMatchV1["time_window"];
  limitations: string[];
  computed_at: string;
}

interface PolicyJobLinkRow {
  policy_item_id: string;
  job_id: string;
  score: string | number;
  status: StoredPolicyJobLinkStatusV1;
  match_version: string;
  reasons: unknown;
  evidence: unknown;
  time_window: unknown;
  limitations: unknown;
  computed_at: Date | string;
}

interface PolicyMatchRow {
  policy_item_id: string;
  title: string;
  published_at: Date | string | null;
  extraction: PolicyExtractionV1 | string;
}

interface JobMatchRow {
  id: string;
  title: string;
  company_name: string;
  role_family: string;
  skills: unknown;
  employment_type: string;
  published_at: string | null;
  official_url: string;
}

/** 只有 confirmed/review 且有政策原文证据的链接才值得进入复核队列。 */
export function selectPersistablePolicyJobMatches(
  matches: readonly PolicyJobMatchV1[],
): PolicyJobMatchV1[] {
  return matches.filter(
    (match) => match.status !== "excluded" && match.evidence.policy_quotes.length > 0,
  );
}

export function toStoredPolicyJobLink(
  match: PolicyJobMatchV1,
  meta: { match_version: string; computed_at: string },
): StoredPolicyJobLinkV1 {
  if (match.status === "excluded") {
    throw new Error("excluded links must not be persisted");
  }
  return {
    policy_item_id: match.policy_item_id,
    job_id: match.job_id,
    score: match.score,
    status: match.status,
    match_version: meta.match_version,
    reasons: [...match.reasons],
    evidence: match.evidence,
    time_window: match.time_window,
    limitations: [...match.limitations],
    computed_at: meta.computed_at,
  };
}

export function fromStoredPolicyJobLink(row: PolicyJobLinkRow): PolicyJobMatchV1 {
  const evidence = row.evidence as PolicyJobMatchV1["evidence"];
  return {
    policy_item_id: row.policy_item_id,
    job_id: row.job_id,
    score: Number(row.score),
    status: row.status,
    reasons: row.reasons as string[],
    evidence: {
      ...evidence,
      job_profile_quotes: evidence.job_profile_quotes ?? [],
    },
    time_window: row.time_window as PolicyJobMatchV1["time_window"],
    limitations: row.limitations as string[],
  };
}

function toDateOnly(value: Date | string | null): string | null {
  if (value === null) return null;
  return typeof value === "string" ? value.slice(0, 10) : new Date(value).toISOString().slice(0, 10);
}

function parseExtraction(value: PolicyExtractionV1 | string): PolicyExtractionV1 {
  return typeof value === "string" ? (JSON.parse(value) as PolicyExtractionV1) : value;
}

function toPolicyMatchInput(row: PolicyMatchRow): PolicyMatchInputV1 {
  const extraction = parseExtraction(row.extraction);
  return {
    policy_item_id: row.policy_item_id,
    title: row.title,
    published_at: toDateOnly(row.published_at),
    industries: extraction.industries ?? [],
    occupations: extraction.occupations ?? [],
    instruments: extraction.instruments ?? [],
  };
}

function toJobMatchInput(row: JobMatchRow): JobMatchInputV1 {
  const skills = Array.isArray(row.skills)
    ? row.skills.filter((skill): skill is string => typeof skill === "string")
    : [];
  return {
    id: row.id,
    title: row.title,
    company_name: row.company_name,
    role_family: row.role_family as RoleFamily,
    skills,
    employment_type: row.employment_type as EmploymentType,
    published_at: row.published_at,
    official_url: row.official_url,
  };
}

/** 读取有抽取结果的政策；没有正文抽取的政策不会出现在链接任务里。 */
export async function listPolicyMatchInputs(
  db: Db,
  options: { limit?: number; policyIds?: readonly string[] } = {},
): Promise<PolicyMatchInputV1[]> {
  if (options.policyIds !== undefined) {
    if (options.policyIds.length === 0) return [];
    const rows = await db<PolicyMatchRow[]>`
      SELECT p.policy_item_id, p.title, p.published_at, e.extraction
      FROM career_policy_extractions e
      JOIN career_policies p ON p.policy_item_id = e.policy_item_id
      WHERE p.policy_item_id IN ${db(options.policyIds)}
      ORDER BY p.published_at DESC NULLS LAST, p.policy_item_id ASC`;
    return rows.map(toPolicyMatchInput);
  }

  const limit = Math.min(Math.max(options.limit ?? DEFAULT_POLICY_LIMIT, 1), MAX_POLICY_LIMIT);
  const rows = await db<PolicyMatchRow[]>`
    SELECT p.policy_item_id, p.title, p.published_at, e.extraction
    FROM career_policy_extractions e
    JOIN career_policies p ON p.policy_item_id = e.policy_item_id
    WHERE p.published_at IS NOT NULL
    ORDER BY p.published_at DESC, p.policy_item_id ASC
    LIMIT ${limit}`;
  return rows.map(toPolicyMatchInput);
}

/** 读取岗位快照并关联已抽取画像；只取有发布日期、可用于时间窗判断的岗位。 */
export async function listJobMatchInputs(
  db: Db,
  options: { limit?: number } = {},
): Promise<JobMatchInputV1[]> {
  const limit = Math.min(Math.max(options.limit ?? DEFAULT_JOB_LIMIT, 1), MAX_JOB_LIMIT);
  const rows = await db<JobMatchRow[]>`
    SELECT id::text AS id, title, company_name, role_family, skills,
           employment_type, published_at, official_url
    FROM career_jobs
    WHERE published_at IS NOT NULL
    ORDER BY published_at DESC, id ASC
    LIMIT ${limit}`;
  const jobs = rows.map(toJobMatchInput);
  const profiles = await listJobProfileMap(db, jobs.map((job) => job.id));
  return jobs.map((job) => ({ ...job, profile: profiles.get(job.id) ?? null }));
}

export interface SavePolicyJobLinksResultV1 {
  saved: number;
  deleted: number;
}

/**
 * 按政策整体替换链接。policyIds 必须包含本次重算的全部政策，即使某政策没有候选链接，
 * 也要清掉旧链接。
 */
export async function replacePolicyJobLinks(
  db: Db,
  policyIds: readonly string[],
  matches: readonly PolicyJobMatchV1[],
  meta: { match_version?: string; computed_at?: string } = {},
): Promise<SavePolicyJobLinksResultV1> {
  const uniquePolicyIds = [...new Set(policyIds)];
  if (uniquePolicyIds.length === 0) return { saved: 0, deleted: 0 };

  const matchVersion = meta.match_version ?? POLICY_JOB_MATCH_VERSION;
  const computedAt = meta.computed_at ?? new Date().toISOString();
  const byPolicyJob = new Map<string, PolicyJobMatchV1>();
  for (const match of matches) {
    if (!uniquePolicyIds.includes(match.policy_item_id)) continue;
    if (match.status === "excluded" || match.evidence.policy_quotes.length === 0) continue;
    byPolicyJob.set(`${match.policy_item_id}\u0000${match.job_id}`, match);
  }

  return inTransaction(db, async (tx) => {
    const deletedRows = await tx<{ policy_item_id: string }[]>`
      DELETE FROM career_policy_job_links
      WHERE policy_item_id IN ${tx(uniquePolicyIds)}
      RETURNING policy_item_id`;
    for (const match of byPolicyJob.values()) {
      const row = toStoredPolicyJobLink(match, { match_version: matchVersion, computed_at: computedAt });
      await tx`
        INSERT INTO career_policy_job_links (
          policy_item_id, job_id, score, status, match_version,
          reasons, evidence, time_window, limitations, computed_at
        ) VALUES (
          ${row.policy_item_id}, ${row.job_id}::uuid, ${row.score}, ${row.status}, ${row.match_version},
          ${postgresSql.json(row.reasons as unknown as JSONValue)}::jsonb,
          ${postgresSql.json(row.evidence as unknown as JSONValue)}::jsonb,
          ${postgresSql.json(row.time_window as unknown as JSONValue)}::jsonb,
          ${postgresSql.json(row.limitations as unknown as JSONValue)}::jsonb,
          ${row.computed_at}::timestamptz
        )
        ON CONFLICT (policy_item_id, job_id) DO UPDATE SET
          score = EXCLUDED.score,
          status = EXCLUDED.status,
          match_version = EXCLUDED.match_version,
          reasons = EXCLUDED.reasons,
          evidence = EXCLUDED.evidence,
          time_window = EXCLUDED.time_window,
          limitations = EXCLUDED.limitations,
          computed_at = EXCLUDED.computed_at,
          updated_at = now()`;
    }
    return { saved: byPolicyJob.size, deleted: deletedRows.length };
  });
}

export interface PolicyJobLinkQueryV1 {
  policyId?: string;
  jobId?: string;
  status?: StoredPolicyJobLinkStatusV1;
  limit?: number;
}

/** 读侧：按政策/岗位/状态筛选，默认取分数最高的前 50 条。 */
export async function listPolicyJobLinks(
  db: Db,
  query: PolicyJobLinkQueryV1 = {},
): Promise<PolicyJobMatchV1[]> {
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 500);
  const rows = await db<PolicyJobLinkRow[]>`
    SELECT policy_item_id, job_id::text AS job_id, score, status, match_version,
           reasons, evidence, time_window, limitations, computed_at
    FROM career_policy_job_links
    WHERE (${query.policyId ?? null}::text IS NULL OR policy_item_id = ${query.policyId ?? null})
      AND (${query.jobId ?? null}::uuid IS NULL OR job_id = ${query.jobId ?? null}::uuid)
      AND (${query.status ?? null}::text IS NULL OR status = ${query.status ?? null})
    ORDER BY score DESC, computed_at DESC, policy_item_id ASC, job_id ASC
    LIMIT ${limit}`;
  return rows.map(fromStoredPolicyJobLink);
}

export interface RebuildPolicyJobLinksOptionsV1 {
  policyLimit?: number;
  jobLimit?: number;
  policyIds?: readonly string[];
  dryRun?: boolean;
  now?: Date;
  chains?: readonly IndustryChainV1[];
}

export interface RebuildPolicyJobLinksResultV1 {
  dry_run: boolean;
  policies: number;
  jobs: number;
  profiled_jobs: number;
  candidates: number;
  persisted: number;
  deleted: number;
  status_counts: {
    confirmed_candidate: number;
    review: number;
    excluded: number;
  };
}

/**
 * 重算链接：读抽取结果与岗位，打分后按政策整体替换。
 * dry_run 只返回候选统计，不写库。
 */
export async function rebuildPolicyJobLinks(
  db: Db,
  options: RebuildPolicyJobLinksOptionsV1 = {},
): Promise<RebuildPolicyJobLinksResultV1> {
  const policies = await listPolicyMatchInputs(db, {
    ...(options.policyLimit === undefined ? {} : { limit: options.policyLimit }),
    ...(options.policyIds === undefined ? {} : { policyIds: options.policyIds }),
  });
  const jobs = await listJobMatchInputs(db, {
    ...(options.jobLimit === undefined ? {} : { limit: options.jobLimit }),
  });
  const candidates = policies.flatMap((policy) => matchPolicyToJobs(policy, jobs, options.chains));
  const persistable = selectPersistablePolicyJobMatches(candidates);
  const statusCounts = { confirmed_candidate: 0, review: 0, excluded: 0 };
  for (const match of candidates) statusCounts[match.status] += 1;

  let saved = 0;
  let deleted = 0;
  if (options.dryRun !== true) {
    const result = await replacePolicyJobLinks(
      db,
      policies.map((policy) => policy.policy_item_id),
      persistable,
      {
        match_version: POLICY_JOB_MATCH_VERSION,
        computed_at: (options.now ?? new Date()).toISOString(),
      },
    );
    saved = result.saved;
    deleted = result.deleted;
  }

  return {
    dry_run: options.dryRun === true,
    policies: policies.length,
    jobs: jobs.length,
    profiled_jobs: jobs.filter((job) => job.profile != null).length,
    candidates: candidates.length,
    persisted: saved,
    deleted,
    status_counts: statusCounts,
  };
}

/** 证据摘录只用于页面提示，不落库。 */
export function policyJobLinkExcerpt(value: string | null): string | null {
  if (value === null) return null;
  const normalized = value.replace(/\s+/g, " ").trim();
  return normalized.length === 0 ? null : normalized.slice(0, EXCERPT_LIMIT);
}
