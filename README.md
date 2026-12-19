# 全局 Agent 总览 (`global-agent-monitor`) v0.2.0

Orca 右侧边栏插件（全栈监控版），在单一视图中跨主机实时监控本机与已配对远端 GPU 服务器的 Agent 运行进度条、步骤清单、Bot 任务卡、工具动态与自动化任务。

## v0.2.0 核心能力

- **精准状态语义**：
  - Agent 会话态拆分为 `运行中 (working)`、`待审批 (blocked)`、`等你回复 (waiting)`、`空闲待命 (idle)`（Host API 的 `done` 不再误标为「已完成」）、`历史会话 (history)`；
  - 一等 **Bot 任务卡（Bot Items）** 模型：采集全量 Bot（`Leeonn`、`Workerr`、`scientist` 等），真实区分 `等你决策 (needs_you)`、`进行中 (in_progress)`、`外部等待 (waiting)`、`待开始 (planned)` 与 `已结项 (done/cancelled)`。
- **真·进度条与执行监控**：
  - 在只读 `agent.tool.before` / `agent.tool.after` Hook 中自动解析主流步骤工具（Codex `update_plan`、Claude Code `TodoWrite` / `TaskCreate` / `TaskUpdate`、Antigravity `update_steps` 等），渲染原生 `<Progress value={percent} />`、高亮当前步骤，并用 `<Collapsible>` 折叠展示步骤清单（✅ / 🔄 / ⏳ / ⏭️ / ⛔）；
  - 无步骤清单的运行中 Agent 展示不确定 `<Progress />`、本轮工具步数分解（`读 X · 改 Y · 命令 Z`）以及静默超 3 分钟的「静默较久，建议查看」卡顿预警徽章；
  - 展示 `lastAsked` / `lastSaid` 最新进展摘要、未读徽章、消息数与 Token 计数。
- **跨主机统一总览**：
  - 并发、短超时（5s）、故障隔离地拉取本机与所有已配对远端环境（如 `h800-lck`、`h800-2-lck`、`b300-lck`）；单台离线/不可达（如 `baige-h100x2`）自动隔离提示，绝不阻塞其他主机；
  - 智能节流刷新（18s 后台增量刷新远端与 Bot Items；本地 Host 事件实时零延迟推送）。
- **重设计默认视图**：
  - 顶部 5 项核心概览：`运行中` / `需你处理` / `进行中任务` / `未读 / 空闲` / `自动化`；
  - 默认停在 `监控中` Tab（置顶需你处理 → 正在运行含进度条 → 进行中 Bot 任务卡 → 最近未读会话），并提供 `任务卡`、`全机 Agent`（支持按主机筛选与按项目分组）、`工具动态`、`历史与自动化` 5 个清晰视图；
  - 保持 6 项最小 Host API capabilities 不膨胀（`workspace:read`、`workspace:write`、`agent:read`、`agent:launch`、`automation:read`、`history:read`）。

## 本地验证与测试

```sh
orca plugin validate . --json
orca plugin test . --json
orca plugin check . --json
orca plugin inspect . --json
```
