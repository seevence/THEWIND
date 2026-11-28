import assert from "node:assert/strict";
import { test } from "node:test";
import {
  INDUSTRY_CHAINS,
  INDUSTRY_CHAIN_DICTIONARY_VERSION,
  industryChainsForRoleFamily,
  matchIndustryChain,
  matchJobChainNodes,
} from "../data/industry-chains.ts";

test("产业链词典固定 8 条，节点 ID 全局唯一", () => {
  assert.equal(INDUSTRY_CHAIN_DICTIONARY_VERSION, "0.1");
  assert.equal(INDUSTRY_CHAINS.length, 8);
  const chainIds = new Set(INDUSTRY_CHAINS.map((chain) => chain.chain_id));
  assert.equal(chainIds.size, 8);
  const nodeIds = INDUSTRY_CHAINS.flatMap((chain) => chain.nodes.map((node) => `${chain.chain_id}:${node.node_id}`));
  assert.equal(new Set(nodeIds).size, nodeIds.length);
  for (const chain of INDUSTRY_CHAINS) {
    assert.ok(chain.aliases.length > 0, chain.chain_id);
    assert.ok(chain.nodes.length > 0, chain.chain_id);
    for (const node of chain.nodes) {
      assert.ok(node.role_families.length > 0, `${chain.chain_id}/${node.node_id}`);
    }
  }
});

test("政策行业命中具体链节点时返回 node 级匹配", () => {
  assert.deepEqual(matchIndustryChain("半导体设备"), [
    {
      chain_id: "semiconductor",
      chain_name: "半导体/集成电路",
      node_id: "semiconductor_equipment",
      node_name: "半导体设备/零部件",
      matched_alias: "半导体设备",
      scope: "node",
    },
  ]);
  assert.deepEqual(
    matchIndustryChain("智能座舱").map((match) => [match.chain_id, match.node_id]),
    [["automotive_electronics", "smart_cockpit"]],
  );
});

test("只命中链名时返回 chain 级匹配，不硬凑节点", () => {
  const storage = matchIndustryChain("新型储能实施方案");
  assert.equal(storage.length, 1);
  assert.equal(storage[0]?.chain_id, "power_electronics_storage");
  assert.equal(storage[0]?.node_id, null);
  assert.equal(storage[0]?.scope, "chain");

  const ai = matchIndustryChain("人工智能");
  assert.deepEqual(
    ai.map((match) => [match.chain_id, match.scope]),
    [["ai", "chain"]],
  );
});

test("储能电池/材料链节点可被政策链节点文本命中", () => {
  assert.deepEqual(
    matchIndustryChain("储能电池及关键材料制造").map((match) => [match.chain_id, match.node_id]),
    [["power_electronics_storage", "cell"]],
  );
});

test("空文本与裸词不产生匹配", () => {
  assert.deepEqual(matchIndustryChain(""), []);
  assert.deepEqual(matchIndustryChain("   "), []);
  // 「硬件工程师」只有职族信息，不能被挂到任何具体产业链。
  assert.deepEqual(
    matchJobChainNodes({ title: "硬件工程师", role_family: "hardware_engineering", skills: [] }),
    [],
  );
});

test("岗位按职族 + 标题/技能映射到链节点", () => {
  const pcs = matchJobChainNodes({
    title: "储能变流器硬件工程师",
    role_family: "hardware_engineering",
    skills: [],
  });
  assert.deepEqual(
    pcs.map((match) => [match.chain_id, match.node_id, match.title_matches]),
    [["power_electronics_storage", "pcs", ["变流器"]]],
  );

  const robot = matchJobChainNodes({
    title: "机器人算法工程师",
    role_family: "ai_algorithm",
    skills: ["cpp"],
  });
  const control = robot.find((match) => match.node_id === "control_algorithm");
  assert.ok(control);
  assert.deepEqual(control.title_matches, ["机器人算法"]);
  assert.deepEqual(control.skill_matches, ["cpp"]);
  assert.equal(control.score, 3);
});

test("职族不匹配时不建立链节点，即使标题关键词命中", () => {
  const matches = matchJobChainNodes({
    title: "PCS变流器算法工程师",
    role_family: "ai_algorithm",
    skills: [],
  });
  assert.equal(matches.some((match) => match.node_id === "pcs"), false);
});

test("只有技能命中、标题没有链节点词时不建立链路", () => {
  assert.deepEqual(
    matchJobChainNodes({
      title: "C++量化开发岗",
      role_family: "ai_application_development",
      skills: ["cpp"],
    }),
    [],
  );
});

test("ASCII 关键词按词边界匹配，MEMS 不算 EMS", () => {
  assert.deepEqual(
    matchJobChainNodes({
      title: "MEMS声学工程师",
      role_family: "hardware_engineering",
      skills: [],
    }),
    [],
  );
});

test("泛化的“系统集成”不再挂到储能链", () => {
  const matches = matchJobChainNodes({
    title: "自动化系统集成工程师",
    role_family: "hardware_engineering",
    skills: [],
  });
  assert.equal(matches.some((match) => match.chain_id === "power_electronics_storage"), false);
});

test("职族 → 候选产业链提示", () => {
  assert.deepEqual(industryChainsForRoleFamily("ai_algorithm"), [
    "ai",
    "automotive_electronics",
    "robotics",
    "medical_electronics",
  ]);
  assert.deepEqual(industryChainsForRoleFamily("unknown"), []);
});
