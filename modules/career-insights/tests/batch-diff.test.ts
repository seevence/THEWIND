// 批次 diff 与发布时间分桶均为纯函数：同 key 不同 hash 记 updated、空集合安全；
// 分桶覆盖 real_new / late_discovered / backfill / unknown_date、北京自然日与未来、非法日期。
import assert from "node:assert/strict";
import { test } from "node:test";
import { diffCareerBatches, type CareerBatchSnapshotV1 } from "../data/batch-diff.ts";
import { classifyPublicationBucket } from "../data/publication-buckets.ts";

const NOW = new Date("2026-11-29T00:00:00.000Z");

function snapshot(jobs: Array<[string, string]>): CareerBatchSnapshotV1 {
  return {
    batch_id: "batch-1",
    source_key: "test-source",
    observed_at: "2026-11-29T00:00:00.000Z",
    complete: true,
    jobs: jobs.map(([job_key, content_hash]) => ({ job_key, content_hash })),
  };
}

test("diff classifies added/removed/updated/persisted by job_key and content_hash", () => {
  const previous = snapshot([["a", "h1"], ["b", "h2"], ["c", "h3"]]);
  const current = snapshot([["b", "h2"], ["c", "h3-new"], ["d", "h4"]]);

  const diff = diffCareerBatches(previous, current);

  assert.deepEqual(diff.added.map((job) => job.job_key), ["d"]);
  assert.deepEqual(diff.removed.map((job) => job.job_key), ["a"]);
  assert.deepEqual(diff.updated.map((job) => job.job_key), ["c"]);
  assert.deepEqual(diff.persisted.map((job) => job.job_key), ["b"]);
});

test("empty batches diff to empty arrays and never throw", () => {
  const empty = snapshot([]);
  assert.deepEqual(diffCareerBatches(empty, empty), { added: [], removed: [], updated: [], persisted: [] });

  const fromEmpty = diffCareerBatches(empty, snapshot([["a", "h1"]]));
  assert.deepEqual(fromEmpty.added.map((job) => job.job_key), ["a"]);
  assert.deepEqual(fromEmpty.removed, []);

  const toEmpty = diffCareerBatches(snapshot([["a", "h1"]]), empty);
  assert.deepEqual(toEmpty.removed.map((job) => job.job_key), ["a"]);
  assert.deepEqual(toEmpty.added, []);
});

test("publication buckets follow the 7/30 day rules", () => {
  assert.equal(classifyPublicationBucket("2026-11-25", NOW), "real_new");
  assert.equal(classifyPublicationBucket("2026-11-22", NOW), "real_new", "exactly 7 days old is still real_new");
  assert.equal(classifyPublicationBucket("2026-11-15", NOW), "late_discovered");
  assert.equal(classifyPublicationBucket("2026-10-30", NOW), "late_discovered", "exactly 30 days old is still late_discovered");
  assert.equal(classifyPublicationBucket("2026-10-29", NOW), "backfill");
  assert.equal(classifyPublicationBucket("2026-01-01", NOW), "backfill");
});

test("date-only publication values use Beijing calendar days", () => {
  const beijingMidnight = new Date("2026-11-28T16:00:00.000Z");
  assert.equal(classifyPublicationBucket("2026-11-29", beijingMidnight), "real_new");
  assert.equal(classifyPublicationBucket("2026-11-30", beijingMidnight), "unknown_date");
  assert.equal(classifyPublicationBucket("2026-11-22", beijingMidnight), "real_new");
  assert.equal(classifyPublicationBucket("2026-11-21", beijingMidnight), "late_discovered");
  assert.equal(classifyPublicationBucket("2026-10-30", beijingMidnight), "late_discovered");
  assert.equal(classifyPublicationBucket("2026-10-29", beijingMidnight), "backfill");
});

test("null, invalid and future dates fall into unknown_date", () => {
  assert.equal(classifyPublicationBucket(null, NOW), "unknown_date");
  assert.equal(classifyPublicationBucket(undefined, NOW), "unknown_date");
  assert.equal(classifyPublicationBucket("", NOW), "unknown_date");
  assert.equal(classifyPublicationBucket("not-a-date", NOW), "unknown_date");
  assert.equal(classifyPublicationBucket("2026-02-31", NOW), "unknown_date");
  assert.equal(classifyPublicationBucket("2026-12-01", NOW), "unknown_date", "a future date cannot evidence demand");
});