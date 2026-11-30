// 政策事件研究页面，standalone：用 fixture API 与纯展示组件验证「政策与日期 → 目标产业链 → 目标组/对照组
// 前后周均、双重差分、安慰剂」的渲染，以及样本不足时只显示「证据不足」与原因；页面 JSX（loader/meta）
// 不在这里跑，只测它调用的同一组 helper。
import assert from "node:assert/strict";
import { once } from "node:events";
import { after, test } from "node:test";
import * as cheerio from "cheerio";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { siteUrl } from "@aihot/web/lib/seo";
import type { PolicyEventStudyResponseV1 } from "../contracts/index.ts";
import { FIXTURE_POLICY_EVENT_STUDY_V1 } from "../fixtures/api.ts";
import { POLICY_EVENT_STUDY_API_PATH } from "../web/policy-event-study.ts";
import { PolicyEventStudyList } from "../web/components/PolicyEventStudyList.ts";
import { POLICY_EVENT_STUDY_PATH, careerPolicyEventStudyMeta } from "../web/seo.ts";
import { fixtureOrigin, fixtureServer, policyEventStudyRequests } from "../web/fixture-server.ts";

let FIXTURE_ORIGIN = "";

if (!fixtureServer.listening) await once(fixtureServer, "listening");
FIXTURE_ORIGIN = fixtureOrigin();
after(() => new Promise<void>((resolve) => {
  fixtureServer.closeAllConnections();
  fixtureServer.close(() => resolve());
}));

function render(study: PolicyEventStudyResponseV1): cheerio.CheerioAPI {
  const html = renderToStaticMarkup(
    createElement(MemoryRouter, { initialEntries: [POLICY_EVENT_STUDY_PATH] }, createElement(PolicyEventStudyList, { study })),
  );
  return cheerio.load(html);
}

test("可比较的政策展示目标产业链、前后周均、双重差分与安慰剂结果", () => {
  const html = render(FIXTURE_POLICY_EVENT_STUDY_V1);
  const rows = html("[data-policy-event-study]");
  assert.equal(rows.length, 2);

  const ok = rows.filter((_, element) => html(element).attr("data-status") === "ok");
  assert.equal(ok.length, 1);
  const okText = ok.text();
  assert.match(okText, /示例政策：推动人工智能人才培养/, "the policy title");
  assert.match(okText, /2026年3月2日/, "the publication date");
  assert.match(okText, /人工智能 \/ 模型\/算法/, "the target chain node");
  assert.match(okText, /目标组：政策前周均 3\.50 → 政策后周均 6\.25（变化 2\.75）/);
  assert.match(okText, /对照组：政策前周均 4\.00 → 政策后周均 4\.50（变化 0\.50）/);
  assert.match(okText, /双重差分 2\.25/);
  assert.match(okText, /事件窗内目标组岗位数 60/);
  assert.match(okText, /政策日提前 8 周至 2026-01-05/);
  assert.match(okText, /安慰剂结果：证据不足/, "an insufficient placebo is not shown as a number");
  assert.match(okText, /目标组前窗只有 2 周/);
  assert.match(okText, /周度计数仅覆盖已接入信源/);
});

test("样本不足的政策只显示「证据不足」与原因，不出现均值或双重差分", () => {
  const html = render(FIXTURE_POLICY_EVENT_STUDY_V1);
  const insufficient = html('[data-policy-event-study][data-status="insufficient_data"]');
  assert.equal(insufficient.length, 1);
  const text = insufficient.text();

  assert.match(text, /示例政策：新型储能规模化/, "the policy identity is still shown");
  assert.match(text, /电力电子\/新型储能/, "a chain-level match has no invented node");
  assert.match(text, /证据不足/);
  assert.match(text, /目标组事件窗内岗位数 4，少于 10/, "the reason is shown");
  assert.doesNotMatch(text, /双重差分/);
  assert.doesNotMatch(text, /政策前周均/);
  assert.doesNotMatch(text, /安慰剂检验/);
  assert.doesNotMatch(text, /0\.00/);
});

test("页面固定口径与地址常量与 SEO 元数据一致", () => {
  assert.equal(POLICY_EVENT_STUDY_PATH, "/career-insights/policy-event-study");
  assert.equal(POLICY_EVENT_STUDY_API_PATH, "/policy-event-study");

  const html = render(FIXTURE_POLICY_EVENT_STUDY_V1);
  assert.match(html.text(), /仅为描述性关联，不代表政策导致岗位变化/);

  const meta = careerPolicyEventStudyMeta("synthetic_fixture") as Array<Record<string, unknown>>;
  const canonical = meta.find((tag) => tag.tagName === "link" && tag.rel === "canonical");
  assert.equal(canonical?.href, `${siteUrl()}${POLICY_EVENT_STUDY_PATH}`);
  const robots = meta.find((tag) => tag.name === "robots")?.content;
  assert.match(String(robots), /noindex/);
});

test("fixture API 返回两条政策并拒绝查询参数", async () => {
  const response = await fetch(`${FIXTURE_ORIGIN}/api/site/career-insights/policy-event-study`);
  assert.equal(response.status, 200);
  const body = (await response.json()) as PolicyEventStudyResponseV1;
  assert.equal(body.data_origin, "synthetic_fixture");
  assert.deepEqual(body.items.map((item) => item.event.status), ["ok", "insufficient_data"]);
  assert.equal(policyEventStudyRequests.at(-1)?.toString(), "");

  const bad = await fetch(`${FIXTURE_ORIGIN}/api/site/career-insights/policy-event-study?limit=5`);
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error.code, "invalid_parameter");
});
