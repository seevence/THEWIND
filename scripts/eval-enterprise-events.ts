// 企业级采纳事件 P0.5：用人工事件库 + 现有岗位数据做一次事件研究，
// 判断「量产/订单/融资/产线投产」这类事件是否值得作为趋势因子。
// 只做本地分析，不建产品表、不改产品代码路径。
// node scripts/eval-enterprise-events.ts          打印事件窗口指标与汇总，并写报告
// node scripts/eval-enterprise-events.ts --json   只输出单行 JSON 汇总
// node scripts/eval-enterprise-events.ts --fixture <path> 指定事件库
// node scripts/eval-enterprise-events.ts --out <path>    指定报告路径
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const DEFAULT_FIXTURE = "scripts/p0-enterprise-events.json";
const DEFAULT_OUT = "report/enterprise-event-p0.5.json";
const PRE_MONTHS = [-3, -2, -1] as const;
const POST_MONTHS = [0, 1, 2] as const;
const MIN_WINDOW_JOBS = 10;
const PLACEBO_SHIFTS = [-4, -3, -2, -1, 1, 2, 3, 4] as const;
const TRACKED_SKILLS = [
  "python", "cpp", "algorithms", "data_analysis", "large_language_models",
  "mcu", "simulation", "electronics", "automation", "testing",
] as const;

interface EventDef {
  id: string;
  title: string;
  event_month: string;
  event_type: "line_ramp" | "mass_production" | "financing" | "order";
  company: string;
  company_aliases: string[];
  sector: string;
  target_role_families: string[];
  source_note: string;
}

interface JobRow {
  id: string;
  company_name: string;
  role_family: string;
  skills: string[] | null;
  published_at: string;
}

interface MonthAgg {
  total: number;
  roles: Map<string, number>;
  skillJobs: Map<string, number>;
  roleSkillJobs: Map<string, Map<string, number>>;
}

interface EventResult {
  id: string;
  title: string;
  event_month: string;
  event_type: string;
  sector: string;
  target_role_families: string[];
  company: string;
  company_covered: boolean;
  company_pre_jobs: number;
  company_post_jobs: number;
  company_share_delta_pp: number | null;
  company_usable: boolean;
  pre_target_jobs: number;
  post_target_jobs: number;
  target_share_pre: number | null;
  target_share_post: number | null;
  target_share_delta_pp: number | null;
  usable: boolean;
}

interface SkillResult {
  skill: string;
  mean_did_pp: number | null;
  positive_events: number;
  usable_events: number;
  placebo_p: number | null;
}

interface Summary {
  generated_at: string;
  data: {
    job_rows: number;
    months_covered: number;
    range: string;
    covered_companies: number;
    fixture: string;
  };
  events: EventResult[];
  summary: {
    total_events: number;
    usable_events: number;
    company_covered_events: number;
    company_usable_events: number;
    mean_target_share_delta_pp: number | null;
    target_placebo_p: number | null;
    by_type: Array<{ event_type: string; events: number; usable: number; mean_delta_pp: number | null }>;
    skills: SkillResult[];
    verdict: "insufficient_sample" | "not_validated" | "weak_signal" | "validated";
    limitations: string[];
  };
}

