import { defineCheck } from 'orca/testing'
import type { MonitorSnapshot, TaskDetailPayload } from './protocol'

const BASE_TIME = Date.now()

const monitoringProgressSnapshot: MonitorSnapshot = {
  updatedAt: BASE_TIME,
  cliUpdatedAt: BASE_TIME - 4_000,
  focusedWorkspaceId: 'ws-monitor',
  hosts: [
    { id: 'local', name: '本机', isLocal: true, reachable: true, error: null, agentCount: 2, workingCount: 1, projectCount: 2 },
    { id: 'env-b300', name: 'b300-lck', isLocal: false, reachable: true, error: null, agentCount: 1, workingCount: 0, projectCount: 2 },
    { id: 'env-h800', name: 'h800-lck', isLocal: false, reachable: true, error: null, agentCount: 1, workingCount: 1, projectCount: 1 },
    { id: 'env-empty', name: 'baidu-infra-h800-00', isLocal: false, reachable: true, error: null, agentCount: 0, workingCount: 0, projectCount: 0 },
    { id: 'env-baige', name: 'baige-h100x2', isLocal: false, reachable: false, error: '远端离线或不可达', agentCount: 0, workingCount: 0, projectCount: 0 }
  ],
  hostProjects: [
    {
      id: 'env-b300:repo-noca',
      repoId: 'repo-noca',
      displayName: 'roboserve-noca-8700',
      path: '/root/workspace/roboserve-noca-8700',
      kind: 'folder',
      hostId: 'env-b300',
      hostLabel: 'b300-lck',
      isRemote: true
    },
    {
      id: 'env-b300:repo-b300-dev',
      repoId: 'repo-b300-dev',
      displayName: 'b300-develop',
      path: '/home/lichangkang/b300-develop',
      kind: 'folder',
      hostId: 'env-b300',
      hostLabel: 'b300-lck',
      isRemote: true
    },
    {
      id: 'env-h800:proj-robo',
      repoId: 'proj-robo',
      displayName: 'RoboServe',
      path: '/home/dev/RoboServe',
      kind: 'git',
      hostId: 'env-h800',
      hostLabel: 'h800-lck',
      isRemote: true
    },
    {
      id: 'proj-monitor',
      repoId: 'proj-monitor',
      displayName: 'global-agent-monitor',
      path: '/Users/dev/global-agent-monitor',
      kind: 'git',
      hostId: 'local',
      hostLabel: '本机',
      isRemote: false
    },
    {
      id: 'proj-local-robo',
      repoId: 'proj-local-robo',
      displayName: 'roboserve',
      path: '/Users/dev/roboserve',
      kind: 'folder',
      hostId: 'local',
      hostLabel: '本机',
      isRemote: false
    }
  ],
  projects: [
    { id: 'env-b300:repo-b300-dev', name: 'b300-develop', kind: 'folder', hostId: 'env-b300', hostName: 'b300-lck', isRemote: true, hostIds: ['env-b300'], hostNames: ['b300-lck'], path: '/home/lichangkang/b300-develop', hidden: false },
    { id: 'proj-monitor', name: 'global-agent-monitor', kind: 'git', hostId: 'local', hostName: '本机', isRemote: false, hostIds: ['local'], hostNames: ['本机'], path: '/Users/dev/global-agent-monitor', hidden: false },
    { id: 'proj-local-robo', name: 'roboserve', kind: 'folder', hostId: 'local', hostName: '本机', isRemote: false, hostIds: ['local'], hostNames: ['本机'], path: '/Users/dev/roboserve', hidden: false },
    { id: 'env-b300:repo-noca', name: 'roboserve-noca-8700', kind: 'folder', hostId: 'env-b300', hostName: 'b300-lck', isRemote: true, hostIds: ['env-b300'], hostNames: ['b300-lck'], path: '/root/workspace/roboserve-noca-8700', hidden: false },
    { id: 'env-h800:proj-robo', name: 'RoboServe', kind: 'git', hostId: 'env-h800', hostName: 'h800-lck', isRemote: true, hostIds: ['env-h800'], hostNames: ['h800-lck'], path: '/home/dev/RoboServe', hidden: false }
  ],
  workspaces: [
    {
      id: 'ws-monitor',
      kind: 'worktree',
      name: 'main',
      projectId: 'proj-monitor',
      projectName: 'global-agent-monitor',
      path: '/Users/dev/global-agent-monitor',
      branch: 'main',
      hostId: 'local',
      focused: true,
      terminalCount: 1,
      statusState: 'working',
      unread: false,
      lastActivityAt: BASE_TIME - 5_000
    }
  ],
  tasks: [
    {
      id: 'terminal:term-monitor',
      source: 'agent',
      workspaceId: 'ws-monitor',
      workspaceName: 'main',
      workspaceKind: 'worktree',
      projectId: 'proj-monitor',
      projectName: 'global-agent-monitor',
      branch: 'main',
      pathShort: '~/global-agent-monitor',
      hostId: 'local',
      hostName: '本机',
      isRemote: false,
      botName: null,
      terminalId: 'term-monitor',
      terminalHandle: 'term-monitor',
      terminalTitle: 'Antigravity · v0.3',
      paneKey: 'pane-1',
      sessionId: 'sess-v03',
      agent: 'antigravity',
      title: '升级全局 Agent 总览至 v0.3',
      taskTitle: '升级全局 Agent 总览至 v0.3',
      state: 'working',
      outcome: null,
      startedAt: BASE_TIME - 120_000,
      updatedAt: BASE_TIME - 5_000,
      lastEventAt: BASE_TIME - 5_000,
      silentMs: 5_000,
      stalled: false,
      focused: true,
      unread: false,
      canFocus: true,
      canResume: false,
      messageCount: 16,
      totalTokens: 32_500,
      lastAsked: '升级插件至 v0.3，增加任务卡进度条、独立详情页和一键跳转对话/工作区',
      lastSaid: null,
      latestTool: {
        tool: 'edit_file',
        status: 'running',
        inputSummary: 'path=src/panel.tsx',
        durationMs: null,
        startedAt: BASE_TIME - 3_000
      },
      progress: {
        sourceTool: 'update_steps',
        completedCount: 3,
        totalCount: 5,
        percent: 60,
        currentStepTitle: '实现独立任务详情页与跳转按钮',
        steps: [
          { title: '实测 bot item show JSON 结构', status: 'completed' },
          { title: '实现 4 级任务卡进度计算器', status: 'completed' },
          { title: '接入对话与工作区直达跳转', status: 'completed' },
          { title: '实现独立任务详情页与跳转按钮', status: 'in_progress' },
          { title: '完成单测与 check/validate 全量验证', status: 'pending' }
        ],
        updatedAt: BASE_TIME - 5_000
      },
      toolBreakdown: { read: 5, edit: 4, command: 3, other: 1, total: 13 }
    },
    {
      id: 'cli:env-h800:sess-h800-1',
      source: 'cli',
      workspaceId: 'wt-h800-staging',
      workspaceName: 'staging',
      workspaceKind: 'worktree',
      projectId: null,
      projectName: 'RoboServe',
      branch: 'perf/h3-parallel',
      pathShort: '~/h800-develop/RoboServe',
      hostId: 'env-h800',
      hostName: 'h800-lck',
      isRemote: true,
      botName: null,
      terminalId: null,
      terminalHandle: 'orca_session_id:sess-h800-1',
      terminalTitle: null,
      paneKey: 'pane-h800',
      sessionId: 'sess-h800-1',
      agent: 'codex',
      title: '双 H800 并行权重加载压测',
      taskTitle: '双 H800 并行权重加载压测',
      state: 'working',
      outcome: null,
      startedAt: BASE_TIME - 420_000,
      updatedAt: BASE_TIME - 240_000,
      lastEventAt: BASE_TIME - 240_000,
      silentMs: 240_000,
      stalled: true,
      focused: false,
      unread: false,
      canFocus: true,
      canResume: false,
      messageCount: null,
      totalTokens: null,
      lastAsked: '对比 2xH800 并行权重加载 P50 / P95 耗时',
      lastSaid: null,
      latestTool: {
        tool: 'Bash',
        status: 'running',
        inputSummary: 'command=pytest tests/bench_parallel_load.py',
        durationMs: null,
        startedAt: BASE_TIME - 240_000
      },
      progress: null,
      toolBreakdown: { read: 4, edit: 2, command: 5, other: 0, total: 11 }
    },
    {
      id: 'cli:local:sess-workerr-unread',
      source: 'cli',
      workspaceId: 'folder:workerr',
      workspaceName: 'Workerr',
      workspaceKind: 'folder',
      projectId: null,
      projectName: 'Bots',
      branch: null,
      pathShort: '~/.orca/bots/workerr',
      hostId: 'local',
      hostName: '本机',
      isRemote: false,
      botName: 'Workerr',
      terminalId: null,
      terminalHandle: 'orca_session_id:sess-workerr-unread',
      terminalTitle: null,
      paneKey: 'pane-w1',
      sessionId: 'sess-workerr-unread',
      agent: 'antigravity',
      title: 'B300 与 B30Z 架构参数对比',
      taskTitle: null,
      state: 'idle',
      outcome: 'success',
      startedAt: BASE_TIME - 900_000,
      updatedAt: BASE_TIME - 60_000,
      lastEventAt: null,
      silentMs: null,
      stalled: false,
      focused: false,
      unread: true,
      canFocus: true,
      canResume: false,
      messageCount: 8,
      totalTokens: 12_400,
      lastAsked: '对比 B30Z 和 B300 还有其他 Blackwell 架构卡的关键参数',
      lastSaid: '已完成参数对比表，B30Z 对应内部别名，关键带宽与 FP4 算力指标已列出。',
      latestTool: null,
      progress: null,
      toolBreakdown: null
    },
    {
      id: 'cli:env-b300:sess-noca-idle',
      source: 'cli',
      workspaceId: 'repo-noca::/root/workspace/roboserve-noca-8700',
      workspaceName: 'roboserve-noca-8700',
      workspaceKind: 'worktree',
      projectId: 'env-b300:repo-noca',
      projectName: 'roboserve-noca-8700',
      branch: null,
      pathShort: '/root/workspace/roboserve-noca-8700',
      hostId: 'env-b300',
      hostName: 'b300-lck',
      isRemote: true,
      botName: null,
      terminalId: null,
      terminalHandle: 'orca_session_id:8821ea77-253d-4a2d-8508-a701a624f611',
      terminalTitle: null,
      paneKey: 'pane-b300',
      sessionId: '8821ea77-253d-4a2d-8508-a701a624f611',
      agent: 'antigravity',
      title: '核对 B300 8772 部署与算法文档对齐',
      taskTitle: null,
      state: 'idle',
      outcome: 'success',
      startedAt: BASE_TIME - 600_000,
      updatedAt: BASE_TIME - 30_000,
      lastEventAt: null,
      silentMs: null,
      stalled: false,
      focused: false,
      unread: false,
      canFocus: true,
      canResume: false,
      messageCount: null,
      totalTokens: null,
      lastAsked: '怎么training free的只跑4步去噪？',
      lastSaid: '因为使用连续时间 Flow Matching，推理时可直接将 ODE 步数改小到 4 步。',
      latestTool: null,
      progress: null,
      toolBreakdown: null
    }
  ],
  botItems: [
    {
      uid: 'item-100',
      number: 100,
      botId: 'bot-leeonn',
      botName: 'Leeonn',
      title: '升级「全局 Agent 总览」插件至 v0.3（进度条+详情页+直达跳转）',
      status: 'in_progress',
      description: '为任务卡补齐 4 级进度条、独立详情页，并支持一键跳转对话与打开工作区。',
      doneMeans: '完成进度条、独立详情页、跳转对话与打开工作区，并通过全部自动化校验。',
      question: null,
      waitReason: null,
      chatId: '47cce41b-f94a-42da-9e66-2ab68a81691a',
      chatHandle: 'orca_session_id:47cce41b-f94a-42da-9e66-2ab68a81691a',
      chatTitle: 'Compare Deepseek Harness And Orca',
      workspaceId: 'ws-monitor',
      workspaceName: 'main',
      workspaceHostId: 'local',
      workspaceHostName: '本机',
      workspaceIsRemote: false,
      workspacePath: '~/global-agent-monitor',
      dispatchCount: 2,
      activeDispatchCount: 1,
      links: [
        {
          kind: 'dispatch',
          ref: 'ctx_87707614cd10',
          title: '实现 v0.3.0 进度条与详情页',
          state: 'working',
          agent: 'antigravity',
          startedAt: BASE_TIME - 120_000
        },
        {
          kind: 'dispatch',
          ref: 'ctx_old_retry',
          title: '早期草案调研',
          state: 'completed',
          agent: 'codex',
          startedAt: BASE_TIME - 600_000,
          settledAt: BASE_TIME - 400_000,
          reportSubject: '已完成 bot item show 字段核对',
          reportBody: '已实测 orca bot item show 与 orca terminal switch 的真实 JSON 返回格式。'
        }
      ],
      progress: {
        mode: 'steps',
        source: 'agent-todo',
        sourceLabel: 'Agent 实时代办',
        percent: 60,
        completedCount: 3,
        totalCount: 5,
        label: '已完成 3/5 步 (60%)',
        summary: '当前步骤：实现独立任务详情页与跳转按钮 · 3/5 步',
        currentStepTitle: '实现独立任务详情页与跳转按钮',
        steps: [
          { title: '实测 bot item show JSON 结构', status: 'completed' },
          { title: '实现 4 级任务卡进度计算器', status: 'completed' },
          { title: '接入对话与工作区直达跳转', status: 'completed' },
          { title: '实现独立任务详情页与跳转按钮', status: 'in_progress' },
          { title: '完成单测与 check/validate 全量验证', status: 'pending' }
        ],
        updatedAt: BASE_TIME - 5_000
      },
      updatedAt: BASE_TIME - 5_000,
      createdAt: BASE_TIME - 600_000,
      closedAt: null
    },
    {
      uid: 'item-93',
      number: 93,
      botId: 'bot-workerr',
      botName: 'Workerr',
      title: '开发 exp1-fk50-s8700-ema 推理引擎并测 PyTorch 基线',
      status: 'waiting',
      doneMeans: '保留逐位等价的无损基线并对照独立有损分支的延迟与误差',
      question: null,
      waitReason: '等待远端 GPU 巡检任务回传最新 benchmark 结果',
      chatId: '35508877-62bb-4a3d-b70e-b6f1c5b6fd74',
      chatHandle: 'orca_session_id:35508877-62bb-4a3d-b70e-b6f1c5b6fd74',
      chatTitle: 'auto-engine 巡检',
      workspaceId: 'wt-h800-staging',
      workspaceName: 'staging',
      workspaceHostId: 'env-h800',
      workspaceHostName: 'h800-lck',
      workspaceIsRemote: true,
      workspaceTerminalHandle: 'orca_session_id:sess-h800-1',
      dispatchCount: 2,
      activeDispatchCount: 1,
      links: [
        { kind: 'dispatch', ref: 'ctx_b1', title: '无损基线对齐', state: 'completed', agent: 'codex' },
        { kind: 'dispatch', ref: 'ctx_b2', title: 'RGB 端到端压测', state: 'working', agent: 'codex' }
      ],
      progress: {
        mode: 'steps',
        source: 'dispatches',
        sourceLabel: '关联执行',
        percent: 50,
        completedCount: 1,
        totalCount: 2,
        label: '关联执行 1/2 完成 (50%)',
        summary: '执行中：[codex] RGB 端到端压测 · 1/2 项',
        currentStepTitle: '[codex] RGB 端到端压测',
        steps: [
          { id: 'ctx_b1', title: '[codex] 无损基线对齐', status: 'completed' },
          { id: 'ctx_b2', title: '[codex] RGB 端到端压测', status: 'in_progress' }
        ],
        updatedAt: BASE_TIME - 300_000
      },
      updatedAt: BASE_TIME - 300_000,
      createdAt: BASE_TIME - 3_600_000,
      closedAt: null
    },
    {
      uid: 'item-99',
      number: 99,
      botId: 'bot-leeonn',
      botName: 'Leeonn',
      title: '交付 v0.2.1 去重与状态修复版本',
      status: 'done',
      doneMeans: '全部回归测试通过并更新至主分支',
      question: null,
      waitReason: null,
      chatId: '47cce41b-f94a-42da-9e66-2ab68a81691a',
      chatHandle: 'orca_session_id:47cce41b-f94a-42da-9e66-2ab68a81691a',
      chatTitle: 'Compare Deepseek Harness And Orca',
      workspaceId: 'folder:leeonn',
      workspaceName: 'Leeonn',
      workspaceHostId: 'local',
      workspaceHostName: '本机',
      workspaceIsRemote: false,
      dispatchCount: 1,
      activeDispatchCount: 0,
      links: [],
      progress: {
        mode: 'phase',
        source: 'phase',
        sourceLabel: '阶段状态',
        percent: 100,
        completedCount: 1,
        totalCount: 1,
        label: '已结项 · 100%',
        summary: '已结项 · 验收完成',
        currentStepTitle: null,
        steps: [],
        updatedAt: BASE_TIME - 900_000
      },
      updatedAt: BASE_TIME - 900_000,
      createdAt: BASE_TIME - 1_800_000,
      closedAt: BASE_TIME - 900_000
    },
    {
      uid: 'item-95-cancel',
      number: 95,
      botId: 'bot-leeonn',
      botName: 'Leeonn',
      title: '已取消的旧版批量迁移方案',
      status: 'cancelled',
      doneMeans: null,
      question: null,
      waitReason: null,
      chatTitle: 'Home',
      dispatchCount: 0,
      activeDispatchCount: 0,
      links: [],
      progress: {
        mode: 'cancelled',
        source: 'phase',
        sourceLabel: '阶段状态',
        percent: null,
        completedCount: 0,
        totalCount: 0,
        label: '已取消',
        summary: '该任务已取消，不再推进',
        currentStepTitle: null,
        steps: [],
        updatedAt: BASE_TIME - 1_200_000
      },
      updatedAt: BASE_TIME - 1_200_000,
      createdAt: BASE_TIME - 2_400_000,
      closedAt: BASE_TIME - 1_200_000
    }
  ],
  toolActivities: [],
  automations: [],
  counts: {
    total: 4,
    working: 2,
    needsAttention: 0,
    agentAttention: 0,
    blocked: 0,
    waiting: 0,
    idle: 2,
    history: 0,
    unread: 1,
    unreadOrIdle: 2,
    activeBotItems: 2,
    botNeedsYou: 0,
    botInProgress: 1,
    botWaiting: 1,
    botPlanned: 0,
    botDone: 2,
    botTotal: 4,
    automations: 1,
    enabledAutomations: 1,
    toolsRunning: 1,
    toolsTotal: 1,
    offlineHosts: 1
  },
  degraded: [],
  capabilities: {
    canResume: true,
    canFocusWorkspace: true,
    canFocusTerminal: true,
    hasAutomations: true,
    hasSessions: true,
    hasCli: true
  }
}

