import { Agent, fetch as undiciFetch } from "undici";
import { detectBlock } from "./block-detector.ts";
import { AccessBlockedError, ConfigError, RequestTimeoutError, SchemeDowngradeError } from "./errors.ts";
import { networkCallCounter } from "./transport.ts";
import type { FetchTransport, PageRequest, TransportResponse } from "./transport.ts";

const CHARSET_PATTERN = /charset=["']?([A-Za-z0-9_-]+)/i;

function decodeBody(
  body: Buffer,
  contentType: string | null,
  headers: Readonly<Record<string, string>>,
): string {
  let charset: string | null = null;
  if (contentType !== null) {
    charset = CHARSET_PATTERN.exec(contentType)?.[1] ?? null;
  }
  if (charset === null) {
    const headerCharset = headers["content-type"] ?? null;
    if (headerCharset !== null) {
      charset = CHARSET_PATTERN.exec(headerCharset)?.[1] ?? null;
    }
  }
  if (charset === null) {
    charset = CHARSET_PATTERN.exec(body.subarray(0, 2048).toString("latin1"))?.[1] ?? null;
  }
  try {
    return new TextDecoder(charset?.toLowerCase() ?? "utf-8").decode(body);
  } catch {
    return new TextDecoder("utf-8").decode(body);
  }
}


const MAX_REDIRECTS = 5;

function assertSupportedScheme(url: string, sourceKey: string, label: string): string {
  let protocol: string;
  try {
    protocol = new URL(url).protocol;
  } catch {
    throw new SchemeDowngradeError(`${label}不是合法 URL：${url}`, sourceKey);
  }
  if (protocol !== "http:" && protocol !== "https:") {
    throw new SchemeDowngradeError(`${label}协议不受支持：${protocol}`, sourceKey);
  }
  return protocol;
}

/**
 * 极窄的 HTTPS→HTTP 降级豁免：教育部（www.moe.gov.cn）只提供 http 正文，
 * 公告公示栏目的列表与详情在 https 上 302 到同 host、同 path 的 http 地址。
 * 只有「同 host + 同 path + 同 query，且落点在该栏目的 http 地址」才放行；
 * 其余任何降级仍按 transport_security 拒绝。明文内容存在被篡改风险，
 * 仅用于公开政策原文，来源定义里必须写明该限制。
 */
const HTTP_DOWNGRADE_ALLOWLIST: readonly { readonly hostname: string; readonly pathPrefix: string }[] = [
  { hostname: "www.moe.gov.cn", pathPrefix: "/jyb_xxgk/s5743/s5744/" },
];

function isAllowedHttpDowngrade(fromUrl: string, toUrl: string): boolean {
  let from: URL;
  let to: URL;
  try {
    from = new URL(fromUrl);
    to = new URL(toUrl);
  } catch {
    return false;
  }
  if (from.protocol !== "https:" || to.protocol !== "http:") {
    return false;
  }
  if (from.hostname !== to.hostname || from.port !== to.port) {
    return false;
  }
  if (from.pathname !== to.pathname || from.search !== to.search) {
    return false;
  }
  return HTTP_DOWNGRADE_ALLOWLIST.some(
    (rule) => rule.hostname === to.hostname && to.pathname.startsWith(rule.pathPrefix),
  );
}

function assertNoSchemeDowngrade(fromUrl: string, toUrl: string, sourceKey: string): void {
  const from = assertSupportedScheme(fromUrl, sourceKey, "当前请求");
  const to = assertSupportedScheme(toUrl, sourceKey, "重定向目标");
  if (from === "https:" && to === "http:" && !isAllowedHttpDowngrade(fromUrl, toUrl)) {
    throw new SchemeDowngradeError(
      `HTTPS 请求被重定向降级到 HTTP：${fromUrl} → ${toUrl}`,
      sourceKey,
    );
  }
}

interface FollowResult {
  readonly response: Response;
  readonly finalUrl: string;
}

/**
 * 个别站点的默认 ECDHE 协商会给出 OpenSSL 拒绝的 ECPoint（ERR_SSL_BAD_ECPOINT）。
 * 按曲线缓存一个 undici Agent，只在来源显式要求时使用，其他来源仍走全局 fetch。
 */
const tlsAgents = new Map<string, Agent>();

function tlsDispatcher(curve: string): Agent {
  const cached = tlsAgents.get(curve);
  if (cached !== undefined) {
    return cached;
  }
  const agent = new Agent({ connect: { ecdhCurve: curve } });
  tlsAgents.set(curve, agent);
  return agent;
}

/**
 * 手动跟随重定向，逐跳校验协议。
 * 使用 redirect:"manual" 是因为 fetch 只暴露最终 URL，链式 https→http→https 在 follow 模式下不可见。
 */
async function followRedirects(
  fetchImpl: typeof fetch,
  request: PageRequest,
  signal: AbortSignal,
): Promise<FollowResult> {
  let currentUrl = request.url;
  assertSupportedScheme(currentUrl, request.sourceKey, "请求");
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const init: RequestInit = {
      method: request.method,
      headers: request.headers,
      redirect: "manual",
      signal,
      ...(request.body === undefined ? {} : { body: request.body }),
    };
    // 全局 fetch 用的是 Node 内置 undici；把用户态 undici 的 Agent 传给它会因 Dispatcher 接口版本
    // 不同报 invalid onRequestStart。指定曲线时改用同一个 undici 包的 fetch 与 Agent。
    const response =
      request.tlsCurve === undefined
        ? await fetchImpl(currentUrl, init)
        : ((await undiciFetch(currentUrl, {
            ...init,
            dispatcher: tlsDispatcher(request.tlsCurve),
          } as unknown as Parameters<typeof undiciFetch>[1])) as unknown as Response);
    if (response.status >= 300 && response.status < 400) {
      if (request.method === "POST") {
        throw new ConfigError(
          `POST 请求不接受重定向（${response.status}）：${currentUrl}`,
          request.sourceKey,
        );
      }
      const location = response.headers.get("location");
      if (location === null) {
        return { response, finalUrl: currentUrl };
      }
      const nextUrl = new URL(location, currentUrl).toString();
      assertNoSchemeDowngrade(currentUrl, nextUrl, request.sourceKey);
      currentUrl = nextUrl;
      continue;
    }
    return { response, finalUrl: currentUrl };
  }
  throw new AccessBlockedError(
    "redirect_loop",
    `重定向超过 ${MAX_REDIRECTS} 跳：${request.url}`,
    request.sourceKey,
  );
}

