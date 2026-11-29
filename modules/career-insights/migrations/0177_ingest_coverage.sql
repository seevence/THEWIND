ALTER TABLE career_ingest_runs ADD COLUMN IF NOT EXISTS covered_pages integer;
ALTER TABLE career_ingest_runs ADD COLUMN IF NOT EXISTS total_pages integer;
ALTER TABLE career_ingest_runs ADD COLUMN IF NOT EXISTS covered_jobs integer;
ALTER TABLE career_ingest_runs ADD COLUMN IF NOT EXISTS total_jobs integer;
ALTER TABLE career_ingest_runs ADD COLUMN IF NOT EXISTS complete boolean;