const taskDetailSample: TaskDetailPayload = {
  ok: true,
  fromCache: false,
  fetchedAt: BASE_TIME,
  item: monitoringProgressSnapshot.botItems[0],
  fullDescription:
    '根据主人试用反馈，在每张任务卡上展示真实进度条与代办清单，并为每个任务提供独立详情页，同时支持直接跳转对话与打开工作区。',
  fullDoneMeans:
    '在 /Users/leeon/Desktop/coding/global-agent-monitor 完成 v0.3.0 升级并通过 validate/test/check 全量校验。',
  fullQuestion: null,
  questionOptions: [],
  fullWaitReason: null,
  fullCloseNote: null,
  events: [
    {
      id: 'e690',
      kind: 'commented',
      actorKind: 'bot',
      actorName: 'Leeonn',
      summary: '进展备注',
      body: '已纳入补充需求：支持从监控页和任务卡一键跳转具体对话及打开对应工作区。',
      at: BASE_TIME - 15_000
    },
    {
      id: 'e687',
      kind: 'status',
      actorKind: 'bot',
      actorName: 'Leeonn',
      summary: '状态变更：待开始 → 进行中',
      body: null,
      fromStatus: 'planned',
      toStatus: 'in_progress',
      at: BASE_TIME - 120_000
    },
    {
      id: 'e686',
      kind: 'linked',
      actorKind: 'bot',
      actorName: 'Leeonn',
      summary: '关联对象：dispatch:ctx_87707614cd10',
      body: null,
      at: BASE_TIME - 125_000
    },
    {
      id: 'e685',
      kind: 'made',
      actorKind: 'bot',
      actorName: 'Leeonn',
      summary: '创建任务卡',
      body: '完成 v0.3.0 升级（任务卡进度条 + 独立详情页 + 重连去重）。',
      at: BASE_TIME - 600_000
    }
  ],
  linkedAgents: [
    {
      id: 'terminal:term-monitor',
      title: '升级全局 Agent 总览至 v0.3',
      agent: 'antigravity',
      state: 'working',
      hostId: 'local',
      hostName: '本机',
      isRemote: false,
      workspaceId: 'ws-monitor',
      workspaceName: 'main',
      terminalId: 'term-monitor',
      terminalHandle: 'term-monitor',
      sessionId: 'sess-v03',
      canFocus: true,
      latestTool: {
        tool: 'edit_file',
        status: 'running',
        inputSummary: 'path=src/panel.tsx',
        durationMs: null,
        startedAt: BASE_TIME - 3_000
      },
      progress: monitoringProgressSnapshot.tasks[0].progress,
      updatedAt: BASE_TIME - 5_000
    }
  ],
  recentTools: [
    {
      id: 'call:detail-edit-1',
      callId: 'detail-edit-1',
      agent: 'antigravity',
      workspaceId: 'ws-monitor',
      workspaceName: 'main',
      projectName: 'global-agent-monitor',
      terminalId: 'term-monitor',
      tool: 'edit_file',
      inputSummary: 'path=src/panel.tsx',
      outputSummary: null,
      status: 'running',
      startedAt: BASE_TIME - 3_000,
      finishedAt: null,
      durationMs: null
    },
    {
      id: 'call:detail-test-2',
      callId: 'detail-test-2',
      agent: 'antigravity',
      workspaceId: 'ws-monitor',
      workspaceName: 'main',
      projectName: 'global-agent-monitor',
      terminalId: 'term-monitor',
      tool: 'run_command',
      inputSummary: 'command=orca plugin test . --json',
      outputSummary: 'ok=true',
      status: 'completed',
      startedAt: BASE_TIME - 40_000,
      finishedAt: BASE_TIME - 39_100,
      durationMs: 900
    }
  ]
}

