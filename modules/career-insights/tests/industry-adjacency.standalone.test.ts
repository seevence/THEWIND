import assert from "node:assert/strict";
import { test } from "node:test";
import { INDUSTRY_CHAINS } from "../data/industry-chains.ts";
import {
  INDUSTRY_ADJACENCY_EDGES,
  INDUSTRY_ADJACENCY_VERSION,
  adjacentEdgesFor,
} from "../data/industry-adjacency.ts";

test("邻接表版本为 0.1，边数稳定在 7–9 条", () => {
  assert.equal(INDUSTRY_ADJACENCY_VERSION, "0.1");
  assert.ok(
    INDUSTRY_ADJACENCY_EDGES.length >= 7 && INDUSTRY_ADJACENCY_EDGES.length <= 9,
    `expected 7–9 edges, got ${INDUSTRY_ADJACENCY_EDGES.length}`,
  );
  // 最终实现为 8 条；改表时必须同步本断言，防止误删边。
  assert.equal(INDUSTRY_ADJACENCY_EDGES.length, 8);
  assert.deepEqual(INDUSTRY_ADJACENCY_EDGES[0], {
    from_chain: "power_electronics_storage",
    to_chain: "semiconductor",
    direction: "upstream",
    relation: "功率器件、模拟/电源管理芯片",
  });
});

test("每条邻接边的链 id 都存在于产业链词典，且 relation 具体可核", () => {
  const chainIds = new Set(INDUSTRY_CHAINS.map((chain) => chain.chain_id));
  for (const edge of INDUSTRY_ADJACENCY_EDGES) {
    assert.ok(chainIds.has(edge.from_chain), `unknown from_chain: ${edge.from_chain}`);
    assert.ok(chainIds.has(edge.to_chain), `unknown to_chain: ${edge.to_chain}`);
    assert.notEqual(edge.from_chain, edge.to_chain, "自环边没有意义");
    assert.ok(edge.relation.trim().length >= 6, `relation 太泛：${edge.relation}`);
  }
});

test("以储能为目标链时，半导体是上游，汽车电子/机器人是下游", () => {
  assert.deepEqual(adjacentEdgesFor(["power_electronics_storage"]), [
    {
      policy_chain: "power_electronics_storage",
      neighbor_chain: "semiconductor",
      neighbor_name: "半导体/集成电路",
      direction: "upstream",
      relation: "功率器件、模拟/电源管理芯片",
    },
    {
      policy_chain: "power_electronics_storage",
      neighbor_chain: "automotive_electronics",
      neighbor_name: "汽车电子",
      direction: "downstream",
      relation: "动力电池电芯、BMS 电池管理系统",
    },
    {
      policy_chain: "power_electronics_storage",
      neighbor_chain: "robotics",
      neighbor_name: "机器人",
      direction: "downstream",
      relation: "整机电池包、BMS 与 DC-DC 电源模块",
    },
  ]);
});

test("反向查询：以半导体为目标链时看到 5 条下游边", () => {
  const edges = adjacentEdgesFor(["semiconductor"]);
  assert.equal(edges.length, 5);
  assert.ok(edges.every((edge) => edge.policy_chain === "semiconductor"));
  assert.ok(edges.every((edge) => edge.direction === "downstream"));
  assert.deepEqual(
    edges.map((edge) => edge.neighbor_chain),
    [
      "power_electronics_storage",
      "automotive_electronics",
      "robotics",
      "medical_electronics",
      "ai",
    ],
  );
});

test("以智能制造为目标链时，机器人是其上游", () => {
  assert.deepEqual(adjacentEdgesFor(["manufacturing"]), [
    {
      policy_chain: "manufacturing",
      neighbor_chain: "robotics",
      neighbor_name: "机器人",
      direction: "upstream",
      relation: "工业机器人本体、自动化产线与系统集成方案",
    },
  ]);
});

test("同一目标链的邻居去重：每个（目标链，邻居链）组合只出现一次", () => {
  const allChains = INDUSTRY_CHAINS.map((chain) => chain.chain_id);
  const edges = adjacentEdgesFor(allChains);

  const pairKeys = edges.map((edge) => `${edge.policy_chain}\u0000${edge.neighbor_chain}`);
  assert.equal(new Set(pairKeys).size, pairKeys.length, "存在重复的（目标链，邻居链）组合");
  assert.equal(edges.length, INDUSTRY_ADJACENCY_EDGES.length * 2);

  for (const policyChain of allChains) {
    const neighbors = edges
      .filter((edge) => edge.policy_chain === policyChain)
      .map((edge) => edge.neighbor_chain);
    assert.equal(new Set(neighbors).size, neighbors.length, `${policyChain} 返回了重复邻居`);
    assert.ok(!neighbors.includes(policyChain), `${policyChain} 返回了自身`);
  }
});

test("目标链同时包含一条边的两端时，两个方向都返回且不重复", () => {
  const edges = adjacentEdgesFor(["power_electronics_storage", "semiconductor"]);
  assert.deepEqual(
    edges.map((edge) => [edge.policy_chain, edge.neighbor_chain, edge.direction]),
    [
      ["power_electronics_storage", "semiconductor", "upstream"],
      ["semiconductor", "power_electronics_storage", "downstream"],
      ["semiconductor", "automotive_electronics", "downstream"],
      ["semiconductor", "robotics", "downstream"],
      ["semiconductor", "medical_electronics", "downstream"],
      ["semiconductor", "ai", "downstream"],
      ["power_electronics_storage", "automotive_electronics", "downstream"],
      ["power_electronics_storage", "robotics", "downstream"],
    ],
  );
});

test("空目标链或无邻接关系的链返回空数组", () => {
  assert.deepEqual(adjacentEdgesFor([]), []);
  assert.deepEqual(adjacentEdgesFor(["software"]), []);
});