export interface HttpTransportOptions {
  readonly fetchImpl?: typeof fetch;
}

export class HttpTransport implements FetchTransport {
  private readonly fetchImpl: typeof fetch;

  constructor(options: HttpTransportOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  async fetchPage(request: PageRequest): Promise<TransportResponse> {
    networkCallCounter.increment();
    const timeoutMs = Math.min(request.pageTimeoutMs, 30_000);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const signal =
        request.signal === undefined
          ? controller.signal
          : AbortSignal.any([controller.signal, request.signal]);
      const { response, finalUrl } = await followRedirects(this.fetchImpl, request, signal);
      const body = Buffer.from(await response.arrayBuffer());
      const headers: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
      const contentType = headers["content-type"] ?? null;
      const blocked = detectBlock({
        status: response.status,
        requestUrl: request.url,
        finalUrl,
        bodyText: decodeBody(body, contentType, headers),
        contentType,
        sourceKey: request.sourceKey,
      });
      if (blocked !== null) {
        throw blocked;
      }
      return {
        status: response.status,
        requestUrl: request.url,
        finalUrl,
        contentType,
        headers,
        body,
        fetchedAt: new Date().toISOString(),
      };
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        if (request.signal?.aborted === true) {
          throw error;
        }
        throw new RequestTimeoutError(`单页请求在 ${timeoutMs}ms 后超时`, request.sourceKey);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}