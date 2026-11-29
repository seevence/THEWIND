import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  FEISHU_CSRF_PATH,
  FEISHU_LIST_PATH,
  FEISHU_SOURCES,
  FEISHU_SOURCE_SPECS,
  createFeishuOfficialCareersAdapter,
  feishuPortalUrl,
  parseFeishuCsrf,
  parseFeishuListLenient,
  parseFeishuPublishTime,
} from "../collector/adapters/feishu-official-careers.ts";
import {
  AccessBlockedError,

  ParseFailedError,
  SchemaChangedError,
} from "../collector/fetch/errors.ts";
import type { FetchTransport, PageRequest, TransportResponse } from "../collector/fetch/transport.ts";

const SAMPLES_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "../collector/evidence/samples",
);

function response(
  request: PageRequest,
  body: string,
  status = 200,
  headers: Record<string, string> = { "content-type": "application/json" },
): TransportResponse {
  return {
    status,
    requestUrl: request.url,
    finalUrl: request.url,
    contentType: headers["content-type"] ?? null,
    headers,
    body: Buffer.from(body, "utf8"),
    fetchedAt: "2026-11-28T00:00:00.000Z",
  };
}

function csrfBody(token = "unit-token") {
  return JSON.stringify({ code: 0, data: { token }, message: "ok", error: null });
}

function csrfHeaders(token = "unit-token") {
  return {
    "content-type": "application/json",
    "set-cookie": `atsx-csrf-token=${encodeURIComponent(token)}; Path=/; Domain=nio.jobs.feishu.cn; Max-Age=604800; Secure`,
  };
}

function job(id: string, title: string, description = "职责", requirement = "要求") {
  return {
    id,
    title,
    description,
    requirement,
    recruit_type: { name: "全职", parent: { name: "社招" } },
    city_list: [{ name: "上海" }],
    publish_time: 1793165216825,
  };
}

function listBody(items: unknown[], count: number) {
  return JSON.stringify({ code: 0, data: { job_post_list: items, count, extra: "{}" } });
}

function fakeTransport(
  handler: (request: PageRequest) => TransportResponse,
): { transport: FetchTransport; calls: PageRequest[] } {
  const calls: PageRequest[] = [];
  return {
    calls,
    transport: {
      async fetchPage(request: PageRequest) {
        calls.push(request);
        return handler(request);
      },
    },
  };
}

test("FEISHU_SOURCES 与规格一一对应，入口与中文名固定", () => {
  assert.equal(FEISHU_SOURCE_SPECS.length, FEISHU_SOURCES.length);
  for (const spec of FEISHU_SOURCE_SPECS) {
    const definition = FEISHU_SOURCES.find((item) => item.source_key === spec.sourceKey);
    assert.ok(definition !== undefined, spec.sourceKey);
    assert.equal(definition.kind, "company_careers");
    assert.equal(definition.access, "http");
    assert.equal(definition.enabled, true);
    assert.equal(definition.label, spec.label);
    assert.equal(definition.entry_url, feishuPortalUrl(spec.tenant));
  }
  assert.equal(new Set(FEISHU_SOURCE_SPECS.map((spec) => spec.tenant)).size, FEISHU_SOURCE_SPECS.length);
  assert.equal(new Set(FEISHU_SOURCE_SPECS.map((spec) => spec.sourceKey)).size, FEISHU_SOURCE_SPECS.length);
});

test("CSRF 解析取 token 与 atsx-csrf-token Cookie，缺失即结构变更", () => {
  const parsed = parseFeishuCsrf(Buffer.from(csrfBody("abc")), csrfHeaders("abc"));
  assert.equal(parsed.token, "abc");
  assert.equal(parsed.cookie, "atsx-csrf-token=abc");
  assert.throws(() => parseFeishuCsrf(Buffer.from(csrfBody("abc")), {}), SchemaChangedError);
  assert.throws(
    () => parseFeishuCsrf(Buffer.from(JSON.stringify({ code: 0, data: {} })), csrfHeaders()),
    SchemaChangedError,
  );
});

test("发布时间只接受合理毫秒时间戳", () => {
  const now = Date.parse("2026-11-28T00:00:00.000Z");
  assert.equal(parseFeishuPublishTime(0, now), null);
  assert.equal(parseFeishuPublishTime(-1, now), null);
  assert.equal(parseFeishuPublishTime(now + 10 * 24 * 60 * 60 * 1000, now), null);
  assert.equal(parseFeishuPublishTime(1793165216825, now), "2026-10-28T05:26:56.825Z");
});

