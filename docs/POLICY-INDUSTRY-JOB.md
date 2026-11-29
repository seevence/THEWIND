# 政策 → 行业 → 岗位：准确率提升路线图

> 目标：不再用“关键词/主题重合”直接判断政策与岗位相关，而是把政策拆成**可核验的行业、职业、政策工具与证据句**，再和岗位需求做匹配，并逐步引入时间维度验证。
>
> 约束：所有判断必须能回溯到政策原文；没有证据句的判断不展示；没有统计证据时不写因果结论。
>
> 相关规划：短期趋势（岗位速度、技能变化、技术事件）见 [SHORT-TERM-TREND-ROADMAP.md](./SHORT-TERM-TREND-ROADMAP.md)。三层时钟分开展示、分别评估，不混成一个相关分。
>
> 匹配度升级（岗位画像、语义召回、词典数据化）见 [MATCHING-ARCHITECTURE.md](./MATCHING-ARCHITECTURE.md)。


## 1. 现状与问题

当前链路：

```
政策标题/正文 → 7 个粗主题（theme_ids） → 与岗位技能/职族/标题主题取交集
```

问题：

- 只有 7 个主题，无法表达“政策影响的是储能 PCS 还是半导体设备”；
- 主题重合不代表政策工具、目标行业、影响力度；
- 没有时间维度，无法回答“政策发布后岗位是否变化”；
- 数据库只存 500 字摘录，无法做正文级抽取与复核；
- 关键词规则无法稳定处理“顺带提及”“标题是法规名”等情况。

## 2. 目标架构（四层）

### L1 政策结构化抽取

输入政策标题 + 全文，输出固定 schema：

| 字段 | 说明 |
|---|---|
| instruments | 政策工具：补贴、税收、规划、标准、人才、采购、金融等；含生效时间、力度、证据句 |
| industries | 目标行业：行业名称、行业编码、产业链环节、置信度、证据句 |
| occupations | 目标职业/岗位方向：职业名称、职业编码、岗位方向、置信度、证据句 |
| overall_confidence / limitations | 总体置信度与模型自述局限 |

硬约束：`evidence_quote` 必须逐字出现在原文中，否则整条判断丢弃。

### L2 行业链映射

政策行业 → 产业链节点，例如：

```
新型储能 → 电芯 / 储能变流器(PCS) / BMS / EMS / 系统集成 / 电站运营
半导体设备 → 刻蚀 / 薄膜 / 清洗 / 量测 / 零部件
人工智能 → 算力 / 框架 / 模型 / 应用 / 数据服务
```

先维护 8 条与当前岗位库匹配的产业链，后续再扩。

### L3 岗位侧映射

- 企业 → 行业（新增公司行业标签）；
- 岗位 → 职业/岗位方向（复用现有 `role_family`，补职业编码）；
- 技能 → 技能词典（已有）；
- 按公司 / 职业 / 城市 / 周形成需求时间序列。

### L4 匹配与时间验证

匹配分数不再只看向量相似度，而是多条证据的组合：

```
政策行业/链节点 × 岗位行业/职业
  + 政策工具与岗位类型（如人才政策 × 校招岗位）
  + 时间窗（政策生效前后）
  + 证据句覆盖
```

时间验证：

1. 事件研究：政策日前后 8–12 周，对比目标行业与对照行业；
2. 对照组：未受政策影响的相似行业；
3. 安慰剂检验：随机前移政策日期；
4. 样本不足时输出“证据不足”，不输出趋势。

## 3. 数据模型

已落地（P0）：

- `career_policies.body_text`：政策全文；
- `career_policy_extractions`：`policy_item_id`、`extraction jsonb`、`model_version`、`prompt_version`、`confidence`、`extracted_at`。

后续（P1+）：

