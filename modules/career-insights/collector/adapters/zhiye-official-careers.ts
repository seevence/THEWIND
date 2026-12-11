import { beijingAt } from "@aihot/contracts/time";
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
import { ZHIYE_SPEC_ROWS, ZHIYE_SPEC_EXTRAS } from "../../data/source-specs.ts";

/**
 * 北森 zhiye 平台社招列表适配器。
 *
 * 984 家企业共用同一套公开 JSON 接口（匿名可用、无 Cookie / Token / 签名）：
 * `POST https://<tenant>.zhiye.com/api/Jobad/GetJobAdPageList`，社招 = `Category: ["1"]`。
 * 列表条目已含职责（`Duty`）、要求（`Require`）、城市（`LocNames`）、发布时间（`PostDate`），
 * 因此单页只发一次请求，不逐条取详情。平台未提供稳定的单条职位详情 URL，
 * `official_url` 统一使用官方社招列表页，岗位级唯一性由 `source_job_id` 保证。
 */
export const ZHIYE_COLLECTOR_VERSION = "collector/0.2.0";

export const ZHIYE_LIST_PATH = "/api/Jobad/GetJobAdPageList";

export const ZHIYE_DISPLAY_FIELDS: readonly string[] = [
  "Category", "Kind", "LocId", "PostDate", "ClassificationOne",
  "ClassificationTwo", "Org", "Salary", "Degree", "YearsOfWorking", "WorkTime",
];

const PAGE_SIZE = 20;
const MAX_PAGE_LIMIT = 20;
const PAGE_TIMEOUT_MS = 20_000;
const MIN_INTERVAL_MS = 1_000;
const POST_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})/;
const EMPTY_POST_DATE_PREFIX = "0001-01-01";
function sparseSourceNote(spec: ZhiyeSourceSpec, jobCount: number): string {
  const base = `在招岗位极少（${jobCount} 条）`;
  return spec.sparseEmptyPageSample ? `${base}，样本中空页属真实响应。` : `${base}。`;
}

function zhiyeSourceNotes(spec: ZhiyeSourceSpec): string {
  const base = `北森 zhiye 门户公开社招 JSON（POST /api/Jobad/GetJobAdPageList，匿名可用，无 Cookie/Token/签名），列表条目即含职责与要求；平台未提供稳定单条详情 URL，official_url 统一为官方社招列表页 ${zhiyeJobsPageUrl(spec.tenant)}，岗位级唯一性由 source_job_id 保证。校招 Category=["2"] 暂不采集。`;
  const withSparse =
    spec.sparseJobCount === undefined
      ? base
      : `${base}${sparseSourceNote(spec, spec.sparseJobCount)}`;
  return spec.extra_notes === undefined ? withSparse : `${withSparse}${spec.extra_notes}`;
}

export interface ZhiyeSourceSpec {
  readonly sourceKey: string;
  readonly tenant: string;
  readonly companyName: string;
  readonly label: string;
  /** 在招岗位条数（实测 Count）；仅稀疏源声明，notes 据此标注。 */
  readonly sparseJobCount?: number;
  /** 样本目录中确实落盘了 `Data=[]` 的空页响应；仅此类源在 notes 声明空页为真实响应。 */
  readonly sparseEmptyPageSample?: boolean;
  /** 站点主体证据等补充说明，追加在 notes 末尾；无则省略。 */
  readonly extra_notes?: string;
}

/**
 * zhiye 源的 `(sourceKey, tenant, companyName)` 三元组唯一事实来源：
 * `registry.ts` 与本模块的 `ZHIYE_SOURCES` 均从此取值，不得各自硬编码。
 * 顺序与 C-REGISTRY@1 固定清单一致。
 */
/** [tenant, 公司全称, 展示名]；sourceKey 一律是 `${tenant}-official-careers`，顺序与 C-REGISTRY@1 固定清单一致。 */


/** 只有少数条目需要额外声明：稀疏源的实测条数、空页样本与站点主体说明。 */


