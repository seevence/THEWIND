import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ZHIYE_COLLECTOR_VERSION,
  ZHIYE_DISABLED_SOURCE_KEYS,
  ZHIYE_DISPLAY_FIELDS,
  ZHIYE_LIST_PATH,
  ZHIYE_SOURCE_SPECS,
  ZHIYE_SOURCES,
  buildZhiyeListBody,
  createZhiyeOfficialCareersAdapter,
  parseZhiyeList,

  toZhiyeRawJob,
  zhiyeJobsPageUrl,
  zhiyeSiteUrl,
} from "../collector/adapters/zhiye-official-careers.ts";
import {
  AccessBlockedError,
  ConfigError,
  EmptyResultError,
  ParseFailedError,
  RequestTimeoutError,
  SchemaChangedError,
} from "../collector/fetch/errors.ts";
import type {
  FetchTransport,
  PageRequest,
  TransportResponse,
} from "../collector/fetch/transport.ts";
import type { CareerSourceDefinition } from "../collector/index.ts";
import { validateRawCollectedJob } from "../collector/validate.ts";

const SOURCE = "iflytek-official-careers";

const DEFINITION: CareerSourceDefinition = {
  source_key: SOURCE,
  label: "科大讯飞官方招聘",
  kind: "company_careers",
  entry_url: "https://iflytek.zhiye.com/social/jobs",
  access: "http",
  enabled: true,
  notes: "测试夹具",
};

const ADAPTER_OPTIONS = {
  tenant: "iflytek",
  sourceKey: SOURCE,
  companyName: "科大讯飞",
  definition: DEFINITION,
  sleep: async () => {},
  now: () => "2026-11-22T00:00:00.000Z",
};

const RAW_JOB_CONTEXT = {
  sourceKey: SOURCE,
  companyName: "科大讯飞",
  jobsPageUrl: "https://iflytek.zhiye.com/social/jobs",
  fetchedAt: "2026-11-22T00:00:00.000Z",
};

const JOB_FULL = {
  JobAdId: 1001,
  JobAdName: "AI 算法工程师",
  LocNames: ["合肥市", "北京市"],
  Duty: "负责语音识别算法研发与优化",
  Require: "硕士及以上学历，3 年以上相关经验",
  Degree: "硕士",
  YearsOfWorking: "3-5年",
  PostDate: "2026-11-10T14:12:17",
  Kind: "全职",
  Org: "讯飞研究院",
  Salary: "20-40K",
  Category: ["1"],
};

function listBody(items: readonly unknown[], code: unknown = 200): string {
  return JSON.stringify({ Code: code, Message: "success", Data: items });
}

interface RecordingTransport extends FetchTransport {
  readonly requests: PageRequest[];
}

function createTransport(
  handler: (request: PageRequest) => string | Buffer,
  fetchedAt = "2026-11-22T00:00:00.000Z",
): RecordingTransport {
  const requests: PageRequest[] = [];
  return {
    requests,
    async fetchPage(request): Promise<TransportResponse> {
      requests.push(request);
      const body = handler(request);
      return {
        status: 200,
        requestUrl: request.url,
        finalUrl: request.url,
        contentType: "application/json;charset=UTF-8",
        headers: { "content-type": "application/json;charset=UTF-8" },
        body: Buffer.isBuffer(body) ? body : Buffer.from(body, "utf8"),
        fetchedAt,
      };
    },
  };
}

