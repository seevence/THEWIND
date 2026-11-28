// 政策—岗位推断关联页面，standalone：用 fixture API 与纯展示组件验证两类推断依据的渲染、
// 「非政策原文证据」警告、分页地址与 fixture 端点的参数校验；页面 JSX（loader/meta）不在这里跑。
import assert from "node:assert/strict";
import { once } from "node:events";
import { after, test } from "node:test";
import * as cheerio from "cheerio";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import type { PolicyInferredLinkListResponseV1 } from "../contracts/index.ts";
import { FIXTURE_POLICY_INFERRED_LINKS_V1 } from "../fixtures/api.ts";
import {
  POLICY_INFERRED_LINK_PAGE_SIZE,
  POLICY_INFERRED_LINKS_PATH,
  buildPolicyInferredLinksHref,
  parsePolicyInferredLinkFilters,
  parsePolicyInferredLinkFiltersOrThrow,
  policyInferredLinkApiPath,
  type PolicyInferredLinkFilters,
} from "../web/policy-inferred-links.ts";
import { PolicyInferredLinkList } from "../web/components/PolicyInferredLinkList.ts";
import { fixtureServer, policyInferredLinkRequests } from "../web/fixture-server.ts";

const PORT = Number(process.env.CAREER_FIXTURE_PORT) || 3101;
const FIXTURE_ORIGIN = `http://127.0.0.1:${PORT}`;
const FILTERS: PolicyInferredLinkFilters = { page: 1, page_size: POLICY_INFERRED_LINK_PAGE_SIZE };

if (!fixtureServer.listening) await once(fixtureServer, "listening");
after(() => new Promise<void>((resolve) => {
  fixtureServer.closeAllConnections();
  fixtureServer.close(() => resolve());
}));

function render(links: PolicyInferredLinkListResponseV1, filters: PolicyInferredLinkFilters): cheerio.CheerioAPI {
  const html = renderToStaticMarkup(
    createElement(
      MemoryRouter,
      { initialEntries: [POLICY_INFERRED_LINKS_PATH] },
      createElement(PolicyInferredLinkList, { links, filters }),
    ),
  );
  return cheerio.load(html);
}

/** 与 loader 同款抛法（react-router 的 data()），沿用 400 错误页机制。 */
function assertLoaderRejects400(query: string, parameter: string): void {
  const result = parsePolicyInferredLinkFilters(new URLSearchParams(query));
  assert.deepEqual(result, { ok: false, error: { code: "invalid_parameter", parameter } });
  assert.throws(() => parsePolicyInferredLinkFiltersOrThrow(new URLSearchParams(query)), (error: unknown) => {
    const rejection = error as { data?: { error?: { code?: string; parameter?: string } }; init?: { status?: number } };
    return rejection.init?.status === 400
      && rejection.data?.error?.code === "invalid_parameter"
      && rejection.data.error.parameter === parameter;
  }, `${query} should answer 400 instead of being dropped`);
}

test("页面显著标明推断图层，并分别渲染公司行业命中与产业链相邻", () => {
  const html = render(FIXTURE_POLICY_INFERRED_LINKS_V1, FILTERS);

  const banner = html("[data-inferred-banner]");
  assert.equal(banner.length, 1, "the warning banner exists");
  assert.match(banner.text(), /推断图层：非政策原文证据/);
  assert.match(banner.text(), /不是政策原文证据/, "the banner explains it is not evidence");

  const rows = html("[data-policy-inferred-link]");
  assert.equal(rows.length, 2);

  const company = rows.filter((_, element) => html(element).attr("data-basis") === "company_industry");
  assert.equal(company.length, 1);
  const companyText = company.text();
  assert.match(companyText, /公司行业命中/, "basis label is shown in Chinese");
  assert.match(companyText, /热安全工程师/);
  assert.match(companyText, /虚构珠海储能科技有限公司/);
  assert.match(companyText, /新型储能规模化发展/);
  assert.match(companyText, /电力电子\/新型储能/, "target chain is shown");
  assert.match(companyText, /公司行业规则命中/);
  assert.equal(company.find("[data-adjacency]").length, 0, "company_industry has no adjacency path");

  const adjacent = rows.filter((_, element) => html(element).attr("data-basis") === "chain_adjacency");
  assert.equal(adjacent.length, 1);
  const adjacentText = adjacent.text();
  assert.match(adjacentText, /产业链相邻/, "basis label is shown in Chinese");
  assert.match(adjacentText, /模拟芯片设计工程师/);
  assert.match(adjacentText, /虚构南芯半导体有限公司/);
  assert.match(adjacentText, /先进制造业集群建设/);
  assert.match(adjacentText, /邻接路径：电力电子\/新型储能 →（上游相邻）半导体/, "adjacency path is explained");

  assert.match(html.text(), /不作为政策原文证据或因果结论/, "limitations are disclosed");
});

