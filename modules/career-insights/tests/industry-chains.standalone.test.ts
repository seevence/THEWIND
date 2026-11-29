import assert from "node:assert/strict";
import { test } from "node:test";
import {
  INDUSTRY_CHAINS,
  IndustryChainValidationError,
  industryChainsForRoleFamily,
  matchIndustryChain,
  matchJobChainNodes,
  mergeIndustryChains,
  parseIndustryChainDocument,
  type IndustryChainV1,
} from "../data/industry-chains.ts";

const CUSTOM_CHAIN: IndustryChainV1 = {
  chain_id: "custom_chain",
  name: "自定义产业链",
  aliases: ["自定义产业"],
  nodes: [
    {
      node_id: "custom_node",
      name: "自定义节点",
      aliases: ["自定义环节"],
      role_families: ["ai_algorithm"],
      skills: ["python"],
      title_keywords: ["自定义算法"],
    },
  ],
};

test("内置词典保持 8 条链并作为所有匹配函数的默认值", () => {
  assert.equal(INDUSTRY_CHAINS.length, 8);
  assert.equal(matchIndustryChain("支持人工智能服务器建设")[0]?.chain_id, "ai");
  assert.equal(industryChainsForRoleFamily("ai_algorithm")[0], "ai");
});

test("匹配函数完全使用注入词典并标记岗位节点来源", () => {
  assert.deepEqual(matchIndustryChain("自定义环节", [CUSTOM_CHAIN]), [
    {
      chain_id: "custom_chain",
      chain_name: "自定义产业链",
      node_id: "custom_node",
      node_name: "自定义节点",
      matched_alias: "自定义环节",
      scope: "node",
    },
  ]);
  assert.deepEqual(matchIndustryChain("人工智能", [CUSTOM_CHAIN]), []);
  assert.deepEqual(
    matchJobChainNodes(
      { title: "自定义算法工程师", role_family: "ai_algorithm", skills: ["python"] },
      [CUSTOM_CHAIN],
    ),
    [
      {
        chain_id: "custom_chain",
        chain_name: "自定义产业链",
        node_id: "custom_node",
        node_name: "自定义节点",
        title_matches: ["自定义算法"],
        skill_matches: ["python"],
        score: 3,
        source: "title",
        evidence_quote: null,
      },
    ],
  );
  assert.deepEqual(industryChainsForRoleFamily("ai_algorithm", [CUSTOM_CHAIN]), ["custom_chain"]);
});

test("合并词典按 chain_id 整条覆盖或追加且不修改入参", () => {
  const override: IndustryChainV1 = {
    ...CUSTOM_CHAIN,
    chain_id: "ai",
    name: "覆盖后的人工智能",
    nodes: [CUSTOM_CHAIN.nodes[0]!],
  };
  const base = [...INDUSTRY_CHAINS];
  const merged = mergeIndustryChains(base, [override, CUSTOM_CHAIN]);
  assert.equal(merged.length, 9);
  assert.equal(merged[0]?.name, "覆盖后的人工智能");
  assert.equal(merged[0]?.nodes.length, 1);
  assert.equal(merged[8], CUSTOM_CHAIN);
  assert.equal(base[0]?.name, "人工智能");
  assert.equal(base[0]?.nodes.length, 5);
});

test("文档解析规范化文本并保留合法结构", () => {
  assert.deepEqual(
    parseIndustryChainDocument({
      ...CUSTOM_CHAIN,
      chain_id: " custom_chain ",
      name: " 自定义产业链 ",
    }),
    CUSTOM_CHAIN,
  );
});

test("非法链文档统一抛 IndustryChainValidationError", () => {
  const invalidDocuments: unknown[] = [
    null,
    [],
    {},
    { ...CUSTOM_CHAIN, chain_id: " " },
    { ...CUSTOM_CHAIN, name: "" },
    { ...CUSTOM_CHAIN, aliases: [] },
    { ...CUSTOM_CHAIN, aliases: ["ok", " "] },
    { ...CUSTOM_CHAIN, nodes: [] },
    { ...CUSTOM_CHAIN, nodes: [{ ...CUSTOM_CHAIN.nodes[0]!, aliases: [] }] },
    { ...CUSTOM_CHAIN, nodes: [{ ...CUSTOM_CHAIN.nodes[0]!, role_families: ["not_a_role"] }] },
  ];
  for (const document of invalidDocuments) {
    assert.throws(() => parseIndustryChainDocument(document), IndustryChainValidationError);
  }
});
