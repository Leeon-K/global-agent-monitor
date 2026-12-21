import { afterEach, assert, mockHost, mount, test, type TestPanel } from 'orca/testing'
import * as panel from './panel'
import type { MonitorSnapshot, TaskDetailPayload } from './protocol'
import { joinUniqueMetaParts } from './utils'

const NOW = 1_760_000_000_000

let view: TestPanel | undefined
afterEach(async () => {
  if (view) {
    await view.unmount()
    view = undefined
  }
})

function sampleFullStackSnapshot(): MonitorSnapshot {
  return {
    updatedAt: NOW,
    cliUpdatedAt: NOW - 5_000,
    focusedWorkspaceId: 'ws-alpha',
    hosts: [
      { id: 'local', name: '本机', isLocal: true, reachable: true, error: null, agentCount: 3, workingCount: 1 },
      { id: 'env-h800', name: 'h800-lck', isLocal: false, reachable: true, error: null, agentCount: 1, workingCount: 1 },
      { id: 'env-baige', name: 'baige-h100x2', isLocal: false, reachable: false, error: '远端离线或不可达', agentCount: 0, workingCount: 0 }
    ],
    projects: [
      { id: 'p-alpha', name: 'Alpha Web', kind: 'git', hostId: 'local', path: '/Users/dev/alpha', hidden: false },
      { id: 'p-beta', name: 'Beta API', kind: 'git', hostId: 'local', path: '/Users/dev/beta', hidden: false }
    ],
    workspaces: [
      {
        id: 'ws-alpha',
        kind: 'worktree',
        name: 'alpha-feat',
        projectId: 'p-alpha',
        projectName: 'Alpha Web',
        path: '/Users/dev/alpha-wt/feat',
        branch: 'feat/dashboard',
        hostId: 'local',
        focused: true,
        terminalCount: 1,
        statusState: 'working',
        unread: false,
        lastActivityAt: NOW - 10_000
      }
    ],
    tasks: [
      {
        id: 'terminal:t-beta',
        source: 'agent',
        workspaceId: 'ws-beta',
        workspaceName: 'beta-hotfix',
        workspaceKind: 'worktree',
        projectId: 'p-beta',
        projectName: 'Beta API',
        branch: 'fix/sql',
        pathShort: '~/beta-wt/hotfix',
        hostId: 'local',
        hostName: '本机',
        isRemote: false,
        botName: null,
        terminalId: 't-beta',
        terminalTitle: 'Claude · Hotfix',
        paneKey: 'p1',
        sessionId: 'sess-beta',
        agent: 'claude',
        title: '等待审批执行 SQL 迁移',
        taskTitle: '等待审批执行 SQL 迁移',
        state: 'blocked',
        outcome: null,
        startedAt: NOW - 45_000,
        updatedAt: NOW - 5_000,
        lastEventAt: NOW - 5_000,
        silentMs: null,
        stalled: false,
        focused: false,
        unread: true,
        canFocus: true,
        canResume: false,
        messageCount: 6,
        totalTokens: 12_400,
        lastAsked: '检查并执行数据库迁移脚本',
        lastSaid: null,
        latestTool: {
          tool: 'Bash',
          status: 'running',
          inputSummary: 'command=psql -f migrate.sql',
          durationMs: null,
          startedAt: NOW - 4_000
        },
        progress: null,
        toolBreakdown: null
      },
      {
        id: 'terminal:t-alpha',
        source: 'agent',
        workspaceId: 'ws-alpha',
        workspaceName: 'alpha-feat',
        workspaceKind: 'worktree',
        projectId: 'p-alpha',
        projectName: 'Alpha Web',
        branch: 'feat/dashboard',
        pathShort: '~/alpha-wt/feat',
        hostId: 'local',
        hostName: '本机',
        isRemote: false,
        botName: null,
        terminalId: 'term_alpha',
        terminalTitle: 'Codex · UI',
        paneKey: 'p2',
        sessionId: 'sess-alpha',
        agent: 'codex',
        title: '重构任务总览组件',
        taskTitle: null,
        state: 'working',
        outcome: null,
        startedAt: NOW - 90_000,
        updatedAt: NOW - 10_000,
        lastEventAt: NOW - 10_000,
        silentMs: 10_000,
        stalled: false,
        focused: true,
        unread: false,
        canFocus: true,
        canResume: false,
        messageCount: 10,
        totalTokens: 19_000,
        lastAsked: '升级右侧监控面板并加上步骤进度条',
        lastSaid: null,
        latestTool: {
          tool: 'Edit',
          status: 'completed',
          inputSummary: 'path=src/panel.tsx',
          durationMs: 140,
          startedAt: NOW - 12_000
        },
        progress: {
          sourceTool: 'update_plan',
          completedCount: 3,
          totalCount: 5,
          percent: 60,
          currentStepTitle: '编写面板进度条与折叠步骤清单',
          steps: [
            { title: '实测 CLI JSON', status: 'completed' },
            { title: '实现步骤解析', status: 'completed' },
            { title: '接入跨主机采集', status: 'completed' },
            { title: '编写面板进度条与折叠步骤清单', status: 'in_progress' },
            { title: '验证并提交', status: 'pending' }
          ],
          updatedAt: NOW - 10_000
        },
        toolBreakdown: { read: 4, edit: 3, command: 2, other: 1, total: 10 }
      },
      {
        id: 'cli:env-h800:sess-remote',
        source: 'cli',
        workspaceId: 'wt-h800',
        workspaceName: 'staging',
        workspaceKind: 'worktree',
        projectId: null,
        projectName: 'RoboServe',
        branch: 'perf/h3',
        pathShort: '~/h800-develop/RoboServe',
        hostId: 'env-h800',
        hostName: 'h800-lck',
        isRemote: true,
        botName: null,
        terminalId: null,
        terminalTitle: null,
        paneKey: 'p-remote',
        sessionId: 'sess-remote',
        agent: 'antigravity',
        title: '双 H800 并行加载压测',
        taskTitle: '双 H800 并行加载压测',
        state: 'working',
        outcome: null,
        startedAt: NOW - 300_000,
        updatedAt: NOW - 240_000,
        lastEventAt: NOW - 240_000,
        silentMs: 240_000,
        stalled: true,
        focused: false,
        unread: false,
        canFocus: true,
        canResume: false,
        messageCount: null,
        totalTokens: null,
        lastAsked: '对比双 H800 权重并行加载耗时',
        lastSaid: null,
        latestTool: null,
        progress: null,
        toolBreakdown: { read: 2, edit: 1, command: 4, other: 0, total: 7 }
      },
      {
        id: 'cli:local:sess-idle-unread',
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
        paneKey: 'p-idle',
        sessionId: 'sess-idle-unread',
        agent: 'antigravity',
        title: 'B300 与 B30Z 架构参数对比',
        taskTitle: null,
        state: 'idle',
        outcome: 'success',
        startedAt: NOW - 400_000,
        updatedAt: NOW - 60_000,
        lastEventAt: null,
        silentMs: null,
        stalled: false,
        focused: false,
        unread: true,
        canFocus: true,
        canResume: false,
        messageCount: null,
        totalTokens: null,
        lastAsked: '对比 B300 与 B30Z 的关键参数',
        lastSaid: '已完成参数对比，FP4 算力与 HBM 带宽差异如下。',
        latestTool: null,
        progress: null,
        toolBreakdown: null
      },
      {
        id: 'session:sess-history',
        source: 'session',
        workspaceId: 'ws-alpha',
        workspaceName: 'alpha-feat',
        workspaceKind: 'worktree',
        projectId: 'p-alpha',
        projectName: 'Alpha Web',
        branch: 'feat/dashboard',
        pathShort: '~/alpha-wt/feat',
        hostId: 'local',
        hostName: '本机',
        isRemote: false,
        botName: null,
        terminalId: null,
        terminalTitle: null,
        paneKey: null,
        sessionId: 'sess-history',
        agent: 'claude',
        title: '历史性能优化排查会话',
        taskTitle: null,
        state: 'history',
        outcome: null,
        startedAt: NOW - 600_000,
        updatedAt: NOW - 180_000,
        lastEventAt: null,
        silentMs: null,
        stalled: false,
        focused: true,
        unread: false,
        canFocus: true,
        canResume: true,
        messageCount: 18,
        totalTokens: 12_400,
        lastAsked: null,
        lastSaid: null,
        latestTool: null,
        progress: null,
        toolBreakdown: null
      }
    ],
    botItems: [
      {
        uid: 'item-needs',
        number: 101,
        botId: 'b-leeonn',
        botName: 'Leeonn',
        title: '决策是否启用 FP8 默认分支',
        status: 'needs_you',
        doneMeans: '主人确认质量指标后上线',
        question: '延迟降低 38%，PSNR 降 0.1dB，是否批准？',
        waitReason: null,
        chatTitle: 'Home',
        dispatchCount: 1,
        activeDispatchCount: 0,
        links: [],
        updatedAt: NOW - 8_000,
        createdAt: NOW - 60_000,
        closedAt: null
      },
      {
        uid: 'item-prog',
        number: 99,
        botId: 'b-workerr',
        botName: 'Workerr',
        title: '开发 exp1-fk50 推理引擎',
        status: 'in_progress',
        doneMeans: '完成 PyTorch 基线与无损等价验证',
        question: null,
        waitReason: null,
        chatTitle: 'auto-engine',
        dispatchCount: 2,
        activeDispatchCount: 1,
        links: [],
        updatedAt: NOW - 30_000,
        createdAt: NOW - 120_000,
        closedAt: null
      },
      {
        uid: 'item-done',
        number: 98,
        botId: 'b-leeonn',
        botName: 'Leeonn',
        title: '交付 v0.1 插件',
        status: 'done',
        doneMeans: '通过 validate/test/check',
        question: null,
        waitReason: null,
        chatTitle: 'Home',
        dispatchCount: 1,
        activeDispatchCount: 0,
        links: [],
        updatedAt: NOW - 500_000,
        createdAt: NOW - 900_000,
        closedAt: NOW - 500_000
      }
    ],
    toolActivities: [
      {
        id: 'call:1',
        callId: '1',
        agent: 'claude',
        workspaceId: 'ws-beta',
        workspaceName: 'beta-hotfix',
        projectName: 'Beta API',
        terminalId: 't-beta',
        tool: 'Bash',
        inputSummary: 'command=psql -f migrate.sql',
        outputSummary: null,
        status: 'running',
        startedAt: NOW - 4_000,
        finishedAt: null,
        durationMs: null
      }
    ],
    automations: [
      {
        id: 'auto-1',
        name: '每日依赖安全扫描',
        agent: 'claude',
        promptPreview: '检查依赖漏洞并生成摘要报告',
        projectId: 'p-alpha',
        projectName: 'Alpha Web',
        workspaceId: 'ws-alpha',
        workspaceName: 'alpha-feat',
        workspaceMode: 'existing',
        schedule: '0 9 * * 1-5',
        timezone: 'Asia/Shanghai',
        enabled: true,
        nextRunAt: NOW + 7_200_000,
        lastRunAt: NOW - 86_400_000,
        createdByThisPlugin: false
      }
    ],
    counts: {
      total: 5,
      working: 2,
      needsAttention: 3,
      agentAttention: 2,
      blocked: 1,
      waiting: 0,
      idle: 1,
      history: 1,
      unread: 2,
      unreadOrIdle: 2,
      activeBotItems: 1,
      botNeedsYou: 1,
      botInProgress: 1,
      botWaiting: 0,
      botPlanned: 0,
      botDone: 1,
      botTotal: 3,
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
}

function emptySnapshot(): MonitorSnapshot {
  return {
    updatedAt: NOW,
    cliUpdatedAt: NOW,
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
    degraded: [{ feature: 'orca.cli', reason: '未检测到 orca CLI 可执行文件，已自动降级为纯本机 Host API 模式' }],
    capabilities: {
      canResume: false,
      canFocusWorkspace: true,
      canFocusTerminal: true,
      hasAutomations: false,
      hasSessions: true,
      hasCli: false
    }
  }
}

test('defaults to 监控中 tab with progress bars, collapsible steps, stall badge, Bot items, and host filtering', async () => {
  const snapshot = sampleFullStackSnapshot()
  const focusCalls: unknown[] = []
  const resumeCalls: unknown[] = []

  const host = mockHost({
    requests: {
      'monitor.getSnapshot': () => snapshot,
      'monitor.focusTask': (input) => {
        focusCalls.push(input)
        return input.isRemote
          ? {
              ok: false,
              workspaceOpened: false,
              terminalFocused: false,
              message: `该会话位于远端主机「${input.hostName}」的工作区「${input.workspaceName}」`
            }
          : { ok: true, workspaceOpened: true, terminalFocused: true, message: '已跳转到对应工作区与终端' }
      },
      'monitor.copyId': (input) => {
        assert.equal(input.value, 'sess-history')
        return { ok: true, message: '已复制会话 ID' }
      },
      'monitor.resumeSession': (input) => {
        resumeCalls.push(input)
        return { ok: true, terminalId: 't-new', started: true, message: '已在后台终端恢复会话' }
      },
      'monitor.clearToolActivities': () => ({
        ...snapshot,
        toolActivities: [],
        counts: { ...snapshot.counts, toolsRunning: 0, toolsTotal: 0 }
      })
    }
  })

  // Even if v0.1 persisted 'attention', v0.2 migrates cleanly to default 'monitoring' tab!
  view = await mount(panel, {
    host,
    persisted: { plugin: { 'monitor.tab': 'attention' } }
  })

  assert.equal(view.valueOf({ label: '状态视图' }), 'monitoring')

  assert.ok(view.find({ text: '运行中 2' }))
  assert.ok(view.find({ text: '需关注 3' }))
  assert.ok(view.find({ text: '在线 2/3' }))
  assert.equal(view.find({ text: '未读 / 空闲' }), null)
  await view.press({ testId: 'monitor:hosts' })
  assert.ok(view.find({ text: 'baige-h100x2' }))
  assert.ok(view.find({ text: '暂不可达' }))
  await view.press({ testId: 'monitor:hosts' })
  assert.ok(view.find({ text: '决策是否启用 FP8 默认分支' }))
  assert.ok(view.find({ text: /PSNR 降 0\.1dB/ }))
  assert.ok(view.find({ text: '等待审批执行 SQL 迁移' }))

  // Determinate progress bar + current step + expandable Collapsible checklist
  const progressBar = view.find({ type: 'Progress', label: '3/5 步' })
  assert.ok(progressBar)
  assert.equal(progressBar.props.value, 60)
  assert.ok(view.find({ text: /编写面板进度条与折叠步骤清单/ }))

  // Expand steps checklist
  await view.press({ testId: 'terminal:t-alpha:detail' })
  assert.ok(view.find({ text: '✅ 实测 CLI JSON' }))
  assert.ok(view.find({ text: '🔄 编写面板进度条与折叠步骤清单' }))
  assert.ok(view.find({ text: '⏳ 验证并提交' }))

  assert.ok(view.find({ text: '静默较久' }))
  assert.equal(view.find({ text: /本轮工具：读 2 · 改 1 · 命令 4/ }), null)
  await view.press({ testId: 'cli:env-h800:sess-remote:detail' })
  assert.ok(view.find({ text: /本轮工具：读 2 · 改 1 · 命令 4/ }))
  assert.equal(view.find({ text: 'B300 与 B30Z 架构参数对比' }), null)
  await view.press({ testId: 'monitor:browse' })
  assert.ok(view.find({ text: 'B300 与 B30Z 架构参数对比' }))
  assert.ok(view.find({ text: '空闲待命' }))
  assert.equal(view.find({ text: /最新回复：已完成参数对比/ }), null)
  await view.press({ testId: 'monitor:browse' })

  // Click remote focus button -> graceful message shown in feedback callout
  await view.press({ testId: 'cli:env-h800:sess-remote:focus' })
  assert.ok(view.find({ text: /远端主机「h800-lck」/ }))

  // Switch to 任务卡 tab & filter by Bot
  await view.select({ label: '状态视图' }, 'tasks')
  assert.ok(view.find({ text: '开发 exp1-fk50 推理引擎' }))
  assert.ok(view.find({ text: '已结项' }))
  await view.press({ testId: 'monitor:filter' })
  await view.select({ label: '按 Bot 筛选' }, 'Workerr')
  assert.ok(view.find({ text: '开发 exp1-fk50 推理引擎' }))
  assert.equal(view.find({ text: '交付 v0.1 插件' }), null)
  await view.select({ label: '按 Bot 筛选' }, '__all__')

  // Switch to 全机 Agent tab & filter by host h800-lck
  await view.select({ label: '状态视图' }, 'agents')
  await view.select({ label: '按主机筛选' }, 'h800-lck')
  assert.ok(view.find({ text: '双 H800 并行加载压测' }))
  assert.equal(view.find({ text: '重构任务总览组件' }), null)
  await view.select({ label: '按主机筛选' }, '__all__')

  // Switch to 工具动态 tab & clear
  await view.select({ label: '状态视图' }, 'tools')
  assert.ok(view.find({ text: /command=psql -f migrate\.sql/ }))
  await view.press({ testId: 'tools:clear' })
  assert.ok(view.find({ type: 'EmptyState', label: '暂无工具调用动态' }))

  // Switch to 历史与自动化 tab & verify tokens + resume + automation
  await view.select({ label: '状态视图' }, 'history')
  assert.ok(view.find({ text: '历史性能优化排查会话' }))
  assert.equal(view.find({ testId: 'session:sess-history:focus' }), null)
  assert.equal(view.find({ testId: 'session:sess-history:resume' }), null)
  await view.press({ testId: 'session:sess-history:detail' })
  assert.ok(view.find({ text: /12\.4k tokens/ }))
  await view.press({ testId: 'session:sess-history:actions:copy' })
  assert.ok(view.find({ text: '已复制会话 ID' }))
  assert.ok(view.find({ text: '每日依赖安全扫描' }))
  await view.press({ testId: 'session:sess-history:resume' })
  assert.equal(resumeCalls.length, 1)
  assert.ok(focusCalls.length >= 1)

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
})

test('renders empty state and CLI degradation notice cleanly, and reacts to pushed updates', async () => {
  const host = mockHost({
    requests: {
      'monitor.getSnapshot': () => emptySnapshot()
    }
  })

  view = await mount(panel, { host })
  assert.ok(view.find({ type: 'EmptyState', label: '当前无运行中或需关注任务' }))
  await view.toggle({ testId: 'monitor:issues' })
  assert.ok(view.find({ text: /纯本机 Host API 模式/ }))

  await view.post('monitor.snapshot', sampleFullStackSnapshot())
  assert.ok(view.find({ text: '重构任务总览组件' }))
  assert.equal(view.find({ type: 'EmptyState', label: '当前无运行中或需关注任务' }), null)

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
})

test('regression #3: deduplicates identical workspaceName and branch in card subtitle', async () => {
  assert.equal(
    joinUniqueMetaParts(['global-agent-monitor', 'main', 'main', '~/Desktop/coding/global-agent-monitor']),
    'global-agent-monitor · main · ~/Desktop/coding/global-agent-monitor'
  )

  const base = sampleFullStackSnapshot()
  const snapshot: MonitorSnapshot = {
    ...base,
    tasks: [
      {
        ...base.tasks[1],
        id: 'terminal:t-dedup-branch',
        projectName: 'global-agent-monitor',
        workspaceName: 'main',
        branch: 'main',
        pathShort: '~/Desktop/coding/global-agent-monitor',
        title: '验证副标题分支名去重'
      }
    ]
  }

  const host = mockHost({
    requests: {
      'monitor.getSnapshot': () => snapshot
    }
  })

  view = await mount(panel, { host })
  assert.equal(view.find({ text: /~\/Desktop/ }), null)
  await view.press({ testId: 'terminal:t-dedup-branch:detail' })
  assert.ok(view.find({ text: 'global-agent-monitor · main · ~/Desktop/coding/global-agent-monitor' }))
  assert.equal(view.find({ text: /main · main/ }), null)

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
})

test('v0.3: renders Bot task card progress bars, opens dedicated task detail page, returns to overview, and triggers jump-to-chat / open-workspace', async () => {
  const base = sampleFullStackSnapshot()
  const focusCalls: Record<string, unknown>[] = []
  const detailCalls: Record<string, unknown>[] = []

  const snapshot: MonitorSnapshot = {
    ...base,
    botItems: [
      {
        uid: 'item-100',
        number: 100,
        botId: 'b-leeonn',
        botName: 'Leeonn',
        title: '升级全局 Agent 总览至 v0.3',
        status: 'in_progress',
        doneMeans: '完成任务卡进度条、独立详情页、跳转对话与打开工作区',
        question: null,
        waitReason: null,
        chatId: '47cce41b-f94a-42da-9e66-2ab68a81691a',
        chatHandle: 'orca_session_id:47cce41b-f94a-42da-9e66-2ab68a81691a',
        chatTitle: 'Compare Deepseek Harness And Orca',
        workspaceId: 'ws-alpha',
        workspaceName: 'alpha-feat',
        workspaceHostId: 'local',
        workspaceHostName: '本机',
        workspaceIsRemote: false,
        dispatchCount: 2,
        activeDispatchCount: 1,
        links: [
          {
            kind: 'dispatch',
            ref: 'ctx_1',
            title: '实现进度条与详情页',
            state: 'working',
            agent: 'antigravity',
            startedAt: NOW - 60_000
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
          summary: '当前步骤：构建独立任务详情页 · 3/5 步',
          currentStepTitle: '构建独立任务详情页',
          steps: [
            { title: '实测 item show JSON', status: 'completed' },
            { title: '实现 4 级进度融合', status: 'completed' },
            { title: '实现跳转对话与打开工作区', status: 'completed' },
            { title: '构建独立任务详情页', status: 'in_progress' },
            { title: '运行全量单测与 check', status: 'pending' }
          ],
          updatedAt: NOW - 3_000
        },
        updatedAt: NOW - 3_000,
        createdAt: NOW - 120_000,
        closedAt: null
      },
      {
        uid: 'item-cancelled',
        number: 95,
        botId: 'b-leeonn',
        botName: 'Leeonn',
        title: '已取消的旧方案',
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
          updatedAt: NOW - 400_000
        },
        updatedAt: NOW - 400_000,
        createdAt: NOW - 500_000,
        closedAt: NOW - 400_000
      }
    ],
    counts: {
      ...base.counts,
      botNeedsYou: 0,
      botInProgress: 1,
      activeBotItems: 1,
      botTotal: 2
    }
  }

  const taskDetail: TaskDetailPayload = {
    ok: true,
    fromCache: false,
    fetchedAt: NOW,
    item: snapshot.botItems[0],
    fullDescription: '主人要求给每张任务卡加进度条，并提供每个任务的独立详情页与一键跳转能力。',
    fullDoneMeans: '完成任务卡进度条、独立详情页、跳转对话与打开工作区，并通过全部校验。',
    fullQuestion: null,
    questionOptions: [],
    fullWaitReason: null,
    fullCloseNote: null,
    events: [
      {
        id: 'ev-2',
        kind: 'commented',
        actorKind: 'bot',
        actorName: 'Leeonn',
        summary: '进展备注',
        body: '已将跳转对话和打开工作区需求一并纳入 v0.3.0。',
        at: NOW - 2_000
      },
      {
        id: 'ev-1',
        kind: 'made',
        actorKind: 'bot',
        actorName: 'Leeonn',
        summary: '创建任务卡',
        body: null,
        at: NOW - 120_000
      }
    ],
    linkedAgents: [
      {
        id: 'terminal:t-alpha',
        title: '重构任务总览组件',
        agent: 'codex',
        state: 'working',
        hostId: 'local',
        hostName: '本机',
        isRemote: false,
        workspaceId: 'ws-alpha',
        workspaceName: 'alpha-feat',
        terminalId: 't-alpha',
        terminalHandle: 't-alpha',
        sessionId: 'sess-alpha',
        canFocus: true,
        latestTool: {
          tool: 'edit_file',
          status: 'running',
          inputSummary: 'path=src/panel.tsx',
          durationMs: null,
          startedAt: NOW - 1_500
        },
        progress: null,
        updatedAt: NOW - 1_500
      }
    ],
    recentTools: [
      {
        id: 'call:tool-detail-1',
        callId: 'tool-detail-1',
        agent: 'codex',
        workspaceId: 'ws-alpha',
        workspaceName: 'alpha-feat',
        projectName: 'Alpha Web',
        terminalId: 't-alpha',
        tool: 'edit_file',
        inputSummary: 'path=src/panel.tsx',
        outputSummary: null,
        status: 'running',
        startedAt: NOW - 1_500,
        finishedAt: null,
        durationMs: null
      }
    ]
  }

  const host = mockHost({
    requests: {
      'monitor.getSnapshot': () => snapshot,
      'monitor.getTaskDetail': (input) => {
        detailCalls.push(input as unknown as Record<string, unknown>)
        return taskDetail
      },
      'monitor.focusTask': (input) => {
        focusCalls.push(input as unknown as Record<string, unknown>)
        if (input.preferWorkspace) {
          return {
            ok: true,
            workspaceOpened: true,
            terminalFocused: false,
            message: `已打开工作区「${input.workspaceName}」`
          }
        }
        return {
          ok: true, workspaceOpened: true, terminalFocused: false,
          message: '已跳转到 Leeonn 的对话'
        }
      }
    }
  })

  view = await mount(panel, { host })
  assert.equal(view.find({ text: '升级全局 Agent 总览至 v0.3' }), null)
  await view.press({ testId: 'monitor:filter' })
  await view.type({ label: '搜索任务' }, '升级全局')
  assert.ok(view.find({ text: '升级全局 Agent 总览至 v0.3' }))
  await view.press({ testId: 'monitor:filter' })
  assert.equal(view.find({ text: '升级全局 Agent 总览至 v0.3' }), null)
  await view.toggle({ testId: 'monitor:followups' })
  assert.ok(view.find({ text: '升级全局 Agent 总览至 v0.3' }))
  assert.ok(view.find({ text: '构建独立任务详情页' }))
  await view.press({ testId: 'mon-active-bot:item-100:chat' })
  assert.equal(focusCalls.length, 1)
  assert.equal(focusCalls[0].sourceBot, 'Leeonn')
  assert.equal(focusCalls[0].sessionId, snapshot.botItems[0].chatId)
  assert.equal(focusCalls[0].workspaceId, null)
  assert.equal(focusCalls[0].terminalHandle, null)
  assert.equal(focusCalls[0].reopen, false)
  assert.equal(detailCalls.length, 0)
  assert.ok(view.find({ text: '已跳转到 Leeonn 的对话' }))
  assert.equal(view.find({ testId: 'mon-active-bot:item-100:workspace' }), null)
  await view.select({ label: '状态视图' }, 'tasks')
  assert.ok(view.find({ text: '已取消的旧方案' }))
  assert.ok(view.find({ text: '已取消' }))

  // The body opens details. Missing source IDs never produce a jump control.
  assert.equal(view.find({ testId: 'tab-bot:item-cancelled:chat' }), null)
  assert.ok(view.find({ testId: 'tab-bot:item-cancelled:detail', type: 'ListItem' }))
  await view.press({ testId: 'tab-bot:item-100:detail' })
  assert.equal(detailCalls.length, 1)
  assert.equal(detailCalls[0].number, 100)
  assert.equal(detailCalls[0].botName, 'Leeonn')

  assert.ok(view.find({ text: '代办项清单' }))
  assert.ok(view.find({ text: '✅ 实测 item show JSON' }))
  assert.ok(view.find({ text: '🔄 构建独立任务详情页' }))
  assert.ok(view.find({ text: '⏳ 运行全量单测与 check' }))
  assert.ok(view.find({ text: /主人要求给每张任务卡加进度条/ }))
  assert.ok(view.find({ text: '关联活跃 Agent' }))
  assert.ok(view.find({ text: '完整进展时间线' }))
  assert.ok(view.find({ text: /已将跳转对话和打开工作区需求一并纳入 v0\.3\.0/ }))

  await view.press({ testId: 'detail:jump-chat' })
  assert.deepEqual(focusCalls[1], focusCalls[0])
  assert.ok(view.find({ text: /已跳转到 Leeonn 的对话/ }))
  await view.press({ testId: 'detail:open-workspace' })
  assert.equal(focusCalls.length, 3)
  assert.equal(focusCalls[2].preferWorkspace, true)

  // 7. Click "← 返回总览" -> returns cleanly to the previous 'tasks' tab!
  await view.press({ testId: 'detail:back' })
  assert.equal(view.valueOf({ label: '状态视图' }), 'tasks')
  assert.ok(view.find({ text: '已取消的旧方案' }))

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
})

test('v0.3.1: 监控中 renders host-grouped remote projects (including 0-conversation & idle chats), collapses empty online hosts and >8 chats, and supports linked host/project/search filtering', async () => {
  const focusCalls: Record<string, unknown>[] = []
  const manyLocalChats = Array.from({ length: 10 }, (_, idx) => ({
    id: `cli:local:bot-chat-${idx + 1}`,
    source: 'cli' as const,
    workspaceId: 'folder:workerr',
    workspaceName: 'Workerr',
    workspaceKind: 'folder' as const,
    projectId: null,
    projectName: 'Bots',
    branch: null,
    pathShort: '~/.orca/bots/workerr',
    hostId: 'local',
    hostName: '本机',
    isRemote: false,
    botName: 'Workerr',
    terminalId: null,
    terminalHandle: null,
    terminalTitle: null,
    paneKey: `pane-bot-${idx + 1}`,
    sessionId: `bot-chat-${idx + 1}`,
    agent: 'antigravity',
    title: `本机巡检历史对话 #${idx + 1}`,
    taskTitle: null,
    state: 'idle' as const,
    outcome: 'success' as const,
    startedAt: NOW - (idx + 2) * 60_000,
    updatedAt: NOW - (idx + 2) * 30_000,
    lastEventAt: null,
    silentMs: null,
    stalled: false,
    focused: false,
    unread: idx === 0,
    canFocus: true,
    canResume: false,
    messageCount: null,
    totalTokens: null,
    lastAsked: `问题 #${idx + 1}`,
    lastSaid: `回复摘要 #${idx + 1}`,
    latestTool: null,
    progress: null,
    toolBreakdown: null
  }))

  const snapshot: MonitorSnapshot = {
    updatedAt: NOW,
    cliUpdatedAt: NOW - 2_000,
    focusedWorkspaceId: 'ws-local-monitor',
    hosts: [
      { id: 'local', name: '本机', isLocal: true, reachable: true, error: null, agentCount: 10, workingCount: 0, projectCount: 1 },
      { id: 'env-b300', name: 'b300-lck', isLocal: false, reachable: true, error: null, agentCount: 1, workingCount: 0, projectCount: 2 },
      { id: 'env-empty', name: 'baidu-infra-h800-00', isLocal: false, reachable: true, error: null, agentCount: 0, workingCount: 0, projectCount: 0 },
      { id: 'env-offline', name: 'baige-h100x2', isLocal: false, reachable: false, error: '远端离线或不可达', agentCount: 0, workingCount: 0, projectCount: 0 }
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
        id: 'local-monitor',
        repoId: 'local-monitor',
        displayName: 'global-agent-monitor',
        path: '/Users/leeon/Desktop/coding/global-agent-monitor',
        kind: 'git',
        hostId: 'local',
        hostLabel: '本机',
        isRemote: false
      }
    ],
    projects: [
      {
        id: 'env-b300:repo-b300-dev',
        name: 'b300-develop',
        kind: 'folder',
        hostId: 'env-b300',
        hostName: 'b300-lck',
        isRemote: true,
        hostIds: ['env-b300'],
        hostNames: ['b300-lck'],
        path: '/home/lichangkang/b300-develop',
        hidden: false
      },
      {
        id: 'local-monitor',
        name: 'global-agent-monitor',
        kind: 'git',
        hostId: 'local',
        hostName: '本机',
        isRemote: false,
        hostIds: ['local'],
        hostNames: ['本机'],
        path: '/Users/leeon/Desktop/coding/global-agent-monitor',
        hidden: false
      },
      {
        id: 'env-b300:repo-noca',
        name: 'roboserve-noca-8700',
        kind: 'folder',
        hostId: 'env-b300',
        hostName: 'b300-lck',
        isRemote: true,
        hostIds: ['env-b300'],
        hostNames: ['b300-lck'],
        path: '/root/workspace/roboserve-noca-8700',
        hidden: false
      }
    ],
    workspaces: [],
    tasks: [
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
        terminalHandle: null,
        terminalTitle: null,
        paneKey: 'pane-noca',
        sessionId: '8821ea77',
        agent: 'antigravity',
        title: '核对 B300 8772 部署与算法文档对齐',
        taskTitle: null,
        state: 'idle',
        outcome: 'success',
        startedAt: NOW - 100_000,
        updatedAt: NOW - 15_000,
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
        lastSaid: '推理时天然可以不重训直接把 ODE 步数改小到 4 步。',
        latestTool: null,
        progress: null,
        toolBreakdown: null
      },
      ...manyLocalChats
    ],
    botItems: [],
    toolActivities: [],
    automations: [],
    counts: {
      total: 11,
      working: 0,
      needsAttention: 0,
      agentAttention: 0,
      blocked: 0,
      waiting: 0,
      idle: 11,
      history: 0,
      unread: 1,
      unreadOrIdle: 11,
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

  const host = mockHost({
    requests: {
      'monitor.getSnapshot': () => snapshot,
      'monitor.focusTask': (input) => {
        focusCalls.push(input as unknown as Record<string, unknown>)
        return {
          ok: false, workspaceOpened: false, terminalFocused: false,
          message: `请在 ${input.hostName} 下选择工作区`
        }
      }
    }
  })

  view = await mount(panel, { host })
  assert.equal(view.find({ text: 'roboserve-noca-8700' }), null)
  await view.press({ testId: 'monitor:browse' })
  const b300Collapsible = view.find({ type: 'Collapsible', label: 'b300-lck（远端）' })
  const localCollapsible = view.find({ type: 'Collapsible', label: '本机' })
  assert.ok(b300Collapsible)
  assert.ok(localCollapsible)
  assert.equal(b300Collapsible.props.title, 'b300-lck（远端）')
  assert.equal(b300Collapsible.props.description, '2 项目 · 1 对话')
  assert.equal(b300Collapsible.props.defaultOpen, true)
  assert.equal(localCollapsible.props.title, '本机')

  // Verify remote devbox appears before local host in rendered tree
  const renderedHostTitles: string[] = []
  const collectHostTitles = (node: unknown): void => {
    if (!node || typeof node !== 'object') return
    const n = node as { type?: string; props?: { title?: string }; children?: unknown[] }
    if (
      n.type === 'Collapsible' &&
      (n.props?.title === 'b300-lck（远端）' || n.props?.title === '本机')
    ) {
      renderedHostTitles.push(n.props.title)
    }
    if (Array.isArray(n.children)) {
      for (const child of n.children) collectHostTitles(child)
    }
  }
  collectHostTitles(view.tree())
  assert.deepEqual(renderedHostTitles, ['b300-lck（远端）', '本机'])

  assert.ok(view.find({ text: 'roboserve-noca-8700' }))
  assert.ok(view.find({ text: '核对 B300 8772 部署与算法文档对齐' }))
  assert.equal(view.find({ text: /推理时天然可以不重训/ }), null)
  await view.press({ testId: 'mon-conv:env-b300:cli:env-b300:sess-noca-idle:detail' })
  assert.ok(view.find({ text: /推理时天然可以不重训直接把 ODE 步数改小到 4 步/ }))
  assert.ok(view.find({ text: 'b300-develop' }))
  assert.ok(view.find({ text: '暂无对话' }))

  // 2. Empty online host is compacted into a single line
  assert.ok(view.find({ text: /在线空主机：baidu-infra-h800-00（0 项目 · 0 对话）/ }))

  // 3. Single project with 10 chats shows first 6 directly and collapses remaining 4 into 展开其余 4 条
  assert.ok(view.find({ text: '本机巡检历史对话 #1' }))
  assert.ok(view.find({ text: '本机巡检历史对话 #6' }))
  assert.equal(view.find({ text: '本机巡检历史对话 #7' }), null)
  await view.toggle({ testId: 'mon-conv-more:local:ad-hoc:local:Bots' })
  assert.ok(view.find({ text: '本机巡检历史对话 #7' }))
  assert.ok(view.find({ text: '本机巡检历史对话 #10' }))

  // 4. Jump-to-chat button works on remote idle conversation
  await view.press({ testId: 'mon-conv:env-b300:cli:env-b300:sess-noca-idle:focus' })
  assert.equal(focusCalls.length, 1)
  assert.equal(focusCalls[0].hostName, 'b300-lck')
  assert.equal(focusCalls[0].terminalHandle, null)
  assert.equal(focusCalls[0].sessionId, '8821ea77')
  assert.ok(view.find({ text: /请在 b300-lck 下选择工作区/ }))
  await view.press({ testId: 'monitor:filter' })

  // 5. Linked filtering: filter by remote host `b300-lck` -> hides local projects & chats
  await view.select({ label: '按主机筛选' }, 'b300-lck')
  assert.ok(view.find({ text: 'b300-develop' }))
  assert.ok(view.find({ text: 'roboserve-noca-8700' }))
  assert.equal(view.find({ text: 'global-agent-monitor' }), null)
  assert.equal(view.find({ text: '本机巡检历史对话 #1' }), null)

  // 6. Filter by 0-conversation remote project `b300-develop` -> shows only b300-develop
  await view.select({ label: '按项目筛选' }, 'b300-develop')
  assert.ok(view.find({ text: 'b300-develop' }))
  assert.equal(view.find({ text: '核对 B300 8772 部署与算法文档对齐' }), null)

  // 7. Reset host/project filters and search for remote project name
  await view.select({ label: '按项目筛选' }, '__all__')
  await view.select({ label: '按主机筛选' }, '__all__')
  await view.type({ label: '搜索任务' }, 'b300-develop')
  assert.ok(view.find({ text: 'b300-develop' }))
  assert.equal(view.find({ text: '核对 B300 8772 部署与算法文档对齐' }), null)
  assert.equal(view.find({ text: '本机巡检历史对话 #1' }), null)

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
})

test('decision prompts keep routes, paths and commands while hiding handles', async () => {
  const snapshot = sampleFullStackSnapshot()
  snapshot.botItems[0].question = '确认 /review /data/ckpt /api/v1/chat term_abc'
  view = await mount(panel, { host: mockHost({ requests: { 'monitor.getSnapshot': () => snapshot } }) })
  assert.ok(view.find({ text: '确认 /review /data/ckpt /api/v1/chat' }))
  assert.ok(view.find({ text: '正常运行中' }))
})

test('follow-up body opens details, and only details can reopen a closed source chat', async () => {
  const snapshot = sampleFullStackSnapshot()
  const item = snapshot.botItems[1]
  item.chatHandle = 'orca_session_id:origin'
  const reopens: boolean[] = []
  const host = mockHost({ requests: {
    'monitor.getSnapshot': () => snapshot,
    'monitor.focusTask': input => {
      assert.equal(input.sourceBot, 'Workerr')
      assert.equal(input.sessionId, 'origin')
      reopens.push(Boolean(input.reopen))
      return { ok: Boolean(input.reopen), workspaceOpened: Boolean(input.reopen), terminalFocused: false,
        canReopen: !input.reopen, message: input.reopen ? '已重新打开' : '对话已关闭，可在详情中重新打开' }
    },
    'monitor.getTaskDetail': () => ({
      ok: true, fromCache: false, fetchedAt: NOW, item, fullDescription: null, fullDoneMeans: null,
      fullQuestion: null, questionOptions: [], fullWaitReason: null, fullCloseNote: null,
      events: [], linkedAgents: [], recentTools: []
    })
  } })
  view = await mount(panel, { host })
  await view.toggle({ testId: 'monitor:followups' })
  await view.press({ testId: 'mon-active-bot:item-prog:chat' })
  assert.ok(view.find({ text: '对话已关闭，可在详情中重新打开' }))
  assert.equal(view.find({ text: '重新打开对话' }), null)
  await view.press({ testId: 'mon-active-bot:item-prog:detail' })
  assert.ok(view.find({ text: '重新打开对话' }))
  await view.press({ testId: 'detail:jump-chat' })
  assert.deepEqual(reopens, [false, true])
  assert.ok(view.find({ text: '已重新打开' }))
  await view.press({ testId: 'detail:back' })
  assert.equal(view.valueOf({ label: '状态视图' }), 'monitoring')
  assert.deepEqual(view.errors, [])
})

test('a follow-up without a source keeps its detail body and disappears when closed', async () => {
  const snapshot = sampleFullStackSnapshot()
  const item = snapshot.botItems[1]
  view = await mount(panel, { host: mockHost({ requests: { 'monitor.getSnapshot': () => snapshot } }) })
  await view.toggle({ testId: 'monitor:followups' })
  assert.ok(view.find({ type: 'ListItem', testId: 'mon-active-bot:item-prog:detail' }))
  assert.equal(view.find({ testId: 'mon-active-bot:item-prog:chat' }), null)
  for (const status of ['done', 'cancelled'] as const) {
    await view.post('monitor.snapshot', { ...snapshot, botItems: [{ ...item, status }] })
    assert.equal(view.find({ testId: 'monitor:followups' }), null)
    assert.equal(view.find({ text: item.title }), null)
  }
})

test('continuing tasks show four, pin first, expand, focus, complete, undo and manually rejoin', async () => {
  const snapshot = sampleFullStackSnapshot()
  const row = snapshot.tasks.find(t => t.id === 'cli:env-h800:sess-remote')!
  snapshot.botItems = []
  snapshot.tasks = Array.from({ length: 6 }, (_, i) => ({
    ...row, id: 'next-' + i, sessionId: 'chat-' + i, title: '继续会话' + i, progress: null,
    state: 'idle', outcome: 'success', stalled: false, updatedAt: NOW - i * 1000,
    tracking: { key: 'env:chat-' + i, question: 'q', status: 'tracked', manualPin: i === 5,
      estimate: { percent: 55, stage: '联调', summary: '接口已接入，待验证' + i } }
  }))
  const actions: string[] = []
  view = await mount(panel, { host: mockHost({ requests: {
    'monitor.getSnapshot': () => snapshot,
    'monitor.focusTask': input => {
      actions.push('focus:' + input.sessionId)
      return { ok: true, workspaceOpened: true, terminalFocused: false, message: '已跳转到对话' }
    },
    'monitor.track': input => {
      assert.equal(input.key, 'env:chat-0')
      assert.equal(input.question, 'q')
      actions.push(input.action)
      snapshot.tasks = snapshot.tasks.map(t => t.tracking?.key === input.key
        ? { ...t, tracking: { ...t.tracking, status: input.action === 'complete' ? 'completed' : 'tracked' } } : t)
      return { ok: true, snapshot: { ...snapshot } }
    }
  } }) })
  assert.ok(view.find({ text: '待你继续' }))
  assert.ok(view.find({ text: '展开其余 2 项' }))
  assert.equal(view.findAll({ type: 'Progress', label: '预估 55%' }).length, 4)
  assert.ok(view.find({ text: '接口已接入，待验证5' }))
  assert.ok(view.find({ text: '继续会话2' }))
  assert.equal(view.find({ text: '继续会话3' }), null)
  await view.press({ testId: 'monitor:remaining' })
  assert.ok(view.find({ text: '继续会话4' }))
  await view.press({ testId: 'monitor:remaining' })
  assert.equal(view.find({ text: '继续会话4' }), null)
  await view.press({ testId: 'monitor:filter' })
  await view.type({ label: '搜索任务' }, '联调')
  assert.ok(view.find({ text: '继续会话4' }))
  assert.equal(view.find({ testId: 'monitor:remaining' }), null)
  await view.type({ label: '搜索任务' }, '待验证4', { replace: true })
  assert.ok(view.find({ text: '继续会话4' }))
  assert.equal(view.find({ text: '继续会话5' }), null)
  await view.press({ testId: 'monitor:filter' })
  await view.press({ testId: 'next-0:focus' })
  await view.press({ testId: 'next-0:detail' })
  await view.press({ testId: 'next-0:refresh' })
  await view.press({ testId: 'next-0:track' })
  assert.equal(view.find({ text: '继续会话0' }), null)
  await view.press({ testId: 'monitor:undo' })
  assert.ok(view.find({ text: '继续会话0' }))
  await view.press({ testId: 'next-0:track' })
  await view.press({ testId: 'monitor:browse' })
  await view.press({ text: '加入进行中', type: 'Button' })
  assert.deepEqual(actions, ['focus:chat-0', 'refresh', 'complete', 'undo', 'complete', 'join'])
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
})

test('idle native steps take priority over estimates, with quiet fallback during outages', async () => {
  const snapshot = sampleFullStackSnapshot()
  const row = snapshot.tasks.find(t => t.progress?.steps.length)!
  snapshot.botItems = []
  snapshot.tasks = [{ ...row, state: 'idle', outcome: 'success',
    tracking: { key: 'local:a', question: '', status: 'tracked', manualPin: false,
      estimate: { percent: 15, stage: '联调', summary: '旧预估' } } },
    { ...row, id: 'b', state: 'idle', progress: null, outcome: 'success',
      tracking: { key: 'local:b', question: '', status: 'tracked', manualPin: false, fallback: '等待重新连接', unavailable: true } }]
  view = await mount(panel, { host: mockHost({ requests: { 'monitor.getSnapshot': () => snapshot } }) })
  assert.ok(view.find({ type: 'Progress', label: '3/5 步' }))
  assert.equal(view.find({ text: '旧预估' }), null)
  assert.ok(view.find({ text: '等待重新连接' }))
  assert.equal(view.find({ testId: 'b:focus' }), null)
  assert.ok(view.find({ text: '暂不可达' }))
  await view.press({ testId: 'b:detail' })
  assert.equal(view.find({ testId: 'b:refresh' }), null)
  assert.equal(view.find({ testId: 'b:track' })?.text, '完成')
  await view.press({ testId: 'monitor:filter' })
  await view.type({ label: '搜索任务' }, '等待重新连接')
  assert.ok(view.find({ testId: 'b:track' }))
})

test('structured failures, retries, estimate push and undo lifecycle keep feedback beside the right card', async () => {
  const snapshot = sampleFullStackSnapshot()
  const t = snapshot.tasks.find(t => t.state === 'idle')!
  snapshot.botItems = []
  snapshot.tasks = [t]
  t.tracking = { status: 'tracked', key: 'sample', question: 'q', manualPin: false, pending: true }
  let calls = 0
  view = await mount(panel, { host: mockHost({ requests: {
    'monitor.getSnapshot': () => snapshot,
    'monitor.track': input => {
      assert.equal(input.key, 'sample')
      assert.equal(input.question, 'q')
      if (++calls === 1) throw Error('internal')
      if (calls === 2) return { ok: false, message: '总结服务暂不可用' }
      return { ok: true, snapshot: { ...snapshot, tasks: [] } }
    }
  } }) })
  const press = (action: string) => view!.press({ testId: t.id + ':' + action })
  assert.ok(view.find({ text: '正在总结进度…' }))
  await press('detail')
  assert.equal(view.find({ testId: t.id + ':refresh' })?.disabled, true)
  t.tracking = { ...t.tracking, pending: false, estimate: { stage: '联调', summary: '待验证', percent: 110 } }
  await view.post('monitor.snapshot', { ...snapshot })
  assert.equal(view.find({ label: '预估 95%' })?.props.value, 95)
  await press('refresh')
  assert.ok(view.find({ text: '未能刷新总结，请稍后重试' }))
  assert.equal(view.find({ testId: t.id + ':refresh' })?.disabled, false)
  await press('refresh')
  assert.ok(view.find({ text: '总结服务暂不可用' }))
  assert.equal(view.find({ testId: 'monitor:undo' }), null)
  await press('track')
  assert.ok(view.find({ text: /已标为完成 · B300/ }))
  await view.post('monitor.snapshot', { ...snapshot })
  await view.post('monitor.snapshot', { ...snapshot, tasks: [] })
  assert.equal(view.find({ testId: 'monitor:undo' }), null)
  await view.post('monitor.snapshot', { ...snapshot })
  await press('track')
  await view.press({ label: '关闭提示' })
  assert.equal(view.find({ testId: 'monitor:undo' }), null)
})

test('active states outrank old completion badges and never offer one-click completion', async () => {
  const snapshot = sampleFullStackSnapshot()
  snapshot.botItems = []
  snapshot.tasks = (['working', 'blocked', 'waiting', 'idle'] as const).map((state, i) => ({
    ...snapshot.tasks[0], id: 'alert-' + i, title: '状态' + i, state, progress: null, stalled: false,
    outcome: state === 'idle' ? 'failure' : null,
    tracking: { key: 'k' + i, status: 'tracked', manualPin: false, question: '',
      estimate: i === 0 ? { percent: 66, stage: '旧', summary: '上轮摘要' } : undefined }
  }))
  view = await mount(panel, { host: mockHost({ requests: { 'monitor.getSnapshot': () => snapshot } }) })
  for (const t of snapshot.tasks) assert.equal(view.find({ testId: t.id + ':track' }), null)
  assert.equal(view.find({ text: '上轮摘要' }), null)
  await view.post('monitor.snapshot', { ...snapshot, tasks: snapshot.tasks.map(t => ({
    ...t, tracking: { ...t.tracking!, status: 'completed' }
  })) })
  for (const t of snapshot.tasks) assert.ok(view.find({ text: t.title }))
  assert.equal(view.find({ text: '已完成' }), null)
  assert.ok(view.find({ text: '待审批' }))
})

test('tool tab discloses the relay and allows disabling AI', async () => {
  const snapshot = sampleFullStackSnapshot()
  view = await mount(panel, { host: mockHost({ requests: {
    'monitor.getSnapshot': () => snapshot,
    'monitor.setAI': ({ enabled }) => ({ ok: true, snapshot: { ...snapshot, aiEnabled: enabled } })
  } }) })
  await view.select({ label: '状态视图' }, 'tools')
  assert.ok(view.find({ text: /api\.ai-infer\.com/ }))
  await view.toggle({ testId: 'monitor:ai' })
  assert.equal(view.valueOf({ testId: 'monitor:ai' }), false)
  assert.deepEqual(view.errors, [])
})
