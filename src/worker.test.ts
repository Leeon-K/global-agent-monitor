import { assert, hostError, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

const NOW = 1_760_000_000_000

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
            hostId: 'local',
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
                sessionId: 'sess-alpha-done'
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
            hostId: 'local',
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

test('aggregates multiple projects/worktrees/agents and sorts blocked/waiting before working and done', async () => {
  const host = createMultiProjectHost()
  const worker = await mountWorker(main, { host })

  const snapshot = await worker.request('monitor.getSnapshot', { forceRefresh: true })

  assert.equal(snapshot.projects.length, 2)
  assert.equal(snapshot.workspaces.length, 3)
  assert.equal(snapshot.automations.length, 1)
  assert.equal(snapshot.counts.blocked, 1)
  assert.equal(snapshot.counts.waiting, 0)
  assert.equal(snapshot.counts.attention, 1)
  assert.equal(snapshot.counts.working, 1)
  assert.equal(snapshot.counts.done, 2) // 1 live done + 1 historical session
  assert.equal(snapshot.counts.total, 4)

  // Priority order: blocked -> working -> done (live agent) -> done (history session)
  assert.deepEqual(
    snapshot.tasks.map((t) => [t.state, t.projectName, t.source]),
    [
      ['blocked', 'Beta API', 'agent'],
      ['working', 'Alpha Web', 'agent'],
      ['done', 'Alpha Web', 'agent'],
      ['done', 'Beta API', 'session']
    ]
  )

  // Enriched with task title, session stats, and resumable flag
  assert.equal(snapshot.tasks[0].title, '生产 auth 权限热修')
  assert.equal(snapshot.tasks[1].messageCount, 12)
  assert.equal(snapshot.tasks[1].totalTokens, 24_500)
  assert.equal(snapshot.tasks[1].focused, true)
  assert.equal(snapshot.tasks[2].canResume, true)
  assert.equal(snapshot.tasks[3].canResume, true)

  // Status bar updated with attention + working summary
  const statusCalls = host.callsOf('statusBar.update')
  assert.ok(statusCalls.length >= 1)
  const latestStatus = statusCalls[statusCalls.length - 1] as {
    id: string
    text: string
    tone: string
  }
  assert.equal(latestStatus.id, 'monitor-summary')
  assert.equal(latestStatus.tone, 'warning')
  assert.match(latestStatus.text, /待处理 1/)
  assert.match(latestStatus.text, /运行中 1/)

  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('handles real-time agent.status.changed and workspace lifecycle events incrementally', async () => {
  const host = createMultiProjectHost()
  const worker = await mountWorker(main, { host })
  await worker.request('monitor.getSnapshot', { forceRefresh: true })
  const postsBefore = worker.posts.length

  // 1. workspace.created adds a new worktree incrementally
  await worker.emit('workspace.created', {
    workspaceId: 'ws-new-raw',
    workspaceListId: 'ws-alpha-new',
    kind: 'worktree',
    path: '/Users/dev/code/alpha/wt-docs',
    branch: 'docs/guide'
  })

  // 2. agent.status.changed promotes a waiting agent in the new worktree
  await worker.emit('agent.status.changed', {
    workspaceId: 'ws-new-raw',
    workspaceListId: 'ws-alpha-new',
    paneKey: 'tab-9:pane-1',
    terminalId: 'term-docs-1',
    title: '撰写插件文档',
    state: 'waiting',
    receivedAt: NOW + 1_000,
    mainAgent: { state: 'waiting', stateStartedAt: NOW }
  })

  let snapshot = await worker.request('monitor.getSnapshot')
  assert.ok(worker.posts.length >= postsBefore + 2)
  assert.equal(snapshot.workspaces.some((w) => w.id === 'ws-alpha-new'), true)
  assert.equal(snapshot.counts.waiting, 1)
  assert.equal(snapshot.counts.attention, 2)
  // Both blocked and waiting appear before working
  assert.deepEqual(
    snapshot.tasks.slice(0, 3).map((t) => t.state),
    ['blocked', 'waiting', 'working']
  )

  // 3. workspace.changed shifts focus
  await worker.emit('workspace.changed', {
    context: {
      workspaceId: 'ws-alpha-new',
      branch: 'docs/guide',
      displayName: 'wt-docs',
      terminals: [{ id: 'term-docs-1', title: 'Gemini · Docs' }]
    }
  })

  snapshot = await worker.request('monitor.getSnapshot')
  assert.equal(snapshot.focusedWorkspaceId, 'ws-alpha-new')
  const docsTask = snapshot.tasks.find((t) => t.terminalId === 'term-docs-1')
  assert.equal(docsTask?.focused, true)

  // 4. workspace.removed cleans up the workspace and its live agents
  await worker.emit('workspace.removed', {
    workspaceId: 'ws-new-raw',
    workspaceListId: 'ws-alpha-new',
    kind: 'worktree',
    path: '/Users/dev/code/alpha/wt-docs'
  })

  snapshot = await worker.request('monitor.getSnapshot')
  assert.equal(snapshot.workspaces.some((w) => w.id === 'ws-alpha-new'), false)
  assert.equal(snapshot.tasks.some((t) => t.terminalId === 'term-docs-1'), false)
  assert.equal(snapshot.focusedWorkspaceId, null)

  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('agent.tool.before/after hooks are strictly read-only, redact secrets, map to tasks, and cap at 50', async () => {
  const host = createMultiProjectHost()
  const worker = await mountWorker(main, { host })
  await worker.request('monitor.getSnapshot', { forceRefresh: true })

  const originalInput = {
    command: 'curl -H "Authorization: Bearer supersecretvalue123456" https://api.example.com',
    apiKey: 'sk-1234567890abcdef',
    token: 'ghp_abcdefghijklmnop123456'
  }
  const beforeEvent = {
    agent: 'claude',
    workspaceId: 'ws-alpha-feat',
    terminalId: 'term-alpha-feat',
    tool: 'Bash',
    input: originalInput,
    callId: 'call-secret-1'
  }

  // Must NEVER deny and NEVER mutate input!
  const decision = await worker.hooks.fire('agent.tool.before', beforeEvent)
  assert.equal(decision.kind, 'continue')
  if (decision.kind === 'continue') {
    assert.deepEqual(decision.event.input, originalInput)
  }

  let snapshot = await worker.request('monitor.getSnapshot')
  assert.equal(snapshot.toolActivities.length, 1)
  assert.equal(snapshot.toolActivities[0].status, 'running')
  assert.equal(snapshot.toolActivities[0].tool, 'Bash')
  // Sensitive values must be redacted in summary
  assert.ok(!snapshot.toolActivities[0].inputSummary.includes('supersecretvalue123456'))
  assert.ok(!snapshot.toolActivities[0].inputSummary.includes('sk-1234567890abcdef'))
  assert.ok(!snapshot.toolActivities[0].inputSummary.includes('ghp_abcdefghijklmnop123456'))
  assert.match(snapshot.toolActivities[0].inputSummary, /已脱敏/)

  // Mapped onto the corresponding agent task card
  const featTask = snapshot.tasks.find((t) => t.terminalId === 'term-alpha-feat')
  assert.equal(featTask?.latestTool?.tool, 'Bash')
  assert.equal(featTask?.latestTool?.status, 'running')

  // Complete the tool call via agent.tool.after
  await worker.hooks.fire('agent.tool.after', {
    ...beforeEvent,
    output: { ok: true, lines: 42 }
  })

  snapshot = await worker.request('monitor.getSnapshot')
  assert.equal(snapshot.toolActivities.length, 1)
  assert.equal(snapshot.toolActivities[0].status, 'completed')
  assert.equal(typeof snapshot.toolActivities[0].durationMs, 'number')
  assert.match(snapshot.toolActivities[0].outputSummary ?? '', /ok=true/)

  // Ring buffer cap: push 60 more events and assert max 50 retained (newest first)
  for (let i = 0; i < 60; i++) {
    const res = await worker.hooks.fire('agent.tool.before', {
      agent: 'claude',
      workspaceId: 'ws-alpha-feat',
      terminalId: 'term-alpha-feat',
      tool: `Tool_${i}`,
      input: { step: i },
      callId: `call-cap-${i}`
    })
    assert.equal(res.kind, 'continue')
  }

  snapshot = await worker.request('monitor.getSnapshot')
  assert.equal(snapshot.toolActivities.length, 50)
  assert.equal(snapshot.toolActivities[0].tool, 'Tool_59')
  assert.equal(snapshot.toolActivities[49].tool, 'Tool_10')

  // Clearing tool activities empties the ring buffer and pushes updated snapshot
  const cleared = await worker.request('monitor.clearToolActivities')
  assert.equal(cleared.toolActivities.length, 0)
  assert.equal(cleared.counts.toolsTotal, 0)

  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('focusTask calls workspace.open and terminal.focus, resumeSession calls agent.resume, and open command works', async () => {
  const host = createMultiProjectHost()
  const worker = await mountWorker(main, { host })
  await worker.request('monitor.getSnapshot', { forceRefresh: true })

  // Jump to task with both workspaceId and terminalId
  const focusRes = await worker.request('monitor.focusTask', {
    workspaceId: 'ws-beta-hotfix',
    terminalId: 'term-beta-hotfix'
  })
  assert.equal(focusRes.ok, true)
  assert.equal(focusRes.workspaceOpened, true)
  assert.equal(focusRes.terminalFocused, true)
  assert.deepEqual(host.callsOf('workspace.open')[0], { workspaceId: 'ws-beta-hotfix' })
  assert.deepEqual(host.callsOf('terminal.focus')[0], { terminalId: 'term-beta-hotfix' })

  // Resume a finished session
  const resumeRes = await worker.request('monitor.resumeSession', {
    workspaceId: 'ws-alpha-main',
    agent: 'codex',
    sessionId: 'sess-alpha-done'
  })
  assert.equal(resumeRes.ok, true)
  assert.equal(resumeRes.terminalId, 'term-resumed-1')
  assert.deepEqual(host.callsOf('agent.resume')[0], {
    workspaceId: 'ws-alpha-main',
    agent: 'codex',
    sessionId: 'sess-alpha-done'
  })

  // Open command refreshes snapshot, toggles right sidebar, and returns Chinese summary
  const cmdResult = await worker.command('global-agent-monitor.open')
  assert.equal(typeof cmdResult, 'string')
  assert.match(String(cmdResult), /全局 Agent 状态/)
  assert.deepEqual(host.callsOf('commands.run')[0], { action: 'sidebar.right.toggle' })

  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('degrades gracefully when optional APIs return unavailable or unknown_method', async () => {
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
            hostId: 'local',
            status: { state: 'working', unread: false, terminalCount: 0, lastActivityAt: NOW }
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

  // Workspace status fallback still surfaces the working workspace!
  assert.equal(snapshot.tasks.length, 1)
  assert.equal(snapshot.tasks[0].source, 'workspace')
  assert.equal(snapshot.tasks[0].state, 'working')
  assert.equal(snapshot.degraded.length, 3)
  assert.equal(snapshot.capabilities.hasAutomations, false)
  assert.equal(snapshot.capabilities.hasSessions, false)

  await worker.deactivate()
})
