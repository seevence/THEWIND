// 配置驱动的政府政策适配器：一个来源只需要声明列表页、条目选择器、正文选择器与发文机关。
// 面向 2026-12 新增的一批部委/省人社/省教育厅/市人社局栏目——它们都是公开静态 HTML，
// 但模板各不相同；把差异收敛到 spec，采集、分页、日期解析、正文抽取与主题识别共享一套实现。
//
// 纪律：不绕过登录/验证码/签名；只读公开页面；同域请求间隔 >= 1s；单源最多 30 条、最多 4 页。
import type { PolicyEvidenceRefV1 } from "../../contracts/index.ts";
import type { CareerSourceDefinition } from "../index.ts";
import { CAREER_SOURCE_DEFINITIONS } from "../sources.ts";
import { ConfigError, EmptyResultError, ParseFailedError, SchemaChangedError } from "../fetch/errors.ts";
import type { FetchTransport, PageRequest } from "../fetch/transport.ts";
import { loadHtmlDocument } from "../html/parse.ts";
import { detectPolicyThemes } from "../../data/policy-themes.ts";
import type { PolicySourceAdapter } from "./policy-sources.ts";

const PAGE_TIMEOUT_MS = 25_000;
const MIN_INTERVAL_MS = 1_000;
const MAX_ITEMS = 30;
const MAX_PAGES = 4;
const EXCERPT_LENGTH = 200;
const MAX_THEMES = 3;
const MIN_BODY_LENGTH = 50;
/** 部分政府站点对空 User-Agent 直接 403；只读公开页面，使用常规浏览器标识。 */
export const GENERIC_POLICY_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
/** 文章地址兜底：栏目里混排的导航目录没有扩展名，按常见详情页后缀过滤。 */
const ARTICLE_HREF = /\.(s?html?|jhtml|shtml|jsp|do|aspx)(\?|#|$)/i;

const ANY_DATE = /(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?/g;
const FIRST_DATE = /(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?/;
const TRAILING_DATE = /\s*[[(（【]?\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?[\])）】]?\s*$/;
const TRAILING_MONTH_DAY = /\s*\[\d{1,2}-\d{1,2}\]\s*$/;

export interface GenericPolicySpec {
  readonly sourceKey: string;
  readonly label: string;
  /** 发文机关；栏目是单一机关时固定填写。 */
  readonly issuer: string;
  readonly listUrl: string;
  /** 列表条目容器选择器，容器内首个 <a> 视为标题链接。 */
  readonly itemSelector: string;
  /** 详情页正文选择器。 */
  readonly bodySelector: string;
  /** 分页地址生成器；缺省时从页面「下一页」链接跟随。 */
  readonly pageUrl?: (page: number) => string;
  readonly maxItems?: number;
  readonly maxPages?: number;
  /** 只保留与列表页同 host 的条目；用于栏目里混排上级/外省文件的站点。 */
  readonly sameHostOnly?: boolean;
  /** 额外限制条目 URL 形态；用于列表里混排子栏目导航的站点。 */
  readonly linkPattern?: RegExp;
  /** 个别站点需要强制 TLS ECDHE 曲线。 */
  readonly tlsCurve?: string;
  readonly notes: string;
}

export interface GenericPolicyListItem {
  readonly title: string;
  readonly url: string;
  readonly publishedAt: string | null;
}

export interface GenericPolicyDetail {
  readonly bodyRaw: string;
  readonly publishedAt: string | null;
}

function clean(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function stripScripts(html: string): string {
  return html
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ");
}

function toIsoDate(year: string, month: string, day: string): string | null {
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const iso = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const parsed = new Date(`${iso}T00:00:00.000Z`);
  return Number.isNaN(parsed.getTime()) ? null : iso;
}

/** 取文本里最后一个完整日期；标题里的「2026年度」「2026年10月」不会被当成日期。 */
export function lastPolicyDate(value: string | null): string | null {
  if (value === null) return null;
  const matches = [...value.matchAll(ANY_DATE)];
  const last = matches.at(-1);
  return last === undefined ? null : toIsoDate(last[1] ?? "", last[2] ?? "", last[3] ?? "");
}

export function firstPolicyDate(value: string | null): string | null {
  if (value === null) return null;
  const match = FIRST_DATE.exec(value);
  return match === null ? null : toIsoDate(match[1] ?? "", match[2] ?? "", match[3] ?? "");
}

export function cleanPolicyTitle(value: string): string {
  let title = clean(value).replace(/^[·•]\s*/u, "");
  for (let i = 0; i < 2; i += 1) {
    title = title.replace(TRAILING_DATE, "").replace(TRAILING_MONTH_DAY, "").trim();
  }
  return title;
}

export function parseGenericPolicyList(
  html: string,
  listUrl: string,
  spec: Pick<GenericPolicySpec, "itemSelector" | "sameHostOnly" | "linkPattern">,
): GenericPolicyListItem[] {
  const doc = loadHtmlDocument(stripScripts(html), listUrl);
  const base = new URL(listUrl);
  const baseHost = base.hostname;
  const seen = new Set<string>();
  const items: GenericPolicyListItem[] = [];
  for (const entry of doc.entries(spec.itemSelector)) {
    const title = cleanPolicyTitle(entry.text.length > 0 ? entry.text : (entry.title ?? ""));
    if (title.length < 4 || entry.href === listUrl || !ARTICLE_HREF.test(entry.href)) continue;
    // 列表页已走 https 时，把同域但写成绝对 http 的详情链接升级到 https，避免政策入库时因明文地址被拒。
    let href = entry.href;
    if (base.protocol === "https:" && href.startsWith("http://")) {
      const target = new URL(href);
      if (target.hostname === baseHost) {
        target.protocol = "https:";
        href = target.toString();
      }
    }
    if (seen.has(href)) continue;
    if (spec.sameHostOnly === true && new URL(href).hostname !== baseHost) continue;
    if (spec.linkPattern !== undefined && !spec.linkPattern.test(href)) continue;
    seen.add(href);
    items.push({ title, url: entry.href, publishedAt: lastPolicyDate(entry.fullText) });
  }
  return items;
}

const DETAIL_META_DATE_SELECTORS = [
  "meta[name=PubDate]",
  "meta[name=publishdate]",
  "meta[name=pubdate]",
  "meta[name=firstpublishedtime]",
  "meta[name=firstPublishedTime]",
];
const DETAIL_TEXT_DATE_SELECTORS = [".sp_time", ".pub-time", ".time", ".date", "#pubtime", ".article-info", ".source"];

/** 详情页发表时间：优先 meta，其次常见时间栏；都缺失时回退列表日期。 */
export function parseGenericPolicyDetail(
  html: string,
  url: string,
  spec: Pick<GenericPolicySpec, "bodySelector" | "sourceKey">,
  fallbackPublishedAt: string | null,
): GenericPolicyDetail {
  const doc = loadHtmlDocument(stripScripts(html), url);
  const body = doc.text(spec.bodySelector);
  if (body === null || clean(body).length < MIN_BODY_LENGTH) {
    throw new SchemaChangedError(`政策详情 ${url} 正文为空或过短（${spec.bodySelector}）`, spec.sourceKey);
  }
  let publishedAt: string | null = null;
  for (const selector of DETAIL_META_DATE_SELECTORS) {
    publishedAt = firstPolicyDate(doc.attr(selector, "content"));
    if (publishedAt !== null) break;
  }
  if (publishedAt === null) {
    for (const selector of DETAIL_TEXT_DATE_SELECTORS) {
      publishedAt = firstPolicyDate(doc.normalizedText(selector));
      if (publishedAt !== null) break;
    }
  }
  return { bodyRaw: body.trim(), publishedAt: publishedAt ?? fallbackPublishedAt };
}

// 与 hunan-jyt 适配器同一套脱敏规则：公开正文里不留邮箱、手机号与联系人段落。
const PERSONAL_DATA_PATTERNS: readonly RegExp[] = [
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
  /(?:^|[^\d])1[3-9]\d{9}(?!\d)/g,
  /(?:联系人|联系方式|联系电话|简历投递)\s*[:：][^\n]{0,40}/g,
];
const REDACTED = "〔联系方式已隐去〕";

function redactPersonalData(text: string): string {
  let out = text;
  for (const pattern of PERSONAL_DATA_PATTERNS) out = out.replace(pattern, REDACTED);
  return out;
}

function resolveDefinition(sourceKey: string): CareerSourceDefinition {
  const definition = CAREER_SOURCE_DEFINITIONS.find((item) => item.source_key === sourceKey);
  if (definition === undefined) throw new ConfigError(`来源 ${sourceKey} 未在 CAREER_SOURCE_DEFINITIONS 中登记`);
  return definition;
}

function buildRequest(spec: GenericPolicySpec, url: string, signal: AbortSignal | undefined): PageRequest {
  return {
    url,
    method: "GET",
    headers: { accept: "text/html", "user-agent": GENERIC_POLICY_USER_AGENT },
    pageTimeoutMs: PAGE_TIMEOUT_MS,
    sourceKey: spec.sourceKey,
    ...(spec.tlsCurve === undefined ? {} : { tlsCurve: spec.tlsCurve }),
    ...(signal === undefined ? {} : { signal }),
  };
}

const GENERIC_DETAIL_FILENAMES = new Set(["index", "content", "default", "main", "article", "detail"]);

/**
 * 通用源的政策 ID：默认取 URL 末段；国资委（content.html）、辽宁教育厅（index.shtml）这类
 * 所有详情共用同一文件名的站点会全部撞成一个 ID，此时拼上父目录保证唯一。
 */
export function genericPolicyItemId(url: string): string {
  const parts = new URL(url).pathname.split("/").filter((part) => part.length > 0);
  const last = (parts.at(-1) ?? url).replace(/\.(s?html?|jhtml|shtml|jsp|do|aspx)$/i, "");
  if (!GENERIC_DETAIL_FILENAMES.has(last.toLowerCase())) return last;
  const parent = parts.at(-2);
  return parent === undefined ? last : `${parent}-${last}`;
}

function toPolicyRef(spec: GenericPolicySpec, item: GenericPolicyListItem, detail: GenericPolicyDetail): PolicyEvidenceRefV1 {
  if (detail.publishedAt === null) {
    throw new ParseFailedError(`政策 ${item.url} 缺少可解析的发布时间`, spec.sourceKey);
  }
  const body = redactPersonalData(detail.bodyRaw);
  return {
    policy_item_id: genericPolicyItemId(item.url),
    title: item.title,
    issuer: spec.issuer,
    published_at: detail.publishedAt,
    official_url: item.url,
    source_tier: "government_official",
    theme_ids: detectPolicyThemes(item.title, body, MAX_THEMES),
    evidence_excerpt: clean(body).slice(0, EXCERPT_LENGTH).trim(),
    body_text: body.trim(),
  };
}

export interface GenericPolicyAdapterOptions {
  readonly sleep?: (ms: number) => Promise<void>;
}

export function createGenericPolicyAdapter(
  transport: FetchTransport,
  spec: GenericPolicySpec,
  options: GenericPolicyAdapterOptions = {},
): PolicySourceAdapter {
  const definition = resolveDefinition(spec.sourceKey);
  const itemLimit = Math.max(1, Math.min(spec.maxItems ?? MAX_ITEMS, MAX_ITEMS));
  const pageLimit = Math.max(1, Math.min(spec.maxPages ?? MAX_PAGES, 6));
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  return {
    definition,
    async collect(signal?: AbortSignal): Promise<PolicyEvidenceRefV1[]> {
      const seen = new Set<string>();
      const items: GenericPolicyListItem[] = [];
      let pageUrl: string | null = spec.listUrl;
      let page = 1;
      while (pageUrl !== null && page <= pageLimit && items.length < itemLimit) {
        if (page > 1) await sleep(MIN_INTERVAL_MS);
        const url: string = pageUrl;
        const response = await transport.fetchPage(buildRequest(spec, url, signal));
        const html = response.body.toString("utf8");
        const parsed = parseGenericPolicyList(html, url, spec);
        if (parsed.length === 0) {
          if (page === 1) throw new EmptyResultError(`政策列表 ${url} 未解析出任何条目`, spec.sourceKey);
          break;
        }
        for (const item of parsed) {
          if (seen.has(item.url)) continue;
          seen.add(item.url);
          items.push(item);
          if (items.length >= itemLimit) break;
        }
        // 只按 spec 里显式声明的分页地址翻页：不少栏目的「下一页」指向资讯列表，自动跟随会混入非政策条目。
        pageUrl = spec.pageUrl?.(page + 1) ?? null;
        page += 1;
      }

      const targets = items.slice(0, itemLimit);
      const out: PolicyEvidenceRefV1[] = [];
      const skipped: string[] = [];
      for (const item of targets) {
        if (signal?.aborted === true) throw new DOMException("采集被取消", "AbortError");
        await sleep(MIN_INTERVAL_MS);
        try {
          const response = await transport.fetchPage(buildRequest(spec, item.url, signal));
          const detail = parseGenericPolicyDetail(response.body.toString("utf8"), item.url, spec, item.publishedAt);
          out.push(toPolicyRef(spec, item, detail));
        } catch (error) {
          skipped.push(`${item.url} ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      if (out.length === 0) {
        throw new ParseFailedError(
          `政策解析失败 0/${targets.length} 条：${skipped.slice(0, 3).join("; ")}`,
          spec.sourceKey,
        );
      }
      return out;
    },
  };
}
