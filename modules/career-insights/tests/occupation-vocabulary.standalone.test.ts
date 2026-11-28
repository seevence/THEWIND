import assert from "node:assert/strict";
import { test } from "node:test";
import {
  OCCUPATION_VOCABULARY,
  OCCUPATION_VOCABULARY_VERSION,
  formatOccupationVocabularyForPrompt,
  resolveOccupationVocabulary,
} from "../data/occupation-vocabulary.ts";

test("职业编码唯一，条目注明来源", () => {
  assert.equal(OCCUPATION_VOCABULARY_VERSION, "0.1");
  const codes = OCCUPATION_VOCABULARY.map((entry) => entry.occupation_code);
  assert.equal(new Set(codes).size, codes.length);
  for (const entry of OCCUPATION_VOCABULARY) {
    assert.match(entry.occupation_code, /^\d-\d{2}(-\d{2})?(-\d{2})?$/);
    assert.match(entry.note, /大典 2022/);
  }
});

test("数字职业按大典编码解析", () => {
  assert.deepEqual(resolveOccupationVocabulary("人工智能工程师"), {
    occupation_code: "2-02-38-01",
    occupation_name: "人工智能工程技术人员",
    role_family: "ai_algorithm",
    matched_term: "人工智能工程师",
    match_type: "exact",
  });
  assert.equal(resolveOccupationVocabulary("大数据开发工程师")?.occupation_code, "2-02-38-03");
  assert.equal(resolveOccupationVocabulary("云计算工程师")?.occupation_code, "2-02-38-04");
  assert.equal(resolveOccupationVocabulary("集成电路工程师")?.occupation_code, "2-02-38-09");
  assert.equal(resolveOccupationVocabulary("机器人工程师")?.occupation_code, "2-02-38-10");
});

test("最长词优先：嵌入式软件不会被当作通用软件工程师", () => {
  assert.equal(resolveOccupationVocabulary("软件工程师")?.occupation_code, "2-02-10-03");
  assert.equal(
    resolveOccupationVocabulary("嵌入式软件工程师")?.occupation_code,
    "2-02-10-06",
  );
  assert.equal(resolveOccupationVocabulary("机器人算法工程师")?.occupation_code, "2-02-38-10");
  assert.equal(resolveOccupationVocabulary("商务数据分析师")?.occupation_code, "4-07-02-05");
});

test("电力电子/储能使用电气工程技术人员小类代码", () => {
  const match = resolveOccupationVocabulary("电力电子工程师");
  assert.equal(match?.occupation_code, "2-02-11");
  assert.equal(match?.occupation_name, "电气工程技术人员");
  assert.equal(match?.role_family, "hardware_engineering");
  assert.equal(resolveOccupationVocabulary("储能系统工程师")?.occupation_code, "2-02-11");
});

test("没有核对到编码的职业返回 null", () => {
  assert.equal(resolveOccupationVocabulary("医疗器械工程师"), null);
  assert.equal(resolveOccupationVocabulary("产品经理"), null);
  assert.equal(resolveOccupationVocabulary(""), null);
});

test("prompt 词表包含编码与规范名", () => {
  const text = formatOccupationVocabularyForPrompt();
  assert.match(text, /2-02-38-01\s+人工智能工程技术人员/);
  assert.match(text, /2-02-11\s+电气工程技术人员/);
});
