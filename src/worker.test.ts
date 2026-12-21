import { afterEach, assert, hostError, mockHost, mountWorker, test } from 'orca/testing'
import {
  parseWorktreePsResult,
  setOrcaCliCollectorOverride,
  type CliCollectResult,
  type OrcaCliCollector
} from './orca-cli'
import * as main from './worker'
import type { BotItem } from './protocol'
import type { PluginRequests } from 'orca'

const NOW = Date.now()

// The test host can accept values rejected by the desktop's JSON schema.
// Check the actual tree, without serializing away the offending fields first.
function assertPanelJson(value: unknown, path = 'response'): void {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return
  if (typeof value === 'number') {
    assert.ok(Number.isFinite(value), path + ' must be finite')
    return
  }
  assert.equal(typeof value, 'object', path + ' must be JSON')
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) assertPanelJson(value[i], path + '[' + i + ']')
    return
  }
  assert.equal(Object.getPrototypeOf(value), Object.prototype, path + ' must be a plain object')
  for (const [key, child] of Object.entries(value as object)) assertPanelJson(child, path + '.' + key)
}

function emptyCliCollector(overrides?: Partial<CliCollectResult>): OrcaCliCollector {
  return {
    async collect() {
      return {
        available: true,
        degradedReason: null,
        collectedAt: NOW,
        hosts: [
          {
            id: 'local',
            name: '本机',
            isLocal: true,
            reachable: true,
            error: null,
            agentCount: 0,
            workingCount: 0
          }
        ],
        agents: [],
        botItems: [],
        ...overrides
      }
    }
  }
}

afterEach(() => {
  setOrcaCliCollectorOverride(undefined)
})

function createMultiProjectHost() {
  return mockHost({
    results: {
      'project.list': {
        projects: [
          {
            id: 'proj-alpha',
            name: 'Alpha Web',
            kind: 'git',
            hostId: 'local',
            path: '/Users/dev/code/alpha'
          },
          {
            id: 'proj-beta',
            name: 'Beta API',
            kind: 'git',
            hostId: 'local',
            path: '/Users/dev/code/beta'
          }
        ],
        truncated: false
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-alpha-main',
            kind: 'worktree',
            name: 'alpha-main',
            project: 'Alpha Web',
            projectId: 'proj-alpha',
            path: '/Users/dev/code/alpha',
            branch: 'main',
            hostId: 'local',
            status: {
              state: 'done',
              unread: false,
              terminalCount: 1,
              lastActivityAt: NOW - 120_000
            }
          },
          {
            id: 'ws-alpha-feat',
            kind: 'worktree',
            name: 'alpha-feat-ui',
            project: 'Alpha Web',
            projectId: 'proj-alpha',
            path: '/Users/dev/code/alpha-wt/feat-ui',
            branch: 'feat/ui',
            hostId: 'local',
            status: {
              state: 'working',
              unread: false,
              terminalCount: 1,
              lastActivityAt: NOW - 20_000
            }
          },
          {
            id: 'ws-beta-hotfix',
            kind: 'worktree',
            name: 'beta-hotfix',
            project: 'Beta API',
            projectId: 'proj-beta',
            path: '/Users/dev/code/beta-wt/hotfix',
            branch: 'fix/auth',
            hostId: 'runtime:local',
            status: {
              state: 'permission',
              unread: true,
              terminalCount: 1,
              lastActivityAt: NOW - 5_000
            }
          }
        ],
        truncated: false
      },
      'workspace.readContext': {
        workspaceId: 'ws-alpha-feat',
        branch: 'feat/ui',
        displayName: 'alpha-feat-ui',
        terminals: [{ id: 'term-alpha-feat', title: 'Claude · UI' }]
      },
      'terminal.list': (params: { workspaceId: string }) => {
        if (params.workspaceId === 'ws-alpha-main') {
          return { terminals: [{ id: 'term-alpha-main', title: 'Codex · Lint' }], truncated: false }
        }
        if (params.workspaceId === 'ws-beta-hotfix') {
          return { terminals: [{ id: 'term-beta-hotfix', title: 'Claude · Hotfix' }], truncated: false }
        }
        return { terminals: [{ id: 'term-alpha-feat', title: 'Claude · UI' }], truncated: false }
      },
      'agents.list': (params?: { workspaceId?: string }) => {
        if (params?.workspaceId === 'ws-alpha-main') {
          return {
            agents: [
              {
                terminalId: 'term-alpha-main',
                title: '修复 Lint 规则',
                agent: 'codex',
                state: 'done',
                stateStartedAt: NOW - 180_000,
                sessionId: 'sess-alpha-idle'
              }
            ]
          }
        }
        if (params?.workspaceId === 'ws-beta-hotfix') {
          return {
            agents: [
              {
                terminalId: 'term-beta-hotfix',
                title: '执行数据库迁移脚本',
                agent: 'claude',
                state: 'blocked',
                stateStartedAt: NOW - 30_000,
                sessionId: 'sess-beta-blocked',
                task: { title: '生产 auth 权限热修' }
              }
            ]
          }
        }
        return {
          agents: [
            {
              terminalId: 'term-alpha-feat',
              title: '实现侧边栏组件',
              agent: 'claude',
              state: 'working',
              stateStartedAt: NOW - 60_000,
              sessionId: 'sess-alpha-working'
            }
          ]
        }
      },
      'agent.listSessions': {
        sessions: [
          {
            sessionId: 'sess-alpha-working',
            agent: 'claude',
            title: '实现侧边栏组件',
            workspaceId: 'ws-alpha-feat',
            hostId: 'local',
            branch: 'feat/ui',
            createdAt: NOW - 90_000,
            updatedAt: NOW - 15_000,
            messageCount: 12,
            totalTokens: 24_500,
            running: true
          },
          {
            sessionId: 'sess-history-1',
            agent: 'codex',
            title: '历史性能优化排查',
            workspaceId: 'ws-beta-hotfix',
            hostId: 'runtime:local',
            branch: 'fix/auth',
            createdAt: NOW - 3_600_000,
            updatedAt: NOW - 300_000,
            messageCount: 8,
            totalTokens: 15_200,
            running: false
          }
        ],
        truncated: false
      },
      'automation.list': {
        automations: [
          {
            id: 'auto-nightly',
            name: '夜间回归测试巡检',
            agent: 'claude',
            prompt: '运行全部单元测试并汇报失败用例',
            promptTruncated: false,
            projectId: 'proj-alpha',
            hostId: 'local',
            workspaceId: 'ws-alpha-main',
            workspaceMode: 'existing',
            schedule: '0 2 * * *',
            timezone: 'Asia/Shanghai',
            enabled: true,
            nextRunAt: NOW + 3_600_000,
            lastRunAt: NOW - 86_400_000,
            createdByThisPlugin: false
          }
        ],
        truncated: false
      },
      'workspace.open': { opened: true },
      'terminal.focus': { focused: true },
      'agent.resume': { terminalId: 'term-resumed-1', started: true },
      'statusBar.update': { ok: true },
      'commands.run': { ran: true }
    }
  })
}

test('all panel replies and snapshot pushes are JSON trees, even with missing nested CLI fields', async () => {
  const item: BotItem = {
    uid: 'task-109', number: 109, botId: 'bot', botName: 'Leeonn', title: '升级插件',
    status: 'in_progress', description: undefined, doneMeans: null, question: null, waitReason: null,
    chatTitle: null, dispatchCount: 0, activeDispatchCount: 0, links: [],
    createdAt: NOW - 1000, updatedAt: NOW, closedAt: null
  }
  setOrcaCliCollectorOverride({
    ...emptyCliCollector({ botItems: [item] }),
    async showBotItem() {
      return { ok: true, detail: {
        item, fullDescription: null, fullDoneMeans: null, fullQuestion: null, fullWaitReason: null,
        fullCloseNote: null, questionOptions: [], events: [{
          id: 'e', kind: 'note', actorKind: null, actorName: null, summary: '更新',
          body: null, fromStatus: undefined, at: NOW
        }]
      } }
    }
  })
  const worker = await mountWorker(main, { host: createMultiProjectHost() })
  try {
    const responses = {
      'monitor.getSnapshot': await worker.request('monitor.getSnapshot', { forceRefresh: true }),
      'monitor.getTaskDetail': await worker.request('monitor.getTaskDetail', {
        number: 109, botName: 'Leeonn', forceRefresh: true
      }),
      'monitor.setAI': await worker.request('monitor.setAI', { enabled: false }),
      'monitor.track': await worker.request('monitor.track', { action: 'refresh', key: 'missing', question: '' }),
      'monitor.focusTask': await worker.request('monitor.focusTask', { workspaceId: 'ws-alpha-main' }),
      'monitor.copyId': await worker.request('monitor.copyId', { value: '' }),
      'monitor.resumeSession': await worker.request('monitor.resumeSession', {
        workspaceId: 'ws-alpha-main', agent: 'codex', sessionId: 'sess-alpha-idle'
      }),
      'monitor.clearToolActivities': await worker.request('monitor.clearToolActivities')
    } satisfies Record<keyof PluginRequests, unknown>
    for (const [name, result] of Object.entries(responses)) assertPanelJson(result, name)
    const detail = responses['monitor.getTaskDetail']
    assert.equal(detail.ok, true)
    assert.equal(Object.hasOwn(detail, 'error'), false)
    assert.equal(Object.hasOwn(detail.events[0], 'fromStatus'), false)
    assert.equal(detail.events[0].body, null)
    assert.equal(responses['monitor.track'].ok, false)
    assert.equal(responses['monitor.setAI'].snapshot?.aiEnabled, false)
    assert.ok(worker.posts.some(post => post.event === 'monitor.snapshot'))
    for (const post of worker.posts) assertPanelJson(post.payload, post.event)
  } finally {
    await worker.deactivate()
  }
})