test("ZHIYE_SOURCES 与 984 条规格一一对应，入口按租户生成", () => {
  assert.equal(ZHIYE_SOURCES.length, 984);
  assert.equal(ZHIYE_SOURCE_SPECS.length, 984);
  assert.equal(new Set(ZHIYE_SOURCE_SPECS.map((spec) => spec.sourceKey)).size, 984);
  assert.equal(new Set(ZHIYE_SOURCE_SPECS.map((spec) => spec.tenant)).size, 984);
  for (const spec of ZHIYE_SOURCE_SPECS) {
    const definition = ZHIYE_SOURCES.find((entry) => entry.source_key === spec.sourceKey);
    assert.ok(definition !== undefined, spec.sourceKey);
    assert.equal(definition.kind, "company_careers");
    assert.equal(definition.access, "http");
    assert.equal(definition.enabled, !ZHIYE_DISABLED_SOURCE_KEYS.has(spec.sourceKey));
    assert.equal(definition.label, spec.label);
    assert.equal(definition.entry_url, zhiyeJobsPageUrl(spec.tenant));
  }
  for (const [sourceKey, tenant] of [
    ["mthreads-official-careers", "mthreads"],
    ["gotion-official-careers", "gotion"],
    ["genomics-official-careers", "genomics"],
    ["hisense1-official-careers", "hisense1"],
    ["sf-auto1-official-careers", "sf-auto1"],
  ]) {
    assert.ok(
      ZHIYE_SOURCE_SPECS.some((spec) => spec.sourceKey === sourceKey && spec.tenant === tenant),
      sourceKey,
    );
  }
  assert.equal(ZHIYE_LIST_PATH, "/api/Jobad/GetJobAdPageList");
  assert.equal(ZHIYE_COLLECTOR_VERSION, "collector/0.2.0");
  assert.equal(zhiyeSiteUrl("dahua"), "https://dahua.zhiye.com");
  assert.equal(zhiyeJobsPageUrl("sunwoda"), "https://sunwoda.zhiye.com/social/jobs");
  assert.equal(zhiyeSiteUrl("united-imaging"), "https://united-imaging.zhiye.com");
  assert.equal(zhiyeJobsPageUrl("united-imaging"), "https://united-imaging.zhiye.com/social/jobs");
  assert.equal(zhiyeJobsPageUrl("sany"), "https://sany.zhiye.com/social/jobs");
});

test("所有 zhiye 源 notes 不再声明分页不生效", () => {
  const offenders = ZHIYE_SOURCES.filter((entry) => (entry.notes ?? "").includes("分页不生效"));
  assert.deepEqual(offenders.map((entry) => entry.source_key), []);
});

test("稀疏源 notes 如实标注在招条数，仅落盘空页样本的源声明空页为真实响应", () => {
  const sparseSpecs = ZHIYE_SOURCE_SPECS.filter((spec) => spec.sparseJobCount !== undefined);
  const expected: readonly (readonly [string, number])[] = sparseSpecs.map((spec) => [
    spec.sourceKey,
    spec.sparseJobCount as number,
  ]);
  const emptyPageSampleKeys = new Set(
    sparseSpecs
      .filter((spec) => spec.sparseEmptyPageSample === true)
      .map((spec) => spec.sourceKey),
  );
  for (const [sourceKey, count] of expected) {
    const definition = ZHIYE_SOURCES.find((entry) => entry.source_key === sourceKey);
    assert.ok(definition !== undefined, sourceKey);
    assert.match(definition.notes ?? "", new RegExp(`在招岗位极少（${count} 条）`), sourceKey);
    if (emptyPageSampleKeys.has(sourceKey)) {
      assert.match(definition.notes ?? "", /样本中空页属真实响应/, sourceKey);
    } else {
      assert.ok(!(definition.notes ?? "").includes("样本中空页"), sourceKey);
    }
  }
  const sparseKeys = new Set(expected.map(([sourceKey]) => sourceKey));
  const nonSparse = ZHIYE_SOURCES.filter((entry) => !sparseKeys.has(entry.source_key));
  assert.ok(nonSparse.every((entry) => !(entry.notes ?? "").includes("在招岗位极少")));
});

test("buildZhiyeListBody 字段固定且 PageIndex 由调用方给出", () => {
  assert.deepEqual(buildZhiyeListBody(2, 20), {
    PageIndex: 2,
    PageSize: 20,
    Category: ["1"],
    KeyWords: "",
    SpecialType: 0,
    PortalId: "",
    DisplayFields: ZHIYE_DISPLAY_FIELDS,
  });
});