- `career_policy_industry_links`：政策 → 行业/链节点，含证据句与置信度（可由 extraction 展开，便于索引）；
- `career_company_industry`：企业 → 行业/链节点；
- `career_occupation_dictionary`：职业编码、名称、别名、对应岗位方向（当前先由 `data/occupation-vocabulary.ts` 承担）；
- `career_policy_job_links`：**已落地**（迁移 `0168_career_policy_job_links.sql`，`backend/policy-job-links.ts` 负责重算与读写，`scripts/build-policy-job-links.ts` 可按批次重建）。

> 链接表只落 `confirmed_candidate` / `review` 且有政策原文证据的链接；每次按政策整体替换，避免阈值调整后残留旧分数。`career_policy_industry_links` 与企业行业标签仍未建表。

## 4. 分阶段路线图

### P0 基础口径与存储

- [x] 政策主题识别：标题强证据 + 正文阈值（≥2 个不同关键词或同一词 ≥3 次）；
- [x] 联动与政策页筛选共用入库 `theme_ids`；
- [x] 政策全文 `body_text` 入库：采集适配器直接写详情页正文，导入路径同样写入；通知类政策的 PDF 附件正文由 `scripts/backfill-policy-pdf-bodies.ts` 并入；upsert 不用摘录覆盖更长正文；
- [x] 结构化抽取契约、表结构与 prompt/解析器；
- [ ] 抽取结果落库与回放测试（连接数据库）。

验收：旧规则负样本（正文单次提及）不再进入主题；新规则正样本（法规名标题、正文主旨）可识别；全文可读。

### P1 结构化抽取流水线

- [x] 注册 `career.policy-extract` 模型步骤；
- [x] 批量回填脚本：读取 `body_text` → 调模型 → 校验证据句 → 写 `career_policy_extractions`；
- [x] 证据句逐字校验（支持标点/空白归一化）；
- [x] 幂等写入（`ON CONFLICT DO UPDATE`），模型/prompt 版本随行存储，可重跑覆盖；
- [x] 自动失败重试（每条最多 3 次、指数退避；最终失败仍以退出码 1 暴露）；
- [ ] 后台展示抽取状态与失败原因。

验收：抽样政策 100% 有证据句；无法找到证据句的判断被拒绝；同一输入重跑结果幂等。

### P2 行业/职业词典与匹配

- [x] 8 条重点产业链与职业映射（`data/industry-chains.ts`，链 → 节点 → 职族/技能/标题词）；
- [x] 行业输出受控词表（`data/industry-vocabulary.ts`，GB/T 4754 门类/大类 + 8 链别名；命中时回填 `industry_code` 并归一行业名，词表外保留原文、不编造代码）；
- [x] 职业编码与职族映射（`data/occupation-vocabulary.ts`，《职业分类大典（2022 年版）》数字职业/工程职业编码；电力电子/储能使用 2-02-11 小类，未核对到编码的职业返回 null）；
- [x] 企业行业标签（推断层）：`data/company-industry.ts` 关键词规则 + 59 条白名单（覆盖半导体、储能/电池、汽车电子、机器人、医疗电子、AI/软件、智能制造），真实库公司覆盖率 66/95（69.5%）、岗位覆盖率 2702/3503（77.1%）；`scripts/audit-company-industry.ts` 可输出未覆盖公司排行。仅用于推断层，不进入证据链；
- [x] 公司行业标签后台表：`career_company_industries`（迁移 0173/0174）+ 后台 `/admin/career/company-industries` 与 `GET/PUT/DELETE /api/admin/career/company-industries`；后台覆盖优先于内置规则，删除覆盖即回落；页面与推断层分开，不改证据链；
- [x] 政策-岗位候选链接打分与阈值（`data/policy-job-match.ts`，行业链 0.45/链级 0.25 + 职族 0.25 + 职业标题命中 0.15 + 技能 ≤0.15 + 时间窗 0.10 + 人才政策 0.05，确认 0.60、复核 0.50）；只使用 `is_primary=true` 的行业/职业，顺带提及不建链；
- [x] 推断关联图层（**非证据**）：`data/company-industry.ts` 公司名 → 行业、`data/industry-adjacency.ts` 8 条产业链上下游邻接（储能/汽车/机器人/医疗/AI ← 半导体；汽车/机器人 ← 储能；智能制造 ← 机器人）、`data/adjacent-job-match.ts` 生成 `company_industry` / `chain_adjacency` 两类推断；页面 `/career-insights/policy-inferred-links` 与证据链分开，显著标注“非政策原文证据”，只收技术/制造职族且标题含技术词；支持按依据与政策筛选/分面（facets 为全量计数）；
- [x] 候选链接落库（`career_policy_job_links` + `backend/policy-job-links.ts`，按政策整体替换，只落可复核链接）；
- [x] 精度闸门：公示/名单/结果类标题不参与链接；岗位链节点必须标题命中（技能只加分）；ASCII 关键词按词边界匹配；职业证据需岗位标题含职业词或与政策同链；
- [x] 没有行业/职业证据、没有原文证据句的链接不展示（`selectDisplayableMatches`）；
- [x] 页面展示“政策证据句 → 产业链节点 → 岗位证据”，并标注置信度（页面 `/career-insights/policy-job-links`，读侧 API `GET /api/site/career-insights/policy-job-links`，支持 status / page / page_size）