test('maps Host API done -> idle and listSessions -> history, and integrates cross-host CLI + Bot Items', async () => {
  setOrcaCliCollectorOverride(
    emptyCliCollector({
      hosts: [
        { id: 'local', name: '本机', isLocal: true, reachable: true, error: null, agentCount: 0, workingCount: 0 },
        { id: 'env-h800', name: 'h800-lck', isLocal: false, reachable: true, error: null, agentCount: 1, workingCount: 1 },
        { id: 'env-baige', name: 'baige-h100x2', isLocal: false, reachable: false, error: '远端离线或不可达', agentCount: 0, workingCount: 0 }
      ],
      agents: [
        {
          key: 'cli:env-h800:sess-remote-1',
          hostId: 'env-h800',
          hostName: 'h800-lck',
          isRemote: true,
          worktreeId: 'wt-h800',
          repoName: 'RoboServe',
          workspaceName: 'staging',
          workspaceKind: 'worktree',
          path: '/home/dev/RoboServe',
          branch: 'perf/h3',
          botName: null,
          paneKey: 'pane-remote-1',
          terminalId: null,
          sessionId: 'sess-remote-1',
          agent: 'antigravity',
          title: 'H800 并行加载压测',
          taskTitle: 'H800 并行加载压测',
          alternateTitles: ['H800 并行加载压测'],
          state: 'working',
          outcome: null,
          startedAt: NOW - 240_000,
          updatedAt: NOW - 240_000, // silent for 4m -> stalled!
          unread: false,
          lastAsked: '对比双卡加载耗时',
          lastSaid: null,
          toolName: 'execute',
          toolInputSummary: 'pytest bench.py'
        }
      ],
      botItems: [
        {
          uid: 'bot-needs-1',
          number: 101,
          botId: 'b1',
          botName: 'Leeonn',
          title: '确认 FP8 量化指标',
          status: 'needs_you',
          doneMeans: '确认是否上线',
          question: 'PSNR 下降 0.1dB，是否接受？',
          waitReason: null,
          chatTitle: 'Home',
          dispatchCount: 1,
          activeDispatchCount: 0,
          links: [],
          updatedAt: NOW - 2_000,
          createdAt: NOW - 60_000,
          closedAt: null
        },
        {
          uid: 'bot-prog-1',
          number: 99,
          botId: 'b1',
          botName: 'Leeonn',
          title: '升级全局 Agent 总览 v0.2',
          status: 'in_progress',
          doneMeans: '通过 validate/test/check',
          question: null,
          waitReason: null,
          chatTitle: 'Home',
          dispatchCount: 1,
          activeDispatchCount: 1,
          links: [],
          updatedAt: NOW - 5_000,
          createdAt: NOW - 120_000,
          closedAt: null
        },
        {
          uid: 'bot-done-1',
          number: 98,
          botId: 'b1',
          botName: 'Leeonn',
          title: 'v0.1 插件交付',
          status: 'done',
          doneMeans: '交付 v0.1',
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
      ]
    })
  )

  const host = createMultiProjectHost()
  const worker = await mountWorker(main, { host })

  const snapshot = await worker.request('monitor.getSnapshot', { forceRefresh: true })

  // Semantic state verification: done -> idle, history session -> history
  assert.equal(snapshot.counts.blocked, 1)
  assert.equal(snapshot.counts.waiting, 0)
  assert.equal(snapshot.counts.botNeedsYou, 1)
  assert.equal(snapshot.counts.needsAttention, 3) // blocked, stalled and Bot decision
  assert.equal(snapshot.counts.working, 2) // 1 local + 1 remote h800-lck
  assert.equal(snapshot.counts.idle, 1) // local Host API `done` mapped to `idle`!
  assert.equal(snapshot.counts.history, 1) // historical listSessions entry
  assert.equal(snapshot.counts.activeBotItems, 1)
  assert.equal(snapshot.counts.botDone, 1)
  assert.equal(snapshot.counts.offlineHosts, 1)

  // Priority order: blocked -> working (local then remote) -> idle -> history
  assert.deepEqual(
    snapshot.tasks.map((t) => [t.state, t.hostName, t.source]),
    [
      ['blocked', '本机', 'agent'],
      ['working', '本机', 'agent'],
      ['working', 'h800-lck', 'cli'],
      ['idle', '本机', 'agent'],
      ['history', '本机', 'session']
    ]
  )

  // Remote silent agent (>3 min) is marked stalled
  const remoteTask = snapshot.tasks.find((t) => t.hostName === 'h800-lck')
  assert.equal(remoteTask?.stalled, true)
  assert.equal(remoteTask?.isRemote, true)

  // Status bar reflects needsAttention + working
  const statusCalls = host.callsOf('statusBar.update')
  const latestStatus = statusCalls[statusCalls.length - 1] as { text: string; tone: string }
  assert.equal(latestStatus.tone, 'warning')
  assert.match(latestStatus.text, /需关注 3/)
  assert.match(latestStatus.text, /运行中 2/)

  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('parses multi-agent step tools in read-only hooks, counts tool breakdown, and detects stalls', async () => {
  setOrcaCliCollectorOverride(emptyCliCollector())
  const host = createMultiProjectHost()
  const worker = await mountWorker(main, { host })
  await worker.request('monitor.getSnapshot', { forceRefresh: true })

  // 1. Fire Read + Edit + Bash tools (must stay strictly read-only & redact secrets)
  const secretInput = {
    command: 'curl -H "Authorization: Bearer supersecretvalue123456" https://api.example.com',
    apiKey: 'sk-1234567890abcdef'
  }
  const decision = await worker.hooks.fire('agent.tool.before', {
    agent: 'claude',
    workspaceId: 'ws-alpha-feat',
    terminalId: 'term-alpha-feat',
    tool: 'Bash',
    input: secretInput,
    callId: 'call-1'
  })
  assert.equal(decision.kind, 'continue')
  if (decision.kind === 'continue') {
    assert.deepEqual(decision.event.input, secretInput)
  }

  await worker.hooks.fire('agent.tool.before', {
    agent: 'claude',
    workspaceId: 'ws-alpha-feat',
    terminalId: 'term-alpha-feat',
    tool: 'read_file',
    input: { path: 'src/worker.ts' },
    callId: 'call-2'
  })
  await worker.hooks.fire('agent.tool.before', {
    agent: 'claude',
    workspaceId: 'ws-alpha-feat',
    terminalId: 'term-alpha-feat',
    tool: 'edit_file',
    input: { path: 'src/panel.tsx' },
    callId: 'call-3'
  })

  // 2. Fire Codex update_plan -> attaches exact progress to task card
  await worker.hooks.fire('agent.tool.before', {
    agent: 'claude',
    workspaceId: 'ws-alpha-feat',
    terminalId: 'term-alpha-feat',
    tool: 'update_plan',
    input: {
      plan: [
        { step: '读取代码', status: 'completed' },
        { step: '修改面板', status: 'in_progress' },
        { step: '运行单测', status: 'pending' },
        { step: '提交代码', status: 'pending' }
      ]
    },
    callId: 'call-plan'
  })

  let snapshot = await worker.request('monitor.getSnapshot')
  const featTask = snapshot.tasks.find((t) => t.terminalId === 'term-alpha-feat')
  assert.ok(featTask?.progress)
  assert.equal(featTask.progress.completedCount, 1)
  assert.equal(featTask.progress.totalCount, 4)
  assert.equal(featTask.progress.percent, 25)
  assert.equal(featTask.progress.currentStepTitle, '修改面板')
  assert.deepEqual(featTask.toolBreakdown, { read: 1, edit: 1, command: 1, other: 1, total: 4 })
  assert.equal(featTask.stalled, false)
  assert.ok(!snapshot.toolActivities.some((a) => a.inputSummary.includes('supersecretvalue123456')))

  // 3. Fire Antigravity update_steps -> updates progress to 75%
  await worker.hooks.fire('agent.tool.before', {
    agent: 'claude',
    workspaceId: 'ws-alpha-feat',
    terminalId: 'term-alpha-feat',
    tool: 'update_steps',
    input: {
      steps: [
        { title: '步骤 1', status: 'done' },
        { title: '步骤 2', status: 'done' },
        { title: '步骤 3', status: 'done' },
        { title: '步骤 4', status: 'in_progress' }
      ]
    },
    callId: 'call-steps'
  })
  snapshot = await worker.request('monitor.getSnapshot')
  const updatedTask = snapshot.tasks.find((t) => t.terminalId === 'term-alpha-feat')
  assert.equal(updatedTask?.progress?.percent, 75)
  assert.equal(updatedTask?.progress?.currentStepTitle, '步骤 4')

  // 4. Transition idle -> working clears previous turn's breakdown and progress
  await worker.emit('agent.status.changed', {
    workspaceId: 'ws-alpha-feat',
    workspaceListId: 'ws-alpha-feat',
    paneKey: 'pane-feat',
    terminalId: 'term-alpha-feat',
    state: 'done',
    receivedAt: NOW + 1_000
  })
  snapshot = await worker.request('monitor.getSnapshot')
  assert.equal(
    snapshot.tasks.find((t) => t.terminalId === 'term-alpha-feat')?.state,
    'idle'
  )

  await worker.emit('agent.status.changed', {
    workspaceId: 'ws-alpha-feat',
    workspaceListId: 'ws-alpha-feat',
    paneKey: 'pane-feat',
    terminalId: 'term-alpha-feat',
    state: 'working',
    receivedAt: NOW + 2_000
  })
  snapshot = await worker.request('monitor.getSnapshot')
  const freshTurnTask = snapshot.tasks.find((t) => t.terminalId === 'term-alpha-feat')
  assert.equal(freshTurnTask?.progress, null)
  assert.equal(freshTurnTask?.toolBreakdown, null)

  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('focusTask handles remote workspaces gracefully without throwing, and local focus/resume/open work', async () => {
  setOrcaCliCollectorOverride(emptyCliCollector())
  const host = createMultiProjectHost()
  const worker = await mountWorker(main, { host })
  await worker.request('monitor.getSnapshot', { forceRefresh: true })

  // Remote workspace click returns clear Chinese guidance without throwing
  const remoteRes = await worker.request('monitor.focusTask', {
    workspaceId: 'remote-wt-999',
    terminalId: null,
    hostName: 'h800-lck',
    workspaceName: 'staging',
    isRemote: true
  })
  assert.equal(remoteRes.ok, false)
  assert.match(remoteRes.message ?? '', /h800-lck/)
  assert.match(remoteRes.message ?? '', /staging/)

  // Missing terminal switching cannot count as navigation.
  const localRes = await worker.request('monitor.focusTask', {
    workspaceId: 'ws-beta-hotfix', terminalId: 'term_beta', isRemote: false
  })
  assert.equal(localRes.ok, false)
  assert.equal(host.callsOf('workspace.open').length, 0)
  assert.equal(host.callsOf('terminal.focus').length, 0)

  // Resume an idle session
  const resumeRes = await worker.request('monitor.resumeSession', {
    workspaceId: 'ws-alpha-main',
    agent: 'codex',
    sessionId: 'sess-alpha-idle'
  })
  assert.equal(resumeRes.ok, true)
  assert.equal(resumeRes.terminalId, 'term-resumed-1')

  // Open command toggles right sidebar and returns updated summary
  const cmdResult = await worker.command('global-agent-monitor.open')
  assert.match(String(cmdResult), /全局 Agent 状态/)
  assert.match(String(cmdResult), /进行中任务/)

  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('degrades cleanly when both optional Host APIs and orca CLI are unavailable', async () => {
  setOrcaCliCollectorOverride({
    async collect() {
      return {
        available: false,
        degradedReason: '未检测到 orca CLI 可执行文件，已自动降级为纯本机 Host API 模式',
        collectedAt: NOW,
        hosts: [
          { id: 'local', name: '本机', isLocal: true, reachable: true, error: null, agentCount: 0, workingCount: 0 }
        ],
        agents: [],
        botItems: []
      }
    }
  })

  const host = mockHost({
    results: {
      'project.list': () => {
        throw hostError('unknown_method', 'not available')
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-only',
            kind: 'worktree',
            name: 'demo-repo',
            project: 'Demo',
            projectId: null,
            path: '/Users/dev/demo-repo',
            branch: 'main',
            hostId: 'runtime:local',
            status: { state: 'done', unread: false, terminalCount: 0, lastActivityAt: NOW }
          }
        ],
        truncated: false
      },
      'workspace.readContext': null,
      'agents.list': { agents: [] },
      'agent.listSessions': () => {
        throw hostError('unavailable', 'history offline')
      },
      'automation.list': () => {
        throw hostError('unknown_method', 'automations unavailable')
      },
      'terminal.list': { terminals: [], truncated: false },
      'statusBar.update': { ok: true }
    }
  })

  const worker = await mountWorker(main, { host })
  const snapshot = await worker.request('monitor.getSnapshot', { forceRefresh: true })

  // Workspace status `done` maps to `idle` (never "done")
  assert.equal(snapshot.tasks.length, 1)
  assert.equal(snapshot.tasks[0].source, 'workspace')
  assert.equal(snapshot.tasks[0].isRemote, false)
  assert.equal(snapshot.tasks[0].hostId, 'local')
  assert.equal(snapshot.tasks[0].state, 'idle')
  assert.equal(snapshot.capabilities.hasCli, false)
  assert.ok(snapshot.degraded.some((d) => d.feature === 'orca.cli'))

  await worker.deactivate()
})

test('regression #1: deduplicates same local session across Host API, CLI, and listSessions via normalized IDs and path+agent+title fallback', async () => {
  setOrcaCliCollectorOverride(
    emptyCliCollector({
      agents: [
        {
          key: 'cli:local:47cce41b-f94a-42da-9e66-2ab68a81691a',
          hostId: 'local',
          hostName: '本机',
          isRemote: false,
          worktreeId: 'folder:leeonn',
          repoName: 'Bots',
          workspaceName: 'Leeonn',
          workspaceKind: 'folder',
          path: '/Users/leeon/.orca/bots/leeonn/',
          branch: null,
          botName: 'Leeonn',
          paneKey:
            'structured-agent-session-47cce41b-f94a-42da-9e66-2ab68a81691a:e5543ace-8031-4e37-a055-f913360eb104',
          terminalId: null,
          sessionId: '47cce41b-f94a-42da-9e66-2ab68a81691a',
          agent: 'antigravity',
          title: 'Compare Deepseek Harness And Orca',
          taskTitle: null,
          alternateTitles: ['Compare Deepseek Harness And Orca', 'Leeonn'],
          state: 'working',
          outcome: null,
          startedAt: NOW - 30_000,
          updatedAt: NOW - 2_000,
          unread: true,
          lastAsked: '对比 DeepSeek Harness 和 Orca 架构差异',
          lastSaid: '已完成对比分析',
          toolName: 'execute',
          toolInputSummary: 'orca plugin shot .'
        },
        {
          key: 'cli:local:prefixed-uuid-1',
          hostId: 'local',
          hostName: '本机',
          isRemote: false,
          worktreeId: 'ws-prefixed',
          repoName: 'Demo',
          workspaceName: 'main',
          workspaceKind: 'worktree',
          path: '/Users/leeon/demo',
          branch: 'main',
          botName: null,
          paneKey: 'pane-prefixed-1',
          terminalId: null,
          sessionId: 'a1b2c3d4-1111-2222-3333-444455556666',
          agent: 'codex',
          title: '前缀 UUID 会话',
          taskTitle: null,
          alternateTitles: ['前缀 UUID 会话'],
          state: 'working',
          outcome: null,
          startedAt: NOW - 20_000,
          updatedAt: NOW - 1_000,
          unread: true,
          lastAsked: '检查去重逻辑',
          lastSaid: null,
          toolName: 'Read',
          toolInputSummary: 'src/worker.ts'
        }
      ]
    })
  )

  const host = mockHost({
    results: {
      'project.list': { projects: [], truncated: false },
      'workspace.list': {
        workspaces: [
          {
            id: 'folder:leeonn',
            kind: 'folder',
            name: 'Leeonn',
            project: 'Bots',
            projectId: null,
            path: '/Users/leeon/.orca/bots/leeonn',
            branch: null,
            hostId: 'local',
            status: { state: 'working', unread: false, terminalCount: 0, lastActivityAt: NOW - 5_000 }
          },
          {
            id: 'ws-prefixed',
            kind: 'worktree',
            name: 'main',
            project: 'Demo',
            projectId: null,
            path: '/Users/leeon/demo',
            branch: 'main',
            hostId: 'runtime:local',
            status: { state: 'working', unread: false, terminalCount: 0, lastActivityAt: NOW - 5_000 }
          }
        ],
        truncated: false
      },
      'workspace.readContext': null,
      'terminal.list': { terminals: [], truncated: false },
      'agents.list': (params?: { workspaceId?: string }) => {
        if (params?.workspaceId === 'folder:leeonn') {
          // Simulates real Host API returning structured session WITHOUT sessionId/terminalId
          return {
            agents: [
              {
                terminalId: null,
                title: 'Compare Deepseek Harness And Orca',
                agent: 'antigravity',
                state: 'working',
                stateStartedAt: NOW - 30_000,
                sessionId: null
              }
            ]
          }
        }
        if (params?.workspaceId === 'ws-prefixed') {
          // Simulates Host API returning `orca_session_id:` prefixed UUID
          return {
            agents: [
              {
                terminalId: null,
                title: '前缀 UUID 会话',
                agent: 'codex',
                state: 'working',
                stateStartedAt: NOW - 20_000,
                sessionId: 'orca_session_id:A1B2C3D4-1111-2222-3333-444455556666'
              }
            ]
          }
        }
        return { agents: [] }
      },
      'agent.listSessions': {
        sessions: [
          {
            // Inner pane UUID from Antigravity conversation
            sessionId: 'e5543ace-8031-4e37-a055-f913360eb104',
            agent: 'antigravity',
            title: 'Compare Deepseek Harness And Orca',
            workspaceId: 'folder:leeonn',
            hostId: 'local',
            branch: null,
            createdAt: NOW - 60_000,
            updatedAt: NOW - 2_000,
            messageCount: 15,
            totalTokens: 18_500,
            running: true
          }
        ],
        truncated: false
      },
      'automation.list': { automations: [], truncated: false },
      'statusBar.update': { ok: true }
    }
  })

  const worker = await mountWorker(main, { host })
  const snapshot = await worker.request('monitor.getSnapshot', { forceRefresh: true })

  // Exactly 1 card for Compare Deepseek Harness And Orca (NOT 2 or 3!) with fused CLI + session fields
  const leeonnCards = snapshot.tasks.filter((t) => t.title === 'Compare Deepseek Harness And Orca')
  assert.equal(leeonnCards.length, 1)
  assert.equal(leeonnCards[0].unread, true)
  assert.equal(leeonnCards[0].lastAsked, '对比 DeepSeek Harness 和 Orca 架构差异')
  assert.equal(leeonnCards[0].latestTool?.tool, 'execute')
  assert.equal(leeonnCards[0].messageCount, 15)
  assert.equal(leeonnCards[0].totalTokens, 18_500)

  // Exactly 1 card for prefixed UUID session
  const prefixedCards = snapshot.tasks.filter((t) => t.title === '前缀 UUID 会话')
  assert.equal(prefixedCards.length, 1)
  assert.equal(prefixedCards[0].unread, true)
  assert.equal(prefixedCards[0].sessionId, 'orca_session_id:A1B2C3D4-1111-2222-3333-444455556666')
  assert.equal(prefixedCards[0].lastAsked, '检查去重逻辑')

  assert.equal(snapshot.tasks.length, 2)
  await worker.deactivate()
})

test('regression #2: downgrades stale listSessions running:true when realtime sources do not report working, and respects fresher CLI idle state', async () => {
  setOrcaCliCollectorOverride(
    emptyCliCollector({
      agents: [
        {
          key: 'cli:local:sess-fresher-idle',
          hostId: 'local',
          hostName: '本机',
          isRemote: false,
          worktreeId: 'ws-monitor',
          repoName: 'global-agent-monitor',
          workspaceName: 'main',
          workspaceKind: 'worktree',
          path: '/Users/leeon/Desktop/coding/global-agent-monitor',
          branch: 'main',
          botName: null,
          paneKey: 'pane-fresher-idle',
          terminalId: null,
          sessionId: 'sess-fresher-idle',
          agent: 'antigravity',
          title: '已完成但 Host 尚未刷新状态的会话',
          taskTitle: null,
          alternateTitles: ['已完成但 Host 尚未刷新状态的会话'],
          state: 'idle',
          outcome: 'success',
          startedAt: NOW - 600_000,
          updatedAt: NOW - 1_000, // Fresher than Host API stateStartedAt
          unread: false,
          lastAsked: '请执行校验',
          lastSaid: '全部校验已通过',
          toolName: null,
          toolInputSummary: null
        }
      ]
    })
  )

  const host = mockHost({
    results: {
      'project.list': { projects: [], truncated: false },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-monitor',
            kind: 'worktree',
            name: 'main',
            project: 'global-agent-monitor',
            projectId: null,
            path: '/Users/leeon/Desktop/coding/global-agent-monitor',
            branch: 'main',
            hostId: 'local',
            status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: NOW - 780_000 }
          }
        ],
        truncated: false
      },
      'workspace.readContext': null,
      'terminal.list': { terminals: [], truncated: false },
      'agents.list': {
        agents: [
          {
            terminalId: null,
            title: '已完成但 Host 尚未刷新状态的会话',
            agent: 'antigravity',
            state: 'working',
            stateStartedAt: NOW - 120_000, // Stale compared to CLI updatedAt (NOW - 1_000)
            sessionId: 'sess-fresher-idle'
          }
        ]
      },
      'agent.listSessions': {
        sessions: [
          {
            sessionId: 'sess-stale-worker-v02',
            agent: 'antigravity',
            title: '升级 global-agent-monitor 插件至 v0.2（进度条+跨主机+Bot任务卡）',
            workspaceId: 'ws-monitor',
            hostId: 'local',
            branch: 'main',
            createdAt: NOW - 900_000,
            updatedAt: NOW - 780_000, // 13 minutes ago!
            messageCount: 22,
            totalTokens: 45_000,
            running: true // Stale flag in session history file!
          }
        ],
        truncated: false
      },
      'automation.list': { automations: [], truncated: false },
      'statusBar.update': { ok: true }
    }
  })

  const worker = await mountWorker(main, { host })
  const snapshot = await worker.request('monitor.getSnapshot', { forceRefresh: true })

  // Stale listSessions running:true MUST be downgraded to history (NOT working / NOT stalled!)
  const staleWorker = snapshot.tasks.find((t) => t.sessionId === 'sess-stale-worker-v02')
  assert.ok(staleWorker)
  assert.equal(staleWorker.state, 'history')
  assert.equal(staleWorker.stalled, false)
  assert.equal(staleWorker.canResume, true)

  // Merged card with fresher CLI idle state MUST show idle (NOT working!)
  const fresherIdle = snapshot.tasks.find((t) => t.sessionId === 'sess-fresher-idle')
  assert.ok(fresherIdle)
  assert.equal(fresherIdle.state, 'idle')
  assert.equal(fresherIdle.stalled, false)

  // Zero false-positive working agents!
  assert.equal(snapshot.counts.working, 0)
  await worker.deactivate()
})

test('v0.3: getTaskDetail caches/refreshes item show, correlates live agent todo across turn end, and resolves Bot item workspaces', async () => {
  let showCalls = 0
  setOrcaCliCollectorOverride({
    ...emptyCliCollector({
      botItems: [
        {
          uid: 'item-100',
          number: 100,
          botId: 'bot-leeonn',
          botName: 'Leeonn',
          title: '升级全局 Agent 总览 v0.3',
          status: 'in_progress',
          doneMeans: '完成任务卡进度条与独立详情页',
          question: null,
          waitReason: null,
          chatId: '47cce41b-f94a-42da-9e66-2ab68a81691a',
          chatHandle: 'orca_session_id:47cce41b-f94a-42da-9e66-2ab68a81691a',
          chatTitle: 'Compare Deepseek Harness And Orca',
          dispatchCount: 1,
          activeDispatchCount: 1,
          links: [
            {
              kind: 'dispatch',
              ref: 'ctx_v03',
              title: '实现侧边栏组件',
              state: 'working',
              agent: 'claude'
            }
          ],
          updatedAt: NOW - 1_000,
          createdAt: NOW - 60_000,
          closedAt: null
        },
        {
          uid: 'item-99-done',
          number: 99,
          botId: 'bot-leeonn',
          botName: 'Leeonn',
          title: '历史已结项任务（同对话）',
          status: 'done',
          doneMeans: '已完成验收',
          question: null,
          waitReason: null,
          chatId: '47cce41b-f94a-42da-9e66-2ab68a81691a',
          chatHandle: 'orca_session_id:47cce41b-f94a-42da-9e66-2ab68a81691a',
          chatTitle: 'Compare Deepseek Harness And Orca',
          dispatchCount: 0,
          activeDispatchCount: 0,
          links: [],
          updatedAt: NOW - 500_000,
          createdAt: NOW - 600_000,
          closedAt: NOW - 500_000
        }
      ],
      botWorks: [
        {
          id: 'work-1',
          botName: 'Leeonn',
          dispatchId: 'ctx_v03',
          title: '实现侧边栏组件',
          agent: 'claude',
          state: 'working',
          workspace: 'alpha-feat-ui',
          server: null,
          startedAt: NOW - 60_000,
          sourceTitle: 'Compare Deepseek Harness And Orca'
        }
      ]
    }),
    async showBotItem(id) {
      showCalls += 1
      if (Number(id) === 100) {
        return {
          ok: true,
          detail: {
            item: {
              uid: 'item-100',
              number: 100,
              botId: 'bot-leeonn',
              botName: 'Leeonn',
              title: '升级全局 Agent 总览 v0.3',
              status: 'in_progress',
              description: '任务背景说明',
              doneMeans: '完成任务卡进度条与独立详情页',
              question: null,
              waitReason: null,
              chatId: '47cce41b-f94a-42da-9e66-2ab68a81691a',
              chatHandle: 'orca_session_id:47cce41b-f94a-42da-9e66-2ab68a81691a',
              chatTitle: 'Compare Deepseek Harness And Orca',
              dispatchCount: 1,
              activeDispatchCount: 1,
              links: [
                {
                  kind: 'dispatch',
                  ref: 'ctx_v03',
                  title: '实现侧边栏组件',
                  state: 'working',
                  agent: 'claude',
                  startedAt: NOW - 60_000
                }
              ],
              updatedAt: NOW - 1_000,
              createdAt: NOW - 60_000,
              closedAt: null
            },
            fullDescription: '完整任务背景说明（不截断）',
            fullDoneMeans: '完成任务卡进度条与独立详情页并跑通全量验证',
            fullQuestion: null,
            questionOptions: [],
            fullWaitReason: null,
            fullCloseNote: null,
            events: [
              {
                id: 'e1',
                kind: 'made',
                actorKind: 'bot',
                actorName: 'Leeonn',
                summary: '创建任务卡',
                body: null,
                at: NOW - 60_000
              },
              {
                id: 'e2',
                kind: 'commented',
                actorKind: 'bot',
                actorName: 'Leeonn',
                summary: '进展备注',
                body: '- [x] 完成协议扩展\n- [ ] 实现详情页',
                at: NOW - 5_000
              }
            ]
          }
        }
      }
      return { ok: false, error: '未找到目标条目' }
    }
  })

  // Include a Bot folder workspace for Leeonn so item-99-done resolves to Bot folder fallback
  const host = mockHost({
    results: {
      'project.list': {
        projects: [
          {
            id: 'proj-alpha',
            name: 'Alpha Web',
            kind: 'git',
            hostId: 'local',
            path: '/Users/dev/code/alpha'
          }
        ],
        truncated: false
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-alpha-feat',
            kind: 'worktree',
            name: 'alpha-feat-ui',
            project: 'Alpha Web',
            projectId: 'proj-alpha',
            path: '/Users/dev/code/alpha-wt/feat-ui',
            branch: 'feat/ui',
            hostId: 'local',
            status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: NOW - 10_000 }
          },
          {
            id: 'folder:leeonn',
            kind: 'folder',
            name: 'Leeonn',
            project: 'Bots',
            projectId: null,
            path: '/Users/leeon/.orca/bots/leeonn',
            branch: null,
            hostId: 'local',
            status: { state: 'done', unread: false, terminalCount: 0, lastActivityAt: NOW - 20_000 }
          }
        ],
        truncated: false
      },
      'workspace.readContext': null,
      'terminal.list': { terminals: [{ id: 'term-alpha-feat', title: 'Claude · UI' }], truncated: false },
      'agents.list': (params?: { workspaceId?: string }) => {
        if (params?.workspaceId === 'ws-alpha-feat') {
          return {
            agents: [
              {
                terminalId: 'term-alpha-feat',
                title: '实现侧边栏组件',
                agent: 'claude',
                state: 'working',
                stateStartedAt: NOW - 30_000,
                sessionId: 'sess-alpha-working'
              }
            ]
          }
        }
        return { agents: [] }
      },
      'agent.listSessions': { sessions: [], truncated: false },
      'automation.list': { automations: [], truncated: false },
      'workspace.open': { opened: true },
      'statusBar.update': { ok: true }
    }
  })

  const worker = await mountWorker(main, { host })
  let snapshot = await worker.request('monitor.getSnapshot', { forceRefresh: true })

  // Active item #100 prefetched item-checklist progress (50%) and resolved project worktree workspace
  const item100Initial = snapshot.botItems.find((b) => b.number === 100)
  assert.ok(item100Initial)
  assert.equal(item100Initial.progress?.source, 'item-checklist')
  assert.equal(item100Initial.progress?.percent, 50)
  assert.equal(item100Initial.workspaceId, 'ws-alpha-feat')
  assert.equal(item100Initial.workspaceName, 'alpha-feat-ui')

  // Closed item #99 in SAME chat does NOT inherit live progress, shows 100% done, and falls back to Leeonn folder workspace!
  const item99 = snapshot.botItems.find((b) => b.number === 99)
  assert.ok(item99)
  assert.equal(item99.progress?.source, 'phase')
  assert.equal(item99.progress?.percent, 100)
  assert.equal(item99.workspaceId, 'folder:leeonn')
  assert.equal(item99.workspaceName, 'Leeonn')

  // Fire live Agent TodoWrite hook -> upgrades item #100 to Priority 1 (`agent-todo`, 75%)
  await worker.hooks.fire('agent.tool.before', {
    agent: 'claude',
    workspaceId: 'ws-alpha-feat',
    terminalId: 'term-alpha-feat',
    tool: 'TodoWrite',
    input: {
      todos: [
        { content: '扩展协议', status: 'completed' },
        { content: '采集详情', status: 'completed' },
        { content: '渲染详情页', status: 'completed' },
        { content: '运行验证', status: 'in_progress' }
      ]
    },
    callId: 'call-todo-v03'
  })

  snapshot = await worker.request('monitor.getSnapshot')
  const item100Live = snapshot.botItems.find((b) => b.number === 100)
  assert.equal(item100Live?.progress?.source, 'agent-todo')
  assert.equal(item100Live?.progress?.percent, 75)
  assert.equal(item100Live?.progress?.currentStepTitle, '运行验证')

  // Even after the turn finishes (working -> idle), recentProgressIndex retains latest agent-todo for item #100!
  await worker.emit('agent.status.changed', {
    workspaceId: 'ws-alpha-feat',
    workspaceListId: 'ws-alpha-feat',
    paneKey: 'pane-feat',
    terminalId: 'term-alpha-feat',
    state: 'done',
    receivedAt: NOW + 1_000
  })

  const detailCached = await worker.request('monitor.getTaskDetail', {
    botName: 'Leeonn',
    number: 100
  })
  assertPanelJson(detailCached)
  assert.equal(Object.hasOwn(detailCached, 'error'), false)
  assert.equal(detailCached.ok, true)
  assert.equal(detailCached.fromCache, true)
  assert.equal(detailCached.item.progress?.source, 'agent-todo')
  assert.equal(detailCached.item.progress?.percent, 75)
  assert.equal(detailCached.fullDescription, '完整任务背景说明（不截断）')
  assert.equal(detailCached.events.length, 2)
  assert.equal(detailCached.events[0].id, 'e2') // newest first!
  assert.equal(detailCached.linkedAgents.length, 1)
  assert.equal(detailCached.recentTools.length, 1)

  const prevShowCalls = showCalls
  const detailForced = await worker.request('monitor.getTaskDetail', {
    botName: 'Leeonn',
    number: 100,
    forceRefresh: true
  })
  assertPanelJson(detailForced)
  assert.equal(Object.hasOwn(detailForced, 'error'), false)
  assert.equal(detailForced.fromCache, false)
  assert.equal(showCalls, prevShowCalls + 1)

  // Missing item degrades gracefully with ok: false and Chinese error
  const missingDetail = await worker.request('monitor.getTaskDetail', {
    botName: 'Leeonn',
    number: 404
  })
  assertPanelJson(missingDetail)
  assert.equal(missingDetail.ok, false)
  assert.match(missingDetail.error ?? '', /未找到/)

  await worker.deactivate()
})

