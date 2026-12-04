CREATE TABLE career_factor_evaluations (
  id bigserial PRIMARY KEY,
  factor_id text NOT NULL,
  factor_version text NOT NULL,
  data_source text NOT NULL,
  config_hash text NOT NULL,
  history_weeks integer NOT NULL,
  metrics jsonb NOT NULL,
  verdict text NOT NULL,
  generated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (factor_id, factor_version, data_source, config_hash)
);