import { Fragment, createElement as h, type ReactElement } from "react";
import { Link } from "react-router";
import type {
  PolicyInferredBasisV1,
  PolicyInferredLinkItemV1,
  PolicyInferredLinkListResponseV1,
} from "@aihot/career-insights/contracts";
import { isSafeExternalUrl } from "../labels.ts";
import { buildPolicyInferredLinksHref, type PolicyInferredLinkFilters } from "../policy-inferred-links.ts";
import { CareerDate, CareerTime } from "../time.ts";

/** 推断依据的中文标签：与证据链的「已确认候选/待复核」区分，明确不是原文证据。 */
export const POLICY_INFERRED_BASIS_LABELS: Readonly<Record<PolicyInferredBasisV1, string>> = {
  company_industry: "公司行业命中",
  chain_adjacency: "产业链相邻",
};

const BANNER_TEXT = "推断图层：非政策原文证据";

const CHIP_CLASS = "inline-flex h-11 items-center rounded-full border px-3 text-[12px] font-medium break-words sm:h-8";
const CHIP_ACTIVE_CLASS = `${CHIP_CLASS} border-accent bg-accent text-accent-contrast`;
const CHIP_IDLE_CLASS = `${CHIP_CLASS} border-line-strong text-ink-2`;

const BASIS_OPTIONS: ReadonlyArray<PolicyInferredBasisV1> = ["company_industry", "chain_adjacency"];
/** 政策标题在 chip 里截到 18 字，超出补省略号；完整标题仍在列表条目里。 */
const POLICY_CHIP_TITLE_LENGTH = 18;

function policyChipLabel(title: string, count: number): string {
  const short = title.length > POLICY_CHIP_TITLE_LENGTH ? `${title.slice(0, POLICY_CHIP_TITLE_LENGTH)}…` : title;
  return `${short}（${count}）`;
}

/** 筛选 chip：dataAttr 用变量传入，避免把自定义 data-* 直接写进 Link 的已知属性。 */
function filterChip(options: {
  key: string;
  label: string;
  href: string;
  active: boolean;
  dataAttr: "data-inferred-basis-filter" | "data-inferred-policy-filter";
  dataValue: string;
}): ReactElement {
  const { key, label, href, active, dataAttr, dataValue } = options;
  return h(
    Link,
    {
      key,
      to: href,
      [dataAttr]: dataValue,
      "aria-current": active ? "page" : undefined,
      className: active ? CHIP_ACTIVE_CLASS : CHIP_IDLE_CLASS,
    },
    label,
  );
}

function ExternalLink({ href, className, children }: {
  href: string;
  className: string;
  children: ReactElement | string;
}): ReactElement {
  if (!isSafeExternalUrl(href)) return h("span", { className }, children);
  return h("a", { href, target: "_blank", rel: "noopener noreferrer", className }, children);
}

function targetChainText(item: PolicyInferredLinkItemV1): string {
  return item.target_chains.length === 0
    ? "未命中目标产业链"
    : item.target_chains.map((chain) => chain.chain_name).join("、");
}

function adjacencyText(item: PolicyInferredLinkItemV1): string | null {
  const adjacency = item.adjacency;
  if (adjacency === null) return null;
  const direction = adjacency.direction === "upstream" ? "上游" : "下游";
  return `${adjacency.policy_chain} →（${direction}相邻）${adjacency.neighbor_chain}；${adjacency.relation}`;
}

function PolicyInferredLinkRow({ item }: { item: PolicyInferredLinkItemV1 }): ReactElement {
  const adjacency = adjacencyText(item);
  return h(
    "li",
    { "data-policy-inferred-link": true, "data-basis": item.basis, className: "space-y-2 px-4 py-4" },
    h(
      "div",
      { className: "flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-ink-4" },
      h(
        "span",
        { "data-inferred-basis": item.basis, className: "rounded-full bg-bg-sunk px-2 py-0.5 font-medium text-ink-2" },
        POLICY_INFERRED_BASIS_LABELS[item.basis],
      ),
      h("span", { className: "text-ink-4" }, "推断层 · 非原文证据"),
    ),
    h(
      "div",
      { className: "flex flex-wrap items-baseline gap-x-2 gap-y-1 text-[14px]" },
      h(ExternalLink, {
        href: item.job.official_url,
        className: "break-words font-semibold text-accent hover:underline",
        children: item.job.title,
      }),
      h("span", { className: "text-[12px] text-ink-3" }, `· ${item.job.company_name}`),
      item.job.published_at === null
        ? null
        : h(
            "span",
            { className: "flex items-baseline gap-1 text-[12px] text-ink-3" },
            h("span", null, "·"),
            h(CareerTime, { value: item.job.published_at }),
          ),
    ),
    h(
      "div",
      { className: "text-[12px] leading-relaxed text-ink-3 break-words" },
      h("span", { className: "text-ink-4" }, "政策："),
      h(ExternalLink, {
        href: item.policy.official_url,
        className: "text-accent hover:underline",
        children: item.policy.title,
      }),
      item.policy.published_at === null
        ? null
        : h(
            "span",
            { className: "flex flex-wrap items-baseline gap-1" },
            h("span", null, "·"),
            h(CareerDate, { value: item.policy.published_at }),
          ),
    ),
    h(
      "div",
      { className: "text-[12px] leading-relaxed text-ink-3 break-words" },
      h("span", { className: "text-ink-4" }, "目标链："),
      targetChainText(item),
    ),
    adjacency === null
      ? null
      : h(
          "div",
          { "data-adjacency": true, className: "text-[12px] leading-relaxed text-ink-3 break-words" },
          h("span", { className: "text-ink-4" }, "邻接路径："),
          adjacency,
        ),
    h(
      "p",
      { className: "text-[12px] leading-relaxed text-ink-3 break-words" },
      h("span", { className: "text-ink-4" }, "推断理由："),
      item.reason,
    ),
  );
}

