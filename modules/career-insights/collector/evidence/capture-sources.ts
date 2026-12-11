// 先载入注册表：adapters 与 sources 互相导入，脚本直接以适配器为入口会触发 TDZ。
import "../sources.ts";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  HUNAN_RSJ_LIST_URL,
  HUNAN_RSJ_SOURCE_KEY,
  parseHunanRsjList,
} from "../adapters/hunan-rsj-policy.ts";
import { GENERIC_POLICY_USER_AGENT, parseGenericPolicyList } from "../adapters/policy-generic.ts";
import { GENERIC_POLICY_SPECS } from "../adapters/policy-generic-specs.ts";
import type { GenericPolicySpec } from "../adapters/policy-generic.ts";
import { FIXED_POLICY_SPECS } from "../adapters/policy-fixed-specs.ts";
import type { FixedPolicySourceSpec } from "../adapters/policy-fixed-specs.ts";
import {
  ZHIYE_COLLECTOR_VERSION,
  ZHIYE_LIST_PATH,
  ZHIYE_SOURCE_SPECS,
  buildZhiyeListBody,
  zhiyeSiteUrl,
} from "../adapters/zhiye-official-careers.ts";
import type { ZhiyeSourceSpec } from "../adapters/zhiye-official-careers.ts";
import {
  FEISHU_COLLECTOR_VERSION,
  FEISHU_CSRF_PATH,
  FEISHU_LIST_PATH,
  FEISHU_SOURCE_SPECS,
  buildFeishuListBody,
  buildFeishuListQuery,
  feishuSiteUrl,
  parseFeishuCsrf,
  parseFeishuListLenient,
} from "../adapters/feishu-official-careers.ts";
import type { FeishuSourceSpec } from "../adapters/feishu-official-careers.ts";
import {
  MOKA_COLLECTOR_VERSION,
  MOKA_LIST_PATH,
  MOKA_PAGE_SIZE,
  MOKA_SOURCE_SPECS,
  buildMokaListBody,
  parseMokaListLenient,
} from "../adapters/moka-official-careers.ts";
import type { MokaSourceSpec } from "../adapters/moka-official-careers.ts";
import { ConfigError, EmptyResultError } from "../fetch/errors.ts";
import { HttpTransport } from "../fetch/http-transport.ts";
import { computeRequestKey } from "../fetch/replay-transport.ts";
import { createPageRequest } from "../fetch/transport.ts";
import type { FetchTransport, PageMethod } from "../fetch/transport.ts";
import { buildSampleManifest } from "./manifest.ts";
import type { ManifestSampleRef, ManifestSource, SampleManifest } from "./manifest.ts";
import { SampleStore, createSample, sha256Hex } from "./sample-store.ts";
import type { SampleMeta } from "./sample-store.ts";
import { sanitizeSample } from "./sanitizer.ts";

const SAMPLES_DIR = join(dirname(fileURLToPath(import.meta.url)), "samples");
const REQUEST_INTERVAL_MS = 1000;
const PAGE_TIMEOUT_MS = 20_000;
const ZHIYE_PAGE_SIZE = 20;
const ZHIYE_PAGE_COUNT = 5;
const FEISHU_PAGE_SIZE = 20;
const FEISHU_PAGE_COUNT = 5;
const MOKA_PAGE_COUNT = 5;
const HUNAN_RSJ_DETAIL_COUNT = 2;
// hunan-rsj 适配器未导出采集器版本常量，证据元信息沿用政策源基线。
const HUNAN_RSJ_COLLECTOR_VERSION = "collector/0.1.0";

// `(sourceKey, tenant, companyName)` 三元组唯一取自 ZHIYE_SOURCE_SPECS（C-REGISTRY@1）。

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function toManifestRef(meta: SampleMeta): ManifestSampleRef {
  return {
    sample_id: meta.sample_id,
    request_key: meta.request_key,
    request_url: meta.request_url,
    captured_at: meta.captured_at,
    extraction_ref: meta.extraction_ref,
    body_file: meta.body_file,
    body_sha256: meta.body_sha256,
  };
}

interface CaptureInput {
  readonly url: string;
  readonly method: PageMethod;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly sourceKey: string;
  readonly extractionRef: string;
  readonly bodyFile: string;
  readonly collectorVersion: string;
}

