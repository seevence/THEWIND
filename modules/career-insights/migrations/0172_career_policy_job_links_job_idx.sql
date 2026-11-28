CREATE INDEX CONCURRENTLY IF NOT EXISTS career_policy_job_links_job_idx
  ON career_policy_job_links (job_id, score DESC);
