import assert from "node:assert/strict";
import { test } from "node:test";
import { createReadCache, readCacheTtlMs } from "../backend/read-cache.ts";

test("TTL 非正数、未设置与非数字一律关闭缓存", () => {
  assert.equal(readCacheTtlMs(undefined), 0);
  assert.equal(readCacheTtlMs(""), 0);
  assert.equal(readCacheTtlMs("0"), 0);
  assert.equal(readCacheTtlMs("-1"), 0);
  assert.equal(readCacheTtlMs("abc"), 0);
  assert.equal(readCacheTtlMs("60000"), 60_000);
  assert.equal(createReadCache(0), null);
  assert.equal(createReadCache(Number.NaN), null);
});

test("命中缓存的 key 不再计算，过期后重新计算", async () => {
  let clock = 1_000;
  const cache = createReadCache(60_000, () => clock);
  assert.notEqual(cache, null);
  let calls = 0;
  const compute = async () => {
    calls += 1;
    return calls;
  };

  assert.equal(await cache!.get("catalog:10:30", compute), 1);
  assert.equal(await cache!.get("catalog:10:30", compute), 1);
  assert.equal(calls, 1, "TTL 内不重算");

  // 不同参数是不同 key：limit 或 window_days 变了必须重算。
  assert.equal(await cache!.get("catalog:50:30", compute), 2);
  assert.equal(await cache!.get("catalog:10:365", compute), 3);
  assert.equal(calls, 3);

  clock += 60_001;
  assert.equal(await cache!.get("catalog:10:30", compute), 4);
  assert.equal(calls, 4, "过期后重算");
});

test("并发请求共享同一次计算（single-flight）", async () => {
  const cache = createReadCache(60_000);
  let calls = 0;
  const compute = async () => {
    calls += 1;
    await new Promise((resolve) => setTimeout(resolve, 10));
    return "value";
  };

  const [first, second, third] = await Promise.all([
    cache!.get("signals:10:30", compute),
    cache!.get("signals:10:30", compute),
    cache!.get("signals:10:30", compute),
  ]);
  assert.deepEqual([first, second, third], ["value", "value", "value"]);
  assert.equal(calls, 1, "同一时刻的三个请求只算一次");
});

test("计算失败不留缓存，下一次请求重新计算", async () => {
  const cache = createReadCache(60_000);
  let calls = 0;
  const failing = async () => {
    calls += 1;
    throw new Error("db down");
  };

  await assert.rejects(() => cache!.get("summary", failing), /db down/);
  await assert.rejects(() => cache!.get("summary", failing), /db down/);
  assert.equal(calls, 2, "失败不缓存，避免把一次故障放大成一个 TTL");

  assert.equal(await cache!.get("summary", async () => "ok"), "ok");
});