test("适配器先取 CSRF，再按请求体 offset 分页，字段映射到原始岗位", async () => {
  const { transport, calls } = fakeTransport((request) => {
    if (request.url.includes(FEISHU_CSRF_PATH)) {
      return response(request, csrfBody("unit-token"), 200, csrfHeaders("unit-token"));
    }
    const body = JSON.parse(request.body ?? "{}") as { offset: number };
    if (body.offset === 0) {
      return response(request, listBody([job("1", "电气工程师"), job("2", "嵌入式软件工程师")], 45));
    }
    return response(request, listBody([job("3", "PLC工程师"), job("4", "硬件工程师")], 45));
  });
  const adapter = createFeishuOfficialCareersAdapter(transport, {
    tenant: "nio",
    sourceKey: "nio-feishu-careers",
    companyName: "蔚来",
  });
  const { jobs, coverage } = await adapter.collect(undefined, { pageLimit: 2 });
  assert.equal(jobs.length, 4);
  assert.deepEqual(coverage, {
    covered_pages: 2,
    total_pages: 3,
    covered_jobs: 4,
    total_jobs: 45,
    complete: false,
  });
  assert.deepEqual(
    jobs.map((item) => item.title),
    ["电气工程师", "嵌入式软件工程师", "PLC工程师", "硬件工程师"],
  );
  assert.equal(jobs[0]?.company_name, "蔚来");
  assert.equal(jobs[0]?.source_key, "nio-feishu-careers");
  assert.equal(jobs[0]?.official_url, feishuPortalUrl("nio"));
  assert.deepEqual(jobs[0]?.hints.locations, ["上海"]);
  assert.equal(jobs[0]?.hints.employment_type, "experienced");
  assert.equal(jobs[0]?.published_at, "2026-10-28T05:26:56.825Z");
  assert.equal(jobs[0]?.raw_text, "职责\n\n要求");
  assert.equal(calls.length, 3);
  assert.ok(calls[0]?.url.endsWith(FEISHU_CSRF_PATH));
  assert.deepEqual(JSON.parse(calls[1]?.body ?? "{}"), { limit: 20, offset: 0 });
  assert.deepEqual(JSON.parse(calls[2]?.body ?? "{}"), { limit: 20, offset: 20 });
  assert.equal(calls[1]?.headers["x-csrf-token"], "unit-token");
  assert.equal(calls[1]?.headers["cookie"], "atsx-csrf-token=unit-token");
});

test("后续页空数组视为翻页到底，保留已采结果", async () => {
  const { transport } = fakeTransport((request) => {
    if (request.url.includes(FEISHU_CSRF_PATH)) {
      return response(request, csrfBody(), 200, csrfHeaders());
    }
    const body = JSON.parse(request.body ?? "{}") as { offset: number };
    if (body.offset === 0) {
      return response(request, listBody([job("1", "算法工程师")], 100));
    }
    return response(request, listBody([], 100));
  });
  const adapter = createFeishuOfficialCareersAdapter(transport, {
    tenant: "li",
    sourceKey: "li-feishu-careers",
    companyName: "理想汽车",
  });
  const { jobs } = await adapter.collect(undefined, { pageLimit: 3 });
  assert.equal(jobs.length, 1);
});

test("首页完整空数组返回成功快照，CSRF 405 归为 access_blocked", async () => {
  const empty = fakeTransport((request) => {
    if (request.url.includes(FEISHU_CSRF_PATH)) {
      return response(request, csrfBody(), 200, csrfHeaders());
    }
    return response(request, listBody([], 0));
  });
  const adapter = createFeishuOfficialCareersAdapter(empty.transport, {
    tenant: "xiaopeng",
    sourceKey: "xiaopeng-feishu-careers",
    companyName: "小鹏集团",
  });
  const emptyResult = await adapter.collect();
  assert.deepEqual(emptyResult, {
    jobs: [],
    coverage: {
      covered_pages: 1,
      total_pages: 0,
      covered_jobs: 0,
      total_jobs: 0,
      complete: true,
    },
  });

  const blocked = fakeTransport((request) => response(request, "", 405));
  const blockedAdapter = createFeishuOfficialCareersAdapter(blocked.transport, {
    tenant: "xiaopeng",
    sourceKey: "xiaopeng-feishu-careers",
    companyName: "小鹏集团",
  });
  await assert.rejects(blockedAdapter.collect(), AccessBlockedError);
});

test("全部条目缺正文时拒绝静默丢弃", async () => {
  const { transport } = fakeTransport((request) => {
    if (request.url.includes(FEISHU_CSRF_PATH)) {
      return response(request, csrfBody(), 200, csrfHeaders());
    }
    return response(
      request,
      listBody([{ id: "1", title: "无正文岗位", description: null, requirement: null }], 1),
    );
  });
  const adapter = createFeishuOfficialCareersAdapter(transport, {
    tenant: "li",
    sourceKey: "li-feishu-careers",
    companyName: "理想汽车",
  });
  await assert.rejects(adapter.collect(), ParseFailedError);
});

test("真实样本可解析，且保留职责与要求正文", async () => {
  const body = await readFile(
    join(SAMPLES_DIR, "nio-feishu-careers/samples/list-1.json"),
    "utf8",
  );
  const page = parseFeishuListLenient(body);
  assert.ok(page.summaries.length > 0);
  assert.ok(page.total !== null && page.total > 0);
  const first = page.summaries[0];
  assert.ok(first !== undefined);
  assert.ok(first.title.length > 0);
  assert.ok(first.description !== null || first.requirement !== null);
});
