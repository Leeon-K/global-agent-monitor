# 全局 Agent 总览 (`global-agent-monitor`)

Orca 右侧边栏插件，用于在单一视图中实时监控全机多项目、Worktree / Folder、活跃 Agent、历史会话、工具调用动态与自动化任务。

## 主要功能

- **全局状态聚合**：通过 `project.list`、`workspace.list`、`workspace.readContext`、`agents.list`、`agent.listSessions`、`terminal.list`、`automation.list` 聚合全机状态，并对可选 Host API 进行 `orca.host.has(...)` 防御性检测与优雅降级。
- **实时事件驱动**：订阅 `agent.status.changed`、`workspace.created`、`workspace.removed`、`workspace.changed`，增量更新内存快照并推送给已打开面板，无需轮询。
- **只读工具调用观测**：通过 `agent.tool.before` / `agent.tool.after` Hook 以纯只读方式记录最近 50 条工具调用（绝不拦截或修改参数，自动脱敏敏感字段与截断长文本），并映射到对应 Agent 任务卡片。
- **右侧原生组件面板（全中文）**：
  - 顶部概览条：总计 / 运行中 / 待处理 / 已完成 / 自动化 + 一键刷新；
  - 视图切换：`全部`、`运行中`、`待处理`、`最近完成`、`工具动态`、`自动化`；
  - 待审批（`blocked`）/ 待回复（`waiting`）任务始终高亮置顶；
  - 支持关键词搜索、按项目筛选与按项目分组；
  - 一键跳转对应工作区与终端（`workspace.open` / `terminal.focus`），已结束且可恢复的会话支持一键「恢复会话」（`agent.resume`）。
- **状态栏摘要**：通过 `statusBar.update` 在底部状态栏实时显示待处理 / 运行中数量，点击状态栏项刷新状态并切换右侧栏。

## 本地验证与测试

```sh
orca plugin types .
orca plugin validate . --json
orca plugin test . --json
orca plugin check . --json
orca plugin inspect . --json
```
