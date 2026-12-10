// 跨端排序一致性：容器里的 Node 默认语言环境是 en-US（中文按码点），浏览器是 zh-CN（按拼音），
// 直接 localeCompare 会让同一份数据在 SSR 与 hydration 之间排出不同顺序（React #418，
// 实测 /career-insights/jobs 每次加载必现：SSR「杭州, 重庆」/ 浏览器「重庆, 杭州」）。
// 这里锁定中文的排序结果，任何人把比较改回默认 localeCompare 都会被这条测试拦下。
import assert from "node:assert/strict";
import { test } from "node:test";
import { compareText } from "../web/compare.ts";

test("中文按拼音排序，与浏览器一致", () => {
  // 拼音序：chóngqìng < hángzhōu；默认 localeCompare 在 en-US 下按码点给出相反结果。
  assert.ok(compareText("重庆", "杭州") < 0, "重庆应排在杭州之前");
  assert.ok(compareText("杭州", "重庆") > 0);
  assert.equal(compareText("杭州", "杭州"), 0);
});

test("相同频次的城市候选顺序稳定（拼音序）", () => {
  const cities = ["杭州", "重庆", "北京", "上海"];
  assert.deepEqual([...cities].sort(compareText), ["北京", "重庆", "杭州", "上海"]);
});

test("ASCII 标识符仍是确定性顺序，大小写有区分", () => {
  assert.ok(compareText("ai_algorithm", "hardware_engineering") < 0);
  assert.deepEqual([...["b", "a", "c"]].sort(compareText), ["a", "b", "c"]);
  assert.notEqual(compareText("AI", "ai"), 0, "sensitivity: variant 保留大小写差异");
});
