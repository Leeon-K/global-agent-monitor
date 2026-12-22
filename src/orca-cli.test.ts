import { assert, test } from 'orca/testing'
import {
  createOrcaCliCollector,
  parseWorktreePsResult,
  resolveOrcaCliBinary,
  type CliExecutor
} from './orca-cli'

const NOW = 1_760_000_000_000

test('resolveOrcaCliBinary prefers ORCA_CLI_COMMAND then existing standard paths then fallback', () => {
  assert.equal(
    resolveOrcaCliBinary({ ORCA_CLI_COMMAND: '/custom/bin/orca' }, () => false),
    '/custom/bin/orca'
  )
  assert.equal(
    resolveOrcaCliBinary({}, (p) => p === '/opt/homebrew/bin/orca'),
    '/opt/homebrew/bin/orca'
  )
  assert.equal(
    resolveOrcaCliBinary({}, () => false),
    'orca'
  )
})

test('remote display names alone or ambiguous pairings never authorize a journal lookup', async () => {
  const executor: CliExecutor = async (_, args) => {
    const result = args[0] === 'environment' ? { environments: [
      { name: 'example-env-id' },
      { name: 'example-other', id: 'example-env-a' },
      { name: 'example-other', id: 'example-env-b' }
    ] } : args[0] === 'worktree' && args.includes('--environment')
      ? { worktrees: [{ worktreeId: 'example', agents: [{ orcaSessionId: 'example-session', state: 'idle' }] }] }
      : {}
    return { exitCode: 0, stderr: '', stdout: JSON.stringify({ ok: true, result }) }
  }
  const { agents } = await createOrcaCliCollector({ bin: '/mock/orca', executor }).collect()
  assert.equal(agents.length, 3)
  assert.ok(agents.every(a => a.isRemote && !a.pairedEnvironmentId))
})

