import { createServer, type ServerResponse } from "node:http";
import type { ApiErrorResponseV1 } from "@aihot/career-insights/contracts";
import {
  FIXTURE_DAILY_V1,
  FIXTURE_HOT_V1,
  FIXTURE_JOB_DETAIL_V1,
  FIXTURE_JOB_LIST_V1,
  FIXTURE_POLICY_EVENT_STUDY_V1,
  FIXTURE_POLICY_INFERRED_LINKS_V1,
  FIXTURE_POLICY_JOB_LINKS_V1,
  FIXTURE_POLICY_LIST_V1,
  FIXTURE_SIGNALS_V1,
  FIXTURE_SUMMARY_V1,
} from "../fixtures/api.ts";
import { POLICY_SOURCE_OPTIONS, THEME_LABELS } from "./labels.ts";

const HOST = "127.0.0.1";

const MAX_PAGE = 10_000;
const MAX_PAGE_SIZE = 100;
const MAX_LIMIT = 50;
const MAX_WINDOW_DAYS = 365;

/** fixture 条目没有 source_key 字段；按位置把 6 条样例分配给启用的政策源，模拟后端按 source_key 过滤。 */
const POLICY_SOURCE_ITEM_INDEXES: Readonly<Record<string, readonly number[]>> = {
  "state-council-policy": [0, 2, 4],
  "ndrc-policy": [1, 3, 5],
};

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
  });
  res.end(JSON.stringify(body));
}

function sendError(res: ServerResponse, status: number, code: ApiErrorResponseV1["error"]["code"], message: string): void {
  send(res, status, { error: { code, message } } satisfies ApiErrorResponseV1);
}

