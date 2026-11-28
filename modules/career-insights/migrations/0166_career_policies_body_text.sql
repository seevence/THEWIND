-- 政策全文：主题识别与结构化抽取需要完整正文，evidence_excerpt 只保留 500 字摘录。
-- 历史行默认空串，重新采集/导入后写入；读取侧不得把空串当成“无正文”以外的结论。
ALTER TABLE career_policies
  ADD COLUMN IF NOT EXISTS body_text text NOT NULL DEFAULT '';

COMMENT ON COLUMN career_policies.body_text IS '政策正文全文（公开原文），用于主题识别与结构化抽取，不直接对外展示';
