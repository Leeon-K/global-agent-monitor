# 全局 Agent 总览 (`global-agent-monitor`) v0.3.1

Orca 右侧边栏插件（全栈监控版），在单一视图中跨主机实时监控本机与已配对远端 GPU 服务器的全部项目与近期对话、Agent 运行进度条、Bot 任务卡进度与代办清单、独立任务详情页、一键跳转对话与打开工作区、工具动态与自动化任务。

## v0.3.1 核心升级

- **跨主机全量项目采集（`orca repo list` + `orca worktree ps` 并发采集）**：
  - 对本机及所有已配对在线开发机同步采集项目清单与工作区对话（独立超时与单机容错，离线主机绝不阻塞其他主机）；
  - 顶部「全部项目」下拉框 100% 覆盖本机与所有在线开发机的全部项目（含暂无对话的新项目，如 `b300-develop`、`roboserve-noca-8700` 等），并与「全部主机」下拉联动筛选。
- **「监控中」首屏新增「各主机项目与最近对话」全量分组区**：
  - 保持顶部高优区域（`需你处理` / `正在运行` / `进行中的 Bot 任务卡`）不变，紧接其下按主机分组展示项目与完整近期对话（含 `idle` 空闲对话，不再漏掉开发机上的空闲会话）；
  - 有项目或对话的远端开发机排在前面、其次本机，0 项目 0 对话的在线空主机折叠为单行紧凑提示；
  - 单项目对话超过 8 条时默认展示最近 6 条、其余收起在「展开其余 N 条」折叠区；0 对话项目清晰标出路径与「暂无对话」；每条对话均提供一键「跳转对话」。

## v0.3.0 核心升级

- **任务卡 4 级真·进度条与代办步骤清单**（绝不伪造步骤，明确标注来源）：
  1. **Agent 实时代办（`agent-todo`）**：将只读 Hook 捕获的 `update_steps` / `update_plan` / `TodoWrite` / `TaskCreate` / `TaskUpdate` 清单缓存在 Worker 内存中（单轮结束后仍保留最近一次清单），按关联会话/工作区/dispatch 精准匹配到对应 Bot 任务卡；
  2. **任务清单（`item-checklist`）**：自动解析任务描述、验收标准、进展备注及汇报正文中的 Markdown checklist（`- [x]` / `- [ ]`）；
  3. **关联执行（`dispatches`）**：聚合多个非停止状态的关联 worker/dispatch 计算执行进度（排除已停止的重试旧 dispatch）；
  4. **阶段状态兜底（`phase`）**：`done` 100%、`needs_you` 85%、`waiting` 50%、`in_progress` 流动进度条（附带活跃工具名）、`planned` 0%、`cancelled` 明确标注已取消不画误导性完成条。
- **每个任务的独立详情页（面板内主从切换）**：
  - 点击任意任务卡「查看详情」进入独立详情页，点击「← 返回总览」回到原 Tab 列表；
  - 完整呈现进度总览与代办项清单、待决策问题与选项 / 外部等待原因 / 结项说明、不截断的验收标准与描述、关联活跃 Agent、关联执行记录与可折叠汇报全文、PR/自动化/URL 链接、相关实时工具动态以及最新优先的完整进展时间线。
- **监控页与任务卡一键跳转对话 & 打开工作区**：
  - 本地会话优先调用 Host API `terminal.focus`，未命中或为结构化对话（`orca_session_id:...`）时自动回退 `orca terminal switch --terminal <handle>`，最后兜底 `workspace.open`；
  - 远端主机对话通过 `orca terminal switch --environment <env> --terminal <handle>` 直接切到对应远端对话标签页；
  - Bot 任务卡支持「查看详情」「打开工作区」「跳转对话」三项独立操作，工作区优先解析关联项目 worktree，无项目 worktree 时回退至所属 Bot 本地目录工作区。
- **重连双 Session 去重**：温和融合同一主机 + 同规范化工作区路径 + 同 Agent + 同非空标题的重复 `working` 条目，保留最完整工具/消息/Token 指标，同时保持 6 项最小 capabilities 不变。

## 本地验证与测试

```sh
orca plugin validate . --json
orca plugin test . --json
orca plugin check . --json
orca plugin inspect . --json
```
