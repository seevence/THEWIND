// 公司行业标签（后台可维护）：inferCompanyChains 的内置规则是兜底，career_company_industries 是
// 管理员对单家公司的显式覆盖。推断层优先读覆盖，没有才回落到内置规则；标签只影响推断层，不改证据链。
import type { Db } from "@aihot/backend/db";
import type { CareerAdminCompanyIndustryRow } from "../contracts/admin.ts";
import { inferCompanyChains } from "../data/company-industry.ts";
import { INDUSTRY_CHAINS, type IndustryChainId } from "../data/industry-chains.ts";
import { inTransaction } from "./transaction.ts";

const MAX_COMPANY_NAME_LENGTH = 200;
const MAX_CHAINS = 8;
const DEFAULT_LIST_LIMIT = 200;
const MAX_LIST_LIMIT = 500;

const CHAIN_IDS = new Set<string>(INDUSTRY_CHAINS.map((chain) => chain.chain_id));
const CHAIN_NAMES = new Map<string, string>(INDUSTRY_CHAINS.map((chain) => [chain.chain_id, chain.name]));

/** 参数校验失败：路由层把它转成 400，错误消息直接展示中文原因。 */
export class CompanyIndustryValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CompanyIndustryValidationError";
  }
}

/** 按 INDUSTRY_CHAINS 的固定顺序输出，保证后台覆盖与内置规则的链顺序一致、结果稳定。 */
function orderChains(ids: ReadonlySet<IndustryChainId>): IndustryChainId[] {
  return INDUSTRY_CHAINS.map((chain) => chain.chain_id).filter((chainId) => ids.has(chainId));
}

function validateCompanyName(value: unknown): string {
  if (typeof value !== "string") throw new CompanyIndustryValidationError("公司名必须是字符串。");
  const name = value.trim();
  if (name.length === 0) throw new CompanyIndustryValidationError("公司名不能为空。");
  if (name.length > MAX_COMPANY_NAME_LENGTH) {
    throw new CompanyIndustryValidationError(`公司名不能超过 ${MAX_COMPANY_NAME_LENGTH} 个字符。`);
  }
  return name;
}

function validateChains(value: unknown): IndustryChainId[] {
  if (!Array.isArray(value)) throw new CompanyIndustryValidationError("行业链必须是数组。");
  const ids = new Set<IndustryChainId>();
  for (const item of value) {
    if (typeof item !== "string" || !CHAIN_IDS.has(item)) {
      throw new CompanyIndustryValidationError(`未知的行业链：${String(item)}。`);
    }
    ids.add(item as IndustryChainId);
  }
  if (ids.size > MAX_CHAINS) throw new CompanyIndustryValidationError(`一家公司最多维护 ${MAX_CHAINS} 条行业链。`);
  return orderChains(ids);
}

function validateNote(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new CompanyIndustryValidationError("备注必须是字符串。");
  const note = value.trim();
  return note.length === 0 ? null : note;
}

function validateLimit(value: unknown): number {
  if (value === undefined) return DEFAULT_LIST_LIMIT;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > MAX_LIST_LIMIT) {
    throw new CompanyIndustryValidationError(`limit 必须在 1 到 ${MAX_LIST_LIMIT} 之间。`);
  }
  return value;
}

