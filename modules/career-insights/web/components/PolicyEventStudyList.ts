import { Fragment, createElement as h, type ReactElement } from "react";
import type {
  PolicyEventStudyItemV1,
  PolicyEventStudyResponseV1,
  PolicyEventStudyTargetChainV1,
} from "@aihot/career-insights/contracts";
import { isSafeExternalUrl } from "../labels.ts";
import { CareerDate } from "../time.ts";

const CAVEAT = "仅为描述性关联，不代表政策导致岗位变化";

function ExternalLink({ href, className, children }: {
  href: string;
  className: string;
  children: string;
}): ReactElement {
  if (!isSafeExternalUrl(href)) return h("span", { className }, children);
  return h("a", { href, target: "_blank", rel: "noopener noreferrer", className }, children);
}

function numberText(value: number | null): string {
  return value === null ? "—" : value.toFixed(2);
}

function chainText(chains: readonly PolicyEventStudyTargetChainV1[]): string {
  if (chains.length === 0) return "未命中目标产业链节点";
  return chains
    .map((chain) => (chain.node === null ? chain.chain_name : `${chain.chain_name} / ${chain.node}`))
    .join("、");
}

function limitationList(lines: readonly string[]): ReactElement {
  return h(
    "ul",
    { className: "mt-1 list-disc space-y-0.5 pl-5 text-[12px] leading-relaxed text-ink-3" },
    ...lines.map((line) => h("li", { key: line, className: "break-words" }, line)),
  );
}

function EventStats({ item }: { item: PolicyEventStudyItemV1 }): ReactElement {
  const { event } = item;
  return h(
    Fragment,
    null,
    h(
      "div",
      { "data-study-event": "ok", className: "space-y-1 text-[12px] leading-relaxed text-ink-3" },
      h("p", { className: "break-words" }, `目标组：政策前周均 ${numberText(event.treatment_mean_pre)} → 政策后周均 ${numberText(event.treatment_mean_post)}（变化 ${numberText(event.treatment_delta)}）`),
      h("p", { className: "break-words" }, `对照组：政策前周均 ${numberText(event.control_mean_pre)} → 政策后周均 ${numberText(event.control_mean_post)}（变化 ${numberText(event.control_delta)}）`),
      h("p", { className: "break-words font-medium text-ink-2" }, `双重差分 ${numberText(event.difference_in_differences)}（目标组变化 − 对照组变化）`),
      h(
        "p",
        { className: "break-words text-ink-4" },
        `事件窗内目标组岗位数 ${event.treatment_jobs_in_window}；命中目标产业链节点的岗位 ${item.target_job_count}`,
      ),
    ),
    item.event.limitations.length === 0 ? null : limitationList(item.event.limitations),
    h(
      "div",
      { "data-study-placebo": item.placebo.result.status, className: "space-y-1 text-[12px] leading-relaxed text-ink-3" },
      h(
        "p",
        { className: "break-words" },
        `安慰剂检验：政策日提前 ${item.placebo.shift_weeks} 周至 ${item.placebo.placebo_policy_week}`,
      ),
      item.placebo.result.status === "ok"
        ? h("p", { className: "break-words" }, `安慰剂双重差分 ${numberText(item.placebo.result.difference_in_differences)}`)
        : h("p", { className: "break-words" }, "安慰剂结果：证据不足"),
      item.placebo.result.status === "ok"
        ? null
        : limitationList(item.placebo.result.limitations),
    ),
  );
}

function InsufficientNotice({ item }: { item: PolicyEventStudyItemV1 }): ReactElement {
  return h(
    "div",
    {
      role: "status",
      "data-study-insufficient": true,
      className: "rounded-control bg-bg-sunk px-3 py-2 text-[13px] leading-relaxed text-ink-2",
    },
    h("p", { className: "font-medium" }, "证据不足"),
    item.event.limitations.length === 0
      ? h("p", { className: "mt-1 text-[12px] text-ink-3" }, "样本不足以建立事件窗，不展示前后均值或趋势。")
      : limitationList(item.event.limitations),
  );
}

function PolicyEventStudyRow({ item }: { item: PolicyEventStudyItemV1 }): ReactElement {
  return h(
    "li",
    {
      "data-policy-event-study": true,
      "data-status": item.event.status,
      className: "space-y-2 px-4 py-4",
    },
    h(
      "div",
      { className: "flex flex-wrap items-baseline gap-x-2 gap-y-1 text-[14px]" },
      h(ExternalLink, {
        href: item.official_url,
        className: "break-words font-semibold text-accent hover:underline",
        children: item.title,
      }),
      h("span", { className: "flex items-baseline gap-1 text-[12px] text-ink-3" }, h("span", null, "·"), h(CareerDate, { value: item.published_at })),
    ),
    h(
      "p",
      { className: "text-[12px] leading-relaxed text-ink-3 break-words" },
      h("span", { className: "text-ink-4" }, "目标产业链："),
      chainText(item.target_chains),
    ),
    item.event.status === "ok" ? h(EventStats, { item }) : h(InsufficientNotice, { item }),
  );
}

export function PolicyEventStudyList({ study }: { study: PolicyEventStudyResponseV1 }): ReactElement {
  return h(
    Fragment,
    null,
    h(
      "section",
      { "aria-labelledby": "policy-event-study-list" },
      h(
        "div",
        { className: "flex flex-wrap items-baseline justify-between gap-2" },
        h("h2", { id: "policy-event-study-list", className: "text-[18px] font-semibold text-ink" }, "政策事件研究"),
        h("span", { className: "num text-[12px] text-ink-4" }, `共 ${study.items.length} 条政策`),
      ),
      h("p", { className: "mt-1 text-[12px] leading-relaxed text-ink-4" }, `固定口径：${CAVEAT}。`),
      study.items.length === 0
        ? h(
            "section",
            { role: "status", className: "mt-3 rounded-card border border-line bg-surface px-5 py-8 text-center" },
            h("h3", { className: "text-[16px] font-semibold text-ink" }, "暂无可比较的政策"),
            h(
              "p",
              { className: "mt-2 text-[13px] leading-relaxed text-ink-3" },
              "只有政策完成结构化抽取且带发布日期时才会进入事件研究；没有条目不代表政策没有影响。",
            ),
          )
        : h(
            "ul",
            { className: "mt-3 divide-y divide-line-soft overflow-hidden rounded-card border border-line bg-surface" },
            ...study.items.map((item) => h(PolicyEventStudyRow, { key: item.policy_item_id, item })),
          ),
    ),
    study.limitations.length === 0
      ? null
      : h(
          "section",
          { "aria-labelledby": "policy-event-study-limitations", className: "mt-4 rounded-card border border-line bg-surface p-4" },
          h("h2", { id: "policy-event-study-limitations", className: "text-[16px] font-semibold text-ink" }, "口径与限制"),
          limitationList(study.limitations),
        ),
  );
}
