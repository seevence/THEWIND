import { sql, type Db } from "@aihot/backend/db";
import type {
  PolicyJobLinkChainNodeV1,
  PolicyJobLinkFiltersV1,
  PolicyJobLinkItemV1,
  PolicyJobLinkJobNodeV1,
  PolicyJobLinkListResponseV1,
  PolicyJobLinkStatusV1,
  PolicyJobLinkTimeWindowV1,
} from "../contracts/index.ts";
import type { RoleFamily } from "../contracts/job.ts";
import { InvalidParameterError } from "./errors.ts";
import { MAX_PAGE, MAX_PAGE_SIZE } from "./limits.ts";
import { resolveDataOrigin, type OriginCounts } from "./provenance.ts";

const EPOCH_ISO = "1970-01-01T00:00:00.000Z";

interface PolicyJobLinkReadRow {
  policy_item_id: string;
  job_id: string;
  score: string | number;
  status: PolicyJobLinkStatusV1;
  reasons: unknown;
  evidence: unknown;
  time_window: unknown;
  limitations: unknown;
  computed_at: Date | string;
  policy_title: string;
  policy_issuer: string;
  policy_published_at: Date | string | null;
  policy_official_url: string;
  job_title: string;
  job_company_name: string;
  job_published_at: string | null;
  job_official_url: string;
}

interface StoredEvidence {
  policy_quotes: string[];
  industry_chain: PolicyJobLinkChainNodeV1[];
  job_chain_nodes: PolicyJobLinkJobNodeV1[];
  occupation_role_families: RoleFamily[];
  shared_skills: string[];
}

function toDateOnly(value: Date | string | null): string | null {
  if (value === null) return null;
  return typeof value === "string" ? value.slice(0, 10) : new Date(value).toISOString().slice(0, 10);
}

function toIso(value: Date | string): string {
  return typeof value === "string" ? value : new Date(value).toISOString();
}

/** 行 → 页面条目；JSONB 由写入方（policy-job-links.ts）保证形状，这里只做字段搬运。 */
export function fromPolicyJobLinkRow(row: PolicyJobLinkReadRow): PolicyJobLinkItemV1 {
  const evidence = row.evidence as StoredEvidence;
  return {
    policy_item_id: row.policy_item_id,
    policy: {
      title: row.policy_title,
      issuer: row.policy_issuer,
      published_at: toDateOnly(row.policy_published_at),
      official_url: row.policy_official_url,
    },
    job: {
      id: row.job_id,
      title: row.job_title,
      company_name: row.job_company_name,
      published_at: row.job_published_at,
      official_url: row.job_official_url,
    },
    score: Number(row.score),
    status: row.status,
    reasons: row.reasons as string[],
    policy_quotes: evidence.policy_quotes,
    industry_chain: evidence.industry_chain,
    job_chain_nodes: evidence.job_chain_nodes,
    occupation_role_families: evidence.occupation_role_families,
    shared_skills: evidence.shared_skills,
    time_window: row.time_window as PolicyJobLinkTimeWindowV1,
    limitations: row.limitations as string[],
    computed_at: toIso(row.computed_at),
  };
}

function assertPaging(filters: PolicyJobLinkFiltersV1): void {
  if (!Number.isSafeInteger(filters.page) || filters.page < 1 || filters.page > MAX_PAGE) {
    throw new InvalidParameterError(`Query parameter must be between 1 and ${MAX_PAGE}: page.`, { parameter: "page" });
  }
  if (!Number.isSafeInteger(filters.page_size) || filters.page_size < 1 || filters.page_size > MAX_PAGE_SIZE) {
    throw new InvalidParameterError(`Query parameter must be between 1 and ${MAX_PAGE_SIZE}: page_size.`, {
      parameter: "page_size",
    });
  }
}