test('collects local + multiple remote hosts concurrently and isolates offline/timed-out remote host', async () => {
  const invocations: string[] = []

  const executor: CliExecutor = async (_bin, args) => {
    const cmd = args.join(' ')
    invocations.push(cmd)

    if (cmd.startsWith('environment list')) {
      return {
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify({
          ok: true,
          result: {
            environments: [
              { id: 'env-remoteA', name: 'example-remote' },
              { id: 'env-offlineNode', name: 'example-offline' },
              { id: 'env-remoteB', name: 'example-build' }
            ]
          }
        })
      }
    }

    if (cmd.startsWith('worktree ps --limit')) {
      return {
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify({
          ok: true,
          result: {
            worktrees: [
              {
                workspaceKind: 'git',
                worktreeId: 'wt-local-1',
                repo: 'example-monitor',
                path: '/example/dev/example-monitor',
                branch: 'refs/heads/main',
                displayName: 'main',
                unread: false,
                lastActivityAt: NOW - 5_000,
                agents: [
                  {
                    paneKey: 'pane-local-1',
                    orcaSessionId: 'sess-local-working',
                    state: 'working',
                    agentType: 'antigravity',
                    taskTitle: '升级插件到 v0.2',
                    prompt: '按方案 A 升级插件，带 token=ghp_secret1234567890',
                    lastAssistantMessage: null,
                    toolName: 'execute',
                    toolInput: 'orca plugin test . --json',
                    stateStartedAt: NOW - 60_000,
                    updatedAt: NOW - 2_000,
                    activity: { unread: true }
                  }
                ]
              }
            ]
          }
        })
      }
    }

    if (cmd.includes('--environment example-remote')) {
      return {
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify({
          ok: true,
          result: {
            worktrees: [
              {
                workspaceKind: 'git',
                worktreeId: 'wt-remoteA-1',
                repo: 'ExampleApp',
                path: '/example/dev/ExampleApp',
                branch: 'refs/heads/perf/example',
                displayName: 'staging',
                unread: true,
                lastActivityAt: NOW - 10_000,
                agents: [
                  {
                    paneKey: 'pane-remoteA-1',
                    orcaSessionId: 'sess-remoteA-done',
                    state: 'done',
                    agentType: 'codex',
                    conversationName: '批量导入',
                    prompt: '比较文件批量读取耗时',
                    lastAssistantMessage: '已完成实测，加载耗时下降 42%。',
                    stateStartedAt: NOW - 180_000,
                    updatedAt: NOW - 10_000,
                    activity: { unread: true }
                  }
                ]
              }
            ]
          }
        })
      }
    }

    if (cmd.includes('--environment example-offline')) {
      return {
        exitCode: 1,
        stderr: '',
        stdout: JSON.stringify({
          ok: false,
          error: {
            code: 'remote_runtime_unavailable',
            message: 'Could not connect to the remote Orca runtime.'
          }
        })
      }
    }

    if (cmd.includes('--environment example-build')) {
      return {
        exitCode: 1,
        stderr: '',
        stdout: '',
        timedOut: true,
        error: 'Command timed out'
      }
    }

    if (cmd.startsWith('bot list')) {
      return {
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify({
          ok: true,
          result: {
            bots: [
              { id: 'bot-1', name: 'ExampleBot' },
              { id: 'bot-2', name: 'HelperBot' }
            ]
          }
        })
      }
    }

    if (cmd.includes('bot item list --bot ExampleBot --json')) {
      return {
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify({
          ok: true,
          result: {
            botId: 'bot-1',
            botName: 'ExampleBot',
            items: [
              {
                uid: 'item-needs',
                number: 100,
                title: '审批新版报表上线',
                status: 'needs_you',
                doneMeans: '用户确认质量指标后上线',
                question: { text: '报表已生成，是否继续？' },
                links: [{ kind: 'dispatch', ref: 'ctx_1', state: 'working', agent: 'codex' }],
                updatedAt: NOW - 1_000
              }
            ]
          }
        })
      }
    }

    if (cmd.includes('bot item list --bot ExampleBot --status done,canceled')) {
      return {
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify({
          ok: true,
          result: {
            botId: 'bot-1',
            botName: 'ExampleBot',
            items: [
              {
                uid: 'item-done',
                number: 98,
                title: 'v0.1 插件交付',
                status: 'done',
                doneMeans: '通过 validate/test/check',
                links: [],
                updatedAt: NOW - 500_000,
                closedAt: NOW - 500_000
              },
              {
                uid: 'item-canceled',
                number: 97,
                title: '废弃方案 B',
                status: 'canceled',
                doneMeans: null,
                links: [],
                updatedAt: NOW - 600_000,
                closedAt: NOW - 600_000
              }
            ]
          }
        })
      }
    }

    if (cmd.includes('bot item list --bot HelperBot --json')) {
      return {
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify({
          ok: true,
          result: {
            botId: 'bot-2',
            botName: 'HelperBot',
            items: [
              {
                uid: 'item-prog',
                number: 93,
                title: '示例导出工具基线测试',
                status: 'in_progress',
                doneMeans: '完成无损等价验证',
                links: [
                  { kind: 'dispatch', ref: 'ctx_2', state: 'working', agent: 'codex' },
                  { kind: 'dispatch', ref: 'ctx_3', state: 'stopped', agent: 'antigravity' }
                ],
                updatedAt: NOW - 20_000
              }
            ]
          }
        })
      }
    }

    return { exitCode: 0, stderr: '', stdout: JSON.stringify({ ok: true, result: { items: [] } }) }
  }

  const collector = createOrcaCliCollector({ bin: '/mock/orca', executor, timeoutMs: 2_000 })
  const res = await collector.collect()

  assert.equal(res.available, true)
  assert.equal(res.degradedReason, null)
  assert.equal(res.hosts.length, 4)

  const remoteA = res.hosts.find((h) => h.name === 'example-remote')
  const offlineNode = res.hosts.find((h) => h.name === 'example-offline')
  const remoteB = res.hosts.find((h) => h.name === 'example-build')
  assert.equal(remoteA?.reachable, true)
  assert.equal(remoteA?.agentCount, 1)
  assert.equal(offlineNode?.reachable, false)
  assert.match(offlineNode?.error ?? '', /离线或不可达/)
  assert.equal(remoteB?.reachable, false)
  assert.match(remoteB?.error ?? '', /超时/)

  // Verify semantic mapping (done -> idle), branch normalization, secret redaction, lastAsked/lastSaid
  const localAgent = res.agents.find((a) => a.sessionId === 'sess-local-working')
  assert.ok(localAgent)
  assert.equal(localAgent.state, 'working')
  assert.equal(localAgent.branch, 'main')
  assert.ok(!localAgent.lastAsked?.includes('ghp_secret1234567890'))
  assert.match(localAgent.lastAsked ?? '', /已脱敏/)

  const remoteAgent = res.agents.find((a) => a.sessionId === 'sess-remoteA-done')
  assert.ok(remoteAgent)
  assert.equal(remoteAgent.state, 'idle') // NEVER "done"!
  assert.equal(remoteAgent.isRemote, true)
  assert.equal(remoteAgent.hostName, 'example-remote')
  assert.equal(remoteAgent.pairedEnvironmentId, 'env-remoteA')
  assert.equal(remoteAgent.branch, 'perf/example')
  assert.equal(remoteAgent.unread, true)
  assert.match(remoteAgent.lastSaid ?? '', /加载耗时下降 42%/)

  // Verify Bot Items sorted by priority: needs_you -> in_progress -> done -> cancelled
  assert.deepEqual(
    res.botItems.map((b) => [b.botName, b.status]),
    [
      ['ExampleBot', 'needs_you'],
      ['HelperBot', 'in_progress'],
      ['ExampleBot', 'done'],
      ['ExampleBot', 'cancelled']
    ]
  )
  assert.equal(res.botItems[0].question, '报表已生成，是否继续？')
  assert.equal(res.botItems[1].dispatchCount, 2)
  assert.equal(res.botItems[1].activeDispatchCount, 1)
  assert.ok(invocations.length >= 7)
})

