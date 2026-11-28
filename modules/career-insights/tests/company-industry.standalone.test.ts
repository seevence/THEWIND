import assert from "node:assert/strict";
import { test } from "node:test";
import {
  COMPANY_INDUSTRY_RULES_VERSION,
  inferCompanyChains,
} from "../data/company-industry.ts";
import type { IndustryChainId } from "../data/industry-chains.ts";

test("公司行业规则版本固定", () => {
  assert.equal(COMPANY_INDUSTRY_RULES_VERSION, "0.1");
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