/** 列表与导出共用的字段/连接：政策与岗位都必须存在，链接才有可展示的证据路径。 */
const LINK_SELECT = sql`
  SELECT l.policy_item_id, l.job_id::text AS job_id, l.score, l.status,
         l.reasons, l.evidence, l.time_window, l.limitations, l.computed_at,
         p.title AS policy_title, p.issuer AS policy_issuer,
         p.published_at AS policy_published_at, p.official_url AS policy_official_url,
         j.title AS job_title, j.company_name AS job_company_name,
         j.published_at AS job_published_at, j.official_url AS job_official_url
  FROM career_policy_job_links l
  JOIN career_policies p ON p.policy_item_id = l.policy_item_id
  JOIN career_jobs j ON j.id = l.job_id`;

const LINK_ORDER = sql`ORDER BY l.score DESC, l.computed_at DESC, l.policy_item_id ASC, l.job_id ASC`;

/**
 * 政策—岗位证据链列表：按分数倒序，带上政策原文证据句、产业链节点与岗位信息。
 * 只读 career_policy_job_links 中已落库的 confirmed_candidate / review，excluded 从不出现。
 */
export async function listPolicyJobLinks(
  db: Db,
  filters: PolicyJobLinkFiltersV1,
): Promise<PolicyJobLinkListResponseV1> {
  assertPaging(filters);
  const { page, page_size: pageSize } = filters;
  const condition = sql`
    ${filters.policy_id === undefined ? sql`` : sql`AND l.policy_item_id = ${filters.policy_id}`}
    ${filters.status === undefined ? sql`` : sql`AND l.status = ${filters.status}`}
  `;

  const [rows, totals, latest, origins] = await Promise.all([
    db<PolicyJobLinkReadRow[]>`
      ${LINK_SELECT}
      WHERE TRUE ${condition}
      ${LINK_ORDER}
      LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
    db<{ total: number }[]>`
      SELECT COUNT(*)::int AS total
      FROM career_policy_job_links l
      JOIN career_policies p ON p.policy_item_id = l.policy_item_id
      JOIN career_jobs j ON j.id = l.job_id
      WHERE TRUE ${condition}`,
    db<{ as_of: Date | null }[]>`
      SELECT MAX(l.computed_at) AS as_of
      FROM career_policy_job_links l`,
    db<{ data_origin: string; n: number }[]>`
      SELECT p.data_origin, COUNT(*)::int AS n
      FROM career_policy_job_links l
      JOIN career_policies p ON p.policy_item_id = l.policy_item_id
      GROUP BY p.data_origin`,
  ]);

  const counts: OriginCounts = { live: 0, verified_import: 0, synthetic_fixture: 0 };
  for (const row of origins) {
    if (row.data_origin === "live" || row.data_origin === "verified_import" || row.data_origin === "synthetic_fixture") {
      counts[row.data_origin] = row.n;
    }
  }

  return {
    contract_version: "0.1",
    data_origin: resolveDataOrigin(counts),
    as_of: latest[0]?.as_of == null ? EPOCH_ISO : new Date(latest[0].as_of).toISOString(),
    items: rows.map(fromPolicyJobLinkRow),
    page,
    page_size: pageSize,
    total: totals[0]?.total ?? 0,
    filters: { ...filters, page, page_size: pageSize },
  };
}

const DEFAULT_EXPORT_LIMIT = 2_000;
const MAX_EXPORT_LIMIT = 5_000;

/**
 * 评估/复核导出专用：按与页面相同的展示顺序读取全部链接（不分页）。
 * 上限防止误拉整库；需要更多时显式传 limit。
 */
export async function listAllPolicyJobLinks(
  db: Db,
  options: { limit?: number } = {},
): Promise<PolicyJobLinkItemV1[]> {
  const limit = Math.min(Math.max(options.limit ?? DEFAULT_EXPORT_LIMIT, 1), MAX_EXPORT_LIMIT);
  const rows = await db<PolicyJobLinkReadRow[]>`
    ${LINK_SELECT}
    ${LINK_ORDER}
    LIMIT ${limit}`;
  return rows.map(fromPolicyJobLinkRow);
}