test('degrades cleanly when orca CLI binary is missing (ENOENT)', async () => {
  const executor: CliExecutor = async () => ({
    exitCode: 1,
    stdout: '',
    stderr: 'spawn orca ENOENT',
    notFound: true,
    error: 'ENOENT'
  })

  const collector = createOrcaCliCollector({ bin: 'orca', executor })
  const res = await collector.collect()

  assert.equal(res.available, false)
  assert.match(res.degradedReason ?? '', /降级为纯本机 Host API 模式/)
  assert.equal(res.agents.length, 0)
  assert.equal(res.botItems.length, 0)
  assert.equal(res.hosts.length, 1)
  assert.equal(res.hosts[0].isLocal, true)
})

test('showBotItem parses item show events, links, reports, question options, and chatHandle without --bot flag', async () => {
  const seenArgs: string[][] = []
  const executor: CliExecutor = async (_bin, args) => {
    seenArgs.push([...args])
    return {
      exitCode: 0,
      stderr: '',
      stdout: JSON.stringify({
        ok: true,
        result: {
          item: {
            uid: 'uid-100',
            number: 100,
            owner: { botId: 'bot-1', name: 'ExampleBot' },
            title: '升级示例应用新版',
            description: '- [x] 设计协议\n- [ ] 补齐测试',
            doneMeans: '完成进度条与独立详情页并通过全量校验',
            status: 'needs_you',
            chat: {
              id: '00000000-0000-4000-8000-000000000022',
              kind: 'chat',
              title: 'Compare Example API Versions'
            },
            question: {
              text: '是否优先开放远程对话直达？',
              options: ['方案 A：直接切远端对话', { label: '方案 B', description: '仅提示主机名' }]
            },
            links: [
              {
                kind: 'dispatch',
                ref: 'ctx_example',
                title: '实现 v0.3.0',
                state: 'completed',
                agent: 'antigravity',
                startedAt: NOW - 120_000,
                settledAt: NOW - 5_000,
                report: {
                  subject: 'v0.3 实现完成',
                  body: '包含任务卡进度条和独立详情页。'
                }
              },
              {
                kind: 'pr',
                ref: 'org/repo#42',
                pr: { url: 'https://github.com/org/repo/pull/42' }
              }
            ],
            createdAt: NOW - 300_000,
            updatedAt: NOW - 1_000
          },
          events: [
            {
              id: 'e1',
              kind: 'made',
              actor: { kind: 'bot', botId: 'bot-1' },
              data: { title: '升级示例应用新版', status: 'planned' },
              at: NOW - 300_000
            },
            {
              id: 'e2',
              kind: 'status',
              actor: { kind: 'bot', botId: 'bot-1' },
              data: { from: 'planned', to: 'in_progress' },
              at: NOW - 200_000
            },
            {
              id: 'e3',
              kind: 'commented',
              actor: { kind: 'bot', botId: 'bot-1' },
              data: { text: '- [x] 设计协议\n- [x] 补齐测试' },
              at: NOW - 10_000
            }
          ]
        }
      })
    }
  }

  const collector = createOrcaCliCollector({ bin: '/mock/orca', executor })
  const res = await collector.showBotItem!(100)

  assert.deepEqual(seenArgs[0], ['bot', 'item', 'show', '100', '--json'])
  assert.equal(res.ok, true)
  assert.ok(res.detail)
  assert.equal(res.detail.item.chatId, '00000000-0000-4000-8000-000000000022')
  assert.equal(res.detail.item.chatHandle, 'orca_session_id:00000000-0000-4000-8000-000000000022')
  assert.deepEqual(res.detail.questionOptions, [
    '方案 A：直接切远端对话',
    '方案 B — 仅提示主机名'
  ])
  assert.equal(res.detail.item.links[0].reportSubject, 'v0.3 实现完成')
  assert.equal(res.detail.item.links[1].prUrl, 'https://github.com/org/repo/pull/42')
  assert.equal(res.detail.events.length, 3)
  assert.equal(res.detail.events[1].summary, '状态变更：待开始 → 进行中')
})