test("zhiye 列表解析保留标题/城市/职责/要求/机构/薪资与原始条目", () => {
  const items = parseZhiyeList(listBody([JOB_FULL]));
  assert.equal(items.length, 1);
  const job = items[0];
  assert.ok(job !== undefined);
  assert.equal(job.id, "1001");
  assert.equal(job.title, "AI 算法工程师");
  assert.deepEqual(job.locations, ["合肥市", "北京市"]);
  assert.equal(job.duty, "负责语音识别算法研发与优化");
  assert.equal(job.requirement, "硕士及以上学历，3 年以上相关经验");
  assert.equal(job.degreeRaw, "硕士");
  assert.equal(job.experienceRaw, "3-5年");
  assert.equal(job.org, "讯飞研究院");
  assert.equal(job.salary, "20-40K");
  assert.equal(job.raw["JobAdId"], 1001);
});

test("zhiye 列表条目缺 JobAdId / JobAdName 时抛 ParseFailedError", () => {
  assert.throws(() => parseZhiyeList(listBody([{ JobAdName: "缺少主键" }])), ParseFailedError);
  assert.throws(() => parseZhiyeList(listBody([{ JobAdId: 1 }])), ParseFailedError);
});

test("zhiye PostDate 截断为日期，零值与不可解析值返回 null", () => {
  const cases: ReadonlyArray<readonly [unknown, string | null]> = [
    ["2026-11-10T14:12:17", "2026-11-10"],
    ["0001-01-01T00:00:00", null],
    ["", null],
    ["not-a-date", null],
    [undefined, null],
  ];
  for (const [postDate, expected] of cases) {
    const items = parseZhiyeList(listBody([{ ...JOB_FULL, PostDate: postDate }]));
    assert.equal(items[0]?.publishedAt, expected, `PostDate=${String(postDate)}`);
  }
  const zero = parseZhiyeList(listBody([{ ...JOB_FULL, PostDate: "0001-01-01T00:00:00" }]));
  assert.equal(toZhiyeRawJob(zero[0]!, RAW_JOB_CONTEXT).published_at, null);
});

test("zhiye Kind 映射实习/全职/社招缺省/其他", () => {
  const cases = [
    ["实习", "internship"],
    ["全职", "experienced"],
    ["社会招聘", "experienced"],
    ["兼职", "unknown"],
  ] as const;
  for (const [kind, expected] of cases) {
    const items = parseZhiyeList(listBody([{ ...JOB_FULL, Kind: kind }]));
    assert.equal(items[0]?.employmentType, expected, `Kind=${kind}`);
  }
  const missing = parseZhiyeList(listBody([{ ...JOB_FULL, Kind: "" }]));
  assert.equal(missing[0]?.employmentType, "experienced");
});

test("zhiye Code 非 200 抛 SchemaChangedError 而不是空结果", () => {
  assert.throws(() => parseZhiyeList(listBody([JOB_FULL], 500)), SchemaChangedError);
  assert.throws(() => parseZhiyeList(listBody([], "500")), SchemaChangedError);
});

test("zhiye 空 Data 抛 EmptyResultError，结构缺失/非法 JSON 抛 SchemaChangedError", () => {
  assert.throws(() => parseZhiyeList(listBody([])), EmptyResultError);
  assert.throws(() => parseZhiyeList(JSON.stringify({ Code: 200, Data: null })), SchemaChangedError);
  assert.throws(() => parseZhiyeList(JSON.stringify({ Code: 200 })), SchemaChangedError);
  assert.throws(() => parseZhiyeList("{"), SchemaChangedError);
  assert.throws(() => parseZhiyeList(JSON.stringify([])), SchemaChangedError);
});

