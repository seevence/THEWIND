import type { EmploymentType, RawCollectedJobV1 } from "../../contracts/index.ts";
import type {
  CareerCollectOptions,
  CareerCollectResult,
  CareerSourceAdapter,
  CareerSourceDefinition,
} from "../index.ts";
import {
  AccessBlockedError,
  ConfigError,
  EmptyResultError,
  ParseFailedError,
  RequestTimeoutError,
  SchemaChangedError,
} from "../fetch/errors.ts";
import { createPageRequest } from "../fetch/transport.ts";
import type { FetchTransport, PageRequest } from "../fetch/transport.ts";
import { FEISHU_SPEC_ROWS, FEISHU_SPEC_EXTRAS } from "../../data/source-specs.ts";

/**
 * 飞书招聘（Feishu Hire / ATS-X）公开门户适配器。
 *
 * 站点为 SPA，职位列表走公开 JSON：
 * `POST https://<tenant>.jobs.feishu.cn/api/v1/search/job/posts`
 * 需要使用匿名 CSRF 令牌：先 `POST /api/v1/csrf/token` 取得 `data.token` 与
 * `Set-Cookie: atsx-csrf-token=<encoded>`，后续请求同时带 Cookie 与 `x-csrf-token` 头。
 * 无需登录、无验证码、无签名逆向。
 *
 * 列表分页参数在请求体（`{ limit, offset }`），查询串中的 `offset` 会被忽略；
 * `data.count` 是当前门户在招总数，`data.job_post_list` 当页条目已含职责与要求。
 * 门户未提供稳定的单条职位 URL，`official_url` 统一使用门户入口。
 */
export const FEISHU_COLLECTOR_VERSION = "collector/0.1.0";

export const FEISHU_CSRF_PATH = "/api/v1/csrf/token";
export const FEISHU_LIST_PATH = "/api/v1/search/job/posts";

const PAGE_SIZE = 20;
const MAX_PAGE_LIMIT = 20;
const PAGE_TIMEOUT_MS = 20_000;
const MIN_INTERVAL_MS = 1_000;
const CSRF_COOKIE_NAME = "atsx-csrf-token";

function sparseNote(spec: FeishuSourceSpec): string {
  return `在招岗位极少（${spec.sparseJobCount} 条）。`;
}

function feishuSourceNotes(spec: FeishuSourceSpec): string {
  const base = `飞书招聘公开门户 JSON（POST ${FEISHU_LIST_PATH}，匿名 CSRF：先 POST ${FEISHU_CSRF_PATH} 取 data.token 与 atsx-csrf-token Cookie，再同时带 Cookie 与 x-csrf-token 头；分页参数在请求体 {limit, offset}，查询串 offset 会被忽略；data.count 为在招总数），列表条目已含职责与要求；门户未提供稳定单条职位 URL，official_url 统一为门户入口 ${feishuPortalUrl(spec.tenant)}，岗位级唯一性由 source_job_id 保证。`;
  const withSparse =
    spec.sparseJobCount === undefined ? base : `${base}${sparseNote(spec)}`;
  return spec.extra_notes === undefined ? withSparse : `${withSparse}${spec.extra_notes}`;
}

export interface FeishuSourceSpec {
  readonly sourceKey: string;
  readonly tenant: string;
  readonly companyName: string;
  readonly label: string;
  /** 在招岗位条数（实测 data.count）；仅 sparseJobCount < 5 的源声明，notes 据此标注。 */
  readonly sparseJobCount?: number;
  /** 站点主体证据等补充说明，追加在 notes 末尾；无则省略。 */
  readonly extra_notes?: string;
}

/**
 * 飞书招聘源的 `(sourceKey, tenant, companyName)` 唯一事实来源：
 * `registry.ts` 与 `FEISHU_SOURCES` 均从此取值，不得各自硬编码。
 * 企业名一律取自各自招聘门户标题。
 */