const pendingAttentionSnapshot: MonitorSnapshot = {
  ...monitoringProgressSnapshot,
  tasks: [
    {
      ...monitoringProgressSnapshot.tasks[0],
      id: 'terminal:term-blocked',
      title: '等待审批：执行生产配置迁移',
      state: 'blocked',
      unread: true,
      progress: null
    }
  ],
  botItems: [
    {
      uid: 'item-decision-1',
      number: 101,
      botId: 'bot-leeonn',
      botName: 'Leeonn',
      title: '确认是否切换默认推理分支为 FP8 量化',
      status: 'needs_you',
      doneMeans: '主人确认质量/延迟权衡方案后推进合入',
      question: '当前 FP8 方案延迟降低 38%，视频 PSNR 下降 0.15dB，是否批准上线？',
      questionOptions: ['批准上线 FP8 分支', '保留 BF16 基线并继续调优'],
      waitReason: null,
      chatId: '47cce41b-f94a-42da-9e66-2ab68a81691a',
      chatHandle: 'orca_session_id:47cce41b-f94a-42da-9e66-2ab68a81691a',
      chatTitle: 'Home',
      workspaceId: 'folder:leeonn',
      workspaceName: 'Leeonn',
      workspaceHostId: 'local',
      workspaceHostName: '本机',
      workspaceIsRemote: false,
      dispatchCount: 1,
      activeDispatchCount: 0,
      links: [],
      progress: {
        mode: 'phase',
        source: 'phase',
        sourceLabel: '阶段状态',
        percent: 85,
        completedCount: 0,
        totalCount: 0,
        label: '待你拍板 · 85%',
        summary: '待你拍板 · 等待确认后收口',
        currentStepTitle: null,
        steps: [],
        updatedAt: BASE_TIME - 15_000
      },
      updatedAt: BASE_TIME - 15_000,
      createdAt: BASE_TIME - 120_000,
      closedAt: null
    }
  ],
  counts: {
    ...monitoringProgressSnapshot.counts,
    total: 1,
    working: 0,
    needsAttention: 2,
    agentAttention: 1,
    blocked: 1,
    waiting: 0,
    idle: 0,
    unread: 1,
    unreadOrIdle: 1,
    activeBotItems: 0,
    botNeedsYou: 1,
    botInProgress: 0,
    botWaiting: 0,
    botTotal: 1
  }
}

