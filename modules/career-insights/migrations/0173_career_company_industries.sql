-- 公司行业标签：后台维护的「公司 → 产业链」覆盖，只服务推断图层，不改证据链。
-- 没有标签时回落到 data/company-industry.ts 的内置规则；有标签时以后台为准。
-- 不建外键：company_name 来自 career_jobs 的公司名，政策侧也可能出现尚未入库的公司。
CREATE TABLE IF NOT EXISTS career_company_industries (
  company_name text NOT NULL,
  chain_id text NOT NULL,
  note text NULL,
  source text NOT NULL DEFAULT 'admin' CHECK (source IN ('admin', 'import')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_name, chain_id)
);
