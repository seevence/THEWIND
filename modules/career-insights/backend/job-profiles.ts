import { sql as postgresSql, type Db } from "@aihot/backend/db";
import type { JSONValue } from "postgres";
import type { RoleFamily } from "../contracts/job.ts";
import type { JobProfileV1 } from "../contracts/job-profile.ts";
import type { JobProfileInputV1 } from "../data/job-profile.ts";

interface ProfilingJobRow {
  job_id: string;
  title: string;
  company_name: string;
  role_family: RoleFamily;
  raw_text: string;
}

export async function listJobsForProfiling(
  db: Db,
  options: { limit?: number; jobIds?: readonly string[]; onlyMissing?: boolean } = {},
): Promise<JobProfileInputV1[]> {
  const jobIds = options.jobIds === undefined ? null : [...new Set(options.jobIds)];
  if (jobIds?.length === 0) return [];

  const limit = Math.min(Math.max(Math.trunc(options.limit ?? 20), 0), 5_000);
  const onlyMissing = options.onlyMissing ?? true;
  const profileJoin = onlyMissing
    ? postgresSql`LEFT JOIN career_job_profiles p ON p.job_id = j.id`
    : postgresSql``;
  const missingCondition = onlyMissing ? postgresSql`AND p.job_id IS NULL` : postgresSql``;
  const idsCondition = jobIds === null
    ? postgresSql``
    : postgresSql`AND j.id = ANY(${jobIds}::uuid[])`;

  const rows = await db<ProfilingJobRow[]>`
    SELECT j.id::text AS job_id, j.title, j.company_name, j.role_family, j.raw_text
    FROM career_jobs j
    ${profileJoin}
    WHERE j.raw_text <> ''
    ${idsCondition}
    ${missingCondition}
    ORDER BY j.last_seen_at DESC, j.id ASC
    LIMIT ${limit}`;
  return rows.map((row) => ({
    job_id: String(row.job_id),
    title: row.title,
    company_name: row.company_name,
    role_family: row.role_family,
    raw_text: row.raw_text,
  }));
}

export async function saveJobProfile(db: Db, profile: JobProfileV1): Promise<void> {
  await db`
    INSERT INTO career_job_profiles (
      job_id, job_title, profile, model_version, prompt_version, confidence, extracted_at
    ) VALUES (
      ${profile.job_id}::uuid, ${profile.job_title},
      ${postgresSql.json(profile as unknown as JSONValue)}::jsonb,
      ${profile.model_version}, ${profile.prompt_version}, ${profile.overall_confidence},
      ${profile.extracted_at}::timestamptz
    )
    ON CONFLICT (job_id) DO UPDATE SET
      job_title = EXCLUDED.job_title,
      profile = EXCLUDED.profile,
      model_version = EXCLUDED.model_version,
      prompt_version = EXCLUDED.prompt_version,
      confidence = EXCLUDED.confidence,
      extracted_at = EXCLUDED.extracted_at,
      updated_at = now()`;
}

export async function listJobProfileMap(
  db: Db,
  jobIds: readonly string[],
): Promise<Map<string, JobProfileV1>> {
  const uniqueIds = [...new Set(jobIds)];
  if (uniqueIds.length === 0) return new Map();
  const rows = await db<{ job_id: string; profile: JobProfileV1 }[]>`
    SELECT job_id::text AS job_id, profile
    FROM career_job_profiles
    WHERE job_id = ANY(${uniqueIds}::uuid[])`;
  return new Map(rows.map((row) => [String(row.job_id), row.profile]));
}