import assert from "node:assert/strict";
import { test } from "node:test";
import {
  INDUSTRY_ADJACENCY_EDGES,
  INDUSTRY_ADJACENCY_VERSION,
  adjacentEdgesFor,
} from "../data/industry-adjacency.ts";

test("邻接表首批只含 电力电子/新型储能 ← 半导体 的上游关系", () => {
  assert.equal(INDUSTRY_ADJACENCY_VERSION, "0.1");
  assert.equal(INDUSTRY_ADJACENCY_EDGES.length, 1);
  assert.deepEqual(INDUSTRY_ADJACENCY_EDGES[0], {
    from_chain: "power_electronics_storage",
    to_chain: "semiconductor",
    direction: "upstream",
    relation: "功率器件、模拟/电源管理芯片",
  });
});

test("以储能为目标链时，半导体是其上游", () => {
  assert.deepEqual(adjacentEdgesFor(["power_electronics_storage"]), [
    {
      policy_chain: "power_electronics_storage",
      neighbor_chain: "semiconductor",
      neighbor_name: "半导体/集成电路",
      direction: "upstream",
      relation: "功率器件、模拟/电源管理芯片",
    },
  ]);
});

test("反向查询：以半导体为目标链时，储能是其下游", () => {
  assert.deepEqual(adjacentEdgesFor(["semiconductor"]), [
    {
      policy_chain: "semiconductor",
      neighbor_chain: "power_electronics_storage",
      neighbor_name: "电力电子/新型储能",
      direction: "downstream",
      relation: "功率器件、模拟/电源管理芯片",
    },
  ]);
});

test("目标链同时包含两端时各返回一条，且不重复", () => {
  const edges = adjacentEdgesFor(["power_electronics_storage", "semiconductor"]);
  assert.equal(edges.length, 2);
  assert.deepEqual(
    edges.map((edge) => [edge.policy_chain, edge.neighbor_chain, edge.direction]),
    [
      ["power_electronics_storage", "semiconductor", "upstream"],
      ["semiconductor", "power_electronics_storage", "downstream"],
    ],
  );
});

test("空目标链或无邻接关系的链返回空数组", () => {
  assert.deepEqual(adjacentEdgesFor([]), []);
  assert.deepEqual(adjacentEdgesFor(["robotics", "manufacturing"]), []);
});