export function PolicyInferredLinkList({ links, filters }: {
  links: PolicyInferredLinkListResponseV1;
  filters: PolicyInferredLinkFilters;
}): ReactElement {
  const outOfRange = links.items.length === 0 && links.total > 0;
  const hrefForPage = (target: number) =>
    buildPolicyInferredLinksHref({ ...filters, page: target, page_size: links.page_size });
  // 切换一组 chip 时保留另一组筛选；筛选只改结果集，页码回到第 1 页。
  const hrefForFilter = (next: Partial<PolicyInferredLinkFilters>) =>
    buildPolicyInferredLinksHref({ page: 1, page_size: links.page_size, ...next });

  return h(
    Fragment,
    null,
    h(
      "section",
      {
        "data-inferred-banner": true,
        role: "note",
        className: "space-y-2 rounded-card border border-line-strong bg-bg-sunk px-4 py-3",
      },
      h("h2", { className: "text-[15px] font-semibold text-ink" }, BANNER_TEXT),
      h(
        "p",
        { className: "text-[12px] leading-relaxed text-ink-3" },
        "本页展示的是推断关联：公司行业来自名称规则/白名单，产业链相邻来自维护的邻接表，政策原文未逐条支持该岗位。",
        "这些条目不是政策原文证据，也不表示因果；只覆盖已接入信源的岗位。",
      ),
    ),
    h(
      "section",
      {
        "aria-labelledby": "policy-inferred-link-filters",
        className: "space-y-3 rounded-card border border-line bg-surface p-4",
      },
      h("h2", { id: "policy-inferred-link-filters", className: "text-[16px] font-semibold text-ink" }, "筛选推断关联"),
      h(
        "div",
        { "data-filter-group": "依据", className: "flex flex-wrap items-baseline gap-x-2 gap-y-2" },
        h("span", { className: "text-[12px] text-ink-4" }, "依据"),
        filterChip({
          key: "all",
          label: "全部",
          href: hrefForFilter({ policy_id: filters.policy_id }),
          active: filters.basis === undefined,
          dataAttr: "data-inferred-basis-filter",
          dataValue: "all",
        }),
        ...BASIS_OPTIONS.map((basis) =>
          filterChip({
            key: basis,
            label: `${POLICY_INFERRED_BASIS_LABELS[basis]}（${links.facets.bases[basis]}）`,
            href: hrefForFilter({ policy_id: filters.policy_id, basis }),
            active: filters.basis === basis,
            dataAttr: "data-inferred-basis-filter",
            dataValue: basis,
          }),
        ),
      ),
      h(
        "div",
        { "data-filter-group": "政策", className: "flex flex-wrap items-baseline gap-x-2 gap-y-2" },
        h("span", { className: "text-[12px] text-ink-4" }, "政策"),
        filterChip({
          key: "all",
          label: "全部政策",
          href: hrefForFilter({ basis: filters.basis }),
          active: filters.policy_id === undefined,
          dataAttr: "data-inferred-policy-filter",
          dataValue: "all",
        }),
        ...links.facets.policies.map((facet) =>
          filterChip({
            key: facet.policy_item_id,
            label: policyChipLabel(facet.title, facet.count),
            href: hrefForFilter({ basis: filters.basis, policy_id: facet.policy_item_id }),
            active: filters.policy_id === facet.policy_item_id,
            dataAttr: "data-inferred-policy-filter",
            dataValue: facet.policy_item_id,
          }),
        ),
      ),
    ),
    h(
      "section",
      { "aria-labelledby": "policy-inferred-link-list" },
      h(
        "div",
        { className: "flex flex-wrap items-baseline justify-between gap-2" },
        h("h2", { id: "policy-inferred-link-list", className: "text-[18px] font-semibold text-ink" }, "推断关联列表"),
        h("span", { className: "num text-[12px] text-ink-4" }, `共 ${links.total} 条`),
      ),
      outOfRange
        ? h(
            "div",
            { className: "mt-3 rounded-card border border-line bg-surface p-6 text-center" },
            h("p", { role: "status", className: "text-[14px] text-ink-2" }, "当前页没有条目，可能已超出结果页数。"),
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
              ...links.items.map((item) => h(PolicyInferredLinkRow, { key: `${item.policy_item_id}:${item.job.id}`, item })),
            )
          : h(
              "section",
              { role: "status", className: "mt-3 rounded-card border border-line bg-surface px-5 py-8 text-center" },
              h("h3", { className: "text-[16px] font-semibold text-ink" }, "当前没有推断关联条目"),
              h(
                "p",
                { className: "mt-2 text-[13px] leading-relaxed text-ink-3" },
                "推断层没有条目不代表没有关联：可能没有命中公司行业规则或邻接表，也可能该岗位已在政策原文证据链中展示。请以证据链与原文为准。",
              ),
            ),
    ),
    links.limitations.length === 0
      ? null
      : h(
          "section",
          { "aria-labelledby": "policy-inferred-limitations", className: "rounded-card border border-line bg-surface p-4" },
          h("h2", { id: "policy-inferred-limitations", className: "text-[14px] font-semibold text-ink" }, "口径与限制"),
          h(
            "ul",
            { className: "mt-2 list-disc space-y-1 pl-5 text-[12px] leading-relaxed text-ink-3" },
            ...links.limitations.map((line) => h("li", { key: line, className: "break-words" }, line)),
          ),
        ),
  );
}