test('terminal switch accepts only real handles and a confirmed focus on the requested terminal', async () => {
  const calls: string[][] = []
  const collector = createOrcaCliCollector({
    bin: '/mock/orca',
    executor: async (_bin, args) => {
      calls.push([...args])
      const handle = args[args.indexOf('--terminal') + 1]
      const focus = handle === 'term_missing' ? undefined
        : { navigated: handle !== 'term_no', handle: handle === 'term_other' ? 'term_wrong' : handle }
      const result = handle === 'term_stale'
        ? { ok: false, error: { code: 'terminal_handle_stale' } }
        : { ok: true, result: { focus } }
      return { exitCode: result.ok && handle !== 'term_exit' ? 0 : 1, stderr: '', stdout: JSON.stringify(result) }
    }
  })
  const run = (terminalHandle: string, environment?: string) =>
    collector.switchTerminal!({ terminalHandle, environment })
  for (const value of ['orca_session_id:00000000-0000-4000-8000-000000000022', 'sess', 'term_', '']) {
    assert.equal((await run(value)).ok, false)
  }
  assert.equal(calls.length, 0)
  assert.equal((await run('term_local')).ok, true)
  assert.equal((await run('term_remote', 'example-remote')).ok, true)
  assert.deepEqual(calls, [
    ['terminal', 'switch', '--terminal', 'term_local', '--json'],
    ['terminal', 'switch', '--environment', 'example-remote', '--terminal', 'term_remote', '--json']
  ])
  assert.equal((await run('term_stale')).errorCode, 'terminal_handle_stale')
  assert.equal((await run('term_no')).errorCode, 'not_navigated')
  for (const value of ['term_no', 'term_missing', 'term_other', 'term_exit', 'term_stale']) {
    assert.equal((await run(value)).ok, false)
  }
})