test("zhiye 职责与要求同时空白时 toZhiyeRawJob 抛 ParseFailedError", () => {
  const items = parseZhiyeList(listBody([{ ...JOB_FULL, Duty: "", Require: "  " }]));
  const job = items[0];
  assert.ok(job !== undefined);
  assert.equal(job.duty, null);
  assert.equal(job.requirement, null);
  assert.throws(() => toZhiyeRawJob(job, RAW_JOB_CONTEXT), ParseFailedError);
});

test("zhiye 单页采集发出一次 POST 请求并按契约映射为原始职位", async () => {
  const transport = createTransport(() => listBody([JOB_FULL]));
  const adapter = createZhiyeOfficialCareersAdapter(transport, ADAPTER_OPTIONS);
  const { jobs, coverage } = await adapter.collect();
  assert.equal(transport.requests.length, 1);
  assert.deepEqual(coverage, {
    covered_pages: 1,
    total_pages: null,
    covered_jobs: 1,
    total_jobs: null,
    complete: null,
  });
  const request = transport.requests[0];
  assert.ok(request !== undefined);
  assert.equal(request.method, "POST");
  assert.equal(request.url, "https://iflytek.zhiye.com/api/Jobad/GetJobAdPageList");
  assert.equal(request.sourceKey, SOURCE);
  assert.equal(request.pageTimeoutMs, 20_000);
  assert.equal(request.headers["content-type"], "application/json");
  assert.equal(request.headers["accept"], "application/json");
  const body = JSON.parse(request.body ?? "{}") as Record<string, unknown>;
  assert.equal(body["PageIndex"], 0);
  assert.equal(body["PageSize"], 20);
  assert.deepEqual(body["Category"], ["1"]);
  assert.deepEqual(body["DisplayFields"], ZHIYE_DISPLAY_FIELDS);

  assert.equal(jobs.length, 1);
  const job = jobs[0];
  assert.ok(job !== undefined);
  assert.equal(job.schema_version, "1.0");
  assert.equal(job.source_key, SOURCE);
  assert.equal(job.source_job_id, "1001");
  assert.equal(job.company_name, "科大讯飞");
  assert.equal(job.title, "AI 算法工程师");
  assert.equal(job.official_url, "https://iflytek.zhiye.com/social/jobs");
  assert.equal(job.raw_text, "负责语音识别算法研发与优化\n\n硕士及以上学历，3 年以上相关经验");
  assert.equal(job.published_at, "2026-11-09T16:00:00.000Z");
  assert.equal(job.fetched_at, "2026-11-22T00:00:00.000Z");
  assert.equal(job.collector_version, ZHIYE_COLLECTOR_VERSION);
  assert.deepEqual(job.hints.locations, ["合肥市", "北京市"]);
  assert.equal(job.hints.degree_raw, "硕士");
  assert.equal(job.hints.experience_raw, "3-5年");
  assert.equal(job.hints.employment_type, "experienced");
  assert.deepEqual(job.hints.skill_terms, []);
  assert.equal(job.raw_payload?.["JobAdId"], 1001);
  assert.equal(validateRawCollectedJob(job).ok, true);
});

test("zhiye 按 PageIndex 0 基翻页，每页一次请求且页间 sleep 1000ms", async () => {
  const sleeps: number[] = [];
  const transport = createTransport((request) => {
    const body = JSON.parse(request.body ?? "{}") as Record<string, number>;
    return listBody([{ ...JOB_FULL, JobAdId: 2000 + body["PageIndex"], JobAdName: `岗位 ${body["PageIndex"]}` }]);
  });
  const adapter = createZhiyeOfficialCareersAdapter(transport, {
    ...ADAPTER_OPTIONS,
    pageLimit: 2,
    sleep: async (ms: number) => {
      sleeps.push(ms);
    },
  });
  const { jobs } = await adapter.collect();
  assert.deepEqual(
    transport.requests.map((request) => (JSON.parse(request.body ?? "{}") as Record<string, number>)["PageIndex"]),
    [0, 1],
  );
  assert.deepEqual(sleeps, [1_000]);
  assert.deepEqual(
    jobs.map((job) => job.source_job_id),
    ["2000", "2001"],
  );
});

