import { defineCheck } from 'orca/testing'
import type { MonitorSnapshot, TaskDetailPayload } from './protocol'

const BASE_TIME = Date.now()

const monitoringProgressSnapshot: MonitorSnapshot = {
  updatedAt: BASE_TIME,
  cliUpdatedAt: BASE_TIME - 4_000,
  focusedWorkspaceId: 'ws-monitor',
  hosts: [
    { id: 'local', name: '本机', isLocal: true, reachable: true, error: null, agentCount: 2, workingCount: 1, projectCount: 2 },
    { id: 'env-remoteB', name: 'example-build', isLocal: false, reachable: true, error: null, agentCount: 1, workingCount: 0, projectCount: 2 },
    { id: 'env-remoteA', name: 'example-remote', isLocal: false, reachable: true, error: null, agentCount: 1, workingCount: 1, projectCount: 1 },
    { id: 'env-empty', name: 'example-empty', isLocal: false, reachable: true, error: null, agentCount: 0, workingCount: 0, projectCount: 0 },
    { id: 'env-offlineNode', name: 'example-offline', isLocal: false, reachable: false, error: '远端离线或不可达', agentCount: 0, workingCount: 0, projectCount: 0 }
  ],
  hostProjects: [
    {
      id: 'env-remoteB:repo-preview',
      repoId: 'repo-preview',
      displayName: 'exampleapp-preview',
      path: '/example/workspace/exampleapp-preview',
      kind: 'folder',
      hostId: 'env-remoteB',
      hostLabel: 'example-build',
      isRemote: true
    },
    {
      id: 'env-remoteB:repo-remoteB-dev',
      repoId: 'repo-remoteB-dev',
      displayName: 'remoteB-develop',
      path: '/example/remote/remoteB-develop',
      kind: 'folder',
      hostId: 'env-remoteB',
      hostLabel: 'example-build',
      isRemote: true
    },
    {
      id: 'env-remoteA:proj-demo',
      repoId: 'proj-demo',
      displayName: 'ExampleApp',
      path: '/example/dev/ExampleApp',
      kind: 'git',
      hostId: 'env-remoteA',
      hostLabel: 'example-remote',
      isRemote: true
    },
    {
      id: 'proj-monitor',
      repoId: 'proj-monitor',
      displayName: 'example-monitor',
      path: '/example/dev/example-monitor',
      kind: 'git',
      hostId: 'local',
      hostLabel: '本机',
      isRemote: false
    },
    {
      id: 'proj-local-demo',
      repoId: 'proj-local-demo',
      displayName: 'exampleapp',
      path: '/example/dev/exampleapp',
      kind: 'folder',
      hostId: 'local',
      hostLabel: '本机',
      isRemote: false
    }
  ],
  projects: [
    { id: 'env-remoteB:repo-remoteB-dev', name: 'remoteB-develop', kind: 'folder', hostId: 'env-remoteB', hostName: 'example-build', isRemote: true, hostIds: ['env-remoteB'], hostNames: ['example-build'], path: '/example/remote/remoteB-develop', hidden: false },
    { id: 'proj-monitor', name: 'example-monitor', kind: 'git', hostId: 'local', hostName: '本机', isRemote: false, hostIds: ['local'], hostNames: ['本机'], path: '/example/dev/example-monitor', hidden: false },
    { id: 'proj-local-demo', name: 'exampleapp', kind: 'folder', hostId: 'local', hostName: '本机', isRemote: false, hostIds: ['local'], hostNames: ['本机'], path: '/example/dev/exampleapp', hidden: false },
    { id: 'env-remoteB:repo-preview', name: 'exampleapp-preview', kind: 'folder', hostId: 'env-remoteB', hostName: 'example-build', isRemote: true, hostIds: ['env-remoteB'], hostNames: ['example-build'], path: '/example/workspace/exampleapp-preview', hidden: false },
    { id: 'env-remoteA:proj-demo', name: 'ExampleApp', kind: 'git', hostId: 'env-remoteA', hostName: 'example-remote', isRemote: true, hostIds: ['env-remoteA'], hostNames: ['example-remote'], path: '/example/dev/ExampleApp', hidden: false }
  ],
  workspaces: [
    {
      id: 'ws-monitor',
      kind: 'worktree',
      name: 'main',
      projectId: 'proj-monitor',
      projectName: 'example-monitor',
      path: '/example/dev/example-monitor',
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
      projectName: 'example-monitor',
      branch: 'main',
      pathShort: '~/example-monitor',
      hostId: 'local',
      hostName: '本机',
      isRemote: false,
      botName: null,
      terminalId: 'term-monitor',
      terminalHandle: 'term-monitor',
      terminalTitle: 'Antigravity · Example',
      paneKey: 'pane-1',
      sessionId: 'sess-v03',
      agent: 'antigravity',
      title: '升级示例应用至新版',
      taskTitle: '升级示例应用至新版',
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
      lastAsked: '升级示例应用，增加任务卡进度条、独立详情页和一键跳转对话/工作区',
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
      conversation: {
        sampledAt: BASE_TIME, partial: false, stale: false,
        agents: [{ id: 'review', title: '示例文档核对', status: 'in_progress', summary: '正在检查命令入口',
          startedAt: BASE_TIME - 45000, settledAt: null, updatedAt: BASE_TIME - 1000 }]
      },
      toolBreakdown: { read: 5, edit: 4, command: 3, other: 1, total: 13 }
    },
    {
      id: 'cli:env-remoteA:sess-remoteA-1',
      source: 'cli',
      workspaceId: 'wt-remoteA-staging',
      workspaceName: 'staging',
      workspaceKind: 'worktree',
      projectId: null,
      projectName: 'ExampleApp',
      branch: 'perf/example-parallel',
      pathShort: '~/remoteA-develop/ExampleApp',
      hostId: 'env-remoteA',
      hostName: 'example-remote',
      isRemote: true,
      botName: null,
      terminalId: null,
      terminalHandle: 'orca_session_id:sess-remoteA-1',
      terminalTitle: null,
      paneKey: 'pane-remoteA',
      sessionId: 'sess-remoteA-1',
      agent: 'codex',
      title: '批量导入性能测试',
      taskTitle: '批量导入性能测试',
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
      lastAsked: '比较批量导入耗时',
      lastSaid: null,
      latestTool: {
        tool: 'Bash',
        status: 'running',
        inputSummary: 'command=pytest tests/example_import.py',
        durationMs: null,
        startedAt: BASE_TIME - 240_000
      },
      progress: null,
      toolBreakdown: { read: 4, edit: 2, command: 5, other: 0, total: 11 }
    },
    {
      id: 'cli:local:sess-helperbot-unread',
      source: 'cli',
      workspaceId: 'folder:helperbot',
      workspaceName: 'HelperBot',
      workspaceKind: 'folder',
      projectId: null,
      projectName: 'Bots',
      branch: null,
      pathShort: '~/.orca/bots/helperbot',
      hostId: 'local',
      hostName: '本机',
      isRemote: false,
      botName: 'HelperBot',
      terminalId: null,
      terminalHandle: 'orca_session_id:sess-helperbot-unread',
      terminalTitle: null,
      paneKey: 'pane-w1',
      sessionId: 'sess-helperbot-unread',
      agent: 'antigravity',
      title: '两种示例配置对比',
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
      lastAsked: '对比两种示例配置的关键参数',
      lastSaid: '已列出两种示例配置的差异。',
      latestTool: null,
      progress: null,
      toolBreakdown: null
    },
    {
      id: 'cli:env-remoteB:sess-preview-idle',
      source: 'cli',
      workspaceId: 'repo-preview::/example/workspace/exampleapp-preview',
      workspaceName: 'exampleapp-preview',
      workspaceKind: 'worktree',
      projectId: 'env-remoteB:repo-preview',
      projectName: 'exampleapp-preview',
      branch: null,
      pathShort: '/example/workspace/exampleapp-preview',
      hostId: 'env-remoteB',
      hostName: 'example-build',
      isRemote: true,
      botName: null,
      terminalId: null,
      terminalHandle: 'orca_session_id:00000000-0000-4000-8000-000000000024',
      terminalTitle: null,
      paneKey: 'pane-remoteB',
      sessionId: '00000000-0000-4000-8000-000000000024',
      agent: 'antigravity',
      title: '核对示例项目部署文档',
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
      lastAsked: '怎样为报表启用分页功能？',
      lastSaid: '打开报表设置，启用分页并保存。',
      latestTool: null,
      progress: null,
      toolBreakdown: null
    }
  ],
  botItems: [
    {
      uid: 'item-100',
      number: 100,
      botId: 'bot-examplebot',
      botName: 'ExampleBot',
      title: '升级示例应用并增加导航',
      status: 'in_progress',
      description: '为任务卡补齐 4 级进度条、独立详情页，并支持一键跳转对话与打开工作区。',
      doneMeans: '完成进度条、独立详情页、跳转对话与打开工作区，并通过全部自动化校验。',
      question: null,
      waitReason: null,
      chatId: '00000000-0000-4000-8000-000000000022',
      chatHandle: 'orca_session_id:00000000-0000-4000-8000-000000000022',
      chatTitle: 'Compare Example API Versions',
      workspaceId: 'ws-monitor',
      workspaceName: 'main',
      workspaceHostId: 'local',
      workspaceHostName: '本机',
      workspaceIsRemote: false,
      workspacePath: '~/example-monitor',
      dispatchCount: 2,
      activeDispatchCount: 1,
      links: [
        {
          kind: 'dispatch',
          ref: 'ctx_example',
          title: '实现 示例进度条与详情页',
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
      botId: 'bot-helperbot',
      botName: 'HelperBot',
      title: '开发示例导出工具并验证结果',
      status: 'waiting',
      doneMeans: '比对导出文件大小与耗时',
      question: null,
      waitReason: '等待远端示例测试返回结果',
      chatId: '00000000-0000-4000-8000-000000000020',
      chatHandle: 'orca_session_id:00000000-0000-4000-8000-000000000020',
      chatTitle: 'example-export 巡检',
      workspaceId: 'wt-remoteA-staging',
      workspaceName: 'staging',
      workspaceHostId: 'env-remoteA',
      workspaceHostName: 'example-remote',
      workspaceIsRemote: true,
      workspaceTerminalHandle: 'orca_session_id:sess-remoteA-1',
      dispatchCount: 2,
      activeDispatchCount: 1,
      links: [
        { kind: 'dispatch', ref: 'ctx_b1', title: '导出内容核对', state: 'completed', agent: 'codex' },
        { kind: 'dispatch', ref: 'ctx_b2', title: '导出性能测试', state: 'working', agent: 'codex' }
      ],
      progress: {
        mode: 'steps',
        source: 'dispatches',
        sourceLabel: '关联执行',
        percent: 50,
        completedCount: 1,
        totalCount: 2,
        label: '关联执行 1/2 完成 (50%)',
        summary: '执行中：[codex] 导出性能测试 · 1/2 项',
        currentStepTitle: '[codex] 导出性能测试',
        steps: [
          { id: 'ctx_b1', title: '[codex] 导出内容核对', status: 'completed' },
          { id: 'ctx_b2', title: '[codex] 导出性能测试', status: 'in_progress' }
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
      botId: 'bot-examplebot',
      botName: 'ExampleBot',
      title: '交付 示例修复版本',
      status: 'done',
      doneMeans: '全部回归测试通过并更新至主分支',
      question: null,
      waitReason: null,
      chatId: '00000000-0000-4000-8000-000000000022',
      chatHandle: 'orca_session_id:00000000-0000-4000-8000-000000000022',
      chatTitle: 'Compare Example API Versions',
      workspaceId: 'folder:examplebot',
      workspaceName: 'ExampleBot',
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
      botId: 'bot-examplebot',
      botName: 'ExampleBot',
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
    '根据用户试用反馈，在每张任务卡上展示真实进度条与代办清单，并为每个任务提供独立详情页，同时支持直接跳转对话与打开工作区。',
  fullDoneMeans:
    '在 /example/projects/example-monitor 完成示例升级并通过 validate/test/check 全量校验。',
  fullQuestion: null,
  questionOptions: [],
  fullWaitReason: null,
  fullCloseNote: null,
  events: [
    {
      id: 'e690',
      kind: 'commented',
      actorKind: 'bot',
      actorName: 'ExampleBot',
      summary: '进展备注',
      body: '已纳入补充需求：支持从监控页和任务卡一键跳转具体对话及打开对应工作区。',
      at: BASE_TIME - 15_000
    },
    {
      id: 'e687',
      kind: 'status',
      actorKind: 'bot',
      actorName: 'ExampleBot',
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
      actorName: 'ExampleBot',
      summary: '关联对象：dispatch:ctx_example',
      body: null,
      at: BASE_TIME - 125_000
    },
    {
      id: 'e685',
      kind: 'made',
      actorKind: 'bot',
      actorName: 'ExampleBot',
      summary: '创建任务卡',
      body: '完成示例升级（任务卡进度条 + 独立详情页 + 重连去重）。',
      at: BASE_TIME - 600_000
    }
  ],
  linkedAgents: [
    {
      id: 'terminal:term-monitor',
      title: '升级示例应用至新版',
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
      projectName: 'example-monitor',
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
      projectName: 'example-monitor',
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
      botId: 'bot-examplebot',
      botName: 'ExampleBot',
      title: '确认是否启用新版报表',
      status: 'needs_you',
      doneMeans: '用户确认质量/延迟权衡方案后推进合入',
      question: '新报表已通过验证，是否批准上线？',
      questionOptions: ['批准上线新版', '保留旧版并继续调优'],
      waitReason: null,
      chatId: '00000000-0000-4000-8000-000000000022',
      chatHandle: 'orca_session_id:00000000-0000-4000-8000-000000000022',
      chatTitle: 'Home',
      workspaceId: 'folder:examplebot',
      workspaceName: 'ExampleBot',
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
      projectName: 'example-monitor',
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
      projectName: 'example-monitor',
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
      projectName: 'example-monitor',
      terminalId: 'term-monitor',
      tool: 'Bash',
      inputSummary: 'command=curl -H "Authorization: Bearer [已脱敏]" https://staging.example.com',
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
    { ...monitoringProgressSnapshot.tasks[0], title: '示例项目 · 任务跟踪',
      tracking: { key: 'local:monitor', question: '', status: 'tracked', manualPin: false } },
    ...[
      ['Example Library Integration', '待定首批接入', '已通过测试，待选择示例数据', 85],
      ['报表处理基线', '对照测试', '已采集首轮数据，待比较内存占用', 65],
      ['上线验收', '接口联调', '健康检查通过，待跑真实请求', 70],
      ['示例数据核对', '准备数据', '已对齐样本格式，待确认划分', 30],
      ['性能回归', '整理结果', '已复跑一轮，待汇总', 80]
    ].map(([title, stage, summary, percent], index) => ({
      ...monitoringProgressSnapshot.tasks[0], id: 'preview-' + index, sessionId: 'preview-' + index,
      terminalHandle: null, terminalId: null, workspaceName: 'develop', hostId: 'env-remoteA', hostName: 'example-remote',
      isRemote: true, projectName: 'remoteA-develop', state: 'idle' as const, progress: null, title: String(title),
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
          botName: 'ExampleBot',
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
