import { Link, isRouteErrorResponse, useLoaderData, useNavigation, useRouteError } from "react-router";
import type { LoaderArgs } from "@aihot/web/lib/route-types";
import type { PolicyInferredLinkListResponseV1 } from "@aihot/career-insights/contracts";
import { careerApiPath, loadCareerApi } from "../api";
import {
  buildPolicyInferredLinksHref,
  parsePolicyInferredLinkFiltersOrThrow,
  policyInferredLinkApiPath,
  type PolicyInferredLinkFilters,
} from "../policy-inferred-links";
import { Pagination } from "../components/Pagination";
import { PolicyInferredLinkList } from "../components/PolicyInferredLinkList";
import { CareerError, CareerLoading, CareerPending, FixtureNotice } from "../components/CareerStates";
import { POLICIES_PATH, POLICY_JOB_LINKS_PATH, careerPolicyInferredLinksMeta } from "../seo";

export function PolicyInferredLinksView({ links, filters }: {
  links: PolicyInferredLinkListResponseV1;
  filters: PolicyInferredLinkFilters;
}) {
  return (
    <div className="space-y-6 pb-10 pt-3">
      <header className="space-y-2">
        <div className="text-[12px] text-ink-4">
          <Link to={POLICIES_PATH} className="text-accent hover:underline">政策文件</Link>
          <span className="mx-1">/</span>
          <span>政策—岗位推断关联</span>
        </div>
        <h1 data-page-title="" className="text-[24px] font-semibold text-ink">政策—岗位推断关联</h1>
        <p className="text-[13px] leading-relaxed text-ink-3">
          单独图层展示两类推断：公司行业命中政策目标行业，或公司/岗位属于政策目标链的相邻行业，共 {links.total} 条。
        </p>
        <p className="text-[12px] leading-relaxed text-ink-4">
          这些条目不是政策原文证据，也不表示因果。想看政策原文支持的链接，请回到
          <Link to={POLICY_JOB_LINKS_PATH} className="mx-1 text-accent hover:underline">政策—岗位证据链</Link>。
        </p>
      </header>

      {links.data_origin === "synthetic_fixture" && <FixtureNotice />}

      <PolicyInferredLinkList links={links} filters={filters} />

      {links.total > 0 && (
        <Pagination
          page={links.page}
          pageSize={links.page_size}
          total={links.total}
          ariaLabel="推断关联分页"
          hrefFor={(target) => buildPolicyInferredLinksHref({ ...filters, page: target, page_size: links.page_size })}
        />
      )}
    </div>
  );
}

export async function loader({ request }: LoaderArgs) {
  const filters = parsePolicyInferredLinkFiltersOrThrow(new URL(request.url).searchParams);
  const links = await loadCareerApi<PolicyInferredLinkListResponseV1>(
    careerApiPath(policyInferredLinkApiPath(filters)),
    request.signal,
  );
  return { links, filters };
}

export function headers() {
  // 推断层随政策抽取/岗位更新：缓存 60 秒。
  return { "Cache-Control": "public, s-maxage=60" };
}

/** 标题/描述/canonical/面包屑见 web/seo.ts 的 careerPolicyInferredLinksMeta；分页是浏览视图。 */
export function meta({ loaderData }: { loaderData?: Awaited<ReturnType<typeof loader>> }) {
  return careerPolicyInferredLinksMeta(loaderData?.links.data_origin);
}

export const HydrateFallback = CareerLoading;

export function ErrorBoundary() {
  const error = useRouteError();
  return <CareerError status={isRouteErrorResponse(error) ? error.status : 500} />;
}

export default function CareerPolicyInferredLinksRoute() {
  const data = useLoaderData<typeof loader>();
  const navigation = useNavigation();
  const pending = navigation.state === "loading";
  return (
    <>
      {pending && (
        <div className="mb-3">
          <CareerPending label="正在加载推断关联…" />
        </div>
      )}
      <PolicyInferredLinksView links={data.links} filters={data.filters} />
    </>
  );
}
