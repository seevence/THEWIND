import { createDecipheriv } from "node:crypto";
import type { EmploymentType, RawCollectedJobV1 } from "../../contracts/index.ts";
import { beijingAt } from "@aihot/contracts/time";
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
import { MOKA_SPEC_ROWS, MOKA_SPEC_EXTRAS } from "../../data/source-specs.ts";

/**
 * Moka（app.mokahr.com）公开门户适配器。
 *
 * 门户是 SPA，职位列表走公开 JSON：
 * `POST https://app.mokahr.com/api/outer/ats-apply/website/jobs/v2`，
 * 请求体 `{ orgId, siteId, locale, limit, offset, needStat }`，其中 orgId 是门户 URL 里的租户、
 * siteId 是 URL 末段数字；分页参数是 `limit` / `offset`（不是 page/pageSize）。
 *
 * 响应是加密信封 `{ data: <base64 密文>, necromancer: <AES 密钥> }`：密钥随响应下发，
 * 用 AES-128-CBC + PKCS7 解密，IV 取自门户页面的 `aesIv`。抽样 24 个门户中 22 个 IV 都是
 * `de7c21ed8d6f50fe`（另 2 个页面未取到 IV），因此按常量处理；解密失败按 schema_changed 记录，
 * 不猜测、不绕过。实测未携带 Cookie 也能取得列表。
 *
 * 门户未提供稳定的单条职位 URL，`official_url` 统一使用门户入口，岗位级唯一性由 source_job_id 保证。
 */
export const MOKA_COLLECTOR_VERSION = "collector/0.1.0";

export const MOKA_LIST_PATH = "/api/outer/ats-apply/website/jobs/v2";

/** 单条职位详情：列表不返回 jobDescription 的门户需要逐条补齐。 */
export const MOKA_DETAIL_PATH = "/api/outer/ats-apply/website/job";

/** 门户页面 `aesIv` 的实测常量；见文件头注释的抽样证据。 */
export const MOKA_AES_IV = "de7c21ed8d6f50fe";

export const MOKA_PAGE_SIZE = 50;
const MAX_PAGE_LIMIT = 20;
const PAGE_TIMEOUT_MS = 20_000;
const MIN_INTERVAL_MS = 1_000;
/** 详情接口逐条调用，间隔 300ms，避免触发站点限流。 */
const DETAIL_MIN_INTERVAL_MS = 300;

function sparseNote(spec: MokaSourceSpec): string {
  return `在招岗位极少（${spec.sparseJobCount} 条）。`;
}

function mokaSourceNotes(spec: MokaSourceSpec): string {
  const base = `Moka 公开门户 JSON（POST ${MOKA_LIST_PATH}，请求体 {orgId, siteId, limit, offset}；响应为 AES-128-CBC 加密信封，密钥随响应 necromancer 下发、IV 取门户页面 aesIv 常量 ${MOKA_AES_IV}，实测匿名可用、无需 Cookie）。列表条目即含 HTML 职位描述（jobDescription）、部门、城市、学历与薪资范围；门户未提供稳定单条职位 URL，official_url 统一为门户入口 ${mokaPortalUrl(spec)}，岗位级唯一性由 source_job_id 保证。`;
  const withSparse =
    spec.sparseJobCount === undefined ? base : `${base}${sparseNote(spec)}`;
  return spec.extra_notes === undefined ? withSparse : `${withSparse}${spec.extra_notes}`;
}

export interface MokaSourceSpec {
  readonly sourceKey: string;
  readonly tenant: string;
  readonly siteId: number;
  readonly hireMode: "campus" | "social";
  readonly companyName: string;
  readonly label: string;
  /** 在招岗位条数（实测 jobStats.total）；仅 < 5 的源声明，notes 据此标注。 */
  readonly sparseJobCount?: number;
  /** 站点主体证据等补充说明，追加在 notes 末尾；无则省略。 */
  readonly extra_notes?: string;
}

export const MOKA_SOURCE_SPECS: readonly MokaSourceSpec[] = MOKA_SPEC_ROWS.map(
  ([tenant, siteId, hireMode, companyName, label]) => ({
    tenant,
    siteId,
    hireMode,
    sourceKey: `${tenant}-moka-careers`,
    label,
    companyName,
    ...MOKA_SPEC_EXTRAS[tenant],
  }),
);

export const MOKA_SOURCES: readonly CareerSourceDefinition[] = MOKA_SOURCE_SPECS.map((spec) => ({
  source_key: spec.sourceKey,
  label: spec.label,
  kind: "company_careers",
  entry_url: mokaPortalUrl(spec),
  access: "http",
  enabled: true,
  notes: mokaSourceNotes(spec),
}));

