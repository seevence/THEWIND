import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_POLICY_BODY_CHARS,
  POLICY_ATTACHMENT_MARKER,
  extractPolicyAttachmentUrls,
  mergePolicyBodyWithAttachments,
} from "../collector/adapters/policy-attachments.ts";

test("从详情页提取 PDF 附件，忽略 ofd/锚点并去重", () => {
  const html = `
    <article>
      <a href="./P020261113393935985000.pdf">实施方案.pdf</a>
      <a href="https://www.ndrc.gov.cn/files/plan.PDF?v=2">规划.PDF</a>
      <a href="./P020261113393936584575.ofd">实施方案.ofd</a>
      <a href="#top">返回顶部</a>
      <a href="./P020261113393935985000.pdf">重复链接</a>
    </article>`;
  assert.deepEqual(
    extractPolicyAttachmentUrls(html, "https://www.ndrc.gov.cn/xxgk/zcfb/tz/202611/t20261113_1408810.html"),
    [
      "https://www.ndrc.gov.cn/xxgk/zcfb/tz/202611/P020261113393935985000.pdf",
      "https://www.ndrc.gov.cn/files/plan.PDF?v=2",
    ],
  );
});

test("附件正文追加到通知正文，重复执行不叠加", () => {
  const notice = "现将《实施方案》印发给你们，请结合实际抓好贯彻落实。";
  const attachments = [
    { url: "https://example.com/a.pdf", text: "一、总体要求\n\n到2030年，新型储能装机规模显著提升。" },
    { url: "https://example.com/b.pdf", text: "二、重点任务\n\n加快储能变流器、电池管理系统研发。" },
  ];
  const first = mergePolicyBodyWithAttachments(notice, attachments);

  assert.equal(first.added, 2);
  assert.ok(first.body.startsWith(notice));
  assert.ok(first.body.includes(POLICY_ATTACHMENT_MARKER));
  assert.ok(first.body.includes("来源：https://example.com/a.pdf"));
  assert.ok(first.body.includes("加快储能变流器"));

  const second = mergePolicyBodyWithAttachments(first.body, attachments);
  assert.equal(second.added, 0);
  assert.equal(second.body, first.body);
});

test("过短附件被忽略，正文长度有上限", () => {
  assert.equal(
    mergePolicyBodyWithAttachments("通知正文", [{ url: "https://example.com/short.pdf", text: "太短" }]).added,
    0,
  );

  const long = mergePolicyBodyWithAttachments("通知正文", [
    { url: "https://example.com/long.pdf", text: "长".repeat(MAX_POLICY_BODY_CHARS + 100) },
  ]);
  assert.ok(long.body.length <= MAX_POLICY_BODY_CHARS);
});