function loadDotEnvIfPresent(): void {
  const file = path.join(REPO_ROOT, ".env");
  if (!existsSync(file)) return;
  for (const [key, value] of Object.entries(parseEnv(readFileSync(file, "utf8")))) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

function monthOf(publishedAt: string): string | null {
  const match = /^(20[0-9]{2})-(0[1-9]|1[0-2])/.exec(publishedAt);
  return match === null ? null : `${match[1]}-${match[2]}`;
}

function addMonths(month: string, delta: number): string {
  const [yearText, monthText] = month.split("-");
  const total = Number(yearText) * 12 + (Number(monthText) - 1) + delta;
  const year = Math.floor(total / 12);
  const monthNumber = (total % 12) + 1;
  return `${year}-${String(monthNumber).padStart(2, "0")}`;
}

function mean(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function percentileP(actual: number, placeboValues: readonly number[]): number | null {
  if (placeboValues.length === 0) return null;
  const extreme = placeboValues.filter((value) => Math.abs(value) >= Math.abs(actual)).length;
  return (extreme + 1) / (placeboValues.length + 1);
}

function eventWindowDelta(months: Map<string, MonthAgg>, eventMonth: string, roleFamilies: readonly string[]):
  { preTarget: number; postTarget: number; preTotal: number; postTotal: number; deltaPp: number | null } {
  let preTarget = 0;
  let postTarget = 0;
  let preTotal = 0;
  let postTotal = 0;
  for (const shift of PRE_MONTHS) {
    const agg = months.get(addMonths(eventMonth, shift));
    if (agg === undefined) continue;
    preTotal += agg.total;
    for (const family of roleFamilies) preTarget += agg.roles.get(family) ?? 0;
  }
  for (const shift of POST_MONTHS) {
    const agg = months.get(addMonths(eventMonth, shift));
    if (agg === undefined) continue;
    postTotal += agg.total;
    for (const family of roleFamilies) postTarget += agg.roles.get(family) ?? 0;
  }
  const preShare = preTotal === 0 ? null : preTarget / preTotal;
  const postShare = postTotal === 0 ? null : postTarget / postTotal;
  const deltaPp = preShare === null || postShare === null ? null : (postShare - preShare) * 100;
  return { preTarget, postTarget, preTotal, postTotal, deltaPp };
}

function skillDid(
  months: Map<string, MonthAgg>,
  eventMonth: string,
  roleFamilies: readonly string[],
  skill: string,
): number | null {
  let targetPre = 0;
  let targetPreJobs = 0;
  let targetPost = 0;
  let targetPostJobs = 0;
  let controlPre = 0;
  let controlPreJobs = 0;
  let controlPost = 0;
  let controlPostJobs = 0;
  for (const shift of PRE_MONTHS) {
    const agg = months.get(addMonths(eventMonth, shift));
    if (agg === undefined) continue;
    for (const [family, jobs] of agg.roles) {
      const skillJobs = agg.roleSkillJobs.get(family)?.get(skill) ?? 0;
      if (roleFamilies.includes(family)) {
        targetPre += skillJobs;
        targetPreJobs += jobs;
      } else {
        controlPre += skillJobs;
        controlPreJobs += jobs;
      }
    }
  }
  for (const shift of POST_MONTHS) {
    const agg = months.get(addMonths(eventMonth, shift));
    if (agg === undefined) continue;
    for (const [family, jobs] of agg.roles) {
      const skillJobs = agg.roleSkillJobs.get(family)?.get(skill) ?? 0;
      if (roleFamilies.includes(family)) {
        targetPost += skillJobs;
        targetPostJobs += jobs;
      } else {
        controlPost += skillJobs;
        controlPostJobs += jobs;
      }
    }
  }
  if (targetPreJobs === 0 || targetPostJobs === 0 || controlPreJobs === 0 || controlPostJobs === 0) return null;
  const targetDelta = targetPost / targetPostJobs - targetPre / targetPreJobs;
  const controlDelta = controlPost / controlPostJobs - controlPre / controlPreJobs;
  return (targetDelta - controlDelta) * 100;
}

function buildMonthAggregates(rows: readonly JobRow[]): Map<string, MonthAgg> {
  const months = new Map<string, MonthAgg>();
  for (const job of rows) {
    const month = monthOf(job.published_at);
    if (month === null) continue;
    let agg = months.get(month);
    if (agg === undefined) {
      agg = { total: 0, roles: new Map(), skillJobs: new Map(), roleSkillJobs: new Map() };
      months.set(month, agg);
    }
    agg.total += 1;
    agg.roles.set(job.role_family, (agg.roles.get(job.role_family) ?? 0) + 1);
    const skills = new Set(job.skills ?? []);
    let roleSkills = agg.roleSkillJobs.get(job.role_family);
    if (roleSkills === undefined) {
      roleSkills = new Map();
      agg.roleSkillJobs.set(job.role_family, roleSkills);
    }
    for (const skill of skills) {
      agg.skillJobs.set(skill, (agg.skillJobs.get(skill) ?? 0) + 1);
      roleSkills.set(skill, (roleSkills.get(skill) ?? 0) + 1);
    }
  }
  return months;
}

async function run(): Promise<void> {
  const jsonMode = process.argv.includes("--json");
  const fixtureArg = process.argv.indexOf("--fixture");
  const fixturePath = path.resolve(
    REPO_ROOT,
    fixtureArg >= 0 ? process.argv[fixtureArg + 1] ?? DEFAULT_FIXTURE : DEFAULT_FIXTURE,
  );
  const outArg = process.argv.indexOf("--out");
  const outPath = path.resolve(
    REPO_ROOT,
    outArg >= 0 ? process.argv[outArg + 1] ?? DEFAULT_OUT : DEFAULT_OUT,
  );
  loadDotEnvIfPresent();
  const { sql, closeDb } = await import("../packages/backend/src/db.ts");
  try {
    const fixture = JSON.parse(readFileSync(fixturePath, "utf8")) as { events: EventDef[] };
    const jobs = await sql<JobRow[]>`
      SELECT id::text AS id, company_name, role_family, skills, published_at
      FROM career_jobs
      WHERE published_at ~ '^20[0-9]{2}-(0[1-9]|1[0-2])'
        AND published_at >= '2024-01'
      ORDER BY published_at ASC`;
    const months = buildMonthAggregates(jobs);
    const sortedMonths = [...months.keys()].sort();
    const events: EventResult[] = [];
    const targetDeltas: number[] = [];
    const placeboDeltas: number[] = [];
    const companyEvents = new Map<EventDef, { pre: number; post: number }>();
    for (const event of fixture.events) {
      const window = eventWindowDelta(months, event.event_month, event.target_role_families);
      const usable = window.preTarget >= MIN_WINDOW_JOBS && window.postTarget >= MIN_WINDOW_JOBS;
      const aliases = event.company_aliases;
      let companyPre = 0;
      let companyPost = 0;
      for (const shift of PRE_MONTHS) {
        const month = addMonths(event.event_month, shift);
        const agg = months.get(month);
        if (agg === undefined) continue;
        for (const [company, count] of aggCompanyCounts(jobs, aliases, month)) companyPre += count;
      }
      for (const shift of POST_MONTHS) {
        const month = addMonths(event.event_month, shift);
        const agg = months.get(month);
        if (agg === undefined) continue;
        for (const [, count] of aggCompanyCounts(jobs, aliases, month)) companyPost += count;
      }
      companyEvents.set(event, { pre: companyPre, post: companyPost });
      const companyShareDelta = window.preTotal === 0 || window.postTotal === 0
        ? null
        : (companyPost / window.postTotal - companyPre / window.preTotal) * 100;
      const result: EventResult = {
        id: event.id,
        title: event.title,
        event_month: event.event_month,
        event_type: event.event_type,
        sector: event.sector,
        target_role_families: event.target_role_families,
        company: event.company,
        company_covered: companyPre + companyPost > 0,
        company_pre_jobs: companyPre,
        company_post_jobs: companyPost,
        company_share_delta_pp: companyShareDelta,
        company_usable: companyPre >= MIN_WINDOW_JOBS && companyPost >= MIN_WINDOW_JOBS,
        pre_target_jobs: window.preTarget,
        post_target_jobs: window.postTarget,
        target_share_pre: window.preTotal === 0 ? null : window.preTarget / window.preTotal,
        target_share_post: window.postTotal === 0 ? null : window.postTarget / window.postTotal,
        target_share_delta_pp: window.deltaPp,
        usable,
      };
      events.push(result);
      if (usable && window.deltaPp !== null) targetDeltas.push(window.deltaPp);
      for (const shift of PLACEBO_SHIFTS) {
        const placebo = eventWindowDelta(months, addMonths(event.event_month, shift), event.target_role_families);
        if (placebo.preTarget >= MIN_WINDOW_JOBS && placebo.postTarget >= MIN_WINDOW_JOBS && placebo.deltaPp !== null) {
          placeboDeltas.push(placebo.deltaPp);
        }
      }
    }

    const skillResults: SkillResult[] = [];
    for (const skill of TRACKED_SKILLS) {
      const dids: number[] = [];
      let positive = 0;
      for (const event of fixture.events) {
        const did = skillDid(months, event.event_month, event.target_role_families, skill);
        if (did === null) continue;
        dids.push(did);
        if (did > 0) positive += 1;
      }
      const skillPlacebo: number[] = [];
      for (const event of fixture.events) {
        for (const shift of PLACEBO_SHIFTS) {
          const did = skillDid(months, addMonths(event.event_month, shift), event.target_role_families, skill);
          if (did !== null) skillPlacebo.push(did);
        }
      }
      const meanDid = mean(dids);
      skillResults.push({
        skill,
        mean_did_pp: meanDid,
        positive_events: positive,
        usable_events: dids.length,
        placebo_p: meanDid === null ? null : percentileP(meanDid, skillPlacebo),
      });
    }

    const meanDelta = mean(targetDeltas);
    const targetP = meanDelta === null ? null : percentileP(meanDelta, placeboDeltas);
    const usableEvents = events.filter((event) => event.usable).length;
    const companyCovered = events.filter((event) => event.company_covered).length;
    const companyUsable = events.filter((event) => event.company_usable).length;
    const byType = [...new Set(events.map((event) => event.event_type))].map((eventType) => {
      const subset = events.filter((event) => event.event_type === eventType);
      const usableSubset = subset.filter((event) => event.usable);
      return {
        event_type: eventType,
        events: subset.length,
        usable: usableSubset.length,
        mean_delta_pp: mean(
          usableSubset
            .map((event) => event.target_share_delta_pp)
            .filter((value): value is number => value !== null),
        ),
      };
    });
    let verdict: Summary["summary"]["verdict"] = "insufficient_sample";
    if (usableEvents >= 3 && targetP !== null) {
      if (targetP < 0.1 && (meanDelta ?? 0) > 0.5) verdict = "validated";
      else if (targetP < 0.3) verdict = "weak_signal";
      else verdict = "not_validated";
    }
    const summary: Summary = {
      generated_at: new Date().toISOString(),
      data: {
        job_rows: jobs.length,
        months_covered: sortedMonths.length,
        range: sortedMonths.length === 0 ? "empty" : `${sortedMonths[0]}..${sortedMonths[sortedMonths.length - 1]}`,
        covered_companies: companyCovered,
        fixture: path.relative(REPO_ROOT, fixturePath),
      },
      events,
      summary: {
        total_events: events.length,
        usable_events: usableEvents,
        company_covered_events: companyCovered,
        company_usable_events: companyUsable,
        mean_target_share_delta_pp: meanDelta,
        target_placebo_p: targetP,
        by_type: byType,
        skills: skillResults,
        verdict,
        limitations: [
          "事件日期为公开报道月份，可能有 ±1 月误差；事件库为人工实验输入，不进入产品数据。",
          "岗位历史来自 career_jobs.published_at 的存量回填，不是逐月真实流量；" +
            "593 个来源在 2026-11 才建立，早期月份受来源扩张影响。",
          "企业级事件的公司覆盖不足：593 个采集来源只覆盖少数事件企业，" +
            "公司层样本通常 <10 个岗位窗口。",
          "结论仅用于判断「是否值得投入自动采集企业事件」，不作为因果或预测证据。",
        ],
      },
    };
    mkdirSync(path.dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(summary, null, 2) + "\n", "utf8");
    if (jsonMode) {
      process.stdout.write(JSON.stringify(summary.summary) + "\n");
    } else {
      for (const event of events) {
        const delta = event.target_share_delta_pp === null ? "n/a" : event.target_share_delta_pp.toFixed(2) + "pp";
        console.log(
          `${event.event_month} ${event.id} usable=${event.usable} ` +
            `target=${event.pre_target_jobs}->${event.post_target_jobs} delta=${delta} ` +
            `company=${event.company_pre_jobs}->${event.company_post_jobs}`,
        );
      }
      console.log(JSON.stringify(summary.summary, null, 2));
      console.log(`report: ${path.relative(REPO_ROOT, outPath)}`);
    }
  } finally {
    await closeDb();
  }
}

function aggCompanyCounts(
  jobs: readonly JobRow[],
  aliases: readonly string[],
  month: string,
): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const job of jobs) {
    if (monthOf(job.published_at) !== month) continue;
    if (!aliases.some((alias) => job.company_name.includes(alias))) continue;
    counts.set(job.company_name, (counts.get(job.company_name) ?? 0) + 1);
  }
  return [...counts];
}

run().catch((error) => {
  console.error(describeError(error));
  process.exitCode = 1;
});