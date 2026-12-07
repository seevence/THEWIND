import assert from "node:assert/strict";
import { test } from "node:test";
import {
  POLICY_EXTRACTION_PROMPT_VERSION,
  PolicyExtractionValidationError,
  buildPolicyExtractionPrompt,
  extractPolicyStructure,
  parsePolicyExtraction,
  type PolicyExtractionInputV1,
} from "../backend/policy-extraction.ts";

const INPUT: PolicyExtractionInputV1 = {
  policy_item_id: "policy-1",
  title: "关于促进新型储能产业发展的通知",
  issuer: "国家发展和改革委员会",
  published_at: "2026-11-01",
  source_tier: "government_official",
  body_text:
    "支持新型储能产业发展。到2027年，新型储能装机规模显著提升。鼓励企业培养储能系统工程师和电力电子工程师。",
};

function validDraft(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    industries: [
      {
        industry_code: null,
        industry_name: "新型储能",
        chain_node: "储能系统集成",
        confidence: 0.9,
        evidence_quote: "支持新型储能产业发展",
      },
    ],
    occupations: [
      {
        occupation_code: null,
        occupation_name: "储能系统工程师",
        role_family: "硬件/电子/机械",
        confidence: 0.8,
        evidence_quote: "鼓励企业培养储能系统工程师",
      },
    ],
    instruments: [
      {
        type: "planning",
        description: "装机规模目标",
        effective_date: "2027-12-31",
        strength: "装机规模显著提升",
        evidence_quote: "到2027年，新型储能装机规模显著提升",
      },
    ],
    overall_confidence: 0.85,
    limitations: ["仅覆盖通知正文"],
    ...overrides,
  };
}

test("prompt 要求逐字证据句、固定 schema、受控词表与不猜测", () => {
  const prompt = buildPolicyExtractionPrompt(INPUT);
  assert.equal(POLICY_EXTRACTION_PROMPT_VERSION, "policy-extraction/3");
  assert.match(prompt.system, /evidence_quote/);
  assert.match(prompt.system, /逐字/);
  assert.match(prompt.system, /不猜测/);
  assert.match(prompt.system, /受控行业词表/);
  assert.match(prompt.system, /IND_AI/);
  assert.match(prompt.system, /受控职业词表/);
  assert.match(prompt.system, /2-02-38-01/);
  assert.match(prompt.system, /is_primary/);
  assert.match(prompt.user, /"industries"/);
  assert.match(prompt.user, /"occupations"/);
  assert.match(prompt.user, /"instruments"/);
  assert.match(prompt.user, /支持新型储能产业发展/);
});

test("命中行业/职业受控词表时以词表代码为准", () => {
  const draft = validDraft({
    industries: [
      {
        industry_code: "MODEL_WRONG_CODE",
        industry_name: "储能",
        chain_node: null,
        confidence: 0.9,
        evidence_quote: "支持新型储能产业发展",
      },
    ],
    occupations: [
      {
        occupation_code: "MODEL_WRONG_CODE",
        occupation_name: "电力电子工程师",
        role_family: null,
        confidence: 0.8,
        evidence_quote: "电力电子工程师",
      },
    ],
  });
  const result = parsePolicyExtraction(JSON.stringify(draft), INPUT);

  assert.equal(result.industries[0]?.industry_code, "IND_POWER_STORAGE");
  assert.equal(result.industries[0]?.industry_name, "新型储能");
  assert.equal(result.occupations[0]?.occupation_code, "2-02-11");
  assert.equal(result.occupations[0]?.occupation_name, "电力电子工程师");
  assert.equal(result.occupations[0]?.role_family, "电气工程技术人员");
});

test("词表外行业/职业保留原文，不编造代码", () => {
  const draft = validDraft({
    industries: [
      {
        industry_code: null,
        industry_name: "星际采矿",
        chain_node: null,
        confidence: 0.6,
        evidence_quote: "支持新型储能产业发展",
      },
    ],
    occupations: [
      {
        occupation_code: null,
        occupation_name: "医疗器械工程师",
        role_family: null,
        confidence: 0.6,
        evidence_quote: "电力电子工程师",
      },
    ],
  });
  const result = parsePolicyExtraction(JSON.stringify(draft), INPUT);

  assert.equal(result.industries[0]?.industry_code, null);
  assert.equal(result.industries[0]?.industry_name, "星际采矿");
  assert.equal(result.occupations[0]?.occupation_code, null);
  assert.equal(result.occupations[0]?.occupation_name, "医疗器械工程师");
  assert.equal(result.occupations[0]?.role_family, null);
});

