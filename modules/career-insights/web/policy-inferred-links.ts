import { data } from "react-router";
import type {
  PolicyInferredLinkFiltersV1,
  PolicyInferredLinkListResponseV1,
} from "@aihot/career-insights/contracts";

/** 政策—岗位推断关联页的地址；分页只改视图，canonical 固定回到这一页。 */
export const POLICY_INFERRED_LINKS_PATH = "/career-insights/policy-inferred-links";
/** 与 API 默认页大小一致。 */
export const POLICY_INFERRED_LINK_PAGE_SIZE = 20;

const MAX_PAGE = 10_000;
const MAX_PAGE_SIZE = 100;

export type PolicyInferredLinkFilters = PolicyInferredLinkFiltersV1;
export type PolicyInferredLinkListResponse = PolicyInferredLinkListResponseV1;

export type PolicyInferredLinkFilterParameter = "page" | "page_size";

export type PolicyInferredLinkFiltersResult =
  | { ok: true; filters: PolicyInferredLinkFilters }
  | { ok: false; error: { code: "invalid_parameter"; parameter: PolicyInferredLinkFilterParameter } };

function invalid(parameter: PolicyInferredLinkFilterParameter): PolicyInferredLinkFiltersResult {
  return { ok: false, error: { code: "invalid_parameter", parameter } };
}

/** null 表示未提供；提供但不是 API 接受的正整数（含越界）返回 null。 */
function parseBoundedInteger(raw: string | null, fallback: number, maximum: number): number | null {
  if (raw === null) return fallback;
  if (!/^[1-9]\d*$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value <= maximum ? value : null;
}

export function parsePolicyInferredLinkFilters(search: URLSearchParams): PolicyInferredLinkFiltersResult {
  const page = parseBoundedInteger(search.get("page"), 1, MAX_PAGE);
  if (page === null) return invalid("page");
  const pageSize = parseBoundedInteger(search.get("page_size"), POLICY_INFERRED_LINK_PAGE_SIZE, MAX_PAGE_SIZE);
  if (pageSize === null) return invalid("page_size");
  return { ok: true, filters: { page, page_size: pageSize } };
}

/** loader 用：非法分页与 API 同语义返回 400，交给 ErrorBoundary 显示错误页。 */
export function parsePolicyInferredLinkFiltersOrThrow(search: URLSearchParams): PolicyInferredLinkFilters {
  const result = parsePolicyInferredLinkFilters(search);
  if (!result.ok) throw data({ error: result.error }, { status: 400 });
  return result.filters;
}

export function serializePolicyInferredLinkFilters(filters: Partial<PolicyInferredLinkFilters>): string {
  const params = new URLSearchParams();
  const keys = ["page", "page_size"] as const;
  for (const key of keys) {
    const value = filters[key];
    if (value !== undefined) params.set(key, String(value));
  }
  return params.toString();
}

export function buildPolicyInferredLinksHref(filters: Partial<PolicyInferredLinkFilters>): string {
  return `${POLICY_INFERRED_LINKS_PATH}?${serializePolicyInferredLinkFilters(filters)}`;
}

/** loader 与测试共用的 API 地址（不含 /api/site/career-insights 前缀）。 */
export function policyInferredLinkApiPath(filters: PolicyInferredLinkFilters): string {
  return `/policy-inferred-links?${serializePolicyInferredLinkFilters(filters)}`;
}
