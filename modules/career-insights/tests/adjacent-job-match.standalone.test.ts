import assert from "node:assert/strict";
import { test } from "node:test";
import {
  matchInferredJobs,
  type InferredLinkJobInputV1,
} from "../data/adjacent-job-match.ts";

function job(
  overrides: Partial<Omit<InferredLinkJobInputV1, "id">> & { id: string },
): InferredLinkJobInputV1 {
  return {
    title: "工程师",
    company_name: "示例公司",
    role_family: "hardware_engineering",
    skills: [],
    published_at: "2026-01-01",
    official_url: "https://example.com/job",
    ...overrides,
  };
}

const STORAGE_POLICY = {
  policy_item_id: "policy-storage",
  target_chains: ["power_electronics_storage"] as const,
};

test("公司行业命中政策目标行业时进入推断层，且不冒充链节点证据", () => {
  const [match] = matchInferredJobs(
    STORAGE_POLICY,
    [
      job({
        id: "job-1",
        title: "热安全工程师",
        company_name: "珠海冠宇电池股份有限公司",
      }),
    ],
    new Set(),
  );

  assert.equal(match.basis, "company_industry");
  assert.deepEqual(match.company_chains, ["power_electronics_storage"]);
  assert.deepEqual(match.job_chains, []);
  assert.equal(match.adjacency, null);
  assert.match(match.reason, /公司行业命中政策目标行业（电力电子\/新型储能）/);
  assert.match(match.reason, /岗位链节点未命中该目标行业/);
});

test("公司属于相邻上游行业时进入推断层（basis=chain_adjacency）", () => {
  const [match] = matchInferredJobs(
    STORAGE_POLICY,
    [
      job({
        id: "job-2",
        title: "系统应用工程师-协议方向",
        company_name: "上海南芯半导体科技股份有限公司",
      }),
    ],
    new Set(),
  );

  assert.equal(match.basis, "chain_adjacency");
  assert.deepEqual(match.company_chains, ["semiconductor"]);
  assert.deepEqual(match.adjacency, {
    policy_chain: "power_electronics_storage",
    neighbor_chain: "semiconductor",
    direction: "upstream",
    relation: "功率器件、模拟/电源管理芯片",
  });
  assert.match(match.reason, /半导体\/集成电路/);
  assert.match(match.reason, /上游/);
  assert.match(match.reason, /推断/);
});

test("反向邻接：半导体政策 × 储能公司，方向为下游", () => {
  const [match] = matchInferredJobs(
    { policy_item_id: "policy-ic", target_chains: ["semiconductor"] as const },
    [
      job({
        id: "job-3",
        title: "电芯工艺工程师",
        company_name: "欣旺达电子股份有限公司",
        role_family: "manufacturing_quality",
      }),
    ],
    new Set(),
  );

  assert.equal(match.basis, "chain_adjacency");
  assert.deepEqual(match.adjacency, {
    policy_chain: "semiconductor",
    neighbor_chain: "power_electronics_storage",
    direction: "downstream",
    relation: "功率器件、模拟/电源管理芯片",
  });
  assert.match(match.reason, /下游/);
});

test("非技术/制造职族一律不进入推断层", () => {
  const matches = matchInferredJobs(
    STORAGE_POLICY,
    [
      job({
        id: "sales",
        title: "销售经理",
        company_name: "珠海冠宇电池股份有限公司",
        role_family: "sales_business",
      }),
      job({
        id: "hr",
        title: "人力资源专员",
        company_name: "珠海冠宇电池股份有限公司",
        role_family: "corporate_functions",
      }),
      job({
        id: "product",
        title: "产品运营",
        company_name: "珠海冠宇电池股份有限公司",
        role_family: "ai_product_operations",
      }),
      job({
        id: "unknown",
        title: "其他岗位",
        company_name: "珠海冠宇电池股份有限公司",
        role_family: "unknown",
      }),
    ],
    new Set(),
  );
  assert.deepEqual(matches, []);
});

test("标题没有技术词的管理/协调岗不进入推断层", () => {
  const matches = matchInferredJobs(
    STORAGE_POLICY,
    [
      job({
        id: "pm",
        title: "项目经理",
        company_name: "珠海冠宇电池股份有限公司",
        role_family: "ai_application_development",
      }),
      job({
        id: "engineer",
        title: "软件工程师",
        company_name: "珠海冠宇电池股份有限公司",
        role_family: "ai_application_development",
      }),
    ],
    new Set(),
  );
  assert.deepEqual(matches.map((match) => match.job.id), ["engineer"]);
});

test("已进入证据链的岗位（directJobIds）被跳过", () => {
  const matches = matchInferredJobs(
    STORAGE_POLICY,
    [
      job({
        id: "direct-1",
        title: "热安全工程师",
        company_name: "珠海冠宇电池股份有限公司",
      }),
    ],
    new Set(["direct-1"]),
  );
  assert.deepEqual(matches, []);
});

test("同一岗位命中两类时优先 company_industry，且只返回一条", () => {
  const matches = matchInferredJobs(
    STORAGE_POLICY,
    [
      job({
        id: "job-4",
        title: "芯片验证工程师",
        company_name: "珠海冠宇电池股份有限公司",
      }),
    ],
    new Set(),
  );

  assert.equal(matches.length, 1);
  assert.equal(matches[0]?.basis, "company_industry");
  assert.equal(matches[0]?.adjacency, null);
  assert.ok(matches[0]?.job_chains.includes("semiconductor"));
});

test("无行业命中、或只与无关链相邻时返回空数组", () => {
  const noIndustry = matchInferredJobs(
    STORAGE_POLICY,
    [job({ id: "job-5", title: "数据分析师", company_name: "某某广告有限公司", role_family: "data" })],
    new Set(),
  );
  assert.deepEqual(noIndustry, []);

  const unrelated = matchInferredJobs(
    STORAGE_POLICY,
    [
      job({
        id: "job-6",
        title: "云计算平台开发工程师",
        company_name: "某某广告有限公司",
        role_family: "ai_application_development",
      }),
    ],
    new Set(),
  );
  assert.deepEqual(unrelated, []);
});

test("policy.target_chain_names 可覆盖展示用链名", () => {
  const [match] = matchInferredJobs(
    {
      policy_item_id: "policy-storage",
      target_chains: ["power_electronics_storage"] as const,
      target_chain_names: { power_electronics_storage: "新型储能产业" },
    },
    [job({ id: "job-7", title: "热安全工程师", company_name: "珠海冠宇电池股份有限公司" })],
    new Set(),
  );
  assert.match(match.reason, /新型储能产业/);
});
