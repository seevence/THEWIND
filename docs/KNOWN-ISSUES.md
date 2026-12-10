# 已知问题

记录已发现、未修复的问题。每条要有复现条件、已做的判断依据与验收标准。
已修复的条目保留在末尾，写清根因与验证方式，避免同类问题再来一次。

当前没有未修复的已知问题。

## 已修复

### 1. 偶发 hydration 文本不一致（React #418）— 2026-12-10 修复

- **现象**：加载 `/career-insights/jobs` 与带 `?q=` 的变体时，控制台报 React #418（文本不匹配）。
  实测该页 **8/8 必现**；`/daily` 此前的「偶发」是探测时序造成的假象，用 `networkidle` 复测为 0/8。
- **根因**：城市候选与方向榜的次级排序用 `localeCompare` 的**默认语言环境**，而它取自运行时——
  容器里的 Node 是 `en-US`（中文按码点，`杭州` 在前），浏览器是 `zh-CN`（按拼音，`重庆` 在前）。
  SSR 渲染「杭州, 重庆」，浏览器渲染「重庆, 杭州」，文本对不上。
  （排查过程：`Intl.DateTimeFormat` 的码点逐位比对先排除；随后用 DOMParser 把 SSR HTML 与
  hydration 后的 DOM 逐文本节点比对，定位到这对城市顺序互换。）
- **修复**：新增 `modules/career-insights/web/compare.ts` 的 `compareText`，把排序规则固定到
  `zh-Hans-CN`，`JobsCatalogBoard` 的两处比较改用它。
- **验证**：`compare.standalone.test.ts` 锁定拼音序（`重庆 < 杭州`，四城排序 `北京,重庆,杭州,上海`）；
  两个页面各 20 次加载 0 次 #418；SSR 与 hydration 后 DOM 的文本节点逐条比对 **0 处差异**。
- **副作用**：相同频次的城市候选从「码点序」变为「拼音序」——与浏览器此前实际显示的顺序一致，
  服务端现在与浏览器同序，不再出现 SSR 后被 React 重排的闪烁。

### 2. 本地 `scripts/smoke.ts` 的 `/api/mcp` 检查与 CI 不一致 — 2026-12-10 修复（文档）

- **现象**：本地在容器内网跑 `--base http://web:3000` 时，`/api/mcp initialize` 返回
  `{"error":"misdirected_request"}`；CI 通过。
- **原因**：`web` 不在 `/api/mcp` 的 Host 允许列表（防 DNS rebinding 的安全控制）；CI 在运行前把
  `MCP_ALLOWED_HOSTS=web` 追加到 `.env`，compose 通过 `env_file: .env` 交给 api 容器。
  （实测确认：`docker compose run -e MCP_ALLOWED_HOSTS=web ... setup` 无效，因为校验发生在 api。）
- **决定**：不把 `MCP_ALLOWED_HOSTS=web` 写进 `.env`（安全控制面不该为测试放宽）。
  改为**从宿主机用 `localhost` 跑自检**——`localhost` 默认在允许列表内，无需任何注入。
- **落地**：`docs/deploy.md` 新增「本地自检（与 CI 的 docker 作业同口径）」。
- **验收**：按文档命令实测，`scripts/smoke.ts` 与 `scripts/check-career-integration.ts` 从宿主机
  对 `http://localhost:3000` 全部通过（含 `/api/mcp initialize`）；`.env` 与 `.env.example` 均不含
  `MCP_ALLOWED_HOSTS`。