export function mokaPortalUrl(spec: Pick<MokaSourceSpec, "tenant" | "siteId" | "hireMode">): string {
  const segment = spec.hireMode === "social" ? "social-recruitment" : "campus-recruitment";
  return `https://app.mokahr.com/${segment}/${spec.tenant}/${spec.siteId}`;
}

export function buildMokaListBody(
  spec: Pick<MokaSourceSpec, "tenant" | "siteId">,
  offset: number,
  limit = MOKA_PAGE_SIZE,
): Record<string, unknown> {
  return {
    orgId: spec.tenant,
    siteId: spec.siteId,
    locale: "zh-CN",
    limit,
    offset,
    needStat: true,
  };
}

export interface MokaJobSummary {
  readonly id: string;
  readonly title: string;
  readonly locations: readonly string[];
  readonly description: string | null;
  readonly department: string | null;
  readonly degreeRaw: string | null;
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

const ENTITIES: Readonly<Record<string, string>> = {
  "&nbsp;": " ",
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&apos;": "'",
};

/** Moka 的 jobDescription 是 HTML；转成纯文本用于 raw_text，数字与中文原样保留。 */
export function stripMokaHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;|&amp;|&lt;|&gt;|&quot;|&#39;|&apos;/g, (entity) => ENTITIES[entity] ?? entity)
    .replace(/\r/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function normalizeLocations(value: unknown): string[] {
  const seen = new Set<string>();
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (isRecord(entry)) {
        const name = text(entry["cityName"]) ?? text(entry["provinceName"]);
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
  return [...seen];
}

/** `publishedAt` 形如 `2026-04-14T17:14:44`（北京墙上时间，无时区）；空值与零值返回 null。 */
function parseMokaPublishTime(value: unknown): string | null {
  const raw = text(value);
  if (raw === null || raw.startsWith("0001-01-01")) {
    return null;
  }
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})/.exec(raw);
  if (match === null) {
    return null;
  }
  return parseMokaBeijingTime(match[1], match[2].slice(0, 5));
}

function parseMokaBeijingTime(date: string, time: string): string | null {
  try {
    return beijingAt(date, time).toISOString();
  } catch {
    return null;
  }
}

function mapEmploymentType(spec: MokaSourceSpec, item: Record<string, unknown>): EmploymentType {
  const commitment = text(item["commitment"]);
  if (commitment?.includes("实习") === true) {
    return "internship";
  }
  if (spec.hireMode === "campus") {
    return "campus";
  }
  return "experienced";
}

function toSummary(spec: MokaSourceSpec, item: Record<string, unknown>): MokaJobSummary {
  const id = normalizeId(item["id"]);
  const title = text(item["title"]);
  if (id === null || title === null) {
    throw new ParseFailedError("Moka 职位条目缺少 id / title");
  }
  const descriptionRaw = text(item["jobDescription"]);
  const department = isRecord(item["department"]) ? text(item["department"]["name"]) : null;
  return {
    id,
    title,
    locations: normalizeLocations(item["locations"]),
    description: descriptionRaw === null ? null : stripMokaHtml(descriptionRaw),
    department,
    degreeRaw: text(item["education"]),
    employmentType: mapEmploymentType(spec, item),
    publishedAt: parseMokaPublishTime(item["publishedAt"]),
    raw: item,
  };
}

export interface MokaListPage {
  readonly summaries: readonly MokaJobSummary[];
  readonly skipped: readonly string[];
  readonly total: number | null;
}

/** 用响应信封里的 necromancer 作为 AES 密钥解密 data 字段。 */
export function decryptMokaEnvelope(data: string, key: string, iv = MOKA_AES_IV): string {
  try {
    const decipher = createDecipheriv("aes-128-cbc", Buffer.from(key, "utf8"), Buffer.from(iv, "utf8"));
    return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
  } catch {
    throw new SchemaChangedError("Moka 列表响应解密失败（密钥或 aesIv 变更）");
  }
}

/** 解析加密信封并返回明文 JSON；信封层结构问题整页抛出。 */
export function decodeMokaEnvelope(body: Buffer | string): unknown {
  let parsed: unknown;
  try {
    parsed = typeof body === "string" ? JSON.parse(body) : JSON.parse(body.toString("utf8"));
  } catch {
    throw new SchemaChangedError("Moka 列表响应不是合法 JSON");
  }
  if (!isRecord(parsed)) {
    throw new SchemaChangedError("Moka 列表响应不是对象");
  }
  const cipher = text(parsed["data"]);
  const key = text(parsed["necromancer"]);
  if (cipher === null || key === null) {
    throw new SchemaChangedError("Moka 列表响应缺少 data / necromancer");
  }
  let plain: unknown;
  try {
    plain = JSON.parse(decryptMokaEnvelope(cipher, key));
  } catch (error) {
    if (error instanceof SchemaChangedError) {
      throw error;
    }
    throw new SchemaChangedError("Moka 解密后的内容不是合法 JSON");
  }
  return plain;
}

export function parseMokaListLenient(body: Buffer | string, spec: MokaSourceSpec): MokaListPage {
  const parsed = decodeMokaEnvelope(body);
  if (!isRecord(parsed)) {
    throw new SchemaChangedError("Moka 解密后响应不是对象");
  }
  const code = parsed["code"];
  if (Number(code) !== 0) {
    throw new SchemaChangedError(
      `Moka 列表响应状态异常：code=${code === undefined ? "null" : String(code)}`,
    );
  }
  const data = parsed["data"];
  if (!isRecord(data)) {
    throw new SchemaChangedError("Moka 列表响应缺少 data 对象");
  }
  const list = data["jobs"];
  if (!Array.isArray(list)) {
    throw new SchemaChangedError("Moka 列表响应缺少 data.jobs 数组");
  }
  const stats = data["jobStats"];
  const rawTotal = isRecord(stats) ? stats["total"] : null;
  const total = typeof rawTotal === "number" && Number.isFinite(rawTotal) && rawTotal >= 0
    ? Math.trunc(rawTotal)
    : null;
  if (list.length === 0 && total !== 0) {
    throw new EmptyResultError("Moka 列表响应 jobs 为空数组");
  }
  const summaries: MokaJobSummary[] = [];
  const skipped: string[] = [];
  for (const item of list) {
    if (!isRecord(item)) {
      skipped.push("Moka 列表条目不是对象");
      continue;
    }
    try {
      summaries.push(toSummary(spec, item));
    } catch (error) {
      if (!(error instanceof ParseFailedError)) {
        throw error;
      }
      skipped.push(error.message);
    }
  }
  return { summaries, skipped, total };
}

export function parseMokaList(body: Buffer | string, spec: MokaSourceSpec): MokaJobSummary[] {
  return [...parseMokaListLenient(body, spec).summaries];
}

export interface MokaJobDetail {
  readonly description: string | null;
  readonly education: string | null;
}

/** 详情响应同样是加密信封；结构与列表一致，正文在 data.jobDescription。 */
export function parseMokaDetail(body: Buffer | string, sourceKey: string): MokaJobDetail {
  const parsed = decodeMokaEnvelope(body);
  if (!isRecord(parsed)) {
    throw new SchemaChangedError("Moka 详情响应不是对象", sourceKey);
  }
  const code = parsed["code"];
  if (Number(code) !== 0) {
    throw new SchemaChangedError(`Moka 详情响应状态异常：code=${code === undefined ? "null" : String(code)}`, sourceKey);
  }
  const data = parsed["data"];
  if (!isRecord(data)) {
    throw new SchemaChangedError("Moka 详情响应缺少 data 对象", sourceKey);
  }
  const description = text(data["jobDescription"]);
  return {
    description: description === null ? null : stripMokaHtml(description),
    education: text(data["education"]),
  };
}

export interface MokaRawJobContext {
  readonly sourceKey: string;
  readonly companyName: string;
  readonly portalUrl: string;
  readonly fetchedAt: string;
}

export function toMokaRawJob(item: MokaJobSummary, ctx: MokaRawJobContext): RawCollectedJobV1 {
  if (item.description === null) {
    throw new ParseFailedError(`Moka 职位 ${item.id} 缺少职位描述正文`, ctx.sourceKey);
  }
  return {
    schema_version: "1.0",
    source_key: ctx.sourceKey,
    source_job_id: item.id,
    company_name: ctx.companyName,
    title: item.title,
    official_url: ctx.portalUrl,
    raw_text: item.description,
    raw_payload: item.raw,
    published_at: item.publishedAt,
    fetched_at: ctx.fetchedAt,
    collector_version: MOKA_COLLECTOR_VERSION,
    hints: {
      role_family: "unknown",
      locations: [...item.locations],
      degree_raw: item.degreeRaw,
      experience_raw: null,
      employment_type: item.employmentType,
      skill_terms: [],
    },
  };
}

export interface MokaAdapterOptions {
  readonly tenant: string;
  readonly siteId: number;
  readonly hireMode: "campus" | "social";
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
    throw new AccessBlockedError("rate_limit", "Moka 列表响应 HTTP 429（触发限流）", sourceKey);
  }
  if (status === 401 || status === 403) {
    throw new AccessBlockedError("forbidden", `Moka 列表响应 HTTP ${status}（禁止访问）`, sourceKey);
  }
  if (status >= 500 && status <= 599) {
    throw new RequestTimeoutError(`Moka 列表响应 HTTP ${status}（服务端错误，瞬态）`, sourceKey);
  }
}

