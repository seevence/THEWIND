import { INDUSTRY_CHAINS, type IndustryChainId } from "./industry-chains.ts";

/**
 * 产业链邻接词典（0.1）：描述两条产业链之间的上下游关系。
 *
 * 口径：
 * - 只服务「推断层」，用于解释政策目标行业与公司/岗位所属行业相邻；
 *   邻接关系不构成政策原文证据，不能进入政策—岗位证据链。
 * - 显式维护，不做通用图推导；首批只覆盖确有上下游关系的链对。
 * - from 是目标链、to 是相邻链；direction 描述 to 相对 from 的位置：
 *   upstream 表示 to 是 from 的上游，downstream 表示 to 是 from 的下游。
 */
export const INDUSTRY_ADJACENCY_VERSION = "0.1" as const;

export type IndustryAdjacencyDirection = "upstream" | "downstream";

export interface IndustryAdjacencyEdgeV1 {
  from_chain: IndustryChainId;
  to_chain: IndustryChainId;
  direction: IndustryAdjacencyDirection;
  relation: string;
}

export const INDUSTRY_ADJACENCY_EDGES: readonly IndustryAdjacencyEdgeV1[] = [
  {
    from_chain: "power_electronics_storage",
    to_chain: "semiconductor",
    direction: "upstream",
    relation: "功率器件、模拟/电源管理芯片",
  },
];

/** 以某个目标链为视角看到的相邻链。 */
export interface AdjacentChainEdgeV1 {
  /** 政策目标链。 */
  policy_chain: IndustryChainId;
  /** 相邻链，可能是目标链的上游或下游。 */
  neighbor_chain: IndustryChainId;
  neighbor_name: string;
  direction: IndustryAdjacencyDirection;
  relation: string;
}

function chainName(chainId: IndustryChainId): string {
  return INDUSTRY_CHAINS.find((chain) => chain.chain_id === chainId)?.name ?? chainId;
}

/**
 * 返回命中目标链的邻接边。正向（目标链是 from）直接输出；反向（目标链是 to）
 * 把方向翻转，例如目标链是半导体时，储能链是它的下游。
 * 纯函数，无 IO。
 */
export function adjacentEdgesFor(
  targetChainIds: readonly IndustryChainId[],
): AdjacentChainEdgeV1[] {
  const targets = new Set(targetChainIds);
  if (targets.size === 0) return [];

  const result: AdjacentChainEdgeV1[] = [];
  const seen = new Set<string>();
  const push = (edge: AdjacentChainEdgeV1): void => {
    const key = `${edge.policy_chain}\u0000${edge.neighbor_chain}`;
    if (seen.has(key)) return;
    seen.add(key);
    result.push(edge);
  };

  for (const edge of INDUSTRY_ADJACENCY_EDGES) {
    if (targets.has(edge.from_chain)) {
      push({
        policy_chain: edge.from_chain,
        neighbor_chain: edge.to_chain,
        neighbor_name: chainName(edge.to_chain),
        direction: edge.direction,
        relation: edge.relation,
      });
    }
    if (targets.has(edge.to_chain)) {
      push({
        policy_chain: edge.to_chain,
        neighbor_chain: edge.from_chain,
        neighbor_name: chainName(edge.from_chain),
        direction: edge.direction === "upstream" ? "downstream" : "upstream",
        relation: edge.relation,
      });
    }
  }

  return result;
}