const toolTimelineSnapshot: MonitorSnapshot = {
  ...monitoringProgressSnapshot,
  tasks: [],
  botItems: [],
  toolActivities: [
    {
      id: 'call:running-1',
      callId: 'running-1',
      agent: 'claude',
      workspaceId: 'ws-monitor',
      workspaceName: 'main',
      projectName: 'global-agent-monitor',
      terminalId: 'term-monitor',
      tool: 'Bash',
      inputSummary: 'command=orca plugin test . --json',
      outputSummary: null,
      status: 'running',
      startedAt: BASE_TIME - 3_500,
      finishedAt: null,
      durationMs: null
    },
    {
      id: 'call:done-2',
      callId: 'done-2',
      agent: 'codex',
      workspaceId: 'ws-monitor',
      workspaceName: 'main',
      projectName: 'global-agent-monitor',
      terminalId: 'term-monitor',
      tool: 'update_plan',
      inputSummary: 'plan=[已完成 3/5 步]',
      outputSummary: 'ok=true',
      status: 'completed',
      startedAt: BASE_TIME - 28_000,
      finishedAt: BASE_TIME - 27_640,
      durationMs: 360
    },
    {
      id: 'call:err-3',
      callId: 'err-3',
      agent: 'claude',
      workspaceId: 'ws-monitor',
      workspaceName: 'main',
      projectName: 'global-agent-monitor',
      terminalId: 'term-monitor',
      tool: 'Bash',
      inputSummary: 'command=curl -H "Authorization: Bearer [已脱敏]" https://staging.local',
      outputSummary: 'error=connection refused',
      status: 'error',
      startedAt: BASE_TIME - 60_000,
      finishedAt: BASE_TIME - 58_700,
      durationMs: 1_300
    }
  ],
  counts: {
    ...monitoringProgressSnapshot.counts,
    total: 0,
    working: 0,
    idle: 0,
    unread: 0,
    unreadOrIdle: 0,
    activeBotItems: 0,
    botTotal: 0,
    toolsRunning: 1,
    toolsTotal: 3
  }
}

