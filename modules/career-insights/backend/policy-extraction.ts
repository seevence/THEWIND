import { sql as postgresSql, type Db } from "@aihot/backend/db";
import type { JSONValue } from "postgres";
import {
  POLICY_EXTRACTION_SCHEMA_VERSION,
  type PolicyExtractionV1,
  type PolicyIndustryLinkV1,
  type PolicyInstrumentType,
  type PolicyInstrumentV1,
  type PolicyOccupationLinkV1,
} from "../contracts/policy-extraction.ts";
import {
  formatIndustryVocabularyForPrompt,
  resolveIndustryVocabulary,
} from "../data/industry-vocabulary.ts";
import { INDUSTRY_CHAINS, matchIndustryChain } from "../data/industry-chains.ts";
import {
  formatOccupationVocabularyForPrompt,
  resolveOccupationVocabulary,
} from "../data/occupation-vocabulary.ts";
import type { PolicySourceTier } from "./policy-repository.ts";

export const POLICY_EXTRACTION_PROMPT_VERSION = "policy-extraction/3";
export const POLICY_EXTRACTION_PURPOSE = "policy-extract";

const MAX_PROMPT_BODY_CHARS = 20_000;
const MAX_INDUSTRIES = 8;
const MAX_OCCUPATIONS = 12;
const MAX_INSTRUMENTS = 6;
const MAX_LIMITATIONS = 5;
const MAX_TEXT_CHARS = 200;

const INSTRUMENT_TYPES: readonly PolicyInstrumentType[] = [
  "subsidy",
  "tax",
  "planning",
  "standard",
  "talent",
  "procurement",
  "finance",
  "other",
];

export interface PolicyExtractionInputV1 {
  policy_item_id: string;
  title: string;
  issuer: string;
  published_at: string | null;
  source_tier: PolicySourceTier;
  body_text: string;
}

export interface PolicyExtractionCaller {
  (input: {
    subject: string;
    system: string;
    user: string;
    purpose: string;
  }): Promise<{ draft: unknown; model?: string; receipt_id?: number }>;
}

export class PolicyExtractionValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PolicyExtractionValidationError";
  }
}

function normalizedForQuote(text: string): string {
  return text.replace(/\s+/g, "").trim();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, field: string, max = MAX_TEXT_CHARS): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new PolicyExtractionValidationError(`${field} must be a non-empty string`);
  }
  return value.trim().slice(0, max);
}

function optionalText(value: unknown, field: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") {
    throw new PolicyExtractionValidationError(`${field} must be a string or null`);
  }
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed.slice(0, MAX_TEXT_CHARS);
}

function optionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value !== "boolean") {
    throw new PolicyExtractionValidationError(`${field} must be a boolean or null`);
  }
  return value;
}

function confidence(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new PolicyExtractionValidationError(`${field} must be a number between 0 and 1`);
  }
  return Math.round(value * 1000) / 1000;
}

function evidenceQuote(value: unknown, field: string, bodyText: string): string {
  const quote = text(value, `${field}.evidence_quote`, 500);
  if (!normalizedForQuote(bodyText).includes(normalizedForQuote(quote))) {
    throw new PolicyExtractionValidationError(`${field}.evidence_quote is not present in policy body`);
  }
  return quote;
}

function parseIndustry(value: unknown, index: number, bodyText: string): PolicyIndustryLinkV1 {
  if (!isRecord(value)) throw new PolicyExtractionValidationError(`industries[${index}] must be an object`);
  const rawName = text(value["industry_name"], `industries[${index}].industry_name`);
  const modelCode = optionalText(value["industry_code"], `industries[${index}].industry_code`);
  const resolved = resolveIndustryVocabulary(rawName);
  const isPrimary = optionalBoolean(value["is_primary"], `industries[${index}].is_primary`);
  const rawChainNode = optionalText(value["chain_node"], `industries[${index}].chain_node`);
  // 模型常把 chain_node 写成自由描述（“电源侧、电网侧应用及装备制造”）。能归一到词典节点时
  // 统一写成标准节点名，否则保留原文；不归一化的话政策永远停在链级，拿不到节点证据分。
  const chainNodeMatch = rawChainNode === null
    ? undefined
    : matchIndustryChain(rawChainNode).find((match) => match.node_id !== null);
  return {
    // 命中受控词表时以词表代码为准，避免模型自带代码与名称不一致。
    industry_code: resolved?.industry_code ?? modelCode,
    industry_name: resolved?.industry_name ?? rawName,
    chain_node: chainNodeMatch?.node_name ?? rawChainNode,
    confidence: confidence(value["confidence"], `industries[${index}].confidence`),
    evidence_quote: evidenceQuote(value["evidence_quote"], `industries[${index}]`, bodyText),
    ...(isPrimary === undefined ? {} : { is_primary: isPrimary }),
  };
}