/** ILIKE 模式：把用户输入里的通配符转义成字面量（PostgreSQL 默认转义符是反斜杠）。 */
function likePattern(keyword: string): string {
  return `%${keyword.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

interface CompanyIndustryTagRow {
  company_name: string;
  chain_id: string;
  note: string | null;
  updated_at: Date | string | null;
}

interface CompanyIndustryListRow {
  company_name: string;
  job_count: number;
  chain_id: string | null;
  note: string | null;
  updated_at: Date | string | null;
}

/**
 * 推断层读取：公司名 → 后台维护的产业链列表。返回的 Map 以 trim 后的公司名为键，
 * 每家公司的链按 INDUSTRY_CHAINS 顺序输出。
 */
export async function loadCompanyIndustryOverrides(db: Db): Promise<Map<string, IndustryChainId[]>> {
  const rows = await db<CompanyIndustryTagRow[]>`
    SELECT company_name, chain_id, note, updated_at
    FROM career_company_industries
    ORDER BY company_name, chain_id`;

  const grouped = new Map<string, Set<IndustryChainId>>();
  for (const row of rows) {
    // 词典里已不存在的链不参与推断；不因为一条脏数据把整页推断打挂。
    if (!CHAIN_IDS.has(row.chain_id)) continue;
    const key = row.company_name.trim();
    if (key.length === 0) continue;
    const chains = grouped.get(key) ?? new Set<IndustryChainId>();
    chains.add(row.chain_id as IndustryChainId);
    grouped.set(key, chains);
  }

  const overrides = new Map<string, IndustryChainId[]>();
  for (const [companyName, chains] of grouped) overrides.set(companyName, orderChains(chains));
  return overrides;
}

export interface CompanyIndustryListOptions {
  /** 公司名模糊搜索（ILIKE）；空字符串等同不筛选。 */
  q?: string;
  /** 默认 200，最大 500。 */
  limit?: number;
}

/**
 * 后台列表：从 career_jobs 取 distinct 公司名与岗位数，LEFT JOIN 后台标签。
 * 有后台标签时 source=admin；否则用内置规则推断，命中 source=builtin，未命中 source=none。
 * 按岗位数倒序、同数按公司名升序。
 */
export async function listCompanyIndustryRows(
  db: Db,
  options: CompanyIndustryListOptions = {},
): Promise<CareerAdminCompanyIndustryRow[]> {
  const limit = validateLimit(options.limit);
  if (options.q !== undefined && typeof options.q !== "string") {
    throw new CompanyIndustryValidationError("q 必须是字符串。");
  }
  const keyword = (options.q ?? "").trim();
  const pattern = keyword.length === 0 ? null : likePattern(keyword);

  const rows = await db<CompanyIndustryListRow[]>`
    SELECT c.company_name, c.job_count, ci.chain_id, ci.note, ci.updated_at
    FROM (
      SELECT company_name, count(*)::int AS job_count
      FROM career_jobs
      WHERE (${pattern}::text IS NULL OR company_name ILIKE ${pattern})
      GROUP BY company_name
    ) c
    LEFT JOIN career_company_industries ci ON ci.company_name = btrim(c.company_name)
    ORDER BY c.job_count DESC, c.company_name ASC
    LIMIT ${limit}`;

  const grouped = new Map<string, {
    job_count: number;
    chains: Set<IndustryChainId>;
    hasAdminTags: boolean;
    note: string | null;
    updated_at: string | null;
  }>();

  for (const row of rows) {
    let company = grouped.get(row.company_name);
    if (company === undefined) {
      company = {
        job_count: row.job_count,
        chains: new Set<IndustryChainId>(),
        hasAdminTags: false,
        note: null,
        updated_at: null,
      };
      grouped.set(row.company_name, company);
    }
    if (row.chain_id === null) continue;
    company.hasAdminTags = true;
    if (CHAIN_IDS.has(row.chain_id)) company.chains.add(row.chain_id as IndustryChainId);
    if (company.note === null && row.note !== null) company.note = row.note;
    if (company.updated_at === null && row.updated_at !== null) {
      company.updated_at = new Date(row.updated_at).toISOString();
    }
  }

  return [...grouped].map(([companyName, company]) => {
    const adminChains = orderChains(company.chains);
    if (company.hasAdminTags) {
      return {
        company_name: companyName,
        job_count: company.job_count,
        chains: adminChains.map((chainId) => ({ chain_id: chainId, chain_name: CHAIN_NAMES.get(chainId) ?? chainId })),
        source: "admin" as const,
        note: company.note,
        updated_at: company.updated_at,
      };
    }
    const builtinChains = inferCompanyChains(companyName);
    return {
      company_name: companyName,
      job_count: company.job_count,
      chains: builtinChains.map((chainId) => ({ chain_id: chainId, chain_name: CHAIN_NAMES.get(chainId) ?? chainId })),
      source: builtinChains.length > 0 ? ("builtin" as const) : ("none" as const),
      note: null,
      updated_at: null,
    };
  });
}

export interface CompanyIndustryReplacement {
  company_name: string;
  chains: IndustryChainId[];
}

/**
 * 覆盖一家公司的行业标签：事务内先删旧标签再写入。chains 为空时只删，等价于回落到内置规则。
 * 公司名 trim 后必须非空且 ≤200；链必须是词典里的合法 id，去重后最多 8 条。
 */
export async function replaceCompanyIndustryTags(
  db: Db,
  companyName: string,
  chains: readonly string[],
  note: string | null = null,
): Promise<CompanyIndustryReplacement> {
  const name = validateCompanyName(companyName);
  const chainIds = validateChains(chains);
  const noteValue = validateNote(note);

  await inTransaction(db, async (tx) => {
    await tx`DELETE FROM career_company_industries WHERE company_name = ${name}`;
    for (const chainId of chainIds) {
      await tx`
        INSERT INTO career_company_industries (company_name, chain_id, note, source)
        VALUES (${name}, ${chainId}, ${noteValue}, 'admin')`;
    }
  });

  return { company_name: name, chains: chainIds };
}

/** 删除后台覆盖，回落内置规则。 */
export async function deleteCompanyIndustryTags(
  db: Db,
  companyName: string,
): Promise<{ company_name: string; deleted: number }> {
  const name = validateCompanyName(companyName);
  const rows = await db<{ chain_id: string }[]>`
    DELETE FROM career_company_industries
    WHERE company_name = ${name}
    RETURNING chain_id`;
  return { company_name: name, deleted: rows.length };
}
