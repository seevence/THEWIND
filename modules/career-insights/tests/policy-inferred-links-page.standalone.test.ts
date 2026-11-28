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

test("basis 与 policy_id 筛选解析：合法值、非法值与长度上限", () => {
  assert.deepEqual(
    parsePolicyInferredLinkFilters(
      new URLSearchParams("policy_id=synthetic-policy-007&basis=company_industry&page=2&page_size=5"),
    ),
    { ok: true, filters: { policy_id: "synthetic-policy-007", basis: "company_industry", page: 2, page_size: 5 } },
  );
  for (const basis of ["other", ""]) assertLoaderRejects400(`basis=${basis}`, "basis");
  assertLoaderRejects400("policy_id=", "policy_id");
  assertLoaderRejects400("policy_id=%20%20", "policy_id");
  assertLoaderRejects400(`policy_id=${"a".repeat(201)}`, "policy_id");
});

test("地址与 API 路径使用同一份筛选序列化，顺序为 policy_id,basis,page,page_size", () => {
  const filters: PolicyInferredLinkFilters = { page: 3, page_size: 50 };
  const href = new URL(buildPolicyInferredLinksHref(filters), "http://site.local");
  assert.equal(href.pathname, POLICY_INFERRED_LINKS_PATH);
  assert.equal(href.searchParams.get("page"), "3");
  assert.equal(href.searchParams.get("page_size"), "50");
  assert.equal(policyInferredLinkApiPath(filters), "/policy-inferred-links?page=3&page_size=50");

  const filtered: PolicyInferredLinkFilters = {
    policy_id: "synthetic-policy-007",
    basis: "chain_adjacency",
    page: 3,
    page_size: 50,
  };
  assert.equal(
    policyInferredLinkApiPath(filtered),
    "/policy-inferred-links?policy_id=synthetic-policy-007&basis=chain_adjacency&page=3&page_size=50",
  );
});

test("依据 chips 带全量 count，切换时保留政策筛选并标出当前项", () => {
  const html = render(FIXTURE_POLICY_INFERRED_LINKS_V1, {
    page: 1,
    page_size: 20,
    policy_id: "synthetic-policy-007",
  });

  assert.equal(html('[data-inferred-basis-filter="company_industry"]').text(), "公司行业命中（1）");
  assert.equal(html('[data-inferred-basis-filter="chain_adjacency"]').text(), "产业链相邻（1）");
  assert.equal(html('[data-inferred-basis-filter="all"]').attr("aria-current"), "page");
  assert.equal(html('[data-inferred-basis-filter="company_industry"]').attr("aria-current"), undefined);

  const adjacentHref = new URL(
    html('[data-inferred-basis-filter="chain_adjacency"]').attr("href")!,
    "http://site.local",
  );
  assert.equal(adjacentHref.searchParams.get("basis"), "chain_adjacency");
  assert.equal(adjacentHref.searchParams.get("policy_id"), "synthetic-policy-007", "切换依据时保留政策筛选");
  assert.equal(adjacentHref.searchParams.get("page"), "1");
  assert.equal(adjacentHref.searchParams.get("page_size"), "20");

  const allHref = new URL(html('[data-inferred-basis-filter="all"]').attr("href")!, "http://site.local");
  assert.equal(allHref.searchParams.get("policy_id"), "synthetic-policy-007");
  assert.equal(allHref.searchParams.get("basis"), null);
});

test("政策 chips 截断标题并带 count，切换时保留依据筛选", () => {
  const longTitle = "示例政策：这是一个非常非常长的政策标题用于验证截断（虚构）";
  const links = {
    ...FIXTURE_POLICY_INFERRED_LINKS_V1,
    facets: {
      policies: [{ policy_item_id: "synthetic-policy-long", title: longTitle, count: 7 }],
      bases: FIXTURE_POLICY_INFERRED_LINKS_V1.facets.bases,
    },
  };
  const html = render(links, { page: 2, page_size: 20, basis: "chain_adjacency" });

  const chip = html('[data-inferred-policy-filter="synthetic-policy-long"]');
  assert.equal(chip.text(), `${longTitle.slice(0, 18)}…（7）`);
  assert.ok(chip.text().endsWith("…（7）"), "超长标题截到 18 字再补省略号");
  assert.equal(html('[data-inferred-policy-filter="all"]').text(), "全部政策");
  assert.equal(html('[data-inferred-policy-filter="all"]').attr("aria-current"), "page");

  const href = new URL(chip.attr("href")!, "http://site.local");
  assert.equal(href.searchParams.get("policy_id"), "synthetic-policy-long");
  assert.equal(href.searchParams.get("basis"), "chain_adjacency", "切换政策时保留依据筛选");
  assert.equal(href.searchParams.get("page"), "1");

  const marked = render(FIXTURE_POLICY_INFERRED_LINKS_V1, {
    page: 1,
    page_size: 20,
    basis: "chain_adjacency",
    policy_id: "synthetic-policy-008",
  });
  assert.equal(marked('[data-inferred-basis-filter="chain_adjacency"]').attr("aria-current"), "page");
  assert.equal(marked('[data-inferred-policy-filter="synthetic-policy-008"]').attr("aria-current"), "page");
  assert.equal(marked('[data-inferred-policy-filter="synthetic-policy-007"]').attr("aria-current"), undefined);
  assert.equal(marked('[data-inferred-policy-filter="synthetic-policy-007"]').text(), "示例政策：新型储能规模化发展（虚构）（1）");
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

test("fixture API 按 basis/policy_id 过滤且 facets 保持全量", async () => {
  const response = await fetch(
    `${FIXTURE_ORIGIN}/api/site/career-insights/policy-inferred-links?basis=chain_adjacency&policy_id=synthetic-policy-008&page=1&page_size=5`,
  );
  assert.equal(response.status, 200);
  const body = (await response.json()) as PolicyInferredLinkListResponseV1;
  assert.equal(body.items.length, 1);
  assert.equal(body.items[0]?.basis, "chain_adjacency");
  assert.equal(body.items[0]?.policy_item_id, "synthetic-policy-008");
  assert.equal(body.total, 1);
  assert.deepEqual(body.facets, FIXTURE_POLICY_INFERRED_LINKS_V1.facets, "facets 不随筛选变化");
  assert.deepEqual(body.filters, {
    policy_id: "synthetic-policy-008",
    basis: "chain_adjacency",
    page: 1,
    page_size: 5,
  });
  assert.equal(policyInferredLinkRequests.at(-1)?.get("basis"), "chain_adjacency");
  assert.equal(policyInferredLinkRequests.at(-1)?.get("policy_id"), "synthetic-policy-008");

  for (const query of ["basis=other", "basis=", "policy_id=", `policy_id=${"a".repeat(201)}`]) {
    const bad = await fetch(`${FIXTURE_ORIGIN}/api/site/career-insights/policy-inferred-links?${query}`);
    assert.equal(bad.status, 400, query);
  }
});
