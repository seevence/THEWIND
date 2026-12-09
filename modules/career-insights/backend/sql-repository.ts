import { sql, type Db } from "@aihot/backend/db";
import type {
  CareerObservationBatchV1,
  HomeSummaryV1,
  IngestResultV1,
  JobDetailResponseV1,
  JobDetailV1,
  JobFiltersV1,
  JobListItemV1,
  JobListResponseV1,
  ObservationPublicV1,
  SummaryResponseV1,
} from "../contracts/api.ts";
import type { DataOrigin, DegreeLevel, EmploymentType, RoleFamily, StudentFriendly } from "../contracts/index.ts";
import type { PolicyJobLinkFiltersV1, PolicyJobLinkListResponseV1 } from "../contracts/policy-job-links.ts";
import type {
  PolicyInferredLinkFiltersV1,
  PolicyInferredLinkListResponseV1,
} from "../contracts/policy-inferred-links.ts";
import type { PolicyEventStudyResponseV1 } from "../contracts/policy-event-study.ts";
import { SKILL_LABELS } from "../data/dictionaries.ts";
import { occupationAliasesForExactTerm } from "../data/occupation-vocabulary.ts";
import type {
  CareerBriefV1,
  CareerCatalogResponseV1,
  CareerDailyCommentResponseV1,
  CareerDailyResponseV1,
  CareerHotResponseV1,
  CareerSignalsResponseV1,
  JobAvailabilityResponseV1,
  JobAvailabilityStatus,
} from "../contracts/insights.ts";
import { loadCareerBrief } from "./brief.ts";
import { loadCareerDailyComment } from "./career-daily-comment.ts";
import { loadCareerDaily, loadCareerHot, type HotCompanyOptions } from "./career-analytics.ts";
import { loadCareerCatalog, type CareerCatalogOptions } from "./career-catalog.ts";
import { loadCareerSignals, type CareerSignalsOptions } from "./career-signals.ts";
import { DataUnavailableError } from "./errors.ts";
import { ingestBatch } from "./ingest.ts";
import { listPolicies, type PolicyFiltersV1, type PolicyListResponseV1 } from "./policy-read.ts";
import { listPolicyJobLinks } from "./policy-job-link-read.ts";
import { listPolicyInferredLinks } from "./policy-inferred-links-read.ts";
import { listPolicyEventStudies } from "./policy-event-study-read.ts";
import { resolveDataOrigin } from "./provenance.ts";
import { cachedByKey } from "@aihot/backend/lib/cache";
import type { CareerRepository } from "./repository.ts";
import { buildHomeSummary, buildSummary } from "./summary.ts";

const EPOCH_ISO = "1970-01-01T00:00:00.000Z";
const OBSERVATION_LIMIT = 20;
const EXCERPT_LIMIT = 500;
const NOTICE = "当前状态以最近一次成功观测为准；单次未采集到不代表职位已下架。";

// pg connection-level failures: the data is unavailable rather than this request being wrong.
const CONNECTION_ERROR_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "57P03", "53300"]);

const LIST_COLUMNS = sql`
  id, company_name, title, role_family, locations, employment_type, student_friendly,
  skills, published_at, first_seen_at, last_seen_at, official_url`;

const DETAIL_COLUMNS = sql`
  ${LIST_COLUMNS}, source_key, job_key, degree, degree_raw, experience_min_years,
  experience_max_years, experience_raw, skill_evidence, collector_version, data_origin`;

interface JobRow {
  id: string;
  company_name: string;
  title: string;
  role_family: RoleFamily;
  locations: string[] | null;
  employment_type: EmploymentType;
  student_friendly: StudentFriendly;
  skills: string[] | null;
  published_at: string | null;
  first_seen_at: Date;
  last_seen_at: Date;
  official_url: string;
  source_key: string;
  job_key: string;
  degree: DegreeLevel;
  degree_raw: string | null;
  experience_min_years: number | null;
  experience_max_years: number | null;
  experience_raw: string | null;
  skill_evidence: Array<{ skill_id: string; evidence_text: string }> | null;
  collector_version: string;
  data_origin: DataOrigin;
}

interface ObservationRow {
  id: number;
  observed_at: Date;
  content_hash: string;
  collector_version: string;
  source_url: string;
  raw_excerpt: string;
}