export const ZHIYE_SOURCE_SPECS: readonly ZhiyeSourceSpec[] = ZHIYE_SPEC_ROWS.map(([tenant, companyName, label]) => ({
  tenant,
  sourceKey: `${tenant}-official-careers`,
  label,
  companyName,
  ...ZHIYE_SPEC_EXTRAS[tenant],
}));

/**
 * 上游招聘门户已整体下线、客户端无法修复的来源。保留定义与历史数据，但不再参与采集，
 * 避免每天的 failedSources 告警被这些源长期占满。
 * ghny（辽宁光辉农韵）：2026-12-02 起首页与 API 全部 302 到「参数错误」页。
 */
export const ZHIYE_DISABLED_SOURCE_KEYS: ReadonlySet<string> = new Set(["ghny-official-careers"]);

export const ZHIYE_SOURCES: readonly CareerSourceDefinition[] = ZHIYE_SOURCE_SPECS.map((spec) => ({
  source_key: spec.sourceKey,
  label: spec.label,
  kind: "company_careers",
  entry_url: zhiyeJobsPageUrl(spec.tenant),
  access: "http",
  enabled: !ZHIYE_DISABLED_SOURCE_KEYS.has(spec.sourceKey),
  notes:
    spec.sourceKey === "ghny-official-careers"
      ? `${zhiyeSourceNotes(spec)} 2026-12-07 复验：租户门户首页与 API 均 302 到 /info「参数错误」，上游已下线，停用等待恢复。`
      : zhiyeSourceNotes(spec),
}));

export function zhiyeSiteUrl(tenant: string): string {
  return `https://${tenant}.zhiye.com`;
}

export function zhiyeJobsPageUrl(tenant: string): string {
  return `${zhiyeSiteUrl(tenant)}/social/jobs`;
}

export function buildZhiyeListBody(pageIndex: number, pageSize: number): Record<string, unknown> {
  return {
    PageIndex: pageIndex,
    PageSize: pageSize,
    Category: ["1"],
    KeyWords: "",
    SpecialType: 0,
    PortalId: "",
    DisplayFields: ZHIYE_DISPLAY_FIELDS,
  };
}