function positiveInteger(raw: string | null, fallback: number, maximum: number): number | null {
  if (raw === null) return fallback;
  if (!/^[1-9]\d*$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value <= maximum ? value : null;
}

function unsupportedQuery(params: URLSearchParams, allowed: readonly string[]): string | undefined {
  return [...params.keys()].find((key) => !allowed.includes(key));
}

/** 测试读取最近一次政策请求的参数，断言 loader 与分页把查询原样传给 API。 */
export const policyRequests: URLSearchParams[] = [];

/** 测试读取最近一次政策—岗位证据链请求的参数（loader 的地址与筛选）。 */
export const policyJobLinkRequests: URLSearchParams[] = [];

/** 测试读取最近一次政策—岗位推断关联请求的参数（basis / policy_id / page / page_size）。 */
export const policyInferredLinkRequests: URLSearchParams[] = [];

/** 测试读取最近一次政策事件研究请求的参数（该端点不接受任何查询参数）。 */
export const policyEventStudyRequests: URLSearchParams[] = [];

/** 测试读取最近一次 hot / daily / signals 请求，断言 loader 的地址与参数。 */
export const feedRequests: Array<{ pathname: string; params: URLSearchParams }> = [];

export const fixtureServer = createServer((req, res) => {
  try {
    if (req.method !== "GET") {
      sendError(res, 405, "invalid_parameter", "method_not_allowed");
      return;
    }

    const url = new URL(req.url ?? "/", "http://fixture.invalid");
    const { pathname, searchParams } = url;
    if (pathname === "/api/site/career-insights/summary") {
      send(res, 200, FIXTURE_SUMMARY_V1);
      return;
    }
    if (pathname === "/api/site/career-insights/jobs") {
      send(res, 200, FIXTURE_JOB_LIST_V1);
      return;
    }
    if (pathname === "/api/site/career-insights/hot" || pathname === "/api/site/career-insights/signals") {
      feedRequests.push({ pathname, params: new URLSearchParams(searchParams) });
      const unsupported = unsupportedQuery(searchParams, ["limit", "window_days"]);
      const limit = positiveInteger(searchParams.get("limit"), 10, MAX_LIMIT);
      const windowDays = positiveInteger(searchParams.get("window_days"), 30, MAX_WINDOW_DAYS);
      if (unsupported !== undefined || limit === null || windowDays === null) {
        sendError(res, 400, "invalid_parameter", "invalid_feed_query");
        return;
      }
      if (pathname.endsWith("/hot")) {
        send(res, 200, { ...FIXTURE_HOT_V1, window_days: windowDays, entries: FIXTURE_HOT_V1.entries.slice(0, limit) });
      } else {
        send(res, 200, {
          ...FIXTURE_SIGNALS_V1,
          window_days: windowDays,
          signals: FIXTURE_SIGNALS_V1.signals.slice(0, limit),
        });
      }
      return;
    }
    if (pathname === "/api/site/career-insights/daily") {
      feedRequests.push({ pathname, params: new URLSearchParams(searchParams) });
      const unsupported = unsupportedQuery(searchParams, []);
      if (unsupported !== undefined) {
        sendError(res, 400, "invalid_parameter", "invalid_feed_query");
        return;
      }
      send(res, 200, FIXTURE_DAILY_V1);
      return;
    }
    if (pathname === "/api/site/career-insights/policies") {
      policyRequests.push(new URLSearchParams(searchParams));
      const page = positiveInteger(searchParams.get("page"), 1, MAX_PAGE);
      const pageSize = positiveInteger(searchParams.get("page_size"), 20, MAX_PAGE_SIZE);
      const sourceKey = searchParams.get("source_key");
      const theme = searchParams.get("theme");
      if (page === null || pageSize === null) {
        sendError(res, 400, "invalid_parameter", "invalid_page");
        return;
      }
      if (sourceKey !== null && !POLICY_SOURCE_OPTIONS.some((option) => option.value === sourceKey)) {
        sendError(res, 400, "invalid_parameter", "unknown_source");
        return;
      }
      if (theme !== null && !Object.hasOwn(THEME_LABELS, theme)) {
        sendError(res, 400, "invalid_parameter", "unknown_theme");
        return;
      }
      const items = sourceKey === null
        ? FIXTURE_POLICY_LIST_V1.items
        : FIXTURE_POLICY_LIST_V1.items.filter((_, index) =>
            (POLICY_SOURCE_ITEM_INDEXES[sourceKey] ?? []).includes(index));
      send(res, 200, {
        ...FIXTURE_POLICY_LIST_V1,
        items,
        total: sourceKey === null ? FIXTURE_POLICY_LIST_V1.total : items.length,
        page,
        page_size: pageSize,
        filters: {
          page,
          page_size: pageSize,
          ...(sourceKey === null ? {} : { source_key: sourceKey }),
          ...(theme === null ? {} : { theme }),
        },
      });
      return;
    }

    if (pathname === "/api/site/career-insights/policy-job-links") {
      policyJobLinkRequests.push(new URLSearchParams(searchParams));
      const unsupported = unsupportedQuery(searchParams, ["policy_id", "status", "page", "page_size"]);
      const page = positiveInteger(searchParams.get("page"), 1, MAX_PAGE);
      const pageSize = positiveInteger(searchParams.get("page_size"), 20, MAX_PAGE_SIZE);
      const policyId = searchParams.get("policy_id")?.trim() || null;
      const status = searchParams.get("status");
      if (
        unsupported !== undefined ||
        page === null ||
        pageSize === null ||
        (policyId !== null && policyId.length > 200) ||
        (status !== null && status !== "confirmed_candidate" && status !== "review")
      ) {
        sendError(res, 400, "invalid_parameter", "invalid_policy_job_link_query");
        return;
      }
      const items = FIXTURE_POLICY_JOB_LINKS_V1.items
        .filter((item) => policyId === null || item.policy_item_id === policyId)
        .filter((item) => status === null || item.status === status);
      send(res, 200, {
        ...FIXTURE_POLICY_JOB_LINKS_V1,
        items,
        total: items.length,
        page,
        page_size: pageSize,
        filters: {
          page,
          page_size: pageSize,
          ...(policyId === null ? {} : { policy_id: policyId }),
          ...(status === null ? {} : { status }),
        },
      });
      return;
    }

    if (pathname === "/api/site/career-insights/policy-inferred-links") {
      policyInferredLinkRequests.push(new URLSearchParams(searchParams));
      const unsupported = unsupportedQuery(searchParams, ["basis", "policy_id", "page", "page_size"]);
      const page = positiveInteger(searchParams.get("page"), 1, MAX_PAGE);
      const pageSize = positiveInteger(searchParams.get("page_size"), 20, MAX_PAGE_SIZE);
      const basis = searchParams.get("basis");
      const rawPolicyId = searchParams.get("policy_id");
      const policyId = rawPolicyId === null ? null : rawPolicyId.trim();
      if (
        unsupported !== undefined ||
        page === null ||
        pageSize === null ||
        (basis !== null && basis !== "company_industry" && basis !== "chain_adjacency") ||
        (policyId !== null && (policyId === "" || policyId.length > 200))
      ) {
        sendError(res, 400, "invalid_parameter", "invalid_policy_inferred_link_query");
        return;
      }
      // facets 来自全量 fixture，不随筛选变化；total 与 items 都按 basis / policy_id 过滤后再分页。
      const items = FIXTURE_POLICY_INFERRED_LINKS_V1.items
        .filter((item) => basis === null || item.basis === basis)
        .filter((item) => policyId === null || item.policy_item_id === policyId);
      send(res, 200, {
        ...FIXTURE_POLICY_INFERRED_LINKS_V1,
        items: items.slice((page - 1) * pageSize, page * pageSize),
        total: items.length,
        page,
        page_size: pageSize,
        filters: {
          ...(policyId === null ? {} : { policy_id: policyId }),
          ...(basis === null ? {} : { basis }),
          page,
          page_size: pageSize,
        },
      });
      return;
    }

    if (pathname === "/api/site/career-insights/policy-event-study") {
      policyEventStudyRequests.push(new URLSearchParams(searchParams));
      const unsupported = unsupportedQuery(searchParams, []);
      if (unsupported !== undefined) {
        sendError(res, 400, "invalid_parameter", "invalid_policy_event_study_query");
        return;
      }
      send(res, 200, FIXTURE_POLICY_EVENT_STUDY_V1);
      return;
    }

    const detailMatch = pathname.match(/^\/api\/site\/career-insights\/jobs\/([^/]+)$/);
    if (detailMatch) {
      const id = decodeURIComponent(detailMatch[1]);
      if (id === FIXTURE_JOB_DETAIL_V1.job.id) {
        send(res, 200, FIXTURE_JOB_DETAIL_V1);
      } else {
        sendError(res, 404, "not_found", "job_not_found");
      }
      return;
    }

    sendError(res, 404, "not_found", "route_not_found");
  } catch {
    sendError(res, 500, "internal_error", "fixture_server_error");
  }
});

fixtureServer.listen(0, HOST, () => {
  const address = fixtureServer.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  console.log(`Career Insights fixture API: http://${HOST}:${port}（联调样例，非真实数据）`);
});

/** 实际监听的地址；动态端口避免并行测试争用同一个固定端口。 */
export function fixtureOrigin(): string {
  const address = fixtureServer.address();
  if (address === null || typeof address === "string") throw new Error("fixture server 尚未监听");
  return `http://${HOST}:${address.port}`;
}