test('workspace errors give a short failure, never a false success', async () => {
  setOrcaCliCollectorOverride(emptyCliCollector())
  const host = mockHost({ results: {
    'workspace.open': () => { throw new Error('selector_not_found') }
  } })
  const worker = await mountWorker(main, { host })
  const result = await worker.request('monitor.focusTask', { workspaceId: 'stale', sessionId: 'chat' })
  assert.equal(result.workspaceOpened, false)
  assert.equal(result.ok, false)
  assert.equal(result.message, '未能打开工作区，请刷新后重试')
  await worker.deactivate()
})

test('routes chats, source Bot folders, terminal failures and paired hosts independently', async () => {
  const switchCalls: { terminalHandle: string; environment?: string | null }[] = []
  setOrcaCliCollectorOverride({
    ...emptyCliCollector({
      hosts: [
        { id: 'env-h800', name: 'h800-lck', isLocal: false, reachable: true, error: null, agentCount: 1, workingCount: 0 },
        { id: 'env-2', name: 'h800-2-lck', isLocal: false, reachable: false, error: 'remote_runtime_unavailable', agentCount: 0, workingCount: 0 }
      ],
      agents: [{
        key: 'bot-chat', botHome: true, alternateTitles: [], terminalId: null, sessionId: 'source', paneKey: null, agent: 'codex',
        hostId: 'local', hostName: '本机', isRemote: false, worktreeId: 'folder:bot',
        repoName: 'Bots', workspaceName: 'Leeonn', workspaceKind: 'folder', botName: 'Leeonn',
        path: '/Users/test/.orca/bots/leeonn', branch: null, title: 'source', taskTitle: null,
        state: 'idle', outcome: null, startedAt: null, updatedAt: NOW, unread: false,
        lastAsked: null, lastSaid: null, toolName: null, toolInputSummary: null
      }]
    }),
    async switchTerminal(params) {
      switchCalls.push(params)
      return params.terminalHandle === 'term_bad'
        ? { ok: false, errorCode: 'not_navigated', errorMessage: 'raw_error' } : { ok: true }
    }
  })

  const host = mockHost({
    results: {
      'project.list': { projects: [], truncated: false },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-local',
            kind: 'worktree',
            name: 'main',
            project: 'demo',
            projectId: null,
            path: '/Users/dev/demo',
            branch: 'main',
            hostId: 'local',
            status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: NOW }
          }
        ],
        truncated: false
      },
      'workspace.readContext': null,
      'terminal.list': { terminals: [], truncated: false },
      'agents.list': { agents: [] },
      'agent.listSessions': { sessions: [], truncated: false },
      'automation.list': { automations: [], truncated: false },
      'workspace.open': { opened: true },
      'terminal.focus': () => ({ focused: false }),
      'statusBar.update': { ok: true }
    }
  })

  const worker = await mountWorker(main, { host })
  await worker.request('monitor.getSnapshot', { forceRefresh: true })

  const local = { workspaceId: 'ws-local', isRemote: false }
  const remote = { ...local, hostId: 'env-h800', hostName: 'h800-lck', isRemote: true }
  const chat = { terminalHandle: 'orca_session_id:source', sessionId: 'source' }
  const localChat = await worker.request('monitor.focusTask', { ...local, ...chat })
  assert.equal(localChat.workspaceOpened, true)
  assert.equal(localChat.terminalFocused, false)
  assert.match(localChat.message ?? '', /请在左侧点选对话/)
  const bot = await worker.request('monitor.focusTask', { ...local, ...chat, sourceBot: 'Leeonn' })
  assert.equal(bot.workspaceOpened, true)
  assert.deepEqual(host.callsOf('workspace.open'), [{ workspaceId: 'ws-local' }, { workspaceId: 'folder:bot' }])
  const closed = await worker.request('monitor.focusTask', { sessionId: 'closed', sourceBot: 'Leeonn' })
  assert.equal(closed.terminalFocused, false)
  assert.match(closed.message ?? '', /来源对话未在当前列表/)
  const missing = await worker.request('monitor.focusTask', { ...chat, sessionId: 'closed', sourceBot: 'missing' })
  assert.equal(missing.ok, false)
  const remoteChat = await worker.request('monitor.focusTask', { ...remote, ...chat })
  assert.equal(remoteChat.ok, false)
  assert.match(remoteChat.message ?? '', /请在 h800-lck 下选择/)
  const offline = await worker.request('monitor.focusTask', { ...remote, hostId: 'env-2', terminalId: 'term_off' })
  assert.equal(offline.ok, false)
  assert.match(offline.message ?? '', /h800-2-lck 离线/)
  const unknown = await worker.request('monitor.focusTask', { ...remote, hostId: 'unpaired', terminalId: 'term_unknown' })
  assert.equal(unknown.ok, false)
  const remoteWs = await worker.request('monitor.focusTask', { ...remote, terminalId: 'term_remote', preferWorkspace: true })
  assert.equal(remoteWs.ok, false)
  assert.equal(switchCalls.length, 0)
  const localTerm = await worker.request('monitor.focusTask', { ...local, terminalId: 'term_local' })
  const remoteTerm = await worker.request('monitor.focusTask', { ...remote, terminalId: 'term_remote' })
  assert.equal(localTerm.terminalFocused, true)
  assert.equal(remoteTerm.terminalFocused, true)
  assert.deepEqual(switchCalls, [
    { terminalHandle: 'term_local' }, { terminalHandle: 'term_remote', environment: 'env-h800' }
  ])
  const failed = await worker.request('monitor.focusTask', { ...local, terminalId: 'term_bad' })
  assert.equal(failed.ok, false)
  assert.match(failed.message ?? '', /未确认切换/)
  assert.equal(host.callsOf('workspace.open').length, 3)
  assert.equal(host.callsOf('terminal.focus').length, 0)
  assert.equal((await worker.request('monitor.copyId', { value: 'bad\nvalue' })).ok, false)
  await worker.deactivate()
})