export interface ZhiyeJobSummary {
  readonly id: string;
  readonly title: string;
  readonly locations: readonly string[];
  readonly duty: string | null;
  readonly requirement: string | null;
  readonly degreeRaw: string | null;
  readonly experienceRaw: string | null;
  readonly employmentType: EmploymentType;
  readonly publishedAt: string | null;
  readonly org: string | null;
  readonly salary: string | null;
  readonly raw: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function normalizeLocations(value: unknown): string[] {
  const entries = Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const name = text(entry);
    if (name !== null) {
      seen.add(name);
    }
  }
  return [...seen];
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

/**
 * PostDate 形如 `2026-11-10T14:12:17`，按日期截断；零值 `0001-01-01T00:00:00`、
 * 空串与不可解析值返回 null（平台用零值表示「未设置」）。
 */
function parseZhiyePostDate(value: unknown): string | null {
  const raw = text(value);
  if (raw === null || raw.startsWith(EMPTY_POST_DATE_PREFIX)) {
    return null;
  }
  const match = POST_DATE_PATTERN.exec(raw);
  if (match === null) {
    return null;
  }
  const date = `${match[1]}-${match[2]}-${match[3]}`;
  return Number.isNaN(new Date(`${date}T00:00:00Z`).getTime()) ? null : date;
}

function mapEmploymentType(kind: string | null): EmploymentType {
  // 社招列表（Category=["1"]）中 Kind 缺省即社招全职，平台有时省略该字段。
  if (kind === null) {
    return "experienced";
  }
  if (kind.includes("实习")) {
    return "internship";
  }
  if (kind.includes("全职") || kind.includes("社会招聘")) {
    return "experienced";
  }
  return "unknown";
}

function toSummary(item: Record<string, unknown>): ZhiyeJobSummary {
  const id = normalizeId(item["JobAdId"]);
  const title = text(item["JobAdName"]);
  if (id === null || title === null) {
    throw new ParseFailedError("zhiye 列表条目缺少 JobAdId / JobAdName");
  }
  return {
    id,
    title,
    locations: normalizeLocations(item["LocNames"]),
    duty: text(item["Duty"]),
    requirement: text(item["Require"]),
    degreeRaw: text(item["Degree"]),
    experienceRaw: text(item["YearsOfWorking"]),
    employmentType: mapEmploymentType(text(item["Kind"])),
    publishedAt: parseZhiyePostDate(item["PostDate"]),
    org: text(item["Org"]),
    salary: text(item["Salary"]),
    raw: item,
  };
}

interface ZhiyeDataPage {
  readonly data: unknown[];
  readonly total: number | null;
}

/** 统一校验响应信封，返回 Data 数组与可选 Count；空数组仍按原分类抛错。 */
function parseZhiyeDataArray(body: Buffer | string): ZhiyeDataPage {
  let parsed: unknown;
  try {
    parsed = typeof body === "string" ? JSON.parse(body) : JSON.parse(body.toString("utf8"));
  } catch {
    throw new SchemaChangedError("zhiye 列表响应不是合法 JSON", undefined);
  }
  if (!isRecord(parsed)) {
    throw new SchemaChangedError("zhiye 列表响应不是对象");
  }
  const code = parsed["Code"];
  if (Number(code) !== 200) {
    throw new SchemaChangedError(
      `zhiye 列表响应状态异常：Code=${code === undefined ? "null" : String(code)}`,
    );
  }
  const data = parsed["Data"];
  if (!Array.isArray(data)) {
    throw new SchemaChangedError("zhiye 列表响应缺少 Data 数组");
  }
  const rawTotal = parsed["Count"];
  const numericTotal = typeof rawTotal === "string" && rawTotal.trim() !== "" ? Number(rawTotal) : rawTotal;
  const total =
    typeof numericTotal === "number" && Number.isFinite(numericTotal) && numericTotal >= 0
      ? Math.trunc(numericTotal)
      : null;
  if (data.length === 0 && total !== 0) {
    throw new EmptyResultError("zhiye 列表响应 Data 为空数组");
  }
  return { data, total };
}

export function parseZhiyeList(body: Buffer | string): ZhiyeJobSummary[] {
  return parseZhiyeDataArray(body).data.map((item) => {
    if (!isRecord(item)) {
      throw new ParseFailedError("zhiye 列表条目不是对象");
    }
    return toSummary(item);
  });
}

export interface ZhiyeListPage {
  readonly summaries: readonly ZhiyeJobSummary[];
  readonly skipped: readonly string[];
  readonly total: number | null;
}

/**
 * 单条脏数据只跳过并记录原因，整页信封层面的结构问题仍抛出：
 * 契约 C-POLISH-COLLECTOR@1 要求缺正文的条目不影响同页其他岗位。
 */
export function parseZhiyeListLenient(body: Buffer | string): ZhiyeListPage {
  const summaries: ZhiyeJobSummary[] = [];
  const skipped: string[] = [];
  const page = parseZhiyeDataArray(body);
  for (const item of page.data) {
    if (!isRecord(item)) {
      skipped.push("zhiye 列表条目不是对象");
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
  return { summaries, skipped, total: page.total };
}

export interface ZhiyeRawJobContext {
  readonly sourceKey: string;
  readonly companyName: string;
  readonly jobsPageUrl: string;
  readonly fetchedAt: string;
}

export function toZhiyeRawJob(item: ZhiyeJobSummary, ctx: ZhiyeRawJobContext): RawCollectedJobV1 {
  const sections = [item.duty, item.requirement].filter(
    (section): section is string => section !== null,
  );
  if (sections.length === 0) {
    throw new ParseFailedError(`zhiye 职位 ${item.id} 缺少职责与要求正文`, ctx.sourceKey);
  }

  return {
    schema_version: "1.0",
    source_key: ctx.sourceKey,
    source_job_id: item.id,
    company_name: ctx.companyName,
    title: item.title,
    official_url: ctx.jobsPageUrl,
    raw_text: sections.join("\n\n"),
    raw_payload: item.raw,
    // 平台 PostDate 是北京墙上时间；published_at 需为 UTC ISO，取北京时间当日 00:00 的 UTC 表达。
    published_at: item.publishedAt === null ? null : beijingAt(item.publishedAt, "00:00").toISOString(),
    fetched_at: ctx.fetchedAt,
    collector_version: ZHIYE_COLLECTOR_VERSION,
    hints: {
      role_family: "unknown",
      locations: [...item.locations],
      degree_raw: item.degreeRaw,
      experience_raw: item.experienceRaw,
      employment_type: item.employmentType,
      skill_terms: [],
    },
  };
}

export interface ZhiyeAdapterOptions {
  readonly tenant: string;
  readonly sourceKey: string;
  readonly companyName: string;
  readonly pageLimit?: number;
  readonly definition?: CareerSourceDefinition;
  readonly sleep?: (ms: number) => Promise<void>;
  /** 兼容既有构造参数；`fetched_at` 一律取响应采集时刻，不使用本地时钟。 */
  readonly now?: () => string;
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/**
 * 限流/鉴权/服务端错误不是结构变更：按 access_blocked 或瞬态 timeout 上报，
 * 否则告警与降级判断会把它们误记为 schema_changed。
 */
function classifyHttpStatus(status: number, sourceKey: string): void {
  if (status === 429) {
    throw new AccessBlockedError("rate_limit", "zhiye 列表响应 HTTP 429（触发限流）", sourceKey);
  }
  if (status === 403) {
    throw new AccessBlockedError("forbidden", "zhiye 列表响应 HTTP 403（禁止访问）", sourceKey);
  }
  if (status >= 500 && status <= 599) {
    throw new RequestTimeoutError(`zhiye 列表响应 HTTP ${status}（服务端错误，瞬态）`, sourceKey);
  }
}

function buildListRequest(
  url: string,
  pageIndex: number,
  sourceKey: string,
  signal: AbortSignal | undefined,
): PageRequest {
  return createPageRequest({
    url,
    sourceKey,
    pageTimeoutMs: PAGE_TIMEOUT_MS,
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(buildZhiyeListBody(pageIndex, PAGE_SIZE)),
    ...(signal === undefined ? {} : { signal }),
  });
}

/** 解析函数不带 sourceKey，适配器路径上补回，便于失败归因到具体信源。 */
function attachSourceKey(error: unknown, sourceKey: string): unknown {
  if (!(error instanceof SchemaChangedError) && !(error instanceof ParseFailedError) && !(error instanceof EmptyResultError)) {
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

export function createZhiyeOfficialCareersAdapter(
  transport: FetchTransport,
  options: ZhiyeAdapterOptions,
): CareerSourceAdapter {
  const definition =
    options.definition ??
    ZHIYE_SOURCES.find((item) => item.source_key === options.sourceKey);
  if (definition === undefined) {
    throw new ConfigError(`来源 ${options.sourceKey} 未在 ZHIYE_SOURCES 中登记`);
  }
  const defaultPageLimit = Math.max(1, Math.min(options.pageLimit ?? 1, MAX_PAGE_LIMIT));
  const listUrl = `${zhiyeSiteUrl(options.tenant)}${ZHIYE_LIST_PATH}`;
  const jobsPageUrl = zhiyeJobsPageUrl(options.tenant);
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  return {
    definition,
    async collect(
      signal?: AbortSignal,
      callOptions?: CareerCollectOptions,
    ): Promise<CareerCollectResult> {
      const pageLimit = Math.max(1, Math.min(callOptions?.pageLimit ?? defaultPageLimit, MAX_PAGE_LIMIT));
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
          buildListRequest(listUrl, pageIndex, definition.source_key, signal),
        );
        classifyHttpStatus(response.status, definition.source_key);
        let page: ZhiyeListPage;
        try {
          page = parseZhiyeListLenient(response.body);
        } catch (error) {
          // 首页空 Data 视为该源当前无在招岗位；后续页空 Data 只表示翻页到底，保留已采结果。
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
            const job = toZhiyeRawJob(summary, {
              sourceKey: definition.source_key,
              companyName: options.companyName,
              jobsPageUrl,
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
          `zhiye 采集 0 条产出，跳过 ${skipped.length} 条脏数据，拒绝静默丢弃：${skipped.slice(0, 3).join("; ")}`,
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