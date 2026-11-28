import assert from "node:assert/strict";
import { test } from "node:test";
import { summarizeCompanyCoverage } from "../data/company-industry-audit.ts";
import {
  COMPANY_INDUSTRY_RULES_VERSION,
  inferCompanyChains,
} from "../data/company-industry.ts";
import type { IndustryChainId } from "../data/industry-chains.ts";

test("公司行业规则版本固定", () => {
  assert.equal(COMPANY_INDUSTRY_RULES_VERSION, "0.2");
});

test("白名单样例公司映射到预期产业链", () => {
  const samples: ReadonlyArray<readonly [string, readonly IndustryChainId[]]> = [
    ["南芯半导体科技（上海）股份有限公司", ["semiconductor"]],
    ["芯海科技（深圳）股份有限公司", ["semiconductor"]],
    ["珠海冠宇电池股份有限公司", ["power_electronics_storage"]],
    ["欣旺达电子股份有限公司", ["power_electronics_storage"]],
    ["中兴派能能源科技股份有限公司", ["power_electronics_storage"]],
    ["江铃汽车股份有限公司", ["automotive_electronics"]],
    ["深圳市优必选科技股份有限公司", ["robotics"]],
    ["上海联影医疗科技股份有限公司", ["medical_electronics"]],
  ];
  for (const [name, expected] of samples) {
    assert.deepEqual(inferCompanyChains(name), expected, name);
  }
});

test("白名单优先于通用关键词，不叠加后缀词行业", () => {
  // 名字带「软件」，但欣旺达主营是电池储能，白名单命中后不再追加 software。
  assert.deepEqual(inferCompanyChains("欣旺达电子软件有限公司"), [
    "power_electronics_storage",
  ]);
});

test("保守规则：过宽词与无把握的公司名返回空数组", () => {
  assert.deepEqual(inferCompanyChains("某某网络科技有限公司"), []);
  assert.deepEqual(inferCompanyChains("某某信息技术有限公司"), []);
  assert.deepEqual(inferCompanyChains("某某创新智能有限公司"), []);
  assert.deepEqual(inferCompanyChains(""), []);
  assert.deepEqual(inferCompanyChains("   "), []);
});

test("通用关键词可命中的公司名按固定链顺序返回", () => {
  assert.deepEqual(inferCompanyChains("广州储能电池有限公司"), ["power_electronics_storage"]);
  assert.deepEqual(inferCompanyChains("苏州精密制造有限公司"), ["manufacturing"]);
});

test("新增白名单可按主营映射多条链", () => {
  assert.deepEqual(inferCompanyChains("杰发科技股份有限公司"), [
    "semiconductor",
    "automotive_electronics",
  ]);
  assert.deepEqual(inferCompanyChains("汇川技术股份有限公司"), ["robotics", "manufacturing"]);
});

test("覆盖率汇总：区分覆盖/未覆盖公司并按岗位数加权", () => {
  const summary = summarizeCompanyCoverage([
    { company_name: "南芯半导体", job_count: 10 },
    { company_name: "南芯半导体", job_count: 5 },
    { company_name: "广州储能电池有限公司", job_count: 5 },
    { company_name: "某某网络科技有限公司", job_count: 5 },
  ]);
  assert.equal(summary.companies, 3);
  assert.equal(summary.covered_companies, 2);
  assert.equal(summary.uncovered_companies, 1);
  assert.equal(summary.covered_jobs, 20);
  assert.equal(summary.uncovered_jobs, 5);
  assert.equal(summary.coverage_by_jobs, 0.8);
  assert.deepEqual(summary.top_uncovered, [
    { company_name: "某某网络科技有限公司", job_count: 5 },
  ]);
});

test("覆盖率汇总：全部未覆盖时岗位覆盖率为 0", () => {
  const summary = summarizeCompanyCoverage([
    { company_name: "某某网络科技有限公司", job_count: 4 },
    { company_name: "某某贸易有限公司", job_count: 6 },
  ]);
  assert.equal(summary.companies, 2);
  assert.equal(summary.covered_companies, 0);
  assert.equal(summary.uncovered_companies, 2);
  assert.equal(summary.covered_jobs, 0);
  assert.equal(summary.uncovered_jobs, 10);
  assert.equal(summary.coverage_by_jobs, 0);
  assert.deepEqual(summary.top_uncovered, [
    { company_name: "某某贸易有限公司", job_count: 6 },
    { company_name: "某某网络科技有限公司", job_count: 4 },
  ]);
});

test("覆盖率汇总：空输入时比例为 null 且 top_uncovered 为空", () => {
  const summary = summarizeCompanyCoverage([]);
  assert.equal(summary.companies, 0);
  assert.equal(summary.covered_companies, 0);
  assert.equal(summary.uncovered_companies, 0);
  assert.equal(summary.covered_jobs, 0);
  assert.equal(summary.uncovered_jobs, 0);
  assert.equal(summary.coverage_by_jobs, null);
  assert.deepEqual(summary.top_uncovered, []);
});

test("覆盖率汇总：top_uncovered 按岗位数倒序且最多 20 家", () => {
  const rows = Array.from({ length: 25 }, (_, index) => ({
    company_name: `测试公司${index}`,
    job_count: index + 1,
  }));
  const summary = summarizeCompanyCoverage(rows);
  assert.equal(summary.companies, 25);
  assert.equal(summary.uncovered_companies, 25);
  assert.equal(summary.top_uncovered.length, 20);
  assert.deepEqual(summary.top_uncovered[0], { company_name: "测试公司24", job_count: 25 });
  assert.deepEqual(summary.top_uncovered[19], { company_name: "测试公司5", job_count: 6 });
});
