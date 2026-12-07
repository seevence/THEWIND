import assert from "node:assert/strict";
import { test } from "node:test";
import {
  INDUSTRY_VOCABULARY,
  INDUSTRY_VOCABULARY_VERSION,
  formatIndustryVocabularyForPrompt,
  normalizeIndustryTerm,
  resolveIndustryVocabulary,
} from "../data/industry-vocabulary.ts";

test("行业受控词表代码与规范名唯一", () => {
  assert.equal(INDUSTRY_VOCABULARY_VERSION, "0.1");
  const codes = INDUSTRY_VOCABULARY.map((entry) => entry.industry_code);
  const names = INDUSTRY_VOCABULARY.map((entry) => entry.industry_name);
  assert.equal(new Set(codes).size, codes.length);
  assert.equal(new Set(names).size, names.length);
  for (const entry of INDUSTRY_VOCABULARY) {
    assert.ok(entry.aliases.length > 0, entry.industry_code);
  }
});

test("规范名与别名精确命中", () => {
  assert.deepEqual(resolveIndustryVocabulary("新型储能"), {
    industry_code: "IND_POWER_STORAGE",
    industry_name: "新型储能",
    matched_term: "新型储能",
    match_type: "exact",
    gb_t_4754_code: "C38",
    chain_id: "power_electronics_storage",
  });
  assert.equal(resolveIndustryVocabulary("储能")?.industry_code, "IND_POWER_STORAGE");
  assert.equal(resolveIndustryVocabulary("半导体设备")?.industry_code, "IND_SEMICONDUCTOR");
  assert.equal(resolveIndustryVocabulary("软件和信息技术服务业")?.industry_code, "IND_SOFTWARE");
  assert.equal(resolveIndustryVocabulary("新能源汽车")?.industry_code, "IND_AUTO_ELECTRONICS");
  assert.equal(resolveIndustryVocabulary("医疗卫生")?.industry_code, "IND_HEALTH");
});

test("包含匹配取最长词，具体行业优先于泛化行业", () => {
  const ai = resolveIndustryVocabulary("人工智能产业");
  assert.equal(ai?.industry_code, "IND_AI");
  assert.equal(ai?.match_type, "contains");

  // “医疗器械”比泛化的“医疗”更长，不能被归到卫生。
  assert.equal(resolveIndustryVocabulary("医疗器械")?.industry_code, "IND_MEDICAL_DEVICE");
  // “电力电子”不能被泛化的“电力”抢走。
  assert.equal(resolveIndustryVocabulary("电力电子")?.industry_code, "IND_POWER_STORAGE");
});

test("政策常见具体产业方向保留为独立规范名", () => {
  assert.equal(resolveIndustryVocabulary("高端装备制造")?.industry_name, "高端制造");
  assert.equal(resolveIndustryVocabulary("生物医药")?.industry_name, "生物医药");
  assert.equal(resolveIndustryVocabulary("具身智能")?.industry_name, "具身智能");
  assert.equal(resolveIndustryVocabulary("低空经济")?.industry_name, "低空经济");
  assert.equal(resolveIndustryVocabulary("商业航天")?.industry_name, "商业航天");
  assert.equal(resolveIndustryVocabulary("量子计算")?.industry_name, "量子科技");
});

test("词表外行业返回 null，不猜测", () => {
  assert.equal(resolveIndustryVocabulary("星际采矿"), null);
  assert.equal(resolveIndustryVocabulary(""), null);
  assert.equal(resolveIndustryVocabulary("   "), null);
});

test("归一化去掉空白与标点", () => {
  assert.equal(normalizeIndustryTerm(" 软件 / 信息技术 服务业 "), "软件信息技术服务业");
  assert.equal(resolveIndustryVocabulary("半导体 / 集成电路")?.industry_code, "IND_SEMICONDUCTOR");
});

test("prompt 词表包含稳定代码、规范名与别名", () => {
  const text = formatIndustryVocabularyForPrompt();
  assert.match(text, /IND_AI\s+人工智能/);
  assert.match(text, /IND_POWER_STORAGE\s+新型储能/);
  assert.match(text, /大模型/);
});
