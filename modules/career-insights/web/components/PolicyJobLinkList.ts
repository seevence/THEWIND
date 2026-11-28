import { Fragment, createElement as h, type ReactElement } from "react";
import { Link } from "react-router";
import type {
  PolicyJobLinkItemV1,
  PolicyJobLinkListResponseV1,
  PolicyJobLinkStatusV1,
} from "@aihot/career-insights/contracts";
import {
  POLICY_JOB_LINK_STATUS_LABELS,
  ROLE_FAMILY_LABELS,
  isSafeExternalUrl,
  skillLabel,
} from "../labels.ts";
import { buildPolicyJobLinksHref, type PolicyJobLinkFilters } from "../policy-job-links.ts";
import { CareerDate, CareerTime } from "../time.ts";

const CHIP_CLASS = "inline-flex h-11 items-center rounded-full border px-3 text-[12px] font-medium break-words sm:h-8";
const CHIP_ACTIVE_CLASS = `${CHIP_CLASS} border-accent bg-accent text-accent-contrast`;
const CHIP_IDLE_CLASS = `${CHIP_CLASS} border-line-strong text-ink-2`;

const STATUS_OPTIONS: ReadonlyArray<{ value?: PolicyJobLinkStatusV1; label: string }> = [
  { label: "全部" },
  { value: "confirmed_candidate", label: POLICY_JOB_LINK_STATUS_LABELS.confirmed_candidate },
  { value: "review", label: POLICY_JOB_LINK_STATUS_LABELS.review },
];

function ExternalLink({ href, className, children }: {
  href: string;
  className: string;
  children: ReactElement | string;
}): ReactElement {
  if (!isSafeExternalUrl(href)) return h("span", { className }, children);
  return h("a", { href, target: "_blank", rel: "noopener noreferrer", className }, children);
}

function quoteList(quotes: readonly string[]): ReactElement {
  return h(
    "blockquote",
    { className: "mt-1 space-y-1 border-l-2 border-line-strong pl-3 text-[13px] leading-relaxed text-ink-2" },
    ...quotes.map((quote) => h("p", { key: quote, className: "break-words" }, `“${quote}”`)),
  );
}

function chainLine(item: PolicyJobLinkItemV1): ReactElement {
  const policyNodes = item.industry_chain.length === 0
    ? "未命中产业链环节"
    : item.industry_chain
        .map((node) => (node.scope === "node" && node.node_name !== null ? node.node_name : node.chain_name))
        .join("、");
  const jobNodes = item.job_chain_nodes.length === 0
    ? "岗位标题未命中链节点"
    : item.job_chain_nodes.map((node) => `${node.chain_name} / ${node.node_name}`).join("、");
  return h(
    "div",
    { className: "text-[12px] leading-relaxed text-ink-3 break-words" },
    h("span", { className: "text-ink-4" }, "产业链节点："),
    policyNodes,
    h("span", { className: "mx-1 text-ink-4" }, "→"),
    jobNodes,
  );
}

function timeWindowLine(item: PolicyJobLinkItemV1): ReactElement {
  const { policy_date: policyDate, job_date: jobDate, days, in_window: inWindow } = item.time_window;
  // days 是带方向的差值：岗位早于政策为负数。页面写清方向与实际间隔，不让「相距 -107 天」这种字样露出去。
  const relation = days === null
    ? null
    : days === 0
      ? "岗位与政策同日"
      : days < 0
        ? `岗位早于政策 ${Math.abs(days)} 天`
        : `岗位晚于政策 ${days} 天`;
  const verdict = days === null ? null : inWindow ? "在 365 天窗口内，计入时间加分" : "超出 365 天窗口，不计时间加分";
  const text = jobDate === null
    ? "岗位没有发布日期，不计时间窗加分。"
    : relation === null || verdict === null
      ? "时间窗无法计算。"
      : `${relation}，${verdict}。`;
  return h(
    "p",
    { className: "text-[11px] leading-relaxed text-ink-4 break-words" },
    `时间窗：政策 ${policyDate ?? "未注明"} · 岗位 ${jobDate ?? "未注明"}；${text}`,
  );
}