test('v0.3 regression: deduplicates restarted dual-session working cards with same host, workspacePath, agent, and title while keeping distinct titles', async () => {
  setOrcaCliCollectorOverride(
    emptyCliCollector({
      agents: [
        {
          key: 'cli:local:old-session-before-restart',
          hostId: 'local',
          hostName: '本机',
          isRemote: false,
          worktreeId: 'folder:leeonn',
          repoName: 'Bots',
          workspaceName: 'Leeonn',
          workspaceKind: 'folder',
          path: '/Users/leeon/.orca/bots/leeonn/',
          branch: null,
          botName: 'Leeonn',
          paneKey: 'structured-agent-session-old-session-1111:inner-old-1111',
          terminalId: null,
          terminalHandle: null,
          sessionId: 'old-session-1111',
          agent: 'antigravity',
          title: 'Compare Deepseek Harness And Orca',
          taskTitle: null,
          alternateTitles: ['Compare Deepseek Harness And Orca'],
          state: 'working',
          outcome: null,
          startedAt: NOW - 120_000,
          updatedAt: NOW - 60_000,
          unread: false,
          lastAsked: '旧重启前的提问',
          lastSaid: null,
          toolName: null,
          toolInputSummary: null
        },
        {
          key: 'cli:local:distinct-session-2',
          hostId: 'local',
          hostName: '本机',
          isRemote: false,
          worktreeId: 'folder:leeonn',
          repoName: 'Bots',
          workspaceName: 'Leeonn',
          workspaceKind: 'folder',
          path: '/Users/leeon/.orca/bots/leeonn',
          branch: null,
          botName: 'Leeonn',
          paneKey: 'structured-agent-session-distinct-2222:inner-2222',
          terminalId: null,
          terminalHandle: null,
          sessionId: 'distinct-2222',
          agent: 'antigravity',
          title: '另一个并行独立对话',
          taskTitle: null,
          alternateTitles: ['另一个并行独立对话'],
          state: 'working',
          outcome: null,
          startedAt: NOW - 20_000,
          updatedAt: NOW - 3_000,
          unread: false,
          lastAsked: '并行讨论其他话题',
          lastSaid: null,
          toolName: null,
          toolInputSummary: null
        }
      ]
    })
  )

  const host = mockHost({
    results: {
      'project.list': { projects: [], truncated: false },
      'workspace.list': {
        workspaces: [
          {
            id: 'folder:leeonn',
            kind: 'folder',
            name: 'Leeonn',
            project: 'Bots',
            projectId: null,
            path: '/Users/leeon/.orca/bots/leeonn',
            branch: null,
            hostId: 'local',
            status: { state: 'working', unread: true, terminalCount: 0, lastActivityAt: NOW - 1_000 }
          }
        ],
        truncated: false
      },
      'workspace.readContext': null,
      'terminal.list': { terminals: [], truncated: false },
      'agents.list': {
        agents: [
          {
            // Old sessionId still reported as working alongside new sessionId after restart
            terminalId: null,
            title: 'Compare Deepseek Harness And Orca',
            agent: 'antigravity',
            state: 'working',
            stateStartedAt: NOW - 120_000,
            sessionId: 'old-session-1111'
          },
          {
            // New sessionId after Orca restart! Same workspace, agent, and title!
            terminalId: null,
            title: 'Compare Deepseek Harness And Orca',
            agent: 'antigravity',
            state: 'working',
            stateStartedAt: NOW - 5_000,
            sessionId: 'new-session-9999'
          }
        ]
      },
      'agent.listSessions': {
        sessions: [
          {
            sessionId: 'old-session-1111',
            agent: 'antigravity',
            title: 'Compare Deepseek Harness And Orca',
            workspaceId: 'folder:leeonn',
            hostId: 'local',
            branch: null,
            createdAt: NOW - 120_000,
            updatedAt: NOW - 60_000,
            messageCount: 42,
            totalTokens: 88_000,
            running: true
          },
          {
            sessionId: 'new-session-9999',
            agent: 'antigravity',
            title: 'Compare Deepseek Harness And Orca',
            workspaceId: 'folder:leeonn',
            hostId: 'local',
            branch: null,
            createdAt: NOW - 10_000,
            updatedAt: NOW - 1_000,
            messageCount: 12,
            totalTokens: 15_000,
            running: true
          }
        ],
        truncated: false
      },
      'automation.list': { automations: [], truncated: false },
      'statusBar.update': { ok: true }
    }
  })

  const worker = await mountWorker(main, { host })
  const snapshot = await worker.request('monitor.getSnapshot', { forceRefresh: true })

  const compareCards = snapshot.tasks.filter(
    (t) => t.title === 'Compare Deepseek Harness And Orca' && t.state === 'working'
  )
  // Deduplicated into exactly ONE working card, preserving max messageCount/totalTokens & unread!
  assert.equal(compareCards.length, 1)
  assert.equal(compareCards[0].messageCount, 42)
  assert.equal(compareCards[0].totalTokens, 88_000)
  assert.equal(compareCards[0].unread, true)

  // Distinct title in same workspace is NOT merged
  const distinctCards = snapshot.tasks.filter((t) => t.title === '另一个并行独立对话')
  assert.equal(distinctCards.length, 1)
  assert.equal(snapshot.counts.working, 2)

  await worker.deactivate()
})