const emptySnapshot: MonitorSnapshot = {
  updatedAt: BASE_TIME,
  cliUpdatedAt: BASE_TIME,
  focusedWorkspaceId: null,
  hosts: [
    { id: 'local', name: '本机', isLocal: true, reachable: true, error: null, agentCount: 0, workingCount: 0, projectCount: 0 }
  ],
  hostProjects: [],
  projects: [],
  workspaces: [],
  tasks: [],
  botItems: [],
  toolActivities: [],
  automations: [],
  counts: {
    total: 0,
    working: 0,
    needsAttention: 0,
    agentAttention: 0,
    blocked: 0,
    waiting: 0,
    idle: 0,
    history: 0,
    unread: 0,
    unreadOrIdle: 0,
    activeBotItems: 0,
    botNeedsYou: 0,
    botInProgress: 0,
    botWaiting: 0,
    botPlanned: 0,
    botDone: 0,
    botTotal: 0,
    automations: 0,
    enabledAutomations: 0,
    toolsRunning: 0,
    toolsTotal: 0,
    offlineHosts: 0
  },
  degraded: [],
  capabilities: {
    canResume: true,
    canFocusWorkspace: true,
    canFocusTerminal: true,
    hasAutomations: true,
    hasSessions: true,
    hasCli: true
  }
}

