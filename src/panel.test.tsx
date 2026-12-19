import { afterEach, assert, mockHost, mount, test, type TestPanel } from 'orca/testing'
import * as panel from './panel'
import type { MonitorSnapshot } from './protocol'

const NOW = 1_760_000_000_000

let view: TestPanel | undefined
afterEach(async () => {
  if (view) {
    await view.unmount()
    view = undefined
  }
})

function sampleMixedSnapshot(): MonitorSnapshot {
  return {
    updatedAt: NOW,
    focusedWorkspaceId: 'ws-alpha',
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
      },
      {
        id: 'ws-beta',
        kind: 'worktree',
        name: 'beta-hotfix',
        projectId: 'p-beta',
        projectName: 'Beta API',
        path: '/Users/dev/beta-wt/hotfix',
        branch: 'fix/sql',
        hostId: 'local',
        focused: false,
        terminalCount: 1,
        statusState: 'permission',
        unread: true,
        lastActivityAt: NOW - 5_000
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
        focused: false,
        unread: true,
        canFocus: true,
        canResume: false,
        messageCount: 6,
        totalTokens: 12_400,
        latestTool: {
          tool: 'Bash',
          status: 'running',
          inputSummary: 'command=psql -f migrate.sql',
          durationMs: null,
          startedAt: NOW - 4_000
        }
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
        terminalId: 't-alpha',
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
        focused: true,
        unread: false,
        canFocus: true,
        canResume: false,
        messageCount: 10,
        totalTokens: 19_000,
        latestTool: {
          tool: 'Edit',
          status: 'completed',
          inputSummary: 'path=src/panel.tsx',
          durationMs: 140,
          startedAt: NOW - 12_000
        }
      },
      {
        id: 'session:sess-done',
        source: 'session',
        workspaceId: 'ws-alpha',
        workspaceName: 'alpha-feat',
        workspaceKind: 'worktree',
        projectId: 'p-alpha',
        projectName: 'Alpha Web',
        branch: 'feat/dashboard',
        pathShort: '~/alpha-wt/feat',
        hostId: 'local',
        terminalId: null,
        terminalTitle: null,
        paneKey: null,
        sessionId: 'sess-done',
        agent: 'claude',
        title: '已完成的性能优化会话',
        taskTitle: null,
        state: 'done',
        outcome: 'success',
        startedAt: NOW - 600_000,
        updatedAt: NOW - 180_000,
        focused: true,
        unread: false,
        canFocus: true,
        canResume: true,
        messageCount: 18,
        totalTokens: 42_000,
        latestTool: null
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
      },
      {
        id: 'call:2',
        callId: '2',
        agent: 'codex',
        workspaceId: 'ws-alpha',
        workspaceName: 'alpha-feat',
        projectName: 'Alpha Web',
        terminalId: 't-alpha',
        tool: 'Edit',
        inputSummary: 'path=src/panel.tsx',
        outputSummary: 'ok=true',
        status: 'completed',
        startedAt: NOW - 12_000,
        finishedAt: NOW - 11_860,
        durationMs: 140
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
      total: 3,
      working: 1,
      attention: 1,
      blocked: 1,
      waiting: 0,
      done: 1,
      automations: 1,
      enabledAutomations: 1,
      toolsRunning: 1,
      toolsTotal: 2
    },
    degraded: [],
    capabilities: {
      canResume: true,
      canFocusWorkspace: true,
      canFocusTerminal: true,
      hasAutomations: true,
      hasSessions: true
    }
  }
}

function emptySnapshot(): MonitorSnapshot {
  return {
    updatedAt: NOW,
    focusedWorkspaceId: null,
    projects: [],
    workspaces: [],
    tasks: [],
    toolActivities: [],
    automations: [],
    counts: {
      total: 0,
      working: 0,
      attention: 0,
      blocked: 0,
      waiting: 0,
      done: 0,
      automations: 0,
      enabledAutomations: 0,
      toolsRunning: 0,
      toolsTotal: 0
    },
    degraded: [{ feature: 'automation.list', reason: '当前宿主不支持读取自动化任务列表' }],
    capabilities: {
      canResume: false,
      canFocusWorkspace: true,
      canFocusTerminal: true,
      hasAutomations: false,
      hasSessions: true
    }
  }
}

