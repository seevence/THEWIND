-- 政策正文全文（公开原文），用于主题识别与结构化抽取，不直接对外展示。
ALTER TABLE career_policies ADD COLUMN IF NOT EXISTS body_text text NOT NULL DEFAULT '';