test("空态说明推断层没有条目不代表没有关联", () => {
  const html = render(
    {
      ...FIXTURE_POLICY_INFERRED_LINKS_V1,
      items: [],
      total: 0,
    },
    FILTERS,
  );
  assert.equal(html("[data-policy-inferred-link]").length, 0);
  assert.match(html.text(), /推断层没有条目不代表没有关联/);
});

test("分页筛选解析：默认值、合法分页与非法参数", () => {
  assert.deepEqual(parsePolicyInferredLinkFilters(new URLSearchParams("")), {
    ok: true,
    filters: { page: 1, page_size: POLICY_INFERRED_LINK_PAGE_SIZE },
  });
  assert.deepEqual(parsePolicyInferredLinkFilters(new URLSearchParams("page=2&page_size=50")), {
    ok: true,
    filters: { page: 2, page_size: 50 },
  });

  for (const page of ["0", "abc", "10001"]) assertLoaderRejects400(`page=${page}`, "page");
  for (const size of ["0", "abc", "101"]) assertLoaderRejects400(`page_size=${size}`, "page_size");
});

test("地址与 API 路径使用同一份分页序列化", () => {
  const filters: PolicyInferredLinkFilters = { page: 3, page_size: 50 };
  const href = new URL(buildPolicyInferredLinksHref(filters), "http://site.local");
  assert.equal(href.pathname, POLICY_INFERRED_LINKS_PATH);
  assert.equal(href.searchParams.get("page"), "3");
  assert.equal(href.searchParams.get("page_size"), "50");
  assert.equal(policyInferredLinkApiPath(filters), "/policy-inferred-links?page=3&page_size=50");
});

test("fixture API 按分页切片并记录 loader 的请求参数", async () => {
  const first = await fetch(`${FIXTURE_ORIGIN}/api/site/career-insights/policy-inferred-links`);
  assert.equal(first.status, 200);
  const firstBody = (await first.json()) as PolicyInferredLinkListResponseV1;
  assert.equal(firstBody.items.length, 2);
  assert.equal(firstBody.total, 2);

  const second = await fetch(`${FIXTURE_ORIGIN}/api/site/career-insights/policy-inferred-links?page=2&page_size=1`);
  assert.equal(second.status, 200);
  const secondBody = (await second.json()) as PolicyInferredLinkListResponseV1;
  assert.equal(secondBody.items.length, 1);
  assert.equal(secondBody.items[0]?.basis, "chain_adjacency");
  assert.equal(secondBody.total, 2);
  assert.deepEqual(secondBody.filters, { page: 2, page_size: 1 });
  assert.equal(policyInferredLinkRequests.at(-1)?.get("page"), "2");

  const badPage = await fetch(`${FIXTURE_ORIGIN}/api/site/career-insights/policy-inferred-links?page_size=101`);
  assert.equal(badPage.status, 400);
  const badParam = await fetch(`${FIXTURE_ORIGIN}/api/site/career-insights/policy-inferred-links?status=review`);
  assert.equal(badParam.status, 400);
});