function iso(value: Date | null | undefined): string {
  return value === null || value === undefined ? EPOCH_ISO : new Date(value).toISOString();
}

function toListItem(row: JobRow): JobListItemV1 {
  return {
    id: String(row.id),
    company_name: row.company_name,
    title: row.title,
    role_family: row.role_family,
    locations: row.locations ?? [],
    employment_type: row.employment_type,
    student_friendly: row.student_friendly,
    skills: row.skills ?? [],
    published_at: row.published_at,
    first_seen_at: new Date(row.first_seen_at).toISOString(),
    last_seen_at: new Date(row.last_seen_at).toISOString(),
    official_url: row.official_url,
  };
}

function toDetail(row: JobRow): JobDetailV1 {
  return {
    ...toListItem(row),
    source_key: row.source_key,
    job_key: row.job_key,
    degree: row.degree,
    degree_raw: row.degree_raw,
    experience_min_years: row.experience_min_years,
    experience_max_years: row.experience_max_years,
    experience_raw: row.experience_raw,
    skill_evidence: row.skill_evidence ?? [],
    collector_version: row.collector_version,
  };
}

function toObservation(row: ObservationRow): ObservationPublicV1 {
  return {
    id: String(row.id),
    observed_at: new Date(row.observed_at).toISOString(),
    content_hash: row.content_hash,
    collector_version: row.collector_version,
    source_url: row.source_url,
    evidence_excerpt: row.raw_excerpt.slice(0, EXCERPT_LIMIT),
  };
}

/** ILIKE 的通配符与转义符本身要转义，否则关键词里的 % _ 会当通配符匹配到无关岗位。 */
function escapeLikePattern(keyword: string): string {
  return keyword.replace(/[\\%_]/g, (match) => `\\${match}`);
}

const CJK_TEXT = /[\u3400-\u9fff]/;

/**
 * 中文技能名 → 技能 ID。skills 列存的是稳定 ID（data_analysis），搜索框给的却是展示标签（数据分析），
 * 只按原文 ILIKE 找不到这类岗位。标签与关键词精确相等，或中文关键词是标签的一部分（机器 → 机器学习、
 * 微调 → 模型微调）时都算命中；纯 ASCII 关键词只认整词，避免 Java 误伤 JavaScript。
 */
function skillIdsForKeyword(keyword: string): string[] {
  const needle = keyword.toLowerCase();
  if (needle === "") return [];
  const partial = needle.length >= 2 && CJK_TEXT.test(needle);
  const ids = new Set<string>();
  for (const [id, label] of Object.entries(SKILL_LABELS)) {
    const normalized = label.toLowerCase();
    if (normalized === needle || (partial && normalized.includes(needle))) ids.add(id);
  }
  return [...ids];
}

/**
 * 关键词条件：把关键词按分隔符切成多个词，逐词 AND —— 每个词都要命中，任一词不命中就没有结果。
 *
 * 整串当一个子串匹配时，「电气 工程师」多一个空格就是 0 条；切词后它和「电气工程师」等价，
 * 而「电气 控制」这类复合写法也能命中「电气控制工程师」。分隔符只认真正的分隔符：`%` `_` `\`
 * 是字面量（见 escapeLikePattern），`+` `&` 属于词本身（C++、R&D），都不能切。
 */
const KEYWORD_SEPARATORS = /[\s\u3000、，,；;：:／/｜|（）()【】\[\]《》〈〉·～~]+/;
const MAX_KEYWORD_TOKENS = 6;
/** 单个 ASCII 字母/数字：多词查询里几乎都是切词切出来的碎片（A/B 的 A），单独当词只会命中全站。 */
const SINGLE_ASCII_CHAR = /^[A-Za-z0-9]$/;

export function keywordTokens(keyword: string): string[] {
  const parts: string[] = [];
  for (const part of keyword.split(KEYWORD_SEPARATORS)) {
    const token = part.trim();
    if (token !== "" && !parts.includes(token)) parts.push(token);
  }
  // 多词时丢掉单字符 ASCII 碎片：skills::text 里几乎每个技能 ID 都含 a/b，这种词只会把全站带进来。
  // 整句就是一个单字符（用户真的搜「C」）时保留原样。
  const meaningful = parts.length > 1 ? parts.filter((token) => !SINGLE_ASCII_CHAR.test(token)) : parts;
  // 只有分隔符的关键词（「、、」）没有可匹配的词：退回原句当一个词，结果是 0 条而不是全站。
  if (meaningful.length === 0) return [keyword.trim()];
  return meaningful.slice(0, MAX_KEYWORD_TOKENS);
}

