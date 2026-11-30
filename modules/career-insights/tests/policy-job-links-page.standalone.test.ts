// 政策—岗位证据链页面，standalone：用 fixture API 与纯展示组件验证「政策证据句 → 产业链节点 → 岗位证据」
// 的渲染、状态筛选、分页地址与 400 语义；页面 JSX（loader/meta）不在这里跑，只测它调用的同一组 helper。
import assert from "node:assert/strict";
import { once } from "node:events";
import { after, test } from "node:test";
import * as cheerio from "cheerio";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import type { PolicyJobLinkListResponseV1 } from "../contracts/index.ts";
import { FIXTURE_POLICY_JOB_LINKS_V1 } from "../fixtures/api.ts";
import {
  POLICY_JOB_LINK_PAGE_SIZE,
  POLICY_JOB_LINKS_PATH,
  buildPolicyJobLinksHref,
  parsePolicyJobLinkFilters,
  parsePolicyJobLinkFiltersOrThrow,
  policyJobLinkApiPath,
  type PolicyJobLinkFilters,
} from "../web/policy-job-links.ts";
import { PolicyJobLinkList } from "../web/components/PolicyJobLinkList.ts";
import { fixtureOrigin, fixtureServer, policyJobLinkRequests } from "../web/fixture-server.ts";

let FIXTURE_ORIGIN = "";
const FILTERS: PolicyJobLinkFilters = { page: 1, page_size: POLICY_JOB_LINK_PAGE_SIZE };

if (!fixtureServer.listening) await once(fixtureServer, "listening");
FIXTURE_ORIGIN = fixtureOrigin();
after(() => new Promise<void>((resolve) => {
  fixtureServer.closeAllConnections();
  fixtureServer.close(() => resolve());
}));

function render(links: PolicyJobLinkListResponseV1, filters: PolicyJobLinkFilters): cheerio.CheerioAPI {
  const html = renderToStaticMarkup(
    createElement(MemoryRouter, { initialEntries: [POLICY_JOB_LINKS_PATH] }, createElement(PolicyJobLinkList, { links, filters })),
  );
  return cheerio.load(html);
}

function hrefOf(html: cheerio.CheerioAPI, label: string): URL {
  const link = html("a").filter((_, element) => html(element).text() === label).first();
  assert.ok(link.length > 0, `no link labelled ${label}`);
  return new URL(link.attr("href") ?? "", "http://site.local");
}

/** 与 loader 同款抛法（react-router 的 data()），沿用 job.tsx 的 400 错误页机制。 */
function assertLoaderRejects400(query: string, parameter: string): void {
  const result = parsePolicyJobLinkFilters(new URLSearchParams(query));
  assert.deepEqual(result, { ok: false, error: { code: "invalid_parameter", parameter } });
  assert.throws(() => parsePolicyJobLinkFiltersOrThrow(new URLSearchParams(query)), (error: unknown) => {
    const rejection = error as { data?: { error?: { code?: string; parameter?: string } }; init?: { status?: number } };
    return rejection.init?.status === 400
      && rejection.data?.error?.code === "invalid_parameter"
      && rejection.data.error.parameter === parameter;
  }, `${query} should answer 400 instead of being dropped`);
}

test("每条链接都展示政策证据句、产业链节点与岗位证据", () => {
  const html = render(FIXTURE_POLICY_JOB_LINKS_V1, FILTERS);
  const rows = html("[data-policy-job-link]");
  assert.equal(rows.length, 2);

  const confirmed = rows.filter((_, element) => html(element).attr("data-status") === "confirmed_candidate");
  assert.equal(confirmed.length, 1);
  const confirmedText = confirmed.text();
  assert.match(confirmedText, /已确认候选/);
  assert.match(confirmedText, /匹配分 0\.70/);
  assert.match(confirmedText, /支持高校与企业联合培养人工智能人才/, "the policy quote is shown verbatim");
  assert.match(confirmedText, /未命中产业链环节/, "no invented chain node");
  assert.match(confirmedText, /联调样例：AI 应用开发实习生/, "the job title");
  assert.match(confirmedText, /虚构样例科技有限公司/, "the company");
  assert.match(confirmedText, /岗位没有发布日期，未计入时间窗加分/, "the time window limitation");
  assert.match(confirmedText, /限制：岗位没有发布日期/, "limitations are disclosed");

  const review = rows.filter((_, element) => html(element).attr("data-status") === "review");
  const reviewText = review.text();
  assert.match(reviewText, /待复核/);
  assert.match(reviewText, /电芯\/电池/);
  assert.match(reviewText, /电力电子\/新型储能/);
  assert.match(reviewText, /岗位晚于政策 46 天/, "the time window distance is shown");
  assert.match(reviewText, /储能电池工艺工程师/);
});

test("状态筛选保留页大小并标出当前项", () => {
  const html = render(FIXTURE_POLICY_JOB_LINKS_V1, { ...FILTERS, page_size: 50 });
  const review = hrefOf(html, "待复核");
  assert.equal(review.pathname, POLICY_JOB_LINKS_PATH);
  assert.equal(review.searchParams.get("status"), "review");
  assert.equal(review.searchParams.get("page"), "1");
  assert.equal(review.searchParams.get("page_size"), "50");

  const all = hrefOf(html, "全部");
  assert.equal(all.searchParams.get("status"), null);
  assert.equal(all.searchParams.get("page_size"), "50");
  assert.equal(html(`[aria-current="page"]`).text(), "全部");

  const active = render({ ...FIXTURE_POLICY_JOB_LINKS_V1 }, { ...FILTERS, status: "review" });
  assert.equal(active(`[aria-current="page"]`).text(), "待复核");
});

