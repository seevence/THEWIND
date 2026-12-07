-- 研判缓存增加长期方向字段化数据：政策方向、产业链、岗位/公司数、近 30 天观测变化与代表岗位。
-- 页面按字段排版展示长期方向，模型正文不再重复罗列这些字段。
ALTER TABLE career_briefs ADD COLUMN IF NOT EXISTS long_term jsonb NOT NULL DEFAULT '[]'::jsonb;