test('v0.3.1: merges local and remote CLI repos into hostProjects & projects, preserving 0-conversation remote projects and multi-host ownership', async () => {
  setOrcaCliCollectorOverride(
    emptyCliCollector({
      hosts: [
        { id: 'local', name: '本机', isLocal: true, reachable: true, error: null, agentCount: 0, workingCount: 0, projectCount: 2 },
        { id: 'env-b300', name: 'b300-lck', isLocal: false, reachable: true, error: null, agentCount: 1, workingCount: 0, projectCount: 2 },
        { id: 'env-h800', name: 'h800-lck', isLocal: false, reachable: true, error: null, agentCount: 0, workingCount: 0, projectCount: 1 }
      ],
      repos: [
        {
          // Overlaps with local Host API proj-alpha by normalized path -> must deduplicate cleanly
          repoId: 'proj-alpha',
          displayName: 'Alpha Web',
          path: '/Users/dev/code/alpha',
          kind: 'git',
          hostId: 'local',
          hostLabel: '本机',
          isRemote: false
        },
        {
          repoId: 'repo-roboserve-local',
          displayName: 'roboserve',
          path: '/Users/dev/code/roboserve',
          kind: 'folder',
          hostId: 'local',
          hostLabel: '本机',
          isRemote: false
        },
        {
          repoId: 'repo-b300-noca',
          displayName: 'roboserve-noca-8700',
          path: '/root/workspace/roboserve-noca-8700',
          kind: 'folder',
          hostId: 'env-b300',
          hostLabel: 'b300-lck',
          isRemote: true
        },
        {
          // 0-conversation remote project!
          repoId: 'repo-b300-dev',
          displayName: 'b300-develop',
          path: '/home/lichangkang/b300-develop',
          kind: 'folder',
          hostId: 'env-b300',
          hostLabel: 'b300-lck',
          isRemote: true
        },
        {
          // Same displayName as local `roboserve` on another host -> both kept with multi-host hostNames!
          repoId: 'repo-h800-roboserve',
          displayName: 'roboserve',
          path: '/home/lichangkang/roboserve',
          kind: 'git',
          hostId: 'env-h800',
          hostLabel: 'h800-lck',
          isRemote: true
        }
      ],
      agents: [
        {
          key: 'cli:env-b300:sess-b300-idle',
          hostId: 'env-b300',
          hostName: 'b300-lck',
          isRemote: true,
          worktreeId: 'repo-b300-noca::/root/workspace/roboserve-noca-8700',
          repoId: 'repo-b300-noca',
          repoName: 'roboserve-noca-8700',
          workspaceName: 'roboserve-noca-8700',
          workspaceKind: 'worktree',
          path: '/root/workspace/roboserve-noca-8700',
          branch: null,
          botName: null,
          paneKey: 'structured-agent-session-8821ea77',
          terminalId: null,
          terminalHandle: null,
          sessionId: '8821ea77',
          agent: 'antigravity',
          title: '核对 B300 8772 部署与算法文档对齐',
          taskTitle: null,
          alternateTitles: ['核对 B300 8772 部署与算法文档对齐'],
          state: 'idle',
          outcome: 'success',
          startedAt: NOW - 120_000,
          updatedAt: NOW - 30_000,
          unread: false,
          lastAsked: '怎么training free的只跑4步去噪？',
          lastSaid: '推理时可以直接将 ODE 步数改为 4 步。',
          toolName: null,
          toolInputSummary: null
        }
      ]
    })
  )

  const host = createMultiProjectHost()
  const worker = await mountWorker(main, { host })
  const snapshot = await worker.request('monitor.getSnapshot', { forceRefresh: true })

  // hostProjects contains local Host API (Alpha Web, Beta API) + local CLI (roboserve, deduped Alpha Web) + remote CLI (roboserve-noca-8700, b300-develop, h800 roboserve) = 6 entries
  const hostProjects = snapshot.hostProjects ?? []
  assert.equal(hostProjects.length, 6)
  assert.equal(
    hostProjects.filter((p) => p.hostId === 'local' && p.displayName === 'Alpha Web').length,
    1
  )

  // Empty remote project b300-develop is retained in both hostProjects and projects
  const b300Dev = snapshot.projects.find((p) => p.name === 'b300-develop')
  assert.ok(b300Dev)
  assert.equal(b300Dev.hostId, 'env-b300')
  assert.equal(b300Dev.hostName, 'b300-lck')
  assert.equal(b300Dev.isRemote, true)
  assert.deepEqual(b300Dev.hostNames, ['b300-lck'])

  // Shared project name `roboserve` records both hosts in hostNames
  const roboserveProjects = snapshot.projects.filter((p) => p.name === 'roboserve')
  assert.equal(roboserveProjects.length, 2)
  assert.ok(roboserveProjects[0].hostNames?.includes('本机'))
  assert.ok(roboserveProjects[0].hostNames?.includes('h800-lck'))

  // HostStatus.projectCount accurately reflects merged project counts
  assert.equal(snapshot.hosts.find((h) => h.name === '本机')?.projectCount, 3)
  assert.equal(snapshot.hosts.find((h) => h.name === 'b300-lck')?.projectCount, 2)
  assert.equal(snapshot.hosts.find((h) => h.name === 'h800-lck')?.projectCount, 1)

  // Remote idle task binds to canonical remote projectId
  const b300Task = snapshot.tasks.find((t) => t.sessionId === '8821ea77')
  assert.ok(b300Task)
  assert.equal(b300Task.projectId, 'env-b300:repo-b300-noca')
  assert.equal(b300Task.projectName, 'roboserve-noca-8700')
  assert.equal(b300Task.state, 'idle')

  await worker.deactivate()
})