test("zhiye 后续页空 Data 结束采集并保留已采结果", async () => {
  const transport = createTransport((request) => {
    const body = JSON.parse(request.body ?? "{}") as Record<string, number>;
    return body["PageIndex"] === 0 ? listBody([JOB_FULL]) : listBody([]);
  });
  const adapter = createZhiyeOfficialCareersAdapter(transport, {
    ...ADAPTER_OPTIONS,
    pageLimit: 3,
  });
  const { jobs } = await adapter.collect();
  assert.equal(transport.requests.length, 2);
  assert.deepEqual(jobs.map((job) => job.source_job_id), ["1001"]);
});

test("zhiye 跨页重复 JobAdId 只保留首条", async () => {
  const pages: Record<number, readonly unknown[]> = {
    0: [JOB_FULL, { ...JOB_FULL, JobAdId: 1002, JobAdName: "算法平台工程师" }],
    1: [{ ...JOB_FULL, JobAdName: "重复首页岗位" }, { ...JOB_FULL, JobAdId: 1003, JobAdName: "嵌入式工程师" }],
  };
  const transport = createTransport((request) => {
    const body = JSON.parse(request.body ?? "{}") as Record<string, number>;
    return listBody(pages[body["PageIndex"]] ?? []);
  });
  const adapter = createZhiyeOfficialCareersAdapter(transport, {
    ...ADAPTER_OPTIONS,
    pageLimit: 2,
  });
  const { jobs } = await adapter.collect();
  assert.deepEqual(jobs.map((job) => job.source_job_id), ["1001", "1002", "1003"]);
  assert.deepEqual(jobs.map((job) => job.title), ["AI 算法工程师", "算法平台工程师", "嵌入式工程师"]);
});

test("zhiye fetched_at 取响应采集时刻而非适配器本地时钟", async () => {
  const transport = createTransport(() => listBody([JOB_FULL]), "2026-11-20T08:30:00.000Z");
  const adapter = createZhiyeOfficialCareersAdapter(transport, {
    ...ADAPTER_OPTIONS,
    now: () => "2026-11-22T00:00:00.000Z",
  });
  const { jobs } = await adapter.collect();
  assert.equal(jobs[0]?.fetched_at, "2026-11-20T08:30:00.000Z");
});

test("zhiye pageLimit 上限为 20", async () => {
  const transport = createTransport((request) => {
    const body = JSON.parse(request.body ?? "{}") as Record<string, number>;
    return listBody([{ ...JOB_FULL, JobAdId: body["PageIndex"] + 1 }]);
  });
  const adapter = createZhiyeOfficialCareersAdapter(transport, {
    ...ADAPTER_OPTIONS,
    pageLimit: 99,
  });
  const { jobs } = await adapter.collect();
  assert.equal(transport.requests.length, 20);
  assert.equal(jobs.length, 20);
});

test("zhiye invt 分页正常：pageLimit=3 按 PageIndex 0/1/2 请求，p2 空后停止，产出 40 条（PageSize 20）", async () => {
  const transport = createTransport((request) => {
    const body = JSON.parse(request.body ?? "{}") as Record<string, number>;
    const pageIndex = body["PageIndex"];
    if (pageIndex >= 2) {
      return listBody([]);
    }
    return listBody(
      Array.from({ length: 20 }, (_, offset) => ({
        ...JOB_FULL,
        JobAdId: 3000 + pageIndex * 20 + offset,
        JobAdName: `岗位 ${pageIndex}-${offset}`,
      })),
    );
  });
  const adapter = createZhiyeOfficialCareersAdapter(transport, {
    tenant: "invt",
    sourceKey: "invt-official-careers",
    companyName: "英威腾",
    pageLimit: 3,
    sleep: async () => {},
  });
  const { jobs } = await adapter.collect(undefined, { pageLimit: 3 });
  const bodies = transport.requests.map(
    (request) => JSON.parse(request.body ?? "{}") as Record<string, number>,
  );
  assert.deepEqual(bodies.map((body) => body["PageIndex"]), [0, 1, 2]);
  assert.ok(bodies.every((body) => body["PageSize"] === 20));
  assert.equal(jobs.length, 40);
  assert.equal(new Set(jobs.map((job) => job.source_job_id)).size, 40);
});