function PolicyJobLinkRow({ item }: { item: PolicyJobLinkItemV1 }): ReactElement {
  return h(
    "li",
    { "data-policy-job-link": true, "data-status": item.status, className: "space-y-2 px-4 py-4" },
    h(
      "div",
      { className: "flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-ink-4" },
      h(
        "span",
        { "data-link-status": item.status, className: "rounded-full bg-bg-sunk px-2 py-0.5 font-medium text-ink-2" },
        POLICY_JOB_LINK_STATUS_LABELS[item.status],
      ),
      h("span", { className: "num" }, `匹配分 ${item.score.toFixed(2)}`),
      h("span", null, "·"),
      h("span", null, "计算于 "),
      h(CareerTime, { value: item.computed_at }),
    ),
    h("div", null, h("div", { className: "text-[11px] text-ink-4" }, "政策证据"), quoteList(item.policy_quotes)),
    chainLine(item),
    h(
      "div",
      { className: "flex flex-wrap items-baseline gap-x-2 gap-y-1 text-[14px]" },
      h(
        ExternalLink,
        {
          href: item.job.official_url,
          className: "break-words font-semibold text-accent hover:underline",
          children: item.job.title,
        },
      ),
      h("span", { className: "text-[12px] text-ink-3" }, `· ${item.job.company_name}`),
      item.job.published_at === null
        ? null
        : h("span", { className: "flex items-baseline gap-1 text-[12px] text-ink-3" }, h("span", null, "·"), h(CareerTime, { value: item.job.published_at })),
    ),
    h(
      "div",
      { className: "text-[12px] leading-relaxed text-ink-3 break-words" },
      h("span", { className: "text-ink-4" }, "政策原文："),
      h(ExternalLink, {
        href: item.policy.official_url,
        className: "text-accent hover:underline",
        children: item.policy.title,
      }),
      h("span", null, ` · ${item.policy.issuer}`),
      item.policy.published_at === null
        ? null
        : h("span", { className: "flex flex-wrap items-baseline gap-1" }, h("span", null, "·"), h(CareerDate, { value: item.policy.published_at })),
    ),
    item.reasons.length === 0
      ? null
      : h(
          "ul",
          { className: "list-disc space-y-0.5 pl-5 text-[12px] leading-relaxed text-ink-3" },
          ...item.reasons.map((reason) => h("li", { key: reason, className: "break-words" }, reason)),
        ),
    item.occupation_role_families.length === 0 && item.shared_skills.length === 0
      ? null
      : h(
          "p",
          { className: "text-[11px] leading-relaxed text-ink-4 break-words" },
          ...(item.occupation_role_families.length === 0
            ? []
            : [
                `职业方向：${item.occupation_role_families.map((family) => ROLE_FAMILY_LABELS[family]).join("、")}`,
                "；",
              ]),
          ...(item.shared_skills.length === 0
            ? []
            : [`共同技能：${item.shared_skills.map(skillLabel).join("、")}`]),
        ),
    timeWindowLine(item),
    item.limitations.length === 0
      ? null
      : h(
          "p",
          { className: "text-[11px] leading-relaxed text-ink-4 break-words" },
          `限制：${item.limitations.join("；")}`,
        ),
  );
}

