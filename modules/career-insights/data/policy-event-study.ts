/**
 * 政策事件研究（0.1）：周度岗位序列 + 事件窗 + 对照组 + 安慰剂检验。
 *
 * 口径：
 * - 只计算描述性差异（政策前均值、政策后均值、双重差分），不输出显著性，不写因果。
 * - 政策周本身不计入前后均值（发布当周通常不完整）。
 * - 前窗至少 4 周、后窗至少 4 周、前窗+后窗内的目标组岗位数至少 10，否则返回
 *   insufficient_data，页面必须显示「证据不足」，不得回退为 0 或趋势。
 * - 安慰剂检验把政策日期随机前移（默认 8 周），用同一套规则重算；若安慰剂同样显著，
 *   说明观察到的变化可能只是趋势。
 */
export const POLICY_EVENT_STUDY_VERSION = "0.1" as const;

export const POLICY_EVENT_DEFAULT_PRE_WEEKS = 8;
export const POLICY_EVENT_DEFAULT_POST_WEEKS = 12;
export const POLICY_EVENT_MIN_PRE_WEEKS = 4;
export const POLICY_EVENT_MIN_POST_WEEKS = 4;
export const POLICY_EVENT_MIN_TREATMENT_JOBS = 10;

const WEEK_MS = 7 * 86_400_000;

export interface WeeklyPointV1 {
  /** 周起始日，推荐 ISO 日期 `YYYY-MM-DD`（周一）。 */
  week: string;
  count: number;
}

export interface WeeklySeriesPointV1 {
  week: string;
  offset_weeks: number;
  treatment: number | null;
  control: number | null;
}

export interface PolicyEventStudyResultV1 {
  status: "ok" | "insufficient_data";
  policy_week: string;
  pre_weeks: number;
  post_weeks: number;
  treatment_mean_pre: number | null;
  treatment_mean_post: number | null;
  control_mean_pre: number | null;
  control_mean_post: number | null;
  /** 政策后均值 − 政策前均值。 */
  treatment_delta: number | null;
  control_delta: number | null;
  /** 目标组变化 − 对照组变化。 */
  difference_in_differences: number | null;
  treatment_jobs_in_window: number;
  series: WeeklySeriesPointV1[];
  limitations: string[];
}

export interface PolicyEventStudyInputV1 {
  treatment: readonly WeeklyPointV1[];
  control: readonly WeeklyPointV1[];
  policy_week: string;
  pre_weeks?: number;
  post_weeks?: number;
}