/** [tenant, 公司全称, 展示名]；sourceKey 一律是 `${tenant}-feishu-careers`，企业名取自各自招聘门户标题。 */


/** 只有少数条目需要额外声明：稀疏源的实测条数与站点主体说明。 */


export const FEISHU_SOURCE_SPECS: readonly FeishuSourceSpec[] = FEISHU_SPEC_ROWS.map(([tenant, companyName, label]) => ({
  tenant,
  sourceKey: `${tenant}-feishu-careers`,
  label,
  companyName,
  ...FEISHU_SPEC_EXTRAS[tenant],
}));

export const FEISHU_SOURCES: readonly CareerSourceDefinition[] = FEISHU_SOURCE_SPECS.map(
  (spec) => ({
    source_key: spec.sourceKey,
    label: spec.label,
    kind: "company_careers",
    entry_url: feishuPortalUrl(spec.tenant),
    access: "http",
    enabled: true,
    notes: feishuSourceNotes(spec),
  }),
);

export function feishuSiteUrl(tenant: string): string {
  return `https://${tenant}.jobs.feishu.cn`;
}

export function feishuPortalUrl(tenant: string): string {
  return `${feishuSiteUrl(tenant)}/`;
}

export function buildFeishuListQuery(limit = PAGE_SIZE): string {
  return [
    "keyword=",
    `limit=${limit}`,
    "offset=0",
    "job_category_id_list=",
    "tag_id_list=",
    "location_code_list=",
    "subject_id_list=",
    "recruitment_id_list=",
    "portal_type=6",
    "job_function_id_list=",
    "storefront_id_list=",
    "portal_entrance=1",
  ].join("&");
}

export function buildFeishuListBody(offset: number, limit = PAGE_SIZE): Record<string, unknown> {
  return { limit, offset };
}

export interface FeishuJobSummary {
  readonly id: string;
  readonly title: string;
  readonly locations: readonly string[];
  readonly description: string | null;
  readonly requirement: string | null;
  readonly employmentType: EmploymentType;
  readonly publishedAt: string | null;
  readonly raw: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function normalizeId(value: unknown): string | null {
  if (typeof value === "string" && value.trim().length > 0) {
    return value.trim();
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return null;
}

function normalizeLocations(value: unknown, fallback: unknown): string[] {
  const seen = new Set<string>();
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (isRecord(entry)) {
        const name = text(entry["name"]);
        if (name !== null) {
          seen.add(name);
        }
      } else {
        const name = text(entry);
        if (name !== null) {
          seen.add(name);
        }
      }
    }
  }
  if (isRecord(fallback)) {
    const name = text(fallback["name"]);
    if (name !== null) {
      seen.add(name);
    }
  }
  return [...seen];
}