验收：人工抽查 100 条链接，误报率可量化；每条链接都能点回原文。

### P3 时间序列与因果验证

- [x] 按周聚合岗位数/技能需求（`aggregateWeeklyJobCounts` / `aggregateWeeklySkillCounts`，UTC 周一起算、技能按岗位去重）；
- [x] 事件研究与对照组（`runPolicyEventStudy`：前 8 周/后 12 周可配，政策当周不计入，双重差分）；
- [x] 安慰剂检验（`runPlaceboTest`：政策日前移 8 周重算）；
- [x] 只在样本充足时展示“变化”，否则展示“证据不足”（前/后窗各 ≥4 周、目标组事件窗 ≥10 个岗位）；
- [x] 报告口径固定：关联、幅度、样本量、时间窗、局限（结果对象固定返回这些字段，页面接入时不得删减）；
- [x] 页面与读侧 API：`/career-insights/policy-event-study` + `GET /api/site/career-insights/policy-event-study`；目标组为政策 `is_primary` 行业命中的产业链节点岗位，对照组为命中其他产业链节点的岗位（无链岗位不参与）；当前 9 条政策全部为“证据不足”（政策过新，后窗只有 0–3 周），页面只展示原因，不回退为 0 或趋势。

验收：至少 3 条产业链完成事件研究；结论可复现；不出现“政策导致岗位增加”的无限定表述。

### P4 评估与运营

- [ ] 标注集：200 条政策 + 500 个岗位，覆盖“顺带提及”“法规名标题”“多行业政策”等难例；
- [x] 首轮人工复核：26 条展示链接逐条确认（按“同产业链相邻即相关”口径），precision@10 = 1.00、全量 26/26，证据覆盖率 100%；该样本只含系统已展示的候选，**没有负样本、没有召回**，不能外推为整体准确率；
- [x] 指标：行业/职业抽取 precision/recall、链接 precision@k、证据句覆盖率（`data/policy-eval.ts`，无金标时返回 `insufficient_data`）；
- [x] 复核清单导出与评估脚本：`scripts/export-policy-job-link-review.ts` 导出带证据句的 JSONL（`confirmed` 留空待人工标注），`scripts/eval-policy-job-links.ts` 按展示顺序算 precision@k 与证据覆盖率；未标注不足 k 条时退出码 1，不输出数字；
- [x] 负样本评估池：`scripts/export-policy-link-eval-pool.ts` 从真实 `excluded` 候选中按 `sha256(policy_item_id+job_id)` 确定性抽样，与已展示链接一起导出；评估脚本汇总展示行与负样本、输出负样本否决率；召回率始终为 `null` 并说明未穷举标注；
- [x] 分层负样本与可读复核集：导出脚本支持 `--per-policy N`（每条政策各 N 条，与 `--negatives` 互斥）、`--carry-labels`（携带已确认的展示链接）与 `--markdown`；已导出 9 条政策 × 20 条负样本（206 行，其中 26 条展示链接沿用既有确认）到 `.data`，等待人工标注；`selectDeterministicByPolicy` 有单测保证可复现；
- [x] 负样本首轮标注：100 条抽样中 3 条被判相关（否决率 0.97；约 3%，95% 置信区间约 1.0%–8.5%）。其中 1 条在政策明确支持的电池行业内（电池热安全），2 条为半导体供应链相邻，但政策原文未出现“半导体”；后者是否纳入金标取决于“产业链相邻”是否算相关，当前按用户口径记为相关；
- [ ] 人工复核队列与误报回流（目前为线下标注 JSONL，站内队列未建）；
- [ ] 模型/prompt 版本变更必须跑回归评估。