test('real Bot source mapping, local worktree with a Bot owner, remote routing and re-entry', async () => {
  const local = parseWorktreePsResult({ worktrees: [
    { workspaceKind: 'folder-workspace', bot: 'Leeonn', botHome: true, worktreeId: 'folder:cli',
      path: '/Users/dev/code/alpha/', agents: [{ orcaSessionId: 'bot-chat' }] },
    { bot: 'Workerr', worktreeId: 'ws-beta-hotfix', repo: 'Beta', displayName: 'beta-hotfix',
      agents: [{ orcaSessionId: 'repo-chat', conversationName: 'Specific' }] }
  ] }, { id: 'local', name: '本机', isRemote: false }, NOW)
  const remote = parseWorktreePsResult({ worktrees: [
    { worktreeId: 'remote-dev', repo: 'h800-develop', displayName: 'develop',
      agents: [{ orcaSessionId: 'remote-chat', conversationName: 'Specific' }] }
  ] }, { id: 'env', name: 'h800-lck', isRemote: true }, NOW)
  const calls: string[] = []
  const collector = emptyCliCollector({
    hosts: [{ id: 'env', name: 'h800-lck', isLocal: false, reachable: true, error: null, agentCount: 1, workingCount: 0 }],
    agents: [...local, ...remote]
  })
  setOrcaCliCollectorOverride({
    ...collector,
    async resolveSession(session) {
      return session === 'provider-id' ? 'bot-chat' : null
    },
    async openBotChat(bot, session, reopen) {
      calls.push(bot + '/' + session)
      if (session === 'gone') return 'missing'
      return session === 'closed' && !reopen ? 'closed' : 'focused'
    },
    async navigateDesktop(target) {
      calls.push(target.hostId + '/' + target.workspaceKey + '/' + target.chat?.title)
      if (target.openLocal) await target.openLocal()
      return { ok: true, workspaceOpened: true, message: '已跳转' }
    }
  })
  const host = createMultiProjectHost()
  const worker = await mountWorker(main, { host })
  const snapshot = await worker.request('monitor.getSnapshot', { forceRefresh: true })
  assert.equal(snapshot.tasks.find(t => t.sessionId === 'sess-history-1')?.canResume, true)
  const bot = { workspaceId: 'ws-alpha-main', sessionId: 'provider-id', hostId: 'runtime:local' }
  const first = worker.request('monitor.focusTask', bot)
  const second = worker.request('monitor.focusTask', bot)
  assert.equal((await first).ok, true)
  assert.equal((await second).ok, false)
  assert.equal(calls.length, 1)
  const closed = { sourceBot: 'Leeonn', sessionId: 'closed' }
  assert.equal((await worker.request('monitor.focusTask', closed)).canReopen, true)
  assert.equal((await worker.request('monitor.focusTask', { ...closed, reopen: true })).ok, true)
  await worker.request('monitor.focusTask', { ...closed, sessionId: 'gone' })
  await worker.request('monitor.focusTask', { workspaceId: 'ws-beta-hotfix', sessionId: 'repo-chat' })
  await worker.request('monitor.focusTask', {
    workspaceId: 'remote-dev', hostId: 'runtime:env', sessionId: 'remote-chat', isRemote: true
  })
  assert.deepEqual(calls, ['Leeonn/bot-chat', 'Leeonn/closed', 'Leeonn/closed', 'Leeonn/gone',
    'local/ws-beta-hotfix/Specific', 'env/remote-dev/Specific'])
  assert.deepEqual(host.callsOf('workspace.open'), [{ workspaceId: 'ws-alpha-main' }, { workspaceId: 'ws-beta-hotfix' }])
  await worker.deactivate()
})