/** 毫秒时间戳；零值、负数或明显未来时间都视为未设置。 */
export function parseFeishuPublishTime(value: unknown, nowMs = Date.now()): string | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  if (value > nowMs + 24 * 60 * 60 * 1000) {
    return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function recruitmentName(item: Record<string, unknown>): string | null {
  const recruitType = item["recruit_type"];
  if (!isRecord(recruitType)) {
    return text(recruitType);
  }
  const parent = recruitType["parent"];
  if (isRecord(parent)) {
    const parentName = text(parent["name"]);
    if (parentName !== null) {
      return parentName;
    }
  }
  return text(recruitType["name"]);
}

function mapEmploymentType(name: string | null): EmploymentType {
  if (name === null) {
    return "experienced";
  }
  if (name.includes("实习")) {
    return "internship";
  }
  if (name.includes("校招") || name.includes("校园")) {
    return "campus";
  }
  if (name.includes("社招") || name.includes("全职")) {
    return "experienced";
  }
  return "unknown";
}

function toSummary(item: Record<string, unknown>): FeishuJobSummary {
  const id = normalizeId(item["id"]);
  const title = text(item["title"]);
  if (id === null || title === null) {
    throw new ParseFailedError("飞书职位条目缺少 id / title");
  }
  return {
    id,
    title,
    locations: normalizeLocations(item["city_list"], item["city_info"]),
    description: text(item["description"]),
    requirement: text(item["requirement"]),
    employmentType: mapEmploymentType(recruitmentName(item)),
    publishedAt: parseFeishuPublishTime(item["publish_time"]),
    raw: item,
  };
}

export interface FeishuListPage {
  readonly summaries: readonly FeishuJobSummary[];
  readonly skipped: readonly string[];
  readonly total: number | null;
}

/** 信封层结构问题整页抛出；单条脏数据只跳过并记录原因。 */
export function parseFeishuListLenient(body: Buffer | string): FeishuListPage {
  let parsed: unknown;
  try {
    parsed = typeof body === "string" ? JSON.parse(body) : JSON.parse(body.toString("utf8"));
  } catch {
    throw new SchemaChangedError("飞书列表响应不是合法 JSON");
  }
  if (!isRecord(parsed)) {
    throw new SchemaChangedError("飞书列表响应不是对象");
  }
  const code = parsed["code"];
  if (Number(code) !== 0) {
    throw new SchemaChangedError(
      `飞书列表响应状态异常：code=${code === undefined ? "null" : String(code)}`,
    );
  }
  const data = parsed["data"];
  if (!isRecord(data)) {
    throw new SchemaChangedError("飞书列表响应缺少 data 对象");
  }
  const list = data["job_post_list"] ?? data["job_list"];
  if (!Array.isArray(list)) {
    throw new SchemaChangedError("飞书列表响应缺少 data.job_post_list 数组");
  }
  const total = typeof data["count"] === "number" ? data["count"] : null;
  if (list.length === 0 && total !== 0) {
    throw new EmptyResultError("飞书列表响应 job_post_list 为空数组");
  }
  const summaries: FeishuJobSummary[] = [];
  const skipped: string[] = [];
  for (const item of list) {
    if (!isRecord(item)) {
      skipped.push("飞书列表条目不是对象");
      continue;
    }
    try {
      summaries.push(toSummary(item));
    } catch (error) {
      if (!(error instanceof ParseFailedError)) {
        throw error;
      }
      skipped.push(error.message);
    }
  }
  return { summaries, skipped, total };
}

export function parseFeishuList(body: Buffer | string): FeishuJobSummary[] {
  return [...parseFeishuListLenient(body).summaries];
}

export interface FeishuCsrf {
  readonly token: string;
  readonly cookie: string;
  readonly fetchedAt: string;
}

export function parseFeishuCsrf(body: Buffer | string, headers: Readonly<Record<string, string>>): FeishuCsrf {
  let parsed: unknown;
  try {
    parsed = typeof body === "string" ? JSON.parse(body) : JSON.parse(body.toString("utf8"));
  } catch {
    throw new SchemaChangedError("飞书 CSRF 响应不是合法 JSON");
  }
  if (!isRecord(parsed) || !isRecord(parsed["data"])) {
    throw new SchemaChangedError("飞书 CSRF 响应缺少 data 对象");
  }
  const token = text(parsed["data"]["token"]);
  const setCookie = headers["set-cookie"] ?? "";
  const cookie = setCookie.split(";")[0]?.trim() ?? "";
  if (token === null || !cookie.startsWith(`${CSRF_COOKIE_NAME}=`)) {
    throw new SchemaChangedError("飞书 CSRF 响应缺少 token 或 atsx-csrf-token Cookie");
  }
  return { token, cookie, fetchedAt: new Date().toISOString() };
}

export interface FeishuRawJobContext {
  readonly sourceKey: string;
  readonly companyName: string;
  readonly portalUrl: string;
  readonly fetchedAt: string;
}

export function toFeishuRawJob(item: FeishuJobSummary, ctx: FeishuRawJobContext): RawCollectedJobV1 {
  const sections = [item.description, item.requirement].filter(
    (section): section is string => section !== null,
  );
  if (sections.length === 0) {
    throw new ParseFailedError(`飞书职位 ${item.id} 缺少职责与要求正文`, ctx.sourceKey);
  }
  return {
    schema_version: "1.0",
    source_key: ctx.sourceKey,
    source_job_id: item.id,
    company_name: ctx.companyName,
    title: item.title,
    official_url: ctx.portalUrl,
    raw_text: sections.join("\n\n"),
    raw_payload: item.raw,
    published_at: item.publishedAt,
    fetched_at: ctx.fetchedAt,
    collector_version: FEISHU_COLLECTOR_VERSION,
    hints: {
      role_family: "unknown",
      locations: [...item.locations],
      degree_raw: null,
      experience_raw: null,
      employment_type: item.employmentType,
      skill_terms: [],
    },
  };
}

export interface FeishuAdapterOptions {
  readonly tenant: string;
  readonly sourceKey: string;
  readonly companyName: string;
  readonly pageLimit?: number;
  readonly definition?: CareerSourceDefinition;
  readonly sleep?: (ms: number) => Promise<void>;
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function classifyHttpStatus(status: number, sourceKey: string): void {
  if (status === 429) {
    throw new AccessBlockedError("rate_limit", "飞书列表响应 HTTP 429（触发限流）", sourceKey);
  }
  if (status === 401 || status === 403) {
    throw new AccessBlockedError("forbidden", `飞书列表响应 HTTP ${status}（禁止访问）`, sourceKey);
  }
  if (status === 405) {
    throw new AccessBlockedError("csrf_required", "飞书列表响应 HTTP 405（CSRF 令牌失效）", sourceKey);
  }
  if (status >= 500 && status <= 599) {
    throw new RequestTimeoutError(`飞书列表响应 HTTP ${status}（服务端错误，瞬态）`, sourceKey);
  }
}

function buildCsrfRequest(
  url: string,
  sourceKey: string,
  signal: AbortSignal | undefined,
): PageRequest {
  return createPageRequest({
    url,
    sourceKey,
    pageTimeoutMs: PAGE_TIMEOUT_MS,
    method: "POST",
    headers: { accept: "application/json" },
    ...(signal === undefined ? {} : { signal }),
  });
}

function buildListRequest(
  url: string,
  csrf: FeishuCsrf,
  offset: number,
  sourceKey: string,
  signal: AbortSignal | undefined,
): PageRequest {
  return createPageRequest({
    url,
    sourceKey,
    pageTimeoutMs: PAGE_TIMEOUT_MS,
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      cookie: csrf.cookie,
      "x-csrf-token": csrf.token,
    },
    body: JSON.stringify(buildFeishuListBody(offset)),
    ...(signal === undefined ? {} : { signal }),
  });
}

function attachSourceKey(error: unknown, sourceKey: string): unknown {
  if (
    !(error instanceof SchemaChangedError) &&
    !(error instanceof ParseFailedError) &&
    !(error instanceof EmptyResultError)
  ) {
    return error;
  }
  if (error.sourceKey !== undefined) {
    return error;
  }
  if (error instanceof SchemaChangedError) {
    return new SchemaChangedError(error.message, sourceKey);
  }
  if (error instanceof ParseFailedError) {
    return new ParseFailedError(error.message, sourceKey);
  }
  return new EmptyResultError(error.message, sourceKey);
}

export function createFeishuOfficialCareersAdapter(
  transport: FetchTransport,
  options: FeishuAdapterOptions,
): CareerSourceAdapter {
  const definition =
    options.definition ?? FEISHU_SOURCES.find((item) => item.source_key === options.sourceKey);
  if (definition === undefined) {
    throw new ConfigError(`来源 ${options.sourceKey} 未在 FEISHU_SOURCES 中登记`);
  }
  const defaultPageLimit = Math.max(1, Math.min(options.pageLimit ?? 1, MAX_PAGE_LIMIT));
  const csrfUrl = `${feishuSiteUrl(options.tenant)}${FEISHU_CSRF_PATH}`;
  const listUrl = `${feishuSiteUrl(options.tenant)}${FEISHU_LIST_PATH}?${buildFeishuListQuery()}`;
  const portalUrl = feishuPortalUrl(options.tenant);
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  return {
    definition,
    async collect(
      signal?: AbortSignal,
      callOptions?: CareerCollectOptions,
    ): Promise<CareerCollectResult> {
      const pageLimit = Math.max(
        1,
        Math.min(callOptions?.pageLimit ?? defaultPageLimit, MAX_PAGE_LIMIT),
      );
      if (isAborted(signal)) {
        throw new DOMException("采集被取消", "AbortError");
      }
      const csrfResponse = await transport.fetchPage(
        buildCsrfRequest(csrfUrl, definition.source_key, signal),
      );
      classifyHttpStatus(csrfResponse.status, definition.source_key);
      let csrf: FeishuCsrf;
      try {
        csrf = parseFeishuCsrf(csrfResponse.body, csrfResponse.headers);
      } catch (error) {
        throw attachSourceKey(error, definition.source_key);
      }

      const jobs: RawCollectedJobV1[] = [];
      const skipped: string[] = [];
      const seenJobIds = new Set<string>();
      let coveredPages = 0;
      let totalJobs: number | null = null;
      for (let pageIndex = 0; pageIndex < pageLimit; pageIndex += 1) {
        if (isAborted(signal)) {
          throw new DOMException("采集被取消", "AbortError");
        }
        if (pageIndex > 0) {
          await sleep(MIN_INTERVAL_MS);
        }
        const response = await transport.fetchPage(
          buildListRequest(
            listUrl,
            csrf,
            pageIndex * PAGE_SIZE,
            definition.source_key,
            signal,
          ),
        );
        classifyHttpStatus(response.status, definition.source_key);
        let page: FeishuListPage;
        try {
          page = parseFeishuListLenient(response.body);
        } catch (error) {
          if (pageIndex > 0 && error instanceof EmptyResultError) {
            coveredPages = pageIndex + 1;
            break;
          }
          throw attachSourceKey(error, definition.source_key);
        }
        coveredPages = pageIndex + 1;
        if (page.total !== null) {
          totalJobs = page.total;
        }
        skipped.push(...page.skipped);
        for (const summary of page.summaries) {
          if (isAborted(signal)) {
            throw new DOMException("采集被取消", "AbortError");
          }
          if (seenJobIds.has(summary.id)) {
            continue;
          }
          try {
            const job = toFeishuRawJob(summary, {
              sourceKey: definition.source_key,
              companyName: options.companyName,
              portalUrl,
              fetchedAt: response.fetchedAt,
            });
            seenJobIds.add(summary.id);
            jobs.push(job);
          } catch (error) {
            if (!(error instanceof ParseFailedError)) {
              throw error;
            }
            skipped.push(error.message);
          }
        }
        if (totalJobs !== null && coveredPages * PAGE_SIZE >= totalJobs) {
          break;
        }
      }
      if (jobs.length === 0 && skipped.length > 0) {
        throw new ParseFailedError(
          `飞书采集 0 条产出，跳过 ${skipped.length} 条脏数据，拒绝静默丢弃：${skipped.slice(0, 3).join("; ")}`,
          definition.source_key,
        );
      }
      const totalPages = totalJobs === null ? null : Math.ceil(totalJobs / PAGE_SIZE);
      return {
        jobs,
        coverage: {
          covered_pages: coveredPages,
          total_pages: totalPages,
          covered_jobs: jobs.length,
          total_jobs: totalJobs,
          complete:
            skipped.length > 0
              ? false
              : totalPages === null
                ? null
                : coveredPages >= totalPages && jobs.length === totalJobs,
        },
      };
    },
  };
}
