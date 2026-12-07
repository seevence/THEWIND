// worker 启动时数据库可能仍在 recovery（SQLSTATE 57P03）：启动期调用要短暂重试而不是崩溃重启。
// 这里用假时钟守住「重试到成功」「超过截止时间抛出最后一次错误」与日志形状。
import assert from "node:assert/strict";
import { test } from "node:test";
import { retryDatabaseStartup } from "../packages/backend/src/jobs/startup.ts";

function fakeClock() {
  let current = 0;
  return {
    now: () => current,
    sleep: async (ms: number) => {
      current += ms;
    },
    waits: [] as number[],
  };
}

test("数据库未就绪时按退避重试，成功后返回结果", async () => {
  const clock = fakeClock();
  const waits: number[] = [];
  let attempts = 0;
  const result = await retryDatabaseStartup(
    "ensureContentTargets",
    async () => {
      attempts += 1;
      if (attempts < 3) throw new Error("the database system is starting up");
      return "ok";
    },
    {
      now: clock.now,
      sleep: async (ms) => {
        waits.push(ms);
        await clock.sleep(ms);
      },
      log: () => {},
    },
  );
  assert.equal(result, "ok");
  assert.equal(attempts, 3);
  assert.deepEqual(waits, [250, 500], "指数退避，单次最多 2s");
});

test("超过截止时间后抛出最后一次错误，不无限重试", async () => {
  const clock = fakeClock();
  const logs: string[] = [];
  let attempts = 0;
  await assert.rejects(
    retryDatabaseStartup(
      "closeInterruptedRuns",
      async () => {
        attempts += 1;
        throw new Error(`attempt ${attempts} failed`);
      },
      {
        deadlineMs: 1_000,
        now: clock.now,
        sleep: clock.sleep,
        log: (line) => logs.push(line),
      },
    ),
    /attempt 4 failed/,
  );
  assert.equal(attempts, 4);
  assert.equal(logs.length, 3, "最后一次失败直接抛出，不再记重试日志");
  const first = JSON.parse(logs[0]!);
  assert.equal(first.level, "warn");
  assert.equal(first.step, "closeInterruptedRuns");
  assert.equal(first.attempt, 1);
  assert.equal(first.waitMs, 250);
});