function parseOccupation(value: unknown, index: number, bodyText: string): PolicyOccupationLinkV1 {
  if (!isRecord(value)) throw new PolicyExtractionValidationError(`occupations[${index}] must be an object`);
  const rawName = text(value["occupation_name"], `occupations[${index}].occupation_name`);
  const modelCode = optionalText(value["occupation_code"], `occupations[${index}].occupation_code`);
  const modelRoleFamily = optionalText(value["role_family"], `occupations[${index}].role_family`);
  const resolved = resolveOccupationVocabulary(rawName);
  const isPrimary = optionalBoolean(value["is_primary"], `occupations[${index}].is_primary`);
  return {
    occupation_code: resolved?.occupation_code ?? modelCode,
    // 保留模型给出的具体岗位名称（如“储能系统工程师”），编码负责归一。
    occupation_name: rawName,
    role_family: modelRoleFamily ?? resolved?.occupation_name ?? null,
    confidence: confidence(value["confidence"], `occupations[${index}].confidence`),
    evidence_quote: evidenceQuote(value["evidence_quote"], `occupations[${index}]`, bodyText),
    ...(isPrimary === undefined ? {} : { is_primary: isPrimary }),
  };
}

function parseInstrument(value: unknown, index: number, bodyText: string): PolicyInstrumentV1 {
  if (!isRecord(value)) throw new PolicyExtractionValidationError(`instruments[${index}] must be an object`);
  const type = text(value["type"], `instruments[${index}].type`) as PolicyInstrumentType;
  if (!INSTRUMENT_TYPES.includes(type)) {
    throw new PolicyExtractionValidationError(`instruments[${index}].type is not supported`);
  }
  return {
    type,
    description: text(value["description"], `instruments[${index}].description`, 300),
    effective_date: optionalText(value["effective_date"], `instruments[${index}].effective_date`),
    strength: optionalText(value["strength"], `instruments[${index}].strength`),
    evidence_quote: evidenceQuote(value["evidence_quote"], `instruments[${index}]`, bodyText),
  };
}

function parseArray(value: unknown, field: string): unknown[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new PolicyExtractionValidationError(`${field} must be an array`);
  return value;
}

/** 去掉模型常见的 ```json 包裹，只接受一个 JSON 对象。 */
function parseJsonObject(raw: string): Record<string, unknown> {
  const trimmed = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new PolicyExtractionValidationError("model response is not valid JSON");
  }
  if (!isRecord(parsed)) throw new PolicyExtractionValidationError("model response must be a JSON object");
  return parsed;
}

export interface PolicyExtractionParseOptions {
  model_version?: string;
  now?: () => Date;
}

/**
 * 校验并组装抽取结果：任何一条判断缺少原文证据句都会被拒绝，而不是静默丢弃，
 * 便于批量任务把失败归因到具体政策并重试。
 */
export function parsePolicyExtraction(
  raw: string,
  input: PolicyExtractionInputV1,
  options: PolicyExtractionParseOptions = {},
): PolicyExtractionV1 {
  const parsed = parseJsonObject(raw);
  const industries = parseArray(parsed["industries"], "industries").map((item, index) =>
    parseIndustry(item, index, input.body_text),
  );
  const occupations = parseArray(parsed["occupations"], "occupations").map((item, index) =>
    parseOccupation(item, index, input.body_text),
  );
  const instruments = parseArray(parsed["instruments"], "instruments").map((item, index) =>
    parseInstrument(item, index, input.body_text),
  );

  const seenIndustries = new Set<string>();
  const uniqueIndustries = industries.filter((item) => {
    const key = `${item.industry_name}\n${item.chain_node ?? ""}`;
    if (seenIndustries.has(key)) return false;
    seenIndustries.add(key);
    return true;
  });
  const seenOccupations = new Set<string>();
  const uniqueOccupations = occupations.filter((item) => {
    const key = item.occupation_name;
    if (seenOccupations.has(key)) return false;
    seenOccupations.add(key);
    return true;
  });
  const seenInstruments = new Set<string>();
  const uniqueInstruments = instruments.filter((item) => {
    const key = `${item.type}\n${item.description}`;
    if (seenInstruments.has(key)) return false;
    seenInstruments.add(key);
    return true;
  });

  const limitations = parseArray(parsed["limitations"], "limitations")
    .slice(0, MAX_LIMITATIONS)
    .map((item, index) => text(item, `limitations[${index}]`, MAX_TEXT_CHARS));

  return {
    schema_version: POLICY_EXTRACTION_SCHEMA_VERSION,
    policy_item_id: input.policy_item_id,
    policy_title: input.title,
    model_version: options.model_version ?? "unknown",
    prompt_version: POLICY_EXTRACTION_PROMPT_VERSION,
    extracted_at: (options.now ?? (() => new Date()))().toISOString(),
    industries: uniqueIndustries.slice(0, MAX_INDUSTRIES),
    occupations: uniqueOccupations.slice(0, MAX_OCCUPATIONS),
    instruments: uniqueInstruments.slice(0, MAX_INSTRUMENTS),
    overall_confidence: confidence(parsed["overall_confidence"], "overall_confidence"),
    limitations,
  };
}

