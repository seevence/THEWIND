-- 岗位 JD 结构化画像：只保留经原文证据与受控产业链词典校验的模型输出。
CREATE TABLE IF NOT EXISTS career_job_profiles (
  job_id uuid PRIMARY KEY REFERENCES career_jobs(id) ON DELETE CASCADE,
  job_title text NOT NULL,
  profile jsonb NOT NULL,
  model_version text NOT NULL,
  prompt_version text NOT NULL,
  confidence numeric NOT NULL,
  extracted_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);