/** 解析日期到 UTC 毫秒；非法日期返回 null，不抛错。 */
function parseDateMs(value: string | null): number | null {
  if (value === null) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

/** 取所在周的周一（UTC），返回 `YYYY-MM-DD`；非法日期返回 null。 */
export function isoWeekStart(value: string): string | null {
  const ms = parseDateMs(value);
  if (ms === null) return null;
  const date = new Date(ms);
  const weekday = (date.getUTCDay() + 6) % 7;
  return new Date(ms - weekday * 86_400_000).toISOString().slice(0, 10);
}

/** 按 UTC 自然日平移周起始日；用于安慰剂检验把政策日往前挪。 */
export function shiftIsoDate(value: string, days: number): string | null {
  const ms = parseDateMs(value);
  if (ms === null) return null;
  return new Date(ms + days * 86_400_000).toISOString().slice(0, 10);
}

export interface JobWeekSourceV1 {
  published_at: string | null;
  first_seen_at?: string | null;
  skills?: readonly string[];
}

export interface AggregateWeeklyOptionsV1 {
  /** 优先取哪个时间字段；默认 published_at，缺失时回退 first_seen_at。 */
  date_field?: "published_at" | "first_seen_at";
  /** 是否补齐区间内没有数据的周（默认 true），事件研究需要 0 值周。 */
  fill_missing_weeks?: boolean;
}

function weeklyKeyOf(job: JobWeekSourceV1, options: AggregateWeeklyOptionsV1): string | null {
  const dateField = options.date_field ?? "published_at";
  const primary = dateField === "published_at" ? job.published_at : (job.first_seen_at ?? null);
  const fallback = dateField === "published_at" ? (job.first_seen_at ?? null) : job.published_at;
  return isoWeekStart(primary ?? fallback ?? "") ?? null;
}

function fillWeeks(points: WeeklyPointV1[], fillMissing: boolean): WeeklyPointV1[] {
  if (!fillMissing || points.length === 0) return points;
  const sorted = [...points].sort((left, right) => left.week.localeCompare(right.week));
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  if (first === undefined || last === undefined) return sorted;
  const byWeek = new Map(sorted.map((point) => [point.week, point.count]));
  const result: WeeklyPointV1[] = [];
  let cursor = parseDateMs(first.week);
  const end = parseDateMs(last.week);
  if (cursor === null || end === null) return sorted;
  while (cursor <= end) {
    const week = new Date(cursor).toISOString().slice(0, 10);
    result.push({ week, count: byWeek.get(week) ?? 0 });
    cursor += WEEK_MS;
  }
  return result;
}

/** 按周聚合岗位数。丢失发布日期且没有 first_seen_at 的岗位不计入，并在调用方披露。 */
export function aggregateWeeklyJobCounts(
  jobs: readonly JobWeekSourceV1[],
  options: AggregateWeeklyOptionsV1 = {},
): WeeklyPointV1[] {
  const counts = new Map<string, number>();
  for (const job of jobs) {
    const week = weeklyKeyOf(job, options);
    if (week === null) continue;
    counts.set(week, (counts.get(week) ?? 0) + 1);
  }
  const points = [...counts.entries()]
    .map(([week, count]) => ({ week, count }))
    .sort((left, right) => left.week.localeCompare(right.week));
  return fillWeeks(points, options.fill_missing_weeks ?? true);
}

/**
 * 按周聚合技能需求：同一岗位同一技能每周只计一次。
 * 只输出至少出现一次的技能，按技能 ID 排序。
 */
export function aggregateWeeklySkillCounts(
  jobs: readonly JobWeekSourceV1[],
  options: AggregateWeeklyOptionsV1 = {},
): Array<{ skill_id: string; series: WeeklyPointV1[] }> {
  const perSkill = new Map<string, Map<string, number>>();
  for (const job of jobs) {
    const week = weeklyKeyOf(job, options);
    if (week === null) continue;
    for (const skillId of new Set(job.skills ?? [])) {
      let counts = perSkill.get(skillId);
      if (counts === undefined) {
        counts = new Map<string, number>();
        perSkill.set(skillId, counts);
      }
      counts.set(week, (counts.get(week) ?? 0) + 1);
    }
  }
  return [...perSkill.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([skillId, counts]) => ({
      skill_id: skillId,
      series: fillWeeks(
        [...counts.entries()]
          .map(([week, count]) => ({ week, count }))
          .sort((left, right) => left.week.localeCompare(right.week)),
        options.fill_missing_weeks ?? true,
      ),
    }));
}

interface SeriesIndexV1 {
  points: Map<number, WeeklyPointV1>;
  invalid: number;
  duplicates: number;
}

/** 以周偏移为键建索引；同一周重复出现取最大值，避免重复累加把均值放大。 */
function indexSeries(points: readonly WeeklyPointV1[], policyMs: number): SeriesIndexV1 {
  const index: SeriesIndexV1 = { points: new Map(), invalid: 0, duplicates: 0 };
  for (const point of points) {
    const weekMs = parseDateMs(point.week);
    if (weekMs === null || !Number.isFinite(point.count) || point.count < 0) {
      index.invalid += 1;
      continue;
    }
    const offset = Math.round((weekMs - policyMs) / WEEK_MS);
    const existing = index.points.get(offset);
    if (existing !== undefined) {
      index.duplicates += 1;
      if (point.count > existing.count) index.points.set(offset, point);
      continue;
    }
    index.points.set(offset, point);
  }
  return index;
}

function meanCounts(points: readonly WeeklyPointV1[]): number | null {
  if (points.length === 0) return null;
  return points.reduce((sum, point) => sum + point.count, 0) / points.length;
}

function windowPoints(
  index: SeriesIndexV1,
  from: number,
  to: number,
): WeeklyPointV1[] {
  const points: WeeklyPointV1[] = [];
  for (let offset = from; offset <= to; offset += 1) {
    const point = index.points.get(offset);
    if (point !== undefined) points.push(point);
  }
  return points;
}

function round4(value: number | null): number | null {
  return value === null ? null : Math.round(value * 10_000) / 10_000;
}

/**
 * 事件研究：目标组与对照组的政策前后均值及双重差分。
 * 样本不足时返回 insufficient_data 并说明缺多少，不返回 0。
 */
export function runPolicyEventStudy(
  input: PolicyEventStudyInputV1,
): PolicyEventStudyResultV1 {
  const preWeeks = input.pre_weeks ?? POLICY_EVENT_DEFAULT_PRE_WEEKS;
  const postWeeks = input.post_weeks ?? POLICY_EVENT_DEFAULT_POST_WEEKS;
  const limitations: string[] = [];
  const policyMs = parseDateMs(input.policy_week);

  if (policyMs === null) {
    return insufficientResult(input, preWeeks, postWeeks, ["政策日期无效，无法建立事件窗"]);
  }

  const treatment = indexSeries(input.treatment, policyMs);
  const control = indexSeries(input.control, policyMs);
  if (treatment.invalid > 0) limitations.push(`目标组忽略了 ${treatment.invalid} 条无效周数据`);
  if (control.invalid > 0) limitations.push(`对照组忽略了 ${control.invalid} 条无效周数据`);
  if (treatment.duplicates > 0) limitations.push("目标组同一周出现多次观测，按要求取最大值");
  if (control.duplicates > 0) limitations.push("对照组同一周出现多次观测，按要求取最大值");

  const treatmentPre = windowPoints(treatment, -preWeeks, -1);
  const treatmentPost = windowPoints(treatment, 1, postWeeks);
  const controlPre = windowPoints(control, -preWeeks, -1);
  const controlPost = windowPoints(control, 1, postWeeks);
  const treatmentJobsInWindow = [...treatmentPre, ...treatmentPost].reduce(
    (sum, point) => sum + point.count,
    0,
  );

  const problems: string[] = [];
  if (treatmentPre.length < POLICY_EVENT_MIN_PRE_WEEKS) {
    problems.push(`目标组前窗只有 ${treatmentPre.length} 周，少于 ${POLICY_EVENT_MIN_PRE_WEEKS} 周`);
  }
  if (treatmentPost.length < POLICY_EVENT_MIN_POST_WEEKS) {
    problems.push(`目标组后窗只有 ${treatmentPost.length} 周，少于 ${POLICY_EVENT_MIN_POST_WEEKS} 周`);
  }
  if (controlPre.length < POLICY_EVENT_MIN_PRE_WEEKS) {
    problems.push(`对照组前窗只有 ${controlPre.length} 周，少于 ${POLICY_EVENT_MIN_PRE_WEEKS} 周`);
  }
  if (controlPost.length < POLICY_EVENT_MIN_POST_WEEKS) {
    problems.push(`对照组后窗只有 ${controlPost.length} 周，少于 ${POLICY_EVENT_MIN_POST_WEEKS} 周`);
  }
  if (treatmentJobsInWindow < POLICY_EVENT_MIN_TREATMENT_JOBS) {
    problems.push(
      `目标组事件窗内岗位数 ${treatmentJobsInWindow}，少于 ${POLICY_EVENT_MIN_TREATMENT_JOBS}`,
    );
  }

  const series = buildSeries(input, treatment, control, preWeeks, postWeeks, policyMs);

  if (problems.length > 0) {
    return {
      ...insufficientResult(input, preWeeks, postWeeks, problems),
      treatment_jobs_in_window: treatmentJobsInWindow,
      series,
    };
  }

  const treatmentMeanPre = meanCounts(treatmentPre);
  const treatmentMeanPost = meanCounts(treatmentPost);
  const controlMeanPre = meanCounts(controlPre);
  const controlMeanPost = meanCounts(controlPost);
  const treatmentDelta =
    treatmentMeanPre === null || treatmentMeanPost === null
      ? null
      : treatmentMeanPost - treatmentMeanPre;
  const controlDelta =
    controlMeanPre === null || controlMeanPost === null ? null : controlMeanPost - controlMeanPre;
  const did = treatmentDelta === null || controlDelta === null ? null : treatmentDelta - controlDelta;

  limitations.push(
    "周度计数仅覆盖已接入信源，不代表全市场招聘需求",
    "政策日期按发布日近似，未做生效日校正",
    "双重差分只描述相对变化，不表示政策导致岗位增加",
  );

  return {
    status: "ok",
    policy_week: input.policy_week,
    pre_weeks: preWeeks,
    post_weeks: postWeeks,
    treatment_mean_pre: round4(treatmentMeanPre),
    treatment_mean_post: round4(treatmentMeanPost),
    control_mean_pre: round4(controlMeanPre),
    control_mean_post: round4(controlMeanPost),
    treatment_delta: round4(treatmentDelta),
    control_delta: round4(controlDelta),
    difference_in_differences: round4(did),
    treatment_jobs_in_window: treatmentJobsInWindow,
    series,
    limitations,
  };
}

function insufficientResult(
  input: PolicyEventStudyInputV1,
  preWeeks: number,
  postWeeks: number,
  problems: readonly string[],
): PolicyEventStudyResultV1 {
  return {
    status: "insufficient_data",
    policy_week: input.policy_week,
    pre_weeks: preWeeks,
    post_weeks: postWeeks,
    treatment_mean_pre: null,
    treatment_mean_post: null,
    control_mean_pre: null,
    control_mean_post: null,
    treatment_delta: null,
    control_delta: null,
    difference_in_differences: null,
    treatment_jobs_in_window: 0,
    series: [],
    limitations: problems.length > 0 ? [...problems] : ["证据不足"],
  };
}

function buildSeries(
  input: PolicyEventStudyInputV1,
  treatment: SeriesIndexV1,
  control: SeriesIndexV1,
  preWeeks: number,
  postWeeks: number,
  policyMs: number,
): WeeklySeriesPointV1[] {
  const points: WeeklySeriesPointV1[] = [];
  for (let offset = -preWeeks; offset <= postWeeks; offset += 1) {
    if (offset === 0) continue;
    const weekMs = policyMs + offset * WEEK_MS;
    points.push({
      week: new Date(weekMs).toISOString().slice(0, 10),
      offset_weeks: offset,
      treatment: treatment.points.get(offset)?.count ?? null,
      control: control.points.get(offset)?.count ?? null,
    });
  }
  return points.sort((left, right) => left.offset_weeks - right.offset_weeks);
}

export interface PlaceboTestResultV1 {
  shift_weeks: number;
  placebo_policy_week: string;
  result: PolicyEventStudyResultV1;
}

/**
 * 安慰剂检验：把政策日期前移 shiftWeeks 周重算事件研究。
 * 调用方应同时展示真实结果与安慰剂结果；安慰剂也出现同方向变化时，不能把差异归给政策。
 */
export function runPlaceboTest(
  input: PolicyEventStudyInputV1,
  shiftWeeks = 8,
): PlaceboTestResultV1 {
  if (!Number.isInteger(shiftWeeks) || shiftWeeks <= 0) {
    throw new Error("shiftWeeks 必须是正整数");
  }
  const placeboWeek = shiftIsoDate(input.policy_week, -shiftWeeks * 7);
  if (placeboWeek === null) {
    return {
      shift_weeks: shiftWeeks,
      placebo_policy_week: input.policy_week,
      result: insufficientResult(input, input.pre_weeks ?? POLICY_EVENT_DEFAULT_PRE_WEEKS, input.post_weeks ?? POLICY_EVENT_DEFAULT_POST_WEEKS, ["政策日期无效，无法建立安慰剂事件窗"]),
    };
  }
  return {
    shift_weeks: shiftWeeks,
    placebo_policy_week: placeboWeek,
    result: runPolicyEventStudy({ ...input, policy_week: placeboWeek }),
  };
}