test("筛选解析：默认值、合法状态与非法参数", () => {
  assert.deepEqual(parsePolicyJobLinkFilters(new URLSearchParams("")), {
    ok: true,
    filters: { page: 1, page_size: POLICY_JOB_LINK_PAGE_SIZE },
  });
  assert.deepEqual(parsePolicyJobLinkFilters(new URLSearchParams("status=confirmed_candidate&page=2&page_size=50")), {
    ok: true,
    filters: { status: "confirmed_candidate", page: 2, page_size: 50 },
  });
  assert.deepEqual(parsePolicyJobLinkFilters(new URLSearchParams("policy_id=%20synthetic-policy-001%20")), {
    ok: true,
    filters: { policy_id: "synthetic-policy-001", page: 1, page_size: POLICY_JOB_LINK_PAGE_SIZE },
  });

  for (const status of ["excluded", "confirmed", "__proto__", "constructor", "toString", "REVIEW"]) {
    assertLoaderRejects400(`status=${status}`, "status");
  }
  for (const page of ["0", "abc", "10001"]) assertLoaderRejects400(`page=${page}`, "page");
  for (const size of ["0", "abc", "101"]) assertLoaderRejects400(`page_size=${size}`, "page_size");
  assertLoaderRejects400("policy_id=", "policy_id");
  assertLoaderRejects400(`policy_id=${"a".repeat(201)}`, "policy_id");
});

test("地址与 API 路径使用同一份筛选序列化", () => {
  const filters: PolicyJobLinkFilters = { policy_id: "synthetic-policy-001", status: "review", page: 3, page_size: 50 };
  const href = new URL(buildPolicyJobLinksHref(filters), "http://site.local");
  assert.equal(href.pathname, POLICY_JOB_LINKS_PATH);
  assert.equal(href.searchParams.get("policy_id"), "synthetic-policy-001");
  assert.equal(href.searchParams.get("status"), "review");
  assert.equal(href.searchParams.get("page"), "3");
  assert.equal(href.searchParams.get("page_size"), "50");
  assert.equal(policyJobLinkApiPath(filters), "/policy-job-links?policy_id=synthetic-policy-001&status=review&page=3&page_size=50");
});

test("按政策筛选时提示所选政策，并可一键回到全部政策", () => {
  const html = render(FIXTURE_POLICY_JOB_LINKS_V1, { ...FILTERS, policy_id: "synthetic-policy-001", status: "review" });
  const notice = html("[data-policy-filter]");
  assert.equal(notice.attr("data-policy-filter"), "synthetic-policy-001");
  assert.match(notice.text(), /仅显示所选政策的证据链/);

  const clear = notice.find("a").filter((_, element) => html(element).text() === "查看全部政策").first();
  assert.ok(clear.length > 0, "a clear-filter link is shown");
  const clearHref = new URL(clear.attr("href") ?? "", "http://site.local");
  assert.equal(clearHref.searchParams.get("policy_id"), null);
  assert.equal(clearHref.searchParams.get("status"), "review", "clearing the policy keeps the status filter");
});

test("fixture API 按状态过滤并记录 loader 的请求参数", async () => {
  const all = await fetch(`${FIXTURE_ORIGIN}/api/site/career-insights/policy-job-links`);
  assert.equal(all.status, 200);
  const allBody = (await all.json()) as PolicyJobLinkListResponseV1;
  assert.equal(allBody.items.length, 2);

  const review = await fetch(`${FIXTURE_ORIGIN}/api/site/career-insights/policy-job-links?status=review&page=2&page_size=20`);
  assert.equal(review.status, 200);
  const reviewBody = (await review.json()) as PolicyJobLinkListResponseV1;
  assert.equal(reviewBody.items.length, 1);
  assert.equal(reviewBody.items[0]?.status, "review");
  assert.equal(reviewBody.total, 1);
  assert.deepEqual(reviewBody.filters, { status: "review", page: 2, page_size: 20 });
  assert.equal(policyJobLinkRequests.at(-1)?.get("status"), "review");

  const byPolicy = await fetch(`${FIXTURE_ORIGIN}/api/site/career-insights/policy-job-links?policy_id=synthetic-policy-002`);
  assert.equal(byPolicy.status, 200);
  const byPolicyBody = (await byPolicy.json()) as PolicyJobLinkListResponseV1;
  assert.equal(byPolicyBody.items.length, 1);
  assert.equal(byPolicyBody.items[0]?.policy_item_id, "synthetic-policy-002");
  assert.deepEqual(byPolicyBody.filters, { policy_id: "synthetic-policy-002", page: 1, page_size: 20 });

  const badStatus = await fetch(`${FIXTURE_ORIGIN}/api/site/career-insights/policy-job-links?status=excluded`);
  assert.equal(badStatus.status, 400);
  const badPage = await fetch(`${FIXTURE_ORIGIN}/api/site/career-insights/policy-job-links?page_size=101`);
  assert.equal(badPage.status, 400);
});
