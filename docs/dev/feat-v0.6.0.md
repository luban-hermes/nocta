# feat/v0.6.0 开发记录

> 分支：`feat/v0.6.0`（只推分支）。两项都完成且测试通过后**一次性**推到 `main`，打 `v0.6.0` tag、发 Release，删除分支。对应 backlog 第 25、26 条。
> 推送方式：`cd nocta && BRANCH=feat/v0.6.0 python3 ../work/gh_push.py . "<msg>"`（shell credentials: github-pat）。

## 进度

| 项 | 状态 |
|---|---|
| 26 站点/收藏分类器（规则 → 元数据 → AI → 兜底） | ✅ 已完成 |
| 26 右键「转为站点 / 转为收藏」+ /api/convert + agent 工具 convert_item | ✅ 已完成（待 e2e） |
| 25 服务端：设置项 aiContextTokens、迁移、context.ts、assistant-sessions.ts、/api/assistant 会话化、confirm 记录卡片状态、/api/assistant/sessions | ✅ 已完成（typecheck 通过，未实测） |
| 25 前端：AssistantPanel 会话（历史/新对话按钮、列表切换、删除用自定义确认、自动恢复上次对话 localStorage nocta.chat）、管理员不再发送 history | ✅ 已完成（typecheck 通过） |
| 25 备份格式 v4 含会话（旧备份恢复时保留现有会话）、单测 tests/context.test.ts | ✅ 已完成 |
| 构建 + 回归 + e2e | ✅ 通过（见下） |
| 版本号 0.6.0 | ✅ |
| backlog、发布、更新演示实例 | ⏳ 未开始 |

## 第 26 条：站点 vs 收藏

- `src/lib/classify.ts`（纯函数，可单测）：
  - `classifyByUrl(u)` → `{kind, conf, why}`。根路径 / index.html / 语言前缀（/zh-CN/、/en/）/ app|dashboard|console|login|docs… 一两段路径 / app.、console.、docs. 子域 / 一段短路径 → 站点；youtu.be、watch?v=、BV 号、日期路径 /2024/05/、blog|post|p|article|news|status|video|question|issues|wiki… 段、数字或哈希 id、长连字符 slug、github owner/repo → 收藏。
  - `classifyByMeta(meta)`：og:type article/video、article:published_time / datePublished、JSON-LD Article/BlogPosting/NewsArticle/VideoObject… → 收藏；og:type website 且标题≈站点名、JSON-LD WebSite/Organization/SoftwareApplication → 站点。
  - `combine(rule, meta)`：规则 conf ≥ 0.85 直接定；否则元数据；规则 ≥ 0.7 定；否则 null（交给 AI）。
- `src/lib/metadata.ts`：PageMeta 新增 `published`、`ldTypes`。
- `src/lib/bookmarks.ts`：新增 `autoKind(u, meta?)`（规则 → 抓页面元数据 → AI(chatJSON，未配 AI 返回 null) → 规则倾向，无倾向为站点）；`addByUrl` 用它，并把抓到的 meta 传给 `createSiteFromUrl/createContentFromUrl`，不重复抓取。
- 用到的地方：`/api/add`（添加弹窗、书签小工具 /save 都走它）、agent `add_bookmark`、`summarize_url`（确定的规则/元数据优先于模型）、助手规则兜底（`as:auto` → addByUrl）。批量导入不变（保留文件夹语义）。
- 顺带修正：助手规则兜底的 `MONITOR_PATH` 只匹配以 /status、/health 等结尾的路径，`x.com/…/status/123` 不再被当成监控。
- 转换：`src/lib/convert.ts` `convertItem(kind,id)`（事务内新建另一张表的行 + 删除原行，保留名称/标题、网址、图标文件、置顶；分类取对方同名分类，否则第一个）；`POST /api/convert {kind,id}`（仅管理员）；首页右键菜单（管理员）「转为收藏 / 转为站点」；agent 工具 `convert_item`。
- 测试：`npx tsx tests/classify.test.ts`（62 个真实网址，无网络；部分用模拟元数据）。

| | 准确率 |
|---|---|
| 旧 isBareDomain | 40/62 = 64.5% |
| 新：仅规则 | 61/62 = 98.4% |
| 新：规则 + 模拟元数据 | 62/62 = 100% |

