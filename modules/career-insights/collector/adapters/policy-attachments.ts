import { load } from "cheerio";

/**
 * 政策附件处理：通知类政策正文只有几百字，实质内容在 PDF 附件里。
 * 这里只做确定性解析：从详情页 HTML 找同页 PDF 链接，把附件文本并入正文。
 */
export const POLICY_ATTACHMENT_MARKER = "===== 政策附件正文 =====";
export const MAX_POLICY_BODY_CHARS = 200_000;
export const MAX_ATTACHMENTS_PER_POLICY = 3;

/** 从政策详情页提取 PDF 附件绝对地址；忽略 .ofd/.doc 等暂不解析的格式。 */
export function extractPolicyAttachmentUrls(html: string, baseUrl: string): string[] {
  const $ = load(html);
  const urls: string[] = [];
  $("a[href]").each((_, element) => {
    const href = $(element).attr("href");
    if (href === undefined) return;
    let url: URL;
    try {
      url = new URL(href, baseUrl);
    } catch {
      return;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return;
    if (!/\.pdf$/i.test(url.pathname)) return;
    const absolute = url.toString();
    if (!urls.includes(absolute)) urls.push(absolute);
  });
  return urls;
}

export interface PolicyAttachmentTextV1 {
  url: string;
  text: string;
}

export interface MergePolicyBodyResultV1 {
  body: string;
  added: number;
}

function normalizeAttachmentText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * 把附件文本追加到通知正文后。已包含同一附件（按开头 80 字判断）时跳过，
 * 保证重复执行不会把 PDF 正文叠加多次。
 */
export function mergePolicyBodyWithAttachments(
  noticeBody: string,
  attachments: readonly PolicyAttachmentTextV1[],
): MergePolicyBodyResultV1 {
  let merged = noticeBody.trim();
  let added = 0;
  for (const attachment of attachments) {
    const text = normalizeAttachmentText(attachment.text);
    if (text.length < 20) continue;
    if (merged.includes(text.slice(0, 80))) continue;
    merged += `\n\n${POLICY_ATTACHMENT_MARKER}\n来源：${attachment.url}\n\n${text}`;
    added += 1;
    if (merged.length >= MAX_POLICY_BODY_CHARS) break;
  }
  return { body: merged.slice(0, MAX_POLICY_BODY_CHARS), added };
}