test("zhiye HTTP 429/403 归为 access_blocked，5xx 归为瞬态 timeout，200+Code!=200 仍是 schema_changed", async () => {
  const createStatusTransport = (status: number, bodyText: string): FetchTransport => ({
    async fetchPage(request): Promise<TransportResponse> {
      return {
        status,
        requestUrl: request.url,
        finalUrl: request.url,
        contentType: "application/json;charset=UTF-8",
        headers: { "content-type": "application/json;charset=UTF-8" },
        body: Buffer.from(bodyText, "utf8"),
        fetchedAt: "2026-11-22T00:00:00.000Z",
      };
    },
  });

  const rateLimited = createZhiyeOfficialCareersAdapter(createStatusTransport(429, "{}"), ADAPTER_OPTIONS);
  await assert.rejects(
    () => rateLimited.collect(),
    (error: unknown) =>
      error instanceof AccessBlockedError &&
      error.failureType === "access_blocked" &&
      error.limitationType === "rate_limit" &&
      error.sourceKey === SOURCE,
  );

  const forbidden = createZhiyeOfficialCareersAdapter(createStatusTransport(403, "{}"), ADAPTER_OPTIONS);
  await assert.rejects(
    () => forbidden.collect(),
    (error: unknown) =>
      error instanceof AccessBlockedError &&
      error.failureType === "access_blocked" &&
      error.limitationType === "forbidden",
  );

  const serverError = createZhiyeOfficialCareersAdapter(createStatusTransport(503, "{}"), ADAPTER_OPTIONS);
  await assert.rejects(
    () => serverError.collect(),
    (error: unknown) =>
      error instanceof RequestTimeoutError &&
      error.failureType === "timeout" &&
      error.sourceKey === SOURCE,
  );

  const businessError = createZhiyeOfficialCareersAdapter(
    createStatusTransport(200, listBody([], 500)),
    ADAPTER_OPTIONS,
  );
  await assert.rejects(
    () => businessError.collect(),
    (error: unknown) =>
      error instanceof SchemaChangedError &&
      error.failureType === "schema_changed" &&
      error.sourceKey === SOURCE,
  );
});

test("zhiye 透传 AbortSignal 给传输层", async () => {
  const controller = new AbortController();
  const transport = createTransport(() => listBody([JOB_FULL]));
  const adapter = createZhiyeOfficialCareersAdapter(transport, ADAPTER_OPTIONS);
  await adapter.collect(controller.signal);
  assert.equal(transport.requests[0]?.signal, controller.signal);
});

test("zhiye 已取消的 signal 不发起请求并抛 AbortError", async () => {
  const controller = new AbortController();
  controller.abort();
  const transport = createTransport(() => listBody([JOB_FULL]));
  const adapter = createZhiyeOfficialCareersAdapter(transport, ADAPTER_OPTIONS);
  await assert.rejects(
    () => adapter.collect(controller.signal),
    (error: unknown) => (error as Error).name === "AbortError",
  );
  assert.equal(transport.requests.length, 0);
});

test("zhiye 工厂优先使用注入定义，未登记 sourceKey 抛 ConfigError", () => {
  const transport = createTransport(() => listBody([JOB_FULL]));
  const adapter = createZhiyeOfficialCareersAdapter(transport, ADAPTER_OPTIONS);
  assert.equal(adapter.definition, DEFINITION);
  assert.throws(
    () =>
      createZhiyeOfficialCareersAdapter(transport, {
        tenant: "iflytek",
        sourceKey: "zhiye-unregistered-source",
        companyName: "科大讯飞",
      }),
    ConfigError,
  );
});

