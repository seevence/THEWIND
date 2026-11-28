import { inferCompanyChains } from "./company-industry.ts";

/** 审计输入：一行对应某公司的岗位数（同公司多行会先聚合）。 */
export interface CompanyCoverageRowV1 {
  company_name: string;
  job_count: number;
}

export interface CompanyCoverageSummaryV1 {
  /** 去重后的公司数。 */
  companies: number;
  covered_companies: number;
  uncovered_companies: number;
  covered_jobs: number;
  uncovered_jobs: number;
  /** covered_jobs / 总岗位数；没有任何岗位时返回 null，避免用 0 冒充「零覆盖」。 */
  coverage_by_jobs: number | null;
  /** 未覆盖公司里岗位数最多的前 20 家，岗位数倒序。 */
  top_uncovered: CompanyCoverageRowV1[];
}

const TOP_UNCOVERED_LIMIT = 20;

/**
 * 汇总岗位库的公司行业覆盖情况：公司是否至少能推断出一条产业链，
 * 以及按岗位数加权的覆盖率。纯函数、无 IO。
 */
export function summarizeCompanyCoverage(
  rows: readonly CompanyCoverageRowV1[],
): CompanyCoverageSummaryV1 {
  const jobsByCompany = new Map<string, number>();
  for (const row of rows) {
    jobsByCompany.set(row.company_name, (jobsByCompany.get(row.company_name) ?? 0) + row.job_count);
  }

  let coveredCompanies = 0;
  let coveredJobs = 0;
  let totalJobs = 0;
  const uncovered: CompanyCoverageRowV1[] = [];

  for (const [companyName, jobCount] of jobsByCompany) {
    totalJobs += jobCount;
    if (inferCompanyChains(companyName).length > 0) {
      coveredCompanies += 1;
      coveredJobs += jobCount;
    } else {
      uncovered.push({ company_name: companyName, job_count: jobCount });
    }
  }

  const topUncovered = uncovered
    .sort(
      (left, right) =>
        right.job_count - left.job_count || left.company_name.localeCompare(right.company_name),
    )
    .slice(0, TOP_UNCOVERED_LIMIT);

  return {
    companies: jobsByCompany.size,
    covered_companies: coveredCompanies,
    uncovered_companies: jobsByCompany.size - coveredCompanies,
    covered_jobs: coveredJobs,
    uncovered_jobs: totalJobs - coveredJobs,
    coverage_by_jobs: totalJobs === 0 ? null : coveredJobs / totalJobs,
    top_uncovered: topUncovered,
  };
}