验收：每次规则或模型升级都有评估报告；指标不下降才允许上线。

### P2–P4 已落地纯模块

以下模块不依赖数据库与页面，可先单测、再接仓储层；所有阈值都是导出常量，改口径必须同时改测试。

| 模块 | 文件 | 测试 | 作用 |
|---|---|---|---|
| 产业链词典 | `modules/career-insights/data/industry-chains.ts` | `tests/industry-chains.standalone.test.ts` | 8 条链、节点、职族/技能/标题词；政策文本→链节点，岗位→链节点 |
| 行业受控词表 | `modules/career-insights/data/industry-vocabulary.ts` | `tests/industry-vocabulary.standalone.test.ts` | 规范行业名/别名 → 稳定行业代码；抽取时归一名称、回填代码 |
| 政策附件正文 | `modules/career-insights/collector/adapters/policy-attachments.ts` | `tests/policy-attachments.standalone.test.ts` | 从详情页提取 PDF 链接，把附件文本并入 `body_text`，重复执行不叠加 |
| 职业受控词表 | `modules/career-insights/data/occupation-vocabulary.ts` | `tests/occupation-vocabulary.standalone.test.ts` | 职业名 → 大典 2022 职业编码 → 默认职族；未核对不编码 |
| 政策-岗位匹配 | `modules/career-insights/data/policy-job-match.ts` | `tests/policy-job-match.standalone.test.ts` | 加权打分、阈值、证据路径、时间窗；无证据不建链 |
| 链接落库 | `modules/career-insights/backend/policy-job-links.ts` | `tests/policy-job-links.standalone.test.ts` | 只落可复核链接；按政策整体替换；读写证据路径 |
| 事件研究 | `modules/career-insights/data/policy-event-study.ts` | `tests/policy-event-study.standalone.test.ts` | 周度聚合、前后均值、双重差分、安慰剂、证据不足 |
| 评估指标 | `modules/career-insights/data/policy-eval.ts` | `tests/policy-eval.standalone.test.ts` | 抽取 precision/recall/F1、链接 precision@k、证据覆盖率 |

接入状态：`career_policy_job_links` 已落库并接入 `/career-insights/policy-job-links`；页面只展示已落库的 `confirmed_candidate` / `review`，每条带政策证据句与链节点，`excluded` 不落库也不展示。`career_policy_industry_links` 尚未建表。

运行快照（2026-11-28，本地库）：9 条政策有全文并完成抽取（其中 4 条并入 PDF 附件正文）；生成 26 条链接，全部为“新型储能政策 × 电芯/BMS/电力电子/储能系统岗位”，其中 9 条确认候选、17 条复核；其他政策（教育公示、中医药、一老一小、节约战略等）不再产生跨行业误报。页面 `/career-insights/policy-job-links` 已按“政策证据句 → 产业链节点 → 岗位证据”展示同一批链接，政策列表每行也可直接跳到该政策的证据链；26 条链接的证据句覆盖率为 100%。26 条已由人工逐条复核并在“同产业链相邻即相关”口径下全部确认：当前展示集 precision@10 = 1.00、全量 26/26。该数字只衡量已展示候选的确认率，样本里没有负样本、也没有覆盖系统未召回的岗位，因此不宣称整体准确率或召回率；扩展到 200 政策 × 500 岗位并加入负样本前，不对外宣称其他准确率数字。

