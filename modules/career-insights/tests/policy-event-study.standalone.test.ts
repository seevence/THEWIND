import assert from "node:assert/strict";
import { test } from "node:test";
import {
  POLICY_EVENT_MIN_TREATMENT_JOBS,
  aggregateWeeklyJobCounts,
  aggregateWeeklySkillCounts,
  isoWeekStart,
  runPlaceboTest,
  runPolicyEventStudy,
  shiftIsoDate,
  type WeeklyPointV1,
} from "../data/policy-event-study.ts";

const POLICY_WEEK = "2026-03-02";

function weekly(offsets: readonly number[], count: number): WeeklyPointV1[] {
  return offsets.map((offset) => ({
    week: shiftIsoDate(POLICY_WEEK, offset * 7)!,
    count,
  }));
}

function fullSeries(treatmentPre: number, treatmentPost: number, controlCount: number) {
  const offsetsPre = [-4, -3, -2, -1];
  const offsetsPost = [1, 2, 3, 4];
  return {
    policy_week: POLICY_WEEK,
    pre_weeks: 4,
    post_weeks: 4,
    treatment: [...weekly(offsetsPre, treatmentPre), ...weekly(offsetsPost, treatmentPost)],
    control: [...weekly(offsetsPre, controlCount), ...weekly(offsetsPost, controlCount)],
  };
}

test("周起始日按 UTC 周一归并，日期平移可逆", () => {
  assert.equal(isoWeekStart("2026-03-04"), "2026-03-02");
  assert.equal(isoWeekStart("2026-03-02"), "2026-03-02");
  assert.equal(isoWeekStart("not-a-date"), null);
  assert.equal(shiftIsoDate("2026-03-02", -56), "2026-01-05");
  assert.equal(shiftIsoDate("2026-03-02", 7), "2026-03-09");
});

test("事件研究输出前后均值与双重差分，政策当周不计入", () => {
  const result = runPolicyEventStudy(fullSeries(10, 20, 10));

  assert.equal(result.status, "ok");
  assert.equal(result.treatment_mean_pre, 10);
  assert.equal(result.treatment_mean_post, 20);
  assert.equal(result.control_mean_pre, 10);
  assert.equal(result.control_mean_post, 10);
  assert.equal(result.treatment_delta, 10);
  assert.equal(result.control_delta, 0);
  assert.equal(result.difference_in_differences, 10);
  assert.equal(result.treatment_jobs_in_window, 120);
  assert.deepEqual(
    result.series.map((point) => point.offset_weeks),
    [-4, -3, -2, -1, 1, 2, 3, 4],
  );
  assert.ok(result.limitations.some((limitation) => limitation.includes("不表示政策导致岗位增加")));
});

test("前窗或后窗不足时返回证据不足，不返回 0 或趋势", () => {
  const input = fullSeries(10, 20, 10);
  input.treatment = [...weekly([-2, -1], 10), ...weekly([1, 2, 3, 4], 20)];
  const result = runPolicyEventStudy(input);

  assert.equal(result.status, "insufficient_data");
  assert.equal(result.treatment_mean_pre, null);
  assert.equal(result.difference_in_differences, null);
  assert.ok(result.limitations.some((limitation) => limitation.includes("目标组前窗只有 2 周")));
});

test("事件窗内岗位总量低于阈值时返回证据不足", () => {
  const result = runPolicyEventStudy(fullSeries(1, 1, 1));

  assert.equal(result.status, "insufficient_data");
  assert.equal(result.treatment_jobs_in_window, 8);
  assert.ok(
    result.limitations.some((limitation) =>
      limitation.includes(`少于 ${POLICY_EVENT_MIN_TREATMENT_JOBS}`),
    ),
  );
});

test("同一周重复观测取最大值，不重复累加", () => {
  const input = fullSeries(10, 20, 10);
  input.treatment = [...weekly([-4, -3, -2], 10), ...weekly([-1], 4), ...weekly([-1], 9), ...weekly([1, 2, 3, 4], 20)];
  const result = runPolicyEventStudy(input);

  assert.equal(result.status, "ok");
  assert.equal(result.treatment_mean_pre, 9.75);
  assert.ok(result.limitations.some((limitation) => limitation.includes("取最大值")));
});

test("安慰剂检验把政策日前移，样本不足时同样返回证据不足", () => {
  const placebo = runPlaceboTest(fullSeries(10, 20, 10), 8);

  assert.equal(placebo.shift_weeks, 8);
  assert.equal(placebo.placebo_policy_week, "2026-01-05");
  assert.equal(placebo.result.status, "insufficient_data");
  assert.throws(() => runPlaceboTest(fullSeries(10, 20, 10), 0));
});

test("按周聚合岗位数补齐空周，技能按岗位去重", () => {
  const jobs = [
    { published_at: "2026-03-02T09:00:00Z", skills: ["python", "python", "sql"] },
    { published_at: "2026-03-02T10:00:00Z", skills: ["python"] },
    { published_at: "2026-03-04T10:00:00Z", skills: [] },
    { published_at: "2026-03-09T10:00:00Z", skills: ["sql"] },
    { published_at: "2026-03-23T10:00:00Z", skills: [] },
    { published_at: null, skills: ["python"] },
  ];

  assert.deepEqual(aggregateWeeklyJobCounts(jobs), [
    { week: "2026-03-02", count: 3 },
    { week: "2026-03-09", count: 1 },
    { week: "2026-03-16", count: 0 },
    { week: "2026-03-23", count: 1 },
  ]);
  assert.deepEqual(aggregateWeeklySkillCounts(jobs), [
    { skill_id: "python", series: [{ week: "2026-03-02", count: 2 }] },
    { skill_id: "sql", series: [{ week: "2026-03-02", count: 1 }, { week: "2026-03-09", count: 1 }] },
  ]);
});
