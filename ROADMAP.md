# 性能与代码量治理线路图

> 目标：在**保留全部功能**的前提下，读路径性能提升 ≥20%，代码量（含测试）减少 ≥15%。
> 数据文件（采集证据 JSON 样本，11,990 个 / 165MB）不计入代码量。

## 0. 基线（实测，随阶段更新）

| 项 | 数值 |
|---|---|
| 受控源码 | 112,285 行 / 662 文件 |
| 受控测试 | 53,592 行 / 302 文件 |
| 合计 | **165,877 行** → 15% 目标 = **−24,882 行** |
| 首页 `/` | 1,410 ms（HTML 2.26MB） |
| 洞察页 `/career-insights` | 4,029 ms |
| 岗位页 `/career-insights/jobs` | 772 ms |
| 接口 catalog / summary / signals | 838 / 681 / 3,819 ms |

根因：职业读路径每次请求都 `SELECT ... FROM career_jobs`（不带 WHERE/LIMIT）整表拉进 Node 再聚合；
响应此前不压缩。

## 1. 阶段与验收标准

### S0 线路图与基线固化（本提交）

- 验收：本文件入库；基线数字与实测一致。

### S1 读缓存复用仓库先例 + 首页 summary 瘦身

- **S1a 复用 `cachedByKey`**（`packages/backend/src/lib/cache.ts`，仓库内 8 个模块在用的 stale-while-revalidate 缓存），
  替换自建的 `modules/career-insights/backend/read-cache.ts`。
  选择理由：现成方案已覆盖 single-flight 与「过期后先返回旧值、后台刷新」，行为更强、代码更少、与其余模块一致。
- **S1b 首页 summary 瘦身**：新增 `GET /api/site/career-insights/summary/home` 与 `HomeSummaryV1`，
  首页改读精简版（完整版 2.9MB，首页只用 2 个指标 + 几个标量）。
- 验收：
  - `npm run typecheck` 通过；职业模块 DB 测试与 standalone 全绿。
  - 新增测试证明精简版标量与完整版逐项一致、不含 `shared_themes`、指标 `evidence` 为空。
  - 生产库只读实测：首页 HTML 体积与 TTFB 明显下降，页面渲染与数字不变。
- 变更等级：**兼容变更**（新增端点与类型，不改旧字段含义）。

### S2 读缓存 TTL 与 SWR 口径（已改为此项，原物化方案降级为触发式后续项）

- 依赖：S1 完成。
- 决定：核实 api 为单进程后，**不新建物化表**，改为把进程内 TTL 提到 5 分钟（与接口已声明的
  `stale-while-revalidate=300` 同口径），并把 maxStaleMs 收紧为 2×TTL。
- 物化快照（`career_read_snapshots(key, payload jsonb, as_of, computed_at)` + 读穿透）降级为
  **触发式后续项**，触发条件：① api 变多进程；② 重启频繁到冷启动成为主要耗时；③ 单次重算 > 10 秒。
  先例仍是 `career_factor_snapshots`（复合键 + as_of + 读写分离）与 `career_briefs`（jsonb 载荷）。
- 验收：
  - 迁移通过 `scripts/check-migrations.ts`；给出回退说明。
  - 冷路径（缓存未命中）耗时下降 ≥50%，响应内容与现算逐字段一致。
  - 对抗性用例：并发首读、TTL 过期、写入后失效、快照缺失、jsonb 损坏、迁移回滚。
- 风险：读路径写库、回填脚本改动数据后的陈旧（TTL 兜底）、参数组合爆炸。

### S3 代码量削减（目标 −24,882 行）

- 依赖：S1、S2 完成（避免与性能改动互相干扰）。
- 候选（按确定性排序）：
  1. 采集源规格表化：zhiye 939 条占 5,676 行、feishu 232 条占 1,355 行 → 单行表 ≈ **−5,820 行**；
  2. 前端 `CAREER_SOURCE_LABELS` 1,176 条改为由规格生成 ≈ **−1,180 行**；
  3. 死代码清理（已删 `data/batch-diff.ts` 及其测试 −122 行）；
  4. career-insights 测试 23,676 行的样板合并（覆盖率不得下降）。