test('renders mixed multi-project state, highlights pending approvals, and supports tab/search filtering', async () => {
  const snapshot = sampleMixedSnapshot()
  const focusCalls: unknown[] = []
  const resumeCalls: unknown[] = []

  const host = mockHost({
    requests: {
      'monitor.getSnapshot': () => snapshot,
      'monitor.focusTask': (input) => {
        focusCalls.push(input)
        return { ok: true, workspaceOpened: true, terminalFocused: Boolean(input.terminalId), message: '已跳转到对应工作区与终端' }
      },
      'monitor.resumeSession': (input) => {
        resumeCalls.push(input)
        return { ok: true, terminalId: 't-new', started: true, message: '已恢复会话并聚焦到新终端' }
      },
      'monitor.clearToolActivities': () => ({
        ...snapshot,
        toolActivities: [],
        counts: { ...snapshot.counts, toolsRunning: 0, toolsTotal: 0 }
      })
    }
  })

  view = await mount(panel, { host })

  // Header + warning callout + pinned priority section
  assert.ok(view.find({ text: '全局 Agent 总览' }))
  assert.ok(view.find({ text: /有 1 个 Agent 会话等待处理/ }))
  assert.ok(view.find({ text: '优先处理（待审批 / 待回复）' }))
  assert.ok(view.find({ text: '等待审批执行 SQL 迁移' }))
  assert.ok(view.find({ text: '重构任务总览组件' }))
  assert.ok(view.find({ text: '已完成的性能优化会话' }))

  // Click jump on the blocked task
  await view.press({ testId: 'terminal:t-beta:focus' })
  assert.deepEqual(focusCalls, [{ workspaceId: 'ws-beta', terminalId: 't-beta' }])
  assert.ok(view.find({ text: '已跳转到对应工作区与终端' }))

  // Click resume on the finished session
  await view.press({ testId: 'session:sess-done:resume' })
  assert.deepEqual(resumeCalls, [
    { workspaceId: 'ws-alpha', agent: 'claude', sessionId: 'sess-done' }
  ])
  assert.ok(view.find({ text: '已恢复会话并聚焦到新终端' }))

  // Switch to 待处理 tab
  await view.select({ label: '状态视图' }, 'attention')
  assert.ok(view.find({ text: '等待审批执行 SQL 迁移' }))
  assert.equal(view.find({ text: '重构任务总览组件' }), null)

  // Switch to 工具动态 tab and clear tool activities
  await view.select({ label: '状态视图' }, 'tools')
  assert.ok(view.find({ text: /command=psql -f migrate\.sql/ }))
  assert.ok(view.find({ text: /140 ms/ }))
  await view.press({ testId: 'tools:clear' })
  assert.ok(view.find({ type: 'EmptyState', label: '暂无工具调用动态' }))

  // Switch to 自动化 tab
  await view.select({ label: '状态视图' }, 'automations')
  assert.ok(view.find({ text: '每日依赖安全扫描' }))
  assert.ok(view.find({ text: '0 9 * * 1-5' }))

  // Switch back to 全部 and test project filter + keyword search filtering
  await view.select({ label: '状态视图' }, 'all')
  await view.select({ label: '按项目筛选' }, 'Alpha Web')
  assert.ok(view.find({ text: '重构任务总览组件' }))
  assert.equal(view.find({ text: '等待审批执行 SQL 迁移' }), null)
  await view.select({ label: '按项目筛选' }, '__all__')

  await view.type({ label: '搜索任务' }, 'SQL', { replace: true })
  assert.ok(view.find({ text: '等待审批执行 SQL 迁移' }))
  assert.equal(view.find({ text: '重构任务总览组件' }), null)

  // Toggle project grouping off and clear search
  await view.type({ label: '搜索任务' }, '', { replace: true })
  await view.toggle({ label: '按项目分组' })
  assert.ok(view.find({ text: '等待审批执行 SQL 迁移' }))
  assert.ok(view.find({ text: '重构任务总览组件' }))

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
})

test('renders empty state and degradation callout cleanly, and reacts to pushed monitor.snapshot updates', async () => {
  const host = mockHost({
    requests: {
      'monitor.getSnapshot': () => emptySnapshot()
    }
  })

  view = await mount(panel, { host })
  assert.ok(view.find({ type: 'EmptyState', label: '当前无活跃或历史任务' }))
  assert.ok(view.find({ label: '部分可选能力已降级' }) || view.find({ text: /自动化任务列表/ }))

  // Worker pushes a real-time snapshot update with active tasks
  await view.post('monitor.snapshot', sampleMixedSnapshot())
  assert.ok(view.find({ text: '等待审批执行 SQL 迁移' }))
  assert.equal(view.find({ type: 'EmptyState', label: '当前无活跃或历史任务' }), null)

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
})