注意：测试集与规则是一起写的，存在一定过拟合，真实数据准确率会低一些；AI 层未在测试中覆盖。

## 第 25 条：AI 对话上下文

- 设置：`aiContextTokens`（默认 32000，4000–1000000，环境变量 AI_CONTEXT_TOKENS），AI tab 一行「上下文窗口」。
- `src/lib/context.ts`（纯函数）：`estTokens`（CJK≈1 token/字，其他≈4 字符/token）、`historyBudget`（预算 − 系统提示 − 摘要 − 本条消息 − 预留 max(2000, 30%)）、`planContext`（从最新往回装，装不下的进 overflow；溢出时多折叠到 60% 防止下一轮又压缩）、`clipSummary`。
- 迁移 `20261207000000_v060_assistant_sessions`：AssistantSession {id,title,summary,summarizedUpTo(消息 id),createdAt,updatedAt}、AssistantMessage {id,sessionId,role,content,cards(JSON；用户消息带附件名时为 {cards,file}),createdAt}。
- `src/lib/assistant-sessions.ts`：会话增删查、`setCardState`、`contextFor`（摘要 + 最近若干轮；溢出部分用 AI 合并进滚动摘要，保留名称#id、偏好、待确认操作；AI 失败 = 直接截断）。助手回复带卡片说明行（结果 名称#id、确认卡片状态）给模型看。
- `/api/assistant`：管理员按 sessionId 从库里取历史（不再信任客户端 history），没有 sessionId 时新建（标题取首条消息前 30 字），回复带 sessionId/title/msgId；访客不变。
- `/api/assistant/confirm`：带 sessionId 时把卡片状态（done/cancelled/过期→cancelled）和执行结果写回会话。
- `/api/assistant/sessions`（GET 列表）、`/api/assistant/sessions/[id]`（GET 消息、DELETE）。

## 测试

- `next build`（含 typecheck）通过。
- 单测：`npx tsx tests/classify.test.ts`（62 个网址：旧 64.5% → 新仅规则 98.4%，规则+模拟元数据 100%）、`npx tsx tests/context.test.ts` 全部通过。
- e2e `work/pw/v060.mjs`（仓库外，mock AI :9301）：8 / 8 通过——上下文窗口设置（下限钳制 4000、AI tab 显示）、会话入库 + 刷新恢复 + 超预算触发滚动摘要且摘要发给模型、确认卡片刷新后仍可确认且状态持久、新对话 / 历史列表 / 切换 / 自定义确认删除、访客无会话（401）、右键「转为收藏」+ API 转回 + 访客 401、/api/add 自动分类 4 例、备份 v4 含会话。
- 回归 `v050.mjs`：12 / 12 通过（封面服务 :3302 需先启动）。
- 回归 `reg050.mjs`（1000 种子库 + 封面服务 + moto S3 :9200）：30 / 30 通过。第一次整跑时另一台测试实例在后台抓 300 个图标占满 CPU，⌘K / 分类跳转 / 添加 / 编辑删除 / 备用链接 5 步超时；停掉该实例、重新播种后这 5 步单独重跑全部通过。备份格式断言改为 v4 + 新增两个 data 键。

## 已知限制

- 分类器测试集与规则同时编写，有过拟合；AI 层没有自动化测试（mock 返回空对象时走规则倾向兜底）。
- 只在页面元数据里看 og:type / published_time / JSON-LD，不渲染 JS；抓不到页面时只靠规则（+AI）。
- 会话的待确认操作本身仍存在进程内存里（15 分钟有效）：刷新页面后可以继续确认；服务重启或超时后点确认会提示「已过期」，卡片标记为已取消。
- 附件导入的预览 token 不入库，历史里只保留文件名。
- 访客聊天仍是页面内存，不入库（按需求）。

## 如何继续

1. 推 main（快进到本分支树）→ 等 CI（含 smoke）→ API 打 tag v0.6.0 → 中文 Release → 检查 ghcr 0.6.0 / 0.6 / latest → 删除分支。
2. 更新演示实例：备份 nocta-live-data/nocta.db，装新 standalone 到 nocta-live-app（保留 .bak-v0.5.1），run-live.sh 重启 :3100，cloudflared 快速隧道。
