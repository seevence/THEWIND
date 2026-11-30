import { Link, isRouteErrorResponse, useLoaderData, useNavigation, useRouteError } from "react-router";
import type { LoaderArgs } from "@aihot/web/lib/route-types";
import type { PolicyJobLinkListResponseV1 } from "@aihot/career-insights/contracts";
import { careerApiPath, loadCareerApi } from "../api";
import {
  buildPolicyJobLinksHref,
  policyJobLinkApiPath,
  parsePolicyJobLinkFiltersOrThrow,
  type PolicyJobLinkFilters,
} from "../policy-job-links";
import { Pagination } from "../components/Pagination";
import { PolicyJobLinkList } from "../components/PolicyJobLinkList";
import { CareerError, CareerLoading, CareerPending, FixtureNotice } from "../components/CareerStates";
import { POLICIES_PATH, POLICY_EVENT_STUDY_PATH, POLICY_INFERRED_LINKS_PATH, careerPolicyJobLinksMeta } from "../seo";

export function PolicyJobLinksView({ links, filters }: {
  links: PolicyJobLinkListResponseV1;
  filters: PolicyJobLinkFilters;
}) {
  return (
    <div className="space-y-6 pb-10 pt-3">
      <header className="space-y-2">
        <div className="text-[12px] text-ink-4">
          <Link to={POLICIES_PATH} className="text-accent hover:underline">政策文件</Link>
          <span className="mx-1">/</span>
          <span>政策—岗位证据链</span>
        </div>
        <h1 data-page-title="" className="text-[24px] font-semibold text-ink">政策—岗位证据链</h1>
        <p className="text-[13px] leading-relaxed text-ink-3">
          把政策原文里的行业与职业判断，与官方招聘的在招岗位按产业链节点逐条对齐，共 {links.total} 条可复核链接。
        </p>
        <p className="text-[12px] leading-relaxed text-ink-4">
          匹配分是可解释的文本证据加权得分，用于排序与人工复核；它不是概率，也不代表政策与招聘之间存在因果。
          每条记录都附政策原文证据句、产业链节点与岗位原文地址，请以原文为准。
        </p>
        <p className="text-[12px] leading-relaxed text-ink-4">
          想看政策发布前后目标行业岗位的周度变化？
          <Link to={POLICY_EVENT_STUDY_PATH} className="ml-1 text-accent hover:underline">查看政策事件研究</Link>
        </p>
        <p className="text-[12px] leading-relaxed text-ink-4">
          想看政策原文未逐条支持、但由公司行业或产业链邻接推断出的岗位？
          <Link to={POLICY_INFERRED_LINKS_PATH} className="ml-1 text-accent hover:underline">查看推断关联（公司行业 / 产业链相邻）</Link>
        </p>
      </header>

      {links.data_origin === "synthetic_fixture" && <FixtureNotice />}

      <PolicyJobLinkList links={links} filters={filters} />

      {links.total > 0 && (
        <Pagination
          page={links.page}
          pageSize={links.page_size}
          total={links.total}
          ariaLabel="证据链分页"
          hrefFor={(target) => buildPolicyJobLinksHref({ ...filters, page: target, page_size: links.page_size })}
        />
      )}
    </div>
  );
}

export async function loader({ request }: LoaderArgs) {
  const filters = parsePolicyJobLinkFiltersOrThrow(new URL(request.url).searchParams);
  const links = await loadCareerApi<PolicyJobLinkListResponseV1>(careerApiPath(policyJobLinkApiPath(filters)), request.signal);
  return { links, filters };
}

export function headers() {
  // 证据链按需重算：缓存 60 秒，重算后最多一分钟刷新。
  return { "Cache-Control": "public, s-maxage=60" };
}

/** 标题/描述/canonical/面包屑见 web/seo.ts 的 careerPolicyJobLinksMeta；状态筛选是浏览视图。 */
export function meta({ loaderData }: { loaderData?: Awaited<ReturnType<typeof loader>> }) {
  return careerPolicyJobLinksMeta(loaderData?.links.data_origin);
}

export const HydrateFallback = CareerLoading;

export function ErrorBoundary() {
  const error = useRouteError();
  return <CareerError status={isRouteErrorResponse(error) ? error.status : 500} />;
}

export default function CareerPolicyJobLinksRoute() {
  const data = useLoaderData<typeof loader>();
  const navigation = useNavigation();
  const pending = navigation.state === "loading";
  return (
    <>
      {pending && (
        <div className="mb-3">
          <CareerPending label="正在加载证据链…" />
        </div>
      )}
      <PolicyJobLinksView links={data.links} filters={data.filters} />
    </>
  );
}