/** 拼给模型的节点清单：链名 + 该链下可用的标准节点名。 */
function formatIndustryChainNodesForPrompt(): string {
  return INDUSTRY_CHAINS
    .map((chain) => `${chain.name}：${chain.nodes.map((node) => node.name).join("、")}`)
    .join("\n");
}

export function buildPolicyExtractionPrompt(input: PolicyExtractionInputV1): {
  system: string;
  user: string;
} {
  const body =
    input.body_text.length > MAX_PROMPT_BODY_CHARS
      ? input.body_text.slice(0, MAX_PROMPT_BODY_CHARS)
      : input.body_text;
  const truncated = input.body_text.length > MAX_PROMPT_BODY_CHARS;
  const system = [
    "你是政策研究员。任务：从中国政策原文中抽取“政策工具、目标行业、目标职业/岗位方向”，供就业趋势分析使用。",
    "只依据给定原文，不补充外部知识，不猜测，不评价政策好坏。",
    "每条判断必须附 evidence_quote，且必须是原文中逐字出现的一句话或短语；找不到原文依据就不要输出该条。",
    "industries 表示政策直接支持/规范的行业及其产业链环节；occupations 表示政策直接提及或明确指向的职业/岗位方向。",
    "industry_name 优先保留政策原文中的具体产业方向（如高端制造、人工智能、生物医药、具身智能、低空经济、商业航天）；与下方受控行业词表同义时使用规范名并填 industry_code，不要把具体方向改写成“制造业”“卫生和社会工作”等宽泛门类；不在词表内时保留原文行业名、industry_code 填 null，禁止编造代码。",
    "occupation_name 必须优先使用下方受控职业词表；能匹配时填对应 occupation_code，不能匹配时 occupation_code 填 null。",
    "is_primary 表示该行业/职业是否为政策直接支持、规范或发展的对象；因技术融合、应用场景、金融支持、监管对象等顺带提及的填 false。",
    "受控行业词表（industry_code  规范名）：",
    formatIndustryVocabularyForPrompt(),
    "受控产业链节点清单（必须优先使用清单中的 node_name 填写 chain_node；对不上就填 null，不要自造环节名）：",
    formatIndustryChainNodesForPrompt(),
    "受控职业词表（occupation_code  规范名）：",
    formatOccupationVocabularyForPrompt(),
    "instrument.type 只能取 subsidy、tax、planning、standard、talent、procurement、finance、other。",
    "confidence 是 0 到 1 的自评，仅表示文本证据强度，不代表因果或统计显著性。",
    "只输出一个 JSON 对象，不要输出 Markdown、解释或多余文字。",
  ].join("\n");
  const user = [
    `政策标题：${input.title}`,
    `发布机构：${input.issuer}`,
    `发布日期：${input.published_at ?? "未标注"}`,
    truncated ? "正文（超长，仅提供前 20000 字）：" : "正文：",
    body,
    "输出 JSON 结构：",
    JSON.stringify(
      {
        industries: [
          {
            industry_code: null,
            industry_name: "行业名称",
            chain_node: "产业链环节或 null",
            is_primary: true,
            confidence: 0.8,
            evidence_quote: "原文证据句",
          },
        ],
        occupations: [
          {
            occupation_code: null,
            occupation_name: "职业/岗位方向",
            role_family: "岗位方向或 null",
            is_primary: true,
            confidence: 0.8,
            evidence_quote: "原文证据句",
          },
        ],
        instruments: [
          {
            type: "planning",
            description: "政策工具说明",
            effective_date: "YYYY-MM-DD 或 null",
            strength: "力度或 null",
            evidence_quote: "原文证据句",
          },
        ],
        overall_confidence: 0.8,
        limitations: ["模型自述的抽取局限"],
      },
      null,
      2,
    ),
  ].join("\n");
  return { system, user };
}