test('workspace opened:false, permission errors, invalid clipboard values and CLI errors never claim success', async () => {
  const agents = parseWorktreePsResult({ worktrees: [{ worktreeId: 'wt', agents: [{ orcaSessionId: 'chat' }] }] },
    { id: 'local', name: '本机', isRemote: false }, NOW)
  setOrcaCliCollectorOverride({
    ...emptyCliCollector({ agents }),
    async navigateDesktop() { throw new Error('accessibility_permission_denied') },
    async switchTerminal() { return { ok: false, errorCode: 'terminal_handle_stale' } }
  })
  const host = mockHost({ results: { 'workspace.open': { opened: false } } })
  const worker = await mountWorker(main, { host })
  await worker.request('monitor.getSnapshot', { forceRefresh: true })
  const res = await worker.request('monitor.focusTask', { workspaceId: 'wt' })
  assert.equal(res.ok, false)
  assert.equal(res.workspaceOpened, false)
  const permission = await worker.request('monitor.focusTask', { workspaceId: 'wt', sessionId: 'chat' })
  assert.match(permission.message ?? '', /辅助功能/)
  const terminal = await worker.request('monitor.focusTask', { terminalId: 'term_abc' })
  assert.match(terminal.message ?? '', /已关闭/)
  assert.equal((await worker.request('monitor.copyId', { value: null as unknown as string })).ok, false)
  await worker.deactivate()
})