const preview: MonitorSnapshot = {
  ...monitoringProgressSnapshot, botItems: [],
  counts: { ...monitoringProgressSnapshot.counts, working: 1, needsAttention: 0, agentAttention: 0, botNeedsYou: 0, activeBotItems: 0 },
  tasks: [
    { ...monitoringProgressSnapshot.tasks[0], title: '全局总览 · 任务进度与人工收尾',
      tracking: { key: 'local:monitor', question: '', status: 'tracked', manualPin: false } },
    ...[
      ['Roboserve Plugins Code Integration', '待定首批接入', '推理引擎已通过测试，待选择首批验证模型', 85],
      ['推理引擎基线', '对照测试', '已采集首轮数据，待比较显存峰值', 65],
      ['上线验收', '接口联调', '健康检查通过，待跑真实请求', 70],
      ['训练数据核对', '准备数据', '已对齐样本格式，待确认划分', 30],
      ['性能回归', '整理结果', '已复跑一轮，待汇总', 80]
    ].map(([title, stage, summary, percent], index) => ({
      ...monitoringProgressSnapshot.tasks[0], id: 'preview-' + index, sessionId: 'preview-' + index,
      terminalHandle: null, terminalId: null, workspaceName: 'develop', hostId: 'env-h800', hostName: 'h800-lck',
      isRemote: true, projectName: 'h800-develop', state: 'idle' as const, progress: null, title: String(title),
      updatedAt: BASE_TIME - 1800000 * (index + 1),
      tracking: { key: 'preview-' + index, status: 'tracked' as const, manualPin: false, question: '',
        estimate: { stage: String(stage), summary: String(summary), percent: Number(percent) } }
    }))
  ]
}