interface CaptureResult {
  readonly ref: ManifestSampleRef;
  readonly body: Buffer;
  readonly headers: Readonly<Record<string, string>>;
}

/** 打码记录与 false_positive 只写 stderr；只有样本缺口/请求失败才影响退出码。 */
interface CaptureLog {
  readonly warnings: string[];
  readonly gaps: string[];
}

function sameJsonShape(left: unknown, right: unknown): boolean {
  if (left === null || right === null) {
    return left === right;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
      return false;
    }
    return left.every((item, index) => sameJsonShape(item, right[index]));
  }
  if (typeof left !== "object" || typeof right !== "object") {
    return typeof left === typeof right;
  }
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  if (leftKeys.length !== rightKeys.length || !leftKeys.every((key, index) => rightKeys[index] === key)) {
    return false;
  }
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  return leftKeys.every((key) => sameJsonShape(leftRecord[key], rightRecord[key]));
}

/** 打码实现若产出非法样本必须拒绝落盘，而不是把坏证据写进 samples（review N1）。 */
function assertRedactionKeepsJsonIntact(bodyFile: string, original: string, redacted: string): void {
  if (!bodyFile.endsWith(".json")) {
    return;
  }
  let before: unknown;
  try {
    before = JSON.parse(original);
  } catch {
    return;
  }
  let after: unknown;
  try {
    after = JSON.parse(redacted);
  } catch {
    throw new Error(`${bodyFile}: 打码后正文不是合法 JSON，拒绝落盘`);
  }
  if (!sameJsonShape(before, after)) {
    throw new Error(`${bodyFile}: 打码改变了 JSON 结构与条目数，拒绝落盘`);
  }
}

/**
 * 同源内按正文 sha256 去重（重复请求只落 1 份），`seen` 由各源采集器持有。
 * `claimedByBody` 记录正文在本源既有样本与本次运行中的归属：跨源同字节样本（典型为空页）
 * 只保留先登记的一份，否则 `sample_id`（正文 sha 前 16 位）会全局重复。
 */