/**
 * 一个词的标题匹配样式：词本身，加上职业词表里同一职业的其它写法（电气工程师 → 电力电子工程师、
 * 储能系统工程师…）。词表只做精确命中，避免泛词被扩成某个具体职业。
 */
function titlePatternsFor(token: string): string[] {
  return [token, ...occupationAliasesForExactTerm(token)].map((term) => `%${escapeLikePattern(term)}%`);
}

/**
 * 单个词的匹配条件：标题（含职业别名）、公司名、城市，以及技能。
 *
 * 技能反查只对「整句关键词」启用：技能列存 ID，中文标签（电气工程 / 数据分析）要反查才能命中，
 * 这是单词搜索的核心能力；但多词查询里技能不能顶替某一个词——否则「电气 工程师」中「电气」靠
 * electrical 技能就成立，会把这批岗位里所有「…工程师」都带进来（实测 3,300+ 条噪声）。
 */
function tokenCondition(token: string, allowSkill: boolean): ReturnType<typeof sql> {
  const pattern = `%${escapeLikePattern(token)}%`;
  const skillPatterns = allowSkill ? skillIdsForKeyword(token).map((id) => `%${escapeLikePattern(id)}%`) : [];
  return sql`(
    title ILIKE ANY(${titlePatternsFor(token)}::text[])
    OR company_name ILIKE ${pattern}
    OR locations::text ILIKE ${pattern}
    OR skills::text ILIKE ${pattern}
    OR skills::text ILIKE ANY(${skillPatterns}::text[])
  )`;
}

/**
 * 关键词同时匹配职位名、公司名、技能与城市；pg 的 ILIKE 对 ASCII 不区分大小写，中文按字面匹配。
 * 技能列存 ID，中文标签反查出的 ID 也一起匹配（参数化、按字面转义）。
 */
function keywordCondition(keyword: string): ReturnType<typeof sql> {
  const tokens = keywordTokens(keyword);
  if (tokens.length === 0) return sql``;
  const allowSkill = tokens.length === 1;
  const condition = tokens
    .map((token) => tokenCondition(token, allowSkill))
    .reduce((left, right) => sql`${left} AND ${right}`);
  return sql`AND (${condition})`;
}

/**
 * 带关键词时先排标题命中的，再按最近可见（last_seen_at）：「电气工程」这类词一半以上命中来自
 * 技能标签反查，不按标题命中优先排，第一页全是无关岗位。不带关键词时只按最近可见。
 */
function orderBy(filters: JobFiltersV1): ReturnType<typeof sql> {
  const patterns = filters.q === undefined ? [] : keywordTokens(filters.q).flatMap(titlePatternsFor);
  if (patterns.length === 0) return sql`last_seen_at DESC, id ASC`;
  return sql`(title ILIKE ANY(${patterns}::text[])) DESC, last_seen_at DESC, id ASC`;
}

function jobFilterCondition(filters: JobFiltersV1): ReturnType<typeof sql> {
  return sql`
    ${filters.role_family === undefined ? sql`` : sql`AND role_family = ${filters.role_family}`}
    ${filters.company === undefined ? sql`` : sql`AND company_name = ${filters.company}`}
    ${filters.city === undefined ? sql`` : sql`AND locations @> to_jsonb(ARRAY[${filters.city}::text])`}
    ${filters.employment_type === undefined ? sql`` : sql`AND employment_type = ${filters.employment_type}`}
    ${filters.student_friendly === undefined ? sql`` : sql`AND student_friendly = ${filters.student_friendly}`}
    ${filters.skill === undefined ? sql`` : sql`AND skills @> to_jsonb(ARRAY[${filters.skill}::text])`}
    ${filters.q === undefined ? sql`` : keywordCondition(filters.q)}
  `;
}

