-- 政策—岗位候选链接：由抽取结果 + 岗位快照打分生成，供复核队列与页面证据路径使用。
-- 只存可复核的链接（confirmed_candidate / review），excluded 不落库；每次重算按政策整体替换。
CREATE TABLE IF NOT EXISTS career_policy_job_links (
  policy_item_id text NOT NULL REFERENCES career_policies(policy_item_id) ON DELETE CASCADE,
  job_id uuid NOT NULL REFERENCES career_jobs(id) ON DELETE CASCADE,
  score numeric(4, 3) NOT NULL CHECK (score >= 0 AND score <= 1),
  status text NOT NULL CHECK (status IN ('confirmed_candidate', 'review')),
  match_version text NOT NULL,
  reasons jsonb NOT NULL,
  evidence jsonb NOT NULL,
  time_window jsonb NOT NULL,
  limitations jsonb NOT NULL,
  computed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (policy_item_id, job_id)
);

CREATE INDEX IF NOT EXISTS career_policy_job_links_score_idx
  ON career_policy_job_links (status, score DESC, computed_at DESC);

CREATE INDEX IF NOT EXISTS career_policy_job_links_job_idx
  ON career_policy_job_links (job_id, score DESC);