test('v0.3.1: concurrently collects local and remote repo list alongside worktree ps, preserving 0-conversation remote projects and isolating offline hosts', async () => {
  const invocations: string[] = []

  const executor: CliExecutor = async (_bin, args) => {
    const cmd = args.join(' ')
    invocations.push(cmd)

    if (cmd.startsWith('environment list')) {
      return {
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify({
          ok: true,
          result: {
            environments: [
              { id: 'env-remoteB', name: 'example-build' },
              { id: 'env-empty', name: 'example-empty' },
              { id: 'env-offline', name: 'example-offline' }
            ]
          }
        })
      }
    }

    if (cmd === 'repo list --json') {
      return {
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify({
          ok: true,
          result: {
            repos: [
              {
                id: 'local-repo-1',
                path: '/example/projects/example-monitor',
                displayName: 'example-monitor',
                kind: 'git'
              },
              {
                id: 'local-repo-2',
                path: '/example/projects/exampleapp',
                displayName: 'exampleapp',
                kind: 'folder'
              }
            ]
          }
        })
      }
    }

    if (cmd === 'repo list --environment example-build --json') {
      return {
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify({
          ok: true,
          result: {
            repos: [
              {
                id: '00000000-0000-4000-8000-000000000021',
                path: '/example/workspace/exampleapp-preview',
                displayName: 'exampleapp-preview',
                kind: 'folder'
              },
              {
                id: '00000000-0000-4000-8000-000000000023',
                path: '/example/remote/remoteB-develop',
                displayName: 'remoteB-develop',
                kind: 'folder'
              }
            ]
          }
        })
      }
    }

    if (cmd.startsWith('worktree ps --environment example-build')) {
      return {
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify({
          ok: true,
          result: {
            worktrees: [
              {
                workspaceKind: 'git',
                worktreeId: '00000000-0000-4000-8000-000000000021::/example/workspace/exampleapp-preview',
                repoId: '00000000-0000-4000-8000-000000000021',
                repo: 'exampleapp-preview',
                path: '/example/workspace/exampleapp-preview',
                branch: '',
                displayName: 'exampleapp-preview',
                lastActivityAt: NOW - 30_000,
                agents: [
                  {
                    paneKey: 'structured-agent-session-00000000-0000-4000-8000-000000000024',
                    address: 'orca_session_id:00000000-0000-4000-8000-000000000024',
                    orcaSessionId: '00000000-0000-4000-8000-000000000024',
                    state: 'done',
                    agentType: 'antigravity',
                    prompt: '怎样为报表启用分页功能？',
                    conversationName: '核对示例项目部署文档',
                    lastAssistantMessage: '可以在报表设置里启用分页并保存。',
                    updatedAt: NOW - 25_000
                  }
                ]
              },
              {
                workspaceKind: 'git',
                worktreeId: '00000000-0000-4000-8000-000000000023::/example/remote/remoteB-develop',
                repoId: '00000000-0000-4000-8000-000000000023',
                repo: 'remoteB-develop',
                path: '/example/remote/remoteB-develop',
                branch: '',
                displayName: 'remoteB-develop',
                lastActivityAt: NOW - 10_000,
                agents: []
              }
            ]
          }
        })
      }
    }

    if (cmd.includes('--environment example-empty')) {
      return {
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify({
          ok: true,
          result: { worktrees: [], repos: [] }
        })
      }
    }

    if (cmd.includes('--environment example-offline')) {
      return {
        exitCode: 1,
        stderr: '',
        stdout: JSON.stringify({
          ok: false,
          error: { code: 'remote_runtime_unavailable', message: 'offline' }
        })
      }
    }

    if (cmd.startsWith('worktree ps --limit')) {
      return { exitCode: 0, stderr: '', stdout: JSON.stringify({ ok: true, result: { worktrees: [] } }) }
    }

    if (cmd.startsWith('bot list')) {
      return { exitCode: 0, stderr: '', stdout: JSON.stringify({ ok: true, result: { bots: [] } }) }
    }

    return { exitCode: 0, stderr: '', stdout: JSON.stringify({ ok: true, result: {} }) }
  }

  const collector = createOrcaCliCollector({ bin: '/mock/orca', executor, timeoutMs: 2_000 })
  const res = await collector.collect()

  assert.equal(res.available, true)
  assert.ok(invocations.includes('repo list --json'))
  assert.ok(invocations.includes('repo list --environment example-build --json'))
  assert.ok(invocations.includes('repo list --environment example-empty --json'))
  assert.ok(invocations.includes('repo list --environment example-offline --json'))

  // Both local and remote repos (including 0-conversation remoteB-develop) are collected
  const repos = res.repos ?? []
  assert.equal(repos.length, 4)
  const remoteBDevelop = repos.find((r) => r.displayName === 'remoteB-develop')
  assert.ok(remoteBDevelop)
  assert.equal(remoteBDevelop.hostId, 'env-remoteB')
  assert.equal(remoteBDevelop.hostLabel, 'example-build')
  assert.equal(remoteBDevelop.isRemote, true)
  assert.equal(remoteBDevelop.path, '/example/remote/remoteB-develop')

  // Host counts reflect projectCount & offline isolation
  const remoteBHost = res.hosts.find((h) => h.name === 'example-build')
  const emptyHost = res.hosts.find((h) => h.name === 'example-empty')
  const offlineHost = res.hosts.find((h) => h.name === 'example-offline')
  assert.equal(remoteBHost?.reachable, true)
  assert.equal(remoteBHost?.projectCount, 2)
  assert.equal(remoteBHost?.agentCount, 1)
  assert.equal(emptyHost?.reachable, true)
  assert.equal(emptyHost?.projectCount, 0)
  assert.equal(emptyHost?.agentCount, 0)
  assert.equal(offlineHost?.reachable, false)

  // Remote idle conversation retains conversationName title and repoId
  const remoteBAgent = res.agents.find((a) => a.hostName === 'example-build')
  assert.ok(remoteBAgent)
  assert.equal(remoteBAgent.state, 'idle')
  assert.equal(remoteBAgent.title, '核对示例项目部署文档')
  assert.equal(remoteBAgent.repoId, '00000000-0000-4000-8000-000000000021')
})