export class SqlCareerRepository implements CareerRepository {
  private readonly db: Db;
  /**
   * 读路径缓存（catalog / signals / summary / summary-home / daily），复用仓库的 cachedByKey：
   * freshMs 内直接返回，过期后先返回旧值并在后台刷新（stale-while-revalidate），超过 maxStaleMs 才等待。
   * maxStaleMs 取 2×TTL：正常情况下陈旧度只多一次刷新的时间，刷新持续失败时最多再顶一个 TTL，
   * 不让一次数据库故障把旧值无限期端给读者。
   * TTL 由 CAREER_READ_CACHE_TTL_MS 控制，缺省 0 = 关闭（测试默认关闭，避免同进程「先 seed 再读」拿到旧值）。
   */
  private readonly readCache: ((key: string) => Promise<unknown>) | null;

  constructor(db: Db = sql) {
    this.db = db;
    const ttl = Number(process.env.CAREER_READ_CACHE_TTL_MS);
    this.readCache = Number.isFinite(ttl) && ttl > 0
      ? cachedByKey<string, unknown>((key) => key, (key) => this.loadByKey(key), { freshMs: ttl, maxStaleMs: ttl * 2, maxKeys: 64 })
      : null;
  }

  /** 缓存键 → 实际查询：键里带参数，缓存层据此重建同一次读。 */
  private loadByKey(key: string): Promise<unknown> {
    const [kind, first, second] = key.split(":");
    switch (kind) {
      case "summary": return this.run(() => buildSummary(this.db));
      case "summary-home": return this.run(() => buildHomeSummary(this.db));
      case "daily": return this.run(() => loadCareerDaily(this.db));
      case "signals": return this.run(() => loadCareerSignals(this.db, { limit: Number(first), window_days: Number(second) }));
      case "catalog": return this.run(() => loadCareerCatalog(this.db, { limit: Number(first), window_days: Number(second) }));
      default: throw new Error(`unknown career read key: ${key}`);
    }
  }

  private cached<T>(key: string): Promise<T> {
    return (this.readCache === null ? this.loadByKey(key) : this.readCache(key)) as Promise<T>;
  }

  async summary(): Promise<SummaryResponseV1> {
    return this.cached<SummaryResponseV1>("summary");
  }

  async summaryHome(): Promise<HomeSummaryV1> {
    return this.cached<HomeSummaryV1>("summary-home");
  }