test("合法抽取结果被接受并写入契约版本与模型版本", () => {
  const result = parsePolicyExtraction(JSON.stringify(validDraft()), INPUT, {
    model_version: "test-model",
    now: () => new Date("2026-11-28T00:00:00.000Z"),
  });
  assert.equal(result.schema_version, "1.0");
  assert.equal(result.policy_item_id, "policy-1");
  assert.equal(result.model_version, "test-model");
  assert.equal(result.prompt_version, POLICY_EXTRACTION_PROMPT_VERSION);
  assert.equal(result.extracted_at, "2026-11-28T00:00:00.000Z");
  assert.equal(result.industries[0]?.industry_name, "新型储能");
  assert.equal(result.occupations[0]?.occupation_name, "储能系统工程师");
  assert.equal(result.overall_confidence, 0.85);
});

test("缺少证据句或证据句不在原文中都会被拒绝", () => {
  const missing = validDraft({
    industries: [{ industry_name: "新型储能", confidence: 0.9, evidence_quote: "" }],
  });
  assert.throws(() => parsePolicyExtraction(JSON.stringify(missing), INPUT), PolicyExtractionValidationError);

  const notInBody = validDraft({
    industries: [
      {
        industry_name: "新型储能",
        chain_node: null,
        confidence: 0.9,
        evidence_quote: "原文中不存在的一句话",
      },
    ],
  });
  assert.throws(
    () => parsePolicyExtraction(JSON.stringify(notInBody), INPUT),
    /not present in policy body/,
  );
});

test("置信度越界、非法工具类型会被拒绝", () => {
  assert.throws(
    () =>
      parsePolicyExtraction(
        JSON.stringify(validDraft({ overall_confidence: 1.2 })),
        INPUT,
      ),
    /overall_confidence/,
  );
  assert.throws(
    () =>
      parsePolicyExtraction(
        JSON.stringify(
          validDraft({
            instruments: [
              {
                type: "unknown",
                description: "x",
                effective_date: null,
                strength: null,
                evidence_quote: "支持新型储能产业发展",
              },
            ],
          }),
        ),
        INPUT,
      ),
    /type is not supported/,
  );
});

test("重复行业去重，行业数量上限为 8", () => {
  const duplicated = validDraft({
    industries: [
      {
        industry_name: "新型储能",
        chain_node: "储能系统集成",
        confidence: 0.9,
        evidence_quote: "支持新型储能产业发展",
      },
      {
        industry_name: "新型储能",
        chain_node: "储能系统集成",
        confidence: 0.8,
        evidence_quote: "支持新型储能产业发展",
      },
    ],
  });
  assert.equal(parsePolicyExtraction(JSON.stringify(duplicated), INPUT).industries.length, 1);

  const many = validDraft({
    industries: Array.from({ length: 10 }, (_, index) => ({
      industry_name: `行业-${index}`,
      chain_node: null,
      confidence: 0.5,
      evidence_quote: "支持新型储能产业发展",
    })),
  });
  assert.equal(parsePolicyExtraction(JSON.stringify(many), INPUT).industries.length, 8);
});

test("模型返回 ```json 包裹时仍可解析", () => {
  const fenced = `\`\`\`json\n${JSON.stringify(validDraft())}\n\`\`\``;
  const result = parsePolicyExtraction(fenced, INPUT);
  assert.equal(result.industries.length, 1);
});

test("extractPolicyStructure 调用模型并透传 subject 与 purpose", async () => {
  const calls: Array<{ subject: string; purpose: string }> = [];
  const result = await extractPolicyStructure(INPUT, async (call) => {
    calls.push({ subject: call.subject, purpose: call.purpose });
    return { draft: validDraft(), model: "fake-model" };
  });
  assert.deepEqual(calls, [{ subject: "policy-1", purpose: "policy-extract" }]);
  assert.equal(result.model_version, "fake-model");
});