test('native sessions never leak into terminal handles and retain the real tab title', () => {
  const rows = parseWorktreePsResult({ worktrees: [{
    worktreeId: 'folder:bot', workspaceKind: 'folder-workspace', botHome: true, bot: 'ExampleBot',
    agents: [{ address: 'orca_session_id:abc', conversationName: 'Tab', taskTitle: 'Other' },
      { address: 'term_live' }]
  }] }, { id: 'local', name: '本机', isRemote: false }, NOW)
  assert.equal(rows[0].conversationName, 'Tab')
  assert.equal(rows[0].sessionId, 'abc')
  assert.equal(rows[0].terminalHandle, null)
  assert.equal(rows[1].terminalHandle, 'term_live')
})

test('Bot focus uses a verified local chat, explicit reopen and confirmed session only', async () => {
  const calls: string[] = []
  let closed = false
  let focused = true
  let sessionId = 'abc'
  const cli = createOrcaCliCollector({ executor: async (_bin, args) => {
    calls.push(args.join(' '))
    const result = args[2] === 'open' ? { bot: 'ExampleBot', focused, sessionId }
      : { bot: 'ExampleBot', chats: [{ id: 'abc', closed }] }
    return { exitCode: 0, stdout: JSON.stringify({ ok: true, result }), stderr: '' }
  } })
  const open = (reopen = false) => cli.openBotChat!('ExampleBot', 'abc', reopen)
  assert.equal(await open(), 'focused')
  assert.deepEqual(calls, [
    'bot chats --bot ExampleBot --all --environment local --json',
    'bot chats open abc --bot ExampleBot --focus --environment local --json'
  ])
  closed = true
  assert.equal(await open(), 'closed')
  assert.equal(await cli.openBotChat!('ExampleBot', 'missing', false), 'missing')
  assert.equal(calls.length, 4)
  assert.equal(await open(true), 'focused')
  focused = false
  assert.equal(await open(true), 'unconfirmed')
  focused = true
  sessionId = 'different'
  assert.equal(await open(true), 'unconfirmed')
})

