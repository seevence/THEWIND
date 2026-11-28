import type { PolicyEventStudyResponseV1 } from "@aihot/career-insights/contracts";

/**
 * 政策事件研究页的 API 地址（不含 /api/site/career-insights 前缀）；
 * 页面地址见 web/seo.ts 的 POLICY_EVENT_STUDY_PATH。
 */
export const POLICY_EVENT_STUDY_API_PATH = "/policy-event-study";

export type PolicyEventStudyResponse = PolicyEventStudyResponseV1;
