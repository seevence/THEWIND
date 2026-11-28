-- 政策结构化抽取：行业、职业/岗位、政策工具与原文证据句。
-- 每条判断必须带 evidence_quote；模型版本与置信度落库，便于回放与复核。
CREATE TABLE IF NOT EXISTS career_policy_extractions (
  policy_item_id text PRIMARY KEY,
  policy_title text NOT NULL,
  extraction jsonb NOT NULL,
  model_version text NOT NULL,
  prompt_version text NOT NULL,
  confidence numeric(4, 3) NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  extracted_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS career_policy_extractions_confidence_idx
  ON career_policy_extractions (confidence DESC, extracted_at DESC);

CREATE INDEX IF NOT EXISTS career_policy_extractions_gin_idx
  ON career_policy_extractions USING gin (extraction);
