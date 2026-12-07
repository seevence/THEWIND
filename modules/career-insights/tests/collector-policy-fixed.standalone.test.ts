import assert from "node:assert/strict";
import { test } from "node:test";
import {
  FIXED_POLICY_SPECS,
  type FixedPolicySourceSpec,
} from "../collector/adapters/policy-fixed-specs.ts";
import { createFixedPolicyAdapter } from "../collector/adapters/policy-fixed.ts";
import { CAREER_SOURCE_DEFINITIONS } from "../collector/sources.ts";
import { ParseFailedError } from "../collector/fetch/errors.ts";
import type { FetchTransport, PageRequest, TransportResponse } from "../collector/fetch/transport.ts";

const OUTLINE_URL = "https://www.gov.cn/yaowen/liebiao/202603/content_7062633.htm";
const SUGGESTION_URL = "https://www.gov.cn/gongbao/2025/issue_12386/202511/content_7047415.html";
const EXPLANATION_URL = "https://www.gov.cn/gongbao/2025/issue_12386/202511/content_7047414.html";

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

function fixedSpec(): FixedPolicySourceSpec {
  const spec = FIXED_POLICY_SPECS.find(
    (candidate) => candidate.sourceKey === "national-fiveyear-plan-policy",
  );
  assert.ok(spec, "缺少 national-fiveyear-plan-policy 登记");
  return spec;
}

function page(input: {
  readonly title: string;
  readonly date?: string;
  readonly body: string;
}): string {
  const meta =
    input.date === undefined
      ? ""
      : `<meta name="firstpublishedtime" content="${input.date}-09:00:00">`;
  return [
    "<html><head>",
    `<title>${input.title}__中国政府网</title>`,
    meta,
    "</head><body>",
    `<h1>${input.title}</h1>`,
    `<div id="UCAP-CONTENT">${input.body}</div>`,
    "</body></html>",
  ].join("");
}

function stubTransport(htmlByUrl: ReadonlyMap<string, string>): FetchTransport {
  return {
    async fetchPage(request: PageRequest) {
      const html = htmlByUrl.get(request.url);
      if (html === undefined) throw new Error(`未准备的请求：${request.url}`);
      return response(html, request.url);
    },
  };
}

const SPEC = fixedSpec();

test("固定全文源在注册表中启用，入口取第一篇官方原文", () => {
  const definition = CAREER_SOURCE_DEFINITIONS.find(
    (item) => item.source_key === SPEC.sourceKey,
  );
  assert.ok(definition);
  assert.equal(definition.kind, "government_policy");
  assert.equal(definition.enabled, true);
  assert.equal(definition.label, SPEC.label);
  assert.equal(definition.entry_url, OUTLINE_URL);
  assert.match(definition.notes, /第十五个五年规划/);
  assert.deepEqual(
    SPEC.documents.map((document) => document.url),
    [OUTLINE_URL, SUGGESTION_URL, EXPLANATION_URL],
  );
});

