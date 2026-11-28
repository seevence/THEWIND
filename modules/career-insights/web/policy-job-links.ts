import { data } from "react-router";
import type {
  PolicyJobLinkFiltersV1,
  PolicyJobLinkListResponseV1,
  PolicyJobLinkStatusV1,
} from "@aihot/career-insights/contracts";

/** 政策—岗位证据链页的地址；筛选只改视图，canonical 始终回到这一页。 */
export const POLICY_JOB_LINKS_PATH = "/career-insights/policy-job-links";
/** 与 API 默认页大小一致。 */
export const POLICY_JOB_LINK_PAGE_SIZE = 20;

const MAX_PAGE = 10_000;
const MAX_PAGE_SIZE = 100;
const MAX_POLICY_ID_LENGTH = 200;
const STATUSES: readonly PolicyJobLinkStatusV1[] = ["confirmed_candidate", "review"];

export type PolicyJobLinkFilters = PolicyJobLinkFiltersV1;
export type PolicyJobLinkListResponse = PolicyJobLinkListResponseV1;

export type PolicyJobLinkFilterParameter = "policy_id" | "status" | "page" | "page_size";

export type PolicyJobLinkFiltersResult =
  | { ok: true; filters: PolicyJobLinkFilters }
  | { ok: false; error: { code: "invalid_parameter"; parameter: PolicyJobLinkFilterParameter } };

function invalid(parameter: PolicyJobLinkFilterParameter): PolicyJobLinkFiltersResult {
  return { ok: false, error: { code: "invalid_parameter", parameter } };
}

/** null 表示未提供；提供但不是 API 接受的正整数（含越界）返回 null。 */
function parseBoundedInteger(raw: string | null, fallback: number, maximum: number): number | null {
  if (raw === null) return fallback;
  if (!/^[1-9]\d*$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value <= maximum ? value : null;
}

export function isPolicyJobLinkStatus(value: string): value is PolicyJobLinkStatusV1 {
  return (STATUSES as readonly string[]).includes(value);
}

export function parsePolicyJobLinkFilters(search: URLSearchParams): PolicyJobLinkFiltersResult {
  const page = parseBoundedInteger(search.get("page"), 1, MAX_PAGE);
  if (page === null) return invalid("page");
  const pageSize = parseBoundedInteger(search.get("page_size"), POLICY_JOB_LINK_PAGE_SIZE, MAX_PAGE_SIZE);
  if (pageSize === null) return invalid("page_size");

  const filters: PolicyJobLinkFilters = { page, page_size: pageSize };

  const policyId = search.get("policy_id");
  if (policyId !== null) {
    const trimmed = policyId.trim();
    if (trimmed === "" || trimmed.length > MAX_POLICY_ID_LENGTH) return invalid("policy_id");
    filters.policy_id = trimmed;
  }

  const status = search.get("status");
  if (status !== null) {
    if (!isPolicyJobLinkStatus(status)) return invalid("status");
    filters.status = status;
  }
  return { ok: true, filters };
}

/** loader 用：非法筛选与 API 同语义返回 400，交给 ErrorBoundary 显示错误页。 */
export function parsePolicyJobLinkFiltersOrThrow(search: URLSearchParams): PolicyJobLinkFilters {
  const result = parsePolicyJobLinkFilters(search);
  if (!result.ok) throw data({ error: result.error }, { status: 400 });
  return result.filters;
}

export function serializePolicyJobLinkFilters(filters: Partial<PolicyJobLinkFilters>): string {
  const params = new URLSearchParams();
  const keys = ["policy_id", "status", "page", "page_size"] as const;
  for (const key of keys) {
    const value = filters[key];
    if (value !== undefined) params.set(key, String(value));
  }
  return params.toString();
}

export function buildPolicyJobLinksHref(filters: Partial<PolicyJobLinkFilters>): string {
  return `${POLICY_JOB_LINKS_PATH}?${serializePolicyJobLinkFilters(filters)}`;
}

/** loader 与测试共用的 API 地址（不含 /api/site/career-insights 前缀）。 */
export function policyJobLinkApiPath(filters: PolicyJobLinkFilters): string {
  return `/policy-job-links?${serializePolicyJobLinkFilters(filters)}`;
}
