// 一次性回填：用现有技能词典（SKILL_ALIASES）对技术岗 JD 做确定性扫描，补齐 skills。
// 不调用任何模型 API。只处理技术候选行，且只覆盖 skills 为空的行。
// node scripts/backfill-skills-rules.ts                 默认 dry-run，只统计与抽样
// node scripts/backfill-skills-rules.ts --apply         每 200 行一个事务写库
// node scripts/backfill-skills-rules.ts --limit 200     只处理前 N 行候选
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import postgres, { type JSONValue } from "postgres";
import { SKILL_ALIASES } from "../modules/career-insights/data/dictionaries.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const NORMALIZER_VERSION = "normalizer/rules-backfill-0.1";
const MAX_SKILLS = 8;
const BATCH_SIZE = 200;
const SAMPLE_SIZE = 10;

interface CandidateRow {
  id: string;
  title: string;
  raw_text: string;
}

interface AliasPattern {
  alias: string;
  skillId: string;
  regex: RegExp;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildPatterns(): AliasPattern[] {
  return Object.entries(SKILL_ALIASES)
    .sort((a, b) => b[0].length - a[0].length)
    .map(([alias, skillId]) => {
      const escaped = escapeRegex(alias.toLowerCase());
      // 含 ASCII 字母/数字的别名需要词边界，避免 java 命中 javascript；
      // 纯中文别名没有空格分词，直接子串匹配。
      const regex = /[a-z0-9]/.test(alias)
        ? new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, "i")
        : new RegExp(escaped, "i");
      return { alias: alias.toLowerCase(), skillId, regex };
    });
}

const PATTERNS = buildPatterns();

/** 按别名长度降序匹配，长别名优先命中更具体的技能。 */
export function extractSkills(text: string): string[] {
  const skills: string[] = [];
  const seen = new Set<string>();
  for (const pattern of PATTERNS) {
    if (skills.length >= MAX_SKILLS) break;
    if (seen.has(pattern.skillId)) continue;
    if (pattern.regex.test(text)) {
      seen.add(pattern.skillId);
      skills.push(pattern.skillId);
    }
  }
  return skills;
}

function loadDatabaseUrl(): string {
  const fromEnv = process.env.DATABASE_URL?.trim();
  if (fromEnv !== undefined && fromEnv !== "") return fromEnv;
  const envFile = path.join(REPO_ROOT, ".env");
  if (!existsSync(envFile)) {
    throw new Error(`未设置 DATABASE_URL，且找不到 ${envFile}；请在 .env 里配置 DATABASE_URL。`);
  }
  const parsed = parseEnv(readFileSync(envFile, "utf8"));
  const fromFile = parsed.DATABASE_URL?.trim();
  if (fromFile === undefined || fromFile === "") {
    throw new Error(`${envFile} 中没有 DATABASE_URL。`);
  }
  return fromFile;
}

function parseLimit(argv: string[]): number | null {
  const index = argv.indexOf("--limit");
  if (index === -1) return null;
  const raw = argv[index + 1];
  const value = raw === undefined ? Number.NaN : Number.parseInt(raw, 10);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`--limit 需要正整数，收到: ${raw ?? "(缺省)"}`);
  }
  return value;
}

async function main(): Promise<void> {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log("用法: node scripts/backfill-skills-rules.ts [--apply] [--limit N]");
    console.log("  默认 dry-run：只统计候选、命中、技能分布与样本，不写库。");
    console.log("  --apply：每 200 行一个事务写回 skills 与 normalizer_version。");
    console.log("  --limit N：最多处理 N 行候选。");
    return;
  }
  const apply = process.argv.includes("--apply");
  const limit = parseLimit(process.argv);
  const sql = postgres(loadDatabaseUrl(), { max: 2, connect_timeout: 10, onnotice: () => {} });

  try {
    const rows = await sql<CandidateRow[]>`
      SELECT id, title, raw_text FROM career_jobs
      WHERE (skills IS NULL OR jsonb_array_length(skills) = 0)
        AND (
          title ~* '(工程师|开发|算法|嵌入式|电气|电子|机械|测试|运维|数据|Java|Python|C|前端|后端|质量|工艺|自动化|PLC|BMS|电源|结构|研发|实验|检测|化学|生物|配方)'
          OR raw_text ~* '(Python|Java|C\\+\\+|SQL|算法|嵌入式|电气|电子|机械|自动化|PLC|BMS|电源|结构|测试|运维|数据分析|配方|实验|检测|化学|生物)'
        )
        AND title !~* '(销售|商务|客服|HR|人力资源|财务|会计|行政|市场|品牌|采购|店长|导购|运营专员|运营经理|招商|BD|客户经理|帮厨|保洁)'
      ORDER BY id
      ${limit === null ? sql`` : sql`LIMIT ${limit}`}`;

    const hits: Array<{ row: CandidateRow; skills: string[] }> = [];
    const distribution = new Map<string, number>();
    const samples: Array<[string, string[]]> = [];

    for (const row of rows) {
      const skills = extractSkills(`${row.title}\n${row.raw_text}`);
      if (skills.length === 0) continue;
      hits.push({ row, skills });
      for (const skill of skills) distribution.set(skill, (distribution.get(skill) ?? 0) + 1);
      if (samples.length < SAMPLE_SIZE) samples.push([row.title, skills]);
    }

    console.log(`处理模式: ${apply ? "apply" : "dry-run"}${limit === null ? "（全量）" : `（limit=${limit}）`}`);
    console.log(`候选数: ${rows.length}`);
    console.log(`命中行数: ${hits.length}`);
    console.log(`未命中行数: ${rows.length - hits.length}`);
    console.log(`新增技能行数: ${hits.length}`);
    console.log("\n样本（title → skills）:");
    for (const [title, skills] of samples) console.log(`  ${title} → ${skills.join(", ")}`);

    const top = [...distribution.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20);
    console.log("\n技能分布 Top20:");
    for (const [skill, count] of top) console.log(`  ${skill}: ${count}`);

    if (!apply) {
      console.log("\n未传 --apply，dry-run 结束，未写库。");
      return;
    }

    let written = 0;
    for (let offset = 0; offset < hits.length; offset += BATCH_SIZE) {
      const chunk = hits.slice(offset, offset + BATCH_SIZE);
      await sql.begin(async (tx) => {
        for (const item of chunk) {
          const updated = await tx`
            UPDATE career_jobs
            SET skills = ${tx.json(item.skills as JSONValue)}::jsonb,
                normalizer_version = ${NORMALIZER_VERSION},
                updated_at = now()
            WHERE id = ${item.row.id}
              AND (skills IS NULL OR jsonb_array_length(skills) = 0)
            RETURNING id`;
          written += updated.length;
        }
      });
    }
    console.log(`\n已提交 ${hits.length} 行（实际更新 ${written} 行）。`);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

if (import.meta.main) await main();