test("三篇固定全文均产出政策记录，标题/机关/日期/正文按登记信息落库", async () => {
  const transport = stubTransport(
    new Map([
      [
        OUTLINE_URL,
        page({
          title: "中华人民共和国国民经济和社会发展第十五个五年规划纲要",
          date: "2026-03-13",
          body: "新华社北京3月13日电 中华人民共和国国民经济和社会发展第十五个五年规划纲要，全文内容用于验证固定全文源解析。本段为测试占位正文，确保长度达到详情解析下限，覆盖标题、机关、日期与正文抽取。",
        }),
      ],
      [
        SUGGESTION_URL,
        page({
          title: "中共中央关于制定国民经济和社会发展第十五个五年规划的建议",
          date: "2025-11-10",
          body: "中共中央关于制定国民经济和社会发展第十五个五年规划的建议，全文内容用于验证固定全文源解析。本段为测试占位正文，确保长度达到详情解析下限，覆盖标题、机关、日期与正文抽取。",
        }),
      ],
      [
        EXPLANATION_URL,
        page({
          title: "关于《中共中央关于制定国民经济和社会发展第十五个五年规划的建议》的说明",
          date: "2025-11-10",
          body: "受中央政治局委托，现就《中共中央关于制定国民经济和社会发展第十五个五年规划的建议》起草的有关情况向全会作说明。本段为测试占位正文，确保长度达到详情解析下限。",
        }),
      ],
    ]),
  );
  const adapter = createFixedPolicyAdapter(transport, SPEC, { sleep: async () => undefined });

  const policies = await adapter.collect();
  assert.equal(policies.length, 3);
  assert.deepEqual(
    policies.map((policy) => policy.policy_item_id),
    ["content_7062633", "content_7047415", "content_7047414"],
  );
  assert.equal(policies[0]?.title, "中华人民共和国国民经济和社会发展第十五个五年规划纲要");
  assert.equal(policies[0]?.issuer, "全国人民代表大会");
  assert.equal(policies[0]?.published_at, "2026-03-13");
  assert.equal(policies[1]?.title, "中共中央关于制定国民经济和社会发展第十五个五年规划的建议");
  assert.equal(policies[1]?.issuer, "中共中央");
  assert.equal(policies[1]?.published_at, "2025-11-10");
  assert.equal(
    policies[2]?.title,
    "关于《中共中央关于制定国民经济和社会发展第十五个五年规划的建议》的说明",
  );
  assert.equal(policies[2]?.issuer, "习近平");
  assert.equal(policies[2]?.published_at, "2025-11-10");
  for (const policy of policies) {
    assert.equal(policy.source_tier, "government_official");
    assert.match(policy.official_url, /^https:\/\/www\.gov\.cn\//);
    assert.ok(policy.evidence_excerpt.length > 0);
    assert.ok(policy.evidence_excerpt.length <= 200);
    assert.ok((policy.body_text ?? "").length >= policy.evidence_excerpt.length);
    assert.ok(policy.theme_ids.length <= 3);
  }
});

test("详情页缺少发布日期时回退登记日期", async () => {
  const transport = stubTransport(
    new Map([
      [
        OUTLINE_URL,
        page({
          title: "中华人民共和国国民经济和社会发展第十五个五年规划纲要",
          body: "没有 meta 发布时间的全文页，仍应按登记日期入库，而不是丢弃这条核心规划。本段为测试占位正文，确保长度达到详情解析下限，验证兜底日期逻辑。",
        }),
      ],
      [
        SUGGESTION_URL,
        page({
          title: "中共中央关于制定国民经济和社会发展第十五个五年规划的建议",
          body: "没有 meta 发布时间的全文页，仍应按登记日期入库，而不是丢弃这条核心规划。本段为测试占位正文，确保长度达到详情解析下限，验证兜底日期逻辑。",
        }),
      ],
      [
        EXPLANATION_URL,
        page({
          title: "关于《中共中央关于制定国民经济和社会发展第十五个五年规划的建议》的说明",
          body: "没有 meta 发布时间的全文页，仍应按登记日期入库，而不是丢弃这条核心规划。本段为测试占位正文，确保长度达到详情解析下限，验证兜底日期逻辑。",
        }),
      ],
    ]),
  );
  const adapter = createFixedPolicyAdapter(transport, SPEC, { sleep: async () => undefined });

  const policies = await adapter.collect();
  assert.deepEqual(
    policies.map((policy) => policy.published_at),
    ["2026-03-13", "2025-11-10", "2025-11-10"],
  );
});

test("正文选择器失效时整源 ParseFailedError，不静默只返回另一篇", async () => {
  const transport = stubTransport(
    new Map([
      [
        OUTLINE_URL,
        page({
          title: "中华人民共和国国民经济和社会发展第十五个五年规划纲要",
          date: "2026-03-13",
          body: "纲要正文足够长，用于验证另一篇正文容器失效时整源必须失败，而不是静默只返回这一篇。本段为测试占位正文，确保长度达到详情解析下限。",
        }),
      ],
      [
        SUGGESTION_URL,
        "<html><head><title>页面改版</title></head><body><div class=\"empty\">改版后正文容器不存在。</div></body></html>",
      ],
      [
        EXPLANATION_URL,
        page({
          title: "关于《中共中央关于制定国民经济和社会发展第十五个五年规划的建议》的说明",
          date: "2025-11-10",
          body: "受中央政治局委托，现就《建议》起草的有关情况向全会作说明。本段为测试占位正文，确保长度达到详情解析下限。",
        }),
      ],
    ]),
  );
  const adapter = createFixedPolicyAdapter(transport, SPEC, { sleep: async () => undefined });

  await assert.rejects(adapter.collect(), (error: unknown) => {
    assert.ok(error instanceof ParseFailedError);
    assert.equal(error.failureType, "parse_failed");
    assert.equal(error.sourceKey, SPEC.sourceKey);
    assert.match(error.message, /1\/3/);
    assert.match(error.message, /content_7047415/);
    return true;
  });
});