test('resolves provider IDs only from the specific local Orca correction', async () => {
  const provider = 'aaaaaaaa-0000-0000-0000-000000000001'
  const orca = 'bbbbbbbb-0000-0000-0000-000000000002'
  let code = 'agent_provider_id'
  const cli = createOrcaCliCollector({ executor: async (_bin, args) => {
    assert.deepEqual(args, ['agent', 'show', provider, '--environment', 'local', '--json'])
    const message = provider + " is the agent's own conversation id, not its Orca session ID. Address it as orca_session_id:" + orca + '.'
    return { exitCode: 1, stdout: JSON.stringify({ ok: false, error: { code, message } }), stderr: '' }
  } })
  assert.equal(await cli.resolveSession!(provider), orca)
  code = 'not_found'
  assert.equal(await cli.resolveSession!(provider), null)
  assert.equal(await cli.resolveSession!('not-a-uuid'), null)
})

test('reads ten entries from the issuing environment only and checks session identity', async () => {
  const commands: string[][] = []
  const collector = createOrcaCliCollector({ bin: '/fake/orca', executor: async (_bin, args) => {
    commands.push([...args])
    return { exitCode: 0, stderr: '', stdout: JSON.stringify({ ok: true, result: { orcaSessionId: 'chat', entries: [1] } }) }
  } })
  const signal = new AbortController().signal
  for (const host of ['local', 'env-remoteA']) {
    assert.deepEqual(await collector.readRecent!(host, 'chat', signal), [1])
    assert.deepEqual(commands.at(-1), ['agent', 'read', 'orca_session_id:chat', '--limit', '10', '--environment', host, '--json'])
  }
  await assert.rejects(collector.readRecent!('env-remoteA', 'other', signal))
})

test('native remote steps are parsed before summary estimation', () => {
  const [row] = parseWorktreePsResult({ worktrees: [{ agents: [{ orcaSessionId: 'chat', progress: {
    steps: [{ title: '读代码', status: 'done' }, { title: '调试', status: 'pending' }]
  } }] }] }, { id: 'env-remoteA', name: 'example-remote', isRemote: true }, NOW)
  assert.equal(row.nativeProgress?.percent, 50)
})

test('history reads reject aborted or untrusted responses and bound the newest entries', async () => {
  const stdout = JSON.stringify({ ok: true, result: { orcaSessionId: 'id', entries: Array.from({ length: 14 }, (_, i) => i) } })
  let calls = 0
  for (const extra of [{ exitCode: 1 }, { timedOut: true }, { stdout: '{"ok":false}' }, { stdout: 'invalid' }, {}]) {
    const cli = createOrcaCliCollector({ bin: '/mock', executor: async () => {
      calls++
      return { exitCode: 0, stderr: '', stdout, ...extra }
    } })
    const c = new AbortController()
    const p = cli.readRecent!('local', 'id', c.signal)
    if (Object.keys(extra).length) await assert.rejects(p)
    else assert.deepEqual(await p, [4, 5, 6, 7, 8, 9, 10, 11, 12, 13])
    c.abort()
    await assert.rejects(cli.readRecent!('local', 'id', c.signal))
  }
  assert.equal(calls, 5)
})

test('missing clocks, long previews and tool-only native progress are handled independently', () => {
  const [a, b] = parseWorktreePsResult({ worktrees: [{ agents: ['甲', '乙'].map(x => ({
    prompt: '问'.repeat(400) + x, lastAssistantMessage: '答'.repeat(400) + x,
    toolName: 'TodoWrite', toolInput: { todos: [{ content: '验证', status: 'pending' }] }
  })) }] }, { id: 'remote', name: 'host', isRemote: true }, NOW)
  assert.ok(a.syntheticTime)
  assert.equal(a.nativeProgress?.totalCount, 1)
  assert.equal(a.lastSaid, b.lastSaid)
  assert.notEqual(a.questionHash, b.questionHash)
  assert.notEqual(a.replyHash, b.replyHash)
})