test("zhiye 空 Data 经适配器抛 EmptyResultError 并携带 sourceKey", async () => {
  const transport = createTransport(() => listBody([]));
  const adapter = createZhiyeOfficialCareersAdapter(transport, ADAPTER_OPTIONS);
  await assert.rejects(
    () => adapter.collect(),
    (error: unknown) => error instanceof EmptyResultError && error.sourceKey === SOURCE,
  );
});

test("zhiye 单条缺职责与要求被跳过，同页成功条目照常返回", async () => {
  const transport = createTransport(() =>
    listBody([
      { ...JOB_FULL, JobAdId: 1002, JobAdName: "缺正文岗位", Duty: null, Require: null },
      JOB_FULL,
    ]),
  );
  const adapter = createZhiyeOfficialCareersAdapter(transport, ADAPTER_OPTIONS);
  const { jobs } = await adapter.collect();
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0]?.source_job_id, "1001");
});

test("zhiye 单条缺 JobAdId 的脏条目被跳过，不影响同页其他岗位", async () => {
  const transport = createTransport(() => listBody([{ JobAdName: "缺少主键" }, JOB_FULL]));
  const adapter = createZhiyeOfficialCareersAdapter(transport, ADAPTER_OPTIONS);
  const { jobs } = await adapter.collect();
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0]?.source_job_id, "1001");
});

test("zhiye 整页全部为脏数据时抛 ParseFailedError 并汇总 skipped 原因", async () => {
  const transport = createTransport(() =>
    listBody([
      { ...JOB_FULL, JobAdId: 1002, Duty: null, Require: null },
      { ...JOB_FULL, JobAdId: 1003, Duty: "", Require: "  " },
    ]),
  );
  const adapter = createZhiyeOfficialCareersAdapter(transport, ADAPTER_OPTIONS);
  await assert.rejects(
    () => adapter.collect(),
    (error: unknown) => {
      assert.ok(error instanceof ParseFailedError);
      assert.equal(error.sourceKey, SOURCE);
      assert.match(error.message, /跳过 2 条/);
      assert.match(error.message, /1002/);
      assert.match(error.message, /1003/);
      return true;
    },
  );
});

test("title 泛化源固化证据，仅 4 个源声明 extra_notes（rokid/obiosh/treatgut/cfit）", () => {
  const definition = ZHIYE_SOURCES.find((entry) => entry.source_key === "rokid-official-careers");
  assert.ok(definition !== undefined);
  assert.ok((definition.notes ?? "").includes("站点 title 泛化为『招聘官网』"));
  assert.ok((definition.notes ?? "").includes("Rokid/杭州灵伴科技"));
  assert.ok((definition.notes ?? "").includes("样本岗位二次确认"));
  for (const [key, label] of [["obiosh-official-careers", "招聘公众号"], ["treatgut-official-careers", "招聘门户"], ["cfit-official-careers", "招聘门户"]]) {
    const extra = ZHIYE_SOURCES.find((entry) => entry.source_key === key);
    assert.ok(extra !== undefined);
    assert.ok((extra.notes ?? "").includes("站点 title 泛化为『" + label + "』"), key);
  }
  assert.deepEqual(
    ZHIYE_SOURCE_SPECS.filter((spec) => spec.extra_notes !== undefined).map((spec) => spec.sourceKey),
    ["rokid-official-careers", "obiosh-official-careers", "treatgut-official-careers", "cfit-official-careers"],
  );
});

test("zhiye 结构变更经适配器抛携带 sourceKey 的 SchemaChangedError", async () => {
  const transport = createTransport(() => JSON.stringify({ Code: 200, Data: { list: [] } }));
  const adapter = createZhiyeOfficialCareersAdapter(transport, ADAPTER_OPTIONS);
  await assert.rejects(
    () => adapter.collect(),
    (error: unknown) => error instanceof SchemaChangedError && error.sourceKey === SOURCE,
  );
});