function buildDetailRequest(
  spec: Pick<MokaSourceSpec, "tenant" | "siteId">,
  jobId: string,
  sourceKey: string,
  signal: AbortSignal | undefined,
): PageRequest {
  return createPageRequest({
    url: `https://app.mokahr.com${MOKA_DETAIL_PATH}`,
    sourceKey,
    pageTimeoutMs: PAGE_TIMEOUT_MS,
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({
      orgId: spec.tenant,
      siteId: spec.siteId,
      jobId,
      locale: "zh-CN",
      isInviteResume: false,
    }),
    ...(signal === undefined ? {} : { signal }),
  });
}

function buildListRequest(
  spec: Pick<MokaSourceSpec, "tenant" | "siteId">,
  offset: number,
  sourceKey: string,
  signal: AbortSignal | undefined,
): PageRequest {
  return createPageRequest({
    url: `https://app.mokahr.com${MOKA_LIST_PATH}`,
    sourceKey,
    pageTimeoutMs: PAGE_TIMEOUT_MS,
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify(buildMokaListBody(spec, offset)),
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

export function createMokaOfficialCareersAdapter(
  transport: FetchTransport,
  options: MokaAdapterOptions,
): CareerSourceAdapter {
  const definition =
    options.definition ?? MOKA_SOURCES.find((item) => item.source_key === options.sourceKey);
  if (definition === undefined) {
    throw new ConfigError(`来源 ${options.sourceKey} 未在 MOKA_SOURCES 中登记`);
  }
  const spec: MokaSourceSpec = {
    tenant: options.tenant,
    siteId: options.siteId,
    hireMode: options.hireMode,
    sourceKey: options.sourceKey,
    companyName: options.companyName,
    label: definition.label,
  };
  const defaultPageLimit = Math.max(1, Math.min(options.pageLimit ?? 1, MAX_PAGE_LIMIT));
  const portalUrl = mokaPortalUrl(spec);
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
      const jobs: RawCollectedJobV1[] = [];
      const skipped: string[] = [];
      const seenJobIds = new Set<string>();
      let coveredPages = 0;
      let totalJobs: number | null = null;
      let detailCalls = 0;
      for (let pageIndex = 0; pageIndex < pageLimit; pageIndex += 1) {
        if (isAborted(signal)) {
          throw new DOMException("采集被取消", "AbortError");
        }
        if (pageIndex > 0) {
          await sleep(MIN_INTERVAL_MS);
        }
        const response = await transport.fetchPage(
          buildListRequest(spec, pageIndex * MOKA_PAGE_SIZE, definition.source_key, signal),
        );
        classifyHttpStatus(response.status, definition.source_key);
        let page: MokaListPage;
        try {
          page = parseMokaListLenient(response.body, spec);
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
        for (const rawSummary of page.summaries) {
          if (isAborted(signal)) {
            throw new DOMException("采集被取消", "AbortError");
          }
          if (seenJobIds.has(rawSummary.id)) {
            continue;
          }
          let summary = rawSummary;
          if (summary.description === null) {
            if (detailCalls > 0) {
              await sleep(DETAIL_MIN_INTERVAL_MS);
            }
            const detailResponse = await transport.fetchPage(
              buildDetailRequest(spec, summary.id, definition.source_key, signal),
            );
            classifyHttpStatus(detailResponse.status, definition.source_key);
            const detail = parseMokaDetail(detailResponse.body, definition.source_key);
            detailCalls += 1;
            summary = {
              ...summary,
              description: detail.description,
              degreeRaw: summary.degreeRaw ?? detail.education,
            };
          }
          try {
            const job = toMokaRawJob(summary, {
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
        if (totalJobs !== null && coveredPages * MOKA_PAGE_SIZE >= totalJobs) {
          break;
        }
      }
      if (jobs.length === 0 && skipped.length > 0) {
        throw new ParseFailedError(
          `Moka 采集 0 条产出，跳过 ${skipped.length} 条脏数据，拒绝静默丢弃：${skipped.slice(0, 3).join("; ")}`,
          definition.source_key,
        );
      }
      const totalPages = totalJobs === null ? null : Math.ceil(totalJobs / MOKA_PAGE_SIZE);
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