function previewRequests(sample: MonitorSnapshot) {
  return {
    'monitor.getSnapshot': () => sample,
    'monitor.setAI': ({ enabled }: { enabled: boolean }) => ({ ok: true, snapshot: { ...sample, aiEnabled: enabled } }),
    'monitor.track': ({ key, action }: { key: string; action: string }) => ({
      ok: true, snapshot: { ...sample, tasks: sample.tasks.map(t => t.tracking?.key !== key ? t : {
        ...t, tracking: { ...t.tracking, status: action === 'complete' ? 'completed' as const : 'tracked' as const }
      }) }
    })
  }
}

const previewDark: MonitorSnapshot = {
  ...preview, counts: { ...preview.counts, working: 12, needsAttention: 10, agentAttention: 10 },
  hosts: [...preview.hosts, ...Array.from({ length: 10 }, (_, index) => ({
    ...preview.hosts[0], id: 'extra-' + index, name: 'extra-' + index, isLocal: false
  }))],
  tasks: [
    ...Array.from({ length: 12 }, (_, index) => ({
      ...preview.tasks[0], id: 'job-' + index, sessionId: 'job-' + index,
      title: '运行任务 ' + (index + 1), stalled: index < 10,
      tracking: { ...preview.tasks[0].tracking!, key: 'job-' + index }
    })),
    ...preview.tasks.slice(1).map((t, i) => i > 1 ? t : { ...t,
      tracking: { ...t.tracking!, estimate: undefined, pending: i === 0, unavailable: i === 1 } })
  ]
}

