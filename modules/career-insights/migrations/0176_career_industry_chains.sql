-- 内置词典之上的整条产业链覆盖；删除覆盖后由应用回落到内置词典。
CREATE TABLE IF NOT EXISTS career_industry_chains (
  chain_id text PRIMARY KEY,
  document jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);