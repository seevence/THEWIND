import assert from "node:assert/strict";
import { createCipheriv } from "node:crypto";
import { test } from "node:test";
import {
  MOKA_AES_IV,
  decryptMokaEnvelope,
  parseMokaDetail,
  parseMokaListLenient,
  stripMokaHtml,
  toMokaRawJob,
} from "../collector/adapters/moka-official-careers.ts";
import type { MokaJobSummary, MokaSourceSpec } from "../collector/adapters/moka-official-careers.ts";
import { EmptyResultError, ParseFailedError, SchemaChangedError } from "../collector/fetch/errors.ts";

const KEY = "0123456789abcdef";
const SPEC: MokaSourceSpec = {
  tenant: "demo",
  siteId: 1001,
  hireMode: "campus",
  sourceKey: "demo-moka-careers",
  companyName: "演示公司",
  label: "演示公司官方招聘（Moka）",
};

function envelope(payload: unknown, key = KEY, iv = MOKA_AES_IV): string {
  const cipher = createCipheriv("aes-128-cbc", Buffer.from(key, "utf8"), Buffer.from(iv, "utf8"));
  const data = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]).toString("base64");
  return JSON.stringify({ data, necromancer: key });
}

function job(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "job-1",
    title: "算法工程师",
    jobDescription: "<p>岗位职责：</p><p>模型训练<br>数据分析</p>",
    locations: [{ cityName: "杭州市" }],
    department: { name: "研究院" },
    education: "硕士",
    commitment: "全职",
    publishedAt: "2026-12-10T13:58:52",
    ...overrides,
  };
}

test("Moka 加密信封按响应内 necromancer 解密，列表解析出总数与条目", () => {
  const body = envelope({ code: 0, data: { jobStats: { total: 2 }, jobs: [job(), job({ id: "job-2", title: "产品经理" })] } });
  const page = parseMokaListLenient(body, SPEC);
  assert.equal(page.total, 2);
  assert.equal(page.summaries.length, 2);
  assert.deepEqual(page.summaries[0]?.locations, ["杭州市"]);
  assert.equal(page.summaries[0]?.description?.includes("模型训练"), true);
  assert.equal(decryptMokaEnvelope(JSON.parse(body).data, KEY).includes("jobStats"), true);
});

test("Moka 空数组且总数非零按 EmptyResultError；总数 0 允许空", () => {
  assert.throws(
    () => parseMokaListLenient(envelope({ code: 0, data: { jobStats: { total: 3 }, jobs: [] } }), SPEC),
    EmptyResultError,
  );
  const empty = parseMokaListLenient(envelope({ code: 0, data: { jobStats: { total: 0 }, jobs: [] } }), SPEC);
  assert.equal(empty.summaries.length, 0);
});

test("Moka code 非 0 或信封缺字段按 SchemaChangedError", () => {
  assert.throws(() => parseMokaListLenient(envelope({ code: 503, data: {} }), SPEC), SchemaChangedError);
  assert.throws(() => parseMokaListLenient(JSON.stringify({ data: "x" }), SPEC), SchemaChangedError);
  assert.throws(() => parseMokaListLenient("not-json", SPEC), SchemaChangedError);
});

test("Moka 单条缺 id/title 只跳过，不影响同页其他岗位", () => {
  const page = parseMokaListLenient(
    envelope({ code: 0, data: { jobStats: { total: 2 }, jobs: [job({ id: undefined }), job()] } }),
    SPEC,
  );
  assert.equal(page.summaries.length, 1);
  assert.equal(page.skipped.length, 1);
});

test("Moka 详情补齐正文，缺正文的条目拒绝写入", () => {
  const detail = parseMokaDetail(envelope({ code: 0, data: { jobDescription: "<p>负责<br>训练</p>", education: "博士" } }), SPEC.sourceKey);
  assert.equal(detail.description, "负责\n训练");
  assert.equal(detail.education, "博士");

  const base: MokaJobSummary = {
    id: "job-1",
    title: "算法工程师",
    locations: ["杭州市"],
    description: null,
    department: "研究院",
    degreeRaw: "硕士",
    employmentType: "campus",
    publishedAt: "2026-12-10T05:58:00.000Z",
    raw: {},
  };
  assert.throws(
    () => toMokaRawJob(base, { sourceKey: SPEC.sourceKey, companyName: SPEC.companyName, portalUrl: "https://example", fetchedAt: "2026-12-11T00:00:00.000Z" }),
    ParseFailedError,
  );
  const row = toMokaRawJob({ ...base, description: "岗位职责" }, {
    sourceKey: SPEC.sourceKey,
    companyName: SPEC.companyName,
    portalUrl: "https://app.mokahr.com/campus-recruitment/demo/1001",
    fetchedAt: "2026-12-11T00:00:00.000Z",
  });
  assert.equal(row.source_job_id, "job-1");
  assert.equal(row.company_name, "演示公司");
  assert.equal(row.hints?.employment_type, "campus");
  assert.equal(row.published_at, "2026-12-10T05:58:00.000Z");
});

test("Moka HTML 转纯文本保留换行并解码实体", () => {
  assert.equal(stripMokaHtml("<p>a&nbsp;b</p><br><div>c</div>"), "a b\n\nc");
});