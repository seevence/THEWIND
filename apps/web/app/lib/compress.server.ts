import { createBrotliCompress, createGzip, constants, type BrotliCompress, type Gzip } from "node:zlib";
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from "node:http";

/**
 * 响应体压缩。首页与洞察页的 SSR HTML 有 2.2MB、岗位 summary 有 2.9MB，不压缩时每次都要照原样传。
 *
 * 只在四件事同时成立时启用：客户端声明支持 br/gzip、状态码是带体的 2xx、类型可压缩、响应没有
 * 已知的小 Content-Length。text/event-stream 排除（流式不能攒着压），已带 Content-Encoding 的不动。
 * 压缩后长度未知，Content-Length 会被去掉，改用 chunked。
 */
const COMPRESSIBLE = /^(?:text\/(?!event-stream)|application\/(?:json|javascript|xml|ld\+json|rss\+json|manifest\+json)|image\/svg\+xml)/i;
const MIN_BYTES = 1024;

export function withCompression(req: IncomingMessage, res: ServerResponse): void {
  if (req.method === "HEAD") return;
  const accept = String(req.headers["accept-encoding"] ?? "");
  const encoding = /\bbr\b/.test(accept) ? "br" : /\bgzip\b/.test(accept) ? "gzip" : null;
  if (encoding === null) return;

  const writeHead = res.writeHead.bind(res);
  const write = res.write.bind(res);
  const end = res.end.bind(res);
  let zip: Gzip | BrotliCompress | null = null;

  res.writeHead = ((status: number, ...rest: unknown[]) => {
    const headers = (typeof rest[0] === "string" ? rest[1] : rest[0]) as OutgoingHttpHeaders | undefined;
    const type = String(headers?.["Content-Type"] ?? headers?.["content-type"] ?? res.getHeader("Content-Type") ?? "");
    const length = Number(headers?.["Content-Length"] ?? headers?.["content-length"] ?? res.getHeader("Content-Length"));
    const already = headers?.["Content-Encoding"] ?? headers?.["content-encoding"] ?? res.getHeader("Content-Encoding");
    const compressible = status >= 200 && status < 300 && status !== 204 && status !== 304
      && !already && COMPRESSIBLE.test(type)
      && (!Number.isFinite(length) || length >= MIN_BYTES);

    if (compressible) {
      if (headers) {
        delete headers["Content-Length"];
        delete headers["content-length"];
      }
      res.removeHeader("Content-Length");
      res.setHeader("Content-Encoding", encoding);
      const vary = res.getHeader("Vary");
      res.setHeader("Vary", vary ? `${vary}, Accept-Encoding` : "Accept-Encoding");
      zip = encoding === "br"
        ? createBrotliCompress({ params: { [constants.BROTLI_PARAM_QUALITY]: 4 } })
        : createGzip();
      zip.on("data", (chunk: Buffer) => { write(chunk); });
      zip.on("end", () => { end(); });
      zip.on("error", () => { res.destroy(); });
      // 背压要转发：调用方按 res.write() 的返回值等 res 的 drain，而压缩流的背压发生在 zip 上，
      // 不转发的话写完最后一个分块后调用方会一直等，响应永远不结束。
      zip.on("drain", () => { res.emit("drain"); });
    }
    return (writeHead as (...args: unknown[]) => unknown)(status, ...rest);
  }) as typeof res.writeHead;

  res.write = ((chunk: unknown, encodingArg?: unknown, callback?: unknown) => {
    if (zip === null) return (write as (...args: unknown[]) => unknown)(chunk, encodingArg, callback);
    return (zip.write as (...args: unknown[]) => unknown)(chunk, encodingArg, callback);
  }) as typeof res.write;

  res.end = ((chunk?: unknown, encodingArg?: unknown, callback?: unknown) => {
    if (zip === null) return (end as (...args: unknown[]) => unknown)(chunk, encodingArg, callback);
    if (typeof chunk !== "function" && chunk !== undefined && chunk !== null) {
      (zip.write as (...args: unknown[]) => unknown)(chunk);
    }
    zip.end();
    return res;
  }) as typeof res.end;
}
