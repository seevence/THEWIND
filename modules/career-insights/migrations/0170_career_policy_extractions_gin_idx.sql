CREATE INDEX CONCURRENTLY IF NOT EXISTS career_policy_extractions_gin_idx
  ON career_policy_extractions USING gin (extraction);