async function capture(
  store: SampleStore,
  transport: FetchTransport,
  input: CaptureInput,
  log: CaptureLog,
  seen: Map<string, string>,
  claimedByBody: Map<string, string>,
): Promise<CaptureResult | null> {
  const request = createPageRequest({
    url: input.url,
    method: input.method,
    headers: input.headers,
    pageTimeoutMs: PAGE_TIMEOUT_MS,
    sourceKey: input.sourceKey,
    ...(input.body === undefined ? {} : { body: input.body }),
  });
  const response = await transport.fetchPage(request);
  const rawBody = response.body.toString("utf8");
  const sanitize = sanitizeSample({ headers: response.headers, bodyText: rawBody });
  // 真实个人数据已确定性打码并落盘；毫秒时间戳、机构总机、ICP 备案号属误报，保持原文。
  if (sanitize.body_rewritten) {
    assertRedactionKeepsJsonIntact(input.bodyFile, rawBody, sanitize.bodyText);
    log.warnings.push(`${input.bodyFile}: sanitized=true（${sanitize.sanitize_note}）`);
  } else if (sanitize.sanitize_note !== null) {
    log.warnings.push(`${input.bodyFile}: sanitized=false（${sanitize.sanitize_note}）`);
  }
  const sanitizedBody = Buffer.from(sanitize.bodyText, "utf8");
  const bodySha = sha256Hex(sanitizedBody);
  const duplicateOf = seen.get(bodySha);
  if (duplicateOf !== undefined) {
    // 重复正文（典型为稀疏源尾部的同一份空页）只保留首次落盘的一份，不伪造差异化样本。
    log.warnings.push(`${input.bodyFile}: 与 ${duplicateOf} 正文相同（sha256 重复），已跳过落盘`);
    return null;
  }
  seen.set(bodySha, input.bodyFile);
  const ownerOfBody = claimedByBody.get(bodySha);
  if (ownerOfBody !== undefined && ownerOfBody !== input.sourceKey) {
    log.warnings.push(
      `${input.bodyFile}: 正文与 ${ownerOfBody} 的样本字节相同（sample_id 需全局唯一），已跳过落盘`,
    );
    return null;
  }
  claimedByBody.set(bodySha, input.sourceKey);

  const sample = createSample({
    request_key: computeRequestKey(input.url, input.method, input.body),
    request_url: input.url,
    final_url: response.finalUrl,
    http_status: response.status,
    content_type: response.contentType,
    captured_at: response.fetchedAt,
    collector_version: input.collectorVersion,
    extraction_ref: input.extractionRef,
    sanitized: sanitize.sanitized,
    ...(sanitize.sanitize_note === null ? {} : { sanitize_note: sanitize.sanitize_note }),
    body: sanitizedBody,
    body_file: input.bodyFile,
  });
  await store.save(sample, input.bodyFile);
  return { ref: toManifestRef(sample.meta), body: sanitizedBody, headers: response.headers };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

/**
 * 按实测 Count 收缩页大小，尽量让 5 页都落在真实数据上。
 * Count<5 时尾部仍是空 `Data` 页，且空页正文彼此相同，由 `capture` 按 body sha256 去重，只保留一份。
 */
function planZhiyePageSize(count: number | null): number {
  if (count === null || count <= 0) {
    return ZHIYE_PAGE_SIZE;
  }
  const fitting = Math.floor((count - 1) / ZHIYE_PAGE_COUNT);
  return Math.min(ZHIYE_PAGE_SIZE, Math.max(1, fitting));
}

async function probeZhiyeCount(
  transport: FetchTransport,
  url: string,
  sourceKey: string,
  log: CaptureLog,
): Promise<number | null> {
  try {
    const request = createPageRequest({
      url,
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      pageTimeoutMs: PAGE_TIMEOUT_MS,
      sourceKey,
      body: JSON.stringify(buildZhiyeListBody(0, ZHIYE_PAGE_SIZE)),
    });
    const response = await transport.fetchPage(request);
    const parsed = JSON.parse(response.body.toString("utf8")) as { Count?: unknown };
    return typeof parsed.Count === "number" ? parsed.Count : null;
  } catch (error) {
    // 探测失败会退回默认页大小，Count<100 的源可能因此出现空页重复样本，必须留痕并计入缺口。
    log.gaps.push(`${sourceKey} Count 探测失败（${url}）：${messageOf(error)}`);
    return null;
  }
}

/**
 * 与 `evaluateQuota` 同一口径：`min(5, max(1, Count))`，即稀疏源的最低可接受数据页数。
 * 未声明 `sparseJobCount` 的源取实测 Count，探测失败才退回 5 页基线。
 */
function zhiyeRequiredSamples(spec: ZhiyeSourceSpec, probedCount: number | null): number {
  const jobCount = spec.sparseJobCount ?? probedCount ?? ZHIYE_PAGE_COUNT;
  return Math.min(ZHIYE_PAGE_COUNT, Math.max(1, jobCount));
}

async function captureZhiyeSource(
  store: SampleStore,
  transport: FetchTransport,
  spec: ZhiyeSourceSpec,
  log: CaptureLog,
  claimedByBody: Map<string, string>,
): Promise<ManifestSource | null> {
  const url = `${zhiyeSiteUrl(spec.tenant)}${ZHIYE_LIST_PATH}`;
  const samples: ManifestSampleRef[] = [];
  const seenBodies = new Map<string, string>();
  await sleep(REQUEST_INTERVAL_MS);
  const probedCount = await probeZhiyeCount(transport, url, spec.sourceKey, log);
  const plannedPageSize = planZhiyePageSize(probedCount);
  for (let pageIndex = 0; pageIndex < ZHIYE_PAGE_COUNT; pageIndex += 1) {
    await sleep(REQUEST_INTERVAL_MS);
    try {
      const result = await capture(store, transport, {
        url,
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(buildZhiyeListBody(pageIndex, plannedPageSize)),
        sourceKey: spec.sourceKey,
        extractionRef: `list-${pageIndex + 1}`,
        bodyFile: `${spec.sourceKey}/samples/list-${pageIndex + 1}.json`,
        collectorVersion: ZHIYE_COLLECTOR_VERSION,
      }, log, seenBodies, claimedByBody);
      if (result !== null) {
        samples.push(result.ref);
      }
    } catch (error) {
      log.gaps.push(
        `${spec.sourceKey} PageIndex=${pageIndex} PageSize=${plannedPageSize}: ${messageOf(error)}`,
      );
    }
  }
  if (samples.length === 0) {
    log.gaps.push(`${spec.sourceKey}: 未取得任何列表样本，证据缺口`);
    return null;
  }
  const required = zhiyeRequiredSamples(spec, probedCount);
  if (samples.length < required) {
    log.gaps.push(`${spec.sourceKey}: 仅取得 ${samples.length}/${required} 份列表样本，证据缺口`);
  }
  return { source_key: spec.sourceKey, kind: "job", sample_count: samples.length, samples };
}

function planFeishuPageSize(count: number | null): number {
  if (count === null || count <= 0) {
    return FEISHU_PAGE_SIZE;
  }
  const fitting = Math.floor((count - 1) / FEISHU_PAGE_COUNT);
  return Math.min(FEISHU_PAGE_SIZE, Math.max(1, fitting));
}

function feishuListHeaders(csrf: { token: string; cookie: string }): Record<string, string> {
  return {
    "content-type": "application/json",
    accept: "application/json",
    cookie: csrf.cookie,
    "x-csrf-token": csrf.token,
  };
}

async function probeFeishuCount(
  transport: FetchTransport,
  listUrl: string,
  csrf: { token: string; cookie: string },
  sourceKey: string,
  log: CaptureLog,
): Promise<number | null> {
  try {
    const response = await transport.fetchPage(
      createPageRequest({
        url: listUrl,
        method: "POST",
        headers: feishuListHeaders(csrf),
        pageTimeoutMs: PAGE_TIMEOUT_MS,
        sourceKey,
        body: JSON.stringify(buildFeishuListBody(0, FEISHU_PAGE_SIZE)),
      }),
    );
    return parseFeishuListLenient(response.body).total;
  } catch (error) {
    if (error instanceof EmptyResultError) {
      return 0;
    }
    log.gaps.push(`${sourceKey} 在招数探测失败：${messageOf(error)}`);
    return null;
  }
}

async function captureFeishuSource(
  store: SampleStore,
  transport: FetchTransport,
  spec: FeishuSourceSpec,
  log: CaptureLog,
  claimedByBody: Map<string, string>,
): Promise<ManifestSource | null> {
  const siteUrl = feishuSiteUrl(spec.tenant);
  const seenBodies = new Map<string, string>();
  await sleep(REQUEST_INTERVAL_MS);

  let csrfResult: CaptureResult | null;
  try {
    csrfResult = await capture(
      store,
      transport,
      {
        url: `${siteUrl}${FEISHU_CSRF_PATH}`,
        method: "POST",
        headers: { accept: "application/json" },
        sourceKey: spec.sourceKey,
        extractionRef: "csrf",
        bodyFile: `${spec.sourceKey}/samples/csrf.json`,
        collectorVersion: FEISHU_COLLECTOR_VERSION,
      },
      log,
      seenBodies,
      claimedByBody,
    );
  } catch (error) {
    log.gaps.push(`${spec.sourceKey} CSRF：${messageOf(error)}`);
    return null;
  }
  if (csrfResult === null) {
    log.gaps.push(`${spec.sourceKey}: CSRF 样本缺失，证据缺口`);
    return null;
  }
  let csrf: { token: string; cookie: string };
  try {
    csrf = parseFeishuCsrf(csrfResult.body, csrfResult.headers);
  } catch (error) {
    log.gaps.push(`${spec.sourceKey} CSRF 解析失败：${messageOf(error)}`);
    return null;
  }

  const samples: ManifestSampleRef[] = [csrfResult.ref];
  const probeUrl = `${siteUrl}${FEISHU_LIST_PATH}?${buildFeishuListQuery(FEISHU_PAGE_SIZE)}`;
  const count = await probeFeishuCount(transport, probeUrl, csrf, spec.sourceKey, log);
  const pageSize = planFeishuPageSize(count);
  const listUrl = `${siteUrl}${FEISHU_LIST_PATH}?${buildFeishuListQuery(pageSize)}`;
  for (let pageIndex = 0; pageIndex < FEISHU_PAGE_COUNT; pageIndex += 1) {
    await sleep(REQUEST_INTERVAL_MS);
    try {
      const result = await capture(
        store,
        transport,
        {
          url: listUrl,
          method: "POST",
          headers: feishuListHeaders(csrf),
          body: JSON.stringify(buildFeishuListBody(pageIndex * pageSize, pageSize)),
          sourceKey: spec.sourceKey,
          extractionRef: `list-${pageIndex + 1}`,
          bodyFile: `${spec.sourceKey}/samples/list-${pageIndex + 1}.json`,
          collectorVersion: FEISHU_COLLECTOR_VERSION,
        },
        log,
        seenBodies,
        claimedByBody,
      );
      if (result !== null) {
        samples.push(result.ref);
      }
    } catch (error) {
      log.gaps.push(
        `${spec.sourceKey} PageIndex=${pageIndex} PageSize=${pageSize}: ${messageOf(error)}`,
      );
    }
  }
  const listSamples = samples.length - 1;
  if (listSamples === 0) {
    log.gaps.push(`${spec.sourceKey}: 未取得任何列表样本，证据缺口`);
    return null;
  }
  const required =
    spec.sparseJobCount === undefined && count === null
      ? FEISHU_PAGE_COUNT
      : Math.min(FEISHU_PAGE_COUNT, Math.max(1, spec.sparseJobCount ?? count ?? FEISHU_PAGE_COUNT));
  if (listSamples < required) {
    log.gaps.push(`${spec.sourceKey}: 仅取得 ${listSamples}/${required} 份列表样本，证据缺口`);
  }
  return { source_key: spec.sourceKey, kind: "job", sample_count: samples.length, samples };
}

async function probeMokaCount(
  transport: FetchTransport,
  listUrl: string,
  spec: MokaSourceSpec,
  log: CaptureLog,
): Promise<number | null> {
  try {
    const response = await transport.fetchPage(
      createPageRequest({
        url: listUrl,
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        pageTimeoutMs: PAGE_TIMEOUT_MS,
        sourceKey: spec.sourceKey,
        body: JSON.stringify(buildMokaListBody(spec, 0, MOKA_PAGE_SIZE)),
      }),
    );
    return parseMokaListLenient(response.body, spec).total;
  } catch (error) {
    if (error instanceof EmptyResultError) {
      return 0;
    }
    log.gaps.push(`${spec.sourceKey} 在招数探测失败：${messageOf(error)}`);
    return null;
  }
}

async function captureMokaSource(
  store: SampleStore,
  transport: FetchTransport,
  spec: MokaSourceSpec,
  log: CaptureLog,
  claimedByBody: Map<string, string>,
): Promise<ManifestSource | null> {
  const listUrl = `https://app.mokahr.com${MOKA_LIST_PATH}`;
  const headers = { "content-type": "application/json", accept: "application/json" };
  const seenBodies = new Map<string, string>();
  const samples: ManifestSampleRef[] = [];
  await sleep(REQUEST_INTERVAL_MS);
  const count = await probeMokaCount(transport, listUrl, spec, log);
  // 稀疏源按实测总数收缩 pageSize/pageCount（与 zhiye 的 planZhiyePageSize 同口径），
  // 否则 total 小于一页时只能拿到 1 份样本，配额会判缺口。
  const pageSize =
    count === null
      ? MOKA_PAGE_SIZE
      : Math.min(MOKA_PAGE_SIZE, Math.max(1, Math.ceil(count / MOKA_PAGE_COUNT)));
  const pageCount =
    count === null
      ? MOKA_PAGE_COUNT
      : Math.min(MOKA_PAGE_COUNT, Math.max(1, Math.ceil(count / pageSize)));
  for (let pageIndex = 0; pageIndex < pageCount; pageIndex += 1) {
    await sleep(REQUEST_INTERVAL_MS);
    try {
      const result = await capture(
        store,
        transport,
        {
          url: listUrl,
          method: "POST",
          headers,
          body: JSON.stringify(buildMokaListBody(spec, pageIndex * pageSize, pageSize)),
          sourceKey: spec.sourceKey,
          extractionRef: `list-${pageIndex + 1}`,
          bodyFile: `${spec.sourceKey}/samples/list-${pageIndex + 1}.json`,
          collectorVersion: MOKA_COLLECTOR_VERSION,
        },
        log,
        seenBodies,
        claimedByBody,
      );
      if (result !== null) {
        samples.push(result.ref);
      }
    } catch (error) {
      log.gaps.push(`${spec.sourceKey} PageIndex=${pageIndex} PageSize=${pageSize}: ${messageOf(error)}`);
    }
  }
  if (samples.length === 0) {
    log.gaps.push(`${spec.sourceKey}: 未取得任何列表样本，证据缺口`);
    return null;
  }
  const required = Math.min(MOKA_PAGE_COUNT, Math.max(1, spec.sparseJobCount ?? count ?? MOKA_PAGE_COUNT));
  if (samples.length < required) {
    log.gaps.push(`${spec.sourceKey}: 仅取得 ${samples.length}/${required} 份列表样本，证据缺口`);
  }
  return { source_key: spec.sourceKey, kind: "job", sample_count: samples.length, samples };
}

async function captureHunanRsjPolicy(
  store: SampleStore,
  transport: FetchTransport,
  log: CaptureLog,
  claimedByBody: Map<string, string>,
): Promise<ManifestSource | null> {
  await sleep(REQUEST_INTERVAL_MS);
  const seenBodies = new Map<string, string>();
  let list: CaptureResult | null;
  try {
    list = await capture(store, transport, {
      url: HUNAN_RSJ_LIST_URL,
      method: "GET",
      headers: { accept: "text/html" },
      sourceKey: HUNAN_RSJ_SOURCE_KEY,
      extractionRef: "list-1",
      bodyFile: `${HUNAN_RSJ_SOURCE_KEY}/samples/list-1.html`,
      collectorVersion: HUNAN_RSJ_COLLECTOR_VERSION,
    }, log, seenBodies, claimedByBody);
  } catch (error) {
    log.gaps.push(`${HUNAN_RSJ_SOURCE_KEY} ${HUNAN_RSJ_LIST_URL}: ${messageOf(error)}`);
    return null;
  }
  if (list === null) {
    log.gaps.push(`${HUNAN_RSJ_SOURCE_KEY}: 列表页正文与同源既有样本重复，证据缺口`);
    return null;
  }
  const samples: ManifestSampleRef[] = [list.ref];

  const items = parseHunanRsjList(list.body.toString("utf8"), HUNAN_RSJ_LIST_URL).slice(
    0,
    HUNAN_RSJ_DETAIL_COUNT,
  );
  if (items.length < HUNAN_RSJ_DETAIL_COUNT) {
    log.gaps.push(
      `${HUNAN_RSJ_SOURCE_KEY}: 列表仅解析出 ${items.length}/${HUNAN_RSJ_DETAIL_COUNT} 条，证据缺口`,
    );
  }

  for (const [index, item] of items.entries()) {
    await sleep(REQUEST_INTERVAL_MS);
    try {
      const detail = await capture(store, transport, {
        url: item.url,
        method: "GET",
        headers: { accept: "text/html" },
        sourceKey: HUNAN_RSJ_SOURCE_KEY,
        extractionRef: `detail-${index + 1}`,
        bodyFile: `${HUNAN_RSJ_SOURCE_KEY}/samples/detail-${index + 1}.html`,
        collectorVersion: HUNAN_RSJ_COLLECTOR_VERSION,
      }, log, seenBodies, claimedByBody);
      if (detail !== null) {
        samples.push(detail.ref);
      }
    } catch (error) {
      log.gaps.push(`${HUNAN_RSJ_SOURCE_KEY} ${item.url}: ${messageOf(error)}`);
    }
  }

  return { source_key: HUNAN_RSJ_SOURCE_KEY, kind: "policy", sample_count: samples.length, samples };
}

/** 配置驱动政策源：1 份列表 + 最多 2 份详情，正文按 spec 的列表选择器解析。 */
async function captureGenericPolicySource(
  store: SampleStore,
  transport: FetchTransport,
  spec: GenericPolicySpec,
  log: CaptureLog,
  claimedByBody: Map<string, string>,
): Promise<ManifestSource | null> {
  await sleep(REQUEST_INTERVAL_MS);
  const seenBodies = new Map<string, string>();
  let list: CaptureResult | null;
  try {
    list = await capture(store, transport, {
      url: spec.listUrl,
      method: "GET",
      headers: { accept: "text/html", "user-agent": GENERIC_POLICY_USER_AGENT },
      sourceKey: spec.sourceKey,
      extractionRef: "list-1",
      bodyFile: `${spec.sourceKey}/samples/list-1.html`,
      collectorVersion: "collector/0.1.0",
    }, log, seenBodies, claimedByBody);
  } catch (error) {
    log.gaps.push(`${spec.sourceKey} ${spec.listUrl}: ${messageOf(error)}`);
    return null;
  }
  if (list === null) {
    log.gaps.push(`${spec.sourceKey}: 列表页正文与同源既有样本重复，证据缺口`);
    return null;
  }
  const samples: ManifestSampleRef[] = [list.ref];
  const items = parseGenericPolicyList(list.body.toString("utf8"), spec.listUrl, spec).slice(0, 2);
  if (items.length < 2) {
    log.gaps.push(`${spec.sourceKey}: 列表仅解析出 ${items.length}/2 条，证据缺口`);
  }
  for (const [index, item] of items.entries()) {
    await sleep(REQUEST_INTERVAL_MS);
    try {
      const detail = await capture(store, transport, {
        url: item.url,
        method: "GET",
        headers: { accept: "text/html", "user-agent": GENERIC_POLICY_USER_AGENT },
        sourceKey: spec.sourceKey,
        extractionRef: `detail-${index + 1}`,
        bodyFile: `${spec.sourceKey}/samples/detail-${index + 1}.html`,
        collectorVersion: "collector/0.1.0",
      }, log, seenBodies, claimedByBody);
      if (detail !== null) samples.push(detail.ref);
    } catch (error) {
      log.gaps.push(`${spec.sourceKey} ${item.url}: ${messageOf(error)}`);
    }
  }
  return { source_key: spec.sourceKey, kind: "policy", sample_count: samples.length, samples };
}

/** 固定全文页政策源：逐篇登记原文，缺少任一篇都记为证据缺口。 */
async function captureFixedPolicySource(
  store: SampleStore,
  transport: FetchTransport,
  spec: FixedPolicySourceSpec,
  log: CaptureLog,
  claimedByBody: Map<string, string>,
): Promise<ManifestSource | null> {
  await sleep(REQUEST_INTERVAL_MS);
  const seenBodies = new Map<string, string>();
  const samples: ManifestSampleRef[] = [];
  for (const [index, document] of spec.documents.entries()) {
    await sleep(REQUEST_INTERVAL_MS);
    try {
      const sample = await capture(store, transport, {
        url: document.url,
        method: "GET",
        headers: { accept: "text/html", "user-agent": GENERIC_POLICY_USER_AGENT },
        sourceKey: spec.sourceKey,
        extractionRef: `doc-${index + 1}`,
        bodyFile: `${spec.sourceKey}/samples/doc-${index + 1}.html`,
        collectorVersion: "collector/0.1.0",
      }, log, seenBodies, claimedByBody);
      if (sample !== null) samples.push(sample.ref);
    } catch (error) {
      log.gaps.push(`${spec.sourceKey} ${document.url}: ${messageOf(error)}`);
    }
  }
  if (samples.length < spec.documents.length) {
    log.gaps.push(
      `${spec.sourceKey}: 仅取得 ${samples.length}/${spec.documents.length} 份全文样本，证据缺口`,
    );
  }
  if (samples.length === 0) {
    return null;
  }
  return { source_key: spec.sourceKey, kind: "policy", sample_count: samples.length, samples };
}

function parseOnlyFilter(argv: readonly string[]): ReadonlySet<string> | null {
  const index = argv.indexOf("--only");
  if (index === -1) {
    return null;
  }
  const value = argv[index + 1];
  if (value === undefined || value.length === 0) {
    throw new ConfigError("--only 需要逗号分隔的 source_key 列表");
  }
  return new Set(value.split(",").map((key) => key.trim()).filter((key) => key.length > 0));
}

/** 同 source_key 原位替换，未重抓的源与新增源顺序保持不变。 */
function mergeManifestSources(
  previous: readonly ManifestSource[],
  captured: readonly ManifestSource[],
): ManifestSource[] {
  const pending = new Map(captured.map((source) => [source.source_key, source]));
  const merged: ManifestSource[] = [];
  for (const source of previous) {
    const replacement = pending.get(source.source_key);
    if (replacement === undefined) {
      merged.push(source);
      continue;
    }
    merged.push(replacement);
    pending.delete(source.source_key);
  }
  merged.push(...pending.values());
  return merged;
}

async function main(): Promise<void> {
  const only = parseOnlyFilter(process.argv.slice(2));
  const store = new SampleStore(SAMPLES_DIR);
  const transport = new HttpTransport();
  const log: CaptureLog = { warnings: [], gaps: [] };
  const captured: ManifestSource[] = [];

  const previous = JSON.parse(
    await readFile(join(SAMPLES_DIR, "manifest.json"), "utf8"),
  ) as SampleManifest;
  // 正文 sha 的既有归属：跨源同字节样本只保留先登记的一份，保证 sample_id 全局唯一。
  const claimedByBody = new Map<string, string>();
  for (const source of previous.sources) {
    for (const sample of source.samples) {
      claimedByBody.set(sample.body_sha256, source.source_key);
    }
  }

  for (const spec of ZHIYE_SOURCE_SPECS) {
    if (only !== null && !only.has(spec.sourceKey)) {
      continue;
    }
    const source = await captureZhiyeSource(store, transport, spec, log, claimedByBody);
    if (source !== null) {
      captured.push(source);
    }
  }

  for (const spec of FEISHU_SOURCE_SPECS) {
    if (only !== null && !only.has(spec.sourceKey)) {
      continue;
    }
    const source = await captureFeishuSource(store, transport, spec, log, claimedByBody);
    if (source !== null) {
      captured.push(source);
    }
  }

  for (const spec of MOKA_SOURCE_SPECS) {
    if (only !== null && !only.has(spec.sourceKey)) {
      continue;
    }
    const source = await captureMokaSource(store, transport, spec, log, claimedByBody);
    if (source !== null) {
      captured.push(source);
    }
  }

  if (only === null || only.has(HUNAN_RSJ_SOURCE_KEY)) {
    const hunanRsj = await captureHunanRsjPolicy(store, transport, log, claimedByBody);
    if (hunanRsj !== null) {
      captured.push(hunanRsj);
    }
  }

  for (const spec of GENERIC_POLICY_SPECS) {
    if (only !== null && !only.has(spec.sourceKey)) {
      continue;
    }
    const source = await captureGenericPolicySource(store, transport, spec, log, claimedByBody);
    if (source !== null) {
      captured.push(source);
    }
  }

  for (const spec of FIXED_POLICY_SPECS) {
    if (only !== null && !only.has(spec.sourceKey)) {
      continue;
    }
    const source = await captureFixedPolicySource(store, transport, spec, log, claimedByBody);
    if (source !== null) {
      captured.push(source);
    }
  }

  // 运行期记录统一 `run:` 前缀并双写 stderr；规格性说明（非 `run:` 条目）原样保留，--only 重抓不会覆盖。
  const specNotes = (previous.capture_notes ?? []).filter((note) => !note.startsWith("run: "));
  const runNotes = [
    ...log.warnings.map((warning) => `run: note: ${warning}`),
    ...log.gaps.map((gap) => `run: gap: ${gap}`),
  ];
  const manifest = buildSampleManifest(
    {
      generatedAt: new Date().toISOString(),
      sources: mergeManifestSources(previous.sources, captured),
    },
    [...specNotes, ...runNotes],
  );
  await writeFile(
    join(SAMPLES_DIR, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );

  for (const source of captured) {
    process.stdout.write(`${source.source_key}:${source.kind}:${source.sample_count}\n`);
  }
  for (const warning of log.warnings) {
    process.stderr.write(`note: ${warning}\n`);
  }
  for (const gap of log.gaps) {
    process.stderr.write(`gap: ${gap}\n`);
  }
  if (log.gaps.length > 0) {
    process.exitCode = 1;
  }
}

await main();