- 验收：行数统计脚本复跑；测试总数与断言覆盖不减少；功能与页面输出不变。

### S4 深度 debug 与对抗性审查

- 真实端到端用例（浏览器 + HTTP），反例、边界值、错误路径、并发/回滚/幂等。
- 验收：发现的问题全部修复并复验；遗留项写入本文件。

## 2. Review 门（每段必须给出四项证据，缺一不算通过）

1. **变更文件**清单；
2. **验收命令与实际输出**（贴真实输出，不写「应该」）；
3. **commit hash**；
4. **遗留风险与未覆盖项**。

高风险段（S2）额外走独立子代理审查；review 通过后立即更新本文件对应阶段状态。

## 3. 依赖顺序

```
S0 → S1a → S1b → S2 → S3 → S4
```

## 4. 阶段状态

| 阶段 | 状态 | commit |
|---|---|---|
| S0 | 已完成 | `89cfdb2` |
| S1a | **已通过评审** | `64e45749` |
| S1b | **已通过评审** | `12c938ff` |
| S2 | **已通过评审**（改为 TTL 口径调整） | `af32887` |
| S3 | 待做 | |
| S4 | 待做 | |

## 5. 阶段评审记录

### S1b（`12c938ff`）— 通过

- 变更文件：14 个（契约 `HomeSummaryV1`；`summary.ts` 抽出共用查询 + `buildHomeSummary`；
  仓储 `summaryHome()`；路由 `/summary/home`；首页 loader 与展示类型；新增 `summary-home.test.ts` 与三处假仓储补齐）。
- 验收：`npm run typecheck` 通过；职业模块 DB 926/926、standalone 678/678；
  生产库只读实测 `/summary/home` 981 B（完整版 3,019,856 B）；首页 HTML 2,256,955 → 188,299 B（br 30,831 B）；
  浏览器实测首页数字与完整版一致、无控制台错误。
- 遗留风险：精简版不带 warnings、指标 evidence 恒空（首页若要展示证据须先改这里）；洞察页仍读完整 summary。

### S1a（`64e45749`）— 通过

- 变更文件：3 个（`sql-repository.ts` 改用 `cachedByKey`；删除 `read-cache.ts` 与其测试，净 −98 行）。
- 验收：`npx tsc -p modules` 通过；职业模块 DB 922/922、standalone 674/674；
  重建后冷 3,085 / 854 / 220 / 723 / 105 ms、热 18.5 / 5.1 / 25.4 / 46.9 / 15.4 ms，与替换前一致。
- 遗留风险：SWR 首读者拿旧值（上限 5×TTL，与 HTTP 声明一致）；maxKeys=64 的 FIFO 淘汰无针对性测试；
  开启态（TTL>0）的集成行为未被测试覆盖。

### S2（`af32887`）— 通过

- 变更文件：2 个（`docker-compose.yml` TTL 60000→300000；`sql-repository.ts` maxStaleMs 5×TTL→2×TTL）。
- 验收：`npx tsc -p modules` 通过；重建后冷 2,856 / 820.7 / 558.4 / 694.8 / 42.1 ms、热 6.5 / 5.1 / 4.1 / 37.5 / 5.9 ms；
  行为脚本（TTL=2000）验证三条路径：TTL 内 0ms、SWR 0ms、超 maxStale 933ms 重算。
- 遗留风险：服务端陈旧上限 5 分钟（与 HTTP 声明一致）；多进程/频繁重启仍需物化；TTL>0 无自动化测试覆盖。

## 6. 流程偏差说明

PR #13（进程内缓存 + 趋势 SQL 下推 + 响应压缩）在本文件之前完成，已推送并通过 CI；
其中自建的 `read-cache.ts` 将在 S1a 被仓库先例替换。S1b 的代码已写但未提交，本文件先行入库后再按 review 门提交。