  async listJobs(filters: JobFiltersV1): Promise<JobListResponseV1> {
    return this.run(async () => {
      const condition = jobFilterCondition(filters);
      const { page, page_size: pageSize } = filters;
      const [rows, totals, latest] = await Promise.all([
        this.db<JobRow[]>`
          SELECT ${LIST_COLUMNS}
          FROM career_jobs
          WHERE TRUE ${condition}
          ORDER BY ${orderBy(filters)}
          LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
        this.db<{
          total: number;
          live_count: number;
          import_count: number;
          synthetic_count: number;
        }[]>`
          SELECT COUNT(*)::int AS total,
                 COUNT(*) FILTER (WHERE data_origin = 'live')::int AS live_count,
                 COUNT(*) FILTER (WHERE data_origin = 'verified_import')::int AS import_count,
                 COUNT(*) FILTER (WHERE data_origin = 'synthetic_fixture')::int AS synthetic_count
          FROM career_jobs
          WHERE TRUE ${condition}`,
        this.db<{ as_of: Date | null }[]>`
          SELECT MAX(last_seen_at) AS as_of
          FROM career_jobs`,
      ]);

      const total = totals[0];
      const dataOrigin = resolveDataOrigin({
        live: total?.live_count ?? 0,
        verified_import: total?.import_count ?? 0,
        synthetic_fixture: total?.synthetic_count ?? 0,
      });

      return {
        contract_version: "0.1",
        data_origin: dataOrigin,
        items: rows.map(toListItem),
        page,
        page_size: pageSize,
        total: total?.total ?? 0,
        as_of: iso(latest[0]?.as_of),
        filters,
      };
    });
  }

  async jobDetail(id: string): Promise<JobDetailResponseV1 | null> {
    return this.run(async () => {
      const rows = await this.db<JobRow[]>`
        SELECT ${DETAIL_COLUMNS}
        FROM career_jobs
        WHERE id = ${id}
        LIMIT 1`;
      const row = rows[0];
      if (row === undefined) return null;

      const observations = await this.db<ObservationRow[]>`
        SELECT id, observed_at, content_hash, collector_version, source_url, raw_excerpt
        FROM career_job_observations
        WHERE job_id = ${id}
        ORDER BY observed_at DESC, id DESC
        LIMIT ${OBSERVATION_LIMIT}`;

      const dataOrigin = resolveDataOrigin({
        live: row.data_origin === "live" ? 1 : 0,
        verified_import: row.data_origin === "verified_import" ? 1 : 0,
        synthetic_fixture: row.data_origin === "synthetic_fixture" ? 1 : 0,
      });

      return {
        contract_version: "0.1",
        data_origin: dataOrigin,
        job: toDetail(row),
        observations: observations.map(toObservation),
        notice: NOTICE,
      };
    });
  }

  /**
   * 收藏页的批量探测：只读 career_jobs 是否存在该行，和 jobDetail 的可见性条件一致；
   * 不返回岗位字段，未知 id 只记 missing。id 由 HTTP 层校验为 UUID，这里再按小写去重兜底。
   */
  async jobAvailability(ids: string[]): Promise<JobAvailabilityResponseV1> {
    return this.run(async () => {
      const unique = [...new Set(ids.map((id) => id.toLowerCase()))];
      const statuses: Record<string, JobAvailabilityStatus> = {};
      for (const id of unique) statuses[id] = "missing";
      if (unique.length > 0) {
        // 与 jobDetail 的 uuid 等值条件同一条路径，走主键索引；id 已由 HTTP 层校验为 UUID。
        const rows = await this.db<{ id: string }[]>`
          SELECT id::text AS id
          FROM career_jobs
          WHERE id = ANY(${unique}::uuid[])`;
        for (const row of rows) if (Object.hasOwn(statuses, row.id)) statuses[row.id] = "visible";
      }
      return { contract_version: "0.1", ids: statuses };
    });
  }

  async listPolicies(filters: PolicyFiltersV1): Promise<PolicyListResponseV1> {
    return this.run(() => listPolicies(this.db, filters));
  }

  async listPolicyJobLinks(filters: PolicyJobLinkFiltersV1): Promise<PolicyJobLinkListResponseV1> {
    return this.run(() => listPolicyJobLinks(this.db, filters));
  }

  async listPolicyInferredLinks(filters: PolicyInferredLinkFiltersV1): Promise<PolicyInferredLinkListResponseV1> {
    return this.run(() => listPolicyInferredLinks(this.db, filters));
  }

  async listPolicyEventStudies(): Promise<PolicyEventStudyResponseV1> {
    return this.run(() => listPolicyEventStudies(this.db));
  }

  async hotCompanies(options: HotCompanyOptions): Promise<CareerHotResponseV1> {
    return this.run(() => loadCareerHot(this.db, options));
  }

  async dailySummary(): Promise<CareerDailyResponseV1> {
    return this.cached<CareerDailyResponseV1>("daily");
  }

  async careerSignals(options: CareerSignalsOptions): Promise<CareerSignalsResponseV1> {
    return this.cached<CareerSignalsResponseV1>(`signals:${options.limit}:${options.window_days}`);
  }

  async careerCatalog(options: CareerCatalogOptions): Promise<CareerCatalogResponseV1> {
    return this.cached<CareerCatalogResponseV1>(`catalog:${options.limit}:${options.window_days}`);
  }

  async careerBrief(): Promise<CareerBriefV1 | null> {
    return this.run(() => loadCareerBrief(this.db));
  }

  async careerDailyComment(date: string): Promise<CareerDailyCommentResponseV1 | null> {
    return this.run(() => loadCareerDailyComment(this.db, date));
  }

  async writeBatch(batch: CareerObservationBatchV1): Promise<IngestResultV1> {
    return this.run(() => ingestBatch(this.db, batch));
  }

  private async run<T>(read: () => Promise<T>): Promise<T> {
    try {
      return await read();
    } catch (error) {
      const code = error instanceof Error ? (error as Error & { code?: unknown }).code : undefined;
      if (typeof code === "string" && CONNECTION_ERROR_CODES.has(code)) throw new DataUnavailableError();
      throw error;
    }
  }
}