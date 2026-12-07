// 配置驱动政策源：列表/详情解析、标题清洗、同域过滤与采集编排。用固定 HTML 样本，不发起网络。
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cleanPolicyTitle,
  createGenericPolicyAdapter,
  genericPolicyItemId,
  parseGenericPolicyDetail,
  parseGenericPolicyList,
} from "../collector/adapters/policy-generic.ts";
import type { GenericPolicySpec } from "../collector/adapters/policy-generic.ts";
import type { FetchTransport, PageRequest, TransportResponse } from "../collector/fetch/transport.ts";

const LIST_HTML = `<html><body>
  <ul class="list">
    <li><a href="/art/2026/12/a.html">政策一全文 2026-12-01</a></li>
    <li><a href="/art/2026/12/b.html" title="政策二全文"></a><span>2026-11-30</span></li>
    <li><a href="/nav/">导航目录</a></li>
    <li><a href="https://other.gov.cn/x.html">外链政策全文 2026-01-01</a></li>
  </ul>
</body></html>`;

const DETAIL_HTML = `<html><head><meta name="PubDate" content="2026-12-02 10:00"></head>
<body><div class="TRS_Editor"><p>第一条 为做好就业工作，制定本办法。第二条 本办法适用于所有用人单位和劳动者。第三条 各地应结合实际制定实施细则。联系邮箱 a@b.com。</p></div></body></html>`;

const spec: GenericPolicySpec = {
  // 用已登记的真实 key，适配器会从 CAREER_SOURCE_DEFINITIONS 取定义；本测试只验证解析与编排。
  sourceKey: "mof-policy",
  label: "测试政策源",
  issuer: "测试机关",
  listUrl: "http://example.com/list.html",
  itemSelector: "ul.list li",
  bodySelector: "div.TRS_Editor",
  notes: "测试",
};

function response(body: string, url: string): TransportResponse {
  return {
    status: 200,
    requestUrl: url,
    finalUrl: url,
    contentType: "text/html; charset=utf-8",
    headers: { "content-type": "text/html; charset=utf-8" },
    body: Buffer.from(body),
    fetchedAt: "2026-12-07T00:00:00.000Z",
  };
}

test("列表解析：标题回退 title 属性、条目带日期、过滤导航与外链（可选）", () => {
  const all = parseGenericPolicyList(LIST_HTML, spec.listUrl, spec);
  assert.deepEqual(all.map((item) => item.title), ["政策一全文", "政策二全文", "外链政策全文"]);
  assert.deepEqual(all.map((item) => item.publishedAt), ["2026-12-01", "2026-11-30", "2026-01-01"]);

  const sameHost = parseGenericPolicyList(LIST_HTML, spec.listUrl, { ...spec, sameHostOnly: true });
  assert.deepEqual(sameHost.map((item) => item.title), ["政策一全文", "政策二全文"]);
});

test("通用政策 ID：content.html / index.shtml 这类同名详情用父目录区分，避免整源撞成一个 ID", () => {
  assert.equal(genericPolicyItemId("http://www.sasac.gov.cn/n2588035/c36072336/content.html"), "c36072336-content");
  assert.equal(
    genericPolicyItemId("https://jyt.ln.gov.cn/jyt/gk/jywj/jytwj/2026082815553135232/index.shtml"),
    "2026082815553135232-index",
  );
  assert.equal(
    genericPolicyItemId("https://jyt.shaanxi.gov.cn/gk/zc/gfxwj/202601/t20260104_3602129.html"),
    "t20260104_3602129",
  );
});

test("标题清洗：去掉末尾日期与列表序号，不误伤标题里的年度", () => {
  assert.equal(cleanPolicyTitle("关于做好2026年度就业工作的通知 2026-12-01"), "关于做好2026年度就业工作的通知");
  assert.equal(cleanPolicyTitle("· 政策标题 [12-01]"), "政策标题");
  assert.equal(cleanPolicyTitle("2026年度就业工作通知"), "2026年度就业工作通知");
});

test("详情解析：剔除 script、取正文、日期优先 meta，正文缺失抛错", () => {
  const detail = parseGenericPolicyDetail(DETAIL_HTML, "http://example.com/a.html", spec, "2026-11-01");
  assert.equal(detail.publishedAt, "2026-12-02");
  assert.match(detail.bodyRaw, /第一条 为做好就业工作/);
  assert.throws(
    () => parseGenericPolicyDetail("<html><body>空</body></html>", "http://example.com/a.html", spec, null),
    /正文为空或过短/,
  );
});

test("适配器只依赖注入传输，按列表顺序产出政策并脱敏联系方式", async () => {
  const calls: PageRequest[] = [];
  const transport: FetchTransport = {
    async fetchPage(request) {
      calls.push(request);
      return response(request.url.endsWith("list.html") ? LIST_HTML : DETAIL_HTML, request.url);
    },
  };
  const adapter = createGenericPolicyAdapter(transport, { ...spec, maxItems: 2 }, { sleep: async () => {} });
  const items = await adapter.collect();
  assert.equal(items.length, 2);
  assert.equal(items[0]?.issuer, "测试机关");
  assert.equal(items[0]?.published_at, "2026-12-02");
  assert.equal(items[0]?.title, "政策一全文");
  assert.match(items[0]?.body_text ?? "", /联系方式已隐去/);
  assert.deepEqual(calls.map((call) => call.url), [
    "http://example.com/list.html",
    "http://example.com/art/2026/12/a.html",
    "http://example.com/art/2026/12/b.html",
  ]);
});
