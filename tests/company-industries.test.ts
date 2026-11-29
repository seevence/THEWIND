// 后台「公司行业标签」：迁移后的表能读能写；后台标签覆盖内置规则，空数组回落；
// 非法链/空公司名/越界 limit 报中文校验错误；列表按岗位数倒序、同数按公司名。
import "./setup.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, beforeEach, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import {
  CompanyIndustryValidationError,
  deleteCompanyIndustryTags,
  listCompanyIndustryRows,
  loadCompanyIndustryOverrides,
  replaceCompanyIndustryTags,
} from "../modules/career-insights/backend/company-industries.ts";
import { matchInferredJobs, type InferredLinkJobInputV1 } from "../modules/career-insights/data/adjacent-job-match.ts";

beforeEach(async () => {
  await sql`TRUNCATE career_policy_job_links, career_job_observations, career_jobs, career_company_industries RESTART IDENTITY CASCADE`;
});

after(async () => {
  await closeDb();
});

/** 直接插 career_jobs：列表只关心公司名与岗位数，不需要完整采集批次。 */
async function addJobs(companyName: string, count: number): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    const id = randomUUID();
    await sql`
      INSERT INTO career_jobs (id, source_key, job_key, company_name, title, official_url, role_family,
        degree, employment_type, student_friendly, collector_version, content_hash, raw_text,
        fetched_at, first_seen_at, last_seen_at, created_at, updated_at)
      VALUES (${id}, 'test-company-industries', ${id}, ${companyName}, '应用开发工程师',
        ${`https://example.org/jobs/${id}`}, 'hardware_engineering', 'bachelor', 'experienced', 'no',
        'test-1', md5(${id}), '岗位文本', now(), now(), now(), now(), now())`;
  }
}

function inferredJob(companyName: string): InferredLinkJobInputV1 {
  return {
    id: "job-1",
    title: "应用开发工程师",
    company_name: companyName,
    role_family: "hardware_engineering",
    skills: [],
    published_at: "2026-01-01",
    official_url: "https://example.org/jobs/job-1",
  };
}

test("没有后台标签时列表用内置规则，来源是 builtin", async () => {
  await addJobs("珠海冠宇电池股份有限公司", 2);

  const rows = await listCompanyIndustryRows(sql);
  assert.equal(rows.length, 1);
  const row = rows[0]!;
  assert.equal(row.company_name, "珠海冠宇电池股份有限公司");
  assert.equal(row.job_count, 2);
  assert.equal(row.source, "builtin");
  assert.deepEqual(row.chains, [{ chain_id: "power_electronics_storage", chain_name: "电力电子/新型储能" }]);
  assert.equal(row.note, null);
  assert.equal(row.updated_at, null);
});

test("后台标签覆盖内置规则，推断层优先读覆盖", async () => {
  const company = "珠海冠宇电池股份有限公司";
  await addJobs(company, 1);
  await replaceCompanyIndustryTags(sql, ` ${company} `, ["software", "ai", "software"], "主营软件");

  const overrides = await loadCompanyIndustryOverrides(sql);
  assert.deepEqual(overrides.get(company), ["ai", "software"]);

  const [row] = await listCompanyIndustryRows(sql);
  assert.equal(row!.source, "admin");
  assert.deepEqual(row!.chains, [
    { chain_id: "ai", chain_name: "人工智能" },
    { chain_id: "software", chain_name: "软件与信息服务" },
  ]);
  assert.equal(row!.note, "主营软件");
  assert.ok(row!.updated_at !== null);

  const policy = { policy_item_id: "policy-software", target_chains: ["software"] as const };
  // 内置规则把这家公司归到储能，政策目标软件时不命中；后台覆盖后按软件命中。
  assert.equal(matchInferredJobs(policy, [inferredJob(company)], new Set()).length, 0);
  const [match] = matchInferredJobs(policy, [inferredJob(company)], new Set(), { companyTags: overrides });
  assert.equal(match!.basis, "company_industry");
  assert.deepEqual(match!.company_chains, ["ai", "software"]);
});

test("空数组只删旧标签，回落内置规则；删除覆盖后同样回落", async () => {
  await addJobs("无标签公司", 1);
  await replaceCompanyIndustryTags(sql, "无标签公司", ["ai"]);
  await replaceCompanyIndustryTags(sql, "无标签公司", []);

  assert.equal((await loadCompanyIndustryOverrides(sql)).size, 0);
  let [row] = await listCompanyIndustryRows(sql);
  assert.equal(row!.source, "none");
  assert.deepEqual(row!.chains, []);
  assert.equal(row!.note, null);

  await replaceCompanyIndustryTags(sql, "无标签公司", ["robotics"], "临时");
  await deleteCompanyIndustryTags(sql, "无标签公司");
  [row] = await listCompanyIndustryRows(sql);
  assert.equal(row!.source, "none");
  assert.equal(row!.note, null);
});

test("非法链、空公司名、超长公司名与越界 limit 都报中文校验错误", async () => {
  await assert.rejects(() => replaceCompanyIndustryTags(sql, "  ", ["software"]), CompanyIndustryValidationError);
  await assert.rejects(
    () => replaceCompanyIndustryTags(sql, "A".repeat(201), ["software"]),
    /公司名不能超过 200 个字符/,
  );
  await assert.rejects(() => replaceCompanyIndustryTags(sql, "某公司", ["not_a_chain"]), /未知的行业链/);
  await assert.rejects(
    () => replaceCompanyIndustryTags(sql, "某公司", "software" as unknown as string[]),
    /行业链必须是数组/,
  );
  await assert.rejects(() => deleteCompanyIndustryTags(sql, ""), /公司名不能为空/);
  await assert.rejects(() => listCompanyIndustryRows(sql, { limit: 501 }), /limit 必须在 1 到 500 之间/);
  await assert.rejects(() => listCompanyIndustryRows(sql, { limit: 0 }), /limit 必须在 1 到 500 之间/);
});

test("q 按公司名模糊过滤，列表按岗位数倒序、同数按公司名", async () => {
  await addJobs("Alpha 储能", 2);
  await addJobs("Beta 储能", 2);
  await addJobs("Alpha 软件", 1);

  const all = await listCompanyIndustryRows(sql);
  assert.deepEqual(all.map((row) => row.company_name), ["Alpha 储能", "Beta 储能", "Alpha 软件"]);
  assert.deepEqual(all.map((row) => row.job_count), [2, 2, 1]);

  const filtered = await listCompanyIndustryRows(sql, { q: "beta" });
  assert.deepEqual(filtered.map((row) => row.company_name), ["Beta 储能"]);

  const limited = await listCompanyIndustryRows(sql, { limit: 1 });
  assert.deepEqual(limited.map((row) => row.company_name), ["Alpha 储能"]);
});