export async function extractPolicyStructure(
  input: PolicyExtractionInputV1,
  callLlm: PolicyExtractionCaller,
  options: PolicyExtractionParseOptions & { purpose?: string } = {},
): Promise<PolicyExtractionV1> {
  const prompt = buildPolicyExtractionPrompt(input);
  const result = await callLlm({
    subject: input.policy_item_id,
    system: prompt.system,
    user: prompt.user,
    purpose: options.purpose ?? POLICY_EXTRACTION_PURPOSE,
  });
  const raw = typeof result.draft === "string" ? result.draft : JSON.stringify(result.draft);
  return parsePolicyExtraction(raw, input, {
    ...(result.model === undefined ? {} : { model_version: result.model }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });
}

interface PolicyExtractionRow {
  policy_item_id: string;
  title: string;
  issuer: string;
  published_at: Date | string | null;
  source_tier: PolicySourceTier;
  body_text: string;
}

function toExtractionInput(row: PolicyExtractionRow): PolicyExtractionInputV1 {
  return {
    policy_item_id: row.policy_item_id,
    title: row.title,
    issuer: row.issuer,
    published_at:
      row.published_at === null
        ? null
        : typeof row.published_at === "string"
          ? row.published_at.slice(0, 10)
          : new Date(row.published_at).toISOString().slice(0, 10),
    source_tier: row.source_tier,
    body_text: row.body_text,
  };
}

export async function listPoliciesForExtraction(
  db: Db,
  limit = 50,
): Promise<PolicyExtractionInputV1[]> {
  const rows = await db<PolicyExtractionRow[]>`
    SELECT policy_item_id, title, issuer, published_at, source_tier, body_text
    FROM career_policies
    WHERE body_text <> '' AND published_at IS NOT NULL
    ORDER BY published_at DESC, policy_item_id ASC
    LIMIT ${Math.min(Math.max(limit, 0), 500)}`;
  return rows.map(toExtractionInput);
}

/**
 * 定向回填指定政策：新增重点政策（如国家规划）常常排在 published_at 榜单中段，
 * 按 limit 顺序回填会先抽到大量低价值条目；这里按 policy_item_id 精确取，不做数量截断。
 */
export async function listPoliciesForExtractionByIds(
  db: Db,
  policyIds: readonly string[],
): Promise<PolicyExtractionInputV1[]> {
  const ids = [...new Set(policyIds.map((id) => id.trim()).filter((id) => id.length > 0))];
  if (ids.length === 0) return [];
  const rows = await db<PolicyExtractionRow[]>`
    SELECT policy_item_id, title, issuer, published_at, source_tier, body_text
    FROM career_policies
    WHERE policy_item_id IN ${db(ids)} AND body_text <> '' AND published_at IS NOT NULL
    ORDER BY published_at DESC, policy_item_id ASC`;
  return rows.map(toExtractionInput);
}

export async function savePolicyExtraction(db: Db, extraction: PolicyExtractionV1): Promise<void> {
  await db`
    INSERT INTO career_policy_extractions (
      policy_item_id, policy_title, extraction, model_version, prompt_version,
      confidence, extracted_at
    ) VALUES (
      ${extraction.policy_item_id}, ${extraction.policy_title},
      ${postgresSql.json(extraction as unknown as JSONValue)}::jsonb, ${extraction.model_version},
      ${extraction.prompt_version}, ${extraction.overall_confidence},
      ${extraction.extracted_at}::timestamptz
    )
    ON CONFLICT (policy_item_id) DO UPDATE SET
      policy_title = EXCLUDED.policy_title,
      extraction = EXCLUDED.extraction,
      model_version = EXCLUDED.model_version,
      prompt_version = EXCLUDED.prompt_version,
      confidence = EXCLUDED.confidence,
      extracted_at = EXCLUDED.extracted_at,
      updated_at = now()`;
}

export async function listPolicyExtractions(
  db: Db,
  limit = 50,
): Promise<PolicyExtractionV1[]> {
  const rows = await db<{ extraction: PolicyExtractionV1 }[]>`
    SELECT extraction
    FROM career_policy_extractions
    ORDER BY extracted_at DESC, policy_item_id ASC
    LIMIT ${Math.min(Math.max(limit, 0), 500)}`;
  return rows.map((row) => row.extraction);
}