事件研究页 `/career-insights/policy-event-study` 与读侧 API 已上线：目标组为政策明确支持行业所在产业链节点上的岗位，对照组为命中其他链节点的岗位，输出前后周均、双重差分与“政策日前移 8 周”的安慰剂结果。当前 9 条政策全部返回 `insufficient_data`（政策集中在 2026-09 至 2026-11，岗位数据在政策后只有 0–3 周），页面只显示证据不足与原因，这是数据的真实状态，不是接口或展示故障。

负样本首轮复核（100 条抽样，来自 30,259 条 excluded 候选）：97 条确实无关、3 条被判相关，负样本否决率 97%；被排除候选的相关率 3.0%（95% Wilson CI 1.03%–8.45%）。按均匀抽样粗估，30,259 条 excluded 候选里约 908 条可能相关（CI 312–2,557 条）——这**不是召回率**，只是对“被排除候选”的抽样外推，样本只有 100 条、区间很宽。3 条相关样本中 1 条属于政策明确支持的电池行业（热安全工程师），另外 2 条是半导体公司岗位，与储能存在供应链相邻关系但政策原文未出现“半导体”。

按“相邻算相关、但单独图层”的口径，已上线推断关联图层 `/career-insights/policy-inferred-links` 与 `GET /api/site/career-insights/policy-inferred-links`：公司行业命中政策目标行业，或公司/岗位属于维护的相邻产业链（当前 8 条边），分别标 `company_industry` / `chain_adjacency`；页面显著标注“非政策原文证据”，只收技术/制造职族且标题含技术词，已在证据链中的岗位不重复出现，并支持按依据/政策筛选与分面。真实库当前 3,130 条（一老一小 971、全面节约战略 893、新型储能 843、守信激励 225、城乡就业 198；`company_industry` 956 / `chain_adjacency` 2,174），上述 3 条用户标注样本都在其中。该图层只作浏览线索，不进入证据链，也不改变 precision@k 的口径；公司行业来自名称规则与 59 条白名单（岗位覆盖 77.1%），推断层规模大、精度低于证据链，需结合政策与依据筛选浏览。

公司行业标签已落成后台可维护的数据表（迁移 0173/0174）：后台 `/admin/career/company-industries` 可搜索、编辑与删除覆盖，`career_company_industries` 优先于内置规则，删除覆盖即回落；已用“珠海冠宇”做端到端验证（改成 software 后热安全工程师从推断层消失，删除后恢复）。负样本另导出分层复核集（9 条政策 × 20 条，206 行，展示链接 26 条已携带既有确认），待人工标注后可把相关率区间收窄到每条政策。

## 5. 准确率口径

- **抽取准确率**：行业/职业/工具三类字段的 precision/recall；
- **链接准确率**：人工确认的链接占展示链接的比例；
- **证据覆盖率**：有原文证据句的链接占比，目标 100%；
- **时间结论可信度**：样本量、对照行业、置信区间、安慰剂结果。

没有标注集之前，不对外宣称“准确率提升到 X%”。

## 6. 风险与边界

- 政策全文版权与展示：只做内部抽取与短证据句引用，页面保留原文链接；
- 模型幻觉：证据句逐字校验 + 低置信度不展示；
- 因果误读：政策与岗位是间接链路，默认只展示关联与时间窗，不写因果；
- 历史数据：`body_text` 为空的历史行需要重新采集/导入后才能参与抽取；
- 并行开发：政策链路在 `policy-graph` worktree 内开发，信源扩增在主工作区，合并前各自本地提交。