export default defineCheck({
  progressPreview: { theme: 'light', requests: previewRequests(preview) },
  progressNarrowDark: { theme: 'dark', requests: previewRequests(previewDark) },
  monitoringWithProgressAndRemote: {
    theme: 'dark',
    requests: {
      'monitor.getSnapshot': () => monitoringProgressSnapshot
    }
  },
  monitoringMultiHostProjectsLight: {
    theme: 'light',
    requests: {
      'monitor.getSnapshot': () => ({
        ...monitoringProgressSnapshot,
        botItems: [],
        tasks: monitoringProgressSnapshot.tasks.filter((t) => t.state === 'idle'),
        counts: {
          ...monitoringProgressSnapshot.counts,
          working: 0,
          activeBotItems: 0,
          botTotal: 0
        }
      })
    }
  },
  taskCardsWithProgress: {
    theme: 'dark',
    persisted: {
      plugin: {
        'monitor.tab': 'tasks'
      }
    },
    requests: {
      'monitor.getSnapshot': () => monitoringProgressSnapshot
    }
  },
  taskDetailPage: {
    theme: 'dark',
    persisted: {
      plugin: {
        'monitor.tab': 'tasks',
        'monitor.selectedTask': {
          botName: 'Leeonn',
          number: 100,
          uid: 'item-100'
        }
      }
    },
    requests: {
      'monitor.getSnapshot': () => monitoringProgressSnapshot,
      'monitor.getTaskDetail': () => taskDetailSample
    }
  },
  pendingAttentionAlert: {
    theme: 'dark',
    requests: {
      'monitor.getSnapshot': () => pendingAttentionSnapshot
    }
  },
  allAgentsWithOfflineHost: {
    theme: 'light',
    persisted: {
      plugin: {
        'monitor.tab': 'agents'
      }
    },
    requests: {
      'monitor.getSnapshot': () => monitoringProgressSnapshot
    }
  },
  toolActivities: {
    theme: 'light',
    persisted: {
      plugin: {
        'monitor.tab': 'tools'
      }
    },
    requests: {
      'monitor.getSnapshot': () => toolTimelineSnapshot
    }
  },
  empty: {
    theme: 'dark',
    requests: {
      'monitor.getSnapshot': () => emptySnapshot
    }
  }
})
