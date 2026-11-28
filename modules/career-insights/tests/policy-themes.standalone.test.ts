import assert from "node:assert/strict";
import { test } from "node:test";
import {
  POLICY_THEME_BODY_MIN_DISTINCT_KEYWORDS,
  POLICY_THEME_BODY_MIN_OCCURRENCES,
  detectPolicyThemes,
} from "../data/policy-themes.ts";

test("标题命中是强证据，正文为空也计入主题", () => {
  assert.deepEqual(
    detectPolicyThemes("关于促进人工智能发展的指导意见", ""),
    ["artificial_intelligence"],
  );
});

test("正文只顺带提一次主题词，不构成主题", () => {
  assert.deepEqual(
    detectPolicyThemes(
      "关于加强安全生产管理的通知",
      "本次检查顺带了解人工智能企业情况，全文重点是安全生产。",
    ),
    [],
  );
});

test("正文命中同一主题的两个不同关键词才计入", () => {
  assert.deepEqual(
    detectPolicyThemes("关于开展专项工作的通知", "推动人才培养，完善职业技能培训体系。"),
    ["talent_development"],
  );
  assert.ok(POLICY_THEME_BODY_MIN_DISTINCT_KEYWORDS === 2);
});

test("正文同一关键词达到最低出现次数才计入", () => {
  assert.deepEqual(
    detectPolicyThemes("通知", "就业，就业，就业。"),
    ["employment_promotion"],
  );
  assert.deepEqual(detectPolicyThemes("通知", "就业，就业。"), []);
  assert.ok(POLICY_THEME_BODY_MIN_OCCURRENCES === 3);
});

test("标题是法规名、正文才是主旨时仍能识别", () => {
  assert.deepEqual(
    detectPolicyThemes(
      "中医药传统知识保护条例",
      "加强中医药人才培养，完善职业技能培训，建设高校人才队伍。",
    ),
    ["talent_development"],
  );
});

test("采集适配器最多保留三个主题", () => {
  assert.deepEqual(
    detectPolicyThemes(
      "人工智能、数据基础设施、数字经济、人才培养政策",
      "",
      3,
    ),
    ["artificial_intelligence", "digital_economy", "data_infrastructure"],
  );
});
