CREATE INDEX CONCURRENTLY IF NOT EXISTS career_policy_extractions_confidence_idx
  ON career_policy_extractions (confidence DESC, extracted_at DESC);
