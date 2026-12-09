import type {
  CareerObservationBatchV1,
  HomeSummaryV1,
  IngestResultV1,
  JobDetailResponseV1,
  JobFiltersV1,
  JobListResponseV1,
  SummaryResponseV1,
} from "../contracts/api.ts";
import type {
  CareerBriefV1,
  CareerCatalogResponseV1,
  CareerDailyCommentResponseV1,
  CareerDailyResponseV1,
  CareerHotResponseV1,
  CareerSignalsResponseV1,
  JobAvailabilityResponseV1,
} from "../contracts/insights.ts";
import type {
  PolicyInferredLinkFiltersV1,
  PolicyInferredLinkListResponseV1,
  PolicyJobLinkFiltersV1,
  PolicyJobLinkListResponseV1,
} from "../contracts/index.ts";
import type { PolicyEventStudyResponseV1 } from "../contracts/policy-event-study.ts";
import type { HotCompanyOptions } from "./career-analytics.ts";
import type { CareerCatalogOptions } from "./career-catalog.ts";
import type { CareerSignalsOptions } from "./career-signals.ts";
import type { PolicyFiltersV1, PolicyListResponseV1 } from "./policy-read.ts";

export interface CareerRepository {
  summary(): Promise<SummaryResponseV1>;
  /** 首页只读标量与两个指标：完整 summary 的证据与共享主题首页一个字段都用不上。 */
  summaryHome(): Promise<HomeSummaryV1>;
  listJobs(filters: JobFiltersV1): Promise<JobListResponseV1>;
  jobDetail(id: string): Promise<JobDetailResponseV1 | null>;
  /** 收藏页批量探测：每个 id 返回 visible/missing，未知 id 记 missing。 */
  jobAvailability(ids: string[]): Promise<JobAvailabilityResponseV1>;
  listPolicies(filters: PolicyFiltersV1): Promise<PolicyListResponseV1>;
  /** 政策—岗位证据链：分页读取已落库的可复核链接，status 可筛 confirmed_candidate / review。 */
  listPolicyJobLinks(filters: PolicyJobLinkFiltersV1): Promise<PolicyJobLinkListResponseV1>;
  /** 政策—岗位推断关联：公司行业命中与产业链相邻两个图层的分页列表，不是政策原文证据。 */
  listPolicyInferredLinks(filters: PolicyInferredLinkFiltersV1): Promise<PolicyInferredLinkListResponseV1>;
  /** 政策事件研究：政策发布前后目标行业岗位与对照组的周度描述性比较，无分页/无参数。 */
  listPolicyEventStudies(): Promise<PolicyEventStudyResponseV1>;
  hotCompanies(options: HotCompanyOptions): Promise<CareerHotResponseV1>;
  dailySummary(): Promise<CareerDailyResponseV1>;
  careerSignals(options: CareerSignalsOptions): Promise<CareerSignalsResponseV1>;
  careerCatalog(options: CareerCatalogOptions): Promise<CareerCatalogResponseV1>;
  careerBrief(): Promise<CareerBriefV1 | null>;
  careerDailyComment(date: string): Promise<CareerDailyCommentResponseV1 | null>;
  writeBatch(batch: CareerObservationBatchV1): Promise<IngestResultV1>;
}