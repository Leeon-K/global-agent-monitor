import { defineCheck } from 'orca/testing'
import type { MonitorSnapshot } from './protocol'

const BASE_TIME = Date.now()

const monitoringProgressSnapshot: MonitorSnapshot = {
  updatedAt: BASE_TIME,
  cliUpdatedAt: BASE_TIME - 4_000,
  focusedWorkspaceId: 'ws-monitor',
  hosts: [
    { id: 'local', name: '本机', isLocal: true, reachable: true, error: null, agentCount: 3, workingCount: 2 },
    { id: 'env-h800', name: 'h800-lck', isLocal: false, reachable: true, error: null, agentCount: 1, workingCount: 1 },
    { id: 'env-baige', name: 'baige-h100x2', isLocal: false, reachable: false, error: '远端离线或不可达', agentCount: 0, workingCount: 0 }
  ],
  projects: [
    { id: 'proj-monitor', name: 'global-agent-monitor', kind: 'git', hostId: 'local', path: '/Users/dev/global-agent-monitor', hidden: false },
    { id: 'proj-robo', name: 'RoboServe', kind: 'git', hostId: 'env-h800', path: '/home/dev/RoboServe', hidden: false }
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
      terminalTitle: 'Antigravity · v0.2',
      paneKey: 'pane-1',
      sessionId: 'sess-v02',
      agent: 'antigravity',
      title: '升级全局 Agent 总览至 v0.2',
      taskTitle: '升级全局 Agent 总览至 v0.2',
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
      lastAsked: '按方案 A 升级插件，增加进度条、跨主机和 Bot 任务卡',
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
        currentStepTitle: '重构右侧面板 UI 与进度条组件',
        steps: [
          { title: '实测 orca CLI JSON 结构', status: 'completed' },
          { title: '实现步骤工具解析器', status: 'completed' },
          { title: '实现跨主机并发采集模块', status: 'completed' },
          { title: '重构右侧面板 UI 与进度条组件', status: 'in_progress' },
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
    }
  ],
  botItems: [
    {
      uid: 'item-99',
      number: 99,
      botId: 'bot-leeonn',
      botName: 'Leeonn',
      title: '升级「全局 Agent 总览」插件至 v0.2',
      status: 'in_progress',
      doneMeans: '完成进度条、跨主机聚合与 Bot 任务卡升级并通过全部校验',
      question: null,
      waitReason: null,
      chatTitle: 'Compare Deepseek Harness And Orca',
      dispatchCount: 1,
      activeDispatchCount: 1,
      links: [{ kind: 'dispatch', ref: 'ctx_1', title: 'v0.2 升级', state: 'working', agent: 'antigravity' }],
      updatedAt: BASE_TIME - 10_000,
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
      chatTitle: 'auto-engine 巡检',
      dispatchCount: 2,
      activeDispatchCount: 1,
      links: [],
      updatedAt: BASE_TIME - 300_000,
      createdAt: BASE_TIME - 3_600_000,
      closedAt: null
    }
  ],
  toolActivities: [],
  automations: [],
  counts: {
    total: 3,
    working: 2,
    needsAttention: 0,
    agentAttention: 0,
    blocked: 0,
    waiting: 0,
    idle: 1,
    history: 0,
    unread: 1,
    unreadOrIdle: 1,
    activeBotItems: 2,
    botNeedsYou: 0,
    botInProgress: 1,
    botWaiting: 1,
    botPlanned: 0,
    botDone: 0,
    botTotal: 2,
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
      waitReason: null,
      chatTitle: 'Home',
      dispatchCount: 1,
      activeDispatchCount: 0,
      links: [],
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
    { id: 'local', name: '本机', isLocal: true, reachable: true, error: null, agentCount: 0, workingCount: 0 }
  ],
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

export default defineCheck({
  monitoringWithProgressAndRemote: {
    theme: 'dark',
    requests: {
      'monitor.getSnapshot': () => monitoringProgressSnapshot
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
