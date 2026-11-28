CREATE INDEX CONCURRENTLY IF NOT EXISTS career_policy_job_links_score_idx
  ON career_policy_job_links (status, score DESC, computed_at DESC);