export function PolicyJobLinkList({ links, filters }: {
  links: PolicyJobLinkListResponseV1;
  filters: PolicyJobLinkFilters;
}): ReactElement {
  const outOfRange = links.items.length === 0 && links.total > 0;
  const hrefForPage = (target: number) =>
    buildPolicyJobLinksHref({ ...filters, page: target, page_size: links.page_size });

  return h(
    Fragment,
    null,
    h(
      "section",
      { "aria-labelledby": "policy-job-link-filters", className: "space-y-3 rounded-card border border-line bg-surface p-4" },
      h("h2", { id: "policy-job-link-filters", className: "text-[16px] font-semibold text-ink" }, "筛选证据链"),
      filters.policy_id === undefined
        ? null
        : h(
            "div",
            {
              "data-policy-filter": filters.policy_id,
              className: "flex flex-wrap items-center justify-between gap-2 rounded-control bg-bg-sunk px-3 py-2 text-[12px] leading-relaxed text-ink-3",
            },
            h(
              "span",
              { className: "break-words" },
              `仅显示所选政策的证据链${links.items[0] === undefined ? "" : `：${links.items[0].policy.title}`}`,
            ),
            h(
              Link,
              {
                to: buildPolicyJobLinksHref({ page: 1, page_size: filters.page_size, status: filters.status }),
                className: "whitespace-nowrap text-accent hover:underline",
              },
              "查看全部政策",
            ),
          ),
      h(
        "div",
        { className: "flex flex-wrap items-baseline gap-x-2 gap-y-2", "data-filter-group": "状态" },
        h("span", { className: "text-[12px] text-ink-4" }, "状态"),
        ...STATUS_OPTIONS.map((option) =>
          h(
            Link,
            {
              key: option.value ?? "all",
              to: buildPolicyJobLinksHref({
                page: 1,
                page_size: filters.page_size,
                policy_id: filters.policy_id,
                status: option.value,
              }),
              "aria-current": filters.status === option.value ? "page" : undefined,
              className: filters.status === option.value ? CHIP_ACTIVE_CLASS : CHIP_IDLE_CLASS,
            },
            option.label,
          ),
        ),
      ),
    ),
    h(
      "section",
      { "aria-labelledby": "policy-job-link-list" },
      h(
        "div",
        { className: "flex flex-wrap items-baseline justify-between gap-2" },
        h("h2", { id: "policy-job-link-list", className: "text-[18px] font-semibold text-ink" }, "证据链列表"),
        h("span", { className: "num text-[12px] text-ink-4" }, `共 ${links.total} 条`),
      ),
      outOfRange
        ? h(
            "div",
            { className: "mt-3 rounded-card border border-line bg-surface p-6 text-center" },
            h("p", { role: "status", className: "text-[14px] text-ink-2" }, "当前页没有链接，可能已超出结果页数。"),
            h(
              Link,
              {
                to: hrefForPage(1),
                className: "mt-3 inline-flex h-11 items-center rounded-full border border-line-strong px-5 text-[13px] font-medium text-ink-2 sm:h-9",
              },
              "回到第 1 页",
            ),
          )
        : links.total > 0
          ? h(
              "ul",
              { className: "mt-3 divide-y divide-line-soft overflow-hidden rounded-card border border-line bg-surface" },
              ...links.items.map((item) => h(PolicyJobLinkRow, { key: `${item.policy_item_id}:${item.job.id}`, item })),
            )
          : h(
              "section",
              { role: "status", className: "mt-3 rounded-card border border-line bg-surface px-5 py-8 text-center" },
              h("h3", { className: "text-[16px] font-semibold text-ink" }, "当前筛选下暂无政策—岗位链接"),
              h(
                "p",
                { className: "mt-2 text-[13px] leading-relaxed text-ink-3" },
                "只有政策抽取出行业/职业证据、且与在招岗位文本交集足够时才生成链接；没有链接不代表政策与就业无关。",
              ),
              filters.status === undefined
                ? null
                : h(
                    Link,
                    {
                      to: buildPolicyJobLinksHref({ page: 1, page_size: filters.page_size }),
                      className: "mt-4 inline-flex h-11 items-center rounded-full border border-line-strong px-5 text-[13px] font-medium text-ink-2 sm:h-9",
                    },
                    "查看全部状态",
                  ),
            ),
    ),
  );
}
