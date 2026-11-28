import { Link, isRouteErrorResponse, useLoaderData, useNavigation, useRouteError } from "react-router";
import type { LoaderArgs } from "@aihot/web/lib/route-types";
import type { PolicyEventStudyResponseV1 } from "@aihot/career-insights/contracts";
import { careerApiPath, loadCareerApi } from "../api";
import { POLICY_EVENT_STUDY_API_PATH } from "../policy-event-study";
import { PolicyEventStudyList } from "../components/PolicyEventStudyList";
import { CareerError, CareerLoading, CareerPending, FixtureNotice } from "../components/CareerStates";
import { POLICIES_PATH, POLICY_EVENT_STUDY_PATH, POLICY_JOB_LINKS_PATH, careerPolicyEventStudyMeta } from "../seo";

export function PolicyEventStudyView({ study }: { study: PolicyEventStudyResponseV1 }) {
  return (
    <div className="space-y-6 pb-10 pt-3">
      <header className="space-y-2">
        <div className="text-[12px] text-ink-4">
          <Link to={POLICIES_PATH} className="text-accent hover:underline">政策文件</Link>
          <span className="mx-1">/</span>
          <Link to={POLICY_JOB_LINKS_PATH} className="text-accent hover:underline">政策—岗位证据链</Link>
          <span className="mx-1">/</span>
          <span>政策事件研究</span>
        </div>
        <h1 data-page-title="" className="text-[24px] font-semibold text-ink">政策事件研究</h1>
        <p className="text-[13px] leading-relaxed text-ink-3">
          按政策发布日期，比较目标行业产业链岗位（目标组）与其他产业链岗位（对照组）在政策发布前后的周度岗位数，
          给出前后周均与双重差分，并用提前若干周的政策日做安慰剂检验，共 {study.items.length} 条政策。
        </p>
        <p className="text-[12px] leading-relaxed text-ink-4">
          仅做描述性关联：不写因果、不输出显著性；样本不足时只显示「证据不足」与原因，不回退为 0 或趋势。
        </p>
      </header>

      {study.data_origin === "synthetic_fixture" && <FixtureNotice />}

      <PolicyEventStudyList study={study} />
    </div>
  );
}

export async function loader({ request }: LoaderArgs) {
  const study = await loadCareerApi<PolicyEventStudyResponseV1>(
    careerApiPath(POLICY_EVENT_STUDY_API_PATH),
    request.signal,
  );
  return { study };
}

export function headers() {
  // 与其它政策页一致：共享缓存 60 秒，重算后最多一分钟刷新。
  return { "Cache-Control": "public, s-maxage=60" };
}

/** 标题/描述/canonical/面包屑见 web/seo.ts 的 careerPolicyEventStudyMeta。 */
export function meta({ loaderData }: { loaderData?: Awaited<ReturnType<typeof loader>> }) {
  return careerPolicyEventStudyMeta(loaderData?.study.data_origin);
}

export const HydrateFallback = CareerLoading;

export function ErrorBoundary() {
  const error = useRouteError();
  return <CareerError status={isRouteErrorResponse(error) ? error.status : 500} />;
}

export default function CareerPolicyEventStudyRoute() {
  const data = useLoaderData<typeof loader>();
  const navigation = useNavigation();
  const pending = navigation.state === "loading";
  return (
    <>
      {pending && (
        <div className="mb-3">
          <CareerPending label="正在加载政策事件研究…" />
        </div>
      )}
      <PolicyEventStudyView study={data.study} />
    </>
  );
}