test('list transitions retire stale active details, including late responses and equal timestamps', async () => {
  const original: BotItem = {
    uid: 'follow-up', number: 108, botId: 'owner', botName: 'Leeonn', title: '发版',
    chatId: 'source', chatTitle: '来源', status: 'in_progress', question: null, waitReason: null,
    doneMeans: null, dispatchCount: 0, activeDispatchCount: 0, links: [],
    createdAt: NOW - 1000, updatedAt: NOW, closedAt: null
  }
  let current = original
  let hold: Promise<void> | undefined
  let release!: () => void
  let started!: () => void
  const showing = new Promise<void>(resolve => { started = resolve })
  const collector = emptyCliCollector()
  setOrcaCliCollectorOverride({
    async collect() { return { ...await collector.collect(), botItems: [current] } },
    async showBotItem() {
      if (hold) {
        started()
        await hold
      }
      return { ok: true, detail: {
        item: original, fullDescription: '进行中的旧描述', fullDoneMeans: null, fullQuestion: null,
        fullWaitReason: null, fullCloseNote: null, questionOptions: [], events: []
      } }
    }
  })
  const worker = await mountWorker(main, { host: createMultiProjectHost() })
  const refresh = () => worker.request('monitor.getSnapshot', { forceRefresh: true })
  const ref = { uid: original.uid, number: original.number, botName: original.botName }
  assert.equal((await refresh()).counts.activeBotItems, 1)
  assert.equal((await worker.request('monitor.getTaskDetail', ref)).fromCache, true)
  hold = new Promise<void>(resolve => { release = resolve })
  const pending = worker.request('monitor.getTaskDetail', { ...ref, forceRefresh: true })
  await showing
  current = { ...original, status: 'done', closedAt: NOW }
  const done = await refresh()
  release()
  hold = undefined
  assert.equal(done.counts.activeBotItems, 0)
  assert.equal(done.botItems[0].status, 'done')
  const detail = await pending
  assert.equal(detail.item.status, 'done')
  assert.equal(detail.fullDescription, null)
  assert.equal((await worker.request('monitor.getSnapshot')).counts.activeBotItems, 0)
  current = original
  assert.equal((await refresh()).counts.activeBotItems, 1)
  assert.equal((await worker.request('monitor.getTaskDetail', ref)).fromCache, true)
  for (const status of ['cancelled', 'waiting', 'needs_you', 'in_progress'] as const) {
    current = { ...original, status, updatedAt: NOW + 1000 }
    const snapshot = await refresh()
    assert.equal(snapshot.botItems[0].status, status)
    assert.equal(snapshot.counts.activeBotItems, status === 'in_progress' || status === 'waiting' ? 1 : 0)
    assert.equal(snapshot.counts.botNeedsYou, status === 'needs_you' ? 1 : 0)
    const latest = await worker.request('monitor.getTaskDetail', ref)
    assert.equal(latest.item.status, status)
    assert.equal(latest.item.updatedAt, current.updatedAt)
    assert.equal(latest.fromCache, false)
  }
  await worker.deactivate()
})

test('monitor.track persists across worker restarts and handles changes on the same paired session', async () => {
  const host = mockHost()
  const rows = (prompt: string, updatedAt: number) => parseWorktreePsResult({ worktrees: [
    { worktreeId: 'remote', displayName: 'develop', agents: [{ orcaSessionId: 'sample', prompt, updatedAt,
      progress: { steps: [{ title: '测试', status: 'pending' }] } }] }
  ] }, { id: 'remote', name: 'host', isRemote: true }, NOW)
  let agents = rows('v1', NOW)
  setOrcaCliCollectorOverride({ collect: async () => emptyCliCollector({ agents }).collect() })
  let w = await mountWorker(main, { host })
  const snapshot = await w.request('monitor.getSnapshot')
  const t = snapshot.tasks.find(t => t.sessionId === 'sample')!
  assert.equal(t.progress?.currentStepTitle, '测试')
  assert.equal(t.tracking?.status, 'tracked')
  const args = { key: t.tracking!.key, question: t.tracking!.question }
  const completed = await w.request('monitor.track', { ...args, action: 'complete' })
  assertPanelJson(completed)
  assert.ok(completed.ok)
  await w.deactivate()
  agents = rows('v1', NOW + 500)
  w = await mountWorker(main, { host })
  const get = async () => (await w.request('monitor.getSnapshot', { forceRefresh: true })).tasks
    .find(t => t.sessionId === 'sample')!.tracking!.status
  assert.equal(await get(), 'completed')
  agents = rows('v2', NOW + 1000)
  assert.equal(await get(), 'tracked')
  assert.deepEqual(w.refusals, [])
  await w.deactivate()
})

test('same-title parallel sessions survive runtime:local normalization and ignore ambiguous workspace plans', async () => {
  const host = createMultiProjectHost()
  const agents = parseWorktreePsResult({ worktrees: [
    { worktreeId: 'ws-alpha-feat', agents: [{ orcaSessionId: 'independent', state: 'working',
      agentType: 'claude', conversationName: '独立工作', updatedAt: NOW }] },
    { worktreeId: 'ws-beta-hotfix', agents: ['one', 'two'].map(orcaSessionId => ({
      orcaSessionId, state: 'working', conversationName: '相同任务名称', agentType: 'codex', updatedAt: NOW
    })) }
  ] }, { id: 'runtime:local', name: '本机', isRemote: false }, NOW)
  setOrcaCliCollectorOverride(emptyCliCollector({ agents }))
  const w = await mountWorker(main, { host })
  await w.request('monitor.getSnapshot')
  await w.hooks.fire('agent.tool.before', { agent: 'claude', workspaceId: 'ws-alpha-feat', terminalId: 'term-alpha-feat',
    tool: 'update_plan', input: { plan: [{ step: '只属于终端', status: 'pending' }] }, callId: 'exclusive' })
  const snapshot = await w.request('monitor.getSnapshot')
  assert.equal(snapshot.tasks.filter(t => t.title === '相同任务名称').length, 2)
  assert.equal(snapshot.tasks.find(t => t.sessionId === 'independent')?.progress, null)
  assert.equal(snapshot.tasks.find(t => t.terminalId === 'term-alpha-feat')?.progress?.currentStepTitle, '只属于终端')
  await w.deactivate()
})

test('worker keeps attention counts live across completion and rejects stale or unsafe tracking requests', async () => {
  const row = parseWorktreePsResult({ worktrees: [{ worktreeId: 'remote', agents: [
    { orcaSessionId: 'sample', prompt: '目标', updatedAt: NOW }
  ] }] }, { id: 'remote', name: 'host', isRemote: true }, NOW)[0]
  let visible = true
  setOrcaCliCollectorOverride({ collect: async () => emptyCliCollector({ agents: visible ? [row] : [] }).collect() })
  const w = await mountWorker(main, { host: mockHost() })
  const get = () => w.request('monitor.getSnapshot', { forceRefresh: true })
  const v = (await get()).tasks[0].tracking!
  const act = (action: 'join' | 'undo' | 'refresh' | 'complete') =>
    w.request('monitor.track', { action, key: v.key, question: v.question })
  assert.equal((await act('complete')).snapshot?.counts.idle, 0)
  for (const state of ['working', 'blocked', 'waiting', 'idle'] as const) {
    row.state = state
    row.outcome = state === 'idle' ? 'failure' : null
    const { counts, tasks } = await get()
    assert.equal(tasks[0].tracking?.status, 'completed')
    assert.equal(counts.agentAttention, state === 'working' ? 0 : 1)
    assert.equal(counts.working, state === 'working' ? 1 : 0)
  }
  assert.ok((await act('undo')).ok)
  assert.equal((await act('complete')).ok, false)
  row.outcome = 'success'
  await get()
  assert.ok((await act('complete')).ok)
  assert.ok((await act('join')).ok)
  assert.equal((await act('refresh')).ok, false)
  assert.equal((await w.request('monitor.setAI', { enabled: false })).snapshot?.aiEnabled, false)
  visible = false
  const offline = await get()
  assert.equal(offline.counts.agentAttention, 0)
  assert.equal(offline.counts.idle, 0)
  assert.ok(offline.tasks[0].tracking?.unavailable)
  await w.deactivate()
  const result = await act('complete').catch(() => null)
  assert.ok(result === null || result.ok === false)
})

test('damaged storage is reported without erasing it and a fresh worker can recover', async () => {
  setOrcaCliCollectorOverride(emptyCliCollector())
  const host = mockHost({ storage: { 'monitor.progress.v1': { tracked: [] } } })
  const w = await mountWorker(main, { host })
  assert.ok((await w.request('monitor.getSnapshot')).degraded.some(d => d.feature === 'storage'))
  assert.deepEqual(host.data().storage['monitor.progress.v1'], { tracked: [] })
  await w.deactivate()
  const healthy = await mountWorker(main, { host: mockHost() })
  assert.ok(!(await healthy.request('monitor.getSnapshot')).degraded.some(d => d.feature === 'storage'))
  await healthy.deactivate()
})
