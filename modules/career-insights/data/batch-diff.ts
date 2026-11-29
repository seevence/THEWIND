export interface CareerBatchJobV1 {
  job_key: string;
  content_hash: string;
}

export interface CareerBatchSnapshotV1 {
  batch_id: string;
  source_key: string;
  observed_at: string;
  complete: boolean | null;
  jobs: CareerBatchJobV1[];
}

export interface CareerBatchDiffV1 {
  added: CareerBatchJobV1[];
  removed: CareerBatchJobV1[];
  updated: CareerBatchJobV1[];
  persisted: CareerBatchJobV1[];
}

/**
 * 同一来源相邻批次的岗位集合 diff：added/updated/persisted 保持 current 顺序，removed 保持 previous 顺序。
 * 同 job_key 重复出现时以第一条为准；纯函数，不抛错，空集合返回空数组。
 */
export function diffCareerBatches(previous: CareerBatchSnapshotV1, current: CareerBatchSnapshotV1): CareerBatchDiffV1 {
  const previousByKey = new Map<string, CareerBatchJobV1>();
  for (const job of previous.jobs) {
    if (!previousByKey.has(job.job_key)) previousByKey.set(job.job_key, job);
  }

  const currentKeys = new Set<string>();
  const added: CareerBatchJobV1[] = [];
  const updated: CareerBatchJobV1[] = [];
  const persisted: CareerBatchJobV1[] = [];
  for (const job of current.jobs) {
    if (currentKeys.has(job.job_key)) continue;
    currentKeys.add(job.job_key);
    const before = previousByKey.get(job.job_key);
    if (!before) added.push(job);
    else if (before.content_hash !== job.content_hash) updated.push(job);
    else persisted.push(job);
  }

  const removed: CareerBatchJobV1[] = [];
  for (const job of previous.jobs) {
    if (previousByKey.get(job.job_key) !== job) continue;
    if (!currentKeys.has(job.job_key)) removed.push(job);
  }

  return { added, removed, updated, persisted };
}